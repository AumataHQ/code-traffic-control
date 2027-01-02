// Turns what T3 Code and GitHub report into flights. No clocks, files or network in here, so it can be tested on its own.
// A flight is one agent on one job: it takes off when its run starts and lands when the run finishes.
// If the agent opened a pull request, it stays up through the checks and lands when that is merged.
const OVER = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back']);
const STOPPED = {failed: 'The run failed', cancelled: 'It was cancelled', interrupted: 'It was interrupted', rolled_back: 'It was rolled back'};
const APP = {antigravity: 'Antigravity', claudeAgent: 'Claude', codex: 'Codex', cursor: 'Cursor', opencode: 'OpenCode', muse: 'Muse', grok: 'Grok', githubCopilot: 'Copilot', pi: 'Pi'};
const MODEL = [[/^claude-(\w+)-(\d+)-(\d+).*/, (m, a, b, c) => `Claude ${a[0].toUpperCase() + a.slice(1)} ${b}.${c}`], [/^gemini-(\d+)-(\w+)/, (m, a, b) => `Gemini ${a} ${b[0].toUpperCase() + b.slice(1)}`], [/^grok-/, () => 'Grok '], [/^gpt-([\d.]+)-(\w+)$/, (m, a, b) => `GPT-${a} ${b[0].toUpperCase() + b.slice(1)}`], [/^gpt-/, () => 'GPT-']];
const MAKER = {claude: 'Claude', codex: 'Codex', t3: 'T3 Code', cursor: 'Cursor', forge: 'Forge', copilot: 'Copilot', grok: 'Grok', gemini: 'Gemini'};
export const agentName = (app, model) => { for (const [r, f] of MODEL) if (r.test(model || '')) return model.replace(r, f); return model || APP[String(app).replace(/_\w+$/, '')] || app || 'Not known'; };
const ms = s => Date.parse(s), SEC = 1000, MIN = 60 * SEC;

// what a pull request has been through since `from`
function prPhases(pr, from) {
  const at = s => Math.max(from, s ? ms(s) : from), c = pr.checks || {state: 'none'}, out = [];
  if (pr.merged) return [[at(pr.merged), 'land', 'Merged']];
  if (pr.closed) return [[at(pr.closed), 'stop', 'Closed without merging']];
  if (c.state === 'none') return [[at(pr.created), 'line', pr.draft ? 'Draft pull request' : 'Pull request open, no checks']];
  out.push([at(c.started || pr.pushed || pr.created), 'check', 'Checks started']);
  if (c.state === 'pass') out.push([Math.max(out[0][0], at(c.finished)), 'line', 'Checks passed, not merged yet']);
  if (c.state === 'fail') out.push([Math.max(out[0][0], at(c.finished)), 'line', 'A check failed', 'Check failed']);
  return out;
}
const tidy = ph => ph.sort((a, b) => a[0] - b[0]).filter((p, i, a) => !i || p[1] !== a[i - 1][1] || p[2] !== a[i - 1][2]);
const REASONS = new Set(['tests', 'tool', 'waiting', 'idle']);
// Optional speedBasis: how a positive airspeed was measured. Only these exact strings pass; anything else is dropped while the valid speed stays.
const BASES = new Set(['decode', 'reply', 'api', 'recent']);
const SAMPLE_BASES = new Set(['stream', 'decode', 'visible', 'reply', 'recent', 'turn']);
const validAirspeed = speed => Number.isInteger(speed) && speed >= 0 && speed <= 100000;
// A positive speed alongside a valid sample is its legacy mirror (possibly
// rounded). Never let it outlive the sample as an untimed reading.
function dropSample(f) {
  delete f.airspeedSample;
  if (f.airspeed > 0) { delete f.airspeed; delete f.speedBasis; }
}
// Malformed optional fields are dropped independently at every boundary.
export const cleanReadings = (j, now) => {
  const o = {};
  if (validAirspeed(j?.airspeed)) o.airspeed = j.airspeed;
  if (o.airspeed > 0 && BASES.has(j?.speedBasis)) o.speedBasis = j.speedBasis;
  if (Number.isInteger(j?.linesChanged) && j.linesChanged >= 0 && j.linesChanged <= 100000000) o.linesChanged = j.linesChanged;
  if (o.airspeed === 0 && REASONS.has(j?.speedReason)) o.speedReason = j.speedReason;
  // The reporter timestamps the measurement end. A heartbeat never extends it.
  const sample = j?.airspeedSample;
  if (sample && typeof sample === 'object' && !Array.isArray(sample)) {
    const {tps, at, basis} = sample;
    if (Number.isFinite(tps) && tps > 0 && tps <= 3000 && SAMPLE_BASES.has(basis) &&
        Number.isSafeInteger(at) && at > 0) {
      if (at <= now && now - at <= (basis === 'stream' ? 15 * SEC : 2 * MIN)) o.airspeedSample = {tps, at, basis};
      else dropSample(o);
    }
  }
  return o;
};

export function fromJob(job, machine, prs, now) {
  // its own pull requests: the ones it was seen opening, or whose branch it was seen pushing
  const heads = new Set(job.heads || []), mine = [...prs.values()].filter(p => job.prs.includes(p.key) || heads.has(p.branch) && (!job.repo || p.repo === job.repo)), out = [];
  const end = p => p.merged || p.closed ? ms(p.merged || p.closed) : Infinity;
  let cur = null, left = null;
  // T3 retains cancelled queue entries. They can't stop a real flight or take its work.
  const turns = job.runs.filter(r => r.started || !OVER.has(r.status));
  const runs = (turns.length ? turns : [...job.runs]).sort((a, b) => a.n - b.n);
  runs.forEach((r, i) => {
    const asked = ms(r.asked), start = r.started ? ms(r.started) : null, next = runs[i + 1];
    if (!cur) out.push(cur = {id: job.id + '@' + r.n, p: job.repo || '', n: job.title, by: agentName(job.app, r.model), machine, at: job.project, u: job.url, via: job.via || 't3', ph: []});
    cur.by = agentName(job.app, r.model);
    if (job.local?.run === r.n) cur.local = job.local;
    // a message sent while the agent is still at work waits behind that work, and only holds the plane once it's done
    const before = runs[i - 1], free = !before ? asked : OVER.has(before.status) ? Math.max(asked, before.done ? ms(before.done) : asked) : Infinity;
    if (free < Infinity && (start === null || start - free > MIN)) cur.ph.push([free, 'line', 'Waiting for its turn']);
    if (start !== null) cur.ph.push([start, 'air', cur.ph.some(p => p[1] === 'air') ? 'Back to work' : 'Took off']);
    // a run that's cut short leaves its open pull requests behind. If the agent soon goes on, they're this flight's
    if (left) { if (cur.ph[0][0] - left.at < 60 * MIN) cur.kept = new Set(left.prs.filter(p => end(p) > cur.ph[0][0]).map(p => p.key)); left = null; }
    const kept = cur.kept, during = to => mine.filter(p => kept?.has(p.key) || ms(p.created) >= cur.ph[0][0] - 5 * MIN && ms(p.created) <= to);
    if (!OVER.has(r.status)) { cur.prs = during(Infinity).map(p => p.key); if (!next) { cur.work = job.work; cur.help = job.helpers; } if (r.status === 'waiting' && start !== null) cur.ph.push([start + 1, 'line', 'Waiting on another agent']); return; }
    const done = r.done ? ms(r.done) : start ?? asked;
    if (STOPPED[r.status]) { left = {at: done, prs: during(done + MIN).filter(p => end(p) > done)}; cur.ph.push([done, 'stop', STOPPED[r.status]]); cur = null; return; }
    const own = during(done + MIN);
    cur.prs = own.map(p => p.key);
    const until = Math.max(...own.map(end), -Infinity);
    if (own.length && until > done) {
      // several at once: the one that ends last decides. Of those still open, it's one whose checks are running, then one that failed
      const busy = p => ({pending: 2, fail: 1})[p.checks?.state] || 0, last = own.reduce((a, b) => (end(b) > end(a) || end(a) === Infinity && end(b) === Infinity && busy(b) > busy(a) ? b : a)), upTo = next ? ms(next.started || next.asked) : Infinity;
      const ph = prPhases(last, done).filter(p => p[0] < upTo); cur.ph.push(...ph);
      if (ph.some(p => p[1] === 'land' || p[1] === 'stop')) cur = null;
      return;
    }
    cur.ph.push([done, 'land', own.some(p => p.merged) ? 'Finished, already merged' : 'Finished']); cur = null;
  });
  const f = out.at(-1), r = runs.at(-1);
  if (f && r.started && OVER.has(r.status) && r.done && job.work?.some(w => w.luggage)) f.luggage = {done: ms(r.done), work: job.work};
  for (const x of out) delete x.kept;
  if (f && job.ask && !OVER.has(r.status)) { f.ph.push([Math.max(ms(job.ask.since), f.ph[0][0]), 'hold', job.ask.text]); f.asks = job.ask.kind === 'user_input' ? 'question' : 'permission'; f.ask = job.ask; }
  const own = mine.map(p => p.key); out.forEach(f => {
    f.ph = tidy(f.ph); f.job = job.id; f.parent = job.parent || null; f.own = own;
    if (job.subagent === true) f.subagent = true;
  });
  // Only the flight for the latest run carries the readings. Earlier flights
  // from the same job, and pull-request flights nobody reported, get none.
  const last = out.at(-1), lastRun = runs.at(-1);
  if (last && lastRun) {
    const got = cleanReadings(job, now), kind = last.ph.at(-1)?.[1];
    // Waiting and landing still establish zero after a reported rate expires.
    const reportedSpeed = validAirspeed(job.airspeed);
    if (kind === 'land') {
      // Known readings clear on landing instead of freezing at their last value.
      if (reportedSpeed) { last.airspeed = 0; delete last.speedBasis; }
      if (got.linesChanged !== undefined) last.linesChanged = 0;
    } else if (kind !== 'stop') {
      Object.assign(last, got);
      // A flight held for a person, queued, waiting on another agent, or kept
      // up only by its pull request is not producing output right now.
      const waiting = kind === 'hold' || kind === 'check' || OVER.has(lastRun.status) || lastRun.status === 'waiting' || !lastRun.started;
      if (waiting && reportedSpeed) { last.airspeed = 0; last.speedReason = 'waiting'; delete last.speedBasis; }
      // A tool can block output while the previous measurement still describes this run.
      if (got.airspeedSample && (waiting || !(got.airspeedSample.at >= ms(lastRun.started)) ||
          (got.airspeed === 0 && got.speedReason !== 'tool' && got.speedReason !== 'tests'))) dropSample(last);
      if (!(last.airspeed > 0)) delete last.speedBasis;
    }
  }
  return out;
}

// a pull request nobody reported. Old ones that nothing has touched for two hours are left on the ground.
export const QUIET = 120 * MIN;
export function fromPR(pr, now) {
  if (pr.author === 'dependabot' || pr.draft && !pr.merged) return null;
  const c = pr.checks || {}, touched = Math.max(...[pr.created, pr.pushed, c.started, c.finished].filter(Boolean).map(ms));
  if (!pr.merged && !pr.closed && c.state !== 'pending' && now - touched > QUIET) return null;
  const made = ms(pr.created);
  return {id: 'pr:' + pr.key, job: 'pr:' + pr.key, p: pr.repo, n: pr.title, by: MAKER[pr.branch.split('/')[0]] || 'Not known', machine: null, at: 'Pull request ' + pr.number, u: null, prs: [pr.key], ph: tidy([[made, 'check', 'Pull request opened'], ...prPhases(pr, made + 1)])};
}

export function flights(reports, prs, now) {
  const out = [], owned = new Set();
  for (const [machine, r] of Object.entries(reports)) for (const j of r?.jobs || []) for (const f of fromJob(j, machine, prs, now)) { f.prs?.forEach(k => owned.add(k)); out.push(f); }
  for (const pr of prs.values()) if (!owned.has(pr.key)) { const f = fromPR(pr, now); if (f) out.push(f); }
  for (const f of out) f.links = (f.prs || []).map(k => prs.get(k)).filter(Boolean).map(p => [p.number, p.url]);
  return out;
}
export const state = f => f.ph.at(-1);
