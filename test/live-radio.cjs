// Emergent.FM radio in the tower header, checked on a private copy of the tower and a made-up browser Audio.
// Nothing here reaches the internet: every non-local request is aborted and counted, and no real sound is played.
const {fs, chromium, exe, ok, wait, D, ask, stop, J, rep} = require('./kit.cjs');
const {spawn} = require('child_process'), http = require('http'), path = require('path'), ROOT = path.join(__dirname, '..'), STREAM = 'https://stream.emergent.fm/stream';
// Our own loopback port, picked by the kernel, so a sibling test on this machine can't collide with this one.
const freePort = () => new Promise((r, j) => { const s = http.createServer(); s.on('error', j); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
// The tower itself, on the private data folder kit.cjs made, with the given address.
const startOn = (p, data) => {
  const c = spawn('node', ['--disable-warning=ExperimentalWarning', 'server.js'], {cwd: ROOT, env: {...process.env, MEISTERMOTO_CONFIG: D + '/config.json', MEISTERMOTO_DATA: D + '/' + data, MEISTERMOTO_PORT: String(p), MEISTERMOTO_LOCAL: '1', MEISTERMOTO_NO_GITHUB: '1'}});
  c.log = ''; c.stderr.on('data', d => c.log += d); process.on('exit', () => c.kill());
  return new Promise((resolve, reject) => {
    let ready = false; c.once('error', reject);
    c.once('close', code => { if (!ready) reject(new Error(`Tower on port ${p} exited before startup (${code}) ${c.log.slice(0, 200)}`)); else if (code) ok('the tower stayed up', false, c.log.slice(0, 200)); });
    c.stdout.once('data', () => { ready = true; resolve(c); });
  });
};
// A made-up browser Audio. It records every address and call a player makes, and lets the test fire stream events.
// It also stands in for an <audio> element, in case the player uses one instead of `new Audio()`.
const fakeAudio = () => {
  // One fake player per real <audio> element, keyed in a WeakMap. All sound is simulated: nothing is fetched or played.
  const rec = window.__radio = {created: [], calls: [], held: new Map()};
  const state = a => { let x = rec.held.get(a); if (!x) rec.held.set(a, x = {src: '', vol: 1, paused: true, ev: {}, gen: 0}); return x; };
  class FakeAudio extends EventTarget {
    constructor(src) { super(); rec.created.push(this); rec.calls.push(JSON.parse(JSON.stringify(['new']))); this.src = src ?? ''; }
    get src() { return state(this).src; }
    set src(v) { const st = state(this), s = String(v); st.src = s; st.gen++; st.paused = true; rec.calls.push(['src', s]); }
    get volume() { return state(this).vol; }
    set volume(v) { state(this).vol = Number(v); rec.calls.push(['volume', Number(v)]); }
    get paused() { return state(this).paused; }
    get ended() { return false; }
    get currentTime() { return 0; }
    set currentTime(v) { rec.calls.push(['seek', v]); }
    get preload() { return state(this).preload; }
    set preload(v) { state(this).preload = v; rec.calls.push(['preload', v]); }
    get autoplay() { return !!state(this).autoplay; }
    set autoplay(v) { state(this).autoplay = !!v; rec.calls.push(['autoplay', !!v]); }
    get networkState() { return state(this).src ? 1 : 3; }
    get readyState() { return 0; }
    addEventListener(t, f) { const st = state(this); st.ev[t] = [...(st.ev[t] || []), f]; }
    removeEventListener(t, f) { const st = state(this); if (st.ev[t]) st.ev[t] = st.ev[t].filter(x => x !== f); }
    play() { const el = this, st = state(this), g = st.gen, s = st.src; rec.calls.push(['play', s]); if (!s) return Promise.reject(new Error('no source')); st.paused = false; setTimeout(() => { if (st.gen === g && el.src === s && !el.paused) for (const f of (state(el).ev.playing || [])) f.call(el, new Event('playing')); }, 20); return Promise.resolve(); }
    pause() { const st = state(this); rec.calls.push(['pause', this.src]); st.paused = true; for (const f of st.ev.pause || []) f.call(this, new Event('pause')); }
    load() { rec.calls.push(['load', this.src]); }
    removeAttribute(n) { if (n === 'src') { const st = state(this); st.src = ''; st.gen++; st.paused = true; rec.calls.push(['unload']); } }
    setAttribute(n, v) { if (n === 'src') this.src = v; }
    getAttribute(n) { return n === 'src' ? state(this).src : null; }
  }
  const P = FakeAudio.prototype, NativeAudio = window.Audio;
  // `new Audio()` makes an <audio> element, and HTMLAudioElement's native accessors would shadow a plain
  // prototype patch. So hand out a real element with the fake's own descriptors installed on the instance.
  window.Audio = function Audio(src) { const el = new NativeAudio(); rec.created.push(el); rec.calls.push(JSON.parse(JSON.stringify(['new']))); for (const k of Object.getOwnPropertyNames(P)) if (k !== 'constructor') Object.defineProperty(el, k, Object.getOwnPropertyDescriptor(P, k)); state(el); if (src != null) el.src = src; return el; };
  // An element made another way (document.createElement('audio')) only gets the fakes if it has an address (none in this app).
  // Fire a stream event at every fake player that still holds an address.
  rec.fire = (t, only) => { for (const el of new Set(rec.held.keys())) { const s = state(el); if (s.src && (!only || s.src === only)) for (const f of s.ev[t] || []) f.call(el, new Event(t)); } };
};
(async () => {
  let s, b;
  const P = await freePort();
  try {
    s = await startOn(P, 'radio'); b = await chromium.launch({executablePath: exe});
    await run(P, s, b);
  } finally {
    if (b) await b.close().catch(() => {});
    if (s) await stop(s).catch(() => {});
    fs.rmSync(D, {recursive: true, force: true});
  }
})().catch(e => { console.log('FAIL crashed', e.stack.slice(0, 600)); process.exit(1); });

async function run(P, s, b) {
  const U = `http://127.0.0.1:${P}/`;
  await ask(P, '127.0.0.2', 'POST', '/report', rep([J(1), J(2)]));
  let p;
  const open = async (w, h, touch = false) => {
    const c = await b.newContext({viewport: {width: w, height: h}, hasTouch: touch});
    p = await c.newPage(); p.errors = []; p.external = []; p.all = [];
    await p.addInitScript(fakeAudio);
    // The network rule: the private tower or nothing. A stream address is aborted before it is ever connected.
    await p.route('**/*', route => { const u = route.request().url(); p.all.push(u); if (u.startsWith(U) || u.startsWith('data:')) return route.continue(); p.external.push(u); return route.abort('blockedbyclient'); });
    p.on('pageerror', e => p.errors.push(e.message));
    const response = await p.goto(U); await wait(600);
    const policy = response.headers()['content-security-policy'] || '';
    ok('media policy permits only the station stream', policy.split(';').map(s => s.trim()).find(s => s.startsWith('media-src ')) === 'media-src ' + STREAM);
    return p;
  };
  const radio = () => p.evaluate(() => {
    const $ = s => document.querySelector(s), r = $('#radio'), t = $('#radio-toggle'), panel = $('#radio-panel'), play = $('#radio-play'), vol = $('#radio-volume'), st = $('#radio-status');
    const miss = [['#radio', r], ['#radio-toggle', t], ['#radio-panel', panel], ['#radio-play', play], ['#radio-volume', vol], ['#radio-status', st]].filter(([, e]) => !e).map(([n]) => 'missing ' + n);
    if (miss.length) return {miss};
    const shown = e => !e.closest('[hidden]') && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    return {state: r.getAttribute('data-state'), label: t.getAttribute('aria-label'), controls: t.getAttribute('aria-controls'), expanded: t.getAttribute('aria-expanded'),
      panelHidden: panel.hidden, playShown: shown(play), text: play.textContent.trim(), tag: play.tagName, type: vol.getAttribute('type') ?? vol.type,
      min: vol.getAttribute('min') ?? vol.min, max: vol.getAttribute('max') ?? vol.max, val: vol.value,
      statusRole: st.getAttribute('role'), status: st.textContent.trim(), focus: document.activeElement && (document.activeElement.id || document.activeElement.tagName)};
  });
  // What the fake player has been asked to do since the page loaded.
  // "made" counts players the page built (only Audio counts), "calls" is the player's call log, "held" every player state.
  const rec = () => p.evaluate(() => {
    const r = window.__radio, all = [...r.held.keys()].map(el => ({src: el.src, paused: el.paused, vol: el.volume})), last = all.at(-1), live = all.filter(x => x.src);
    return {made: r.calls.filter(c => c[0] === 'new').length, calls: r.calls.map(c => c.slice(0, 2)), live, held: all, playing: !!last && last.src === 'https://stream.emergent.fm/stream' && !last.paused, vol: last ? last.vol : null, paused: last ? last.paused : true, last};
  });
  // Requests the page tried to make, and addresses of the stream it handed to the fake player (never fetched).
  const leaked = () => p.external.filter(u => /emergent\.fm|stream/i.test(u)), realStream = () => p.all.filter(u => /emergent\.fm|stream/i.test(u)), quiet = () => !leaked().length && !realStream().length;
  const S = STREAM, stateIs = v => p.waitForFunction(v => document.querySelector('#radio')?.getAttribute('data-state') === v, v, {timeout: 1500}).then(() => true, () => false);
  await open(1440, 900);
  // 1. there, closed, idle and quiet
  let r = await radio(), a = await rec();
  ok('radio sits in the header with the agreed names and attributes', !r.miss && r.state === 'idle' && r.label === 'Emergent.FM radio' && r.controls === 'radio-panel' && r.expanded === 'false' && r.type === 'range' && +r.min === 0 && +r.max === 100 && +r.val === 30 && r.statusRole === 'status', JSON.stringify(r).slice(0, 280));
  ok('it starts closed, volume 30, Play shown as text, nothing loaded', !r.miss && r.panelHidden === true && +r.val === 30 && r.tag === 'BUTTON' && r.text === 'Play' && !r.playShown && a.made === 0 && !a.calls.length && quiet(), JSON.stringify(r).slice(0, 200));
  if (!r.miss) {
    // 2. opening it asks nothing of the network or the player
    await p.click('#radio-toggle'); await wait(150); r = await radio(); a = await rec();
    ok('opening shows the panel and stays idle', r.expanded === 'true' && r.panelHidden === false && r.playShown && r.state === 'idle', JSON.stringify({expanded: r.expanded, state: r.state}));
    ok('opening and loading make no stream request', a.made === 0 && !a.calls.length && quiet(), JSON.stringify(a).slice(0, 240));
    // 3. an explicit Play connects to the stream address
    await p.click('#radio-play'); ok('Play reaches the playing state', await stateIs('playing')); await wait(60); r = await radio(); a = await rec();
    ok('Play connects to the stream address, and nothing else', a.made > 0 && a.live.length === 1 && a.live[0].src === S && a.calls.some(c => c[0] === 'play' && c[1] === S) && a.calls.filter(c => c[0] === 'src' && c[1] && c[1] !== S).length === 0, JSON.stringify(a.calls.slice(-6)));
    ok('playing is shown in the wrapper, the button and the status', r.state === 'playing' && r.playShown && r.text !== 'Play' && r.status.length > 0 && !/error|fail/i.test(r.status), JSON.stringify({state: r.state, text: r.text, status: r.status}));
    ok('no real stream was requested', quiet(), leaked().concat(realStream()).join());
    // 4. volume
    await p.evaluate(() => { const v = document.querySelector('#radio-volume'); v.value = '35'; v.dispatchEvent(new Event('input', {bubbles: true})); v.dispatchEvent(new Event('change', {bubbles: true})); }); await wait(100); a = await rec();
    ok('the volume slider moves the player to the same level', a.vol > 0.34 && a.vol < 0.37 && +(await p.inputValue('#radio-volume')) === 35, `player=${a.vol} slider=${await p.inputValue('#radio-volume')}`);
    ok('volume change does not restart the stream', a.made === 1 && a.calls.filter(c => c[0] === 'play').length === 1, `player=${a.vol} slider=${await p.inputValue('#radio-volume')}`);
    // 5. closing the panel leaves it playing
    await p.click('#radio-toggle'); await wait(120); r = await radio(); a = await rec();
    ok('closing the panel keeps it playing', r.expanded === 'false' && r.panelHidden === true && r.state === 'playing' && a.playing && a.live.length === 1 && !a.calls.some(c => c[0] === 'pause'), JSON.stringify({state: r.state, calls: a.calls.slice(-3)}));
    // 6. changing views leaves it playing, with the playing state still in the header. Board is always a visible view; Terminal
    // is a link only once the tower has crew metadata, so follow it only when it is shown (the synthetic fixture below has none).
    const views = ['#board', ...(await p.locator('nav a[href="#terminal"]').isVisible() ? ['#terminal'] : []), '#tower'];
    for (const v of views) {
      await p.click(`nav a[href="${v}"]`); await wait(250); r = await radio(); a = await rec();
      ok(`going to ${v.slice(1)} keeps it playing and shows it in the header`, r.state === 'playing' && a.playing && !a.calls.some(c => c[0] === 'pause') && await p.locator('#radio-toggle').isVisible(), JSON.stringify({state: r.state, view: v, live: a.live.map(x => x.src)}));
    }
    // 7. a stream failure is shown, and Play tries again
    await p.click('#radio-toggle'); await wait(120);
    await p.evaluate(s => window.__radio.fire('error', s), S); ok('a stream failure reaches the error state', await stateIs('error')); r = await radio();
    ok('a failed stream shows as an error, with Play to try again', r.state === 'error' && r.playShown && (r.text === 'Play' || /retry|try again/i.test(r.text)) && r.status.length > 0, JSON.stringify({state: r.state, status: r.status, text: r.text}));
    await p.click('#radio-play'); ok('trying again reaches the playing state', await stateIs('playing')); await wait(60); r = await radio(); a = await rec();
    ok('trying again connects to the stream and plays again', r.state === 'playing' && a.playing && a.calls.filter(c => c[0] === 'play' && c[1] === S).length >= 2 && a.held.some(x => x.src === S && !x.paused), JSON.stringify({state: r.state, held: a.held, calls: a.calls.slice(-5)}));
    // 8. stopping unloads the stream and goes back to idle
    await p.click('#radio-play'); ok('stopping returns to idle', await stateIs('idle')); await wait(60); r = await radio(); a = await rec();
    ok('stopping unloads the stream and goes back to idle', r.state === 'idle' && r.text === 'Play' && a.calls.some(c => c[0] === 'pause' || c[0] === 'unload') && a.last.paused && !a.last.src && !a.playing && quiet(), JSON.stringify({state: r.state, held: a.held, calls: a.calls.slice(-5)}));
    // 9. Escape closes the panel and hands focus back to the radio button
    await p.focus('#radio-play'); await p.keyboard.press('Escape'); await wait(150); r = await radio();
    ok('Escape closes the panel and gives the radio button its focus back', r.expanded === 'false' && r.panelHidden === true && r.focus === 'radio-toggle', JSON.stringify({expanded: r.expanded, focus: r.focus}));
  }
  // 10. a reload never starts playing by itself
  await p.reload(); await p.waitForLoadState('load'); await wait(700); r = await radio(); a = await rec();
  ok('a reload is idle, silent and closed', !r.miss && r.state === 'idle' && r.expanded === 'false' && r.panelHidden === true && r.text === 'Play' && a.made === 0 && !a.calls.length && quiet(), JSON.stringify({state: r.state, calls: a.calls, missing: r.miss}));
  ok('no page errors at desktop', !p.errors.length, p.errors.join(' | ')); await p.context().close();
  // 11. layouts: desktop, phone and a smaller phone; closed, then open, then playing
  for (const [w, h, touch] of [[1440, 900, false], [390, 844, true], [320, 640, true]]) {
    await open(w, h, touch); r = await radio();
    if (r.miss) { ok(`header fits at ${w}`, false, r.miss.join(', ')); await p.context().close(); continue; }
    const tap = sel => touch ? p.tap(sel) : p.click(sel);
    const geo = () => p.evaluate(() => {
      const vw = innerWidth, hd = document.querySelector('header').getBoundingClientRect(), rect = e => { const q = e.getBoundingClientRect(); return {l: +q.left.toFixed(1), r: +q.right.toFixed(1), t: +q.top.toFixed(1), b: +q.bottom.toFixed(1), w: +q.width.toFixed(1), h: +q.height.toFixed(1)}; };
      const name = e => e.id || (typeof e.className === 'string' ? e.className.split(' ')[0] : '') || e.tagName, R = rect(document.querySelector('#radio')), T = rect(document.querySelector('#radio-toggle'));
      const items = [...document.querySelectorAll('header > *')].filter(e => !e.hidden && e.getClientRects().length);
      const hit = (a, c) => a.l < c.r - 0.5 && c.l < a.r - 0.5 && a.t < c.b - 0.5 && c.t < a.b - 0.5;
      const over = items.filter(e => { const a = rect(e); return a.l < -0.5 || a.r > vw + 0.5; }).map(e => name(e) + ' ' + JSON.stringify(rect(e))), op = [];
      for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) { const A = rect(items[i]), B = rect(items[j]); if (hit(A, B)) op.push(name(items[i]) + ' x ' + name(items[j])); }
      // Hit-test the corners and centre of the radio and its button: the header must win over anything in main.
      const cover = [];
      for (const e of [R, T]) for (const [x, y] of [[e.l + 1, e.t + 1], [e.r - 1, e.t + 1], [e.l + 1, e.b - 1], [e.r - 1, e.b - 1], [(e.l + e.r) / 2, (e.t + e.b) / 2]]) { const top = document.elementFromPoint(x, y); if (top && top.closest('#radio-panel')) continue; if (!top || !(top.closest('#radio') || (top.closest('header') && !top.closest('main')))) cover.push(`${x},${y} -> ${name(top || {})}`); }
      const inside = R.l >= -0.5 && R.r <= vw + 0.5 && R.t >= hd.top - 0.5 && R.b <= hd.bottom + 0.5 && T.l >= R.l - 0.5 && T.r <= R.r + 0.5 && T.t >= R.t - 0.5 && T.b <= R.b + 0.5;
      return {scroll: document.documentElement.scrollWidth - vw, over, op, cover: cover.slice(0, 3), inside, R, T, hd: +hd.bottom.toFixed(1)};
    });
    let g = await geo();
    ok(`header fits at ${w} with the radio closed: no sideways scroll, overlap or cover`, g.scroll <= 0 && !g.over.length && !g.op.length && !g.cover.length && g.inside && g.T.w >= 24 && g.T.h >= 24, JSON.stringify(g).slice(0, 460));
    await tap('#radio-toggle'); await wait(180); g = await geo(); r = await radio();
    const panel = await p.evaluate(() => {
      const el = document.querySelector('#radio-panel'), q = el.getBoundingClientRect(), name = e => e.id || e.tagName, hit = el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
      const tall = [...el.querySelectorAll('*')].filter(e => e.getClientRects().length).filter(e => { const c = e.getBoundingClientRect(); return c.left < q.left - 1 || c.right > q.right + 1; }).map(name);
      // The controls in the panel must be reachable and tappable at their centres.
      const blocked = [...el.querySelectorAll('button, input')].filter(e => e.getClientRects().length).filter(e => { const c = e.getBoundingClientRect(), top = document.elementFromPoint((c.left + c.right) / 2, (c.top + c.bottom) / 2); return !top || !el.contains(top); }).map(name);
      return {inView: hit && q.left >= -0.5 && q.right <= innerWidth + 0.5 && q.width > 0 && q.height > 0, tall: tall.slice(0, 3), blocked, rect: [q.left, q.right, q.top, q.bottom].map(Math.round)};
    });
    ok(`radio panel open at ${w}: on screen, reachable, nothing spills sideways`, r.panelHidden === false && r.expanded === 'true' && panel.inView && !panel.tall.length && !panel.blocked.length && g.scroll <= 0, JSON.stringify({panel, scroll: g.scroll}).slice(0, 420));
    await tap('#radio-play'); await p.waitForFunction(() => document.querySelector('#radio').getAttribute('data-state') === 'playing', null, {timeout: 1500}).catch(() => {}); await wait(80); g = await geo(); r = await radio(); a = await rec();
    ok(`playing is visible and the header stays tidy at ${w}`, r.state === 'playing' && r.expanded === 'true' && r.playShown && a.playing && g.scroll <= 0 && !g.over.length && !g.op.length && !g.cover.length && g.inside, JSON.stringify({state: r.state, scroll: g.scroll, over: g.over, op: g.op, cover: g.cover}).slice(0, 400));
    ok(`no page errors at ${w}`, !p.errors.length, p.errors.join(' | '));
    await p.context().close();
  }
}
