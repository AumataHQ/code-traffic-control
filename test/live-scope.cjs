// The scope's labels, tags, landings and sweep, the header, and the wall display.
const {fs, chromium, exe, ok, wait, D, start, stop} = require('./kit.cjs');
(async () => {
  const P = 4510 + Math.floor(Math.random() * 9), s = await start(P, 'scope'), b = await chromium.launch({executablePath: exe}), M = 6e4, T = (p, q) => p.textContent(q);
  const open = async (w, h, o = {}) => { const p = await (await b.newContext({viewport: {width: w, height: h}, hasTouch: !!o.touch, reducedMotion: o.calm ? 'reduce' : 'no-preference'})).newPage(); p.logs = []; p.on('pageerror', e => p.logs.push(e.message)); await p.goto(`http://127.0.0.1:${P}/${o.hash || ''}`); await wait(700); return p; };
  const F = (i, stage, o = {}) => { const now = Date.now(); return {id: 'f' + i, cs: 'ZZ ' + (100 + i), p: 'x/' + i % 4, n: 'Job ' + i, by: 'A', on: 'Studio', c: ['#7cc7ff', '#ff7ac6', '#27cfb8', '#b8ec5e'][i % 4], due: now + 12.5 * M, first: now + 12.5 * M, late: now + 90 * M, ph: [[now - 10 * M, 'air', 'Took off'], ...(stage === 'air' ? [] : [[now - 5 * M, stage, 'x']])], ...o}; };
  const send = (p, flights) => p.evaluate(f => tower.take({now: Date.now(), flights: f}), flights), mix = (n, o) => Array.from({length: n}, (_, i) => F(i, ['air', 'line', 'check'][i % 3], o)), late = {due: Date.now() - 30 * M, first: Date.now() - 60 * M, late: Date.now() - 45 * M};
  // a tag can't hide another plane, and labels stay off the tags
  const covered = p => p.evaluate(() => { const c = document.querySelector('#cv').getBoundingClientRect(), l = tower.planes(), m = 5 * tower.size, tags = [...document.querySelectorAll('.pl')].filter(e => e.style.display !== 'none' && e.firstChild.textContent).map(e => [e.dataset.f, e.firstChild.getBoundingClientRect()]); return [tags.length, tags.filter(([id, r]) => l.some(o => { const x = c.left + o.x, y = c.top + o.y; return o.id !== id && x > r.left - m && x < r.right + m && y > r.top - m && y < r.bottom + m; })).length, tags.filter(([, r]) => l.some(o => o.name && c.left + o.name[0] < r.right - 2 && c.left + o.name[2] > r.left + 2 && c.top + o.name[1] < r.bottom - 2 && c.top + o.name[3] > r.top + 2)).length, tags.filter(([, r]) => r.left < 0 || r.right > innerWidth).length]; });
  await Promise.all([
    // With reduced motion there is no next animation step to separate survivors
    // when the waiting or checks ring loses its extra lanes.
    ...[[1440, 900], [390, 844]].map(async ([w, h]) => {
      const p = await open(w, h, {calm: true, touch: w === 390});
      const snapshot = flights => p.evaluate(flights => tower.take({now: Date.now(), all: true, flights}), flights);
      const read = () => p.evaluate(() => {
        const planes = tower.planes(), [a, b] = planes;
        return {count: planes.length, overlaps: tower.overlaps().length, threshold: 19 * tower.size,
          gap: Math.hypot(a.x - b.x, a.y - b.y), pair: [a, b].map(o => [o.id, o.x, o.y])};
      });
      for (const stage of ['line', 'check']) {
        const flights = Array.from({length: 100}, (_, i) => F(i, stage, {p: 'acme/app', first: null, due: null, late: null}));
        await snapshot(flights);
        const crowded = await read();
        ok(`${stage} at ${w} starts with 100 separate planes`, crowded.count === 100 && !crowded.overlaps, JSON.stringify(crowded));
        await snapshot(flights.slice(0, 2));
        const two = await read();
        await wait(1500);
        const held = await read();
        ok(`${stage} at ${w} separates the first two immediately and after 1.5s`,
          two.count === 2 && !two.overlaps && !held.overlaps && held.gap >= held.threshold, JSON.stringify({two, held}));
        if (process.env.SHOTS) await p.screenshot({path: `${process.env.SHOTS}/static-${stage}-${w}.png`});
        const [, x, y] = held.pair[1], box = await p.locator('#cv').boundingBox();
        if (w === 390) await p.touchscreen.tap(box.x + x, box.y + y);
        else await p.mouse.click(box.x + x, box.y + y);
        await p.evaluate(() => tower.take({now: Date.now()}));
        await snapshot(flights.slice(0, 2));
        const selected = await p.evaluate(() => tower.sel.id);
        ok(`${stage} at ${w} stays still and keeps the selected flight across heartbeats`,
          selected === flights[1].id && JSON.stringify(two.pair) === JSON.stringify((await read()).pair), selected);
        await p.keyboard.press('Escape');
      }
      ok(`no page errors in reduced motion at ${w}`, !p.logs.length, p.logs.join());
      await p.close();
    }),
    ...[[1440, 900], [390, 844], [1000, 760]].map(async ([w, h]) => { const p = await open(w, h); await send(p, [...mix(7), F(7, 'air', late), F(8, 'line', late)]); await wait(1500); let hid = 0, on = 0, out = 0, least = 9; for (let i = 0; i < 16; i++) { await wait(300); const r = await covered(p); least = Math.min(least, r[0]); hid += r[1]; on += r[2]; out += r[3]; } ok(`tags stay clear of planes and labels at ${w}`, least === 2 && hid <= 2 && on <= 2 && !out, [least, hid, on, out].join()); ok(`no page errors at ${w}`, !p.logs.length, p.logs.join()); await p.close(); }),
    (async () => { // a landing, and a takeoff
      const p = await open(1440, 900); await send(p, mix(6)); await wait(1200); const sw = await p.evaluate(() => tower.sweep); await wait(300); ok('the sweep goes round', await p.evaluate(() => tower.sweep) !== sw); const tall = new Set(); for (let i = 0; i < 8; i++) { tall.add(await p.evaluate(() => document.documentElement.scrollHeight)); await wait(400); } ok('and doesn’t stretch the page as it turns', tall.size === 1, [...tall].join());
      const n = Date.now(); await send(p, [F(2, 'check', {ph: [[n - 9 * M, 'air', 'x'], [n - 5 * M, 'check', 'x'], [n, 'land', 'Landed']]}), F(20, 'air', {ph: [[n, 'air', 'Took off']]})]);
      ok('the center says who landed', await p.waitForFunction(() => tower.landed === 'ZZ 102', null, {timeout: 9000}).then(() => true, () => false)); ok('and then goes back to the count', await p.waitForFunction(() => !tower.landed, null, {timeout: 9000}).then(() => true, () => false)); ok('the new one has a label', await p.waitForFunction(() => tower.planes().find(o => o.id === 'f20')?.name, null, {timeout: 6000}).then(() => true, () => false));
      // a session with many pull requests
      await send(p, [F(3, 'air', {links: Array.from({length: 13}, (_, i) => [1400 + i, `https://github.com/acme/${['x', 'y', 'a-very-long-name-for-a-repository'][i % 3]}/pull/${1400 + i}`])})]); await p.evaluate(() => tower.choose({k: 'flight', id: 'f3'})); await wait(200);
      ok('many pull requests don’t cover the callsign', await p.evaluate(() => { const [a, c] = [...document.querySelectorAll('.sign > *')].map(e => { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect(); }); return a.right <= c.left || a.bottom <= c.top + 4; }), await T(p, '.sign')); ok('and every one is still linked, a line for each project', await p.locator('.prs a').count() === 13 && await p.locator('.prs li').count() === 3 && /13 pull requests/.test(await T(p, '.sign')) && await p.evaluate(() => [...document.querySelectorAll('.prs li')].every(e => { const [a, b] = [...e.children].map(x => x.getBoundingClientRect()); return a.right <= b.left && b.right <= innerWidth; })));
      // one scroll bar, whatever is in the panel
      const bars = () => p.evaluate(() => [...document.querySelectorAll('body *')].filter(e => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.offsetParent && e.tagName !== 'TEXTAREA').map(e => e.id || e.className)); ok('a long panel has no scroll bar of its own', !(await bars()).length && await p.evaluate(() => { const e = document.querySelector('#panel'); return e.scrollHeight <= e.clientHeight + 1; }), (await bars()).join());
      { const q = await open(1440, 700); await send(q, mix(6).map((f, i) => i ? f : {...f, p: 'acme/r7', links: Array.from({length: 30}, (_, k) => [k + 1, `https://github.com/ACME/r${k}/pull/${k + 1}`])})); await q.evaluate(() => tower.choose({k: 'flight', id: 'f0'})); await wait(500); ok('its own project comes first, however GitHub spells it', await q.evaluate(() => document.querySelector('.prs li span').textContent) === 'r7'); await wait(300); const top = () => q.evaluate(() => document.querySelector('#cv').getBoundingClientRect().top); await q.evaluate(() => scrollTo(0, 9999)); await wait(200); ok('the scope stays in view as a long panel scrolls', await q.evaluate(() => scrollY) > 50 && await top() >= 0, `${await q.evaluate(() => scrollY)} ${await top()}`); await q.evaluate(() => tower.choose({k: 'flight', id: 'f1'})); await wait(900); ok('picking a plane starts at the top of its page', await q.evaluate(() => document.querySelector('#panel').getBoundingClientRect().top) >= -1); await q.close(); }
      { const q = await open(1440, 900); await wait(200); ok('a short page doesn’t scroll at all', await q.evaluate(() => document.documentElement.scrollHeight <= innerHeight), await q.evaluate(() => document.documentElement.scrollHeight)); await q.close(); } ok('no page errors', !p.logs.length, p.logs.join()); await p.close(); })(),
    (async () => { // still, for people who ask for less motion
      const p = await open(1440, 900, {calm: true}); await send(p, mix(6)); await wait(400); const at = () => p.evaluate(() => [tower.sweep, document.querySelector('#beam i').style.transform, tower.planes().map(o => [o.x, o.y])]), a = await at(); await wait(700); const z = await at(); ok('with less motion nothing on the scope moves', a[0] === z[0] && a[1] === z[1] && a[2].every((o, i) => Math.hypot(o[0] - z[2][i][0], o[1] - z[2][i][1]) < 1)); ok('and it still has its labels', await p.evaluate(() => tower.planes().filter(o => o.name).length) >= 5); await p.close(); })(),
    (async () => { // the header
      const p = await open(1440, 900); await send(p, mix(6)); await wait(300); ok('the menu counts the planes', await T(p, 'nav a') === 'Tower 6 in the air'); const w = new Set(); for (let i = 0; i < 12; i++) { w.add(await p.evaluate(() => document.querySelector('#clock').getBoundingClientRect().left.toFixed(1))); await wait(200); } ok('the clock doesn’t shift as it ticks', w.size <= 2 && /^\d+:\d\d:\d\d\s[AP]M$/.test(await T(p, '#clock')), [...w].join()); await p.close(); })(),
    (async () => { // the wall display
      const p = await open(1920, 1080, {hash: '#wall'}); const now = Date.now(); await send(p, [...mix(6), F(9, 'air', {ph: [[now - 9 * M, 'air', 'x'], [now - M, 'hold', 'Blue or <b>green</b>?']]})]); await wait(1300);
      ok('the wall shows the scope and nothing else', await p.isVisible('#cv') && !await p.isVisible('#panel') && !await p.isVisible('nav')); ok('and what needs you, with the question', /1 needs you/.test(await T(p, '#say')) && await p.locator('#say .yo').count() === 1 && /ZZ 109 asks: “Blue or <b>green<\/b>\?”/.test(await T(p, '#sub')), await T(p, '#sub'));
      ok('the words are clear of the scope', await p.evaluate(() => { const c = document.querySelector('#base').getBoundingClientRect(), m = document.querySelector('#beam').getBoundingClientRect(), R = document.querySelector('#beam').offsetWidth / 2, x = m.left + m.width / 2, y = c.top + R + 4; return [...document.querySelectorAll('#say span,#sub,#machines b')].every(e => { const g = document.createRange(); g.selectNodeContents(e); return (e.matches('.yo') ? [e.getBoundingClientRect()] : [...g.getClientRects()]).every(r => Math.hypot(Math.max(r.left - x, x - r.right, 0), Math.max(r.top - y, y - r.bottom, 0)) > R - 2); }) && document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight + 2; }));
      await p.screenshot({path: (process.env.SHOTS || D) + '/wall.png'}); await p.keyboard.press('Escape'); await wait(400); ok('Escape leaves it', await p.isVisible('#panel') && await p.isVisible('nav')); await p.keyboard.press('f'); await wait(500); ok('F opens it', await p.evaluate(() => location.hash === '#wall') && !await p.isVisible('#panel')); await p.click('#full'); await wait(500); ok('the button leaves it', await p.evaluate(() => location.hash) === '#tower' && await p.isVisible('#panel')); await p.evaluate(() => { location.hash = 'wall'; }); await wait(300); await p.evaluate(() => { location.hash = 'board'; }); await wait(400); ok('the board isn’t left in wall clothes', await p.isVisible('nav') && await p.isVisible('#v-board')); ok('no page errors on the wall', !p.logs.length, p.logs.join()); await p.close(); })(),
  ]);
  await stop(s); await b.close(); fs.rmSync(D, {recursive: true});
})().catch(e => { console.log('FAIL crashed', e.stack.slice(0, 600)); process.exit(1); });
