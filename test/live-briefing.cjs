// A private tower and mock Actions API. No real reports, permissions or external requests.
const assert = require('node:assert/strict'), http = require('node:http'), {DatabaseSync} = require('node:sqlite');
const {fs, chromium, exe, wait, D, ago, ask, start, stop, J, done, rep} = require('./kit.cjs');
const port = 26170, apiPort = 26171, url = 'http://127.0.0.1:' + port + '/', repo = 'acme/site';
const secret = 'PRIVATE-should-never-be-in-a-briefing', runs = [], errors = [];
const api = http.createServer((req, res) => {
  const path = req.url.split('?')[0], send = x => res.end(JSON.stringify(x));
  if (path === '/orgs/x/repos') return send([{full_name: repo, pushed_at: ago(1)}]);
  if (path === '/repos/' + repo + '/actions/runs') return send({workflow_runs: runs.map(({jobs, ...x}) => x)});
  const run = runs.find(x => path === '/repos/' + repo + '/actions/runs/' + x.id + '/jobs');
  if (run) return send({jobs: run.jobs});
  res.writeHead(404); send({});
});
function fail(id, branch, sha, name) {
  const job = {id: id * 100, name, status: 'completed', conclusion: 'failure', runner_name: 'gh', run_attempt: 1,
    labels: ['ubuntu-latest'], created_at: ago(5), started_at: ago(4), completed_at: ago(3), steps: [{name: secret}]};
  runs.push({id, name: 'CI', head_sha: sha, head_branch: branch, event: 'push', created_at: ago(6), updated_at: ago(3),
    status: 'completed', conclusion: 'failure', pull_requests: [], jobs: [job]});
}
const state = async () => JSON.parse((await ask(port, '127.0.0.9', 'GET', '/state'))[1]);
const until = async check => {
  for (let i = 0; i < 100; i++) { const s = await state(); if (check(s)) return s; await wait(100); }
  throw Error('Timed out waiting for ' + check);
};
const post = async jobs => {
  assert.equal((await ask(port, '127.0.0.2', 'POST', '/report', rep(jobs)))[0], 200);
  await wait(400);
};
const questions = [1, 2, 3, 4, 5].map(i => J(i, {title: secret,
  runs: [{n: 1, status: 'running', asked: ago(12 - i), started: ago(12 - i)}], ask: {id: secret + i, kind: 'user_input',
  since: ago(5 - i / 2), text: 'Question number ' + i + ' ' + secret, qs: [{text: secret}]}}));
const workers = [21, 22, 23].map(i => J(i, {repo, work: [{repo, branch: 'work-' + i, base: ago(20), files: []}]}));
const retries = failed => [10, 11, 12, 13].map(i => J(i, {crew: {activity: 'test', outcome: failed ? 'failed' : 'ok',
  repeat: 3, at: Date.parse(ago(1)), command: secret, members: []}}));
const lost = {...done(14, 10), work: [{repo, dir: 'd', base: ago(18), branch: 'bag', files: [],
  luggage: {dirty: ['src/receipt.js'], first: Date.parse(ago(8)), checked: Date.now()}}]};
const brief = '#briefing', summary = brief + '>summary', counts = brief + ' .brief-count', seen = brief + ' [data-seen]';
const storage = p => p.evaluate(() => JSON.stringify(localStorage));
const text = p => p.locator(counts).innerText();
const open = async (context, width) => {
  const p = await context.newPage();
  p.on('pageerror', e => errors.push(e.stack || e.message)); p.setDefaultTimeout(6500);
  await p.setViewportSize({width, height: width < 600 ? 780 : 920});
  await p.route('**/*', r => r.request().url().startsWith(url) ? r.continue() : r.fulfill({body: '', contentType: 'text/css'}));
  await p.addInitScript(() => {
    window.notices = []; window.requests = 0; window.away = false;
    Object.defineProperty(document, 'hidden', {get: () => window.away});
    window.Notification = class {
      static permission = 'default';
      static async requestPermission() {
        window.requests++;
        if (window.onRequest) await window.onRequest();
        return this.permission = 'granted';
      }
      constructor(...args) { window.notices.push(args); }
    };
  });
  await p.goto(url); await p.locator(summary).waitFor();
  return p;
};
const fit = p => p.evaluate(() => {
  const box = document.querySelector('#briefing');
  return document.documentElement.scrollWidth <= innerWidth && !/auto|scroll/.test(getComputedStyle(box).overflowY) &&
    [...box.querySelectorAll('a,button,summary')].filter(e => e.offsetWidth).every(e => {
      const b = e.getBoundingClientRect();
      return b.left >= 0 && b.right <= innerWidth + 1 && b.height >= 44 && e.scrollWidth <= e.clientWidth + 1;
    });
});
async function main() {
  let server, browser;
  try {
    await new Promise((resolve, reject) => api.on('error', reject).listen(apiPort, '127.0.0.1', resolve));
    process.env.MEISTERMOTO_API = 'http://127.0.0.1:' + apiPort;
    server = await start(port, 'briefing');
    browser = await chromium.launch({executablePath: exe, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
    const timezoneId = new Date().getUTCHours() < 2 ? 'Asia/Tokyo' : 'UTC';
    const phone = await browser.newContext({isMobile: true, hasTouch: true, reducedMotion: 'reduce', timezoneId});
    const desktop = await browser.newContext({reducedMotion: 'reduce', timezoneId});
    let p = await open(phone, 320);
    assert.match(await p.innerText(summary), /First visit/);
    assert.match(await text(p), /Partial coverage/);
    for (const ip of ['127.0.0.3', '127.0.0.4']) assert.equal((await ask(port, ip, 'POST', '/report', rep([])))[0], 200);
    await post([]);
    await p.waitForFunction(() => document.querySelector('.brief-count').textContent.includes('No open issues'));
    assert.match(await text(p), /No open issues or new changes/);
    const permission = {...questions[0], ask: {...questions[0].ask, kind: 'approval'}};
    await post([permission]);
    assert.match(await text(p), /1 permission prompt open/);
    await post([]);
    await p.tap(summary); await p.tap(seen);
    assert.match(await text(p), /Partial coverage/);
    assert.doesNotMatch(await p.innerText(brief), /No open issues|Caught up/);
    await post([{...permission, ask: null}]);
    assert.match(await text(p), /1 permission prompt closed/);
    assert.doesNotMatch(await text(p), /warning/);
    await p.tap(seen);
    assert.equal((await ask(port, '127.0.0.3', 'POST', '/report', {v: 1, ok: false}))[0], 200);
    await p.waitForFunction(() => document.querySelector('.brief-count').textContent.includes('Partial coverage'));
    await p.tap(seen);
    assert.doesNotMatch(await p.innerText(brief), /No open issues|Caught up/);
    assert.equal((await ask(port, '127.0.0.3', 'POST', '/report', rep([])))[0], 200);
    await p.tap(summary);
    console.log('pass incomplete reports after acknowledgement and separate counts for permission prompts');
    await post([...questions.slice(0, 4), ...workers, done(7, 2)]);
    const d = await open(desktop, 1440);
    assert.match(await text(d), /4 questions open/); assert.doesNotMatch(await text(d), /landed/);
    assert.match(await text(p), /1 landed/);
    await d.focus(summary); await d.keyboard.press('Enter');
    await d.waitForSelector(seen); assert.ok(await fit(d));
    await d.keyboard.press('Escape'); assert.equal(await d.isVisible(seen), false);
    assert.ok(await p.evaluate(() => document.querySelector('#briefing').getBoundingClientRect().bottom <= document.querySelector('#turn').getBoundingClientRect().top));
    await p.tap(summary); await p.waitForSelector(seen); assert.ok(await fit(p));
    await p.tap('[data-brief-flight="t4@1"]');
    assert.match(await p.innerText('#panel .ask'), /Question number 4/);
    assert.ok(await p.evaluate(() => document.activeElement.matches('#panel .ask') && document.activeElement.getBoundingClientRect().top < innerHeight));
    await p.keyboard.press('Escape');
    assert.ok(await p.evaluate(() => document.activeElement.matches('#briefing>summary')));
    await p.tap('[data-brief-flight="t4@1"]');
    await p.evaluate(() => tower.choose({k: 'flight', id: 't2@1'}));
    await p.keyboard.press('Escape');
    assert.ok(await p.evaluate(() => !document.activeElement.matches('#briefing>summary')));
    console.log('pass first visit, empty state, keyboard, 320px touch and the fourth question');
    await p.tap(seen);
    assert.doesNotMatch(await text(p), /landed/);
    await p.tap('#briefing [data-snooze]');
    assert.match(await text(p), /3 questions open · 1 snoozed/);
    assert.match(await text(d), /4 questions open/);
    await p.reload(); await p.locator(summary).waitFor();
    assert.match(await text(p), /1 snoozed/);
    const expired = await p.evaluate(() => {
      // Move only the page's clock. Neither update carries briefing fields.
      tower.take({now: Date.now() + 3700000});
      const count = document.querySelector('.brief-count').textContent;
      tower.take({now: Date.now()});
      return count;
    });
    assert.match(expired, /4 questions open/);
    assert.doesNotMatch(expired, /snoozed/);
    await p.tap(summary); await p.tap('[data-fold=snoozed] summary'); await p.tap('[data-fold=snoozed] [data-snooze]');
    assert.match(await text(p), /4 questions open/);
    assert.equal(await p.evaluate(() => window.requests), 0);
    await p.evaluate(() => {
      window.onRequest = () => {
        const key = 'ctc.briefing.v1', v = JSON.parse(localStorage.getItem(key));
        v.at -= 2345; window.markerTime = v.at;
        localStorage.setItem(key, JSON.stringify(v));
        dispatchEvent(new StorageEvent('storage', {key}));
      };
    });
    await p.tap('[data-fold=alerts] summary'); await p.tap('[data-alert]');
    assert.equal(await p.evaluate(() => window.requests), 1);
    assert.ok(await p.evaluate(() => {
      const v = JSON.parse(localStorage.getItem('ctc.briefing.v1'));
      return v.notify && v.at === window.markerTime;
    }));
    await p.evaluate(() => { window.away = true; });
    await post([...questions, ...workers]);
    await p.waitForFunction(() => window.notices.length);
    const extra = p.locator('[data-fold=more]'), fifth = extra.locator('[data-brief-flight="t5@1"]');
    const callsign = await p.evaluate(() => tower.F.find(f => f.id === 't5@1').cs);
    await extra.locator('summary').tap();
    assert.equal(await fifth.locator('small').innerText(), callsign + ' · New');
    assert.match(await fifth.innerText(), /^Question\s/);
    assert.ok(await fit(p));
    await fifth.tap();
    assert.match(await p.innerText('#panel .ask'), /Question number 5/);
    await p.keyboard.press('Escape');
    await extra.getByRole('button', {name: 'Snooze 1h · Question ' + callsign}).tap();
    assert.match(await text(p), /4 questions open · 1 snoozed/);
    const snoozed = p.locator('[data-fold=snoozed]');
    await snoozed.locator('summary').tap();
    assert.match(await snoozed.locator('[data-brief-flight="t5@1"]').innerText(), /Until /);
    await snoozed.getByRole('button', {name: 'Resume · Question ' + callsign}).tap();
    assert.match(await text(p), /5 questions open/);
    await extra.locator('summary').tap();
    assert.equal(await fifth.locator('small').innerText(), callsign + ' · New');
    console.log('pass the fifth question keeps its live label, card, snooze and resume on a phone');
    await post([...questions, ...workers]);
    assert.deepEqual(await p.evaluate(() => window.notices), [['CTC', {body: 'Something needs attention in the tower.', tag: 'ctc-attention'}]]);
    assert.ok(!(await storage(p)).includes(secret));
    assert.ok(!(await p.textContent(brief)).includes(secret));
    assert.equal(await d.evaluate(() => window.requests), 0);
    await p.tap(seen); await p.close();
    console.log('pass independent browser markers, local snooze and resume, explicit notification opt-in and generic output');

    for (const i of [21, 22, 23]) fail(i, 'work-' + i, String(i).repeat(20), secret);
    const active = [...questions.slice(0, 2), ...questions.slice(2).map(x => ({...x, ask: null})), ...workers];
    await post([...active, ...retries(true)]);
    await until(s => s.briefing.active.filter(x => x.kind === 'retry').length === 4 && s.crew.weather[0]?.flights.length === 3);
    await post([...active, ...retries(false), done(31, 0), done(32, 0, 'failed')]);
    const before = (await until(s => s.briefing.active.length === 3)).briefing;
    assert.equal(before.events.filter(x => x.kind === 'retry' && x.opened).length, 4);
    assert.ok(!JSON.stringify(before).includes(secret));
    await d.click(summary); await d.click(seen);
    assert.doesNotMatch(await text(d), /resolved/);
    await stop(server); server = null;
    await d.waitForFunction(() => document.querySelector('.brief-time').textContent === 'Reconnecting');
    assert.ok(await d.locator(seen).isDisabled());
    server = await start(port, 'briefing');
    const later = (await until(s => s.briefing.active.length === 3)).briefing;
    assert.equal(before.cursor, later.cursor);
    assert.deepEqual(before.events, later.events);
    p = await open(phone, 390);
    assert.match(await text(p), /2 questions open · 1 failure across 3 flights · 3 questions closed · 4 warnings resolved · 1 landed · 1 stopped/);
    await p.tap(summary); await p.waitForSelector(seen); assert.ok(await fit(p));
    assert.ok(await p.isHidden('[data-fold=resolved] ul'));
    await p.tap('[data-fold=resolved] summary');
    assert.equal(await p.locator('[data-fold=resolved] li').count(), 7);
    assert.equal(await p.evaluate(() => window.notices.length), 0);
    await p.tap('#briefing [data-wshow]');
    await p.waitForSelector('#c-weather .wx details[open]');
    assert.ok(await p.evaluate(() => document.activeElement.matches('[data-weather]')));
    await p.click('nav a:first-child');
    await p.waitForSelector(seen);
    assert.match(await text(p), /4 warnings resolved/);
    await d.waitForFunction(() => document.querySelector('.brief-time').textContent !== 'Reconnecting');
    assert.doesNotMatch(await text(d), /resolved/);
    await p.tap(seen);
    assert.match(await text(p), /2 questions open/); assert.doesNotMatch(await text(p), /resolved|landed|stopped/);
    console.log('pass offline openings and clearances, grouped failure and direct Weather link, restart, reconnect and acknowledgement');

    await post([...active, lost]);
    await p.setViewportSize({width: 320, height: 780});
    assert.match(await p.innerText('[data-brief-flight="t14@1"]'), /Lost luggage \(local changes or unused folders\)/);
    assert.ok(await fit(p));
    await p.tap('[data-brief-flight="t14@1"]');
    assert.match(await p.innerText('#panel dd.luggage'), /receipt.js/);
    await p.keyboard.press('Escape');
    await stop(server); server = null;
    const db = new DatabaseSync(D + '/briefing/tower.db');
    const sha = 'a'.repeat(40), key = repo + '#87';
    db.prepare('insert into pull values(?,?,?)').run(key, JSON.stringify({key, repo, number: 87, title: secret, author: 'x', url: 'https://github.com/acme/site/pull/87',
      created: ago(25), merged: ago(8), sha, branch: 'changed', base: 'main', checks: {state: 'pass'}}), Date.now());
    db.close();
    fail(87, 'main', sha, 'Different job');
    server = await start(port, 'briefing');
    await until(s => s.briefing.active.some(x => x.kind === 'after'));
    await p.waitForSelector('#briefing li a[target]');
    assert.equal(await p.getAttribute('#briefing li a[target]', 'href'), 'https://github.com/acme/site/actions/runs/87/job/8700');
    assert.ok(await fit(p)); assert.ok(await fit(d));
    assert.equal(await p.evaluate(() => window.notices.length), 0);
    await p.tap('[data-brief-flight="pr:acme/site#87"]');
    assert.match(await p.innerText('#panel .after'), /Different job failed/);
    await d.evaluate(() => {
      Object.defineProperty(window, 'localStorage', {get() { throw new Error('blocked'); }});
      Object.defineProperty(window, 'Notification', {value: undefined});
    });
    await d.click(seen);
    assert.match(await d.innerText(brief), /storage unavailable/);
    await d.click('[data-fold=alerts] summary');
    assert.match(await d.innerText(brief), /aren’t available/);
    assert.equal(await d.locator('[data-alert]').count(), 0);
    await d.evaluate(() => { location.hash = 'wall'; });
    await d.waitForSelector(brief, {state: 'hidden'});
    assert.deepEqual(errors, []);
    assert.equal(server.log, '');
    console.log('pass confirmed luggage, exact post-merge job and flight links, no page errors');

    const journal = new DatabaseSync(D + '/briefing/tower.db');
    try {
      const cursor = (await state()).briefing.cursor;
      journal.exec("create trigger unavailable before insert on briefing_item begin select raise(abort,'mock error'); end");
      const more = [...active.filter(x => x.id !== questions[4].id), lost, questions[4]];
      await post(more);
      await p.waitForFunction(() => tower.F.some(f => f.id === 't5@1' && f.ask));
      assert.match(server.log, /briefing ERR_SQLITE_ERROR/);
      assert.equal((await state()).briefing.cursor, cursor);
      assert.equal(journal.prepare('select max(seq) as cursor from briefing_event').get().cursor, cursor);
      journal.exec('drop trigger unavailable');
      await post(more);
      assert.equal((await state()).briefing.cursor, cursor + 1);
      console.log('pass a failed journal write rolls back, live flights still arrive and recovery records the change once');
    } finally { journal.close(); }
  } finally {
    await browser?.close(); if (server) await stop(server);
    api.closeAllConnections(); api.close(); fs.rmSync(D, {recursive: true, force: true});
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
