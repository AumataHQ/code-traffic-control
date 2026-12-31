import {test} from 'node:test'; import assert from 'node:assert/strict'; import {initials, codes, next, letter} from '../sign.js';
test('a machine’s code comes from its name', () => assert.deepEqual(['GlassHouse', 'GreenUnit', 'OVA Box01', 'studio', 'my-server', 'MacBook Pro', 'm5pro'].map(initials), ['GH', 'GU', 'OV', 'ST', 'MS', 'MB', 'M5']));
test('no two machines share a code, and adding one changes none of the others', () => {
  const a = {a: {name: 'GlassHouse'}, b: {name: 'GoldHorse'}, c: {name: 'GreyHound'}}, x = codes(a); assert.equal(x.a, 'GH'); assert.equal(new Set(Object.values(x)).size, 3);
  assert.deepEqual({...codes({...a, d: {name: 'GrandHotel'}}), d: undefined}, {...x, d: undefined});
  const many = Object.fromEntries([...Array(120).keys()].map(i => ['m' + i, {name: 'GlassHouse'}])), y = Object.values(codes(many)); assert.equal(new Set(y).size, 120); assert.ok(y.every(c => /^[A-Z][A-Z0-9]$/.test(c) && c !== 'PR'));
});
test('a code you chose wins, and one that can’t be used is ignored', () => {
  assert.deepEqual(codes({a: {name: 'GlassHouse'}, b: {name: 'Other', code: 'gh'}}).b, 'GH'); assert.notEqual(codes({a: {name: 'GlassHouse'}, b: {name: 'Other', code: 'gh'}}).a, 'GH');
  assert.equal(codes({a: {name: 'GlassHouse', code: 'HALO!'}}).a, 'GH'); assert.equal(codes({a: {name: 'GlassHouse', code: 'HAL'}}).a, 'HAL');
});
test('PR is never a machine', () => { assert.notEqual(codes({a: {name: 'PowerRack'}}).a, 'PR'); assert.notEqual(codes({a: {name: 'X1', code: 'PR'}}).a, 'PR'); });
test('names with nothing to go on still get a code', () => { const c = Object.values(codes({a: {name: '7'}, b: {name: '机器'}, c: {name: ''}, d: {}})); assert.equal(new Set(c).size, 4); assert.ok(c.every(x => /^[A-Z][A-Z0-9]$/.test(x)), c.join()); });
test('numbers go up from 100, skip those in use, and start over after 999', () => {
  assert.equal(next(undefined, new Set()), 100); assert.equal(next(100, new Set()), 101); assert.equal(next(100, new Set([101, 102])), 103);
  assert.equal(next(999, new Set([100])), 101); assert.equal(next(998, new Set([999, 100])), 101); assert.equal(next(5, new Set([...Array(900).keys()].map(i => i + 100))), null);
});
test('a second plane of one session adds a letter', () => { assert.equal(letter(new Set()), ''); assert.equal(letter(new Set([''])), 'B'); assert.equal(letter(new Set(['', 'B'])), 'C'); assert.equal(letter(new Set(['B'])), ''); });
