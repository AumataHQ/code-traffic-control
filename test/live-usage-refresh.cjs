// Isolated tower, private fixture home, simulated T3 transport and quota CLIs.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {spawn, execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {DatabaseSync} = require('node:sqlite');
const {fs, path, chromium, exe, D, wait, ask} = require('./kit.cjs');
const store = D + '/store', home = D + '/t3home', shots = process.env.SHOTS || D;
const source = driver => createHash('sha256').update('ctc.usage-limits.v1\0' + driver + '\0fixture:' + driver).digest('hex').slice(0, 20);
const write = (name, body) => fs.writeFileSync(D + '/' + name, body, {mode: 0o700});
const calls = () => fs.readFileSync(D + '/calls', 'utf8').trim().split('\n');
const until = async fn => {
  for (let i = 0; i < 120; i++) { if (await fn()) return; await wait(50); }
  throw Error('Timed out waiting for ' + fn);
};

(async () => {
  fs.mkdirSync(home + '/userdata', {recursive: true});
  fs.mkdirSync(store);
  write('t3home/userdata/environment-id', 'fixture');
  write('t3home/userdata/server-runtime.json', '{"port":1234}');
  write('store/fuel-sources.json', JSON.stringify({[source('muse')]: 'Muse', [source('cursor')]: 'Grok Build 1'}));
  const now = Date.now(), fourHoursAgo = now - 4 * 3600000, stale = now - 8 * 3600000;
  write('cached', JSON.stringify({readAt: new Date(now).toISOString(), accounts: [
    {id: 'fixture:muse', driver: 'muse', limits: {checkedAt: new Date(fourHoursAgo).toISOString(),
      windows: [{id: 'session', usedPercent: 25, resetsAt: new Date(now + 3600000).toISOString(), windowDurationMins: 300}]}},
    {id: 'fixture:muse', driver: 'muse', limits: {checkedAt: new Date(stale).toISOString(),
      windows: [{id: 'weekly', usedPercent: 66, resetsAt: new Date(now + 5 * 86400000).toISOString(), windowDurationMins: 10080}]}},
  ]}));
  write('t3mode', 'partial');
  write('fail', '');
  write('t3', `#!/bin/sh
case "$*" in
  "usage limits") cat "$HOME/cached";;
  "auth session issue --json --scope orchestration:read --ttl 30s --label CTC usage") echo '{"sessionId":"fixture","token":"fixture-only"}';;
  "auth session revoke fixture") echo revoke >> "$HOME/calls";;
  *) exit 1;;
esac`);
  // The system PATH may find the unrelated MusE audio sequencer first.
  write('muse', '#!/bin/sh\necho wrong-muse >> "$HOME/calls"\nexit 1\n');
  fs.mkdirSync(D + '/.local/bin', {recursive:true});
  write('.local/bin/muse', `#!/usr/bin/python3
import json, os, sys, time
assert sys.argv[1:] == ['usage', '--json']
base = os.environ["HOME"]
with open(base + '/calls', 'a') as f: print("muse", file=f)
time.sleep(.4)
if os.path.exists(base + '/fail'):
    print(json.dumps({"schemaVersion":1, "allowance":None, "hint":"private canary"}))
else:
    now = int(time.time()*1000)
    print(json.dumps({"schemaVersion":1,"allowance":{"asOfMs":now,"window":{"usedPercent":11,"resetsAtMs":now+3600000},"weekly":{"usedPercent":91,"resetsAtMs":now+86400000}}}))
`);
  write('fake.mjs', `
import fs from 'node:fs';
const interval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...args) => {
  if (ms === 600000) process.on('message', m => { if (m === 'tick') fn(); });
  return interval(fn, ms, ...args);
};
globalThis.WebSocket = class {
  constructor(url, options) {
    if (!url.startsWith('ws://127.0.0.1:1234/') || options.headers.Authorization !== 'Bearer fixture-only') throw Error();
    queueMicrotask(() => this.onopen());
  }
  send(text) {
    const {tag, payload, id} = JSON.parse(text);
    if (tag === 'server.refreshProviders' && (!payload.fresh || !payload.limitsOnly)) throw Error();
    fs.appendFileSync(process.env.HOME+'/calls', tag+'\\n');
    const at = Date.now(), iso = new Date(at).toISOString();
    const mode = fs.existsSync(process.env.HOME + '/t3mode') ? fs.readFileSync(process.env.HOME + '/t3mode', 'utf8').trim() : 'cursor-only';
    const cursorLimits = {checkedAt:iso,windows:[{id:'totalPercentUsed',usedPercent:29,windowDurationMins:10080}]};
    const providers = [{enabled:true,instanceId:'cursor',driver:'cursor',usageLimits:cursorLimits}];
    if (mode === 'partial') {
      providers.push({enabled:true,instanceId:'muse',driver:'muse',usageLimits:{checkedAt:iso,windows:[
        {id:'weekly',usedPercent:40,resetsAt:new Date(at+5*86400000).toISOString(),windowDurationMins:10080}
      ]}});
    } else if (mode === 'complete') {
      providers.push({enabled:true,instanceId:'muse',driver:'muse',usageLimits:{checkedAt:iso,windows:[
        {id:'session',usedPercent:18,resetsAt:new Date(at+3*3600000).toISOString(),windowDurationMins:300},
        {id:'weekly',usedPercent:42,resetsAt:new Date(at+5*86400000).toISOString(),windowDurationMins:10080}
      ]}});
    }
    queueMicrotask(() => this.onmessage({data:JSON.stringify({requestId:id,exit:{_tag:'Success',value:{providers}}})}));
  }
  close() {}
};`);
  const env = {HOME: D, T3CODE_HOME: home, PATH: D + ':/usr/bin:/bin', MEISTERMOTO_CONFIG: D + '/config.json',
    MEISTERMOTO_DATA: D + '/data', MEISTERMOTO_PORT: '0', MEISTERMOTO_LOCAL: '1', MEISTERMOTO_NO_GITHUB: '1',
    MEISTERMOTO_FUEL_DIR: store, MEISTERMOTO_USAGE_DIR: store};
  execFileSync('python3', ['-I', 'usage-limits.py'], {env});
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', D + '/fake.mjs', 'server.js'],
    {env, stdio: ['ignore', 'pipe', 'pipe', 'ipc']});
  let browser, childEmpty, errors = '';
  child.stderr.on('data', b => errors += b);
  try {
    const port = +String((await once(child.stdout, 'data'))[0]).match(/127\.0\.0\.1:(\d+)/)[1];
    const url = 'http://127.0.0.1:' + port, state = async () => (await fetch(url + '/state')).json();
    const post = (origin = url, body = '{}') => fetch(url + '/refresh-usage', {method:'POST', headers:{origin,'content-type':'application/json'}, body});
    assert.equal((await post('http://wrong.test')).status, 403);
    assert.equal((await post(url, '[]')).status, 400);
    assert.equal((await ask(port, '127.0.0.2', 'POST', '/refresh-usage', '{}'))[0], 403);
    assert.equal((await state()).fuel[0].read, stale);
    browser = await chromium.launch({executablePath: exe});
    const page = await browser.newPage({viewport:{width:1440,height:900}, reducedMotion:'reduce'});
    page.on('pageerror', e => errors += e.message);
    await page.goto(url);
    await page.click('#fuel');
    const button = page.getByRole('button',{name:'Refresh', exact:true}), status = page.locator('#usage-status');
    assert.match(await page.innerText('#panel'), /34% left/);
    // 1. Single fresh native Muse weekly + failed CLI fallback: keeps valid fresh native weekly,
    // preserves 4h-old session, refuses false success, and clearly shows older session age.
    await button.press('Enter');
    await until(() => button.isDisabled());
    assert.match(await status.innerText(), /Checking/);
    assert.equal((await post()).status, 202);
    await until(async () => !(await state()).refresh.busy && (await state()).refresh.since > 0);
    assert.deepEqual(calls(), ['server.refreshProviders','server.getConfig','revoke','muse']);
    const partial = await state(), partialMuse = partial.fuel.find(t => t.name === 'Muse');
    assert.deepEqual(partial.refresh.missing, ['Muse']);
    assert.equal(partialMuse.read, fourHoursAgo);
    assert.equal(partialMuse.limits.find(l => l.id === 'session').read, fourHoursAgo);
    assert.equal(partialMuse.limits.find(l => l.id === 'session').left, 75);
    assert.ok(partialMuse.limits.find(l => l.id === 'weekly').read >= partial.refresh.since);
    assert.equal(partialMuse.limits.find(l => l.id === 'weekly').left, 60);
    await until(async () => (await status.innerText()) === 'No fresh reading from Muse.');
    const partialText = await page.innerText('#panel');
    assert.match(partialText, /Session, 5 hours[\s\S]*75% left[\s\S]*Last read .* \(4 h ago\)\./);
    assert.match(partialText, /Weekly, week[\s\S]*60% left[\s\S]*Last read /);
    await page.screenshot({path:path.join(shots,'usage-refresh-partial.png')});
    // 2. Single fresh native Muse weekly + successful CLI fallback: keeps native weekly (60% left,
    // not fallback's 9% left), adds fresh session (89% left) with no duplicate weekly row.
    fs.unlinkSync(D + '/fail');
    const prevPartial = partial.refresh.since;
    await button.press('Enter');
    await until(async () => (await state()).refresh.since > prevPartial && !(await state()).refresh.busy);
    await until(async () => (await status.innerText()) === 'Usage checked.');
    assert.equal(calls().filter(x => x === 'muse').length, 2);
    const merged = await state(), mergedMuse = merged.fuel.find(t => t.name === 'Muse');
    assert.ok(mergedMuse.read >= merged.refresh.since && mergedMuse.left === 60);
    assert.equal(mergedMuse.limits.find(l => l.id === 'session').left, 89);
    assert.equal(mergedMuse.limits.find(l => l.id === 'weekly').left, 60);
    assert.ok(mergedMuse.limits.every(l => l.read >= merged.refresh.since));
    const db = new DatabaseSync(store + '/provider-bars.db', {readOnly: true});
    const freshPools = db.prepare('select pool, count(*) n from observations where source_pseudonym = ? and driver = ? and checked_at >= ? group by pool order by pool').all(source('muse'), 'muse', merged.refresh.since);
    db.close();
    assert.deepEqual(freshPools.map(r => [r.pool, r.n]), [['session', 1], ['weekly', 1]]);
    assert.ok(await button.evaluate(b => b === document.activeElement));
    const mergedText = await page.innerText('#panel');
    assert.match(mergedText, /89% left/);
    assert.match(mergedText, /60% left/);
    assert.doesNotMatch(mergedText, /4 h ago/);
    await page.screenshot({path:path.join(shots,'usage-refresh.png')});
    // 3. Complete native Muse reading (both session and weekly fresh): skips CLI fallback.
    write('t3mode', 'complete');
    const prevMerged = merged.refresh.since;
    await button.click();
    await until(async () => (await state()).refresh.since > prevMerged && !(await state()).refresh.busy);
    await until(async () => (await status.innerText()) === 'Usage checked.');
    assert.equal(calls().filter(x => x === 'muse').length, 2);
    const good = await state(), muse = good.fuel.find(t => t.name === 'Muse');
    assert.ok(muse.read >= good.refresh.since && muse.left === 58);
    assert.equal(muse.limits.find(l => l.id === 'session').left, 82);
    assert.equal(muse.limits.find(l => l.id === 'weekly').left, 58);
    assert.match(await page.innerText('#panel'), /58% left/);
    // 4. Closed-panel 10-minute timer tick + failed Muse: preserves last good Muse data, updates Grok Build 1.
    write('t3mode', 'cursor-only');
    write('fail', '');
    await page.keyboard.press('Escape');
    child.send('tick');
    await until(async () => (await state()).refresh.missing?.includes('Muse'));
    assert.equal(calls().filter(x => x==='muse').length, 3);
    const after = await state();
    assert.deepEqual(after.fuel.find(t => t.name === 'Muse'), muse);
    assert.ok(after.fuel.find(t => t.app === 'grok').read > good.fuel.find(t => t.app === 'grok').read);
    assert.ok(!JSON.stringify(after).includes(source('muse')) && !JSON.stringify(after).includes('private canary'));
    await page.setViewportSize({width:390,height:844});
    await page.click('#fuel');
    await until(async () => (await status.innerText()).includes('No fresh reading from Muse'));
    assert.ok(await button.isEnabled());
    await page.locator('#panel').screenshot({path:path.join(shots,'usage-refresh-failure.png')});
    // 5. On a manual retry, the reporter receives the same ticket on repeated
    // heartbeats. A full response acknowledges it without retiming old fuel.
    const report = async body => JSON.parse((await ask(port, '127.0.0.2', 'POST', '/report', body))[1]);
    const full = {v:1, ok:true, jobs:[], fuelCheck:0, fuel:[{id:'fixture', app:'claude', read:new Date(stale).toISOString(),
      limits:[{id:'weekly', mins:10080, left:71}]}]};
    await report(full);
    await button.click();
    await until(async () => (await state()).refresh.busy);
    const beat = {v:1,same:true}, ticket = (await report(beat)).refreshFuel;
    assert.ok(ticket > 0);
    assert.equal((await report(beat)).refreshFuel, ticket);
    assert.equal((await report({...full,fuelCheck:ticket})).refreshFuel, undefined);
    await until(async () => !(await state()).refresh.busy);
    const failed = await state();
    assert.equal(failed.refresh.reported, false);
    assert.equal(failed.fuel.find(t => t.app === 'claude').read, stale);
    assert.deepEqual(failed.fuel.find(t => t.name === 'Muse'), muse);
    assert.equal(calls().filter(x => x==='muse').length, 4);
    // 6. Empty reporter case: no local provider map and no fuel yet, but a connected reporter
    // supports fuel checks -> #fuel becomes visible so the user can manually check.
    const emptyEnv = {...env, MEISTERMOTO_DATA: D + '/data-empty', MEISTERMOTO_FUEL_DIR: D + '/no-local-map'};
    childEmpty = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'],
      {env: emptyEnv, stdio: ['ignore', 'pipe', 'pipe']});
    childEmpty.stderr.on('data', b => errors += b);
    const emptyPort = +String((await once(childEmpty.stdout, 'data'))[0]).match(/127\.0\.0\.1:(\d+)/)[1];
    const emptyUrl = 'http://127.0.0.1:' + emptyPort;
    const emptyState = async () => (await fetch(emptyUrl + '/state')).json();
    const reportEmpty = async body => JSON.parse((await ask(emptyPort, '127.0.0.2', 'POST', '/report', body))[1]);
    const page2 = await browser.newPage({viewport:{width:1440,height:900}, reducedMotion:'reduce'});
    page2.on('pageerror', e => errors += e.message);
    await page2.goto(emptyUrl);
    await until(async () => (await emptyState()).refresh.local === false);
    assert.equal(await page2.isVisible('#fuel'), false);
    // A reporter that does not advertise fuelCheck leaves #fuel hidden.
    await reportEmpty({v:1, ok:true, jobs:[]});
    await until(async () => (await emptyState()).machines.some(m => m.heard > 0));
    assert.equal((await emptyState()).refresh.reporters, false);
    assert.equal(await page2.isVisible('#fuel'), false);
    // A reporter that supports fuel checks shows #fuel even while fuel is still empty.
    await reportEmpty({v:1, ok:true, jobs:[], fuelCheck:0, fuel:[]});
    await until(async () => (await emptyState()).refresh.reporters === true);
    await until(() => page2.isVisible('#fuel'));
    assert.equal(await page2.getAttribute('#fuel', 'aria-label'), 'Fuel. Check usage');
    await page2.click('#fuel');
    const emptyButton = page2.getByRole('button', {name: 'Refresh', exact: true});
    const emptyStatus = page2.locator('#usage-status');
    assert.ok(await emptyButton.isEnabled());
    await emptyButton.click();
    await until(async () => (await emptyState()).refresh.busy);
    const emptyTicket = (await reportEmpty({v:1, same:true})).refreshFuel;
    assert.ok(emptyTicket > 0);
    await reportEmpty({v:1, ok:true, jobs:[], fuelCheck:emptyTicket, fuel:[{id:'fixture', app:'claude',
      read:new Date().toISOString(), limits:[{id:'weekly', mins:10080, left:77, resets:new Date(Date.now()+86400000).toISOString()}]}]});
    await until(async () => (await emptyStatus.innerText()) === 'Usage checked.');
    const populated = await emptyState();
    assert.equal(populated.refresh.reported, true);
    assert.equal(populated.refresh.missing, null);
    assert.match(await page2.innerText('#panel'), /Claude[\s\S]*77% left/);
    assert.equal(errors,'');
    console.log('pass refresh, partial Muse fallback/age, complete native Muse, overlap, keyboard, closed panel timer, failed Muse, empty reporter, timestamps and privacy');
  } finally {
    await browser?.close();
    child.kill();
    await once(child, 'exit');
    if (childEmpty) { childEmpty.kill(); await once(childEmpty, 'exit'); }
    if (shots !== D) fs.rmSync(D, {recursive:true,force:true});
  }
})().catch(e => {console.error(e);process.exitCode=1});
