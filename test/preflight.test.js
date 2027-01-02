import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, rmSync, readdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {DatabaseSync} from 'node:sqlite';
import {snapshot} from '../preflight-snapshot.js';

const program = join(import.meta.dirname, '../preflight.js');
const project = 'acme/the_shop', other = 'acme/theXshop', secret = 'PRIVATE-CONTENT';
const now = Date.now(), at = minutes => new Date(now - minutes * 60000).toISOString();
const run = (n = 1, status = 'running') => ({n, status, asked: at(10), started: at(10), done: status === 'running' ? null : at(1)});
const work = (files, branch = 'topic', repo = project) => ({repo, files, branch, dir: secret, place: secret, base: at(15)});
const job = (id, files, more) => ({id, repo: project, title: secret, ask: {text: secret}, runs: [run()],
  heads: [], prs: [], work: [work(files)], ...more});
const pr = (number, files, more) => ({number, key: project + '#' + number, repo: project,
  created: at(8), closed: null, merged: null, branch: 'pr-' + number, draft: false, title: secret, files, ...more});
const plan = (...paths) => ({plans: [{id: 'one', paths}]});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ctc-preflight-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, 'tower #1.db');
  const env = {PATH: process.env.PATH, HOME: dir, CTC_PREFLIGHT_DB: file, CTC_PREFLIGHT_PROJECT: project.toUpperCase()};
  function publish({machines = [], pulls = [], flights = []} = {}) {
    const next = file + '.next', db = new DatabaseSync(next);
    db.exec(`pragma journal_mode=delete;
      create table machine(id text primary key, heard integer, report text);
      create table pull(key text primary key, json text, updated integer);
      create table flight(id text primary key, machine text, json text);
      create table answer(body text); insert into answer values('${secret}');`);
    for (const [id, jobs, heard = now] of machines)
      db.prepare('insert into machine values(?,?,?)').run(id, heard, JSON.stringify({ok: true, jobs, fuel: [secret]}));
    for (const [p, updated = now] of pulls) db.prepare('insert into pull values(?,?,?)').run(p.key, JSON.stringify(p), updated);
    for (const [id, machine, cs] of flights)
      db.prepare('insert into flight values(?,?,?)').run(id, machine, JSON.stringify({id, cs, n: secret, ask: secret, told: [secret]}));
    db.close();
    renameSync(next, file);
  }
  const check = (args, flags = []) => {
    const r = spawnSync(process.execPath, [...flags, program, '--check', JSON.stringify(args)], {env, cwd: dir, encoding: 'utf8'});
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.stdout.includes(secret));
    return JSON.parse(r.stdout);
  };
  return {dir, env, file, publish, check};
}

test('one scoped result per file combines planned, current, quiet and draft evidence with the right callsigns', t => {
  const {publish, check, dir, file} = fixture(t);
  publish({
    machines: [
      ['desk', [
        job('a', [], {prs: [project + '#7'], work: [work(['x.ts', 'x.ts', 'unrelated.ts']), work(['x.ts']), work(['other.ts'], 'q', other)]}),
        job('done', ['done.ts'], {runs: [run(1, 'completed')]}),
        job('foreign', [], {repo: other, heads: ['pr-9'], work: [work(['x.ts'], 'pr-9', other)]})
      ]],
      ['lap', [job('b', ['x.ts'], {repo: other, runs: [run(1, 'completed'), run(2)]})], now - 60000]
    ],
    flights: [['a@1', 'desk', 'DE 100'], ['b@2', 'lap', 'LA 213B'], ['foreign@1', 'desk', 'DE 999']],
    pulls: [[pr(7, ['x.ts', 'x.ts'], {draft: true, branch: 'topic'})], [pr(8, ['closed.ts'], {closed: at(2)})],
      [pr(9, ['docs.md']), now - 600000], [pr(10, ['merged.ts'], {merged: at(2)})],
      [pr(11, ['x.ts'], {repo: other, key: other + '#11'})]]
  });
  const before = readFileSync(file);
  const result = check({plans: [{id: 'a', paths: ['x.ts', 'x.ts', 'other.ts', 'done.ts', 'closed.ts', 'merged.ts', 'docs.md']},
    {id: 'b', paths: ['x.ts']}]});
  assert.equal(result.project, project);
  assert.equal(result.snapshot, 'read');
  assert.ok(result.warnings.includes('reporter_quiet') && result.warnings.includes('old_pull_cache'));
  assert.deepEqual(result.matches.map(m => m.path), ['x.ts', 'docs.md']);
  assert.ok(!JSON.stringify(result).includes('unrelated.ts'));
  const [x, doc] = result.matches;
  assert.equal(x.type, 'same_file');
  assert.deepEqual(x.sources.map(s => s.kind), ['plan', 'plan', 'edit', 'edit', 'open_pr']);
  const [, , a, b, draft] = x.sources;
  assert.deepEqual([a.machine, a.callsign, a.freshness], ['desk', 'DE 100', 'recent']);
  assert.deepEqual([b.machine, b.callsign, b.freshness], ['lap', 'LA 213B', 'stale']);
  assert.ok(b.ageMs >= 60000);
  assert.equal(draft.number, 7);
  assert.equal(draft.draft, true);
  assert.equal(draft.callsign, 'DE 100');
  assert.deepEqual(draft.owners.map(o => [o.callsign, o.via]), [['DE 100', 'reported']]);
  const unowned = doc.sources.at(-1);
  assert.deepEqual([unowned.callsign, unowned.freshness, unowned.owners], ['PR 9', 'stale', []]);
  assert.deepEqual(readFileSync(file), before);
  assert.deepEqual(readdirSync(dir), ['tower #1.db']);
});

test('bounded output explicitly flags omitted matches and unreliable timestamps', t => {
  const {publish, check} = fixture(t);
  const files = Array.from({length: 120}, (_, i) => 'file-' + i);
  publish({machines: [['desk', [job('a', files)], now + 600000]], flights: [['a@1', 'desk', 'DE 123']]});
  const result = check({plans: [0, 40, 80].map(i => ({id: 'p' + i, paths: files.slice(i, i + 40)}))});
  assert.equal(result.matches.length, 100);
  assert.ok(result.warnings.includes('matches_limited'));
  assert.equal(result.matches[0].sources[1].freshness, 'unknown');
  assert.equal(result.matches[0].sources[1].ageMs, null);
});

test('resumed flights, PR-only ownership, branch hints, missing signs and truncated paths', t => {
  const {publish, check} = fixture(t);
  publish({machines: [['studio', [
    job('restart', ['new.ts'], {runs: [run(1, 'completed'), run(2)], prs: [project + '#1']}),
    job('owner', ['finished.ts'], {runs: [run(1, 'completed')], heads: ['pr-2']}),
    job('unsigned', ['new.ts'], {work: [work(['new.ts'], 'pr-3')]})
  ]]], flights: [['restart@1', 'studio', 'ST 110'], ['owner@1', 'studio', 'ST 112']],
  pulls: [[pr(1, ['x.ts'])], [pr(2, ['y.ts'])], [pr(3, Array(100).fill('z.ts'))]]});
  const r = check(plan('new.ts', 'x.ts', 'y.ts', 'z.ts', 'finished.ts'));
  assert.deepEqual(r.matches.map(m => m.path), ['new.ts', 'x.ts', 'y.ts', 'z.ts']);
  assert.deepEqual(r.matches[0].sources.slice(1).map(s => s.callsign), ['ST 110', null]);
  assert.deepEqual(r.matches.slice(1).map(m => m.sources.at(-1).owners[0].via), ['reported', 'head', 'work_branch']);
  assert.ok(r.warnings.includes('pull_paths_incomplete') && r.warnings.includes('callsign_missing'));
});

test('closed, merged and other-repo PRs set flight boundaries without exposing their metadata', t => {
  const {publish, check} = fixture(t);
  const runs = [{...run(1, 'completed'), asked: at(30), started: at(30), done: at(20)}, run(2)];
  const foreign = {repo: other, key: other + '#4', branch: 'foreign-head', created: at(25)};
  publish({machines: [['desk', [
    job('merged', ['one.ts'], {runs, prs: [project + '#1']}),
    job('closed', ['two.ts'], {runs, heads: ['pr-2']}),
    job('cross', ['three.ts'], {runs, prs: [other + '#3']}),
    job('head', ['four.ts'], {runs, repo: other, heads: ['foreign-head']})
  ]]], flights: [['merged@1', 'desk', 'DE 101'], ['closed@1', 'desk', 'DE 102'],
    ['cross@1', 'desk', 'DE 103'], ['head@1', 'desk', 'DE 104'], ['merged@2', 'desk', 'DE 999']],
  pulls: [[pr(1, ['one.ts'], {created: at(25), merged: at(5)})], [pr(2, ['two.ts'], {created: at(25), closed: at(5)})],
    [pr(3, ['three.ts'], {...foreign, key: other + '#3', branch: 'cross'})], [pr(4, ['four.ts'], foreign)]]});
  const result = check(plan('one.ts', 'two.ts', 'three.ts', 'four.ts'));
  assert.deepEqual(result.matches.map(m => m.sources.slice(1).map(s => s.callsign)), [['DE 101'], ['DE 102'], ['DE 103'], ['DE 104']]);
  assert.ok(!JSON.stringify(result).includes(other));
  assert.ok(!result.warnings.includes('callsign_missing'));
});

test('PR ownership survives a stopped flight and follows a quick handoff, without crediting later unrelated work', t => {
  const {publish, check} = fixture(t);
  const stopped = {...run(1, 'cancelled'), asked: at(150), started: at(150), done: at(120)};
  const resumed = {...run(2), asked: at(110), started: at(110)};
  publish({machines: [['desk', [
    job('handoff', ['active.ts'], {runs: [stopped, resumed], prs: [project + '#1']}),
    job('later', ['different.ts'], {runs: [stopped, run(2)], prs: [project + '#2'], work: [work(['different.ts'], 'pr-2')]}),
    job('branch', ['unrelated.ts'], {heads: ['pr-2'], runs: [resumed]}),
    job('old', [], {prs: [project + '#3']})
  ]]], flights: [['handoff@1', 'desk', 'DE 100'], ['handoff@2', 'desk', 'DE 100B'],
    ['later@1', 'desk', 'DE 101'], ['later@2', 'desk', 'DE 102'], ['old@1', 'desk', 'DE 103']],
  pulls: [[pr(1, ['one.ts'], {created: at(130)})], [pr(2, ['two.ts'], {created: at(130)})],
    [pr(3, ['three.ts'], {created: at(3000)})]]});
  const r = check(plan('one.ts', 'two.ts', 'three.ts', 'active.ts', 'different.ts'));
  const [one, two, three, active, different] = r.matches.map(m => m.sources.at(-1));
  assert.deepEqual([active.callsign, different.callsign], ['DE 100B', 'DE 102']);
  assert.deepEqual([one, two, three].map(p => p.owners.map(o => [o.via, o.machine, o.callsign])), [
    [['reported', 'desk', 'DE 100B']], [['reported', 'desk', 'DE 101']], [['reported', 'desk', null]]
  ]);
});

test('no snapshot, active sidecars or unreadable schema never imply an all-clear or create a database', t => {
  const {publish, check, dir, file} = fixture(t);
  const args = {plans: [{id: 'one', paths: ['package-lock.json']}, {id: 'two', paths: ['package-lock.json']}]};
  const missing = check(args);
  assert.equal(missing.snapshot, 'unavailable');
  assert.equal(missing.matches[0].type, 'same_file');
  assert.deepEqual(readdirSync(dir), []);
  writeFileSync(file, secret);
  assert.equal(check(args).snapshot, 'unavailable');
  publish();
  writeFileSync(file + '-wal', secret);
  assert.equal(check(args).snapshot, 'unavailable');
  assert.equal(readFileSync(file + '-wal', 'utf8'), secret);
});

async function startMcp(t, dir, env) {
  const child = spawn(process.execPath, [program, '--stdio'], {cwd: dir, env});
  t.after(() => child.kill());
  const done = once(child, 'exit');
  const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
  const receive = async () => JSON.parse((await lines.next()).value);
  const rpc = (method, id, params) => JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n';
  const call = (id, args) => rpc('tools/call', id, {name: 'ctc_preflight', arguments: args});
  child.stdin.write(rpc('initialize', 0, {protocolVersion: '2025-06-18', clientInfo: {name: 'tester', version: '1'}, capabilities: {}}));
  const init = await receive();
  assert.equal(init.id, 0);
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.deepEqual(init.result.capabilities, {tools: {}});
  child.stdin.write(rpc('notifications/initialized') + rpc('tools/list', 'tools'));
  const list = await receive();
  assert.equal(list.id, 'tools');
  assert.equal(list.result.tools.length, 1);
  const tool = list.result.tools[0];
  assert.equal(tool.name, 'ctc_preflight');
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal(tool.inputSchema.additionalProperties, false);
  return {child, done, lines, receive, rpc, call};
}

test('live mode refuses conflicting settings and never creates a missing DB', t => {
  const {file, env, dir, check} = fixture(t);
  env.CTC_PREFLIGHT_LIVE_DB = file;
  const r = spawnSync(process.execPath, [program, '--stdio'], {env, cwd: dir, encoding: 'utf8'});
  assert.equal(r.status, 2);
  assert.match(r.stderr, /CTC_PREFLIGHT_LIVE_DB/);
  assert.equal(r.stdout, '');
  delete env.CTC_PREFLIGHT_DB;
  assert.equal(check(plan('x.ts')).snapshot, 'unavailable');
  assert.deepEqual(readdirSync(dir), []);
});

test('CLI retains SQLite statements while large machine reports trigger garbage collection', t => {
  const {file, publish, env, check} = fixture(t);
  const background = job('background', [], {repo: other, work: [], ask: {text: secret.repeat(100)}});
  const machines = Array.from({length: 10}, (_, i) => ['desk' + i,
    [job('edit' + i, ['shared.ts']), ...Array(512).fill(background)], now - i]);
  publish({machines, flights: machines.map(([machine], i) => ['edit' + i + '@1', machine, 'DE ' + (100 + i)])});
  delete env.CTC_PREFLIGHT_DB;
  env.CTC_PREFLIGHT_LIVE_DB = file;
  const writer = new DatabaseSync(file);
  t.after(() => writer.close());
  writer.exec('pragma journal_mode=wal');
  const r = check(plan('shared.ts'), ['--max-semi-space-size=1', '--max-old-space-size=48']);
  assert.equal(r.snapshot, 'read');
  assert.deepEqual(r.matches[0].sources.slice(1).map(s => s.machine), machines.map(([name]) => name));
});

test('a heartbeat committed as the clock is sampled belongs to the next WAL snapshot', t => {
  const {file, publish} = fixture(t);
  publish({machines: [['desk', [job('a', ['x.ts'])], now - 1000]]});
  const writer = new DatabaseSync(file);
  t.after(() => writer.close());
  writer.exec('pragma journal_mode=wal');
  t.mock.method(Date, 'now', () => {
    writer.prepare('update machine set heard=?').run(now + 1);
    return now;
  }, {times: 1});
  const result = snapshot({file, live: true}, project, assert.fail);
  assert.equal(writer.prepare('select heard from machine').get().heard, now + 1);
  assert.equal(result.asOf, now);
  assert.equal(result.entries[0].source.ageMs, 1000);
  assert.equal(result.entries[0].source.freshness, 'recent');
});

test('stdio negotiates a supported version when a client requests batch-capable MCP', t => {
  const {env, dir} = fixture(t);
  const input = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {
    protocolVersion: '2025-03-26', capabilities: {}, clientInfo: {name: 'tester', version: '1'}
  }}) + '\n';
  const r = spawnSync(process.execPath, [program, '--stdio'], {cwd: dir, env, input, encoding: 'utf8'});
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).result.protocolVersion, '2025-11-25');
});

test('live MCP reads committed WAL changes per call while a writer is active and makes no logical changes', {timeout: 10000}, async t => {
  const {file, publish, env, dir} = fixture(t);
  publish({machines: [['desk', []]], pulls: [[pr(1, ['x.ts'])]]});
  delete env.CTC_PREFLIGHT_DB;
  env.CTC_PREFLIGHT_LIVE_DB = file;
  const writer = new DatabaseSync(file);
  t.after(() => writer.close());
  assert.equal(writer.prepare('pragma journal_mode=wal').get().journal_mode, 'wal');
  writer.exec('pragma wal_autocheckpoint=0');
  const version = () => writer.prepare('pragma data_version').get().data_version;
  const original = version();
  const {child, receive, call, done} = await startMcp(t, dir, env);
  const read = async id => {
    child.stdin.write(call(id, plan('x.ts')));
    const response = await receive();
    assert.equal(response.id, id);
    assert.ok(!JSON.stringify(response).includes(secret));
    const data = response.result.structuredContent;
    assert.equal(data.snapshot, 'read');
    assert.equal(version(), original, 'no commits from another connection');
    return data.matches[0].sources;
  };
  writer.exec('begin immediate');
  writer.prepare('update machine set report=? where id=?').run(JSON.stringify({
    ok: true, jobs: [job('new', ['x.ts'], {prs: [project + '#1']})]
  }), 'desk');
  writer.prepare('insert into flight values(?,?,?)').run('new@1', 'desk', JSON.stringify({cs: 'DE 130', ask: secret}));
  const before = await read(2);
  assert.deepEqual(before.map(s => s.kind), ['plan', 'open_pr']);
  assert.deepEqual(before[1].owners, []);
  writer.exec('commit');
  assert.ok(readFileSync(file + '-wal').length > 32);
  const after = await read(3);
  assert.deepEqual(after.map(s => s.kind), ['plan', 'edit', 'open_pr']);
  assert.equal(after[1].callsign, 'DE 130');
  assert.deepEqual(after[2].owners.map(o => [o.machine, o.callsign, o.via]), [['desk', 'DE 130', 'reported']]);
  child.stdin.end();
  assert.equal((await done)[0], 0);
  assert.equal(version(), original);
  assert.equal(writer.prepare('select body from answer').get().body, secret);
});

test('actual MCP stdio handles split UTF-8, immediate replies, notifications and snapshot replacement', {timeout: 10000}, async t => {
  const {publish, env, dir} = fixture(t);
  publish({machines: [['tower', []]]});
  const {child, done, lines, receive, rpc, call} = await startMcp(t, dir, env);
  const bytes = Buffer.from(call(2, plan('café.js')));
  const cut = bytes.indexOf(0xc3) + 1;
  child.stdin.write(bytes.subarray(0, cut));
  child.stdin.write(bytes.subarray(cut));
  assert.deepEqual((await receive()).result.structuredContent.matches, []);
  publish({pulls: [[pr(1, ['café.js'])]]});
  child.stdin.write(call(3, plan('café.js')));
  const r = await receive();
  assert.equal(r.id, 3);
  assert.deepEqual(r.result.structuredContent, JSON.parse(r.result.content[0].text));
  assert.equal(r.result.structuredContent.matches[0].sources[1].number, 1);
  assert.ok(!JSON.stringify(r).includes(secret));

  const bad = [null, {}, {plans: []}, {plans: [{id: 'a', paths: []}]}, {...plan('x'), project: other},
    {...plan('x'), db: join(dir, secret)}, {...plan('x'), repo: '/tmp'}, {plans: [{id: 'a', paths: ['x'], cmd: secret}]},
    {plans: [...plan('x').plans, ...plan('y').plans]}, plan(...Array(41).fill('a')),
    ...['', '..', '../x', 'a/../b', './x', 'a//b', '.git/config', '/etc/passwd', 'c:\\x', 'a\n', '*.js', 5].map(x => plan(x)),
    ...['--help', 'HEAD^', 'main:config', '../x', 'refs/remotes/origin/x', 7].map(right => ({...plan('x'), compare: {left: 'main', right}}))];
  child.stdin.write(bad.map((args, i) => call(i + 4, args)).join(''));
  for (const [i] of bad.entries()) {
    const result = await receive();
    assert.equal(result.id, i + 4);
    assert.equal(result.error.code, -32602);
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  child.stdin.end('!\n' + 'x'.repeat(70000) + '\n' + rpc('tools/call', 90, {name: 'answer'}) + rpc('run', 91) + rpc('ping', 92));
  for (const code of [-32700, -32700, -32602, -32601]) assert.equal((await receive()).error.code, code);
  assert.deepEqual(await receive(), {jsonrpc: '2.0', id: 92, result: {}});
  assert.equal((await lines.next()).done, true);
  assert.equal((await done)[0], 0);
});
