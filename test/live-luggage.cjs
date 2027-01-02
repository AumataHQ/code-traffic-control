// A private, offline tower. Use only synthetic reports, even after restarting.
const {fs, chromium, exe, wait, D, ago, start, stop, J, done, rep, ask} = require('./kit.cjs');
const assert = require('node:assert/strict');
const port = 26155, url = 'http://127.0.0.1:' + port;
const report = async jobs => {
  assert.equal((await ask(port, '127.0.0.2', 'POST', '/report', rep(jobs)))[0], 200);
  await wait(450);
};
const state = async () => JSON.parse((await ask(port, '127.0.0.9', 'GET', '/state'))[1]);
const time = m => Date.parse(ago(m)), branch = 'fix/receipt', file = 'src/<b>receipt</b>.js';
const bag = {first: time(8), checked: time(.1), dirty: [file, 'src/' + 'a'.repeat(180)], commits: ['abcdef123456'],
  committed: time(12), fetched: time(7), tree: 'worker-54', private: 'never shown'};
const job = (i, title, b, extra = {}) => ({...done(i, 10), title, work: [{repo: 'acme/shop', dir: 'd' + i, place: 'p', base: ago(19),
  branch, files: [], luggage: {...bag, ...b}}], ...extra});
const lost = job(1, 'Repair receipt totals', {}, {parent: 't3', subagent: 'true'});
const child = job(2, 'Change the header', {}, {parent: 't3', subagent: true});
const parent = J(3, {title: 'Finish the order'}), old = job(4, 'Review stock', {dirty: [], fetched: time(60)});
const previous = {repo: 'acme/shop', dir: 'd1', place: 'p', base: ago(19), branch, files: [file], historical: true};
const other = J(7, {work: [previous, {...previous, dir: 'd7', branch: 'new', files: ['other.js'], historical: false}]});
const jobs = [lost, child, parent, old, done(5, 6), job(6, 'Too early', {first: time(.5)}), other];
const help = 'Local changes or unused folders left after a task.';
const errors = [];
async function check(browser, phone) {
  const page = await browser.newPage({viewport: phone ? {width: 390, height: 844} : {width: 1440, height: 900},
    isMobile: phone, hasTouch: phone, timezoneId: new Date().getUTCHours() < 2 ? 'Asia/Tokyo' : 'UTC', reducedMotion: 'reduce'});
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route('https://**/*', r => r.abort());
  await page.goto(url);
  const panel = page.locator('#panel'), home = panel.locator('div.luggage'), details = panel.locator('dd.luggage');
  const click = el => phone ? el.tap() : el.click();
  await home.waitFor();
  assert.match(await home.innerText(), /Lost luggage\s*1/);
  if (phone) await page.setViewportSize({width: 320, height: 780});
  const summary = page.locator('#briefing > summary');
  assert.match(await summary.innerText(), /Lost luggage \(local changes or unused folders\)/);
  await click(summary);
  await page.locator('#briefing .brief-warn').filter({hasText: 'local changes or unused folders'}).waitFor();
  assert.doesNotMatch(await summary.innerText(), /local changes or unused folders/);
  await click(summary);
  assert.ok(await home.locator('h2 + p').filter({hasText: help}).isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.match(await home.innerText(), /2 uncommitted files, 1 unpushed commit on fix\/receipt\. Studio/);
  assert.doesNotMatch(await home.innerText(), /header|stock|early/);
  assert.ok((await home.locator('button').boundingBox()).height >= 44);
  await click(home.locator('button'));
  const text = await details.innerText();
  assert.ok(await panel.locator('dt + dd').filter({hasText: help}).isVisible());
  for (const s of [file, 'worker-54', 'abcdef123456', branch, 'Review the files', 'Checked']) assert.ok(text.includes(s), s);
  assert.equal(await details.locator('b').count(), 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    document.querySelector('dd.luggage').scrollWidth <= document.querySelector('dd.luggage').clientWidth + 1));
  if (process.env.SHOTS) await page.screenshot({path: process.env.SHOTS + '/luggage-' + (phone ? 'phone' : 'desktop') + '.png', fullPage: true});
  const back = () => click(panel.locator('[data-go=home]'));
  await back();
  await click(panel.locator('.ld [data-f="t2@1"]'));
  assert.match(await panel.innerText(), /Pending handoff/);
  assert.equal(await panel.getByText(help).count(), 0);
  assert.doesNotMatch(await panel.innerText(), /Lost luggage/);
  await click(details.locator('button'));
  assert.equal(await panel.locator('.big').innerText(), parent.title);
  await back();
  await click(panel.locator('.ld [data-f="t4@1"]'));
  assert.match(await panel.innerText(), /Unconfirmed/);
  assert.equal(await panel.getByText(help).count(), 0);
  assert.match(await details.innerText(), /Push status unknown/);
  assert.doesNotMatch(await details.innerText(), /unpushed/);
  await back();
  await click(home.locator('button'));
  console.log('pass', phone ? 'phone' : 'desktop', 'evidence, escaped paths, handoff and uncertain push status');
  return page;
}
(async () => {
  let server, browser;
  try {
    server = await start(port, 'local');
    await report(jobs);
    const before = await state();
    assert.equal(before.flights.filter(f => f.luggage).length, 3);
    assert.ok(!JSON.stringify(before).includes('never shown'));
    assert.deepEqual(before.clashes, []);
    await stop(server);
    server = await start(port, 'local');
    assert.equal((await state()).flights.filter(f => f.luggage).length, 3);
    console.log('pass private tower restarts with the last checked evidence');
    browser = await chromium.launch({executablePath: exe});
    const pages = [await check(browser, false), await check(browser, true)];
    const second = {...lost.work[0], dir: 'second', branch: 'second'};
    await report(jobs.map(j => j === lost ? {...lost, work: [...lost.work, second]} : j));
    for (const page of pages) {
      assert.equal(await page.locator('dd.luggage').count(), 2);
      assert.equal(await page.locator('dt').filter({hasText: 'Lost luggage'}).count(), 1);
      assert.equal(await page.getByText(help).count(), 1);
    }
    await report(jobs.map(j => j === lost ? job(1, lost.title, {dirty: [], commits: [], unused: true}) : j));
    for (const page of pages) {
      assert.ok(await page.getByText(help).isVisible());
      assert.match(await page.locator('dd.luggage').innerText(), /^Unused worktree/);
    }
    console.log('pass an unused worktree alone is explained without claiming lost edits');
    const age = minutes => report(jobs.map(j => j === lost ? job(1, lost.title, {dirty: [], committed: time(35),
      fetched: time(minutes)}, {runs: [{...lost.runs[0], asked: ago(40), started: ago(40)}]}) : j));
    await age(29);
    for (const page of pages) assert.match(await page.locator('dd.luggage').innerText(), /^1 unpushed commit/);
    await age(31);
    for (const page of pages) {
      const details = await page.locator('dd.luggage').innerText();
      assert.match(details, /abcdef123456/);
      assert.match(details, /Push status unknown/);
      assert.doesNotMatch(await page.locator('#panel').innerText(), /unpushed|Lost luggage/);
      await page.locator('#panel [data-go=home]').click();
      assert.equal(await page.locator('div.luggage').count(), 0);
      await page.locator('.ld [data-f="t1@1"]').click();
      assert.match(await page.locator('dd.luggage').innerText(), /Push status unknown/);
    }
    console.log('pass aging refs clear the home warning and retain the commit on both flight panels');
    await report(jobs.map(j => ({...j, work: []})));
    for (const page of pages) {
      await page.locator('dd.luggage').waitFor({state: 'detached'});
      await page.locator('#panel [data-go=home]').click();
      assert.doesNotMatch(await page.locator('#panel').innerText(), /Lost luggage/);
    }
    assert.ok(!(await state()).flights.some(f => f.luggage));
    assert.deepEqual(errors, []);
    console.log('pass live cleanup on both screens and old reporter compatibility');
  } finally {
    await browser?.close();
    if (server && server.exitCode === null) await stop(server);
    fs.rmSync(D, {recursive: true, force: true});
  }
})().catch(e => {console.error(e); process.exitCode = 1;});
