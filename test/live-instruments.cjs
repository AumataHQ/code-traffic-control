// Synthetic airspeed and elevation estimates, drawn over a private copy of the tower. No real data, no live services.
const {fs, chromium, exe, ok, wait, D, start, stop} = require('./kit.cjs');
const freePort = () => new Promise((resolve, reject) => {
  const server = require('node:net').createServer();
  server.on('error', reject).listen(0, '127.0.0.1', () => {
    const {port} = server.address(); server.close(() => resolve(port));
  });
});
const SHOTS = process.env.SHOTS || D;
const now = Date.now(), mins = m => new Date(now - m * 6e4).toISOString();
const flight = (i, state, more = {}) => ({id: 'i' + i, cs: 'GH ' + (100 + i), n: 'Job ' + i, title: 'Job ' + i, on: 'Studio', by: 'Gemini 4 Neon', c: '#27cfb8', project: 'P', repo: 'acme/shop', app: 'codex', via: 't3', url: 'https://app.t3.codes/threads/x/' + i, ask: null, prs: [],
  runs: [{n: 1, status: 'running', asked: mins(10), started: mins(10), done: null, model: 'gemini-4-neon'}],
  ph: [[now - 600000, 'air', 'Took off'], ...(state === 'check' || state === 'land' ? [[now - 300000, 'check', 'Started']] : []), ...(state === 'land' ? [[now - 1000, 'land', 'Landed']] : []),
    ...(state === 'hold' ? [[now - 2000, 'hold', 'Stopped to ask you']] : [])], ...more});
const report = jobs => ({v: 1, ok: true, jobs});
(async () => {
  const P = await freePort(), U = `http://127.0.0.1:${P}/`;
  const s = await start(P, 'instruments'), b = await chromium.launch({executablePath: exe});
  const errors = [], shot = (p, name) => p.screenshot({path: `${SHOTS}/instruments-${name}.png`});
  const open = async (w, h, o = {}) => {
    const c = await b.newContext({viewport: {width: w, height: h}, reducedMotion: 'reduce', hasTouch: !!o.touch});
    const p = await c.newPage(); p.setDefaultTimeout(7000);
    if (o.time) await p.clock.setFixedTime(o.time);
    await p.route('**/*', r => r.request().url().startsWith(U) ? r.continue() : r.fulfill({status: 204, body: ''}));
    p.on('pageerror', e => errors.push(e.message));
    const state = {view: o.fx || {now: Date.now(), all: true, fields: {}, flights: []}};
    // Mock the tower's responses, adding the new optional flight fields the parallel server branch sends.
    const withFields = flights => (flights || []).map(f => ({...f, ...(state.view.fields?.[f.id] || {})}));
    await p.route(U + '*', async r => {
      const q = r.request(), path = new URL(q.url()).pathname;
      if (path === '/live') {
        const body = `retry: 600000\ndata: ${JSON.stringify({...state.view, now: o.time || Date.now(), all: true, flights: withFields(state.view.flights)})}\n\n`;
        return r.fulfill({status: 200, contentType: 'text/event-stream', headers: {'cache-control': 'no-cache'}, body});
      }
      return r.continue();
    });
    await p.addInitScript(() => {
      // The one-event fixture ends immediately. Keep its connection open
      // from the page's perspective until a test explicitly drops it.
      window.EventSource = class extends EventSource {
        constructor(url) { super(url); this.addEventListener('error', event => event.stopImmediatePropagation()); }
      };
      const ctx = CanvasRenderingContext2D.prototype, fill = ctx.fillText; window.frameWords = [];
      ctx.fillText = function (...a) {
        if (this.canvas.id === 'cv' && this.textAlign !== 'center' && typeof a[0] === 'string') window.frameWords.push({text: a[0], x: a[1], y: a[2], align: this.textAlign, font: this.font, alpha: this.globalAlpha});
        return fill.apply(this, a);
      };
    });
    p.set = async (view) => { state.view = {now: Date.now(), all: true, ...view}; await p.evaluate(v => tower.take({now: Date.now(), all: true, ...v}), state.view); await wait(350); };
    await p.goto(U + (o.hash || '')); await p.waitForFunction(() => window.tower && tower.F.length > 0); await wait(900);
    return p;
  };
  const read = p => p.evaluate(async () => { window.frameWords = []; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return window.frameWords; });
  const texts = async p => (await read(p)).map(x => x.text);
  const boxes = p => p.evaluate(async () => {
    // Measure one paint. Consecutive frames can put the same callsign at two different positions.
    await new Promise(r => requestAnimationFrame(() => { window.frameWords = []; requestAnimationFrame(r); }));
    const c = document.createElement('canvas').getContext('2d'), cv = document.querySelector('#cv');
    const seen = new Map();
    for (const w of window.frameWords) {
      const k = [w.text, Math.round(w.x), Math.round(w.y), w.align, w.font].join('|');
      if (seen.has(k)) continue;
      c.font = w.font; const width = c.measureText(w.text).width, h = parseFloat(w.font.match(/([\d.]+)px/)[1]) * 1.24;
      const l = w.align === 'right' ? w.x - width : w.x;
      seen.set(k, {text: w.text, l, r: l + width, t: w.y - h / 2, b: w.y + h / 2});
    }
    return {words: [...seen.values()], canvas: {l: 0, t: 0, r: cv.clientWidth, b: cv.clientHeight}, finite: Number.isFinite(cv.clientWidth) && cv.clientWidth > 100 && Number.isFinite(cv.clientHeight) && cv.clientHeight > 100};
  });
  const fieldsFor = list => Object.fromEntries(list.map(f => [f.id, Object.fromEntries(Object.entries({airspeed: f.airspeed, linesChanged: f.linesChanged, speedReason: f.speedReason, speedBasis: f.speedBasis, ...(f.stale ? {stale: true} : {})}).filter(([, v]) => v !== undefined))]));
  const all = (p, list) => p.set({fields: fieldsFor(list), flights: list});
  const detail = (p, id) => p.evaluate(async id => { tower.choose({k: 'flight', id}); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return document.querySelector('#panel').innerText; }, id);
  try {
    ok('the private tower takes synthetic old-reporter data', (await (await fetch(U + 'report', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(report([flight(7, 'air')]))})).status) === 200);
    const f1 = flight(1, 'air', {airspeed: 62, linesChanged: 420, due: now + 600000, first: now + 1200000}),
      f2 = flight(2, 'air', {airspeed: 0, linesChanged: 0, speedReason: 'tests'}), f3 = flight(3, 'air', {airspeed: 18, linesChanged: null}),
      f4 = flight(4, 'hold', {airspeed: 0, speedReason: 'waiting'}), f5 = flight(5, 'air', {airspeed: 0, linesChanged: 31, speedReason: 'idle'}),
      f6 = flight(6, 'air', {airspeed: null, linesChanged: 7}), old = flight(7, 'air', {due: now + 5e5, first: now + 9e5}),
      f8 = flight(8, 'air', {airspeed: 0, speedReason: 'tool'}), f9 = flight(9, 'air', {airspeed: 0});
    const base = [f1, f2, f3, f5, old];

    // These readings come straight from the wire fixture. Only the measurement
    // carries an age. A fresh machine report must not make it new again.
    const measured = (i, name, basis, tps, age, extra = {}) => flight(i, 'air', {
      n: name, p: 'acme/shop', airspeedSample: {basis, tps, at: now - age}, ...extra,
    });
    const samples = [
      measured(10, 'Update checkout totals', 'stream', 96, 2000, {airspeed: 12, linesChanged: 21}),
      measured(11, 'Simplify receipt emails', 'visible', 48.5, 23000),
      measured(12, 'Index product names', 'reply', 32, 34000),
      measured(13, 'Test the shipping form', 'decode', 64, 4000, {airspeed: 0, speedReason: 'tool'}),
      measured(14, 'Check stock levels', 'recent', 15, 67000, {airspeed: 15}),
      measured(15, 'Refresh the order history', 'turn', 25, 20000),
      flight(16, 'air', {n: 'Review cart changes', p: 'acme/shop'}),
    ];
    const source = heard => ({machines: [{name: 'Studio', ok: true, heard}], github: {ok: true}});
    const fx = {flights: samples, ...source(now)};
    const live = await open(1440, 900, {fx, time: now});
    const speed = p => p.locator('#panel .ai').innerText();
    const advance = async (p, ms) => { await p.clock.setFixedTime(now + ms); await read(p); };
    const board = async p => { await p.getByRole('link', {name: 'Board', exact: true}).click(); await p.locator('#rows tr').first().waitFor(); };
    const row = (p, id) => p.locator('#rows tr[data-f="i' + id + '"]');
    const labels = await texts(live);
    ok('radar distinguishes live, measured and estimated output with age', labels.includes('96 tok/s · Live · 210 ft') &&
      labels.includes('48.5 tok/s · 23s ago') && labels.includes('≈32 tok/s · 34s ago'), [...new Set(labels)].join(' | '));
    await shot(live, 'samples');
    const clickPlane = async (p, id) => {
      const xy = await p.evaluate(id => {
        const o = tower.planes().find(o => o.id === id), r = document.querySelector('#cv').getBoundingClientRect();
        return [r.left + o.x, r.top + o.y];
      }, 'i' + id);
      await p.mouse.click(...xy);
    };
    await clickPlane(live, 10);
    ok('pointer opens the live reading instead of the legacy number', /96 tok\/s · Live/.test(await speed(live)) && !(await speed(live)).includes('12 tok/s'));
    await shot(live, 'live-detail');
    await advance(live, 13000);
    ok('a stream remains live at exactly 15 seconds', (await speed(live)).includes('Live'));
    await advance(live, 13001);
    ok('a stream expires locally after 15 seconds without reviving a positive legacy speed', (await speed(live)) === 'Not known');
    await live.keyboard.press('Escape'); await board(live);
    const status = await live.locator('.board-speed').allInnerTexts();
    ok('the Board has one reading per job, preserves tools and leaves absent data empty',
      status[0] === '' && status[3] === 'Running a tool · 64 tok/s · 17s ago' && status[4] === '≈15 tok/s · 80s ago' &&
      status[5] === '≈25 tok/s · 33s ago' && status[6] === '' && status.every(x => !x.includes('Live')), status.join(' | '));
    await shot(live, 'board');
    await row(live, 13).locator('button').focus(); await live.keyboard.press('Enter');
    ok('keyboard opens the tool state with the last completed decode, never live', /Running a tool\s+Last reading 64 tok\/s · 17s ago\. Timed from first to last token\./.test(await speed(live)));
    await shot(live, 'tool-detail');
    for (const [i, text] of [[11, 'Timed visible output.'], [12, 'Estimated over the last reply.'], [14, 'Estimated from recent replies.'], [15, 'Estimated over the whole turn.'], [16, 'Not known']]) {
      await detail(live, 'i' + i);
      const d = await speed(live);
      ok('detail names the basis for ' + i, d.includes(text) && !d.includes('Live') && d.includes('≈') === [12, 14, 15].includes(i), d);
    }
    await advance(live, 45000); await detail(live, 'i11');
    ok('a source at 45 seconds still has a reading', (await speed(live)).includes('48.5 tok/s'));
    await advance(live, 45001);
    ok('the source cutoff hides the detail without a new message', (await speed(live)).startsWith('No reading'));
    await board(live);
    ok('quiet sources leave no readings on the Board', (await live.locator('.board-speed').allInnerTexts()).every(x => !x));
    await live.evaluate(m => tower.take({now: Date.now(), ...m}), source(now + 45001));
    await advance(live, 53000);
    ok('a fresh heartbeat preserves the true sample age through 120s', (await row(live, 14).innerText()).includes('≈15 tok/s · 120s ago'));
    await advance(live, 53001);
    ok('after 120s the timed sample and its legacy mirror vanish without a new response', !(await row(live, 14).innerText()).includes('tok/s'));
    const bad = [{tps: 0}, {tps: '10'}, {tps: 3001}, {basis: 'toString'}, {basis: ['stream']}, {at: now + .5}, {at: now + 60000}, {at: now - 121000}];
    const invalid = bad.map((fields, i) => flight(40 + i, 'air', {airspeedSample: {...samples[0].airspeedSample, ...fields}}));
    await live.set({now: now + 53001, flights: invalid, ...source(now + 53001)});
    ok('malformed, future and expired samples never produce Board numbers', (await live.locator('.board-speed').allInnerTexts()).every(x => !x));
    await live.close();
    for (const width of [320, 390]) {
      const p = await open(width, width === 390 ? 844 : 640, {touch: true, fx, time: now});
      const fits = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      await shot(p, 'samples-' + width);
      await board(p);
      ok('phone ' + width + ' shows actual speeds on the Board', await fits() && (await row(p, 13).innerText()).includes('Running a tool · 64 tok/s · 4s ago'));
      await shot(p, 'board-' + width);
      await row(p, 13).locator('button').tap();
      ok('phone ' + width + ' opens the tool reading by touch', await fits() && (await speed(p)).includes('Last reading 64 tok/s · 4s ago'));
      await shot(p, 'tool-detail-' + width);
      await p.reload(); await p.waitForFunction(() => window.tower?.F.length === 7);
      await board(p);
      ok('phone ' + width + ' reload restores the measured values and keeps unknowns empty', (await row(p, 11).innerText()).includes('48.5 tok/s · 23s ago') && !(await row(p, 16).innerText()).includes('tok/s'));
      await p.close();
    }

    // Desktop: the second line on the radar label, under the callsign.
    const desk = await open(1440, 900, {fx: {fields: fieldsFor(base), flights: base}});
    await wait(400); let w = await texts(desk);
    ok('desktop radar label shows speed and height under the callsign', w.includes('≈62 tok/s · age N/A · 4,200 ft'), w.filter(x => /tok|ft/.test(x)).join(' | '));
    {
      // The instrument sits on the line under the callsign, inside the same tag's collision box.
      const rows = await desk.evaluate(async () => {
        window.frameWords = []; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const out = new Map();
        for (const w of window.frameWords) {
          if (!w.text || /^\d+$/.test(w.text)) continue;
          const k = w.x.toFixed(1) + '|' + w.align; if (!out.has(k)) out.set(k, []); out.get(k).push(w);
        }
        const lab = [];
        for (const ws of out.values()) {
          const call = ws.find(w => /^GH \d+$/.test(w.text)), inst = ws.find(w => /tok\/s/.test(w.text)), eta = ws.find(w => /min$/.test(w.text));
          if (call) lab.push({cs: call.text, call: call.y, eta: eta?.y ?? null, inst: inst?.y ?? null});
        }
        return lab;
      });
      const a = rows.find(x => x.cs === 'GH 101'), b = rows.find(x => x.cs === 'GH 103'), c = rows.find(x => x.cs === 'GH 107');
      const lh = 13 * 1.24;
      ok('ETA label draws callsign, ETA then the instrument, each one line apart', !!a && Math.abs(a.eta - a.call - lh) < 0.6 && Math.abs(a.inst - a.eta - lh) < 0.6, JSON.stringify({a, lh}));
      ok('no-ETA label draws the instrument directly under the callsign with no blank line', !!b && b.eta === null && Math.abs(b.inst - b.call - lh) < 0.6, JSON.stringify({b, lh}));
      ok('a label with no instruments keeps its callsign and ETA spacing', !!c && c.inst === null && Math.abs(c.eta - c.call - lh) < 0.6, JSON.stringify({c}));
      // The painted no-ETA tag uses the plane's own callsign and centres the instrument one line inside the placed tag box.
      const check = await desk.evaluate(async () => {
        window.frameWords = []; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const list = tower.planes(), p = list.find(o => o.id === 'i3'), b = window.frameWords;
        const cs = [...b].reverse().find(w => w.text === p.cs), all = b.filter(w => w.text === p.cs && w.align === cs.align); const inst = b.find(w => /tok\/s/.test(w.text) && Math.abs(w.x - cs.x) < 0.01 && w.align === cs.align && w.y > cs.y);
        if (!cs || !inst) return {cs: p.cs, ok: false, c: cs && cs.text, inst: inst && inst.text};
        const c = document.createElement('canvas').getContext('2d'); c.font = inst.font; const iw = c.measureText(inst.text).width, left = inst.align === 'right' ? inst.x - iw : inst.x;
        const lh = 13 * 1.24, box = p.name;
        const x0 = Math.min(left, inst.x), x1 = Math.max(left + iw, inst.x);
        const hits = false;
        const covered = !Array.isArray(box) || (box[0] <= x0 && x1 <= box[2] && box[1] <= inst.y - 7 && inst.y + 7 <= box[3]);
        return {cs: p.cs, ok: Math.abs(inst.y - cs.y - lh) < 0.6 && iw > 0, left, iw, inst: inst.y, csY: cs.y, lh, csFont: cs.font, instFont: inst.font};
      });
      const placed = await desk.evaluate(() => tower.planes().find(o => o.id === 'i3').name);
      ok('the no-ETA tag uses its own callsign and its instrument stays inside its collision box', check.ok && Array.isArray(placed) && placed[0] !== undefined && Math.abs(check.left + check.iw - (placed[2] - 7)) < 1 && check.inst - 7 >= placed[1] && check.inst + 7 <= placed[3] && Math.abs(placed[3] - placed[1] - 13 * 1.24 * 2) < 0.2, JSON.stringify({check, placed}));
    }
    ok('zero speed shows 0 tok/s; a reported zero height is 0 ft, and 31 lines is 310 ft', w.includes('0 tok/s · 0 ft') && w.includes('0 tok/s · 310 ft'), w.filter(x => /tok|ft/.test(x)).join(' | '));
    ok('only known values show; unknown height is not drawn', w.includes('≈18 tok/s · age N/A') && w.includes('0 tok/s · 0 ft') && w.includes('0 tok/s · 310 ft') && w.every(t => !/(?:^| · )0 ft$/.test(t) || t === '0 tok/s · 0 ft'), w.filter(x => /tok|ft/.test(x)).join(' | '));
    {
      const oldOnly = await open(1440, 900, {fx: {fields: {}, flights: [old]}});
      const ow = await texts(oldOnly);
      ok('an old reporter gets callsign and ETA only, no instruments text', ow.includes('GH 107') && ow.some(t => /min$/.test(t)) && !ow.some(t => /tok\/s|\bft\b/.test(t)), ow.join(' | '));
      await oldOnly.close();
    }
    {
      const {words, canvas, finite} = await boxes(desk);
      const labels = words.filter(w => /tok\/s|\bft$|min$|^GH /.test(w.text) && !/^\d+$/.test(w.text));
      const overlaps = labels.flatMap((a, i) => labels.slice(i + 1).filter(b => a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1).map(b => a.text + ' × ' + b.text));
      const clipped = labels.filter(w => w.l < canvas.l - 1 || w.r > canvas.r + 1 || w.t < canvas.t - 1 || w.b > canvas.b + 1).map(w => w.text);
      ok('desktop instrument labels stay inside the scope and clear of other labels', finite && labels.length >= 10 && !overlaps.length && !clipped.length, JSON.stringify({finite, overlaps, clipped, n: labels.length}));
    }
    {
      const seen = [];
      for (let i = 0; i < 6; i++) { seen.push((await texts(desk)).filter(t => /tok\/s/.test(t)).length); await wait(120); }
      ok('the instrument line stays steady from frame to frame', seen.every(n => n === seen[0]) && seen[0] > 0, seen.join());
    }
    await shot(desk, 'desktop');

    // Detail on desktop.
    let d = await detail(desk, 'i1');
    ok('detail shows Airspeed and Elevation in plain terms', /Airspeed\s*≈62 tok\/s\s*Estimated from recent replies\./.test(d) && /Elevation\s*4,200 ft\s*420 lines changed at 10 feet per line\./.test(d) && !/progress|branch size|Branch size/i.test(d), d.slice(0, 500));
    d = await detail(desk, 'i2');
    ok('detail explains a zero speed reason without a measurement explanation', /Airspeed\s*0 tok\/s \(running tests\)\s*Elevation/.test(d) && !/Estimated|Measured|Reported/.test(d) && d.match(/running tests/g).length === 1 && /Elevation\s*0 ft\s*0 lines changed at 10 feet per line\./.test(d), d.slice(0, 500));
    d = await detail(desk, 'i3');
    ok('partial data: speed shown, unknown height says Not known', /Airspeed\s*≈18 tok\/s\s*Estimated from recent replies\./.test(d) && /Elevation\s*Not known/.test(d) && !/0 ft/.test(d), d.slice(0, 500));
    d = await detail(desk, 'i7');
    ok('old reporters say Not known for both, never zero, with no measurement explanation', /Airspeed\s*Not known\s*Elevation/.test(d) && !/Estimated|Measured|Reported/.test(d) && /Elevation\s*Not known/.test(d) && !/0 tok\/s|0 ft/.test(d), d.slice(0, 500));
    d = await detail(desk, 'i5');
    ok('idle at a non-zero branch shows the reason and the real height', /0 tok\/s \(idle\)/.test(d) && /310 ft/.test(d) && /31 lines changed at 10 feet per line\./.test(d), d.slice(0, 500));
    await all(desk, [...base, f8, f9]);
    d = await detail(desk, 'i8');
    ok('a zero speed for running a tool is explained in words without a measurement explanation', /Airspeed\s*0 tok\/s \(running a tool\)\s*Elevation/.test(d) && d.match(/running a tool/g).length === 1 && !/Estimated|Measured|Reported/.test(d), d.slice(0, 400));
    d = await detail(desk, 'i9');
    ok('a known zero speed without a reason still reads zero, never unknown, with no measurement explanation', /Airspeed\s*0 tok\/s\s*Elevation/.test(d) && !/Estimated|Measured|Reported|Not known/.test(d.slice(d.indexOf('Airspeed'), d.indexOf('Elevation'))), d.slice(0, 400));
    d = await detail(desk, 'i9');
    await desk.evaluate(() => tower.take({now: Date.now(), all: true, flights: [{...tower.F.find(f=>f.id==='i9'), speedReason: 'toString'}]}));
    d = await detail(desk, 'i9');
    ok('an unknown zero reason code is ignored and never echoed as text', /Airspeed\s*0 tok\/s\s*Elevation/.test(d) && !/Estimated|Measured|Reported|toString|undefined|function/.test(d), d.slice(0, 500));
    await desk.evaluate(() => tower.choose({k: 'home'})); await all(desk, base);

    // Speed basis: a plain compact note in flight details only, never on the radar label or for zero, wait, stale, landing or unknown.
    {
      const NOTES = {decode: 'Measured from the output stream.', reply: 'Estimated over the last reply.', api: 'Reported API time.', recent: 'Estimated from recent replies.'};
      const notes = d => d.slice(d.indexOf('Airspeed'), d.indexOf('Elevation')).replace(/\s+/g, ' ').trim();
      const basisList = ['decode', 'reply', 'api', 'recent'].map((speedBasis, i) => flight(300 + i, 'air', {airspeed: 40 + i, linesChanged: 10 + i, speedBasis}));
      const bp = await open(1440, 900, {fx: {fields: fieldsFor(basisList), flights: basisList}});
      const bw = [...new Set(await texts(bp))];
      ok('speed basis is not added to radar labels', basisList.every((f, i) => bw.includes(`${i % 2 ? '≈' : ''}${40 + i} tok/s · age N/A · ${100 + i * 10} ft`)) && !bw.some(t => /Measured|Reported|stream|reply reader|last reply/.test(t)) && bw.filter(t => /tok\/s/.test(t)).length === 4, bw.filter(x => /tok/.test(x)).join(' | '));
      for (const [i, speedBasis] of ['decode', 'reply', 'api', 'recent'].entries()) {
        const bd = await detail(bp, 'i' + (300 + i));
        const show = notes(bd);
        ok(`detail explains speed basis ${speedBasis} in plain words, once`, show === `Airspeed ${i % 2 ? '≈' : ''}${40 + i} tok/s ${NOTES[speedBasis]} Age unknown.`, show);
      }
      const zeroBasis = flight(310, 'air', {airspeed: 0, speedReason: 'idle', speedBasis: 'decode'});
      const waitBasis = flight(311, 'hold', {airspeed: 0, speedReason: 'waiting', speedBasis: 'api'});
      const badBasis = flight(312, 'air', {airspeed: 50, speedBasis: 'toString'});
      const staleBasis = {...flight(313, 'air', {airspeed: 60, linesChanged: 20, speedBasis: 'decode'}), stale: true};
      const landedBasis = {...flight(314, 'land', {airspeed: 0, linesChanged: 0, speedBasis: 'reply'})};
      await all(bp, [zeroBasis, waitBasis, badBasis, staleBasis, landedBasis]);
      let show = notes(await detail(bp, 'i310'));
      ok('zero speed keeps its reason and has no measurement explanation', show === 'Airspeed 0 tok/s (idle)' && !/Estimated|Measured|Reported/.test(show), show);
      show = notes(await detail(bp, 'i311'));
      ok('waiting keeps its reason and has no measurement explanation', show === 'Airspeed 0 tok/s (waiting)' && !/Estimated|Measured|Reported/.test(show), show);
      show = notes(await detail(bp, 'i312'));
      ok('an unknown basis string is ignored, never echoed, and falls back to the plain note', show === 'Airspeed ≈50 tok/s Estimated from recent replies. Age unknown.' && !/toString/.test(show), show);
      await bp.set({fields: {i313: {airspeed: 60, linesChanged: 20, speedBasis: 'decode', stale: true}}, flights: [staleBasis]});
      show = notes(await detail(bp, 'i313'));
      ok('a quiet plane shows the stale warning and no measurement explanation', show === 'Airspeed No reading Quiet, may be out of date.' && !/Estimated|Measured|Reported/.test(show), show);
      await bp.set({fields: fieldsFor([zeroBasis, waitBasis, badBasis, landedBasis]), flights: [zeroBasis, waitBasis, badBasis, landedBasis]});
      show = notes(await detail(bp, 'i314'));
      ok('a landed flight shows zero speed with no measurement explanation', show === 'Airspeed 0 tok/s' && !/Estimated|Measured|Reported/.test(show), show);
      // Same speed, different basis: the detail repaints on the basis alone.
      const sameSpeed = flight(320, 'air', {airspeed: 64, linesChanged: 10, speedBasis: 'decode'});
      await all(bp, [sameSpeed]);
      const d1 = notes(await detail(bp, 'i320'));
      await all(bp, [{...sameSpeed, speedBasis: 'api'}]);
      const d2 = notes(await detail(bp, 'i320'));
      await all(bp, [{...sameSpeed, speedBasis: 'api'}]);
      const d3 = notes(await detail(bp, 'i320'));
      await all(bp, [{...sameSpeed, speedBasis: 'recent'}]);
      const d4 = notes(await detail(bp, 'i320'));
      ok('changing only the speed basis repaints the detail with the new note', d1 === 'Airspeed 64 tok/s Measured from the output stream. Age unknown.' && d2 === 'Airspeed 64 tok/s Reported API time. Age unknown.' && d3 === d2 && d4 === 'Airspeed ≈64 tok/s Estimated from recent replies. Age unknown.', [d1, d2, d3, d4].join(' | '));
      await bp.close();
    }
    ok('no page errors on desktop', !errors.length, errors.join());

    // Live updates without reload.
    const liveList = [{...f1, airspeed: 75, linesChanged: 12}, {...old, airspeed: 33, linesChanged: 9}];
    await desk.evaluate(() => tower.choose({k: 'home'}));
    await all(desk, liveList); await wait(250);
    w = await texts(desk);
    ok('live updates repaint the radar tag', w.includes('≈75 tok/s · age N/A · 120 ft') && w.includes('≈33 tok/s · age N/A · 90 ft'), w.filter(x => /tok|ft/.test(x)).join(' | '));
    d = await detail(desk, 'i1');
    ok('live updates repaint the detail', /75 tok\/s/.test(d) && /120 ft/.test(d) && /12 lines changed at 10 feet per line\./.test(d), d.slice(0, 400));
    await desk.evaluate(() => tower.choose({k: 'home'}));
    {
      // An in-place value change must not make the label blink away while it is updated.
      await desk.emulateMedia({reducedMotion: 'no-preference'}); await wait(500);
      const log = await desk.evaluate(async list => {
        const frames = [];
        const sample = () => new Promise(r => requestAnimationFrame(() => { window.frameWords = []; requestAnimationFrame(() => { frames.push(window.frameWords.filter(x => /tok\/s|\d ft/.test(x.text)).map(x => x.alpha)); r(); }); }));
        await sample();
        tower.take({now: Date.now(), all: true, fields: Object.fromEntries(list.map(f => [f.id, {airspeed: f.airspeed, linesChanged: f.linesChanged}])), flights: list});
        for (let i = 0; i < 14; i++) await sample();
        return frames;
      }, [{...f1, airspeed: 80, linesChanged: 14}, {...old, airspeed: 36, linesChanged: 10}]);
      ok('a live value change keeps both tags visible without fading', log.every(f => f.length >= 2 && f.every(a => a > .9)), JSON.stringify(log.slice(0, 4)));
      await desk.emulateMedia({reducedMotion: 'reduce'});
      await all(desk, [{...f1, airspeed: 75, linesChanged: 12}, {...old, airspeed: 33, linesChanged: 9}]);
    }
    await desk.evaluate(() => tower.choose({k: 'home'}));
    await shot(desk, 'desktop-updated');
    ok('no horizontal overflow on desktop', await desk.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    ok('planes remain clear of each other', await desk.evaluate(() => tower.overlaps().length === 0), await desk.evaluate(() => tower.overlaps().join()));

    // Alert priorities and selection stay unchanged: no instruments line under an alert or the info card.
    await desk.evaluate(() => tower.choose({k: 'flight', id: 'i1'})); await wait(150);
    const info = await desk.evaluate(() => document.querySelector('.pl[data-f="i1"] .tag').innerHTML);
    ok('a selected flight keeps its info card; no instruments line is added', /Job 1/.test(info) && !/tok\/s|\bft\b/.test(info), info);
    await desk.evaluate(() => tower.choose({k: 'home'}));
    const alertList = [f4, {...f1, due: now - 6e5, first: now - 6e5, late: now - 6e5}];
    await all(desk, alertList);
    w = await texts(desk);
    const tags = await desk.evaluate(() => [...document.querySelectorAll('.pl .tag')].filter(e => e.innerText).map(e => e.innerText));
    ok('needing you and running late keep their alert labels, not instruments', tags.some(t=>t.endsWith('Needs you')) && tags.some(t=>t.endsWith('Late')) && !tags.some(t => /tok\/s|ft/.test(t)) && !w.some(t => /tok\/s|ft/.test(t)), tags.join(' | '));
    d = await detail(desk, 'i4');
    ok('the zero reason is explained in plain words without a measurement explanation', /Airspeed\s*0 tok\/s \(waiting\)\s*Elevation/.test(d) && d.match(/waiting/g).length === 1 && !/Estimated|Measured|Reported/.test(d), d.slice(0, 400));

    // Landed: the plane leaves the scope, its detail still has the last words.
    const done = {...f1, ph: [...f1.ph, [now, 'land', 'Landed']], airspeed: 0, linesChanged: 0, speedReason: 'idle'};
    await desk.evaluate(() => tower.choose({k: 'home'})); await all(desk, [done]); await wait(200);
    w = await texts(desk);
    d = await desk.evaluate(async () => { tower.choose({k: 'flight', id: 'i1'}); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return document.querySelector('#panel').innerText; });
    ok('a landed flight has no radar tag; its detail reads plainly', !w.some(t => /tok\/s|ft/.test(t)) && /0 tok\/s \(idle\)/.test(d) && /Elevation\s*0 ft\s*0 lines changed at 10 feet per line\./.test(d), d.slice(0, 400));
    // Quiet machines: no reading is claimed, even for a previous line count, and explanations never stand alone.
    for (const [label, flags] of [['with an old reading', {airspeed: 62, linesChanged: 420}], ['with no data', {}]]) {
      const stale = {...f1, on: 'Studio', stale: true, ...flags};
      const fields = {i1: {...(flags.airspeed !== undefined ? {airspeed: flags.airspeed} : {}), ...(flags.linesChanged !== undefined ? {linesChanged: flags.linesChanged} : {}), stale: true}};
      await desk.set({fields, flights: [stale]});
      d = await detail(desk, 'i1');
      const show = d.slice(d.indexOf('Airspeed'), d.indexOf('Machine')).replace(/\s+/g, ' ').trim();
      ok(`a quiet machine ${label} says so, never shows a value or explanations alone`, /^Airspeed No reading Quiet, may be out of date\. Elevation No reading Quiet, may be out of date\./.test(show) && !/62 tok\/s|4,200 ft|420 lines/.test(d), show);
    }
    // The overview signature must tell 1/23 from 12/3 when listening for changes.
    await all(desk, [{...f1, airspeed: 1, linesChanged: 23}]);
    const first = await detail(desk, 'i1');
    await all(desk, [{...f1, airspeed: 12, linesChanged: 3}]);
    const second = await detail(desk, 'i1');
    await all(desk, [{...f1, airspeed: 12, linesChanged: 3, speedBasis: 'decode'}]);
    const withBasis = await detail(desk, 'i1');
    ok('a legacy positive reading without basis keeps the plain estimate note, and adding a basis updates it', /Airspeed\s*≈12 tok\/s\s*Estimated from recent replies\./.test(second) && /Airspeed\s*12 tok\/s\s*Measured from the output stream\./.test(withBasis), withBasis.slice(0, 300));
    const inst = d => d.slice(d.indexOf('Airspeed'), d.indexOf('Machine')).replace(/\s+/g, ' ').trim();
    const firstInst = inst(first), secondInst = inst(second);
    ok('changing 1 tok/s and 23 lines to 12 tok/s and 3 lines repaints the detail', /^Airspeed ≈1 tok\/s .*Elevation 230 ft 23 lines changed at 10 feet per line\.$/.test(firstInst) && /^Airspeed ≈12 tok\/s .*Elevation 30 ft 3 lines changed at 10 feet per line\.$/.test(secondInst) && !/23 lines|230 ft|1 tok\/s/.test(secondInst), [firstInst, secondInst].join(' ## '));
    ok('no page errors after live states', !errors.length, errors.join());
    await desk.close();

    // Crowded: past the label budget, only callsigns and ETAs.
    const crowd = Array.from({length: 30}, (_, i) => flight(100 + i, 'air', {airspeed: 50 + i, linesChanged: 100 + i, due: now + 5e5, first: now + 9e5}));
    const crowded = await open(1440, 900, {fx: {fields: fieldsFor(crowd), flights: crowd}});
    w = await texts(crowded);
    ok('a crowded scope drops the instrument line', !w.some(t => /tok\/s|\bft\b/.test(t)), w.filter(x => /tok|ft/.test(x)).slice(0, 4).join(' | '));
    ok('crowded scope does not overflow', await crowded.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot(crowded, 'crowded');
    await board(crowded);
    ok('crowded flights keep legacy speeds accessible on the Board', (await row(crowded, 129).innerText()).includes('≈79 tok/s · age unknown'));
    await row(crowded, 129).locator('button').click();
    ok('a crowded Board opens the selected reading', (await speed(crowded)).includes('≈79 tok/s'));
    await crowded.close();

    // Phones: no extra radar tag text; a tap opens the same detail as desktop.
    for (const [w, h] of [[320, 640], [390, 844]]) {
      const phone = await open(w, h, {touch: true, fx: {fields: fieldsFor(base), flights: base}});
      const words = await texts(phone);
      ok(`phone ${w}: no extra radar tag text`, !words.some(t => /tok\/s|\d[\d,]* ft/.test(t)), words.filter(x => /tok|ft/.test(x)).join(' | '));
      ok(`phone ${w}: no horizontal overflow`, await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await shot(phone, `phone-${w}`);
      const xy = await phone.evaluate(() => { const o = tower.planes().find(o => o.id === 'i1'), r = document.querySelector('#cv').getBoundingClientRect(); return [r.x + o.x, r.y + o.y]; });
      await phone.touchscreen.tap(...xy); await wait(250);
      const t = await phone.textContent('#panel');
      ok(`phone ${w}: tap opens the same detail as desktop`, /Job 1/.test(t) && /Airspeed/.test(t) && /62 tok\/s/.test(t) && /Estimated from recent replies\./.test(t) && /Elevation/.test(t) && /4,200 ft/.test(t) && /420 lines changed at 10 feet per line\./.test(t), t.slice(0, 400));
      await shot(phone, `phone-${w}-detail`);
      await phone.close();
    }
    {
      const narrowDesk = await open(1280, 720, {fx: {fields: fieldsFor(base), flights: base}});
      const w = await texts(narrowDesk);
      ok('desktop at 1280 still shows the instrument line without overflow', w.includes('≈62 tok/s · age N/A · 4,200 ft') && await narrowDesk.evaluate(() => document.documentElement.scrollWidth <= innerWidth), w.filter(x => /tok|ft/.test(x)).join(' | '));
      await shot(narrowDesk, 'desktop-1280'); await narrowDesk.close();
    }
    // Dense on a wide screen (16 in the air, the most that still get names): instruments stay clear of each other or are left off.
    {
      const dense = Array.from({length: 16}, (_, i) => flight(200 + i, i % 5 === 0 ? 'hold' : 'air', {airspeed: 40 + i * 3, linesChanged: 50 + i * 20, speedReason: i % 5 === 0 ? 'waiting' : undefined, due: now + (3 + i) * 6e4, first: now + (4 + i) * 6e4}));
      const dp = await open(1440, 900, {fx: {fields: fieldsFor(dense), flights: dense}});
      const {words, canvas, finite} = await boxes(dp);
      const labels = words.filter(w => /tok\/s|\bft|min$|^GH /.test(w.text) && !/^\d+$/.test(w.text));
      const overlaps = labels.flatMap((a, i) => labels.slice(i + 1).filter(b => a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1).map(b => a.text + ' × ' + b.text));
      const clipped = labels.filter(w => w.l < canvas.l - 1 || w.r > canvas.r + 1 || w.t < canvas.t - 1 || w.b > canvas.b + 1).map(w => w.text);
      ok('a dense desktop scope keeps labels clear, with instruments only where they fit', finite && labels.length >= 10 && !overlaps.length && !clipped.length && await dp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), JSON.stringify({finite, overlaps: overlaps.slice(0, 4), clipped: clipped.slice(0, 4), n: labels.length}));
      await shot(dp, 'dense'); await dp.close();
    }
    // Tablet width is not a desktop: labels stay callsign and ETA.
    {
      const tab = await open(1024, 768, {fx: {fields: fieldsFor(base), flights: base}});
      const w = await texts(tab);
      ok('tablet width keeps the old labels, no instruments text', !w.some(t => /tok\/s|\d[\d,]* ft/.test(t)) && await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), w.filter(x => /tok|ft/.test(x)).join(' | '));
      await shot(tab, 'tablet-1024'); await tab.close();
    }
    // Late and same-file (group) alerts turn the line off, and the eligibility change is picked up without any reading change.
    {
      const baseF = {...f1, due: now + 6e5, first: now + 9e5};
      const ep = await open(1440, 900, {fx: {fields: fieldsFor([baseF]), flights: [baseF]}});
      let t0 = await texts(ep); const before = t0.includes('≈62 tok/s · age N/A · 4,200 ft');
      await all(ep, [{...baseF, late: now - 1e5}]);
      t0 = await texts(ep); const lateOff = !t0.some(x => /tok\/s/.test(x));
      const tagInfo = await ep.evaluate(() => document.querySelector('.pl[data-f="i1"] .tag').innerText);
      await all(ep, [baseF]);
      t0 = await texts(ep); const back = t0.includes('≈62 tok/s · age N/A · 4,200 ft');
      ok('a late alert removes the instruments line and restores it when the alert clears', before && lateOff && /Late/.test(tagInfo) && back, JSON.stringify({before, lateOff, back, tagInfo}));
      // Two agents on the same file turn the line off without touching either reading. The tower sends the clash in the event.
      const g1 = {...baseF}, g2 = {...flight(2, 'air', {airspeed: 30, linesChanged: 10})};
      const clash = [{id: 'c1', p: 'P', kind: 'both', a: 'i1', b: 'i2', began: now - 1e5, files: ['src/a.js'], same: false, n: 1}];
      await ep.set({fields: fieldsFor([g1, g2]), flights: [g1, g2], clashes: clash});
      const t1 = await texts(ep), tags1 = await ep.evaluate(() => [...document.querySelectorAll('.pl .tag')].filter(e => e.innerText).map(e => e.innerText));
      await ep.set({fields: fieldsFor([g1, g2]), flights: [g1, g2], clashes: []});
      const t2 = await texts(ep);
      ok('a same-file warning removes the instruments line and clears when the clash clears', !t1.some(x => /tok\/s/.test(x)) && tags1.some(x => /Same file/.test(x)) && t2.includes('≈62 tok/s · age N/A · 4,200 ft'), JSON.stringify({t1: [...new Set(t1)], tags1, t2: [...new Set(t2)]}));
      await ep.close();
    }
    ok('no page errors in any view', !errors.length, errors.join());
  } finally {
    await b.close(); await stop(s); fs.rmSync(D, {recursive: true});
  }
})().catch(e => { console.log('FAIL crashed', e.stack.slice(0, 700)); process.exit(1); });
