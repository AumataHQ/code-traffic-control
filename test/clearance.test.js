import test from 'node:test';
import assert from 'node:assert/strict';
import {read, clearanceReader, coreQueue} from '../github.js';
import {clearance, cleanLocal, readiness} from '../clearance.js';
import {flights, state} from '../flights.js';

const now = Date.UTC(2026, 11, 30, 12), ago = m => new Date(now - m * 60000).toISOString();
const repo = 'a/shop', head = 'a'.repeat(40), base = 'b'.repeat(40);
const page = (...nodes) => ({totalCount: nodes.length, nodes});
const commit = (statusCheckRollup, oid = head) => page({commit: {oid, committedDate: ago(2), statusCheckRollup}});
const build = {__typename: 'CheckRun', name: 'Build', status: 'COMPLETED', conclusion: 'SUCCESS', isRequired: true};
const green = {state: 'SUCCESS', contexts: page(build)};
const node = {number: 5, repository: {nameWithOwner: repo}, state: 'OPEN', createdAt: ago(3), updatedAt: ago(2),
  headRefName: 'topic', headRefOid: head, baseRefName: 'main', baseRefOid: base, isDraft: false, reviewDecision: null,
  mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', commits: commit(green)};
const parent = {number: 2, state: 'OPEN', headRefName: 'main', headRefOid: base, isCrossRepository: false};
const pull = n => {
  const p = read(n);
  if (p.github) p.github.at = now;
  return p;
};
const check = (change = {}, bases = page(), original) => {
  const n = {...node, ...change}, p = pull(original || n);
  return clearance(p, readiness(p, n, bases, now), now);
};

test('GitHub can clear a clean head with no reviews or checks, or with its requirements satisfied', () => {
  for (const change of [{commits: commit(null)}, {reviewDecision: 'APPROVED'}, {reviewDecision: null}]) {
    const c = check(change);
    assert.equal(c.state, 'ready');
    assert.deepEqual([c.head, c.base, c.at, c.checks], [head, 'main', now, change.commits ? 'none' : 'pass']);
  }
  assert.equal(check({mergedAt: ago(1), state: 'MERGED'}).state, 'merged');
  assert.equal(check({closedAt: ago(1), state: 'CLOSED'}).state, 'closed');
});

test('draft, conflicts, behind, reviews and policy blocks belong to the individual PR', () => {
  for (const [change, why] of [
    [{isDraft: true}, 'Draft'], [{mergeable: 'CONFLICTING'}, 'Merge conflicts'], [{mergeStateStatus: 'DIRTY'}, 'Merge conflicts'],
    [{mergeStateStatus: 'BEHIND'}, 'Behind main'], [{mergeStateStatus: 'HAS_HOOKS'}, 'Merge hooks apply'],
    [{reviewDecision: 'CHANGES_REQUESTED'}, 'Changes requested'], [{reviewDecision: 'REVIEW_REQUIRED'}, 'Review required'],
    [{mergeStateStatus: 'BLOCKED'}, 'GitHub blocks merge'], [{mergeStateStatus: 'UNSTABLE'}, 'Unstable checks']
  ]) {
    const row = check(change);
    assert.equal(row.state, 'waiting');
    assert.deepEqual(row.why, [why]);
  }
  const failure = {...build, conclusion: 'TIMED_OUT', output: 'PRIVATE'};
  const pending = {__typename: 'StatusContext', state: 'PENDING', context: 'Preview', isRequired: false, description: 'PRIVATE'};
  const row = check({reviewDecision: 'REVIEW_REQUIRED', commits: commit({state: 'FAILURE', contexts: page(failure, pending)})}, page(parent));
  assert.equal(row.state, 'waiting');
  assert.deepEqual(row.why, ['Review required', 'Based on open PR #2', 'Required checks failed · Build', 'Optional checks running · Preview']);
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE/);
});

test('a stack base needs one open same-project head and the exact branch and commit', () => {
  const fork = {...parent, isCrossRepository: true};
  assert.equal(check({}, page(fork)).state, 'ready');
  assert.deepEqual(check({}, page(fork, parent)).why, ['Based on open PR #2']);
  const moved = {...parent, headRefOid: 'c'.repeat(40)};
  assert.deepEqual(check({}, page(fork, moved)).why, ['Possible base PR #2 · revision differs']);
  assert.equal(check({}, page(moved)).state, 'unknown');
  assert.equal(check({}, page({...moved, isCrossRepository: true})).state, 'ready');
  for (const other of [{state: 'CLOSED'}, {headRefName: 'Main'}, {isCrossRepository: null}, {headRefOid: null}]) {
    assert.doesNotMatch(check({}, page({...moved, ...other})).why.join(), /#2/);
  }
  for (const list of [null, {}, page(null), {...page(), totalCount: 1}, page(parent, {...parent, number: 3}),
    ...[{headRefOid: head}, {state: 'CLOSED'}, {isCrossRepository: null}, {headRefName: 'Main'}, {number: 5}].map(x => page({...parent, ...x}))]) {
    assert.equal(check({}, list).state, 'unknown');
  }
});

test('a successful rollup cannot identify an older failed or running check as current', () => {
  const old = [{...build, conclusion: 'FAILURE'}, {...build, status: 'IN_PROGRESS', conclusion: null},
    {__typename: 'StatusContext', state: 'PENDING', context: 'Build', isRequired: false}];
  for (const k of old) {
    for (const nodes of [[k, build], [build, k], [k]]) {
      const row = check({commits: commit({...green, contexts: page(...nodes)})});
      assert.equal(row.state, 'unknown');
      assert.equal(row.checks, undefined);
      assert.deepEqual(row.why, ['Checks unconfirmed']);
    }
  }
  const row = check({commits: commit({state: 'FAILURE', contexts: page(...old)})});
  assert.deepEqual(row.why, ['Required checks failed · Build', 'Required checks running · Build', 'Optional checks running · Build']);
});

test('no green from missing fields, unknown enums, contradictory rollups, truncated contexts or the wrong revision', () => {
  for (const change of [{headRefOid: null}, {baseRefName: ''}, {baseRefOid: null}, {updatedAt: undefined}, {isDraft: undefined},
    {mergeable: 'UNKNOWN'}, {mergeable: null}, {mergeStateStatus: 'UNKNOWN'}, {mergeStateStatus: 'NEW'}, {reviewDecision: undefined},
    {reviewDecision: 'NEW'}, {commits: undefined}, {commits: commit(undefined)}, {commits: commit(green, base)},
    ...[{}, {state: 'SUCCESS'}, {...green, contexts: page()}, {...green, contexts: {...page(build), totalCount: 61}},
      ...[null, {...build, isRequired: null}, {...build, status: 'QUEUED'}, {...build, conclusion: 'FAILURE'},
        {...build, conclusion: null}, {...build, conclusion: 'NEW'}].map(k => ({...green, contexts: page(k)}))].map(r => ({commits: commit(r)}))]) {
    assert.equal(check(change).state, 'unknown', JSON.stringify(change));
  }
  const p = pull(node), e = readiness(p, node, page(), now);
  assert.equal(clearance(p, e, now + 120000).stale, true);
  assert.equal(clearance(p, e, now - 1).state, 'unknown');
  assert.equal(clearance(p, e, now, false).state, 'unknown');
  for (const change of [{number: 2}, {state: 'CLOSED'}, {headRefOid: base}, {baseRefName: 'Main'}, {baseRefOid: head},
    {updatedAt: ago(1)}, {isDraft: true}, {commits: commit(null)}]) {
    assert.equal(clearance(pull({...node, ...change}), e, now).state, 'unknown');
    assert.equal(check(change, page(), node).state, 'unknown');
  }
  const failed = commit({state: 'ERROR'});
  assert.deepEqual(clearance(pull({...node, commits: failed}), null, now).why, ['Checks failed']);
  assert.deepEqual(clearance(pull({...node, commits: failed, headRefOid: base}), null, now).why, []);
});

test('details are read in a bounded rotation, once per project and destination, with backoff and a quota floor', async () => {
  const list = Array.from({length: 45}, (_, i) => pull({...node, number: i + 1, baseRefName: 'a"b'}));
  const calls = [], get = clearanceReader(async (q, timeout, strict) => {
    assert.equal(timeout, 8000); assert.equal(strict, true);
    calls.push(q);
    if (calls.length === 3) throw Error('offline');
    return {a0: {nameWithOwner: 'A/Shop', b0: page(), p0: {...node, number: calls.length === 1 ? 1 : 21, baseRefName: 'a"b'}}};
  });
  await get(list, now, 300); await get(list, now, null);
  assert.equal(calls.length, 0);
  const first = await get(list, now, 500);
  assert.equal(first.get('a/shop#1').state, 'ready');
  assert.equal(first.size, 1);
  await get(list, now + 1000, 500);
  assert.equal(calls.length, 1);
  const second = await get(list, now + 20000, 500);
  assert.equal(second.size, 2);
  assert.match(calls[1], /number:21\)/);
  assert.equal((await get(list, now + 40000, 500)).size, 0);
  await get(list, now + 60000, 500);
  assert.equal(calls.length, 3);
  assert.match(calls[2], /number:45\)/);
  for (const q of calls) {
    assert.match(q, /^query\{/);
    assert.equal(q.split('{').length, q.split('}').length);
    assert.ok(q.includes(JSON.stringify('a"b')));
    assert.equal(q.match(/:repository\(/g).length, 1);
    assert.equal(q.match(/:pullRequests\(/g).length, 1);
    assert.equal(q.match(/:pullRequest\(/g).length, 20);
    assert.doesNotMatch(q, /mutation|logUrl|detailsUrl|output|description|message/);
  }
});

test('a missing update, wrong repository, old head or low quota cannot reuse the previous clearance', async () => {
  for (const bad of [null, {}, {nameWithOwner: 'x/shop', b0: page(), p0: node}, {nameWithOwner: repo, b0: page(), p0: {...node, headRefOid: base}}]) {
    let answer = {nameWithOwner: repo, b0: page(), p0: node};
    const read = clearanceReader(async () => ({a0: answer})), ps = [pull(node)];
    assert.equal((await read(ps, now, 500)).size, 1);
    answer = bad;
    assert.equal((await read(ps, now + 20000, 500)).size, 0);
  }
  const read = clearanceReader(async () => ({a0: {nameWithOwner: repo, b0: page(), p0: node}})), ps = [pull(node)];
  assert.equal((await read(ps, now, 500)).size, 1);
  assert.equal((await read(ps, now + 1000, 2)).size, 0);
});

test('visible standalone and branch-only PRs refresh even after falling out of the updated search', () => {
  const standalone = pull({...node, commits: commit(null)});
  const branch = pull({...node, number: 6, headRefName: 'work'});
  branch.checks.started = ago(2);
  const prs = new Map([standalone, branch, pull({...node, number: 7, state: 'MERGED', mergedAt: ago(1)}),
    pull({...node, number: 8, state: 'CLOSED', closedAt: ago(1)}), pull({...node, number: 9, isDraft: true})].map(p => [p.key, p]));
  const reports = {m: {jobs: [{id: 'j', repo, prs: [], heads: ['work'],
    runs: [{n: 1, status: 'completed', asked: ago(5), started: ago(5), done: ago(1)}]}]}};
  const batch = coreQueue();
  const due = (at, points = 4700) => batch(new Set(), flights(reports, prs, at).flatMap(f => f.prs.map(k => prs.get(k))), at, points);
  assert.equal(due(now + 59999).size, 0);
  assert.equal(due(now + 60000, 300).size, 0);
  const open = new Set([standalone.key, branch.key]);
  assert.deepEqual(due(now + 60000), open);
  for (const p of [standalone, branch]) p.github.at = now + 60000;
  assert.equal(due(now + 80000).size, 0);
  assert.deepEqual(due(now + 135000), open);
  const e = readiness(standalone, {...node, commits: commit(null)}, page(), now + 135000);
  assert.equal(clearance(standalone, e, now + 135000).state, 'ready');
  delete standalone.github;
  assert.equal(clearance(standalone, e, now + 135000).state, 'unknown');
  assert.deepEqual(due(now + 135000), open);
});

test('standby refresh shares the 80 PR cap and drops queued PRs that are no longer visible', () => {
  const batch = coreQueue(), wanted = () => new Set(Array.from({length: 80}, (_, i) => 'a/shop#' + (i + 10)));
  const a = pull(node), b = pull({...node, number: 6});
  assert.deepEqual(batch(wanted(), [a, b], now + 60000, 4700), wanted());
  const next = batch(wanted(), [b], now + 80000, 4700);
  assert.equal(next.size, 80);
  assert.ok(next.has(b.key) && !next.has(a.key));
});

test('missing, failed and expired core reads invalidate cached decisions before rotation', async () => {
  const p = pull(node), e = readiness(p, node, page(), now);
  let calls = 0;
  const get = clearanceReader(async () => {
    calls++;
    return {a0: {nameWithOwner: repo, b0: page(), p0: node}};
  });
  assert.equal((await get([p], now, 4700)).get(p.key).state, 'ready');
  assert.equal((await get([], now + 1000, 4700)).size, 0);
  assert.equal((await get([p], now + 2000, 4700)).size, 0);
  const missing = pull({...node, incomplete: true});
  assert.equal((await get([missing], now + 20000, 4700)).size, 0);
  assert.equal(clearance(missing, e, now).state, 'unknown');
  assert.equal((await get([p], now + 120000, 4700)).size, 0);
  assert.equal(clearance(p, {...e, at: now + 120000}, now + 120000).state, 'unknown');
  assert.equal(calls, 1);
});

test('two repositories with the same PR number keep their reviews and stack bases separate', async () => {
  const other = {...node, repository: {nameWithOwner: 'b/shop'}, reviewDecision: 'CHANGES_REQUESTED'};
  const get = clearanceReader(async () => ({
    a0: {nameWithOwner: repo, p0: node, b0: page(parent)},
    a1: {nameWithOwner: 'b/shop', p1: other, b1: page()}
  }));
  const decisions = await get([pull(node), pull(other)], now, 500);
  assert.deepEqual(decisions.get('a/shop#5').why, ['Based on open PR #2']);
  assert.deepEqual(decisions.get('b/shop#5').why, ['Changes requested']);
});

test('local evidence is allowlisted, bounded and scoped to the actual run even when a queued turn follows', () => {
  const runs = [{n: 1, status: 'completed', asked: ago(20), started: ago(20), done: ago(15)},
    {n: 2, status: 'running', asked: ago(10), started: ago(10)}, {n: 3, status: 'queued', asked: ago(1)}];
  const x = {run: 2, at: now - 1000, label: 'pytest', result: 'failed', edits: 3};
  assert.deepEqual(cleanLocal({...x, args: 'SECRET', sha: head}, runs, now), x);
  assert.equal(cleanLocal({...x, edits: 1000}, runs, now).edits, 999);
  assert.equal(cleanLocal({...x, result: 'SECRET'}, runs, now).result, 'unknown');
  for (const invalid of [{run: 1}, {run: 3}, {label: 'pytest SECRET'}, {label: ['pytest']}, {at: '1'}, {at: now + 300001}, {edits: null}, {edits: -1}])
    assert.equal(cleanLocal({...x, ...invalid}, runs, now), undefined);
  const f = flights({m: {jobs: [{id: 'j', prs: [], runs, local: x}]}}, new Map(), now);
  assert.equal(f[0].local, undefined);
  assert.deepEqual(f[1].local, x);
  assert.equal(state(f[1])[1], 'air');
});
