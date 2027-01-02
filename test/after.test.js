import test from 'node:test';
import assert from 'node:assert/strict';
import {afterLanding, savedLandings} from '../after.js';
import {DatabaseSync} from 'node:sqlite';
import {read} from '../github.js';
import {flights} from '../flights.js';

const ms = n => Date.UTC(2026, 11, 30, 12, n), time = n => new Date(ms(n)).toISOString();
const repo = 'a/shop', base = 'release/2', sha = 'a'.repeat(40), head = 'b'.repeat(40);
const node = {repository: {nameWithOwner: 'A/Shop'}, number: 5, createdAt: time(-5), mergedAt: time(0), headRefName: 'fix', headRefOid: head, baseRefName: base, isCrossRepository: true, mergeCommit: {oid: sha}};
const p = read(node), map = l => new Map(l.map(p => [p.key, p]));
const job = (o = {}) => ({id: 1, run: 3, event: 'push', runCreated: ms(0), attempt: 1, name: 'Build', flow: 'CI', repo, branch: base, sha, created: ms(0), started: ms(1), ended: ms(2), status: 'completed', how: 'failure', ...o});
const landed = {id: 'f', ph: [[ms(0), 'land', 'Merged']], prs: [p.key]};
const check = (jobs, ps = [p], bare = []) => afterLanding([landed], map(ps), jobs, bare).get('f')?.[0];

test('the target comes from the pull request, not the name or owner of a fork branch', () => {
  assert.deepEqual([p.repo, p.base, p.branch, p.head, p.sha, p.fork], [repo, base, 'fix', head, sha, true]);
  assert.equal(check([job()]).state, 'failed');
  for (const o of [{repo: 'fork/shop'}, {branch: p.branch}, {branch: 'main'}, {branch: 'Release/2'}, {sha: head}, {sha: sha.slice(0, 8)}, {sha: null},
    {created: ms(-1)}, {created: undefined}, {started: ms(-1)}, {ended: ms(-1)}, {run: null}]) {
    assert.equal(check([job({pr: 5, ...o})]).state, 'unknown', JSON.stringify(o));
  }
  const fork = read({...node, number: 6, mergedAt: null, headRefName: base, headRefOid: sha});
  assert.equal(check([job({pr: 6})], [p, fork]).state, 'unknown');
});

test('no inference from PR checks, deployment-sounding names, missing identity or old records', () => {
  for (const o of [{}, {base: undefined}, {sha: null}, {sha: 'a'}, {merged: 'bad'}]) {
    const result = check([], [{...p, ...o, checks: {state: 'pass'}}]);
    assert.equal(result.state, 'unknown');
    if (Object.keys(o).length) assert.equal(check([job()], [{...p, ...o}]).state, 'unknown');
  }
  for (const how of ['success', 'failure']) {
    const a = check([job({name: 'Revert and deploy production', how})]);
    assert.equal(a.state, how === 'success' ? 'passed' : 'failed');
    assert.equal(a.deployments, undefined);
    assert.equal(a.revert, undefined);
  }
  assert.equal(check([job()], [{...p, merged: null}]), undefined);
});

test('a flight keeps its phases and time even if two destinations report different outcomes before the agent finishes', () => {
  const other = read({...node, repository: {nameWithOwner: 'a/web'}, mergedAt: time(3)});
  const prs = map([p, other]), jobs = [{id: 't', title: 'Two sites', repo, prs: [...prs.keys()], runs: [{n: 1, asked: time(-10), started: time(-9), done: time(6), status: 'completed'}]}];
  const list = flights({m: {jobs}}, prs, ms(8)), before = structuredClone(list);
  const results = afterLanding(list, prs, [job(), job({repo: other.repo, id: 2, runCreated: ms(3), created: ms(3), started: ms(4), ended: ms(5), how: 'success'})]);
  assert.deepEqual(list, before);
  assert.deepEqual(list[0].ph.at(-1).slice(0, 2), [ms(6), 'land']);
  assert.deepEqual(results.get('t@1').map(a => [a.repo, a.state]), [['a/shop', 'failed'], ['a/web', 'passed']]);
  for (const f of [{...landed, prs: []}, {...landed, ph: [[ms(6), 'stop']]}]) assert.equal(afterLanding([f], prs, [job()]).size, 0);
});

test('runs with no jobs yet and work in progress are pending, cancellations and skipped jobs never pass', () => {
  const waiting = job({id: undefined, status: undefined, name: undefined, how: null, ended: null});
  assert.equal(check([], [p], [waiting]).job.u, 'https://github.com/a/shop/actions/runs/3');
  assert.equal(check([], [p], [waiting]).state, 'pending');
  for (const status of ['queued', 'waiting', 'in_progress']) assert.equal(check([job({status, how: null, ended: null})]).state, 'pending');
  for (const how of ['skipped', 'cancelled', 'neutral', 'stale', 'action_required', null]) assert.equal(check([job({how})]).state, 'unknown');
  for (const how of ['failure', 'timed_out', 'startup_failure']) assert.equal(check([job({how})]).state, 'failed');
});

test('every failed attempt keeps a safe link through pending, passing and repeated reruns', () => {
  const bad = job({u: 'https://attacker.invalid/PRIVATE', runner: 'PRIVATE', labels: ['PRIVATE']});
  const again = job({id: 2, attempt: 2, created: ms(3), started: ms(4), ended: ms(5)});
  const pass = job({id: 3, attempt: 3, created: ms(6), started: ms(7), ended: ms(8), how: 'success'});
  const pending = check([bad, {...again, ended: null, how: null, status: 'queued'}]);
  assert.equal(pending.state, 'pending');
  assert.equal(pending.failures[0].retry.state, 'pending');
  const recovered = check([pass, bad, again]);
  assert.equal(recovered.state, 'recovered');
  assert.deepEqual(recovered.failures.map(f => [f.at, f.u, f.retry.u]), [2, 1].map(id =>
    [ms(2 + (id - 1) * 3), 'https://github.com/a/shop/actions/runs/3/job/' + id, 'https://github.com/a/shop/actions/runs/3/job/3']));
  assert.doesNotMatch(JSON.stringify(recovered), /PRIVATE/);
  for (const o of [{name: 'Test'}, {run: 9}, {flow: 'Other'}, {created: ms(1)}, {how: 'cancelled'}]) assert.equal(check([bad, {...pass, ...o}]).state, 'failed');
  assert.equal(check([bad, pass, job({name: 'Lint', id: 4})]).state, 'failed');
});

test('a later green branch is independent and needs the failed work on a known newer commit', () => {
  const newer = read({...node, number: 7, mergedAt: time(4), mergeCommit: {oid: 'c'.repeat(40)}});
  const good = job({id: 7, run: 23, sha: newer.sha, runCreated: ms(5), created: ms(5), started: ms(6), ended: ms(7), how: 'success'});
  const match = (o = {}, extra = [], second = newer) => check([job(), {...good, ...o}, ...extra], [p, second]);
  assert.deepEqual(match().branch, {sha: good.sha, at: ms(7), u: 'https://github.com/a/shop/actions/runs/23/job/7'});
  assert.equal(match().state, 'failed');
  assert.equal(match().failures.length, 1);
  assert.equal(check([job(), good]).branch, undefined, 'a fork might have the same branch name');
  assert.equal(check([job(), good], [{...p, tip: {sha: good.sha, at: ms(4)}}]).branch.sha, newer.sha);
  for (const o of [{flow: 'Other'}, {name: 'Lint'}, {sha: head}, {created: ms(3)}, {branch: 'master'}, {repo: 'a/web'}]) assert.equal(match(o).branch, undefined);
  assert.equal(match({}, [{...good, name: 'Lint', how: 'failure'}]).branch, undefined);
  assert.equal(match({}, [], {...newer, merged: time(-1)}).branch, undefined);
});

test('the representative job explains the verdict, regardless of which job finished last', () => {
  const other = job({id: 2, name: 'Late', how: 'success', ended: ms(8)});
  for (const [how, state] of [['failure', 'failed'], ['cancelled', 'unknown']]) {
    const a = check([job({how}), other]);
    assert.deepEqual([a.state, a.at, a.job.n], [state, ms(2), 'Build']);
  }
});

test('PRs sharing a commit observe only jobs created after their own merge', () => {
  const later = read({...node, number: 6, mergedAt: time(3)});
  for (const prs of [map([p, later]), map([later, p])]) {
    const f = {...landed, prs: [p.key, later.key]};
    const results = afterLanding([f], prs, [job()]).get(f.id);
    assert.deepEqual(results.map(a => a.state), ['failed', 'unknown']);
  }
});

test('only pushes created after the merge count, including bare runs and later green commits', () => {
  const next = read({...node, number: 8, mergedAt: time(4), mergeCommit: {oid: 'c'.repeat(40)}});
  for (const change of [{runCreated: ms(-1)}, {runCreated: null}, ...['workflow_run', 'schedule', 'issue_comment', 'pull_request_target',
    'dynamic', 'repository_dispatch', 'workflow_dispatch', 'pull_request', null, undefined].map(event => ({event}))]) {
    const bad = job(change);
    assert.equal(check([bad]).state, 'unknown');
    assert.equal(check([{...bad, how: 'success'}]).state, 'unknown');
    assert.equal(check([], [p], [{...bad, id: null, status: undefined, how: null, ended: null}]).state, 'unknown');
    const later = job({run: 5, id: 8, sha: next.sha, runCreated: ms(5), created: ms(5), started: ms(5), ended: ms(6), how: 'success', ...change});
    assert.equal(check([job(), later], [p, next]).branch, undefined);
  }
});

test('sequential namesakes in one attempt cannot recover a failure, even within a rerun', () => {
  const good = job({id: 2, created: ms(3), started: ms(4), ended: ms(5), how: 'success'});
  for (const attempt of [1, undefined, null, 0, -1]) {
    const x = check([job(), {...good, attempt}]);
    assert.equal(x.state, 'failed');
    assert.equal(x.failures[0].retry, undefined);
  }
  assert.equal(check([job({attempt: undefined}), {...good, attempt: 2}]).state, 'failed');
  assert.equal(check([job(), {...good, attempt: 2}]).state, 'recovered');
  assert.equal(check([job(), job({id: 3, attempt: 2}), {...good, attempt: 2}]).state, 'failed');
});

test('a saved landing retains the failure and its passing rerun as jobs age out and the PR is pruned', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('create table flight(id text primary key, how text, json text)');
  const put = db.prepare("insert or replace into flight values(?, 'land', ?)");
  const f = {...landed, p: repo, ph: [[ms(-5), 'air'], [ms(300), 'land']]};
  const pass = job({id: 7, attempt: 2, created: ms(90), started: ms(91), ended: ms(92), how: 'success'});
  const sent = new Map(), save = after => {
    const json = JSON.stringify({...f, after});
    put.run(f.id, json); sent.set(f.id, json);
  };
  function picture(hours, jobs, pulls = [p], flight = f) {
    return afterLanding([flight], map(pulls), jobs, [], savedLandings(db, sent, ms(hours * 60))).get(flight.id);
  }
  try {
    const failed = picture(5, [job()]);
    save(failed);
    const aged = picture(27, []);
    assert.equal(aged[0].state, 'failed');
    assert.equal(aged[0].failures[0].u, failed[0].failures[0].u);
    sent.clear(); // restart at 27 h, when the failure has gone from memory but the landing is only 22 h old
    assert.deepEqual(picture(27, []), aged);
    const recovered = picture(27, [pass]);
    assert.equal(recovered[0].state, 'recovered');
    assert.equal(recovered[0].failures[0].retry.u, 'https://github.com/a/shop/actions/runs/3/job/7');
    save(recovered); sent.clear();
    assert.equal(picture(28, [])[0].state, 'recovered');
    assert.equal(picture(28, [], [{...p, sha: head}])[0].state, 'unknown', 'a different merge cannot inherit a failure');
    assert.equal(picture(28, [], [p], {...f, ph: [[ms(-5), 'air'], [ms(301), 'land']]})[0].state, 'recovered', 'a correction to the landing time leaves the merge unchanged');
    // A much longer agent run is still on display when the merge leaves the PR cache.
    const long = {...f, ph: [[ms(-5), 'air'], [ms(1800), 'land']]};
    put.run(f.id, JSON.stringify({...long, after: recovered}));
    const pruned = picture(49, [], [], {...long, prs: []});
    assert.equal(pruned[0].state, 'recovered');
    assert.equal(pruned[0].failures[0].u, failed[0].failures[0].u);
    put.run(f.id, JSON.stringify({...long, after: failed}));
    assert.equal(picture(49, [], [], {...long, prs: []})[0].state, 'failed');
    assert.equal(picture(49, [pass], [], {...long, prs: []})[0].state, 'recovered');
  } finally { db.close(); }
});

test('a merge is observed while a second PR or the agent keeps the flight up past job eviction and restart', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('create table flight(id text primary key, how text, json text)');
  const put = db.prepare('insert or replace into flight values(?, null, ?)');
  const second = read({...node, number: 6, mergedAt: null, mergeCommit: null});
  const failure = job({ended: ms(10)});
  try {
    for (const agent of [false, true]) {
      const run = {n: 1, asked: time(-10), started: time(-10), status: agent ? 'running' : 'completed', done: agent ? null : time(1)};
      const task = {id: agent ? 'agent' : 'pair', title: 'Rolling changes', repo, prs: [p.key, second.key], runs: [run]};
      const reports = {m: {jobs: [task]}};
      function picture(minute, pulls, jobs) {
        const now = ms(minute), prs = map(pulls), list = flights(reports, prs, now);
        const [f] = list, phases = structuredClone(f.ph);
        const results = afterLanding(list, prs, jobs, [], savedLandings(db, new Map(), now)).get(f.id);
        assert.deepEqual(f.ph, phases);
        if (f.ph.at(-1)[1] !== 'land') put.run(f.id, JSON.stringify({...f, observedMerges: results}));
        return [f.ph.at(-1).slice(0, 2), results];
      }
      const early = agent ? [p] : [p, second];
      const [phase, seen] = picture(11, early, [failure]);
      assert.equal(phase[1], agent ? 'air' : 'line');
      assert.deepEqual(seen.map(x => x.state), ['failed']);
      assert.deepEqual(picture(27 * 60, early, [])[1][0].failures, seen[0].failures);
      if (agent) Object.assign(run, {status: 'completed', done: time(50 * 60)});
      const [end, results] = agent ? picture(51 * 60, [], []) :
        picture(31 * 60, [p, {...second, sha: head, merged: time(30 * 60)}], []);
      assert.deepEqual(end, [ms((agent ? 50 : 30) * 60), 'land']);
      assert.deepEqual(results.map(x => x.state), agent ? ['failed'] : ['failed', 'unknown']);
      assert.equal(results[0].failures[0].u, 'https://github.com/a/shop/actions/runs/3/job/1');
    }
  } finally { db.close(); }
});

test('active observations stay bounded and never carry over to a reused flight ID', () => {
  const pulls = Array.from({length: 70}, (_, i) => ({...p, key: repo + '#' + i, number: i, merged: time(i)}));
  const f = {...landed, p: repo, prs: pulls.map(p => p.key), ph: [[ms(-5), 'air']]};
  const observedMerges = afterLanding([f], map(pulls), []).get(f.id);
  assert.equal(observedMerges.length, 60);
  assert.ok(observedMerges.every(a => a.pr >= 10));
  const previous = savedLandings(null, new Map([[f.id, JSON.stringify({...f, observedMerges})]]), ms(30 * 60));
  assert.deepEqual(previous({...f, p: 'other/repo'}), []);
  assert.deepEqual(previous({...f, ph: [[ms(-4), 'air']]}), []);
});

test('a late PR can reopen a landing or a stop without losing the earlier failed push', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('create table flight(id text primary key, how text, json text)');
  const put = db.prepare('insert or replace into flight values(?, ?, ?)');
  const second = read({...node, number: 6, mergedAt: null, mergeCommit: null});
  const run = {n: 1, asked: time(-10), started: time(-10), status: 'running'};
  const task = {id: 't', title: 'Two changes', repo, prs: [p.key, second.key], runs: [run]};
  const sent = new Map();
  function picture(minute, pulls, jobs, phase) {
    const now = ms(minute), prs = map(pulls), list = flights({m: {jobs: [task]}}, prs, now);
    const [f] = list;
    assert.equal(f.id, 't@1');
    assert.equal(f.ph.at(-1)[1], phase);
    const results = afterLanding(list, prs, jobs, [], savedLandings(db, sent, now)).get(f.id);
    const json = JSON.stringify({id: f.id, ph: f.ph, p: f.p, [phase === 'land' ? 'after' : 'observedMerges']: results});
    put.run(f.id, phase === 'land' || phase === 'stop' ? phase : null, json);
    sent.set(f.id, json);
    return results;
  }
  try {
    const first = picture(121, [p], [job({ended: ms(120)})], 'air')[0];
    assert.equal(first.state, 'failed');
    Object.assign(run, {status: 'completed', done: time(1800)});
    assert.deepEqual(picture(1800, [p], [], 'land'), [first]);
    assert.deepEqual(picture(1801, [p, second], [], 'line'), [first]);
    // A closed PR stops the flight. A cancelled agent can also omit f.prs entirely.
    assert.equal(picture(1802, [p, {...second, closed: time(1802)}], [], 'stop'), undefined);
    assert.doesNotMatch(sent.get('t@1'), /observedMerges|after|actions\/runs/);
    sent.clear();
    assert.deepEqual(picture(1803, [p, second], [], 'line'), [first]);
    run.status = 'cancelled';
    assert.equal(picture(1804, [p, second], [], 'stop'), undefined);
    sent.clear();
    run.status = 'completed';
    const final = picture(1860, [p, {...second, merged: time(1860), sha: head}], [], 'land');
    assert.deepEqual(final[0], first);
    assert.equal(final[1].state, 'unknown');
    assert.deepEqual(JSON.parse(sent.get('t@1')).ph.at(-1).slice(0, 2), [ms(1860), 'land']);
  } finally { db.close(); }
});

test('a phase change cannot attach saved evidence to a different merge', () => {
  const f = {...landed, p: repo, ph: [[ms(-5), 'air'], [ms(1800), 'land']]};
  const sent = new Map([[f.id, JSON.stringify({...f, after: [check([job()])]})]]);
  const previous = savedLandings(null, sent, ms(1810));
  for (const pr of [{...p, sha: head}, {...p, merged: time(1)}, {...p, base: 'other'},
    read({...node, number: 7}), read({...node, repository: {nameWithOwner: 'a/other'}})]) {
    const next = {...f, prs: [pr.key], ph: [[ms(-5), 'air'], [ms(1800), 'line']]};
    const results = afterLanding([next], map([pr]), [], [], previous).get(f.id);
    assert.deepEqual(results.map(a => [a.repo, a.pr, a.state]), [[pr.repo, pr.number, 'unknown']]);
  }
});

test('a cancellation before job eviction can reopen after restart, and stopped evidence expires', () => {
  const db = new DatabaseSync(':memory:');
  const f = {...landed, p: repo, ph: [[ms(-10), 'air']]};
  const paused = {...f, prs: undefined, ph: [...f.ph, [ms(30), 'stop']]};
  const active = JSON.stringify({...f, observedMerges: [check([job()])]});
  const sent = new Map([[f.id, active]]);
  try {
    const observe = (flight, minute) => afterLanding([flight], map([p]), [], [], savedLandings(db, sent, ms(minute))).get(f.id);
    assert.equal(observe(paused, 30), undefined);
    sent.set(f.id, JSON.stringify(paused));
    assert.equal(observe(f, 30 * 60)[0].state, 'failed');
    assert.equal(observe({...f, ph: [[ms(-8), 'air']]}, 30 * 60)[0].state, 'unknown');
    assert.equal(observe(f, 22 * 24 * 60)[0].state, 'unknown');
  } finally { db.close(); }
});
