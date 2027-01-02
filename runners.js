// Reads GitHub's runners, workflow runs and jobs. Every request is a GET: this file has no way to write to GitHub.
// An answer that hasn't changed costs nothing: GitHub is told which copy we have, and only says "same".
import {execFile} from 'node:child_process'; import fs from 'node:fs'; import {slot, job} from './terminal.js';
import {oid} from './after.js';
const SEC = 1e3, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR, HOME = 'https://api.github.com';
const word = () => new Promise((ok, no) => execFile('gh', ['auth', 'token'], {timeout: 15e3}, (e, out) => (out?.trim() ? ok(out.trim()) : no(new Error('gh isn’t signed in')))));

// The list is scoped to one repository. Reject conflicting identities in the response, including fork heads.
const project = r => r === undefined ? undefined : typeof r?.full_name === 'string' ? r.full_name.toLowerCase() : null;
const stamp = (s, ms) => {
  if (!Number.isFinite(ms)) return false;
  const iso = new Date(ms).toISOString();
  return s === iso || s === iso.replace('.000Z', 'Z');
};
const exact = (x, repo, made, at, now) => Number.isSafeInteger(x.id) && x.id > 0 && oid(x.head_sha) &&
  /^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/.test(repo) && (x.repo === undefined || x.repo === repo) && (x.headRepo === undefined || x.headRepo === repo) &&
  typeof x.head_branch === 'string' && /^\S{1,200}$/.test(x.head_branch) &&
  typeof x.event === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(x.event) &&
  made >= now - DAY && made <= at && at <= now && stamp(x.created_at, made) && stamp(x.updated_at, at);

// base: only for the tests, and then only on this computer, so a real key can't end up anywhere else
export function reader({org, keyFile, base, runs, saw, jobs, crew, wake, log = () => {}}) {
  if (base && !/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw Error('A stand-in for GitHub has to be on this computer.');
  const pace = base ? 1 / 40 : 1; // the tests can't wait minutes
  const copies = new Map(), repos = new Map(), open = new Map(), status = {ok: true, heard: 0, error: '', key: 'none', ends: null, filling: true, left: null, low: false}; let token = null, groups = new Map(), grouped = 0, listed = 0, asked = 0, going = false, reset = 0, mine = false;
  const key = () => { try { return fs.readFileSync(keyFile, 'utf8').trim() || null; } catch { return null; } };
  async function get(url, own, trim = x => x, keep = true) {
    const auth = own || (base ? 'test' : token ??= await word()), old = copies.get(url);
    const r = await fetch((base || HOME) + url, {method: 'GET', signal: AbortSignal.timeout(25e3), headers: {accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'ctc', authorization: 'Bearer ' + auth, ...(old ? {'if-none-match': old.tag} : {})}});
    const left = r.headers.get('x-ratelimit-remaining'), ends = r.headers.get('github-authentication-token-expiration'); if (left !== null) { status.left = +left; reset = +r.headers.get('x-ratelimit-reset') * 1000 || 0; }
    if (own && ends) status.ends = Date.parse(ends.replace(' UTC', 'Z').replace(' ', 'T')) || null;
    if (r.status === 304 && old) { old.at = Date.now(); return {same: true, body: old.body}; }
    const text = await r.text(); if (!r.ok) { if (r.status === 401 && !own) token = null; let m = ''; try { m = JSON.parse(text).message; } catch {} throw Object.assign(new Error(`GitHub said ${r.status}${m ? ': ' + String(m).slice(0, 120) : ''}`), {code: r.status}); }
    const body = trim(JSON.parse(text)), tag = r.headers.get('etag'); if (tag && keep) copies.set(url, {tag, body, at: Date.now()}); return {same: false, body};
  }
  async function all(url, pick, own, keep) { const out = []; for (let p = 1; p <= 10; p++) { const l = (await get(`${url}${url.includes('?') ? '&' : '?'}per_page=100${p > 1 ? '&page=' + p : ''}`, own, pick, keep)).body; out.push(...l); if (l.length < 100) break; } return out; }
  // only the parts that are used are kept, because a day of these is a lot
  const RUN = b => (b.workflow_runs || []).map(({id, name, display_title, event, status, conclusion, head_branch, head_sha, created_at, updated_at, pull_requests, repository, head_repository, run_attempt}) => ({
    id, name, display_title, event, status, conclusion, head_branch, head_sha, created_at, updated_at, pull_requests: (pull_requests || []).map(p => ({number: p.number})),
    repo: project(repository), headRepo: project(head_repository), reran: Number.isSafeInteger(run_attempt) && run_attempt > 1}));
  const JOB = b => (b.jobs || []).map(({steps, ...j}) => j), REPO = b => b.map(r => ({full_name: r.full_name, pushed_at: r.pushed_at, off: r.archived || r.disabled, owner: r.owner?.login}));
  const each = async (l, n, f) => { const q = [...l]; await Promise.all([...Array(Math.min(n, q.length))].map(async () => { while (q.length) await f(q.shift()); })); };

  // ---- who's here. This is the only part that needs the key
  async function list(now) {
    const k = key(); if (!k) { if (status.key !== 'none') { status.key = 'none'; crew(null, now); } return; }
    try {
      const l = await all(`/orgs/${org}/actions/runners`, b => b.runners || [], k), awake = r => r.status === 'online' || r.busy, twins = l.filter(awake).map(r => slot(r.name));
      // two at once with the same start to their names are two stands, not one that came back
      const place = r => (twins.filter(x => x === slot(r.name)).length > 1 ? r.name : slot(r.name)), here = l.filter(r => awake(r) || !twins.includes(slot(r.name))), ids = here.map(r => slot(r.name));
      if (now - grouped > HOUR * pace || ids.some(i => !groups.has(i)) && now - grouped > 5 * MIN * pace) { // the list doesn't say which group a runner is in, so that's asked now and then
        grouped = now; const g = await all(`/orgs/${org}/actions/runner-groups`, b => b.runner_groups || [], k), m = new Map(); await each(g, 4, async x => { for (const r of await all(`/orgs/${org}/actions/runner-groups/${x.id}/runners`, b => b.runners || [], k)) m.set(slot(r.name), x.name); }); for (const [a, b] of m) groups.set(a, b);
      }
      status.key = 'ok'; crew(here.map(r => ({id: place(r), name: r.name, online: r.status === 'online', busy: !!r.busy, labels: (r.labels || []).map(x => String(x.name)), grp: groups.get(slot(r.name)) || null})), Date.now());
    } catch (e) { if ([401, 403, 404].includes(e.code) && !(status.left === 0)) { status.key = 'bad'; crew(null, now); } else throw e; }
  }

  // ---- which projects to look at, the ones with something going on most often
  async function projects(now) {
    let l; try { l = mine ? null : (await get(`/orgs/${org}/repos?sort=pushed&per_page=100`, null, REPO)).body; } catch (e) { if (e.code !== 404) throw e; mine = true; }
    l ??= (await get('/user/repos?affiliation=owner&sort=pushed&per_page=100', null, REPO)).body.filter(r => r.owner?.toLowerCase() === org.toLowerCase());
    for (const r of l) { if (r.off) continue; const id = r.full_name.toLowerCase(), at = Date.parse(r.pushed_at) || 0, o = repos.get(id); if (!o) repos.set(id, {id, pushed: at, ran: 0, read: 0}); else if (at > o.pushed) { o.pushed = at; o.soon = true; } }
  }
  const often = (r, now) => ([...open.values()].some(x => x.repo === r.id) || now - Math.max(r.pushed, r.ran) < 10 * MIN ? 20 * SEC : now - Math.max(r.pushed, r.ran) < 2 * DAY ? 2 * MIN : 15 * MIN);
  async function look(r, now) {
    const first = !r.read, u = `/repos/${r.id}/actions/runs`; r.soon = false;
    // after a start, or a long gap, everything since the day before. After that the newest are enough.
    let l; try { l = first || now - r.read > HOUR ? await all(`${u}?created=${encodeURIComponent('>=' + new Date(now - DAY).toISOString().slice(0, 19) + 'Z')}`, RUN, null, false) : (await get(`${u}?per_page=30`, null, RUN)).body; } catch (e) { if (![403, 404].includes(e.code) || status.left === 0) throw e; l = []; }
    r.read = now;
    // A run can appear twice as the pages move. Don't attribute cached jobs from either copy.
    const unique = new Map();
    for (const x of l) unique.set(x.id, unique.has(x.id) ? null : x);
    for (const x of l) {
      const made = Date.parse(x.created_at), at = Date.parse(x.updated_at); r.ran = Math.max(r.ran, made); if (now - Math.max(made, at) > DAY && x.status === 'completed' || now - made > 2 * DAY && x.status !== 'completed') continue;
      if (x.status === 'completed' && (x.conclusion === 'skipped' || runs.done(x.id) === x.updated_at)) {
        if (x.conclusion !== 'skipped' && unique.get(x.id) === x && exact(x, r.id, made, at, now)) runs.cached?.(r.id, x, made, at);
        open.delete(x.id); continue;
      }
      const o = open.get(x.id); open.set(x.id, {repo: r.id, run: x, read: o?.read || 0, tag: o?.tag, line: o?.line ?? true, none: o?.none, soon: o?.soon});
    }
  }
  // ---- the jobs of each run: when the run moves, when a runner starts or finishes something, and otherwise every 20 seconds while a job waits and every minute while it works
  const due = (o, now) => o.soon || o.tag !== o.run.updated_at + o.run.status || now - o.read > (o.line || status.key !== 'ok' ? 20 * SEC : MIN) * pace;
  async function detail(o, now) {
    const tag = o.run.updated_at + o.run.status; let l; o.soon = false; try { l = await all(`/repos/${o.repo}/actions/runs/${o.run.id}/jobs?filter=all`, JOB); } catch (e) { if (e.code !== 404) throw e; open.delete(o.run.id); return; }
    // one without jobs may have been called off since it was last listed, so it's asked about by itself
    if (!l.length && o.run.status !== 'completed') try { o.run = (await get(`/repos/${o.repo}/actions/runs/${o.run.id}`, null, b => RUN({workflow_runs: [b]})[0])).body; } catch (e) { if (e.code !== 404) throw e; open.delete(o.run.id); return; }
    const a = l.map(j => job(j, o.run, o.repo)), end = o.run.status === 'completed'; jobs(o.run.id, a, end ? Date.parse(o.run.updated_at) || now : null); Object.assign(o, {read: now, tag, none: !a.length, line: a.some(j => j.status === 'queued') || !a.length});
    if (end && a.every(j => j.status === 'completed')) { saw(o.run.id, o.repo, o.run.updated_at); open.delete(o.run.id); } else if (now - Date.parse(o.run.created_at) > 2 * DAY) open.delete(o.run.id);
  }
  // a runner took a job we don't know, or left one we thought it was on: look at everything open now
  const nudge = () => { asked = 0; for (const o of open.values()) o.soon = true; for (const r of repos.values()) if (Date.now() - Math.max(r.pushed, r.ran) < 2 * DAY) r.soon = true; };

  async function round() {
    if (going) return; going = true; const now = Date.now(), slack = status.left !== null && status.left < 1500 && now < reset ? 4 : 1;
    try {
      status.low = status.left !== null && status.left < 300 && now < reset; if (status.low) return;
      if (now - listed >= 15 * SEC * slack * pace - 500) { listed = now; await list(now); }
      if (now - asked >= MIN * slack * pace || !repos.size) { asked = now; await projects(now); }
      await each([...repos.values()].filter(r => r.soon || now - r.read >= often(r, now) * slack * pace - 500).sort((a, b) => b.pushed - a.pushed), 6, r => look(r, now));
      // newest first, so the page is right about now before it's right about yesterday
      await each([...open.values()].filter(o => due(o, now)).sort((a, b) => (b.run.status !== 'completed') - (a.run.status !== 'completed') || Date.parse(b.run.created_at) - Date.parse(a.run.created_at)), 6, async o => { if (status.left !== null && status.left < 300 && Date.now() < reset) return; await detail(o, now); wake(); });
      status.filling = [...open.values()].some(o => !o.read && o.run.status === 'completed'); Object.assign(status, {ok: true, heard: Date.now(), error: ''});
    } catch (e) { const m = e.name === 'TimeoutError' || e instanceof TypeError ? 'It didn’t answer' : e.message; if (status.ok) log(m); Object.assign(status, {ok: false, error: m}); }
    finally { going = false; for (const [k, c] of copies) if (Date.now() - c.at > HOUR) copies.delete(k); wake(); }
  }
  // runs that are waiting without a single job. `held` is one that waits for another run or a person, not for GitHub
  const bare = () => [...open.values()].filter(o => o.none && o.run.status !== 'completed').map(o => { const j = job({}, o.run, o.repo); return {run: o.run.id, repo: o.repo, flow: j.flow, branch: j.branch, pr: j.pr, sha: j.sha, event: j.event, runCreated: j.runCreated, held: ['pending', 'waiting'].includes(o.run.status), created: j.runCreated, u: `https://github.com/${o.repo}/actions/runs/${o.run.id}`}; });
  const beat = base ? 400 : 5 * SEC; return {status, nudge, bare, start() { round(); setInterval(round, beat).unref(); }, round};
}
