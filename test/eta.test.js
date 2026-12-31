import test from 'node:test'; import assert from 'node:assert/strict'; import {guess, begun, moved, lateAfter, MIN} from '../eta.js';
const f = (o = {}) => ({id: 'a@9', p: 'x/y', via: 't3', by: 'Claude', machine: 'm', ph: [[0, 'air', '']], ...o}), h = (n, took, o = {}) => Array.from({length: n}, (_, i) => ({...f({id: 'h' + i + '@2'}), took: (typeof took === 'function' ? took(i) : took) * MIN, ...o}));
test('too little history: no ETA', () => { assert.equal(guess(f(), h(4, 5)), null); assert.equal(guess(f(), h(7, 5, {by: 'Other', p: 'z/z'})), null); });
test('half of similar flights beat it, and about 5 in 6 beat the slow one', () => { const past = h(31, i => i + 1).slice(-30), g = guess(f(), past), beat = m => past.filter(p => p.took < m).length; assert.deepEqual([beat(g.ms), beat(g.slow), g.from, g.n], [15, 25, 'this agent on this project', 30]); });
test('its own session counts first, then the project, then the agent, then anyone', () => {
  const own = h(3, 40).map((x, i) => ({...x, id: 'a@' + i})), from = (o, past) => { const g = guess(f(o), past); return [g.ms / MIN, g.from]; };
  assert.deepEqual(from({}, [...h(9, 5), ...own]), [40, 'this session']);
  assert.deepEqual(from({p: 'new/repo'}, h(9, 5)), [5, 'this agent on any project']);
  assert.deepEqual(from({p: 'new/repo', by: 'New'}, h(9, 5)), [5, 'any agent']);
});
test('a session\'s first job is judged by other first jobs where there are enough', () => {
  const later = h(20, 3), first = n => h(n, 25).map((x, i) => ({...x, id: 'n' + i + '@1'}));
  assert.equal(guess(f({id: 'b@1'}), [...first(5), ...later]).ms / MIN, 25); assert.equal(guess(f({id: 'b@11'}), [...first(5), ...later]).ms / MIN, 3); assert.equal(guess(f({id: 'b@1'}), [...first(4), ...later]).ms / MIN, 3);
});
test('during the flight, only flights that ran at least this long count', () => {
  const past = h(30, i => i + 1); assert.equal(guess(f(), past, 20 * MIN).ms / MIN, 25.5); assert.equal(guess(f(), past, 20 * MIN).n, 10);
  for (let e = 0; e < 25; e++) { const g = guess(f(), past, e * MIN); assert.ok(g.ms >= (e + 1) * MIN && g.slow >= g.ms, e + ' min'); }
  assert.equal(guess(f(), past, 40 * MIN), null, 'longer than all of them: no ETA');
});
test('an ETA moves only for a real difference, or once it has passed', () => {
  const m = (was, next, now) => moved(was === null ? null : was * MIN, next * MIN, now * MIN);
  assert.deepEqual([m(null, 10, 0), m(10, 12, 0), m(10, 13, 0), m(10, 7, 0), m(100, 110, 0), m(100, 130, 0), m(10, 11, 10)], [true, false, true, true, false, true, true]);
});
test('late is 15 minutes past the first ETA, and slower than most', () => assert.deepEqual([lateAfter(10 * MIN, 12 * MIN) / MIN, lateAfter(10 * MIN, 60 * MIN) / MIN, lateAfter(10 * MIN) / MIN], [25, 60, 25]));
test('only the latest flights count', () => assert.equal(guess(f(), [...h(50, 90), ...h(30, 6)]).ms / MIN, 6));
test('pull requests nobody reported are judged by pull requests only', () => { const pr = f({machine: null, via: '', by: 'Codex'}); assert.equal(guess(pr, h(30, 5)), null); assert.equal(guess(pr, h(9, 12, {machine: null, p: 'other/z'})).from, 'pull requests in any project'); assert.equal(guess(f({p: 'q/q', by: 'New'}), h(30, 5, {machine: null})), null); });
test('never sooner than a minute from now', () => { assert.equal(guess(f(), h(20, .1)).ms, MIN); assert.equal(guess(f(), h(20, 5.2), 5 * MIN).ms, 6 * MIN); });
test('the clock starts at takeoff, not in the queue', () => { assert.equal(begun(f({ph: [[1, 'line'], [5, 'air']]})), 5); assert.equal(begun(f({ph: [[1, 'line']]})), null); assert.equal(begun(f({machine: null, ph: [[3, 'check']]})), 3); });
