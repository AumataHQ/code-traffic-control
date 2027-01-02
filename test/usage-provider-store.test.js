// Synthetic provider records only. Every database is a private temporary file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {usageStore, readUsage} from '../usage-store.js';

const now = 20000 * 864e5, step = 6e5, tank = 'a'.repeat(20), other = 'b'.repeat(20), third = 'c'.repeat(20);
const key = i => i.toString(16).padStart(32, '0');
const row = (i, more = {}) => ({k: key(i), at: now, app: 'grok', tank, model: 'trial-model', effort: null,
  speed: null, input: 7, cached: 6, write5: 5, write1: 4, output: 30, source: 'log', ...more});
const bar = (more = {}) => ({app: 'muse', tank, part: 'muse:session', name: 'Session', scoped: false,
  mins: 300, left: 75.125, resets: now + 300 * 60e3, read: now, seen: now, ...more});
const batch = (rows = [], bars = [], more = {}) => ({v: 1, batch: 'trial-provider', sent: now, rows, bars, ...more});
function setup(t) {
  const dir = fs.mkdtempSync(tmpdir() + '/ctc-provider-'), store = usageStore(dir), read = readUsage(dir);
  const db = new DatabaseSync(dir + '/usage.db', {readOnly: true});
  const close = () => { store.close(); read.close(); db.close(); };
  t.after(() => { try { close(); } catch {} fs.rmSync(dir, {recursive: true, force: true}); });
  return {dir, store, read, db, close};
}
const details = db => db.prepare('select * from request_detail order by k').all().map(r => ({...r}));
const requests = db => db.prepare('select rowid,k,app,tank,output from request order by k').all().map(r => ({...r}));

test('all four new apps accept rows and bounded reasoning; grok and antigravity also reject over-output reasoning', t => {
  const {store, db} = setup(t);
  const apps = [['muse', false], ['cursor', false], ['grok', true], ['antigravity', true]];
  const rows = apps.flatMap(([app], i) => [row(i + 1, {app, reasoning: 9}),
    ...(app === 'grok' || app === 'antigravity' ? [row(i + 5, {app, reasoning: 9, output: 8})] : [])]);
  const before = {v: 1, batch: 'trial-provider', sent: now, rows, bars: [bar({app: 'muse', name: 'PRIVATE account'}), bar({app: 'cursor', part: 'cursor:autoPercentUsed', name: 'Total', scoped: true})]};
  const r = store.save('a', before, now);
  assert.equal(r.ok, true);
  assert.equal(r.bad, 4); // over-output reasoning for grok and antigravity, plus invalid bars
  assert.deepEqual(db.prepare('select app,n from total order by app').all().map(x => [x.app, x.n]),
    apps.map(([app]) => [app, 1]).sort());
  assert.equal(db.prepare('select count(*) n from bar').get().n, 0, 'invalid bars are not stored');
  assert.equal(db.prepare('select count(*) n from request').get().n, 4);
  assert.equal(db.prepare('select sum(output) o from total').get().o, 120);
  assert.equal(details(db).length, 4);
  assert.ok(details(db).every(d => d.reasoning === 9));
  // Unassigned requests work for each new app with explicit unsure and the app's own tank.
  store.save('a', batch(apps.map(([app], i) => row(i + 30, {app, tank: 'unassigned:' + app, unsure: true}))), now);
  assert.deepEqual(db.prepare('select app,tank,unsure from total where unsure=1 order by app').all().map(r => [r.app, r.tank, r.unsure]),
    apps.map(([app]) => [app, 'unassigned:' + app, 1]).sort());
});

test('new provider rows require explicit whole cached and bounded output for all four apps', t => {
  const {store, db} = setup(t);
  const apps = ['muse', 'cursor', 'grok', 'antigravity'];
  const bad = [];
  for (const app of apps) {
    const {cached: _, ...noCached} = row(10, {app});
    bad.push(noCached, row(11, {app, cached: -1}), row(12, {app, cached: 1.5}), row(13, {app, cached: '0'}),
      row(14, {app, output: -1}), row(15, {app, output: 1e9 + 1}), row(16, {app, input: 1e9 + 1}),
      row(17, {app, write5: 1e9 + 1}), row(18, {app, write1: 1e9 + 1}));
  }
  assert.equal(store.save('a', batch(bad), now).bad, bad.length);
  assert.equal(db.prepare('select count(*) n from request').get().n, 0);
  const good = apps.map((app, i) => row(30 + i, {app, cached: 0, output: 1e9, reasoning: 0}));
  assert.equal(store.save('a', batch(good), now).ok, true);
  assert.equal(db.prepare('select count(*) n from request').get().n, 4);
  for (const r of good) assert.equal(details(db).find(d => d.k === r.k).reasoning, 0);
});

test('reasoning is a bounded whole number, durable per request, and not allowed on old apps', t => {
  const {store, db} = setup(t);
  const bad = [row(1, {reasoning: -1}), row(2, {reasoning: 1.5}), row(3, {reasoning: '1'}), row(4, {reasoning: true}),
    row(5, {reasoning: null}), row(6, {reasoning: 31}), row(7, {reasoning: 1e9 + 1}), row(8, {reasoning: 3e9}),
    row(9, {reasoning: undefined}), row(10, {reasoning: 0, costUsdTicks: 1}),
    row(11, {app: 'claude', reasoning: 1}), row(12, {app: 'codex', reasoning: 1})];
  const result = store.save('a', batch(bad), now);
  assert.equal(result.bad, bad.length);
  assert.equal(db.prepare('select count(*) n from request').get().n, 0);
  assert.equal(db.prepare('select count(*) n from request_detail').get().n, 0);
  // Undefined is an own invalid property when sent as JSON; numeric zero is valid.
  const good = batch([row(20, {reasoning: 0}), row(21, {reasoning: 30}), row(22, {reasoning: 30, output: 30}),
    row(23, {app: 'antigravity', reasoning: 0}), row(24, {app: 'muse', reasoning: 30}), row(25, {app: 'cursor', reasoning: 12}),
    row(26, {tank: 'unassigned:grok', unsure: true, app: 'grok', reasoning: 0})]);
  assert.equal(store.save('a', good, now).ok, true);
  assert.equal(db.prepare('select count(*) n from request').get().n, 7);
  assert.deepEqual(details(db).map(d => d.reasoning), [0, 30, 30, 0, 30, 12, 0]);
});

test('retry, longer correction, reattribution, reasoning removal and pruning never leave stale detail', t => {
  const {store, read, db, dir} = setup(t);
  const save = (rows, sent = now) => assert.equal(store.save('a', batch(rows, [], {sent}), sent).ok, true);
  save([row(1, {reasoning: 12})]);
  save([row(1, {reasoning: 12})]); // exact retry: not added twice
  assert.deepEqual(requests(db), [{rowid: 1, k: key(1), app: 'grok', tank, output: 30}]);
  assert.deepEqual({...read.sums(tank, now, now + step)[0]}, {app: 'grok', tank, machine: 'a', model: 'trial-model',
    effort: '', speed: '', band: 0, unsure: 0, n: 1, input: 7, cached: 6, write5: 5, write1: 4, output: 30});
  save([row(1, {reasoning: 20, output: 50, input: 10, at: now + step + 4})], now + step + 5);
  assert.deepEqual(details(db), [{k: key(1), reasoning: 20}]);
  assert.deepEqual(requests(db), [{rowid: 2, k: key(1), app: 'grok', tank, output: 50}]);
  assert.deepEqual({...read.sums(tank, now + step, now + 2 * step)[0]}, {app: 'grok', tank, machine: 'a', model: 'trial-model',
    effort: '', speed: '', band: 0, unsure: 0, n: 1, input: 10, cached: 6, write5: 5, write1: 4, output: 50});
  assert.deepEqual(read.sums(tank, now, now + step), []);
  assert.equal(db.prepare('select sum(output) o from total').get().o, 50);
  // A shorter older copy is ignored, including its reasoning and account.
  save([row(1, {reasoning: 7, output: 10, tank: other})], now + step + 6);
  assert.deepEqual(details(db), [{k: key(1), reasoning: 20}]);
  // A longer copy with no optional reasoning clears it; another account replaces both row and detail.
  const {reasoning: _, ...withoutReasoning} = row(1);
  save([{...withoutReasoning, output: 60, tank: other}], now + 2 * step);
  assert.deepEqual(details(db), []);
  assert.deepEqual(requests(db), [{rowid: 3, k: key(1), app: 'grok', tank: other, output: 60}]);
  // A known account with the same output is a retry and does not rewrite.
  save([row(1, {reasoning: 99, output: 60, tank: third})], now + 2 * step + 1);
  assert.deepEqual(details(db), []);
  assert.deepEqual({...db.prepare('select tank,output from request where k=?').get(key(1))}, {tank: other, output: 60});
  // A fresh unknown-account row can attach to an account at the same output,
  // and omitting reasoning in that correction preserves the stored detail.
  save([row(2, {reasoning: 15, output: 70, tank: 'unassigned:grok', unsure: true})], now + 2 * step + 2);
  save([row(2, {output: 70, tank: third})], now + 2 * step + 3);
  assert.deepEqual(details(db), [{k: key(2), reasoning: 15}]);
  assert.deepEqual({...db.prepare('select tank,output,rowid from request where k=?').get(key(2))}, {tank: third, output: 70, rowid: 5});
  assert.equal(db.prepare('select sum(output) o from total').get().o, 130);
  // A longer correction without reasoning clears it.
  const {reasoning: _reason, ...plain} = row(2);
  save([{...plain, output: 80, tank: third}], now + 2 * step + 4);
  assert.deepEqual(details(db), []);
  assert.equal(db.prepare('select tank,output from request where k=?').get(key(2)).output, 80);
  // A shorter correction with an account change is a no-op (does not run reattribution).
  save([row(2, {reasoning: 3, output: 5, tank: other})], now + 2 * step + 5);
  assert.deepEqual({...db.prepare('select tank,output from request where k=?').get(key(2))}, {tank: third, output: 80});
  assert.deepEqual(details(db), []);
  // Deleting request cascades, leaving no orphan; the old positional contract is untouched.
  const rw = new DatabaseSync(dir + '/usage.db');
  rw.exec('delete from request where k=' + "'" + key(1) + "'");
  rw.close();
  assert.deepEqual(details(db), []);
  assert.equal(db.prepare("pragma user_version").get().user_version, 0);
});

test('a legacy database upgrades in place without changing its schema version or old rows', t => {
  const dir = fs.mkdtempSync(tmpdir() + '/ctc-provider-legacy-');
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = dir + '/usage.db', db = new DatabaseSync(file);
  db.exec(`pragma user_version=0;
    create table origin(id integer primary key, token text not null);
    create table fuel_copy(id integer primary key, through integer not null);
    create table request(k text primary key, at integer, app text, tank text, machine text, model text, effort text, speed text,
      input integer, cached integer, write5 integer, write1 integer, output integer, source text, unsure integer not null check(unsure in (0,1)));
    create table total(slot integer, app text, tank text, machine text, model text, effort text, speed text, band integer,
      unsure integer check(unsure in (0,1)), n integer, input integer, cached integer, write5 integer, write1 integer, output integer,
      primary key(slot,app,tank,machine,model,effort,speed,band,unsure)) without rowid, strict;
    create table bar(tank text, part text, read integer, app text, name text, scoped integer, mins integer,
      left real, resets integer, seen integer, plan text, primary key(tank,part,read)) without rowid;
    create table bar_hour(tank text, part text, hour integer, firstLeft real, firstReset integer, firstPlan text,
      lastLeft real, lastReset integer, plan text, inside blob, primary key(tank,part,hour)) without rowid;
    create table snap(tank text, part text, slot integer, left real, resets integer, read integer, seen integer,
      primary key(tank,part,slot)) without rowid;
    create table sender(machine text primary key, heard integer, caught integer) without rowid;
    create table heard(machine text, slot integer, primary key(machine,slot)) without rowid;
    insert into origin values(1,'trial'); insert into fuel_copy values(1,0);`);
  db.prepare('insert into request values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(key(1), now, 'claude', tank, 'old', 'm', null, null, 1, 2, 3, 4, 5, 'log', 0);
  db.close();
  const store = usageStore(dir), read = readUsage(dir), check = new DatabaseSync(file, {readOnly: true});
  t.after(() => { check.close(); read.close(); store.close(); });
  assert.equal(check.prepare('pragma user_version').get().user_version, 0);
  assert.deepEqual(check.prepare('pragma table_info(request)').all().map(c => c.name),
    ['k', 'at', 'app', 'tank', 'machine', 'model', 'effort', 'speed', 'input', 'cached', 'write5', 'write1', 'output', 'source', 'unsure']);
  assert.equal(check.prepare('select count(*) n from request').get().n, 1);
  assert.deepEqual(check.prepare('select * from request_detail').all(), []);
  assert.equal(store.save('a', batch([row(2, {reasoning: 8}), row(1)]), now).ok, true);
  assert.deepEqual(details(check), [{k: key(2), reasoning: 8}]);
  assert.equal(check.prepare('select count(*) n from request').get().n, 2);
});

test('Muse and Cursor bars require matching apps, labels and scopes and keep fractional readings', t => {
  const {store, db, read, dir} = setup(t);
  const bars = [
    bar(), bar({part: 'muse:weekly', name: 'Weekly', mins: 10080, left: 0.125}),
    bar({app: 'cursor', part: 'cursor:autoPercentUsed', name: 'Cursor Models', scoped: true}),
    bar({app: 'cursor', part: 'cursor:apiPercentUsed', name: 'Other Models', scoped: true}),
    bar({app: 'cursor', part: 'cursor:totalPercentUsed', name: 'Overall', left: 99.5}),
  ];
  assert.equal(store.save('a', batch([], bars), now).ok, true);
  const rows = db.prepare('select app,part,name,scoped,mins,read,seen,left from bar order by part,name,read').all().map(r => ({...r}));
  assert.deepEqual(rows.map(r => [r.app, r.part, r.name, r.scoped, r.mins, r.read, r.seen]),
    [['cursor', 'cursor:apiPercentUsed', 'Other Models', 1, 300, now, now], ['cursor', 'cursor:autoPercentUsed', 'Cursor Models', 1, 300, now, now],
     ['cursor', 'cursor:totalPercentUsed', 'Overall', 0, 300, now, now], ['muse', 'muse:session', 'Session', 0, 300, now, now],
     ['muse', 'muse:weekly', 'Weekly', 0, 10080, now, now]]);
  // Each accepted new bar is a separate part; aggregate stays separate and old apps keep their rules.
  assert.ok(read.bars(tank, 'muse:session', now, now + 1).every(b => b.left >= 0 && b.left <= 100));
  assert.equal(read.bars(tank, 'weekly_all', 0, now + 1).length, 0);
  const bad = [
    bar({scoped: true}), bar({scoped: false, name: 'PRIVATE account'}), bar({name: 'Session' + ' ', scoped: false}),
    bar({part: 'muse:session', name: null}), bar({part: 'muse:weekly', name: 'Session'}),
    bar({app: 'cursor', part: 'cursor:autoPercentUsed', name: 'Total'}), bar({app: 'cursor', part: 'cursor:apiPercentUsed', name: 'Auto', scoped: true}),
    bar({app: 'cursor', part: 'cursor:totalPercentUsed', name: 'Overall', scoped: true}),
    bar({app: 'cursor', part: 'cursor:autoPercentUsed', name: 'Cursor Models', scoped: true, left: -0.001}),
    bar({app: 'cursor', part: 'cursor:apiPercentUsed', name: 'Other Models', scoped: true, left: '50'}),
    bar({app: 'muse', part: 'muse:weekly', name: 'Weekly', scoped: false, left: Infinity}),
    bar({part: 'message'}), bar({part: 'muse:sessionx'}), bar({part: 'muse:other'}), bar({app: 'cursor', part: 'cursor:week'}),
    bar({app: 'cursor', part: 'cursor:autoPercentUsed', name: 'Session'}), bar({app: 'muse', part: 'cursor:totalPercentUsed', name: 'Overall'}),
    bar({app: 'cursor', part: 'muse:weekly', name: 'Weekly', mins: 10080}),
    bar({app: 'claude', part: 'bad&part'}), bar({part: 'muse:weekly', mins: 0, name: 'Weekly'}), bar({part: 'muse:weekly', mins: -1}),
    bar({mins: 10080.5, name: 'Weekly'}), bar({left: 100.1, name: 'Weekly'}), bar({left: NaN, name: 'Weekly'}), bar({read: '0', name: 'Weekly'}), bar({seen: -1, name: 'Weekly'}), bar({resets: false, name: 'Weekly'}),
    bar({unsure: true}), bar({unsure: 0}), {app: 'grok', part: 'session', name: 'Session', scoped: false, tank, mins: 300, left: 10, read: now, seen: null, resets: null},
    bar({costUsdTicks: 1}),
  ];
  const res = store.save('a', batch([], bad), now);
  assert.equal(res.bad, bad.length);
  assert.equal(db.prepare('select count(*) n from bar').get().n, 5); // accepted bars unchanged
  // A correctly labelled/scoped new pool cannot be smuggled under an older provider.
  const smuggled = [];
  for (const app of ['claude', 'codex', 'antigravity'])
    for (const [part, [name, scoped]] of Object.entries({
      'muse:session': ['Session', false], 'muse:weekly': ['Weekly', false],
      'cursor:autoPercentUsed': ['Cursor Models', true], 'cursor:apiPercentUsed': ['Other Models', true],
      'cursor:totalPercentUsed': ['Overall', false]
    })) smuggled.push(bar({app, part, name, scoped, mins: part.includes('weekly') ? 10080 : 300}));
  const smug = store.save('a', batch([], smuggled), now);
  assert.equal(smug.bad, smuggled.length);
  // Existing real legacy parts still store unchanged under older providers.
  const legacy = [bar({app: 'claude', part: 'weekly_all', name: null, scoped: false, mins: 10080, read: now + 1}),
    bar({app: 'codex', part: 'codex:secondary', name: null, scoped: false, read: now + 2}),
    bar({app: 'antigravity', part: 'weekly_all', name: 'Trial', scoped: false, read: now + 3})];
  const ls = store.save('a', batch([], legacy), now);
  assert.equal(ls.bad, undefined);
  const rw = new DatabaseSync(dir + '/usage.db', {readOnly: true});
  assert.deepEqual(rw.prepare('select app,part from bar where part in (?,?,?) order by app').all('weekly_all', 'weekly_all', 'codex:secondary').map(r => [r.app, r.part]),
    [['antigravity', 'weekly_all'], ['claude', 'weekly_all'], ['codex', 'codex:secondary']]);
  rw.close();
});

test('matching an unassigned longer row keeps original reasoning regardless of shorter copy value', t => {
  const {store, db, read} = setup(t);
  const runs = [
    {i: 1, reason: 20, copyReason: undefined, want: 20},
    {i: 2, reason: 20, copyReason: 3, want: 20},
    {i: 3, reason: undefined, copyReason: 3, want: null},
  ];
  for (const {i, reason, copyReason, want} of runs) {
    const orig = row(i, {tank: 'unassigned:grok', unsure: true, output: 50, ...(reason === undefined ? {} : {reasoning: reason})});
    assert.equal(store.save('a', batch([orig]), now).ok, true);
    const copy = {k: orig.k, at: now + 1, app: 'grok', tank: third, model: orig.model, effort: orig.effort, speed: orig.speed,
      input: 7, cached: 6, write5: 5, write1: 4, output: 10, source: 'log', ...(copyReason === undefined ? {} : {reasoning: copyReason})};
    assert.equal(store.save('b', batch([copy], [], {sent: now + 1}), now + 1).ok, true);
    const final = {...db.prepare('select k,app,tank,machine,output,unsure from request where k=?').get(orig.k)};
    assert.deepEqual(final, {k: orig.k, app: 'grok', tank: third, machine: 'a', output: 50, unsure: 0});
    const det = details(db).find(d => d.k === orig.k);
    assert.equal(det?.reasoning ?? null, want);
    const sums = read.sums(third, now, now + step).filter(r => r.app === 'grok');
    assert.equal(sums.reduce((n, r) => n + r.n, 0), i);
    assert.equal(db.prepare('select count(*) n from request_detail').get().n, [1, 2, 2][i - 1]);
    assert.equal(sums.reduce((n, r) => n + r.output, 0), 50 * i);
    assert.ok(sums.every(r => r.tank === third));
  }
});

test('a valid future new-provider row holds back the batch while the clock is wrong', t => {
  const {store, db} = setup(t);
  const future = row(100, {at: now + 300001, reasoning: 1, output: 2});
  assert.deepEqual(store.save('a', batch([row(99, {reasoning: 1}), future], [bar()], {caught: now}), now), {ok: false, reason: 'clock'});
  for (const table of ['request', 'request_detail', 'total', 'snap', 'bar', 'sender'])
    assert.equal(db.prepare('select count(*) n from ' + table).get().n, 0, table);
  const late = {...batch([], []), sent: now - 300001};
  assert.deepEqual(store.save('a', late, now), {ok: false, reason: 'clock'});
});

test('provider rows reject wire ticks and every batch still obeys v1, list and shape limits', t => {
  const {store, db} = setup(t);
  for (const p of [{v: 2}, {v: '1'}, {rows: null}, {bars: {}}, {rows: Array(1001)}, {bars: Array(1001)}, {sent: 'now'}])
    assert.equal(store.save('a', {...batch([row(1)], [bar()]), ...p}, now), null, JSON.stringify(p));
  const withTicks = [...['claude', 'codex', 'muse', 'cursor', 'grok', 'antigravity'].map((app, i) => row(i + 1, {app, costUsdTicks: 0})),
    ...['claude', 'codex', 'muse', 'cursor', 'antigravity'].map(app =>
      app === 'muse' ? bar({part: 'muse:session', costUsdTicks: 0}) : app === 'cursor' ? bar({app, part: 'cursor:autoPercentUsed', name: 'Auto', costUsdTicks: 0}) : bar({app, costUsdTicks: 0}))];
  const res = store.save('a', batch(withTicks), now);
  assert.equal(res.bad, withTicks.length);
  // The bad batch still records contact, but stores no rows or bars.
  assert.equal(db.prepare('select count(*) n from request').get().n, 0);
  assert.equal(db.prepare('select count(*) n from bar').get().n, 0);
  assert.equal(db.prepare('select count(*) n from sender').get().n, 1);
});
