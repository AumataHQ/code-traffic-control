// Emergent.FM multi-station radio in the tower header, checked on a private copy of the tower and a made-up browser Audio.
// Nothing here reaches the internet: every non-local request is aborted and counted, and no real sound is played.
const {fs, chromium, exe, ok, wait, D, ask, stop, J, rep} = require('./kit.cjs');
const {spawn} = require('child_process'), http = require('http'), path = require('path'), ROOT = path.join(__dirname, '..');
const STATIONS = [
  {id: 'lofi', name: 'Lo-fi hip hop', url: 'https://stream.emergent.fm/stream'},
  {id: 'chillhop', name: 'Chillhop', url: 'https://stream.emergent.fm/chillhop'},
  {id: 'chillstep', name: 'Chillstep and downtempo', url: 'https://stream.emergent.fm/chillstep'},
  {id: 'ambient', name: 'Ambient', url: 'https://stream.emergent.fm/ambient'},
  {id: 'piano', name: 'Neoclassical piano', url: 'https://stream.emergent.fm/piano'},
  {id: 'christmas', name: 'Christmas lo-fi', url: 'https://stream.emergent.fm/christmas'},
];
const EXPECTED_MEDIA_SRC = 'media-src ' + STATIONS.map(s => s.url).join(' ');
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
// All sound is simulated: nothing is fetched or played.
const fakeAudio = () => {
  const rec = window.__radio = {created: [], calls: [], held: new Map()};
  const state = a => { let x = rec.held.get(a); if (!x) rec.held.set(a, x = {src: '', vol: 1, paused: true, ev: {}, gen: 0}); return x; };
  class FakeAudio extends EventTarget {
    constructor(src) { super(); rec.created.push(this); rec.calls.push(['new']); this.src = src ?? ''; }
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
  window.Audio = function Audio(src) { const el = new NativeAudio(); rec.created.push(el); rec.calls.push(['new']); for (const k of Object.getOwnPropertyNames(P)) if (k !== 'constructor') Object.defineProperty(el, k, Object.getOwnPropertyDescriptor(P, k)); state(el); if (src != null) el.src = src; return el; };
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
  const U = `http://127.0.0.1:${P}/`, iso = h => new Date(Date.now() + h * 36e5).toISOString();
  const tank = (app, id, left, name = null) => ({app, id, name, read: iso(0), limits: [{id: 'w', name: null, part: false, mins: 10080, left, resets: iso(90)}]});
  await ask(P, '127.0.0.2', 'POST', '/report', {...rep([J(1), J(2)]), fuel: [tank('codex', 'x', 46), tank('claude', 'c', 61), tank('antigravity', 'g', 81)]});
  let p;
  const shoot = name => process.env.SHOTS ? p.screenshot({path: path.join(process.env.SHOTS, `radio-${name}.png`)}) : Promise.resolve();
  const open = async (w, h, touch = false, opts = {}) => {
    const c = await b.newContext({viewport: {width: w, height: h}, hasTouch: touch, reducedMotion: opts.calm ? 'reduce' : 'no-preference'});
    p = await c.newPage(); p.errors = []; p.external = []; p.all = [];
    await p.addInitScript(fakeAudio);
    if (opts.blockStorage) await p.addInitScript(() => { Object.defineProperty(window, 'localStorage', {get() { throw Error('Storage unavailable'); }}); });
    // The network rule: the private tower or nothing. Every non-local address is aborted before it can connect.
    await p.route('**/*', route => { const u = route.request().url(); p.all.push(u); if (u.startsWith(U) || u.startsWith('data:')) return route.continue(); p.external.push(u); return route.abort('blockedbyclient'); });
    if (opts.snapshot) await p.addInitScript(() => { window.EventSource = class {}; });
    p.on('pageerror', e => p.errors.push(e.message));
    const response = await p.goto(U); await wait(600);
    const policy = response.headers()['content-security-policy'] || '', parts = policy.split(';').map(x => x.trim());
    ok('media policy permits only the six verified Emergent.FM streams', parts.find(x => x.startsWith('media-src ')) === EXPECTED_MEDIA_SRC && parts.find(x => x.startsWith('connect-src ')) === "connect-src 'self'", policy);
    return p;
  };
  const radio = () => p.evaluate(() => {
    const $ = s => document.querySelector(s), r = $('#radio'), t = $('#radio-toggle'), panel = $('#radio-panel'), play = $('#radio-play'), vol = $('#radio-volume'), mute = $('#radio-mute'), st = $('#radio-status'), preset = $('#radio-preset'), station = $('#radio-station'), note = $('#radio-note'), slots = $('#radio-stations');
    const miss = [['#radio', r], ['#radio-toggle', t], ['#radio-panel', panel], ['#radio-play', play], ['#radio-volume', vol], ['#radio-mute', mute], ['#radio-status', st], ['#radio-preset', preset], ['#radio-station', station], ['#radio-note', note], ['#radio-stations', slots]].filter(([, e]) => !e).map(([n]) => 'missing ' + n);
    if (miss.length) return {miss};
    const shown = e => !e.closest('[hidden]') && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const inputs = [...slots.querySelectorAll('input[type="radio"]')], checked = inputs.find(x => x.checked);
    return {
      state: r.getAttribute('data-state'), buffering: r.getAttribute('data-buffering'),
      label: t.getAttribute('aria-label'), controls: t.getAttribute('aria-controls'), expanded: t.getAttribute('aria-expanded'),
      hasReceiver: !!t.querySelector('svg.radio-receiver'),
      panelRole: panel.getAttribute('role'), panelHidden: panel.hidden,
      playShown: shown(play), text: play.textContent.trim(), tag: play.tagName,
      type: vol.getAttribute('type') ?? vol.type, min: vol.getAttribute('min') ?? vol.min, max: vol.getAttribute('max') ?? vol.max, val: vol.value,
      level: $('#radio-level')?.textContent.trim(), muted: mute.getAttribute('aria-pressed'), muteLabel: mute.getAttribute('aria-label'),
      statusRole: st.getAttribute('role'), status: st.textContent.trim(),
      preset: preset.textContent.trim(), station: station.textContent.trim(), note: note.textContent.trim(),
      stations: inputs.map(x => [x.value, x.closest('label')?.querySelector('.radio-ch-name')?.textContent.trim()]),
      selected: checked?.value || null,
      focus: document.activeElement && (document.activeElement.id || document.activeElement.value || document.activeElement.tagName),
    };
  });
  const rec = () => p.evaluate(() => {
    const r = window.__radio, all = [...r.held.keys()].map(el => ({src: el.src, paused: el.paused, vol: el.volume})), last = all.at(-1), live = all.filter(x => x.src);
    return {made: r.calls.filter(c => c[0] === 'new').length, calls: r.calls.map(c => c.slice(0, 2)), live, held: all, activeSrc: last && !last.paused ? last.src : '', vol: last ? last.vol : null, paused: last ? last.paused : true, last};
  });
  const leaked = () => p.external.filter(u => /emergent\.fm|stream/i.test(u)), realStream = () => p.all.filter(u => /emergent\.fm|stream/i.test(u)), quiet = () => !leaked().length && !realStream().length;
  const stateIs = v => p.waitForFunction(v => document.querySelector('#radio')?.getAttribute('data-state') === v, v, {timeout: 1500}).then(() => true, () => false);
  const axeClean = async tag => {
    await p.addScriptTag({path: require.resolve('axe-core/axe.min.js')}).catch(() => {});
    const v = await p.evaluate(() => axe.run({exclude: [['#fuel']]}).then(r => r.violations.map(x => x.id + ' ' + x.nodes.slice(0, 2).map(n => n.target).join()))).catch(e => [e.message.slice(0, 90)]);
    ok(`accessibility clean (${tag})`, !v.length, v.join(' | '));
  };

  await open(1440, 900);
  // 1. Unmistakable header radio, closed, idle, all 6 verified stations, zero audio/network
  let r = await radio(), a = await rec();
  ok('header radio has receiver mark, accessible attributes, dialog panel and six verified stations',
    !r.miss && r.hasReceiver && r.state === 'idle' && /^Emergent\.FM radio\b/.test(r.label) &&
    r.controls === 'radio-panel' && r.expanded === 'false' && r.panelRole === 'dialog' &&
    r.type === 'range' && +r.min === 0 && +r.max === 100 && +r.val === 30 && r.statusRole === 'status' &&
    JSON.stringify(r.stations) === JSON.stringify(STATIONS.map(x => [x.id, x.name])),
    JSON.stringify(r).slice(0, 360));
  ok('starts closed, default Lo-fi hip hop, volume 30%, Play shown as text, nothing loaded',
    !r.miss && r.panelHidden === true && r.selected === 'lofi' && r.station === 'Lo-fi hip hop' && r.preset === 'Station 01' &&
    r.tag === 'BUTTON' && r.text === 'Play' && !r.playShown && a.made === 0 && !a.calls.length && quiet(),
    JSON.stringify({r, a}).slice(0, 300));
  await axeClean('radio closed');
  await shoot('1440-closed');

  if (!r.miss) {
    // 2. Opening & switching stations while off makes zero audio/network calls
    await p.click('#radio-toggle'); await wait(150); r = await radio(); a = await rec();
    ok('opening shows the tuner dialog, focuses Play and stays idle',
      r.expanded === 'true' && r.panelHidden === false && r.playShown && r.state === 'idle' && r.focus === 'radio-play',
      JSON.stringify({expanded: r.expanded, state: r.state, focus: r.focus}));
    ok('opening makes no player or stream request', a.made === 0 && !a.calls.length && quiet(), JSON.stringify(a));
    await axeClean('tuner open idle');

    await p.locator('#radio-stations label').nth(1).click(); await wait(120); r = await radio(); a = await rec();
    ok('selecting Chillhop while off updates station readout without touching player or network',
      r.selected === 'chillhop' && r.station === 'Chillhop' && r.preset === 'Station 02' && r.state === 'idle' &&
      a.made === 0 && !a.calls.length && quiet(),
      JSON.stringify({selected: r.selected, station: r.station, state: r.state, calls: a.calls}));

    // 3. Explicit Play connects ONLY to Chillhop's verified URL
    await p.click('#radio-play'); ok('Play reaches playing state on Chillhop', await stateIs('playing')); await wait(60); r = await radio(); a = await rec();
    const chillhopUrl = STATIONS[1].url;
    ok('Play connects to Chillhop stream and nothing else',
      a.made === 1 && a.live.length === 1 && a.activeSrc === chillhopUrl &&
      a.calls.some(c => c[0] === 'play' && c[1] === chillhopUrl) &&
      a.calls.filter(c => c[0] === 'src' && c[1] && c[1] !== chillhopUrl).length === 0 && quiet(),
      JSON.stringify(a.calls));
    ok('playing state shown cleanly in wrapper, button, and status',
      r.state === 'playing' && r.text === 'Stop' && r.status === 'Playing' && r.station === 'Chillhop',
      JSON.stringify({state: r.state, text: r.text, status: r.status, station: r.station}));
    await axeClean('tuner open playing');
    await shoot('1440-playing');

    // 4. Switching stations while playing cleanly stops/unloads old stream first, keeping ONE player
    const callsBeforeSwitch = a.calls.length;
    await p.locator('#radio-stations label').nth(4).click();
    ok('switching to Neoclassical piano while playing reaches playing state', await stateIs('playing')); await wait(60); r = await radio(); a = await rec();
    const switchCalls = a.calls.slice(callsBeforeSwitch), pianoUrl = STATIONS[4].url;
    const unloadIdx = switchCalls.findIndex(c => c[0] === 'unload'), pauseIdx = switchCalls.findIndex(c => c[0] === 'pause' && c[1] === chillhopUrl), newSrcIdx = switchCalls.findIndex(c => c[0] === 'src' && c[1] === pianoUrl);
    ok('switching cleanly stops and unloads previous stream before starting the new one on the single player',
      a.made === 1 && a.live.length === 1 && a.activeSrc === pianoUrl && r.station === 'Neoclassical piano' && r.preset === 'Station 05' &&
      pauseIdx >= 0 && unloadIdx > pauseIdx && newSrcIdx > unloadIdx && quiet(),
      JSON.stringify({made: a.made, live: a.live, switchCalls}));

    // 5. Keyboard selection: ArrowDown, Home, End, Enter stop/play, ArrowUp while off, and Escape without closing Flight Details
    await p.evaluate(() => tower.choose({k: 'flight', id: tower.F[0].id})); await wait(100);
    await p.click('#radio-toggle'); await wait(120);
    await p.locator('#radio-stations input:checked').focus();
    await p.keyboard.press('ArrowDown');
    ok('ArrowDown switches to Christmas lo-fi while playing', await stateIs('playing')); await wait(60); r = await radio(); a = await rec();
    ok('ArrowDown tuned to Christmas lo-fi verified stream on the single player',
      r.selected === 'christmas' && r.station === 'Christmas lo-fi' && a.made === 1 && a.activeSrc === STATIONS[5].url,
      JSON.stringify({selected: r.selected, activeSrc: a.activeSrc, made: a.made}));

    await p.keyboard.press('Home'); await wait(60); r = await radio(); a = await rec();
    ok('Home jumps to Station 01 Lo-fi hip hop', r.selected === 'lofi' && a.activeSrc === STATIONS[0].url && a.made === 1, JSON.stringify({selected: r.selected, activeSrc: a.activeSrc}));

    await p.keyboard.press('End'); await wait(60); r = await radio(); a = await rec();
    ok('End jumps to Station 06 Christmas lo-fi', r.selected === 'christmas' && a.activeSrc === STATIONS[5].url && a.made === 1, JSON.stringify({selected: r.selected, activeSrc: a.activeSrc}));

    await p.keyboard.press('Enter'); ok('Enter on station list stops active playback', await stateIs('idle')); await wait(60); r = await radio(); a = await rec();
    ok('Enter stop cleanly unloaded the stream', r.state === 'idle' && r.text === 'Play' && a.paused && !a.last.src, JSON.stringify({state: r.state, last: a.last}));

    const callsWhileIdle = a.calls.length;
    await p.keyboard.press('ArrowUp'); await wait(100); r = await radio(); a = await rec();
    ok('ArrowUp while stopped selects Neoclassical piano without touching player or network',
      r.selected === 'piano' && r.station === 'Neoclassical piano' && r.state === 'idle' && a.calls.length === callsWhileIdle && quiet(),
      JSON.stringify({selected: r.selected, state: r.state, extra: a.calls.slice(callsWhileIdle)}));

    await p.keyboard.press('Enter'); ok('Enter on station list starts playback when stopped', await stateIs('playing')); await wait(60); r = await radio(); a = await rec();
    ok('Enter started Neoclassical piano on the single player', a.made === 1 && a.activeSrc === pianoUrl, JSON.stringify({made: a.made, activeSrc: a.activeSrc}));

    await p.keyboard.press('Escape'); await wait(120); r = await radio();
    const selAfterEsc = await p.evaluate(() => tower.sel.k);
    ok('Escape closes tuner, returns focus to radio button, keeps playing and preserves open Flight Details',
      r.expanded === 'false' && r.panelHidden === true && r.focus === 'radio-toggle' && r.state === 'playing' && selAfterEsc === 'flight',
      JSON.stringify({expanded: r.expanded, focus: r.focus, state: r.state, selAfterEsc}));
    await p.keyboard.press('Escape'); await wait(100);

    // 6. Volume slider and mute/unmute without restarting stream
    await p.click('#radio-toggle'); await wait(120);
    const playsBeforeVol = (await rec()).calls.filter(c => c[0] === 'play').length;
    await p.evaluate(() => { const v = document.querySelector('#radio-volume'); v.value = '65'; v.dispatchEvent(new Event('input', {bubbles: true})); v.dispatchEvent(new Event('change', {bubbles: true})); }); await wait(80);
    r = await radio(); a = await rec();
    ok('volume slider moves player volume to 65% without restarting',
      a.vol > 0.64 && a.vol < 0.66 && +r.val === 65 && r.level === '65%' && a.made === 1 && a.calls.filter(c => c[0] === 'play').length === playsBeforeVol,
      JSON.stringify({vol: a.vol, val: r.val, level: r.level, made: a.made}));

    await p.click('#radio-mute'); await wait(80); r = await radio(); a = await rec();
    ok('Mute sets player volume to 0 without stopping or restarting stream',
      a.vol === 0 && +r.val === 0 && r.level === '0%' && r.muted === 'true' && r.muteLabel === 'Unmute' && r.state === 'playing' && a.calls.filter(c => c[0] === 'play').length === playsBeforeVol,
      JSON.stringify({vol: a.vol, val: r.val, muted: r.muted, state: r.state}));

    await p.click('#radio-mute'); await wait(80); r = await radio(); a = await rec();
    ok('Unmute restores prior 65% volume without restarting stream',
      a.vol > 0.64 && a.vol < 0.66 && +r.val === 65 && r.muted === 'false' && r.muteLabel === 'Mute' && a.calls.filter(c => c[0] === 'play').length === playsBeforeVol,
      JSON.stringify({vol: a.vol, val: r.val, muted: r.muted}));

    // 7. Closing panel and changing views keeps playback alive
    await p.click('#radio-close'); await wait(120); r = await radio(); a = await rec();
    ok('closing panel via Close button returns focus to trigger and keeps playing',
      r.expanded === 'false' && r.panelHidden === true && r.focus === 'radio-toggle' && r.state === 'playing' && a.activeSrc === pianoUrl,
      JSON.stringify({expanded: r.expanded, focus: r.focus, state: r.state}));

    const views = ['#board', ...(await p.locator('nav a[href="#terminal"]').isVisible() ? ['#terminal'] : []), '#tower'];
    for (const v of views) {
      await p.click(`nav a[href="${v}"]`); await wait(200); r = await radio(); a = await rec();
      ok(`going to ${v.slice(1)} keeps playing and shows header radio`,
        r.state === 'playing' && a.activeSrc === pianoUrl && await p.locator('#radio-toggle').isVisible(),
        JSON.stringify({state: r.state, view: v, activeSrc: a.activeSrc}));
    }

    // 8. Buffering, outage error, Retry recovery, ended, switch-clears-error, offline, and clean stop
    await p.click('#radio-toggle'); await wait(120);
    await p.evaluate(s => window.__radio.fire('waiting', s), pianoUrl); await wait(60); r = await radio();
    ok('stream stall shows Buffering status while staying active', r.state === 'playing' && r.buffering === 'true' && r.status === 'Buffering…', JSON.stringify({state: r.state, buffering: r.buffering, status: r.status}));
    await p.evaluate(s => window.__radio.fire('playing', s), pianoUrl); await wait(60); r = await radio();
    ok('stream recovers cleanly from buffering to Playing', r.state === 'playing' && !r.buffering && r.status === 'Playing', JSON.stringify({state: r.state, buffering: r.buffering, status: r.status}));

    await p.evaluate(s => window.__radio.fire('error', s), pianoUrl); ok('stream failure reaches error state', await stateIs('error')); r = await radio(); a = await rec();
    ok('outage shows Offline, Retry button, actionable note, and unloads stream',
      r.state === 'error' && r.status === 'Offline' && r.text === 'Retry' && /retry|another station/i.test(r.note) && a.paused && !a.last.src,
      JSON.stringify({state: r.state, status: r.status, text: r.text, note: r.note, last: a.last}));
    await axeClean('tuner open error');
    await shoot('1440-error');

    await p.click('#radio-play'); ok('Retry reconnects and reaches playing state', await stateIs('playing')); await wait(60); r = await radio(); a = await rec();
    ok('Retry plays on the same single player', a.made === 1 && a.activeSrc === pianoUrl && r.state === 'playing', JSON.stringify({made: a.made, activeSrc: a.activeSrc}));

    await p.evaluate(s => window.__radio.fire('ended', s), pianoUrl); ok('ended stream reaches error state', await stateIs('error'));
    const callsBeforeErrPick = (await rec()).calls.length;
    await p.locator('#radio-stations label').nth(3).click(); await wait(80); r = await radio(); a = await rec();
    ok('picking Ambient from error clears error to idle without unsolicited playback',
      r.selected === 'ambient' && r.state === 'idle' && r.text === 'Play' && a.calls.length === callsBeforeErrPick,
      JSON.stringify({selected: r.selected, state: r.state, text: r.text}));

    await p.click('#radio-play'); await stateIs('playing');
    await p.evaluate(() => window.dispatchEvent(new Event('offline'))); ok('browser offline event stops stream into error state', await stateIs('error')); r = await radio(); a = await rec();
    ok('offline error explains outage and unloads stream', /offline/i.test(r.note) && a.paused && !a.last.src, JSON.stringify({note: r.note, last: a.last}));

    // Select Chillstep and set volume 48 before reload to test preference restoration without autoplay
    await p.locator('#radio-stations label').nth(2).click();
    await p.evaluate(() => { const v = document.querySelector('#radio-volume'); v.value = '48'; v.dispatchEvent(new Event('input', {bubbles: true})); });
    await wait(80);
  }

  // 9. Reload restores station & volume WITHOUT autoplay, zero audio/network calls
  await p.reload(); await p.waitForLoadState('load'); await wait(600); r = await radio(); a = await rec();
  ok('reload restores chosen station and volume while staying idle, silent and closed',
    !r.miss && r.state === 'idle' && r.expanded === 'false' && r.panelHidden === true &&
    r.selected === 'chillstep' && r.station === 'Chillstep and downtempo' && r.preset === 'Station 03' &&
    +r.val === 48 && r.level === '48%' && r.text === 'Play' && a.made === 0 && !a.calls.length && quiet(),
    JSON.stringify({r, a}).slice(0, 320));

  // Corrupt/arbitrary URL in localStorage is rejected and falls back cleanly
  await p.evaluate(() => localStorage.setItem('ctc.radio.v1', JSON.stringify({station: 'https://evil.example/a.mp3', volume: 999, unmuted: -5})));
  await p.reload(); await p.waitForLoadState('load'); await wait(500); r = await radio(); a = await rec();
  ok('invalid or arbitrary URL in storage falls back safely to Lo-fi hip hop at 30% without autoplay',
    !r.miss && r.selected === 'lofi' && r.station === 'Lo-fi hip hop' && +r.val === 30 && r.state === 'idle' && a.made === 0 && quiet(),
    JSON.stringify({selected: r.selected, val: r.val, state: r.state, made: a.made}));
  ok('no page errors at desktop', !p.errors.length, p.errors.join(' | '));
  await p.context().close();

  // Blocked storage degrades gracefully
  await open(1440, 900, false, {blockStorage: true});
  await p.click('#radio-toggle'); await wait(100);
  await p.locator('#radio-stations label').nth(1).click();
  await p.click('#radio-play'); ok('radio works with blocked localStorage', await stateIs('playing') && !p.errors.length, p.errors.join(' | '));
  await p.context().close();

  // 10. Layouts: 1440 desktop, 390 phone, 320 narrow phone — closed, open, playing, preserving Usage & timezone controls
  for (const [w, h, touch] of [[1440, 900, false], [390, 844, true], [320, 640, true]]) {
    await open(w, h, touch, {calm: true}); r = await radio();
    if (r.miss) { ok(`header fits at ${w}`, false, r.miss.join(', ')); await p.context().close(); continue; }
    const tap = sel => touch ? p.tap(sel) : p.click(sel);
    const geo = () => p.evaluate(() => {
      const vw = innerWidth, hd = document.querySelector('header').getBoundingClientRect(), rect = e => { const q = e.getBoundingClientRect(); return {l: +q.left.toFixed(1), r: +q.right.toFixed(1), t: +q.top.toFixed(1), b: +q.bottom.toFixed(1), w: +q.width.toFixed(1), h: +q.height.toFixed(1)}; };
      const name = e => e.id || (typeof e.className === 'string' ? e.className.split(' ')[0] : '') || e.tagName, R = rect(document.querySelector('#radio')), T = rect(document.querySelector('#radio-toggle'));
      const items = [...document.querySelectorAll('header > *')].filter(e => !e.hidden && e.getClientRects().length);
      const hit = (a, c) => a.l < c.r - 0.5 && c.l < a.r - 0.5 && a.t < c.b - 0.5 && c.t < a.b - 0.5;
      const over = items.filter(e => { const a = rect(e); return a.l < -0.5 || a.r > vw + 0.5; }).map(e => name(e) + ' ' + JSON.stringify(rect(e))), op = [];
      for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) { const A = rect(items[i]), B = rect(items[j]); if (hit(A, B)) op.push(name(items[i]) + ' x ' + name(items[j])); }
      const cover = [];
      for (const e of [R, T]) for (const [x, y] of [[e.l + 1, e.t + 1], [e.r - 1, e.t + 1], [e.l + 1, e.b - 1], [e.r - 1, e.b - 1], [(e.l + e.r) / 2, (e.t + e.b) / 2]]) { const top = document.elementFromPoint(x, y); if (top && top.closest('#radio-panel')) continue; if (!top || !(top.closest('#radio') || (top.closest('header') && !top.closest('main')))) cover.push(`${x},${y} -> ${name(top || {})}`); }
      const tz = rect(document.querySelector('#time-zone')), fuel = rect(document.querySelector('#fuel'));
      const inside = R.l >= -0.5 && R.r <= vw + 0.5 && R.t >= hd.top - 0.5 && R.b <= hd.bottom + 0.5 && T.l >= R.l - 0.5 && T.r <= R.r + 0.5 && T.t >= R.t - 0.5 && T.b <= R.b + 0.5;
      return {scroll: document.documentElement.scrollWidth - vw, over, op, cover: cover.slice(0, 3), inside, R, T, tzOk: tz.w >= 44 && tz.h >= 44 && tz.l >= 0 && tz.r <= vw, fuelOk: fuel.w > 0 && fuel.h >= 44 && fuel.l >= 0 && fuel.r <= vw};
    });
    let g = await geo();
    ok(`header fits at ${w} with radio closed, Usage and timezone controls intact`,
      g.scroll <= 0 && !g.over.length && !g.op.length && !g.cover.length && g.inside && g.T.w >= 44 && g.T.h >= 44 && g.tzOk && g.fuelOk,
      JSON.stringify(g).slice(0, 500));
    await shoot(`${w}-closed`);

    await tap('#radio-toggle'); await wait(180); g = await geo(); r = await radio();
    const panel = await p.evaluate(() => {
      const el = document.querySelector('#radio-panel'), q = el.getBoundingClientRect(), name = e => e.id || e.value || e.tagName, hit = el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
      const tall = [...el.querySelectorAll('*')].filter(e => e.getClientRects().length).filter(e => { const c = e.getBoundingClientRect(); return c.left < q.left - 1 || c.right > q.right + 1; }).map(name);
      const blocked = [...el.querySelectorAll('button, input')].filter(e => e.getClientRects().length).filter(e => {
        const c = e.getBoundingClientRect();
        if (c.bottom > q.bottom + 1 || c.top < q.top - 1) return false;
        const top = document.elementFromPoint((c.left + c.right) / 2, (c.top + c.bottom) / 2);
        return !top || !el.contains(top);
      }).map(name);
      return {inView: hit && q.left >= -0.5 && q.right <= innerWidth + 0.5 && q.bottom <= innerHeight + 1 && q.width > 0 && q.height > 0, tall: tall.slice(0, 3), blocked, rect: [q.left, q.right, q.top, q.bottom].map(Math.round)};
    });
    ok(`tuner open at ${w}: on screen, reachable, nothing spills sideways`,
      r.panelHidden === false && r.expanded === 'true' && panel.inView && !panel.tall.length && !panel.blocked.length && g.scroll <= 0,
      JSON.stringify({panel, scroll: g.scroll}).slice(0, 420));

    await tap('#radio-stations label:nth-of-type(3)');
    await tap('#radio-play'); await stateIs('playing'); await wait(80); g = await geo(); r = await radio(); a = await rec();
    ok(`playing Chillstep is visible and header stays tidy at ${w}`,
      r.state === 'playing' && r.station === 'Chillstep and downtempo' && r.expanded === 'true' && r.playShown && a.activeSrc === STATIONS[2].url &&
      g.scroll <= 0 && !g.over.length && !g.op.length && !g.cover.length && g.inside,
      JSON.stringify({state: r.state, station: r.station, scroll: g.scroll, over: g.over, op: g.op, cover: g.cover}).slice(0, 420));
    await shoot(`${w}-playing`);
    ok(`no page errors at ${w}`, !p.errors.length, p.errors.join(' | '));
    await p.context().close();
  }

  // The wordmark used to push Wall off the right edge with a full row of gauges.
  // Use a two-digit hour in New York, both badges and the two numbered Grok accounts.
  const now = Date.parse('2026-01-15T16:30:00Z');
  await open(1600, 900, false, {calm: true, snapshot: true});
  await p.evaluate(m => tower.take(m), {
    now, all: true, machines: [{name: 'Studio', code: 'ST', heard: now, ok: true}], github: {ok: true},
    flights: Array.from({length: 12}, (_, i) => ({id: 'job' + i, cs: 'ST ' + (100 + i), p: 'acme/shop', n: 'Build ' + i,
      by: 'Codex', on: 'Studio', c: '#7cc7ff', ph: [[now - 60000, 'air', 'Took off']]})),
    crew: {ready: true, ok: true, crews: [], care: Array(12).fill({})},
    fuel: ['Antigravity', 'Claude', 'Codex', 'Grok Build 1', 'Grok Build 2', 'Muse'].map(name =>
      ({name, app: name.split(' ')[0].toLowerCase(), level: 'ok', left: 100, limits: []})),
  });
  await p.selectOption('#time-zone', 'America/New_York');
  for (const mode of ['tower', 'wall']) {
    if (mode === 'wall') {
      await p.goto(U + '#wall');
      await p.waitForSelector('html.wall');
    }
    for (const width of [1440, 1520, 1521, 1599, 1600, 1620, 1680, 1720, 1840, 1920]) {
      await p.setViewportSize({width, height: 900});
      const issues = await p.evaluate(() => {
        const wall = document.documentElement.classList.contains('wall');
        const controls = document.querySelectorAll(wall ? '.logo, #fuel, #time-zone, #radio-toggle, #full' : '.logo, nav a, #fuel, #time-zone, #radio-toggle, #full');
        const problems = [];
        let edge = 0;
        for (const el of controls) {
          const {left, right, top, bottom, width, height} = el.getBoundingClientRect();
          if (left < edge || right > document.documentElement.clientWidth || top < 0 || bottom > innerHeight || width < 44 || height < 44 ||
              !el.contains(document.elementFromPoint(left + width / 2, top + height / 2))) problems.push([el.id || el.hash, left, right]);
          edge = right;
        }
        const badges = [...document.querySelectorAll('#n-up, #n-care')];
        if (!wall && (badges.length !== 2 || badges.some(e => !e.offsetWidth || !e.innerText.startsWith('12')))) problems.push('badges');
        if (!wall && !document.querySelector('.radio-label').offsetWidth) problems.push('Radio label');
        const gauges = [...document.querySelectorAll('#fuel .tank b')];
        if (gauges.length !== 6 || gauges.some(e => !e.offsetWidth || e.textContent !== '100%')) problems.push('gauges');
        return problems;
      });
      ok(`all six gauges and clickable header controls fit at ${width} in ${mode}`, !issues.length, JSON.stringify(issues));
      if (width === 1440 || width === 1600) await shoot(`${width}-six-${mode}`);
    }
  }
  for (const width of [390, 320]) {
    await p.setViewportSize({width, height: 844});
    const fits = await p.evaluate(() => {
      const clock = document.querySelector('#clock'), zone = document.querySelector('#time-zone').getBoundingClientRect();
      return clock.scrollWidth <= clock.clientWidth + 1 && zone.right <= document.querySelector('#radio-toggle').getBoundingClientRect().left;
    });
    ok(`wall clock stays clear of Radio at ${width}`, fits);
  }
  ok('full header has no page errors or stream requests', !p.errors.length && quiet(), p.errors.join(' | '));
  await p.context().close();
}
