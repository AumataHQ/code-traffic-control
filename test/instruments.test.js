// Optional airspeed / linesChanged readings: reporter -> clean -> flight -> /state and SSE.
// Unit cases call flights.js directly; the tower case spawns a real server on an ephemeral port.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {request} from 'node:http';
import {createInterface} from 'node:readline';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';
import {flights, cleanReadings} from '../flights.js';

const T = m => new Date(Date.UTC(2026, 11, 30, 12, m)).toISOString(), at = m => Date.parse(T(m));
const run = (n, status, asked, started, done) => ({n, status, asked: T(asked), started: started == null ? null : T(started), done: done == null ? null : T(done), model: 'claude-opus-5-6'});
const job = (runs, o = {}) => ({id: 'j', title: 'Job', project: 'P', repo: 'a/b', app: 'claudeAgent', runs, ask: null, prs: [], url: 'https://x', ...o});
const pr = o => ({key: 'a/b#1', repo: 'a/b', number: 1, title: 'PR', url: 'https://github.com/a/b/pull/1', draft: false, created: T(8), merged: null, closed: null, branch: 'claude/x', author: 'me', pushed: T(8), checks: {state: 'none'}, ...o});
const all = (j, p = [], now = at(30)) => flights({m: {jobs: j ? [j] : []}}, new Map(p.map(x => [x.key, x])), now);
const one = (...a) => { const r = all(...a); assert.equal(r.length, 1); return r[0]; };
const keys = f => ['airspeed', 'linesChanged', 'speedReason', 'speedBasis', 'airspeedSample'].filter(k => k in f);

test('timestamped samples use measurement time, exact bases and independent numeric bounds', () => {
  const now = at(30), sample = {tps: 32.75, at: now, basis: 'decode'};
  for (const basis of ['stream', 'decode', 'visible', 'reply', 'recent', 'turn']) {
    const edge = {tps: 3000, at: now - (basis === 'stream' ? 15000 : 120000), basis};
    const j = job([run(1, 'running', 0, 0)], {airspeedSample: {...edge, note: 'private'}});
    assert.deepEqual(one(j).airspeedSample, edge);
    assert.deepEqual(keys(one(j)), ['airspeedSample']);
    assert.deepEqual(keys(one(j, [], now + 1)), []);
  }
  for (const airspeedSample of [null, true, [], 'fast', {},
    ...[0, -1, 3000.01, '32', true, NaN, Infinity, null, [3]].map(tps => ({...sample, tps})),
    ...[0, -1, now - 0.5, String(now), false, Infinity, null].map(at => ({...sample, at})),
    ...['api', 'Stream', 'recent ', 'private', ['reply'], null, 0].map(basis => ({...sample, basis}))]) {
    assert.deepEqual(cleanReadings({airspeed: 7, airspeedSample}, now), {airspeed: 7});
  }
});

test('a future measurement invalidates its positive mirror without disturbing legacy or tool readings', () => {
  const now = at(30), legacy = {airspeed: 160, speedBasis: 'decode'};
  for (const skew of [1, 250, 1000]) {
    const airspeedSample = {tps: 160, at: now + skew, basis: 'decode'};
    assert.deepEqual(cleanReadings({...legacy, airspeedSample}, now), {});
    assert.deepEqual(cleanReadings({airspeed: 0, speedReason: 'tool', airspeedSample}, now), {airspeed: 0, speedReason: 'tool'});
    assert.deepEqual(cleanReadings({...legacy, airspeedSample: {...airspeedSample, tps: '160'}}, now), legacy);
  }
  assert.deepEqual(cleanReadings(legacy, now), legacy);
});

test('waiting and landing zeros survive sample expiry without inventing a missing speed', () => {
  const now = at(30), airspeedSample = {tps: 160, at: now - 120000, basis: 'decode'};
  const reading = {airspeed: 160, speedBasis: 'decode', airspeedSample};
  const finished = run(1, 'completed', 0, 0, 29);
  for (const [r, extra, reason] of [
    [run(1, 'waiting', 0, 0), {}, 'waiting'],
    [run(1, 'running', 0, 0), {ask: {since: T(29), kind: 'user_input', text: 'Which?'}}, 'waiting'],
    [finished, {}, undefined]
  ]) {
    for (const time of [now, now + 1]) {
      const f = one(job([r], {...reading, ...extra}), [], time);
      assert.deepEqual([f.airspeed, f.speedReason, f.speedBasis, f.airspeedSample], [0, reason, undefined, undefined]);
    }
    for (const airspeed of [undefined, '160', -1, 100001]) {
      assert.deepEqual(keys(one(job([r], {...extra, airspeed, airspeedSample}), [], now + 1)), []);
    }
  }
});

test('a positive mirror expires with its measurement, while explicit zero status and lines survive', () => {
  const now = at(30), legacy = {airspeed: 160, speedBasis: 'decode', linesChanged: 5};
  for (const basis of ['stream', 'decode', 'visible', 'reply', 'recent', 'turn']) {
    const airspeedSample = {basis, tps: 159.75, at: now - (basis === 'stream' ? 15000 : 120000)};
    assert.deepEqual(cleanReadings({...legacy, airspeedSample}, now), {...legacy, airspeedSample});
    assert.deepEqual(cleanReadings({...legacy, airspeedSample}, now + 1), {linesChanged: 5});
    for (const speedReason of ['tool', 'tests']) {
      assert.deepEqual(cleanReadings({airspeed: 0, speedReason, airspeedSample}, now + 1), {airspeed: 0, speedReason});
    }
  }
  const ancient = {basis: 'decode', tps: 160, at: now / 1000};
  assert.deepEqual(cleanReadings({...legacy, airspeedSample: ancient}, now), {linesChanged: 5});
  assert.deepEqual(cleanReadings({...legacy, airspeedSample: {...ancient, tps: '160'}}, now), legacy);
  assert.deepEqual(cleanReadings(legacy, now), legacy);
});

test('samples belong to the latest active run, including a blocking tool, and clear on idle or waiting', () => {
  const airspeedSample = {tps: 25.5, at: at(29), basis: 'recent'};
  const active = run(2, 'running', 29, 29), prior = run(1, 'completed', 25, 25, 28);
  for (const speedReason of ['tool', 'tests']) {
    const pair = all(job([prior, active], {airspeed: 0, speedReason, airspeedSample}));
    assert.deepEqual(keys(pair[0]), []);
    assert.deepEqual([pair[1].airspeed, pair[1].speedReason, pair[1].airspeedSample], [0, speedReason, airspeedSample]);
  }
  assert.deepEqual(all(job([prior, active], {airspeed: 26, speedBasis: 'recent', airspeedSample: {...airspeedSample, at: at(29) - 1}})).map(keys), [[], []]);
  for (const extra of [{airspeed: 0, speedReason: 'idle'}, {airspeed: 0, speedReason: 'waiting'},
    {ask: {since: T(30), kind: 'user_input', text: 'Which?'}}]) {
    assert.equal('airspeedSample' in one(job([active], {airspeedSample, ...extra})), false);
  }
  for (const r of [prior, run(1, 'failed', 25, 25, 29), run(1, 'waiting', 25, 25), run(1, 'queued', 25, null)]) {
    assert.deepEqual(keys(one(job([r], {airspeedSample}))), []);
  }
  assert.deepEqual(keys(one(job([prior], {airspeedSample, prs: ['a/b#1']}), [pr({created: T(26)})])), []);
});

test('a running flight carries populated readings under the job field names', () => {
  const f = one(job([run(1, 'running', 0, 0)], {airspeed: 240, linesChanged: 321}));
  assert.deepEqual([f.airspeed, f.linesChanged, f.speedReason], [240, 321, undefined]);
});

test('updates replace the previous readings, including going idle', () => {
  const before = one(job([run(1, 'running', 0, 0)], {airspeed: 240, linesChanged: 321}));
  const after = one(job([run(1, 'running', 0, 0)], {airspeed: 0, linesChanged: 400, speedReason: 'idle'}));
  assert.deepEqual([before.airspeed, after.airspeed, after.linesChanged, after.speedReason], [240, 0, 400, 'idle']);
});

test('every fixed zero-speed reason survives, and only at zero speed', () => {
  for (const speedReason of ['tests', 'tool', 'waiting', 'idle']) {
    const f = one(job([run(1, 'running', 0, 0)], {airspeed: 0, speedReason}));
    assert.deepEqual([f.airspeed, f.speedReason], [0, speedReason]);
  }
  assert.deepEqual(keys(one(job([run(1, 'running', 0, 0)], {airspeed: 5, speedReason: 'idle'}))), ['airspeed']);
  assert.deepEqual(keys(one(job([run(1, 'running', 0, 0)], {speedReason: 'waiting'}))), []);
  for (const speedReason of ['user typed this', 'TESTS', '', 0, null, ['tests']])
    assert.deepEqual(keys(one(job([run(1, 'running', 0, 0)], {airspeed: 0, speedReason}))), ['airspeed'], String(speedReason));
});

test('malformed and huge readings are omitted field by field, never clamped', () => {
  for (const airspeed of [-1, 100001, 1.5, '50', NaN, Infinity, null, true, {}]) {
    const f = one(job([run(1, 'running', 0, 0)], {airspeed, linesChanged: 7}));
    assert.deepEqual([f.airspeed, f.linesChanged], [undefined, 7], String(airspeed));
  }
  for (const linesChanged of [-1, 100000001, 2.5, '7', NaN, Infinity, null, false, []]) {
    const f = one(job([run(1, 'running', 0, 0)], {airspeed: 9, linesChanged}));
    assert.deepEqual([f.airspeed, f.linesChanged], [9, undefined], String(linesChanged));
  }
  const edge = one(job([run(1, 'running', 0, 0)], {airspeed: 100000, linesChanged: 100000000}));
  assert.deepEqual([edge.airspeed, edge.linesChanged], [100000, 100000000]);
});

test('cleanReadings is the single shared validator for jobs and flights', () => {
  assert.deepEqual(cleanReadings({airspeed: 12, linesChanged: 34, speedReason: 'tool', other: 'x'}), {airspeed: 12, linesChanged: 34});
  assert.deepEqual(cleanReadings({airspeed: 0, linesChanged: 0, speedReason: 'idle'}), {airspeed: 0, linesChanged: 0, speedReason: 'idle'});
  assert.deepEqual(cleanReadings({airspeed: 100001, linesChanged: -1, speedReason: 'idle'}), {});
  assert.deepEqual(cleanReadings(null), {}); assert.deepEqual(cleanReadings(undefined), {});
});

test('every fixed speedBasis survives for a positive speed, and only an exact enum string', () => {
  for (const speedBasis of ['decode', 'reply', 'api', 'recent']) {
    const f = one(job([run(1, 'running', 0, 0)], {airspeed: 42, speedBasis}));
    assert.deepEqual([f.airspeed, f.speedBasis, f.speedReason], [42, speedBasis, undefined]);
  }
  for (const speedBasis of ['decode ', 'DECODE', 'archive', 'speed', '', 0, null, ['api'], {reply: 1}])
    assert.deepEqual(keys(one(job([run(1, 'running', 0, 0)], {airspeed: 42, speedBasis}))), ['airspeed'], String(speedBasis));
  for (const speedBasis of ['decode', 'reply', 'api', 'recent', 'other'])
    assert.deepEqual(keys(one(job([run(1, 'running', 0, 0)], {airspeed: 0, speedReason: 'idle', speedBasis}))), ['airspeed', 'speedReason'], String(speedBasis));
  assert.deepEqual(keys(one(job([run(1, 'running', 0, 0)], {speedBasis: 'decode'}))), []);
  assert.deepEqual(cleanReadings({airspeed: 7, speedBasis: 'decode', other: 'x'}), {airspeed: 7, speedBasis: 'decode'});
  assert.deepEqual(cleanReadings({airspeed: 0, speedReason: 'idle', speedBasis: 'decode'}), {airspeed: 0, speedReason: 'idle'});
  assert.deepEqual(cleanReadings({airspeed: -1, speedBasis: 'decode'}), {});
});

test('speedBasis updates with the reading and resets on zero, waiting, landing, stop and missing', () => {
  const first = one(job([run(1, 'running', 0, 0)], {airspeed: 240, speedBasis: 'decode'}));
  const next = one(job([run(1, 'running', 0, 0)], {airspeed: 180, speedBasis: 'api'}));
  const older = one(job([run(1, 'running', 0, 0)], {airspeed: 180}));
  assert.deepEqual([first.speedBasis, next.speedBasis, older.speedBasis], ['decode', 'api', undefined]);
  const zero = one(job([run(1, 'running', 0, 0)], {airspeed: 0, speedReason: 'tests', speedBasis: 'decode'}));
  const zeroNoReason = one(job([run(1, 'running', 0, 0)], {airspeed: 0, speedBasis: 'decode'}));
  assert.deepEqual(keys(zero), ['airspeed', 'speedReason']); assert.deepEqual(keys(zeroNoReason), ['airspeed']);
  const zeroWithoutBasis = one(job([run(1, 'running', 0, 0)], {airspeed: 0, speedReason: 'tests'}));
  assert.deepEqual(keys(zeroWithoutBasis), ['airspeed', 'speedReason']);
  const held = one(job([run(1, 'running', 0, 0)], {ask: {since: T(5), kind: 'user_input', text: 'Which?'}, airspeed: 90, speedBasis: 'decode'}));
  const waiting = one(job([run(1, 'waiting', 0, 0)], {airspeed: 90, speedBasis: 'reply'}));
  const pending = one(job([run(1, 'completed', 0, 0, 9)], {prs: ['a/b#1'], airspeed: 90, speedBasis: 'api'}), [pr({checks: {state: 'pending', started: T(10)}})]);
  const merged = one(job([run(1, 'completed', 0, 0, 9)], {prs: ['a/b#1'], airspeed: 90, speedBasis: 'api'}), [pr({merged: T(16)})]);
  const finished = one(job([run(1, 'completed', 0, 0, 9)], {airspeed: 90, speedBasis: 'decode'}));
  const failed = one(job([run(1, 'failed', 0, 0, 9)], {airspeed: 90, speedBasis: 'decode'}));
  for (const f of [held, waiting, pending]) assert.deepEqual([f.airspeed, f.speedReason], [0, 'waiting']);
  assert.deepEqual([merged.airspeed, finished.airspeed, merged.speedBasis, finished.speedBasis], [0, 0, undefined, undefined]);
  assert.deepEqual(keys(failed), []);
  const stoppedZero = one(job([run(1, 'failed', 0, 0, 9)], {airspeed: 0, speedBasis: 'decode'}));
  assert.deepEqual(keys(stoppedZero), []);
});

test('legacy reports and unknown fields add nothing, and no reporter string leaks', () => {
  assert.deepEqual(keys(one(job([run(1, 'running', 0, 0)]))), []);
  const f = one(job([run(1, 'running', 0, 0)], {airspeed: 3, note: 'private text', speedReason: 'private text'}));
  assert.equal(f.airspeed, 3); assert.equal('note' in f, false); assert.equal('speedReason' in f, false);
});

test('repeat and replaced runs: only the current flight carries readings', () => {
  const landedThenRunning = all(job([run(1, 'completed', 0, 0, 9), run(2, 'running', 20, 20)], {airspeed: 80, linesChanged: 50}));
  assert.equal(landedThenRunning.length, 2);
  assert.deepEqual(keys(landedThenRunning[0]), []); assert.deepEqual([landedThenRunning[1].airspeed, landedThenRunning[1].linesChanged], [80, 50]);
  const stoppedThenRunning = all(job([run(1, 'failed', 0, 0, 9), run(2, 'running', 20, 20)], {airspeed: 80, linesChanged: 50}));
  assert.deepEqual(keys(stoppedThenRunning[0]), []); assert.equal(stoppedThenRunning[1].airspeed, 80);
});

test('waiting on a person, another agent or a pull request reads as zero with reason', () => {
  const held = one(job([run(1, 'running', 0, 0)], {ask: {since: T(5), kind: 'user_input', text: 'Which?'}, airspeed: 90, linesChanged: 12}));
  assert.deepEqual([held.airspeed, held.speedReason, held.linesChanged], [0, 'waiting', 12]);
  const waiting = one(job([run(1, 'waiting', 0, 0)], {airspeed: 90, linesChanged: 12}));
  assert.deepEqual([waiting.airspeed, waiting.speedReason], [0, 'waiting']);
  const tool = one(job([run(1, 'running', 0, 0)], {airspeed: 0, speedReason: 'tool'}));
  assert.equal(tool.speedReason, 'tool', 'a reported tool wait is not rewritten');
});

test('a pending pull request keeps branch size at zero speed; merge and landing clear known readings to zero', () => {
  const pending = one(job([run(1, 'completed', 0, 0, 9)], {prs: ['a/b#1'], airspeed: 90, linesChanged: 500}), [pr({checks: {state: 'pending', started: T(10)}})]);
  assert.deepEqual([pending.airspeed, pending.speedReason, pending.linesChanged], [0, 'waiting', 500]);
  const merged = one(job([run(1, 'completed', 0, 0, 9)], {prs: ['a/b#1'], airspeed: 90, linesChanged: 500}), [pr({merged: T(16)})]);
  assert.deepEqual([merged.airspeed, merged.linesChanged, merged.speedReason], [0, 0, undefined]);
  const finished = one(job([run(1, 'completed', 0, 0, 9)], {airspeed: 90, linesChanged: 500}));
  assert.deepEqual([finished.airspeed, finished.linesChanged], [0, 0]);
});

test('landing, stopping and unknown flights invent nothing', () => {
  assert.deepEqual(keys(one(job([run(1, 'completed', 0, 0, 9)]))), [], 'landed with no reported readings');
  assert.deepEqual(keys(one(job([run(1, 'failed', 0, 0, 9)], {airspeed: 90, linesChanged: 500}))), [], 'stopped');
  const orphan = one(null, [pr({checks: {state: 'pending', started: T(9)}})]);
  assert.deepEqual(keys(orphan), [], 'a pull-request flight nobody reported a job for');
  const pair = all(job([run(1, 'running', 0, 0)], {airspeed: 10, linesChanged: 1})).concat(
    flights({m: {jobs: [job([run(1, 'running', 0, 0)], {id: 'other'})]}}, new Map(), at(30)));
  assert.equal(pair[0].airspeed, 10); assert.deepEqual(keys(pair[1]), [], 'an unrelated job without readings');
});

// ---- the tower itself, with its own temporary data directory
const host = '127.0.0.1', machineIp = '127.0.0.2', phoneIp = '127.0.0.9';
let port;
function call(path, body, from, method = body === undefined ? 'GET' : 'POST') {
  return new Promise((resolve, reject) => {
    const req = request({host, port, path, method, localAddress: from, headers: body === undefined ? {} : {'content-type': 'application/json'}}, res => {
      let raw = ''; res.on('data', c => raw += c);
      res.on('end', () => resolve([res.statusCode, res.headers['content-type']?.startsWith('application/json') ? JSON.parse(raw) : raw]));
    });
    req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
const agoIso = m => new Date(Date.now() - m * 60000).toISOString();
const liveJob = o => ({id: 'live-1', title: 'Live job', project: 'P', repo: 'a/b', app: 'claudeAgent', url: 'https://x', ask: null, prs: [],
  runs: [{n: 1, status: 'running', asked: agoIso(5), started: agoIso(5), done: null, model: 'claude-opus-5-6'}], ...o});

function tower(t) {
  const home = mkdtempSync(tmpdir() + '/ctc-instruments-');
  let child, log = '';
  const stop = async () => { if (child && child.exitCode === null) { child.kill(); await once(child, 'exit'); } child = null; };
  t.after(async () => { await stop(); rmSync(home, {recursive: true, force: true}); });
  async function start() {
    writeFileSync(home + '/config.json', JSON.stringify({address: host, names: [], port: 0, self: 'local',
      machines: {local: {name: 'Tower', ips: []}, a: {name: 'A', ips: [machineIp]}}, viewers: {phone: [phoneIp]}}));
    const clock = 'process.on("message", now => { Date.now = () => now; process.send(now); })';
    child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', 'data:text/javascript,' + encodeURIComponent(clock), 'server.js'], {
      cwd: import.meta.dirname + '/..', stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {HOME: home, MEISTERMOTO_CONFIG: home + '/config.json', MEISTERMOTO_DATA: home, MEISTERMOTO_LOCAL: '1', MEISTERMOTO_NO_GITHUB: '1'}});
    log = ''; child.stderr.on('data', c => log += c);
    const [line] = await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw Error(log); })]);
    port = Number(String(line).trim().split(':').at(-1));
    assert.ok(port > 0);
  }
  const setTime = async now => { child.send(now); assert.equal((await once(child, 'message'))[0], now); };
  const send = async body => { const [s, d] = await call('/report', body, machineIp); assert.equal(s, 200); return d; };
  const state = async () => (await call('/state', undefined, phoneIp))[1];
  async function untilFlight(want, label) {
    for (let i = 0; i < 60; i++) {
      const f = (await state()).flights.find(x => x.id === 'live-1@1');
      if (f && want(f)) return f;
      await wait(50);
    }
    assert.fail('flight never matched: ' + label + ' log=' + log);
  }
  async function untilId(id, want, label) {
    for (let i = 0; i < 60; i++) {
      const f = (await state()).flights.find(x => x.id === id);
      if (f && want(f)) return f;
      await wait(50);
    }
    assert.fail('flight never matched: ' + label + ' log=' + log);
  }
  return {home, start, stop, setTime, send, state, untilFlight, untilId, log: () => log};
}

async function live() {
  const req = request({host, port, path: '/live', localAddress: phoneIp});
  req.end();
  const [res] = await once(req, 'response');
  res.setTimeout(4000, () => req.destroy());
  const lines = createInterface({input: res})[Symbol.asyncIterator]();
  const nextFlights = async id => {
    for (;;) {
      const {value, done} = await lines.next(); assert.equal(done, false);
      if (!value.startsWith('data: ')) continue;
      assert.doesNotMatch(value, /private sample/);
      const event = JSON.parse(value.slice(6));
      if (event.flights?.some(x => x.id === id)) return event.flights;
    }
  };
  return {nextFlights, close: () => req.destroy()};
}

test('expired positive mirrors stay absent on cached reads, SSE updates, heartbeat and reconnect', async t => {
  const {home, start, stop, setTime, send, state, untilId} = tower(t);
  await start();
  // On restart the real clock will have passed the simulated expiry and future stamps.
  const now = Date.now() - 5000;
  await setTime(now);
  const paired = (id, tps, age, basis) => liveJob({id, airspeed: tps, speedBasis: 'decode', linesChanged: 9,
    airspeedSample: {tps, at: now - age, basis}});
  const waiting = paired('waiting', 160, 117000, 'decode'), landed = paired('landed', 160, 117000, 'decode');
  waiting.runs[0].status = 'waiting';
  Object.assign(landed.runs[0], {status: 'completed', done: agoIso(1)});
  const jobs = [paired('paired', 160, 117000, 'decode'), paired('stream', 80, 12000, 'stream'),
    paired('expired', 77, 120001, 'reply'), paired('old-stream', 50, 15001, 'stream'),
    paired('future', 160, -250, 'decode'), waiting, landed,
    liveJob({id: 'legacy', airspeed: 45, speedBasis: 'api'})];
  await send({v: 1, ok: true, jobs});
  await untilId('paired@1', f => f.airspeed === 160, 'paired measurement');
  const connection = await live();
  t.after(connection.close);
  const initial = await connection.nextFlights('paired@1');
  const find = (list, id) => list.find(f => f.id === id + '@1');
  const cleared = (list, id) => assert.deepEqual(keys(find(list, id)), ['linesChanged'], id);
  for (const id of ['paired', 'stream']) {
    const f = find(initial, id);
    assert.equal(f.airspeedSample.tps, f.airspeed);
    assert.equal(f.speedBasis, 'decode');
  }
  await setTime(now + 3001);
  const cached = (await state()).flights;
  await send({same: true});
  const delta = await connection.nextFlights('paired@1');
  const reload = await live();
  t.after(reload.close);
  const reconnected = await reload.nextFlights('paired@1');
  for (const list of [delta, cached, reconnected, (await state()).flights]) {
    cleared(list, 'paired');
    cleared(list, 'stream');
  }
  const db = new DatabaseSync(home + '/tower.db', {readOnly: true});
  try {
    const saved = JSON.parse(db.prepare("select report from machine where id='a'").get().report).jobs;
    for (const id of ['expired', 'old-stream', 'future']) {
      assert.deepEqual(keys(saved.find(j => j.id === id)), ['linesChanged']);
      cleared(initial, id);
      cleared(reconnected, id);
    }
  } finally { db.close(); }
  connection.close();
  reload.close();
  await stop();
  await start();
  const restarted = await live();
  t.after(restarted.close);
  const afterRestart = await restarted.nextFlights('paired@1');
  for (const list of [initial, cached, reconnected, afterRestart, (await state()).flights]) {
    cleared(list, 'future');
    const legacy = find(list, 'legacy');
    assert.deepEqual([legacy.airspeed, legacy.speedBasis], [45, 'api']);
    for (const id of ['waiting', 'landed']) {
      const f = find(list, id);
      assert.deepEqual([f.airspeed, f.speedReason, f.speedBasis, f.airspeedSample],
        [0, id === 'waiting' ? 'waiting' : undefined, undefined, undefined]);
    }
  }
  cleared(afterRestart, 'paired');
  cleared(afterRestart, 'stream');
});

test('quiet and failed reporters cannot leave a positive mirror in the snapshot cache', async t => {
  const {start, setTime, send, state, untilFlight} = tower(t);
  await start();
  const now = Date.now();
  const report = tps => send({v: 1, ok: true, jobs: [liveJob({airspeed: tps, speedBasis: 'decode',
    airspeedSample: {tps, at: now, basis: 'decode'}})]});
  await setTime(now);
  await report(160);
  await untilFlight(f => f.airspeedSample?.tps === 160, 'before quiet');
  await setTime(now + 45001);
  assert.deepEqual(keys((await state()).flights[0]), []);
  await report(80);
  await untilFlight(f => f.airspeedSample?.tps === 80, 'before failed report');
  await send({v: 1, ok: false, error: 'offline'});
  assert.deepEqual(keys((await state()).flights[0]), []);
  await send({same: true});
  assert.deepEqual(keys((await state()).flights[0]), []);
});

test('populated, updated, malformed, legacy, partial-cant, recovery, offline and stale readings through /report, /state and SSE', async t => {
  const {home, start, stop, setTime, send, state, untilFlight, untilId, log} = tower(t);
  await start();
  const now = Date.now(), sample = {tps: 32.75, at: now - 90000, basis: 'decode'};
  await setTime(now);
  await send({v: 1, ok: true, jobs: [liveJob({airspeed: 321, linesChanged: 1234, airspeedSample: {...sample, note: 'private sample'}})]});
  const first = await untilFlight(f => f.airspeed === 321, 'populated /state');
  assert.deepEqual([first.airspeed, first.linesChanged, first.speedReason, first.stale], [321, 1234, undefined, false]);
  assert.deepEqual(first.airspeedSample, sample);

  // SSE snapshot carries the same top-level names.
  const {nextFlights, close} = await live();
  try {
    const [f] = await nextFlights('live-1@1');
    assert.deepEqual([f.airspeed, f.linesChanged], [321, 1234], 'populated SSE');
    assert.deepEqual(f.airspeedSample, sample);

    // A new run of the same job and a different agent share one report.
    const old = {...liveJob({}).runs[0], status: 'completed', done: agoIso(2)};
    const runs = [old, {...old, n: 2, status: 'running', asked: agoIso(1), started: agoIso(1), done: null}];
    const recent = {tps: 20.5, at: now - 30000, basis: 'recent'};
    await send({v: 1, ok: true, jobs: [
      liveJob({runs, airspeed: 0, speedReason: 'tool', airspeedSample: {...recent, extra: 'private sample'}}),
      liveJob({id: 'other', airspeed: 7, airspeedSample: {...sample, tps: '7'}}),
      liveJob({id: 'future', airspeedSample: {...sample, at: now + 1}}),
      liveJob({id: 'old', airspeedSample: {...sample, at: now - 120001}}),
      liveJob({id: 'prior', runs, airspeedSample: sample}),
      liveJob({id: 'idle', airspeed: 0, speedReason: 'idle', airspeedSample: recent}),
      liveJob({id: 'waiting', runs: [{...old, status: 'waiting', done: null}], airspeedSample: sample})
    ]});
    const updates = await nextFlights('live-1@2');
    for (const list of [updates, (await state()).flights]) {
      const tool = list.find(x => x.id === 'live-1@2');
      assert.deepEqual([tool.airspeed, tool.speedReason, tool.airspeedSample], [0, 'tool', recent]);
      assert.equal(list.find(x => x.id === 'other@1').airspeed, 7);
      assert.deepEqual(list.filter(x => 'airspeedSample' in x).map(x => x.id), ['live-1@2']);
    }
    const stored = new DatabaseSync(home + '/tower.db', {readOnly: true});
    try {
      const report = stored.prepare("select report from machine where id='a'").get().report;
      assert.deepEqual(JSON.parse(report).jobs.slice(0, 4).map(j => j.airspeedSample), [recent, undefined, undefined, undefined]);
    } finally { stored.close(); }
    // Heartbeats keep the machine fresh but cannot retime a measurement.
    for (const elapsed of [30000, 60000, 90000]) {
      await setTime(now + elapsed);
      await send({same: true});
      assert.deepEqual((await state()).flights.find(x => x.id === 'live-1@2').airspeedSample, recent);
    }
    await setTime(now + 90001);
    const expired = (await state()).flights.find(x => x.id === 'live-1@2');
    assert.deepEqual([expired.airspeedSample, expired.speedReason, expired.stale], [undefined, 'tool', false]);
    await send({same: true});
    const cleared = (await nextFlights('live-1@2')).find(x => x.id === 'live-1@2');
    assert.deepEqual([cleared.airspeedSample, cleared.speedReason, cleared.stale], [undefined, 'tool', false]);
  } finally { close(); }

  await send({v: 1, ok: true, jobs: [liveJob({airspeed: 321, linesChanged: 1234, speedBasis: 'decode'})]});
  const decoded = await untilFlight(f => f.speedBasis === 'decode', 'speed basis /state');
  assert.equal(decoded.airspeed, 321);
  assert.equal('airspeedSample' in decoded, false);
  await send({v: 1, ok: true, jobs: [liveJob({airspeed: 188, linesChanged: 1234, speedBasis: 'api'})]});
  const basisUpdated = await untilFlight(f => f.speedBasis === 'api', 'updated speed basis /state');
  assert.equal(basisUpdated.airspeed, 188);

  await send({v: 1, ok: true, jobs: [liveJob({airspeed: 0, linesChanged: 2000, speedReason: 'tests', speedBasis: 'api'})]});
  const updated = await untilFlight(f => f.linesChanged === 2000, 'updated /state');
  assert.deepEqual([updated.airspeed, updated.speedReason, updated.speedBasis], [0, 'tests', undefined]);

  // Malformed, huge and free-text values are dropped independently; nothing private leaks.
  await send({v: 1, ok: true, jobs: [liveJob({airspeed: 42, linesChanged: 100000001, speedReason: 'a private reason', other: 'private'})]});
  const cleaned = await untilFlight(f => f.airspeed === 42, 'cleaned /state');
  assert.deepEqual([cleaned.linesChanged, cleaned.speedReason, cleaned.speedBasis], [undefined, undefined, undefined]);
  assert.doesNotMatch(JSON.stringify(await state()), /a private reason|\"other\"/);
  await send({v: 1, ok: true, jobs: [liveJob({airspeed: 43, speedBasis: 'a private basis'})]});
  const badBasis = await untilFlight(f => f.airspeed === 43, 'invalid speed basis dropped');
  assert.equal(badBasis.speedBasis, undefined);
  assert.doesNotMatch(JSON.stringify(await state()), /a private basis/);

  await send({v: 1, ok: true, jobs: [liveJob({airspeed: 'fast', linesChanged: 77})]});
  const independent = await untilFlight(f => f.linesChanged === 77, 'independent fields');
  assert.equal(independent.airspeed, undefined);

  // An old reporter that knows none of these fields leaves the flight bare.
  await send({v: 1, ok: true, jobs: [liveJob({})]});
  const legacy = await untilFlight(f => !('airspeed' in f) && !('linesChanged' in f), 'legacy report');
  assert.deepEqual(keys(legacy), []);

  // Same machine, one standalone source unreadable: its kept jobs lose their
  // readings, while T3 and the other standalone source keep theirs.
  const fresh = {tps: 44.5, at: now, basis: 'visible'};
  const trio = (claudeAir, codexAir) => [
    liveJob({airspeed: 11, linesChanged: 100}),
    {...liveJob({airspeed: claudeAir, linesChanged: 200, airspeedSample: fresh}), id: 'claude-1', via: 'claude'},
    {...liveJob({airspeed: codexAir, linesChanged: 300}), id: 'codex-1', via: 'codex', app: 'codex'}
  ];
  await send({v: 1, ok: true, cant: ['Claude'], jobs: trio(22, 33)});
  const partialClaude = await untilId('claude-1@1', f => !('airspeed' in f), 'cant Claude hides Claude readings');
  assert.deepEqual(keys(partialClaude), []);
  assert.equal((await untilId('codex-1@1', f => f.airspeed === 33, 'Codex unaffected by Claude cant')).linesChanged, 300);
  assert.equal((await untilFlight(f => f.airspeed === 11, 'T3 unaffected by Claude cant')).linesChanged, 100);

  await send({v: 1, ok: true, cant: ['Codex'], jobs: trio(44, 33)});
  const partialCodex = await untilId('codex-1@1', f => !('airspeed' in f), 'cant Codex hides Codex readings');
  assert.deepEqual(keys(partialCodex), []);
  const claude = await untilId('claude-1@1', f => f.airspeed === 44, 'Claude unaffected by Codex cant');
  assert.equal(claude.linesChanged, 200);
  assert.deepEqual(claude.airspeedSample, fresh);
  assert.deepEqual((await state()).flights.filter(f => f.airspeedSample).map(f => f.id), ['claude-1@1']);
  assert.equal((await untilFlight(f => f.airspeed === 11, 'T3 unaffected by Codex cant')).linesChanged, 100);

  await send({v: 1, ok: true, cant: ['Claude Code'], jobs: trio(44, 66)});
  assert.deepEqual(keys(await untilId('claude-1@1', f => !('airspeed' in f), 'cant Claude Code alias hides Claude readings')), []);
  assert.equal((await untilId('codex-1@1', f => f.airspeed === 66, 'Codex still fresh under Claude Code cant')).linesChanged, 300);

  // Recovery on the same machine: readings come back with the fresh report.
  await send({v: 1, ok: true, cant: [], jobs: trio(55, 77)});
  assert.equal((await untilId('claude-1@1', f => f.airspeed === 55, 'Claude recovery')).linesChanged, 200);
  assert.equal((await untilId('codex-1@1', f => f.airspeed === 77, 'Codex recovery')).linesChanged, 300);
  assert.equal((await untilFlight(f => f.airspeed === 11, 'T3 still present after recovery')).linesChanged, 100);
  await send({v: 1, ok: true, jobs: [liveJob({})]});

  // Offline trouble: the retained readings must not be shown as live.
  await send({v: 1, ok: true, jobs: [liveJob({airspeed: 55, linesChanged: 66, speedBasis: 'reply', airspeedSample: fresh})]});
  assert.deepEqual((await untilFlight(f => f.airspeed === 55 && f.speedBasis === 'reply', 'before offline')).airspeedSample, fresh);
  await send({v: 1, ok: false, error: 'offline'});
  const offline = await untilFlight(f => !('airspeed' in f), 'offline readings excluded');
  assert.deepEqual(keys(offline), []);

  // Retained across a restart, but a machine quiet past the tower cutoff is stale and bare.
  await send({v: 1, ok: true, jobs: [liveJob({airspeed: 55, linesChanged: 66, airspeedSample: fresh})]});
  assert.deepEqual((await untilFlight(f => f.airspeed === 55, 'before restart')).airspeedSample, fresh);
  await stop();
  const db = new DatabaseSync(home + '/tower.db');
  db.prepare('update machine set heard=? where id=?').run(Date.now() - 45001, 'a');
  db.close();
  await start();
  const stale = await untilFlight(f => f.stale === true, 'stale flight retained');
  assert.deepEqual(keys(stale), []);
  await stop();
  assert.equal(log(), '');
});
