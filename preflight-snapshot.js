// One read transaction per request. Only the live connection participates
// in SQLite's normal WAL locking and shared memory coordination.
import {DatabaseSync} from 'node:sqlite';
import {closeSync, existsSync, openSync, readSync, statSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {fromJob} from './flights.js';

const MAX_PULLS = 512, MAX_MACHINES = 64, MAX_JOBS = 4096;

function stamp(at, now, window) {
  if (!Number.isSafeInteger(at) || at <= 0 || at > now) return {ageMs: null, freshness: 'unknown'};
  return {ageMs: now - at, freshness: now - at > window ? 'stale' : 'recent'};
}

function pulls(prepare, project, now, issue) {
  // Match the indexed owner/name# prefix exactly (including literal '_').
  const rows = prepare(`select key, updated, json from pull where key >= ? and key < ?
    and case when json_valid(json) then coalesce(json_extract(json,'$.closed'),0) = 0
      and coalesce(json_extract(json,'$.merged'),0) = 0 else 1 end
    order by updated desc limit ?`).iterate(project + '#', project + '$', MAX_PULLS + 1);
  const result = new Map();
  for (const row of rows) {
    if (result.size >= MAX_PULLS) { issue('pulls_limited'); break; }
    try {
      const p = JSON.parse(row.json);
      if (p.repo !== project || p.key !== row.key || p.key !== project + '#' + p.number ||
          !Number.isSafeInteger(p.number) || p.number <= 0 || !Array.isArray(p.files)) throw Error();
      if (p.closed || p.merged) continue;
      const stampPR = stamp(row.updated, now, 120000);
      if (!p.files.length || p.files.length >= 100) issue('pull_paths_incomplete');
      result.set(row.key, {key: p.key, repo: project, number: p.number, created: p.created, branch: p.branch,
        files: p.files.slice(0, 100), owners: new Map(), evidence: {kind: 'open_pr', number: p.number,
          draft: p.draft === true, ageBasis: 'last_cache_change', ...stampPR}});
    } catch { issue('invalid_pull'); }
  }
  return result;
}

function signReader(prepare, issue) {
  try {
    const query = prepare("select json_extract(json,'$.cs') as cs from flight where id=? and machine=?");
    return (flight, machine) => {
      try {
        const cs = query.get(flight, machine)?.cs;
        return typeof cs === 'string' && /^[A-Z][A-Z0-9]{1,2} [1-9]\d\d[B-Z]?$/.test(cs) ? cs : null;
      } catch { return null; }
    };
  } catch { issue('callsigns_unavailable'); return () => null; }
}

function readJobs(prepare, project, prs, now, issue) {
  const result = [], branches = new Set([...prs.values()].map(p => p.branch));
  const rows = prepare('select id,heard,report from machine order by heard desc limit ?').iterate(MAX_MACHINES + 1);
  let machines = 0, bytes = 0;
  for (const {id, heard, report} of rows) {
    if (++machines > MAX_MACHINES) { issue('machines_limited'); break; }
    if (typeof report !== 'string') { issue('invalid_report'); continue; }
    bytes += Buffer.byteLength(report);
    if (bytes > 32 * 1024 * 1024) { issue('reports_limited'); break; }
    let list;
    try {
      const r = JSON.parse(report);
      if (r.ok === false || !Array.isArray(r.jobs)) throw Error();
      list = r.jobs;
    } catch { issue('invalid_report'); continue; }
    const machine = typeof id === 'string' && /^[\w.-]{1,80}$/.test(id) ? id : null;
    const age = stamp(heard, now, 45000);
    for (const j of list) {
      try {
        const work = (j.work || []).slice(0, 8).filter(w => w.repo === project);
        const keys = (j.prs || []).slice(-60), heads = (j.heads || []).slice(-60);
        if (!work.length && !keys.some(k => prs.has(k)) && !(j.repo === project && heads.some(h => branches.has(h)))) continue;
        if (result.length >= MAX_JOBS) { issue('jobs_limited'); return result; }
        if (!j.id || !Array.isArray(j.runs) || !j.runs.length || j.runs.length > 1000) throw Error();
        if (j.work?.length >= 8) issue('edit_paths_incomplete');
        result.push({id, machine, age, job: {id: j.id, repo: j.repo, runs: j.runs, work, prs: keys, heads}});
      } catch { issue('invalid_job'); }
    }
  }
  if (!machines) issue('no_reports');
  return result;
}

// A PR can keep two successive runs on the same flight even if it has since
// closed or belongs to another repo. Read only timing and identity for these
// PRs. The separate open-PR map is the only source of paths and owners.
function boundaries(prepare, jobs, prs, issue) {
  const keys = new Set(), heads = new Map(), result = new Map(prs);
  for (const {job} of jobs) {
    if (job.runs.length < 2) continue;
    for (const k of job.prs) if (!prs.has(k)) keys.add(k);
    if (!job.heads.length) continue;
    const repo = job.repo || '';
    if (!heads.has(repo)) heads.set(repo, new Set());
    for (const branch of job.heads) heads.get(repo).add(branch);
  }
  const fields = `select key, json_extract(json,'$.repo') repo, json_extract(json,'$.branch') branch,
    json_extract(json,'$.created') created, json_extract(json,'$.closed') closed,
    json_extract(json,'$.merged') merged from pull where json_valid(json) and `;
  let remaining = 4096;
  function load(where, ...params) {
    for (const p of prepare(fields + where + ' limit ?').iterate(...params, remaining + 1)) {
      if (remaining === 0) { issue('flight_history_limited'); return; }
      remaining--;
      if (!result.has(p.key)) result.set(p.key, p);
    }
  }
  if (keys.size) load('key in (select value from json_each(?))', JSON.stringify([...keys]));
  let repos = 0;
  for (const [repo, names] of heads) {
    if (remaining <= 0 || ++repos > 64) { issue('flight_history_limited'); break; }
    const byBranch = "json_extract(json,'$.branch') in (select value from json_each(?))";
    const arg = JSON.stringify([...names]);
    if (repo) load('key >= ? and key < ? and ' + byBranch, repo + '#', repo + '$', arg);
    else load(byBranch, arg);
  }
  return result;
}

function collect(prepare, project, now, issue) {
  const prs = pulls(prepare, project, now, issue), sign = signReader(prepare, issue), pending = [];
  const jobs = readJobs(prepare, project, prs, now, issue), history = boundaries(prepare, jobs, prs, issue);
  for (const {job, id, machine, age} of jobs) {
    try {
      const flights = fromJob(job, id, job.runs.length > 1 ? history : prs), latest = flights.at(-1);
      const key = id + '\0' + job.id;
      const owner = f => ({machine, callsign: f ? sign(f.id, id) : null, ...age});
      for (const w of latest?.work || []) {
        if (!Array.isArray(w.files)) throw Error();
        if (w.files.length >= 300) issue('edit_paths_incomplete');
        pending.push({key, paths: w.files.slice(0, 300), source: {kind: 'edit', ...owner(latest)}});
      }
      for (const p of prs.values()) {
        if (job.prs.includes(p.key)) {
          // A quick restart inherits the PR. Otherwise keep the flight
          // that opened it, or just the machine if its runs have aged out.
          const created = Date.parse(p.created);
          const flight = flights.findLast(f => f.prs?.includes(p.key)) ||
            flights.findLast(f => f.ph[0]?.[0] <= created && created <= f.ph.at(-1)?.[0]);
          p.owners.set(key, {...owner(flight), via: 'reported'});
          continue;
        }
        if (!p.branch || ['main', 'master', 'HEAD'].includes(p.branch)) continue;
        const head = job.repo === project && job.heads.includes(p.branch) && flights.findLast(f => f.prs?.includes(p.key));
        const same = latest?.work?.some(w => w.branch === p.branch);
        if (head || same) p.owners.set(key, {...owner(head || latest), via: head ? 'head' : 'work_branch'});
      }
    } catch { issue('invalid_job'); }
  }
  for (const p of prs.values()) {
    let owners = [...p.owners.values()];
    if (owners.some(o => o.via === 'reported')) owners = owners.filter(o => o.via === 'reported');
    if (owners.length > 4) issue('owners_limited');
    const callsign = !owners.length ? 'PR ' + p.number : owners.length === 1 ? owners[0].callsign : null;
    pending.push({key: p.key, paths: p.files, source: {...p.evidence, callsign, owners: owners.slice(0, 4)}});
  }
  return pending;
}

function standalone(file) {
  if (['-wal', '-shm', '-journal'].some(s => existsSync(file + s))) throw Error();
  // Node 22.13 needs a filename. Only a rollback-journal snapshot can
  // safely use one without SQLite creating WAL sidecars on first read.
  const fd = openSync(file, 'r'), header = Buffer.alloc(20);
  try { if (readSync(fd, header) !== header.length) throw Error(); }
  finally { closeSync(fd); }
  if (header[18] === 1 && header[19] === 1) return file;
  return pathToFileURL(file).href + '?mode=ro&immutable=1';
}

export function snapshot({file, live}, project, issue) {
  let db;
  // On Node 22.13 an iterator alone doesn't keep its statement alive.
  // Keep the bounded set of queries until this read transaction ends.
  const statements = [];
  function prepare(sql) {
    const statement = db.prepare(sql);
    statements.push(statement);
    return statement;
  }
  try {
    if (!file || !statSync(file).isFile()) throw Error();
    const path = resolve(file);
    db = new DatabaseSync(live ? path : standalone(path), {readOnly: true});
    db.exec('pragma query_only=on; pragma busy_timeout=250; pragma trusted_schema=off; pragma temp_store=memory; begin');
    // BEGIN is deferred. Pin the snapshot before sampling the clock so a
    // heartbeat committed during startup cannot look like a future report.
    db.exec('select 1 from machine limit 1');
    const asOf = Date.now(), entries = collect(prepare, project, asOf, issue);
    db.exec('end');
    return {asOf, entries};
  } catch { issue('snapshot_unavailable'); return {asOf: Date.now(), entries: []}; }
  finally { statements.length = 0; db?.close(); }
}
