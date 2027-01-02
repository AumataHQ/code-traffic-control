// Made-up requests and private copies of both databases.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import {request} from 'node:http';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';
import {backupTrouble, backupUsage, readUsage, usageStore} from '../usage-store.js';

const day = 864e5, step = 6e5, now = 20000 * day, tank = 'b'.repeat(20);
const row = (i, more = {}) => ({k: i.toString(16).padStart(32, '0'), at: now, app: 'claude', tank,
  model: 'trial-1[wide]', effort: 'high', speed: null, input: 7, cached: 6, write5: 5, write1: 4, output: 3, source: 'log', ...more});
const bar = (more = {}) => ({app: 'claude', tank, part: 'weekly_all', name: null, scoped: false,
  mins: 10080, left: 75.125, resets: now + day, read: now, seen: now, plan: 'trial', ...more});
const batch = (rows = [], bars = [], more = {}) => ({v: 1, batch: 'trial-1', sent: now, rows, bars, ...more});
const folder = () => fs.mkdtempSync(tmpdir() + '/ctc-usage-');
function setup(t) {
  const dir = folder(), store = usageStore(dir), read = readUsage(dir), db = new DatabaseSync(dir + '/usage.db', {readOnly: true});
  t.after(() => { db.close(); read.close(); store.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  return {dir, store, read, db};
}

test('a retry on any machine counts once, and a longer stream moves all its counts together', t => {
  const {store, read, db, dir} = setup(t);
  for (const suffix of ['', '-wal', '-shm']) assert.equal(fs.statSync(dir + '/usage.db' + suffix).mode & 0o777, 0o600);
  assert.equal(db.prepare('pragma journal_mode').get().journal_mode, 'wal');
  const b = batch([row(1), row(2), row(1)]);
  assert.deepEqual(store.save('a', b, now), {ok: true, batch: b.batch});
  store.save('b', b, now);
  store.save('a', batch([row(1, {output: 9, input: 0, cached: 8})]), now);
  const totals = () => read.totals(tank, now, now + 2 * step).map(r => ({...r}));
  const first = {slot: now, app: 'claude', tank, machine: 'a', model: 'trial-1[wide]', effort: 'high', speed: '', band: 0, unsure: 0,
    n: 1, input: 7, cached: 6, write5: 5, write1: 4, output: 3};
  assert.deepEqual(totals(), [{...first, n: 2, cached: 14, write5: 10, write1: 8, output: 12}]);
  const later = row(1, {at: now + step + 1, model: null, effort: null, speed: 'fast', input: 11, cached: 4, write5: 0, write1: 0, output: 12});
  store.save('b', batch([later, row(1)], [], {sent: now + step + 2}), now + step + 2);
  const second = {...first, slot: now + step, machine: 'b', model: '', effort: '', speed: 'fast', input: 11, cached: 4, write5: 0, write1: 0, output: 12};
  assert.deepEqual(totals(), [first, second]);
  assert.deepEqual(read.sums(tank, now + 1, later.at), []);
  const {slot, ...exact} = second;
  assert.deepEqual({...read.sums(tank, later.at, later.at + 1)[0]}, exact);
  store.save('a', batch([{...later, tank: 'c'.repeat(20), output: 13}], [], {sent: now + 2 * step}), now + 2 * step);
  assert.deepEqual(totals(), [first]);
  assert.equal(db.prepare('select count(*) n from request').get().n, 2);
});

test('every pair of known and inferred accounts gives the same totals as a full recount', t => {
  const {store, read, db} = setup(t), other = 'c'.repeat(20);
  // The three results in each row are for a smaller, equal and larger output.
  const cases = [
    [false, false, ['old', 'old', 'new']],
    [false, true,  ['old', 'old', 'counts']],
    [true,  false, ['account', 'new', 'new']],
    [true,  true,  ['old', 'old', 'new']]
  ];
  const expected = [], counts = ['input', 'cached', 'write5', 'write1', 'output'];
  for (const [was, unsure, results] of cases) for (const [i, result] of results.entries()) {
    const key = expected.length;
    const first = row(key, {unsure: was});
    const next = row(key, {unsure, tank: other, at: now + step + 4, output: i + 2, model: 'trial-2', effort: null,
      speed: 'fast', input: 273000, cached: 1, write5: 2, write1: 3});
    store.save('a', batch([first]), now);
    store.save('b', batch([next, next], [], {sent: now + 2 * step}), now + 2 * step);
    const want = result === 'old' || result === 'account' ? {...first, machine: 'a'} : {...next, machine: 'b'};
    if (result === 'account') Object.assign(want, {tank: other, unsure: false});
    if (result === 'counts') Object.assign(want, {tank, unsure: false});
    want.unsure = +want.unsure;
    assert.deepEqual({...db.prepare('select * from request where k=?').get(want.k)}, want, [was, unsure, i].join());
    expected.push(want);
  }
  const groups = new Map();
  for (const r of expected) {
    const size = r.input + r.cached + r.write5 + r.write1;
    const group = {slot: Math.floor(r.at / step) * step, app: r.app, tank: r.tank, machine: r.machine, model: r.model || '',
      effort: r.effort || '', speed: r.speed || '', band: Number(size > 100000) + Number(size > 272000), unsure: r.unsure};
    const k = JSON.stringify(group), sum = groups.get(k) || {...group, n: 0};
    sum.n++;
    for (const c of counts) sum[c] = (sum[c] || 0) + r[c];
    groups.set(k, sum);
  }
  assert.deepEqual(new Set(db.prepare('select * from total').all().map(r => ({...r}))), new Set(groups.values()));
  for (const {slot, ...sum} of groups.values()) {
    const sums = read.sums(sum.tank, slot, slot + step);
    assert.ok(sums.some(r => r.unsure === sum.unsure && r.n === sum.n && counts.every(c => r[c] === sum[c])));
  }
});

test('unassigned requests require the matching app and an explicit guess, and can never supply bars', t => {
  const {store, db} = setup(t);
  const rows = ['claude', 'codex'].map((app, i) => row(i, {app, tank: 'unassigned:' + app, unsure: true}));
  const bad = [{tank: 'unassigned:claude'}, {tank: 'unassigned:codex', unsure: true}, {tank: 'unassigned:other', unsure: true},
    {unsure: 1}, {unsure: 'true'}, {unsure: null}].map(p => row(3, p));
  const bars = [bar({tank: 'unassigned:claude'}), bar({unsure: true})];
  assert.equal(store.save('a', batch([...bad, ...rows], bars), now).bad, bad.length + bars.length);
  assert.deepEqual(db.prepare('select tank,unsure from total order by tank').all().map(Object.values), rows.map(r => [r.tank, 1]));
  store.save('b', batch([row(0), {...rows[0], output: 10}]), now);
  assert.deepEqual(Object.values(db.prepare("select tank,unsure,n,output from total where app='claude'").get()), [tank, 0, 1, 10]);
});

test('prompt bands count cache reads and both writes, including at both price boundaries', t => {
  const {store, read} = setup(t);
  const sized = (i, size, output = 3) => row(i, {input: size - 15, output});
  store.save('a', batch([sized(1, 100000), sized(2, 100001), sized(3, 272000), sized(4, 272001)]), now);
  function check(expected) {
    for (const method of ['totals', 'sums']) {
      const rows = read[method](tank, now, now + step).sort((a, b) => a.band - b.band);
      assert.deepEqual(rows.map(r => [r.band, r.n, r.output]), expected);
    }
  }
  check([[0, 1, 3], [1, 2, 6], [2, 1, 3]]);
  store.save('a', batch([sized(1, 272001, 4), sized(2, 272002, 5)]), now);
  check([[1, 1, 3], [2, 3, 12]]);
});

test('bad rows are counted, text is limited to identifiers and the rest of the batch commits', t => {
  const {store, db} = setup(t);
  const marker = 'PRIVATE /tmp/path user@example.test';
  const bad = [false, null, ...[{k: marker}, {tank: marker}, {at: '1'},
    {app: 'other'}, {app: 'claude', reasoning: 1}, {source: marker}, {costUsdTicks: 1},
    {input: 0.5}, {cached: -1}, {write1: true}, {write5: '0'}, {output: 2 ** 53}].map(p => row(2, p))];
  const badBars = [null, ...[{part: marker}, {name: marker}, {part: 'abc&def'}, {name: 'test[1]'}, {part: 'a'.repeat(61)}, {name: 'b'.repeat(41)},
    {tank: marker}, {app: marker}, {left: 101}, {left: '3'}, {read: '0'},
    {resets: false}, {seen: -1}, {scoped: 0}, {mins: '100'}].map(bar)];
  const b = batch([...bad, row(1, {model: marker, effort: [marker], speed: 'x'.repeat(61), title: marker})],
    [...badBars, bar({plan: marker, credits: marker})]);
  assert.deepEqual(store.save('a', b, now), {ok: true, batch: b.batch, bad: bad.length + badBars.length});
  const r = db.prepare('select * from request').get(), limit = db.prepare('select * from bar').get();
  assert.deepEqual([r.model, r.effort, r.speed, limit.name, limit.plan], [null, null, null, null, null]);
  for (const table of ['request', 'bar', 'total', 'snap']) {
    const rows = db.prepare('select * from ' + table).all();
    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows).includes('PRIVATE'));
  }
  for (const p of [{v: '1'}, {batch: marker}, {batch: []}, {caught: '1'}, {bars: {}}, {rows: null}, {bars: Array(1001)}, {rows: Array(1001)}])
    assert.equal(store.save('a', {...b, ...p}, now), null);
});

test('an unfinished batch updates the last contact but neither extends nor erases the last catch-up', t => {
  const {store, read, dir} = setup(t);
  store.save('a', batch(), now);
  assert.deepEqual(read.senders().map(Object.values), [['a', now, null]]);
  store.save('a', batch([], [], {caught: now + 19}), now + 50);
  store.save('a', batch([], [], {caught: now}), now + 60);
  store.save('a', batch([], [], {sent: now + step}), now + step);
  store.save('b', batch([], [], {sent: now + 2 * step}), now + 2 * step);
  assert.equal(store.save('b', {...batch(), v: 2}, now + day), null);
  const again = readUsage(dir);
  try { assert.deepEqual(again.senders().map(Object.values), [['a', now + step, now + 19], ['b', now + 2 * step, null]]); }
  finally { again.close(); }
});

test('oversized counters are bad rows and cannot overflow a total or make a batch retry forever', t => {
  const {store, read} = setup(t);
  const fields = ['input', 'cached', 'write5', 'write1', 'output'];
  const rows = Array.from({length: 999}, (_, i) => row(i, {[fields[i % 5]]: Number.MAX_SAFE_INTEGER}));
  rows.push(row(1000, {input: 1e9}));
  assert.equal(store.save('a', batch(rows), now).bad, 999);
  assert.equal(read.totals(tank, now, now + step)[0].input, 1e9);
});

test('a mixed batch with any valid future entry is retried intact, including its heartbeat', t => {
  const {store, read, db} = setup(t), edge = now + 300000;
  const good = row(1, {at: edge}), bad = row(2, {at: edge + 1, input: 'x'});
  for (const sent of [undefined, '1', 1.5, -1, null, true]) assert.equal(store.save('a', batch([], [], {sent}), now), null);
  for (const b of [batch([good, bad, row(3, {at: edge + 1})], [bar()]), batch([good], [bar(), bar({read: edge + 1})]),
    batch([good], [bar({seen: edge + 1})]), batch([], [], {sent: now - 300001}), batch([good], [], {sent: edge + 1})])
    assert.deepEqual(store.save('a', {...b, caught: now}, now), {ok: false, reason: 'clock'});
  for (const table of ['request', 'total', 'snap', 'bar', 'sender', 'heard'])
    assert.equal(db.prepare('select count(*) n from ' + table).get().n, 0);
  assert.deepEqual(store.save('a', batch([good, bad], [bar({read: edge})], {sent: edge}), now), {ok: true, batch: 'trial-1', bad: 1});
  assert.equal(read.sums(tank, now, now + step)[0].n, 1);
});

test('out of order bars keep their precision, and every slot shows the true age of the latest reading', t => {
  const {store, db, read} = setup(t);
  store.save('a', batch([], [bar(), bar({read: now - step, seen: null, left: 0}), bar({left: 5})]), now);
  store.fuel([], now + step);
  store.save('a', batch([], [bar({read: now - 1, left: 77})], {sent: now + 2 * step}), now + 2 * step);
  assert.deepEqual(db.prepare('select slot,read,seen,left from snap order by slot').all().map(Object.values),
    [0, 1, 2].map(i => [now + i * step, now, now, 75.125]));
  store.fuel([bar({read: now + step, left: 12, seen: null})], now + 2 * step);
  assert.deepEqual(Object.values(db.prepare('select read,left,seen from snap order by slot desc limit 1').get()), [now + step, 12, null]);
  assert.deepEqual(read.bars(tank, 'weekly_all', now - step, now + step).map(r => [r.read, r.left]), [[now - step, 0], [now - 1, 77], [now, 75.125]]);
});

test('a new plan matters even at the same level, and unknown plans never hide a known one', t => {
  const {store, read} = setup(t);
  store.fuel([bar({plan: null}), bar({plan: null, read: now + 2})], now);
  store.save('a', batch([], [bar(), bar({plan: 'other', read: now + 1})]), now + 3);
  store.fuel([bar({plan: null, read: now + 1})], now + 3);
  assert.deepEqual(read.bars(tank, 'weekly_all', now, now + 3).map(r => r.plan), ['trial', 'other', 'other']);
  assert.equal(read.bars(tank, 'weekly_all', now + 2, now + 3)[0].plan, 'other');
});

test('only the ends of each unchanged run remain, even if late changes split a run across hours', t => {
  const points = Array.from({length: 18}, (_, i) => bar({read: now - (20 - i) * 21e5, seen: now - (20 - i) * 21e5 + 1,
    left: i === 5 ? 30 : 40, resets: i >= 15 ? now + 2 * day : now + day,
    plan: i === 0 || i === 12 ? 'trial' : i === 8 ? 'other' : null}));
  const keep = [0, 4, 5, 6, 7, 8, 11, 12, 14, 15, 17];
  const expected = keep.map(i => [points[i].read, points[i].seen, points[i].left, points[i].resets, i >= 8 && i < 12 ? 'other' : 'trial']);
  for (const order of [points.keys(), [...points.keys()].reverse(), [0, 17, 14, 15, 11, 12, 1, 4, 6, 7, 9, 16, 3, 13, 2, 10, 5, 8]]) {
    const {store, db, read} = setup(t);
    for (const i of order) store.save('a', batch([], [points[i]]), now);
    const check = () => {
      assert.equal(db.prepare('select count(*) n from bar').get().n, keep.length);
      assert.deepEqual(read.bars(tank, 'weekly_all', 0, now).map(r => [r.read, r.seen, r.left, r.resets, r.plan]), expected);
      assert.equal(db.prepare('select read from snap').get().read, points.at(-1).read);
    };
    check();
    store.save('b', batch([], [...points].reverse()), now);
    check();
  }
});

test('a plan learned later can turn an interior point into an endpoint without changing the level', t => {
  const {store, read} = setup(t);
  const points = Array.from({length: 7}, (_, i) => bar({read: now - 7 + i, plan: i === 0 || i === 5 ? 'trial' : null}));
  store.save('a', batch([], points), now);
  const times = () => read.bars(tank, 'weekly_all', 0, now).map(b => b.read - now + 7);
  assert.deepEqual(times(), [0, 6]);
  store.save('a', batch([], [{...points[2], plan: 'other'}]), now);
  assert.deepEqual(times(), [0, 1, 2, 4, 5, 6]);
});

test('the first catch-up covers the backfill, a later one closes a sleep gap, and silence leaves it open', t => {
  const {store, read} = setup(t);
  store.save('a', batch([row(1, {at: now - 2 * step + 1}), row(2)]), now);
  assert.deepEqual(read.coverage(), []);
  const caught = (m, i) => store.save(m, batch([], [], {caught: now + i * step + 12, sent: now + 5 * step}), now + 5 * step);
  const slots = () => read.heard('a', 0, now + day).map(at => (at - now) / step);
  caught('a', 0); caught('b', 0);
  store.save('a', batch([row(3, {at: now + 3 * step})], [], {sent: now + 4 * step}), now + 4 * step);
  assert.deepEqual(slots(), [-2, -1]);
  caught('a', 4); caught('a', 4); caught('a', 1);
  assert.deepEqual(slots(), [-2, -1, 0, 1, 2, 3]);
  assert.deepEqual(read.coverage().map(Object.values), [['a', now - 2 * step, now + 3 * step]]);
  assert.equal(read.senders()[1].caught, now + 12);
  caught('b', 1);
  assert.deepEqual(read.heard('b', now, now + 2 * step), [now]);
});

test('a long silence leaves a gap wherever expired requests could have gone missing', t => {
  const {store, read} = setup(t);
  const old = now - 100 * day;
  store.save('a', batch([row(1, {at: old - step})], [], {caught: old, sent: old}), old);
  store.save('a', batch([row(2, {at: now - 95 * day})], [], {caught: now}), now + 1);
  assert.deepEqual(read.heard('a', old - step, now - 89 * day + step), [old - step]);
  assert.deepEqual(read.heard('a', now - 89 * day, now - 89 * day + 2 * step), [now - 89 * day + step]);
});

test('slots left by a fast clock stop counting at each sender’s last complete catch-up', t => {
  const {store, db, read} = setup(t), off = now + 2 * day, later = now + 14 * day;
  const beat = (machine, sent) => store.save(machine, batch([], [], {sent, caught: sent}), sent);
  beat('a', now);
  beat('a', now + day);
  beat('a', now + 11 * day);
  beat('a', off + step - 1);
  store.save('a', batch([], [], {sent: later}), later);
  beat('b', off);
  beat('b', later);
  assert.ok(db.prepare("select 1 from heard where machine='a' and slot>=?").get(off));
  assert.deepEqual(read.heard('a', off - step, later, later), [off - step]);
  assert.deepEqual(read.coverage(later).map(Object.values), [['a', now, off - step], ['b', off, later - step]]);
  assert.deepEqual(read.heard('b', off, later, off + step), [off]);
});

test('after a sleep the previous catch-up closes a gap before slots left by a fast clock', t => {
  const {store, dir, read} = setup(t);
  const beat = (s, sent) => s.save('a', batch([], [], {sent, caught: sent}), sent);
  beat(store, now);
  beat(store, now + 2 * step);
  beat(store, now + 100 * day);
  beat(store, now + 9 * day - step + 1);
  const again = usageStore(dir);
  try { beat(again, now + 13 * day); } finally { again.close(); }
  const slots = read.heard('a', now, now + 15 * day, now + 14 * day);
  assert.equal(slots.length, 13 * day / step);
  assert.ok(slots.every((at, i) => at === now + i * step));
});

test('a shared clock 200 days fast for over an hour cannot lose old rows or block coverage on recovery', t => {
  const {store, db, read, dir} = setup(t), ahead = now + 200 * day, at = now - 100 * day;
  const send = (s, sent, rows) => assert.ok(s.save('a', batch(rows, [], {sent, caught: sent}), sent).ok);
  send(store, now, [row(1, {at: now - step})]);
  for (let i = 0; i <= 7; i++) {
    const time = ahead + i * step;
    store.fuel([], time);
    send(store, time, [row(2, {at})]);
  }
  assert.deepEqual(read.coverage(now).map(Object.values), [['a', now - step, now - step]]);
  assert.equal(read.senders(now)[0].caught, null);
  assert.deepEqual(read.heard('a', now, ahead + day, now), []);
  const again = usageStore(dir);
  try { send(again, now + step, [row(1, {at: now - step}), row(2, {at}), row(3, {at})]); }
  finally { again.close(); }
  assert.deepEqual(read.heard('a', now - step, ahead + day, now + step), [now - step, now]);
  assert.equal(read.senders(now + step)[0].caught, now + step);
  assert.equal(read.sums(tank, at, now)[0].n, 3);
  assert.equal(db.prepare('select sum(n) n from total').get().n, 3);
});

test('a shared slow clock cannot rewrite a finished snapshot through either route or a restart', t => {
  const {store, db, dir, read} = setup(t);
  for (let i = 0; i < 300; i++) {
    const at = now + i * step;
    store.fuel([bar({read: at, seen: at, left: 90})], at);
  }
  const old = now + 50 * step, slow = old + 60000;
  const check = () => assert.deepEqual(Object.values(db.prepare('select read,left,seen from snap where slot=?').get(old)),
    [old, 90, old]);
  store.fuel([bar({read: slow, seen: slow, left: 5})], slow);
  check();
  const again = usageStore(dir);
  try {
    const sent = slow + 1;
    assert.ok(again.save('a', batch([], [bar({read: sent, seen: sent, left: 4})], {sent}), sent).ok);
    check();
    assert.deepEqual(read.bars(tank, 'weekly_all', slow, slow + 2).map(b => b.left), [5, 4]);
    const latest = now + 299 * step, at = latest + 500;
    again.fuel([bar({read: at, seen: at, left: 80})], at);
    assert.equal(db.prepare('select left from snap where slot=?').get(latest).left, 80);
  } finally { again.close(); }
});

test('slots written on a fast clock never hold back fresher readings with the right time', t => {
  const {store, db} = setup(t), fast = 12 * step;
  const reading = (at, left, clock = at) => store.fuel([bar({read: at, seen: at, left})], clock);
  // The tower is two hours fast for an hour. The provider's times are right.
  for (let i = 0; i < 6; i++) reading(now + i * step, 90 - i, now + i * step + fast);
  // With the clock right again, every slot gets its own reading.
  for (let i = 6; i < 20; i++) {
    const at = now + i * step;
    reading(at, 84 - i);
    assert.equal(db.prepare('select left from snap where slot=?').get(at).left, 84 - i, 'slot ' + i);
  }
  for (let i = 6; i < 20; i++) assert.equal(db.prepare('select left from snap where slot=?').get(now + i * step).left, 84 - i);
});

test('a slot written on a fast clock gets the latest limits when its time finally comes', t => {
  const {store, db, read} = setup(t), future = now + 3 * step;
  store.fuel([bar()], now);
  store.save('a', batch([row(1, {at: future})], [], {sent: future, caught: future}), future);
  store.save('a', batch([], [bar({left: 50, read: now + 1}), bar({part: 'second'})]), now);
  store.fuel([], future);
  assert.deepEqual(db.prepare('select part,left from snap where slot=? order by part').all(future).map(Object.values),
    [['second', 75.125], ['weekly_all', 50]]);
  assert.deepEqual(read.totals(tank, now, now + day, now), []);
  assert.equal(read.totals(tank, now, now + day, future)[0].n, 1);
  assert.equal(read.senders(future)[0].caught, future);
});

test('a slow clock and random jumps through restarts leave existing snapshots, coverage and counts intact', t => {
  const {store, db, dir} = setup(t);
  store.save('a', batch([row(0, {at: now - 60 * day})], [bar()], {caught: now}), now);
  for (let i = 1; i <= 30 * day / step; i++) store.fuel([], now + i * step);
  const first = db.prepare('select slot,read from snap order by slot').all();
  assert.equal(first.length, 4321);
  let seed = 7;
  const random = n => (seed = seed * 16807 % 2147483647) % n;
  const expected = new Map([[0, 3]]);
  for (let i = 0; i < 64; i++) {
    const s = usageStore(dir);
    try {
      const sent = now + (i ? random(401) - 200 : -29) * day;
      s.fuel([], sent);
      const rows = Array.from({length: 30}, () => {
        const k = random(300) + 1, output = random(500);
        expected.set(k, Math.max(output, expected.get(k) ?? 0));
        return row(k, {at: now - 300 * day + k * step, output});
      });
      assert.ok(s.save('a', batch(rows, [], {sent, caught: sent}), sent).ok);
    } finally { s.close(); }
  }
  store.save('a', batch([], [], {caught: now}), now);
  assert.deepEqual(db.prepare('select slot,read from snap where slot between ? and ? order by slot').all(now, now + 30 * day), first);
  assert.equal(db.prepare('select count(*) n from heard where slot>=? and slot<?').get(now - 60 * day, now).n, 8640);
  for (const from of ['request', 'total']) {
    const n = from === 'request' ? 'count(*)' : 'sum(n)';
    assert.deepEqual(Object.values(db.prepare('select ' + n + ',sum(output),sum(input) from ' + from).get()),
      [expected.size, [...expected.values()].reduce((a, b) => a + b), 7 * expected.size]);
  }
});

test('SIGKILL halfway through a batch leaves the previous commit intact and the whole batch safe to resend', async t => {
  const dir = folder();
  const code = `import {usageStore} from './usage-store.js';
    const dir = process.argv[1], now = ${now}, tank = '${tank}', row = ${row}, batch = ${batch};
    const store = usageStore(dir);
    store.save('a', batch([row(1)]), now);
    const rows = Array.from({length: 1000}, (_,i) => row(i + 2));
    Object.defineProperty(rows[500], 'k', {get() {
      process.stdout.write('writing');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    }});
    store.save('a', batch(rows), now);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, dir], {cwd: import.meta.dirname + '/..'});
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dir, {recursive: true, force: true}); });
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => assert.fail('writer exited early'))]);
  child.kill('SIGKILL');
  assert.deepEqual(await once(child, 'exit'), [null, 'SIGKILL']);
  const b = batch(Array.from({length: 1000}, (_,i) => row(i + 2)));
  for (const n of [1, 1001]) {
    const store = usageStore(dir), read = readUsage(dir);
    try {
      assert.equal(read.totals(tank, now, now + step)[0].n, n);
      assert.equal(read.sums(tank, now, now + step)[0].n, n);
      store.save('a', b, now);
      assert.equal(read.totals(tank, now, now + step)[0].output, 3003);
    } finally { read.close(); store.close(); }
  }
});

test('daily copies have private permissions and a separate limit, and contain committed WAL data', async t => {
  const {dir, store} = setup(t);
  fs.writeFileSync(dir + '/backup-2000-01-01.db', '');
  for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    store.save('a', batch([row(i)]), now);
    await backupUsage(dir, '2000-01-0' + i);
  }
  store.save('a', batch([row(10)]), now);
  await backupUsage(dir, '2000-01-09');
  assert.deepEqual(fs.readdirSync(dir).filter(f => /-\d.*\.db$/.test(f)).sort(),
    ['backup-2000-01-01.db', ...[3, 4, 5, 6, 7, 8, 9].map(i => 'usage-2000-01-0' + i + '.db')]);
  const file = dir + '/usage-2000-01-09.db';
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const copy = new DatabaseSync(file, {readOnly: true});
  try { assert.equal(copy.prepare('select count(*) n from request').get().n, 9); } finally { copy.close(); }
});

test('future copies cannot age out the copy made today', async t => {
  const {dir} = setup(t);
  for (let i = 1; i <= 7; i++) await backupUsage(dir, '2001-01-0' + i);
  await backupUsage(dir, '2000-01-01');
  assert.ok(fs.existsSync(dir + '/usage-2000-01-01.db'));
});

test('no backup or rotation after losing most of the requests or replacing the live database', async t => {
  const {dir, store} = setup(t), other = setup(t);
  const key = store.check();
  store.save('a', batch([row(1), row(2), row(3)]), now);
  await backupUsage(dir, '2000-01-01');
  const db = new DatabaseSync(dir + '/usage.db');
  db.exec('delete from request where rowid>1');
  db.close();
  await assert.rejects(async () => backupUsage(dir, '2000-01-02'), {code: 'UsageCountDrop'});
  other.store.save('a', batch([row(1), row(2), row(3)]), now);
  await backupUsage(other.dir, '2000-01-02');
  fs.renameSync(dir + '/usage.db', dir + '/away.db');
  assert.throws(() => usageStore(dir), {code: 'UsageMissing'});
  fs.copyFileSync(other.dir + '/usage-2000-01-02.db', dir + '/usage.db');
  assert.throws(() => store.save('a', batch([row(4)]), now), {code: 'UsageReplaced'});
  await assert.rejects(async () => backupUsage(dir, '2000-01-02', key), {code: 'UsageReplaced'});
  assert.deepEqual(fs.readdirSync(dir).filter(f => /^usage-.*\.db$/.test(f)), ['usage-2000-01-01.db']);
});

test('a different database cannot replace the original between restarts', async t => {
  const dir = folder(), other = setup(t);
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  usageStore(dir).close();
  await backupUsage(dir, '2000-01-01');
  await backupUsage(other.dir, '2000-01-01');
  fs.copyFileSync(other.dir + '/usage-2000-01-01.db', dir + '/usage.db');
  assert.throws(() => usageStore(dir), {code: 'UsageReplaced'});
  await assert.rejects(async () => backupUsage(dir, '2000-01-02'), {code: 'UsageReplaced'});
});

test('a busy first day and a sixty-day outage do not stop daily copies over a year', async t => {
  const {dir, store, read, db} = setup(t);
  let count = 0;
  for (let i = 0; i < 365; i++) {
    if (i >= 180 && i < 240) continue;
    const sent = now + i * day, date = new Date(sent).toISOString().slice(0, 10);
    const rows = Array.from({length: i ? 5 : 1000}, () => row(++count, {at: sent}));
    assert.ok(store.save('a', batch(rows, [], {sent}), sent).ok);
    await backupUsage(dir, date);
    assert.ok(fs.existsSync(dir + '/usage-' + date + '.db'));
  }
  assert.equal(db.prepare('select count(*) n from request').get().n, count);
  assert.equal(fs.readdirSync(dir).filter(f => /^usage-.*\.db$/.test(f)).length, 7);
  assert.ok(read.backup().at > 0);
  assert.equal(read.backup().error, null);
});

test('a broken newest copy is logged and skipped without defeating the count guard or hiding backup errors', async t => {
  const {dir, store, read} = setup(t);
  store.save('a', batch([row(1), row(2), row(3)]), now);
  await backupUsage(dir, '2000-01-01');
  const good = dir + '/usage-2000-01-01.db', data = fs.readFileSync(good);
  const log = t.mock.method(console, 'error', () => {});
  for (const [i, bytes] of [Buffer.alloc(0), data.subarray(0, data.length / 2), Buffer.alloc(data.length)].entries()) {
    fs.writeFileSync(dir + '/usage-2000-01-0' + (i + 2) + '.db', bytes);
    usageStore(dir).close();
    assert.ok(log.mock.callCount() > i);
  }
  const db = new DatabaseSync(dir + '/usage.db');
  db.exec('delete from request where rowid>1');
  db.close();
  await assert.rejects(backupUsage(dir, '2000-01-05'), {code: 'UsageCountDrop'});
  assert.deepEqual(read.backup(), {at: Math.floor(fs.statSync(good).mtimeMs), error: 'UsageCountDrop'});
  store.save('a', batch([row(4), row(5)]), now);
  await backupUsage(dir, '2000-01-05');
  assert.equal(read.backup().error, null);
  assert.ok(fs.existsSync(dir + '/usage-2000-01-05.db'));
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map(c => c.arguments)), /\.db|\//);
});

test('a read-only connection waits for a brief exclusive lock', async t => {
  const dir = folder();
  usageStore(dir).close();
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import {DatabaseSync} from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1] + '/usage.db');
    db.exec('pragma locking_mode=exclusive; begin exclusive');
    process.stdout.write('locked');
    setTimeout(() => db.close(), 150);`, dir]);
  t.after(() => { child.kill(); fs.rmSync(dir, {recursive: true, force: true}); });
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => assert.fail('failed to lock'))]);
  const read = readUsage(dir);
  try { assert.deepEqual(read.senders(), []); } finally { read.close(); }
});

const live = (...args) => ({...batch(...args), sent: Date.now()});
const host = '127.0.0.1', machine = '127.0.0.2', meter = '127.0.0.3', both = '127.0.0.4', viewer = '127.0.0.5';
let port;
function call(from, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({host, port, path, localAddress: from, method: body === undefined ? 'GET' : 'POST',
      headers: {'content-type': 'application/json', ...(path === '/usage' ? {} : {origin: 'http://' + host + ':' + port}), ...headers}}, res => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => resolve([res.statusCode, res.headers['content-type'].startsWith('application/json') ? JSON.parse(data) : data]));
    });
    req.on('error', reject);
    req.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
}

function tower(t) {
  const dir = folder(), config = dir + '/config.json';
  fs.writeFileSync(config, JSON.stringify({address: host, port: 0, self: 'a', names: [], cleanup: true,
    machines: {a: {name: 'A', ips: [machine]}}, meters: {b: {name: 'B', ips: [meter]}, c: {name: 'C', ips: [both]}},
    viewers: {d: [viewer], e: [both]}}));
  let child, log = '';
  const stop = async () => {
    if (child?.exitCode === null) { child.kill(); await once(child, 'exit'); }
    assert.equal(child?.exitCode ?? 0, 0, log);
  };
  t.after(async () => { try { await stop(); } finally { fs.rmSync(dir, {recursive: true, force: true}); } });
  async function start(args = []) {
    await stop();
    child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...args, 'server.js'], {cwd: import.meta.dirname + '/..',
      env: {HOME: dir, MEISTERMOTO_CONFIG: config, MEISTERMOTO_DATA: dir, MEISTERMOTO_LOCAL: '1', MEISTERMOTO_NO_GITHUB: '1'}});
    child.stderr.on('data', d => log += d);
    const [line] = await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw Error(log); })]);
    port = Number(String(line).trim().split(':').at(-1));
    assert.ok(port > 0);
  }
  return {dir, start, stop, log: () => log};
}

const state = async () => (await call(viewer, '/state'))[1];
async function until(check) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await wait(25); }
  assert.fail('The tower did not catch up.');
}
const report = (fuel = []) => {
  const at = new Date().toISOString();
  return {v: 1, ok: true, jobs: [{id: 'test', project: 'trial', app: 'codex', runs: [{n: 1, asked: at, started: at, status: 'running'}]}], fuel};
};

test('only senders can send or install, the address sets the machine and meters grant no other rights', async t => {
  const {dir, start, log} = tower(t);
  await start();
  const b = live([row(1, {at: Date.now(), machine: 'fake'}), {}], [], {machine: 'fake', caught: Date.now()});
  assert.deepEqual(await call(meter, '/usage', b), [200, {ok: true, batch: b.batch, bad: 1}]);
  const db = new DatabaseSync(dir + '/usage.db', {readOnly: true});
  try { assert.equal(db.prepare('select machine from request').get().machine, 'b'); } finally { db.close(); }
  for (const from of [host, machine, both]) assert.deepEqual(await call(from, '/usage', live()), [200, {ok: true, batch: b.batch}]);
  for (const from of [viewer, '127.0.0.7']) {
    assert.equal((await call(from, '/usage', b))[0], 403);
    for (const path of ['/usage.py', '/install-usage']) assert.equal((await call(from, path))[0], 403);
  }
  for (const from of [meter, machine]) {
    for (const path of ['/usage.py', '/install-usage']) {
      const [status, data] = await call(from, path);
      const present = fs.existsSync(import.meta.dirname + '/..' + path + (path === '/usage.py' ? '' : '.sh'));
      assert.equal(status, present ? 200 : 404);
      assert.ok(!data.includes('@TOWER@'));
    }
  }
  for (const path of ['/', '/state', '/install', '/reporter.py']) assert.equal((await call(meter, path))[0], 403);
  for (const path of ['/report', '/answer', '/mark', '/cleanup', '/cleanup-all']) assert.equal((await call(meter, path, {}))[0], 403);
  assert.equal((await call(both, '/report', report()))[0], 403);
  assert.equal((await call(both, '/state'))[0], 200);
  for (const path of ['/answer', '/mark', '/cleanup', '/cleanup-all']) assert.deepEqual(await call(both, path, {}), await call(viewer, path, {}));
  const s = await state();
  assert.deepEqual(s.machines.map(m => [m.id, m.heard]), [['a', 0]]);
  assert.deepEqual(s.flights, []);
  assert.equal(log(), '');
});

test('usage accepts JSON from a sender but refuses requests carrying a browser origin', async t => {
  const {start} = tower(t);
  await start();
  for (const headers of [{origin: 'https://other.test'}, {origin: 'null'}, {origin: ''}, {origin: 'http://' + host + ':' + port},
    {'content-type': 'text/plain'}, {'content-type': 'application/jsonx'}, {'content-type': 'application/x-www-form-urlencoded'}])
    assert.equal((await call(meter, '/usage', live(), headers))[0], 403);
  assert.equal((await call(meter, '/usage', live(), {'content-type': 'application/json; charset=UTF-8'}))[0], 200);
});

test('a slow upload gets thirty seconds to finish', async t => {
  const {start} = tower(t);
  // Make a second pass in ten milliseconds, just for the upload timer.
  const fast = 'const timer = setTimeout; globalThis.setTimeout = (f,ms,...args) => timer(f,ms >= 10000 ? ms / 100 : ms,...args)';
  await start(['--import', 'data:text/javascript,' + encodeURIComponent(fast)]);
  const body = JSON.stringify(live());
  const send = ms => new Promise(resolve => {
    const req = request({host, port, path: '/usage', localAddress: meter, method: 'POST',
      headers: {'content-type': 'application/json'}}, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', e => resolve(e.code));
    req.write(body.slice(0, 1));
    req.on('socket', () => setTimeout(() => req.end(body.slice(1)), ms).unref());
  });
  assert.equal(await send(180), 200);
  assert.equal(await send(420), 'ECONNRESET');
});

test('a sender with unfinished uploads cannot take all the places in the queue', async t => {
  const {start} = tower(t);
  await start();
  const pending = Array.from({length: 8}, () => {
    const req = request({host, port, path: '/usage', localAddress: meter, method: 'POST',
      headers: {'content-type': 'application/json'}}, res => res.resume());
    req.on('error', () => {});
    req.write('{');
    return req;
  });
  try {
    await wait(60);
    assert.equal((await call(meter, '/usage', live()))[0], 503);
    assert.equal((await call(machine, '/usage', live()))[0], 200);
  } finally { for (const req of pending) req.destroy(); }
  await until(async () => (await call(meter, '/usage', live()))[0] === 200);
});

test('both routes share the exact limit name and part, including spaces and punctuation', async t => {
  const {dir, start} = tower(t);
  await start();
  const name = 'Alpha and Beta (3.5)+', part = 'weekly_scoped:' + name + '-test', at = Date.now() - 1;
  const reading = {app: 'claude', id: tank, read: new Date(at).toISOString(), limits: [{id: part, name, part: true, mins: 10080, left: 17.3}]};
  assert.equal((await call(machine, '/report', report([reading])))[0], 200);
  const b = bar({part, name, read: at, seen: null, scoped: true, left: 17.3});
  assert.deepEqual(await call(meter, '/usage', live([], [b, {...b, read: at + 1}])), [200, {ok: true, batch: 'trial-1'}]);
  const read = readUsage(dir);
  try {
    const bars = read.bars(tank, part, 0, at + 2);
    assert.deepEqual(bars.map(b => [b.part, b.name, b.plan]), [[part, name, 'trial'], [part, name, 'trial']]);
    assert.ok(bars[0].seen >= at);
  } finally { read.close(); }
});

test('a reporter with a correct clock cannot change an old snapshot when the tower is slow', async t => {
  const {dir, start} = tower(t), slow = now - 29 * day;
  const store = usageStore(dir);
  store.fuel([bar({read: slow, seen: slow})], slow);
  store.fuel([], now);
  store.close();
  await start(['--import', 'data:text/javascript,Date.now=()=>'+(slow + 30000)]);
  const fuel = [{app: 'antigravity', id: tank, read: new Date(now).toISOString(),
    limits: [{id: 'weekly_all', name: 'Trial', part: false, mins: 300, left: 16.25}]}];
  assert.deepEqual(await call(machine, '/report', report(fuel)), [200, {answers: []}]);
  assert.equal((await call(machine, '/usage', {...live(), sent: slow}))[0], 200);
  const db = new DatabaseSync(dir + '/usage.db', {readOnly: true});
  try {
    assert.deepEqual(db.prepare('select slot,read,left from snap order by slot').all().map(Object.values),
      [[slow, slow, 75.125], [now, slow, 75.125]]);
    assert.deepEqual(db.prepare('select read,left from bar order by read').all().map(Object.values), [[slow, 75.125], [now, 16.25]]);
  } finally { db.close(); }
});

test('restarts keep only the precise report when Fuel capped a reading by seconds or days', async t => {
  const {dir, start} = tower(t);
  const at = time => start(['--import', 'data:text/javascript,Date.now=()=>'+time]);
  await at(now);
  const fuel = [{app: 'antigravity', id: tank, read: new Date(now + 29 * day).toISOString(), limits: [
    {id: 'near', mins: 300, left: 17.1234, read: new Date(now + 1500).toISOString()},
    {id: 'far', mins: 300, left: 24.5678}
  ]}];
  assert.deepEqual(await call(machine, '/report', report(fuel)), [200, {answers: []}]);
  assert.equal((await call(machine, '/usage', batch()))[0], 200);
  const db = new DatabaseSync(dir + '/tower.db', {readOnly: true});
  try { await until(() => db.prepare('select count(*) n from fuel where at=?').get(now).n === 2); }
  finally { db.close(); }
  for (const sent of [now + 29 * day, now + 30 * day]) {
    await at(sent);
    assert.equal((await call(machine, '/usage', batch([], [], {sent})))[0], 200);
    const read = readUsage(dir);
    try {
      for (const [part, time, left] of [['near', now + 1500, 17.1234], ['far', now + 29 * day, 24.5678]])
        assert.deepEqual(read.bars(tank, part, 0, sent + 1).map(b => [b.read, b.left]), [[time, left]]);
    } finally { read.close(); }
  }
});

test('an upgrade from a tower that already copied Fuel leaves history alone without a marker', t => {
  const {dir, store, read} = setup(t);
  store.fuel([bar()], now);
  const db = new DatabaseSync(dir + '/usage.db'), tower = new DatabaseSync(dir + '/tower.db');
  db.exec('drop table if exists fuel_copy');
  db.close();
  tower.exec('create table fuel(tank text, part text, at integer, left real, resets integer)');
  tower.prepare('insert into fuel values(?,?,?,?,?)').run(tank, 'weekly_all', now - day, 75.1, null);
  tower.close();
  const again = usageStore(dir);
  try { again.copy([bar()], now); } finally { again.close(); }
  assert.deepEqual(read.bars(tank, 'weekly_all', 0, now + 1).map(b => [b.read, b.left]), [[now, 75.125]]);
});

test('a failed first import retries only its original Fuel rows and never imports later display values', t => {
  const dir = folder();
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const tower = new DatabaseSync(dir + '/tower.db');
  tower.exec('create table fuel(tank text, part text, at integer, left real, resets integer)');
  const add = tower.prepare('insert into fuel values(?,?,?,?,?)');
  add.run(tank, 'weekly_all', now - day, 40, null);
  const store = usageStore(dir, 1), db = new DatabaseSync(dir + '/usage.db');
  db.exec("create trigger fail before insert on bar begin select raise(abort,'test'); end");
  try { assert.throws(() => store.copy([], now)); } finally { store.close(); }
  db.exec('drop trigger fail');
  add.run(tank, 'weekly_all', now - 1000, 22.4, null);
  const again = usageStore(dir, 2);
  try {
    again.copy([bar()], now);
    add.run(tank, 'weekly_all', now + 1, 21.2, null);
    again.copy([bar({read: now + 2, left: 21.234})], now + 2);
    assert.deepEqual(db.prepare('select read,left from bar order by read').all().map(Object.values),
      [[now - day, 40], [now, 75.125], [now + 2, 21.234]]);
  } finally { again.close(); db.close(); tower.close(); }
});

test('old fuel is copied before deletion and fresh Antigravity reports keep precision without account details', async t => {
  const {dir, start, log} = tower(t);
  const towerDB = new DatabaseSync(dir + '/tower.db'), at = Date.now() - 100;
  const old = at - 24 * day;
  towerDB.exec('create table fuel(tank text, part text, at integer, left real, resets integer, primary key(tank,part,at))');
  towerDB.prepare('insert into fuel values(?,?,?,?,?)').run(tank, 'weekly_all', old, 71, null);
  towerDB.close();
  await start();
  const send = read => call(machine, '/report', report([{app: 'antigravity', id: tank, name: 'PRIVATE account', credits: 123.456,
    read: new Date(read).toISOString(), limits: [{id: 'group', name: 'Trial', part: false, mins: 300, left: 13.4789}]}]));
  for (const read of [at - 1, at]) assert.deepEqual(await send(read), [200, {answers: []}]);
  assert.deepEqual(await call(machine, '/report', {same: true}), [200, {answers: [], again: false}]);
  assert.equal((await call(meter, '/usage', live()))[0], 200);
  await until(async () => (await state()).fuel.length === 1);
  const s = await state();
  assert.equal(s.fuel[0].left, 14); // Fuel rounds to tenths first, then whole percentages.
  assert.equal(s.fuel[0].credits, 123.456);
  assert.equal(s.flights.length, 1);
  await until(() => fs.readdirSync(dir).some(f => /^usage-.*\.db$/.test(f)));
  await start();
  assert.equal((await call(meter, '/usage', live()))[0], 200);
  const db = new DatabaseSync(dir + '/tower.db', {readOnly: true}), read = readUsage(dir);
  try {
    assert.equal(db.prepare('select count(*) n from fuel where at=?').get(old).n, 0);
    assert.equal(read.bars(tank, 'weekly_all', 0, at)[0].read, old);
    const bars = read.bars(tank, 'group', 0, at + 1);
    assert.deepEqual(bars.map(r => [r.app, r.read, r.left]), [['antigravity', at - 1, 13.4789], ['antigravity', at, 13.4789]]);
    assert.ok(bars.every(r => r.seen >= at && r.name === 'Trial'));
    assert.doesNotMatch(JSON.stringify(bars), /PRIVATE|123\.456/);
    assert.equal(log(), '');
  } finally { db.close(); read.close(); }
});

test('an invalid old limit stays in the tower without preventing the rest from being copied and cleared', async t => {
  const {dir, start, log} = tower(t);
  const seed = new DatabaseSync(dir + '/tower.db');
  seed.exec('create table fuel(tank text, part text, at integer, left real, resets integer, primary key(tank,part,at))');
  for (const part of ['Alpha & Beta', 'Alpha and Beta']) seed.prepare('insert into fuel values(?,?,?,?,?)').run(tank, part, 1, 10, null);
  seed.close();
  await start();
  assert.equal((await call(machine, '/usage', live()))[0], 200);
  const db = new DatabaseSync(dir + '/tower.db', {readOnly: true}), read = readUsage(dir);
  try {
    assert.deepEqual(db.prepare('select part from fuel').all().map(r => r.part), ['Alpha & Beta']);
    assert.equal(read.bars(tank, 'Alpha and Beta', 0, 2).length, 1);
    assert.match(log(), /InvalidFuel 1/);
    assert.doesNotMatch(log(), /Alpha/);
  } finally { db.close(); read.close(); }
});

test('removing the live file stops acknowledgements and protects the last good copy through a restart', async t => {
  const {dir, start, log} = tower(t);
  await start();
  assert.equal((await call(machine, '/usage', live()))[0], 200);
  await until(() => fs.readdirSync(dir).some(f => /^usage-.*\.db$/.test(f)));
  fs.unlinkSync(dir + '/usage.db');
  assert.equal((await call(machine, '/usage', live([row(4, {at: Date.now()})])))[0], 503);
  await healthy();
  await start();
  assert.equal((await call(machine, '/usage', live()))[0], 503);
  assert.equal(fs.existsSync(dir + '/usage.db'), false);
  assert.match(log(), /UsageMissing/);
});

async function healthy() {
  assert.deepEqual(await call(machine, '/report', report()), [200, {answers: []}]);
  assert.deepEqual(await call(machine, '/report', {v: 1, same: true}), [200, {answers: [], again: false}]);
  await until(async () => (await state()).flights.length === 1);
  const s = await state();
  assert.equal(s.machines[0].ok, true);
  assert.equal(s.machines[0].quiet, false);
}

test('if every request is ahead, the sender can retry the whole batch when its clock is fixed', async t => {
  const {dir, start} = tower(t);
  await start();
  assert.equal((await call(machine, '/usage', {...live(), sent: undefined}))[0], 400);
  for (const offset of [310000, 360000, -29 * day, 200 * day]) {
    const sent = Date.now() + offset;
    assert.deepEqual(await call(machine, '/usage', {...live([row(1), row(2, {at: sent})], [bar()]), sent}), [503, {ok: false, reason: 'clock'}]);
  }
  const b = live([row(1, {at: Date.now() + day})], [bar()], {caught: Date.now()});
  assert.deepEqual(await call(machine, '/usage', b), [503, {ok: false, reason: 'clock'}]);
  const read = readUsage(dir);
  try {
    assert.deepEqual(read.senders(), []);
    assert.deepEqual(read.bars(tank, 'weekly_all', 0, now + 1), []);
    b.rows[0].at = Date.now();
    assert.equal((await call(machine, '/usage', b))[0], 200);
  } finally { read.close(); }
});

test('a bad body, a lock and a failed transaction leave a healthy reporter and its plane alone', async t => {
  const {dir, start, log} = tower(t);
  await start();
  await healthy();
  for (const body of ['{PRIVATE', 'null', '[]', live([], [], {v: []}), live(Array(1001).fill(null))])
    assert.equal((await call(machine, '/usage', body))[0], 400);
  assert.equal((await call(machine, '/usage', ' '.repeat(4 * 1024 * 1024 + 1)))[0], 413);
  assert.equal((await call(machine, '/usage', live()))[0], 200);
  const db = new DatabaseSync(dir + '/usage.db');
  const b = live([row(1, {at: Date.now() - 2 * step})], [bar()], {caught: Date.now()});
  try {
    db.exec('begin immediate');
    assert.equal((await call(machine, '/usage', b))[0], 503);
    await healthy();
    db.exec("rollback; create trigger fail before insert on heard begin select raise(abort,'PRIVATE'); end");
    assert.equal((await call(machine, '/usage', b))[0], 503);
    for (const table of ['request', 'total', 'bar', 'snap', 'heard']) assert.equal(db.prepare('select count(*) n from ' + table).get().n, 0);
    db.exec('drop trigger fail');
    assert.equal((await call(machine, '/usage', b))[0], 200);
    assert.equal(db.prepare('select count(*) n from request').get().n, 1);
    await healthy();
    assert.match(log(), /ERR_SQLITE_ERROR/);
    assert.doesNotMatch(log(), /PRIVATE|locked|\.db/);
  } finally { db.close(); }
});

test('a corrupt usage file returns 503, preserves old fuel for another try and never blocks flights', async t => {
  const {dir, start, stop, log} = tower(t);
  fs.writeFileSync(dir + '/usage.db', 'PRIVATE'.repeat(50));
  const db = new DatabaseSync(dir + '/tower.db');
  db.exec('create table fuel(tank text, part text, at integer, left real, resets integer, primary key(tank,part,at))');
  db.prepare('insert into fuel values(?,?,?,?,?)').run(tank, 'weekly_all', 1, 10, null);
  db.close();
  await start();
  assert.equal((await call(machine, '/usage', live()))[0], 503);
  await healthy();
  await stop();
  assert.match(log(), /ERR_SQLITE_ERROR/);
  assert.doesNotMatch(log(), /PRIVATE|\.db|database|\//);
  fs.unlinkSync(dir + '/usage.db');
  await start();
  assert.equal((await call(machine, '/usage', live()))[0], 200);
  const read = readUsage(dir);
  try { assert.equal(read.bars(tank, 'weekly_all', 0, 2).length, 1); } finally { read.close(); }
});

function beforeWrite(code) {
  const hook = `import {DatabaseSync} from 'node:sqlite'; import {workerData} from 'node:worker_threads'; import fs from 'node:fs';
    if (workerData?.usage === 'writer') {
      const exec = DatabaseSync.prototype.exec;
      DatabaseSync.prototype.exec = function(sql) {
        ${code}
        return exec.call(this, sql);
      };
    }`;
  return ['--import', 'data:text/javascript,' + encodeURIComponent(hook)];
}

test('a crashed worker restarts on its own and recovers the fuel received in the meantime', async t => {
  const {dir, start, log} = tower(t);
  await start(beforeWrite(`
    const marker = workerData.dir + '/once';
    if (sql === 'commit' && !fs.existsSync(marker) && this.prepare('select 1 from sender').get()) {
      fs.writeFileSync(marker, '');
      process.exit(2);
    }`));
  const b = live([row(1, {at: Date.now()})]);
  assert.equal((await call(machine, '/usage', b))[0], 503);
  const at = Date.now(), limit = {id: 'group', name: 'A and B', part: false, mins: 300, left: 42.0123};
  assert.deepEqual(await call(machine, '/report', report([{app: 'antigravity', id: tank, read: new Date(at).toISOString(), limits: [limit]}])),
    [200, {answers: []}]);
  await until(async () => (await call(machine, '/usage', b))[0] === 200);
  const read = readUsage(dir);
  try {
    assert.equal(read.bars(tank, 'group', 0, at + 1)[0].left, 42.0123);
    assert.equal(read.sums(tank, 0, Date.now() + 1)[0].n, 1);
    assert.match(log(), /WorkerExit/);
  } finally { read.close(); }
});

test('a slow commit holds the reply and turns away more usage, but a flight can still take off', async t => {
  const {dir, start, log} = tower(t);
  await start(beforeWrite(`
    if (sql === 'commit' && this.prepare('select 1 from request limit 1').get()) {
      const pause = workerData.dir + '/pause';
      fs.writeFileSync(pause, '');
      const lock = new Int32Array(new SharedArrayBuffer(4));
      for (let i = 0; i < 1000 && fs.existsSync(pause); i++) Atomics.wait(lock, 0, 0, 10);
    }`));
  const at = Date.now();
  const rows = Array.from({length: 1000}, (_, i) => row(i, {app: 'codex', at: at - i}));
  const bars = rows.map(r => bar({app: 'codex', part: 'codex:primary', read: r.at, seen: null}));
  let replied = false;
  const reply = call(meter, '/usage', live(rows, bars)).then(r => { replied = true; return r; });
  await until(() => fs.existsSync(dir + '/pause'));
  const db = new DatabaseSync(dir + '/usage.db', {readOnly: true});
  try {
    await healthy();
    assert.equal((await call(machine, '/usage', live()))[0], 503);
    assert.equal(db.prepare('select count(*) n from request').get().n, 0);
    assert.equal(replied, false);
    fs.unlinkSync(dir + '/pause');
    assert.deepEqual(await reply, [200, {ok: true, batch: 'trial-1'}]);
    assert.equal(db.prepare('select count(*) n from request').get().n, 1000);
    assert.equal(db.prepare('select count(*) n from bar').get().n, 2);
    assert.equal(log(), '');
  } finally { fs.rmSync(dir + '/pause', {force: true}); db.close(); }
});

test('a full usage database rolls the batch back while the tower still accepts flights', async t => {
  const {dir, start, log} = tower(t);
  // Make SQLite return SQLITE_FULL without filling the disk.
  await start(beforeWrite("if (sql === 'begin immediate') exec.call(this, 'pragma max_page_count=1');"));
  const rows = Array.from({length: 1000}, (_, i) => row(i, {at: Date.now()}));
  assert.equal((await call(machine, '/usage', live(rows)))[0], 503);
  await healthy();
  assert.match(log(), /ERR_SQLITE_ERROR 13\b/);
  const db = new DatabaseSync(dir + '/usage.db', {readOnly: true});
  try { assert.equal(db.prepare('select count(*) n from request').get().n, 0); } finally { db.close(); }
});

test('only a failed or old backup is worth a mention', t => {
  const dir = fs.mkdtempSync(tmpdir() + '/ctc-copy-'), now = 1e12, H = 36e5; t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const say = x => { fs.writeFileSync(dir + '/usage-backup.json', typeof x === 'string' ? x : JSON.stringify(x)); return backupTrouble(dir, now); };
  assert.equal(backupTrouble(dir, now), null, 'no try yet');
  assert.equal(say({at: now - 48 * H, error: null}), null);
  assert.deepEqual(say({at: now - 48 * H - 1, error: null}), {at: now - 48 * H - 1, failed: false});
  assert.deepEqual(say({at: now - H, error: 'ENOSPC'}), {at: now - H, failed: true});
  assert.deepEqual(say({at: null, error: 'UsageReplaced'}), {at: null, failed: true});
  for (const x of ['', 'null', '{"at":']) assert.deepEqual(say(x), {at: null, failed: true}, x);
});
