// Private monthly plan prices, on made-up tanks and use only.
import {test} from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import {tmpdir} from 'node:os'; import {spawnSync} from 'node:child_process'; import {DatabaseSync} from 'node:sqlite';
import {seed} from './usage-seed.mjs';
const H = 36e5, NOW = Date.parse('2026-12-15T12:05:00Z');
const folder = t => { const dir = fs.mkdtempSync(tmpdir() + '/ctc-private-'); t.after(() => fs.rmSync(dir, {recursive: true, force: true})); return dir; };
const pinned = ['--import', `data:text/javascript,Date.now=()=>${NOW}`];
const runRaw = (dir, text) => { const file = dir + '/config.json'; fs.writeFileSync(file, text); return spawnSync(process.execPath, [...pinned, 'usage-summary.js'], {encoding: 'utf8', env: {...process.env, MEISTERMOTO_CONFIG: file, MEISTERMOTO_DATA: dir}}); };
const run = (dir, config) => {
  const r = runRaw(dir, JSON.stringify(config ?? {machines: {studio: {}}}));
  assert.equal(r.status, 0, r.stderr); assert.equal(r.stderr, ''); return JSON.parse(r.stdout);
};
const P2 = 'b'.repeat(20), P3 = 'c'.repeat(20), P4 = 'd'.repeat(20);

test('a private price fills a current missing price on its exact tank and version, and leaves history and known prices alone', t => {
  const dir = folder(t);
  // Three accounts. P2 and P3 are generic Pro plans that show by label. P4 has a known price
  seed(dir, NOW, [{app: 'codex', tank: P2, points: 24, plan: 'pro'}]);
  seed(dir, NOW, [{app: 'codex', tank: P3, points: 24, plan: 'pro'}], {machine: 'mac'});
  seed(dir, NOW, [{app: 'codex', tank: P4, points: 24, plan: 'plus'}], {machine: 'mini'});
  const db = new DatabaseSync(dir + '/usage.db');
  // P4's earlier rows on the same part become a real past plan code 'pro', which resolves to codex:pro@1
  db.prepare("update bar set plan='pro' where tank=? and read<?").run(P4, NOW - 9 * H);
  // P3 gets a second, model-only limit on the same plan code as its weekly limit
  db.exec(`insert into bar(tank,part,read,app,name,scoped,mins,left,resets,seen,plan) select tank,'codex:primary',read,app,'gpt-6.2-sol',1,10080,left,resets,seen,plan from bar where tank='${P3}'`);
  db.close();
  const machines = {studio: {}, mac: {}, mini: {}}, before = run(dir, {machines}).plans;
  // P4's known Plus price stays 20, and its past codex:pro@1 row has no price. P2 and P3 are missing a price
  const find = (plans, account, current, limit) => plans.filter(p => p.account === account && p.current === current && p.limit === limit);
  assert.deepEqual(find(before, 'Codex 3', false, 'week').map(p => [p.plan, p.planVersion, p.planUsdMonth]), [['Pro', 'codex:pro@1', null]]);
  assert.deepEqual(find(before, 'Codex 3', true, 'week').map(p => [p.plan, p.planVersion, p.planUsdMonth]), [['Plus', 'codex:plus@1', 20]]);
  assert.equal(find(before, 'Codex 1', true, 'week')[0].planUsdMonth, null); assert.equal(find(before, 'Codex 2', true, 'week')[0].planUsdMonth, null);
  // Keys by label, plan name or version alone are not tanks. Each tank has its own price
  const prices = {Codex: {'codex:pro@1': 99}, Pro: {'codex:pro@1': 99}, 'codex:pro@1': {'codex:pro@1': 99}, [P2]: {'codex:pro@1': 42.75}, [P3]: {'codex:pro@1': 17.5}, [P4]: {'codex:pro@1': 99.99, 'codex:plus@1': 42.75}};
  const priced = run(dir, {machines, planPrices: prices}), after = priced.plans;
  // P2's current weekly row gets its own price, P3's two current limits get the other. Labels and generic keys never matched
  assert.deepEqual(find(after, 'Codex 1', true, 'week').map(p => [p.plan, p.planVersion, p.planUsdMonth]), [['Pro', 'codex:pro@1', 42.75]]);
  assert.deepEqual(find(after, 'Codex 2', true, 'week').map(p => [p.plan, p.planVersion, p.planUsdMonth]), [['Pro', 'codex:pro@1', 17.5]]);
  assert.deepEqual(find(after, 'Codex 2', true, 'one model only, week').map(p => [p.plan, p.planVersion, p.planUsdMonth]), [['Pro', 'codex:pro@1', 17.5]]);
  // P4's past codex:pro@1 row is not current, so the explicit 99.99 override is ignored. Its known Plus price stays 20
  assert.deepEqual(find(after, 'Codex 3', false, 'week').map(p => [p.plan, p.planVersion, p.planUsdMonth]), [['Pro', 'codex:pro@1', null]]);
  assert.deepEqual(find(after, 'Codex 3', true, 'week').map(p => [p.plan, p.planVersion, p.planUsdMonth]), [['Plus', 'codex:plus@1', 20]]);
  // Every row except planUsdMonth is unchanged, and exactly the three current rows gained a price
  assert.equal(priced.version, 1); assert.equal(after.length, before.length);
  for (let i = 0; i < before.length; i++) { const {planUsdMonth, ...same} = after[i], {planUsdMonth: _, ...was} = before[i]; assert.deepEqual(same, was); }
  assert.equal(after.filter(p => p.current && p.plan === 'Pro' && p.planUsdMonth != null).length, 3);
});

test('missing, malformed and off-cent private settings are ignored without leaking details', t => {
  const dir = folder(t); seed(dir, NOW, [{app: 'codex', tank: P2, points: 24, plan: 'pro'}]);
  const pro = config => run(dir, config).plans.find(p => p.limit === 'week').planUsdMonth;
  const cases = {arr: [42.75], str: '42.75', bool: true, nul: null, number: 42.75, generic: {codex: {'codex:pro@1': 42.75}}, label: {'Codex 1': {'codex:pro@1': 42.75}}, name: {Pro: {'codex:pro@1': 42.75}}, proto: JSON.parse('{"__proto__":{"codex:pro@1":42.75}}'), ctor: JSON.parse('{"constructor":{"codex:pro@1":42.75}}')};
  for (const [k, v] of Object.entries(cases)) assert.equal(pro({machines: {studio: {}}, planPrices: {[P2]: v}}), null, k);
  for (const bad of [undefined, null, 7, '42.75', [], true, {[P2]: null}, {[P2]: 42.75}, {[P2]: {}}, {[P2]: {'codex:pro@1': '42.75'}}, {[P2]: {'codex:pro@1': 'SECRET_SETTING'}}, {[P2]: {'codex:pro@2': 42.75}}, {[P2]: {'codex:pro@1': 0}}, {[P2]: {'codex:pro@1': -42.75}}, {[P2]: {'codex:pro@1': 42.7501}}, {[P2]: {'codex:pro@1': 0.001}}, {[P2]: {'codex:pro@1': true}}, {[P2]: {'codex:pro@1': {}}}])
    assert.equal(pro(bad === undefined ? {machines: {studio: {}}} : {machines: {studio: {}}, planPrices: bad}), null, JSON.stringify(bad));
  const raw = value => { const r = runRaw(dir, `{"machines":{"studio":{}},"planPrices":{"${P2}":{"codex:pro@1":${value}}}}`); assert.equal(r.status, 0, r.stderr); assert.equal(r.stderr, ''); return JSON.parse(r.stdout).plans.find(p => p.limit === 'week').planUsdMonth; };
  // Numbers that do not round-trip through exact cents count as absent, silently
  for (const value of ['42.75000000001', '42.7500000001', '0.00000000001', '10000000000.001', '90071992547409.99', '-0']) assert.equal(raw(value), null, value);
  // Prices that round-trip through exact cents are kept as given
  for (const value of ['0.01', '0.1', '0.29', '1.15', '1', '42.75', '100', '99.99']) assert.equal(raw(value), JSON.parse(value), value);
  assert.equal(JSON.stringify(run(dir, {machines: {studio: {}}, planPrices: {[P2]: {'codex:pro@1': 'SECRET_SETTING'}}})).includes('SECRET_SETTING'), false);
  // Broken JSON anywhere in the settings stops the whole run without showing paths or values
  for (const value of ['NaN', 'Infinity', '-Infinity']) {
    const r = runRaw(dir, `{"machines":{"studio":{}},"planPrices":{"${P2}":{"codex:pro@1":${value}}}}`);
    assert.equal(r.status, 1, value); assert.doesNotMatch(r.stderr, /config\.json|ctc-private|SECRET/); assert.match(r.stderr, /Can’t read the tower’s settings/);
  }
});

test('no generic or inherited matching, and an unknown code gets no private price', t => {
  const dir = folder(t); seed(dir, NOW, [{app: 'codex', tank: P2, points: 24, plan: 'pro'}]);
  const pro = config => run(dir, config).plans.find(p => p.limit === 'week').planUsdMonth;
  assert.equal(pro({machines: {studio: {}}, planPrices: {codex: {'codex:pro@1': 42.75}}}), null);
  assert.equal(pro({machines: {studio: {}}, planPrices: {'Codex 1': {'codex:pro@1': 42.75}}}), null);
  assert.equal(pro({machines: {studio: {}}, planPrices: {[P2]: {'codex:pro@1': 42.75}}}), 42.75);
  const unknown = folder(t); seed(unknown, NOW, [{app: 'codex', tank: P2, points: 24, plan: 'something-else'}]);
  assert.equal(run(unknown, {machines: {studio: {}}, planPrices: {[P2]: {'codex:pro@1': 42.75}}}).plans.find(p => p.limit === 'week').planUsdMonth, null);
  const known = folder(t); seed(known, NOW, [{app: 'codex', tank: P2, points: 24, plan: 'plus'}]);
  assert.equal(run(known, {machines: {studio: {}}, planPrices: {[P2]: {'codex:plus@1': 42.75}}}).plans[0].planUsdMonth, 20);
});

test('a JSON consumer still reads version 1, and a valid price keeps every other field the same', t => {
  const dir = folder(t); seed(dir, NOW, [{app: 'codex', tank: P2, points: 24, plan: 'pro'}, {app: 'codex', tank: P3, points: 24, plan: 'plus'}]);
  const data = dir + '/usage.db', db = new DatabaseSync(data), before = fs.readFileSync(data); db.close();
  const a = run(dir), b = run(dir, {machines: {studio: {}}, planPrices: {[P2]: {'codex:pro@1': 42.75}}});
  const consumer = raw => ({version: raw.version, told: raw.plans.filter(p => p.current).map(p => ({account: p.account, plan: p.plan, version: p.planVersion, usd: p.planUsdMonth}))});
  assert.deepEqual(Object.keys(b), Object.keys(a)); assert.deepEqual(Object.keys(b.plans[0]), Object.keys(a.plans[0]));
  assert.deepEqual(consumer(b), {version: 1, told: [{account: 'Codex 1', plan: 'Pro', version: 'codex:pro@1', usd: 42.75}, {account: 'Codex 2', plan: 'Plus', version: 'codex:plus@1', usd: 20}]});
  assert.deepEqual(consumer(a), {version: 1, told: [{account: 'Codex 1', plan: 'Pro', version: 'codex:pro@1', usd: null}, {account: 'Codex 2', plan: 'Plus', version: 'codex:plus@1', usd: 20}]});
  assert.equal(typeof b.plans[0].planUsdMonth, 'number'); assert.deepEqual(b.plans[1], a.plans[1]);
  const {planUsdMonth, ...same} = b.plans[0], {planUsdMonth: _, ...was} = a.plans[0]; assert.deepEqual(same, was);
  assert.ok(fs.readFileSync(data).equals(before), 'the usage record is unchanged');
});
