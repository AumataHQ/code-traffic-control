import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {briefing} from '../briefing.js';

const now = Date.parse('2026-12-31T08:00:00Z'), privateText = 'PRIVATE-never-save';
const flight = (id, phase = 'air') => ({id, machine: 'm', n: privateText, ph: [[now - 5000, phase, privateText]]});
const question = (id, request) => ({...flight(id, 'hold'), ask: {id: request, kind: 'user_input', text: privateText, qs: [{text: privateText}]}});
const input = (all, extra = {}) => ({
  now, all, machines: {m: {ok: true, heard: now}}, quiet: 45000, sent: new Map(), bags: new Map(), crews: new Map(),
  after: new Map(), prs: new Map(), hub: {ok: true, heard: now}, ...extra
});
const setup = t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return {db, ...briefing(db, now - 1)};
};
const crew = (weather, extra) => ({ready: true, ok: true, weather, ...extra});
const check = {kind: 'failure', id: 'failure:abc', repo: 'x/test', name: privateText, flow: 'CI', flights: ['a', 'b', 'c'], active: true,
  remaining: 3, n: 3, runs: [{run: 5, log: privateText}]};
const types = b => b.events.map(e => (e.opened ? '-' : '+') + e.kind);

test('open and closed between visits, replaced questions, stable restarts and no idle writes', t => {
  const {db, update, snapshot} = setup(t);
  assert.equal(update(input([])), undefined);
  const start = snapshot(), first = question('a', privateText), next = question('a', 'another');
  const open = update(input([first]));
  assert.deepEqual(types(open), ['+question']);
  assert.equal(open.active[0].seq, open.cursor);
  const writes = () => db.prepare('select total_changes() n').get().n;
  const count = writes();
  for (let i = 0; i < 10; i++) assert.equal(update(input([first], {now: now + 1000 * i})), undefined);
  assert.equal(writes(), count);
  const replaced = update(input([next]));
  assert.deepEqual(types(replaced), ['-question', '+question']);
  assert.equal(replaced.events[0].opened, open.cursor);
  const end = update(input([flight('a')]));
  assert.equal(end.events.length, 1);
  assert.equal(end.events[0].opened, replaced.cursor);
  const again = briefing(db, now + 1);
  again.update(input([flight('a')]));
  assert.deepEqual(again.snapshot(), snapshot());
  assert.equal(snapshot().origin, start.origin);
  assert.deepEqual(types(snapshot()), ['+question', '-question', '+question', '-question']);
});

test('omission, a restart, a quiet or unhealthy source and a partial report cannot close a question', t => {
  const {db, update} = setup(t);
  const q = question('a', 'one'), old = update(input([q]));
  const again = briefing(db, now + 10);
  const observed = flight('a');
  for (const state of [input([observed]), input([]), ...[
    {ok: false, heard: now + 11}, {ok: true, heard: now + 11, cant: ['Codex']}, {ok: true, heard: now + 11}
  ].map(m => input([observed], {now: now + (m.cant || !m.ok ? 12 : 50000), machines: {m}}))]) {
    again.update(state);
    assert.equal(again.snapshot().cursor, old.cursor);
    assert.deepEqual(again.snapshot().active, []);
  }
  const live = {now: now + 50000, machines: {m: {ok: true, heard: now + 50000}}};
  const back = again.update(input([q], live));
  assert.deepEqual(back.active, old.active);
  assert.equal(back.events.length, 0);
  const delivery = state => ({...live, sent: new Map([['a', JSON.stringify({ask: {sent: {state, said: privateText}}})]])});
  assert.equal(again.update(input([q], delivery('sent'))).active[0].sending, true);
  assert.deepEqual(again.update(input([q], delivery('failed'))).active, old.active);
  assert.deepEqual(types(again.update(input([q], delivery('done')))), ['-question']);
  assert.equal(again.update(input([observed], live)), undefined);
});

test('one Weather pattern covers matching checks, post-merge jobs and reruns', t => {
  const {update, snapshot} = setup(t);
  const a = {...flight('a', 'line'), prs: ['x/test#1']}, b = flight('b', 'land');
  const job = {run: 5, flow: 'CI', n: privateText, u: 'https://example.invalid/' + privateText};
  const merged = {repo: 'x/test', pr: 2, sha: 'a'.repeat(40), merged: now - 1, failures: [job]};
  const prs = new Map([['x/test#1', {number: 1, checks: {state: 'fail'}}]]);
  const state = (w, a2 = merged, extra = {}) => input([a, b, flight('c')], {prs, after: new Map([['b', [a2]]]), crew: crew(w, extra)});
  const active = update(state([check]));
  assert.deepEqual(active.active.map(x => x.kind), ['failure']);
  assert.equal(update(state([{...check, attempts: 8, reruns: 4}])), undefined);
  const clear = {...check, active: false, remaining: 1, runs: [{run: 5, pass: {run: 5}}]};
  const passed = {...merged, failures: [{...job, retry: {state: 'passed'}}]};
  prs.get('x/test#1').checks.state = 'pass';
  for (const value of [state([]), state([clear], passed, {low: true}), state([clear], passed, {ok: false}), state([clear], passed, {ready: false})]) {
    update(value);
    assert.equal(snapshot().events.filter(x => x.opened).length, 0);
  }
  const done = update(state([clear], passed));
  assert.deepEqual(types(done), ['-after']);
  assert.equal(done.events[0].opened, active.active[0].seq);
  assert.deepEqual(snapshot().active, []);
  assert.notEqual(update(state([check])).active[0].seq, active.active[0].seq);
});

test('provider and queue disappearances need complete, successful reports', t => {
  const {db, update, snapshot} = setup(t);
  const x = {kind: 'provider', provider: 'GitHub', id: 'provider:github:xyz', title: privateText, active: true};
  const y = {kind: 'queue', id: 'queue:abc', active: true};
  const provider = (ok, weather, extra) => input([], {crew: crew(weather, {providers: [{name: 'GitHub', ok}], ...extra})});
  update(provider(true, [x, y]));
  const again = briefing(db, now + 1);
  for (const state of [input([]), provider(null, [], {ready: false}), provider(false, [{...x, active: false, stale: true}], {ok: false}),
    provider(false, [], {filling: true}), provider(true, undefined), provider(true, [{...x, id: 'provider:github:other', moreReports: true}, y])]) {
    again.update(state);
    assert.equal(again.snapshot().events.filter(e => e.opened).length, 0);
  }
  again.update(provider(true, [x, y]));
  assert.equal(again.snapshot().active[0].seq, snapshot().active[0].seq);
  const closed = again.update(provider(true, []));
  assert.deepEqual(types(closed).sort(), ['-provider', '-queue']);
});

test('post-merge recoveries need their own evidence, luggage only counts confirmed flights, repeated actions count once', t => {
  const {db, update, snapshot} = setup(t);
  const a = flight('a', 'land'), b = flight('b'), c = flight('c', 'stop');
  const job = {n: privateText, run: 65, log: privateText, retry: {state: 'pending'}};
  const merge = {repo: 'x/test', pr: 9, sha: 'abc', merged: now - 1000, failures: [job], revert: {sha: 'def'},
    deployments: [{state: 'failed', environment: privateText}]};
  const observed = (result, state, action) => input([a, b, c], {crew: crew([]), after: new Map([['a', [result]]]),
    bags: new Map([[a, [{state, dirty: [privateText]}, {state}]], [c, [{state: 'pending'}]]]), crews: new Map([[b, {command: privateText, ...action}]])});
  const first = update(observed(merge, 'lost', {repeat: 3}));
  assert.deepEqual(first.active.map(x => x.kind).sort(), ['after', 'bag', 'deploy', 'retry', 'revert']);
  assert.deepEqual(first.events.filter(x => ['land', 'stop'].includes(x.kind)).map(x => x.kind).sort(), ['land', 'stop']);
  assert.equal(update(observed(merge, 'lost', {repeat: 5})), undefined);
  const unknown = update(observed({...merge, failures: [], deployments: [], revert: null}, 'unconfirmed', {}));
  assert.deepEqual(unknown.events, []);
  const result = {...merge, failures: [{...job, retry: {state: 'passed'}}], revert: null, restored: {sha: 'ghi'},
    deployments: [{state: 'passed', environment: privateText}]};
  const last = update(observed(result, 'unconfirmed', {outcome: 'ok'}));
  assert.deepEqual(types(last).sort(), ['-after', '-deploy', '-retry', '-revert']);
  assert.deepEqual(snapshot().active, []);
  assert.ok(!JSON.stringify([first, snapshot()]).includes(privateText));
  for (const table of ['briefing_event', 'briefing_item', 'briefing_origin']) assert.ok(!JSON.stringify(db.prepare('select * from ' + table).all()).includes(privateText));
});

test('bounded history, incremental payloads and an open issue older than the journal', t => {
  const {db, update, snapshot} = setup(t);
  const q = question('a', 'initial'), first = update(input([q]));
  const ends = Array.from({length: 1800}, (_, i) => flight('f' + i, i % 2 ? 'land' : 'stop'));
  const state = input([q, ...ends]);
  update(state);
  assert.equal(update(state), undefined);
  assert.ok(db.prepare('select count(*) n from briefing_item').get().n <= 1536);
  const current = snapshot();
  assert.ok(current.partial && current.floor > first.cursor);
  assert.equal(current.events.length, 192);
  assert.ok(JSON.stringify(current).length < 16000);
  const again = briefing(db, now);
  again.update(state);
  assert.deepEqual(again.snapshot(), current);
  const change = again.update(input([flight('a')]));
  assert.equal(change.events.length, 1);
  assert.equal(change.events[0].opened, first.cursor);
  assert.ok(JSON.stringify(change).length < 300);
});

test('a late owner links the original arrival and a late merge cannot land a flight twice', t => {
  const {update, snapshot} = setup(t);
  const k = 'x/test#3', prs = new Map([[k, {merged: new Date(now - 500).toISOString()}]]);
  const pr = {...flight('pr:' + k, 'land'), machine: null, prs: [k]};
  const a = flight('a', 'land'), b = flight('b', 'land');
  update(input([pr, b], {prs}));
  const joined = {...a, prs: [k]};
  assert.equal(update(input([joined, b], {prs})), undefined);
  assert.deepEqual(snapshot().events.map(x => x.f).sort(), ['a', 'b']);
  const late = 'x/test#4';
  prs.set(late, {merged: new Date(now - 200).toISOString()});
  assert.equal(update(input([joined, {...b, prs: [late]}], {prs})), undefined);
  assert.equal(update(input([a, b])), undefined);
  assert.equal(snapshot().events.length, 2);
});

test('a provisional arrival counts again after an observed return to checks, even across a restart', t => {
  const {db, update, snapshot} = setup(t);
  const k = 'x/test#1', prs = new Map([[k, {number: 1, checks: {state: 'pending'}}]]);
  const state = phase => input([{...flight('a', phase), prs: [k]}], {prs});
  const first = update(input([flight('a', 'land')]));
  assert.equal(update(input([])), undefined);
  assert.equal(update(input([flight('a', 'land')])), undefined);
  assert.equal(update(state('check')), undefined);
  assert.equal(update(state('line')), undefined);
  const seen = snapshot().cursor;
  assert.equal(seen, first.cursor);
  const again = briefing(db, now + 1);
  prs.get(k).merged = new Date(now).toISOString();
  const real = again.update(state('land'));
  assert.deepEqual(types(real), ['+land']);
  assert.ok(real.cursor > seen);
  assert.equal(again.update(input([flight('a', 'land')])), undefined);
  assert.equal(again.update(state('land')), undefined);
});

test('fresh questions and retries survive a different unreadable app, closures and luggage require complete evidence', t => {
  const {update, snapshot} = setup(t);
  const a = question('a', 'one'), b = {...question('b', 'other'), via: 'codex'}, c = {...flight('c'), via: 'claude'};
  const machines = {m: {ok: true, heard: now, cant: ['Codex']}};
  const active = update(input([a, b, c], {machines, crews: new Map([[c, {repeat: 4}]]), bags: new Map([[c, [{state: 'lost'}]]])}));
  assert.deepEqual(active.active.map(x => x.kind), ['question', 'retry']);
  assert.equal(active.active[0].f, 'a');
  const ended = () => input([flight('a'), c], {machines, crews: new Map([[c, {outcome: 'ok'}]])});
  assert.deepEqual(update(ended()).events, []);
  assert.equal(snapshot().cursor, active.cursor);
  machines.m.cant = [];
  assert.deepEqual(types(update(ended())).sort(), ['-question', '-retry']);
});

test('a distinct Weather outbreak after expiry gets a new number without an invented recovery', t => {
  const {db, update, snapshot} = setup(t);
  const minute = 60000;
  const failure = (at, ...shas) => ({...check, n: shas.length, remaining: shas.length, since: at - 1, updated: at,
    runs: shas.map((sha, i) => ({run: 76543210 + i, sha, at: at - i}))});
  const at = (m, weather, extra) => input([], {now: now + m * minute, crew: crew(weather, extra)});
  const first = failure(now, privateText, 'b'), open = update(at(0, [first]));
  const rolling = failure(now + 25 * minute, 'b', 'c');
  assert.equal(update(at(25, [rolling])), undefined);
  const later = failure(now + 40 * minute, 'd', 'e');
  assert.equal(update(at(40, [later])), undefined);
  assert.equal(snapshot().cursor, open.cursor);
  assert.deepEqual(update(at(71, [])).events, []);
  const again = briefing(db, now + 71 * minute), next = failure(now + 72 * minute, 'f', 'g');
  for (const extra of [{low: true}, {ready: false}, {ok: false}, {filling: true}]) {
    again.update(at(72, [next], extra));
    assert.equal(again.snapshot().cursor, open.cursor);
  }
  const unrelated = {...next, active: false, remaining: 1, runs: next.runs.map(r => ({...r, pass: {run: r.run}}))};
  again.update(at(72, [unrelated]));
  assert.equal(again.snapshot().cursor, open.cursor);
  for (const partial of [{partial: true}, {moreReports: true}]) {
    again.update(at(72, [{...next, ...partial}]));
    assert.equal(again.snapshot().cursor, open.cursor);
  }
  const recent = again.update(at(72, [next]));
  assert.deepEqual(types(recent), ['+failure']);
  assert.notEqual(again.snapshot().active[0].seq, open.cursor);
  assert.deepEqual(types(again.snapshot()), ['+failure', '+failure']);
  const count = () => db.prepare('select total_changes() n').get().n, written = count();
  assert.equal(again.update(at(73, [next])), undefined);
  assert.equal(count(), written);
  assert.doesNotMatch(JSON.stringify(db.prepare('select * from briefing_item').all()), /PRIVATE|76543210|failure:abc|x\/test/);
  assert.deepEqual(again.update(at(74, [{...unrelated, partial: true}])).events, []);
  assert.deepEqual(types(again.update(at(74, [unrelated]))), ['-failure']);
});

test('separate runs with the same display SHA can start a new warning after expiry', t => {
  const {update} = setup(t);
  const failure = (n, at) => input([], {now: at, crew: crew([{...check, n: 2, remaining: 2,
    runs: [n, n + 1].map(run => ({run, sha: '00000000', at}))}])});
  const later = now + 31 * 60000;
  const first = update(failure(1, now)).active[0].seq;
  update(input([], {now: later, crew: crew([])}));
  const next = update(failure(3, later));
  assert.deepEqual(types(next), ['+failure']);
  assert.ok(next.active[0].seq > first);
});

const hour = 36e5;
function reports(hours, runs = [], landed = [], {at = now + hours * hour, partial = false, ...health} = {}) {
  const weather = runs.length ? [{...check, partial, n: runs.length, remaining: runs.length,
    runs: runs.map(run => ({run, sha: '00000000', at}))}] : [];
  const merge = {repo: check.repo, pr: 1, sha: 'a'.repeat(40), merged: now - 1,
    failures: landed.map(run => ({run, n: check.name, flow: check.flow, at}))};
  return input(landed.length ? [flight('a', 'land')] : [], {now: now + hours * hour,
    after: new Map([['a', [merge]]]), crew: crew(weather, health)});
}

test('expired Weather does not suppress an unrelated failure after landing', t => {
  const {update, snapshot} = setup(t);
  const first = update(reports(0, [1, 2]));
  assert.deepEqual(update(reports(1)).events, []);
  const landing = update(reports(6, [], [901]));
  assert.deepEqual(types(landing), ['+land', '+after']);
  assert.ok(landing.active[0].seq > first.cursor);
  assert.deepEqual(types(snapshot()), ['+failure', '+land', '+after']);
});

for (const initial of [[], [1, 2]]) {
  test('new Weather after a landing leaves the board' + (initial.length ? ' following a Weather handoff' : ''), t => {
    const {db, update, snapshot} = setup(t);
    const first = update(reports(0, initial, [1]));
    update(reports(1, [], [1], {at: now}));
    assert.equal(snapshot().active[0].seq, first.active[0].seq);
    assert.equal(snapshot().active[0].kind, 'after');
    assert.deepEqual(update(reports(30)).events, []);
    const again = briefing(db, now + 31 * hour);
    const weather = again.update(reports(48, [50, 51]));
    assert.deepEqual(types(weather), ['+failure']);
    assert.ok(weather.active[0].seq > first.cursor);
    assert.equal(again.snapshot().events.filter(x => x.opened).length, 0);
    assert.equal(again.update(reports(48, [50, 51])), undefined);
  });
}

test('a retry of a shared run keeps the same number through handoffs in either direction', t => {
  const {db, update} = setup(t);
  const open = update(reports(0, [1, 2]));
  update(reports(1));
  const landed = update(reports(6, [], [2]));
  assert.deepEqual(types(landed), ['+land']);
  assert.equal(landed.active[0].seq, open.cursor);
  update(reports(30));
  const again = briefing(db, now + 31 * hour);
  const retry = again.update(reports(48, [2, 50]));
  assert.deepEqual(retry.events, []);
  assert.equal(retry.active[0].seq, open.cursor);
  assert.equal(retry.active[0].kind, 'failure');
});

test('late observations use failure times, incomplete polls preserve the last reliable evidence', t => {
  const {db, update, snapshot} = setup(t);
  const first = update(reports(0, [1, 2]));
  const delayed = update(reports(6, [], [901], {at: now + 30000}));
  assert.equal(delayed.active[0].seq, first.cursor);
  const partial = update(reports(6.1, [50, 51], [], {partial: true}));
  assert.deepEqual(partial.events, []);
  assert.equal(partial.active[0].seq, first.cursor);
  // The previous job failed six hours ago even though we just learned of it.
  const weather = update(reports(6.1, [50, 51]));
  assert.deepEqual(types(weather), ['+failure']);
  const cached = update(reports(12, [], [87654321], {ready: false, at: now + 10 * hour}));
  assert.equal(cached.active[0].seq, weather.cursor);
  const fresh = update(reports(12, [], [87654321], {at: now + 10 * hour}));
  assert.deepEqual(types(fresh), ['+after']);
  assert.ok(fresh.active[0].seq > weather.cursor);
  assert.equal(snapshot().events.filter(x => x.opened).length, 0);
  assert.doesNotMatch(JSON.stringify(db.prepare('select * from briefing_item').all()), /87654321|PRIVATE|x\/test/);
});

test('Weather hands a shared episode to the landing and the current rerun can close it after restart', t => {
  const {db, update} = setup(t);
  const landing = (pr, passed = false) => ({repo: check.repo, pr, sha: String(pr), merged: now - 5,
    failures: [{n: check.name, flow: check.flow, run: 4000 + pr, retry: passed ? {state: 'passed'} : null}]});
  const state = (results, weather = [], extra) => input(results.map(a => flight('f' + a.pr, 'land')), {
    after: new Map(results.map(a => ['f' + a.pr, [a]])), crew: crew(weather, extra)});
  const before = update(state([landing(1)], [check])).active[0];
  const after = update(state([landing(1)]));
  assert.deepEqual(after.events, []);
  assert.deepEqual(after.active, [{seq: before.seq, kind: 'after', f: 'f1', pr: 1, run: 4001, job: 0}]);
  const again = briefing(db, now + 1);
  for (const s of [state([]), state([landing(1, true)], [], {ok: false}), state([landing(1, true)], [], {weather: undefined}),
    state([landing(9, true)])]) {
    again.update(s);
    assert.equal(again.snapshot().events.filter(e => e.opened).length, 0);
  }
  const done = again.update(state([landing(1, true)]));
  assert.deepEqual(done.events.map(x => [x.kind, x.opened, x.f]), [['after', before.seq, 'f1']]);
  const both = again.update(state([landing(2), landing(3)]));
  assert.ok(both.active[0].seq > done.cursor);
  const moved = again.update(state([landing(3)]));
  assert.deepEqual(moved.events, []);
  assert.equal(moved.active[0].seq, both.active[0].seq);
  assert.equal(moved.active[0].f, 'f3');
  const last = briefing(db, now + 2);
  const recovered = last.update(state([landing(3, true)]));
  assert.deepEqual(recovered.events.map(x => [x.kind, x.opened, x.f]), [['after', both.active[0].seq, 'f3']]);
  const newIssue = last.update(state([landing(4)]));
  assert.ok(newIssue.active[0].seq > recovered.cursor);
  const replaced = last.update(state([landing(5)]));
  assert.deepEqual(types(replaced), ['+land', '+after']);
  assert.ok(replaced.active[0].seq > newIssue.cursor);
});

test('an omitted pull, slow poll and pending rerun cannot clear a failed check', t => {
  const {update, snapshot} = setup(t);
  const a = {...flight('a', 'line'), prs: ['x/test#3']};
  const pull = (state, hub) => input([a], {prs: new Map([['x/test#3', {number: 3, checks: {state}}]]), hub});
  const ok = {ok: true, heard: now};
  assert.deepEqual(types(update(pull('fail', ok))), ['+stuck']);
  for (const s of [input([a]), pull('pass', {ok: false, heard: now}), pull('pass', {ok: true, heard: 0}), pull('pending', ok)]) {
    update(s);
    assert.equal(snapshot().cursor, 1);
  }
  assert.deepEqual(types(update(pull('pass', ok))), ['-stuck']);
  assert.deepEqual(types(update(pull('fail', ok))), ['+stuck']);
});

test('individual check failures joining Weather are grouped, never counted as recoveries', t => {
  const {update, snapshot} = setup(t);
  const all = ['a', 'b', 'c'].map(id => ({...flight(id, 'line'), prs: [id]}));
  const state = (checks, weather) => input(all, {crew: crew(weather), prs: new Map(all.map((f, i) =>
    [f.id, {repo: check.repo, number: i + 1, checks: {state: checks}}]))});
  assert.deepEqual(types(update(state('fail', []))), ['+stuck', '+stuck', '+stuck']);
  const grouped = update(state('fail', [check]));
  assert.deepEqual(types(grouped), ['-grouped', '-grouped', '-grouped', '+failure']);
  assert.equal(grouped.active.length, 1);
  const pass = {...check, remaining: 0, active: false, runs: [{pass: {run: 5}}]};
  assert.deepEqual(types(update(state('pass', [pass]))), ['-failure']);
  assert.deepEqual(snapshot().active, []);
});
