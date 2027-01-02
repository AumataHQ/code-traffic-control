// Weather uses the same jobs, gate numbers and flight matches as the Terminal. A pattern is evidence to compare, never a diagnosis.
import {createHash} from 'node:crypto';
import {failed, over, kind, hosted, slot, HOSTED, LINE} from './terminal.js';

const MIN = 60e3, WINDOW = 30 * MIN, SAMPLES = 4, FLIGHTS = 12;
// A local id names the check or the line, so another failure, a new first job or a passing rerun doesn't change it.
const id = (type, key) => type + ':' + createHash('sha256').update(key).digest('hex').slice(0, 20);
const recent = (a, b) => b.active - a.active || b.updated - a.updated || a.id.localeCompare(b.id);
const capped = (l, n) => l.length > n ? l.slice(0, n).map(x => ({...x, moreReports: true})) : l;
function flights(jobs, mark) {
  const found = new Set();
  for (const j of jobs) {
    const f = mark(j).f; if (f) found.add(f);
    if (found.size > FLIGHTS) return {flights: [...found].slice(0, FLIGHTS), moreFlights: true};
  }
  return {flights: [...found]};
}
const url = j => /^[\w.-]+\/[\w.-]+$/.test(j.repo) && Number.isSafeInteger(j.run) && Number.isSafeInteger(j.id)
  ? `https://github.com/${j.repo}/actions/runs/${j.run}/job/${j.id}` : null;
const run = j => ({run: j.run, u: url(j), at: j.ended || j.created, branch: j.branch, sha: String(j.sha || '').slice(0, 8), pr: j.pr});

// Copied matrix jobs can carry a newer attempt number with their original start time.
const after = (earlier, later) => (later.started || later.created) > earlier.ended && later.ended > earlier.ended;
function retry(earlier, later) {
  if (!after(earlier, later)) return false;
  if (earlier.attempt && later.attempt) return later.attempt > earlier.attempt;
  // A sibling may have been queued before the failure and started only when a gate opened.
  return later.attempt !== 1 && later.created > earlier.ended;
}

// A passing job can speak for its run only if it supersedes every known failure of this check in that run.
function recoveries(jobs) {
  const reds = new Map(), byRun = new Map(), byCommit = new Map(), byBranch = new Map();
  const add = (m, k, p) => { if (!m.has(k)) m.set(k, []); m.get(k).push(p); };
  for (const j of jobs) if (failed(j)) add(reds, j.run, j);
  for (const p of jobs.filter(j => j.how === 'success').sort((a, b) => b.ended - a.ended || b.id - a.id)) {
    if (reds.get(p.run)?.some(j => !retry(j, p))) continue;
    if (!byRun.has(p.run)) byRun.set(p.run, p);
    if (p.sha) add(byCommit, p.sha, p);
    if (p.sha && p.branch && p.runCreated > 0) add(byBranch, p.branch, p);
  }
  // A newer commit can pass before an older one finishes. A rerun keeps its original workflow creation time.
  for (const l of byBranch.values()) l.sort((a, b) => b.runCreated - a.runCreated);
  return j => {
    const pass = byRun.get(j.run) || byCommit.get(j.sha)?.find(p => after(j, p));
    if (pass) return pass;
    if (j.sha && j.runCreated > 0) {
      const branch = byBranch.get(j.branch)?.find(p => p.sha !== j.sha);
      if (branch && branch.runCreated > j.runCreated) return branch;
    }
  };
}

// Count a commit once even across runs. Where a SHA is missing, a branch counts only if we haven't already seen a commit on it.
function failures(jobs, now) {
  const groups = new Map(), out = [];
  for (const j of jobs) {
    if (!over(j) || !j.ended || !j.repo || !j.name || j.ended < now - WINDOW || j.ended > now || !j.run || !j.flow || !failed(j)) continue;
    const k = kind(j); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(j);
  }
  // Old results can establish or rule out a recovery. Only recent failures count toward the warning.
  for (const [k, l] of groups) if (l.length < 2) groups.delete(k);
  if (!groups.size) return [];
  for (const j of jobs) if (over(j) && j.run && j.ended && j.ended <= now &&
    (j.how === 'success' || failed(j) && j.ended < now - WINDOW)) groups.get(kind(j))?.push(j);
  for (const [k, l] of groups) {
    const bad = l.filter(j => failed(j) && j.ended >= now - WINDOW).sort((a, b) => b.ended - a.ended || b.id - a.id);
    const known = new Set(bad.filter(j => j.sha).map(j => j.branch)), runs = new Map(), changes = new Map();
    const recovered = recoveries(l);
    let reruns = 0, attempts = 0, since;
    for (const j of bad) {
      if (!j.sha && (!j.branch || known.has(j.branch))) continue;
      const later = runs.get(j.run);
      if (later && !retry(j, later)) continue;
      runs.set(j.run, j); attempts++; since = j.ended;
      if (later) { reruns++; continue; }
      const key = j.sha ? 'sha:' + j.sha : 'branch:' + j.branch;
      if (changes.has(key)) { changes.get(key).jobs.push(j); continue; }
      changes.set(key, {j, pass: recovered(j), jobs: [j]});
    }
    const n = changes.size; if (n < 2) continue;
    const rows = [...changes.values()], left = rows.filter(r => !r.pass), first = rows[0].j;
    const commits = rows.every(r => r.j.sha), branches = rows.every(r => !r.j.sha);
    const title = `${first.name} failed on ${n} ${commits ? 'commits' : branches ? 'branches' : 'changes'}`;
    out.push({id: id('failure', k), kind: 'failure', active: left.length >= 2, title, repo: first.repo, flow: first.flow, name: first.name,
      n, remaining: left.length, attempts, reruns, since, updated: rows.reduce((t, r) => Math.max(t, r.pass?.ended || 0), first.ended), rows});
  }
  return capped(out.sort(recent), 8);
}

function checks(jobs, now, crews, mark) {
  const stands = new Map();
  for (const c of crews) for (const s of c.stands) stands.set(s.id, s);
  return failures(jobs, now).map(({rows, ...x}) => {
    const left = rows.filter(r => !r.pass), sample = rows.slice(0, SAMPLES);
    // Keep both the failures and a later pass visible when they don't all fit.
    if (left.length && sample.every(r => r.pass)) sample[sample.length - 1] = rows.find(r => !r.pass);
    if (left.length < rows.length && sample.every(r => !r.pass)) sample[sample.length - 1] = rows.find(r => r.pass);
    const runs = sample.map(({j, pass}) => {
      const remote = hosted(j), s = !remote && j.runner && (stands.get(j.runner) || stands.get(slot(j.runner)));
      return {...run(j), how: j.how, gate: remote ? 'Remote' : s?.gate || j.runner || null, stand: s?.id,
        pass: pass && {...run(pass), newer: !!(pass.sha && j.sha && pass.sha !== j.sha)}};
    });
    return {...x, ...flights(left.flatMap(r => r.jobs), mark), runs};
  });
}

// One long wait already appears under Needs attention. Promote it to Weather only when different runs are sharing the line.
function queues(jobs, yard, now) {
  if (yard.line.length < 2) return [];
  const pending = new Map(jobs.filter(j => j.status === 'queued' && !j.held && !j.runner && j.run).map(j => [j.id, j])), groups = new Map(), out = [];
  for (const j of yard.line) {
    if (!pending.has(j.id) || !j.group || !j.since || now - j.since < MIN) continue;
    if (!groups.has(j.group)) groups.set(j.group, []);
    groups.get(j.group).push(j);
  }
  for (const [group, l] of groups) {
    const first = l[0], distinct = new Map();
    if (now - first.since <= LINE) continue;
    for (const j of l) { const q = pending.get(j.id); if (!distinct.has(q.run)) distinct.set(q.run, q); }
    if (distinct.size < 2) continue;
    const remote = group === HOSTED, place = remote ? 'remote gates' : first.letter ? 'concourse ' + first.letter : first.crew;
    const stands = yard.crews.find(c => c.id === group)?.stands || [], busy = stands.filter(s => s.state === 'work');
    out.push({id: id('queue', group), kind: 'queue', active: true, title: `${l.length} jobs waiting for ${place}`, group, n: distinct.size,
      since: first.since, updated: l.at(-1).since, ...flights(l, j => j), count: stands.length, busy: busy.length,
      gates: busy.slice(0, SAMPLES).map(s => ({gate: s.gate || s.id, stand: s.id})), runs: [...distinct.values()].slice(0, SAMPLES).map(j => ({...run(j), repo: j.repo, name: j.name}))});
  }
  return capped(out.sort((a, b) => a.since - b.since), 4);
}

export function weather({jobs, yard, now, mark = () => ({}), incidents = [], fresh = true}) {
  const lines = fresh ? queues(jobs, yard, now) : [];
  return [...checks(jobs, now, yard.crews, mark), ...lines, ...incidents].sort(recent).map(x =>
    x.moreReports || x.moreFlights || x.n > x.runs.length || x.busy > SAMPLES ? {...x, partial: true} : x);
}

// Only these public summaries can be requested. No job, account, key, custom URL or response-provided URL enters a request.
const SOURCES = new Map([['github', ['GitHub', 'https://www.githubstatus.com']], ['claude', ['Claude', 'https://status.claude.com']], ['openai', ['OpenAI', 'https://status.openai.com']]]);
const EVERY = 5 * MIN, KEEP = 3 * EVERY, LIMIT = 256 * 1024;
async function summary(r) {
  if (!r.ok || !r.body) { await r.body?.cancel(); throw Error('No summary'); }
  const parts = []; let bytes = 0;
  for await (const part of r.body) {
    bytes += part.byteLength;
    if (bytes > LIMIT) throw Error('Large summary');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString());
}

// OpenAI can publish a page-wide summary without incident records. The page update tells us nothing about when a problem began.
const impact = new Map([['operational', 0], ['under_maintenance', 0], ['degraded_performance', 1], ['partial_outage', 2], ['major_outage', 3], ['full_outage', 3]]);
const word = x => typeof x === 'string' && x.trim().length > 0;
function openai({page, status, components}) {
  const updated = word(page?.updated_at) && /^\d{4}-\d{2}-\d{2}T/.test(page.updated_at) && Date.parse(page.updated_at);
  if (!Number.isFinite(updated) || !['none', 'minor', 'major', 'critical', 'maintenance'].includes(status?.indicator) || !word(status.description)
    || !Array.isArray(components) || !components.every(c => word(c?.id) && word(c.name) && impact.has(c.status))) throw Error('Incomplete summary');
  const worst = components.reduce((n, c) => Math.max(n, impact.get(c.status)), 0);
  const affected = ['minor', 'major', 'critical'].includes(status.indicator);
  if (!affected && !worst) return [];
  const [provider, origin] = SOURCES.get('openai'), fallback = ['', 'Degraded performance', 'Partial outage', 'Major outage'][worst];
  return [{id: 'provider:openai:summary', kind: 'provider', active: true, provider, summary: true,
    status: affected ? status.indicator : components.find(c => impact.get(c.status) === worst).status,
    title: affected ? status.description.trim().slice(0, 180) : fallback, since: null, updated, u: origin + '/', flights: [], runs: []}];
}

function reports(source, data) {
  if (source === 'openai' && data && !Object.hasOwn(data, 'incidents')) return openai(data);
  if (!Array.isArray(data?.incidents)) throw Error('Missing incidents');
  const [provider, origin] = SOURCES.get(source), found = new Map();
  for (const item of data.incidents) {
    if (!item || item.resolved_at || !['investigating', 'identified', 'monitoring'].includes(item.status)) continue;
    if (typeof item.id !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(item.id) || typeof item.name !== 'string' || !item.name.trim()) continue;
    const since = Date.parse(item.created_at), updated = Date.parse(item.updated_at) || since;
    if (!Number.isFinite(since)) continue;
    found.set(item.id, {id: 'provider:' + source + ':' + item.id, kind: 'provider', active: true, provider, title: item.name.trim().slice(0, 180),
      since, updated, status: item.status, u: origin + '/incidents/' + item.id, flights: [], runs: []});
  }
  return capped([...found.values()].sort(recent), 2);
}

// Read in the background on the tower's existing beat. Failed attempts cost the same five minutes as successful ones.
export function statusFeeds(enabled, {get = fetch, wake = () => {}, timeout = 5000} = {}) {
  const cache = [...SOURCES.keys()].filter(key => Array.isArray(enabled) && enabled.includes(key))
    .map(key => ({key, name: SOURCES.get(key)[0], next: 0, at: null, ok: null, list: []}));
  async function update(c, now) {
    c.pending = true; c.next = now + EVERY;
    try {
      const r = await get(SOURCES.get(c.key)[1] + '/api/v2/summary.json', {method: 'GET', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(timeout)});
      c.list = reports(c.key, await summary(r)); c.ok = true; c.at = now;
    } catch { c.ok = false; }
    finally { c.pending = false; wake(); }
  }
  return now => {
    const providers = [], incidents = [];
    for (const c of cache) {
      if (!c.pending && now >= c.next) void update(c, now);
      const expired = c.at !== null && now - c.at >= KEEP;
      providers.push({name: c.name, ok: expired ? false : c.ok, at: c.at});
      if (!expired) for (const x of c.list) incidents.push(c.ok ? x : {...x, active: false, stale: true});
    }
    return {providers, incidents};
  };
}
