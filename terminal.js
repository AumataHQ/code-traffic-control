// The terminal: GitHub's runners, the jobs they're on, and the jobs waiting for one. No clocks, files or network in here, so it can be tested on its own.
// A stand is one runner's place, shown as a gate, and a group of them is a concourse. A runner that is thrown away after each job comes back under a new name, so the ending that changes is left off.
const MIN = 60e3, HOUR = 60 * MIN, ms = s => (s ? Date.parse(s) : null);
const DAY = 24 * HOUR;
export const RESET = 3 * MIN, KEEP = 14 * DAY, LINE = 5 * MIN, LOST = 2 * MIN, WAITED = MIN, HOSTED = 'github actions', LATER = new Set(['waiting', 'pending', 'requested']);
// GitHub writes a group's name one way in the list of runners and another in its jobs, so capitals don't count
const low = g => (g || '').toLowerCase();
export const slot = name => String(name || '').replace(/-[0-9a-f]{6,12}$/i, '') || String(name || '');
const BAD = new Set(['failure', 'timed_out', 'startup_failure']), QUIET = new Set(['cancelled', 'skipped', 'stale', 'neutral', 'action_required']);
export const failed = j => BAD.has(j.how), over = j => j.status === 'completed', going = j => j.status === 'in_progress' && !!j.runner;

// the pull request a run is for: named by GitHub, or by the merge queue's branch, or at the end of the title of what was just merged
export const pull = r => r.pull_requests?.[0]?.number || +(/^gh-readonly-queue\/.+\/pr-(\d+)-/.exec(r.head_branch || '')?.[1] || (r.event === 'push' ? /\(#(\d+)\)$/.exec(r.display_title || '')?.[1] : 0) || 0) || null;
export function job(j, r, repo) {
  // now and then GitHub leaves a job that's over marked as in progress. One with a result and an end is over.
  const status = j.status === 'completed' || j.conclusion && j.completed_at ? 'completed' : j.status === 'in_progress' ? 'in_progress' : LATER.has(j.status) ? 'waiting' : 'queued', runner = j.runner_name || null;
  return {id: j.id, repo, run: r.id, name: String(j.name || 'Job').slice(0, 200), flow: String(r.name || '').slice(0, 200), branch: String(r.head_branch || '').slice(0, 200), pr: pull(r), sha: r.head_sha || null, labels: (j.labels || []).slice(0, 20).map(l => String(l).slice(0, 80)),
    grp: j.runner_group_name || null, runner, created: ms(j.created_at), started: runner && status !== 'queued' && status !== 'waiting' ? ms(j.started_at) : null, ended: status === 'completed' ? ms(j.completed_at) : null, status, how: j.conclusion || null, held: status === 'waiting' ? 1 : 0, u: /^https:\/\//.test(j.html_url || '') ? j.html_url : null,
    event: typeof r.event === 'string' && r.event ? r.event.slice(0, 64) : null, runCreated: ms(r.created_at) || null, attempt: Number.isSafeInteger(j.run_attempt) && j.run_attempt > 0 ? j.run_attempt : null};
}

// ---- which plane a job is for: by its pull request, its branch, or the commit it was merged as. One still in the air comes first, then the last one that landed.
export function plane(j, flights, prs, up) {
  const branch = j.branch && !/^(main|master|dev|develop|staging|production)$/.test(j.branch), keys = new Set(j.pr ? [`${j.repo}#${j.pr}`] : [...prs.values()].filter(p => p.repo === j.repo && (branch ? p.branch === j.branch : p.sha && p.sha === j.sha)).map(p => p.key));
  const at = f => f.ph.at(-1)[0], best = l => l.sort((a, b) => up(b) - up(a) || at(b) - at(a))[0] || null;
  return best(flights.filter(f => f.prs?.some(k => keys.has(k)))) || (branch ? best(flights.filter(f => up(f) && f.work?.some(w => w.branch === j.branch && (!w.repo || w.repo === j.repo)))) : null);
}

// ---- how long a job usually takes. `past` is how long it took each time it worked
const nth = (a, q) => a[Math.min(a.length - 1, Math.max(0, Math.ceil(a.length * q) - 1))];
export const middle = a => { const s = [...a].sort((x, y) => x - y); return s.length ? nth(s, .5) : null; };
export const slow = a => { const s = [...a].sort((x, y) => x - y); return s.length ? nth(s, .9) : null; };
export const kind = j => JSON.stringify([j.repo, j.flow, j.name]);
export const limit = past => (past?.length >= 5 ? Math.max(2 * slow(past), middle(past) + 5 * MIN) : null);

// ---- the stands. `seen` is what the tower knows of each: {id, grp, labels, online, busy, name, last, off, first}. `at` is when GitHub last listed them, or null without the key.
export function stand(s, jobs, at) {
  const mine = jobs.filter(j => going(j) && (slot(j.runner) === s.id || j.runner === s.name)).sort((a, b) => b.started - a.started), j = mine.find(x => x.runner === s.name) || mine[0] || null;
  if (at === null) return {state: j ? 'work' : 'idle', job: j, since: j ? j.started : s.last};
  if (s.off === null) return s.busy || j && j.runner === s.name && j.started > at ? {state: 'work', job: j && j.runner === s.name ? j : null, since: j ? j.started : null} : {state: 'free', job: null, since: s.free ?? null};
  return {state: at - s.off < RESET ? 'ready' : 'gone', job: null, since: s.last};
}
// A runner that only ever came for one job isn't missed when it goes. One that has been around for an hour is.
export const missed = s => s.last - s.first >= HOUR;
// the ones worth a place on the page
// `held` has the ones their own computer says it's holding back. That only counts for one that's away.
export const seen = (slots, open, at, held = new Set()) => slots.map(s => ({...s, ...stand(s, open, at)})).map(s => (held.has(s.id) && (s.state === 'gone' || s.state === 'ready') ? {...s, state: 'held'} : s)).filter(s => s.state !== 'gone' && s.state !== 'idle' || missed(s));
const byGroup = l => { const m = new Map(); for (const s of [...l].sort((a, b) => a.id.localeCompare(b.id, 'en', {numeric: true}))) { const g = low(s.grp); if (!m.has(g)) m.set(g, []); m.get(g).push(s); } return [...m].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])); };

// ---- gate numbers. A group gets a letter and each of its runners a number, the first time they're seen, and they keep them. A runner without a known group gets a number alone.
// Once a runner has been around for an hour, its number is held for two weeks after it was last seen. `rows` is a map of id to {id, grp, letter, n, firm, at}. This changes it, and says what to save and what to drop.
const abc = i => (i < 26 ? '' : abc(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + i % 26);
export const sign = r => (r ? r.letter + r.n : null);
export function number(rows, shown, now) {
  const here = new Map(shown.map(s => [s.id, s])), save = [], drop = [];
  for (const r of [...rows.values()]) if (!here.has(r.id) && !(r.firm && now - r.at < KEEP) || here.has(r.id) && low(here.get(r.id).grp) !== r.grp) { rows.delete(r.id); drop.push(r.id); }
  for (const [g, l] of byGroup(shown)) {
    let letter = g && [...rows.values()].find(r => r.grp === g)?.letter; if (g && !letter) { const used = new Set([...rows.values()].map(r => r.letter)); let i = 0; while (used.has(abc(i))) i++; letter = abc(i); }
    const taken = new Set([...rows.values()].filter(r => r.grp === g).map(r => r.n)); let n = 1;
    for (const s of l) { const r = rows.get(s.id), firm = r?.firm || missed(s) ? 1 : 0; if (r && r.firm === firm && now - r.at < DAY) continue; if (!r) while (taken.has(n)) n++; const o = r ? {...r, firm, at: now} : {id: s.id, grp: g, letter: letter || '', n, firm, at: now}; taken.add(o.n); rows.set(s.id, o); save.push(o); }
  }
  return {save, drop: drop.filter(id => !rows.has(id))};
}

// the group a waiting job will go to: the one with a runner that has every label it asks for
const has = (s, want) => { const l = new Set(s.labels.map(x => x.toLowerCase())); return want.every(x => l.has(x.toLowerCase())); };
export const hosted = j => low(j.grp) === HOSTED || !j.grp && j.labels.some(l => /^(ubuntu|macos|windows)-/i.test(l));
export function bound(j, slots) {
  if (j.grp) return low(j.grp); if (hosted(j)) return HOSTED; if (!j.labels.length) return null;
  const n = {}; for (const s of slots) if (s.grp && has(s, j.labels)) n[low(s.grp)] = (n[low(s.grp)] || 0) + 1;
  return Object.keys(n).sort((a, b) => n[b] - n[a])[0] || null;
}

// ---- the last 24 hours, in 24 bars of a clock hour each. The last one is the hour we're in.
// `gates` is how many there are, or for each gate when it came and went, because a group can grow and shrink during the day.
export function day(jobs, gates, now) {
  const stood = Array.isArray(gates) ? gates : Array(gates).fill([-Infinity, Infinity]), count = stood.length, room = (a, b) => stood.reduce((s, [x, y]) => s + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);
  const from = Math.floor(now / HOUR) * HOUR - 23 * HOUR, ran = jobs.filter(j => j.started && (j.ended || now) > from && !(over(j) && j.ended < j.started)), done = ran.filter(j => over(j) && !QUIET.has(j.how)), waits = ran.filter(j => !j.held && j.started >= from).map(j => ({at: j.created, to: j.started, ms: Math.max(0, j.started - j.created)}));
  const spans = ran.map(j => [Math.max(from, j.started), Math.min(now, j.ended || now)]), hours = [...Array(24)].map((_, i) => ({at: from + i * HOUR, busy: 0, full: 0, wait: 0, n: 0}));
  for (const h of hours) { const end = Math.min(now, h.at + HOUR), long = room(h.at, end); for (const [a, b] of spans) h.busy += Math.max(0, Math.min(b, end) - Math.max(a, h.at)); h.busy = long ? Math.min(1, h.busy / long) : 0; }
  // how long every one of them was busy at once
  const edge = [...spans.flatMap(([a, b]) => [[a, 1, 0], [b, -1, 0]]), ...stood.flatMap(([a, b]) => [[Math.max(from, a), 0, 1], ...(b < now ? [[Math.max(from, b), 0, -1]] : [])]), [now, 0, 0]].sort((x, y) => x[0] - y[0] || x[1] - y[1] || y[2] - x[2]); let n = 0, m = 0, since = null, full = 0, peak = 0;
  for (const [t, d, g] of edge) { n += d; m += g; peak = Math.max(peak, n); if (m && n >= m && t < now) since ??= t; else if (since !== null) { full += t - since; since = null; } }
  for (const w of waits) { const h = hours[Math.floor((w.to - from) / HOUR)]; if (h) { h.n++; if (w.ms > WAITED) h.wait++; } }
  const w = waits.map(x => x.ms), busy = spans.reduce((s, [a, b]) => s + b - a, 0);
  return {done: done.length, failed: done.filter(failed).length, wait: middle(w), slow: slow(w), longest: w.length ? Math.max(...w) : null, waited: w.filter(x => x > WAITED).length, busy: count ? Math.min(1, busy / Math.max(1, room(from, now))) : null, full, peak, varied: stood.some(([a, b]) => a > from || b < now) || undefined, now: ran.filter(going).length, hours: count ? hours.map(h => ({at: h.at, busy: Math.round(h.busy * 100) / 100, n: h.n, wait: h.wait})) : null};
}

// ---- everything the page shows. `mark` says which plane a job is for, `gates` has the numbers, and `just` has the job that ended at a stand moments ago.
const END = j => (j.how === 'success' ? 'ok' : failed(j) ? 'bad' : j.how === 'cancelled' ? 'stop' : null), order = (a, b) => !a.letter - !b.letter || (a.letter || '').length - (b.letter || '').length || (a.letter || '').localeCompare(b.letter || '');
export function yard({slots, jobs, past, at, now, names = {}, mark = () => ({}), stats = null, gates = new Map(), just = new Map(), bare = [], held}) {
  const ours = Object.fromEntries(Object.entries(names).map(([k, v]) => [low(k), v])), theirs = new Map(slots.filter(s => s.grp).map(s => [low(s.grp), s.grp])), call = g => ours[g] || theirs.get(g) || g, open = jobs.filter(j => !over(j)), tell = j => ({id: j.id, n: j.name, flow: j.flow, repo: j.repo, branch: j.branch, pr: j.pr, u: j.u, on: j.runner || undefined, ...mark(j)});
  const letters = new Map([...gates.values()].filter(r => r.letter).map(r => [r.grp, r.letter])), last = s => { const x = !s.job && s.state !== 'gone' && just.get(s.id), how = x && END(x.job); return how ? {last: {...tell(x.job), how, at: x.at}} : {}; };
  const crews = byGroup(seen(slots, open, at, held)).map(([g, l]) => ({id: g, name: call(g) || 'Runners', letter: letters.get(g) || null, stands: l.sort((a, b) => (gates.get(a.id)?.n ?? 1e9) - (gates.get(b.id)?.n ?? 1e9)).map(s => { const p = s.job && past.get(kind(s.job)); return {id: s.id, gate: sign(gates.get(s.id)), state: s.state, since: s.since, ...last(s), ...(s.job ? {job: {...tell(s.job), started: s.job.started, usual: p?.length >= 3 ? middle(p) : null, long: s.job.started && limit(p) !== null && now - s.job.started > limit(p) || undefined}} : {})}; })})).sort(order);
  const line = open.filter(j => j.status === 'queued').map(j => ({...tell(j), group: bound(j, slots), labels: j.labels, since: j.created})).sort((a, b) => a.since - b.since).map(j => ({...j, crew: j.group ? call(j.group) : null, letter: letters.get(j.group) || null}));
  // the jobs on GitHub's own machines. Each gets a new machine, so there's no gate to number and none stands open.
  const away = open.filter(j => going(j) && hosted(j)).sort((a, b) => a.started - b.started || a.id - b.id).map(j => { const p = past.get(kind(j)); return {id: 'job-' + j.id, gate: null, state: 'work', since: j.started, job: {...tell(j), started: j.started, usual: p?.length >= 3 ? middle(p) : null, long: limit(p) !== null && now - j.started > limit(p) || undefined}}; });
  // runs GitHub hasn't made any jobs for. They aren't waiting for a gate, so they're kept out of the line. Every run starts like this, so it only counts after a minute.
  const early = bare.filter(r => now - r.created > WAITED).sort((a, b) => a.created - b.created).map(r => ({id: r.run, n: r.flow || 'Run', repo: r.repo, branch: r.branch, pr: r.pr, u: r.u, held: r.held, since: r.created, ...mark(r)}));
  const care = [];
  for (const c of crews) for (const s of c.stands) if (s.state === 'gone') care.push({k: 'gone', stand: s.id, gate: s.gate, crew: c.name, since: s.since});
  for (const j of line) if (!j.group && now - j.since > LOST) care.push({k: 'lost', job: j});
  for (const g of new Set(line.map(j => j.group).filter(Boolean))) { const l = line.filter(j => j.group === g); if (now - l[0].since > LINE) care.push({k: 'line', group: g, crew: g === HOSTED ? 'GitHub’s machines' : call(g), letter: letters.get(g) || null, own: g !== HOSTED, n: l.length, since: l[0].since}); }
  for (const c of crews) for (const s of c.stands) if (s.job?.long) care.push({k: 'long', stand: s.id, gate: s.gate, crew: c.name, job: s.job});
  for (const s of away) if (s.job.long) care.push({k: 'long', stand: s.id, gate: null, crew: 'GitHub’s machines', job: s.job});
  return {crews, away, line, early, care, stats: stats || tally(jobs, slots, crews, now, call)};
}
// When each gate of a group came and went. The ones that were there when the tower first saw the group are taken to have always been there.
export function stood(slots, jobs, now) {
  const start = Math.min(...slots.map(s => s.first));
  return slots.map(s => [s.first - start < 10 * MIN ? -Infinity : Math.min(s.first, ...jobs.filter(j => slot(j.runner) === s.id || j.runner === s.name).map(j => j.started)), s.off !== null && now - s.off >= RESET ? s.off : Infinity]);
}
export function tally(jobs, slots, crews, now, call = g => g) {
  const by = new Map(crews.map(c => [c.id, []])); for (const j of jobs) { if (!j.started) continue; const g = hosted(j) ? HOSTED : low(j.grp || slots.find(s => s.id === slot(j.runner) || s.name === j.runner)?.grp); if (!by.has(g)) by.set(g, []); by.get(g).push(j); }
  return [...by].map(([g, l]) => { const c = crews.find(c => c.id === g); return {id: g, name: g === HOSTED ? 'GitHub’s machines' : c?.name || call(g) || 'Runners', count: c?.stands.length || 0, own: g !== HOSTED, ...day(l, stood(slots.filter(s => c?.stands.some(x => x.id === s.id)), l, now), now)}; }).filter(s => s.count || s.done || s.now).sort((a, b) => b.own - a.own || !a.count - !b.count);
}
