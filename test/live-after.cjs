// A disposable tower. GitHub's GraphQL responses and Actions jobs both come from this test.
const assert = require('node:assert/strict'), http = require('node:http'), {spawn} = require('node:child_process'), {DatabaseSync} = require('node:sqlite');
const {D, fs, path, chromium, exe, ago, ask, stop, wait, J, rep} = require('./kit.cjs');
const port = 26110, apiPort = 26111, local = 'http://127.0.0.1:', repo = 'x/shop', base = 'release/3';
const sha = '1'.repeat(40), newer = '2'.repeat(40), old = '3'.repeat(40), undo = '4'.repeat(40), restored = '5'.repeat(40), revert = '6'.repeat(40), reapply = '7'.repeat(40);
const pull = (number, title, oid, m) => ({number, title, url: `https://github.com/${repo}/pull/${number}`, repository: {nameWithOwner: repo},
  createdAt: ago(m + 5), mergedAt: ago(m), headRefName: 'fix', headRefOid: 'e'.repeat(40), baseRefName: base, mergeCommit: {oid}, author: {login: 'tester'}});
const pulls = [pull(5, 'Update checkout', sha, 11), pull(6, 'A later fix', newer, 5), pull(7, 'Undo this change', old, 900), pull(8, 'Unverified import', 'a'.repeat(40), 15), pull(9, 'Reapply', restored, 20)];
const ref = {name: base, prefix: 'refs/heads/'};
const revertedMerge = '8'.repeat(40), restoredMerge = '9'.repeat(40), parents = (...ids) => ({nodes: ids.map(oid => ({oid}))});
const facts = {a0: {nameWithOwner: repo, deployments: {nodes: [{commitOid: old, ref, createdAt: ago(15), environment: 'Preview <img> ' + 'z'.repeat(100), latestStatus: {state: 'FAILURE', createdAt: ago(14), logUrl: 'PRIVATE'}}]},
  b0: {...ref, target: {oid: newer, history: {nodes: [
    {oid: newer, committedDate: ago(5), parents: parents(restoredMerge)},
    {oid: restoredMerge, committedDate: ago(6), parents: parents(revertedMerge, reapply)},
    {oid: reapply, committedDate: ago(7), parents: parents(revertedMerge), message: `This reverts commit ${revertedMerge}, reversing\nchanges made to ${restored}.`},
    {oid: revertedMerge, committedDate: ago(8), parents: parents(restored, revert)},
    {oid: revert, committedDate: ago(9), parents: parents(restored), message: `This reverts commit ${restored}.`},
    {oid: undo, committedDate: ago(10), message: `Revert "PRIVATE"\n\nThis reverts commit ${old}.`}
  ]}}}}};
fs.writeFileSync(D + '/fake.json', JSON.stringify({pulls, facts}));
fs.writeFileSync(D + '/gh', `#!${process.execPath}
const fs=require('fs'), {pulls,facts}=JSON.parse(fs.readFileSync(__dirname+'/fake.json')), q=process.argv[5];
fs.appendFileSync(__dirname+'/queries',JSON.stringify(process.argv.slice(2))+'\\n');
if(!q?.startsWith('query=query{'))process.exit(1);
const data=q.includes('deployments(')?facts:{rateLimit:{remaining:4700},search:{pageInfo:{hasNextPage:false},nodes:q.includes('updated:')?pulls:[]}};
console.log(JSON.stringify({data}));
`, {mode: 0o755});

const name = 'Deploy <img src=x> ' + 'w'.repeat(95);
const job = (id, m, run_attempt = 1) => ({id, name, run_attempt, created_at: ago(m), started_at: ago(m), completed_at: null, status: 'in_progress', conclusion: null,
  runner_name: 'GitHub Actions 2', runner_group_name: 'GitHub Actions', labels: ['ubuntu-latest'], html_url: 'https://outside.invalid/PRIVATE', steps: [{name: 'PRIVATE'}]});
const run = (id, head_sha, j) => ({id, head_sha, head_branch: base, name: 'CI', event: 'push', status: 'in_progress', created_at: j.created_at, updated_at: j.created_at, jobs: [j]});
const first = job(30, 10), original = run(10, sha, first), runs = [original], calls = [];
const finish = (r, how, m) => {
  Object.assign(r.jobs.at(-1), {status: 'completed', conclusion: how, completed_at: ago(m)});
  Object.assign(r, {status: 'completed', conclusion: how, updated_at: r.jobs.at(-1).completed_at});
};
const scheduled = {...run(12, pulls[3].mergeCommit.oid, job(50, 14)), event: 'schedule'};
finish(scheduled, 'failure', 13); runs.push(scheduled);
const api = http.createServer((q, s) => {
  const u = new URL(q.url, local + apiPort), p = u.pathname;
  calls.push([q.method, p, u.searchParams.get('filter')]);
  const send = data => s.end(JSON.stringify(data));
  if (p === '/orgs/x/repos') return send([{full_name: repo, pushed_at: ago(1)}]);
  if (p === '/repos/x/shop/actions/runs') return send({workflow_runs: runs.map(({jobs, ...r}) => r)});
  const r = runs.find(r => p === '/repos/x/shop/actions/runs/' + r.id + '/jobs');
  if (r) return send({jobs: r.jobs});
  s.statusCode = 404; send({});
});
const start = async (offline, hours = 0) => {
  const env = {PATH: D, HOME: D, MEISTERMOTO_CONFIG: D + '/config.json', MEISTERMOTO_DATA: D + '/data', MEISTERMOTO_LOCAL: '1', MEISTERMOTO_PORT: String(port),
    ...(offline ? {MEISTERMOTO_NO_GITHUB: '1'} : {MEISTERMOTO_API: local + apiPort})};
  const clock = hours ? ['--import', `data:text/javascript,const now=Date.now;Date.now=()=>now()+${hours * 36e5}`] : [];
  const s = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...clock, 'server.js'], {cwd: path.join(__dirname, '..'), env});
  s.log = ''; s.stderr.on('data', d => s.log += d);
  await new Promise((resolve, reject) => { s.stdout.once('data', resolve); s.once('exit', () => reject(Error(s.log))); });
  return s;
};
const state = async () => JSON.parse((await ask(port, '127.0.0.9', 'GET', '/state'))[1]);
const find = (s, n = 5) => s.flights.find(f => f.id === 'pr:' + repo + '#' + n);
const until = async check => {
  for (let i = 0; i < 100; i++) { const s = await state(); if (check(s)) return s; await wait(100); }
  throw Error('Timed out waiting for ' + check);
};
const open = async (browser, width, errors) => {
  const zone = new Date().getUTCHours() - 12;
  const p = await browser.newPage({viewport: {width, height: 800}, timezoneId: 'Etc/GMT' + (zone >= 0 ? '+' : '') + zone, reducedMotion: 'reduce', hasTouch: width < 500});
  p.setDefaultTimeout(7000); p.on('pageerror', e => errors.push(e.message));
  await p.route('**/*', route => route.request().url().startsWith(local + port + '/') ? route.continue() : route.fulfill({body: '', contentType: 'text/css'}));
  await p.goto(local + port + '/'); await p.waitForSelector('.after');
  return p;
};
const fits = p => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.after,.after li,.after button,.after p')].every(e => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().right <= innerWidth));
const launch = async () => {
  let server, browser;
  const errors = [], selector = n => `#panel .after button[data-f="pr:x/shop#${n}"]`;
  try {
    await new Promise((ok, no) => { api.once('error', no); api.listen(apiPort, '127.0.0.1', ok); });
    server = await start(false);
    const pending = await until(s => find(s)?.after?.[0].state === 'pending' && s.crew.away.length === 1);
    const landed = find(pending).ph;
    assert.deepEqual(landed.at(-1).slice(0, 2), [Date.parse(pulls[0].mergedAt), 'land']);
    assert.equal(find(pending, 8).after[0].state, 'unknown');
    assert.equal(find(pending).after[0].deployments, undefined);
    browser = await chromium.launch({executablePath: exe});
    const p = await open(browser, 1440, errors);
    const help = 'Checks, deployments and reverts after a merge.';
    assert.ok(await p.locator('.after h2 + p').filter({hasText: help}).isVisible());
    assert.equal(await p.locator(selector(9)).count(), 0);
    await p.click('#panel .ld [data-f="pr:x/shop#9"]');
    assert.match(await p.innerText('.after'), /Restored at .*Earlier revert/);
    assert.deepEqual(await p.locator('.after a').evaluateAll(l => l.map(a => a.href)), [reapply, revert].map(sha => 'https://github.com/x/shop/commit/' + sha));
    await p.click('#panel [data-go=home]');
    await p.click('#panel .ld [data-f="pr:x/shop#5"]');
    assert.match(await p.innerText('.after'), /pending since/);
    assert.doesNotMatch(await p.innerText('.after'), /Deployment to|Reverted/);
    console.log('pass Pending jobs stay separate from the landing and give no deployment verdict.');
    finish(original, 'failure', 9);
    original.jobs.push({...job(32, 8), status: 'completed', conclusion: 'success', completed_at: ago(7)});
    original.updated_at = original.jobs.at(-1).completed_at;
    const bad = await until(s => find(s).after[0].state === 'failed' && !s.crew.away.length);
    assert.deepEqual(find(bad).ph, landed);
    assert.doesNotMatch(JSON.stringify(bad), /PRIVATE/);
    await p.locator('.after strong').filter({hasText: 'failed'}).waitFor();
    assert.equal(await p.locator('.after img').count(), 0);
    await p.click('#panel [data-go=home]');
    await p.waitForSelector(selector(5));
    assert.ok((await p.innerText('#panel')).indexOf('After landing') < (await p.innerText('#panel')).indexOf('Landed today'));
    assert.equal(await p.locator('.after a[href$="/job/30"]').getAttribute('href'), 'https://github.com/x/shop/actions/runs/10/job/30');
    assert.equal(await p.locator('.after a[href$="/job/30"]').getAttribute('rel'), 'noopener');
    assert.ok(await fits(p));
    const phone = await open(browser, 320, errors);
    assert.ok(await fits(phone));
    assert.equal(await phone.locator('#panel .ld [data-f="pr:x/shop#7"]').count(), 0, 'yesterday’s landing is outside today’s list');
    await phone.tap(selector(7));
    assert.ok(await phone.locator('.after h2 + p').filter({hasText: help}).isVisible());
    assert.match(await phone.innerText('.after'), /Deployment to Preview <img>.*failed.*\nReverted/s);
    assert.equal(await phone.locator('.after img').count(), 0);
    assert.equal(await phone.locator('.after a[href*="/commit/"]').getAttribute('href'), 'https://github.com/x/shop/commit/' + undo);
    assert.ok(await fits(phone));
    await phone.tap('#panel [data-go=home]'); await phone.tap(selector(5));
    assert.ok(await fits(phone));
    assert.match(await phone.innerText('#panel'), /Landed/);
    console.log('pass Failed jobs outlast their gates. Safe links, overnight reverts, explicit deployments and long text fit at 1440 and 320 px.');
    const green = run(11, newer, job(40, 4)); finish(green, 'success', 3); runs.push(green);
    await until(s => find(s)?.after?.[0].branch?.sha === newer);
    await phone.getByText('Later passed on release/3', {exact: false}).waitFor();
    assert.equal(find(await state()).after[0].state, 'failed');
    original.jobs.push(job(31, 2, 2)); Object.assign(original, {status: 'in_progress', conclusion: null, updated_at: ago(2)});
    await phone.getByText('Rerun pending').waitFor();
    assert.equal(await p.locator(selector(5)).count(), 1);
    finish(original, 'success', 1);
    const recovered = await until(s => find(s)?.after?.[0].state === 'recovered');
    await phone.getByText('Rerun passed').waitFor();
    await p.locator(selector(5)).waitFor({state: 'detached'});
    assert.deepEqual(find(recovered).ph, landed);
    assert.equal(await phone.locator('.after a[href$="/job/30"],.after a[href$="/job/31"]').count(), 2);
    assert.ok(await fits(phone));
    assert.equal(await p.locator(selector(7)).count(), 1);
    await p.click('#panel .ld [data-f="pr:x/shop#8"]');
    assert.match(await p.innerText('.after'), /Unknown/);
    assert.equal(find(recovered, 8).after[0].state, 'unknown');
    console.log('pass Scheduled jobs are ignored, and a restored merge keeps both links without a home warning.');
    assert.deepEqual(errors, []);
    console.log('pass A later passing commit leaves the failure intact. A passing rerun clears the warning and retains both links.');
    await browser.close(); browser = null;
    assert.equal(server.log, '');
    await stop(server); server = null;
    const db = new DatabaseSync(D + '/data/tower.db', {readOnly: true});
    const row = db.prepare('select how, ended, json from flight where id=?').get(find(recovered).id);
    assert.deepEqual([row.how, row.ended], ['land', landed.at(-1)[0]]);
    assert.deepEqual(JSON.parse(row.json).after, find(recovered).after);
    assert.doesNotMatch(JSON.stringify(db.prepare('select json from pull').all()), /PRIVATE/);
    db.close();
    server = await start(true);
    const saved = await state();
    for (const n of [5, 6, 7, 8, 9]) assert.deepEqual(find(saved, n).after, find(recovered, n).after);
    assert.ok(calls.every(([method, path, filter]) => method === 'GET' && (!path.endsWith('/jobs') || filter === 'all')));
    const queries = fs.readFileSync(D + '/queries', 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.ok(queries.every(q => q.slice(0, 3).join(' ') === 'api graphql -f' && q[3].startsWith('query=query{') && !q[3].includes('mutation')));
    assert.ok(queries.some(q => /headRefOid baseRefName/.test(q[3])));
    assert.equal(queries.filter(q => q[3].includes('deployments(')).length, 1);
    console.log('pass Read-only synthetic requests, saved landing time and results survive an offline restart.');
    const agentRun = {n: 1, asked: ago(20), started: ago(20), status: 'running'};
    const report = (...extra) => ask(port, '127.0.0.2', 'POST', '/report', rep([J(12, {repo, prs: [repo + '#5'], runs: [agentRun]}), ...extra]));
    const agent = s => s.flights.find(f => f.id === 't12@1');
    assert.equal((await report())[0], 200);
    const active = agent(await until(s => agent(s)?.observedMerges?.[0].state === 'recovered'));
    assert.equal(active.after, undefined);
    assert.equal(active.ph.at(-1)[1], 'air');
    await stop(server); server = null;
    // PR 7 is still cached at hour 27. Its failed deployment must survive a
    // calendar-only snapshot at hour 51, after the pull has aged out.
    server = await start(true, 27);
    const pair = J(13, {repo, prs: [repo + '#7'], runs: [{n: 1, asked: ago(910), started: ago(910), status: 'completed', done: ago(-26.5 * 60)}]});
    const pairFlight = s => s.flights.find(f => f.id === 't13@1');
    assert.equal((await report(pair))[0], 200);
    const firstMerge = pairFlight(await until(s => pairFlight(s)?.after)).after[0];
    assert.equal(firstMerge.deployments[0].state, 'failed');
    await stop(server); server = null;
    const cache = new DatabaseSync(D + '/data/tower.db');
    const second = {key: repo + '#42', repo, number: 42, base, sha: 'c'.repeat(40), branch: 'later', title: 'Second merge',
      created: ago(-25 * 60), merged: ago(-50 * 60), url: 'https://github.com/x/shop/pull/42'};
    cache.prepare('insert into pull values(?,?,?)').run(second.key, JSON.stringify(second), Date.parse(second.merged));
    cache.close();
    server = await start(true, 51); // Both the job and PR are gone when this agent finally finishes.
    assert.deepEqual(agent(await state()).observedMerges, active.observedMerges);
    const calendar = pairFlight(await state());
    assert.equal(calendar.ph.at(-1)[0], Date.parse(pair.runs[0].done));
    assert.equal(calendar.after, undefined);
    pair.prs.push(second.key);
    assert.equal((await report(pair))[0], 200);
    const returned = pairFlight(await until(s => pairFlight(s)?.ph.at(-1)[0] === Date.parse(second.merged)));
    assert.deepEqual(returned.after.map(a => a.pr).sort((a, b) => a - b), [7, 42]);
    assert.deepEqual(returned.after.find(a => a.pr === 7).deployments, firstMerge.deployments);
    const history = new DatabaseSync(D + '/data/tower.db', {readOnly: true});
    try {
      assert.deepEqual(JSON.parse(history.prepare('select json from flight where id=?').get(returned.id).json).after, returned.after);
    } finally { history.close(); }
    browser = await chromium.launch({executablePath: exe});
    const view = await open(browser, 1440, errors);
    await view.click('.after button[data-f="t13@1"]');
    assert.match(await view.innerText('#panel .after'), /#7 .*Deployment to Preview .*failed/s);
    assert.match(await view.innerText('#panel .after'), /#42 /);
    if (process.env.SHOTS) await view.screenshot({path: path.join(process.env.SHOTS, 'zone-reentry.png'), fullPage: true});
    assert.deepEqual(errors, []);
    await browser.close(); browser = null;
    console.log('pass Linking a second PR after 24.5 hours restores both merges and the failed deployment on screen and in storage.');
    Object.assign(agentRun, {status: 'cancelled', done: ago(-50 * 60)});
    assert.equal((await report())[0], 200);
    const paused = agent(await until(s => agent(s)?.ph.at(-1)[1] === 'stop'));
    assert.doesNotMatch(JSON.stringify(paused), /observedMerges|after|actions\/runs/);
    await stop(server); server = null;
    server = await start(true, 51);
    assert.deepEqual(agent(await state()), paused);
    agentRun.status = 'completed';
    assert.equal((await report())[0], 200);
    const late = agent(await until(s => agent(s)?.ph.at(-1)[1] === 'land'));
    assert.equal(late.observedMerges, undefined);
    assert.deepEqual(late.after, active.observedMerges);
    assert.equal(late.ph.at(-1)[0], Date.parse(agentRun.done));
    console.log('pass A 51-hour flight keeps both attempts through an offline restart and a private stop, then lands on the agent’s clock.');
  } finally {
    if (browser) await browser.close();
    if (server) { if (server.log) console.error(server.log); if (server.exitCode === null) await stop(server); }
    api.close(); fs.rmSync(D, {recursive: true, force: true});
  }
};
launch().catch(e => { console.error(e); process.exitCode = 1; });
