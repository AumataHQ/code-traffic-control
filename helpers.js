// The crew report has no free text. Numbers identify rows only within this snapshot.
const MAX = 32;
const statuses = ['queued', 'working', 'waiting', 'blocked', 'unknown', 'done', 'failed', 'stopped'];
const roles = ['review', 'research', 'test', 'design', 'implementation', 'explore'];
const actions = ['start', 'command', 'test', 'edit', 'read', 'delegate', 'tool'];
const outcomes = ['ok', 'failed', 'running', 'unknown'];
const id = n => Number.isInteger(n) && n > 0 && n <= MAX ? n : 0;
const active = m => ['working', 'waiting', 'blocked', 'queued'].includes(m.status);

function activity(x, now) {
  if (!actions.includes(x.activity)) return {};
  const outcome = outcomes.includes(x.outcome) ? x.outcome : 'unknown';
  const at = Number.isSafeInteger(x.at) && x.at > 0 && x.at <= now + 300000 ? x.at : null;
  const a = {activity: x.activity, outcome, at};
  if (outcome === 'failed' && ['command', 'test', 'read', 'edit'].includes(x.activity) &&
      Number.isInteger(x.repeat) && x.repeat >= 3) a.repeat = Math.min(99, x.repeat);
  return a;
}

export function cleanCrew(value, now = Date.now()) {
  if (!Array.isArray(value?.members)) return;
  const rows = new Map(), wants = new Map([[0, id(value.waiting)]]), broken = new Set();
  for (const x of value.members.slice(0, MAX)) {
    const n = id(x?.id);
    if (!n) continue;
    if (rows.has(n)) { broken.add(n); continue; }
    const m = {id: n, parent: id(x.parent), status: statuses.includes(x.status) ? x.status : 'unknown', ...activity(x, now)};
    if (x.parent !== m.parent) broken.add(n);
    if (roles.includes(x.role)) m.role = x.role;
    rows.set(n, m);
    if (active(m)) wants.set(n, id(x.waiting));
  }
  // A broken chain can still show the individual, but can't support a dependency.
  for (const m of rows.values()) {
    let p = m, depth = 1;
    while (p?.parent && !broken.has(p.id) && depth++ < 5) p = rows.get(p.parent);
    if (!p || p.parent || broken.has(p.id)) broken.add(m.id);
  }
  const crew = {members: [...rows.values()], ...activity(value, now)};
  for (const n of broken) rows.get(n).parent = 0;
  for (const [n, target] of wants) {
    const child = rows.get(target);
    if (child && child.parent === n && !broken.has(target) && active(child)) {
      (n ? rows.get(n) : crew).waiting = target;
    }
  }
  if (value.awaited === true) crew.awaited = true;
  if (crew.members.length || crew.activity || crew.awaited) return crew;
}

// Follow the recorded lineage only. Never turn a cycle into a set of clickable parents.
function validLineage(job, jobs) {
  const seen = new Set();
  for (let j = job; j; j = jobs.get(j.parent)) {
    if (seen.has(j) || seen.size > MAX) return false;
    seen.add(j);
  }
  return true;
}

// Only the current run carries f.help, including a count of zero. Flight IDs are
// global on the page, but job IDs and their parent links belong to one machine.
export function flightCrews(reports, flights, fresh = () => true) {
  const crews = new Map(), current = new Map(), waits = new Map(), ids = new Set(), duplicates = new Set();
  const crew = f => {
    if (!crews.has(f)) crews.set(f, {members: []});
    return crews.get(f);
  };
  for (const f of flights) {
    if (ids.has(f.id)) duplicates.add(f.id);
    ids.add(f.id);
    if (f.help === undefined) continue;
    if (!current.has(f.machine)) current.set(f.machine, new Map());
    const byJob = current.get(f.machine);
    byJob.set(f.job, byJob.has(f.job) ? null : f);
  }
  for (const [machine, byJob] of current) {
    const jobs = new Map();
    for (const j of reports[machine].jobs) jobs.set(j.id, jobs.has(j.id) ? null : j);
    for (const [key, f] of byJob) {
      const c = jobs.get(key)?.crew;
      if (f && c) crews.set(f, {...c});
    }
    if (!fresh(machine)) continue;
    for (const [key, f] of byJob) {
      const j = jobs.get(key);
      // Forks and side chats also have parents. Older reporters can't distinguish them.
      if (!j?.parent || j.subagent !== true || !f) continue;
      const parent = byJob.get(j.parent), runs = jobs.get(j.parent)?.runs;
      if (!parent || !runs || f.stale || parent.stale || f.via !== 't3' || parent.via !== 't3' ||
          duplicates.has(f.id) || duplicates.has(parent.id) || !validLineage(j, jobs)) continue;
      crew(f).parent = parent.id;
      const c = crew(parent), children = c.children ??= [];
      if (children.length < MAX) children.push(f.id);
      else c.more = true;
      // A queued follow-up can sit behind the run with the outstanding wait.
      if (!j.crew?.awaited) continue;
      const run = runs.findLast(r => r.started && !r.done && r.status !== 'queued') || runs.at(-1);
      if (['running', 'waiting'].includes(run.status)) {
        waits.set(parent, waits.has(parent) ? null : f.id);
      }
    }
  }
  for (const [parent, flight] of waits) {
    const c = crews.get(parent);
    if (flight && !c.waiting) {
      c.flight = flight;
      c.children = [flight, ...c.children.filter(id => id !== flight)].slice(0, MAX);
    }
  }
  return crews;
}
