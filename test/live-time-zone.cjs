// Exercise the real dashboard with a fixed clock and synthetic snapshots only.
const assert = require('node:assert/strict');
const {fs, chromium, exe, D, start, stop, ask, rep, J} = require('./kit.cjs');
const minute = 60000, now = Date.parse('2026-03-08T00:15:30Z'), prior = now - 45 * minute;
const flight = {id: 'flight', cs: 'ST 101', p: 'acme/shop', n: 'Check delivery estimates', by: 'Codex', on: 'Studio',
  c: '#7cc7ff', due: now + 15 * minute, first: now + 15 * minute, ph: [[prior, 'air', 'Took off']]};
const landed = {...flight, id: 'done', cs: 'ST 102', n: 'Update the order summary', ph: [...flight.ph, [now - 20 * minute, 'land', 'Landed']]};
const question = {...flight, id: 'wait', cs: 'ST 103', n: 'Test the checkout', ph: [...flight.ph, [prior, 'hold', 'Waiting']],
  ask: {id: 'q', can: true, qs: [{text: 'Which address should I use?', options: [], free: true}]}};
const hours = Array.from({length: 24}, (_, i) => ({at: prior - (23 - i) * 60 * minute, busy: i / 25}));
const data = {now, all: true, may: true, flights: [flight, landed, question], machines: [{name: 'Studio', code: 'ST', heard: now, ok: true}],
  github: {ok: true}, copy: {at: prior}, fuel: [{app: 'codex', name: 'Codex', level: 'ok', left: 68, read: prior,
    limits: [{mins: 10080, left: 68, resets: now + 300 * minute}]}],
  crew: {ready: true, ok: true, key: 'ok', care: [], crews: [], providers: [{name: 'GitHub', ok: true, at: prior}],
    stats: [{id: 'local', name: 'Studio', done: 3, failed: 0, wait: 1000, busy: .5, hours}]},
  briefing: {origin: 'test', cursor: 1, floor: 0, active: [], events: [{kind: 'land', seq: 1, at: prior, f: landed.id}]}};
const errors = [], clean = text => text.replace(/\s+/g, ' ');
const picker = p => p.getByRole('combobox', {name: 'Time zone'});
const text = async (p, s) => clean(await p.locator(s).textContent());
const shoot = (p, name) => p.screenshot({path: (process.env.SHOTS || D) + '/zone-' + name + '.png'});
const choose = (p, k, id) => p.evaluate(({k, id}) => tower.choose({k, id}), {k, id});
const send = (p, snapshot) => p.evaluate(m => tower.take(m), snapshot);
(async () => {
  const evening = Date.parse('2027-11-08T04:30:00Z');
  fs.writeFileSync(D + '/clock.cjs', 'Date.now = () => ' + evening);
  const options = process.env.NODE_OPTIONS || '';
  process.env.NODE_OPTIONS = (options + ' --require ' + D + '/clock.cjs').trim();
  const port = 27500 + Math.floor(Math.random() * 500), server = await start(port, 'zone');
  process.env.NODE_OPTIONS = options;
  const browser = await chromium.launch({executablePath: exe});
  try {
    const open = async (mobile = false, blocked = false) => {
      const context = await browser.newContext({viewport: mobile ? {width: 320, height: 700} : {width: 1440, height: 900},
        locale: 'en-US', timezoneId: 'Asia/Tokyo', hasTouch: mobile, isMobile: mobile, reducedMotion: 'reduce'});
      const p = await context.newPage();
      p.on('pageerror', e => errors.push(e.message));
      p.setDefaultTimeout(4500);
      await p.route('https://**', route => route.abort());
      await p.clock.setFixedTime(now);
      await p.addInitScript(blocked => {
        window.EventSource = class {};
        if (blocked) Object.defineProperty(window, 'localStorage', {get() { throw Error('Storage unavailable'); }});
        else localStorage.setItem('ctc.briefing.v1', JSON.stringify({origin: 'test', seq: 0, at: Date.now() - 2700000, snoozed: []}));
      }, blocked);
      await p.goto('http://127.0.0.1:' + port);
      await send(p, data);
      return p;
    };
    const p = await open(), zone = picker(p);
    assert.equal(await zone.inputValue(), '');
    assert.match(await zone.getAttribute('title'), /Automatic .*Asia\/Tokyo/);
    assert.equal(await text(p, '#clock'), '9:15:30 AM');
    assert.equal(await text(p, '.ld time'), '8:55 AM');
    await p.locator('.ask textarea').fill('A draft');
    await p.locator('#briefing summary').first().click();
    await zone.focus();
    await p.keyboard.press('ArrowDown');
    assert.equal(await zone.inputValue(), 'UTC');
    assert.equal(await text(p, '#clock'), '12:15:30 AM');
    assert.equal(await p.locator('.ld time').count(), 0);
    assert.match(await text(p, '.ask .from'), /Sat 11:30 PM/);
    assert.equal(await p.locator('.ask textarea').inputValue(), 'A draft');
    assert.match(await text(p, '.brief-time'), /Mar 7.*11:30 PM/);
    assert.match(await text(p, '[data-item="1"]'), /Mar 7.*11:30 PM/);
    await choose(p, 'flight', 'flight');
    assert.equal(await text(p, '.log time'), 'Sat 11:30 PM');
    await zone.focus();
    await zone.selectOption('America/New_York');
    assert.equal(await text(p, '.log time'), '6:30 PM');
    assert.match(await text(p, '.eta'), /7:30 PM/);
    assert.match(await text(p, '#panel dl'), /45 min/);
    assert.equal(await zone.evaluate(e => document.activeElement === e), true);
    await shoot(p, 'flight');
    await choose(p, 'flight', 'done');
    await zone.selectOption('UTC');
    assert.match(await text(p, '.eta'), /Sat 11:55 PM/);
    await choose(p, 'fuel');
    assert.match(await text(p, '#panel'), /backed up Mar 7/);
    assert.match(await text(p, '.lim'), /Refills 5:15 AM/);
    assert.match(await text(p, '.tk'), /Last read (Sat |Mar 7, )11:30 PM/);
    await zone.selectOption('America/New_York');
    assert.match(await text(p, '.lim'), /Refills Sun 12:15 AM/);
    assert.match(await text(p, '.tk'), /Last read (Mar 7, )?6:30 PM/);
    assert.deepEqual(await p.evaluate(() => tower.side.fuel), data.fuel);
    await shoot(p, 'usage');
    console.log('pass device defaults, keyboard UTC, activity, draft, flight details, reset dates and unchanged windows');
    await p.locator('nav a[href="#board"]').click();
    await p.locator('[data-b="all"]').click();
    assert.equal(await p.locator('#rows tr').count(), 3);
    await zone.selectOption('UTC');
    assert.equal(await p.locator('#rows tr').count(), 2);
    assert.match(await text(p, '#rows tr[data-f="flight"] td:last-child .vh'), /12:30 AM/);
    await p.locator('#n-terminal').click();
    await p.locator('.hr').last().waitFor();
    assert.match(await p.locator('.hr').last().getAttribute('data-tip'), /11:30 PM/);
    await zone.selectOption('Asia/Tokyo');
    assert.match(await p.locator('.hr').last().getAttribute('data-tip'), /8:30 AM/);
    assert.match(await text(p, '#c-weather'), /checked 8:30 AM/);
    console.log('pass board day membership, terminal tooltips and status');
    await p.locator('nav a[href="#tower"]').click();
    await zone.selectOption('America/New_York');
    await p.reload();
    assert.equal(await zone.inputValue(), 'America/New_York');
    for (const [stamp, start, end, refill] of [
      ['2027-03-14T07:30:00Z', '1:45 AM', '3:30 AM', '2027-03-15T04:10:00Z'],
      ['2027-11-07T06:30:00Z', '1:45 AM', '1:30 AM', '2027-11-08T04:10:00Z']
    ]) {
      const t = Date.parse(stamp), fuel = structuredClone(data.fuel);
      fuel[0].read = t;
      fuel[0].limits[0].resets = Date.parse(refill);
      await send(p, {...data, now: t, fuel, flights: [{...flight, ph: [[t - 45 * minute, 'air', 'Took off'], [t, 'check', 'Testing']]}]});
      await choose(p, 'flight', 'flight');
      assert.deepEqual((await p.locator('.log time').allTextContents()).map(clean), [start, end]);
      assert.match(await text(p, '#panel dl'), /45 min/);
      assert.equal(await text(p, '#clock'), end.replace(' AM', ':00 AM'));
      await send(p, {...data, now: t + 45 * minute, fuel, flights: []});
      await choose(p, 'fuel');
      const spring = stamp.includes('-03-');
      assert.match(await text(p, '.tk'), spring ? /Last read (Mar 14, )?3:30 AM/ : /Last read (Nov 7, )?1:30 AM/);
      assert.match(await text(p, '.lim'), spring ? /Refills Mon 12:10 AM/ : /Refills 11:10 PM/);
      await shoot(p, spring ? 'spring' : 'fall');
    }
    await zone.selectOption('');
    assert.equal(await p.evaluate(() => localStorage.getItem('ctc.timeZone')), null);
    await p.reload();
    assert.equal(await text(p, '#clock'), '9:15:30 AM');
    await p.evaluate(() => localStorage.setItem('ctc.timeZone', 'Mars/Olympus'));
    await p.reload();
    assert.equal(await zone.inputValue(), '');
    assert.equal(await text(p, '#clock'), '9:15:30 AM');
    console.log('pass persistence, spring gap and autumn fold, 23/25-hour day labels, automatic reset and invalid storage');
    await send(p, data);
    await zone.selectOption('America/New_York');
    const other = await p.context().newPage();
    await other.route('https://**', route => route.abort());
    await other.addInitScript(() => { window.EventSource = class {}; });
    await other.goto(p.url());
    assert.equal(await picker(other).inputValue(), 'America/New_York');
    await picker(other).selectOption('Asia/Tokyo');
    await p.waitForFunction(() => document.querySelector('#time-zone').value === 'Asia/Tokyo');
    assert.equal(await text(p, '.ld time'), '8:55 AM');
    await p.clock.setFixedTime(Date.parse('2026-03-08T15:00:00Z'));
    await p.locator('.ld time').waitFor({state: 'detached'});
    assert.equal(await text(p, '#clock'), '12:00:00 AM');
    await other.close();
    console.log('pass another tab updates the picker and a live midnight clears the previous day');
    // The internal minute coordinate is zero at device midnight, even in another display zone.
    const midnight = Date.parse('2026-03-07T15:00:00Z');
    const midnightFlight = {...flight, due: midnight, first: midnight, late: midnight,
      ph: [[midnight - 30 * minute, 'air', 'Took off']]};
    await send(p, {...data, now: midnight - minute, flights: [midnightFlight]});
    await choose(p, 'flight', flight.id);
    assert.equal(await text(p, '.eta'), 'ETA Sun 12:00 AM');
    assert.doesNotMatch(await text(p, '#panel'), /Due any minute/);
    await zone.selectOption('UTC');
    assert.equal(await text(p, '.eta'), 'ETA 3:00 PM');
    await p.locator('nav a[href="#board"]').click();
    await p.locator('#rows tr[data-f="flight"]').waitFor();
    assert.equal(await p.locator('#rows td:last-child .flap').evaluate(e =>
      [...e.children].map(x => x.dataset.ch).join('').trim()), '3:00 PM');
    await send(p, {...data, now: midnight + minute, flights: [{...midnightFlight, due: null}]});
    await choose(p, 'flight', flight.id);
    assert.equal(await text(p, '.eta'), 'Late, ETA not known');
    assert.match(await text(p, '#panel'), /first ETA was 3:00 PM/);
    console.log('pass midnight ETA, board tiles, first ETA and late threshold at zero');

    await choose(p, 'home');
    const badMarker = {origin: 'bad', seq: 0, at: 1e20, snoozed: []};
    await p.evaluate(v => localStorage.setItem('ctc.briefing.v1', JSON.stringify(v)), badMarker);
    await send(p, {...data, briefing: {...data.briefing, origin: 'bad'}});
    assert.equal(await text(p, '.brief-time'), 'First visit');
    await p.evaluate(v => localStorage.setItem('ctc.briefing.v1', JSON.stringify(v)),
      {...badMarker, origin: 'snooze', at: now, snoozed: [{seq: 1, until: 1e20}]});
    await send(p, {...data, briefing: {...data.briefing, origin: 'snooze', active: [{kind: 'question', seq: 1, f: 'wait'}]}});
    assert.doesNotMatch(await text(p, '.brief-count'), /snoozed/);
    console.log('pass invalid briefing and snooze dates are discarded');

    // Use the real tower cutoff and a known fall-back evening in New York.
    const finished = (i, age, status = 'completed') => {
      const started = new Date(evening - (age + 10) * minute).toISOString();
      return J(i, {runs: [{n: 1, status, asked: started, started, done: new Date(evening - age * minute).toISOString()}]});
    };
    const jobs = [finished(1, 1455), finished(2, 1450, 'failed'), finished(3, 1501), finished(4, 5)];
    assert.equal((await ask(port, '127.0.0.2', 'POST', '/report', rep(jobs)))[0], 200);
    const live = await browser.newPage({timezoneId: 'America/New_York', reducedMotion: 'reduce'});
    await live.clock.setFixedTime(evening);
    await live.route('https://**', route => route.abort());
    await live.goto('http://127.0.0.1:' + port);
    await live.locator('.ld [data-f="t4@1"]').waitFor({timeout: 5000});
    assert.equal(await text(live, '#clock'), '11:30:00 PM');
    assert.deepEqual(await live.locator('.ld time').allTextContents(), ['11:25 PM', '12:15 AM']);
    assert.match(await text(live, '#panel'), /Stopped today 1.*12:20 AM/);
    const state = JSON.parse((await ask(port, '127.0.0.9', 'GET', '/state'))[1]);
    assert.deepEqual(state.flights.map(f => f.id).sort(), ['t1@1', 't2@1', 't4@1']);
    assert.deepEqual(state.briefing.events.map(e => e.kind), ['land']);
    const {DatabaseSync} = require('node:sqlite');
    const db = new DatabaseSync(D + '/zone/tower.db', {readOnly: true});
    try {
      assert.deepEqual(db.prepare('select id from flight').all().map(r => r.id), ['t4@1']);
    } finally { db.close(); }
    await shoot(live, 'long-day');
    await picker(live).selectOption('UTC');
    assert.deepEqual(await live.locator('.ld time').allTextContents(), ['4:25 AM']);
    assert.doesNotMatch(await text(live, '#panel'), /Stopped today/);
    await live.close();
    console.log('pass fall-back calendar includes the early landing and stop without extending the rolling briefing');

    const phone = await open(true, true), select = picker(phone);
    const box = await select.boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44);
    await select.tap();
    await phone.keyboard.press('Escape');
    await select.selectOption('America/New_York');
    assert.equal(await text(phone, '#clock'), '7:15:30 PM');
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 320);
    await shoot(phone, 'phone');
    await select.selectOption('');
    assert.equal(await text(phone, '#clock'), '9:15:30 AM');
    assert.deepEqual(errors, []);
    console.log('pass narrow touch layout and unavailable storage');
  } finally {
    await browser.close();
    await stop(server);
    fs.rmSync(D, {recursive: true});
  }
})().catch(e => { console.error('FAIL', e); process.exitCode = 1; });
