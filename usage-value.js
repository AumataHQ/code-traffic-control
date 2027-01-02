// What a full bar of each subscription is worth, going by API list prices. No clocks, files or network in here.
// Value of a full bar = list price of the logged tokens / share of the bar that moved. $500 over 20 points means $2,500.
// Readings are cut into stretches in which nothing but use can move the bar. The figures come from stretches of 10 points or more.
const MIN = 60e3, SLOT = 10 * MIN, WEEK = 10080, WEEKS = 4.345;
export const LEAST = 10;            // points a stretch needs before it counts
const SHORTEST = 2 * SLOT;          // and the time it needs when it has 10-minute totals. With single requests, more than one 10-minute slot will do
const UNPRICED = .02, SOLO = .9;    // most tokens without a price, and the share of value that makes it one model's stretch
export const LAG = 5 * MIN;         // a bar can trail the log by about this much. It widens the range
const SAME = 10 * MIN;              // reset times this close are the same reset
const LINGER = 60 * MIN;            // how long an old reading can keep turning up among newer ones
const STEP = {claude: .1, codex: 1}, step = app => STEP[app] ?? 1;    // how finely each provider rounds its bar
// Several machines report one bar, so it goes up and down a little all the time. Cutting at each of those rises would leave nothing of a ChatGPT week. So a rise
// up to this doesn't cut, but the range allows for HIDE full refills hidden among them. Any larger rise cuts.
// Without that limit a week of noise would also fit next to no worth, with a refill at every rise
const WOBBLE = {claude: .3, codex: 1}, HIDE = 5, TINY = 1e-9;
const time = x => x == null ? null : typeof x === 'number' ? x : Date.parse(x), sum = (l, f) => l.reduce((n, x) => n + f(x), 0);
const during = (o, at) => !(time(o.from) > at) && !(o.to != null && time(o.to) <= at), group = (l, f) => { const m = new Map(); for (const x of l) { const k = f(x); m.get(k)?.push(x) ?? m.set(k, [x]); } return m; };
const plain = s => !s || s === 'default' ? 'standard' : s === 'priority' ? 'fast' : s, // OpenAI renamed Priority to Fast
  slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
const ANNOUNCED = 3 * 60 * MIN;     // how far from its stated time an announced reset may have landed
const NONE = [], KINDS = ['input', 'cached', 'write5', 'write1', 'output'];

// whether a request's prompt was over a limit. A total knows by its band: 0 up to 100,000 tokens, 1 up to 272,000, 2 above. null when a total has no band and it can't be told
const BANDS = [0, 100000, 272000];
function longer(t, over) {
  if (t.band != null) return BANDS[t.band] >= over;
  const prompt = (t.input || 0) + (t.cached || 0) + (t.write5 || 0) + (t.write1 || 0); return prompt <= over ? false : t.n > 1 ? null : true;
}
// ---- prices. One token row or 10-minute total in; its value, and the tokens that had no known price, out.
const since = r => time(r.from) ?? -Infinity, listed = (app, model, speed, rates) => rates.filter(r => r.app === app && r.model === model && plain(r.speed) === speed).map(r => ({r, from: since(r), to: time(r.to) ?? Infinity})).sort((a, b) => b.from - a.from);
// With `charges`, usd is what the plan counts and `extra` is what the API would ask on top. Without them, usd is the full API price.
const charged = (app, model, charges) => charges.filter(c => c.app === app && (c.model == null || c.model === model)).map(c => ({c, from: since(c), to: time(c.to) ?? Infinity}));
export const price = (t, rates, charges = []) => priced(t, listed(t.app, t.model, plain(t.speed), rates), charged(t.app, t.model, charges));
function priced(t, list, charges) {
  const at = t.at ?? t.slot, r = list.find(x => x.from <= at && at < x.to)?.r;
  const long = r?.long ? longer(t, r.long.over) : false, usd = long === null ? null : long ? r.long.usd : r?.usd, o = {usd: 0, extra: 0, tokens: 0, missing: 0, rate: r || null, charges: NONE};
  const rule = k => charges.length ? charges.find(x => x.c[k] != null && x.from <= at && at < x.to)?.c : null, far = long && rule('long'), write = usd && (t.write5 || t.write1) && rule('writes'), own = far && !far.long ? r.usd : usd;
  if (far || write) o.charges = [far, write].filter(Boolean);
  for (const k of KINDS) {
    const n = t[k] || 0; o.tokens += n; if (!n) continue; if (usd?.[k] == null) { o.missing += n; continue; }
    const mine = own[write && k.startsWith('write') ? write.writes : k]; o.usd += n * mine / 1e6; if (mine !== usd[k]) o.extra += n * (usd[k] - mine) / 1e6;
  }
  return o;
}

// ---- readings. Several machines report one bar, so an old reading can turn up among newer ones.
// Within one window a bar only falls. So a rise is either a refill or an old reading, and often nobody can tell which. Then nothing is joined across it:
// - The fall before the rise stays as it is, up to the first reading of its last level. Later ones at that level may have been old already.
// - The next stretch starts where both answers agree or later readings settle it, and never at a level that was already seen in the hour before.
//   What lies between is left out as 'unclear'.
const near = (a, b) => !a || !b || Math.abs(a - b) <= SAME;
const passed = (a, b) => !near(a.resets, b.resets) || !!a.resets && b.read >= a.resets && a.read < a.resets;
function steady(l, app) {
  // once a later reset time shows up, the old one is stale
  let gone = null;
  l = l.filter((r, i, all) => {
    if (gone && r.read < gone.until && r.resets && near(r.resets, gone.resets)) return false;
    const p = all[i - 1]; if (p && !near(p.resets, r.resets) && r.resets > p.resets) gone = {resets: p.resets, until: r.read + LINGER}; return true;
  });
  const out = [], levels = new Map(), up = (WOBBLE[app] ?? 1) + TINY; let low = 0, last = null, rise = null, p = null;
  const add = (r, cut) => { if (cut || !last || r.left < last.left) { last = r; low = r.left; } out.push(cut ? {...r, cut} : r); };
  const unclear = to => { out.push({unclear: true, read: last.read, to: to.read, plan: last.plan, points: Math.max(0, last.left - to.left)}); rise = null; };
  for (let r of l) {
    const before = p, reset = before && passed(before, r); if (reset || before && before.plan !== r.plan) levels.clear();
    // a level that was already seen in the last hour: this reading may be an old one, and the bar lower by now
    const again = r.read - levels.get(r.left) <= LINGER; levels.set(r.left, r.read); if (again) r = {...r, again}; p = r;
    if (!before) add(r);
    // a new reset time or another plan: whatever came before no longer matters
    else if (reset) { if (rise) unclear(before); add(r, 'reset'); }
    else if (before.plan !== r.plan) { if (rise) unclear(before); add(r, 'plan'); }
    else if (!rise && r.left <= low + up) add(r);
    else {
      rise ??= {top: 0, high: null, skipped: false};
      // lower than ever before: too low for an old reading, and true after a refill as well
      if (r.left < low - TINY) { unclear(r); add(r, 'unclear'); continue; }
      const h = rise.high;
      // back at the old level. Right after a high reading it can be an old one too, an hour later it can't
      if (r.left <= low + up) { if (r.read - rise.top >= LINGER && !again) { unclear(r); add(r, 'unclear'); } else { rise.high = null; rise.skipped = true; } continue; }
      // still high. An hour of that, with nothing at the old level, is a refill. If it rose again in the meantime, the same goes for that rise
      rise.top = r.read;
      if (!h) { rise.high = {from: r.read, up: r.read, low: r.left, run: again ? null : [r]}; rise.skipped ||= again; }
      else if (r.left > h.low + up) { h.up = r.read; h.run = null; rise.skipped = true; }
      else if (h.run) h.run.push(r); else if (!again && (r.left < h.low - TINY || r.read - h.up >= LINGER)) h.run = [r];
      if (h) h.low = Math.min(h.low, r.left);
      if (h?.run && r.read - h.from >= LINGER) { const [first, ...rest] = h.run, lost = rise.skipped; if (lost) unclear(first); rise = null; add(first, lost ? 'unclear' : 'reset'); for (const x of rest) add(x); }
    }
  }
  if (rise) unclear(p);
  return out;
}
// a missing plan code takes the one around it. Between two different plans nobody knows which it was, so it stays null
function planned(l) {
  const next = []; for (let i = l.length, p = null; i--;) next[i] = p = l[i].plan ?? p;
  let last = null; for (const [i, r] of l.entries()) { last = r.plan ?? last; r.plan ??= last == null || next[i] == null || last === next[i] ? last ?? next[i] : null; } return l;
}

export const lapse = mins => Math.max(30 * MIN, mins * MIN / 28);           // the longest gap between readings: six hours for a week, half an hour for five hours

// why a new stretch starts between two readings, or null
function cut(a, b, limit, offers) {
  if (b.cut) return b.cut;
  const gap = b.read - a.read > lapse(limit.mins), edge = edges(offers).filter(t => t > a.read && t <= b.read);
  return edge.length ? gap || edge.some(t => t < b.read) ? 'offer' : 'edge' : gap ? 'gap' : null;
}
const edges = offers => offers.flatMap(o => [o.from, o.to]).filter(t => t != null).map(time);
const applies = (o, l) => o.app === l.app && o.parts.includes(l.part);

// ---- tokens. Kept as plain numbers in blocks, about 30 bytes a row, because a year can hold millions of requests.
// A row is a moment, a total is any moment in its ten minutes.
const BITS = 14, BLOCK = 1 << BITS, REST = BLOCK - 1;
function shelf() {
  const kinds = [], by = new Map(); let blocks = [], size = 0, last = -Infinity, sorted = true;
  const push = (start, usd, tokens, missing, n, kind, extra) => {
    const i = size++ & REST; if (!i) blocks.push({start: new Float64Array(BLOCK), usd: new Float64Array(BLOCK), tokens: new Float64Array(BLOCK), kind: new Uint32Array(BLOCK), missing: null, n: null, extra: null});
    const b = blocks.at(-1); b.start[i] = start; b.usd[i] = usd; b.tokens[i] = tokens; b.kind[i] = kind;
    if (extra) (b.extra ??= new Float64Array(BLOCK))[i] = extra; if (missing) (b.missing ??= new Float64Array(BLOCK))[i] = missing; if (n !== 1) (b.n ??= new Float64Array(BLOCK).fill(1))[i] = n;
    if (start < last) sorted = false; last = start;
  };
  const start = i => blocks[i >> BITS].start[i & REST];
  const sort = () => {
    if (sorted) return; const order = new Uint32Array(size).map((_, i) => i).sort((a, b) => start(a) - start(b) || a - b), old = blocks; blocks = []; size = 0; last = -Infinity; sorted = true;
    for (const j of order) { const b = old[j >> BITS], i = j & REST; push(b.start[i], b.usd[i], b.tokens[i], b.missing?.[i] ?? 0, b.n?.[i] ?? 1, b.kind[i], b.extra?.[i]); }
  };
  return {
    by, kinds, push, sort,
    // the use after one moment, up to and including another. A total on the edge counts by the share of its ten minutes inside. Stops when f returns true
    each(from, to, f) {
      let a = 0, z = size; while (a < z) { const m = a + z >> 1; if (start(m) <= from - SLOT) a = m + 1; else z = m; }
      const x = {kind: null, start: 0, end: 0, part: 0, usd: 0, extra: 0, tokens: 0, missing: 0, n: 0, doubt: null}; // one object for all of them, so f mustn't keep it
      for (; a < size; a++) {
        const b = blocks[a >> BITS], i = a & REST, start = b.start[i]; if (start > to) return;
        const kind = kinds[b.kind[i]], end = kind.total ? start + SLOT - 1 : start, part = end <= from ? 0 : start > from && end <= to ? 1 : (Math.min(to, end) - Math.max(from, start - 1)) / (end - start + 1);
        if (!(part > 0)) continue;
        x.kind = kind; x.start = start; x.end = end; x.part = part; x.usd = b.usd[i]; x.extra = b.extra?.[i] ?? 0; x.tokens = b.tokens[i]; x.missing = b.missing?.[i] ?? 0; x.n = b.n?.[i] ?? 1; if (f(x)) return;
      }
    },
  };
}
// one pass over the rows, which may come straight from a database. Only apps with a bar are kept
function shelve(tokens, {apps, rates, charges, offplan, now}) {
  const shelves = new Map(), off = offplan.map(o => ({o, from: since(o), to: time(o.to) ?? Infinity}));
  for (const t of tokens) {
    const at = t.at ?? t.slot; if (at > now || !apps.has(t.app)) continue;
    const id = t.app + '|' + t.tank; let s = shelves.get(id); if (!s) { s = shelf(); s.app = t.app; s.tank = t.tank; shelves.set(id, s); }
    const key = `${t.model}|${t.speed}|${t.machine}|${t.unsure ? 1 : 0}|${t.at == null ? 1 : 0}`; let k = s.by.get(key);
    if (!k) { const speed = plain(t.speed); s.by.set(key, k = {speed, rates: listed(t.app, t.model, speed, rates), charges: charged(t.app, t.model, charges), off: off.filter(({o}) => o.app === t.app && (o.model == null || o.model === t.model) && (o.speed == null || plain(o.speed) === speed)), kinds: []}); }
    const hit = k.off.length ? k.off.filter(x => x.from <= at && at < x.to).map(x => x.o) : k.off, aside = hit.some(o => !o.plans), rules = hit.length ? hit.filter(o => o.plans) : hit, p = priced(t, k.rates, aside ? NONE : k.charges);
    let kind = k.kinds.find(x => x.rate === p.rate && !!x.aside === aside && x.rules.length === rules.length && x.rules.every((o, i) => o === rules[i]) && x.charges.length === p.charges.length && x.charges.every((c, i) => c === p.charges[i]));
    if (!kind) { kind = {index: s.kinds.length, model: t.model || null, speed: k.speed, machine: t.machine, unsure: !!t.unsure, total: t.at == null, rate: p.rate, aside: aside && hit.filter(o => !o.plans), rules, charges: p.charges}; s.kinds.push(kind); k.kinds.push(kind); }
    s.push(at, p.usd, p.tokens, p.missing, t.n || 1, kind.index, p.extra);
  }
  for (const s of shelves.values()) { s.sort(); s.by.clear(); }
  return shelves;
}
const count = () => ({requests: 0, tokens: 0, usd: 0, extra: 0, missing: 0}), tally = (o, x) => { o.extra += x.extra * x.part; o.requests += x.n * x.part; o.tokens += x.tokens * x.part; o.usd += x.usd * x.part; o.missing += x.missing * x.part; return o; };
const bare = ({extra, ...o}) => o; // nothing but the plan's own use has an extra
const most = (use, from, to) => { let n = 0; use(from, to, x => { n += x.usd * x.part; }); return n; };
// use from the other side of an offer's edge may have counted at either rate
function weights(from, offers) {
  if (!edges(offers).length) return () => [1];
  const counts = at => offers.reduce((n, o) => during(o, at) ? n * o.counts : n, 1), here = counts(from); return t => [1, counts(t.start) / here, counts(t.end) / here];
}
// the least and the most that can have moved the bar, when it trails the log by any one delay up to LAG. Each total is somewhere in its ten minutes
function bounds(use, from, to, offers, full) {
  const weigh = weights(from, offers);
  let low = 0, high = 0; const steps = [], step = (at, lo, hi) => { if (at < 0) { low += lo; high += hi; } else if (at < LAG) steps.push([at, lo, hi]); };
  use(from - LAG, to, t => {
    const rates = weigh(t), usd = full ? t.usd + t.extra : t.usd, lo = t.doubt ? 0 : usd * Math.min(...rates), hi = usd * Math.max(...rates);
    // with a delay d the stretch holds what was logged after from - d, up to to - d
    if (from - t.start < to - t.end) { step(from - t.start, lo, 0); step(to - t.end, -lo, 0); }
    step(from - t.end, 0, hi); step(to - t.start, 0, -hi);
  });
  steps.sort((a, b) => a[0] - b[0]); let least = low, top = high;
  for (let i = 0; i < steps.length; i++) { low += steps[i][1]; high += steps[i][2]; if (steps[i + 1]?.[0] !== steps[i][0]) { least = Math.min(least, low); top = Math.max(top, high); } }
  return [Math.max(0, least), top];
}

// the machines that hadn't sent everything that can matter between two readings: from LAG before the first, up to and including the last.
// A finished slot is in `heard`. In the slot a machine is still working on, `caught` says how far it got
const silent = (need, {ears, caught}, from, to) => need.filter(m => {
  const a = Math.max(from - LAG, time(m.from) ?? -Infinity), b = Math.min(to, (time(m.to) ?? Infinity) - 1), c = caught.get(m.id), slots = ears.get(m.id);
  if (a <= b) for (let s = Math.floor(a / SLOT) * SLOT; s <= b; s += SLOT) if (c >= s && c < s + SLOT ? c < Math.min(b, s + SLOT - 1) : !slots?.has(s)) return true;
  return false;
}).map(m => m.id);

// ---- one stretch: what was spent, how far the bar moved, and whether it can be used
// An end that repeats a level may be an old reading, when the bar was lower already. So it ends at the first reading of its lowest level. A start that was
// already seen in the hour before may be old too, and then it starts at the next lower one.
function solid(s) {
  if (s.unclear) return s;
  const low = Math.min(...s.list.map(r => r.left)) + TINY, l = s.list.slice(0, s.list.findIndex(r => r.left <= low) + 1); if (l.length < 2) return s;
  return {...s, list: l[0].again ? l.slice(l.findIndex(r => r.left < l[0].left - TINY)) : l};
}
// The times between two new lows in which the bar also went up, and how often: a refill may hide at each of those rises
function rises(l) {
  const out = []; let a = l[0], last = a, ups = 0;
  for (const r of l.slice(1)) { if (r.left > last.left + TINY) ups++; last = r; if (r.left < a.left - TINY) { if (ups) out.push({a, b: r, ups}); a = r; ups = 0; } }
  return out;
}
// The least a point can be worth when full refills may hide at those rises. More points went then than the bar shows, up to 100 for each refill.
// A refill fits only if the use in that time pays for everything from 100 down to the next low. What it pays for depends on what a point is worth, so this
// looks for the lowest worth at which the use in the stretch is no more than the points that could have gone.
// All use from LAG before the time counts, whatever the delay. So nothing depends on when in those five minutes a request was made.
function least(usd, points, e, times, use, offers, full) {
  const all = times.map(({a, b, ups}) => {
    const weigh = weights(a.read, offers); let paid = 0; use(a.read - LAG, b.read, x => { paid += (full ? x.usd + x.extra : x.usd) * Math.max(...weigh(x)); });
    return {paid, shows: a.left - b.left - e, ups: Math.min(ups, HIDE), fits: paid / Math.max(TINY, 100 - b.left - e) * (1 + TINY)}; // above `fits` the use can't pay for a refill
  });
  const room = worth => {
    const hidden = []; for (const t of all) if (worth <= t.fits) for (let n = 0, more = t.paid - t.shows * worth; n < t.ups && more > 0; n++, more -= 100 * worth) hidden.push(Math.min(more, 100 * worth));
    return worth * (points + e) + sum(hidden.sort((x, y) => y - x).slice(0, HIDE), x => x);
  };
  // the room grows with the worth, except that a refill drops out at each `fits`
  let from = 0, to = usd / (points + e); for (const f of all.map(t => t.fits).filter(f => f < to).sort((x, y) => x - y)) { if (room(f) >= usd) { to = f; break; } from = f; }
  for (let i = 0; i < 60; i++) { const half = (from + to) / 2; if (room(half) >= usd) to = half; else from = half; }
  return to;
}
function measure(s, limit, use, aside, offers, resets) {
  s = solid(s); const a = s.list[0], b = s.list.at(-1), from = a.read, to = b.read, points = s.unclear ? s.points : a.left - b.left, e = step(limit.app), mine = offers.filter(o => during(o, from)), range = full => { const [low, high] = bounds(use, from, to, offers, full); return [least(low, points, e, risky, use, offers, full), high]; }, risky = s.unclear ? [] : rises(s.list);
  const all = count(), other = count(), doubt = count(), models = new Map(), rates = new Set(), rules = new Set(), charges = new Set(); let single = true, more = false;
  use(from, to, x => { tally(all, x); if (x.doubt) tally(doubt, x); if (x.start !== x.end) single = false; const k = x.kind.model + '|' + x.kind.speed; let m = models.get(k); if (!m) models.set(k, m = {model: x.kind.model, speed: x.kind.speed, usd: 0, tokens: 0, missing: 0}); m.usd += x.usd * x.part; m.tokens += x.tokens * x.part; m.missing += x.missing * x.part; });
  // the prices and rules behind the middle value and both ends of the range
  use(from - LAG, to, x => { if (x.kind.rate) rates.add(x.kind.rate); for (const r of x.doubt || []) rules.add(r); for (const c of x.kind.charges) charges.add(c); if (x.extra) more = true; }); aside(from, to, x => { tally(other, x); });
  // points the log can't explain, such as use on a phone. Shown, never corrected for. Those are falls while nothing was logged, and a last fall before a rise
  // that takes more than twice what was logged, going by the rest of the stretch: that reading may have been far too low
  let unlogged = 0, left = a.left; if (!s.unclear) for (let i = 1; i < s.list.length; i++) {
    const p = s.list[i - 1], r = s.list[i], down = left - r.left; if (down <= 0) continue; left = r.left;
    // a reading that repeats the one before may be an old one. Then the bar may have begun to fall earlier
    let j = i - 1; while (j && s.list[j - 1].left === p.left && p.read - s.list[j - 1].read <= LINGER) j--;
    let any = false, near = 0, before = 0; const start = s.list[j].read - LAG; use(p.read - LAG, r.read, () => any = true); const last = i === s.list.length - 1 && (s.end === 'reset' || s.end === 'unclear'); if (any && !last) continue;
    use(start, r.read, x => { near += x.usd; }); if (start > from) use(from, start, x => { before += x.usd * x.part; });
    const rest = points - down, known = rest > e, little = known && (down - e) * before / rest > 2 * near;
    if (any ? down > e && little : !near || !known || little) unlogged += down;
  }
  const why = s.unclear ? 'unclear' : !points ? null : s.silent.length ? 'silent' : points > e && !all.tokens ? 'unlogged' : all.tokens && all.missing / all.tokens > UNPRICED ? 'unpriced' : null;
  const counts = mine.reduce((n, o) => n * o.counts, 1), fits = points >= LEAST - 1e-9 && (single ? to - from > SLOT : to - from >= SHORTEST);
  const worth = (usd, [low, high]) => points > e && !s.unclear ? {mid: usd / points * 100, low: low * 100, high: high / (points - e) * 100} : null, bar = worth(all.usd, range());
  return {from, to, start: s.start, end: s.end, full: s.start === 'reset' && (s.end === 'reset' || s.end === 'empty'), plan: a.plan, offers: mine.map(o => o.id), counts, points, usd: all.usd, state: why ? 'out' : fits ? 'used' : 'short', why, machines: s.silent,
    bar, api: more ? worth(all.usd + all.extra, range(true)) : bar, // as the plan counts, and at full API prices
    unpriced: all.tokens ? all.missing / all.tokens : 0, unlogged, mix: [...models.values()].sort((x, y) => y.usd - x.usd), announced: s.start === 'reset' ? resets.find(r => r.app === limit.app && Math.abs(time(r.from) - from) <= ANNOUNCED)?.id ?? null : null,
    // the bar ran empty before this reading, nobody knows when. So those points and that use are shown, not counted
    tail: s.tail && s.tail.points > 0 ? {...s.tail, usd: most(use, to, s.tail.to)} : null,
    doubt: {...doubt, rules: [...rules]}, offplan: other, rates: [...rates], charges: [...charges]};
}

function stretches(limit, readings, use, aside, need, heard, offers, resets) {
  const out = []; let now = null;
  const close = why => { if (now) { now.end = now.empty ? 'empty' : why; if (now.list.length > 1 || now.tail?.points > 0) out.push(now); } now = null; };
  for (const [i, r] of readings.entries()) {
    const p = readings[i - 1];
    // readings that can mean two things. They take part in nothing
    if (r.unclear) { close('unclear'); out.push({unclear: true, start: 'unclear', end: 'unclear', points: r.points, list: [r, {read: r.to}], silent: []}); continue; }
    if (now) {
      const why = cut(p, r, limit, offers), shared = why === 'edge';
      if (why && !shared) { close(why); now = {start: why, list: [r], silent: null}; continue; }
      // an empty bar can't move, and use after that is paid for some other way. The last reading above empty ends the stretch
      if (r.left <= 0 && !now.empty) { now.empty = true; now.tail = {to: r.read, points: p.left}; }
      if (!now.empty) {
        const quiet = silent(need, heard, p.read, r.read);
        // silence splits a stretch, so one sleeping laptop doesn't cost a whole week
        if (now.silent && !now.silent.length !== !quiet.length) { close('silent'); now = {start: 'silent', list: [p], silent: null}; }
        now.silent = [...new Set([...now.silent || [], ...quiet])]; now.list.push(r);
      }
      // a reading right on an offer's edge ends one stretch and starts the next
      if (shared) { close('offer'); now = {start: 'offer', list: [r], silent: null}; }
    } else now = {start: r.cut ?? null, list: [r], silent: null};
  }
  close(null);
  for (const s of out) s.silent ??= [];
  return out.map(s => measure(s, limit, use, aside, offers, resets));
}

// ---- the figure for a set of stretches: the middle one, where each weighs as much as the points it covers
function middle(l) {
  const a = l.slice().sort((x, y) => x.v - y.v), half = sum(a, x => x.w) / 2; let n = 0;
  for (let i = 0; i < a.length; i++) { n += a[i].w; if (Math.abs(n - half) < 1e-9 && a[i + 1]) return (a[i].v + a[i + 1].v) / 2; if (n > half) return a[i].v; }
  return a.at(-1)?.v ?? null;
}
function figure(l, mins, scale = () => 1, bar = 'bar') {
  if (!l.length) return null;
  const mid = middle(l.map(s => ({v: s[bar].mid * scale(s), w: s.points}))), low = Math.min(...l.map(s => s[bar].low * scale(s))), high = Math.max(...l.map(s => s[bar].high * scale(s))), m = mins === WEEK ? WEEKS : null;
  return {mid, low, high, month: m && {mid: mid * m, low: low * m, high: high * m}};
}
const mixed = l => { const usd = sum(l, s => s.usd); return [...group(l.flatMap(s => s.mix), m => m.model + '|' + m.speed).values()].map(g => ({model: g[0].model, speed: g[0].speed, usd: sum(g, m => m.usd), share: usd ? sum(g, m => m.usd) / usd : 0})).sort((a, b) => b.usd - a.usd); };

function summary(all, limit, code, {plans, offers, now, offplan, logged}) {
  const used = all.filter(s => s.state === 'used'), last = used.at(-1), same = used.filter(s => last && s.offers.join() === last.offers.join());
  // only the stretch that is still going can grow. After a cut it starts again from zero
  const open = all.at(-1)?.state === 'short' && all.at(-1).end === null ? all.at(-1).points : 0;
  const p = code != null && plans.find(p => p.app === limit.app && p.code === code && during(p, last?.to ?? now)), rates = [...new Set(used.flatMap(s => s.rates))], charges = [...new Set(used.flatMap(s => s.charges))], solo = used.flatMap(s => s.mix[0]?.usd >= SOLO * s.usd * (1 - 1e-9) && s.usd ? [{s, k: s.mix[0].model + '|' + s.mix[0].speed}] : []);
  const out = all.filter(s => s.state === 'out'), short = all.filter(s => s.state === 'short'), enough = n => n >= LEAST - 1e-9;
  // every request that didn't draw on the plan, whether or not it falls in a stretch
  const paid = [...offplan?.rates ?? []], doubt = Object.fromEntries(['requests', 'tokens', 'usd', 'missing'].map(k => [k, sum(used, s => s.doubt[k])])), rules = [...new Set(used.flatMap(s => s.doubt.rules))].sort();
  const reason = used.length ? null : enough(open) ? 'brief' : out.some(s => enough(s.points)) ? 'out' : short.some(s => s.tail && enough(s.points + s.tail.points)) ? 'emptied' : 'few';
  // use in the measured time whose account is a guess or not known, as a share of everything this app logged then, on any account and off the plan too
  const then = {all: count(), unassigned: count(), unsure: count()}; for (const s of used) logged(s.from, s.to, (tank, x) => { tally(then.all, x); if (tank === UNASSIGNED + limit.app) tally(then.unassigned, x); else if (tank === limit.tank && x.kind.unsure) tally(then.unsure, x); });
  const part = o => ({share: then.all.usd ? o.usd / then.all.usd : 0, usd: o.usd, tokens: o.tokens});
  return {
    plan: {code, name: p?.name ?? null, usd: p?.usd ?? null, confirmed: p?.confirmed ?? false, version: p?.id ?? null}, state: used.length ? 'ready' : 'measuring', need: used.length ? 0 : Math.max(0, LEAST - open), reason,
    measured: figure(same, limit.mins), normal: figure(used, limit.mins, s => s.counts),
    api: {measured: figure(same, limit.mins, undefined, 'api'), normal: figure(used, limit.mins, s => s.counts, 'api')}, charges: {rules: charges.map(c => c.id).sort(), confirmed: charges.every(c => c.confirmed)},
    offers: offers.filter(o => last?.offers.includes(o.id)).map(o => ({id: o.id, name: o.name, counts: o.counts, on: during(o, now)})),
    points: sum(used, s => s.points), count: used.length, cycles: used.filter(s => s.full).length, from: used[0]?.from ?? null, to: last?.to ?? null,
    models: [...group(solo, x => x.k).values()].map(l => { const s = l.map(x => x.s); return {model: s[0].mix[0].model, speed: s[0].mix[0].speed, normal: figure(s, limit.mins, s => s.counts), points: sum(s, s => s.points), count: s.length}; }),
    mix: mixed(used), unlogged: sum(used, s => s.unlogged),
    out: [...group(out, s => s.why)].map(([why, l]) => ({why, count: l.length, points: sum(l, s => s.points), machines: [...new Set(l.flatMap(s => s.machines))], models: why === 'unpriced' ? [...new Set(l.flatMap(s => s.mix.filter(m => m.missing > 0).map(m => m.model)))] : []})),
    offplan: offplan?.all.tokens ? {...bare(offplan.all), rules: [...offplan.rules].sort(), rates: paid.map(r => r.id).sort(), confirmed: paid.length > 0 && paid.every(r => r.confirmed)} : null,
    unassigned: part(then.unassigned), unsure: part(then.unsure), doubt: rules.length ? {...doubt, rules} : null, rates: rates.map(r => r.id).sort(), confirmed: rates.length > 0 && rates.every(r => r.confirmed), stretches: all.map(({rates, charges, ...s}) => ({...s, rates: rates.map(r => r.id).sort(), charges: charges.map(c => c.id).sort()})),
  };
}

// a limit on one model counts that model's tokens alone. Its name is part of the model's: Fable, claude-fable-5-2
const covers = limit => { const name = slug(limit.name || limit.part.split(':')[1]); return model => !limit.scoped || !!name && ('-' + slug(model) + '-').includes('-' + name + '-'); };

const UNASSIGNED = 'unassigned:';   // tanks of use that couldn't be matched to an account. They're never a plan

// what a limit showed when a request was made: 'open', 'empty', 'either' or null when it wasn't there
export function shown(l, start, end = start) {
  let a = 0, z = l.length; while (a < z) { const m = a + z >> 1; if (l[m].read <= start) a = m + 1; else z = m; }
  const r = l[a - 1]; if (!r) return null;
  const empty = r.left <= 0, over = r.resets > r.read ? r.resets : Infinity, next = l[a];
  if (empty && start >= over) return 'open';
  // too old to go by, unless the limit was still there later in the same window
  if (start - r.read > lapse(r.mins) && !(empty && over < Infinity) && !(next?.resets && r.resets && near(next.resets, r.resets))) return null;
  // a reading that says otherwise, before the request could have ended or next after it. It only tells when it comes before the reset
  for (; a < l.length; a++) { if (l[a].left <= 0 !== empty && (empty ? l[a].read < over || end >= over : true)) return 'either'; if (l[a].read > end) break; }
  return empty ? end >= over ? 'either' : 'empty' : 'open';
}

// bars: changes, as in the contract. snaps: the same bars every 10 minutes, which show that an unchanged bar was still being read.
// tokens: rows ({at}) or 10-minute totals ({slot, n}), not both for the same use. Any iterable will do and it's read once, so rows can come straight from a database. In time order it needs the least memory.
// heard: [{machine, slot}], the slots a machine has sent in full. senders: [{machine, caught}], how far each got in the slot it's working on.
// offplan: rules for use that doesn't draw on the plan. It's counted apart, and it's never in a figure, in the 2% without a price or in logged use.
// A rule can hold for some plans only: `plans` says which, `except` which not. `bar` is the limit that other plans have for this use: when it's empty, the use is off the plan as well.
// For an unknown code that limit decides, as it was at the time. When nothing does, the use counts as the plan's, `doubt` shows it and the range allows for both.
// charges: where the plan charges its use differently from the API. `normal` and `measured` go by them, `api` has both at full API prices.
// resets: announced ones, which only label a cut the bar already made.
// machines: [{id, from, to, tanks}], all but id optional. A machine that isn't listed is needed from its first sign of life, if it logged use the plan paid for on this tank.
export function value({bars = [], snaps = [], tokens = [], heard = [], senders = [], machines = [], rates = [], charges = [], plans = [], offers = [], offplan = [], resets = [], now}) {
  const ears = new Map(); for (const h of heard) { let s = ears.get(h.machine); if (!s) ears.set(h.machine, s = new Set()); s.add(h.slot); }
  const coverage = {ears, caught: new Map(senders.filter(s => s.caught != null).map(s => [s.machine, time(s.caught)]))}, snapped = group(snaps, s => s.tank + '|' + s.part);
  const known = group(bars.filter(b => b.read <= now && !String(b.tank).startsWith(UNASSIGNED)), b => [b.app, b.tank, b.part].join('|')), shelves = shelve(tokens, {apps: new Set([...known.values()].map(l => l[0].app)), rates, charges, offplan, now});
  // a limit's readings in order. A bar knows its plan, so it wins over a snap
  const readings = l => { const {tank, part, mins} = l[0], all = [], add = r => { if (r.read <= now && !(r.slot > now)) all.push({read: r.read, left: r.left, resets: r.resets, plan: r.plan ?? null, mins}); }; (snapped.get(tank + '|' + part) || []).forEach(add); l.forEach(add); all.sort((a, b) => a.read - b.read); return all.filter((r, i) => all[i + 1]?.read !== r.read); };
  const scoped = new Map(), shows = (limit, part) => { const k = [limit.app, limit.tank, part].join('|'); if (!scoped.has(k)) scoped.set(k, known.has(k) ? readings(known.get(k)) : []); return scoped.get(k); };
  return [...known.values()].map(l => {
    const newest = l.reduce((a, b) => b.read >= a.read ? b : a), limit = {app: newest.app, tank: newest.tank, part: newest.part, name: newest.name ?? null, scoped: !!newest.scoped, mins: newest.mins}, fits = covers(limit), fit = new Map(), covered = k => { let f = fit.get(k); if (f === undefined) fit.set(k, f = fits(k.model)); return f; };
    const raw = planned(readings(l)), planAt = at => { let a = 0, b = raw.length; while (a < b) { const m = a + b >> 1; if (raw[m].read <= at) a = m + 1; else b = m; } return raw[Math.max(0, a - 1)].plan; };
    // whether a request is off the plan (true), on it (null), or nobody can tell (the rules in doubt)
    const judge = x => {
      if (x.kind.aside) return true; if (!x.kind.rules.length) return null;
      const code = planAt(x.start), open = [];
      for (const o of x.kind.rules) { if (o.plans.includes(code)) return true; const s = o.bar ? shown(shows(limit, o.bar), x.start, x.end) : null; if (s === 'empty') return true; if (s === 'either' || !s && !o.except?.includes(code)) open.push(o.id); }
      return open.length ? open : null;
    };
    const mine = shelves.get(limit.app + '|' + limit.tank), use = (from, to, f) => mine?.each(from, to, x => { if (!covered(x.kind)) return; const j = judge(x); if (j === true) return; x.doubt = j; return f(x); }), aside = (from, to, f) => mine?.each(from, to, x => covered(x.kind) && judge(x) === true && f(x));
    const listed = new Set(machines.map(m => m.id)), signs = new Map(), asides = new Map();
    mine?.each(-Infinity, Infinity, x => {
      if (judge(x) === true) { if (covered(x.kind)) { const c = planAt(x.start); let o = asides.get(c); if (!o) asides.set(c, o = {all: count(), rates: new Set(), rules: new Set()}); tally(o.all, x); for (const r of x.kind.aside || x.kind.rules) o.rules.add(r.id); if (x.kind.rate) o.rates.add(x.kind.rate); } }
      else if (!x.kind.unsure && x.kind.machine != null && !listed.has(x.kind.machine) && !signs.has(x.kind.machine)) signs.set(x.kind.machine, x.start);
    });
    const need = [...machines.filter(m => !m.tanks || m.tanks.includes(limit.tank)), ...[...signs].map(([id, at]) => { for (const s of ears.get(id) || []) at = Math.min(at, s); return {id, from: at}; })], on = offers.filter(o => applies(o, limit));
    const all = stretches(limit, steady(raw, limit.app), use, aside, need, coverage, on, resets), code = raw.at(-1).plan, groups = group(all, s => s.plan);
    // each plan has its own bar size, so an older plan's stretches never mix with today's
    const paid = c => { const o = {all: count(), rates: new Set(), rules: new Set()}; for (const [k, v] of asides) if ((groups.has(k) ? k : code) === c) { for (const f in o.all) o.all[f] += v.all[f]; for (const r of v.rates) o.rates.add(r); for (const r of v.rules) o.rules.add(r); } return o; };
    const logged = (from, to, f) => { for (const s of shelves.values()) if (s.app === limit.app) s.each(from, to, x => { if (covered(x.kind)) f(s.tank, x); }); };
    const of = c => summary(groups.get(c) || [], limit, c, {plans, offers: on, now, offplan: paid(c), logged});
    return {...limit, read: raw.at(-1).read, left: raw.at(-1).left, ...of(code), before: [...groups.keys()].filter(c => c !== code).map(of)};
  });
}
