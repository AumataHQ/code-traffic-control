// Answering from the tower, on a private copy: who may, what's refused, and what the page shows. The machines are made up.
const {fs, path, chromium, exe, ok, wait, D, ago, start, stop, J, rep} = require('./kit.cjs'), http = require('http'), {DatabaseSync} = require('node:sqlite');
const P = 4410 + Math.floor(Math.random() * 9), V = P + 10, call = (from, method, url, body, headers = {}) => new Promise((r, j) => { const q = http.request({port: P, host: '127.0.0.1', localAddress: from, method, path: url, headers}, s => { let b = ''; s.on('data', d => b += d); s.on('end', () => { let v = b; try { v = JSON.parse(b); } catch {} r([s.statusCode, v]); }); }); q.on('error', j); q.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)); });
const own = {origin: `http://127.0.0.1:${P}`, 'content-type': 'application/json'}, phone = (body, h = own, from = '127.0.0.9') => call(from, 'POST', '/answer', body, h), studio = (jobs, results) => call('127.0.0.2', 'POST', '/report', {...rep(jobs), results}).then(r => r[1]);
const Q = (id, qs, o = {}) => ({id, since: ago(2), kind: 'user_input', text: qs[0]?.text || 'x', qs, can: true, why: null, ...o}), run = {text: 'Which runway?', options: [{label: 'Runway 1', about: 'The short one'}, {label: 'Runway 2', about: ''}], multi: false, free: true};
const A = J(1, {ask: Q('q1', [run], {since: ago(5)})}), Two = J(2, {id: 'codex:2', via: 'codex', url: 'codex://threads/2', ask: Q('q2', [{...run, text: 'Lights?', multi: true}, {text: 'Why?\nSay it <b>plainly</b>.', options: [], multi: false, free: true}], {since: ago(4)})}), Perm = J(3, {ask: {...Q('q3', [], {since: ago(3)}), kind: 'command', text: 'It wants permission to go on.', can: true, why: 'permission'}}), Cl = J(4, {id: 'claude:4', via: 'claude', url: null, ask: Q('q4', [{...run, text: 'Which gate?'}], {can: false, why: 'claude'})}), all = [A, Two, Perm, Cl];
// the browser comes in as a listed phone
const door = http.createServer((q, r) => { const u = http.request({port: P, host: '127.0.0.1', localAddress: '127.0.0.9', method: q.method, path: q.url, headers: q.headers}, s => { r.writeHead(s.statusCode, s.headers); s.pipe(r); }); u.on('error', () => r.destroy()); r.on('close', () => u.destroy()); q.pipe(u); });
(async () => {
  let s = await start(P, 'n'); await new Promise(r => door.listen(V, '127.0.0.1', r)); await studio(all); await wait(500);
  const yes = {flight: 't1@1', ask: 'q1', answers: [{pick: [1]}]}, code = async (...a) => (await phone(...a))[0];
  ok('this machine, an agent machine and a stranger can’t answer', await code(yes, own, '127.0.0.1') === 403 && await code(yes, own, '127.0.0.2') === 403 && await code(yes, own, '127.0.0.4') === 403 && await code(yes, own, '127.0.0.8') === 403);
  ok('another site can’t answer through your browser', await code(yes, {...own, origin: 'http://evil.example'}) === 403 && await code(yes, {'content-type': 'application/json'}) === 403 && await code(yes, {...own, 'content-type': 'text/plain'}) === 403 && (await call('127.0.0.9', 'OPTIONS', '/answer', undefined, own))[0] === 405 && (await phone(yes, {...own, host: 'evil.example'}))[0] === 421);
  ok('permission prompts and Claude Code are left to their app', await code({flight: 't3@1', ask: 'q3', answers: [{say: 'yes'}]}) === 409 && await code({flight: 'claude:4@1', ask: 'q4', answers: [{pick: [0]}]}) === 409);
  ok('only a real answer to a question that’s open', (await Promise.all([{...yes, ask: 'old'}, {...yes, flight: 't9@1'}, {...yes, answers: [{pick: [5]}]}, {...yes, answers: [{pick: [0, 1]}]}, {...yes, answers: []}, {...yes, answers: [{say: 'x'.repeat(4001)}]}, 'nonsense', '[]', 'null'].map(b => code(b)))).every(c => c === 409));
  ok('nothing was passed on', !(await studio(all)).answers.length);
  ok('a good answer is taken, once', await code(yes) === 200 && (await phone({...yes, answers: [{pick: [0]}]}))[1].error === 'It already has an answer.');
  const other = (await call('127.0.0.3', 'POST', '/report', rep([])))[1].answers.length, got = (await studio(all)).answers, again = (await studio(all)).answers; ok('only its own machine gets it, by the choice’s place', other === 0 && got.length === 1 && got[0].job === 't1' && got[0].ask === 'q1' && JSON.stringify(got[0].answers) === '[{"pick":[1]}]'); ok('it’s offered again until the machine reports back', again[0]?.id === got[0].id);
  await call('127.0.0.3', 'POST', '/report', {...rep([]), results: [{id: got[0].id, ok: true}]}); ok('another machine can’t settle it', (await studio(all)).answers.length === 1);
  ok('a failure is kept, and it can be tried again', !(await studio(all, [{id: got[0].id, ok: false, error: 'It was busy'}])).answers.length && await code(yes) === 200);
  await stop(s); s = await start(P, 'n'); await wait(300); const g2 = (await studio(all)).answers; ok('a restart loses nothing', g2.length === 1 && g2[0].id !== got[0].id);
  await stop(s); { const db = new DatabaseSync(D + '/n/tower.db'); db.exec(`update answer set at=at-${11 * 6e4}`); ok('each answer is on record with its device', db.prepare('select count(*) n from answer where device=? and said=?').get('phone', 'Runway 2').n === 2); db.close(); } s = await start(P, 'n'); await studio(all); await wait(500); ok('one that nobody picked up runs out', !(await studio(all)).answers.length);
  // a reporter whose question IDs change form: one validated tagged transition only
  const briefSeq = async job => (await call('127.0.0.1', 'GET', '/state'))[1].briefing.active.find(x => x.f === job)?.seq;
  const A7 = J(7, {ask: Q('old7', [run])});
  const A7n = {...J(7, {ask: {...Q('v2.new7', [run]), since: A7.ask.since}}), runs: A7.runs};
  await studio([...all, A7]); await wait(600);
  const seq7 = await briefSeq('t7@1');
  ok('an answer queues under the ID the tower last saw', (await phone({flight: 't7@1', ask: 'old7', answers: [{pick: [0]}]}))[0] === 200);
  const bridged = (await studio([...all, A7n])).answers.find(a => a.job === 't7');
  await wait(600);
  ok('the same answer arrives addressed to the new ID, once', bridged?.ask === 'v2.new7' && (await phone({flight: 't7@1', ask: 'v2.new7', answers: [{pick: [1]}]}))[1].error === 'It already has an answer.');
  ok('its briefing item keeps the sequence it had before the transition', seq7 !== undefined && await briefSeq('t7@1') === seq7, String(seq7));
  await stop(s); s = await start(P, 'n'); await wait(300); await studio([...all, A7n]); await wait(600);
  ok('the alias and its briefing item survive a restart', await briefSeq('t7@1') === seq7 && (await studio([...all, A7n])).answers.some(a => a.id === bridged.id));
  await studio([...all, {...A7n, ask: null}], [{id: bridged.id, ok: true}]);
  const A9 = J(9, {ask: Q('old9', [run])}), A9n = {...A9, ask: {...A9.ask, id: 'v2.new9'}};
  await studio([...all, A9]); await wait(600);
  ok('a pre-upgrade answer queues', (await phone({flight: 't9@1', ask: 'old9', answers: [{pick: [0]}]}))[0] === 200);
  const delivered = (await studio([...all, A9])).answers.find(a => a.job === 't9');
  await studio([...all, A9], [{id: delivered.id, ok: true}]); await studio([...all, A9n]); await wait(600);
  ok('an already delivered answer cannot be sent again after upgrade', (await phone({flight: 't9@1', ask: 'v2.new9', answers: [{pick: [1]}]}))[1].error === 'It already has an answer.');
  // a different question on the same job and run, same wording at a different time, gets nothing stale
  const A8 = J(8, {ask: Q('old8', [run])});
  const A8n = {...J(8, {ask: {...Q('v2.new8', [run]), since: new Date(Date.parse(A8.ask.since) + 60000).toISOString()}}), runs: A8.runs};
  await studio([...all, A8]); await wait(600);
  ok('an answer queues for the first of two lookalike questions', (await phone({flight: 't8@1', ask: 'old8', answers: [{pick: [0]}]}))[0] === 200);
  const stale = (await studio([...all, A8n])).answers.find(a => a.job === 't8');
  ok('a stale answer is never transferred to the next question', stale?.ask === 'old8', stale?.ask);
  await wait(600);
  ok('the next question can still be answered itself', (await phone({flight: 't8@1', ask: 'v2.new8', answers: [{pick: [1]}]}))[0] === 200);
  const fresh8 = (await studio([...all, A8n])).answers.filter(a => a.job === 't8');
  await studio([...all, {...A8n, ask: null}], fresh8.map(a => ({id: a.id, ok: true})));
  // the page
  const b = await chromium.launch({executablePath: exe}), open = async (w, h, port = V, o = {}) => { const p = await (await b.newContext({viewport: {width: w, height: h}, reducedMotion: 'reduce', ...o})).newPage(); p.setDefaultTimeout(4000); p.logs = []; p.on('pageerror', e => p.logs.push(e.message)); await p.goto(`http://127.0.0.1:${port}/`); await wait(700); return p; }, T = (p, q) => p.textContent(q), SHOTS = process.env.SHOTS || D;
  let p = await open(1440, 900); const c1 = p.locator('.ask', {hasText: 'Which runway?'}).first(), c2 = p.locator('.ask', {hasText: 'Lights?'});
  ok('the card says it didn’t get through last time', /didn’t pick it up in time/.test(await c1.textContent())); ok('no answer, no send', await c1.locator('[data-send]').isDisabled() && /Choose an answer/.test(await c1.textContent()));
  await c1.locator('.pickone').nth(1).click(); ok('the button says what it will send', await c1.locator('[data-send]').textContent() === 'Send “Runway 2”'); await p.screenshot({path: SHOTS + '/ans-wide.png'});
  await c1.locator('textarea').click(); await p.keyboard.type('The one by '); await studio([...all, J(11), J(12)]); await wait(500); await p.keyboard.type('the lake'); ok('what you type survives an update, and replaces the choice', await c1.locator('textarea').inputValue() === 'The one by the lake' && await c1.locator('input:checked').count() === 0 && await c1.locator('[data-send]').textContent() === 'Send answer');
  ok('text from an agent stays text', /Say it <b>plainly<\/b>\./.test(await c2.textContent())); await c2.locator('.pickone').nth(0).click(); await c2.locator('.pickone').nth(1).click(); ok('several questions need several answers', /Answer each one/.test(await c2.textContent())); await c2.locator('textarea').last().fill('Because.');
  await c2.locator('[data-send]').click(); await wait(400); ok('it says it’s on its way', /Sending “Runway 1, Runway 2\. Because\.” to Studio/.test(await c2.textContent()) && await c2.locator('[data-send]').count() === 0);
  const g3 = (await studio(all)).answers; ok('both answers arrive', JSON.stringify(g3[0]?.answers) === '[{"pick":[0,1]},{"say":"Because."}]'); await studio([A, {...Two, ask: null}, Perm, Cl], [{id: g3[0].id, ok: true}]); await wait(600);
  ok('then that it’s back to work', /Answered “Runway 1, Runway 2\. Because\.”\. It’s back to work/.test(await T(p, '#panel'))); await p.evaluate(() => tower.choose({k: 'flight', id: 'codex:2@1'})); await wait(100); ok('and the flight’s log keeps your answer', /You answered “Runway 1, Runway 2\. Because\.”/.test(await T(p, '.log'))); await p.keyboard.press('Escape');
  await wait(6500); ok('the card goes away', !/back to work\./.test(await T(p, '#panel'))); ok('why it can’t be answered here', /Permission prompts are only answered in the app itself/.test(await T(p, '#panel')) && /Claude Code doesn’t take answers from outside/.test(await T(p, '#panel')));
  await p.evaluate(() => tower.choose({k: 'flight', id: 't1@1'})); await wait(100); ok('the flight’s own page has the card, words kept', await p.locator('#panel .ask textarea').inputValue() === 'The one by the lake' && await p.locator('#panel .ask').count() === 1); await p.screenshot({path: SHOTS + '/ans-flight.png'});
  // a phone, by keyboard and touch
  const m = await open(390, 844, V, {hasTouch: true, isMobile: true}), k = m.locator('#turn .ask').first(); ok('on a phone the card is above the scope', await k.isVisible() && await m.evaluate(() => document.querySelector('#turn').getBoundingClientRect().top < document.querySelector('#radar').getBoundingClientRect().top && document.documentElement.scrollWidth <= innerWidth)); const h = await k.locator('.pickone').evaluateAll(l => l.map(x => x.getBoundingClientRect().height)); ok('choices are big enough to tap', Math.min(...h) >= 44, h.join()); await k.locator('.pickone').first().tap(); await m.screenshot({path: SHOTS + '/ans-phone.png'}); await k.locator('[data-send]').tap(); await wait(300); const g4 = (await studio(all)).answers; ok('a phone can answer', g4[0]?.job === 't1');
  await studio([{...A, ask: null}, Perm, Cl], [{id: g4[0].id, ok: true}]); await wait(500); ok('the other screen sees it was answered', /You answered “Runway 1”/.test(await T(p, '.log')));
  await p.evaluate(() => tower.choose({k: 'home'})); await studio([J(1, {ask: Q('q9', [{...run, free: false}])}), Perm, Cl]); await wait(500); const c9 = p.locator('.ask', {hasText: 'Which runway?'}).first(); ok('no text box when only its choices will do', await c9.locator('textarea').count() === 0 && await code({flight: 't1@1', ask: 'q9', answers: [{say: 'no'}]}) === 409); await c9.locator('input').first().focus(); await p.keyboard.press('Space'); await p.keyboard.press('Tab'); await p.keyboard.press('Enter'); await wait(300); ok('it works by keyboard', (await studio([J(1, {ask: Q('q9', [{...run, free: false}])})])).answers.length === 1);
  const u = await open(1440, 900), news = v => u.evaluate(v => { window.old = 1; tower.take({now: Date.now(), v, flights: []}); }, v), old = async () => { await wait(900); return u.evaluate(() => window.old === 1); }; await studio([J(1, {ask: Q('q10', [run])}), J(5, {id: 't5', repo: null, ask: null})]); await wait(500);
  await u.locator('.ask textarea').first().fill('half a thought'); await news('newer'); ok('a new version waits while you’re writing', await old()); await u.locator('.ask textarea').first().fill(''); await news('newer'); ok('then an open page loads it by itself', !await old());
  const z = await open(1440, 900, P); ok('a screen that may not answer gets the link instead', await z.locator('[data-send]').count() === 0); ok('no page errors', ![...p.logs, ...m.logs, ...z.logs, ...u.logs].length, [...p.logs, ...m.logs].join());
  await b.close(); door.closeAllConnections(); door.close(); await stop(s); fs.rmSync(D, {recursive: true}); process.exit();
})().catch(e => { console.log('FAIL crashed', e.stack.slice(0, 700)); process.exit(1); });
