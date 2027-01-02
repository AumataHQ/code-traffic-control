// Only private tower copies, a throwaway gh and an empty local Actions API.
const assert = require('node:assert/strict'), http = require('node:http');
const {spawn} = require('node:child_process'), {DatabaseSync} = require('node:sqlite');
const {D, fs, path, chromium, exe, ago, ask, start, stop, wait, J, rep} = require('./kit.cjs');
const port = 26120, apiPort = 26121, url = 'http://127.0.0.1:' + port, repo = 'x/shop';
const secret = 'PRIVATE-clearance', base = 'e'.repeat(40), long = 'release/<img>' + 'x'.repeat(96);
const page = (...nodes) => ({totalCount: nodes.length, nodes});
const build = {__typename: 'CheckRun', name: 'CI <img>' + 'q'.repeat(70), status: 'COMPLETED', conclusion: 'FAILURE', isRequired: true, output: secret};
const pr = (number, change = {}, statusCheckRollup = null) => {
  const oid = String(number).repeat(40);
  return {number, state: 'OPEN', title: 'Update ' + number, url: `https://github.com/${repo}/pull/${number}`,
    repository: {nameWithOwner: repo}, headRefName: 'topic/' + number, headRefOid: oid, baseRefName: 'main', baseRefOid: base,
    isDraft: false, isCrossRepository: false, createdAt: ago(8), updatedAt: ago(4), mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
    reviewDecision: null, commits: page({commit: {oid, committedDate: ago(6), statusCheckRollup}}), ...change};
};
const pulls = [
  pr(1, {state: 'MERGED', mergedAt: ago(5), mergeCommit: {oid: 'f'.repeat(40)}}),
  pr(2, {state: 'CLOSED', closedAt: ago(4)}), pr(3),
  pr(4, {baseRefName: long, mergeStateStatus: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED'}, {state: 'FAILURE', contexts: page(build)}),
  pr(5, {mergeStateStatus: 'BEHIND'}, {state: 'PENDING', contexts: page({...build, name: 'UI', status: 'IN_PROGRESS', conclusion: null})}),
  pr(6, {mergeStateStatus: 'DIRTY', reviewDecision: 'CHANGES_REQUESTED', mergeable: 'CONFLICTING', baseRefName: 'topic/3', baseRefOid: '3'.repeat(40)}),
  pr(7, {isDraft: true, mergeStateStatus: 'DRAFT'}), pr(8, {reviewDecision: undefined})
];
const local = {label: 'pytest', result: 'passed', at: Date.parse(ago(5)), edits: 2, run: 1};
const job = J(1, {repo, runs: [{n: 1, status: 'completed', asked: ago(10), started: ago(10), done: ago(3)}],
  prs: pulls.map(p => repo + '#' + p.number)});
const report = async evidence => {
  const data = [{...job, local: {...evidence, output: secret, command: secret, filename: secret, head: secret}},
    J(2, {local: {...local, label: secret}, crew: {members: [{id: 1, local, status: 'working'}]}})];
  assert.equal((await ask(port, '127.0.0.2', 'POST', '/report', rep(data)))[0], 200);
};
fs.writeFileSync(D + '/gh', `#!${process.execPath}
const fs=require('node:fs'), {pulls,mode}=JSON.parse(fs.readFileSync(__dirname+'/input'));
const q=process.argv[5];
if(process.argv.slice(2,5).join(' ')!=='api graphql -f'||!q?.startsWith('query=query{')||q.includes('mutation'))process.exit(1);
fs.appendFileSync(__dirname+'/queries', JSON.stringify({q,mode})+'\\n');
const data={rateLimit:{remaining:mode==='low'?300:4700}}, errors=[];
const fail=(...path)=>errors.push({message:'PRIVATE-clearance',path});
if(q.includes('search(')){
 const nodes=q.includes('updated:')?pulls:[];
 if(nodes.length && ['mixed','misplaced'].includes(mode)){
  fail('search','nodes',nodes.length);
  if(mode==='mixed')nodes.push(null);
 }
 data.search={nodes,pageInfo:{hasNextPage:false}};
}
else if(q.includes('deployments('))data.a0={nameWithOwner:'x/shop'};
else if(q.includes('mergeStateStatus')){
 const repo=data.a0={nameWithOwner:'x/shop'};
 for(const [,key,n] of q.matchAll(/(p\\d+):pullRequest\\(number:(\\d+)/g)){
  if(n==='9'){
   data.a1={nameWithOwner:'x/other',[key]:pulls[n-1]};
   fail('a1');
   continue;
  }
  repo[key]=pulls[n-1];
  if(mode==='mixed'&&n==='3')fail('a0',key,'reviewDecision');
  if(mode==='mixed'&&n==='6')fail('a0',key,'commits','nodes',0,'commit','statusCheckRollup');
 }
 for(const [,key,b] of q.matchAll(/(b\\d+):pullRequests\\(states:\\[OPEN\\],headRefName:"([^"]+)"/g)){
  const nodes=pulls.filter(p=>p.headRefName===b&&p.state==='OPEN');
  (b==='other-branch'?data.a1:repo)[key]={nodes,totalCount:nodes.length};
 }
 if(mode==='partial')errors.push({message:'PRIVATE-clearance'});
}else for(const [,key,n] of q.matchAll(/(a\\d+):repository[^{}]+\\{pullRequest\\(number:(\\d+)/g)){
 data[key]={pullRequest:pulls[n-1]};
 if(mode==='files'&&(n==='3'||n==='6')){
  if(n==='6')Object.assign(pulls[n-1],{state:'MERGED',mergedAt:pulls[0].mergedAt,mergeCommit:pulls[0].mergeCommit});
  fail(key,'pullRequest','files');
 }
 if(mode==='mixed'&&n==='4'){data[key]=null;fail(key,'pullRequest');}
 if((mode==='mixed'||mode==='low')&&n==='8')fail(key,'pullRequest','commits','nodes',0,'commit','statusCheckRollup');
}
console.log(JSON.stringify({data,errors}));
if(errors.length)process.exitCode=1;
`, {mode: 0o755});
const api = http.createServer((req, res) => {
  assert.equal(req.method, 'GET');
  res.end('[]');
});
const online = async mode => {
  const nodes = mode === 'mixed' ? [...pulls.slice(0, 5), pr(6), pr(7), pr(8),
    pr(9, {repository: {nameWithOwner: 'x/other'}, url: 'https://github.com/x/other/pull/9', baseRefName: 'other-branch'})] :
    mode === 'files' ? [...pulls.slice(0, 7), pr(8)] : pulls;
  fs.writeFileSync(D + '/input', JSON.stringify({pulls: nodes, mode}));
  const env = {PATH: D, HOME: D, MEISTERMOTO_CONFIG: D + '/config.json', MEISTERMOTO_DATA: D + '/data',
    MEISTERMOTO_PORT: String(port), MEISTERMOTO_LOCAL: '1', MEISTERMOTO_API: 'http://127.0.0.1:' + apiPort};
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {env, cwd: path.join(__dirname, '..')});
  p.log = ''; p.stderr.on('data', d => p.log += d);
  await new Promise((resolve, reject) => { p.stdout.once('data', resolve); p.once('exit', () => reject(Error(p.log))); });
  return p;
};
const current = async () => {
  for (let i = 0; i < 80; i++) {
    const s = JSON.parse((await ask(port, '127.0.0.9', 'GET', '/state'))[1]);
    if (s.github.heard && s.flights.find(f => f.id === 't1@1')?.clearance?.some(c => c.state === 'ready' || c.why?.includes('Checks running'))) {
      assert.equal(s.github.ok, true);
      assert.doesNotMatch(JSON.stringify(s), /PRIVATE-clearance/);
      assert.equal(s.flights.find(f => f.id === 't2@1').local, undefined);
      return s.flights.find(f => f.id === 't1@1');
    }
    await wait(100);
  }
  throw Error('No GitHub snapshot');
};
const open = async (browser, width, errors) => {
  const p = await browser.newPage({viewport: {width, height: 800}, reducedMotion: 'reduce', hasTouch: width < 500});
  await p.route('**/*', r => r.request().url().startsWith(url + '/') ? r.continue() : r.abort());
  p.on('pageerror', e => errors.push(e.message)); p.setDefaultTimeout(6000);
  await p.goto(url + '/#board');
  const row = p.locator('#rows tr[data-f="t1@1"] button');
  if (width < 500) await row.tap(); else await row.click();
  await p.waitForSelector('.prs .pr-row');
  return p;
};
const launch = async () => {
  let server, browser;
  const errors = [];
  try {
    await new Promise((ok, no) => { api.once('error', no); api.listen(apiPort, '127.0.0.1', ok); });
    server = await start(port, 'data');
    await report(local);
    await stop(server); server = await online('complete');
    const f = await current();
    assert.deepEqual(f.local, local);
    assert.equal(f.ph.at(-1)[1], 'check');
    assert.deepEqual(f.clearance.map(c => c.state), ['merged', 'closed', 'ready', 'waiting', 'waiting', 'waiting', 'waiting', 'unknown']);
    assert.equal(f.observedMerges[0].pr, 1);
    console.log('pass Eight PRs keep independent results, the running checks set the phase and the earlier merge stays on record.');
    browser = await chromium.launch({executablePath: exe, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
    for (const width of [1440, 320]) {
      const p = await open(browser, width, errors), rows = p.locator('.prs .pr-row');
      assert.equal(await rows.count(), 8);
      const expected = [/Merged/, /Closed without merging/, /Ready to merge.*33333333 → main.*No checks reported/s,
        /Review required.*Required checks failed.*CI <img>.*44444444 → release/s, /Behind main.*Required checks running.*UI/s,
        /Merge conflicts.*Changes requested.*Based on open PR #3/s, /Draft/, /Readiness unknown/];
      for (const [i, pattern] of expected.entries()) {
        const row = rows.nth(i);
        assert.match(await row.innerText(), pattern);
        assert.equal(await row.locator('a').getAttribute('href'), pulls[i].url);
        assert.equal(await row.locator('a').getAttribute('rel'), 'noopener');
      }
      assert.equal(await p.locator('.prs img').count(), 0);
      assert.match(await p.innerText('.local-test'), /pytest · passed.*[AP]M.*2 edits observed since/s);
      assert.doesNotMatch(await p.innerText('.prs'), /pytest/);
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll('.prs,.pr-row,.pr-row small,.local-test')].every(e =>
          e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().right <= innerWidth + 1)));
      await report({...local, edits: 3, result: secret});
      await p.locator('.local-test').filter({hasText: '3 edits observed since'}).waitFor();
      assert.match(await p.innerText('.local-test'), /pytest · unknown/);
      await report(local);
      await p.locator('.local-test').filter({hasText: '2 edits observed since'}).waitFor();
      await p.evaluate(() => tower.take({now: Date.now() + 180000, flights: []}));
      assert.match(await rows.nth(2).innerText(), /Readiness unknown · stale data/);
      assert.doesNotMatch(await p.innerText('.prs'), /Ready to merge/);
      await p.close();
      console.log('pass ' + width + ' px shows safe links, head and destination, blockers, stale data and separate live local results without overflow.');
    }
    assert.deepEqual(errors, []);
    await browser.close(); browser = null;
    for (const mode of ['partial', 'low']) {
      assert.equal(server.log, '');
      await stop(server); server = await online(mode);
      const degraded = await current();
      assert.deepEqual(degraded.ph, f.ph);
      assert.deepEqual(degraded.observedMerges, f.observedMerges);
      assert.ok(degraded.clearance.slice(2).every(c => c.state === 'unknown'));
      assert.deepEqual(degraded.clearance[3].why, ['Checks failed']);
      assert.deepEqual(degraded.clearance[4].why, ['Checks running']);
    }
    await stop(server); server = await online('files');
    const files = await current();
    assert.equal(files.clearance[2].state, 'unknown');
    assert.equal(files.clearance[5].state, 'merged');
    assert.equal(files.clearance[7].state, 'ready');
    await stop(server); server = await online('mixed');
    const mixed = await current();
    assert.deepEqual(mixed.clearance.slice(2).map(c => c.state), ['unknown', 'unknown', 'waiting', 'unknown', 'ready', 'unknown']);
    assert.match(mixed.clearance[4].why.join(), /Required checks running/);
    assert.deepEqual(mixed.clearance[3].why, [], 'a missing core read cannot reuse a cached failure');
    const s = JSON.parse((await ask(port, '127.0.0.9', 'GET', '/state'))[1]);
    assert.equal(s.flights.find(f => f.id === 'pr:x/other#9').clearance[0].state, 'unknown');
    const queries = fs.readFileSync(D + '/queries', 'utf8').trim().split('\n').map(JSON.parse);
    const details = queries.filter(x => x.q.includes('mergeStateStatus'));
    assert.deepEqual(details.map(x => x.mode), ['complete', 'partial', 'files', 'mixed']);
    assert.doesNotMatch(details.at(-1).q, /pullRequest\(number:[48]\)/);
    assert.match(details.at(-1).q, /pullRequest\(number:9\)/);
    console.log('pass Scoped core and detail errors isolate unreadable PRs, null review and check fields and a second repository in one batched read.');
    const db = new DatabaseSync(D + '/data/tower.db', {readOnly: true});
    const saved = db.prepare('select report from machine union all select json from flight union all select json from pull').all();
    db.close();
    assert.doesNotMatch(JSON.stringify(saved), /PRIVATE-clearance/);
    assert.equal(server.log, '');
    console.log('pass Partial GitHub data and low quota preserve the tower and landing evidence. SQLite keeps no private test fields.');
    await stop(server); server = await online('misplaced');
    let bad;
    for (let i = 0; i < 60; i++) {
      bad = JSON.parse((await ask(port, '127.0.0.9', 'GET', '/state'))[1]);
      if (!bad.github.ok) break;
      await wait(100);
    }
    assert.equal(bad.github.error, 'Incomplete GitHub response');
    assert.ok(bad.flights.every(f => !f.clearance?.some(c => c.state === 'ready')));
    await stop(server); server = null;
    console.log('pass A null search node leaves healthy PRs intact, a files error preserves a merge, and out-of-range errors withhold readiness.');
  } finally {
    if (browser) await browser.close();
    if (server) { if (server.log) console.error(server.log); if (server.exitCode === null) await stop(server); }
    api.close(); fs.rmSync(D, {recursive: true, force: true});
  }
};
launch().catch(e => { console.error(e); process.exitCode = 1; });
