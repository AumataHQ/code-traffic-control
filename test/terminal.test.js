import {test} from 'node:test'; import assert from 'node:assert/strict'; import {slot, pull, job, plane, middle, slow, limit, stand, bound, day, stood, yard, kind, number, sign, HOSTED} from '../terminal.js'; import {read, fresh, holder} from '../held.js';
const MIN = 6e4, HOUR = 60 * MIN, NOW = Date.parse('2026-12-31T17:30:00Z'), iso = m => new Date(NOW - m * MIN).toISOString();
const S = (id, o = {}) => ({id, grp: 'Big', labels: ['big'], name: id + '-aaaaaa', busy: false, first: NOW - 9 * HOUR, last: NOW, off: null, free: null, ...o});
let n = 0; const J = (o = {}) => ({id: ++n, repo: 'x/shop', run: 1, name: 'test', flow: 'CI', branch: 'fix', pr: null, labels: ['big'], grp: 'Big', runner: 'r-0-aaaaaa', created: NOW - 10 * MIN, started: NOW - 9 * MIN, ended: NOW - 5 * MIN, status: 'completed', how: 'success', held: 0, u: null, ...o});
const live = o => J({status: 'in_progress', ended: null, how: null, ...o}), queued = o => J({status: 'queued', started: null, ended: null, how: null, runner: null, grp: null, ...o});
test('a runner that gets a new name after each job keeps its stand', () => assert.deepEqual(['acme-pr-00-06a364', 'acme-pr-00-ffffff', 'nas-linux-1', 'mac', 'box-2'].map(slot), ['acme-pr-00', 'acme-pr-00', 'nas-linux-1', 'mac', 'box-2']));
test('the pull request comes from GitHub, the merge queue’s branch, or what was just merged', () => {
  assert.equal(pull({pull_requests: [{number: 7}]}), 7); assert.equal(pull({head_branch: 'gh-readonly-queue/main/pr-1429-abc'}), 1429); assert.equal(pull({event: 'push', head_branch: 'main', display_title: 'Fix it (#31)'}), 31);
  assert.equal(pull({event: 'pull_request', head_branch: 'fix', display_title: 'Undo (#31)'}), null); assert.equal(pull({}), null);
});
test('a job in line has no start, whatever GitHub says', () => {
  const r = {id: 1, name: 'CI', head_branch: 'fix'}, q = job({id: 5, name: 't', status: 'queued', created_at: iso(3), started_at: iso(3), labels: ['big'], runner_name: null}, r, 'x/shop'); assert.equal(q.started, null); assert.equal(q.status, 'queued');
  assert.equal(job({id: 6, status: 'in_progress', runner_name: 'a', started_at: iso(2)}, r, 'x/shop').started, NOW - 2 * MIN); assert.equal(job({id: 7, status: 'waiting'}, r, 'x/shop').held, 1); assert.equal(job({id: 8, status: 'queued', html_url: 'javascript:x'}, r, 'x/shop').u, null);
});
test('a job is matched to its plane, one in the air first', () => {
  const prs = new Map([['x/shop#7', {key: 'x/shop#7', repo: 'x/shop', branch: 'fix'}]]), F = (id, at, o) => ({id, ph: [[at, 'air']], ...o}), up = f => !f.down, a = F('a', 5, {prs: ['x/shop#7'], down: true}), b = F('b', 1, {prs: ['x/shop#7']}), c = F('c', 9, {work: [{repo: 'x/shop', branch: 'other'}]});
  assert.equal(plane(J(), [a, b, c], prs, up).id, 'b'); assert.equal(plane(J({branch: 'main', pr: 7}), [a], prs, up).id, 'a'); assert.equal(plane(J({branch: 'other'}), [a, b, c], prs, up).id, 'c'); assert.equal(plane(J({branch: 'other', repo: 'x/site'}), [a, b, c], prs, up), null); assert.equal(plane(J({branch: 'main'}), [a, b, c], prs, up), null);
});
test('far longer than usual needs five times to go by', () => {
  assert.equal(limit([1, 1, 1, 1]), null); assert.equal(limit(Array(9).fill(MIN)), 6 * MIN); assert.equal(limit(Array(9).fill(20 * MIN)), 40 * MIN); assert.equal(middle([3, 1, 2]), 2); assert.equal(slow([...Array(10).keys()]), 8); assert.equal(middle([]), null);
});
test('a stand is working, free, getting ready or missing', () => {
  const w = live(); assert.equal(stand(S('r-0', {busy: true}), [w], NOW).job, w); assert.equal(stand(S('r-0', {busy: true}), [], NOW).state, 'work'); assert.equal(stand(S('r-0'), [], NOW).state, 'free');
  assert.equal(stand(S('r-0', {name: 'r-0-bbbbbb', busy: true}), [w], NOW).job, null, 'not the job its last self was on');
  assert.equal(stand(S('r-0', {off: NOW - MIN}), [], NOW).state, 'ready'); assert.equal(stand(S('r-0', {off: NOW - 4 * MIN}), [], NOW).state, 'gone');
  assert.equal(stand(S('r-0'), [w], null).state, 'work', 'without the key'); assert.equal(stand(S('r-0'), [], null).state, 'idle');
});
test('a waiting job goes to the group that has every label', () => {
  const s = [S('a-1'), S('b-1', {grp: 'Small', labels: ['Small', 'Linux']})];
  assert.equal(bound(queued(), s), 'big'); assert.equal(bound(queued({labels: ['linux', 'small']}), s), 'small'); assert.equal(bound(queued({labels: ['linux', 'big']}), s), null); assert.equal(bound(queued({labels: ['ubuntu-latest']}), s), HOSTED);
});
test('the last 24 hours add up', () => {
  const l = [J({created: NOW - 20 * MIN, started: NOW - 20 * MIN, ended: NOW - 10 * MIN}), J({created: NOW - 20 * MIN, started: NOW - 15 * MIN, ended: NOW - 5 * MIN, how: 'failure'}), J({how: 'cancelled'}), J({started: NOW - 30 * HOUR, ended: NOW - 29 * HOUR})], d = day(l, 2, NOW);
  assert.equal(d.done, 2); assert.equal(d.failed, 1); assert.equal(d.waited, 1); assert.equal(d.longest, 5 * MIN); assert.equal(d.full, 9 * MIN, 'a cancelled job keeps a runner busy too'); assert.equal(d.hours.length, 24); assert.equal(d.hours[23].wait, 1); assert.equal(d.hours[23].busy, .4); assert.equal(d.hours[0].busy, 0); assert.equal(day(l, 0, NOW).hours, null); assert.equal(day([], 2, NOW).wait, null);
  assert.equal(day([J({started: NOW - 3 * HOUR, ended: null, status: 'in_progress'})], 1, NOW).hours[21].busy, 1); assert.equal(day([J({held: 1, created: NOW - 5 * HOUR})], 1, NOW).waited, 0, 'waiting for a person isn’t waiting for a runner');
});
test('a job with a result and an end is over, whatever GitHub calls it', () => {
  const t = '2026-12-30T22:20:02Z', x = job({id: 1, name: 'scope', status: 'in_progress', conclusion: 'success', completed_at: t, started_at: t, created_at: t, runner_name: 'GitHub Actions 1', labels: []}, {id: 2}, 'acme/site');
  assert.equal(x.status, 'completed'); assert.equal(x.ended, Date.parse(t)); assert.equal(x.how, 'success');
});
test('jobs that wait count one by one, whatever their run says, and a run without jobs isn’t one of them', () => {
  const T = s => new Date(NOW - s * 1000).toISOString(), r = {id: 5, name: 'CI', status: 'in_progress', head_branch: 'x'}, w = s => job({id: s, name: 't' + s, status: 'queued', created_at: T(s), started_at: T(s), labels: ['big']}, r, 'acme/site');
  const y = yard({slots: [S('r-0')], jobs: [74, 364, 416].map(w).concat(job({id: 9, name: 'far', status: 'queued', created_at: T(9), labels: ['big']}, {...r, id: 6, status: 'queued'}, 'acme/site')), past: new Map(), at: NOW, now: NOW, bare: [{run: 7, repo: 'acme/site', flow: 'Release', held: true, created: NOW - 5 * MIN}, {run: 8, repo: 'acme/site', flow: 'New', held: false, created: NOW - 5000}]});
  assert.deepEqual(y.line.map(j => (NOW - j.since) / 1000), [416, 364, 74, 9]); assert.deepEqual(y.early.map(x => [x.n, x.held]), [['Release', true]], 'one that has only just begun isn’t late');
});
test('a job on GitHub’s own machines is shown, but never as one of your gates', () => {
  const far = (o = {}) => live({grp: 'GitHub Actions', runner: 'GitHub Actions 1000008260', labels: ['ubuntu-24.04'], ...o}), slow = far({name: 'slow', started: NOW - 50 * MIN}), next = far({name: 'next', started: NOW - 2 * MIN}), past = new Map([[kind(slow), Array(9).fill(4 * MIN)]]);
  const y = yard({slots: [S('r-0')], jobs: [next, slow, J({grp: 'GitHub Actions', labels: ['ubuntu-24.04']})], past, at: NOW, now: NOW, mark: () => ({cs: 'GH 214'})});
  assert.deepEqual(y.away.map(s => [s.job.n, s.gate, s.job.cs, s.job.usual, !!s.job.long]), [['slow', null, 'GH 214', 4 * MIN, true], ['next', null, 'GH 214', null, false]], 'the longest running comes first, and one that’s over is gone');
  assert.deepEqual(y.crews.map(c => c.stands.map(s => s.state)), [['free']]); assert.equal(y.line.length, 0); assert.deepEqual(y.care.map(c => [c.k, c.gate, c.job.n]), [['long', null, 'slow']]);
});
test('a group that grows during the day is measured against the gates it had', () => {
  const big = i => S('r-' + i, {first: NOW - 9 * HOUR + i * 1000}), late = i => S('r-' + i, {first: NOW - 30 * MIN}), four = [0, 1, 2, 3], l = four.map(i => J({runner: `r-${i}-aaaaaa`, created: NOW - 3 * HOUR, started: NOW - 3 * HOUR, ended: NOW - 2 * HOUR}));
  const was = day(l, stood(four.map(big), l, NOW), NOW), is = day(l, stood([...four.map(big), ...[4, 5, 6, 7].map(late)], l, NOW), NOW); assert.equal(was.full, HOUR); assert.equal(is.full, HOUR, 'four more gates later don’t change that all four were busy'); assert.equal(was.varied, undefined); assert.equal(is.varied, true); assert.equal(is.hours[21].busy, was.hours[21].busy); assert.ok(is.busy < was.busy && is.busy > was.busy * .9);
  assert.deepEqual(stood([big(0), late(4)], [J({runner: 'r-4-bbbbbb', started: NOW - 50 * MIN})], NOW)[1], [NOW - 50 * MIN, Infinity], 'a job it did earlier says it was there'); assert.equal(stood([big(0), {...big(1), off: NOW - HOUR}], [], NOW)[1][1], NOW - HOUR); assert.equal(day(l, [[-Infinity, NOW - 150 * MIN]], NOW).full, 30 * MIN, 'and one that left can’t be busy');
});
test('only a fresh, whole answer says a gate is held, and only one that’s away', () => {
  const at = Math.floor(NOW / 1000), l = x => read('[runners]\nPR_CAPACITY ' + x + '\n'); assert.deepEqual(l(`slots=8 held=04,07 at=${at}`), {held: ['04', '07'], at: at * 1000}); assert.deepEqual(l(`slots=8 held=none at=${at}`).held, []);
  for (const x of ['unavailable', `slots=8 held= at=${at}`, `slots=8 held=09 at=${at}`, 'slots=8 held=04', `slots=8 held=04 at=${at} more`]) assert.equal(l(x), null, x); assert.equal(read(''), null); assert.equal(read(`PR_CAPACITY slots=8 held=01 at=${at}\nPR_CAPACITY unavailable`), null);
  const r = {held: ['04'], at: NOW}; assert.ok(fresh(r, NOW + 120e3)); assert.ok(!fresh(r, NOW + 121e3)); assert.ok(!fresh(r, NOW - 60e3), 'a clock that’s far ahead'); assert.ok(!fresh(null, NOW)); assert.throws(() => holder({host: '-oProxyCommand=x', ask: 'runners', runner: 'r-'}, {}));
  const away = {off: NOW - 9 * MIN, last: NOW - 9 * MIN}, y = yard({slots: [S('r-0'), S('r-1', away), S('r-2', away), S('r-3', {off: NOW - MIN})], jobs: [], past: new Map(), at: NOW, now: NOW, held: new Set(['r-0', 'r-1', 'r-3'])});
  assert.deepEqual(y.crews[0].stands.map(s => s.state), ['free', 'held', 'gone', 'held']); assert.deepEqual(y.care.map(c => c.stand), ['r-2']);
});
test('what needs attention is named once', () => {
  const long = live({started: NOW - 50 * MIN}), past = new Map([[kind(long), Array(9).fill(4 * MIN)]]), slots = [S('r-0', {busy: true}), S('r-1', {off: NOW - 9 * MIN, last: NOW - 9 * MIN}), S('once', {off: NOW - 9 * MIN, first: NOW - 12 * MIN, last: NOW - 9 * MIN})];
  const y = yard({slots, jobs: [long, queued(), queued({created: NOW - MIN}), queued({labels: ['nobody']}), queued({labels: ['nobody'], created: NOW - MIN})], past, at: NOW, now: NOW, names: {Big: 'Main'}, mark: () => ({cs: 'GH 214'})});
  assert.deepEqual(y.care.map(c => c.k), ['gone', 'lost', 'line', 'long']); assert.equal(y.crews[0].name, 'Main'); assert.deepEqual(y.crews[0].stands.map(s => s.state), ['work', 'gone'], 'one that came for a single job isn’t missed'); assert.equal(y.crews[0].stands[0].job.cs, 'GH 214'); assert.equal(y.line.length, 4); assert.equal(y.care[2].n, 2);
  assert.equal(yard({slots, jobs: [J({grp: 'BIG'})], past, at: NOW, now: NOW}).stats.length, 1, 'one group, however GitHub writes it'); assert.equal(yard({slots: [], jobs: [], past, at: null, now: NOW}).crews.length, 0);
});
test('a stand-in for GitHub has to be on this computer, so a key can’t go elsewhere', async () => {
  const {reader} = await import('../runners.js'); assert.throws(() => reader({org: 'x', base: 'https://evil.test'})); assert.throws(() => reader({org: 'x', base: 'http://127.0.0.1:1@evil.test'}));
  const {readFileSync} = await import('node:fs'), code = readFileSync(new URL('../runners.js', import.meta.url), 'utf8'); assert.equal(code.match(/\bfetch\(/g).length, 1); assert.match(code, /method: 'GET'/); assert.doesNotMatch(code, /POST|PUT|PATCH|DELETE/);
});
test('a gate keeps its number, whoever comes and goes', () => {
  const rows = new Map(), g = l => number(rows, l, NOW), all = () => [...rows.values()].map(r => r.id + '=' + sign(r)).sort().join(), P = [0, 1, 2].map(i => S('pr-' + i, {grp: 'Pull'}));
  assert.equal(g([S('box-10'), S('box-2'), ...P]).save.length, 5); assert.equal(all(), 'box-10=B2,box-2=B1,pr-0=A1,pr-1=A2,pr-2=A3'); assert.deepEqual(g([S('box-10'), S('box-2'), ...P]), {save: [], drop: []}, 'nothing is written when nothing changed');
  g([S('box-1'), S('box-2'), S('box-3'), S('box-4'), S('box-10', {grp: 'BIG'}), ...P]); assert.equal(all(), 'box-10=B2,box-1=B3,box-2=B1,box-3=B4,box-4=B5,pr-0=A1,pr-1=A2,pr-2=A3', 'a bigger group doesn’t take the letter');
  g([S('box-2'), S('box-7'), ...P]); assert.equal(sign(rows.get('box-7')), 'B6', 'a number is held while its runner is away'); g([S('box-10'), S('box-2'), ...P]); assert.equal(sign(rows.get('box-10')), 'B2');
  number(rows, [S('box-2'), S('gpu', {grp: 'Gpu'})], NOW + 15 * 24 * HOUR); assert.equal(all(), 'box-2=B1,gpu=A1', 'after two weeks it can go to someone else');
});
test('a runner that came for one job doesn’t use up a number, and one that moves gets a new one', () => {
  const rows = new Map(), young = id => S(id, {first: NOW - 5 * MIN}); for (let i = 0; i < 40; i++) number(rows, [S('box-1'), young('one-' + i)], NOW); assert.equal(rows.size, 2); assert.equal(sign(rows.get('one-39')), 'A2');
  const c = number(rows, [S('box-1', {grp: null})], NOW); assert.equal(sign(rows.get('box-1')), '1', 'no group, no letter'); assert.deepEqual(c.drop, ['one-39']); number(rows, [S('box-1')], NOW); assert.equal(sign(rows.get('box-1')), 'A1');
  const many = new Map(); number(many, [...Array(28)].map((_, i) => S('r' + i, {grp: 'g' + String(i).padStart(2, '0')})), NOW); assert.deepEqual([25, 26, 27].map(i => sign(many.get('r' + i))), ['Z1', 'AA1', 'AB1']);
});
test('a gate says how its last job went, until it has another', () => {
  const slots = [S('r-0'), S('r-1', {busy: true}), S('r-2', {off: NOW - 9 * MIN})], gates = new Map(), at = NOW - 5000, y = (job, more = []) => { number(gates, slots, NOW); return yard({slots, jobs: more, past: new Map(), at: NOW, now: NOW, gates, just: new Map(['r-0', 'r-1', 'r-2'].map(id => [id, {job, at}]))}).crews[0].stands; };
  assert.deepEqual(y(J()).map(s => [s.gate, s.last?.how]), [['A1', 'ok'], ['A2', 'ok'], ['A3', undefined]], 'a missing one says it’s missing'); assert.equal(y(J({how: 'failure'}))[0].last.how, 'bad'); assert.equal(y(J({how: 'cancelled'}))[0].last.how, 'stop'); assert.equal(y(J({how: 'neutral'}))[0].last, undefined);
  assert.equal(y(J(), [live({runner: 'r-1-aaaaaa'})])[1].last, undefined);
  const c = yard({slots: [S('a'), S('b', {grp: 'Small', labels: ['small']}), S('c', {grp: 'Small', labels: ['small'], off: NOW - 9 * MIN})], jobs: [queued()], past: new Map(), at: NOW, now: NOW, gates: new Map([['a', {id: 'a', grp: 'big', letter: 'A', n: 1}], ['b', {id: 'b', grp: 'small', letter: 'B', n: 2}], ['c', {id: 'c', grp: 'small', letter: 'B', n: 1}]])});
  assert.deepEqual(c.crews.map(g => [g.letter, ...g.stands.map(s => s.gate)]), [['A', 'A1'], ['B', 'B1', 'B2']], 'in the order of their signs, not their size'); assert.equal(c.line[0].letter, 'A'); assert.deepEqual(c.care.map(x => [x.k, x.gate || x.letter]), [['gone', 'B1'], ['line', 'A']]);
});
