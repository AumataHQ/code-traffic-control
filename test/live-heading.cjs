// Every plane points the way it flies, on slow screens and fast ones. A fast screen moves a plane less from one frame to the next.
const {fs, chromium, exe, ok, wait, D, start, stop} = require('./kit.cjs');
const freePort = () => new Promise((resolve, reject) => {
  const server = require('node:net').createServer();
  server.on('error', reject).listen(0, '127.0.0.1', () => {
    const {port} = server.address(); server.close(() => resolve(port));
  });
});
// Run a private stream and frame clock so elapsed time, source age and samples
// are independent. Measure the actual positions, not an internal speed field.
async function airspeedMotion(b, url, width) {
  const p = await b.newPage({viewport: {width, height: width === 390 ? 844 : width === 320 ? 640 : 900}, hasTouch: width <= 390}), errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.addInitScript(() => {
    window.EventSource = class {};
    let clock = 0, next = [];
    const start = Date.now();
    Date.now = () => start + clock;
    window.requestAnimationFrame = callback => next.push(callback);
    window.step = (ms, frame = 50) => {
      for (const end = clock + ms; clock < end;) {
        clock = Math.min(end, clock + frame);
        const callbacks = next; next = [];
        callbacks.forEach(f => f(clock));
      }
    };
  });
  await p.goto(url);
  const results = await p.evaluate(() => {
    window.step(1);
    const pos = () => {
      // The project key can resize the scope as a new fleet appears.
      const beam = document.querySelector('#beam'), radius = parseFloat(beam.style.width) / 2;
      const x = parseFloat(beam.style.left) + radius, y = parseFloat(beam.style.top) + radius;
      return tower.planes().map(o => Math.atan2(o.y - y, o.x - x));
    };
    const travel = (ms, frame) => {
      const start = pos();
      window.step(ms, frame);
      return pos().map((angle, i) => {
        const d = angle - start[i];
        return +(Math.atan2(Math.sin(d), Math.cos(d)) * 64 / (2 * Math.PI) * 1000 / ms).toFixed(4);
      });
    };
    const sample = (tps, age = 0) => ({airspeedSample: {tps, at: Date.now() - age, basis: 'visible'}});
    const flight = (data, i) => ({
      id: 'test' + i, cs: 'AB ' + (100 + i), p: 'test', n: 'Test ' + i, by: 'Agent', on: 'Studio', c: '#fff',
      ph: [[Date.now() - 6e5, 'air', 'Working']], ...data,
    });
    const set = (...list) => tower.take({now: Date.now(), all: true, flights: list.map(flight)});
    const fresh = (...list) => { set(); set(...list); };
    fresh(sample(10), sample(90), {}, {airspeed: 0, speedReason: 'tool'}, {stale: true, ...sample(900)});
    const mixed = travel(3000);
    const before = pos();
    set(sample(160), sample(10), {}, {}, {});
    const displacement = Math.max(...pos().map((v, i) => Math.abs(v - before[i])));
    const first = travel(50), switched = (window.step(2200), travel(1000, 10));
    const angles = pos();
    location.hash = 'board'; window.dispatchEvent(new Event('hashchange'));
    window.step(1000);
    location.hash = 'tower'; window.dispatchEvent(new Event('hashchange'));
    const tab = Math.max(...pos().map((v, i) => Math.abs(v - angles[i])));
    const afterTab = travel(1000);
    fresh({}, {airspeed: 0}, sample(-200), sample('30'), sample(3001), sample(200, -5000));
    const missing = travel(2000);
    fresh(sample(.001), sample(3000), {airspeed: 40}, {airspeed: 0, speedReason: 'tool', ...sample(90)}, {});
    const extremes = travel(2000);
    fresh({airspeed: 90, ...sample(90, 119000)}, {});
    const beforeExpiry = travel(1000);
    window.step(2400);
    const expired = travel(1000);
    fresh(sample(90), {}, {ph: [[Date.now() - 6e4, 'hold', 'Question']], ...sample(3000)});
    const waiting = travel(1000);
    // Trace actual screen distance through the turn, including any change of lane.
    const trace = (seconds, hz, inspect) => {
      const beam = document.querySelector('#beam'), radius = parseFloat(beam.style.width) / 2;
      const cx = parseFloat(beam.style.left) + radius, cy = parseFloat(beam.style.top) + radius;
      let prev = tower.planes(), min = Infinity, worst = 0, backward = 0;
      const px = prev.map(() => 0), angle = prev.map(() => 0);
      for (let i = 0; i < seconds * hz; i++) {
        window.step(1000 / hz, 1000 / hz);
        const current = tower.planes();
        current.forEach((o, j) => {
          const dx = o.x - prev[j].x, dy = o.y - prev[j].y, d = Math.hypot(dx, dy);
          px[j] += d;
          worst = Math.max(worst, d);
          const x = o.x - cx, y = o.y - cy, cross = x * dy - y * dx;
          if (cross < -.001) backward++;
          angle[j] += Math.atan2(cross, x * (x - dx) + y * (y - dy));
          for (let k = 0; k < j; k++) min = Math.min(min, (o.x - current[k].x) ** 2 + (o.y - current[k].y) ** 2);
        });
        if (inspect) inspect(prev, current, i);
        prev = current;
      }
      return {pxS: px.slice(0, 3).map(n => n / seconds), angle: angle.slice(0, 2), min: Math.sqrt(min), threshold: 19 * tower.size, worst, backward, count: prev.length};
    };
    const eta = (minutes, tps) => {
      const start = Date.now() - minutes * 6e4, end = start + 30 * 6e4;
      return {ph: [[start, 'air', 'Working']], first: end, due: end, ...(tps ? sample(tps) : {})};
    };
    fresh(eta(29, 44), eta(2, 40), eta(15));
    const radii = tower.planes().map(o => o.r), speeds = trace(5, 30).pxS;
    fresh(sample(10), sample(3000));
    const pass = trace(40, 30);
    // Both readings converge just as these jets are side by side.
    fresh(sample(10), sample(160));
    window.step(25200, 1000 / 60);
    const pair = tower.planes();
    set(sample(40), sample(40));
    const shift = Math.max(...tower.planes().map((o, i) => Math.hypot(o.x - pair[i].x, o.y - pair[i].y)));
    const equal = trace(3, 60);
    const pool = [10, 160, 40, 90, null, 12, 66, 126, 20, 99, 15, 56, 27, 130, 80, 45];
    const fleet = Array.from({length: 100}, (_, i) => pool[i % pool.length]);
    fresh(...fleet.map(tps => eta(15, tps)));
    const together = trace(2, 60);
    const traffic = () => fleet.map(tps => tps ? sample(tps) : {});
    // Compare noses on the shortest arc, including turns through 360°.
    const degrees = angle => Math.atan2(Math.sin(angle), Math.cos(angle)) * 180 / Math.PI;
    const bearing = o => (degrees(o.ang) + 360) % 360;
    const steering = [];
    for (const hz of innerWidth === 1440 ? [15, 60, 120] : [60]) {
      const frame = 1000 / hz;
      fresh(...traffic().slice(0, 20));
      window.step(1000, frame); // skip initial placement, then hold every speed and ring fixed
      const last = new Map();
      let sharp = 0, nearTraffic = 0, reversals = 0, crossings = 0, peak = 0, travelAtPeak = 0, maxBank = 0;
      const pass = trace(12, hz, (prev, current, i) => {
        current.forEach((o, j) => {
          const a = prev[j], turn = degrees(o.ang - a.ang);
          maxBank = Math.max(maxBank, Math.abs(degrees(o.off)));
          if (Math.abs(bearing(o) - bearing(a)) > 270) crossings++;
          if (Math.abs(turn) > peak) {
            peak = Math.abs(turn);
            travelAtPeak = Math.hypot(o.x - a.x, o.y - a.y);
          }
          if (Math.abs(turn) <= 30) return;
          sharp++;
          if (current.some(q => q !== o && Math.hypot(q.x - o.x, q.y - o.y) < 85 * tower.size)) nearTraffic++;
          const prior = last.get(o.id);
          if (prior && i - prior.i <= hz / 4 && prior.turn * turn < 0) reversals++;
          last.set(o.id, {i, turn});
        });
      });
      // Repainting the same state must not snap a banking jet back to tangent.
      let banked = tower.planes();
      for (let i = 0; i < 3 * hz && !banked.some(o => Math.abs(degrees(o.off)) > 5); i++) {
        window.step(frame, frame);
        banked = tower.planes();
      }
      tower.take({now: Date.now()});
      const repaint = Math.max(...tower.planes().map((o, i) => Math.abs(degrees(o.ang - banked[i].ang))));
      const bank = Math.max(...banked.map(o => Math.abs(degrees(o.off))));
      steering.push({hz, crossings, sharp, nearTraffic, reversals, peak, travelAtPeak, repaint, bank, maxBank,
        gap: pass.min / tower.size, count: pass.count, speeds: pass.pxS});
    }
    // The first frame may turn straight onto a new course. Keep watching
    // through ring entry, which can come well after the initial response.
    const transfers = [];
    for (const [from, stage, group] of [['air', 'line', 1], ['line', 'check', 2], ['check', 'air', 0], ['line', 'air', 0], ['takeoff', 'air', 0]]) {
      const launch = from === 'takeoff';
      fresh({...sample(40), ph: [[Date.now() - 6e5, launch ? 'line' : from, 'Working']]});
      window.step(4000, 1000 / 60);
      // A live addition starts outside the scope. A snapshot skips takeoff.
      const jet = flight({...sample(40), ph: [[Date.now(), stage, 'Working']]}, launch ? 1 : 0);
      tower.take({now: Date.now(), flights: [jet]});
      const position = () => tower.planes().find(o => o.id === jet.id);
      let prev = position(), error = 0, settledError = 0, changed = false, peak = 0, frame = 0;
      const start = prev.r;
      for (let i = 1; i <= 4 * 60; i++) {
        window.step(1000 / 60);
        const o = position(), turn = Math.abs(degrees(o.ang - prev.ang));
        const course = Math.atan2(o.y - prev.y, o.x - prev.x), off = Math.abs(degrees(o.ang - course));
        if (i >= 6 && i <= 18) error = Math.max(error, off);
        if (i > 3 * 60) settledError = Math.max(settledError, off);
        if (i === 18) changed = o.g === group && (group || launch ? o.r < start : o.r > start);
        if (i > 1 && turn > peak) { peak = turn; frame = i; }
        prev = o;
      }
      transfers.push({from, stage, changed, error, settledError, start, end: prev.r, peak, frame});
    }
    // A busy Checks ring shrinks the icons. When it clears, the usable
    // edge moves past two settled Building jets that are near their ETA.
    fresh(eta(29.75, 10), eta(29.75, 40), ...Array.from({length: 70}, () => ({ph: [[Date.now() - 6e5, 'check', 'Working']]})));
    window.step(4000, 1000 / 60);
    const crowded = tower.size, checks = tower.planes().filter(o => o.g === 2);
    let settled = tower.planes().filter(o => o.g === 0), peak = 0, frame = 0;
    tower.take({now: Date.now(), gone: checks.map(o => o.id)});
    for (let i = 0; i <= 4 * 60; i++) {
      if (i) window.step(1000 / 60);
      const current = tower.planes();
      current.forEach(o => {
        const prev = settled.find(p => p.id === o.id);
        const turn = Math.abs(degrees(o.ang - prev.ang));
        if (turn > peak) { peak = turn; frame = i; }
      });
      settled = current;
    }
    const churn = {crowded, clear: tower.size, count: settled.length, peak, frame};
    fresh(...traffic());
    const dense = trace(65, 60);
    window.startPass = n => {
      set(); window.step(3000); // let the hover pause clear
      set(...(n === 2 ? [sample(10), sample(160)] : traffic()));
      window.step(n === 2 ? 25400 : 8700, 1000 / 60);
      document.querySelector('#cv').scrollIntoView({block: 'center', behavior: 'instant'});
    };
    return {mixed, displacement, first, switched, tab, afterTab, missing, extremes, beforeExpiry, expired, waiting, radii, speeds, pass, shift, equal, together, dense, steering, transfers, churn};
  });
  const near = (a, b) => a.length === b.length && b.every((v, i) => Math.abs(a[i] - v) < .01);
  const {mixed, displacement, first, switched, tab, afterTab, missing, extremes, beforeExpiry, expired, waiting, radii, speeds, pass, shift, equal, together, dense} = results;
  ok('3s of angular travel relative to nominal: slow, fast, unknown, tool without sample and stale', near(mixed, [.55, 1.5, 1.025, 1.025, 1.025]), mixed.join());
  ok('an in-flight update preserves position and eases to the new speed', displacement < 1e-8 && first[0] > .55 && first[0] < .8 && near(switched.slice(0, 2), [1.8, .55]), JSON.stringify({displacement, first, switched}));
  ok('returning from the Board keeps motion and phase', tab < 1e-8 && near(afterTab, switched), JSON.stringify({tab, afterTab}));
  ok('all missing, zero, malformed or future readings use nominal motion', near(missing, [1, 1, 1, 1, 1, 1]), missing.join());
  ok('bounded extremes, legacy, latest tool sample and their mean', near(extremes, [.55, 1.8, 1, 1.5, 1.2125]), extremes.join());
  ok('expiry removes the reading and its contribution to the average even with a legacy mirror', near(beforeExpiry, [1.5, 1.5]) && near(expired, [1, 1]), JSON.stringify({beforeExpiry, expired}));
  ok('waiting stays in its original 50s orbit and does not influence active planes', near(waiting, [1.5, 1.5, 64 / 50]), waiting.join());
  const [fast, slow, unknown] = speeds;
  ok(`44 tok/s covers more pixels than 40 tok/s even on the inner orbit at ${width}px, unknown moves at the mean`,
    radii[0] < radii[2] && radii[2] < radii[1] && Math.abs(fast / slow - Math.sqrt(44 / 40)) < .002 &&
    Math.abs(unknown - (fast + slow) / 2) < .01, JSON.stringify({radii, speeds}));
  ok(`40s at ${width} includes an overtake without overlap, reversal or a jump`,
    pass.angle[1] - pass.angle[0] > Math.PI && Math.abs(pass.pxS[0] / pass.pxS[1] - .55 / 1.8) < .005 &&
    pass.min >= pass.threshold && !pass.backward && pass.worst < 3, JSON.stringify(pass));
  ok(`matching speeds mid-pass at ${width}px preserves position and clearance`,
    shift < .001 && equal.min >= equal.threshold && !equal.backward, JSON.stringify({shift, equal}));
  ok(`100 simultaneous departures with the same ETA start in separate lanes at ${width}px`,
    together.count === 100 && together.min >= together.threshold, JSON.stringify(together));
  ok(`100 mixed speeds stay separated and move continuously for 65s at 60 Hz and ${width}px`,
    dense.count === 100 && dense.min >= dense.threshold && dense.worst < 2 && !dense.backward, JSON.stringify(dense));
  for (const s of results.steering) {
    const at = `${s.hz} Hz at ${width}px`;
    ok(`20 mixed-speed jets pass closely and cross 0° without overlap, ${at}`,
      s.count === 20 && s.gap >= 19 && s.gap < 40 && s.crossings > 0 && s.speeds[0] < s.speeds[2] && s.speeds[2] < s.speeds[1], JSON.stringify(s));
    ok(`cruising noses avoid repeated turns over 30° or abrupt reversals, ${at}`,
      s.sharp < 2 && s.peak < 45 && s.maxBank < 90, JSON.stringify(s));
    ok(`a zero-time heartbeat preserves the heading during a bank, ${at}`, s.bank > 5 && s.repaint < .1, JSON.stringify(s));
  }
  for (const t of results.transfers) {
    const route = `${t.from} to ${t.stage} at ${width}px`;
    ok(`${route} faces the new course within 100ms`, t.changed && t.error < 25, JSON.stringify(t));
    ok(`${route} settles without a sudden turn over 4s at 60 Hz`,
      t.peak < 30 && t.settledError < 25 && (t.from !== 'takeoff' || t.start > 1) && (t.stage !== 'air' || (t.end > .67 && t.end < 1)), JSON.stringify(t));
  }
  const {churn} = results;
  ok(`settled Building jets keep steering smoothly as Checks clears at ${width}px`,
    churn.count === 2 && churn.clear > churn.crowded && churn.peak < 30, JSON.stringify(churn));
  const target = await p.evaluate(() => {
    const rect = document.querySelector('#cv').getBoundingClientRect(), planes = tower.planes();
    const o = planes.find(o => o.y + rect.top > 0 && o.y + rect.top < innerHeight && planes.some(q => q !== o && Math.hypot(q.x - o.x, q.y - o.y) < 30 * tower.size));
    return {id: o.id, x: rect.left + o.x, y: rect.top + o.y};
  });
  if (width <= 390) await p.touchscreen.tap(target.x, target.y);
  else await p.mouse.click(target.x, target.y);
  ok(`select the intended plane in a close pair at ${width}px`, await p.evaluate(id => tower.sel.id === id, target.id));
  await p.keyboard.press('Escape');
  // Opening a detail scrolls to the panel on phones. Cancel that scroll
  // before aiming at the same canvas pixel for the hover check.
  await p.evaluate(() => scrollTo({top: 0, behavior: 'instant'}));
  await p.mouse.move(target.x, target.y);
  const held = await p.evaluate(() => {
    window.step(3000);
    const planes = tower.planes();
    window.step(3000);
    const moved = Math.max(...tower.planes().map((o, i) => Math.hypot(o.x - planes[i].x, o.y - planes[i].y)));
    return {moved, overlaps: tower.overlaps().length};
  });
  ok(`pausing the crowd keeps passing lanes separate at ${width}px`, held.moved < .01 && !held.overlaps, JSON.stringify(held));
  await resizeDuringPass(p, width);
  await p.emulateMedia({reducedMotion: 'reduce'});
  const still = await p.evaluate(() => {
    window.step(100);
    const read = () => JSON.stringify(tower.planes().map(o => [o.x, o.y]));
    const a = read(); window.step(4000);
    return a === read();
  });
  ok('mixed speeds remain still under reduced motion', still);
  ok('no page errors during airspeed changes', !errors.length, errors.join());
  await p.close();
}
// No animation frame may rescue a bad layout between a resize and a click.
async function resizeDuringPass(p, width) {
  const original = p.viewportSize(), resized = width === 1440 ? {width, height: 898} : {...original, width: width + 3};
  const read = () => p.evaluate(() => {
    const rect = document.querySelector('#cv').getBoundingClientRect(), planes = tower.planes();
    let min = Infinity, target;
    for (let i = 0; i < planes.length; i++) for (let j = 0; j < i; j++) {
      const a = planes[i], b = planes[j], d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d < min) { min = d; target = a; }
    }
    return {min, threshold: 19 * tower.size, diameter: document.querySelector('#beam').style.width,
      id: target.id, x: rect.left + target.x, y: rect.top + target.y};
  });
  const resize = async size => {
    const {diameter} = await read();
    await p.setViewportSize(size);
    await p.waitForFunction(d => document.querySelector('#beam').style.width !== d, diameter, {polling: 20, timeout: 3000});
    return read();
  };
  for (const count of [2, 100]) {
    await p.mouse.move(1, 1);
    await p.evaluate(n => window.startPass(n), count);
    const near = await read();
    await p.mouse.move(near.x, near.y);
    await p.evaluate(() => window.step(3000));
    const before = await read();
    if (width === 1440 && count === 100) {
      await p.mouse.move(before.x, before.y);
      const toggle = async wall => {
        await p.keyboard.press('f');
        await p.waitForFunction(on => document.documentElement.classList.contains('wall') === on, wall, {polling: 20, timeout: 3000});
        return read();
      };
      const wall = await toggle(true), back = await toggle(false);
      // Press at the original coordinates without sending another pointermove.
      await p.mouse.down(); await p.mouse.up();
      const selected = await p.evaluate(() => tower.sel.id);
      ok('F twice keeps a paused fleet clear and a stationary click opens the original flight',
        wall.diameter !== before.diameter && wall.min >= wall.threshold && back.min >= back.threshold && selected === before.id,
        JSON.stringify({before, wall, back, selected}));
      await p.keyboard.press('Escape');
    }
    const after = await resize(resized);
    ok(`resize preserves an active pass at ${width}px with ${count} flights before animation resumes`,
      before.min >= before.threshold && after.min >= after.threshold, JSON.stringify({before, after}));
    await p.emulateMedia({reducedMotion: 'reduce'});
    await p.evaluate(() => window.step(100));
    const frozen = await read();
    ok(`enabling reduced motion mid-pass at ${width}px freezes the closest pair of ${count} in place`,
      frozen.id === after.id && Math.hypot(frozen.x - after.x, frozen.y - after.y) < .01 && frozen.min >= frozen.threshold);
    if (width === 1440 && count === 100) {
      const phone = await resize({width: 320, height: 640});
      ok('shrinking a frozen desktop fleet to phone size immediately clears all hit targets',
        phone.min >= phone.threshold, JSON.stringify(phone));
    }
    const back = await resize(original);
    await p.evaluate(() => window.step(2000));
    const still = await read();
    if (width <= 390) await p.touchscreen.tap(still.x, still.y);
    else await p.mouse.click(still.x, still.y);
    const selected = await p.evaluate(() => tower.sel.id);
    ok(`reduced motion keeps ${count} flights separate and selectable after resizing at ${width}px`,
      back.min >= back.threshold && still.min >= still.threshold && Math.abs(still.min - back.min) < .001 && selected === still.id,
      JSON.stringify({back, still, selected}));
    await p.keyboard.press('Escape');
    await p.emulateMedia({reducedMotion: 'no-preference'});
  }
  await p.mouse.move(1, 1);
}
(async () => {
  const P = await freePort(), s = await start(P, 'heading'), b = await chromium.launch({executablePath: exe});
  for (const width of [1440, 390, 320]) await airspeedMotion(b, `http://127.0.0.1:${P}/`, width);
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
