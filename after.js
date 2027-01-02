// A landing belongs to the flight. These observations belong to the commits it landed.
import {failed, over} from './terminal.js';

export const oid = s => typeof s === 'string' && /^[a-f\d]{40}$/i.test(s);
const id = n => Number.isSafeInteger(n) && n > 0;
const branch = (repo, base) => JSON.stringify([repo, base]);
const point = (repo, base, sha) => JSON.stringify([repo, base, sha]);
const project = s => typeof s === 'string' && /^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/.test(s);
export const identified = p => project(p.repo) && typeof p.base === 'string' && p.base.length > 0 && p.base.length <= 200 && oid(p.sha) && Number.isFinite(Date.parse(p.merged));

const jobState = j => !over(j) ? 'pending' : failed(j) ? 'failed' : j.how === 'success' ? 'passed' : 'unknown';
const since = (j, at) => j.event === 'push' && j.runCreated >= at && j.created >= at && (!j.started || j.started >= at);
const describe = j => ({
  n: j.name || j.flow || 'Run', flow: j.flow, at: j.ended || j.created, state: jobState(j),
  event: j.event, run: j.run, attempt: id(j.attempt) ? j.attempt : null, created: j.created,
  u: `https://github.com/${j.repo}/actions/runs/${j.run}` + (id(j.id) ? '/job/' + j.id : '')
});

// A run attempt can have several jobs with the same name. A later success in
// that attempt cannot clear a failure. Only a higher attempt can do that.
function checks(list, saved) {
  const jobs = new Map(), groups = new Map(), failures = [], current = [];
  function keep(j) {
    if (j?.event === 'push' && j.state !== 'pending') jobs.set(j.u, j);
  }
  keep(saved?.job);
  for (const {retry, ...j} of saved?.failures || []) { keep(j); keep(retry); }
  for (const j of list) { const x = describe(j); jobs.set(x.u, x); }
  for (const j of jobs.values()) {
    const k = JSON.stringify([j.run, j.flow, j.n]);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(j);
  }
  for (const group of groups.values()) {
    const attempt = Math.max(...group.map(j => j.attempt || 0));
    const latest = group.filter(j => !j.attempt || j.attempt === attempt).sort((a, b) => b.at - a.at);
    const last = latest.find(j => j.state === 'failed') || latest.find(j => j.state === 'pending') || latest.find(j => j.state === 'unknown') || latest[0];
    for (const j of group) if (j.state === 'failed') {
      const retry = id(j.attempt) && last.attempt > j.attempt && last.created >= j.at && ['pending', 'passed'].includes(last.state) ? last : undefined;
      failures.push({...j, retry});
    }
    current.push(last);
  }
  current.sort((a, b) => b.at - a.at);
  failures.sort((a, b) => b.at - a.at);
  const job = failures.find(f => !f.retry) || current.find(j => j.state === 'pending') || current.find(j => j.state === 'unknown') || current[0];
  const state = job?.state === 'passed' && failures.length ? 'recovered' : job?.state || 'unknown';
  return {state, failures, job, at: job?.at || null};
}

// Require a later commit actually seen on the destination, and the same failed work.
// An unrelated successful job, including a fork's run on a like-named branch, says nothing.
function later(points, result, previous) {
  const bad = result.failures.filter(f => !f.retry || f.retry.state !== 'passed');
  if (!bad.length || bad.some(f => !f.flow)) return;
  for (const p of points) {
    if (p.sha === result.sha || p.at <= result.merged || !['passed', 'recovered'].includes(p.checks?.state)) continue;
    const matches = bad.map(f => p.jobs.find(j => j.flow === f.flow && j.name === f.n && j.created > f.at && jobState(j) === 'passed'));
    if (matches.every(Boolean)) {
      const last = matches.sort((a, b) => b.ended - a.ended)[0];
      return {sha: p.sha, at: last.ended, u: describe(last).u};
    }
  }
  if (previous?.job?.event === 'push' && bad.every(f => previous.branch?.at > f.at)) return previous.branch;
}

// The flight JSON is also the public response. Stopped flights must expose
// neither a landing nor its observations, but a closed PR can reopen.
const stopStores = new WeakMap();
function stopped(db, now) {
  let store = stopStores.get(db);
  if (!store) {
    db.exec('create table if not exists after_stop(id text primary key, snapshot text, updated integer)');
    store = {
      read: db.prepare('select snapshot from after_stop where id=?'),
      write: db.prepare('insert or replace into after_stop values(?,?,?)'),
      prune: db.prepare('delete from after_stop where updated<?'), next: 0
    };
    stopStores.set(db, store);
  }
  if (now >= store.next) {
    store.prune.run(now - 21 * 864e5);
    store.next = now + 6 * 36e5;
  }
  return store;
}

// The landing time can change as PRs arrive. Match the flight's identity
// here and revalidate each individual merge against the current PRs below.
export function savedLandings(db, sent, now) {
  const stops = db && stopped(db, now), snapshots = new Map();
  let byId;
  const previous = f => {
    // Jobs stay in memory for 26 hours. An early stop can also hide f.prs.
    if (now - f.ph[0][0] < 25 * 36e5 && f.ph.at(-1)[1] !== 'stop') return [];
    let json = sent.get(f.id);
    if (!json) {
      byId ??= db.prepare('select json from flight where id=?');
      json = byId.get(f.id)?.json;
    }
    if (!json) return [];
    const prev = JSON.parse(json);
    if (prev.p !== f.p || prev.ph[0][0] !== f.ph[0][0]) return [];
    let list = prev.after || prev.observedMerges || [];
    if (stops && prev.ph.at(-1)[1] === 'stop') {
      const snapshot = stops.read.get(f.id)?.snapshot;
      if (snapshot) {
        snapshots.set(f.id, snapshot);
        const saved = JSON.parse(snapshot);
        if (saved.p === f.p && saved.start === f.ph[0][0] && saved.end === prev.ph.at(-1)[0]) list = saved.merges;
      }
    }
    // A cancellation can omit the entire PR list. Otherwise a missing PR
    // can be explained by cache eviction only after the two-day window.
    if (!f.prs && f.ph.at(-1)[1] === 'stop') return list;
    const keys = new Set(f.prs);
    return list.filter(a => now - a.merged >= 2 * 864e5 || keys.has(a.repo + '#' + a.pr));
  };
  if (stops) previous.stop = (f, merges) => {
    const snapshot = JSON.stringify({p: f.p, start: f.ph[0][0], end: f.ph.at(-1)[0], merges});
    if (snapshot !== snapshots.get(f.id)) stops.write.run(f.id, snapshot, now);
  };
  return previous;
}

// Index once per picture. A saved merge can outlive the two-day PR cache.
// Keep it private to this calculation so it cannot change the flight phases.
export function afterLanding(all, prs, jobs, bare = [], previous = () => []) {
  const points = new Map(), branches = new Map(), forks = new Set(), results = new Map(), out = new Map();
  const pulls = new Map(prs), saved = new Map(), flights = [];
  for (const f of all) {
    const phase = f.ph.at(-1)[1];
    if (phase === 'stop' && !previous.stop) continue;
    const keys = new Set(f.prs?.filter(k => prs.get(k)?.merged));
    for (const a of previous(f)) {
      if (!Number.isFinite(a.merged)) continue;
      const k = a.repo + '#' + a.pr;
      if (phase === 'stop' && !f.prs) keys.add(k);
      if (!prs.has(k)) {
        pulls.set(k, {...a, number: a.pr, merged: new Date(a.merged).toISOString()});
        keys.add(k);
      }
      const p = pulls.get(k);
      if (keys.has(k) && a.repo === p.repo && a.pr === p.number && a.base === p.base && a.sha === p.sha && a.merged === Date.parse(p.merged)) saved.set(k, a);
    }
    if (keys.size) flights.push({f, keys, phase});
  }
  if (!flights.length) return out;
  function add(repo, base, sha, at) {
    const key = point(repo, base, sha), dest = branch(repo, base);
    if (points.has(key)) {
      const existing = points.get(key); existing.at = Math.min(at, existing.at);
      return;
    }
    const x = {sha, at, jobs: []};
    points.set(key, x);
    if (!branches.has(dest)) branches.set(dest, []);
    branches.get(dest).push(x);
  }
  for (const p of pulls.values()) {
    if (p.fork && p.head) forks.add(point(p.repo, p.branch, p.head));
    if (identified(p)) add(p.repo, p.base, p.sha, Date.parse(p.merged));
  }
  for (const p of pulls.values()) if (identified(p) && oid(p.tip?.sha) && p.tip.at > Date.parse(p.merged) && !points.has(point(p.repo, p.base, p.tip.sha))) add(p.repo, p.base, p.tip.sha, p.tip.at);
  function record(j) {
    const key = point(j.repo, j.branch, j.sha), x = points.get(key);
    if (!x || forks.has(key) || !id(j.run) || !since(j, x.at) || over(j) && !(j.ended >= j.created)) return;
    x.jobs.push(j);
  }
  for (const j of jobs.values()) record(j);
  for (const r of bare) record(r);
  for (const x of points.values()) if (x.jobs.length) x.checks = checks(x.jobs);
  for (const l of branches.values()) l.sort((a, b) => b.at - a.at);
  for (const {f, keys, phase} of flights) {
    const list = [];
    for (const k of keys) {
      const p = pulls.get(k); if (!p?.merged) continue;
      if (!results.has(k)) {
        const known = identified(p), x = known && points.get(point(p.repo, p.base, p.sha)), merged = Date.parse(p.merged);
        // Even if two pull requests share one commit, each starts its own clock.
        const old = saved.get(k);
        const status = x && (old || merged > x.at) ? checks(x.jobs.filter(j => since(j, merged)), old) : x?.checks;
        const a = {repo: p.repo, pr: p.number, base: p.base || null, sha: p.sha || null, merged, ...(status || checks([]))};
        if (known) {
          a.branch = later(branches.get(branch(p.repo, p.base)), a, old);
          a.deployments = p.deployments || old?.deployments;
          const change = p.revert || p.restored ? p : old;
          a.revert = change?.revert;
          a.restored = change?.restored;
        }
        results.set(k, a);
      }
      list.push(results.get(k));
    }
    // An agent may keep running while earlier jobs and PRs leave memory.
    // Match the report's limit of 60 PRs for the in-flight snapshot.
    if (phase !== 'land' && list.length > 60) list.sort((a, b) => b.merged - a.merged).length = 60;
    if (phase === 'stop') previous.stop(f, list);
    else if (list.length) out.set(f.id, list);
  }
  return out;
}
