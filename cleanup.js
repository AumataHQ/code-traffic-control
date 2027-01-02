// The tower can request a handoff for one current observation. Only the reporter
// knows where that checkout is, or how to start a cleanup thread there.
import {createHash, randomUUID} from 'node:crypto';
import {cleanupToken, luggage} from './luggage.js';

const WAIT = 120000, BATCH_WAIT = 240000, LIMIT = 96; // two checkouts for each of the reporter's 48 watched tasks
const unavailable = {error: 'That luggage is no longer available for cleanup.'};
const selection = item => typeof item?.flight === 'string' && item.flight.length > 0 && item.flight.length <= 240 &&
  cleanupToken(item.token) && Object.keys(item).length === 2;
const thread = s => typeof s === 'string' && s.length <= 512 &&
  /^https:\/\/app\.t3\.codes\/threads\/[\w-]+\/(?:[\w:-]|%3[Aa])+$/.test(s);

const countKey = (counts, key) => counts.set(key, (counts.get(key) || 0) + 1);

// The local evidence stays the same when observation times restart or GitHub
// covers some commits. luggage() separately checks freshness and eligibility.
function identity(f, w, bag) {
  return createHash('sha256').update(JSON.stringify([f.luggage.done, f.parent, f.subagent,
    w.repo, w.place, w.dir, w.branch, bag.tree, bag.unused, bag.dirty, w.luggage.commits])).digest('hex');
}

export function cleanupQueue(db, {reports, machines, prs, quiet, visible}) {
  // Keep every attempt for audit. A pending or ever-delivered request owns
  // its token exclusively, even after an explicit failure or timeout.
  const schema = `create table if not exists cleanup(
    id text primary key, token text not null, flight text, machine text, job text, evidence text,
    device text, at integer, expires integer, state text, sent integer, done integer, url text, batch text)`;
  atomic(() => {
    db.exec(schema);
    // The initial schema made token unique even on cancelled attempts.
    if (db.prepare('pragma index_list(cleanup)').all().some(i => i.origin === 'u')) {
      db.exec(`alter table cleanup rename to cleanup_old; ${schema};
        insert into cleanup select * from cleanup_old; drop table cleanup_old`);
    }
    db.exec(`create unique index if not exists cleanup_once on cleanup(token) where sent is not null or state='queued';
      create index if not exists cleanup_history on cleanup(token);
      create index if not exists cleanup_pending on cleanup(machine) where state='queued'`);
  });
  const find = db.prepare('select * from cleanup where token=? order by rowid desc limit 1');
  const insert = db.prepare(`insert into cleanup(id,token,flight,machine,job,evidence,device,at,expires,batch,state)
    values(?,?,?,?,?,?,?,?,?,?,'queued')`);
  const count = db.prepare("select count(*) n from cleanup where machine=? and state='queued'");
  const pending = db.prepare("select * from cleanup where state='queued' and sent is null");
  const waiting = db.prepare("select 1 from cleanup where state='queued' and sent is null and machine=? limit 1");
  const expire = db.prepare(`update cleanup set state=case when sent is null then 'failed' else 'unknown' end, done=?
    where state='queued' and expires<=?`);
  const cancel = db.prepare("update cleanup set state='failed', done=? where id=? and state='queued' and sent is null");
  const cancelMachine = db.prepare("update cleanup set state='failed', done=? where machine=? and state='queued' and sent is null");
  const send = db.prepare("update cleanup set sent=? where id=? and state='queued' and sent is null and expires>?");
  // Only a tower timeout (done >= expires) leaves a result open to a late
  // acknowledgement. An explicit reporter result is final.
  const finish = db.prepare(`update cleanup set state=?, url=?, done=? where id=? and machine=? and sent is not null
    and (state='queued' or (state='unknown' and done>=expires and ? in ('started','failed')))`);

  function atomic(write) {
    db.exec('begin immediate');
    try { write(); db.exec('commit'); }
    catch (e) { db.exec('rollback'); throw e; }
  }

  // Run the same ownership, handoff and freshness checks for rendering, a
  // click and collection. None of these decisions rely on a cached UI row.
  function current(now, all = visible(now)) {
    expire.run(now, now);
    const ids = new Map(), tokens = new Map(), targets = new Map();
    for (const f of all) countKey(ids, f.id);
    for (const r of Object.values(reports)) for (const j of r.jobs) for (const w of j.work || []) {
      if (w.luggage?.cleanup) countKey(tokens, w.luggage.cleanup);
    }
    const bags = luggage(all, prs, machines, now, quiet, (f, w, bag) => {
      const token = w.luggage.cleanup;
      if (f.via !== 't3' || w.historical || !w.dir || !cleanupToken(token) || ids.get(f.id) !== 1 || tokens.get(token) !== 1) return;
      const last = find.get(token), evidence = identity(f, w, bag);
      if (last && (last.machine !== f.machine || last.job !== f.job || last.flight !== f.id || last.evidence !== evidence)) return;
      const row = last?.state === 'failed' && last.sent === null ? null : last;
      targets.set(token, {flight: f.id, machine: f.machine, job: f.job, evidence, row});
      bag.cleanup = {token, state: row?.state || 'ready', ...(thread(row?.url) ? {url: row.url} : {})};
    });
    // Once a target disappears or becomes ambiguous, it can't silently come
    // back into the queue if a subsequent report happens to restore it.
    for (const row of pending.all()) if (!targets.has(row.token)) cancel.run(now, row.id);
    return {bags, targets};
  }

  function request(device, body, now, bulk = false) {
    const items = bulk ? body?.items : [body];
    if (!Array.isArray(items) || !items.length || items.length > 4096 ||
        (bulk && Object.keys(body).length !== 1) || !items.every(selection)) return unavailable;
    const {targets} = current(now), groups = new Map(), seen = new Set();
    for (const {flight, token} of items) {
      const t = targets.get(token);
      if (!t || t.flight !== flight || t.row || seen.has(token)) continue;
      seen.add(token);
      if (!groups.has(t.machine)) groups.set(t.machine, []);
      groups.get(t.machine).push({...t, token});
    }
    if (!groups.size) return unavailable;
    const batch = bulk ? randomUUID() : null, expires = now + (bulk ? BATCH_WAIT : WAIT);
    let queued = 0;
    atomic(() => {
      for (const [machine, group] of groups) {
        if (count.get(machine).n + group.length > LIMIT) continue; // keep a machine's batch together
        for (const t of group) {
          insert.run(randomUUID(), t.token, t.flight, machine, t.job, t.evidence, device, now, expires, batch);
          queued++;
        }
      }
    });
    if (!queued) return {error: 'Too many cleanups are already pending.'};
    return bulk ? {ok: true, queued, skipped: items.length - queued} : {ok: true};
  }

  function collect(machine, now) {
    if (!waiting.get(machine)) return {};
    const {targets} = current(now), cleanups = [];
    // Commit before the reply. A lost reply can cost a request, never send it twice.
    atomic(() => {
      for (const [token, t] of targets) {
        if (t.machine !== machine || !t.row || t.row.sent !== null || t.row.state !== 'queued') continue;
        const {id, job, expires, batch} = t.row;
        if (send.run(now, id, now).changes) cleanups.push({id, job, token, expires, ...(batch ? {batch} : {})});
      }
    });
    return cleanups.length ? {cleanups} : {};
  }

  function results(machine, list, now) {
    if (!Array.isArray(list) || !list.length) return;
    atomic(() => {
      expire.run(now, now);
      for (const r of list.slice(0, LIMIT * 2)) {
        if (typeof r?.id !== 'string' || r.id.length !== 36 || !['started', 'failed', 'unknown'].includes(r.state)) continue;
        finish.run(r.state, r.state === 'started' && thread(r.url) ? r.url : null, now, r.id, machine, r.state);
      }
    });
  }

  return {current, request, collect, results, cancelPending: (machine, now) => cancelMachine.run(now, machine)};
}
