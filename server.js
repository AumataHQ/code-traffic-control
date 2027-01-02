// The tower: listens to the reporters, reads GitHub, and shows the result to the devices on its list.
// Listed viewers can answer an open question and, when enabled, request cleanup of confirmed lost luggage.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import {createHash} from 'node:crypto'; import {DatabaseSync} from 'node:sqlite';
import {weather, statusFeeds} from './weather.js';
import {holder} from './held.js'; import {flights, state, cleanReadings} from './flights.js'; import * as github from './github.js'; import {afterLanding, savedLandings} from './after.js'; import {guess, begun, moved, lateAfter} from './eta.js'; import {clashes, crowded} from './clash.js'; import {pool, gauge, order} from './fuel.js'; import {localFuel, mappedSources} from './fuel-local.js'; import {codes, next, letter, MINE} from './sign.js'; import {slot as spot, yard, plane, kind, over as ended, failed, hosted, seen as inView, number} from './terminal.js'; import {reader} from './runners.js';
import {clearance, cleanLocal} from './clearance.js';
import {cleanupQueue} from './cleanup.js';
import {startUsage, validFuel, backupTrouble} from './usage-store.js';
import {startMeter} from './usage-meter.js';
import {collectLocal, startRefresh} from './usage-refresh.js';

const HOME = os.homedir(), DIR = import.meta.dirname, env = process.env;
const CONFIG = env.MEISTERMOTO_CONFIG || HOME + '/.config/meistermoto/config.json'; if (!fs.existsSync(CONFIG)) { console.error(`The tower isn’t set up yet: there are no settings at ${CONFIG}\nRun  node setup.js  first.`); process.exit(1); }
const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const DATA = env.MEISTERMOTO_DATA || HOME + '/.local/share/meistermoto'; fs.mkdirSync(DATA, {recursive: true, mode: 0o700});
const PORT = +(env.MEISTERMOTO_PORT || cfg.port), QUIET = 45e3, DAY = 864e5;

// ---- memory
const db = new DatabaseSync(DATA + '/tower.db');
db.exec(`pragma journal_mode=wal; pragma busy_timeout=3000;
create table if not exists machine(id text primary key, heard integer, report text);
create table if not exists pull(key text primary key, json text, updated integer);
create table if not exists repo(id text primary key, color integer, first integer);
create table if not exists flight(id text primary key, repo text, name text, agent text, machine text, took_off integer, ended integer, how text, json text, updated integer);
create table if not exists eta(id text primary key, due integer, made integer, n integer, source text, held integer, since integer);
create table if not exists answer(id text primary key, flight text, job text, machine text, ask text, device text, said text, body text, at integer, state text, error text, done integer);
create table if not exists ask_alias(machine text, job text, new_id text, old_id text, primary key(machine, job, new_id));
create table if not exists touched(key text primary key, repo text, at integer, files text);
create table if not exists clash(id text, began integer, kind text, place text, names text, files text, same integer, ended integer, how text, useful integer, marked integer, device text, primary key(id, began));
create table if not exists fuel(tank text, part text, at integer, left real, resets integer, primary key(tank, part, at));
create table if not exists callsign(flight text primary key, machine text, job text, n integer, letter text, at integer);
create table if not exists job(id integer primary key, repo text, run integer, name text, flow text, branch text, pr integer, sha text, labels text, grp text, runner text, created integer, started integer, ended integer, status text, how text, held integer, u text);
create table if not exists run(id integer primary key, repo text, updated text, at integer);
create table if not exists stand(id text primary key, grp text, labels text, name text, first integer, last integer, off integer);
create table if not exists gate(id text primary key, grp text, letter text, n integer, firm integer, at integer);
create index if not exists job_created on job(created);
create index if not exists callsign_n on callsign(machine, n);
create index if not exists flight_repo on flight(repo, ended);`);
for (const c of ['late', 'likely', 'slow']) if (!db.prepare('pragma table_info(eta)').all().some(x => x.name === c)) db.exec(`alter table eta add column ${c} integer`);
const put = {
  machine: db.prepare('insert into machine values(?,?,?) on conflict(id) do update set heard=excluded.heard, report=excluded.report'),
  heard: db.prepare('update machine set heard=? where id=?'), pull: db.prepare('insert into pull values(?,?,?) on conflict(key) do update set json=excluded.json, updated=excluded.updated'),
  repo: db.prepare('insert or ignore into repo values(?,?,?)'),
  eta: db.prepare('insert into eta(id,due,made,n,source,held,since,late,likely,slow) values(?,?,?,?,?,?,?,?,?,?) on conflict(id) do update set due=excluded.due, made=excluded.made, n=excluded.n, source=excluded.source, held=excluded.held, since=excluded.since, late=excluded.late, likely=excluded.likely, slow=excluded.slow'),
  answer: db.prepare('insert into answer values(?,?,?,?,?,?,?,?,?,?,?,?) on conflict(id) do update set ask=excluded.ask, state=excluded.state, error=excluded.error, done=excluded.done'),
  touched: db.prepare('insert into touched values(?,?,?,?) on conflict(key) do update set files=excluded.files'),
  clash: db.prepare('insert into clash values(?,?,?,?,?,?,?,?,?,?,?,?) on conflict(id,began) do update set kind=excluded.kind, names=excluded.names, files=excluded.files, same=excluded.same, ended=excluded.ended, how=excluded.how, useful=excluded.useful, marked=excluded.marked, device=excluded.device'),
  flight: db.prepare('insert into flight values(?,?,?,?,?,?,?,?,?,?) on conflict(id) do update set repo=excluded.repo,name=excluded.name,agent=excluded.agent,took_off=excluded.took_off,ended=excluded.ended,how=excluded.how,json=excluded.json,updated=excluded.updated')};
const code = codes(cfg.machines), machines = {}, reports = {}, prs = new Map(), repos = {};
for (const id in cfg.machines) machines[id] = {id, name: cfg.machines[id].name, code: code[id], heard: 0, ok: true, error: '', cant: []};
for (const r of db.prepare('select * from machine').all()) if (machines[r.id]) {
  const report = reports[r.id] = JSON.parse(r.report);
  Object.assign(machines[r.id], {heard: r.heard, ok: report.ok !== false, cant: report.cant || []});
}
for (const r of db.prepare('select json from pull where updated>?').all(Date.now() - 2 * DAY)) { const p = JSON.parse(r.json); prs.set(p.key, p); }
for (const r of db.prepare('select id,color from repo').all()) repos[r.id] = r.color;

// ---- ETAs, from what landed in the last three weeks. likely is the ETA now. due is the first one, kept as it was made, so early and late mean something. None of them count the time it waited for a person.
const etas = new Map(), past = new Map(), PAST = 21 * DAY; let ranked = null;
const learn = (f, end, held = 0) => { const a = begun(f), took = end - a - held; if (a === null || !(took >= 0)) return; const o = past.get(f.id); if (o?.took === took && o.end === end) return; past.set(f.id, {id: f.id, p: f.p, via: f.via || (f.machine ? 't3' : ''), by: f.by, machine: f.machine, took, end}); ranked = null; };
for (const r of db.prepare('select * from eta').all()) etas.set(r.id, {...r});
for (const r of db.prepare("select id,machine,ended,json from flight where how='land' and ended>?").all(Date.now() - PAST)) if (r.machine) learn({...JSON.parse(r.json), machine: r.machine}, r.ended, etas.get(r.id)?.held || 0);
const learnPR = p => { if (p.merged && !p.draft && p.author !== 'dependabot') learn({id: 'pr:' + p.key, p: p.repo, by: '', machine: null, ph: [[Date.parse(p.created), 'check']]}, Date.parse(p.merged)); };
for (const r of db.prepare('select json from pull where updated>?').all(Date.now() - PAST)) learnPR(JSON.parse(r.json));
function promise(f, now) {
  const s = state(f), up = !['land', 'stop'].includes(s[1]), a = begun(f); let e = etas.get(f.id);
  if (!e) {
    if (s[1] === 'land') learn(f, s[0]);
    if (!up || a === null) return null;
    etas.set(f.id, e = {id: f.id, due: null, made: now, n: 0, source: '', held: 0, since: null, late: null, likely: null, slow: null}); keepEta(e);
  }
  // the clock stops while it waits for a person
  if (s[1] === 'hold' && !e.since) { e.since = Math.round(s[0]); keepEta(e); }
  if (s[1] !== 'hold' && e.since) { e.held += Math.max(0, (up ? now : Math.min(now, s[0])) - e.since); e.since = null; keepEta(e); }
  if (s[1] === 'land') learn(f, s[0], e.held);
  // worked out again as it flies, but not while it waits for a person or its machine is quiet
  if (up && a !== null && !e.since && !(f.machine && now - machines[f.machine].heard > QUIET)) {
    ranked ??= [...past.values()].sort((x, y) => x.end - y.end); const at = now - e.held, g = guess(f, ranked, Math.max(0, at - a));
    if (g ? moved(e.likely, a + g.ms, at) || at >= e.slow : e.likely !== null) {
      Object.assign(e, g ? {likely: Math.round(a + g.ms), slow: Math.round(a + g.slow), n: g.n, source: g.from} : {likely: null, slow: null});
      if (g && e.due === null) Object.assign(e, {due: e.likely, made: now, late: Math.round(lateAfter(e.likely, e.slow))}); keepEta(e);
    }
  }
  return e;
}
const keepEta = e => put.eta.run(e.id, e.due, e.made, e.n, e.source, Math.round(e.held), e.since, e.late, e.likely, e.slow);

// ---- one color per repo, kept for good. Orange and yellow are left out: they mean "needs you" and "careful".
export const COLORS = ['#4ea4ff', '#76dd63', '#ab8fff', '#28d3c6', '#ff70b8', '#e9e4d8', '#7f8cff', '#b9e86b', '#d9a0ff', '#8fd8ff', '#e08a8a', '#9fb0c3'];
function color(id, busy) {
  if (repos[id] === undefined) {
    const n = COLORS.map((_, i) => [busy.filter(r => repos[r] === i).length, Object.values(repos).filter(c => c === i).length, i]).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    repos[id] = n[0][2]; put.repo.run(id, repos[id], Date.now());
  }
  return COLORS[repos[id]];
}

// ---- callsigns. A number is given at takeoff, and a session keeps its number from one flight to the next. Once given, a flight's callsign never changes.
const signs = new Map(), numbers = {}; // by flight, and for each machine: who holds each number, and the last one given
const keepSign = db.prepare('insert into callsign values(?,?,?,?,?,?)');
const sign = r => { signs.set(r.flight, r); const m = numbers[r.machine] ??= {held: new Map(), jobs: new Map(), last: 0}; if (m.jobs.get(r.job) !== r.n) m.last = r.n; m.held.set(r.n, r.job); m.jobs.set(r.job, r.n); };
for (const r of db.prepare('select * from callsign order by rowid').all()) sign({...r});
const over = f => { const s = state(f); return ['land', 'stop'].includes(s[1]) ? s[0] : Infinity; };
function callsign(f, all) {
  if (!f.machine) return `${MINE} ${f.id.split('#').pop()}`;
  let r = signs.get(f.id);
  if (!r) {
    const m = numbers[f.machine], kept = m?.jobs.get(f.job), busy = new Set(all.filter(g => g.machine === f.machine).map(g => m?.jobs.get(g.job)));
    const n = kept && m.held.get(kept) === f.job ? kept : next(m?.last, busy) ?? kept ?? 100, beside = all.filter(g => g !== f && g.job === f.job && g.machine === f.machine && over(g) > f.ph[0][0] && over(f) > g.ph[0][0]);
    r = {flight: f.id, machine: f.machine, job: f.job, n, letter: letter(new Set(beside.map(g => signs.get(g.id)).filter(x => x?.n === n).map(x => x.letter))), at: Date.now()}; keepSign.run(r.flight, r.machine, r.job, r.n, r.letter, r.at); sign(r);
  }
  return `${code[f.machine]} ${r.n}${r.letter}`;
}

// ---- answers. A reply to the question an agent is asking right now, from a listed phone or computer.
// Each machine collects its own. An answer is kept on record with the device it came from, and goes out for ten minutes at most.
const answers = new Map(), place = new Map(), WAIT = 10 * 60e3, onWay = a => a.state === 'wait' || a.state === 'sent';
for (const r of db.prepare('select * from answer where at>? order by at').all(Date.now() - 2 * DAY)) answers.set(r.id, {...r});
// The one question-ID format transition, recorded when it is validated: a tagged new ID
// keeps its pre-upgrade ID as an internal alias, so briefing keeps the item it already had.
const askAlias = new Map(db.prepare('select * from ask_alias').all().map(r => [`${r.machine}\0${r.job}\0${r.new_id}`, r.old_id]));
const putAlias = db.prepare('insert or ignore into ask_alias values(?,?,?,?)');
const mark = (a, state, error = '') => { answers.set(a.id, a); Object.assign(a, {state, error, done: onWay({state}) ? null : Date.now()}); put.answer.run(a.id, a.flight, a.job, a.machine, a.ask, a.device, a.said, a.body, a.at, a.state, a.error, a.done); };
const collect = id => [...answers.values()].filter(a => a.machine === id && onWay(a) && Date.now() - a.at < WAIT).map(a => { if (a.state === 'wait') mark(a, 'sent'); return {id: a.id, job: a.job, ask: a.ask, answers: JSON.parse(a.body)}; });
const results = (id, l) => { for (const r of l || []) { const a = answers.get(r.id); if (a?.machine === id && onWay(a)) mark(a, r.ok ? 'done' : 'failed', r.ok ? '' : text(r.error) || 'It didn’t get through.'); } };
const expire = now => { for (const [k, a] of answers) { if (onWay(a) && now - a.at >= WAIT) mark(a, 'failed', `${machines[a.machine]?.name || 'That machine'} didn’t pick it up in time.`); if (now - a.at > 2 * DAY) answers.delete(k); } };
function give(device, m) { // returns why not, or nothing when it's on its way
  const f = JSON.parse(sent.get(String(m.flight)) || 'null'), at = place.get(String(m.flight)), k = f?.ask;
  if (!k || !at || k.id !== m.ask) return 'That question is already closed.';
  if (!k.can) return 'This one can’t be answered from here.';
  if (f.stale) return `${f.on} has gone quiet, so an answer can’t reach it.`;
  if ([...answers.values()].some(a => a.ask === k.id && a.machine === at.machine && a.state !== 'failed')) return 'It already has an answer.';
  const said = [], body = [];
  for (const [i, x] of k.qs.entries()) {
    const g = m.answers?.[i] || {}, say = typeof g.say === 'string' ? g.say.trim() : '', pick = Array.isArray(g.pick) ? [...new Set(g.pick)] : [];
    if (say) { if (!x.free || say.length > 4000) return 'That answer can’t be sent.'; said.push(say); body.push({say}); }
    else { if (!pick.length || pick.length > 1 && !x.multi || pick.some(n => !Number.isInteger(n) || !x.options[n])) return 'Choose an answer first.'; said.push(pick.sort((a, b) => a - b).map(n => x.options[n].label).join(', ')); body.push({pick}); }
  }
  mark({id: crypto.randomUUID(), flight: f.id, job: at.job, machine: at.machine, ask: k.id, device, said: said.join('. ').slice(0, 600), body: JSON.stringify(body), at: Date.now()}, 'wait'); console.log(`answer to ${f.id} from ${device}`); wake();
}

// ---- collisions: two agents changing the same files. It only warns, and only here: no agent is told, and nothing is held.
// Each warning is kept, with when it began, how it ended, and whether it was marked useful, so a week of them can be judged.
const crowd = new Map(), warned = new Map(), AGAIN = 10 * 60e3; let hot = [];
const learnCrowd = repo => crowd.set(repo, crowded(db.prepare('select files from touched where repo=? order by at desc limit 40').all(repo).map(r => JSON.parse(r.files))));
const touch = l => { const s = new Set(); for (const p of l) if (p.files?.length) { put.touched.run(p.key, p.repo, p.at ?? Date.parse(p.created), JSON.stringify(p.files)); s.add(p.repo); } s.forEach(learnCrowd); };
for (const r of db.prepare('select distinct repo from touched').all()) learnCrowd(r.repo);
for (const r of db.prepare('select * from clash where ended is null or ended>?').all(Date.now() - AGAIN)) warned.set(r.id, {...r, names: JSON.parse(r.names), files: JSON.parse(r.files)});
const keepClash = c => put.clash.run(c.id, c.began, c.kind, c.place, JSON.stringify(c.names), JSON.stringify(c.files), +!!c.same, c.ended, c.how, c.useful, c.marked, c.device);
function warn(all, now) {
  const by = new Map(all.map(f => [f.id, f])), up = all.filter(f => !['land', 'stop'].includes(state(f)[1])), found = clashes(up, prs, crowd), ids = new Set(found.map(c => c.id));
  for (const c of found) {
    const old = warned.get(c.id), p = c.pr && prs.get(c.pr), w = {began: now, useful: null, marked: null, device: null, ...old, ...c, names: [c.a, c.b].map(x => by.get(x)?.n || p?.title || ''), ended: null, how: null, jobs: [c.a, c.b]};
    const was = old && JSON.stringify([old.kind, old.names, old.files, !!old.same, old.ended]); warned.set(c.id, w); if (was !== JSON.stringify([w.kind, w.names, w.files, !!w.same, w.ended])) keepClash(w);
  }
  for (const [id, c] of warned) if (!ids.has(id)) {
    if (!c.ended) { const s = (c.jobs || []).map(x => by.get(x)).filter(Boolean).map(f => state(f)[1]); c.ended = now; c.how = s.includes('stop') ? 'stopped' : s.includes('land') ? 'landed' : 'cleared'; keepClash(c); }
    else if (now - c.ended > AGAIN) warned.delete(id);
  }
  hot = found.map(c => { const w = warned.get(c.id), p = c.pr && prs.get(c.pr); return {id: c.id, p: by.get(c.a).p, kind: c.kind, a: c.a, b: c.b, files: c.files.slice(0, 40), n: c.files.length, same: c.same, began: w.began, useful: w.useful === null ? null : !!w.useful, ...(p ? {pr: {n: p.title, u: p.url, k: p.number, at: Date.parse(p.merged)}} : {})}; });
}
function judge(device, m) { // your verdict on a warning, or on several that belong together. Returns why not, or nothing.
  const l = (Array.isArray(m.ids) ? m.ids : []).slice(0, 60).map(i => warned.get(String(i))).filter(Boolean); if (!l.length) return 'That warning is already closed.'; if (![true, false, null].includes(m.useful)) return 'The tower couldn’t read that.';
  for (const c of l) { Object.assign(c, m.useful === null ? {useful: null, marked: null, device: null} : {useful: +m.useful, marked: Date.now(), device}); keepClash(c); } wake();
}

// ---- fuel: what's left of each subscription. Every change is kept for three weeks, to work out the pace.
const burnt = new Map(), keepFuel = db.prepare('insert or ignore into fuel values(?,?,?,?,?)'), slot = (a, b) => a + '|' + b;
// Only the limit's name goes into usage, never the account name or credits.
const bars = (t, seen) => t.limits.map(l => ({app: t.app, tank: t.id, part: l.id, name: l.name, scoped: l.part,
  mins: l.mins, left: l.precise ?? l.left, resets: l.resets, read: l.observed ?? l.read, seen, plan: null}));
const cutoff = Date.now() - PAST;
const {lastFuel} = db.prepare('select coalesce(max(rowid),0) lastFuel from fuel').get();
const usage = startUsage(DATA, lastFuel, () => Object.values(reports).flatMap(r => (r.fuel || []).flatMap(t => bars(t, null))), () => {
  db.function('valid_fuel', validFuel);
  db.prepare('delete from fuel where at<? and rowid<=? and valid_fuel(tank,part,at,left,resets)').run(cutoff, lastFuel);
  const {n} = db.prepare('select count(*) n from fuel where at<? and rowid<=?').get(cutoff, lastFuel);
  if (n) console.error('usage InvalidFuel', n);
});
for (const r of db.prepare('select * from fuel where at>=? order by at').all(cutoff)) { const k = slot(r.tank, r.part); burnt.set(k, [...(burnt.get(k) || []), {at: r.at, left: r.left, resets: r.resets}]); }
let tanks = [];
function fill(now) {
  tanks = pool(Object.values(reports).flatMap(r => r.fuel || [])).filter(t => now - t.read < 14 * DAY);
  for (const t of tanks) for (const l of t.limits) {
    const k = slot(t.id, l.id), a = burnt.get(k) || [], o = a.at(-1); if (o && (l.read <= o.at || o.left === l.left && Math.abs((o.resets || 0) - (l.resets || 0)) < 10 * 60e3)) continue;
    a.push({at: l.read, left: l.left, resets: l.resets}); burnt.set(k, a.filter(p => now - p.at < 8 * DAY)); keepFuel.run(t.id, l.id, l.read, l.left, l.resets);
  }
}
// What a full plan is worth, worked out in a process of its own. Without an answer there's just no line.
let worth = {};
startMeter(DATA, [...new Set([...Object.keys(cfg.machines), ...Object.keys(cfg.meters || {})])], w => { worth = w; wake(); });
// Optional read-only local quota bridge (off unless MEISTERMOTO_FUEL_DIR is set): its tanks join the gauges at status time only, never the tower's fuel history or usage records.
const local = localFuel(env.MEISTERMOTO_FUEL_DIR);
const localConfigured = !!mappedSources(env.MEISTERMOTO_FUEL_DIR)?.size;
// A reporter pulls one idempotent request on its normal heartbeat. Only
// wait for reporters that announced support in a full report.
let pendingFuel;
const fuelReporters = now => Object.keys(reports).filter(id => machines[id].checksFuel && machines[id].ok && now - machines[id].heard <= QUIET);
function checkReporters(since) {
  const waiting = new Set(fuelReporters(since));
  if (!waiting.size) return null;
  return new Promise(resolve => {
    let fresh = true;
    const done = () => {
      clearTimeout(timeout);
      pendingFuel = null;
      resolve(!waiting.size && fresh);
    };
    const timeout = setTimeout(done, 60000);
    pendingFuel = (id, r, reply) => {
      if (!waiting.has(id)) return;
      if (r.fuelCheck !== since || r.same) { reply.refreshFuel = since; return; }
      waiting.delete(id);
      fresh &&= reports[id].fuel.some(t => t.read >= since);
      if (!waiting.size) done();
    };
  });
}
const refresh = startRefresh({
  collect: since => collectLocal(env.MEISTERMOTO_FUEL_DIR, local, since),
  reporters: checkReporters, changed: () => wake()
});
const fuel = now => {
  const seen = new Set(tanks.map(t => t.id));
  // Local tanks are read-only and separate: their ids derive only from the safe label, and a local tank never shadows a reported one.
  // Nothing from them is written to tower or accounting records; they carry no pace estimate (no local history is kept).
  const extra = local().filter(t => !seen.has(t.id) && now - t.read < 14 * DAY);
  return order([...tanks.map(t => ({...gauge(t, (a, b) => burnt.get(slot(a, b)) || [], now), ...(Object.hasOwn(worth, t.id) ? {worth: worth[t.id]} : {})})),
    ...extra.map(t => gauge(t, () => [], now))].filter(t => now - t.read < 14 * DAY));
};

// agents seen in the last day or so whose app doesn't say what's left
const DARK = [[/cursor/i, 'Cursor'], [/muse/i, 'Muse'], [/grok/i, 'Grok'], [/opencode/i, 'OpenCode'], [/copilot/i, 'Copilot']];
const dark = () => { const a = Object.values(reports).flatMap(r => r.jobs.map(j => j.app || '')); return DARK.filter(([r]) => a.some(x => r.test(x))).map(d => d[1]); };

// ---- the terminal: GitHub's runners, what each is doing, and the jobs waiting for one. Only read, never changed.
// The list of runners needs a key of its own, in runners.key beside the settings. Without one, a runner is only known while it's on a job.
const stands = new Map(), jobs = new Map(), lengths = new Map(), done = new Map(), gates = new Map(), just = new Map(), HOURS = 36e5, SHOWN = 12e3; let roll = null, counted = {at: 0};
const keepJob = db.prepare('insert or replace into job values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'), keepRun = db.prepare('insert or replace into run values(?,?,?,?)'), keepStand = db.prepare('insert or replace into stand values(?,?,?,?,?,?,?)'), dropStand = db.prepare('delete from stand where id=?'), keepGate = db.prepare('insert or replace into gate values(?,?,?,?,?,?)'), dropGate = db.prepare('delete from gate where id=?');
for (const r of db.prepare('select * from gate').all()) gates.set(r.id, {...r});
// Keep the job table compatible with older towers, which insert all 18 columns by position.
db.exec('create table if not exists job_meta(id integer primary key, event text, runCreated integer, attempt integer)');
const keepMeta = db.prepare('insert or replace into job_meta(id,event,runCreated,attempt) values(?,?,?,?)');
const saveJob = j => {
  keepJob.run(j.id, j.repo, j.run, j.name, j.flow, j.branch, j.pr, j.sha, JSON.stringify(j.labels), j.grp, j.runner, j.created, j.started, j.ended, j.status, j.how, j.held, j.u);
  keepMeta.run(j.id, j.event, j.runCreated, j.attempt);
};
const sweep = () => {
  const now = Date.now(); db.prepare('delete from job where created<?').run(now - PAST);
  db.exec('delete from job_meta where not exists (select 1 from job where job.id=job_meta.id)');
  db.prepare('delete from run where at<?').run(now - 4 * DAY); for (const [k, r] of done) if (now - r.at > 4 * DAY) done.delete(k);
};
const timed = j => { if (ended(j) && j.how === 'success' && j.started && j.ended >= j.started) lengths.set(kind(j), [...(lengths.get(kind(j)) || []), j.ended - j.started].slice(-40)); };
sweep(); setInterval(sweep, 6 * HOURS).unref();
for (const r of db.prepare('select * from run').all()) done.set(r.id, r);
for (const r of db.prepare('select job.*, event, runCreated, attempt from job left join job_meta using(id) order by ended').all()) {
  const j = {...r, labels: JSON.parse(r.labels)}; timed(j);
  if (!ended(j) || j.ended > Date.now() - 26 * HOURS) jobs.set(j.id, {...j, seen: Date.now()});
  // Index every sibling of a saved run, even if a missing end time kept one out of memory.
  const run = done.get(j.run);
  if (run) (run.cached ??= []).push(j.id);
}
for (const r of db.prepare('select * from stand').all()) stands.set(r.id, {...r, labels: JSON.parse(r.labels), busy: false, free: null, kept: 0});
const saveStand = s => { s.kept = Date.now(); keepStand.run(s.id, s.grp, JSON.stringify(s.labels), s.name, s.first, s.last, s.off); };
const ground = !env.MEISTERMOTO_NO_GITHUB || env.MEISTERMOTO_API ? reader({
  org: cfg.org, keyFile: path.join(path.dirname(CONFIG), 'runners.key'), base: env.MEISTERMOTO_API, wake: () => wake(), log: m => console.error('runners:', m),
  runs: {
    done: id => done.get(id)?.updated,
    cached(repo, x, runCreated, updated) {
      const run = done.get(x.id);
      if (!run?.cached || run.repo !== repo) return;
      // Validate the whole run first. Dropping even one failed sibling could turn the rest into a pass.
      const missing = [];
      for (const id of run.cached) {
        const j = jobs.get(id);
        if (!j || !Number.isSafeInteger(id) || id <= 0 || !ended(j) || j.repo !== repo || j.run !== x.id || j.sha !== x.head_sha || j.branch !== x.head_branch) return;
        if (j.event !== null && j.event !== x.event || j.runCreated !== null && j.runCreated !== runCreated) return;
        const start = j.started ?? j.created;
        if (![j.created, start, j.ended].every(Number.isSafeInteger) || !(runCreated <= j.created && j.created <= start && start <= j.ended && j.ended <= updated)) return;
        // A successful rerun can't tell us which attempt an unnumbered failure belongs to.
        if (x.reran && x.conclusion === 'success' && failed(j) && j.attempt === null) return;
        if (j.event === null || j.runCreated === null) missing.push(j);
      }
      if (missing.length) {
        db.exec('begin');
        try {
          for (const j of missing) if (!keepMeta.run(j.id, x.event, runCreated, j.attempt).changes) throw Error('A job was not saved');
          db.exec('commit');
        } catch (e) {
          db.exec('rollback'); console.error('job_meta:', e.message); return;
        }
        for (const j of missing) Object.assign(j, {event: x.event, runCreated});
      }
      delete run.cached;
    }
  },
  saw: (id, repo, updated) => { const at = Date.now(); done.set(id, {repo, updated, at}); keepRun.run(id, repo, updated, at); },
  jobs(run, list, end) {
    const now = Date.now(), here = new Set(list.map(j => j.id));
    for (const j of list) {
      if (j.how === 'skipped') { jobs.delete(j.id); continue; }
      const old = jobs.get(j.id), g = j.runner && !hosted(j) && stands.get(spot(j.runner)); if (old?.held) j.held = 1; if (g && j.grp && !g.grp) { g.grp = j.grp; saveStand(g); }
      if (old) { j.event ??= old.event; j.runCreated ??= old.runCreated; j.attempt ??= old.attempt; }
      if (old && !ended(old) && ended(j) && j.runner && !hosted(j)) { just.set(spot(j.runner), {job: j, at: now}); setTimeout(wake, SHOWN + 100).unref(); } // its gate shows how it went for a moment
      if (JSON.stringify({...j, seen: 0}) !== JSON.stringify({...old, seen: 0})) { saveJob(j); if (!old || !ended(old)) timed(j); }
      jobs.set(j.id, {...j, seen: now}); if (roll === null && j.started && !hosted(j)) came(j);
    }
    // a job GitHub no longer lists is over
    for (const j of [...jobs.values()]) if (j.run === run && !ended(j) && !here.has(j.id)) { Object.assign(j, {status: 'completed', ended: end || now, how: 'cancelled'}); saveJob(j); }
  },
  crew(list, at) {
    if (!list) { roll = null; for (const j of jobs.values()) if (j.started && !hosted(j)) came(j); return; }
    const first = roll === null, here = new Set(list.map(r => r.id)); let moved = false; roll = at;
    for (const r of list) {
      const s = stands.get(r.id) || {id: r.id, grp: null, first: at, last: at, off: null, free: null, busy: false, kept: 0}, was = JSON.stringify([s.name, s.busy, s.off === null]); stands.set(r.id, s);
      if (s.busy && !r.busy) s.free = at; Object.assign(s, {name: r.name, labels: r.labels, busy: r.busy, grp: r.grp || s.grp}); if (r.online || r.busy) { s.last = at; s.off = null; } else s.off ??= at;
      if (was !== JSON.stringify([s.name, s.busy, s.off === null])) { moved = true; saveStand(s); } else if (at - s.kept > 60e3) saveStand(s);
    }
    for (const s of [...stands.values()]) if (!here.has(s.id)) { if (at - s.last > 2 * DAY) { stands.delete(s.id); dropStand.run(s.id); } else if (s.off === null || s.busy) { s.off ??= at; s.busy = false; moved = true; saveStand(s); } }
    if (moved && !first) ground.nudge();
  }}) : null;
// a runner known only from a job it did
function came(j) { const id = spot(j.runner), at = j.ended || Date.now(), s = stands.get(id) || {id, grp: null, labels: j.labels, name: j.runner, first: j.started, last: at, off: null, free: null, busy: false, kept: 0}; if (at >= s.last) s.name = j.runner; s.first = Math.min(s.first, j.started); s.last = Math.max(s.last, at); s.off = null; s.grp = j.grp || s.grp; stands.set(id, s); }
const holds = cfg.hold && ground ? holder(cfg.hold, {missing: start => roll !== null && [...stands.values()].some(s => s.off !== null && s.id.startsWith(start)), wake: () => wake(), log: m => console.error('runners:', m), every: env.MEISTERMOTO_API ? 300 : 20e3}) : null;
const feeds = statusFeeds(env.MEISTERMOTO_NO_GITHUB || env.MEISTERMOTO_API ? [] : cfg.weather?.providers, {wake: () => wake()});
let crew = null;
function crewNow(all, now) {
  if (!ground) return null; const g = ground.status, up = f => !['land', 'stop'].includes(state(f)[1]);
  for (const [k, j] of jobs) if (ended(j) ? now - j.ended > 26 * HOURS : g.ok && !g.low && now - j.seen > 10 * 60e3) jobs.delete(k);
  for (const [k, x] of just) if (now - x.at > SHOWN) just.delete(k);
  const held = holds?.now(now), l = [...jobs.values()], S = [...stands.values()].filter(s => roll !== null || now - s.last < DAY), mark = j => { const f = plane(j, all, prs, up), c = repos[j.repo]; return {...(f ? {f: f.id, cs: callsign(f, all), t: f.n} : {}), c: c === undefined ? null : COLORS[c]}; };
  // numbers are given once it's known who's here, so a tower that has just started doesn't hand them out in the wrong order
  if (roll !== null || g.heard && g.key !== 'ok') { const c = number(gates, inView(S, l.filter(j => !ended(j)), roll, held), now); for (const id of c.drop) dropGate.run(id); for (const r of c.save) keepGate.run(r.id, r.grp, r.letter, r.n, r.firm, r.at); }
  const of = [roll !== null, l.length, ...S.map(s => s.id + s.grp)].join(); // the totals are worked out again when the runners change, and otherwise every 20 seconds
  const y = yard({slots: S, jobs: l, past: lengths, at: roll, now, names: cfg.crews || {}, mark, gates, just, bare: ground.bare(), held, stats: now - counted.at < 20e3 && counted.of === of ? counted.stats : null}); if (y.stats !== counted.stats) counted = {at: now, of, stats: y.stats};
  const {providers, incidents} = feeds(now), conditions = weather({jobs: l, yard: y, now, mark, incidents, fresh: !!g.heard && g.ok && !g.low});
  return {...y, weather: conditions, providers, key: g.key, ends: g.ends, ok: g.ok, error: g.error, low: g.low, filling: g.filling, ready: !!g.heard, heard: g.ok ? 0 : g.heard};
}

// ---- what's true now
import {evidence, luggage} from './luggage.js';
import {briefing} from './briefing.js';
const brief = briefing(db);
let sent = new Map(), side = '', hub = {ok: true, heard: 0, error: ''}; const eyes = new Set();
// Reduced calendar rows have no merge evidence. If a late-linked PR brings
// one back into view, let savedLandings read its last full snapshot from disk.
let calendarOnly = new Set();
const landingHistory = {get: id => calendarOnly.has(id) ? undefined : sent.get(id)};
const eta = (f, now) => { const e = promise(f, now), on = x => x && x + Math.round(e.held); return e ? {due: on(e.likely), slow: on(e.slow), first: on(e.due), late: on(e.late ?? (e.due && lateAfter(e.due))), basis: [e.source, e.n]} : {}; };
const shown = (f, now) => { const s = state(f); return !['land', 'stop'].includes(s[1]) || now - s[0] < DAY; };
const visible = now => flights(reports, prs, now).filter(f => shown(f, now));
const cleanup = cfg.cleanup === true ? cleanupQueue(db, {reports, machines, prs, quiet: QUIET, visible}) : null;
// A flight's readings travel under the same names as the job's. They are left
// out entirely when the machine has gone quiet or reported trouble, so a
// frozen last reading is never shown as if it were live. The same applies to
// just one standalone source: when a machine says it can't read Claude or
// Codex, the jobs it kept from that source are stale, while its T3 jobs and
// the other standalone source were read fresh in the same report.
const CANT_VIA = {Claude: 'claude', 'Claude Code': 'claude', Codex: 'codex'};
const cantStale = (f, m) => !!m?.cant?.some(c => CANT_VIA[c] === f.via);
// A viewer may connect between refreshes, after a cached sample has expired.
function snapshot() {
  const now = Date.now(), flights = [...sent.values()].map(j => {
    const f = JSON.parse(j);
    if (!f.airspeedSample) return f;
    const m = machines[place.get(f.id)?.machine];
    // Replace the cached readings together so an omitted field cannot survive.
    const {airspeedSample, airspeed, speedBasis, speedReason, linesChanged, ...flight} = f;
    if (!m?.ok || now - m.heard > QUIET || cantStale(f, m)) return flight;
    return Object.assign(flight, cleanReadings(f, now));
  });
  return {now, flights, clashes: hot, crew, briefing: brief.snapshot(), ...status()};
}
function look() {
  const now = Date.now(), reported = flights(reports, prs, now), all = reported.filter(f => shown(f, now));
  const up = all.filter(f => !['land', 'stop'].includes(state(f)[1])), busy = [...new Set(up.map(f => f.p))], next = new Map(), change = [];
  // A fall-back day can be 25 hours long. Send only the extra calendar rows
  // from current reports. Keep them out of the rolling views, ETA learning and storage.
  const nextCalendar = new Set();
  for (const f of reported) {
    const age = now - over(f);
    if (age < DAY || age >= 25 * HOURS) continue;
    nextCalendar.add(f.id);
    const cs = f.machine && !signs.has(f.id) ? code[f.machine] : callsign(f, all);
    const o = {id: f.id, cs, p: f.p, n: f.n, by: f.by, on: machines[f.machine]?.name, via: f.via,
      ph: f.ph, c: COLORS[repos[f.p]] || '#9fb0c3', links: f.links};
    const j = JSON.stringify(o); next.set(f.id, j);
    if (sent.get(f.id) !== j) change.push(o);
  }
  const after = afterLanding(all, prs, jobs, ground?.bare(), savedLandings(db, landingHistory, now));
  const bags = cleanup ? cleanup.current(now, all).bags : luggage(all, prs, machines, now, QUIET);
  expire(now); fill(now); place.clear();
  const crews = flightCrews(reports, all, id => machines[id]?.ok && now - machines[id].heard <= QUIET);
  for (const f of all.sort((a, b) => a.ph[0][0] - b.ph[0][0])) {
    if (f.machine) place.set(f.id, {job: f.id.replace(/@\d+$/, ''), machine: f.machine});
    const mine = [...answers.values()].filter(a => a.flight === f.id && a.machine === f.machine), last = f.ask && mine.filter(a => a.ask === f.ask.id).at(-1), told = mine.filter(a => a.state === 'done').map(a => [a.done, a.said]);
    const m = f.machine && machines[f.machine];
    const stale = !!(m && now - m.heard > QUIET && !['land', 'stop'].includes(state(f)[1]));
    const o = {
      id: f.id, cs: callsign(f, all), p: f.p, n: f.n, by: f.by,
      on: m ? m.name : null, at: f.at, via: f.via,
      u: /^(https:\/\/|codex:\/\/threads\/[\w-]+$)/.test(f.u || '') ? f.u : null,
      links: f.links,
      clearance: f.links.length ? f.prs.map(k => clearance(prs.get(k), decisions.get(k), now, hub.ok && hub.heard)) : undefined,
      local: f.local,
      [state(f)[1] === 'land' ? 'after' : 'observedMerges']: after.get(f.id),
      ask: f.ask ? {
        id: f.ask.id, kind: f.ask.kind, qs: f.ask.qs, can: f.ask.can, why: f.ask.why,
        ...(last ? {sent: {state: last.state, said: last.said, error: last.error}} : {})
      } : undefined,
      told: told.length ? told : undefined,
      help: f.help || undefined,
      crew: crews.get(f),
      ph: f.ph, c: color(f.p, busy),
      ...eta(f, now),
      luggage: bags.get(f),
      ...(stale || m && !m.ok || cantStale(f, m) ? {} : cleanReadings(f, now)),
      stale
    };
    const j = JSON.stringify(o); next.set(f.id, j);
    if (sent.get(f.id) !== j) { change.push(o); const s = state(f), end = ['land', 'stop'].includes(s[1]); put.flight.run(f.id, f.p, f.n, f.by, f.machine, Math.round(f.ph[0][0]), end ? Math.round(s[0]) : null, end ? s[1] : null, j, now); }
  }
  const gone = [...sent.keys()].filter(k => !next.has(k)); sent = next; calendarOnly = nextCalendar;
  const before = JSON.stringify(hot); warn(all, now);
  const s = JSON.stringify(status()), msg = {}; if (JSON.stringify(hot) !== before) msg.clashes = hot;
  const was = JSON.stringify(crew); try { crew = crewNow(all, now); } catch (e) { console.error('crew', e); } if (JSON.stringify(crew) !== was) msg.crew = crew;
  if (change.length) msg.flights = change; if (gone.length) msg.gone = gone; if (s !== side) Object.assign(msg, JSON.parse(side = s));
  try {
    // Briefing alone sees the pre-upgrade ID where one was aliased, so its item keeps
    // the key (and sequence) it had before the transition, across reports and restarts.
    const briefAll = all.map(f => { const old = f.ask?.id && askAlias.get(`${f.machine}\0${f.id.replace(/@\d+$/, '')}\0${f.ask.id}`); return old ? {...f, ask: {...f.ask, id: old}} : f; });
    const update = brief.update({now, all: briefAll, machines, quiet: QUIET, sent, bags, crews, after, prs, hub, crew});
    if (update) msg.briefing = update;
  } catch (e) { console.error('briefing', e.code || 'update failed'); }
  if (Object.keys(msg).length) say({now, ...msg});
}
const status = () => { const now = Date.now(); return {refresh: {...refresh.status(), local: localConfigured, reporters: fuelReporters(now).length > 0}, ...(copy => copy && {copy})(backupTrouble(DATA)), fuel: fuel(now), dark: dark(), machines: Object.values(machines).map(m => ({id: m.id, name: m.name, code: m.code, heard: m.heard, quiet: now - m.heard > QUIET, ok: m.ok, error: m.error, cant: m.cant, help: (reports[m.id]?.jobs || []).reduce((n, j) => n + (j.helpers || 0), 0)})), github: {ok: hub.ok, heard: hub.heard, error: hub.error}}; };
const say = m => { const s = `data: ${JSON.stringify(m)}\n\n`; for (const r of eyes) r.write(s); };
let soon = null; const wake = () => { soon ??= setTimeout(() => { soon = null; try { look(); } catch (e) { console.error('look', e); } }, 250); };
setInterval(wake, 5000).unref();

// ---- reports
const text = (x, n = 200) => (x == null ? null : String(x).slice(0, n)), key = /^[\w.-]+\/[\w.-]+$/;
const question = a => { const qs = (Array.isArray(a.qs) ? a.qs : []).slice(0, 8).map(q => ({text: text(q.text, 2000) || 'It has a question.', options: (q.options || []).slice(0, 20).map(o => ({label: text(o.label) || '', about: text(o.about, 300) || ''})), multi: !!q.multi, free: q.free !== false}));
  return {id: text(a.id, 60), since: new Date(a.since).toISOString(), kind: text(a.kind, 40), text: text(a.text, 400), qs, can: !!(a.can && a.id && qs.length && a.kind === 'user_input'), why: text(a.why, 20)}; };
const labor = w => ({repo: key.test(w.repo || '') ? w.repo.toLowerCase() : null, place: text(w.place, 40), dir: text(w.dir, 40), branch: text(w.branch), base: new Date(w.base).toISOString(), files: w.files.slice(0, 300).map(f => text(f, 400))});
// Display defaults a missing source to T3. Dispatch requires an explicit T3
// source and the original job ID, without coercion or truncation.
const t3Job = j => j.via === 't3' && typeof j.id === 'string' && j.id.length <= 200 && !/[\x00-\x1f\x7f]/.test(j.id);
const num = (x, a, b) => { if (typeof x !== 'number' || !Number.isFinite(x)) throw Error('not a number'); return Math.min(b, Math.max(a, x)); };
const tank = t => { const at = x => Math.min(Date.now(), Math.round(Date.parse(x))), read = num(at(t.read), 0, 9e15); if (!['claude', 'codex', 'antigravity'].includes(t.app) || !t.id) throw Error('unknown'); return {app: t.app, id: text(t.id, 40), name: text(t.name, 40), read, credits: t.credits == null ? null : num(t.credits, 0, 1e12),
  limits: t.limits.slice(0, 12).map(l => ({id: text(l.id, 60) || 'x', name: text(l.name, 40), part: !!l.part, mins: num(l.mins, 1, 1e6), left: num(l.left, 0, 100), resets: l.resets ? num(Date.parse(l.resets), 0, 9e15) : null, read: l.read ? num(at(l.read), 0, 9e15) : read}))}; };
// a gauge that can't be read is left out. It never costs you the planes.
const fuels = (l, readings, now) => (Array.isArray(l) ? l : []).slice(0, 20).flatMap(t => {
  try {
    const f = tank(t);
    // Fuel rounds and caps the time at the tower's clock. Keep the
    // original numbers in the saved report too, for a worker restart.
    for (const [i, l] of f.limits.entries()) {
      const read = Date.parse(t.limits[i].read || t.read), left = Math.round(l.left * 10) / 10;
      if (read > l.read) l.observed = read;
      if (left !== l.left) { l.precise = l.left; l.left = left; }
    }
    readings?.push(...bars(f, now));
    return [f];
  } catch { return []; }
});
import {cleanCrew, flightCrews} from './helpers.js';
export const clean = (r, readings, now) => ({
  v: 1, ok: true, fuel: fuels(r.fuel, readings, now),
  jobs: r.jobs.map(j => ({
    id: text(j.id), title: text(j.title) || 'Untitled', project: text(j.project),
    repo: key.test(j.repo || '') ? j.repo.toLowerCase() : null,
    app: text(j.app, 60), model: text(j.model, 60),
    url: text(j.url, 400),
    via: ['claude', 'codex'].includes(j.via) ? j.via : 't3',
    heads: (j.heads || []).slice(-60).map(x => text(x)),
    parent: text(j.parent),
    subagent: j.subagent === true,
    helpers: Number.isFinite(j.helpers) ? Math.min(Math.max(Math.trunc(j.helpers), 0), 500) : 0,
    crew: cleanCrew(j.crew),
    ...cleanReadings(j, now),
    work: (j.work || []).slice(0, 8).map(w => ({...labor(w), ...(w.historical === true ? {historical: true} : {}), ...evidence(w.luggage, t3Job(j))})),
    local: cleanLocal(j.local, j.runs),
    ask: j.ask ? question(j.ask) : null,
    prs: (j.prs || []).filter(k => /^[\w.-]+\/[\w.-]+#\d+$/.test(k)).slice(-60),
    runs: j.runs.map(x => ({
      n: +x.n, status: text(x.status, 40),
      asked: new Date(x.asked).toISOString(),
      started: x.started ? new Date(x.started).toISOString() : null,
      done: x.done ? new Date(x.done).toISOString() : null,
      model: text(x.model, 60)
    }))
  })).filter(j => j.id && j.runs.length)
});
// Remember partial and failed reads across restarts. A heartbeat alone must
// never turn the last good report back into actionable evidence.
function badReport(id, error) {
  const m = machines[id];
  m.ok = false; m.error = error;
  cleanup?.cancelPending(id, Date.now());
  if (reports[id]?.ok) {
    reports[id].ok = false;
    put.machine.run(id, m.heard, JSON.stringify(reports[id]));
  }
  wake();
}
function hear(id, body) {
  const m = machines[id], r = JSON.parse(body), now = Date.now();
  // A heartbeat can arrive after the quiet cutoff but before the next refresh.
  if (m.heard && now - m.heard > QUIET) cleanup?.cancelPending(id, now);
  m.heard = now;
  results(id, r.results);
  cleanup?.results(id, r.cleanupResults, now);
  if (r.same === true && (r.v === 1 || r.v === undefined) && !('jobs' in r) && !('cant' in r) && r.ok !== false) {
    put.heard.run(m.heard, id);
  } else if (r.v === 1 && r.ok === true && !r.same) {
    const readings = [], report = clean(r, readings, now);
    report.cant = (r.cant || []).slice(0, 4).map(x => text(x, 40));
    // Migration bridge, for exactly one explicit transition: an untagged pre-upgrade ID to
    // the tagged current form, for the same machine, job and run, where the question the
    // tower can see is unchanged — same nonempty opening time, kind, wording and full
    // options. Only then is a held answer rekeyed to the new ID and the old ID recorded
    // as its alias. Any other ID change is a different question: a stale answer is never
    // transferred to it, and the reporter fails it closed so it can be given again.
    const before = new Map((reports[id]?.jobs || []).filter(j => j.ask?.id).map(j => [j.id, j]));
    const runOf = j => { const x = j.runs?.at(-1); return x ? `${x.n}|${x.started || x.asked || ''}` : ''; };
    for (const j of report.jobs) {
      const was = before.get(j.id), a = was?.ask, b = j.ask;
      if (!a || !b?.id || a.id === b.id) continue;
      const k = `${id}\0${j.id}\0${b.id}`;
      if (askAlias.has(k) && askAlias.get(k) !== a.id) continue;
      const valid = !a.id.startsWith('v2.') && b.id.startsWith('v2.') && a.since && a.since === b.since &&
        a.kind === b.kind && a.text && a.text === b.text && JSON.stringify(a.qs) === JSON.stringify(b.qs) &&
        runOf(was) && runOf(was) === runOf(j);
      if (!valid) continue;
      if (!askAlias.has(k)) { askAlias.set(k, a.id); putAlias.run(id, j.id, b.id, a.id); }
      for (const x of answers.values()) {
        if (x.machine !== id || x.job !== j.id || x.ask !== a.id) continue;
        x.ask = b.id;
        put.answer.run(x.id, x.flight, x.job, x.machine, x.ask, x.device, x.said, x.body, x.at, x.state, x.error, x.done);
      }
    }
    put.machine.run(id, m.heard, JSON.stringify(report));
    m.checksFuel = Number.isSafeInteger(r.fuelCheck);
    reports[id] = report; m.ok = true; m.error = ''; m.cant = report.cant; need();
    usage.fuel(readings);
  } else {
    badReport(id, text(r.error) || 'The reporter sent something the tower can’t read.'); return {};
  }
  wake();
  const again = !reports[id] || !m.ok;
  const reply = {answers: collect(id)};
  if (r.same) reply.again = again;
  if (!again) pendingFuel?.(id, r, reply);
  if (cleanup && !again) Object.assign(reply, cleanup.collect(id, Date.now()));
  return reply;
}

// ---- GitHub: everything that changed once a minute, and pull requests in the air every 20 seconds
let since = null, turn = 0, busy = false;
const details = github.clearanceReader(), batch = github.coreQueue();
const visiblePulls = now => visible(now).flatMap(f => (f.prs || []).map(k => prs.get(k)));
let decisions = new Map();
// Keep the last timeline and landing history, but require a new core read
// before a missed PR can contribute another readiness decision.
function invalidate(keys) {
  for (const k of keys) {
    const p = prs.get(k);
    if (p) delete p.github;
    decisions.delete(k);
  }
}
function keepPR(list) {
  const changed = [];
  for (const p of list) {
    const j = JSON.stringify(p), o = prs.get(p.key);
    if (o && JSON.stringify(o) === j) continue;
    prs.set(p.key, p); put.pull.run(p.key, j, Date.now()); learnPR(p);
    if (!o || o.created !== p.created || JSON.stringify(o.files) !== JSON.stringify(p.files)) changed.push(p);
  }
  if (changed.length) touch(changed);
}
const need = () => { if ([...Object.values(reports)].some(r => r.jobs.some(j => j.prs.some(k => !prs.has(k))))) setTimeout(poll, 500); };
async function poll() {
  if (busy || env.MEISTERMOTO_NO_GITHUB) return; busy = true;
  try {
    if (!hub.heard) invalidate(prs.keys());
    if (turn++ % 3 === 0) { const t = Date.now(), l = await github.recent(cfg.org, since || new Date(t - DAY).toISOString().slice(0, 19) + 'Z', prs); keepPR(l); since = new Date(t - 3 * 60e3).toISOString().slice(0, 19) + 'Z'; }
    const want = new Set(); for (const r of Object.values(reports)) for (const j of r.jobs) for (const k of j.prs) { const p = prs.get(k); if (!p || !p.merged && !p.closed) want.add(k); }
    for (const p of prs.values()) if (!p.merged && !p.closed && (p.checks.state === 'pending' || !p.checks.started && p.checks.state !== 'none')) want.add(p.key);
    const at = Date.now(), missing = batch(want, visiblePulls(at), at);
    if (missing.size) {
      const found = await github.some([...missing], prs);
      keepPR(found);
      for (const p of found) missing.delete(p.key);
      invalidate(missing);
    }
    const now = Date.now();
    decisions = await details(visiblePulls(now), now);
    hub = {ok: true, heard: Date.now(), error: ''};
  } catch (e) { invalidate(prs.keys()); hub = {...hub, ok: false, error: text(e.message)}; console.error('github:', e.message); }
  busy = false; for (const [k, p] of prs) if ((p.merged || p.closed) && Date.now() - Date.parse(p.merged || p.closed) > 2 * DAY) prs.delete(k); wake();
}
setInterval(poll, 20e3).unref();
// once, on a new tower: three weeks of pull requests, to learn which notes nearly every change touches
async function history() {
  if (env.MEISTERMOTO_NO_GITHUB || db.prepare('pragma user_version').get().user_version >= 1) return;
  try { touch(await github.touched(cfg.org, new Date(Date.now() - PAST).toISOString().slice(0, 10))); db.exec('pragma user_version=1'); wake(); } catch (e) { console.error('history:', e.message); setTimeout(history, 6e5).unref(); }
}

// ---- a copy of the record every night, seven kept
function backup() {
  const f = `${DATA}/backup-${new Date().toISOString().slice(0, 10)}.db`; if (fs.existsSync(f)) return;
  db.exec(`vacuum into '${f.replaceAll("'", "''")}'`); fs.readdirSync(DATA).filter(x => /^backup-.*\.db$/.test(x)).sort().slice(0, -7).forEach(x => fs.unlinkSync(DATA + '/' + x));
}
setInterval(() => { try { backup(); } catch (e) { console.error('backup', e.message); } }, 36e5).unref();

// ---- who may look, and who may report. Tailscale proves the address, so there is no password to leak.
const LOCAL = new Set(['127.0.0.1', '::1']), plain = a => String(a || '').replace(/^::ffff:/, '');
const who = a => LOCAL.has(a) ? {machine: cfg.self, viewer: true} : {machine: Object.keys(cfg.machines).find(m => cfg.machines[m].ips.includes(a)), viewer: Object.values(cfg.viewers).some(v => v.includes(a))};
const device = a => LOCAL.has(a) || Object.values(cfg.machines).some(m => m.ips.includes(a)) ? null : Object.keys(cfg.viewers).find(v => cfg.viewers[v].includes(a)) || null;
const HOSTS = new Set([cfg.address, 'localhost', '127.0.0.1', ...cfg.names].map(h => h.toLowerCase()));
const web = n => fs.readFileSync(path.join(DIR, 'web', n), 'utf8').trim();
const page = () => web('page.html').replace('/*@CSS*/', () => web('style.css')).replace('<!--@LOGO-->', () => web('logo.svg')).replace('@ICON@', () => encodeURIComponent(web('icon.svg'))).replace('/*@APP*/', () => web('app.js'));
let html = page(), version = createHash('sha1').update(html).digest('hex').slice(0, 12);
const RADIO_STREAMS = [
  'https://stream.emergent.fm/stream',
  'https://stream.emergent.fm/chillhop',
  'https://stream.emergent.fm/chillstep',
  'https://stream.emergent.fm/ambient',
  'https://stream.emergent.fm/piano',
  'https://stream.emergent.fm/christmas',
];
const CSP = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; media-src ${RADIO_STREAMS.join(' ')}; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
const reply = (res, code, type, body) => { res.writeHead(code, {'content-type': type + '; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...(type === 'text/html' ? {'content-security-policy': CSP} : {})}); res.end(body); };
let receiving = 0;
const uploads = new Map();
function intake(req, res, machine) {
  const limit = 4 * 1024 * 1024;
  const answer = (status, result) => reply(res, status, 'application/json', JSON.stringify(result || {ok: false}));
  if (req.headers.origin !== undefined || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '')) return answer(403);
  if (+req.headers['content-length'] > limit) return answer(413);
  const active = uploads.get(machine) || 0;
  if (receiving >= 8 || active >= 2) return answer(503);
  receiving++;
  uploads.set(machine, active + 1);
  const timeout = setTimeout(() => req.destroy(), 30e3);
  req.on('close', () => {
    clearTimeout(timeout);
    receiving--;
    uploads.set(machine, uploads.get(machine) - 1);
  });
  // Hand the same allocation to the writer. Keeping every network chunk
  // until the whole batch was assembled doubled the cost of a backfill.
  const body = new Uint8Array(+(req.headers['content-length'] ?? limit));
  let size = 0;
  req.on('data', d => { if (size + d.length <= limit) body.set(d, size); size += d.length; });
  req.on('end', () => {
    if (size > limit) return answer(413);
    usage.post(machine, body.subarray(0, size), answer);
  });
}
function handle(req, res) {
  const w = who(plain(req.socket.remoteAddress)), url = req.url.split('?')[0], host = (req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  if (!HOSTS.has(host)) return reply(res, 421, 'text/plain', 'Wrong address.');
  // A meter can send usage. Only the existing machine and viewer lists
  // decide who can report flights, look at the page or answer a question.
  if (url === '/usage' || url === '/usage.py' || url === '/install-usage') {
    const address = plain(req.socket.remoteAddress);
    const sender = w.machine || Object.keys(cfg.meters || {}).find(m => Array.isArray(cfg.meters[m]?.ips) && cfg.meters[m].ips.includes(address));
    if (!sender) return reply(res, 403, 'text/plain', 'This device isn’t on the tower’s list.');
    if (url === '/usage' && req.method === 'POST') return intake(req, res, sender);
    if (url === '/usage' || !['GET', 'HEAD'].includes(req.method)) return reply(res, 405, 'text/plain', 'Not here.');
    try {
      const script = url === '/usage.py' ? fs.readFileSync(DIR + '/usage.py') :
        fs.readFileSync(DIR + '/install-usage.sh', 'utf8').replaceAll('@TOWER@', `http://${cfg.address}:${PORT}`);
      return reply(res, 200, 'text/plain', script);
    } catch { return reply(res, 404, 'text/plain', 'Not here.'); }
  }
  if (req.method === 'POST' && url === '/report') {
    if (!w.machine) return reply(res, 403, 'text/plain', 'This machine isn’t on the tower’s list.');
    const b = []; let n = 0; req.on('data', d => { n += d.length; n > 2e7 ? req.destroy() : b.push(d); });
    return req.on('end', () => { try { reply(res, 200, 'application/json', JSON.stringify(hear(w.machine, Buffer.concat(b).toString()))); } catch (e) { badReport(w.machine, 'The tower couldn’t read its report.'); reply(res, 400, 'application/json', JSON.stringify({error: text(e.message)})); } });
  }
  if (url === '/refresh-usage') {
    const answer = code => reply(res, code, 'application/json', '{}');
    if (req.method !== 'POST') return answer(405);
    if (!w.viewer || req.url !== url || req.headers.origin !== 'http://' + req.headers.host.toLowerCase() ||
        !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '')) return answer(403);
    // No provider, account, command or other input can be selected by a page.
    if (req.headers['transfer-encoding'] || req.headers['content-length'] !== '2') return answer(400);
    let body = '';
    req.on('data', b => { body += b; });
    return req.on('end', () => {
      if (body !== '{}') return answer(400);
      refresh.check();
      reply(res, 202, 'application/json', JSON.stringify(refresh.status()));
    });
  }
  if (req.method === 'POST' && (url === '/cleanup' || url === '/cleanup-all')) {
    const by = device(plain(req.socket.remoteAddress)), bulk = url === '/cleanup-all', limit = bulk ? 1024 * 1024 : 4096;
    const deny = (status, error) => reply(res, status, 'application/json', JSON.stringify({error}));
    if (!cleanup || !w.viewer || w.machine || !by) return deny(403, 'This device can’t request cleanup.');
    if (req.url !== url || req.headers.origin !== 'http://' + req.headers.host.toLowerCase() ||
        !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || ''))
      return deny(403, 'That didn’t come from the tower’s own page.');
    const chunks = []; let size = 0;
    req.on('data', b => { size += b.length; if (size <= limit) chunks.push(b); });
    return req.on('end', () => {
      const invalid = 'The tower couldn’t read that cleanup request.';
      if (size > limit) return deny(409, invalid);
      let result;
      try { result = cleanup.request(by, JSON.parse(Buffer.concat(chunks).toString()), Date.now(), bulk); }
      catch { return deny(409, invalid); }
      if (result.error) return deny(409, result.error);
      wake(); reply(res, 200, 'application/json', JSON.stringify(result));
    });
  }
  if (req.method === 'POST' && (url === '/answer' || url === '/mark')) {
    // only a listed phone or computer, from the tower's own page. Never a machine that runs agents, so no agent can answer another.
    const by = device(plain(req.socket.remoteAddress)); let from = ''; try { from = new URL(req.headers.origin).host.toLowerCase(); } catch {}
    if (!by) return reply(res, 403, 'application/json', JSON.stringify({error: 'This device can’t answer for you.'}));
    if (from !== String(req.headers.host).toLowerCase() || !/^application\/json\b/.test(req.headers['content-type'] || '')) return reply(res, 403, 'application/json', JSON.stringify({error: 'That didn’t come from the tower’s own page.'}));
    const b = []; let n = 0; req.on('data', d => { n += d.length; n > 6e4 ? req.destroy() : b.push(d); });
    return req.on('end', () => { let no; try { no = (url === '/mark' ? judge : give)(by, JSON.parse(Buffer.concat(b).toString())); } catch { no = 'The tower couldn’t read that.'; } reply(res, no ? 409 : 200, 'application/json', JSON.stringify(no ? {error: no} : {ok: true})); });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, 'text/plain', 'Not here.');
  if (w.machine && url === '/reporter.py') return reply(res, 200, 'text/plain', fs.readFileSync(DIR + '/reporter.py'));
  if (w.machine && url === '/install') return reply(res, 200, 'text/plain', fs.readFileSync(DIR + '/install.sh', 'utf8').replaceAll('@TOWER@', `http://${cfg.address}:${PORT}`));
  if (!w.viewer) return reply(res, 403, 'text/plain', 'This device isn’t on the tower’s list.');
  if (url === '/') return reply(res, 200, 'text/html', html);
  if (url === '/icon.png') { res.writeHead(200, {'content-type': 'image/png', 'x-content-type-options': 'nosniff'}); return res.end(fs.readFileSync(DIR + '/web/icon.png')); }
  if (url === '/live') {
    res.writeHead(200, {'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no'});
    res.write(`retry: 2000\ndata: ${JSON.stringify({all: true, v: version, may: !!device(plain(req.socket.remoteAddress)), ...snapshot()})}\n\n`);
    eyes.add(res); const beat = setInterval(() => res.write(`data: ${JSON.stringify({now: Date.now(), ...status()})}\n\n`), 10e3); return req.on('close', () => { clearInterval(beat); eyes.delete(res); });
  }
  if (url === '/state') return reply(res, 200, 'application/json', JSON.stringify(snapshot()));
  reply(res, 404, 'text/plain', 'Not here.');
}
const listen = a => { const s = http.createServer(handle); s.on('error', e => { console.error(`${a}:${PORT}`, e.code); if (e.code === 'EADDRINUSE' && a === '127.0.0.1') process.exit(1); setTimeout(() => s.listen(PORT, a), 5000); }); s.listen(PORT, a, () => console.log(`tower on http://${a}:${s.address().port}`)); };
listen('127.0.0.1'); if (!env.MEISTERMOTO_LOCAL && cfg.address !== '127.0.0.1') listen(cfg.address);
look(); poll(); history(); ground?.start(); holds?.start(); try { backup(); } catch (e) { console.error('backup', e.message); }
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { refresh.stop(); db.close(); process.exit(0); });
