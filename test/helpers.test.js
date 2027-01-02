import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cleanCrew, flightCrews} from '../helpers.js';
import {flights} from '../flights.js';

const row = (id, parent = 0, extra = {}) => ({id, parent, status: 'working', ...extra});
const fail = {activity: 'test', outcome: 'failed', at: 1000, repeat: 3};

test('older reporters and unusable crew metadata leave the rest of the flight alone', () => {
  for (const x of [undefined, null, true, [], 'text', {members: {}}, {members: [null, {}, {id: -1}]}]) assert.equal(cleanCrew(x), undefined);
  assert.deepEqual(cleanCrew({members: [], ...fail}), {members: [], ...fail});
});

test('only finite crew categories and bounded numbers survive', () => {
  const bad = 'private input', x = {...fail, repeat: 1024, prompt: bad, command: bad, output: bad};
  const a = cleanCrew({...x, members: [
    row(1, 0, {...x, role: 'review'}), row(1), row(2, 1, {role: bad, status: 'constructor', activity: '__proto__', at: 500}),
    row(3, 0, {activity: 'tool', outcome: bad, repeat: 4, at: bad}), row(4, 0, {...fail, repeat: '5', at: Infinity}),
    row('5'), row(2.5), row(35), row(6, 0, {...fail, at: 9e14, repeat: 2})
  ]}, 2000);
  assert.deepEqual(a, {...fail, repeat: 99, members: [
    row(1, 0, {...fail, role: 'review', repeat: 99}), row(2, 0, {status: 'unknown'}),
    row(3, 0, {activity: 'tool', outcome: 'unknown', at: null}),
    row(4, 0, {activity: 'test', outcome: 'failed', at: null}), row(6, 0, {activity: 'test', outcome: 'failed', at: null})
  ]});
  assert.equal(cleanCrew({members: Array.from({length: 500}, (_, i) => row(i + 1))}).members.length, 32);
});

test('waits name only an active direct child, never an unknown, finished or unrelated task', () => {
  const members = [row(1, 0, {waiting: 2}), row(2, 1), row(3)];
  assert.deepEqual(cleanCrew({members, waiting: 1}), {members, waiting: 1});
  for (const waiting of [0, 2, '1', 42, null]) assert.equal(cleanCrew({members, waiting}).waiting, undefined);
  for (const bad of [[row(1, '0')], [row(1), row(1)], [row(1, 500)]]) {
    assert.equal(cleanCrew({members: bad, waiting: 1}).waiting, undefined);
  }
  for (const status of ['done', 'stopped', 'failed', 'other']) {
    const a = cleanCrew({members: [row(1, 0, {status, waiting: 2}), row(2, 1)], waiting: 1});
    assert.equal(a.waiting, undefined);
    assert.equal(a.members[0].waiting, undefined);
  }
});

test('cycles, missing parent links and deep chains are bounded and do not imply a wait', () => {
  const l = [row(1, 1), row(2, 3), row(3, 2), row(4, 12)];
  const a = cleanCrew({members: l, waiting: 2});
  assert.deepEqual(a.members.map(m => m.parent), [0, 0, 0, 0]);
  assert.equal(a.waiting, undefined);
  const b = cleanCrew({members: Array.from({length: 8}, (_, i) => row(i + 1, i))});
  assert.deepEqual(b.members.map(m => m.parent), [0, 1, 2, 3, 4, 0, 0, 0]);
});

test('a flight link needs one named child of the waiting parent on this machine', () => {
  const plane = n => ({id: n + '@1', machine: 'home', via: 't3', job: n, help: 0});
  const [a, b, c] = ['a', 'b', 'c'].map(plane);
  const job = (id, parent, status, awaited) => ({id, parent, subagent: !!parent, runs: [{status}], crew: cleanCrew({members: [], awaited, flight: 'untrusted'})});
  const root = job('a', null, 'waiting'), jobs = [root, job('b', 'a', 'running', true), job('c', 'a', 'running', true)];
  const link = (...l) => flightCrews({home: {jobs}, away: {jobs: jobs.slice(1)}}, [a, ...l]).get(a)?.flight;
  assert.equal(link(b), b.id);
  assert.equal(link({...b, machine: 'away'}), undefined);
  assert.equal(link(b, c), undefined);
  root.runs[0].status = 'running';
  assert.equal(link(b), b.id);
  jobs[1].crew.awaited = false;
  assert.equal(link(b), undefined);
  jobs[1].crew.awaited = true;
  root.runs[0].status = 'queued';
  assert.equal(link(b), undefined);
});

const run = (n, status = 'running') => ({n, status, asked: '2026-01-01T00:00:00Z', started: '2026-01-01T00:00:01Z',
  done: status === 'completed' ? '2026-01-01T00:01:00Z' : null});
const job = (id, parent, extra) => ({id, parent, subagent: !!parent, helpers: 0, prs: [], runs: [run(1)], ...extra});
function snapshot(jobs, away = [], fresh = true) {
  const reports = {home: {jobs}, away: {jobs: away}}, all = flights(reports, new Map(), 0);
  const crews = flightCrews(reports, all, () => fresh);
  return Object.fromEntries(all.map(f => [f.id, crews.get(f)]));
}

test('current T3 flights link in both directions, independently of helpers and explicit waits', () => {
  const a = job('a', null, {runs: [run(1, 'completed'), run(2)], helpers: 1, crew: {members: [row(1)]}});
  const b = job('b', 'a'), c = job('c', 'a', {crew: {members: [], ...fail}}), d = job('d', 'b');
  const list = [c, a, b, d], before = structuredClone(list);
  const s = snapshot(list);
  assert.deepEqual(s['a@2'], {members: [row(1)], children: ['c@1', 'b@1']});
  assert.equal(s['a@1'], undefined);
  assert.deepEqual(s['b@1'], {members: [], parent: 'a@2', children: ['d@1']});
  assert.deepEqual(s['c@1'], {...c.crew, parent: 'a@2'});
  assert.equal(s['d@1'].parent, 'b@1');
  assert.deepEqual(list, before);
  b.crew = {members: [], awaited: true};
  assert.deepEqual(snapshot(list)['a@2'], {members: [row(1)], children: ['b@1', 'c@1'], flight: 'b@1'});
  a.runs.push({...run(3, 'queued'), started: null});
  assert.equal(snapshot(list)['a@2'].flight, 'b@1');
  a.crew.waiting = 1;
  assert.equal(snapshot(list)['a@2'].flight, undefined);
  delete a.crew.waiting;
  b.runs = [run(1, 'completed')];
  const after = snapshot(list);
  assert.deepEqual(after['a@2'], {members: [row(1)], children: ['c@1']});
  assert.equal(after['b@1'], undefined);
  assert.equal(after['d@1'], undefined);
  assert.deepEqual(snapshot([a])['a@2'], a.crew);
});

test('a shared parent and an explicit wait cannot attach a fork, side chat or unverified child', () => {
  for (const subagent of [undefined, false, 1, 'true']) {
    const b = job('b', 'a', {subagent, crew: {members: [], awaited: true}});
    const s = snapshot([job('a'), b]);
    assert.equal(s['a@1'], undefined);
    assert.equal(s['b@1'].parent, undefined);
    assert.equal(b.parent, 'a');
  }
});

test('untrusted, stale, ambiguous and cyclic lineage cannot attach flights', () => {
  const a = job('a'), b = job('b', 'a'), c = job('c', 'b');
  assert.equal(cleanCrew({members: [], parent: 'a@1', children: ['b@1'], more: true, flight: 'b@1'}), undefined);
  for (const s of [
    snapshot([a, b], [], false), snapshot([a], [b]), snapshot([a, b], [job('b')]),
    snapshot([a, b, {...b}]), snapshot([a, b, {...a}]), snapshot([a, {...b, via: 'claude'}]),
    snapshot([{...a, via: 'codex'}, b]), snapshot([{...a, parent: 'b'}, b, c]),
    snapshot([{...a, parent: 'a'}, b]), snapshot([{...a, runs: [run(1, 'completed')]}, b])
  ]) assert.ok(Object.values(s).every(x => !x), JSON.stringify(s));
});

test('a bounded list keeps a single explicit wait visible even beyond the cutoff', () => {
  const children = Array.from({length: 45}, (_, i) => job('c' + i, 'a'));
  children.at(-1).crew = {members: [], awaited: true};
  const a = snapshot([job('a'), ...children])['a@1'];
  assert.equal(a.children.length, 32);
  assert.equal(new Set(a.children).size, 32);
  assert.equal(a.more, true);
  assert.equal(a.children[0], 'c44@1');
  assert.equal(a.flight, 'c44@1');
  children[34].crew = {members: [], awaited: true};
  assert.equal(snapshot([job('a'), ...children])['a@1'].flight, undefined);
});
