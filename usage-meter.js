// Connects the record of bars and tokens to the calculation, and puts the answer in words. Only reads usage.db.
// The tower runs this as a separate process, so a big record or a slow disk can't hold up a flight.
import {spawn} from 'node:child_process';
import {existsSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {Worker} from 'node:worker_threads';
import {value, shown, lapse, LAG} from './usage-value.js';
import {RATES, CHARGES, PLANS, OFFERS, OFFPLAN, RESETS} from './usage-rates.js';

const MIN = 60e3, DAY = 864e5, SLOT = 10 * MIN, WEEK = 10080;
// Five weekly cycles
export const DAYS = 35;
const EXACT = 90 * DAY;     // further back, 10-minute totals are enough
const WAIT = 12 * 60 * MIN; // how long a quiet machine holds the figure back before its silence counts as a hole
const LATE = 30 * MIN;      // a sender reports every five minutes, so one this far back is behind
const LAYOUT = 0;           // the record's user_version. Whoever changes what a column means raises it, and then an older tower shows nothing instead of a wrong figure
const OLD = 3 * DAY;       // a figure measured longer ago than this says so
const SOME = .02;           // unmatched, inferred or doubtful use below this share of the value isn't worth a mention
const slot = at => at - at % SLOT;

const plain = s => !s || s === 'default' ? 'standard' : s === 'priority' ? 'fast' : s;
// use that no plan pays for
const never = t => OFFPLAN.some(o => !o.plans && o.app === t.app && (!o.model || o.model === t.model) && (!o.speed || plain(o.speed) === plain(t.speed)) && !(Date.parse(o.from) > t.at) && !(Date.parse(o.to) <= t.at));
const DATES = [...RATES, ...CHARGES, ...OFFPLAN, ...OFFERS].flatMap(r => [r.from, r.to]).filter(Boolean).map(Date.parse);
const BAND = 'case when input+cached+write5+write1>272000 then 2 when input+cached+write5+write1>100000 then 1 else 0 end';
const KINDS = ['input', 'cached', 'write5', 'write1', 'output'], SUMS = KINDS.map(k => `sum(${k}) ${k}`).join();

// a limit's readings in order. A bar knows its plan, so it wins over a snap
const merged = (bars, snaps) => [...new Map([...snaps.map(s => ({...s, mins: bars[0].mins})), ...bars].map(r => [r.read, r])).values()].sort((a, b) => a.read - b.read);

// The moments between which value() may add use up, going by the readings alone. A request counts up to and including each.
// It only ever adds up from a reading, or from LAG before one, to another reading. Whether a request draws on the plan depends on
// the plan's code and, for some models, on what their own limit showed (`proof`). Those hold from the moment they change, so the cut is just before it.
function moments(bars, snaps, proof) {
  const l = merged(bars, snaps), at = l.flatMap(r => [r.read, r.read - LAG]); let known = null;
  for (const [i, r] of l.entries()) if (r.plan != null) { if (known != null && l[known].plan !== r.plan) at.push(l[known + 1].read - 1, r.read - 1); known = i; }
  for (const p of proof) for (const r of p) for (const t of [r.read, r.resets, r.read + lapse(r.mins) + 1]) if (t && shown(p, t) !== shown(p, t - 1)) at.push(t - 1);
  return at;
}

// One limit's use as a few thousand rows, which give value() the same answer as every request would.
// Between two of those moments, requests with the same price can be one row, at the time of the last of them.
// It's also cut where a price or an offer changes. A day at a time keeps the sorting small.
// In the LAG before both ends of a stretch value() weighs requests one by one. Only those in the same millisecond are added up there.
// Within a stretch it only adds up between two of those moments, also where it looks for hidden refills.
// `since` starts a slot. Requests are used where they're still on file and 10-minute totals before that, split at the start of a slot.
// The rows come one by one and in the order of time, so nobody has to hold them all.
function* tokens(db, {app, tank}, since, now, at, stretches) {
  const edge = Math.max(since, slot(now - EXACT) + SLOT), dates = DATES.map(t => t - 1), sides = stretches.flatMap(s => [s.from, s.to]).sort((a, b) => a - b);
  const cuts = times => [edge - 1, ...[...new Set(times)].filter(t => t >= edge && t < now).sort((a, b) => a - b), now];
  // a statement can only be read by one list at a time
  const older = () => db.prepare(`select slot,model,speed,band,unsure,sum(n) n,${SUMS} from total where tank=? and app=? and slot>=? and slot<? group by slot,model,speed,band,unsure order by slot`);
  const add = () => db.prepare(`select max(at) at,model,speed,${BAND} band,unsure,count(*) n,${SUMS} from request where tank=? and app=? and at>? and at<=? group by model,speed,4,unsure`);
  const single = db.prepare(`select at,model,speed,${BAND} band,unsure,count(*) n,${SUMS} from request where tank=? and app=? and at>? and at<=? group by at,model,speed,4,unsure order by at`);
  function* own() {
    const days = []; for (let t = edge - edge % DAY + DAY - 1; t < now; t += DAY) days.push(t);
    const order = cuts([...at, ...dates, ...days]), sums = add(); let side = 0;
    for (const r of older().iterate(tank, app, since, edge)) yield {...r, app, tank};
    for (let i = 1; i < order.length; i++) {
      const a = order[i - 1], b = order[i];
      while (side < sides.length && sides[side] < b) side++;
      if (side < sides.length && a >= sides[side] - LAG) for (const r of single.iterate(tank, app, a, b)) yield {...r, app, tank};
      else for (const r of sums.all(tank, app, a, b).sort((x, y) => x.at - y.at)) yield {...r, app, tank};
    }
  }
  // The app's other accounts only matter for the share of use whose account is a guess or not known. Without any, that's nothing
  function* others() {
    const some = (table, time) => db.prepare(`select 1 from ${table} where ${time}>=? and ${time}<=? and app=? and (tank=? or unsure=1) limit 1`).get(since, now, app, 'unassigned:' + app);
    if (!stretches.length || !some('total', 'slot') && !some('request', 'at')) return;
    const tanks = db.prepare('select distinct tank from total where app=? and tank<>? and slot>=?').all(app, tank, since).map(t => t.tank), order = cuts([...sides, ...dates]), sums = add();
    yield* tanks.flatMap(t => older().all(t, app, since, edge).map(r => ({...r, app, tank: t}))).sort((x, y) => x.slot - y.slot);
    for (let i = 1; i < order.length; i++) if (stretches.some(s => s.from <= order[i - 1] && order[i] <= s.to) || order[i - 1] < edge)
      yield* tanks.flatMap(t => sums.all(t, app, order[i - 1], order[i]).map(r => ({...r, app, tank: t}))).sort((x, y) => x.at - y.at);
  }
  yield* inOrder([own(), others()]);
}
function* inOrder(lists) {
  const time = r => r.at ?? r.slot, heads = lists.map(l => ({l, next: l.next()}));
  for (;;) {
    let first = null;
    for (const h of heads) if (!h.next.done && (!first || time(h.next.value) < time(first.next.value))) first = h;
    if (!first) return;
    yield first.next.value; first.next = first.l.next();
  }
}

// One limit's readings. A reading from a flight report or the tower's old record can lack its plan, app or window.
// The account's last known plan and the limit's newest full reading fill those in. A limit nobody described is left out.
function readings(db, tank, part, since, now, clock) {
  const k = db.prepare('select app,name,scoped,mins from bar where tank=? and part=? and read<=? and app is not null and mins is not null order by read desc limit 1').get(tank, part, clock);
  if (!k) return [];
  const same = {app: k.app, tank, part, name: k.name, scoped: !!k.scoped, mins: k.mins}, out = [], plans = new Map();
  for (const b of db.prepare(`select read,left,resets,coalesce(plan,(select plan from bar p where p.tank=b.tank and p.read<=b.read and p.plan is not null
      order by p.read desc limit 1)) plan from bar b where tank=? and part=? and read>=? and read<=? order by read`).iterate(tank, part, since, now)) {
    out.push({...same, read: b.read, left: b.left, resets: b.resets, plan: plans.get(b.plan) ?? (plans.set(b.plan, b.plan), b.plan)});
  }
  return out;
}

// machines: the ids in the settings, usage-only ones included. Every limit of every account that logged use comes back,
// as value() made it, with what's known about use that is missing from it.
export function measure({dir, machines = [], now = Date.now(), days = DAYS}) {
  const db = new DatabaseSync(dir + '/usage.db', {readOnly: true});
  try {
    db.exec('pragma busy_timeout=5000; pragma cache_size=-4000; begin');
    if (db.prepare('pragma user_version').get().user_version !== LAYOUT) throw Object.assign(Error(), {code: 'UsageLayout'});
    const since = slot(now - days * DAY) + SLOT;
    // `heard` has the finished ten minutes, and `caught` is the exact moment up to which a sender has sent everything
    // A time ahead of the clock came from a wrong clock
    const caught = db.prepare('select machine,case when caught<=? then caught end caught from sender').all(now), senders = new Map(caught.map(s => [s.machine, s.caught])), slots = new Map(db.prepare('select machine,min(slot) as first,max(slot) as last from heard where slot<=? group by machine').all(now).map(h => [h.machine, h]));
    const covered = new Map([...new Set([...senders.keys(), ...slots.keys()])].flatMap(m => {
      const h = slots.get(m), exact = senders.get(m); return h || exact != null ? [[m, {machine: m, first: h?.first ?? slot(exact), through: exact ?? h.last + SLOT}]] : [];
    }));
    // The senders are always a few minutes behind the bars. Stop where the slowest of them is, or the newest minutes would look like a hole.
    const ends = machines.map(m => covered.get(m)?.through).filter(t => t >= now - WAIT), until = Math.min(now, ...ends);
    const heard = db.prepare('select machine,slot from heard where slot>=? and slot<=?').all(since, until);
    const absent = machines.filter(m => !covered.has(m)), missing = absent.length, unheard = absent.filter(m => !senders.has(m)).length, behind = machines.filter(m => covered.get(m)?.through < now - LATE).length;
    const accounts = db.prepare("select tank from bar where tank not like 'unassigned:%' group by tank order by min(read),tank").all().flatMap(({tank}) => {
      const logged = db.prepare(`select machine,app,model,speed,unsure,min(slot) as first,max(slot) as last from total where tank=? and slot>=? and slot<=? group by 1,2,3,4,5`).all(tank, since, until);
      if (!logged.length) return [];
      // A machine counts from its first covered time. One taken out of the settings counts until its last, or it would be missed for ever.
      // One in the settings that never caught up can't be waited for: it may not use this account, and it may never report.
      // So it doesn't block a figure, but the figure is then a least amount, never a complete one. Once it has logged use here it does.
      const need = [...covered.values()].map(c => ({id: c.machine, from: c.first, ...(machines.includes(c.machine) ? {} : {to: c.through})}));
      for (const m of logged) if (!covered.has(m.machine) && !m.unsure && !never({...m, at: m.last})) need.push(machines.includes(m.machine) ? {id: m.machine} : {id: m.machine, from: m.first, to: m.last + SLOT});
      const parts = db.prepare('select distinct part from bar where tank=?').all(tank).map(p => p.part);
      const limits = parts.flatMap(part => {
        const bars = readings(db, tank, part, since, until, now);
        if (!bars.length) return [];
        const snaps = part => db.prepare('select distinct tank,part,read,left,resets from snap where tank=? and part=? and slot>=? and slot<=? and read>=? and read<=? order by read').all(tank, part, since, until, since, until);
        // a limit that only some plans have tells whether its model's use draws on this one
        const mine = snaps(part), own = {bars, snaps: mine}, proof = parts.filter(p => p !== part && OFFPLAN.some(o => o.bar === p)).map(p => ({bars: readings(db, tank, p, since, until, now), snaps: snaps(p)})).filter(p => p.bars.length);
        const work = tokens => value({bars: [bars, ...proof.map(p => p.bars)].flat(), snaps: [mine, ...proof.map(p => p.snaps)].flat(), tokens, heard, senders: caught, machines: need, rates: RATES, charges: CHARGES, plans: PLANS, offers: OFFERS, offplan: OFFPLAN, resets: RESETS, now: until}).find(r => r.part === part);
        // the readings alone say where the stretches are
        const found = work([]), at = moments(bars, mine, [...proof, ...(OFFPLAN.some(o => o.bar === part) ? [own] : [])].map(p => merged(p.bars, p.snaps)));
        const {stretches, ...r} = work(tokens(db, bars[0], since, until, at, [found, ...found.before].flatMap(p => p.stretches)));
        const old = p => ({old: p.to != null && now - p.to > OLD});
        return [{...r, ...old(r), before: r.before.map(({stretches, ...b}) => ({...b, ...old(b)})), missing, unheard, behind,
          offer: OFFERS.find(o => o.app === r.app && o.parts.includes(r.part) && Date.parse(o.from) <= now && !(Date.parse(o.to) <= now)) || null}];
      });
      return limits.length ? [{tank, app: limits[0].app, limits}] : [];
    });
    return {now, until, days, machines: machines.length, reported: machines.filter(m => covered.has(m)).length, accounts};
  } finally { db.close(); }
}

// ---- words. The limit that stands for the plan: its longest one still being read that isn't for one model alone.
export function main(limits) {
  const all = limits.filter(l => !l.scoped), newest = Math.max(...all.map(l => l.read));
  return all.filter(l => l.read >= newest - 8 * DAY).sort((a, b) => b.mins - a.mins || b.read - a.read)[0];
}

// The page and the command round from the same cents and the same shares, so what one says follows from the other
export const cents = n => +n.toFixed(2), part = n => +n.toFixed(3);
// a range never gets narrower by rounding
export const inCents = ({mid, low, high}) => ({mid: cents(mid), low: cents(Math.floor(low * 100 + 1e-6) / 100), high: cents(Math.ceil(high * 100 - 1e-6) / 100)});
// Two digits, and whole dollars unless all of it is below $2. A range that goes more than 5% either way is shown as a range, because its middle can be far off.
const to = (round, x, unit) => { const step = Math.max(unit, 10 ** Math.floor(Math.log10(x) - 1)); return x > 0 ? cents(round(x / step + (round === Math.floor ? 1e-9 : round === Math.ceil ? -1e-9 : 0)) * step) : 0; };
const unit = ({high}) => high < 2 ? .01 : 1;
export function rough({mid, low, high}) {
  const u = unit({high}); return high > mid * 1.05 || low < mid * .95 ? {low: to(Math.floor, low, u), high: to(Math.ceil, high, u)} : {mid: to(Math.round, mid, u)};
}

const HIDDEN = .05;         // of the measured points without logged use. Above that the figure is the least it can be
const unlogged = r => r.unlogged > HIDDEN * r.points + 1e-9;
// What can be said about one plan. The page and the command both go by this, so they can't disagree.
// With use missing, the figure is the least it can be: the low end of its range, rounded down. A low end of zero says nothing yet.
export function verdict(r) {
  const less = r.missing > 0 || part(r.unassigned.share) > SOME || r.state === 'ready' && unlogged(r);
  if (r.state !== 'ready') return {state: 'measuring', reason: r.reason, least: null, usd: null};
  const normal = inCents(r.normal), u = unit(normal), low = to(Math.floor, normal.low, u); if (!low) return {state: 'measuring', reason: 'wide', least: null, usd: null};
  return {state: 'ready', reason: null, least: less ? low : null, usd: less ? {low, high: to(Math.ceil, normal.high, u)} : rough(normal)};
}
// whether the plan's own rules made the figure differ from the API's full prices
export const adjusted = r => !!r.api?.normal && !!r.normal && ['mid', 'low', 'high'].some(k => Math.abs(r.api.normal[k] - r.normal[k]) > 1e-6 * r.normal[k]);
const dollars = n => '$' + (n % 1 ? n.toFixed(2) : n.toLocaleString('en-US')), list = l => l.length < 2 ? l.join('') : l.slice(0, -1).join(', ') + ' and ' + l.at(-1);
const window = mins => mins === WEEK ? 'week' : mins % 1440 === 0 ? mins / 1440 + ' days' : mins % 60 === 0 ? mins / 60 + ' hours' : mins + ' minutes';
const OUT = {silent: 'times when a machine hadn’t sent its logs', unpriced: 'use without a known price', unlogged: 'use that isn’t in the logs', unclear: 'times when the bar jumped and nobody can tell why'};
const aside = r => r.app === 'codex' ? 'automatic reviews, which are free' : list([...(r.offplan.rules.some(id => id.includes('-fast@')) ? ['fast mode'] : []), ...(r.offplan.rules.some(id => id.includes('-fable-')) ? ['Fable'] : [])]) + ', which the plan doesn’t pay for';
// what it takes before there's a figure, where that helps. For `out`, the line about what was left out says it
const WAITING = {few: r => { const n = Math.ceil(r.need - 1e-9); return ` It needs ${n} more ${n === 1 ? 'point' : 'points'} of use.`; }, brief: () => ' It needs a little more time.', emptied: () => ' The limit ran out before it could be measured.', wide: () => ' The range is still too wide.'};
// The day as the provider announced it, in its own time zone
const until = o => o.to ? ' until ' + new Date(o.to.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-US', {month: 'long', day: 'numeric', timeZone: 'UTC'}) : ' for now';

const date = at => new Date(at).toLocaleDateString('en-US', {month: 'long', day: 'numeric'});
const stamp = n => Number.isFinite(n) && n > 0 && Number.isFinite(new Date(n).getTime());
const sentence = s => s[0].toUpperCase() + s.slice(1);
export const complete = r => !r.missing && !r.behind && !r.out.length && part(r.unassigned.share) <= SOME && part(r.unsure.share) <= SOME && !unlogged(r);

export function words(r) {
  const notes = [], lost = part(r.unassigned.share) > SOME, guessed = part(r.unsure.share) > SOME, hidden = r.state === 'ready' && unlogged(r), {state, reason, least, usd: figure} = verdict(r);
  let text = 'Still measuring what a full ' + window(r.mins) + ' is worth.' + (WAITING[reason]?.(r) || '');
  const through = figure && r.old && stamp(r.to) ? r.to : null;
  if (figure) {
    const own = adjusted(r), amount = least ? 'at least ' + dollars(least) : figure.mid ? 'about ' + dollars(figure.mid) : `${dollars(figure.low)} to ${dollars(figure.high)}`;
    text = `A full ${window(r.mins)} is worth ${amount} of ${own ? '' : 'API '}use. Measured over ${Math.round(r.points)} points${through != null ? ', through ' + date(through) : ''}.`;
    if (own) notes.push('Some API charges don’t count on this plan, so they’re left out.');
    if (r.charges && !r.charges.confirmed) notes.push('How the plan counts some of this use isn’t confirmed.');
    if (r.offer) notes.push(`Usage counts ${r.offer.counts === .5 ? 'half' : Math.round(r.offer.counts * 100) + '%'}${until(r.offer)}. This is for a normal ${window(r.mins)}.`);
  }
  const many = (n, one, more) => n === 1 ? 'one machine hasn’t ' + one : n + ' machines haven’t ' + more;
  const low = [...(r.missing ? [r.unheard === r.missing ? many(r.missing, 'sent any usage yet', 'sent any usage yet') : many(r.missing, 'sent all its usage yet', 'sent all their usage yet')] : []), ...(lost ? ['some use couldn’t be matched to an account'] : []), ...(hidden ? ['some use isn’t in the logs'] : [])];
  if (low.length) notes.push(sentence(list(low) + (figure ? ', so this may be low.' : '.')));
  if (r.behind) notes.push(sentence(many(r.behind, 'sent its latest usage.', 'sent their latest usage.')));
  if (guessed) notes.push('For some use, the account is a best guess.');
  if (figure && r.doubt?.usd > SOME * r.mix.reduce((n, m) => n + m.usd, 0)) notes.push('The plan may not include Fable, so the range allows for both.');
  const out = [...r.out.map(o => OUT[o.why]), ...(r.offplan ? [aside(r)] : [])];
  if (out.length) notes.push(`Left out: ${list(out)}.`);
  return {state, text, notes, ...(figure ? {usd: figure, points: Math.round(r.points), ...(through != null ? {through} : {})} : {}), complete: complete(r)};
}

// one answer for each account, by its tank
export const answers = result => Object.fromEntries(result.accounts.flatMap(a => { const l = main(a.limits); return l ? [[a.tank, words(l)]] : []; }));

// ---- in the tower: shortly after it starts, and then every ten minutes. Whatever goes wrong only takes the lines away.
// Little memory, because the service's limit covers this process too. 2.5 million requests need about 30 of these 60 MB, and --optimize-for-size clears up early
const FLAGS = ['--max-old-space-size=60', '--max-semi-space-size=1', '--optimize-for-size', '--single-threaded-gc'];
const LONGEST = 64 * 1024;  // of an answer. An account takes less than 1 KB
const warn = e => console.error('usage meter', e.code || e.name || 'failed');

// The answer ends up in /state and on the page, so anything but the fields and types that words() gives is refused
const only = (o, ...keys) => !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));
const short = (s, most) => typeof s === 'string' && s.length <= most, amount = n => Number.isFinite(n) && n >= 0;
const ready = w => (Object.hasOwn(w, 'through')
  ? only(w, 'state', 'text', 'notes', 'usd', 'points', 'complete', 'through') && stamp(w.through)
  : only(w, 'state', 'text', 'notes', 'usd', 'points', 'complete'));
const line = w => (w?.state === 'ready' ? ready(w) && amount(w.points) && (only(w.usd, 'mid') || only(w.usd, 'low', 'high')) && Object.values(w.usd).every(amount)
  : w?.state === 'measuring' && only(w, 'state', 'text', 'notes', 'complete')) && short(w.text, 300) && Array.isArray(w.notes) && w.notes.length <= 8 && w.notes.every(n => short(n, 300)) && typeof w.complete === 'boolean';
function checked(text) {
  let all = null; try { all = JSON.parse(text); } catch {}
  if (!all || typeof all !== 'object' || Array.isArray(all) || !Object.entries(all).every(([tank, w]) => /^[a-f0-9]{20}$/.test(tank) && line(w))) throw {code: 'invalid'};
  return all;
}

export function startMeter(dir, machines, tell, {first = 3000, every = SLOT, limit = 2 * MIN, file = new URL(import.meta.url)} = {}) {
  let child = null;
  const again = ms => setTimeout(go, ms).unref();
  function go() {
    if (!existsSync(dir + '/usage.db')) return again(Math.min(every, MIN));
    let said = [], size = 0, over = false;
    const stop = code => { child?.kill('SIGKILL'); done({code}); };
    const done = e => {
      if (over) return; over = true; clearTimeout(late); child = null;
      let all = {}; try { if (e) throw e; all = checked(Buffer.concat(said).toString()); } catch (e) { warn(e); }
      said = [];
      try { tell(all); } catch (e) { warn(e); }
      again(every);
    };
    const late = setTimeout(stop, limit, 'timeout'); late.unref();
    try {
      child = spawn(process.execPath, [...FLAGS, fileURLToPath(file), 'tower'], {stdio: ['pipe', 'pipe', 'ignore'], env: {...process.env, MALLOC_ARENA_MAX: '1'}});
      child.on('error', done);
      child.stdout.on('data', d => { if (over) return; size += d.length; if (size > LONGEST) stop('too long'); else said.push(d); });
      child.on('close', code => done(code === 0 ? null : {code: code ?? 'stopped'}));
      // flights come first
      try { os.setPriority(child.pid, 19); } catch {}
      child.stdin.on('error', () => {}); // it ended before it read this, and `close` says so
      child.stdin.end(JSON.stringify({dir, machines, parent: process.pid, limit}));
      child.unref(); child.stdout.unref(); child.stdin.unref();
    } catch (e) { done(e); }
  }
  process.on('exit', () => child?.kill('SIGKILL'));
  again(first);
}

// A killed tower can't stop this process, and this one can't notice while it waits for a lock or a big query. So a thread of its own watches both the tower and the time
const WATCH = `const {workerData: {parent, limit}} = require('node:worker_threads'); setInterval(() => { if (process.ppid !== parent || performance.now() > limit) process.kill(process.pid, 'SIGKILL'); }, 250)`;
async function answer() {
  // If the service runs out of memory, this is the process to give up, not the tower
  try { writeFileSync('/proc/self/oom_score_adj', '1000'); } catch {}
  let text = ''; for await (const d of process.stdin) text += d;
  const {dir, machines, parent, limit} = JSON.parse(text);
  new Worker(WATCH, {eval: true, workerData: {parent, limit}, execArgv: [], resourceLimits: {maxOldGenerationSizeMb: 8, maxYoungGenerationSizeMb: 1}}).unref();
  process.stdout.write(JSON.stringify(answers(measure({dir, machines}))));
}
if (process.argv[2] === 'tower' && process.argv[1] === fileURLToPath(import.meta.url)) await answer();
