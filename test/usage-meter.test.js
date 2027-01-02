// The meter from usage.db to the words on the page, on made-up use.
import {test} from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import {tmpdir} from 'node:os'; import {spawn, spawnSync} from 'node:child_process'; import {DatabaseSync} from 'node:sqlite'; import {pathToFileURL} from 'node:url';
import {measure, answers, words, rough, main, startMeter} from '../usage-meter.js'; import {seed, exact, unsure, messy, A, B, C} from './usage-seed.mjs'; import {value} from '../usage-value.js'; import {RATES, CHARGES, PLANS, OFFERS, OFFPLAN, RESETS} from '../usage-rates.js';
const H = 36e5, DAY = 24 * H, NOW = Date.parse('2026-12-15T12:05:00Z'), HOLIDAY = Date.parse('2026-12-28T12:05:00Z');
const folder = t => { const dir = fs.mkdtempSync(tmpdir() + '/ctc-meter-'); t.after(() => fs.rmSync(dir, {recursive: true, force: true})); return dir; };
const look = (dir, o = {}) => measure({dir, machines: ['studio'], now: NOW, ...o}), say = (dir, o, tank = A) => answers(look(dir, o))[tank], near = (a, b, by = .02) => assert.ok(Math.abs(a - b) <= by * b, `${a} is not about ${b}`);

test('$624 over 24 points is a $2,600 week, in one plain line', t => {
  const dir = folder(t); seed(dir, NOW, [{points: 24}]);
  assert.deepEqual(say(dir), {state: 'ready', text: 'A full week is worth about $2,600 of API use. Measured over 24 points.', notes: [], usd: {mid: 2600}, points: 24, complete: true});
});
test('requests are used while they’re on file and totals before that, never both', t => {
  const dir = folder(t), old = NOW; seed(dir, old, [{points: 24}]);
  const mid = now => { const r = look(dir, {now, days: 120}).accounts[0].limits[0]; near(r.normal.mid, 2600); near(r.mix.reduce((n, m) => n + m.usd, 0), 624); };
  mid(old); const db = new DatabaseSync(dir + '/usage.db');
  // the edge between the two falls in the middle of the stretch
  mid(old + 90 * DAY - 10 * H);
  db.exec('delete from request'); mid(old + 95 * DAY); db.close();
});
test('below 10 points it’s still measuring, and an account without logged use gets no line', t => {
  const dir = folder(t); seed(dir, NOW, [{points: 6}, {app: 'codex', tank: B, points: 20, each: 0}]);
  const db = new DatabaseSync(dir + '/usage.db'); for (const t of ['request', 'total']) db.prepare(`delete from ${t} where tank=?`).run(B); db.close();
  const all = answers(look(dir)); assert.deepEqual(Object.keys(all), [A]); assert.deepEqual([all[A].state, all[A].text, all[A].notes, all[A].usd], ['measuring', 'Still measuring what a full week is worth. It needs 4 more points of use.', [], undefined]);
});
test('during an offer the line is for a normal week, and says until when usage counts half', t => {
  const dir = folder(t); seed(dir, HOLIDAY, [{points: 24, each: 52}]); const w = say(dir, {now: HOLIDAY});
  assert.equal(w.text, 'A full week is worth about $2,600 of API use. Measured over 24 points.'); assert.deepEqual(w.notes, ['Usage counts half until January 3. This is for a normal week.']);
  assert.deepEqual(say(dir, {now: HOLIDAY + 8 * DAY}).notes.filter(n => /half/.test(n)), [], 'not once it’s over');
});
test('a machine in the settings that never caught up makes the figure a least amount', t => {
  const dir = folder(t); seed(dir, NOW, [{points: 24}]);
  let w = say(dir, {machines: ['studio', 'mac']}); assert.equal(w.text, 'A full week is worth at least $2,500 of API use. Measured over 24 points.'); assert.deepEqual([w.notes, w.complete], [['One machine hasn’t sent any usage yet, so this may be low.'], false]);
  w = say(dir, {machines: ['studio', 'mac', 'mini']}); assert.match(w.notes[0], /^2 machines haven’t sent any usage yet/);
  // alive and sending, but it never said it had read everything
  seed(dir, NOW, [{points: 0, each: 0, hours: 1, left: 66, end: NOW}], {machine: 'mac', caught: null}); w = say(dir, {machines: ['studio', 'mac']}); assert.deepEqual([w.state, w.complete], ['measuring', false]); assert.match(w.notes.join(' '), /hasn’t sent all its usage yet\. Left out: times when a machine hadn’t sent its logs\./);
});
test('a machine that fell behind is said, holds the figure back for 12 hours, and then leaves a hole', t => {
  const dir = folder(t); seed(dir, NOW, [{points: 24}]); seed(dir, NOW, [{app: 'codex', tank: B, points: 20}], {machine: 'mac', caught: NOW - 3 * H});
  const two = {machines: ['studio', 'mac']}, w = say(dir, two); assert.deepEqual([w.notes, w.complete], [['One machine hasn’t sent its latest usage.'], false]); assert.ok(look(dir, two).until <= NOW - 3 * H);
  seed(dir, NOW + 20 * H, [{points: 20, left: 60}]); assert.match(say(dir, {...two, now: NOW + 20 * H}).notes.join(' '), /Left out: times when a machine hadn’t sent its logs/);
  // the newest use counts right up to the moment its sender had read everything, also in the middle of ten minutes
  const d = folder(t); seed(d, NOW, [{points: 24, end: NOW}], {caught: NOW}); const l = look(d).accounts[0].limits[0]; assert.deepEqual([l.to, Math.round(l.points), l.out], [NOW, 24, []]);
  // a time ahead of the clock says nothing about what was sent
  const e = new DatabaseSync(d + '/usage.db'); e.prepare('update sender set caught=?').run(NOW + DAY); e.prepare("insert into heard values('studio',?)").run(NOW + DAY - (NOW + DAY) % 6e5); e.close(); const wrong = look(d); assert.ok(wrong.until <= NOW && wrong.accounts[0].limits[0].to <= NOW); assert.equal(wrong.accounts[0].limits[0].state, 'ready');
  // once it's out of the settings nobody waits for it
  assert.deepEqual(say(dir, {now: NOW + 20 * H}).notes, []);
});
test('what’s left out is said in one sentence', t => {
  const dir = folder(t); seed(dir, NOW, [{points: 24, extra: [{row: {speed: 'fast'}, usd: 50}]}, {app: 'codex', tank: B, points: 24, model: 'secret-model'}]);
  const all = answers(look(dir)); assert.deepEqual(all[A].notes, ['Left out: fast mode, which the plan doesn’t pay for.']); assert.equal(all[A].complete, true, 'it isn’t use of the plan'); assert.equal(all[A].usd.mid, 2600);
  assert.deepEqual([all[B].state, all[B].notes], ['measuring', ['Left out: use without a known price.']]);
});
test('use without an account is a warning on that app’s plans above 2%, and never a plan', t => {
  const dir = folder(t); seed(dir, NOW, [{points: 24}, {app: 'codex', tank: B, points: 24}]);
  unsure(dir, NOW - 5 * H, {output: 3e5}); let r = look(dir), l = main(r.accounts.find(a => a.tank === A).limits); near(l.unassigned.share, 6 / 630, .03); assert.deepEqual(words(l).notes, []);
  unsure(dir, NOW - 6 * H, {output: 3e6}); unsure(dir, NOW - 7 * H, {tank: A, output: 5e6}); r = look(dir); const all = answers(r); assert.deepEqual(Object.keys(all).sort(), [A, B]);
  assert.match(all[A].text, /worth at least \$[\d,]+ of/); assert.deepEqual(all[A].notes, ['Some use couldn’t be matched to an account, so this may be low.', 'For some use, the account is a best guess.']); assert.deepEqual([all[A].complete, all[B].notes, all[B].complete], [false, [], true]);
  near(main(r.accounts.find(a => a.tank === A).limits).unsure.share, 100 / 790, .03);
});
test('a fuel report’s bars get the plan and window the record knows', t => {
  const dir = folder(t); seed(dir, NOW, [{points: 24}]); const db = new DatabaseSync(dir + '/usage.db');
  db.exec('update bar set plan=null where read>(select min(read) from bar); update bar set app=null,name=null,scoped=null,mins=null where read<(select max(read) from bar)'); db.close();
  const l = look(dir).accounts[0].limits; assert.deepEqual([l.length, l[0].plan.name, Math.round(l[0].points)], [1, 'Ultra', 24]);
});
test('a range that goes more than 5% either way is shown as a range', () => {
  const r = (mid, low, high) => rough({mid, low, high}); assert.deepEqual([r(2587, 2460, 2700), r(2587, 2580, 2590), r(12345, 12300, 12400), r(.2, .19, .21), r(.2, .1, .3), r(1.2, .9, 12)], [{mid: 2600}, {mid: 2600}, {mid: 12000}, {mid: .2}, {low: .1, high: .3}, {low: 0, high: 12}]);
  assert.deepEqual([r(2600, 2310, 2890), r(2600, 2590, 2890), r(2600, 2310, 2610), r(1000, 984, 1101), r(7.4, 6.9, 8.1), r(5, 0, 9)], [{low: 2300, high: 2900}, {low: 2500, high: 2900}, {low: 2300, high: 2700}, {low: 980, high: 1200}, {low: 6, high: 9}, {low: 0, high: 9}]);
  const l = {mins: 10080, app: 'claude', state: 'ready', normal: {mid: 2500, low: 2310, high: 2890}, points: 31.6, out: [], offplan: null, doubt: null, mix: [{usd: 800}], missing: 0, behind: 0, unassigned: {share: 0}, unsure: {share: 0}, offer: null}, text = o => words({...l, ...o}).text;
  assert.equal(text(), 'A full week is worth $2,300 to $2,900 of API use. Measured over 32 points.'); assert.match(text({missing: 1}), /worth at least \$2,300 of/); assert.match(text({mins: 300}), /^A full 5 hours is/);
  assert.match(text({missing: 1, normal: {mid: 5, low: 0, high: 9}}), /^Still measuring/, 'at least $0 says nothing');
  const wait = (reason, need = 0) => text({state: 'measuring', normal: null, reason, need}).replace('Still measuring what a full week is worth.', ''); assert.deepEqual([wait('few', .8), wait('few', 3.2), wait('brief'), wait('emptied'), wait('out')], [' It needs 1 more point of use.', ' It needs 4 more points of use.', ' It needs a little more time.', ' The limit ran out before it could be measured.', '']);
  const notes = o => words({...l, ...o}).notes; assert.deepEqual([notes({doubt: {usd: 9}}), notes({doubt: {usd: 90}}), notes({offplan: {rules: ['claude-fable-pro@1', 'claude-fast@1']}})], [[], ['The plan may not include Fable, so the range allows for both.'], ['Left out: fast mode and Fable, which the plan doesn’t pay for.']]);
});
test('adding requests up first gives the same answer as every single request', t => {
  let ready = 0, unclear = 0, doubt = 0, guessed = 0, unlogged = 0, before = 0;
  // SEEDS=13-60 tries others
  const [low, high] = (process.env.SEEDS || '1-12').split('-').map(Number);
  for (let n = low; n <= high; n++) {
    const dir = folder(t); messy(dir, NOW, n); const got = look(dir, {days: 8}), db = new DatabaseSync(dir + '/usage.db'), all = q => db.prepare(q).all();
    const since = NOW - NOW % 6e5 - 8 * DAY + 6e5, heard = all('select machine,slot from heard where slot>=' + since), senders = all('select machine,caught from sender'), from = Math.min(...all('select min(slot) s from heard').map(h => h.s));
    const want = value({bars: all('select * from bar where read>=' + since).map(b => ({...b, scoped: !!b.scoped})), snaps: all(`select * from snap where slot>=${since} and read>=${since} and slot<=${got.until}`), tokens: all('select * from request where at>=' + since).map(({machine, ...r}) => r), heard, senders, machines: [{id: 'studio', from}], rates: RATES, charges: CHARGES, plans: PLANS, offers: OFFERS, offplan: OFFPLAN, resets: RESETS, now: got.until}); db.close();
    const same = (a, b, at) => {
      if (typeof a === 'number' && typeof b === 'number') return assert.ok(Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)), `seed ${n} ${at}: ${a} is not ${b}`);
      if (!b || typeof b !== 'object') return assert.equal(a, b, `seed ${n} ${at}`);
      if (typeof b[0] === 'string') return assert.deepEqual(a.toSorted(), b.toSorted(), `seed ${n} ${at}`);
      for (const k of Object.keys(b)) if (k !== 'stretches') same(a?.[k], b[k], at + '.' + k);
    };
    const limits = got.accounts.flatMap(a => a.limits); assert.equal(limits.length, want.length);
    for (const w of want) { same(limits.find(l => l.tank === w.tank && l.part === w.part), w, w.part); ready += w.state === 'ready'; unclear += w.stretches.some(s => s.start === 'unclear'); doubt += !!w.doubt; guessed += w.unsure.share > 0 && w.unassigned.share > 0; unlogged += w.unlogged > 0; before += w.before.length; }
  }
  // the made-up mess has to be messy enough to mean something
  if (process.env.SEEDS) console.log({ready, unclear, doubt, guessed, unlogged, before});
  for (const [k, n] of Object.entries({ready, unclear, doubt, guessed, unlogged, before})) assert.ok(n >= 2, `only ${n} with ${k}`);
});
test('a burst in one second next to a reading or the edge of the delay is weighed request by request', t => {
  const dir = folder(t), end = NOW - NOW % 6e5; seed(dir, NOW, [{points: 24, extra: [{usd: 250, row: {at: end - 20 * H - 10850}}, {usd: 1, row: {at: end - 20 * H - 10100}}, {usd: 250, row: {at: end - 10500}}]}]);
  const l = look(dir).accounts[0].limits[0]; near(l.normal.low, 2593.4, 1e-3); near(l.normal.high, 3661.1, 1e-3);
});
test('anything dated ahead of the clock is ignored', t => {
  for (const sql of [`insert or replace into snap select tank,part,${NOW + DAY},55,resets,read+1800000,null from bar where read=(select min(read)+${10 * H} from bar)`, `insert or replace into snap select tank,part,read-read%600000,55,resets,${NOW + DAY},null from bar where read=(select min(read)+${10 * H} from bar)`,
    `insert into bar select tank,part,${NOW + DAY},app,name,scoped,300,left,resets,seen,plan from bar where read=(select max(read) from bar)`, `insert into bar select tank,part,${NOW + DAY},app,name,scoped,mins,100,resets,seen,'claude_pro' from bar where read=(select max(read) from bar)`]) {
    const dir = folder(t); seed(dir, NOW, [{points: 24}]); const db = new DatabaseSync(dir + '/usage.db'); assert.equal(db.prepare(sql).run().changes, 1, sql); db.close();
    assert.equal(say(dir).text, 'A full week is worth about $2,600 of API use. Measured over 24 points.', sql);
  }
});
test('a record with a newer layout gives no figure', t => {
  const dir = folder(t); seed(dir, NOW, [{points: 24}]); const db = new DatabaseSync(dir + '/usage.db'); db.exec('pragma user_version=1'); db.close();
  assert.throws(() => look(dir), {code: 'UsageLayout'});
});
test('fast mode without a price is still named', t => {
  const dir = folder(t); seed(dir, NOW, [{points: 24, extra: [{row: {speed: 'fast', model: 'claude-sonnet-5-5'}}]}]);
  assert.deepEqual(say(dir).notes, ['Left out: fast mode, which the plan doesn’t pay for.']);
});
test('the tower takes only a short, known answer from the calculation', async t => {
  const dir = folder(t), quiet = t.mock.method(console, 'error', () => {}); fs.writeFileSync(dir + '/usage.db', '');
  const good = {state: 'ready', text: 'A', notes: ['B'], usd: {low: 1, high: 2}, points: 12, complete: true}, wait = {state: 'measuring', text: 'A', notes: [], complete: false}, dated = {...good, through: Date.parse('2026-11-25T02:00:00Z')};
  const reply = async raw => { const f = dir + '/reply.mjs'; fs.writeFileSync(f, `process.stdout.write(${typeof raw === 'string' ? raw : JSON.stringify(JSON.stringify(raw))})`); return new Promise(done => startMeter(dir, [], done, {first: 1, every: 1e9, file: pathToFileURL(f)})); };
  assert.deepEqual(await reply({[A]: good, [B]: wait, [C]: dated}), {[A]: good, [B]: wait, [C]: dated}); assert.equal(quiet.mock.callCount(), 0);
  const bad = [[], null, 7, {[A]: null}, {name: good}, {[A]: {...good, extra: 'PRIVATE'}}, {[A]: {...good, text: 'x'.repeat(2000)}}, {[A]: {...good, text: 5}}, {[A]: {state: 'ready', text: 'A'}}, {[A]: {...good, notes: 'B'}}, {[A]: {...good, notes: [5]}}, {[A]: {...good, notes: Array(50).fill('B')}},
    {[A]: {...good, usd: {mid: -1}}}, {[A]: {...good, usd: {mid: 1, more: 2}}}, {[A]: {...good, usd: undefined}}, {[A]: {...good, through: null}}, {[A]: {...good, through: '2026-11-25'}}, {[A]: {...good, through: 0}}, {[A]: {...good, through: -1}}, {[A]: {...good, through: 1e20}}, {[A]: {...wait, through: dated.through}}, {[A]: {...wait, usd: {mid: 1}, points: 1}}, {[A]: {...good, state: 'done'}}, {[A]: {...good, complete: 1}}, "'{'", "''", "'{\"__proto__\":{}}'", "'x'.repeat(12 * 1024 * 1024)"];
  const said = () => quiet.mock.calls.filter(c => c.arguments[0] === 'usage meter').length; // and not Node's own note about the many listeners in this test
  for (const b of bad) { const n = said(); assert.deepEqual(await reply(b), {}, JSON.stringify(b)?.slice(0, 90)); assert.equal(said(), n + 1); }
  assert.doesNotMatch(JSON.stringify(quiet.mock.calls.map(c => c.arguments)), /PRIVATE|xxx/); assert.ok(quiet.mock.calls.filter(c => c.arguments[0] === 'usage meter').every(c => c.arguments.join(' ').length < 60));
});
test('ChatGPT’s own charges show in the JSON as a second figure, and the page keeps one', t => {
  // $540 of short use, and a long request with cache writes: $100.23 as the plan counts, and $150.56 in the API
  const fill = now => { const dir = folder(t); seed(dir, now, [{app: 'codex', tank: B, model: 'gpt-6.1-sol', points: 20, each: 27, extra: [{row: {cached: 3e5, output: 1e7, write5: 1e5}}]}, {points: 24}]); return dir; }, dir = fill(NOW);
  const l = look(dir).accounts.find(a => a.tank === B).limits[0]; near(l.normal.mid, 640.23 * 5, 1e-6); near(l.api.normal.mid, 690.56 * 5, 1e-6);
  const w = answers(look(dir))[B], {usd} = w; assert.deepEqual(Object.keys(w).sort(), ['complete', 'notes', 'points', 'state', 'text', 'usd']); assert.deepEqual(usd, rough(l.normal)); assert.match(w.text, / of use\. Measured/); assert.deepEqual(w.notes, ['Some API charges don’t count on this plan, so they’re left out.', 'How the plan counts some of this use isn’t confirmed.']);
  const today = fill(Date.now()); fs.writeFileSync(today + '/config.json', '{"machines":{"studio":{}}}');
  const r = spawnSync(process.execPath, ['usage-summary.js'], {encoding: 'utf8', env: {...process.env, MEISTERMOTO_CONFIG: today + '/config.json', MEISTERMOTO_DATA: today}}), [codex, claude] = ['Codex', 'Claude'].map(n => JSON.parse(r.stdout).plans.find(p => p.account === n));
  near(codex.value.measured.full.mid, 640.23 * 5, 1e-4); near(codex.value.atApiPrices.measured.full.mid, 690.56 * 5, 1e-4); assert.deepEqual(codex.planCharges, {versions: ['codex-long-6.1-sol@1', 'codex-writes@1'], confirmed: false, changedFigure: true}); assert.deepEqual([codex.value.basis, codex.value.atApiPrices.basis], ['plan charges', 'API list prices']);
  assert.deepEqual([claude.value.atApiPrices, claude.planCharges], [{basis: 'API list prices', normal: claude.value.normal, measured: claude.value.measured}, {versions: [], confirmed: true, changedFigure: false}]);
});
test('the calculation ends by itself when its tower is gone, or after too long', async t => {
  const dir = folder(t); seed(dir, NOW, [{points: 24}]); const lock = new DatabaseSync(dir + '/usage.db'); lock.exec('pragma journal_mode=delete; begin exclusive'); t.after(() => lock.close());
  const code = `import {startMeter} from ${JSON.stringify(new URL('../usage-meter.js', import.meta.url).href)}; startMeter(${JSON.stringify(dir)}, ['studio'], () => {}, {first: 1, every: 1e9}); setInterval(() => {}, 1e3)`;
  const tower = spawn(process.execPath, ['--input-type=module', '-e', code], {stdio: 'ignore'}), sleep = ms => new Promise(r => setTimeout(r, ms)); t.after(() => tower.kill('SIGKILL'));
  const ps = () => spawnSync('ps', ['-A', '-o', 'pid=,ppid=,stat=,args='], {encoding: 'utf8'}).stdout.split('\n').map(l => l.trim().split(/\s+/)).filter(p => !p[2]?.startsWith('Z'));
  let kid; for (let i = 0; i < 100 && !kid; i++) { await sleep(20); kid = ps().find(p => +p[1] === tower.pid && p.includes('tower'))?.[0]; } assert.ok(kid, 'it started');
  await sleep(400); tower.kill('SIGKILL'); let left = true; for (let i = 0; i < 30 && left; i++) { await sleep(50); left = ps().some(p => p[0] === kid); } assert.equal(left, false, 'still there after 1.5 seconds');
  // and without anyone to stop it, while it waits for a lock
  const alone = spawn(process.execPath, ['usage-meter.js', 'tower'], {stdio: ['pipe', 'ignore', 'ignore']}), from = Date.now(); alone.stdin.end(JSON.stringify({dir, machines: [], parent: process.pid, limit: 600})); await new Promise(r => alone.on('close', r)); assert.ok(Date.now() - from < 2500);
});
test('more than 5% of the points without logged use makes it a least amount', t => {
  const drop = hours => { const dir = folder(t); seed(dir, NOW, [{points: 24}]); const db = new DatabaseSync(dir + '/usage.db'), end = NOW - NOW % 6e5; db.prepare('delete from request where at>? and at<?').run(end - (5 + hours) * H, end - 5 * H); db.close(); return say(dir); };
  const w = drop(7); assert.equal(w.text, 'A full week is worth at least $1,600 of API use. Measured over 24 points.'); assert.deepEqual([w.notes, w.complete], [['Some use isn’t in the logs, so this may be low.'], false]);
  const l = o => words({mins: 10080, app: 'claude', state: 'ready', normal: {mid: 1700, low: 1690, high: 1710}, points: 20, out: [], offplan: null, doubt: null, mix: [{usd: 340}], missing: 0, behind: 0, unassigned: {share: 0}, unsure: {share: 0}, offer: null, unlogged: 0, ...o});
  assert.deepEqual([l({unlogged: 1}).complete, l({unlogged: 1}).notes, l({unlogged: 1.1}).complete], [true, [], false]); assert.deepEqual(l({unlogged: 5, missing: 1, unheard: 1}).notes, ['One machine hasn’t sent any usage yet and some use isn’t in the logs, so this may be low.']);
});
test('a broken record, a crash or a hang only takes the lines away', async t => {
  const dir = folder(t), quiet = t.mock.method(console, 'error', () => {}), once = (o, d = dir) => new Promise(done => startMeter(d, ['studio'], done, {first: 1, every: 1e9, ...o}));
  const now = Date.now(); seed(dir, now, [{app: 'codex', tank: B, points: 24}]); assert.match((await once())[B].text, /^A full week is worth/); assert.equal(quiet.mock.callCount(), 0);
  const file = (name, text) => { fs.writeFileSync(dir + '/' + name, text); return pathToFileURL(dir + '/' + name); };
  assert.deepEqual(await once({file: file('hang.mjs', 'setInterval(() => {}, 1e3)'), limit: 300}), {}); assert.deepEqual(await once({file: file('crash.mjs', 'throw Error("private words")')}), {});
  const bad = folder(t); fs.writeFileSync(bad + '/usage.db', 'not a database '.repeat(99)); assert.deepEqual(await once({}, bad), {});
  assert.equal(quiet.mock.callCount(), 3); assert.doesNotMatch(JSON.stringify(quiet.mock.calls.map(c => c.arguments)), /private|ctc-meter/);
});
test('the command prints the answer without IDs, names or balances, and changes nothing', t => {
  const dir = folder(t), now = Date.now(), MARK = ['PLANTED-HOST', 'PLANTED-MAC', 'PLANTED-NAME', 'PLANTED-MODEL', 'PLANTED-LIMIT', 'PLANTED-PLAN', 'PLANTED-DEVICE', '100.64.9.9', '58933', A, B, C];
  seed(dir, now, [{app: 'codex', tank: A, points: 24}, {app: 'codex', tank: B, points: 24, plan: 'PLANTED-PLAN', extra: [{row: {model: 'PLANTED-MODEL'}}]}, {tank: C, points: 24, end: now, model: 'claude-opus-5-5'}], {machine: 'PLANTED-HOST'});
  const db = new DatabaseSync(dir + '/usage.db'); db.prepare("insert into bar select tank,'weekly_scoped:PLANTED-LIMIT',read,app,'PLANTED-LIMIT',1,mins,left,resets,seen,plan from bar where tank=?").run(C); db.close();
  const tower = new DatabaseSync(dir + '/tower.db'); tower.exec("create table machine(id text, report text); insert into machine values('PLANTED-HOST','{\"fuel\":[{\"name\":\"PLANTED-NAME\",\"credits\":58933}]}')"); tower.close();
  fs.writeFileSync(dir + '/config.json', JSON.stringify({org: 'PLANTED-NAME', machines: {'PLANTED-HOST': {name: 'PLANTED-NAME', ips: ['100.64.9.9']}}, meters: {'PLANTED-MAC': {name: 'PLANTED-NAME', ips: []}}, viewers: {'PLANTED-DEVICE': []}}));
  const run = (...a) => spawnSync(process.execPath, ['usage-summary.js', ...a], {encoding: 'utf8', env: {...process.env, MEISTERMOTO_CONFIG: dir + '/config.json', MEISTERMOTO_DATA: dir}}), before = fs.readFileSync(dir + '/usage.db'), r = run();
  assert.equal(r.status, 0, r.stderr); for (const m of MARK) assert.ok(!r.stdout.includes(m), m); assert.ok(fs.readFileSync(dir + '/usage.db').equals(before));
  const j = JSON.parse(r.stdout), [x, y, z, only] = ['Codex 1', 'Codex 2', 'Claude', 'Claude'].map((n, i) => j.plans.filter(p => p.account === n)[i === 3 ? 1 : 0]);
  assert.deepEqual([x.plan, x.planUsdMonth, x.limit, x.state, x.points, x.machinesNeverCaughtUp, x.complete, y.plan, only.limit, j.machines], ['Plus', 20, 'week', 'ready', 24, 1, false, null, 'one model only, week', {listed: 2, reported: 1}]);
  near(x.value.normal.full.mid, 2600); near(x.value.normal.month.mid, 2600 * 4.345); assert.equal(x.prices.versions[0], 'gpt-6.2-sol@1'); assert.ok(y.mix.some(m => m.model === 'other')); assert.ok(z);
  fs.writeFileSync(dir + '/config.json', '{"PLANTED-HOST'); const bad = run(); assert.equal(bad.status, 1); assert.doesNotMatch(bad.stderr, /PLANTED|ctc-meter/); assert.equal(run('--days', '0').status, 1);
});

// ---- the page and the command say the same about the same record
const told = (t, accounts, {machines = ['studio'], change, tank = A, now = NOW} = {}) => {
  const dir = folder(t); if (typeof accounts === 'function') seed(dir, now, accounts(now)); else exact(dir, now, {tank, ...accounts}); if (change) { const db = new DatabaseSync(dir + '/usage.db'); change(db, now); db.close(); } fs.writeFileSync(dir + '/config.json', JSON.stringify({machines: Object.fromEntries(machines.map(m => [m, {}]))}));
  const r = spawnSync(process.execPath, ['--import', `data:text/javascript,Date.now=()=>${now}`, 'usage-summary.js'], {encoding: 'utf8', env: {...process.env, MEISTERMOTO_CONFIG: dir + '/config.json', MEISTERMOTO_DATA: dir}}); assert.equal(r.status, 0, r.stderr); return {page: say(dir, {machines, now}, tank), plan: JSON.parse(r.stdout).plans[0]};
};
test('the page doesn’t call a figure an API cost when the plan’s own rules made it', t => {
  const long = (model, cost) => told(t, () => [{app: 'codex', tank: B, model, points: 50, each: 0, extra: Array.from({length: 500}, (_, i) => ({hour: i * 19.5 / 500, row: {input: 3e5, output: 0}}))}], {tank: B});
  // 150 million tokens of input at $2 over 50 points. The API asks twice that for long prompts
  const a = long('gpt-6.1-sol'); near(a.plan.value.normal.full.mid, 600); near(a.plan.value.atApiPrices.normal.full.mid, 1200); assert.match(a.page.text, /^A full week is worth [^.]+ of use\./); assert.deepEqual(a.page.notes, ['Some API charges don’t count on this plan, so they’re left out.']);
  const b = long('gpt-6.2-sol'); near(b.plan.value.normal.full.mid, 1200); assert.match(b.page.text, / of API use\./); assert.deepEqual(b.page.notes, ['How the plan counts some of this use isn’t confirmed.']); assert.equal(b.plan.planCharges.confirmed, false);
});
test('“at least” is never more than the low end of the range, and without one it’s still measuring', t => {
  // $2,295 in one request, over 90 points in an hour. Another machine never sent anything
  const run = minute => told(t, () => [{points: 90, each: 0, hours: 1, left: 100, extra: [{hour: (minute - 20) / 60, usd: 2295, row: {output: 2295 / 20 * 1e6}}]}], {machines: ['studio', 'mac']});
  const a = run(30), full = a.plan.value.normal.full; near(full.mid, 2550, .001); assert.match(a.page.text, /worth at least \$2,500 of/); assert.deepEqual([a.plan.state, a.plan.atLeast], ['ready', 2500]); assert.ok(a.plan.atLeast <= full.low && a.page.usd.low === 2500);
  const b = run(59); assert.equal(b.page.text, 'Still measuring what a full week is worth. The range is still too wide.'); assert.deepEqual([b.page.state, b.plan.state, b.plan.reason, b.plan.atLeast, b.plan.value.normal], ['measuring', 'measuring', 'wide', null, null]);
});
// Both of these are worth $1,000 a week. Claude's use counts half at the time, so it costs twice as much there
const refills = {
  // 100 again just after minutes 20 and 60
  two: {codex: {read: [[0, 100], [20, 94], [40, 95], [60, 93], [80, 94], [100, 92], [115, 90]], spent: [[10, 60], [30, 50], [50, 20], [70, 60], [90, 20], [107, 20]]},
    claude: {read: [[0, 100], [20, 94], [40, 94.3], [60, 93], [80, 93.3], [100, 92], [115, 90]], spent: [[10, 120], [30, 114], [50, 26], [70, 134], [90, 26], [107, 40]]}},
  // 100 again just after minute 20, and the bar trails the log by three minutes
  late: {codex: {read: [[0, 100], [20, 90], [40, 91], [60, 80], [80, 70]], spent: [[10, 100], [18, 90], [56, 110], [58, 1], [70, 99]]},
    claude: {read: [[0, 100], [20, 90], [40, 90.3], [60, 80], [80, 70]], spent: [[10, 200], [18, 194], [56, 206], [58, 2], [70, 198]]}},
};
// every request on its own
const single = (dir, now, machines) => { const db = new DatabaseSync(dir + '/usage.db'), all = q => db.prepare(q).all(), r = value({bars: all('select * from bar').map(b => ({...b, scoped: !!b.scoped})), tokens: all('select * from request').map(({machine, ...r}) => r), heard: all('select machine,slot from heard'), senders: all('select machine,caught from sender'), rates: RATES, charges: CHARGES, plans: PLANS, offers: OFFERS, offplan: OFFPLAN, resets: RESETS, now}); db.close(); return r[0]; };
const alike = (a, b, why) => { for (const f of ['measured', 'normal']) for (const k of ['low', 'mid', 'high']) assert.ok(Math.abs(a[f][k] - b[f][k]) <= 1e-6 * b[f][k], `${why} ${f} ${k}: ${a[f][k]} is not ${b[f][k]}`); };
for (const [name, apps] of Object.entries(refills)) for (const [app, log] of Object.entries(apps)) test(`full refills that show as small rises are in the range: ${name}, ${app}`, t => {
  const now = app === 'claude' ? HOLIDAY : NOW, start = now - now % 6e5 - 5 * H, pieces = {...log, spent: log.spent.flatMap(([m, usd]) => Array.from({length: usd * 2}, (_, i) => [m + i * .1 / 60, .5]))};
  for (const l of [log, pieces, {...log, read: [...log.read, [45, log.read[1][1]]].sort((a, b) => a[0] - b[0])}]) {
    const a = told(t, {app, start, ...l}, {now}), {low, high} = a.plan.value.normal.full; assert.ok(a.plan.state === 'ready' && low <= 1000 && high >= 1000, `${low} to ${high}`); assert.ok(a.page.usd.low <= 1000 && a.page.usd.high >= 1000, a.page.text);
    const b = told(t, {app, start, ...l}, {now, machines: ['studio', 'mac']}); assert.match(b.page.text, /worth at least \$/); assert.ok(b.plan.atLeast <= 1000 && b.page.usd.low === b.plan.atLeast, b.page.text);
    const dir = folder(t); exact(dir, now, {app, tank: A, start, ...l}); alike(look(dir, {now}).accounts[0].limits[0], single(dir, now), name);
  }
});
test('small rises: added up or one by one, requests give the same range, and it holds the true value', t => {
  let x = 7; const rnd = () => { x = x * 1103515245 + 12345 & 0x7fffffff; return x / 0x7fffffff; }, R = (a, b) => a + rnd() * (b - a); let wide = 0;
  for (let n = 0; n < 60; n++) {
    const app = n % 2 ? 'claude' : 'codex', q = app === 'claude' ? .3 : 1, late = R(0, 4.9), read = [[0, 100]], spent = []; let m = 20, left = 100;
    // `points` go between two readings, in requests right around the moments five minutes before them
    const go = points => { const to = m - late - .01, from = to - 19, w = Array.from({length: 6}, () => rnd() + .05), all = w.reduce((a, b) => a + b); w.forEach((v, i) => spent.push([i < 3 ? R(from, to) : Math.min(to, Math.max(from, m - 5 + R(-.2, .2))), v / all * points * 10])); };
    for (let i = 0; i < 6; i++, m += 20) { const up = i && rnd() < .5; if (up) { go(100 - left - q + left); left += q; } else { const d = Math.round(R(2, 9)); go(d); left -= d; } read.push([m, +left.toFixed(1)]); if (up) wide++; if (up) { m += 20; const d = Math.round(R(3, 9)); go(d); left -= d; read.push([m, +left.toFixed(1)]); } }
    const dir = folder(t); exact(dir, NOW, {app, tank: A, start: NOW - NOW % 6e5 - 8 * H, read, spent}); const a = look(dir).accounts[0].limits[0]; if (a.state !== 'ready') continue;
    alike(a, single(dir, NOW), 'history ' + n); assert.ok(a.normal.low <= 1000.01 && a.normal.high >= 999.99, `history ${n}: ${a.normal.low} to ${a.normal.high}`);
  }
  assert.ok(wide > 60);
});
test('a full bar below $2 is told to the cent, and the page rounds what the command prints', t => {
  const run = (usd, o) => told(t, () => [{points: 90, each: 0, hours: 1, left: 100, extra: [{hour: 1 / 6, usd, row: {output: usd / 20 * 1e6}}]}], o);
  const a = run(.2); assert.match(a.page.text, /worth about \$0\.22 of/); assert.equal(a.plan.state, 'ready'); const b = run(.2, {machines: ['studio', 'mac']}); assert.match(b.page.text, /worth at least \$0\.22 of/); assert.equal(b.plan.atLeast, .22);
  const c = run(1124.999); assert.deepEqual([c.plan.value.normal.full.mid, c.page.usd], [1250, {mid: 1300}]);
});
test('a figure from more than three days ago says when it was measured', async t => {
  const at = days => told(t, now => [{points: 24, end: now - now % 6e5 - days * DAY}], {change: (db, now) => db.prepare("insert into bar(tank,part,read,app,name,scoped,mins,left,resets,seen,plan) values(?,'weekly_all',?,'claude',null,0,10080,95,?,null,'default_claude_max_20x')").run(A, now - 6e4, now + 5 * DAY)});
  const old = at(20), then = new Date(NOW - NOW % 6e5 - 20 * DAY);
  assert.ok(old.page.text.endsWith(`Measured over 24 points, through ${then.toLocaleDateString('en-US', {month: 'long', day: 'numeric'})}.`), old.page.text);
  assert.equal(old.page.through, then.getTime());
  assert.deepEqual([old.plan.old, old.plan.measuredThrough], [true, then.toLocaleDateString('en-CA')]);
  const fresh = at(2); assert.match(fresh.page.text, /Measured over 24 points\.$/); assert.equal(Object.hasOwn(fresh.page, 'through'), false); assert.deepEqual([fresh.plan.old, fresh.plan.measuredThrough], [false, null]);
  // startMeter accepts the optional through timestamp so older plan values stay visible end-to-end
  const dir = folder(t), now = Date.now(), end = now - now % 6e5 - 5 * DAY;
  seed(dir, now, [{points: 24, end}]);
  const db = new DatabaseSync(dir + '/usage.db'); db.prepare("insert into bar(tank,part,read,app,name,scoped,mins,left,resets,seen,plan) values(?,'weekly_all',?,'claude',null,0,10080,95,?,null,'default_claude_max_20x')").run(A, now - 6e4, now + 5 * DAY); db.close();
  const quiet = t.mock.method(console, 'error', () => {});
  const out = await new Promise(done => startMeter(dir, ['studio'], done, {first: 1, every: 1e9}));
  assert.equal(quiet.mock.callCount(), 0);
  assert.equal(out[A]?.through, end);
  assert.match(out[A]?.text || '', /Measured over 24 points, through [A-Z][a-z]+ \d{1,2}\.$/);
});

test('storage-only CLI summary omits unsupported providers before naming accounts, including bars', async t => {
  const dir = folder(t), now = Date.now(), A = 'a'.repeat(20), O = 'b'.repeat(20), C = 'c'.repeat(20), D = 'd'.repeat(20);
  seed(dir, now, [{app: 'codex', tank: A, points: 24}, {app: 'claude', tank: O, points: 24}]);
  const store = (await import('../usage-store.js')).usageStore(dir);
  const row = (i, app, tank, more = {}) => ({k: (i).toString(16).padStart(32, '0'), at: now - 600e3, app, tank,
    model: 'muse-wonder-1.0-contributor', effort: null, speed: null, input: 7, cached: 0, write5: 0, write1: 0,
    output: 30, source: 'log', reasoning: 4, ...more});
  const rows = [row(1, 'muse', C, {tank: 'unassigned:muse', unsure: true}), row(2, 'cursor', D),
    row(3, 'grok', D), row(4, 'antigravity', D)];
  const bars = [
    {app: 'muse', tank: C, part: 'muse:session', name: 'Session', scoped: false, mins: 300, left: 75.125, resets: now + 300 * 60e3, read: now - 600e3, seen: now - 600e3},
    {app: 'cursor', tank: D, part: 'cursor:totalPercentUsed', name: 'Overall', scoped: false, mins: 300, left: 50, resets: null, read: now - 600e3, seen: now - 600e3},
  ];
  assert.equal(store.save('studio', {v: 1, batch: 'summary-filter', sent: now, rows, bars, caught: now}, now).ok, true);
  store.close();
  fs.writeFileSync(dir + '/config.json', JSON.stringify({machines: {studio: {}}}));
  const r = spawnSync(process.execPath, ['usage-summary.js'], {encoding: 'utf8', env: {...process.env, MEISTERMOTO_CONFIG: dir + '/config.json', MEISTERMOTO_DATA: dir}});
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout), accounts = j.plans.map(p => p.account).sort();
  assert.deepEqual(accounts, ['Claude', 'Codex']);
  assert.ok(j.plans.every(p => /^(Claude|Codex)( \d+)?$/.test(p.account)));
  assert.ok(!/muse|cursor|grok|antigravity|undefined/i.test(JSON.stringify(j.plans.map(p => [p.account, p.plan, p.planVersion, p.limit]))));
  assert.ok(j.plans.every(p => typeof p.plan === 'string' && p.plan.length > 0 && p.plan !== 'undefined'));
});
