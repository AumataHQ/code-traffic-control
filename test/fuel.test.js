import {test} from 'node:test'; import assert from 'node:assert/strict'; import {pool, dry, gauge, order} from '../fuel.js';
const H = 36e5, NOW = 1e12, WEEK = 10080, lim = (left, o = {}) => ({id: 'w', name: null, part: false, mins: WEEK, left, resets: NOW + 100 * H, read: NOW, ...o}), tank = (limits, o = {}) => ({app: 'codex', id: 'a', name: null, read: NOW, credits: null, limits, ...o});
const steady = (from, to, hours) => [...Array(hours + 1).keys()].map(i => ({at: NOW - (hours - i) * H, left: from + (to - from) * i / hours, resets: NOW + 100 * H}));
const read = (left, past = [], o) => gauge(pool([tank([lim(left, o)])])[0], () => past, NOW);

test('machines on one account share a tank, and the newest reading counts', () => {
  const l = pool([tank([lim(40, {read: NOW - H})], {read: NOW - H, credits: 9, name: 'Codex · Account 3'}), tank([lim(30)], {credits: 5}), tank([lim(80)], {id: 'b', name: 'Codex · Account 2'})]);
  assert.deepEqual(l.map(t => [t.name, t.limits.length, t.limits[0].left, t.credits]), [['Codex', 1, 30, 5], ['Codex · Account 2', 1, 80, null]]);
});
test('the pace says when it runs dry', () => {
  assert.equal(Math.round((dry(steady(60, 36, 12), WEEK, NOW) - NOW) / H), 18);
  assert.equal(dry(steady(60, 59, 12), WEEK, NOW), null, 'hardly used');
  assert.equal(dry(steady(60, 50, 1), WEEK, NOW), null, 'only an hour to go on');
  assert.equal(dry([], WEEK, NOW), null);
});
test('an old burst doesn’t count, and neither does what was used before a refill', () => {
  assert.equal(dry([{at: NOW - 40 * H, left: 90, resets: 0}, {at: NOW - 30 * H, left: 50, resets: 0}], WEEK, NOW), null);
  const a = [{at: NOW - 10 * H, left: 5, resets: NOW - 9 * H}, {at: NOW - 8 * H, left: 100, resets: NOW + 160 * H}, {at: NOW, left: 92, resets: NOW + 160 * H}]; assert.equal(Math.round((dry(a, WEEK, NOW) - NOW) / H), 92);
});
test('levels', () => {
  assert.deepEqual([100, 26, 25, 10, 1, 0].map(n => read(n).level), ['ok', 'ok', 'low', 'critical', 'critical', 'empty']);
  assert.equal(read(40, steady(64, 40, 12)).level, 'short'); assert.equal(read(40, steady(43, 40, 12)).level, 'ok', 'slow enough to last');
  assert.equal(read(90, steady(100, 90, 6)).level, 'ok', 'more than a day away, so not a warning yet'); assert.ok(read(90, steady(100, 90, 6)).limits[0].dry, 'but the time is shown');
});
test('a reading from before the last refill says nothing', () => { const g = read(5, [], {resets: NOW - H}); assert.deepEqual([g.level, g.left], [null, null]); });
test('the lowest limit counts, but one model’s own limit doesn’t empty the tank', () => {
  const g = gauge(pool([tank([lim(70), lim(20, {id: 's', mins: 300, resets: NOW + H}), lim(0, {id: 'm', name: 'Big', part: true})])])[0], () => [], NOW); assert.deepEqual([g.level, g.left, g.by], ['low', 20, 's']); assert.equal(g.limits.at(-1).level, 'empty');
});
test('the one in most trouble comes first', () => assert.deepEqual(order([['ok', 80], [null, null], ['empty', 0], ['ok', 30], ['short', 40]].map(([level, left], i) => ({level, left, name: 'n' + i}))).map(t => t.name), ['n2', 'n4', 'n3', 'n0', 'n1']));
