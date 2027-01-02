// A private tower, a local stand-in for GitHub, and synthetic public status reports. No live services.
const {fs, chromium, exe, ok, wait, D, ago, ask, start, stop, J, rep} = require('./kit.cjs');
const http = require('node:http');
const P = 26130, API = 26131, repo = 'acme/site', runner = 'box-1-abcdef';
const job = (id, m, more) => ({id, name: 'Tests <img src=x>', status: 'completed', conclusion: 'failure', runner_name: runner, runner_group_name: 'Main', labels: ['linux'],
  created_at: ago(m + 2), started_at: ago(m + 1), completed_at: ago(m), html_url: 'https://github.com/untrusted', ...more});
const queued = (id, m) => job(id, m, {name: 'Build', runner_name: null, status: 'queued', conclusion: null, created_at: ago(m), started_at: null, completed_at: null});
const run = (id, branch, jobs) => ({id, name: 'CI', head_sha: String(id).repeat(20), head_branch: branch, event: 'push', status: jobs[0].status, conclusion: jobs[0].conclusion,
  created_at: ago(15), updated_at: ago(1), pull_requests: [], jobs});
const runs = [run(11, 'work', [job(1101, 10)]), run(12, 'main', [job(1201, 7), job(1202, 4)]),
  run(21, 'next', [queued(2101, 9)]), run(22, 'backup', [queued(2201, 4)])];
const machines = [{name: runner, status: 'online', busy: true, labels: [{name: 'linux'}]}];
const api = http.createServer((q, s) => {
  const path = q.url.split('?')[0], send = x => s.end(JSON.stringify(x));
  if (q.method !== 'GET') throw Error('Unexpected method');
  if (path === '/orgs/x/repos') return send([{full_name: repo, pushed_at: ago(1)}]);
  if (path === '/orgs/x/actions/runner-groups') return send({runner_groups: [{id: 7, name: 'Main'}]});
  if (path.endsWith('/runners')) return send({runners: machines});
  if (path.endsWith('/runs')) return send({workflow_runs: runs.map(({jobs, ...x}) => x)});
  const id = +path.match(/runs\/(\d+)\/jobs$/)?.[1];
  if (id) return send({jobs: runs.find(r => r.id === id).jobs});
  const detail = runs.find(r => path.endsWith('/runs/' + r.id));
  if (detail) return send(detail);
  s.writeHead(404); send({});
});
const jobOn = (i, branch) => J(i, {repo, work: [{repo, branch, base: ago(20), files: []}]});
const state = async () => JSON.parse((await ask(P, '127.0.0.9', 'GET', '/state'))[1]);
const until = async f => {
  for (let i = 0; i < 80; i++) { if (await f()) return true; await wait(100); }
  return false;
};
const errors = [], shot = (p, name) => p.screenshot({path: (process.env.SHOTS || D) + '/weather-' + name + '.png', fullPage: true});
const flightHelp = 'Repeated check failures or long queues.';
const fit = p => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.wx,.wx li,.wx-hint,.hint,#n-terminal')].filter(el => el.offsetWidth)
  .every(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1));
const redraw = p => p.evaluate(async () => {
  const radar = document.querySelector('#radar'), base = document.querySelector('#base'), ctx = base.getContext('2d');
  const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await frames();
  const width = radar.clientWidth;
  radar.style.display = 'none'; await frames();
  const hidden = radar.clientWidth === 0;
  // Make a fresh paint observable even when the restored radar has exactly its original dimensions.
  ctx.clearRect(0, 0, base.width, base.height);
  radar.style.removeProperty('display'); await frames();
  const radius = parseFloat(document.querySelector('#beam').style.width) / 2, planes = tower.planes();
  return hidden && radar.clientWidth === width && radius > 0 && radius <= width / 2 &&
    ctx.getImageData(base.width / 2, base.height / 2, 1, 1).data[3] > 0 &&
    planes.length > 0 && planes.every(o => [o.x, o.y, o.r].every(Number.isFinite));
});
let server, browser;
async function open(width) {
  const page = await browser.newPage({viewport: {width, height: width < 700 ? 780 : 960}, hasTouch: width < 700, reducedMotion: 'reduce'});
  page.setDefaultTimeout(7000);
  await page.route('**/*', r => r.request().url().startsWith('http://127.0.0.1:' + P + '/') ? r.continue() : r.fulfill({status: 200, body: ''}));
  page.on('pageerror', e => errors.push([page.url(), e.stack || e.message].join(' ')));
  await page.goto('http://127.0.0.1:' + P + '/#terminal');
  await page.locator('#c-weather').waitFor();
  return page;
}

async function restart() {
  const example = (id, name, branch, m, jobs, event = 'push') => ({...run(id, branch, jobs), name, created_at: ago(m), event});
  const pass = {conclusion: 'success'}, retry = example(33, 'Retry', 'main', 1700,
    [job(3301, 1690, {run_attempt: 1}), job(3302, 4, {...pass, run_attempt: 2})], 'issue_comment');
  runs.push(example(31, 'Matrix', 'main', 18, [job(3101, 12, {run_attempt: 1}), job(3102, 3, {...pass, run_attempt: 1})], 'schedule'),
    example(32, 'Matrix', 'main', 22, [job(3201, 15)]), retry, example(34, 'Retry', 'main', 18, [job(3401, 12)]),
    example(35, 'Retry', 'other', 14, [job(3501, 9)]), example(36, 'Newer', 'main', 18, [job(3601, 12)]),
    example(37, 'Newer', 'other', 14, [job(3701, 9)]), example(38, 'Newer', 'main', 10, [job(3801, 6, pass)]));
  const checks = async () => Object.fromEntries((await state()).crew.weather.map(x => [x.flow, x]));
  ok('a matrix sibling and a retry of a day-old run leave warnings up, a newer run clears its branch', await until(async () => {
    const {Matrix, Retry, Newer} = await checks();
    return Matrix?.active && Retry?.active && Newer?.remaining === 1;
  }));
  await stop(server); server = null;
  const {DatabaseSync} = require('node:sqlite'), db = new DatabaseSync(D + '/weather/tower.db');
  try {
    const meta = db.prepare('select * from job_meta where id=?'), row = meta.get(3302);
    ok('completed jobs retain the original event, workflow creation time and individual attempt',
      row.event === 'issue_comment' && row.runCreated === Date.parse(retry.created_at) && row.attempt === 2 && meta.get(3101).event === 'schedule');
    db.exec('delete from job where id=3301');
    // An older tower can still write a job. Only the workflow creation time could order it against run 38.
    db.prepare('insert into job values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(3901, repo, 39, job(3901, 15).name, 'Newer', 'main', null,
      '39'.repeat(20), '[]', 'Main', runner, Date.parse(ago(17)), Date.parse(ago(16)), Date.parse(ago(15)), 'completed', 'failure', 0, null);
  } finally { db.close(); }
  runs.length = 0;
  server = await start(P, 'weather');
  const {Matrix, Retry, Newer} = await checks();
  ok('after restart without GitHub history the matrix and pruned run still warn', Matrix.active && Retry.active);
  ok('the newer run still clears its branch and the legacy row stays uncertain',
    Newer.n === 3 && Newer.remaining === 2 && Newer.runs.find(r => r.run === 36).pass?.run === 38 && !Newer.runs.find(r => r.run === 39).pass);
  ok('restart had no tower errors', !server.log, server.log);
  await stop(server); server = null;

  const empty = {...run(40, 'main', [queued(4001, 1)]), jobs: [], event: 'workflow_dispatch'};
  runs.push(empty);
  const {reader} = await import('../runners.js');
  const ground = reader({org: 'x', keyFile: D + '/runners.key', base: process.env.MEISTERMOTO_API, runs: {done() {}}, jobs() {}, crew() {}, wake() {}});
  await ground.round();
  const [bare] = ground.bare();
  ok('a run waiting for its first job carries event and runCreated', bare?.event === empty.event && bare.runCreated === Date.parse(empty.created_at));
}

async function main() {
  await new Promise((resolve, reject) => api.on('error', reject).listen(API, '127.0.0.1', resolve));
  process.env.MEISTERMOTO_API = 'http://127.0.0.1:' + API;
  fs.writeFileSync(D + '/runners.key', 'test-only');
  server = await start(P, 'weather');
  await ask(P, '127.0.0.2', 'POST', '/report', rep([jobOn(1, 'work'), jobOn(2, 'next'), jobOn(3, 'unrelated')]));
  ok('the tower finds the check and the line including runs without a PR', await until(async () => (await state()).crew?.weather?.length === 2));
  const data = await state(), {weather, providers} = data.crew, check = weather.find(x => x.kind === 'failure'), queue = weather.find(x => x.kind === 'queue');
  ok('the two issues point to the right flights, and public feeds are off', check.flights.join() === 't1@1' && queue.flights.join() === 't2@1' && !providers.length);
  browser = await chromium.launch({executablePath: exe});
  const p = await open(1440), summary = await p.textContent('#c-weather');
  ok('Terminal explains Weather before the reports', await p.locator('#c-weather h2 + p').filter({hasText: 'Tracks repeated check failures, long queues and service issues.'}).isVisible());
  ok('weather names the check, rerun and shared queue', summary.includes('failed on 2 commits') && summary.includes('3 failed attempts, including 1 rerun') && summary.includes('2 jobs waiting for concourse A') && summary.includes('9 min'), summary);
  ok('a shared queue counts once', await p.textContent('#n-care') === '2' && (await p.textContent('#c-side')).split('2 jobs waiting for concourse A').length === 2);
  ok('untrusted job names are plain text', summary.includes('<img src=x>') && !await p.locator('#c-weather img').count());
  const failed = '[data-weather="' + check.id + '"]', waiting = '[data-weather="' + queue.id + '"]';
  await p.click(failed + ' summary'); await p.click(waiting + ' summary');
  const links = await p.locator(failed + ' a').evaluateAll(l => l.map(a => a.href));
  ok('the evidence links to the two jobs on GitHub', links.join() === 'https://github.com/acme/site/actions/runs/12/job/1202,https://github.com/acme/site/actions/runs/11/job/1101', links);
  ok('the line covers separate runs and names the busy gate', await p.locator(waiting + ' li').count() === 2 && /Busy now · Gate A1/.test(await p.textContent(waiting)));
  ok('desktop fits when both incidents are open', await fit(p)); await shot(p, 'desktop');
  await p.locator(failed + ' [data-wgate]').first().click();
  ok('the gate link goes to the right stand', await p.evaluate(() => document.activeElement.dataset.stand === 'box-1'));
  await p.click(failed + ' [data-f]'); await p.waitForSelector('#panel .wx-hint');
  ok('the flight explains Weather above the link', await p.locator('.wx-hint h2 + p').filter({hasText: flightHelp}).isVisible());
  ok('desktop radar repaints when restored from zero width', await redraw(p));
  ok('only this flight’s warning is shown, even after its job left the gate', /failed on 2 commits/.test(await p.textContent('.wx-hint')) && !/waiting/.test(await p.textContent('.wx-hint')) && !await p.locator('.wx-hint img').count());
  const show = (page, reports, providers = []) => page.evaluate(crew => tower.take({now: Date.now(), crew}), {...data.crew, weather: reports, providers});
  await show(p, [{...check, flights: ['t3@1']}, queue]);
  ok('an open flight loses the hint even when the badge count stays the same', !await p.locator('.wx-hint').count() && await p.textContent('#n-care') === '2');
  await show(p, [{...check, title: 'Tests failed on 3 commits'}, queue]);
  ok('the selected flight gets fresh warning text on a crew-only update', /failed on 3 commits/.test(await p.textContent('.wx-hint')));
  await show(p, weather);
  await p.click('.wx-hint a');
  ok('the warning opens the right evidence in Terminal', await p.isVisible(failed + ' details[open]') && await p.evaluate(() => document.activeElement.dataset.weather) === check.id);
  await p.evaluate(() => tower.choose({k: 'flight', id: 't3@1'}));
  ok('an unrelated flight has no warning', !await p.locator('#panel .wx-hint').count());
  const phone = await open(390);
  await phone.tap(waiting + ' [data-f]');
  ok('the queue link also works on a phone', /jobs waiting/.test(await phone.textContent('.wx-hint')) && await fit(phone));
  ok('phone radar repaints when restored from zero width', await redraw(phone));
  await shot(phone, 'flight'); await phone.tap('.wx-hint a'); await phone.tap(failed + ' summary');
  const {statusFeeds} = await import('../weather.js'), now = Date.now(), feeds = statusFeeds(['github'], {get: () => Response.json({incidents: [{
    id: 'report', status: 'investigating', name: 'Actions <img src=x> ' + 'z'.repeat(150), created_at: ago(12), updated_at: ago(3), shortlink: 'javascript:alert(1)'}]})});
  feeds(now); await new Promise(resolve => setImmediate(resolve)); const f = feeds(now);
  await show(phone, [...weather, ...f.incidents], f.providers);
  const source = phone.locator('[data-weather="provider:github:report"]');
  ok('provider reports are distinct, escaped and link only to the source', /GitHub · investigating/.test(await source.textContent()) && !await source.locator('img').count() && await source.locator('a').getAttribute('href') === 'https://www.githubstatus.com/incidents/report');
  ok('expanded evidence survives a live update', await phone.locator('#c-weather details[open]').count() === 2);
  for (const width of [390, 320]) {
    await phone.setViewportSize({width, height: 780}); ok('everything fits at ' + width, await fit(phone)); await shot(phone, width);
  }
  const aggregate = statusFeeds(['openai'], {get: () => Response.json({page: {updated_at: ago(120), url: 'https://other.test/'},
    status: {indicator: 'minor', description: 'Degraded performance <img src=x>'}, components: [{id: 'api', name: 'API', status: 'degraded_performance'}]})});
  aggregate(now); await new Promise(resolve => setImmediate(resolve)); const report = aggregate(now);
  await show(phone, [...weather, ...report.incidents], report.providers);
  const summaryReport = phone.locator('[data-weather="provider:openai:summary"]');
  ok('the aggregate links to OpenAI and labels the page update separately from the check time',
    /Status page updated/.test(await summaryReport.textContent()) && /OpenAI checked/.test(await phone.textContent('.wx-feeds')) &&
    !await summaryReport.locator('img').count() && await summaryReport.locator('a').getAttribute('href') === 'https://status.openai.com/');
  await show(phone, [{...check, n: 7, moreFlights: true, moreReports: true}, {...queue, busy: 6}]);
  const partial = await phone.textContent('#c-weather');
  ok('partial lists label omitted reports, flights, gates and runs', /Only some reports/.test(partial) && /More flights/.test(partial) && /1 of 6/.test(partial) && /2 of 7/.test(partial));
  const extra = ['first', 'second', 'third'].map(id => ({...f.incidents[0], id, title: 'Incident ' + id}));
  await show(phone, [...extra, ...weather]);
  ok('a busy day leaves the extra reports folded', await phone.isHidden(failed) && await phone.isVisible('.wx-more summary'));
  await phone.evaluate(() => tower.choose({k: 'flight', id: 't1@1'}));
  ok('the flight explanation fits at 320', await phone.locator('.wx-hint h2 + p').filter({hasText: flightHelp}).isVisible() && await fit(phone));
  await phone.tap('.wx-hint a');
  ok('a flight can open a folded report', await phone.isVisible(failed + ' details[open]'));
  await show(phone, [], f.providers);
  ok('Weather explains what it tracks even with no current reports',
    await phone.isVisible('#c-weather .hint') && /Tracks repeated check failures/.test(await phone.innerText('#c-weather')) &&
    !await phone.locator('[data-weather]').count() && await fit(phone));
  await phone.close();
  await p.click('#n-terminal'); await p.click(failed + ' [data-f]'); await p.waitForSelector('#panel .wx-hint');
  const pass = r => { r.status = 'completed'; r.conclusion = 'success'; r.updated_at = ago(0); };
  runs[0].jobs.push(job(1102, 0, {conclusion: 'success'})); pass(runs[0]);
  ok('a passing rerun removes the flight hint live', await until(async () => !await p.locator('#panel .wx-hint').count()));
  await p.click('#n-terminal');
  await p.waitForSelector(failed);
  const recovery = await p.textContent(failed), badge = await p.textContent('#n-care');
  ok('recovery keeps the evidence, and only the line counts', /One without a later pass/.test(recovery) && /Rerun passed/.test(recovery) && badge === '1', [recovery, badge]);
  runs[1].jobs.push(job(1203, 0, {conclusion: 'success'})); pass(runs[1]);
  for (const r of runs.slice(2)) { r.jobs = [job(r.jobs[0].id, 0, {name: 'Build', conclusion: 'success'})]; pass(r); }
  ok('the queue clears and a recovered check has no badge', await until(async () => await p.isHidden('#n-care') && /Passing again/.test(await p.textContent(failed)) && !await p.locator(waiting).count()));
  ok('no page or tower errors', !errors.length && !server.log, errors.join() + server.log);
  await browser.close(); browser = null;
  await restart();
}
main().catch(e => { console.error('FAIL', e); process.exitCode = 1; }).finally(async () => {
  await browser?.close(); if (server) await stop(server); api.close(); fs.rmSync(D, {recursive: true, force: true});
});
