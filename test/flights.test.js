import test from 'node:test'; import assert from 'node:assert/strict'; import {flights, fromPR, agentName, state} from '../flights.js';
const T = m => new Date(Date.UTC(2026, 11, 30, 12, m)).toISOString(), at = m => Date.parse(T(m));
const run = (n, status, asked, started, done) => ({n, status, asked: T(asked), started: started == null ? null : T(started), done: done == null ? null : T(done), model: 'claude-opus-5-6'});
const job = (runs, o = {}) => ({id: 'j', title: 'Job', project: 'P', repo: 'a/b', app: 'claudeAgent', runs, ask: null, prs: [], url: 'https://x', ...o});
const pr = o => ({key: 'a/b#1', repo: 'a/b', number: 1, title: 'PR', url: 'https://github.com/a/b/pull/1', draft: false, created: T(8), merged: null, closed: null, branch: 'claude/x', author: 'me', pushed: T(8), checks: {state: 'none'}, ...o});
const all = (j, p = [], now = at(30)) => flights({m: {jobs: j ? [j] : []}}, new Map(p.map(x => [x.key, x])), now);
const kinds = f => f.ph.map(p => p[1]).join(' '), one = (...a) => { const r = all(...a); assert.equal(r.length, 1); return r[0]; };

test('a running agent is building', () => { const f = one(job([run(1, 'running', 0, 0)])); assert.equal(kinds(f), 'air'); assert.equal(f.by, 'Claude Opus 5.6'); assert.equal(f.machine, 'm'); });
test('a status T3 Code adds later still counts as running', () => assert.equal(state(one(job([run(1, 'thinking_hard', 0, 0)])))[1], 'air'));
test('a queued agent waits for its turn', () => assert.equal(state(one(job([run(1, 'queued', 0, null)])))[1], 'line'));
test('a message waiting behind the work it is doing changes nothing until that work ends', () => {
  const j = (first, start = null) => state(all(job([run(1, first, 0, 0, first === 'running' ? null : 9), run(2, start ? 'running' : 'queued', 4, start)])).at(-1)).slice(0, 2);
  assert.deepEqual(j('running'), [at(0), 'air']); assert.deepEqual(j('completed'), [at(9), 'line'], 'its wait starts when the work ends'); assert.deepEqual(j('completed', 9.1), [at(9.1), 'air']);
});
test('finished without a pull request: it lands when the run ends', () => { const f = one(job([run(1, 'completed', 0, 0, 9)])); assert.deepEqual(state(f).slice(0, 2), [at(9), 'land']); });
test('a failed or cancelled run stops, it does not land', () => { for (const s of ['failed', 'cancelled', 'interrupted', 'rolled_back']) assert.equal(state(one(job([run(1, s, 0, 0, 9)])))[1], 'stop'); });
test('a new run after landing is a new flight', () => { const r = all(job([run(1, 'completed', 0, 0, 9), run(2, 'running', 20, 20)])); assert.deepEqual(r.map(kinds), ['air land', 'air']); assert.notEqual(r[0].id, r[1].id); });
test('a question holds it, and the clock starts when it asked', () => { const f = one(job([run(1, 'running', 0, 0)], {ask: {since: T(5), kind: 'user_input', text: 'Which one?'}})); assert.deepEqual(state(f), [at(5), 'hold', 'Which one?']); assert.equal(f.asks, 'question'); });
test('an old question on a finished run is ignored', () => assert.equal(state(one(job([run(1, 'completed', 0, 0, 9)], {ask: {since: T(5), kind: 'user_input', text: '?'}})))[1], 'land'));
const J = (o, runs = [run(1, 'completed', 0, 0, 9)]) => one(job(runs, {prs: ['a/b#1']}), [pr(o)]);
test('its pull request keeps it up: checks, passed, failed, merged, closed', () => {
  assert.equal(kinds(J({checks: {state: 'pending', started: T(10)}})), 'air check');
  assert.equal(kinds(J({checks: {state: 'pass', started: T(10), finished: T(14)}})), 'air check line');
  const bad = J({checks: {state: 'fail', started: T(10), finished: T(14)}}); assert.equal(state(bad)[3], 'Check failed');
  assert.deepEqual(state(J({merged: T(16)})).slice(0, 2), [at(16), 'land']);
  assert.equal(state(J({closed: T(16)}))[1], 'stop');
});
test('merged before the agent finished: it lands when the run ends', () => assert.deepEqual(state(J({merged: T(8.5)})).slice(0, 2), [at(9), 'land']));
test('back to work on an open pull request is the same flight', () => { const f = J({checks: {state: 'pending', started: T(21)}}, [run(1, 'completed', 0, 0, 9), run(2, 'running', 15, 15)]); assert.equal(state(f)[1], 'air'); assert.equal(f.ph.at(-1)[2], 'Back to work'); });
test('with several pull requests open, it follows the one whose checks are running, then one that failed', () => {
  const p = (n, state, o = {}) => pr({key: 'a/b#' + n, number: n, checks: {state, started: T(10), finished: state === 'pending' ? undefined : T(12)}, ...o}), f = l => one(job([run(1, 'completed', 0, 0, 9)], {prs: l.map(x => x.key)}), l);
  assert.equal(state(f([p(1, 'pass'), p(2, 'pending'), p(3, 'fail')]))[2], 'Checks started'); assert.equal(state(f([p(1, 'pass'), p(3, 'fail')]))[2], 'A check failed'); assert.equal(state(f([p(1, 'pass'), p(2, 'pending', {merged: T(11)})]))[2], 'Checks passed, not merged yet', 'one that’s merged doesn’t count');
});
test('a run cut short hands its open pull requests to the next flight', () => {
  const p = pr({created: T(2), checks: {state: 'pending', started: T(21)}}), j = (from, x = p) => all(job([run(1, 'cancelled', 0, 0, 12), run(2, 'completed', from, from, from + 5)], {prs: ['a/b#1']}), [x], at(200)).find(f => f.id === 'j@2');
  assert.equal(state(j(14))[1], 'check'); assert.deepEqual(j(14).prs, ['a/b#1']); assert.equal(state(j(90))[1], 'land', 'not when it only comes back much later'); assert.equal(state(j(14, {...p, merged: T(13)}))[1], 'land', 'or when it was merged in between');
});
test('a pull request that is not loaded yet does not hold it up', () => assert.equal(state(one(job([run(1, 'completed', 0, 0, 9)], {prs: ['a/b#9']})))[1], 'land'));
test('a pull request is never shown twice', () => assert.equal(all(job([run(1, 'completed', 0, 0, 9)], {prs: ['a/b#1']}), [pr({checks: {state: 'pending', started: T(10)}})]).length, 1));
test('a pull request nobody reported still flies, with its maker from the branch name', () => { const f = one(null, [pr({checks: {state: 'pending', started: T(9)}})]); assert.equal(state(f)[1], 'check'); assert.equal(f.by, 'Claude'); assert.equal(f.machine, null); });
test('old, draft and dependency-update pull requests stay on the ground', () => {
  assert.equal(fromPR(pr({checks: {state: 'pass', started: T(8), finished: T(9)}}), at(200)), null); assert.equal(fromPR(pr({draft: true}), at(10)), null); assert.equal(fromPR(pr({author: 'dependabot'}), at(10)), null); assert.ok(fromPR(pr({checks: {state: 'pending', started: T(9)}}), at(200)));
});
test('times never run backwards', () => { for (const o of [{checks: {state: 'pass', started: T(2), finished: T(3)}}, {merged: T(3)}, {checks: {state: 'fail', started: T(20), finished: T(4)}}]) { const t = J(o).ph.map(p => p[0]); assert.deepEqual(t, [...t].sort((a, b) => a - b)); } });
test('names', () => { assert.equal(agentName('antigravity', 'gemini-4-neon'), 'Gemini 4 Neon'); assert.equal(agentName('cursor', 'grok-4.7'), 'Grok 4.7'); assert.equal(agentName('codex_2', null), 'Codex'); assert.equal(agentName('x', 'claude-opus-5-5-myserver-auto'), 'Claude Opus 5.5'); });
test('a branch it pushed ties a pull request to it, only from the same repo and time', () => {
  const p = pr({created: T(5), branch: 'codex/x', checks: {state: 'pending', started: T(6)}}), j = o => job([run(1, 'completed', 0, 0, 9)], {heads: ['codex/x'], ...o});
  assert.equal(kinds(one(j(), [p])), 'air check'); assert.equal(all(j({repo: 'a/other'}), [p]).length, 2); assert.equal(all(j(), [{...p, created: T(20)}]).length, 2);
});
test('a pull request opened by a running agent belongs to it already', () => { const f = one(job([run(1, 'running', 0, 0)], {prs: ['a/b#1']}), [pr({checks: {state: 'pending', started: T(9)}})]); assert.deepEqual([kinds(f), f.links[0][0]], ['air', 1]); });
test('an older pull request it only touched still shows on its own', () => assert.equal(all(job([run(1, 'completed', 20, 20, 29)], {prs: ['a/b#1']}), [pr({checks: {state: 'pending', started: T(9)}})]).length, 2));
