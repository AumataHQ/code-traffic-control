import {test} from 'node:test'; import assert from 'node:assert/strict'; import {execFileSync} from 'node:child_process'; import {value, price, LEAST} from '../usage-value.js'; import {RATES, CHARGES, PLANS, OFFERS, OFFPLAN, RESETS} from '../usage-rates.js';
// made-up prices: a million tokens of output from `big` cost $10, from `small` $1
const MIN = 6e4, H = 60 * MIN, SLOT = 10 * MIN, T = Math.ceil(1e12 / SLOT) * SLOT, WEEK = 10080, usd = n => ({input: n / 10, cached: n / 100, write5: n / 8, write1: n / 5, output: n});
const rate = (model, n, o = {}) => ({id: model + '@1', app: 'claude', model, speed: 'standard', usd: usd(n), from: null, to: null, confirmed: true, ...o});
const rates = [rate('big', 10), rate('small', 1), rate('claude-fable-9', 20), rate('big', 10, {app: 'codex', id: 'c-big@1', usd: {...usd(10), write5: null, write1: null}})];
const bar = (at, left, o = {}) => ({app: 'claude', tank: 'a', part: 'weekly_all', name: null, scoped: false, mins: WEEK, left, resets: T + 150 * H, read: T + at, seen: null, plan: 'p', ...o});
const row = (at, millions, o = {}) => ({at: T + at, app: 'claude', tank: 'a', machine: 'm', model: 'big', speed: null, input: 0, cached: 0, write5: 0, write1: 0, output: millions * 1e6, ...o});
// a bar falling `each` points an hour, and $`cost` of use in the middle of every hour
const fall = (from, hours, each, o = {}, start = 0) => [...Array(hours + 1).keys()].map(i => bar(start + i * H, +(from - i * each).toFixed(6), o)), burn = (hours, cost, o = {}, start = 0) => [...Array(hours).keys()].map(i => row(start + i * H + 30 * MIN, cost / 10, o));
const heard = (machine = 'm', from = -24, to = 400, not = () => false) => { const l = []; for (let s = T + from * H; s < T + to * H; s += SLOT) if (!not(s - T)) l.push({machine, slot: s}); return l; }, ears = heard();
const all = o => value({rates, plans: [], offers: [], heard: ears, now: T + 400 * H, ...o}), one = o => all(o)[0], about = (a, b, by = 1e-6) => assert.ok(Math.abs(a - b) <= by * Math.max(1, Math.abs(b)), `${a} is not about ${b}`);

test('$500 over 20 points means a full bar is worth $2,500', () => {
  const r = one({bars: fall(90, 10, 2), tokens: burn(10, 50)}); assert.equal(r.state, 'ready'); about(r.measured.mid, 2500); about(r.normal.mid, 2500); about(r.measured.month.mid, 2500 * 4.345);
  assert.deepEqual([r.points, r.count, r.need, r.rates, r.confirmed], [20, 1, 0, ['big@1'], true]); assert.ok(r.measured.low < 2500 && r.measured.high > 2500);
});
test('only a weekly limit gets a month', () => assert.equal(one({bars: fall(90, 4, 5, {mins: 9000}), tokens: burn(4, 50)}).measured.month, null));
test('rounding goes in the range: 1 point for Codex, 0.1 for Claude', () => {
  const c = one({bars: fall(90, 10, 2), tokens: burn(10, 50)}).measured; about(c.low, 500 / 20.1 * 100); about(c.high, 500 / 19.9 * 100);
  const x = one({bars: fall(90, 10, 2, {app: 'codex'}), tokens: burn(10, 50, {app: 'codex'})}).measured; about(x.low, 500 / 21 * 100); about(x.high, 500 / 19 * 100);
});
test('below 10 points it is still measuring, and says how far it has to go', () => {
  const r = one({bars: fall(90, 9, 1), tokens: burn(9, 20)}); assert.deepEqual([r.state, r.measured, r.normal, r.need, r.out], ['measuring', null, null, 1, []]); assert.equal(LEAST, 10);
  assert.equal(one({bars: fall(90, 10, 1), tokens: burn(10, 20)}).state, 'ready');
});
test('one 10-minute slice never makes a figure', () => assert.equal(one({bars: [bar(0, 90), bar(9 * MIN, 60)], tokens: [row(5 * MIN, 30)]}).state, 'measuring'));
test('a reset starts a new stretch, by its time or by the bar rising early', () => {
  const late = {resets: T + 318 * H}, tokens = [...burn(10, 50), ...burn(10, 50, {}, 11 * H)];
  for (const o of [late, {}]) { const r = one({bars: [...fall(90, 10, 2), ...fall(100, 10, 2, o, 11 * H)], tokens}); assert.deepEqual([r.count, r.points, r.stretches[1].start], [2, 40, 'reset']); about(r.measured.mid, 2500); }
  assert.equal(one({bars: [...fall(90, 10, 2), bar(11 * H, 70, late), bar(12 * H, 65, late)], tokens}).stretches.length, 2, 'the time moved, the bar didn’t rise');
});
test('several resets in a day', () => {
  const bars = [], tokens = []; for (let i = 0; i < 5; i++) { const at = i * 5 * H, o = {part: 'session', mins: 300, resets: T + at + 5 * H}; for (let m = 0; m < 290; m += 10) { bars.push(bar(at + m * MIN, 100 - m / 5, o)); tokens.push(row(at + m * MIN + 5 * MIN, 1)); } }
  const r = one({bars, tokens}); assert.deepEqual([r.count, r.cycles], [5, 3]); about(r.measured.mid, 500, .001);
});
test('small upward noise isn’t a reset, and noise can’t add up to hide one', () => {
  const wobble = fall(90, 10, 2, {app: 'codex'}).flatMap((b, i) => i ? [b, {...b, left: b.left + 1, read: b.read + 20 * MIN}] : [b]), r = one({bars: [...wobble, bar(11 * H, 70, {app: 'codex'})], tokens: burn(10, 50, {app: 'codex'})});
  assert.deepEqual([r.count, r.points], [1, 20]);
  assert.equal(one({bars: [bar(0, 50), bar(H, 50.3), bar(2 * H, 50.6), bar(3 * H, 50.5)], tokens: []}).stretches.length, 2, 'measured against the lowest so far');
});
const at = (...l) => l.map(([m, left, o]) => bar(m * MIN, left, o)), use = (...l) => l.map(([m, cost, o]) => row(m * MIN, cost / 10, o)), parts = r => r.stretches.map(s => [(s.from - T) / MIN, (s.to - T) / MIN, s.start, s.end, s.why ?? s.state, s.points]);
test('an old reading among newer ones cuts, and nothing is joined across it', () => {
  const clean = fall(90, 10, 2), r = one({bars: [...clean, bar(5 * H + MIN, 96), bar(5 * H + 2 * MIN, 80)], tokens: burn(10, 50)});
  assert.deepEqual(parts(r), [[0, 300, null, 'unclear', 'used', 10], [300, 360, 'unclear', 'unclear', 'unclear', 2], [360, 600, 'unclear', null, 'short', 8]]); about(r.measured.mid, 2500); assert.deepEqual(r.out, [{why: 'unclear', count: 1, points: 2, machines: [], models: []}]);
});
test('old readings that linger after a reset don’t move the cut', () => {
  const next = {resets: T + 318 * H}, mixed = [...Array(10).keys()].map(i => bar(10 * H + (2 * i + 1) * MIN, i % 2 ? 70 : 100, i % 2 ? {} : next)), r = one({bars: [...fall(90, 10, 2), ...mixed, ...fall(98, 9, 2, next, 11 * H)], tokens: burn(20, 50)});
  assert.deepEqual(r.stretches.map(s => [(s.from - T) / MIN, (s.to - T) / MIN, s.points]), [[0, 600, 20], [601, 1200, 20]]);
});
test('a reading without a reset time still counts after a reset', () => assert.equal(one({bars: [bar(0, 50), ...fall(100, 10, 2, {resets: T + 318 * H}, H).map((b, i) => i % 2 ? {...b, resets: null} : b)], tokens: burn(11, 50)}).stretches.at(-1).points, 20));
test('an empty bar can’t move, so later use isn’t counted', () => {
  const r = one({bars: [bar(0, 30), ...fall(100, 10, 10, {resets: T + 160 * H}, H), bar(20 * H, 100, {resets: T + 330 * H})], tokens: [...burn(10, 50, {}, H), ...burn(8, 900, {}, 11 * H)], snaps: []});
  assert.deepEqual([r.points, r.cycles], [90, 1]); about(r.measured.mid, 500);
});
test('a plan change starts a new stretch, and the old plan keeps its own figure', () => {
  const bars = [...fall(90, 10, 2), ...fall(69, 10, 1, {plan: 'q'}, 11 * H)], plans = [{id: 'q@1', app: 'claude', code: 'q', name: 'Quick', usd: 30, from: null, to: null, confirmed: true}];
  const r = one({bars, plans, tokens: [...burn(10, 50), ...burn(10, 50, {}, 11 * H)]}); about(r.measured.mid, 5000); assert.deepEqual([r.plan.name, r.plan.usd, r.before.length, r.before[0].plan.code], ['Quick', 30, 1, 'p']); about(r.before[0].measured.mid, 2500);
});
test('a missing plan code doesn’t split a stretch', () => assert.equal(one({bars: fall(90, 10, 2).map((b, i) => i % 3 ? {...b, plan: null} : b), tokens: burn(10, 50)}).count, 1));
test('a gap in readings starts a new stretch, unless the 10-minute snaps show the bar was being read', () => {
  const bars = [...fall(90, 10, 2), ...fall(70, 10, 2, {}, 20 * H)], tokens = [...burn(10, 50), ...burn(10, 50, {}, 20 * H)], snaps = []; for (let s = 10 * H; s < 20 * H; s += SLOT) snaps.push({tank: 'a', part: 'weekly_all', slot: T + s, left: 70, resets: T + 150 * H, read: T + s + 1, seen: null});
  assert.equal(one({bars, tokens}).stretches[1].start, 'gap'); const r = one({bars, tokens, snaps}); assert.deepEqual([r.count, r.points], [1, 40]);
  assert.equal(one({bars, tokens, snaps: snaps.map(s => ({...s, read: T + 10 * H}))}).count, 2, 'a stale bar stays stale');
});
test('a silent machine leaves out its part of a stretch, and only that', () => {
  const two = [...ears, ...heard('n', -24, 400, s => s >= 12 * H && s < 14 * H)], r = one({bars: fall(95, 30, 2), tokens: burn(30, 50), heard: two, machines: [{id: 'm'}, {id: 'n'}]});
  assert.deepEqual(r.out, [{why: 'silent', count: 1, points: 8, machines: ['n'], models: []}], 'the readings on its edges need use from inside the silence too'); assert.deepEqual([r.count, r.points], [2, 52]); about(r.measured.mid, 2500);
  assert.equal(one({bars: fall(95, 30, 2), tokens: burn(30, 50), heard: []}).state, 'measuring', 'nobody listed, but it logged use');
  const some = o => one({bars: fall(95, 30, 2), tokens: burn(30, 50), heard: two, machines: [{id: 'n', ...o}]}).out.length; assert.deepEqual([some({to: T + 11 * H}), some({from: T + 15 * H}), some({tanks: ['b']}), some({})], [0, 0, 0, 1]);
});
test('more than 2% of tokens without a price leaves a stretch out, and names the model', () => {
  const r = n => one({bars: fall(90, 10, 2), tokens: [...burn(10, 50), row(H, n, {model: 'mystery'})]});
  assert.equal(r(1).state, 'ready'); assert.ok(r(1).stretches[0].unpriced > .019); const x = r(1.1); assert.equal(x.state, 'measuring'); assert.deepEqual([x.out[0].why, x.out[0].models], ['unpriced', ['mystery']]);
});
test('a bar that moved with no logged use is left out', () => assert.deepEqual(one({bars: fall(90, 10, 2), tokens: [row(20 * H, 1)]}).out.map(o => [o.why, o.points]), [['unlogged', 20]]));
test('points that went with nothing logged are shown, not corrected for', () => { const r = one({bars: fall(90, 10, 2), tokens: burn(5, 50)}); assert.equal(r.unlogged, 10); about(r.measured.mid, 1250); });
test('a single reading that is far too low counts as points without a log, also while work goes on', () => {
  const odd = (left, later = 88) => one({bars: [...fall(90, 10, 2), bar(10.5 * H, left), ...fall(later, 10, 2, {}, 11 * H)], tokens: [...burn(10, 50), row(10.25 * H, 25), ...burn(10, 50, {}, 11 * H)]});
  const r = odd(30); assert.equal(r.stretches[0].points, 60); assert.equal(r.unlogged, 40); assert.equal(odd(69, 69).unlogged, 0, 'a fall the log explains');
  const totals = one({bars: [...fall(90, 10, 2), bar(10.5 * H, 69), ...fall(100, 10, 2, {}, 11 * H)], tokens: [...burn(10, 50), row(10.25 * H, 25), ...burn(10, 50, {}, 11 * H)].map(({at, ...t}) => ({...t, slot: at - at % SLOT, n: 1}))}); assert.equal(totals.unlogged, 0);
});
test('a real burst that reaches the bar a little later isn’t taken for a low reading', () => {
  const r = one({bars: [...fall(90, 10, 1), bar(10.2 * H, 60), ...fall(100, 10, 2, {}, 11 * H)], tokens: [...burn(10, 25), row(10 * H - 2 * MIN, 50), ...burn(10, 50, {}, 11 * H)].map(t => t.at === T + 10 * H - 2 * MIN ? {...t, output: 50e6} : t)});
  assert.equal(r.stretches[0].points, 30); assert.equal(r.unlogged, 0);
});
test('a bar that wobbles by its own rounding isn’t use without a log', () => {
  const codex = {app: 'codex', part: 'codex:secondary'}, r = one({bars: [...fall(90, 10, 1, codex), bar(10.5 * H, 81, codex), bar(11 * H, 80, codex)], tokens: burn(10, 25, {app: 'codex'}), rates: rates.map(r => ({...r, app: 'codex'}))});
  assert.deepEqual([r.points, r.unlogged], [10, 0]);
});
test('an odd number alone never leaves a stretch out', () => {
  const r = one({bars: [...fall(90, 10, 2), ...fall(100, 10, 2, {}, 11 * H)], tokens: [...burn(10, 50), ...burn(10, 5000, {}, 11 * H)]}); assert.deepEqual([r.count, r.out], [2, []]); assert.ok(r.measured.low < 2500 && r.measured.high > 250000);
});
test('a longer stretch weighs more in the middle value', () => about(one({bars: [...fall(90, 10, 1), ...fall(100, 10, 8, {}, 11 * H)], tokens: [...burn(10, 50), ...burn(10, 50, {}, 11 * H)]}).measured.mid, 625));
test('a model gets its own figure at 90% of the value, otherwise the mix is shown', () => {
  const mix = small => one({bars: fall(90, 10, 2), tokens: [...burn(10, 50), row(H, small, {model: 'small'})]});
  const a = mix(50); assert.deepEqual(a.models.map(m => m.model), ['big']); const b = mix(100); assert.deepEqual(b.models, []); assert.deepEqual(b.mix.map(m => [m.model, +m.share.toFixed(3)]), [['big', .833], ['small', .167]]);
});
test('a limit on one model counts that model alone', () => {
  const scoped = {part: 'weekly_scoped:Fable', name: 'Fable', scoped: true}, [w, f] = all({bars: [...fall(90, 10, 2), ...fall(90, 10, 4, scoped)], tokens: [...burn(10, 50), ...burn(10, 20, {model: 'claude-fable-9'})]});
  about(w.measured.mid, (500 + 400) / 20 * 100); about(f.measured.mid, 400 / 40 * 100); assert.deepEqual(f.mix.map(m => m.model), ['claude-fable-9']);
});
test('fast mode is kept apart and needs a price of its own', () => {
  const tokens = burn(10, 50, {speed: 'fast'}), bars = fall(90, 10, 2); assert.equal(one({bars, tokens}).out[0].why, 'unpriced');
  const r = one({bars, tokens: [...tokens, ...burn(10, 50)], rates: [...rates, rate('big', 20, {speed: 'fast', id: 'big-fast@1'})]}); assert.deepEqual(r.mix.map(m => [m.speed, m.usd]), [['fast', 1000], ['standard', 500]]); assert.deepEqual(r.models, []);
});
test('an unknown price is never a guess, and never zero', () => {
  const t = {...row(0, 1, {app: 'codex'}), write5: 5e5}, p = price(t, rates); assert.deepEqual([p.usd, p.tokens, p.missing], [10, 1.5e6, 5e5]);
  assert.equal(price(row(0, 1, {model: null}), rates).missing, 1e6);
});
test('a long prompt puts the whole request at the long price, by its own size or by the band of its total', () => {
  const r = [rate('big', 10, {long: {over: 272000, usd: usd(30)}})], h = [rate('big', 10, {long: {over: 100000, usd: usd(30)}})], t = (cached, o) => ({...row(0, 1), cached, ...o}), out = (x, l = r) => { const p = price(x, l); return p.missing ? null : Math.round(p.usd); };
  assert.deepEqual([out(t(272000)), out(t(272001)), out(t(200000, {input: 50000, write5: 22000, write1: 1}))], [10, 30, 30], 'cached and written tokens count');
  assert.deepEqual([0, 1, 2].map(band => out(t(9e5, {n: 9, band}))), [10, 10, 30]); assert.deepEqual([0, 1, 2].map(band => out(t(9e5, {n: 9, band}), h)), [10, 30, 30]);
  assert.deepEqual([out(t(272000, {n: 9})), out(t(9e5, {n: 9}))], [10, null], 'no band: known to be short, or not known at all');
});
// a million tokens at $10, twice that for a long prompt, and cache writes at a quarter more than input
const LONG = [rate('big', 10, {app: 'codex', long: {over: 272000, usd: usd(20)}}), rate('other', 10, {app: 'codex', id: 'other@1', long: {over: 272000, usd: usd(20)}}), rate('big', 10, {id: 'claude@1', long: {over: 272000, usd: usd(20)}})];
const RULES = [{id: 'no-long', app: 'codex', model: 'big', long: false, from: T + 5 * H, to: null, confirmed: true}, {id: 'long', app: 'codex', model: null, long: true, from: null, to: null, confirmed: false}, {id: 'writes', app: 'codex', model: null, writes: 'input', from: null, to: null, confirmed: false}];
test('a plan’s own way of charging decides the value, and the rest of the API price is kept apart', () => {
  const p = (at, o) => { const x = price(row(at, 1, {app: 'codex', ...o}), LONG, RULES); return [+x.usd.toFixed(6), +x.extra.toFixed(6), x.charges.map(c => c.id).join(), x.missing]; }, far = {cached: 3e5};
  assert.deepEqual(p(5 * H, {}), [10, 0, '', 0]); assert.deepEqual(p(5 * H, far), [10.03, 10.03, 'no-long', 0]); assert.deepEqual(p(5 * H - 1, far), [20.06, 0, 'long', 0], 'before the rule began'); assert.deepEqual(p(5 * H, {...far, model: 'other'}), [20.06, 0, 'long', 0], 'a rule for one model says nothing about another');
  assert.deepEqual(p(5 * H, {write5: 1e5, write1: 1e5}), [10.2, .125, 'writes', 0], 'written tokens were input too, so they cost what input costs'); assert.deepEqual(p(5 * H, {write5: 4e5}), [10.4, 10.6, 'no-long,writes', 0]); assert.deepEqual(p(5 * H, {write5: 4e5, model: 'other'}), [20.8, .2, 'long,writes', 0], 'at the long price of input');
  assert.deepEqual(p(5 * H, {...far, app: 'claude'}), [20.06, 0, '', 0]); assert.deepEqual(p(5 * H, {n: 9, band: 2, ...far}), [10.03, 10.03, 'no-long', 0]); assert.deepEqual(p(5 * H, {n: 9, cached: 9e5}), [0, 0, '', 1.9e6], 'can’t be told');
});
test('both figures are there: as the plan charges, and at full API prices', () => {
  const app = 'codex', bars = fall(90, 10, 2, {app}), o = {bars, rates: LONG, charges: RULES}, r = one({...o, tokens: [...burn(5, 50, {app}), ...burn(5, 50, {app, cached: 1e6}, 5 * H)]});
  about(r.measured.mid, 500.5 / 20 * 100); about(r.api.measured.mid, 751 / 20 * 100); about(r.api.normal.month.mid, 3755 * 4.345); assert.ok(r.api.measured.low > r.measured.high); assert.deepEqual(r.charges, {rules: ['no-long'], confirmed: true}); assert.equal(r.confirmed, true);
  const other = one({...o, tokens: burn(10, 50, {app, model: 'other', cached: 1e6})}); assert.deepEqual(other.charges, {rules: ['long'], confirmed: false}); assert.deepEqual(other.api, {measured: other.measured, normal: other.normal});
  const plain = one({...o, tokens: burn(10, 50, {app})}); assert.deepEqual([plain.charges, plain.api.normal], [{rules: [], confirmed: true}, plain.normal]);
  // use off the plan is shown at its full price
  const off = one({...o, tokens: [...burn(10, 50, {app}), ...burn(1, 10, {app, speed: 'free', cached: 1e6}, 6 * H)], rates: [...LONG, {...LONG[0], id: 'free@1', speed: 'free'}], offplan: [{id: 'free', app, model: null, speed: 'free', from: null, to: null}]}); about(off.offplan.usd, 20.2); assert.equal(off.offplan.extra, undefined);
  const c = one({bars: fall(90, 10, 2), rates: LONG, charges: RULES, tokens: burn(10, 50, {cached: 1e6, write5: 1e5})}); assert.deepEqual([c.charges.rules, c.api.measured], [[], c.measured], 'Claude has no such rule');
});
test('only GPT-6.1 Sol is known to have no surcharge for long prompts in a plan', () => {
  const p = (model, day, o) => { const x = price({at: Date.parse(day), app: 'codex', model, speed: null, input: 3e5, cached: 0, write5: 0, write1: 0, output: 0, ...o}, RATES, CHARGES); return [+x.usd.toFixed(6), +x.extra.toFixed(6), x.charges.map(c => c.confirmed).join()]; };
  assert.deepEqual(p('gpt-6.1-sol', '2026-10-12'), [.6, .6, 'true']); assert.deepEqual(p('gpt-6.1-sol', '2026-10-11T23:59:59Z'), [1.2, 0, 'false']); assert.deepEqual(p('gpt-6.1-sol', '2026-12-01', {speed: 'fast'}), [1.2, 1.2, 'true'], 'Fast costs twice as much in the API');
  for (const m of new Set(RATES.filter(r => r.app === 'codex' && r.model !== 'gpt-6.1-sol').map(r => r.model))) { const [, extra, sure] = p(m, '2026-12-20'); assert.deepEqual([extra, sure], [0, 'false'], m); }
  assert.deepEqual(p('gpt-6.2-sol', '2026-12-20', {input: 0, write5: 1e5}), [.2, .05, 'false']); assert.ok(CHARGES.every(c => c.app === 'codex'), 'Claude stays at API prices');
});
test('use that doesn’t draw on the plan is counted apart', () => {
  const offplan = [{id: 'fast', app: 'claude', model: null, speed: 'fast', from: null, to: null}, {id: 'free', app: 'claude', model: 'free', speed: null, from: T + 5 * H, to: null}], bars = fall(90, 10, 2), fast = burn(10, 70, {speed: 'fast', model: 'mystery'}), free = o => burn(5, 70, {model: 'free', ...o}, 5 * H);
  const r = one({bars, tokens: [...burn(10, 50), ...fast, ...free(), ...free({speed: 'fast'})], offplan}); about(r.measured.mid, 2500); assert.deepEqual([r.out, r.mix.map(m => m.model), r.stretches[0].unpriced], [[], ['big'], 0]); assert.deepEqual(r.offplan, {requests: 20, tokens: 1.4e8, usd: 0, missing: 1.4e8, rules: ['fast', 'free'], rates: [], confirmed: false});
  assert.equal(one({bars, tokens: burn(10, 50), offplan}).offplan, null); assert.deepEqual(one({bars, tokens: fast, offplan}).out.map(o => o.why), ['unlogged'], 'it can’t have moved the bar');
  assert.deepEqual(one({bars, tokens: [...burn(10, 50), ...burn(5, 70, {model: 'free'})], offplan}).out.map(o => o.why), ['unpriced'], 'before the rule began'); assert.equal(one({bars, tokens: [...burn(10, 50), ...free({app: 'codex'})], offplan}).offplan, null, 'another app’s rule');
});
test('Codex’s automatic reviews are off the plan from 7 October 2026, and have no price before', () => {
  const day = Date.parse('2026-10-07T00:00:00Z'), run = start => { const at = h => start + h * H, x = {app: 'codex', tank: 'a', machine: 'm'}, hear = []; for (let s = at(-1); s < at(12); s += SLOT) hear.push({machine: 'm', slot: s});
    return value({bars: [...Array(11).keys()].map(i => bar(0, 90 - 2 * i, {app: 'codex', part: 'codex:primary', read: at(i), resets: at(100)})), tokens: [...Array(10).keys()].flatMap(i => [{...row(0, 1, x), at: at(i + .5), model: 'gpt-6-luna'}, {...row(0, 1, x), at: at(i + .5), model: 'codex-auto-review'}]), heard: hear, rates: RATES, offplan: OFFPLAN, now: at(12)})[0]; };
  const after = run(day), before = run(day - 11 * H); assert.deepEqual([after.state, after.offplan.tokens], ['ready', 1e7]); assert.deepEqual([before.state, before.out[0].models, before.offplan], ['measuring', ['codex-auto-review'], null]);
});
test('an announced reset labels a cut and never makes one', () => {
  const resets = [{id: 'said', app: 'claude', from: T + 10 * H, to: T + 10 * H}], tokens = burn(21, 50); assert.equal(one({bars: fall(90, 20, 2), tokens, resets}).count, 1);
  const r = one({bars: [...fall(90, 10, 2), ...fall(100, 10, 2, {}, 11 * H)], tokens, resets}); assert.deepEqual(r.stretches.map(s => s.announced), [null, 'said']);
});
test('the list prices as published', () => {
  const at = (model, day, speed = 'standard', o = {}) => { const app = model.startsWith('gpt') ? 'codex' : 'claude'; return ['input', 'cached', 'write5', 'write1', 'output'].map(k => +price({app, model, speed, at: Date.parse(day), n: 1, band: 0, ...o, [k]: 1e6}, RATES).usd.toFixed(4)); };
  assert.deepEqual(at('claude-sonnet-5-5', '2026-10-06T12:00Z'), [2, .2, 2.5, 4, 10]); assert.deepEqual(at('claude-sonnet-5-5', '2026-10-08'), [2, .1, 2.5, 4, 10]);
  assert.deepEqual(at('claude-haiku-5-5', '2026-12-30'), [.1, .01, .125, .2, .5]); assert.deepEqual(at('claude-haiku-5-5', '2026-12-30', null, {band: 1}), [.5, .05, .625, 1, 2.5]);
  assert.deepEqual(at('gpt-6.3-astra', '2026-12-30'), [8, .4, 10, 20, 40]); assert.deepEqual(at('gpt-6.3-astra', '2026-12-30', 'priority', {band: 2}), [32, 1.6, 40, 80, 120]);
  assert.deepEqual(at('gpt-6.2-sol', '2027-03-01T07:59Z', 'ultrafast'), [6, .3, 7.5, 15, 30]); assert.deepEqual(at('gpt-6.2-sol', '2027-03-01T08:00Z', 'ultrafast'), [12, .6, 15, 30, 60]); assert.deepEqual(at('gpt-6.3-astra', '2026-12-30', 'ultrafast'), [0, 0, 0, 0, 0]);
});
test('a later price leaves older results alone, and each result names its prices', () => {
  const o = {bars: fall(90, 10, 2), tokens: burn(10, 50)}, later = [...rates, rate('big', 99, {id: 'big@2', from: new Date(T + 11 * H).toISOString()})], strip = r => JSON.stringify(r); assert.equal(strip(one({...o, rates: later})), strip(one(o)));
  const r = one({bars: fall(90, 20, 2), tokens: burn(20, 50), rates: later}); assert.deepEqual(r.rates, ['big@1', 'big@2']);
});
test('an offer starts and ends a stretch, and the normal figure takes it off', () => {
  const offers = [{id: 'half', app: 'claude', name: 'Half', parts: ['weekly_all'], counts: .5, from: T + 10.5 * H, to: T + 21.5 * H}], bars = [...fall(95, 10, 2), ...fall(74, 10, 1, {}, 11 * H), ...fall(62, 10, 2, {}, 22 * H)], tokens = burn(32, 50);
  const mid = one({bars, tokens, offers, now: T + 21 * H}); assert.deepEqual([mid.offers[0].id, mid.offers[0].on, mid.stretches[1].start], ['half', true, 'offer']); about(mid.measured.mid, 5000); about(mid.normal.mid, 2500);
  const end = one({bars, tokens, offers}); assert.deepEqual([end.count, end.offers], [3, []]); about(end.measured.mid, 2500); about(end.normal.mid, 2500);
  assert.equal(one({bars, tokens, offers: [{...offers[0], parts: ['session']}]}).count, 1, 'another limit’s offer');
});
test('10-minute totals agree with the rows, and their edges go in the range', () => {
  const rows = [...Array(200).keys()].map(i => row(i * 3 * MIN + MIN, .25)), sums = new Map(); for (const r of rows) { const slot = Math.floor(r.at / SLOT) * SLOT, t = sums.get(slot) || {...r, at: undefined, slot, n: 0, output: 0}; t.n++; t.output += r.output; sums.set(slot, t); }
  const bars = [bar(4 * MIN, 90), bar(5 * H, 80), bar(9 * H + 56 * MIN, 70)], a = one({bars, tokens: rows}).measured, b = one({bars, tokens: [...sums.values()]}).measured; about(b.mid, a.mid, .01); assert.ok(b.low < a.mid && b.high > a.mid && b.high - b.low > a.high - a.low);
});
test('a bar that trails the log widens the range to hold the true figure', () => {
  const bars = fall(90, 10, 2).map(b => ({...b, read: b.read + 3 * MIN})), r = one({bars, tokens: [...burn(10, 50), row(10 * H + 2 * MIN, 4)]}).measured; about(r.mid, 2700); assert.ok(r.low < 2500);
});
test('the range holds the true value for any one delay up to five minutes', () => {
  const at = (...l) => l.map(([m, cost]) => row(m * MIN, cost / 10)), run = tokens => one({bars: [bar(0, 80), bar(30 * MIN, 70)], tokens}).measured, r = run(at([-4, 100], [15, 100], [29, 100]));
  about(r.low, 100 / 10.1 * 100); about(r.high, 200 / 9.9 * 100); // two minutes late, only the middle request moved the bar
  const more = run(at([-1, 100], [15, 100], [26, 100])); about(more.high, 300 / 9.9 * 100); about(more.low, 200 / 10.1 * 100);
});
test('made-up histories with a known value: the range holds it', () => {
  let n = 7; const rnd = () => (n = n * 16807 % 2147483647) / 2147483647, int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  for (let i = 0; i < 400; i++) {
    const full = int(50, 5000), delay = int(0, 5 * MIN), len = int(25, 200) * MIN, tokens = [...Array(int(3, 9))].map(() => row(int(-5 * MIN, len), int(2, 9) * full / 1000)), left = t => +(Math.ceil((95 - tokens.reduce((s, x) => s + (x.at - T + delay <= t && x.at - T + delay > 0 ? x.output / 1e5 : 0), 0) / full * 100) * 10 - 1e-6) / 10).toFixed(1);
    const totals = i % 2 ? tokens : [...tokens.reduce((m, x) => { const slot = Math.floor(x.at / SLOT) * SLOT, o = m.get(slot) || {...x, at: undefined, slot, n: 0, output: 0}; o.n++; o.output += x.output; return m.set(slot, o); }, new Map()).values()];
    const r = one({bars: [0, Math.floor(len / 2), len].map(t => bar(t, left(t))), tokens: totals}).measured; if (r) assert.ok(r.low <= full && r.high >= full, `${i}: ${r.low} to ${r.high}, not ${full}`);
  }
});
test('no rise is ever joined, whatever the delay, and the first value that both answers allow starts the next stretch', () => {
  const late = one({bars: at([0, 100], [30, 95], [32, 100], [36, 80], [60, 70]), tokens: use([15, 50], [29.5, 200], [48, 100])}); about(late.measured.mid, 1000); assert.deepEqual(parts(late), [[0, 30, null, 'unclear', 'short', 5], [30, 36, 'unclear', 'unclear', 'unclear', 15], [36, 60, 'unclear', null, 'used', 10]]);
  for (const o of [{}, {part: 'session', mins: 300}]) { const r = one({bars: at([0, 100, o], [20, 80, o], [22, 100, o], [23, 80, o], [45, 70, o]), tokens: use([8, 200], [36, 300])}); about(r.measured.mid, 1000); assert.deepEqual(parts(r)[1], [20, 45, 'unclear', 'unclear', 'unclear', 10]); }
  const some = one({bars: at([0, 100], [30, 70], [32, 75], [36, 70], [60, 50]), tokens: use([15, 300], [34, 50], [48, 200])}); about(some.measured.mid, 1000); assert.equal(some.points, 30);
  const hidden = one({bars: at([0, 100], [30, 70], [32, 100], [36, 70], [60, 50]), tokens: use([15, 300], [34, 50], [48, 200])}); about(hidden.measured.mid, 1000); assert.equal(hidden.points, 30, 'most of the refill went without a log');
});
test('nothing after a rise can remove the fall before it', () => {
  const r = one({bars: at([0, 100], [30, 80], [32, 100], [60, 98]), tokens: use([15, 200], [45, 20])}); about(r.measured.mid, 1000); assert.deepEqual(parts(r), [[0, 30, null, 'unclear', 'used', 20], [30, 60, 'unclear', 'unclear', 'unclear', 0]]);
});
test('an hour of high readings is a refill, an hour at the old level is not', () => {
  const up = one({bars: at([0, 100], [30, 80], [32, 99], [60, 95], [92, 85]), tokens: use([15, 200], [50, 90], [80, 50])}); assert.deepEqual(parts(up), [[0, 30, null, 'reset', 'used', 20], [32, 92, 'reset', null, 'used', 14]]);
  const again = one({bars: at([0, 100], [30, 80], [32, 99], [40, 95], [42, 98], [60, 92], [92, 81]), tokens: use([15, 200])}); assert.deepEqual(parts(again).slice(1), [[30, 60, 'unclear', 'unclear', 'unclear', 0], [60, 92, 'unclear', null, 'unlogged', 11]], 'it starts after the second rise');
  const seen = one({bars: at([0, 100], [20, 90], [30, 80], [32, 90], [40, 86], [70, 84], [93, 82]), tokens: use([10, 200], [80, 40])}); assert.equal(parts(seen)[2][0], 40, '90 was there an hour ago, so the refill may have come after it');
  const down = one({bars: at([0, 100], [30, 80], [32, 99], [92, 80], [120, 65]), tokens: use([15, 200], [100, 150])}); assert.deepEqual(parts(down).slice(1), [[30, 92, 'unclear', 'unclear', 'unclear', 0], [92, 120, 'unclear', null, 'used', 15]]);
  const twice = one({bars: at([0, 100], [30, 80], [32, 99], [60, 80], [92, 80], [120, 65]), tokens: use([15, 200], [100, 150])}); assert.deepEqual(parts(twice).slice(1), [[30, 120, 'unclear', 'unclear', 'unclear', 15]], '80 was there half an hour before, so the bar may have been lower by then');
});
test('a new reset time or another plan settles a rise at once', () => {
  for (const o of [{resets: T + 318 * H}, {plan: 'q'}]) assert.deepEqual(parts(one({bars: at([0, 100], [30, 80], [32, 90], [33, 100, o], [60, 80, o]), tokens: use([15, 200], [45, 200])})).at(-1).slice(0, 2), [33, 60]);
});
test('a bar that ran empty stays empty, even when an old reading turns up', () => {
  const r = one({bars: [[0, 25], [30, 5], [32, 0], [35, 5], [36, 0], [60, 0]].map(([m, left]) => bar(m * MIN, left)), tokens: [row(15 * MIN, 20), row(31 * MIN, 5), row(34 * MIN, 40), row(50 * MIN, 90)]}); about(r.measured.mid, 1000); assert.equal(r.points, 20); assert.equal(r.stretches[0].end, 'empty');
});
test('an old reading at the very end doesn’t undo the drop before it', () => {
  const r = one({bars: [...fall(90, 10, 2), bar(10 * H + 6 * MIN, 74)], tokens: [...burn(10, 50), row(10 * H + 2 * MIN, 25)]}); about(r.measured.mid, 2500); assert.equal(r.points, 20);
});
test('old and new readings that take turns after a refill, with the same reset time', () => {
  const mixed = [...Array(10).keys()].map(i => bar(10 * H + (2 * i + 1) * MIN, i % 2 ? 70 : 100)), r = one({bars: [...fall(90, 10, 2), ...mixed, ...fall(98, 9, 2, {}, 11 * H)], tokens: burn(20, 50)}); assert.equal(r.stretches[0].to, T + 10 * H); assert.deepEqual(r.stretches.filter(s => s.why !== 'unclear').map(s => s.points), [20, 18]);
});
test('Fable paid with credits isn’t part of a Pro plan’s figure, and an unknown plan is said to be unknown', () => {
  const offplan = [{id: 'f', app: 'claude', model: 'claude-fable-9', speed: null, plans: ['pro'], except: ['max'], bar: 'weekly_scoped:Fable', from: null, to: null}], tokens = [...burn(10, 4), ...burn(10, 8, {model: 'claude-fable-9'})], run = (plan, more = []) => one({bars: [...fall(90, 10, 1, {plan}), ...more], tokens, offplan});
  const pro = run('pro'), max = run('max'), what = run(null), seen = run(null, fall(90, 10, 1, {plan: null, part: 'weekly_scoped:Fable', name: 'Fable', scoped: true}));
  about(pro.measured.mid, 400); assert.deepEqual([pro.offplan.requests, pro.doubt], [10, null]); for (const r of [max, seen]) { about(r.measured.mid, 2000); assert.deepEqual([r.offplan, r.doubt], [null, null]); }
  assert.deepEqual([what.doubt.rules, what.doubt.requests], [['f'], 10]); about(what.doubt.usd, 160); assert.ok(what.measured.low < 400 && what.measured.high > 2000, 'the range allows for both'); assert.deepEqual(what.stretches[0].doubt.rules, ['f']);
  const real = (plan, model) => value({bars: fall(90, 10, 2, {plan}).map(b => ({...b, read: b.read - T + Date.parse('2026-12-10'), resets: Date.parse('2026-12-16')})), tokens: burn(10, 50, {model}).map(t => ({...t, at: t.at - T + Date.parse('2026-12-10')})), heard: [], rates: RATES, offplan: OFFPLAN, now: Date.parse('2026-12-11')})[0];
  assert.deepEqual(['claude_pro', 'default_claude_max_5x', 'default_claude_max_20x'].map(p => real(p, 'claude-fable-5-2').offplan?.requests ?? 0), [10, 0, 0]);
});
test('what a plan pays for is decided by its code, then by what the Fable limit showed at the time', () => {
  const offplan = [{id: 'f', app: 'claude', model: 'claude-fable-9', speed: null, plans: ['pro'], except: ['max'], bar: 'weekly_scoped:Fable', from: null, to: null}], own = {part: 'weekly_scoped:Fable', name: 'Fable', scoped: true}, tokens = use([7, 4], [15, 8, {model: 'claude-fable-9'}]), pro = {plan: 'pro'}, max = {plan: 'max'}, none = {plan: null};
  const run = (plan, ...more) => { const r = one({bars: [...at([0, 80, plan], [30, 70, plan]), ...at(...more)], tokens, offplan}), x = r.plan.code === plan.plan ? r : r.before[0]; return [Math.round(x.measured.mid), x.offplan?.usd ?? 0, x.doubt?.usd ?? 0]; };
  const before = [[-60, 40, {...max, ...own}], [-30, 30, {...max, ...own}]], after = [[60, 99, {...max, ...own}], [60, 90, max], [90, 85, max]];
  for (const more of [[], before, after, [...before, ...after]]) assert.deepEqual(run(pro, ...more), [40, 16, 0]);
  const limit = (a, b, o = {}) => [[0, a, {...own, ...o}], [30, b, {...own, ...o}]]; for (const p of [max, none]) {
    assert.deepEqual(run(p, ...limit(50, 30, p)), [200, 0, 0], 'there, and not empty'); assert.deepEqual(run(p, ...limit(0, 0, p)), [40, 16, 0], 'empty, so credits paid');
    assert.deepEqual(run(p, ...limit(5, 0, p)), [200, 0, 16], 'it ran empty in between'); assert.deepEqual(run(p, [0, 0, {...own, ...p, resets: T + 10 * MIN}], [30, 90, {...own, ...p}]), [200, 0, 0], 'refilled before the request');
  }
  assert.deepEqual(run(max), [200, 0, 0]); assert.deepEqual(run(none), [200, 0, 16]); assert.deepEqual(run(none, ...after.slice(0, 1)), [200, 0, 16], 'a limit that came later says nothing');
  const far = {...own, ...none}; assert.deepEqual(run(none, [-500, 50, far], [60, 49, far]), [200, 0, 0], 'the same window on both sides'); assert.deepEqual(run(none, [-500, 50, far]), [200, 0, 16]);
});
test('shares have everything the app logged as their whole, whatever it was spent on', () => {
  const offplan = [{id: 'x', app: 'claude', model: null, speed: 'fast', from: null, to: null}, {id: 'f', app: 'claude', model: 'claude-fable-9', speed: null, plans: ['pro'], from: null, to: null}], more = [...rates, rate('big', 20, {speed: 'fast', id: 'fast@1'})], lost = {tank: 'unassigned:claude', unsure: 1};
  for (const spent of [row(20 * MIN, 1, {speed: 'fast'}), row(20 * MIN, 1, {model: 'claude-fable-9'})]) { const r = one({bars: at([0, 100, {plan: 'pro'}], [30, 80, {plan: 'pro'}]), tokens: [...use([11, 10], [15, 20, lost]), spent], rates: more, offplan}); about(r.stretches[0].usd, 10); about(r.unassigned.share, .4); }
});
test('a price or a doubt that only moves one end of the range is named too', () => {
  const shaky = [rates[0], rate('twin', 10, {confirmed: false})], r = one({bars: at([0, 100], [30, 80]), tokens: use([15, 50], [-2, 150, {model: 'twin'}]), rates: shaky}); assert.ok(r.measured.high > 1000); assert.deepEqual([r.confirmed, r.rates, r.stretches[0].rates], [false, ['big@1', 'twin@1'], ['big@1', 'twin@1']]);
  assert.equal(one({bars: at([0, 100], [30, 80]), tokens: use([15, 50], [-6, 150, {model: 'twin'}]), rates: shaky}).confirmed, true, 'too early to matter');
  const offplan = [{id: 'f', app: 'claude', model: 'claude-fable-9', speed: null, plans: ['pro'], from: null, to: null}]; assert.deepEqual(one({bars: at([0, 100], [30, 80]), tokens: use([15, 50], [-2, 50, {model: 'claude-fable-9'}]), offplan}).doubt.rules, ['f']);
});
test('tokens can come one at a time, in any order, and take little memory', () => {
  const o = {bars: fall(90, 10, 2)}, l = [...burn(10, 30), ...burn(10, 20, {model: 'small', output: 2e7}), row(3 * H, 5, {tank: 'b'})]; let asked = 0; const stream = function* () { for (const t of l.slice().sort((a, b) => a.at - b.at)) { asked++; yield t; } };
  const want = one({...o, tokens: l}); assert.deepEqual(one({...o, tokens: stream()}), want); assert.equal(asked, l.length, 'read once'); assert.deepEqual(one({...o, tokens: l.slice().reverse()}), want);
  const script = `const {value} = await import(${JSON.stringify(new URL('../usage-value.js', import.meta.url).href)}); const N = 1e6, T = 1e12, D = 864e5, M = ['a', 'b', 'c'];
    const bars = [...Array(2016).keys()].map(i => ({app: 'claude', tank: 'a', part: 'w', mins: 10080, left: 100 - i % 1008 / 20, resets: T + (1 + Math.floor(i / 1008)) * 7 * D, read: T + i * 6e5, plan: 'p'})), rates = M.map(m => ({id: m, app: 'claude', model: m, usd: {input: 1, cached: 1, write5: 1, write1: 1, output: 1}}));
    function* tokens() { for (let i = 0; i < N; i++) yield {at: T + Math.floor(i * 14 * D / N), app: 'claude', tank: 'a', machine: null, model: M[i % 3], speed: null, input: 100, cached: 9000, write5: 9, write1: 0, output: 99}; }
    gc(); const before = process.memoryUsage().rss, r = value({bars, rates, tokens: tokens(), now: T + 14 * D}); console.log(r[0].state, (process.resourceUsage().maxRSS * 1024 - before) / 1e6);`;
  const [state, more] = execFileSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', script], {encoding: 'utf8'}).trim().split(' '); assert.equal(state, 'ready'); assert.ok(+more < 100, `${more} MB for a million requests`);
});
test('a reading right on the edge of an offer serves both sides', () => {
  const offers = [{id: 'half', app: 'claude', name: 'Half', parts: ['weekly_all'], counts: .5, from: T + 30 * MIN, to: T + 60 * MIN}], r = one({bars: [bar(0, 80), bar(30 * MIN, 60), bar(60 * MIN, 50), bar(90 * MIN, 30)], tokens: [row(15 * MIN, 20), row(30 * MIN, 0), row(45 * MIN, 20), row(75 * MIN, 20)], offers});
  assert.deepEqual(r.stretches.map(s => [(s.from - T) / MIN, (s.to - T) / MIN, s.start, s.end, s.usd]), [[0, 30, null, 'offer', 200], [30, 60, 'offer', 'offer', 200], [60, 90, 'offer', null, 200]]); about(r.normal.mid, 1000); assert.equal(r.points, 50);
  const late = one({bars: [bar(30 * MIN, 60), bar(60 * MIN, 45)], tokens: [row(28 * MIN, 10), row(45 * MIN, 20)], offers}); assert.ok(late.normal.high > 1000 * (1 + .5) / 1.5 * .99 && late.measured.high >= (200 + 200) / 15 * 100, 'use from before the edge may have counted in full');
});
test('a request right on the last reading is in the range of its 10-minute total', () => {
  const bars = [bar(0, 80), bar(30 * MIN, 60)], rows = [row(5 * MIN, 10), row(30 * MIN, 10)], totals = rows.map(r => ({...r, at: undefined, slot: Math.floor(r.at / SLOT) * SLOT, n: 1})); about(one({bars, tokens: rows}).measured.mid, 1000);
  const r = one({bars, tokens: totals}).measured; assert.ok(r.low <= 1000 && r.high >= 1000, `${r.low} to ${r.high}`);
});
test('off-plan use counts wherever it falls, and doesn’t make its machine needed', () => {
  const offplan = [{id: 'x', app: 'claude', model: null, speed: 'fast', from: null, to: null}], fast = at => row(at, 1, {speed: 'fast', machine: 'z'}), bars = [...fall(90, 10, 2), ...fall(70, 10, 2, {}, 30 * H), bar(41 * H, 0), bar(43 * H, 0)];
  const r = one({bars, tokens: [...burn(10, 50), ...burn(10, 50, {}, 30 * H), fast(5 * H), fast(20 * H), fast(42 * H)], offplan}); assert.equal(r.offplan.requests, 3); assert.deepEqual([r.count, r.out], [2, []]);
  assert.equal(one({bars: fall(90, 20, 2), tokens: [...burn(20, 50), row(15.2 * H, 1, {machine: 'z'})]}).out[0].points, 10, 'a machine nobody listed is needed from its first use');
});
test('a machine that began after a stretch isn’t missed in it', () => {
  const r = one({bars: [bar(0, 80), bar(25 * MIN, 60)], tokens: [row(5 * MIN, 20)], machines: [{id: 'm'}, {id: 'n', from: T + 26 * MIN}]}); assert.deepEqual([r.state, r.out], ['ready', []]);
});
test('a machine has to be heard from five minutes before a stretch up to its last moment', () => {
  const bars = at([0, 100], [30, 80]), hear = (...l) => l.flatMap(([machine, ...m]) => m.map(x => ({machine, slot: T + x * MIN}))), machines = [{id: 'm', from: T - 30 * MIN}, {id: 'n', from: T - 30 * MIN}], run = (n, more = [], o = {}) => one({bars, machines, tokens: [...use([15, 100]), ...more], heard: hear(['m', -10, 0, 10, 20, 30], ['n', ...n]), now: T + 40 * MIN, ...o});
  const open = run([-10, 0, 10, 20]); assert.deepEqual([open.state, open.out[0].why, open.out[0].machines], ['measuring', 'silent', ['n']]); about(run([-10, 0, 10, 20, 30], use([30, 100, {machine: 'n'}])).measured.mid, 1000);
  assert.equal(run([0, 10, 20, 30]).state, 'measuring', 'use from just before the first reading can still move the bar'); assert.equal(run([0, 10, 20, 30], [], {machines: [machines[0], {id: 'n', from: T}]}).state, 'ready', 'it didn’t exist then');
  const upto = (ms, slots = [-10, 0, 10, 20]) => run(slots, [], {senders: [{machine: 'n', caught: T + 30 * MIN + ms}]}).state; assert.deepEqual([upto(0), upto(-1), upto(5), upto(-1, [-10, 0, 10, 20, 30])], ['ready', 'measuring', 'ready', 'ready']);
  const mid = at([0, 100], [35, 80]), got = ms => run([-10, 0, 10, 20, 30], [], {bars: mid, senders: [{machine: 'n', caught: T + ms * MIN}]}).state; assert.deepEqual([got(34), got(35)], ['measuring', 'ready'], 'it’s still working on that slot');
});
test('19 minutes are enough with single requests, not with totals, and “still measuring” has a reason', () => {
  const run = (end, left, tokens, o) => one({bars: [bar(0, 80), bar(end * MIN, left)], tokens, ...o}), rows = [row(5 * MIN, 10)], totals = [{...rows[0], at: undefined, slot: T, n: 1}];
  assert.deepEqual([run(19, 70, rows).state, run(19, 70, rows).reason], ['ready', null]); const short = run(19, 70, totals); assert.deepEqual([short.state, short.need, short.reason], ['measuring', 0, 'brief']); assert.equal(run(20, 70, totals).state, 'ready');
  assert.equal(run(10, 70, rows).reason, 'brief', 'one slot'); assert.equal(run(30, 75, rows).reason, 'few'); assert.equal(run(30, 70, rows, {heard: []}).reason, 'out');
});
test('a bar that ran empty between two readings is shown, with no figure', () => {
  const r = one({bars: [bar(0, 10), bar(30 * MIN, 0)], tokens: [row(5 * MIN, 10)]}); assert.deepEqual([r.state, r.reason, r.need, r.stretches.length], ['measuring', 'emptied', 10, 1]); assert.deepEqual(r.stretches[0].tail, {to: T + 30 * MIN, points: 10, usd: 100});
});
test('exactly 90% of the value is enough for a model’s own figure', () => assert.equal(one({bars: fall(90, 10, 2), tokens: [row(H, 27e-6), row(H, 3e-6, {model: 'twin'})], rates: [...rates, rate('twin', 10)]}).models[0]?.model, 'big'));
test('no price before its model or feature existed, and off-plan dollars have their own price list', () => {
  const at = (model, speed, day, kind = 'output') => price({app: model.startsWith('gpt') ? 'codex' : 'claude', model, speed, at: Date.parse(day), n: 1, [kind]: 1e6}, RATES).missing;
  for (const [m, d, e] of [['claude-opus-5-6', '2026-12-20', '2026-12-21'], ['claude-opus-5-5', '2026-09-21', '2026-09-22'], ['claude-fable-5-2', '2026-11-08', '2026-11-09']]) assert.deepEqual([at(m, 'fast', d), at(m, 'fast', e)], [1e6, 0]);
  for (const s of [null, 'fast']) assert.deepEqual([at('gpt-6-luna', s, '2026-10-19', 'write1'), at('gpt-6-luna', s, '2026-10-20', 'write1'), at('gpt-6-luna', s, '2026-10-19', 'write5')], [1e6, 0, 0]);
  const r = one({bars: fall(90, 10, 2), tokens: [...burn(10, 50), ...burn(10, 50, {speed: 'fast'})], rates: [...rates, rate('big', 20, {speed: 'fast', id: 'fast@1', confirmed: false})], offplan: [{id: 'x', app: 'claude', model: null, speed: 'fast', from: null, to: null}]});
  assert.deepEqual([r.confirmed, r.rates, r.offplan.confirmed, r.offplan.rates], [true, ['big@1'], false, ['fast@1']]);
});
test('use that isn’t matched to an account is shown as a share, never as a plan, and removes nothing', () => {
  const lost = o => ({tank: 'unassigned:claude', unsure: 1, machine: 'z', ...o}), bars = [...fall(90, 10, 2), ...fall(90, 10, 2, {tank: 'unassigned:claude'})], tokens = [...burn(10, 40), ...burn(10, 10, {unsure: 1, machine: 'y'}), ...burn(10, 25, lost()), ...burn(10, 25, {tank: 'b'}), ...burn(10, 90, lost({}), 12 * H), ...burn(10, 90, lost({tank: 'unassigned:codex', app: 'codex'}))], l = all({bars, tokens}), [r] = l;
  assert.deepEqual([l.length, r.state, r.out], [1, 'ready', []]); about(r.measured.mid, 2500); assert.deepEqual([r.unassigned, r.unsure], [{share: .25, usd: 250, tokens: 25e6}, {share: .1, usd: 100, tokens: 1e7}]);
  const none = one({bars: fall(90, 1, 2), tokens}); assert.deepEqual([none.unassigned, none.unsure], [{share: 0, usd: 0, tokens: 0}, {share: 0, usd: 0, tokens: 0}]);
});
test('nothing after now is read, accounts stay apart, and the order of the input doesn’t matter', () => {
  const o = {bars: [...fall(90, 10, 2), ...fall(90, 10, 4, {tank: 'b'})], tokens: [...burn(10, 50), ...burn(10, 50, {tank: 'b'})]}, r = all(o); assert.deepEqual(r.map(x => Math.round(x.measured.mid)), [2500, 1250]); assert.equal(one({...o, now: T + 3 * H}).state, 'measuring');
  assert.deepEqual(all({...o, bars: o.bars.slice().reverse(), tokens: o.tokens.slice().reverse()}).map(x => Math.round(x.measured.mid)).sort(), [1250, 2500]); assert.deepEqual(all({}), []);
});
test('every price, plan and offer is dated, sourced and has an id of its own', () => {
  const l = [...RATES, ...CHARGES, ...PLANS, ...OFFERS, ...OFFPLAN, ...RESETS]; assert.equal(new Set(l.map(x => x.id)).size, l.length);
  for (const x of l) { assert.match(x.source, /^https:/); assert.match(x.checked, /^\d{4}-\d\d-\d\d$/); assert.equal(typeof x.confirmed, 'boolean'); for (const t of [x.from, x.to]) assert.ok(t === null || Date.parse(t) > 0); }
  for (const r of RATES) assert.deepEqual(Object.keys(r.usd), ['input', 'cached', 'write5', 'write1', 'output']); assert.ok(RATES.every(r => !r.long || [100000, 272000].includes(r.long.over)), 'a total only knows these sizes');
  assert.deepEqual([OFFERS[0].from, OFFERS[0].to].map(t => new Date(t).toISOString()), ['2026-12-21T19:00:00.000Z', '2027-01-04T00:00:00.000Z']);
});

// ---- the ranges have to hold the true value. In all of these a point is worth $10, so a full bar is $1,000
const both = (bars, spent, o = {}) => ['claude', 'codex'].map(app => one({bars: bars(app).map(b => ({...b, app})), tokens: use(...spent(app)).map(r => ({...r, app})), ...o}));
const holds = r => { assert.equal(r.state, 'ready'); for (const f of [r.normal, ...r.stretches.filter(s => s.state === 'used').map(s => s.bar)]) assert.ok(f.low <= 1000 + 1e-6 && f.high >= 1000 - 1e-6, `${f.low} to ${f.high}`); };
test('a refill that shows as a small rise is in the range', () => {
  const up = app => app === 'codex' ? 1 : .3; for (const r of both(app => at([0, 100], [20, 60], [30, 60 + up(app)], [60, 40]), app => [[10, 400], [25, 400 - 10 * up(app)], [45, 200 + 10 * up(app)]])) holds(r);
  // the same as 10-minute totals
  const r = one({bars: at([0, 100], [20, 60], [30, 61], [60, 40]).map(b => ({...b, app: 'codex'})), tokens: [[10, 40], [20, 39], [40, 21]].map(([m, n]) => ({...row(0, n, {app: 'codex'}), at: undefined, slot: T + m * MIN, n: 1}))}); holds(r);
});
test('several refills that all show as small rises are in the range together', () => {
  const up = app => app === 'codex' ? 1 : .3, run = (n, top = 100) => both(app => { const l = [[0, 100], [20, 80]]; for (let i = 0; i < n; i++) l.push([40 + i * 40, 80 - i * 5 + up(app)], [60 + i * 40, 75 - i * 5]); return at(...l); },
    app => { const l = [[10, 200]]; for (let i = 0; i < n; i++) l.push([30 + i * 40, (top - 80 + i * 5 - up(app)) * 10], [50 + i * 40, (5 + up(app)) * 10]); return l; });
  for (const n of [1, 2, 3, 5]) for (const r of run(n)) holds(r);
  // accepted: part of a refill, used up again, is taken for noise
  for (const r of run(2, 90)) assert.ok(r.normal.low > 1000);
});
test('rises without much use in them don’t widen the range much, also with 10-minute totals', () => {
  const bars = [], tokens = []; for (let i = 0; i <= 240; i++) bars.push(bar(i * 5 * MIN, 90 - Math.floor(i / 6) + (i % 6 === 3 ? 1 : 0), {app: 'codex'})); for (let m = 2; m < 1200; m += 3) tokens.push(row(m * MIN, 400 / 400 / 10, {app: 'codex'}));
  const sums = new Map(); for (const {at, ...t} of tokens) { const slot = at - at % SLOT, s = sums.get(slot); if (s) { s.n++; s.output += t.output; } else sums.set(slot, {...t, slot, n: 1}); }
  for (const t of [tokens, [...sums.values()]]) { const r = one({bars, tokens: t}); assert.deepEqual([r.count, r.points], [1, 40]); assert.ok(r.normal.low > 850 && r.normal.mid > 990 && r.normal.mid < 1010, String(r.normal.low)); }
});
test('a level that came back may be old, so a stretch ends at the first reading of it', () => {
  for (const r of both(() => at([0, 100], [10, 90], [20, 80], [40, 80], [41, 90], [60, 60]), () => [[7, 100], [17, 100], [30, 200]])) { holds(r); assert.deepEqual(parts(r)[0], [0, 20, null, 'unclear', 'used', 20]); }
  // a full refill right after the old reading
  for (const r of both(() => at([0, 100], [10, 90], [20, 80], [40, 80], [41, 100], [60, 80]), () => [[7, 100], [17, 100], [30, 200], [50, 200]])) holds(r);
  // without a rise, the use since then may not show on the bar yet
  for (const r of both(() => at([0, 100], [10, 90], [20, 80], [40, 80]), () => [[7, 100], [17, 100], [30, 100]])) { holds(r); assert.equal(r.to, T + 20 * MIN); }
});
test('and it doesn’t start at one', () => {
  // refilled at 31 and used down to 70 by 95. The 80 at 95 is from 50
  for (const r of both(() => at([0, 100], [30, 75], [32, 100], [50, 80], [95, 80], [100, 70], [130, 50]), () => [[15, 250], [40, 200], [70, 100], [110, 200]])) { holds(r); assert.ok(!r.stretches.some(s => s.state === 'used' && s.from === T + 95 * MIN)); }
});
test('progress counts what is being measured now, not an older piece', () => {
  const next = {resets: T + 318 * H}, run = n => one({bars: [...fall(90, 9, 1), ...fall(100, n, 1, next, 10 * H)], tokens: [...burn(9, 10), ...burn(n, 10, {}, 10 * H)]}), {need, reason} = run(0);
  assert.deepEqual([need, reason], [10, 'few']); assert.equal(run(1).need, 9); assert.equal(run(9).need, 1);
});
