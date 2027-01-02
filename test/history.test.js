// A pre-upgrade tower and its ordinary Actions list. No CLI, runner key or live GitHub traffic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';

const host = '127.0.0.1', api = 'http://' + host + ':26191', repo = 'x/shop', base = 'Release/3';
const now = Math.floor(Date.now() / 1000) * 1000, ago = m => now - m * 60000, iso = m => new Date(ago(m)).toISOString().replace('.000Z', 'Z');
const sha = n => n.toString(16).padStart(40, 'a');
const result = (state, n) => state.flights.find(f => f.id === 'pr:' + repo + '#' + n).after[0];

async function readTower(dir, expectedLog = /^$/) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {cwd: import.meta.dirname + '/..',
    env: {HOME: dir, MEISTERMOTO_CONFIG: dir + '/config.json', MEISTERMOTO_DATA: dir, MEISTERMOTO_NO_GITHUB: '1', MEISTERMOTO_API: api}});
  let log = '';
  child.stderr.on('data', b => log += b);
  try {
    await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw Error(log); })]);
    for (let i = 0; i < 100; i++) {
      const state = await (await fetch('http://' + host + ':26190/state')).json();
      if (state.crew.ready) return state;
      await wait(50);
    }
    assert.fail('The Actions reader never finished its first round. ' + log);
  } finally {
    if (child.exitCode === null) { child.kill(); await once(child, 'exit'); }
    assert.match(log, expectedLog);
  }
}

async function history(t) {
  const dir = mkdtempSync(tmpdir() + '/ctc-history-');
  const db = new DatabaseSync(dir + '/tower.db'), runs = [], calls = [];
  writeFileSync(dir + '/config.json', JSON.stringify({org: 'x', address: host, port: 26190, names: [], machines: {}, viewers: {}}));
  const server = createServer((req, res) => {
    calls.push(req.method + ' ' + req.url);
    const path = req.url.split('?')[0];
    if (path === '/orgs/x/repos') return res.end(JSON.stringify([{full_name: repo, pushed_at: iso(20)}]));
    if (path === '/repos/x/shop/actions/runs') return res.end(JSON.stringify({workflow_runs: runs}));
    res.writeHead(404).end('{}');
  });
  t.after(() => { server.close(); db.close(); rmSync(dir, {recursive: true, force: true}); });
  server.listen(26191, host); await once(server, 'listening');
  db.exec(`create table job(id integer primary key, repo text, run integer, name text, flow text, branch text, pr integer, sha text, labels text, grp text, runner text, created integer, started integer, ended integer, status text, how text, held integer, u text);
    create table run(id integer primary key, repo text, updated text, at integer);
    create table pull(key text primary key, json text, updated integer);`);
  const add = (id, m, change = {}, job = {}, owner = repo) => {
    const run = {id, head_sha: sha(id), head_branch: base, status: 'completed', conclusion: 'success', event: 'push', run_attempt: 9,
      created_at: iso(m + 3), updated_at: iso(m), ...change};
    runs.push(run);
    db.prepare('insert into run values(?,?,?,?)').run(id, owner, run.updated_at, now);
    const j = {repo, run: id, branch: base, sha: sha(id), created: ago(m + 2), started: ago(m + 1), ended: ago(m), status: 'completed', ...job};
    db.prepare('insert into job values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id * 10, j.repo, j.run, 'Build', id <= 3 ? 'CI' : 'CI ' + id,
      j.branch, null, j.sha, '[]', null, null, j.created, j.started, j.ended, j.status, run.conclusion, 0, null);
    const p = {key: repo + '#' + id, repo, number: id, title: 'Change ' + id, branch: 'work', base, sha: sha(id), created: iso(m + 9), merged: iso(m + 4)};
    db.prepare('insert into pull values(?,?,?)').run(p.key, JSON.stringify(p), now);
    return run;
  };
  const sibling = id => db.prepare(`insert into job select id+1,repo,run,'Lint',flow,branch,pr,sha,labels,grp,runner,created,started,ended,status,how,held,u from job where id=?`).run(id * 10);
  const meta = () => db.prepare('select * from job_meta order by id').all().map(r => Object.values(r));
  const read = async expectedLog => {
    calls.length = 0;
    const state = await readTower(dir, expectedLog);
    assert.equal(calls.length, 2);
    assert.match(calls[0], /^GET \/orgs\/x\/repos\?/);
    assert.match(calls[1], /^GET \/repos\/x\/shop\/actions\/runs\?created=.*&per_page=100$/);
    return state;
  };
  return {db, add, sibling, meta, read, runs};
}

test('unchanged completed runs restore exact job evidence from the list alone, including after restart', async t => {
  const {db, add, sibling, meta, read, runs} = await history(t);
  add(1, 24, {conclusion: 'failure'}); sibling(1);
  add(2, 20, {conclusion: 'failure'});
  add(3, 15, {repository: {full_name: 'X/Shop'}, head_repository: {full_name: repo}}, {started: null});
  add(4, 12, {event: 'schedule'});
  const duplicate = add(5, 12);
  runs.push({...duplicate, event: 'issue_comment'});
  add(6, 12, {event: undefined});
  add(7, 12, {head_branch: base.toLowerCase()});
  add(8, 12, {head_sha: sha(7)});
  add(9, 12, {head_sha: 'abcdef0'}, {sha: 'abcdef0'});
  add(10, 12, {}, {repo: 'x/other'});
  add(11, 12, {}, {repo: 'x/other'}, 'x/other');
  add(12, 12, {}, {run: 999});
  add(13, 12, {created_at: 'bad'});
  add(14, 12, {}, {created: ago(16)});
  add(15, 12, {}, {started: ago(15)});
  add(16, 12, {}, {ended: ago(10)});
  add(17, 12, {}, {status: 'queued', started: null, ended: null});
  add(18, 12, {}, {status: 'in_progress', ended: null});
  add(19, 12, {event: 'push '});
  add(20, 12, {repository: {full_name: 'fork/shop'}});
  add(21, 12, {created_at: null});
  add(22, 12, {}, {created: null});
  add(23, 12, {head_branch: ''}, {branch: ''});
  add(24, 12, {conclusion: 'skipped'});
  add(25, 1500);
  add(31, 12, {head_repository: {full_name: 'fork/shop'}});
  const original = db.prepare('select * from job order by id').all();
  function verify(state) {
    assert.equal(result(state, 1).state, 'failed');
    assert.equal(result(state, 1).job.attempt, null);
    assert.equal(result(state, 3).state, 'passed');
    for (let n = 4; n <= 24; n++) assert.equal(result(state, n).state, 'unknown', 'PR ' + n);
    const weather = state.crew.weather.find(w => w.flow === 'CI');
    assert.equal(weather.remaining, 0);
    assert.deepEqual(weather.runs.map(r => r.pass.run), [3, 3]);
  }
  verify(await read());
  assert.deepEqual(meta(), [[10, 'push', ago(27), null], [11, 'push', ago(27), null], [20, 'push', ago(23), null], [30, 'push', ago(18), null], [40, 'schedule', ago(15), null]]);
  assert.deepEqual(db.prepare('select * from job order by id').all(), original);

  // No first-boot list or saved flight snapshots. Add partially attributed jobs written since the upgrade.
  runs.length = 0;
  db.exec('delete from flight');
  for (let n = 26; n <= 30; n++) add(n, 8);
  sibling(30);
  const put = db.prepare('insert into job_meta values(?,?,?,?)');
  put.run(260, null, null, 2);
  put.run(270, 'push', null, 1);
  put.run(280, 'schedule', null, 3);
  put.run(290, null, ago(15), 4);
  put.run(300, 'schedule', ago(11), 1);
  const state = await read();
  verify(state);
  assert.equal(result(state, 26).job.attempt, 2);
  assert.equal(result(state, 27).state, 'passed');
  assert.equal(result(state, 28).state, 'unknown');
  assert.equal(result(state, 29).state, 'unknown');
  assert.equal(result(state, 30).state, 'unknown', 'the cached sibling already identifies this run as scheduled');
  assert.deepEqual(meta().slice(5), [[260, 'push', ago(11), 2], [270, 'push', ago(11), 1], [280, 'schedule', null, 3], [290, null, ago(15), 4], [300, 'schedule', ago(11), 1]]);
});

test('a conflicting sibling, uncertain successful rerun or failed write leaves the whole cached run alone', async t => {
  const {db, add, sibling, meta, read, runs} = await history(t);
  const invalid = [
    ['started', ago(15)], ['ended', ago(11)], ['created', ago(16)], ['created', null], ['ended', null],
    ['repo', 'x/other'], ['branch', base.toLowerCase()], ['sha', sha(3)], ['sha', null], ['id', -1],
    ['status', 'queued'], ['status', 'in_progress']
  ];
  for (const [i, [field, value]] of invalid.entries()) {
    const n = 40 + i;
    add(n, 12, {conclusion: 'failure', run_attempt: 1}); sibling(n);
    db.prepare("update job set how='success' where id=?").run(n * 10);
    db.prepare(`update job set ${field}=? where id=?`).run(value, n * 10 + 1);
  }
  db.exec(`update job set how=null, ended=null where status!='completed';
    create table job_meta(id integer primary key, event text, runCreated integer, attempt integer);`);

  // Abort the second write, after the first sibling's metadata has been inserted.
  add(55, 12); sibling(55);
  db.exec(`create trigger fail_second before insert on job_meta
    when new.id in (550,551) and exists(select 1 from job_meta where id in (550,551))
    begin select raise(abort,'simulated write failure'); end;`);

  // An earlier failed Build and a later passing Build. Only run 62 has per-job attempts.
  for (const n of [60, 61, 62]) {
    add(n, 12, {run_attempt: n === 61 ? 1 : 2}, {created: ago(13)}); sibling(n);
    db.prepare("update job set name='Build',how='failure',created=?,started=?,ended=? where id=?").run(ago(15), ago(14), ago(13), n * 10 + 1);
  }
  db.exec('insert into job_meta values(620,null,null,2),(621,null,null,1)');
  const original = db.prepare('select * from job order by id').all();
  function verify(state) {
    for (const [i, [field, value]] of invalid.entries()) {
      assert.equal(result(state, 40 + i).state, 'unknown', `Lint with ${field}=${value} must block Build`);
    }
    assert.equal(result(state, 55).state, 'unknown', 'no partial result after a failed write');
    assert.equal(result(state, 60).state, 'unknown', 'a successful rerun cannot identify unnumbered jobs');
    assert.equal(result(state, 61).state, 'failed', 'without evidence of a rerun the failure stands');
    assert.equal(result(state, 62).state, 'recovered', 'the jobs identify both attempts');
    assert.deepEqual(meta(), [[610, 'push', ago(15), null], [611, 'push', ago(15), null], [620, 'push', ago(15), 2], [621, 'push', ago(15), 1]]);
    assert.deepEqual(db.prepare('select * from job order by id').all(), original);
  }
  verify(await read(/simulated write failure/));
  runs.length = 0;
  db.exec('delete from flight; drop trigger fail_second');
  verify(await read());
});
