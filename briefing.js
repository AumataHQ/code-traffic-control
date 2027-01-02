// The tower remembers changes, never readers. Only the browser knows what it has seen.
import {createHash, randomUUID} from 'node:crypto';

const HISTORY = 192, LIMIT = 64, KNOWN = 1536;
const key = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('base64url').slice(0, 16);
const check = (repo, flow, name) => key('check', repo, flow, name);
const finished = k => k === 'land' || k === 'stop';
const question = k => k === 'question' || k === 'permission';
const rank = k => question(k) ? 0 : k === 'failure' ? 1 : finished(k) ? 3 : 2;
const WINDOW = 30 * 60e3; // Weather keeps failures for 30 minutes.
const checkProof = row => row.source?.startsWith('{') ? JSON.parse(row.source) :
  {attempts: row.source ? [row.source] : [], changes: []}; // Older journals kept just the landing attempt.
const overlap = (a = [], b = []) => a.some(k => b.includes(k));
// Each source has its own recovery evidence. A run ID also survives retries
// and connects the two sources when only one of them can see the job.
const continues = (a, b) => overlap(a.changes, b.changes) || overlap(a.attempts, b.attempts) ||
  overlap(a.weatherRuns, b.landingRuns) || overlap(a.landingRuns, b.weatherRuns);

// Build a positive picture and a separate set of proofs of recovery. A missing
// flight, expired sample, quiet machine or truncated feed isn't such a proof.
function picture({now, all, machines, quiet, sent, bags, crews, after, prs, hub, crew}, started, known) {
  const items = new Map(), links = new Map(), clear = new Set(), answered = new Set(), providers = new Set();
  const finishes = new Map(), resumed = new Set(), checks = new Map(), renew = new Set(), truncated = new Set();
  for (const row of known.values()) if (finished(row.kind)) finishes.set(row.kind + (row.source || row.ref), row);
  const weather = crew?.weather || [], covered = new Set(), feeds = crew?.providers || [];
  const jobs = crew?.ready && crew.ok && !crew.low && !crew.filling && Array.isArray(crew.weather);
  const pulls = hub.ok && hub.heard;
  const add = (id, kind, ref, extra = {}, source = null) => items.set(id, {id, kind, ref, source, extra});
  for (const p of feeds) if (p.ok && Array.isArray(crew.weather) &&
    !weather.some(x => x.provider === p.name && (x.stale || x.moreReports))) providers.add(key(p.name));
  for (const x of weather) {
    if (x.stale || (x.kind === 'provider' ? !feeds.some(p => p.name === x.provider && p.ok) : !jobs)) continue;
    const id = x.kind === 'failure' ? check(x.repo, x.flow, x.name) : key(x.kind, x.id);
    links.set(id, {w: x.id});
    if (x.kind === 'failure') {
      // Weather shortens each SHA for display. Include the run ID, which survives a retry.
      const runs = x.runs.slice(0, 4);
      const changes = runs.map(r => key(r.run || r.pass?.run, r.sha || r.branch)).sort();
      if (x.partial || x.moreReports || runs.length < x.runs.length) truncated.add(id);
      if (x.active) {
        const at = Math.max(0, ...runs.map(r => r.at || 0)) || x.updated || x.since || 0;
        const weatherRuns = runs.map(r => key(r.run)).sort();
        checks.set(id, {at, changes, attempts: [], weatherRuns, landingRuns: []});
        for (const f of x.flights) covered.add(f);
      } else if (!truncated.has(id) && x.remaining < 2 && x.runs.some(r => r.pass) && known.has(id)) {
        const prior = checkProof(known.get(id));
        if (!prior.changes.length || overlap(prior.changes, changes)) clear.add(id);
      }
    }
    if (x.active) add(id, x.kind, id, {}, x.kind === 'provider' ? key(x.provider) : null);
  }
  const queues = jobs && !weather.some(x => x.kind === 'queue' && x.moreReports);
  for (const f of all) {
    const [at, phase] = f.ph.at(-1), end = finished(phase), m = machines[f.machine];
    const app = f.via === 'codex' ? 'Codex' : f.via === 'claude' ? 'Claude Code' : 'T3 Code';
    const fresh = m?.ok && !m.cant?.includes(app) && now - m.heard <= quiet;
    const complete = fresh && !m.cant?.length && m.heard >= started;
    const ref = key(f.machine, f.id);
    links.set(ref, {f: f.id});
    if (end) {
      // A PR can acquire an owner after landing. The reverse also happens:
      // the tower can learn about a merge after seeing the same flight end.
      const merge = phase === 'land' && f.prs?.length === 1 && prs.get(f.prs[0])?.merged;
      const target = finishes.get(phase + ref)?.ref || (merge ? key('merge', f.prs[0]) : ref);
      links.set(target, {f: f.id});
      add(key(phase, target), phase, target, {at}, ref);
    } else if (complete || (pulls && f.prs?.some(k => prs.has(k)))) resumed.add(ref);
    if (fresh) {
      const ask = phase === 'hold' && f.ask;
      const delivery = ask && JSON.parse(sent.get(f.id) || '{}').ask?.sent?.state;
      if (complete) answered.add(ref);
      if (ask && delivery !== 'done') {
        const kind = ask.kind === 'user_input' ? 'question' : 'permission';
        const id = key(kind, ref, ask.id || ask.since);
        add(id, kind, ref, {sending: delivery === 'wait' || delivery === 'sent'});
      }
      const c = crews.get(f), retry = key('retry', ref);
      if (!end && (c?.repeat || c?.members?.some(a => a.repeat && !['done', 'failed', 'stopped'].includes(a.status)))) add(retry, 'retry', ref);
      else if (complete && (end || c?.outcome === 'ok')) clear.add(retry);
      // Luggage can disappear because a Git check expired or couldn't run.
      if (!m.cant?.length && bags.get(f)?.some(b => b.state === 'lost')) add(key('bag', ref), 'bag', ref);
    }
    for (const k of f.prs || []) {
      const p = prs.get(k), id = key('stuck', k);
      if (!p || !pulls) continue;
      if (p.merged || p.closed || p.checks?.state === 'pass') clear.add(id);
      else if (p.checks?.state === 'fail' && !end && !covered.has(f.id)) add(id, 'stuck', ref, {pr: p.number});
    }
    if (phase !== 'land') continue;
    for (const a of after.get(f.id) || []) {
      const merge = key(a.repo, a.pr, a.sha, a.merged);
      // Weather groups this exact check across commits. If it ages out, the
      // same episode may still need a link to a failed job on a landing.
      for (const [job, j] of a.failures.entries()) {
        const id = check(a.repo, j.flow, j.n), attempt = key(merge, id, j.run);
        if (j.retry?.state === 'passed') { if (jobs) clear.add(attempt); }
        else {
          if (!items.has(id)) add(id, 'after', ref, {pr: a.pr, run: j.run, job});
          if (!checks.has(id)) checks.set(id, {at: 0, changes: [], attempts: [], weatherRuns: [], landingRuns: []});
          const proof = checks.get(id);
          proof.at = Math.max(proof.at, j.at || 0);
          if (!proof.attempts.includes(attempt)) {
            if (proof.attempts.length < 8) {
              proof.attempts.push(attempt);
              proof.landingRuns.push(key(j.run));
            } else proof.partial = true;
          }
        }
      }
      for (const d of a.deployments || []) {
        const deploy = key('deploy', merge, d.environment);
        if (d.state === 'failed') add(deploy, 'deploy', ref, {pr: a.pr});
        else if (pulls && d.state === 'passed') clear.add(deploy);
      }
      const revert = key('revert', merge);
      if (a.revert) add(revert, 'revert', ref, {pr: a.pr});
      else if (pulls && a.restored) clear.add(revert);
    }
  }
  // Keep the current proofs even when the representative changes. A fresh
  // outbreak can replace an expired sample without any evidence of a pass.
  for (const [id, proof] of checks) {
    const item = items.get(id);
    if (!item) continue;
    proof.attempts.sort();
    proof.landingRuns.sort();
    item.source = JSON.stringify(proof);
    const old = known.get(id);
    if (!old) continue;
    const prior = checkProof(old);
    if (prior.partial || continues(prior, proof)) continue;
    // A landing can arrive late. Compare the actual failure times across
    // sources so that simply rediscovering an old job won't trigger an alert.
    const distinctLandings = old.kind === 'after' && item.kind === 'after';
    const expired = prior.at && proof.at <= now && (old.kind !== item.kind
      ? proof.at - prior.at > WINDOW
      : now - prior.at > WINDOW && proof.at >= now - WINDOW);
    if (!distinctLandings && !expired) continue;
    // Keep the last reliable comparison point through an incomplete poll.
    if (!jobs || truncated.has(id) || proof.partial) item.defer = true;
    else renew.add(id);
  }
  function resolved(row) {
    if (question(row.kind)) return answered.has(row.ref);
    if (row.kind === 'provider') return providers.has(row.source);
    if (row.kind === 'queue') return queues;
    if (row.kind === 'after' || row.kind === 'failure') {
      const proof = checkProof(row);
      if (proof.attempts.length) return !proof.partial && !truncated.has(row.id) && proof.attempts.every(k => clear.has(k));
    }
    return clear.has(row.id);
  }
  // A check can fail on one PR before Weather sees the second change.
  // Retire the individual warning without inventing a pass.
  const grouped = row => row.kind === 'stuck' && covered.has(links.get(row.ref)?.f);
  const rearm = row => finished(row.kind) && resumed.has(row.source || row.ref);
  return {items, links, resolved, grouped, renew, rearm};
}

// Keep the open episode number across restarts, even when its first event
// has fallen off the end of the journal. The same check can fail again.
export function briefing(db, started = Date.now()) {
  db.exec(`create table if not exists briefing_event(seq integer primary key autoincrement, at integer, kind text, ref text, opened integer);
    create table if not exists briefing_item(id text primary key, kind text, ref text, source text, seq integer);
    create table if not exists briefing_origin(id integer primary key, token text)`);
  db.prepare('insert or ignore into briefing_origin values(1,?)').run(randomUUID());
  const origin = db.prepare('select token from briefing_origin').get().token;
  const append = db.prepare('insert into briefing_event(at,kind,ref,opened) values(?,?,?,?)');
  const put = db.prepare('insert into briefing_item values(?,?,?,?,?)'), drop = db.prepare('delete from briefing_item where id=?');
  const revise = db.prepare('update briefing_item set kind=?,ref=?,source=? where id=?');
  const trim = db.prepare('delete from briefing_event where seq<=?');
  const known = new Map(db.prepare('select * from briefing_item order by seq').all().map(x => [x.id, x]));
  let history = db.prepare('select * from briefing_event order by seq').all(), cursor = history.at(-1)?.seq || 0;
  let active = [], partial = false, links = new Map();
  const event = ({seq, at, kind, ref, opened}) => ({seq, at, kind, ...(opened && {opened}), ...links.get(ref)});
  const snapshot = () => ({origin, cursor, floor: history[0]?.seq - 1 || 0, active, partial, events: history.map(event)});
  function update(input) {
    const {items, links: current, resolved, grouped, renew, rearm} = picture(input, started, known);
    links = current;
    const before = cursor, changes = [], removed = [];
    const list = [...items.values()].sort((a, b) => rank(a.kind) - rank(b.kind) || (b.extra.at || 0) - (a.extra.at || 0));
    // Never cycle through an oversized input on successive identical ticks.
    const track = list.slice(0, KNOWN), keep = new Set(track.map(x => x.id));
    const closing = [], forget = [], absent = [], added = [], revised = [];
    for (const row of known.values()) {
      if (keep.has(row.id) && !renew.has(row.id)) continue;
      if ((!items.has(row.id) || renew.has(row.id)) && (resolved(row) || grouped(row))) closing.push(row);
      else if (rearm(row) || renew.has(row.id)) forget.push(row);
      else absent.push(row);
    }
    forget.push(...absent.slice(0, Math.max(0, absent.length + track.length - KNOWN)));
    for (const x of track) {
      const old = known.get(x.id);
      if (!old || renew.has(x.id)) added.push(x);
      else if (!x.defer && (x.kind !== old.kind || x.ref !== old.ref || x.source !== old.source)) revised.push({...x, seq: old.seq});
    }
    if (closing.length || added.length || revised.length || forget.length) {
      db.exec('begin');
      try {
        const record = (x, opened) => {
          const {kind, ref} = x, at = input.now, seq = append.run(at, kind, ref, opened).lastInsertRowid;
          changes.push({seq, at, kind, ref, opened});
          return seq;
        };
        for (const x of closing) record(grouped(x) ? {...x, kind: 'grouped'} : x, x.seq);
        for (const x of [...closing, ...forget]) { drop.run(x.id); removed.push(x.id); }
        for (const x of revised) revise.run(x.kind, x.ref, x.source, x.id);
        for (const x of added.reverse()) {
          x.seq = record(x, null);
          put.run(x.id, x.kind, x.ref, x.source, x.seq);
        }
        if (changes.length) trim.run(changes.at(-1).seq - HISTORY);
        db.exec('commit');
      } catch (e) { db.exec('rollback'); throw e; }
      for (const id of removed) known.delete(id);
      for (const {id, kind, ref, source, seq} of [...added, ...revised]) known.set(id, {id, kind, ref, source, seq});
      history = history.concat(changes).slice(-HISTORY);
      cursor = history.at(-1).seq;
    }
    const open = list.filter(x => !finished(x.kind));
    const next = open.slice(0, LIMIT).map(x => ({seq: known.get(x.id).seq, kind: x.kind, ...links.get(x.ref), ...x.extra}));
    const more = open.length > LIMIT || list.length > KNOWN;
    const changed = partial !== more || JSON.stringify(active) !== JSON.stringify(next);
    active = next; partial = more;
    if (changed || before !== cursor) return {origin, cursor, floor: history[0].seq - 1,
      ...(changed && {active, partial}), events: changes.slice(-HISTORY).map(event)};
  }
  return {update, snapshot};
}
