// Every plane points the way it flies, on slow screens and fast ones. A fast screen moves a plane less from one frame to the next.
const {fs, chromium, exe, ok, wait, D, start, stop} = require('./kit.cjs');
(async () => {
  const P = 4490 + Math.floor(Math.random() * 9), s = await start(P, 'heading'), b = await chromium.launch({executablePath: exe});
  await Promise.all([[60, 1440, 900], [120, 1440, 900], [240, 1440, 900], [120, 390, 844], [60, 320, 640]].map(async ([hz, w, h]) => {
    const p = await b.newPage({viewport: {width: w, height: h}}), logs = []; p.on('pageerror', e => logs.push(e.message));
    // the page's clock, run by hand, so the test doesn't depend on how fast this computer draws
    await p.addInitScript(() => { let q = []; window.requestAnimationFrame = f => q.push(f); let n = 0; window.run = (ms, step) => { for (const end = n + ms; n < end;) { n += step; const l = q; q = []; l.forEach(f => f(n)); } }; });
    await p.goto(`http://127.0.0.1:${P}/`); await wait(700);
    const add = k => p.evaluate(k => { const now = Date.now(), F = (i, s) => ({id: 'h' + i, cs: 'ZZ ' + (100 + i), p: 'x/' + i % 3, n: 'Job ' + i, by: 'A', on: 'Studio', c: '#fff', ph: [[now - 6e5, 'air', 'Took off'], ...(s === 'air' ? [] : [[now - 5e5, s, 'x']])]}); tower.take({now, flights: ['air', 'line', 'check'].flatMap((s, g) => Array.from({length: k}, (_, i) => F(g * 10 + i, s)))}); }, k);
    const look = () => p.evaluate(() => tower.planes().map(o => ({g: o.g, off: Math.abs(Math.round(o.off * 180 / Math.PI))}))), step = 1000 / hz, run = ms => p.evaluate(([a, b]) => run(a, b), [ms, step]), bad = l => l.filter(o => !(o.off < 25)).map(o => ['building', 'waiting', 'checks'][o.g] + ' ' + o.off + '°').join();
    await add(1); let worst = []; await run(3000); for (let i = 0; i < 12; i++) { await run(1500); const l = await look(); if (l.length !== 3) worst.push('missing'); worst.push(bad(l)); } worst = worst.filter(Boolean); ok(`one in each ring, ${hz} frames a second at ${w}`, !worst.length, worst.slice(0, 4).join(' | '));
    await add(6); await run(12000); worst = []; for (let i = 0; i < 8; i++) { await run(1500); worst.push(bad(await look())); } worst = worst.filter(Boolean); ok(`six in each ring, ${hz} frames a second at ${w}`, !worst.length, worst.slice(0, 3).join(' | ')); 
    // held still while you point at one, then sent in to land: compared with where it really goes
    if (w === 1440) {
      const to = await p.evaluate(() => { const c = document.querySelector('#radar canvas').getBoundingClientRect(), o = tower.planes()[0]; return [c.left + o.x, c.top + o.y]; }); await p.mouse.move(...to); const at = () => p.evaluate(() => tower.planes().map(o => ({id: o.id, x: o.x, y: o.y, ang: o.ang, down: o.down})));
      await run(3000); const h0 = await at(); await run(1000); const h1 = await at(), held = h0.every(o => { const n = h1.find(z => z.id === o.id); return n && Math.hypot(n.x - o.x, n.y - o.y) < 1; }), hb = bad(await look()); ok(`held still, ${hz} frames a second`, held && !hb, held ? hb : 'the planes kept moving');
      await p.mouse.move(2, 2); await run(2000);
      await p.evaluate(() => { const now = Date.now(); tower.take({now, flights: [0, 1, 2].map(i => ({id: 'h' + (20 + i), cs: 'ZZ ' + (120 + i), p: 'x/' + (20 + i) % 3, n: 'Job', by: 'A', on: 'Studio', c: '#fff', ph: [[now - 6e5, 'air', 'Took off'], [now - 5e5, 'check', 'x'], [now, 'land', 'Landed']]}))}); });
      let seen = 0, off = []; for (let i = 0; i < 80; i++) { const l0 = await at(); await run(50); const l1 = await at(); for (const o of l0.filter(o => o.down)) { const n = l1.find(z => z.id === o.id); if (!n) continue; seen++; const d = Math.abs(Math.atan2(Math.sin(n.ang - Math.atan2(n.y - o.y, n.x - o.x)), Math.cos(n.ang - Math.atan2(n.y - o.y, n.x - o.x)))) * 180 / Math.PI; if (d > 25) off.push(Math.round(d) + '°'); } }
      ok(`coming in to land, ${hz} frames a second`, seen > 5 && !off.length, `${seen} looks, off by ${off.slice(0, 5)}`);
    }
    ok(`no page errors, ${hz} at ${w}`, !logs.length, logs.join()); await p.close();
  }));
  await stop(s); await b.close(); fs.rmSync(D, {recursive: true});
})().catch(e => { console.log('FAIL crashed', e.stack.slice(0, 600)); process.exit(1); });
