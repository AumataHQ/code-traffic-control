import test from 'node:test';
import assert from 'node:assert/strict';
import {landingReader, read} from '../github.js';

const time = n => new Date(Date.UTC(2026, 11, 30, 12, n)).toISOString(), now = Date.parse(time(9));
const repo = 'a/shop', base = 'stable/one', sha = '1'.repeat(40), tip = '2'.repeat(40);
const node = {number: 4, repository: {nameWithOwner: repo}, mergedAt: time(0), baseRefName: base, mergeCommit: {oid: sha}};
const p = read(node), map = (...ps) => new Map(ps.map(p => [p.key, p])), ref = {prefix: 'refs/heads/', name: base};
const deploy = {ref, commitOid: sha, createdAt: time(2), environment: 'production', latestStatus: {state: 'FAILURE', createdAt: time(3), logUrl: 'PRIVATE'}};
const commit = {oid: tip, committedDate: time(4), message: `Revert "PRIVATE"\n\nThis reverts commit ${sha}.`};
const answer = (deployments = [], history = [], other = {}) => ({a0: {nameWithOwner: 'A/Shop', deployments: {nodes: deployments}, b0: {...ref, target: {oid: tip, history: {nodes: history}}}, ...other}});
const observe = async (data, pull = p) => (await landingReader(async () => data)(map(pull), now, 500)).get(p.key);

test('deployments need explicit evidence on the right repository, branch, commit and date', async () => {
  for (const change of [{ref: null}, {ref: {...ref, name: 'main'}}, {ref: {...ref, prefix: 'refs/tags/'}}, {commitOid: tip},
    {createdAt: time(-1)}, {latestStatus: {state: 'SUCCESS', createdAt: time(1)}}]) assert.equal(await observe(answer([{...deploy, ...change}])), undefined);
  assert.equal(await observe(answer([deploy], [], {nameWithOwner: 'fork/shop'})), undefined);
  const fresh = await observe(answer([deploy, {...deploy, latestStatus: {state: 'SUCCESS', createdAt: time(2)}}, {...deploy, environment: 'other', latestStatus: null, state: 'IN_PROGRESS'}]));
  assert.deepEqual(fresh.deployments.map(d => [d.environment, d.state, d.at]), [['production', 'failed', Date.parse(time(3))], ['other', 'pending', Date.parse(time(2))]]);
  assert.doesNotMatch(JSON.stringify(fresh), /PRIVATE/);
  const success = await observe(answer([{...deploy, latestStatus: {state: 'SUCCESS', createdAt: time(5)}}]), fresh);
  assert.deepEqual(success.deployments.map(d => d.state), ['passed', 'pending']);
  const inactive = {...deploy, createdAt: time(1), latestStatus: {state: 'INACTIVE', createdAt: time(6)}};
  assert.equal(await observe(answer([inactive]), success), undefined, 'retiring an old deployment cannot replace a newer one');
  assert.deepEqual(read(node, success).deployments, success.deployments);
  assert.equal(read({...node, mergeCommit: {oid: tip}}, success).deployments, undefined);
  assert.equal(await observe(answer([], [], {deployments: null}), fresh), undefined, 'missing permission leaves the saved evidence alone');
});

test('only full revert notices in later destination history identify a revert and only IDs and dates survive', async () => {
  for (const change of [{message: 'Revert #4'}, {message: 'Fix after ' + sha}, {message: 'This reverts commit 1111111.'},
    {message: 'This reverts commit ' + tip + '.'}, {committedDate: time(-2)}, {oid: sha}, {oid: 'invalid'}]) {
    assert.equal((await observe(answer([], [{...commit, ...change}])))?.revert, undefined);
  }
  for (const message of [commit.message, `Revert "PRIVATE"\n\nThis reverts commit ${sha}, reversing\nchanges made to ${tip}.`]) {
    const update = await observe(answer([], [{...commit, message}]));
    assert.deepEqual(update.revert, {at: Date.parse(time(4)), sha: tip, u: 'https://github.com/a/shop/commit/' + tip});
    assert.deepEqual(update.tip, {at: Date.parse(time(4)), sha: tip});
    assert.doesNotMatch(JSON.stringify(update), /PRIVATE/);
    assert.equal(await observe(answer(), update), undefined);
    assert.deepEqual(read(node, update).revert, update.revert);
  }
  const data = answer([], [commit]); data.a0.b0.name = 'main';
  assert.equal(await observe(data), undefined);
});

test('optional reads group destinations, quote branch names, respect the budget and rotate through unavailable repositories', async () => {
  const calls = [], get = landingReader(async q => { calls.push(q); return {a0: null}; });
  const list = Array.from({length: 12}, (_, i) => read({...node, number: i + 1, repository: {nameWithOwner: 'a/site' + i}}));
  list[0].base = 'v"2'; list.splice(1, 0, {...list[0], key: 'a/site0#23', number: 23}, {...list[0], key: 'a/site0#24', number: 24, base: 'main'});
  const all = map(...list);
  await get(all, now, 300);
  await get(map({...p, merged: time(-1500)}), now, 500);
  await get(map({...p, base: null}), now, 500);
  assert.equal(calls.length, 0);
  await get(all, now, 500); await get(all, now + 30000, 500);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^query\{/);
  assert.equal((calls[0].match(/history\(first:30/g) || []).length, 8);
  assert.equal((calls[0].match(/parents\(first:3\)\{nodes\{oid\}\}/g) || []).length, 8);
  assert.equal(calls[0].split('{').length, calls[0].split('}').length);
  assert.equal((calls[0].match(/deployments\(first:30/g) || []).length, 7);
  assert.ok(calls[0].includes(JSON.stringify('refs/heads/v"2')));
  assert.doesNotMatch(calls[0], /mutation|environmentUrl|logUrl|description|payload/);
  await get(all, now + 60000, 500);
  assert.match(calls[1], /name:"site11"/);
});

test('an optional query that fails returns no updates and backs off', async () => {
  let calls = 0;
  const get = landingReader(async () => { calls++; throw Error('PRIVATE'); });
  assert.equal((await get(map(p), now, 500)).size, 0);
  assert.equal((await get(map(p), now + 60000, 500)).size, 0);
  assert.equal(calls, 1);
});

test('a squash can explicitly revert more than one merge', async () => {
  const other = read({...node, number: 5, mergeCommit: {oid: '3'.repeat(40)}});
  const squash = {...commit, message: commit.message + '\n\nThis reverts commit ' + other.sha + '.'};
  const changes = await landingReader(async () => answer([], [squash]))(map(p, other), now, 500);
  for (const x of [p, other]) assert.equal(changes.get(x.key).revert.sha, tip);
});

test('a revert of a revert restores the merge and retains both links across reads', async () => {
  const restore = {oid: '4'.repeat(40), committedDate: time(6), message: 'This reverts commit ' + tip + '.'};
  const reverted = await observe(answer([], [commit]));
  const restored = await observe(answer([], [restore]), read(node, reverted));
  assert.equal(restored.revert, undefined);
  assert.equal(restored.restored.u, 'https://github.com/a/shop/commit/' + restore.oid);
  assert.deepEqual(restored.restored.revert, reverted.revert);
  const together = await observe(answer([], [restore, commit]));
  assert.deepEqual(together.restored, restored.restored);
  assert.equal(together.revert, undefined);
  assert.equal(await observe(answer([], [commit]), read(node, restored)), undefined, 'older history cannot undo a restoration');
  const again = {oid: '5'.repeat(40), committedDate: time(7), message: 'This reverts commit ' + restore.oid + '.'};
  assert.equal((await observe(answer([], [again]), restored)).revert.sha, again.oid);
});

const parents = (...ids) => ({nodes: ids.map(oid => ({oid}))});
const b = {...commit, parents: parents(sha)};
const c = {oid: '3'.repeat(40), committedDate: time(5), message: 'Merge PRIVATE', parents: parents(sha, b.oid)};
const d = {oid: '4'.repeat(40), committedDate: time(6), message: `This reverts commit ${c.oid}, reversing\nchanges made to ${sha}.`, parents: parents(c.oid)};
const e = {oid: '5'.repeat(40), committedDate: time(7), message: 'Merge PRIVATE', parents: parents(c.oid, d.oid)};
function graph(...nodes) {
  return answer([], [], {b0: {...ref, target: {oid: nodes[0].oid, history: {nodes}}}});
}

test('reverting the destination merge that brought in a revert also restores the original change', async () => {
  const both = await observe(graph(e, d, c, b));
  assert.equal(both.revert, undefined);
  assert.equal(both.restored.u, 'https://github.com/a/shop/commit/' + d.oid);
  assert.equal(both.restored.revert.u, 'https://github.com/a/shop/commit/' + b.oid);
  assert.deepEqual(both.restored.revert.merge, {sha: c.oid, at: Date.parse(time(5)), parent: sha});
  assert.doesNotMatch(JSON.stringify(both), /PRIVATE/);
  const first = await observe(graph(c, b));
  assert.equal(first.revert.sha, b.oid);
  const saved = read(node, JSON.parse(JSON.stringify(first)));
  const second = await observe(graph(e, d), saved);
  assert.deepEqual(second.restored, both.restored, 'the first merge left the bounded history before the second read');
  assert.equal(await observe(graph(e, d, c, b), read(node, second)), undefined);
  const again = {oid: '6'.repeat(40), committedDate: time(8), message: `This reverts commit ${e.oid}.`, parents: parents(e.oid)};
  assert.equal((await observe(graph(again), second)).revert.sha, again.oid);
});

test('unproven merge ancestry and a different Git mainline cannot clear a revert', async () => {
  const other = '7'.repeat(40);
  for (const history of [
    [e, d, {...c, parents: parents(b.oid, sha)}, b],
    [e, d, {...c, parents: parents(sha, b.oid, other)}, b],
    [e, d, {...c, parents: parents(sha, other)}, b],
    [e, d, c, {...b, parents: parents(other)}],
    [e, d, c, {...b, parents: undefined}],
    [{...e, parents: parents(sha, d.oid)}, d, c, b],
    [e, {...d, message: d.message.replace(sha, b.oid)}, c, b],
    [e, {...d, committedDate: time(3)}, c, b],
    [e, {...d, message: 'Revert #' + c.oid}, c, b]
  ]) {
    const x = await observe(graph(...history));
    assert.equal(x.revert.sha, b.oid);
    assert.equal(x.restored, undefined);
  }
});
