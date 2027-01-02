// A private tower and made-up crew. No requests to GitHub or the font provider.
const {fs, chromium, exe, ok, wait, D, ago, ask, start, stop, J, done, rep} = require('./kit.cjs');
const {DatabaseSync} = require('node:sqlite');
const port = 26160, url = 'http://127.0.0.1:' + port;
const state = async () => JSON.parse((await ask(port, '127.0.0.9', 'GET', '/state'))[1]);
const secret = 'private-token-DO-NOT-KEEP';
const activity = {activity: 'test', outcome: 'failed', repeat: 4, at: Date.parse(ago(4)), command: secret};
const members = [
  {id: 1, parent: 0, role: 'review', status: 'waiting', activity: 'read', outcome: 'ok', at: Date.parse(ago(3)), waiting: 2},
  {id: 2, parent: 1, role: 'test', status: 'working', ...activity},
  {id: 3, parent: 0, status: secret, role: secret, activity: secret, prompt: secret},
  {id: 4, parent: 0, status: 'done', activity: 'edit', outcome: 'ok', at: Date.parse(ago(1))}
];
const send = async (cleared = false, mode = 'parallel') => {
  const current = J(1, {helpers: 3, crew: cleared ? {members: members.map(m => ({...m, waiting: null, outcome: 'ok'}))} :
    {members, waiting: 1, transcript: secret, ...activity}});
  current.runs = [done(1, 12).runs[0], {...current.runs[0], n: 2}];
  const parent = J(4, {crew: {members: [], children: [secret], parent: secret, flight: secret}});
  const child = J(5, {parent: parent.id, subagent: true, title: 'Run the tests', crew: {members: [], ...activity, awaited: mode === 'wait'}});
  const sibling = J(6, {parent: parent.id, subagent: true, title: 'Review <tools> & changes ' + 'x'.repeat(60)});
  sibling.runs[0].status = 'waiting';
  const jobs = [current, J(2, {helpers: 6}), J(3, {crew: {members: [], ...activity}}), parent];
  if (mode === 'done') jobs.push({...done(5, 1), parent: parent.id, subagent: true});
  else jobs.push(sibling, child);
  jobs.push(J(7, {parent: child.id, subagent: true, title: 'Check the fixtures', crew: {members: [], activity: 'read', outcome: 'ok'}}),
    J(8, {parent: parent.id, subagent: secret, crew: {members: [], awaited: true}}), J(9, {parent: parent.id}));
  const r = await ask(port, '127.0.0.2', 'POST', '/report', rep(jobs));
  if (r[0] !== 200) throw new Error(r[1]);
  await wait(500);
};

(async () => {
  let server = await start(port, 'crew');
  let browser;
  try {
    await send();
    const s = await state(), f = id => s.flights.find(x => x.id === id);
    ok('only the current turn gets crew details', f('t1@2').crew.members.length === 4 && !f('t1@1').crew);
    ok('the original flight and machine counts survive', f('t1@2').help === 3 && s.machines.find(m => m.id === 'studio').help === 9);
    const db = new DatabaseSync(D + '/crew/tower.db', {readOnly: true});
    const saved = db.prepare('select report as body from machine union all select json from flight').all();
    const jobs = JSON.parse(db.prepare('select report from machine').get().report).jobs;
    db.close();
    ok('no extra text in state or either table', saved.length === 11 && !JSON.stringify([saved, s]).includes(secret));
    ok('only a boolean subagent flag authorizes crew links and other parentage survives',
      jobs.find(j => j.id === 't5').subagent === true && ['t8', 't9'].every(id => {
        const j = jobs.find(j => j.id === id);
        return j.subagent === false && j.parent === 't4' && !f(id + '@1').crew?.parent;
      }));
    ok('delegated children fly separately without extra helpers or implied waits', !f('t4@1').help && !f('t4@1').crew.flight &&
      f('t4@1').crew.children.join() === 't6@1,t5@1' && f('t5@1').crew.parent === 't4@1' && f('t5@1').crew.children.join() === 't7@1');
    browser = await chromium.launch({executablePath: exe, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
    const errors = [];
    for (const [width, height] of [[1440, 900], [390, 844], [320, 640]]) {
      const mobile = width < 500, p = await browser.newPage({viewport: {width, height}, hasTouch: mobile, reducedMotion: 'reduce'});
      p.setDefaultTimeout(5000);
      p.on('pageerror', e => errors.push(e.message));
      await p.route('**/*', route => route.request().url().startsWith(url + '/') ? route.continue() : route.abort());
      await p.goto(url + '/#board');
      const row = p.locator('#rows tr[data-f="t1@2"] button');
      if (mobile) await row.tap(); else await row.click();
      const tree = p.locator('#panel .flight-crew'), panel = p.locator('#panel');
      await tree.waitFor();
      const text = await panel.innerText();
      ok(width + ' shows nested helpers and both explicit waits', await tree.locator('ul ul li').count() === 1 &&
        await tree.locator('li.needed').count() === 2 && /The flight is waiting/.test(text) && /Reviewer 1 is waiting/.test(text));
      ok(width + ' shows statuses, times, failures and unknowns', /3\shelpers working/.test(text) && /Status unknown/.test(text) &&
        /Activity unknown/.test(text) && /Done/.test(text) && /Same test run failed 4 times/.test(text) && await tree.locator('time').count() === 3);
      ok(width + ' fits inside the panel', await tree.evaluate(t => document.documentElement.scrollWidth <= innerWidth &&
        [t, ...t.querySelectorAll('*')].every(x => x.getBoundingClientRect().right <= innerWidth + 1 && x.scrollWidth <= x.clientWidth + 1)));
      if (process.env.SHOTS) await panel.screenshot({path: process.env.SHOTS + '/flight-crew-' + width + '.png'});
      await send(true);
      await tree.locator('.needed').first().waitFor({state: 'detached'});
      ok(width + ' updates without changing the count', !/failed 4 times|waiting on this helper/.test(await panel.innerText()) && await tree.locator('li').count() === 4);
      await p.evaluate(() => tower.choose({k: 'flight', id: 't2@1'}));
      ok(width + ' shows count-only reporters', /6\shelpers working/.test(await panel.innerText()) && /details unavailable/.test(await tree.innerText()));
      await p.evaluate(() => tower.choose({k: 'flight', id: 't3@1'}));
      ok(width + ' also shows retries on a solo flight', /Same test run failed 4 times/.test(await panel.innerText()) && !await tree.count());
      await p.evaluate(() => tower.choose({k: 'flight', id: 't4@1'}));
      const attached = panel.locator('.crew-flights'), buttons = attached.locator('button');
      const open = locator => mobile ? locator.tap() : locator.click();
      const sign = async id => (await panel.locator('.sign').innerText()).includes(f(id).cs);
      const parallel = await panel.innerText();
      ok(width + ' shows two attached flights without guessing a wait', await buttons.count() === 2 && /2 active flights/.test(parallel) &&
        !/Waiting on|helper/i.test(parallel) && parallel.includes(f('t6@1').cs) && parallel.includes(f('t5@1').cs));
      ok(width + ' shows child phase, title and last action or unknown', /Waiting/.test(await buttons.first().innerText()) &&
        /Review <tools> & changes/.test(parallel) && /Activity unknown/.test(parallel) &&
        /Building/.test(await buttons.last().innerText()) && /Same test run failed 4 times/.test(parallel) && await attached.locator('time').count() === 1);
      await send(true, 'wait');
      await attached.locator('em').waitFor();
      ok(width + ' highlights only the explicit wait without duplicating the child', await buttons.count() === 2 &&
        await attached.locator('em').count() === 1 && /Waiting on/.test(await buttons.first().innerText()) && await buttons.first().getAttribute('data-f') === 't5@1');
      ok(width + ' attached flights fit and have touch targets', await buttons.evaluateAll(list => document.documentElement.scrollWidth <= innerWidth &&
        list.every(b => b.offsetHeight >= 44 && b.getBoundingClientRect().right <= innerWidth + 1 && b.scrollWidth <= b.clientWidth + 1)));
      if (process.env.SHOTS) await panel.screenshot({path: process.env.SHOTS + '/attached-' + width + '.png'});
      await open(buttons.first());
      ok(width + ' opens a child with its own attached flight', await sign('t5@1') && await buttons.count() === 1 && /Read finished/.test(await attached.innerText()));
      await open(buttons.first());
      ok(width + ' opens the nested flight by callsign', await sign('t7@1') && !await attached.count());
      await open(panel.locator('.crew-link'));
      await open(panel.locator('.crew-link'));
      ok(width + ' follows the two parent callsigns back', await sign('t4@1'));
      await send(true);
      await attached.locator('em').waitFor({state: 'detached'});
      ok(width + ' a resolved wait leaves both active children', await buttons.count() === 2);
      await send(true, 'done');
      await attached.waitFor({state: 'detached'});
      await p.evaluate(() => tower.choose({k: 'flight', id: 't7@1'}));
      ok(width + ' finished and removed flights leave no stale links', await sign('t7@1') && !await panel.locator('.crew-link').count());
      await p.close();
      if (width !== 320) await send();
    }
    ok('no page or tower errors', !errors.length && !server.log, errors.join() + server.log);
    await send(true, 'wait');
    await stop(server);
    const quiet = new DatabaseSync(D + '/crew/tower.db');
    quiet.exec('update machine set heard=1');
    quiet.close();
    server = await start(port, 'crew');
    const old = await state();
    ok('a quiet machine keeps its planes without live parent or wait links', old.flights.some(f => f.stale) &&
      old.flights.every(f => !f.crew?.parent && !f.crew?.children && !f.crew?.flight));
  } finally {
    await browser?.close();
    if (server.exitCode === null) await stop(server);
    fs.rmSync(D, {recursive: true, force: true});
  }
})().catch(e => {console.error(e); process.exitCode = 1;});
