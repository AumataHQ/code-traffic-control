// What a full plan is worth, on the Fuel page, with made-up use. First through a real tower, then every wording on every kind of screen.
const {fs, chromium, exe, ok, wait, D, ask, start, stop, J, rep} = require('./kit.cjs');
(async () => {
  const P = 45250 + Math.floor(Math.random() * 24) * 2, {seed, A, B, C} = await import('./usage-seed.mjs'), {words} = await import('../usage-meter.js'), SHOTS = process.env.SHOTS || D, now = Date.now(), iso = h => new Date(now + h * 36e5).toISOString();
  const tank = (app, id, left, o = {}) => ({app, id, name: null, read: iso(0), limits: [{id: {claude: 'weekly_all', codex: 'codex:secondary'}[app] || 'w', name: null, part: false, mins: 10080, left, resets: iso(90)}], ...o}), fuel = [tank('codex', B, 66), tank('claude', A, 72), tank('antigravity', C, 88)];
  for (const d of ['worth', 'broken']) fs.mkdirSync(`${D}/${d}`); fs.writeFileSync(D + '/broken/usage.db', 'not a database '.repeat(99));
  seed(D + '/worth', now, [{app: 'codex', tank: B, points: 24}]); for (const machine of ['laptop', 'server']) seed(D + '/worth', now, [], {machine});
  const [s, x, b] = await Promise.all([start(P, 'worth'), start(P + 1, 'broken'), chromium.launch({executablePath: exe})]), state = async p => JSON.parse((await ask(p, '127.0.0.9', 'GET', '/state'))[1]);
  for (const p of [P, P + 1]) await ask(p, '127.0.0.2', 'POST', '/report', {...rep([J(1), J(2)]), fuel});
  const open = async (w, h, scheme = 'dark', p = P) => { const c = await b.newContext({viewport: {width: w, height: h}, hasTouch: w < 500, reducedMotion: 'reduce', colorScheme: scheme}), q = await c.newPage(); q.logs = []; q.on('pageerror', e => q.logs.push(e.message)); await q.goto(`http://127.0.0.1:${p}/`); await q.waitForSelector('#fuel:not([hidden])'); return q; };
  const q = await open(1280, 800), r = await open(390, 844, 'dark', P + 1); await q.click('#fuel');
  for (let i = 0; i < 80 && !(await state(P)).fuel.some(k => k.worth); i++) await wait(150);
  const got = (await state(P)).fuel, line = got.find(k => k.id === B).worth; ok('/state has the answer', /^A full week is worth about \$[\d,]+ of API use\. Measured over 24 points\.$/.test(line?.text) && line.complete === true, JSON.stringify(line));
  await q.waitForSelector('.worth'); ok('the page says the same, without a reload', await q.textContent('.worth') === line.text); ok('accounts without logged use have no line', await q.locator('.worth').count() === 1 && !got.find(k => k.id === C).worth); ok('it’s explained at the top', /It isn’t a bill/.test(await q.textContent('#panel .hint')));
  const copies = (at, error) => fs.writeFileSync(D + '/worth/usage-backup.json', JSON.stringify({at, error})), copy = p => p.evaluate(() => document.querySelector('#panel .copy')?.textContent ?? null), shows = async want => { for (let i = 0; i < 160; i++) { if (want === null ? await copy(q) === null : want.test(await copy(q))) return true; await wait(50); } return false; };
  ok('a good backup isn’t mentioned', await copy(q) === null && !('copy' in await state(P)));
  copies(now - 3600e3, 'ENOSPC'); ok('a failed backup is one plain line', await shows(/^The last backup of the usage record failed\. The last good one is from .+\.$/), await copy(q)); ok('and the page gets no error code', !JSON.stringify(await state(P)).includes('ENOSPC'));
  ok('with a date, not a weekday', new RegExp(' from ' + await q.evaluate(t => new Date(t).toLocaleDateString([], {month: 'short', day: 'numeric'}), now - 3600e3) + '\\.$').test(await copy(q)), await copy(q)); copies(null, 'UsageReplaced'); ok('so is one that never worked', await shows(/^The last backup of the usage record failed\. There’s no good one yet\.$/), await copy(q));
  copies(now - 50 * 3600e3, null); ok('and an old one', await shows(/^The usage record was last backed up .+\.$/), await copy(q)); copies(now - 47 * 3600e3, null); ok('two days is fine', await shows(null));
  await q.screenshot({path: SHOTS + '/worth-tower.png'}); await wait(1500); await r.click('#fuel');
  ok('a broken record only hides the line', (await state(P + 1)).flights.length === 2 && !(await state(P + 1)).fuel.some(k => k.worth) && await r.locator('.tk').count() === 3 && await r.locator('.worth').count() === 0 && !/API/.test(await r.textContent('#panel')) && !r.logs.length); ok('and the log names only the kind of error', /^(usage.*\n)+$/.test(x.log) && !x.log.includes(D), x.log);

  const l = o => words({app: 'claude', mins: 10080, state: 'ready', normal: {mid: 2587, low: 2480, high: 2700}, points: 24.2, out: [], offplan: null, doubt: null, mix: [{usd: 620}], missing: 0, behind: 0, unassigned: {share: 0}, unsure: {share: 0}, offer: null, ...o});
  const OFFER = {counts: .5, to: '2027-01-03T16:00:00-08:00'}, CASES = {ready: {}, old: {old: true, to: now - 20 * 864e5}, rules: {normal: {mid: 600, low: 590, high: 610}, api: {normal: {mid: 1200, low: 1180, high: 1220}}, charges: {rules: ['x'], confirmed: false}}, zero: {normal: {mid: 2587, low: 0, high: 2890}}, offer: {offer: OFFER}, measuring: {state: 'measuring', normal: null, reason: 'few', need: 3.6}, emptied: {state: 'measuring', normal: null, reason: 'emptied', need: 2}, wide: {normal: {mid: 2587, low: 2310, high: 2890}}, missing: {missing: 1}, hidden: {unlogged: 3}, left: {out: [{why: 'silent'}, {why: 'unclear'}], offplan: {rules: ['claude-fast@1']}}, all: {normal: {mid: 2587, low: 2310, high: 2890}, offer: OFFER, missing: 2, unheard: 2, behind: 1, unassigned: {share: .1}, unsure: {share: .1}, unlogged: 3, doubt: {usd: 90}, out: [{why: 'silent'}], offplan: {rules: ['claude-fast@1', 'claude-fable-pro@1']}}};
  const gauge = (i, o) => ({id: 'x' + i, app: 'claude', name: i ? 'Claude · Account ' + (i + 1) : 'Claude', read: now, credits: null, level: 'ok', left: 70 - i * 5, by: 'w', limits: [{id: 'w', name: null, part: false, mins: 10080, left: 70 - i * 5, resets: now + 3e8, read: now, level: 'ok', dry: null, paced: true}], ...o});
  const show = (p, list) => p.evaluate(([fuel, now]) => { tower.take({now, machines: [], fuel, dark: [], github: {ok: true}}); }, [list, now]);
  await Promise.all([[390, 844, 'dark'], [320, 640, 'dark'], [1280, 800, 'dark'], [1280, 800, 'light'], [390, 844, 'light']].map(async ([w, h, scheme]) => {
    const p = await open(w, h, scheme), name = `${w}-${scheme}`; await p.click('#fuel');
    for (const [set, list] of [['plain', [CASES.ready, CASES.wide, CASES.measuring]], ['offer', [CASES.offer, CASES.left, CASES.hidden]], ['date', [CASES.old, CASES.rules, CASES.zero]], ['worst', [CASES.all, CASES.emptied, CASES.missing]]]) {
      const made = list.map((c, i) => gauge(i, {worth: l(c)})); await show(p, made); await p.waitForFunction(t => document.querySelector('.worth')?.textContent === t, made[0].worth.text);
      const seen = await p.evaluate(() => ({text: [...document.querySelectorAll('.worth')].map(e => e.textContent + (e.nextElementSibling ? '|' + e.nextElementSibling.textContent : '')), wide: document.documentElement.scrollWidth <= innerWidth, tall: Math.max(...[...document.querySelectorAll('.worth')].map(e => e.offsetHeight)), cut: [...document.querySelectorAll('.worth,.worth+.calm')].some(e => e.scrollWidth > e.clientWidth)}));
      ok(`${set} at ${name}`, seen.wide && !seen.cut && seen.tall <= 80 && seen.text.join('~') === made.map(k => k.worth.text + (k.worth.notes.length ? '|' + k.worth.notes.join(' ') : '')).join('~'), JSON.stringify(seen.tall));
      if (w < 500) await p.evaluate(() => document.querySelector('.tk').scrollIntoView({block: 'start'})); await p.screenshot({path: `${SHOTS}/worth-${set}-${name}.png`});
    }
    await show(p, [gauge(0, {worth: l({})}), gauge(1, {level: null, limits: [], worth: l({})})]); await p.waitForFunction(() => /No reading/.test(document.querySelector('#panel').textContent)); ok(`an account without a fresh reading keeps its line at ${name}`, await p.locator('.worth').count() === 2);
    // a failed backup can be found without any live gauge, and a long name wraps
    await p.evaluate(([gone, now]) => { tower.take({now, machines: [], fuel: [gone], dark: [], copy: {at: now - 18 * 864e5, failed: true}, github: {ok: true}}); document.querySelector('#back,.back')?.click(); }, [gauge(0, {level: null, limits: []}), now]); await p.waitForFunction(() => document.querySelector('#fuel').textContent.trim() === 'Fuel'); ok(`Fuel can be opened when only a backup failed at ${name}`, await p.locator('#fuel').isVisible());
    if (!await p.locator('#panel .copy').count()) await p.click('#fuel'); ok(`and says so at ${name}`, /failed/.test(await p.textContent('#panel .copy')));
    await show(p, [gauge(0, {name: 'W'.repeat(40)})]); await p.waitForFunction(() => /WWW/.test(document.querySelector('.tk h2')?.textContent)); ok(`a long name fits at ${name}`, await p.evaluate(() => { const e = document.querySelector('.tk h2'); return e.scrollWidth <= e.clientWidth && document.documentElement.scrollWidth <= innerWidth; }));
    await show(p, [gauge(0, {worth: {text: '<img src=x>', notes: ['<b>x</b>']}})]); await p.waitForFunction(() => /<img/.test(document.querySelector('.worth').textContent)); ok(`text stays text at ${name}`, await p.locator('#panel img').count() === 0); ok(`no page errors at ${name}`, !p.logs.length, p.logs.join()); await p.close();
  }));
  // Viewer time zone localization for "Measured over ... through <date>." while keeping explicit promo dates unchanged.
  {
    const cross = Date.parse('2026-11-25T02:00:00Z');
    const c = await b.newContext({viewport: {width: 1280, height: 800}, locale: 'en-US', timezoneId: 'Asia/Tokyo', reducedMotion: 'reduce'});
    const p = await c.newPage(); p.logs = []; p.on('pageerror', e => p.logs.push(e.message));
    await p.addInitScript(() => { window.EventSource = class {}; });
    await p.goto(`http://127.0.0.1:${P}/`);
    const zone = p.getByRole('combobox', {name: 'Time zone'});
    const oldOffer = l({old: true, to: cross, offer: OFFER});
    const fallbackText = 'A full week is worth about $2,600 of API use. Measured over 24 points, through November 25.';
    await show(p, [gauge(0, {read: cross, worth: oldOffer}), gauge(1, {level: null, limits: [], read: cross, worth: oldOffer})]);
    await p.click('#fuel');
    await p.waitForSelector('.worth');
    // Default Automatic (Asia/Tokyo): Nov 25, promo unchanged
    ok('worth through follows default browser timezone', /Measured over 24 points, through November 25\.$/.test(await p.textContent('.worth')), await p.textContent('.worth'));
    ok('no-reading Last read and worth through both show Nov 25 in default timezone', /Last read Nov 25\./.test(await p.textContent('#panel')) && /through November 25\.$/.test(await p.locator('.worth').nth(1).textContent()), await p.textContent('#panel'));
    ok('promo until stays unchanged in default timezone', (await p.textContent('.worth + .calm')).includes('Usage counts half until January 3.'), await p.textContent('.worth + .calm'));
    // Switch to America/New_York across NY midnight: Nov 24, matching Last read day; promo still January 3
    await zone.selectOption('America/New_York');
    ok('worth through crosses NY midnight to November 24', /Measured over 24 points, through November 24\.$/.test(await p.textContent('.worth')), await p.textContent('.worth'));
    ok('no-reading Last read and worth through both show Nov 24 in New York', /Last read Nov 24\./.test(await p.textContent('#panel')) && /through November 24\.$/.test(await p.locator('.worth').nth(1).textContent()), await p.textContent('#panel'));
    ok('promo until stays unchanged in New York', (await p.textContent('.worth + .calm')).includes('Usage counts half until January 3.'), await p.textContent('.worth + .calm'));
    // Switch to UTC: Nov 25; reset to Automatic: falls back to device timezone (Asia/Tokyo -> Nov 25)
    await zone.selectOption('UTC');
    ok('worth through shows November 25 in UTC', /Measured over 24 points, through November 25\.$/.test(await p.textContent('.worth')), await p.textContent('.worth'));
    await zone.selectOption('');
    ok('resetting to Automatic falls back to device timezone', /Measured over 24 points, through November 25\.$/.test(await p.textContent('.worth')), await p.textContent('.worth'));
    // Absent and malformed through fields fall back cleanly to server text without crashing
    await zone.selectOption('America/New_York');
    const absent = {state: 'ready', text: fallbackText, notes: [], usd: {mid: 2600}, points: 24, complete: true};
    await show(p, [
      gauge(0, {worth: absent}),
      gauge(1, {worth: {...absent, through: null}}),
      gauge(2, {worth: {...absent, through: '2026-11-24'}}),
      gauge(3, {worth: {...absent, through: 1e20}}),
      gauge(4, {worth: {...absent, through: -1}}),
    ]);
    await p.waitForFunction(() => document.querySelectorAll('.worth').length === 5);
    const texts = await p.locator('.worth').allTextContents();
    ok('absent and malformed through fall back cleanly to server text', texts.every(t => t === fallbackText), JSON.stringify(texts));
    ok('no page errors during worth timezone checks', !p.logs.length, p.logs.join());
    await c.close();
    // Default Automatic in New York localizes server UTC text without explicit picker change
    const nyCtx = await b.newContext({viewport: {width: 1280, height: 800}, locale: 'en-US', timezoneId: 'America/New_York', reducedMotion: 'reduce'});
    const ny = await nyCtx.newPage(); ny.logs = []; ny.on('pageerror', e => ny.logs.push(e.message));
    await ny.addInitScript(() => { window.EventSource = class {}; });
    await ny.goto(`http://127.0.0.1:${P}/`);
    await show(ny, [gauge(0, {read: cross, worth: {state: 'ready', text: fallbackText, notes: oldOffer.notes, usd: {mid: 2600}, points: 24, through: cross, complete: true}})]);
    await ny.click('#fuel');
    await ny.waitForSelector('.worth');
    ok('default Automatic NY timezone localizes UTC server text to November 24', /Measured over 24 points, through November 24\.$/.test(await ny.textContent('.worth')), await ny.textContent('.worth'));
    ok('no page errors in NY Automatic check', !ny.logs.length, ny.logs.join());
    await nyCtx.close();
  }
  ok('the tower’s log is clean', !s.log, s.log); await Promise.all([stop(s), stop(x)]); await b.close(); fs.rmSync(D, {recursive: true});
})().catch(e => { console.log('FAIL crashed', e.stack.slice(0, 900)); process.exit(1); });
