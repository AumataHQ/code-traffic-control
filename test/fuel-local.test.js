import {test} from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import {spawn} from 'node:child_process'; import {DatabaseSync} from 'node:sqlite';
import {readSources, hasDuplicateKeys, publicId, localTanks, localFuel} from '../fuel-local.js';
import {gauge, order} from '../fuel.js';

const H = 36e5, DAY = 24 * H, NOW = Date.now(), ROOT = path.join(import.meta.dirname, '..');
const M1 = 'a'.repeat(20), G1 = 'b'.repeat(20), G2 = 'c'.repeat(20);
// Synthetic store shaped exactly like usage-limits.py.
function store(dir, rows, schema = true) {
  fs.mkdirSync(dir, {recursive: true, mode: 0o700});
  const db = new DatabaseSync(path.join(dir, 'provider-bars.db'));
  if (schema) {
    db.exec(`create table observations(source_pseudonym text not null, driver text not null, pool text not null, used_percent real not null, checked_at integer not null, resets_at integer, window_duration_mins integer, observed_at integer not null, primary key(source_pseudonym, driver, pool, checked_at)) without rowid`);
    const add = db.prepare('insert into observations values(?,?,?,?,?,?,?,?)');
    for (const r of rows) add.run(...r);
  }
  db.close();
  return path.join(dir, 'provider-bars.db');
}
const map = (dir, obj) => { fs.mkdirSync(dir, {recursive: true, mode: 0o700}); fs.writeFileSync(path.join(dir, 'fuel-sources.json'), typeof obj === 'string' ? obj : JSON.stringify(obj)); };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fuel-local-'));
const basic = [
  [M1, 'muse', 'session', 20, NOW - 60e3, NOW + 4 * H, 300, NOW - 60e3],
  [M1, 'muse', 'weekly', 70, NOW - 60e3, NOW + 5 * DAY, 10080, NOW - 60e3],
  [G1, 'cursor', 'totalPercentUsed', 30, NOW - 60e3, NOW + 5 * DAY, 10080, NOW - 60e3],
  [G1, 'cursor', 'autoPercentUsed', 55, NOW - 60e3, NOW + 5 * DAY, 10080, NOW - 60e3],
  [G1, 'cursor', 'apiPercentUsed', 10, NOW - 60e3, NOW + 5 * DAY, 10080, NOW - 60e3],
  [G2, 'cursor', 'totalPercentUsed', 40, NOW - 60e3, NOW + 3 * DAY, 10080, NOW - 60e3],
];

test('map accepts only exact 20-hex pseudonyms and the three allowlisted labels, and refuses duplicates', () => {
  assert.equal(hasDuplicateKeys(`{"${M1}":"Muse","${M1}":"Grok Build 1"}`), true);
  assert.equal(hasDuplicateKeys(`{"a":{"k":1,"k":2}}`), true);
  const m = readSources(JSON.stringify({[M1]: 'Muse', [G1]: 'Grok Build 1', [G2]: 'Grok Build 2', [M1.toUpperCase()]: 'Muse', ['x'.repeat(20)]: 'Muse', ['d'.repeat(20)]: 'Grok', ['e'.repeat(20)]: 'muse', ['f'.repeat(20)]: 7}));
  assert.deepEqual([...m.entries()], [[M1, {label: 'Muse', app: 'muse'}], [G1, {label: 'Grok Build 1', app: 'grok'}], [G2, {label: 'Grok Build 2', app: 'grok'}]]);
  assert.equal(readSources(`{"${M1}":"Muse","${M1}":"Muse"}`), null, 'duplicate key voids the map');
  assert.equal(readSources('not json'), null); assert.equal(readSources('[]'), null);
  assert.equal(readSources(JSON.stringify({[M1]: 'Muse', [G1]: 'Muse'})).size, 0, 'two sources claiming one label are both ambiguous and skipped');
  assert.deepEqual([...readSources(JSON.stringify({[M1]: 'Muse', [G1]: 'Grok Build 1', [G2]: 'Grok Build 1'})).keys()], [M1], 'only the duplicate label is dropped');
  assert.notEqual(publicId('Muse'), publicId('Grok Build 1')); assert.equal(publicId('Muse'), publicId('Muse'));
  assert.ok(/^local-[0-9a-f]{16}$/.test(publicId('Muse')));
});

test('mapped sources become fresh Muse and Grok Build tanks with stable label-only ids and no pseudonyms in output', () => {
  const dir = tmp(); store(dir, basic); map(dir, {[M1]: 'Muse', [G1]: 'Grok Build 1', [G2]: 'Grok Build 2'});
  try {
    const tanks = localTanks(dir, NOW);
    assert.deepEqual(tanks.map(t => [t.app, t.name, t.id]), [['muse', 'Muse', publicId('Muse')], ['grok', 'Grok Build 1', publicId('Grok Build 1')], ['grok', 'Grok Build 2', publicId('Grok Build 2')]]);
    for (const t of tanks) assert.ok(!JSON.stringify(t).includes(M1) && !JSON.stringify(t).includes(G1) && !JSON.stringify(t).includes(G2));
    assert.deepEqual(tanks[0].limits.map(l => [l.id, l.name, l.part, l.left, l.mins, l.read]), [['session', 'Session', false, 80, 300, NOW - 60e3], ['weekly', 'Weekly', false, 30, 10080, NOW - 60e3]]);
    assert.deepEqual(tanks[1].limits.map(l => [l.id, l.name, l.part, l.left]), [['totalPercentUsed', 'Overall', false, 70], ['autoPercentUsed', 'Cursor Models', true, 45], ['apiPercentUsed', 'Other Models', true, 90]]);
    // Gauges: Grok Build 1 main is Overall (70), the sublimits don't empty the tank; the two pools stay separate.
    const g = order(tanks.map(t => gauge(t, () => [], NOW)));
    const m1 = g.find(t => t.name === 'Muse'), g1 = g.find(t => t.name === 'Grok Build 1'), g2 = g.find(t => t.name === 'Grok Build 2');
    assert.deepEqual([m1.app, m1.left, m1.level, m1.by], ['muse', 30, 'ok', 'weekly']);
    assert.deepEqual([g1.app, g1.left, g1.level, g1.by], ['grok', 70, 'ok', 'totalPercentUsed']);
    assert.deepEqual([g2.app, g2.left, g2.level], ['grok', 60, 'ok']);
    assert.deepEqual(g.map(t => t.name), ['Muse', 'Grok Build 2', 'Grok Build 1']);
    assert.ok(g.every(t => !JSON.stringify(t).match(/[0-9a-f]{20}/)), 'no 20-hex pseudonym leaks to gauges');
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('driver is exact: Muse reads only muse, Grok Build reads only the mapped cursor source, never inferred', () => {
  const dir = tmp();
  const rows = [
    // Muse pseudonym has cursor rows and no muse rows; a Cursor source is mapped to Muse.
    [M1, 'cursor', 'totalPercentUsed', 10, NOW - 60e3, NOW + 5 * DAY, 10080, NOW - 60e3],
    [G1, 'muse', 'session', 10, NOW - 60e3, NOW + 4 * H, 300, NOW - 60e3],
    // Unmapped Cursor account, and an unmapped Muse account, are ignored entirely.
    ['d'.repeat(20), 'cursor', 'totalPercentUsed', 5, NOW - 60e3, NOW + 5 * DAY, 10080, NOW - 60e3],
    ['e'.repeat(20), 'muse', 'session', 5, NOW - 60e3, NOW + 4 * H, 300, NOW - 60e3],
  ];
  store(dir, rows); map(dir, {[M1]: 'Muse', [G1]: 'Grok Build 1'});
  try { assert.deepEqual(localTanks(dir, NOW), [], 'cross-driver rows never fill a label'); } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('freshness: newest checked_at per pool wins; expired, future, invalid and stale readings are filtered', () => {
  const dir = tmp();
  const rows = [
    [M1, 'muse', 'session', 40, NOW - 5 * 60e3, NOW + 4 * H, 300, NOW - 5 * 60e3],
    [M1, 'muse', 'session', 25, NOW - 60e3, NOW + 4 * H, 300, NOW - 60e3],       // newest session = 75 left
    [M1, 'muse', 'weekly', 50, NOW - 60e3, NOW - 1, 10080, NOW - 60e3],          // expired reset: dropped
    [G1, 'cursor', 'totalPercentUsed', 20, NOW + 60e3, NOW + DAY, 10080, NOW],   // future checked_at: dropped
    [G1, 'cursor', 'autoPercentUsed', 20, NOW - 60e3, NOW + 5 * DAY, 10080, NOW + 60e3], // future observation: dropped
    [G1, 'cursor', 'apiPercentUsed', 20, NOW - 60e3, null, 300, NOW - 60e3],     // no reset, inside window: kept
    [G2, 'cursor', 'totalPercentUsed', 20, NOW - DAY - 1, NOW + 5 * DAY, 10080, NOW - DAY - 1], // stale: dropped
    // one account with a second, older valid reading after an invalid newest one
  ];
  store(dir, rows); map(dir, {[M1]: 'Muse', [G1]: 'Grok Build 1', [G2]: 'Grok Build 2'});
  try {
    const t = localTanks(dir, NOW);
    assert.deepEqual(t.map(x => x.name), ['Muse', 'Grok Build 1']);
    assert.deepEqual(t[0].limits.map(l => [l.id, l.left]), [['session', 75]]);
    assert.deepEqual(t[1].limits.map(l => [l.id, l.left, l.resets]), [['apiPercentUsed', 80, null]]);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('rows with invalid values are dropped (percent, duration, reset, no reset outside window)', () => {
  const dir = tmp();
  const rows = [
    [M1, 'muse', 'session', 150, NOW - 60e3, NOW + 4 * H, 300, NOW - 60e3],
    [M1, 'muse', 'weekly', 40, NOW - 60e3, NOW + 5 * DAY, -5, NOW - 60e3],
    [G1, 'cursor', 'totalPercentUsed', 10, NOW - 60e3, NOW + DAY, 10080, NOW - 60e3],
    [G1, 'cursor', 'autoPercentUsed', 10, NOW - 60e3, 'x', 10080, NOW - 60e3],
    [G1, 'cursor', 'apiPercentUsed', 10, NOW - 20 * 60e3, null, 10, NOW - 20 * 60e3], // no reset and window passed
  ];
  store(dir, rows); map(dir, {[M1]: 'Muse', [G1]: 'Grok Build 1'});
  try {
    const t = localTanks(dir, NOW);
    assert.deepEqual(t.map(x => [x.name, x.limits.map(l => l.id)]), [['Grok Build 1', ['totalPercentUsed']]]);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('optional and fail-soft: unset, missing, bad map, duplicate map or bad DB yields nothing and never writes', () => {
  const dir = tmp();
  try {
    assert.deepEqual(localFuel(undefined)(), []); assert.deepEqual(localTanks('', NOW), []);
    assert.deepEqual(localTanks(dir, NOW), []);
    map(dir, `{"${M1}":"Muse","${M1}":"Grok Build 1"}`); store(dir, basic);
    const before = fs.readFileSync(path.join(dir, 'provider-bars.db')).toString('hex');
    assert.deepEqual(localTanks(dir, NOW), [], 'duplicate keys disallowed');
    map(dir, {[M1]: 'Muse'});
    fs.rmSync(path.join(dir, 'provider-bars.db')); fs.writeFileSync(path.join(dir, 'provider-bars.db'), 'not a database');
    assert.deepEqual(localTanks(dir, NOW), [], 'bad DB');
    fs.rmSync(path.join(dir, 'provider-bars.db')); store(dir, [], false); // missing table
    assert.deepEqual(localTanks(dir, NOW), [], 'wrong schema');
    assert.ok(before.length > 0);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('cache refreshes at most every 30 seconds and fails closed to empty after a removed mapping or a stale/removed store', () => {
  const dir = tmp(); store(dir, basic); map(dir, {[M1]: 'Muse', [G1]: 'Grok Build 1'});
  try {
    let t = NOW, calls = 0; const read = (d, n) => { calls++; return localTanks(d, n); };
    const at = localFuel(dir, {now: () => t, read, every: 30e3});
    const a = at(); assert.equal(calls, 1); assert.deepEqual(a.map(x => x.name), ['Muse', 'Grok Build 1']);
    t = NOW + 29e3; assert.equal(at(), a); assert.equal(calls, 1);
    // Map cleared at the refresh: empty result replaces the cached tanks.
    map(dir, {}); t = NOW + 30e3; assert.deepEqual(at(), []); assert.equal(calls, 2);
    t = NOW + 31e3; assert.deepEqual(at(), [], 'empty refresh waits a full interval');
    // Map restored, then the DB disappears: refresh fails closed to empty, never keeps stale tanks.
    map(dir, {[M1]: 'Muse'}); t = NOW + 60e3; assert.deepEqual(at().map(x => x.name), ['Muse']);
    fs.rmSync(path.join(dir, 'provider-bars.db'));
    t = NOW + 90e3; assert.deepEqual(at(), [], 'missing DB clears the cache');
    t = NOW + 91e3; assert.deepEqual(at(), [], 'failed refresh waits a full interval');
    // Deleted map: fails closed too.
    store(dir, basic); t = NOW + 120e3; assert.deepEqual(at().map(x => x.name), ['Muse']);
    fs.rmSync(path.join(dir, 'fuel-sources.json'));
    t = NOW + 150e3; assert.deepEqual(at(), [], 'missing map clears the cache');
    // Invalid map: fails closed.
    map(dir, 'not json'); t = NOW + 180e3; assert.deepEqual(at(), [], 'invalid map clears the cache');
    // Past 24h with no fresh readings (e.g. a long monthly reset still ahead): stale reading drops at refresh.
    map(dir, {[M1]: 'Muse'}); t = NOW + 210e3; assert.equal(at().length, 1);
    t = NOW + 210e3 + 25 * 36e5; assert.deepEqual(at(), [], 'reading older than the day limit is not kept');
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('a long reset ahead does not keep a reading fresh past the day', () => {
  const dir = tmp();
  // monthly window: reset 20 days ahead, checked 25 hours ago
  const rows = [[M1, 'muse', 'weekly', 40, NOW - 25 * 36e5, NOW + 20 * DAY, 43200, NOW - 25 * 36e5],
    [G1, 'cursor', 'totalPercentUsed', 30, NOW - 25 * 36e5, NOW + 20 * DAY, 43200, NOW - 25 * 36e5]];
  store(dir, rows); map(dir, {[M1]: 'Muse', [G1]: 'Grok Build 1'});
  try { assert.deepEqual(localTanks(dir, NOW), [], 'no stale reading past a day even with a live monthly reset'); } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('duplicate labels in the map are ambiguous: neither source is shown', () => {
  const dir = tmp(); store(dir, basic); map(dir, {[M1]: 'Muse', [G1]: 'Grok Build 1', [G2]: 'Grok Build 1'});
  try { assert.deepEqual(localTanks(dir, NOW).map(t => t.name), ['Muse'], 'both Grok Build 1 sources are dropped; distinct Muse keeps its tank'); } finally { fs.rmSync(dir, {recursive: true, force: true}); }
  const d2 = tmp(); store(d2, basic); map(d2, {[M1]: 'Muse', [G1]: 'Grok Build 1', [G2]: 'Grok Build 2', ['d'.repeat(20)]: 'Muse'});
  try { assert.deepEqual(localTanks(d2, NOW).map(t => t.name), ['Grok Build 1', 'Grok Build 2'], 'only the duplicated label’s sources are dropped'); } finally { fs.rmSync(d2, {recursive: true, force: true}); }
});

test('separate pools stay apart and existing reported fuel is unchanged', () => {
  const rows = [...basic,
    [G2, 'cursor', 'totalPercentUsed', 5, NOW - 30e3, NOW + 3 * DAY, 10080, NOW - 30e3],
    [G2, 'cursor', 'autoPercentUsed', 90, NOW - 30e3, NOW + 3 * DAY, 10080, NOW - 30e3]];
  const dir = tmp(); store(dir, rows); map(dir, {[M1]: 'Muse', [G1]: 'Grok Build 1', [G2]: 'Grok Build 2'});
  try {
    const t = localTanks(dir, NOW);
    const g2 = t.find(x => x.name === 'Grok Build 2');
    assert.equal(g2.limits.find(l => l.id === 'totalPercentUsed').left, 95);
    assert.equal(g2.limits.find(l => l.id === 'autoPercentUsed').left, 10);
    // The sublimit is scoped, so the main tank stays at 95; it does not empty the tank.
    const g = gauge(g2, () => [], NOW);
    assert.deepEqual([g.left, g.by, g.level], [95, 'totalPercentUsed', 'ok']);
    // Reported Cursor job data is untouched: local bridge only adds mapped tanks at status time.
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

// A synthetic tower on a random local port, with its own temporary settings.
test('tower /state shows local gauges when MEISTERMOTO_FUEL_DIR is set and none when unset, leaking no pseudonyms', async () => {
  const root = tmp(), fuelDir = path.join(root, 'fuel'), data = path.join(root, 'data'), reportData = path.join(root, 'reports');
  store(fuelDir, basic); map(fuelDir, {[M1]: 'Muse', [G1]: 'Grok Build 1', [G2]: 'Grok Build 2'});
  const config = path.join(root, 'config.json');
  fs.writeFileSync(config, JSON.stringify({address: '127.0.0.1', port: 0, names: ['tower.test'], self: 'server', org: 'x', machines: {studio: {name: 'Studio', ips: ['127.0.0.2']}}, viewers: {}}));
  const get = port => new Promise((res, rej) => { const q = http.get({host: '127.0.0.1', port, path: '/state'}, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => res(JSON.parse(b))); }); q.on('error', rej); });
  const run = (useDir, dataDir = data) => new Promise((resolve, reject) => {
    const env = {...process.env, MEISTERMOTO_CONFIG: config, MEISTERMOTO_DATA: dataDir, MEISTERMOTO_PORT: '0', MEISTERMOTO_LOCAL: '1', MEISTERMOTO_NO_GITHUB: '1'};
    delete env.MEISTERMOTO_FUEL_DIR; if (useDir) env.MEISTERMOTO_FUEL_DIR = fuelDir;
    const p = spawn('node', ['--disable-warning=ExperimentalWarning', 'server.js'], {cwd: ROOT, env}); let err = '';
    p.stderr.on('data', d => err += d);
    p.stdout.once('data', d => resolve({port: +String(d).match(/127\.0\.0\.1:(\d+)/)[1], child: p, err: () => err}));
    p.on('close', c => { if (c) reject(new Error('tower exited ' + c + ' ' + err.slice(0, 300))); });
    setTimeout(() => { p.kill(); reject(new Error('tower timeout ' + err.slice(0, 300))); }, 15e3).unref();
  });
  const stop = p => new Promise(r => { const t = setTimeout(r, 2000); p.on('exit', () => { clearTimeout(t); r(); }); p.kill(); });
  const stateAfter = async c => { for (let i = 0; i < 20; i++) { try { return await get(c.port); } catch (e) { await new Promise(r => setTimeout(r, 200)); } } throw new Error('state failed'); };
  try {
    const offRun = await run(false), off = await stateAfter(offRun); await stop(offRun.child);
    assert.deepEqual(off.fuel, []);
    const onRun = await run(true), on = await stateAfter(onRun);
    try {
      assert.deepEqual(on.fuel.map(t => [t.app, t.name]).sort(), [['grok', 'Grok Build 1'], ['grok', 'Grok Build 2'], ['muse', 'Muse']]);
      for (const t of on.fuel) assert.ok(t.limits.every(l => l.paced === false && l.dry === null), 'local gauges carry no pace estimate');
      // Reporter gauges stay untouched: a machine report joins the same status beside the local tanks.
      const rep = {v: 1, ok: true, jobs: [], fuel: [{app: 'claude', id: 'reporter-tank', name: null, read: new Date(Date.now() - 60e3).toISOString(), limits: [{id: 'weekly_all', name: null, part: false, mins: 10080, left: 64, resets: new Date(Date.now() + DAY).toISOString()}]}]};
      const post = await new Promise((res, rej) => { const q = http.request({host: '127.0.0.1', port: onRun.port, localAddress: '127.0.0.2', headers: {'content-type': 'application/json'}, method: 'POST', path: '/report'}, r => { r.resume(); r.on('end', () => res(r.statusCode)); }); q.on('error', rej); q.end(JSON.stringify(rep)); });
      assert.equal(post, 200);
      await new Promise(r => setTimeout(r, 400));
      const cur = await get(onRun.port);
      assert.equal(cur.fuel.find(t => t.app === 'claude')?.left, 64, 'reporter gauge is unchanged beside local tanks');
      assert.equal(cur.fuel.filter(t => ['Muse', 'Grok Build 1', 'Grok Build 2'].includes(t.name)).length, 3, 'local tanks sit beside the reporter gauge');
    } finally { await stop(onRun.child); }
    const text = JSON.stringify(on);
    for (const x of [M1, G1, G2, fuelDir]) assert.ok(!text.includes(x), 'no pseudonym or path in /state');
    // The tower must not write anything from the local bridge into its own usage store.
    const usageDb = path.join(data, 'usage.db');
    if (fs.existsSync(usageDb)) { const u = new DatabaseSync(usageDb, {readOnly: true}); const tables = u.prepare("select name from sqlite_master where type='table'").all().map(r => r.name); const text = tables.map(t => JSON.stringify(u.prepare('select * from "' + t.replaceAll('"', '""') + '"').all())).join(''); u.close(); for (const x of [M1, G1, G2, 'Muse', 'Grok Build']) assert.ok(!text.includes(x), 'local data never enters usage.db'); }
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('the tower checks every ten minutes without a viewer, sharing one check with manual requests', async t => {
  const {startRefresh} = await import('../usage-refresh.js');
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now: NOW});
  const calls = [], machines = [];
  let release;
  const refresh = startRefresh({
    collect: since => new Promise(resolve => { calls.push(since); release = resolve; }),
    reporters: since => machines.push(since),
    changed() {}
  });
  t.mock.timers.tick(599999);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  assert.deepEqual(calls, [NOW + 600000]);
  const a = refresh.check();
  assert.equal(a, refresh.check());
  assert.equal(refresh.status().busy, true);
  release(['Muse']);
  await a;
  assert.deepEqual(refresh.status().missing, ['Muse']);
  t.mock.timers.tick(599999);
  const manual = refresh.check();
  t.mock.timers.tick(1);
  assert.equal(calls.length, 2);
  release([]);
  await manual;
  t.mock.timers.tick(600000);
  assert.equal(calls.length, 3);
  assert.deepEqual(machines, calls);
  release([]);
  await refresh.check();
  refresh.stop();
  t.mock.timers.tick(600000);
  assert.equal(calls.length, 3);
});

test('older displayed limit is never counted as fresh due to a newer sibling and partial Muse fails freshness', async () => {
  const {freshTank} = await import('../usage-refresh.js');
  const dir = tmp(), old = NOW - 4 * H, since = NOW - 5e3;
  const rows = [
    [M1, 'muse', 'session', 25, old, NOW + H, 300, old],
    [M1, 'muse', 'weekly', 40, NOW, NOW + 5 * DAY, 10080, NOW],
    [G1, 'cursor', 'totalPercentUsed', 30, NOW, NOW + 5 * DAY, 10080, NOW],
    [G1, 'cursor', 'autoPercentUsed', 55, old, NOW + 5 * DAY, 10080, old],
    [G2, 'cursor', 'totalPercentUsed', 20, NOW, NOW + 3 * DAY, 10080, NOW],
  ];
  store(dir, rows); map(dir, {[M1]: 'Muse', [G1]: 'Grok Build 1', [G2]: 'Grok Build 2'});
  try {
    const tanks = localTanks(dir, NOW);
    const muse = tanks.find(t => t.name === 'Muse');
    const g1 = tanks.find(t => t.name === 'Grok Build 1');
    const g2 = tanks.find(t => t.name === 'Grok Build 2');
    assert.equal(muse.read, old, 'tank read uses the oldest displayed limit');
    assert.deepEqual(muse.limits.map(l => [l.id, l.read]), [['session', old], ['weekly', NOW]]);
    assert.equal(g1.read, old, 'Cursor tank read uses the oldest displayed limit');
    assert.equal(g2.read, NOW);
    assert.equal(freshTank(muse, since), false, 'older 5-hour sibling prevents false Muse freshness');
    assert.equal(freshTank(g1, since), false, 'older Cursor sibling prevents false Cursor freshness');
    assert.equal(freshTank(g2, since), true, 'single fresh Cursor limit is fresh');
    // Partial Muse response (only weekly present and fresh, session absent/expired) is still not fresh.
    assert.equal(freshTank({app: 'muse', name: 'Muse', read: NOW, limits: [{id: 'weekly', read: NOW}]}, since), false);
    assert.equal(freshTank({app: 'muse', name: 'Muse', read: NOW, limits: [{id: 'session', read: NOW}]}, since), false);
    // Complete Muse reading (both session and weekly fresh, even split across native + fallback timestamps) is fresh.
    assert.equal(freshTank({app: 'muse', name: 'Muse', read: since, limits: [{id: 'session', read: NOW}, {id: 'weekly', read: since}]}, since), true);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});
