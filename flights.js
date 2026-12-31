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

export function fromJob(job, machine, prs) {
  // its own pull requests: the ones it was seen opening, or whose branch it was seen pushing
  const heads = new Set(job.heads || []), mine = [...prs.values()].filter(p => job.prs.includes(p.key) || heads.has(p.branch) && (!job.repo || p.repo === job.repo)), out = [];
  let cur = null;
  const runs = [...job.runs].sort((a, b) => a.n - b.n);
  runs.forEach((r, i) => {
    const asked = ms(r.asked), start = r.started ? ms(r.started) : null, next = runs[i + 1];
    if (!cur) out.push(cur = {id: job.id + '@' + r.n, p: job.repo || '', n: job.title, by: agentName(job.app, r.model), machine, at: job.project, u: job.url, via: job.via || 't3', ph: []});
    cur.by = agentName(job.app, r.model);
    if (start === null || start - asked > MIN) cur.ph.push([asked, 'line', 'Waiting for its turn']);
    if (start !== null) cur.ph.push([start, 'air', cur.ph.some(p => p[1] === 'air') ? 'Back to work' : 'Took off']);
    const during = to => mine.filter(p => ms(p.created) >= cur.ph[0][0] - 5 * MIN && ms(p.created) <= to);
    if (!OVER.has(r.status)) { cur.prs = during(Infinity).map(p => p.key); if (!next) { cur.work = job.work; cur.help = job.helpers; } if (r.status === 'waiting' && start !== null) cur.ph.push([start + 1, 'line', 'Waiting on another agent']); return; }
    const done = r.done ? ms(r.done) : start ?? asked;
    if (STOPPED[r.status]) { cur.ph.push([done, 'stop', STOPPED[r.status]]); cur = null; return; }
    const own = during(done + MIN);
    cur.prs = own.map(p => p.key);
    const end = p => p.merged || p.closed ? ms(p.merged || p.closed) : Infinity, until = Math.max(...own.map(end), -Infinity);
    if (own.length && until > done) {
      // several at once: the one that ends last decides
      const last = own.reduce((a, b) => (end(b) > end(a) ? b : a)), upTo = next ? ms(next.started || next.asked) : Infinity;
      const ph = prPhases(last, done).filter(p => p[0] < upTo); cur.ph.push(...ph);
      if (ph.some(p => p[1] === 'land' || p[1] === 'stop')) cur = null;
      return;
    }
    cur.ph.push([done, 'land', own.some(p => p.merged) ? 'Finished, already merged' : 'Finished']); cur = null;
  });
  const f = out.at(-1), r = runs.at(-1);
  if (f && job.ask && !OVER.has(r.status)) { f.ph.push([Math.max(ms(job.ask.since), f.ph[0][0]), 'hold', job.ask.text]); f.asks = job.ask.kind === 'user_input' ? 'question' : 'permission'; f.ask = job.ask; }
  const own = mine.map(p => p.key); out.forEach(f => { f.ph = tidy(f.ph); f.job = job.id; f.parent = job.parent || null; f.own = own; });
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
  for (const [machine, r] of Object.entries(reports)) for (const j of r?.jobs || []) for (const f of fromJob(j, machine, prs)) { f.prs?.forEach(k => owned.add(k)); out.push(f); }
  for (const pr of prs.values()) if (!owned.has(pr.key)) { const f = fromPR(pr, now); if (f) out.push(f); }
  for (const f of out) f.links = (f.prs || []).map(k => prs.get(k)).filter(Boolean).map(p => [p.number, p.url]);
  return out;
}
export const state = f => f.ph.at(-1);
