// Synthetic evidence only. No reporter process, agents, GitHub or live tower.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {request} from 'node:http';
import {createInterface} from 'node:readline';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {flights} from '../flights.js';
import {evidence} from '../luggage.js';
import {cleanupQueue} from '../cleanup.js';

const now = Date.now(), ago = m => now - m * 60000, iso = m => new Date(ago(m)).toISOString();
const token = n => n.toString(16).padStart(32, 'a'), pick = n => ({flight: 'task-' + n + '@1', token: token(n)});
const url = 'https://app.t3.codes/threads/env-1/mcp%3Alaunch%3Aabc';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const work = n => ({repo: 'x/repo', branch: 'branch-' + n, dir: 'private-dir-' + n, place: 'private-place', files: [], base: iso(20),
  luggage: {tree: 'tree', first: ago(9), checked: ago(.1), dirty: ['file'], commits: [], cleanup: token(n)}});
const job = (n, extra = {}) => ({id: 'task-' + n, via: 't3', title: 'test', repo: 'x/repo', work: [work(n)], prs: [],
  runs: [{n: 1, status: 'completed', asked: iso(20), started: iso(20), done: iso(10)}], ...extra});
const active = n => job(n, {runs: [{n: 1, status: 'running', asked: iso(15), started: iso(15)}]});
const report = jobs => ({v: 1, ok: true, jobs});
const same = {v: 1, same: true};

function setup(t, jobs = [job(1)]) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const reports = {a: report(jobs), b: report([])}, prs = new Map();
  const machines = {a: {ok: true, heard: now}, b: {ok: true, heard: now}};
  const reopen = () => cleanupQueue(db, {reports, machines, prs, quiet: 45000, visible: at => flights(reports, prs, at)});
  const queue = reopen();
  const bags = (at = now) => [...queue.current(at).bags.values()].flat();
  return {db, ...queue, reopen, reports, machines, prs, bags, ask: (n = 1) => queue.request('phone', pick(n), now)};
}

test('wire tokens are strict and never part of ordinary luggage', t => {
  for (const cleanup of [token(1).toUpperCase(), token(1) + '\n', token(1).slice(1), [token(1)], 42, null, {}])
    assert.equal(evidence({...work(1).luggage, cleanup}).luggage.cleanup, undefined);
  assert.equal(evidence(work(1).luggage).luggage.cleanup, token(1));
  const q = setup(t, [job(1, {via: 'claude'}), job(2, {via: 'codex'}), job(3, {via: 'unknown'}),
    job(4, {work: [{...work(4), historical: true}]}), job(5, {work: [{...work(5), dir: null}]})]);
  assert.equal(q.bags().length, 5);
  assert.ok(q.bags().every(b => !b.cleanup));
  for (let i = 1; i <= 5; i++) assert.ok(q.ask(i).error);
});

test('ownership, parent, job, evidence, duplicates and age are rechecked at both boundaries', t => {
  const changes = [
    q => { q.machines.a.heard = ago(1); },
    q => { q.machines.a.cant = ['Codex']; },
    q => { q.machines.a.ok = false; },
    q => { q.reports.a.jobs.push({...active(2), work: [{...work(1), luggage: undefined}]}); },
    q => { q.reports.a.jobs.push(active(2)); Object.assign(q.reports.a.jobs[0], {parent: 'task-2', subagent: true}); },
    q => { Object.assign(q.reports.a.jobs[0], {parent: 'missing', subagent: true}); },
    q => { q.reports.a.jobs[0].work[0].luggage.checked = ago(4); },
    q => { q.reports.a.jobs[0].work[0].luggage.cleanup = token(2); },
    q => { q.reports.a.jobs[0].work[0].luggage.dirty = []; Object.assign(q.reports.a.jobs[0].work[0].luggage, {commits: ['abcdef123456']}); },
    q => { q.reports.a.jobs[0].work.push({...work(1), dir: 'another'}); },
    q => { q.reports.b.jobs.push(job(1, {work: [work(2)]})); },
    q => { q.reports.b.jobs.push(job(2, {work: [work(1)]})); },
    q => { q.reports.a.jobs = [active(1)]; },
    q => { q.reports.a.jobs = []; }
  ];
  for (const change of changes) {
    const before = setup(t), after = setup(t);
    change(before);
    assert.ok(before.ask().error, String(change));
    assert.deepEqual(after.ask(), {ok: true});
    change(after);
    assert.deepEqual(after.collect('a', now), {}, String(change));
    after.reports.a.jobs = [job(1)];
    assert.deepEqual(after.collect('a', now), {});
  }
});

test('a queued request cannot move to another checkout, machine or job even with the same token', t => {
  for (const change of [
    q => { q.reports.a.jobs[0].work[0].dir = 'different'; },
    q => { q.reports.a.jobs[0].work[0].luggage.dirty = ['changed']; },
    q => { q.reports.a.jobs[0].id = 'different'; },
    q => { q.reports.b.jobs = q.reports.a.jobs; q.reports.a.jobs = []; }
  ]) {
    const q = setup(t);
    q.ask(); change(q);
    assert.deepEqual(q.collect('a', now), {});
    assert.deepEqual(q.collect('b', now), {});
    assert.ok(q.bags().every(b => !b.cleanup));
  }
});

test('a push after the click can cover the last unpushed commit', t => {
  const j = job(1);
  Object.assign(j.work[0].luggage, {dirty: [], commits: ['abcdef123456'], committed: ago(14), fetched: ago(9)});
  const q = setup(t, [j]);
  assert.deepEqual(q.ask(), {ok: true});
  q.prs.set('p', {repo: 'x/repo', branch: 'branch-1', pushed: iso(3), draft: true});
  assert.deepEqual(q.collect('a', now), {});
});

test('only the delivering machine can settle a timeout, once, without another launch', t => {
  const q = setup(t, [job(1), job(2), job(3)]);
  for (const n of [1, 2, 3]) q.ask(n);
  const pickup = now + 119000, late = now + 121000;
  q.machines.a.heard = pickup;
  const [one, two, three] = q.collect('a', pickup).cleanups;
  assert.equal(one.expires, now + 120000);
  q.results('a', [{id: three.id, state: 'unknown'}], pickup);
  assert.deepEqual(q.bags(late).map(b => b.cleanup.state), ['unknown', 'unknown', 'unknown']);
  const results = [{id: one.id, state: 'started', url}, {id: two.id, state: 'failed'}, {id: three.id, state: 'started', url}];
  q.results('b', results, late);
  assert.deepEqual(q.bags(late).map(b => b.cleanup.state), ['unknown', 'unknown', 'unknown']);
  q.results('a', results, late);
  q.results('a', [{id: one.id, state: 'failed'}, {id: two.id, state: 'started', url}], late + 1);
  assert.deepEqual(q.bags(late + 1).map(b => b.cleanup), [
    {token: token(1), state: 'started', url}, {token: token(2), state: 'failed'}, {token: token(3), state: 'unknown'}
  ]);
  assert.deepEqual(q.collect('a', late + 2), {});
  for (const n of [1, 2, 3]) assert.ok(q.request('phone', pick(n), late + 2).error);
});

test('only a new click on the same recovered evidence can replace a never-delivered attempt', t => {
  for (const reason of ['quiet', 'cant', 'expired']) {
    const q = setup(t);
    q.ask();
    const at = now + (reason === 'expired' ? 120000 : 46000);
    if (reason !== 'quiet') q.machines.a.heard = at;
    if (reason === 'cant') q.machines.a.cant = ['Codex'];
    assert.deepEqual(q.collect('a', at), {});
    const first = q.db.prepare('select * from cleanup').get();
    assert.equal(first.state, 'failed');
    assert.equal(first.sent, null);
    q.results('a', [{id: first.id, state: 'started', url}], at + 1);
    Object.assign(q.machines.a, {cant: [], heard: at + 1});
    const w = q.reports.a.jobs[0].work[0];
    w.luggage.first = ago(2); // a transient Git failure restarted the observation period
    w.luggage.checked = at + 1;
    w.dir = 'changed';
    assert.ok(q.request('phone', pick(1), at + 1).error);
    w.dir = work(1).dir;
    assert.deepEqual(q.bags(at + 1)[0].cleanup, {token: token(1), state: 'ready'});
    assert.deepEqual(q.collect('a', at + 1), {});
    assert.deepEqual(q.request('tablet', {items: [pick(1)]}, at + 2, true), {ok: true, queued: 1, skipped: 0});
    assert.ok(q.request('phone', pick(1), at + 3).error);
    const [second] = q.collect('a', at + 4).cleanups;
    assert.notEqual(second.id, first.id);
    assert.deepEqual(q.collect('a', at + 5), {});
    const rows = q.db.prepare('select * from cleanup order by rowid').all();
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], first);
    assert.equal(rows[1].device, 'tablet');
    assert.equal(rows[1].sent, at + 4);
  }
});

test('unchanged local evidence keeps its thread through a new observation and push coverage', t => {
  const j = job(1), bag = j.work[0].luggage;
  Object.assign(bag, {commits: ['abcdef123456'], committed: ago(14), fetched: ago(9)});
  const q = setup(t, [j]);
  q.ask();
  const [{id}] = q.collect('a', now).cleanups;
  q.results('a', [{id, state: 'started', url}], now);
  bag.first = ago(2);
  const started = {token: token(1), state: 'started', url};
  assert.deepEqual(q.bags()[0].cleanup, started);
  q.prs.set('p', {repo: 'x/repo', branch: 'branch-1', pushed: iso(3), draft: true});
  assert.deepEqual(q.bags()[0].commits, []);
  assert.deepEqual(q.bags()[0].cleanup, started);
  assert.ok(q.ask().error);
  bag.commits = ['123456abcdef'];
  assert.equal(q.bags()[0].cleanup, undefined);
});

test('upgrading a unique-token queue retains the audit and protects sent requests through restarts', t => {
  const q = setup(t, [job(1), job(2)]);
  q.ask(1);
  q.collect('a', now);
  q.ask(2);
  q.cancelPending('a', now + 1);
  const audit = () => q.db.prepare('select * from cleanup order by rowid').all(), before = audit();
  q.db.exec(`alter table cleanup rename to source;
    create table cleanup(
      id text primary key, token text unique not null, flight text, machine text, job text, evidence text,
      device text, at integer, expires integer, state text, sent integer, done integer, url text, batch text);
    insert into cleanup select * from source; drop table source;
    create index cleanup_pending on cleanup(machine) where state='queued'`);
  const upgraded = q.reopen();
  assert.deepEqual(audit(), before);
  assert.deepEqual(upgraded.request('phone', {items: [pick(1), pick(2)]}, now + 2, true), {ok: true, queued: 1, skipped: 1});
  const restarted = q.reopen();
  const {cleanups} = restarted.collect('a', now + 3);
  assert.deepEqual(cleanups.map(r => r.job), ['task-2']);
  assert.deepEqual(q.reopen().collect('a', now + 4), {});
  assert.equal(audit().length, 3);
  assert.deepEqual(audit().slice(0, 2), before);
});

test('a 96-item batch stays together, excludes new arrivals and settles independently', t => {
  const jobs = Array.from({length: 48}, (_, i) => job(i + 1, {project: 'project-' + i % 3, work: [work(i + 1), work(i + 49)]}));
  const q = setup(t, jobs), items = jobs.flatMap(j => j.work.map(w => ({flight: j.id + '@1', token: w.luggage.cleanup})));
  q.reports.b.jobs.push(job(200));
  items.push(pick(200), pick(1), pick(201));
  assert.deepEqual(q.request('phone', {items}, now, true), {ok: true, queued: 97, skipped: 2});
  assert.ok(q.request('phone', {items}, now, true).error);
  q.reports.a.jobs.push(job(201));
  assert.ok(q.ask(201).error);
  const rows = q.collect('a', now).cleanups, [{batch}] = q.collect('b', now).cleanups;
  assert.match(batch, uuid);
  assert.equal(rows.length, 96);
  assert.equal(new Set(rows.map(r => r.id)).size, 96);
  assert.ok(rows.every(r => r.batch === batch && r.expires > now + 120000 && r.token !== token(201)));
  assert.deepEqual(q.collect('a', now), {});
  const states = ['failed', 'unknown', 'started'];
  q.results('a', rows.map(({id}, i) => ({id, state: states[i % 3], url})), now);
  assert.deepEqual(q.bags().slice(0, 96).map(b => b.cleanup.state), rows.map((_, i) => states[i % 3]));
  assert.deepEqual(q.ask(201), {ok: true});
});

test('bad links and arbitrary result text never reach the dashboard', t => {
  for (const bad of ['javascript:x', url + '?secret', url + '#fragment', url + '/more', url + '%2F', url + '\n',
    'https://app.t3.codes/threads/a/..', 'https://app.t3.codes@example.org/threads/a/b', 'http://app.t3.codes/threads/a/b', [url]]) {
    const q = setup(t);
    q.ask();
    const [{id}] = q.collect('a', now).cleanups;
    q.results('a', [{id, state: 'started', url: bad, output: 'private'}], now);
    assert.deepEqual(q.bags()[0].cleanup, {token: token(1), state: 'started'});
    assert.equal(q.db.prepare('select url from cleanup').get().url, null);
  }
});

const host = '127.0.0.1', port = 26342, a = '127.0.0.2', b = '127.0.0.3', phone = '127.0.0.9';
const own = {origin: 'http://' + host + ':' + port, 'content-type': 'application/json'};
function call(path, body, from = phone, headers = own) {
  return new Promise((resolve, reject) => {
    const req = request({host, port, path, method: body === undefined ? 'GET' : 'POST', localAddress: from, headers}, res => {
      let raw = '';
      res.on('data', chunk => raw += chunk);
      res.on('end', () => resolve([res.statusCode, res.headers['content-type'].startsWith('application/json') ? JSON.parse(raw) : raw]));
    });
    req.on('error', reject);
    req.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
}
const send = async (body, from = a) => {
  const [status, data] = await call('/report', body, from);
  assert.equal(status, 200);
  return data;
};
const state = async () => (await call('/state'))[1].flights;
const bag = (flights, n) => flights.find(f => f.id === pick(n).flight)?.luggage?.[0];
async function until(n, wanted) {
  for (let i = 0; i < 50; i++) {
    const seen = bag(await state(), n);
    if (seen && seen.cleanup?.state === wanted) return seen;
    await wait(40);
  }
  assert.fail('Missing state ' + wanted + ' for ' + n);
}
async function tower(t) {
  const home = mkdtempSync(tmpdir() + '/ctc-cleanup-'), config = home + '/config.json';
  let child, log = '';
  const stop = async () => {
    if (child?.exitCode === null) { child.kill(); await once(child, 'exit'); }
    assert.equal(log, '');
  };
  t.after(async () => { try { await stop(); } finally { rmSync(home, {recursive: true, force: true}); } });
  async function start(cleanup) {
    await stop();
    writeFileSync(config, JSON.stringify({address: host, names: [], port, self: 'local', cleanup,
      machines: {local: {name: 'Tower', ips: []}, a: {name: 'A', ips: [a]}, b: {name: 'B', ips: [b]}},
      viewers: {phone: [phone], both: [b]}}));
    child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {cwd: import.meta.dirname + '/..',
      env: {HOME: home, MEISTERMOTO_CONFIG: config, MEISTERMOTO_LOCAL: '1', MEISTERMOTO_NO_GITHUB: '1', MEISTERMOTO_DATA: home}});
    child.stderr.on('data', chunk => log += chunk);
    await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw Error(log); })]);
  }
  return {start, stop, home};
}

test('the offline tower restricts both routes to a same-origin viewer and an exact selection', async t => {
  const {start} = await tower(t);
  const routes = [['/cleanup', pick(1)], ['/cleanup-all', {items: [pick(1)]}]];
  await start('true'); // only the literal boolean opts in
  await send(report([job(1)]));
  await until(1, undefined);
  for (const [path, body] of routes) assert.equal((await call(path, body))[0], 403);
  await start(true);
  await send(report([job(1), job(2, {via: 'codex'}), job(3, {via: 'unknown'}), job(4, {via: undefined}),
    job(5, {work: [{...work(5), luggage: {...work(5).luggage, cleanup: 'invalid'}}]})]));
  await until(5, undefined);
  assert.deepEqual((await until(1, 'ready')).cleanup, {token: token(1), state: 'ready'});
  const flights = await state();
  for (const n of [2, 3, 4, 5]) assert.equal(bag(flights, n).cleanup, undefined);
  assert.doesNotMatch(JSON.stringify(flights), /private-place|private-dir/);
  for (const [path, body] of routes) {
    for (const from of [host, a, b, '127.0.0.8']) assert.equal((await call(path, body, from))[0], 403);
    for (const h of [{}, {...own, origin: 'https://127.0.0.1:' + port}, {...own, origin: 'http://elsewhere'},
      {...own, 'content-type': 'text/plain'}, {...own, 'content-type': 'application/json-patch+json'}])
      assert.equal((await call(path, body, phone, h))[0], 403);
    assert.equal((await call(path + '?job=other', body))[0], 403);
    for (const bad of ['invalid JSON', null, [], {}, {...body, machine: 'a'}, {...body, prompt: 'go'}, {...body, project: 'x'}, {...body, path: '/'}])
      assert.equal((await call(path, bad))[0], 409);
  }
  for (const bad of [{...pick(1), token: [token(1)]}, {...pick(1), token: token(1).toUpperCase()}, {...pick(1), flight: 'other'}, pick(3)]) {
    assert.equal((await call('/cleanup', bad))[0], 409);
    assert.equal((await call('/cleanup-all', {items: [bad]}))[0], 409);
  }
  for (const items of [[], [pick(1), {...pick(1), prompt: 'go'}], Array(4097).fill(pick(1))])
    assert.equal((await call('/cleanup-all', {items}))[0], 409);
  assert.deepEqual(await send(same), {again: false, answers: []});
  assert.equal((await call('/report', same, phone))[0], 403);
  await send({...report([job(1)]), cant: ['Codex']});
  await start(true);
  assert.equal((await call('/cleanup', pick(1)))[0], 409);
  await send(report([job(1)]));
  await send({v: 1, ok: false, error: 'offline'});
  await start(true);
  assert.deepEqual(await send(same), {again: true, answers: []});
  assert.equal((await call('/cleanup', pick(1)))[0], 409);
});

test('click, restart, one collection, machine-bound results and durable audit', async t => {
  const {start, stop, home} = await tower(t);
  await start(true);
  const jobs = [job(1), job(2), job(3), job(4)];
  await send(report(jobs));
  await until(1, 'ready');
  const clicks = await Promise.all([call('/cleanup', pick(1)), call('/cleanup', pick(1))]);
  assert.deepEqual(clicks.map(r => r[0]).sort(), [200, 409]);
  assert.deepEqual(clicks.find(r => r[0] === 200)[1], {ok: true});
  await until(1, 'queued');
  const items = [pick(1), pick(2), pick(2), pick(3), pick(9)];
  assert.deepEqual(await call('/cleanup-all', {items}), [200, {ok: true, queued: 2, skipped: 3}]);
  assert.equal((await call('/cleanup-all', {items}))[0], 409);
  await start(true);
  assert.deepEqual(await send(report([]), b), {answers: []});
  const {cleanups} = await send(same);
  assert.equal(cleanups.length, 3);
  const [one, two, three] = cleanups;
  assert.deepEqual(Object.keys(one).sort(), ['expires', 'id', 'job', 'token']);
  assert.match(one.id, uuid);
  assert.equal(one.job, 'task-1');
  assert.equal(one.token, token(1));
  assert.ok(one.expires > Date.now());
  assert.match(two.batch, uuid);
  assert.equal(three.batch, two.batch);
  await start(true);
  const result = {id: one.id, state: 'started', url, output: 'private-output'};
  await send({...same, cleanupResults: [result]}, b);
  assert.deepEqual(await send({...same, cleanupResults: [{...result, state: 'fixed'}]}), {again: false, answers: []});
  assert.equal((await until(1, 'queued')).cleanup.url, undefined);
  assert.deepEqual(await send({...same, cleanupResults: [result, {id: two.id, state: 'unknown'}]}), {again: false, answers: []});
  await send({...report(jobs), cleanupResults: [{id: one.id, state: 'failed'}, {id: three.id, state: 'failed', error: 'private-error'}]});
  await until(3, 'failed');
  assert.deepEqual((await until(1, 'started')).cleanup, {token: token(1), state: 'started', url});
  await until(2, 'unknown');
  assert.doesNotMatch(JSON.stringify(await state()), /private-|phone|batch/);
  assert.equal((await call('/cleanup', pick(1)))[0], 409);
  assert.equal((await call('/cleanup', pick(4)))[0], 200);
  assert.deepEqual(await send(report(jobs.slice(0, 3))), {answers: []});
  assert.deepEqual(await send(report(jobs)), {answers: []});
  await until(4, 'ready');
  await stop();
  const db = new DatabaseSync(home + '/tower.db', {readOnly: true});
  try {
    const rows = db.prepare('select * from cleanup order by rowid').all();
    assert.equal(rows.length, 4);
    assert.ok(rows.every(r => r.device === 'phone' && r.at >= now && r.done && r.machine === 'a'));
    assert.equal(rows[3].sent, null);
    assert.doesNotMatch(JSON.stringify(rows), /private-/);
  } finally { db.close(); }
});

test('an unhealthy report can acknowledge delivered work but cannot collect or revive pending work', async t => {
  const {start} = await tower(t);
  await start(true);
  const full = report([job(1), job(2)]);
  await send(full);
  assert.equal((await call('/cleanup', pick(1)))[0], 200);
  const [{id}] = (await send(same)).cleanups;
  assert.equal((await call('/cleanup', pick(2)))[0], 200);
  assert.deepEqual(await send({v: 1, ok: false, cleanupResults: [{id, state: 'started', url}]}), {});
  assert.deepEqual(await send(full), {answers: []});
  await start(true);
  assert.deepEqual((await until(1, 'started')).cleanup, {token: token(1), state: 'started', url});
  await until(2, 'ready');
  assert.equal((await call('/cleanup', pick(1)))[0], 409);
  assert.equal((await call('/cleanup', pick(2)))[0], 200);
  const {cleanups} = await send(same);
  assert.deepEqual(cleanups.map(c => c.token), [token(2)]);
});

test('live updates and a partial batch on a full report coexist with ordinary answers', async t => {
  const {start} = await tower(t);
  await start(true);
  const question = {...active(3), via: 'codex', work: [], ask: {id: 'q', since: iso(1), kind: 'user_input', can: true, qs: [{text: 'Where?'}]}};
  await send(report([job(1), job(2), question]));
  await until(1, 'ready');
  const req = request({host, port, path: '/live', localAddress: phone});
  req.setTimeout(3000, () => req.destroy());
  req.end();
  const [input] = await once(req, 'response');
  const events = createInterface({input})[Symbol.asyncIterator]();
  async function update() {
    for (;;) {
      const {done, value} = await events.next();
      assert.equal(done, false);
      if (value.startsWith('data: ')) return JSON.parse(value.slice(6));
    }
  }
  try {
    const initial = await update();
    assert.equal(initial.may, true);
    assert.equal(bag(initial.flights, 1).cleanup.state, 'ready');
    assert.equal((await call('/cleanup-all', {items: [pick(1), pick(2)]}))[0], 200);
    assert.equal(bag((await update()).flights, 1).cleanup.state, 'queued');
    assert.equal((await call('/answer', {flight: pick(3).flight, ask: 'q', answers: [{say: 'here'}]}))[0], 200);
    assert.equal((await call('/mark', {ids: [], useful: true}))[0], 409);
    const {answers, cleanups} = await send(report([job(1), job(4), question]));
    assert.equal(answers[0].job, question.id);
    assert.equal(cleanups.length, 1);
    assert.equal(cleanups[0].job, 'task-1');
    assert.match(cleanups[0].batch, uuid);
    await send({...same, results: [{id: answers[0].id, ok: true}], cleanupResults: [{id: cleanups[0].id, state: 'started', url}]});
    await until(1, 'started');
    assert.equal((await until(4, 'ready')).cleanup.token, token(4));
    assert.deepEqual(await send(same), {again: false, answers: []});
  } finally { req.destroy(); }
});
