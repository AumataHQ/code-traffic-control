import {test} from 'node:test';
import assert from 'node:assert/strict';
import {job as normalizeJob, yard} from '../terminal.js';
import {weather} from '../weather.js';

const MIN = 6e4, now = Date.parse('2026-12-31T17:30:00Z'), ago = n => now - n * MIN;
const job = (run, m, opts = {}) => ({id: run * 100, run, repo: 'acme/site', flow: 'CI', name: 'Tests', pr: null, branch: 'work-' + run, sha: run.toString(16).padStart(40, '0'),
  runner: 'box-1-abcdef', grp: 'Main', labels: ['linux'], created: ago(m + 3), started: ago(m + 2), ended: ago(m), status: 'completed', how: 'failure', ...opts});
const mark = j => ({f: 'flight-' + j.run});
const view = (jobs, opts) => weather({jobs, now, mark, yard: {crews: [{id: 'main', stands: [{id: 'box-1', gate: 'A1'}]}], line: []}, ...opts});

test('jobs carry the workflow event and creation time, and the individual job’s attempt', () => {
  const r = {id: 12, event: 'issue_comment', created_at: new Date(ago(3000)).toISOString(), run_attempt: 5};
  const j = normalizeJob({id: 100, created_at: new Date(ago(7)).toISOString(), run_attempt: 3}, r, 'acme/site');
  assert.deepEqual([j.event, j.runCreated, j.created, j.attempt], ['issue_comment', ago(3000), ago(7), 3]);
  for (const attempt of [undefined, false, 0, -2, 1.5, '2', 2 ** 54]) assert.equal(normalizeJob({run_attempt: attempt}, r, 'acme/site').attempt, null);
  const old = normalizeJob({}, {created_at: 'bad'}, 'acme/site');
  assert.deepEqual([old.event, old.runCreated, old.attempt], [null, null, null]);
});

test('a check can fail across commits even without a PR, a flight or a numbered gate', () => {
  const a = job(1, 11, {branch: 'main'}), b = job(2, 3, {branch: 'main', grp: 'GitHub Actions', how: 'timed_out'});
  const [x] = view([a, b], {mark: () => ({})});
  assert.deepEqual([x.kind, x.title, x.active, x.since, x.updated, x.flights], ['failure', 'Tests failed on 2 commits', true, ago(11), ago(3), []]);
  assert.deepEqual(x.runs.map(r => [r.run, r.gate, r.stand, r.how]), [[2, 'Remote', undefined, 'timed_out'], [1, 'A1', 'box-1', 'failure']]);
  assert.equal(x.runs[0].u, 'https://github.com/acme/site/actions/runs/2/job/200');
  const y = view([b, a, job(3, 1, {runner: null, how: 'startup_failure'})])[0];
  assert.equal(y.id, x.id); assert.equal(y.n, 3); assert.equal(y.runs[0].gate, null);
  assert.deepEqual(y.flights, ['flight-3', 'flight-2', 'flight-1']);
});

test('one repository, workflow and job, only failures in a short window', () => {
  const a = job(1, 4);
  for (const extra of [{repo: 'other/site'}, {flow: 'Publish'}, {name: 'Tests (linux)'}, {status: 'in_progress'}, {ended: null}, {ended: ago(31)}, {ended: ago(-1)}, {branch: '', sha: null},
    ...['success', 'cancelled', 'neutral', 'stale', 'skipped', 'action_required'].map(how => ({how}))]) {
    assert.deepEqual(view([a, job(2, 2, extra)]), [], JSON.stringify(extra));
  }
  assert.equal(view([a, job(2, 30)]).length, 1);
  assert.equal(view([a, job(2, 30)], {now: now + 1}).length, 0);
  assert.equal(view([a, job(2, 5, {branch: a.branch, sha: null})]).length, 0);
  assert.match(view([job(1, 4, {sha: null}), job(2, 3, {sha: null})])[0].title, /2 branches/);
  assert.match(view([a, job(2, 3, {sha: null})])[0].title, /2 changes/);
});

test('reruns and separate runs of one commit are counted as attempts, never extra changes', () => {
  const a = job(1, 11, {attempt: 1}), b = job(1, 7, {id: 101, attempt: 2}), c = job(2, 6, {sha: a.sha});
  assert.deepEqual(view([a, b, c]), []);
  assert.deepEqual(view([a, job(1, 1, {id: 102, sha: 'new'})]), []);
  const [x] = view([b, c, a, job(3, 1)]);
  assert.deepEqual([x.n, x.attempts, x.reruns, x.runs.map(r => r.run)], [2, 4, 1, [3, 2]]);
  assert.deepEqual(view([a, b, c, job(3, 1)]), [x]);
  assert.deepEqual(x.flights, ['flight-3', 'flight-2', 'flight-1'], 'different runs for one commit can still belong to separate flights');
});

test('a passing rerun or newer change on that branch takes the flight off the warning', () => {
  const a = job(1, 14, {runCreated: ago(18)}), b = job(2, 12, {runCreated: ago(16)}), c = job(3, 11);
  const ok = (run, m, opts) => job(run, m, {how: 'success', ...opts});
  const l = [a, b, c, ok(4, 2), ok(5, 4, {runCreated: ago(21), created: ago(20), branch: a.branch}), ok(1, 16, {id: 99})];
  const [x] = view(l); assert.equal(x.remaining, 3, 'an unrelated green run, a slow older one, and an earlier success');
  l.push(ok(1, 5, {id: 101}));
  const [y] = view(l); assert.equal(y.id, x.id); assert.equal(y.active, true); assert.equal(y.remaining, 2); assert.deepEqual(y.flights, ['flight-3', 'flight-2']);
  assert.equal(y.runs[2].pass.u, 'https://github.com/acme/site/actions/runs/1/job/101');
  l.push(ok(6, 3, {branch: b.branch, runCreated: ago(7)}));
  const [z] = view(l); assert.equal(z.active, false); assert.equal(z.remaining, 1); assert.equal(z.updated, ago(3));
  l.push(ok(7, 1, {sha: c.sha}));
  const [w] = view(l); assert.equal(w.remaining, 0); assert.deepEqual(w.flights, []); assert.equal(w.id, x.id);
  assert.equal(view([...l, job(1, 0, {id: 102})])[0].remaining, 1, 'a new failure after a pass');
});

test('a rerun of an older commit passing does not clear the newer failure on its branch', () => {
  const main = {branch: 'main'}, a = job(1, 12, {...main, runCreated: ago(16)}), b = job(2, 6, {...main, runCreated: ago(10)}), pass = job(1, 1, {...main, runCreated: a.runCreated, id: 101, how: 'success'});
  const [x] = view([a, b, pass]);
  assert.equal(x.remaining, 1); assert.deepEqual(x.flights, ['flight-2']);
  const [y] = view([a, b, pass, job(3, 0, {...main, runCreated: ago(4), how: 'success'})]);
  assert.equal(y.remaining, 0); assert.equal(y.runs[0].pass.newer, true);
});

test('an older run’s passing retry stays older after pruning the original, even with only legacy rows', () => {
  const main = {branch: 'main'}, a = job(1, 1800, {...main, runCreated: ago(1810)}), b = job(2, 15, {...main, runCreated: ago(20)}), c = job(3, 9);
  const rerun = job(1, 10, {...main, runCreated: a.runCreated, how: 'success', id: 101, attempt: 2});
  const [x] = view([rerun, b, c, a]);
  assert.equal(x.active, true); assert.equal(x.since, b.ended); assert.equal(x.attempts, 2);
  assert.deepEqual(x.flights, ['flight-3', 'flight-2']);
  assert.deepEqual(view([b, c, rerun]), [x]);
  assert.deepEqual(view([b, c, {...rerun, runCreated: null}]), [x]);
  assert.deepEqual(view([{...b, runCreated: null}, c, {...rerun, runCreated: ago(12)}]), [x]);
  assert.deepEqual(view([{...b, runCreated: null}, c, {...rerun, runCreated: null, attempt: null}]), [x]);
});

test('same-named matrix jobs in one run cannot pass for each other or inflate retry counts', () => {
  const a = job(1, 12, {attempt: 2}), b = job(2, 10), green = job(1, 3, {id: 101, how: 'success'});
  const overlapping = {...green, created: ago(16), started: ago(15)};
  for (const p of [overlapping, {...overlapping, started: ago(5)}, {...green, created: a.ended}, {...green, created: null}, {...green, attempt: 1}, {...green, attempt: 2}]) {
    assert.equal(view([a, b, p])[0].remaining, 2, JSON.stringify(p));
    assert.equal(view([a, b, {...p, how: 'failure'}])[0].reruns, 0);
  }
  assert.equal(view([{...a, attempt: null}, b, overlapping])[0].remaining, 2);
  assert.equal(view([{...a, attempt: null}, b, green])[0].remaining, 1, 'a newly created sequential retry is evidence when there are no numbers');
  const retry = {...green, attempt: 3, created: a.created};
  assert.equal(view([a, b, retry])[0].remaining, 1, 'a higher job attempt is authoritative');
  assert.equal(view([a, b, retry, {...overlapping, id: 102, attempt: 2, ended: ago(1)}])[0].remaining, 1, 'a slow peer cannot hide the later retry');
});

test('a mixed run or an earlier green attempt cannot clear a different commit on the branch', () => {
  const a = job(1, 20, {branch: 'main', runCreated: ago(25)}), b = job(2, 7, {branch: 'main', runCreated: ago(17), attempt: 2});
  const green = job(2, 2, {branch: 'main', runCreated: b.runCreated, id: 201, attempt: 2, how: 'success'});
  for (const p of [green, {...green, created: ago(12), started: ago(11), ended: ago(10)},
    {...green, attempt: 1, created: ago(16), started: ago(15), ended: ago(14)}, {...green, attempt: 3, created: ago(11), started: ago(9)}]) {
    const [x] = view([a, b, p]);
    assert.deepEqual([x.active, x.remaining, x.flights], [true, 2, ['flight-2', 'flight-1']], JSON.stringify(p));
    assert.ok(x.runs.every(r => !r.pass));
    assert.deepEqual(view([p, b, a]), [x]);
    const [y] = view([a, b, p, {...green, id: 202, attempt: 4}]);
    assert.equal(y.remaining, 0, 'a real passing retry recovers both commits');
    assert.ok(y.runs.every(r => r.pass.u.endsWith('/job/202')));
  }
});

test('a mixed latest attempt cannot clear another run of the same SHA or its own earlier failures', () => {
  const a = job(1, 10), b = job(2, 18, {sha: a.sha, attempt: 1}), c = job(3, 7);
  const green = job(2, 2, {id: 201, sha: a.sha, attempt: 2, how: 'success'});
  for (const attempt of [2, 3]) {
    const red = job(2, 12, {id: 202, sha: a.sha, attempt});
    const [x] = view([a, b, red, green, c]);
    assert.equal(x.remaining, 2, 'a green job cannot clear run 1 while its own run has outstanding failures');
    assert.equal(view([b, red, green, c])[0].remaining, 2);
  }
  assert.equal(view([a, b, green, c])[0].remaining, 1, 'a valid retry also recovers a separate run of the commit');
});

test('a higher attempt cannot reuse a matrix success that started before the failure ended', () => {
  const a = job(1, 14, {attempt: 1}), b = job(2, 10);
  const green = job(1, 5, {id: 101, attempt: 2, how: 'success', created: ago(20)});
  for (const started of [ago(16), a.ended, null]) assert.equal(view([a, b, {...green, started}])[0].remaining, 2);
  assert.equal(view([a, b, green])[0].remaining, 1);
});

test('the latest eligible newer run still counts behind a mixed run or a parallel run on the original SHA', () => {
  const main = {branch: 'main'}, a = job(1, 8, {...main, runCreated: ago(27)}), b = job(2, 3, {...main, runCreated: ago(10), attempt: 1});
  const pass = (run, m) => job(run, m, {...main, runCreated: ago(m + 4), how: 'success'});
  const mixed = {...pass(2, 1), id: 201, runCreated: b.runCreated, attempt: 1};
  const parallel = {...pass(5, 7), sha: a.sha};
  const [x] = view([a, b, pass(3, 20), pass(4, 15), mixed, parallel]);
  assert.equal(x.remaining, 1);
  assert.equal(x.runs.find(r => r.run === 1).pass.run, 4);
  assert.deepEqual(x.flights, ['flight-2']);
});

test('a failure outside the window can disqualify a passing sibling without increasing failure counts', () => {
  const a = job(1, 9, {runCreated: ago(70)}), b = job(2, 6);
  const red = job(3, 40, {branch: a.branch, runCreated: ago(55), attempt: 1});
  const green = {...red, id: 301, how: 'success', started: ago(38), ended: ago(36)};
  assert.deepEqual(view([a, b, red, green]), view([a, b]));
  for (const other of [{...red, name: 'Other'}, {...red, flow: 'Other'}, {...red, repo: 'acme/other'}])
    assert.equal(view([a, b, other, green])[0].remaining, 1);
  assert.equal(view([a, b, red, {...green, attempt: 2}])[0].remaining, 1);
});

test('a parallel pass on the same SHA is not a recovery, even on the same branch', () => {
  const a = job(1, 15), b = job(2, 8);
  const green = job(3, 4, {sha: a.sha, branch: a.branch, how: 'success'});
  for (const started of [ago(18), a.started, ago(16), a.ended]) {
    const [x] = view([a, b, {...green, created: started, started}]);
    assert.equal(x.remaining, 2);
  }
  const [x] = view([a, b, green, {...green, id: 400, run: 4, created: ago(18), started: ago(18), ended: ago(1)}]);
  assert.equal(x.remaining, 1); assert.equal(x.runs[1].pass.run, 3, 'a slow parallel check cannot hide a real retry either');
});

test('a newer commit on the same branch can pass before the older run finishes failing', () => {
  const a = job(1, 3, {runCreated: ago(23), created: ago(22), started: ago(21)}), b = job(2, 10);
  const green = job(3, 7, {branch: a.branch, runCreated: ago(11), how: 'success'});
  const [x] = view([a, green, b]);
  assert.equal(x.remaining, 1); assert.equal(x.runs[0].pass.newer, true); assert.equal(x.updated, a.ended);
  for (const opts of [{runCreated: null}, {runCreated: a.runCreated}, {sha: null}]) assert.equal(view([a, b, {...green, ...opts}])[0].remaining, 2);
  const slow = {...a, runCreated: ago(61), created: ago(60), started: ago(59)}, earlier = job(3, 35, {branch: a.branch, runCreated: ago(39), how: 'success'});
  assert.equal(view([slow, b, earlier])[0].remaining, 1, 'the newer commit passed outside the failure window');
});

test('duplicate rows from the same run at the same time do not add a rerun', () => {
  const a = job(1, 11), b = job(2, 9), duplicate = {...a, id: a.id + 1};
  const [x] = view([a, duplicate, a, b]);
  assert.equal(x.attempts, 2); assert.equal(x.reruns, 0);
  assert.deepEqual(view([b, a, duplicate]), [x]);
});

test('large batches have stable ids, accurate totals and bounded evidence', () => {
  const jobs = Array.from({length: 30}, (_, i) => Array.from({length: 40}, (_, j) => job(i * 100 + j + 1, 5, {name: 'job-' + i}))).flat();
  const x = view(jobs);
  assert.equal(x.length, 8); assert.deepEqual(view(jobs.reverse()), x);
  assert.equal(new Set(x.map(a => a.id)).size, 8);
  assert.ok(x.every(a => a.id.length < 40 && a.n === 40 && a.runs.length === 4 && a.flights.length === 12));
  assert.ok(x.every(a => a.partial && a.moreFlights && a.moreReports));
  const [y] = view(jobs.slice(0, 5));
  assert.ok(y.partial && !y.moreFlights && !y.moreReports);
  assert.ok(!view(jobs.slice(0, 4))[0].partial);
});

const queued = (run, m, opts) => job(run, m, {created: ago(m), status: 'queued', runner: null, started: null, ended: null, how: null, ...opts});
const line = (jobs, fresh = true) => {
  const slots = [{id: 'box-1', grp: 'Main', labels: ['linux'], off: null, first: ago(120), last: now, busy: true}];
  const gates = new Map([['box-1', {letter: 'A', n: 1, grp: 'main'}]]);
  const y = yard({jobs, slots, now, gates, mark, at: now, past: new Map()});
  return weather({jobs, now, yard: y, fresh});
};

test('separate runs waiting for the same concourse share one warning, with the right gates and flights', () => {
  const a = queued(1, 8), b = queued(2, 3, {grp: null, repo: 'acme/shop'}), c = queued(2, 2, {id: 201});
  const [x] = line([a, b, c, queued(3, 6, {grp: 'Small'})]);
  assert.equal(x.title, '3 jobs waiting for concourse A'); assert.equal(x.kind, 'queue');
  assert.deepEqual([x.n, x.count, x.busy, x.gates, x.flights], [2, 1, 1, [{gate: 'A1', stand: 'box-1'}], ['flight-1', 'flight-2']]);
  assert.deepEqual(x.runs.map(r => r.run), [1, 2]); assert.match(x.runs[1].u, /acme\/shop/);
  assert.equal(line([queued(4, 7), b])[0].id, x.id); assert.deepEqual(line([a, b], false), [], 'a stale line');
  const remote = {grp: null, labels: ['ubuntu-latest']};
  assert.equal(line([queued(1, 7, remote), queued(2, 2, remote)])[0].title, '2 jobs waiting for remote gates');
});

test('a single run, a brief or unmatched wait, and waiting for a person do not establish a shared queue', () => {
  const a = queued(1, 9);
  for (const b of [queued(1, 8, {id: 101}), queued(2, .1), queued(2, 7, {grp: null, labels: ['gpu']}), queued(2, 8, {held: 1}), queued(2, 8, {runner: 'already'}), queued(2, 8, {status: 'waiting'})]) assert.deepEqual(line([a, b]), []);
  assert.deepEqual(line([queued(1, 5), queued(2, 3)]), []);
});

test('the queue list marks extra groups, and the flight limit applies to distinct flights', () => {
  const groups = Array.from({length: 5}, (_, i) => [queued(i * 2 + 1, 8, {grp: 'crew-' + i}), queued(i * 2 + 2, 6, {grp: 'crew-' + i})]);
  const visible = line(groups.flat());
  assert.equal(visible.length, 4); assert.ok(visible.every(x => x.moreReports && x.partial));
  const jobs = Array.from({length: 13}, (_, i) => queued(i + 1, 8));
  assert.ok(!line(jobs.slice(0, 12))[0].moreFlights);
  const [x] = line(jobs); assert.equal(x.flights.length, 12); assert.ok(x.moreFlights && x.partial);
});
