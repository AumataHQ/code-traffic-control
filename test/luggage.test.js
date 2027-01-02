import test from 'node:test';
import assert from 'node:assert/strict';
import {evidence, luggage} from '../luggage.js';
import {flights, state} from '../flights.js';
import {clashes} from '../clash.js';

const now = Date.UTC(2026, 10, 15, 12), ago = m => now - m * 60000, iso = m => new Date(ago(m)).toISOString();
const job = (id, m = 10, more = {}) => ({id, title: id, repo: 'a/b', prs: [], runs: [
  {n: 1, status: m ? 'completed' : 'running', asked: iso(20), started: iso(20), done: m ? iso(m) : null}], ...more});
const bag = {first: ago(9), checked: ago(.1), tree: 'worker', dirty: [], commits: ['123456781234'], committed: ago(12), fetched: ago(6)};
const work = (o = {}) => [{repo: 'a/b', place: 'p', dir: 'd', files: [], branch: 'feature', base: iso(20), ...evidence({...bag, ...o})}];
function read({w = work(), parent, others = [], pull = [], machine = {}, child = {}, at = now} = {}) {
  const prs = new Map(pull.map((p, i) => [i, {repo: 'a/b', branch: 'feature', draft: true, ...p}]));
  const all = flights({m: {jobs: [job('child', 10, {parent, work: w, ...child}), ...others]}}, prs, at);
  const seen = luggage(all, prs, {m: {ok: true, heard: at, ...machine}}, at, 45000);
  return all.filter(f => f.job === 'child').map(f => ({phase: state(f)[1], b: seen.get(f)?.[0]}));
}
const one = o => read(o)[0].b;
test('finishing without a PR is still a landing, with no luggage unless there is evidence', () => {
  assert.deepEqual(read({w: []}), [{phase: 'land', b: undefined}]);
  assert.equal(one({w: [{files: ['a.js']}]}), undefined);
  assert.equal(one().state, 'lost');
  assert.equal(one({w: work({dirty: ['a.js'], commits: [], fetched: null})}).state, 'lost');
  assert.equal(one({w: work({unused: true, commits: []})}).state, 'lost');
});
test('a second Git check must be at least one minute later and past the five-minute grace period', () => {
  assert.equal(one({w: work({first: ago(.2)})}), undefined);
  assert.equal(one({w: work({first: ago(12)})}), undefined);
  assert.equal(one({w: work({first: ago(3)}), child: job('child', 4)}), undefined);
  assert.equal(one({w: work({checked: ago(3.1)})}), undefined);
  assert.equal(one({at: now + 600000}), undefined, 'a heartbeat cannot refresh a Git check');
  assert.equal(one({machine: {heard: ago(1)}}), undefined);
  assert.equal(one({machine: {ok: false}}), undefined);
  assert.equal(one({machine: {cant: ['Codex']}}), undefined);
});
test('active parent is pending, unknown parent unconfirmed, a finished parent gets a new grace period', () => {
  const parent = 'owner', worker = {subagent: true}, child = m => one({parent, child: worker, others: [job(parent, m)]});
  assert.equal(child(null).state, 'pending');
  assert.equal(child(null).parent, 'owner@1');
  assert.equal(one({parent, child: worker}).state, 'unconfirmed');
  assert.equal(child(3), undefined);
  assert.equal(child(6).state, 'lost');
});
test('T3 lineage alone gives no handoff, while collision checks and other reporters keep their parents', () => {
  const parent = 'owner', others = [job(parent, null)];
  for (const subagent of [undefined, false, 'true', 1]) {
    const child = {via: 't3', subagent};
    assert.equal(one({parent, child, others}).state, 'lost');
    assert.equal(one({parent, child, others: [job(parent, 1)]}).state, 'lost');
    assert.equal(one({parent, child}).missingParent, undefined);
  }
  for (const via of ['codex', 'claude']) assert.equal(one({parent, child: {via}, others}).state, 'pending');
  const w = [{repo: 'a/b', dir: 'dir', files: ['same']}];
  const jobs = [job('fork', null, {via: 't3', parent, work: w}), job(parent, null, {work: w})];
  const all = flights({m: {jobs}}, new Map(), now);
  assert.equal(all[0].parent, parent);
  assert.deepEqual(clashes(all, new Map(), new Map()), []);
});
test('a unique parent on another machine can receive the handoff, unless its reporter is quiet', () => {
  const all = flights({m: {jobs: [job('child', 10, {parent: 'remote', subagent: true, work: work()})]}, n: {jobs: [job('remote', null)]}}, new Map(), now);
  const check = heard => luggage(all, new Map(), {m: {ok: true, heard: now}, n: {ok: true, heard}}, now, 45000).get(all[0])[0];
  assert.equal(check(now).state, 'pending');
  assert.equal(check(ago(1)).state, 'unconfirmed');
});
test('stale, absent and pre-commit remote data cannot establish that a commit is unpushed', () => {
  for (const fetched of [null, ago(35), ago(13), ago(-1)]) {
    assert.equal(one({w: work({fetched})}).state, 'unconfirmed');
    const mixed = one({w: work({fetched, dirty: ['x']})});
    assert.equal(mixed.state, 'lost');
    assert.equal(mixed.fresh, false);
  }
  assert.equal(one({w: work({committed: null})}).state, 'unconfirmed');
});
test('an aging fetch downgrades the same commit to push unknown while the Git check is still current', () => {
  const w = work({committed: ago(35), fetched: ago(29)}), before = one({w}), later = one({w, at: now + 120000});
  assert.equal(before.state, 'lost');
  assert.equal(before.fresh, true);
  assert.equal(later.state, 'unconfirmed');
  assert.equal(later.fresh, false);
  assert.deepEqual(later.commits, before.commits);
});
test('matching PR pushes and merges cover commits, without concealing uncommitted edits', () => {
  for (const p of [{pushed: iso(12)}, {merged: iso(7)}]) {
    assert.equal(one({pull: [p]}), undefined);
    const b = one({pull: [p], w: work({dirty: ['new']})});
    assert.deepEqual(b.commits, []);
    assert.deepEqual(b.dirty, ['new']);
  }
  for (const p of [{pushed: iso(15)}, {pushed: iso(7), repo: 'other/repo'}, {pushed: iso(7), branch: 'else'}])
    assert.equal(one({pull: [p]}).state, 'lost');
});
test('a new owner covers the branch or folder, a new turn replaces its own old evidence', () => {
  const take = change => one({others: [job('next', null, {work: [{...work()[0], ...change, files: ['x']}]})]});
  assert.equal(take({branch: 'different'}), undefined);
  assert.equal(take({dir: 'elsewhere'}), undefined);
  assert.equal(take({dir: 'elsewhere', branch: 'else'}).state, 'lost');
  const runs = [...job('a', 25).runs, {...job('a').runs[0], n: 2}];
  assert.deepEqual(read({child: {runs}}).map(x => x.b?.state), [undefined, 'lost']);
  assert.equal(one({child: job('child', null)}), undefined);
});
test('a follow-up cancelled before starting leaves the original flight and grace period intact', () => {
  for (const [status, ended] of [['cancelled', 15], ['cancelled', 1], ['failed', 1], ['interrupted', 1], ['rolled_back', 1]]) {
    const child = job('child', 10, {work: work({dirty: ['mine']})});
    child.runs.push({n: 2, status, asked: iso(16), started: null, done: iso(ended)});
    const all = flights({m: {jobs: [child]}}, new Map(), now);
    assert.deepEqual(all.map(f => [f.id, state(f)[1], f.luggage?.done]), [['child@1', 'land', ago(10)]]);
    assert.equal(one({child}).state, 'lost');
    // A job that never started can still show its stop, but has no writer.
    const never = {...child, runs: child.runs.slice(1)};
    assert.deepEqual(read({child: never}), [{phase: 'stop', b: undefined}]);
  }
});
test('an unstarted cancellation cannot stop an active parent or replace a real queued or started turn', () => {
  const parent = job('owner', null, {work: [{dir: 'parent', files: ['a']}]});
  const cancelled = {n: 2, status: 'cancelled', asked: iso(16), started: null, done: iso(15)};
  parent.runs.push(cancelled);
  const [active] = flights({m: {jobs: [parent]}}, new Map(), now);
  assert.equal(state(active)[1], 'air');
  assert.deepEqual(active.work, parent.work);
  assert.equal(one({parent: parent.id, child: {subagent: true}, others: [parent]}).state, 'pending');
  const queued = {n: 3, status: 'queued', asked: iso(12), started: null, done: null};
  const runs = [...job('child').runs, cancelled, queued, {...cancelled, n: 4, done: iso(1)}];
  const child = {runs};
  assert.deepEqual(read({child}).map(f => [f.phase, f.b]), [['land', undefined], ['line', undefined]]);
  queued.status = 'failed'; queued.started = iso(9); queued.done = iso(8);
  const all = flights({m: {jobs: [job('child', 10, {runs, work: work({first: ago(7)})})]}}, new Map(), now);
  assert.deepEqual(all.map(f => [f.id, state(f)[1], f.luggage?.done]),
    [['child@1', 'land', undefined], ['child@3', 'stop', ago(8)]]);
});
test('historical collision entries claim neither the checkout nor the branch', () => {
  const entry = {repo: 'a/b', dir: 'd', branch: 'feature', files: ['x'], historical: true};
  const active = w => job('next', null, {work: [{...entry, dir: 'new', branch: 'new', historical: false}, w]});
  for (const w of [entry, {...entry, dir: 'elsewhere'}, {...entry, branch: 'other'}]) {
    assert.equal(one({others: [active(w)]}).state, 'lost');
    for (const historical of [undefined, false, 'true']) assert.equal(one({others: [active({...w, historical})]}), undefined);
  }
  const owner = job('owner', null, {work: [{...entry, historical: false}]});
  assert.equal(one({parent: 'owner', child: {subagent: true}, others: [owner, active(entry)]}).state, 'pending');
  const running = flights({m: {jobs: [owner, active(entry)]}}, new Map(), now);
  assert.deepEqual(clashes(running, new Map(), new Map()).map(c => c.files), [['x']]);
});
test('the wire format rejects unsafe paths, unbounded lists and anything outside its fields', () => {
  assert.deepEqual(evidence(null), {});
  assert.deepEqual(evidence({...bag, first: undefined}), {});
  assert.deepEqual(evidence({...bag, tree: '/absolute', unused: true, commits: ['not a hash']}), {});
  const b = evidence({...bag, dirty: ['../etc', 'a/../b', '/tmp/x', 'a\nb', 'ok', 'ok'], command: 'private', prompt: 'private'}).luggage;
  assert.deepEqual(b.dirty, ['ok']);
  assert.equal(JSON.stringify(b).includes('private'), false);
  assert.equal(evidence({...bag, dirty: Array.from({length: 40}, (_, i) => i + '.js')}).luggage.dirty.length, 12);
});
