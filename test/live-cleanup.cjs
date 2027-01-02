// Only the page comes from the disposable tower. Simulate every live event and cleanup reply.
const assert = require('node:assert/strict');
const {fs, chromium, exe, D, start, stop} = require('./kit.cjs');
const port = 26343, url = 'http://127.0.0.1:' + port + '/', errors = [];
const now = Date.now(), id = 't1@1', thread = 'https://app.t3.codes/threads/studio-1/thread-2';
const flight = {id, n: 'Repair receipt totals', cs: 'ST 101', c: '#ffffff', on: 'Studio', p: 'acme/shop',
  via: 't3', by: 'Codex', ph: [[now - 1200000, 'air', 'Building'], [now - 600000, 'land', 'Landed']]};
const bag = (key, state = 'ready', url) => ({state: 'lost', branch: 'fix/' + key, tree: 'worker-' + key,
  dirty: ['src/receipt.js'], commits: [], checked: now, cleanup: {token: key.repeat(32), state, url}});
const a = bag('a'), b = {...bag('b'), dirty: [], unused: true};
const other = [{...bag('c'), state: 'pending'}, {...bag('d'), state: 'unconfirmed'}, {...bag('e'), cleanup: undefined}];
const issue = {kind: 'bag', f: id, seq: 1, at: now};
const briefing = {origin: 'test', cursor: 1, floor: 0, active: [issue], events: [issue]};

async function check(browser, phone) {
  const page = await browser.newPage({viewport: {width: phone ? 320 : 1440, height: 800}, isMobile: phone,
    hasTouch: phone, reducedMotion: 'reduce', timezoneId: new Date().getUTCHours() < 2 ? 'Asia/Tokyo' : 'UTC'});
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.EventSource = class { constructor() { window.stream = this; } };
  });
  const posts = [];
  let reply;
  await page.route('**/*', route => {
    const q = route.request();
    if ([url + 'cleanup', url + 'cleanup-all'].includes(q.url())) {
      posts.push([q.url().slice(url.length), q.method(), q.headers()['content-type'], q.postDataJSON()]);
      return reply(route);
    }
    if (q.method() !== 'GET') errors.push(q.url());
    return q.url() === url ? route.continue() : route.abort();
  });
  await page.goto(url);
  const update = (luggage, extra = {}) => page.evaluate(m => stream.onmessage({data: JSON.stringify(m)}),
    {now, flights: [{...flight, luggage}], ...extra});
  const drop = () => page.evaluate(() => stream.onerror());
  const home = page.locator('div.luggage button[data-f]'), details = page.locator('dd.luggage');
  const bulk = page.getByRole('button', {name: /^Send all to cleanup/});
  const note = page.locator('.cleanup-all [role=status]');
  const button = page.getByRole('button', {name: 'Send to cleanup agent', exact: true});
  const open = el => phone ? el.tap() : el.press('Enter');
  const fit = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll('dd.luggage, .luggage button, .luggage a')].every(e => {
      const box = e.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth + 1 && e.scrollWidth <= e.clientWidth + 1 &&
        (e.matches('dd') || box.height >= 44);
    }));
  await update([a, ...other], {all: true, may: false, briefing});
  assert.equal(await bulk.count(), 0);
  await open(home);
  assert.equal(await button.count(), 0);
  assert.match(await details.first().innerText(), /device that can answer/);
  await update([a, b, ...other], {may: true});
  await page.keyboard.press('Escape');
  assert.equal(await home.count(), 1);
  assert.match(await page.locator('.cleanup-all').innerText(), /Open a flight to send one item/);
  assert.equal(await bulk.innerText(), 'Send all to cleanup (2)');
  assert.match(await page.locator('#bulk-note').innerText(), /2 of 3 items ready/);
  await open(home);
  assert.equal(await button.count(), 2);
  assert.match(await details.first().innerText(), /new T3 agent on Studio/);
  assert.ok(await fit());
  await drop();
  assert.ok(await button.first().isDisabled());
  await update([a, b], {all: true, may: false});
  assert.equal(await button.count(), 0);
  await update([a, b], {may: true});
  assert.ok(await button.first().isEnabled());
  assert.deepEqual(posts, []);
  await page.keyboard.press('Escape');
  await open(page.locator('#briefing > summary'));
  await open(page.locator('[data-brief-flight]'));
  await button.last().focus();
  await update([b, a]);
  assert.ok(await button.first().evaluate(el => el === document.activeElement));
  let release;
  const held = new Promise(resolve => { release = resolve; });
  reply = async route => { await held; await route.fulfill({json: {ok: true}}); };
  const request = page.waitForRequest(url + 'cleanup');
  await open(button.first());
  await request;
  await update([a, b]);
  assert.match(await details.last().innerText(), /Sending/);
  assert.equal(await button.count(), 1);
  await drop();
  await update([a, b], {all: true, may: true});
  assert.equal(await button.count(), 1);
  assert.deepEqual(posts, [['cleanup', 'POST', 'application/json', {flight: id, token: b.cleanup.token}]]);
  release();
  await details.last().getByText('Cleanup queued for Studio.').waitFor();
  await update([bag('a', 'failed'), bag('b', 'queued')]);
  assert.match(await details.first().innerText(), /couldn’t start/);
  assert.equal(await button.count(), 0);
  await update([bag('a', 'unknown'), bag('b', 'started', thread)]);
  assert.match(await details.first().innerText(), /status unknown/);
  assert.match(await details.last().innerText(), /agent started on Studio/);
  const link = details.getByRole('link', {name: 'Open cleanup thread'});
  assert.equal(await link.getAttribute('href'), thread);
  assert.equal(await link.getAttribute('rel'), 'noopener');
  assert.ok(await fit());
  await update([bag('a', 'started', 'https://example.test/threads/a/b')]);
  assert.equal(await details.locator('a').count(), 0);
  console.log('pass', phone ? '320px' : 'desktop', 'permissions, navigation, focus, live state and exact request');

  for (const [key, status] of [['c', 409], ['d', 403], ['e', 0]]) {
    const error = 'Rejected <b>' + status + '</b>';
    reply = route => status ? route.fulfill({status, json: {error}}) : route.abort();
    await update([bag(key)]);
    await open(button);
    await details.getByText(status ? error : /status unknown/).waitFor();
    assert.equal(await details.locator('b').count(), 0);
    await update([], {flights: []});
    assert.equal(await button.count(), 0);
    await update([{...bag(key), tree: 'renamed'}]);
    assert.equal(await button.count(), status ? 1 : 0);
  }
  await update([bag('e', 'started', thread)]);
  await link.waitFor();
  await update([]);
  assert.equal(await details.count(), 0);
  assert.equal(posts.length, 4);
  console.log('pass fresh ready items recover after 403/409, lost replies stay guarded until live confirmation');

  await page.keyboard.press('Escape');
  const flights = ['1', '2', '3', '4', '5'].map((key, i) => ({...flight, id: 't' + (i + 1) + '@1',
    on: i < 3 ? 'Studio' : 'Laptop', luggage: [bag(key)]}));
  flights[0].luggage.push(bag('6'), ...other, bag('a', 'started', thread), bag('b', 'queued'),
    bag('c', 'unknown'), bag('d', 'failed'), bag('invalid'));
  flights[4].ph = [[now - 23 * 3600000, 'land', 'Landed']];
  const snapshot = (may = true) => update([], {flights, all: true, may});
  await snapshot(false);
  assert.equal(await bulk.count(), 0);
  await snapshot();
  assert.equal(await home.count(), 4);
  assert.equal(await bulk.innerText(), 'Send all to cleanup (6)');
  assert.match(await page.locator('.cleanup-all').innerText(), /one T3 thread per project/);
  assert.ok(await fit());
  await drop();
  assert.ok(await bulk.isDisabled());
  await snapshot();
  const holdBulk = new Promise(resolve => { release = resolve; });
  reply = async route => { await holdBulk; await route.fulfill({json: {ok: true, queued: 5, skipped: 1}}); };
  const sending = page.waitForRequest(url + 'cleanup-all');
  await open(bulk);
  await sending;
  const items = ['1', '6', '2', '3', '4', '5'].map(key => ({flight: 't' + (key === '6' ? '1' : key) + '@1', token: key.repeat(32)}));
  assert.deepEqual(posts[4], ['cleanup-all', 'POST', 'application/json', {items}]);
  await snapshot();
  assert.equal(await bulk.count(), 0);
  await open(home.first());
  assert.equal(await button.count(), 0);
  flights[0].luggage[0] = bag('1', 'started', thread);
  flights[1].luggage.push(bag('7'));
  await snapshot();
  release();
  await page.keyboard.press('Escape');
  await page.getByText('5 queued, 1 skipped.').waitFor();
  assert.equal(await bulk.innerText(), 'Send all to cleanup (1)');
  await open(home.first());
  assert.match(await details.first().innerText(), /agent started on Studio/);
  await page.keyboard.press('Escape');
  flights[1].luggage[0] = bag('2', 'queued');
  flights[2].luggage[0] = bag('3', 'failed');
  flights[3].luggage[0] = bag('4', 'started', thread);
  flights[4].luggage[0] = bag('5', 'started', thread);
  await update([], {flights: flights.slice(1)});
  assert.equal(await bulk.innerText(), 'Send all to cleanup (1)');
  assert.match(await note.innerText(), /1 skipped/);
  await snapshot();
  assert.equal(await bulk.innerText(), 'Send all to cleanup (2)');
  assert.match(await note.innerText(), /1 skipped/);
  assert.doesNotMatch(await note.innerText(), /5 queued/);
  await open(home.first());
  assert.ok(await details.nth(1).getByRole('button', {name: 'Send to cleanup agent'}).isVisible());
  await page.keyboard.press('Escape');
  reply = route => route.fulfill({status: 409, json: {error: 'The evidence changed.'}});
  await open(bulk);
  await page.getByText('The evidence changed.').waitFor();
  assert.deepEqual(posts[5][3], {items: [items[1], {flight: 't2@1', token: '7'.repeat(32)}]});
  await snapshot();
  assert.equal(await note.count(), 0);
  assert.equal(await bulk.innerText(), 'Send all to cleanup (2)');
  const previous = luggage => update([], {all: true, may: true, flights: [{...flights[4], luggage}]});
  await previous([bag('8')]);
  await open(home);
  assert.ok(await button.isVisible());
  await page.keyboard.press('Escape');
  reply = route => route.fulfill({json: {ok: true, queued: 1, skipped: 0}});
  await open(bulk);
  await page.getByText('1 queued, 0 skipped.').waitFor();
  assert.equal(await bulk.count(), 0);
  await previous([bag('8', 'queued')]);
  assert.equal(await bulk.count(), 0);
  // The tower cancelled before delivery. A healthy report restores the same item.
  await previous([bag('8')]);
  assert.equal(await bulk.innerText(), 'Send all to cleanup (1)');
  assert.equal(posts.length, 7);
  await previous([bag('8', 'failed')]);
  assert.equal(await note.count(), 0);
  await previous([bag('9')]);
  reply = route => route.abort();
  await open(bulk);
  await page.getByText(/Launch status unknown/).waitFor();
  await previous([bag('9')]);
  assert.equal(await bulk.count(), 0);
  assert.match(await note.innerText(), /Launch status unknown/);
  await previous([bag('9', 'queued')]);
  assert.equal(await bulk.count(), 0);
  await previous([bag('9')]);
  assert.equal(await bulk.count(), 1);
  assert.equal(posts.length, 8);
  await previous([bag('9', 'started', thread)]);
  assert.equal(await note.count(), 0);
  assert.equal(await bulk.count(), 0);
  await open(home);
  await link.waitFor();
  assert.equal(posts.length, 8);
  await page.close();
  console.log('pass all eligible items across five flights, partial result, live changes and conflict');
}

(async () => {
  let server, browser;
  try {
    server = await start(port, 'cleanup');
    browser = await chromium.launch({executablePath: exe, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
    await check(browser, false);
    await check(browser, true);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    if (server && server.exitCode === null) await stop(server);
    fs.rmSync(D, {recursive: true, force: true});
  }
})().catch(e => {console.error(e); process.exitCode = 1;});
