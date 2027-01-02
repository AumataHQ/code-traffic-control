// The fuel gauges, used like a person would, on made-up accounts.
const {fs, chromium, exe, ok, wait, D, ask, start: startKit, stop, J, rep} = require('./kit.cjs');
(async () => {
  const start = (port, data) => startKit(port, data, {MEISTERMOTO_FUEL_DIR: D + '/fuel', MEISTERMOTO_USAGE_DIR: D + '/usage'});
  const P = 4390 + Math.floor(Math.random() * 9), s = await start(P, 'fuel'), b = await chromium.launch({executablePath: exe}), H = 36e5, iso = h => new Date(Date.now() + h * H).toISOString(), T = (p, q) => p.textContent(q);
  const open = async (w, h, touch) => { const c = await b.newContext({viewport: {width: w, height: h}, hasTouch: !!touch, reducedMotion: 'reduce'}), p = await c.newPage(); p.logs = []; p.on('console', m => /error|warn/.test(m.type()) && p.logs.push(m.text())); p.on('pageerror', e => p.logs.push('ERR ' + e.message)); await p.goto(`http://127.0.0.1:${P}/`); await wait(800); return p; };
  const lim = (left, o = {}) => ({id: 'w', name: null, part: false, mins: 10080, left, resets: iso(90), ...o}), tank = (app, id, limits, o = {}) => ({app, id, name: null, read: iso(0), limits, ...o}), send = (ip, fuel, jobs = [J(1), J(2)]) => ask(P, ip, 'POST', '/report', {...rep(jobs), fuel}), state = async () => JSON.parse((await ask(P, '127.0.0.9', 'GET', '/state'))[1]);
  await send('127.0.0.2'); const p = await open(1440, 900); ok('a reporter that knows nothing of fuel is fine, and no gauge is shown', (await state()).flights.length === 2 && !await p.isVisible('#fuel'));
  await send('127.0.0.2', [tank('claude', 'c', [lim(70), lim(3, {id: 'f', name: 'Fable', part: true})])]); await wait(900);
  const alone = await p.evaluate(() => { const e = document.querySelector('#fuel'), t = [...e.querySelectorAll('.tank')].filter(x => x.getBoundingClientRect().width > 0), l = e.getAttribute('aria-label') || ''; return {n: t.length, title: t[0]?.title || '', pct: t[0]?.textContent.trim() || '', label: l, text: e.innerText}; });
  ok('a gauge appears without a reload', alone.n === 1 && alone.title === 'Claude' && /70%/.test(alone.pct) && /Claude/.test(alone.label) && /70%/.test(alone.label), JSON.stringify(alone)); ok('with enough left there’s no warning', !/Low on fuel/.test(await T(p, '#panel')));
  // the same account on two machines, read at different times
  for (const h of [-9, -6, -3]) { await send('127.0.0.3', [tank('codex', 'x', [lim(50 - 5 * (h + 9) / 3)], {read: iso(h)})]); await wait(400); }
  await send('127.0.0.3', [tank('codex', 'x', [lim(30)], {read: iso(0)}), tank('antigravity', 'g', [lim(24.4, {id: 'a', name: 'Gemini'}), lim(93, {id: 'b', name: 'Claude and GPT'})])], [J(9, {app: 'muse'})]); await send('127.0.0.4', [tank('codex', 'x', [lim(48)], {read: iso(-8)}), tank('claude', 'z', [lim(90, {resets: iso(-9)})], {name: 'Claude · Account 2', read: iso(-99)})], [J(11), J(12, {app: 'cursor'})]); await wait(900);
  const f = (await state()).fuel; ok('machines on one account share a tank, with the newest reading', f.filter(t => t.app === 'codex').length === 1 && f.find(t => t.app === 'codex').left === 30, JSON.stringify(f.map(t => [t.name, t.left, t.level])));
  ok('the pace is worked out from past readings', f.find(t => t.app === 'codex').level === 'short'); const order = await p.evaluate(() => { const e = document.querySelector('#fuel'), l = e.getAttribute('aria-label') || ''; return {titles: [...e.querySelectorAll('.tank')].filter(x => x.getBoundingClientRect().width > 0).map(x => x.title), pct: [...e.querySelectorAll('.tank')].filter(x => x.getBoundingClientRect().width > 0).map(x => (x.textContent.match(/\d+(\.\d+)?%/) || [''])[0]), label: l}; });
  ok('the one in most trouble comes first', order.titles.join() === 'Antigravity,Codex,Claude' && order.pct.join() === '24%,30%,70%' && /Antigravity[^,]*24%/.test(order.label) && /Codex[^,]*30%/.test(order.label) && /Claude[^,]*70%/.test(order.label) && order.label.indexOf('Antigravity') < order.label.indexOf('Codex') && order.label.indexOf('Codex') < order.label.indexOf('Claude'), JSON.stringify(order)); ok('warnings are named in the panel', /Antigravity is down to 24% for Gemini/.test(await T(p, '#panel')) && /Codex won’t last until it refills/.test(await T(p, '#panel')) && /Runs out about/.test(await T(p, '#panel')));
  const homeWarnings = await p.locator('#panel').innerText(); ok('home gives the Low on fuel details before opening the list', /Low on fuel/.test(homeWarnings) && /Antigravity is down to 24%/.test(homeWarnings), homeWarnings);
  await p.click('#fuel'); let d = await T(p, '#panel'); ok('the gauges open the details', /What’s left of each subscription/.test(d) && /Fable, week3% left/.test(d) && await p.getAttribute('#fuel', 'aria-pressed') === 'true', d); ok('provider names and warning state stay readable in details', /Claude/.test(d) && /70% left/.test(d), d); ok('what can’t be read is said, not guessed', /Claude · Account 2\. Last read/.test(d) && /Cursor and Muse don’t say/.test(d) && !/90%/.test(d)); ok('the planes stay lit', await p.evaluate(() => [...document.querySelectorAll('.pl')].every(e => e.style.opacity === '1')));
  ok('full provider names and the warning reading stay readable in details', /Antigravity/.test(d) && /Codex/.test(d) && /Claude/.test(d) && /70% left/.test(d) && /Gemini, week24% left/.test(d), d); await p.keyboard.press('Escape'); ok('and Escape goes back', /Landed today/.test(await T(p, '#panel'))); await p.click('nav a:nth-child(2)'); await p.click('#fuel'); ok('they work from the board too', await p.isVisible('#cv') && /What’s left/.test(await T(p, '#panel')));
  await send('127.0.0.3', [tank('codex', 'x', [lim(0)], {credits: 58933.9})], [J(9), J(10)]); await wait(900); d = await T(p, '#panel'); ok('an empty tank with credits says it runs on them', /Empty\. Refills/.test(d) && /Running on credits: 58,933\./.test(d), d); await p.keyboard.press('Escape'); await wait(200); ok('and it’s first in the panel', /Codex is out of fuel/.test(await T(p, '#panel')) && /Running on its credits/.test(await T(p, '#panel')));
  await send('127.0.0.2', [{app: 'claude'}, {app: 'nope', id: 'q', read: iso(0), limits: []}, tank('claude', 'c', [lim('<b>9')]), null, tank('claude', 'k', [lim(55)], {name: '<img src=x onerror=alert(1)>'})]); await wait(900); ok('a reading it can’t make out costs no planes and runs nothing', (await state()).flights.length === 6 && await p.locator('#fuel img').count() === 0 && await p.locator('#fuel script').count() === 0 && (await state()).machines[0].ok);
  await send('127.0.0.2', [tank('claude', 'c', [lim(70)]), tank('antigravity', 'g', [lim(24, {name: 'Gemini'})])]); await wait(400); ok('no page errors', !p.logs.length, p.logs.join()); await p.screenshot({path: (process.env.SHOTS || D) + '/fuel-home.png'}); await p.click('#fuel'); await wait(200); await p.screenshot({path: (process.env.SHOTS || D) + '/fuel-open.png'});
  // Collapsed layouts: gauges sit inside #fuel, clear of every header control; past the room for them the rest collapse to a count.
  const fits = (n, tag, names = ['Antigravity', 'Codex', 'Claude']) => Promise.all([[1920, 1080], [1280, 800], [1121, 760], [1000, 700], [820, 1100], [761, 900], [390, 844, 1], [360, 740, 1], [320, 640, 1]].map(async ([w, h, t]) => {
    const q = await open(w, h, t), r = await q.evaluate(n => {
      const visible = e => !e.closest('[hidden]') && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none', box = s => document.querySelector(s).getBoundingClientRect(), L = ['.logo', 'nav', '#fuel', '.clock', '#radio-toggle', '.full'].filter(s => visible(document.querySelector(s))).map(box), fuel = box('#fuel'), hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
      const shown = [...document.querySelectorAll('#fuel .tank')].filter(visible), more = document.querySelector('#fuel .more'), moreText = more && visible(more) ? more.textContent.trim() : '', extra = +(moreText.match(/^\+(\d+)$/) || [0, 0])[1], label = document.querySelector('#fuel').getAttribute('aria-label') || '';
      return [document.documentElement.scrollWidth <= innerWidth && L.every(a => a.width && a.left >= 0 && a.right <= innerWidth) && box('header').height < 120, !L.some((a, i) => L.slice(i + 1).some(b => hit(a, b))), box('#fuel').height >= 44, shown.length + extra, shown.every(e => { const b = e.getBoundingClientRect(); return b.left >= fuel.left - 1 && b.right <= fuel.right + 1; }), shown.length + extra === n && moreText === (shown.length < n ? '+' + (n - shown.length) : ''), label];
    }, n);
    const [okFit, clear, tall, count, inside, more, label] = r, named = names.every(n => label.includes(n)), pct = (label.match(/\d+(\.\d+)?% left/g) || []).length === n;
    ok(`${n} gauges fit at ${w}`, okFit && clear && tall && inside && count >= 1 && count <= n, r.slice(0, 4).concat(inside).join());
    ok(`${n} gauges collapse with overflow at ${w}`, more && named && pct, `${more} ${label}`);
    await q.screenshot({path: (process.env.SHOTS || D) + `/fuel${tag}-${w}.png`}); await q.close();
  }));
  await fits(3, ''); await send('127.0.0.2', [tank('claude', 'c', [lim(70)]), tank('antigravity', 'g', [lim(24, {name: 'Gemini'})]), ...[2, 3, 4].map(i => tank('claude', 'more' + i, [lim(10 * i)], {name: 'Claude · Account number ' + i}))]); await wait(600); await fits(6, '-many', ['Antigravity', 'Codex', 'Claude', 'Claude · Account number 2', 'Claude · Account number 3', 'Claude · Account number 4']);
  await stop(s); const s2 = await start(P, 'fuel'), g = (await state()).fuel; ok('a restart forgets nothing', g.find(t => t.app === 'codex')?.left === 0 && g.length === 7, JSON.stringify(g.map(t => [t.name, t.left]))); ok('server log is clean', !s.log && !s2.log, s.log + s2.log); await stop(s2);

  // Six gauges: the three Claude/Codex/Antigravity fixtures plus three made-up local quota fixtures (Muse, Grok Build 1, Grok Build 2).
  // Nothing real is read: provider-bars.db is a temp file in the usage-limits.py observations schema, in its own directory on its own port.
  const Q = 4400 + Math.floor(Math.random() * 9), FD = D + '/quota', DB = FD + '/provider-bars.db', now = Date.now(), at = now - 60000, reset = now + 3 * 864e5;
  fs.mkdirSync(FD, {recursive: true}); fs.writeFileSync(FD + '/fuel-sources.json', JSON.stringify({'0123456789abcdef0123': 'Muse', 'abcdef0123456789abcd': 'Grok Build 1', 'fedcba9876543210fedc': 'Grok Build 2'}));
  const seedSql = [
    ['0123456789abcdef0123', 'muse', 'session', 30, at, reset, 300, at],
    ['abcdef0123456789abcd', 'cursor', 'totalPercentUsed', 64, at, reset, 44640, at],
    ['fedcba9876543210fedc', 'cursor', 'totalPercentUsed', 78, at, reset, 44640, at],
  ];
  const code = [
    'import json, sqlite3, sys',
    'db, rows = sys.argv[1], json.loads(sys.stdin.read())',
    'conn = sqlite3.connect(db)',
    'conn.execute("""CREATE TABLE observations (',
    ' source_pseudonym TEXT NOT NULL,',
    ' driver TEXT NOT NULL CHECK (driver IN (\'muse\', \'cursor\')),',
    ' pool TEXT NOT NULL CHECK (pool IN (\'session\', \'weekly\', \'apiPercentUsed\', \'autoPercentUsed\', \'totalPercentUsed\')),',
    ' used_percent REAL NOT NULL CHECK (used_percent >= 0 AND used_percent <= 100),',
    ' checked_at INTEGER NOT NULL,',
    ' resets_at INTEGER,',
    ' window_duration_mins INTEGER,',
    ' observed_at INTEGER NOT NULL,',
    ' PRIMARY KEY (source_pseudonym, driver, pool, checked_at)) WITHOUT ROWID""")',
    'conn.executemany("INSERT INTO observations VALUES (?,?,?,?,?,?,?,?)", rows)',
    'conn.commit()',
    'print("ok")',
  ].join('\n');
  const py = require('child_process').execFileSync('python3', ['-c', code, DB], {input: JSON.stringify(seedSql), encoding: 'utf8'}).trim();
  if (py !== 'ok') throw new Error('quota fixture: ' + py);
  const startQ = (data) => startKit(Q, data, {MEISTERMOTO_FUEL_DIR: FD, MEISTERMOTO_USAGE_DIR: D + '/usage-quota'});
  const s3 = await startQ('fuel-six'), stateQ = async () => JSON.parse((await ask(Q, '127.0.0.9', 'GET', '/state', null, 'tower.test'))[1]), sendQ = (ip, fuel, jobs) => ask(Q, ip, 'POST', '/report', {...rep(jobs), fuel}), openQ = async (w, h, touch, mode) => { const c = await b.newContext({viewport: {width: w, height: h}, hasTouch: !!touch, reducedMotion: 'reduce'}), q = await c.newPage(); q.logs = []; q.on('console', m => /error|warn/.test(m.type()) && q.logs.push(m.text())); q.on('pageerror', e => q.logs.push('ERR ' + e.message)); await q.goto(`http://127.0.0.1:${Q}/${mode || ''}`); await wait(900); return q; };
  await sendQ('127.0.0.2', [tank('claude', 'c', [lim(70)]), tank('antigravity', 'g', [lim(24, {name: 'Gemini'})]), tank('codex', 'x', [lim(51)])], [J(1), J(2), J(3)]);
  const readSix = async () => { let state; for (const until = Date.now() + 3000; Date.now() < until;) { state = await stateQ(); if ((state.fuel || []).length >= 6) break; await wait(100); } return state.fuel || []; };
  const sf = await readSix();
  ok('six synthetic gauges reach the tower', sf.length === 6, JSON.stringify(sf.map(k => [k.app, k.name, k.left])));
  const q = await openQ(1440, 900), header = await q.evaluate(() => {
    const visible = e => !e.closest('[hidden]') && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none', rect = s => document.querySelector(s).getBoundingClientRect(), el = document.querySelector('#fuel'), fb = el.getBoundingClientRect(), hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1, L = ['.logo', 'nav', '#fuel', '.clock', '#radio-toggle', '.full'].filter(s => visible(document.querySelector(s))).map(rect);
    const tanks = [...el.querySelectorAll('.tank')], shown = tanks.filter(e => e.getBoundingClientRect().width > 0);
    return {
      fit: document.documentElement.scrollWidth <= innerWidth && fb.width > 0 && fb.right <= innerWidth && L.every(a => a.width && a.left >= 0 && a.right <= innerWidth && a.height >= 1) && !L.some((a, i) => L.slice(i + 1).some(b => hit(a, b))) && rect('header').height < 120,
      count: shown.length, all: tanks.length,
      marks: shown.length === 6 && shown.every(e => e.querySelector('svg.provider-mark') && /\d+(\.\d+)?%/.test(e.textContent) && e.title && e.title.trim().length > 0),
      titlePct: shown.map(e => [e.title, (e.textContent.match(/\d+(\.\d+)?%/) || [''])[0]]),
      inside: shown.every(e => { const b = e.getBoundingClientRect(); return b.left >= fb.left - 1 && b.right <= fb.right + 1; }),
      clearTanks: !shown.some((a, i) => shown.slice(i + 1).some(b => hit(a.getBoundingClientRect(), b.getBoundingClientRect()))),
      label: el.getAttribute('aria-label') || '',
    };
  });
  const fullNames = ['Antigravity', 'Codex', 'Claude', 'Muse', 'Grok Build 1', 'Grok Build 2'];
  ok('six gauges fit the desktop header at 1440px with provider marks and percentages', header.fit && header.count === 6 && header.all === 6 && header.marks && header.inside && header.clearTanks, JSON.stringify(header));
  const tankOrder = ['Grok Build 2', 'Antigravity', 'Grok Build 1', 'Codex', 'Claude', 'Muse'];
  ok('each header gauge has its full provider title and its percentage', header.titlePct.map(x => x[0]).sort().join() === fullNames.slice().sort().join() && header.titlePct.every(x => /^\d+(\.\d+)?%$/.test(x[1])), JSON.stringify(header.titlePct));
  ok('header gauges appear in the tower order (most trouble first)', header.titlePct.map(x => x[0]).join() === tankOrder.join(), JSON.stringify(header.titlePct));
  const inOrder = (label, names, pct) => { let at = -1, n = 0; return names.every(name => { const i = label.indexOf(name, at + 1); if (i <= at) return false; at = i; const re = new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^,]*?(\\d+(?:\\.\\d+)?)%'); const m = label.slice(i).match(re); if (!m) return false; n++; return pct ? (m[1] === pct[name]) : true; }) && n === names.length; };
  const expectPct = { 'Grok Build 2': '22', 'Grok Build 1': '36', Antigravity: '24', Codex: '51', Claude: '70', Muse: '70' };
  ok('the overall button is named with every account and percentage', inOrder(header.label, tankOrder, expectPct) && (header.label.match(/\d+(\.\d+)?%/g) || []).length === 6, header.label);
  const bodyText = await T(q, '#fuel'), visibleHeader = await q.evaluate(() => [...document.querySelectorAll('#fuel .tank')].filter(e => e.getBoundingClientRect().width > 0).map(e => e.innerText));
  ok('visible header text names no subscription in full', fullNames.every(n => visibleHeader.every(t => !t.includes(n))), JSON.stringify(visibleHeader));
  const q2 = await openQ(1440, 900); await q2.click('#fuel'); const details = await T(q2, '#panel');
  ok('full account names are listed in the details', fullNames.every(n => details.includes(n)) && /Muse[\s\S]*?70% left/.test(details) && /Grok Build 1[\s\S]*?36% left/.test(details) && /Grok Build 2[\s\S]*?22% left/.test(details), details.slice(0, 700));
  const grokLabels = await q.evaluate(() => [...document.querySelectorAll('#fuel .tank')].filter(e => e.getBoundingClientRect().width > 0 && /^grok/i.test(e.title)).map(e => [e.title, e.querySelector('sup')?.textContent || '']));
  ok('Grok Build accounts show their own number in the header and are named in the details', grokLabels.length === 2 && grokLabels.every(([title, number]) => { const match = /^Grok Build ([12])$/.exec(title); return !!match && number === match[1]; }) && /Grok Build 1[\s\S]*?36% left/.test(details) && /Grok Build 2[\s\S]*?22% left/.test(details), JSON.stringify({grokLabels, details: details.slice(0, 300)}));
  const narrowGrok = await q2.evaluate(() => { const t = document.querySelector('#fuel .tank'); return t ? [t.title, t.querySelector('sup')?.textContent || ''] : null; });
  ok('the first urgent Grok account keeps its own 2 marker on its own', narrowGrok && narrowGrok[0] === 'Grok Build 2' && narrowGrok[1] === '2', JSON.stringify(narrowGrok));
  ok('six gauges: no page errors', !q.logs.length && !q2.logs.length, q.logs.concat(q2.logs).join());
  await q.screenshot({path: (process.env.SHOTS || D) + '/fuel-six-1440.png'}); await q2.screenshot({path: (process.env.SHOTS || D) + '/fuel-six-open.png'}); await q.close(); await q2.close();

  // Wide wall layout: the six gauges show there too, clear of the clock.
  const wall = await openQ(1440, 900); await wall.goto(`http://127.0.0.1:${Q}/#wall`); await wait(700);
  const wr = await wall.evaluate(() => {
    const el = document.querySelector('#fuel'), fuel = el.getBoundingClientRect(), clock = document.querySelector('.clock').getBoundingClientRect(), hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1, shown = [...el.querySelectorAll('.tank')].filter(e => e.getBoundingClientRect().width > 0);
    return {wall: document.documentElement.classList.contains('wall'), shown: shown.length, count: el.querySelectorAll('.tank').length, marks: shown.every(e => e.querySelector('svg.provider-mark')), clock: clock.width > 0 && !hit(fuel, clock) && fuel.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth, label: el.getAttribute('aria-label') || '', text: el.textContent};
  });
  ok('wall mode at 1440px keeps all six gauges clear of the clock', wr.wall && wr.shown === 6 && wr.count === 6 && wr.marks && wr.clock && fullNames.every(n => wr.label.includes(n)) && fullNames.every(n => !wr.text.includes(n)), JSON.stringify(wr));
  ok('wall mode: no page errors', !wall.logs.length, wall.logs.join()); await wall.close();
  // Narrow layouts (normal and wall): the gauges collapse with overflow and never collide with header controls, or with the adjacent wall button where it is shown.
  const narrow = (n, tag) => Promise.all([[761, 900], [390, 844, 1], [360, 740, 1], [320, 640, 1]].map(async ([w, h, t]) => {
    for (const mode of ['', '#wall']) {
      const x = await openQ(w, h, t, mode), r = await x.evaluate(() => {
        const box = s => document.querySelector(s).getBoundingClientRect(), hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1, fuel = document.querySelector('#fuel'), fb = box('#fuel');
        const visible = e => !e.closest('[hidden]') && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none', controlNodes = ['.logo', 'nav', '#fuel', '.clock', '#radio-toggle', '.full'].map(s => document.querySelector(s)).filter(visible), controls = controlNodes.map(e => e.getBoundingClientRect()), radio = document.querySelector('#radio-toggle').getBoundingClientRect(), adjacent = box('.full').width > 0 ? hit(box('#fuel'), box('.full')) : false, full = box('.full').width > 0 && box('.full').right <= innerWidth && fullName(box('.full'));
        function fullName(b) { const e = document.querySelector('.full'); return e.getAttribute('aria-label') === 'Wall display' || !!e.getAttribute('aria-label') || !!e.title; }
        const shown = [...fuel.querySelectorAll('.tank')].filter(visible), overflow = fuel.querySelector('.more'), extra = overflow && visible(overflow) ? +(overflow.textContent.match(/^\+(\d+)$/) || [0, 0])[1] : 0, more = overflow ? visible(overflow) && overflow.textContent.trim() === '+' + extra && extra > 0 : false;
        return {
          page: document.documentElement.scrollWidth <= innerWidth && controls.every(b => b.width && b.left >= 0 && b.right <= innerWidth) && box('header').height < 120 && !controls.some((a, i) => controls.slice(i + 1).some(b => hit(a, b))) && !adjacent && (box('.full').width === 0 || full),
          count: shown.length, all: shown.length + extra, more, radio: visible(document.querySelector('#radio-toggle')) && radio.width >= 24 && radio.height >= 24 && radio.left >= 0 && radio.right <= innerWidth, inside: shown.every(e => { const b = e.getBoundingClientRect(); return b.left >= fb.left - 1 && b.right <= fb.right + 1; }),
          label: fuel.getAttribute('aria-label') || '', text: fuel.textContent, marks: shown.every(e => e.querySelector('svg.provider-mark')),
        };
      });
      const okNarrow = r.page && r.all === n && r.count > 0 && r.count < n && r.radio && r.more && r.inside && r.marks && ['Antigravity', 'Codex', 'Claude', 'Muse', 'Grok Build 1', 'Grok Build 2'].every(k => r.label.includes(k)) && !r.text.includes('Muse') && !r.text.includes('Grok Build');
      ok(`${n} gauges collapse within phone/wall at ${w}${mode ? ' ' + mode : ''}`, okNarrow, JSON.stringify(r));
      ok(`narrow ${w}${mode ? ' ' + mode : ''}: no page errors`, !x.logs.length, x.logs.join());
      await x.screenshot({path: (process.env.SHOTS || D) + `/fuel-${tag}-${w}${mode ? '-wall' : ''}.png`}); await x.close();
    }
  }));
  await narrow(6, 'six');
  ok('fixture tower log is clean', !s3.log, s3.log); await stop(s3);
  await b.close(); fs.rmSync(D, {recursive: true});
})().catch(e => { console.log('FAIL crashed', e.stack.slice(0, 600)); process.exit(1); });
