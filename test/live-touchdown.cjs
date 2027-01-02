// A batch of finished flights counts at once. Only flights actually in checks belong on the inner ring.
const {fs, chromium, exe, ok, wait, D, ask, start, stop, done, rep} = require('./kit.cjs');
(async () => {
  const port = 26180, s = await start(port, 'touchdown'), b = await chromium.launch({executablePath: exe});
  try {
    const p = await b.newPage({viewport: {width: 1440, height: 900}}), errors = [];
    p.on('pageerror', e => errors.push(e.message));
    // Read what is actually painted, including the center count, the project-colored pulse and any fading jets.
    await p.addInitScript(() => {
      const raf = window.requestAnimationFrame.bind(window);
      let offset = 0;
      window.requestAnimationFrame = f => raf(t => f(t + offset));
      window.jump = () => new Promise(resolve => { offset += 301000; raf(() => raf(resolve)); });
      const ctx = CanvasRenderingContext2D.prototype;
      for (const method of ['clearRect', 'fillText', 'fill', 'stroke']) {
        const paint = ctx[method];
        ctx[method] = function (...args) {
          if (this.canvas.id === 'cv') {
            if (method === 'clearRect') window.frame = {center: [], jets: 0, rings: []};
            if (method === 'fillText' && this.textAlign === 'center') frame.center.push(args[0]);
            if (method === 'fill' && args[0] instanceof Path2D && this.globalAlpha > 0) frame.jets++;
            if (method === 'stroke' && !frame.center.length && this.lineWidth > 2 && this.strokeStyle === '#27cfb8') frame.rings.push(this.lineWidth);
          }
          return paint.apply(this, args);
        };
      }
    });
    const batch = fn => Array.from({length: 25}, (_, i) => fn(i));
    const landed = batch(i => done(i, 0));
    await ask(port, '127.0.0.2', 'POST', '/report', rep(landed));
    for (let i = 0; i < 50 && JSON.parse((await ask(port, '127.0.0.9', 'GET', '/state'))[1]).flights.length !== 25; i++) await wait(100);
    const look = () => p.evaluate(() => ({...frame, ids: tower.planes().map(o => [o.id, o.g, o.down]),
      buttons: [...document.querySelectorAll('#planes button')].filter(e => e.offsetWidth).map(e => e.dataset.f)}));
    const clear = async (label, n) => {
      const v = await look();
      ok(label, !v.ids.length && !v.buttons.length && !v.jets && v.center.join() === n + ',landed' && !v.rings.length, JSON.stringify(v));
    };
    const open = async reload => {
      if (reload) await p.reload(); else await p.goto(`http://127.0.0.1:${port}/`);
      await p.waitForFunction(() => tower.F.length === 25);
      await wait(300);
      await clear(reload ? 'reload leaves the 25 on the ground' : 'the initial snapshot counts 25 recent landings with no checks', 25);
    };
    await open(false);
    await open(true);
    const now = Date.now(), flight = (i, phase) => ({id: 'f' + i, cs: 'ZZ ' + (100 + i), n: 'Job ' + i, p: 'x/shop', by: 'A', on: 'Studio', c: '#27cfb8',
      ph: [[now - 600000, 'air', 'Took off'], ...(phase ? [[now - 60000, phase, 'Started']] : [])]});
    const finish = (f, at = Date.now()) => ({...f, ph: [...f.ph, [at, 'land', 'Landed']]});
    const send = (flights, extra = {}) => p.evaluate(m => tower.take({now: Date.now(), ...m}), {flights, ...extra});
    const crew = {ready: true, ok: true, key: 'ok', crews: [{name: 'Studio', letter: 'A', stands: [{id: 'runner', gate: 'A1', state: 'free'}]}], line: [], care: [], stats: []};
    const jobs = batch(i => flight(i, i % 2 ? 'line' : null)), check = flight(25, 'check');
    await send([...jobs, check], {all: true, crew});
    await wait(550);
    const finished = jobs.map(f => finish(f, now));
    await send(finished);
    const a = await look();
    await wait(180);
    const z = await look();
    ok('25 live arrivals leave only the real check on the scope and in the hit targets', [a, z].every(v =>
      v.ids.length === 1 && v.ids[0].join() === 'f25,2,false' && v.jets === 1 && v.buttons.join() === 'f25'), JSON.stringify(z));
    ok('the center counts all 25 immediately, names the latest arrival and pulses', [a, z].every(v =>
      v.center[0] === 25 && v.center[1] === finished[0].cs && v.rings.length) && a.rings[0] !== z.rings[0], JSON.stringify([a.center, z.center]));
    if (process.env.SHOTS) await p.screenshot({path: process.env.SHOTS + '/touchdown.png'});
    ok('the header and panel agree', /1 in the air/.test(await p.textContent('#say')) && /Landed today 25/.test(await p.textContent('#panel')));
    const xy = await p.evaluate(() => { const r = document.querySelector('#cv').getBoundingClientRect(), o = tower.planes().find(o => o.id === 'f25'); return [r.x + o.x, r.y + o.y]; });
    await p.mouse.click(...xy);
    ok('the check still opens its flight', /Job 25/.test(await p.textContent('#panel')) && /In checks/.test(await p.textContent('#panel')));
    await p.keyboard.press('Escape');
    await p.click('nav a[href="#terminal"]');
    await p.waitForSelector('#c-say');
    ok('one check can coexist with zero runner jobs', /0 of 1\sgates? in\suse.*Nothing is waiting/.test(await p.textContent('#c-say')));
    await send([finish(check)]);
    await p.click('nav a[href="#tower"]');
    await p.waitForSelector('#cv');
    await clear('returning from Terminal skips arrivals while away', 26);
    await p.setViewportSize({width: 1280, height: 760});
    await wait(200);
    await clear('a resize cannot bring them back', 26);
    await p.click('nav a[href="#board"]');
    await p.waitForSelector('#rows tr');
    ok('the board lists each landing', await p.locator('#rows tr td:nth-child(5) .vh', {hasText: 'Landed'}).count() === 26);
    await p.click('#rows tr[data-f="f0"] button');
    ok('a landed row opens its flight', await p.isVisible('#cv') && /Job 0/.test(await p.textContent('#panel')));
    await clear('opening that flight does not relaunch it', 26);
    await send(jobs, {all: true});
    await wait(500);
    await send(finished, {all: true});
    await clear('a reconnect snapshot replaces active planes without a replay', 25);
    await send(jobs, {all: true});
    await wait(500);
    await send([...finished].reverse());
    const live = await look();
    ok('25 live landings with no check leave no jets', !live.jets && !live.ids.length && !live.buttons.length && live.center[0] === 25 && live.rings.length, JSON.stringify(live));
    ok('tied arrivals show the same callsign in the center and headline', (await p.textContent('#sub')).replaceAll('\u00a0', ' ').includes(live.center[1] + ' landed last'));
    if (process.env.SHOTS) await p.screenshot({path: process.env.SHOTS + '/no-checks.png'});
    await p.waitForFunction(() => !tower.landed, null, {timeout: 6000});
    await send(finished);
    await clear('repeat updates do not restart the touchdown', 25);
    await send([finish(check)]);
    await clear('a flight first seen already landed counts without a replay', 26);
    const checks = batch(i => flight(i, 'check'));
    await send([...checks, check], {all: true});
    await wait(500);
    await send(checks.map((f, i) => finish(f, now + i)));
    const approach = await look();
    ok('when 25 actual checks finish there is one approach and no queue',
      approach.ids.length === 2 && approach.ids.some(([id, g, down]) => id === 'f24' && g === null && down) &&
      approach.buttons.join() === 'f25' && approach.center.join() === '25,ZZ 124', JSON.stringify(approach));
    await p.waitForFunction(() => !tower.planes().some(o => o.down), null, {timeout: 2000});
    const after = await look();
    ok('the jet clears while the callsign is still lit', after.jets === 1 && after.center.join() === '25,ZZ 124', JSON.stringify(after));
    await p.evaluate(() => jump());
    const resumed = await look();
    ok('a long frame gap clears the approach and pulse, keeping the real check',
      resumed.jets === 1 && resumed.ids.length === 1 && resumed.ids[0].join() === 'f25,2,false' && resumed.center.join() === '25,landed', JSON.stringify(resumed));
    await p.emulateMedia({reducedMotion: 'reduce'});
    await send([check], {all: true});
    await send([finish(check)]);
    await clear('reduced motion counts the check immediately and stays still', 1);
    ok('no page errors', !errors.length, errors.join());
  } finally {
    await b.close(); await stop(s); fs.rmSync(D, {recursive: true});
  }
})().catch(e => { console.error(e); process.exit(1); });
