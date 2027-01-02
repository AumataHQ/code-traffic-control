import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';

const program = join(import.meta.dirname, '../preflight.js');
const plan = paths => ({plans: [{id: 'client', paths}]});
const compare = (left = 'left', right = 'right') => ({...plan(['src/data.ts']), compare: {left, right}});

function checkout(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ctc-git-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const cwd = join(dir, 'shop'), file = join(dir, 'tower.db');
  mkdirSync(cwd);
  const env = {PATH: process.env.PATH, HOME: dir, CTC_PREFLIGHT_DB: file, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'};
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', ...args],
    {cwd, env, encoding: 'utf8'}).trim();
  const put = (name, data) => writeFileSync(join(cwd, name), data);
  const commit = () => { git('add', '.'); git('commit', '-qm', 'fixture'); };
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'git@github.com:Acme/Shop.git');
  mkdirSync(join(cwd, 'src'));
  put('src/data.ts', 'a\nb\nc\n');
  put('src/client.ts', "import {x} from './data.js';\nconst never = 'PRIVATE';\n");
  put('app.js', "const a = require('./src/client');\n");
  put('other.js', 'const b = 1;\n');
  writeFileSync(join(dir, 'outside'), "import './src/data';\n");
  symlinkSync('../outside', join(cwd, 'alias.js'));
  commit();
  git('checkout', '-qb', 'left');
  put('src/data.ts', 'A\nb\nc\n'); commit();
  git('checkout', '-qb', 'right', 'main');
  put('src/data.ts', 'B\nb\nc\n'); commit();
  git('checkout', '-qb', 'compatible', 'main');
  put('src/data.ts', 'a\nb\nC\n'); commit();
  git('checkout', '-q', 'main');
  function publish({age = 0, edit, pullAge = 0, pullPath = 'src/data.ts'} = {}) {
    rmSync(file, {force: true});
    const db = new DatabaseSync(file);
    db.exec(`create table machine(id text primary key, heard integer, report text);
      create table pull(key text primary key, json text, updated integer);
      create table flight(id text primary key, machine text, json text);`);
    const jobs = edit ? [{id: 'test', runs: [{n: 1, status: 'running', asked: new Date().toISOString(), started: new Date().toISOString()}],
      work: [{repo: 'acme/shop', files: [edit]}]}] : [];
    db.prepare('insert into machine values(?,?,?)').run('machine', Date.now() - age, JSON.stringify({jobs}));
    db.prepare('insert into pull values(?,?,?)').run('acme/shop#1', JSON.stringify({repo: 'acme/shop', number: 1,
      key: 'acme/shop#1', files: [pullPath], branch: 'left', draft: false}), Date.now() - pullAge);
    db.close();
  }
  publish();
  const call = (args, more) => spawnSync(process.execPath, [program, '--check', JSON.stringify(args)],
    {env: {...env, ...more}, cwd, encoding: 'utf8', timeout: 10000});
  const check = (args, more) => {
    const r = call(args, more);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.stdout.includes('PRIVATE') && !r.stdout.includes(dir));
    return JSON.parse(r.stdout);
  };
  function tree() {
    return readdirSync(cwd, {recursive: true}).sort().map(name => {
      const f = join(cwd, name), s = lstatSync(f, {bigint: true});
      return [name, s.mtimeNs, s.isFile() && readFileSync(f)];
    });
  }
  return {dir, cwd, git, put, call, check, publish, tree};
}

test('local Git confirms real conflicts separately from overlap and writes no index, objects, refs, or worktree files', t => {
  const {tree, cwd, dir, git, check} = checkout(t);
  const sha = git('rev-parse', 'compatible');
  const marker = join(dir, 'ran');
  const hook = join(cwd, '.git/hooks/post-index-change');
  writeFileSync(hook, '#!/bin/sh\ntouch "' + marker + '"\n', {mode: 0o755});
  for (const key of ['core.fsmonitor', 'diff.external']) git('config', key, hook);
  const before = tree();
  const result = check(compare(), {GIT_DIR: '/missing', GIT_TRACE: marker, GIT_INDEX_FILE: marker});
  assert.equal(result.project, 'acme/shop');
  assert.equal(result.comparison.result, 'conflict');
  assert.equal(result.matches[0].type, 'same_file');
  const compatible = check(compare('refs/heads/left', sha));
  assert.equal(compatible.matches[0].type, 'same_file');
  assert.deepEqual(compatible.comparison, {type: 'git', result: 'no_conflict_in_commits', left: git('rev-parse', 'left'), right: sha});
  assert.equal(existsSync(marker), false);
  assert.deepEqual(tree(), before);
});

test('missing refs, stale evidence, unavailable DB and dirty files never yield a clean comparison', t => {
  const {check, put, publish, dir, git} = checkout(t);
  const unknown = args => {
    const r = check(args).comparison;
    assert.equal(r.result, 'unknown');
    return r.reason;
  };
  assert.equal(unknown(compare('missing', 'main')), 'git_unavailable');
  assert.equal(check(compare('HEAD', 'left'), {CTC_PREFLIGHT_DB: join(dir, 'absent')}).comparison.reason, 'incomplete_snapshot');
  publish({age: 90000, edit: 'src/data.ts'});
  assert.equal(unknown(compare('left', 'compatible')), 'incomplete_snapshot');
  publish();
  put('new.txt', 'untracked');
  assert.equal(unknown(compare('left', 'compatible')), 'dirty_checkout');
  git('add', 'new.txt');
  assert.equal(unknown(compare('left', 'compatible')), 'dirty_checkout');
  assert.equal(check(compare()).comparison.result, 'conflict');
});

test('unrelated quiet machines and unchanged PRs do not mask a comparison of two local commits', t => {
  const {check, publish, git} = checkout(t);
  const args = compare(git('rev-parse', 'left'), git('rev-parse', 'compatible'));
  for (const edit of [undefined, 'unrelated.ts']) {
    publish({age: 90000, edit, pullAge: 900000, pullPath: 'unrelated.ts'});
    const r = check(args);
    assert.equal(r.comparison.result, 'no_conflict_in_commits');
    assert.deepEqual(r.warnings, []);
    assert.deepEqual(r.matches, []);
  }
  publish({pullAge: 900000});
  const r = check(args);
  assert.equal(r.comparison.result, 'no_conflict_in_commits');
  assert.ok(r.warnings.includes('old_pull_cache'));
  assert.equal(r.matches[0].sources[1].ageBasis, 'last_cache_change');
  assert.equal(r.matches[0].sources[1].freshness, 'stale');
});

test('project binding fails closed and project drivers never run', t => {
  const {call, cwd, check, git, dir} = checkout(t);
  const env = {CTC_PREFLIGHT_REPO: cwd, CTC_PREFLIGHT_PROJECT: 'acme/other'};
  assert.equal(call(compare(), env).status, 2);
  const marker = join(dir, 'ran');
  for (const key of ['merge.testing.driver', 'filter.testing.clean']) {
    git('config', key, 'touch ' + marker);
    assert.equal(check(compare()).comparison.reason, 'unsupported_configuration');
    assert.equal(existsSync(marker), false);
    git('config', '--unset', key);
  }
  git('remote', 'set-url', 'origin', 'https://notgithub.com/Acme/Shop.git');
  assert.equal(call(compare()).status, 2);
});

test('only direct relative imports between different sources are possible dependency breakage', t => {
  const {check, put} = checkout(t);
  put('other.js', "import './src/data';\n"); // HEAD only
  const result = check({plans: [{id: 'app', paths: ['app.js', 'alias.js', 'other.js']}, {id: 'client', paths: ['src/client.ts']}]});
  assert.deepEqual(result.matches.map(m => [m.type, m.importer.path, m.dependency.path]), [
    ['possible_dependency_breakage', 'app.js', 'src/client.ts'],
    ['possible_dependency_breakage', 'src/client.ts', 'src/data.ts']
  ]);
  assert.equal(result.matches[1].dependency.sources[0].kind, 'open_pr');
  assert.equal(result.matches[1].evidence, 'relative_import_at_head');
  assert.deepEqual(check(plan(['app.js', 'src/client.ts'])).matches.map(m => m.importer.path), ['src/client.ts']);
  assert.deepEqual(check(plan(['alias.js', 'other.js'])).matches, []);
});

test('dependency scan reads large JS files up to 256 KiB each and 1 MiB total', t => {
  const {check, put, git} = checkout(t);
  const tail = "\nimport './src/data';\n";
  const script = bytes => '//' + 'x'.repeat(bytes - tail.length - 2) + tail;
  const paths = ['a.js', 'b.js', 'c.js', 'd.js', 'e.js'];
  for (const path of paths) put(path, script(256 * 1024));
  put('oversized.js', script(256 * 1024 + 1));
  git('add', '.');
  git('commit', '-qm', 'large scripts');
  const single = check(plan(['a.js']));
  assert.equal(single.matches[0].dependency.path, 'src/data.ts');
  assert.ok(!single.warnings.includes('dependencies_limited'));
  const oversized = check(plan(['oversized.js']));
  assert.deepEqual(oversized.matches, []);
  assert.ok(oversized.warnings.includes('dependencies_limited'));
  const many = check(plan(paths));
  assert.deepEqual(many.matches.map(m => m.importer.path), paths.slice(0, 4));
  assert.ok(many.warnings.includes('dependencies_limited'));
});
