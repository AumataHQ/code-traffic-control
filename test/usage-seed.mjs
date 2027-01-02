// Made-up use and bars for the tests, written through the tower's own store.
import {DatabaseSync} from 'node:sqlite'; import {usageStore} from '../usage-store.js';
const H = 36e5, WEEK = 10080;
let k = 0;
export const A = 'a'.repeat(20), B = 'b'.repeat(20), C = 'c'.repeat(20);
// `points` of a weekly bar go over `hours` up to `end`, and every point costs $`each` of output at list price
export function seed(dir, now, accounts, {machine = 'studio', caught = now, tail = true} = {}) {
  const store = usageStore(dir), rows = [], bars = [];
  for (const {app = 'claude', tank = A, model = app === 'claude' ? 'claude-opus-5-5' : 'gpt-6.2-sol', perMillion = app === 'claude' ? 20 : 10, points, each = 26, hours = 20, end = now - now % 6e5, plan = app === 'claude' ? 'default_claude_max_20x' : 'plus',
    part = app === 'claude' ? 'weekly_all' : 'codex:secondary', mins = WEEK, speed = null, left = 90, extra = []} of accounts) {
    const start = end - hours * H, resets = end + 90 * H;
    for (let i = 0; i <= hours; i++) bars.push({app, tank, part, name: null, scoped: false, mins, left: +(left - points * i / hours).toFixed(6), resets, read: start + i * H, seen: null, plan});
    const row = (at, usd, o = {}) => rows.push({k: (++k).toString(16).padStart(32, '0'), at, app, tank, model, effort: null, speed, input: 0, cached: 0, write5: 0, write1: 0, output: Math.round(usd / perMillion * 1e6), source: 'log', ...o});
    for (let i = 0; i < hours; i++) for (const m of [10, 30, 50]) row(start + i * H + m * 6e4, points * each / hours / 3);
    for (const x of extra) row(start + (x.hour ?? 1) * H + 20 * 6e4, x.usd ?? 1, x.row);
  }
  const batch = (rows, bars, more = {}) => store.save(machine, {v: 1, sent: now, batch: 'made-up', rows, bars, ...more}, now);
  for (let i = 0; i < Math.max(rows.length, bars.length); i += 1000) batch(rows.slice(i, i + 1000), bars.slice(i, i + 1000));
  if (caught !== null) batch([], [], {caught});
  store.close();
}
// exactly these readings, [minute, left], and this use, [minute, dollars]. Minutes count from `start`
export function exact(dir, now, {app, tank, start, read, spent}) {
  const claude = app === 'claude', store = usageStore(dir), bars = read.map(([m, left]) => ({app, tank, part: claude ? 'weekly_all' : 'codex:secondary', name: null, scoped: false, mins: WEEK, left, resets: start + 90 * H, read: start + Math.round(m * 6e4), seen: null, plan: claude ? 'default_claude_max_20x' : 'plus'}));
  const rows = spent.map(([m, usd]) => ({k: (++k).toString(16).padStart(32, '0'), at: start + Math.round(m * 6e4), app, tank, model: claude ? 'claude-opus-5-5' : 'gpt-6.2-sol', effort: null, speed: null, input: 0, cached: 0, write5: 0, write1: 0, output: Math.round(usd / (claude ? 20 : 10) * 1e6), source: 'log'}));
  for (let i = 0; i < Math.max(rows.length, bars.length); i += 1000) store.save('studio', {v: 1, sent: now, batch: 'made-up', rows: rows.slice(i, i + 1000), bars: bars.slice(i, i + 1000)}, now);
  store.save('studio', {v: 1, sent: now, batch: 'made-up', rows: [], bars: [], caught: now}, now); store.close();
}
// use whose account is a guess or, in a tank of its own, not known
export function unsure(dir, at, {app = 'claude', tank = 'unassigned:' + app, model = 'claude-opus-5-5', output}) {
  const db = new DatabaseSync(dir + '/usage.db');
  db.prepare("insert into request(k,at,app,tank,machine,model,effort,speed,input,cached,write5,write1,output,source,unsure) values(?,?,?,?,'studio',?,'','',0,0,0,0,?,'log',1)").run('unsure' + ++k, at, app, tank, model, output);
  db.prepare("insert into total(slot,app,tank,machine,model,effort,speed,band,n,input,cached,write5,write1,output,unsure) values(?,?,?,'studio',?,'','',0,1,0,0,0,0,?,1)").run(at - at % 6e5, app, tank, model, output);
  db.close();
}
// Eight days of one account that does everything wrong: late and odd readings, early refills, a plan change, idle hours, use without a log,
// fast mode, limits on one model that run out, guessed accounts and hours in which the machine was silent. The same `seed` gives the same mess.
export function messy(dir, now, seed) {
  let x = seed * 7919; const rnd = () => { x = x * 1103515245 + 12345 & 0x7fffffff; return x / 0x7fffffff; }, pick = l => l[Math.floor(rnd() * l.length)], M = 6e4;
  usageStore(dir).close(); const db = new DatabaseSync(dir + '/usage.db'); db.exec('begin');
  const req = db.prepare("insert into request(k,at,app,tank,machine,model,effort,speed,input,cached,write5,write1,output,source,unsure) values(?,?,'claude',?,'studio',?,'',?,?,?,?,0,?,'log',?)"), bar = db.prepare("insert or ignore into bar(tank,part,read,app,name,scoped,mins,left,resets,seen,plan) values(?,?,?,'claude',?,?,?,?,?,null,?)");
  const snap = db.prepare('insert or ignore into snap(tank,part,slot,left,resets,read) values(?,?,?,?,?,?)'), ear = db.prepare('insert or ignore into heard values(?,?)'), start = now - 8 * 24 * H;
  const kinds = [['weekly_all', null, 0, WEEK, 9000], ['session', null, 0, 300, 700], ...seed % 2 ? [['weekly_scoped:Opus', 'Opus', 1, WEEK, 4000]] : [], ...seed % 3 === 1 ? [['weekly_scoped:Fable', 'Fable', 1, WEEK, 900]] : []].map(([part, name, scoped, mins, usd]) => ({part, name, scoped, mins, usd, left: 100, resets: Math.round(start + mins * M * rnd()), old: null}));
  const plans = seed % 3 ? ['default_claude_ai', 'default_claude_ai'] : ['claude_pro', 'default_claude_max_20x'], swap = start + (2 + rnd() * 4) * 24 * H, models = ['claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5'];
  let caught = null, plan = plans[0];
  // requests on both sides of a moment that counts, to the millisecond, and several in one second
  const edges = at => { for (const d of [-1, 0, 1, 250, 700]) if (at + d < now) req.run(seed + '-' + ++k, at + d, A, pick(models), '', 50, 0, 900, Math.round(rnd() * 3e6), 0); };
  for (let t = start, calm = 0, quiet = 0; t < now; t += (20 + rnd() * 160) * 1e3) {
    if (rnd() < .002) calm = t + rnd() * 9 * H; if (rnd() < .0007) quiet = t + rnd() * 2 * H;
    if (t > quiet) { ear.run('studio', Math.floor(t / 6e5) * 6e5); caught = Math.round(t); }
    const busy = t > calm, model = pick(models), output = Math.round(rnd() * 3e5), cached = Math.round(rnd() ** 3 * 4e5), speed = rnd() < .05 ? 'fast' : '', lost = seed % 4 < 2 && rnd() < .1, guess = seed % 4 < 2 && rnd() < .1, hidden = rnd() < .02; // use without a log, also while nothing else runs
    if (busy && !hidden) req.run(seed + '-' + ++k, Math.round(t), lost ? 'unassigned:claude' : A, model, speed, 50, cached, 900, output, +(lost || guess));
    for (const l of kinds) {
      if (t >= l.resets) { l.fresh = true; edges(l.resets); l.old = {left: l.left, resets: l.resets, at: t}; l.left = 100; l.resets += l.mins * M; }
      if (rnd() < .0008) { l.fresh = true; l.old = {left: l.left, resets: l.resets, at: t}; l.left = 100; }                                  // an early refill
      if ((busy || hidden) && !speed && (!l.scoped || model.includes(l.name.toLowerCase()))) l.left = Math.max(0, l.left - output * 2e-5 / l.usd * 100 * (hidden ? 4 : 1));
      if (rnd() < .5) continue;
      const stale = l.old && t - l.old.at < 50 * M && rnd() < .2, odd = rnd() < .004, left = stale ? l.old.left : odd ? Math.round(rnd() * 100) : l.left, read = Math.round(t + rnd() * 9e3);
      if (read < now) { if (l.fresh || rnd() < .01 || plan !== (plan = plans[+(read >= swap)])) { edges(read); edges(read - 5 * M); } l.fresh = false;
        bar.run(A, l.part, read, l.name, l.scoped, l.mins, +left.toFixed(1), stale ? l.old.resets : l.resets, plans[+(read >= swap)]); snap.run(A, l.part, Math.floor(read / 6e5) * 6e5, +left.toFixed(1), stale ? l.old.resets : l.resets, read); }
    }
  }
  db.exec(`insert into total(slot,app,tank,machine,model,effort,speed,band,n,input,cached,write5,write1,output,unsure) select at-at%600000,app,tank,machine,model,effort,speed,
    case when input+cached+write5>272000 then 2 when input+cached+write5>100000 then 1 else 0 end,count(*),sum(input),sum(cached),sum(write5),0,sum(output),unsure from request group by 1,2,3,4,5,6,7,8,unsure; commit`); db.prepare("insert into sender values('studio',?,?)").run(now, caught); db.close();
}
