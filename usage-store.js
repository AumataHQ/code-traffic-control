// Only the usage worker writes here. A slow disk must never hold up a flight.
import fs from 'node:fs';
import * as sqlite from 'node:sqlite';
import {Worker, workerData, parentPort} from 'node:worker_threads';
import {deflateRawSync, inflateRawSync} from 'node:zlib';

const {DatabaseSync} = sqlite;
const DAY = 864e5, STEP = 6e5, SKEW = 3e5, slot = at => at - at % STEP;
const whole = x => Number.isSafeInteger(x) && x >= 0;
const SMALL = 100000, LARGE = 272000;
const band = r => {
  const size = r.input + r.cached + r.write5 + r.write1;
  return size > LARGE ? 2 : size > SMALL ? 1 : 0;
};
const matches = (x, re) => typeof x === 'string' && re.test(x);
const id = x => matches(x, /^[A-Za-z0-9._:\[\]-]{1,60}$/) ? x : null;
const tank = x => matches(x, /^[a-f0-9]{20}$/);
const part = x => matches(x, /^[A-Za-z0-9 ._:+()-]{1,60}$/);
export const validFuel = (key, name, at, left, resets) => +(tank(key) && part(name) && whole(at) &&
  Number.isFinite(left) && left >= 0 && left <= 100 && (resets === null || whole(resets)));
const ROW_APPS = ['claude', 'codex', 'muse', 'cursor', 'grok', 'antigravity'];
const NEW_ROW_APPS = ['muse', 'cursor', 'grok', 'antigravity'];
const BAR_APPS = ['claude', 'codex', 'antigravity', 'muse', 'cursor'];
const NEW_BAR_APPS = ['muse', 'cursor'];
const NEW_BARS = {
  'muse:session': ['Session', false], 'muse:weekly': ['Weekly', false],
  'cursor:autoPercentUsed': ['Cursor Models', true], 'cursor:apiPercentUsed': ['Other Models', true],
  'cursor:totalPercentUsed': ['Overall', false]
};
const wire = r => !!r && !Object.hasOwn(r, 'costUsdTicks');
const small = n => whole(n) && n <= 1e9;
// Optional reasoning is a bounded, validated part of output, never extra output.
const detail = r => !Object.hasOwn(r, 'reasoning') || (r.reasoning !== undefined && NEW_ROW_APPS.includes(r.app) &&
  small(r.reasoning) && r.reasoning <= r.output);
// New provider bars use one exact part to name/scope mapping. Old apps keep the old rules.
const newBar = b => NEW_BAR_APPS.includes(b.app) ? (b.part.startsWith(b.app + ':') && Object.hasOwn(NEW_BARS, b.part) &&
  b.name === NEW_BARS[b.part][0] && b.scoped === NEW_BARS[b.part][1]) : !Object.hasOwn(NEW_BARS, b.part);
const row = r => wire(r) && matches(r.k, /^[a-fA-F0-9]{32}$/) && whole(r.at) &&
  ROW_APPS.includes(r.app) && r.source === 'log' &&
  (r.unsure === undefined || typeof r.unsure === 'boolean') && (tank(r.tank) || r.unsure && r.tank === 'unassigned:' + r.app) &&
  [r.input, r.cached, r.write5, r.write1, r.output].every(small) && detail(r);
const bar = b => wire(b) && tank(b.tank) && part(b.part) && BAR_APPS.includes(b.app) &&
  newBar(b) && (b.unsure === undefined || b.unsure === false) &&
  (b.name === null || matches(b.name, /^[A-Za-z0-9 ._:+()-]{1,40}$/)) &&
  typeof b.scoped === 'boolean' && whole(b.mins) && b.mins > 0 && Number.isFinite(b.left) && b.left >= 0 && b.left <= 100 &&
  whole(b.read) && (b.resets === null || whole(b.resets)) && (b.seen === null || whole(b.seen));
const batch = b => b?.v === 1 && whole(b.sent) && matches(b.batch, /^[a-zA-Z0-9_-]{1,128}$/) &&
  Array.isArray(b.rows) && b.rows.length <= 1000 && Array.isArray(b.bars) && b.bars.length <= 1000 &&
  (b.caught === undefined || whole(b.caught));

function privateFile(file) {
  fs.closeSync(fs.openSync(file, 'a', 0o600));
  fs.chmodSync(file, 0o600);
}

const copies = dir => fs.readdirSync(dir).filter(x => /^usage-\d{4}-\d\d-\d\d\.db$/.test(x)).sort();
const fault = code => Object.assign(Error(), {code});
function identity(file, expected) {
  const s = fs.statSync(file, {throwIfNoEntry: false});
  if (!s) throw fault('UsageMissing');
  const key = s.dev + ':' + s.ino;
  if (expected && expected !== key) throw fault('UsageReplaced');
  return key;
}

const bytes = db => db.prepare('pragma page_count').get().page_count * db.prepare('pragma page_size').get().page_size;
const token = db => db.prepare('select token from origin').get()?.token;
const count = db => db.prepare('select count(*) as n from request').get().n;

// A damaged copy mustn't stop the tower. Compare with the newest readable
// one. Count requests only on the backup worker, never in the intake queue.
function newest(dir, days, checkCount) {
  for (let i = days.length - 1; i >= 0; i--) {
    const file = dir + '/' + days[i];
    let copy;
    try {
      copy = new DatabaseSync(file, {readOnly: true});
      const stat = fs.statSync(file), id = token(copy);
      if (!id || stat.size !== bytes(copy)) throw fault('UsageIncomplete');
      return {file, id, at: Math.floor(stat.mtimeMs), n: checkCount && count(copy)};
    } catch (e) { warn(e); }
    finally { copy?.close(); }
  }
}

// Leave a GiB for the flight record even if the sender is catching up.
function room(dir, bytes = 0) {
  const {bavail, bsize} = fs.statfsSync(dir);
  if (bavail * bsize < bytes + 2 ** 30) throw Object.assign(Error(), {code: 'ENOSPC'});
}

export function usageStore(dir, lastFuel = Number.MAX_SAFE_INTEGER) {
  const file = dir + '/usage.db', days = copies(dir);
  room(dir);
  if (days.length && !fs.existsSync(file)) throw fault('UsageMissing');
  privateFile(file);
  const key = identity(file);
  for (const suffix of ['-wal', '-shm']) if (fs.existsSync(file + suffix)) fs.chmodSync(file + suffix, 0o600);
  const db = new DatabaseSync(file);
  try {
    const last = newest(dir, days, false);
    if (last && token(db) !== last.id) throw fault('UsageReplaced');
    db.exec(`pragma journal_mode=wal; pragma synchronous=full; pragma busy_timeout=0; begin immediate;
      create table if not exists origin(id integer primary key, token text not null);
      create table if not exists fuel_copy(id integer primary key, through integer not null);
      create table if not exists request(k text primary key, at integer, app text, tank text, machine text, model text, effort text, speed text,
        input integer, cached integer, write5 integer, write1 integer, output integer, source text, unsure integer not null check(unsure in (0,1)));
      create index if not exists request_tank on request(tank,at);
      create index if not exists request_machine on request(machine,at);
      create table if not exists total(slot integer, app text, tank text, machine text, model text, effort text, speed text, band integer,
        unsure integer check(unsure in (0,1)), n integer, input integer, cached integer, write5 integer, write1 integer, output integer,
        primary key(slot,app,tank,machine,model,effort,speed,band,unsure)) without rowid, strict;
      create index if not exists total_tank on total(tank,slot);
      create table if not exists bar(tank text, part text, read integer, app text, name text, scoped integer, mins integer,
        left real, resets integer, seen integer, plan text, primary key(tank,part,read)) without rowid;
      create index if not exists bar_plan on bar(tank,read) where plan is not null;
      create table if not exists bar_hour(tank text, part text, hour integer, firstLeft real, firstReset integer, firstPlan text,
        lastLeft real, lastReset integer, plan text, inside blob, primary key(tank,part,hour)) without rowid;
      create index if not exists hour_plan on bar_hour(tank,part,hour) where plan is not null;
      create table if not exists snap(tank text, part text, slot integer, left real, resets integer, read integer, seen integer,
        primary key(tank,part,slot)) without rowid;
      create index if not exists snap_slot on snap(slot);
      create table if not exists sender(machine text primary key, heard integer, caught integer) without rowid;
      create table if not exists heard(machine text, slot integer, primary key(machine,slot)) without rowid;
      create table if not exists request_detail(k text primary key references request(k) on delete cascade, reasoning integer not null
        check(reasoning between 0 and 1000000000)) without rowid, strict;`);
    // Older towers already imported Fuel. Only a new database needs a
    // copy, and only up to the last row before the tower began listening.
    db.prepare('insert or ignore into fuel_copy select 1, case when exists(select 1 from origin) then 0 else ? end').run(lastFuel);
    db.exec('insert or ignore into origin values(1,hex(randomblob(16))); commit');
    return writer(db, dir, () => identity(file, key));
  } catch (e) { db.close(); throw e; }
}

// Keep just the first and last reading of each run in bar. A backfill
// can split a run anywhere, so pack the interior points by hour. We can
// recover both exact neighbours without scanning the tank's history.
function barHistory(db) {
  const HOUR = 36e5, same = 'where tank=? and part=?';
  const points = db.prepare(`select read,app,name,scoped,mins,left,resets,seen,plan from bar ${same} and read>=? and read<?`);
  const packed = db.prepare(`select inside from bar_hour ${same} and hour=?`);
  const summary = db.prepare(`insert into bar_hour values(?,?,?,?,?,?,?,?,?,null) on conflict do update set
    firstLeft=excluded.firstLeft,firstReset=excluded.firstReset,firstPlan=excluded.firstPlan,
    lastLeft=excluded.lastLeft,lastReset=excluded.lastReset,plan=excluded.plan`);
  const prev = db.prepare(`select hour,lastLeft,lastReset from bar_hour ${same} and hour<? order by hour desc limit 1`);
  const next = db.prepare(`select hour,firstLeft,firstReset,firstPlan from bar_hour ${same} and hour>? order by hour limit 1`);
  const plan = db.prepare(`select plan from bar_hour ${same} and hour<? and plan is not null order by hour desc limit 1`);
  const later = db.prepare(`select hour from bar_hour ${same} and hour>? and plan is not null order by hour limit 1`);
  const clear = db.prepare(`delete from bar ${same} and read>=? and read<?`);
  const keep = db.prepare('insert into bar values(?,?,?,?,?,?,?,?,?,?,?)');
  const pack = db.prepare(`update bar_hour set inside=? ${same} and hour=?`);

  function load([tank, part, hour], incoming) {
    const inside = packed.get(tank, part, hour)?.inside;
    const rows = points.all(tank, part, hour, hour + HOUR);
    if (inside) for (const r of JSON.parse(inflateRawSync(inside))) rows.push(r);
    if (incoming) {
      const byTime = new Map(rows.map(r => [r.read, r]));
      let changed = false;
      for (const r of incoming) {
        const old = byTime.get(r.read);
        if (!old) { byTime.set(r.read, r); rows.push(r); changed = true; }
        else if (!old.plan && r.plan) { old.plan = r.plan; changed = true; }
      }
      if (!changed) return null;
    }
    return rows.sort((a, b) => a.read - b.read);
  }

  function publish(key, incoming) {
    const [tank, part, hour] = key, rows = load(key, incoming), inside = [];
    const before = prev.get(...key), after = next.get(...key);
    let left = before?.lastLeft, resets = before?.lastReset, tier = plan.get(...key)?.plan;
    clear.run(tank, part, hour, hour + HOUR);
    for (const [i, r] of rows.entries()) {
      const first = r.left !== left || r.resets !== resets || r.plan && r.plan !== tier;
      left = r.left; resets = r.resets; tier = r.plan ?? tier;
      const n = rows[i + 1] || {left: after?.firstLeft, resets: after?.firstReset, plan: after?.firstPlan};
      if (first || n.left !== left || n.resets !== resets || n.plan && n.plan !== tier)
        keep.run(tank, part, r.read, r.app, r.name, r.scoped, r.mins, left, resets, r.seen, r.plan);
      else inside.push(r);
    }
    pack.run(inside.length ? deflateRawSync(JSON.stringify(inside), {level: 1}) : null, ...key);
  }

  return readings => {
    const groups = new Map(), affected = new Map();
    for (const {tank, part, ...r} of readings) {
      const key = [tank, part, r.read - r.read % HOUR], k = key.join('|');
      if (!groups.has(k)) groups.set(k, {key, rows: []});
      groups.get(k).rows.push(r);
    }
    for (const [k, {key, rows}] of groups) {
      const all = load(key, rows);
      if (!all) { groups.delete(k); continue; }
      const a = all[0], b = all.at(-1);
      summary.run(...key, a.left, a.resets, a.plan, b.left, b.resets, all.findLast(r => r.plan)?.plan ?? null);
    }
    // A plan can be unknown for many hours. Its next explicit reading
    // may now be a change, even if it was previously inside a run.
    for (const {key} of groups.values()) {
      const [tank, part, hour] = key, known = later.get(...key)?.hour;
      const mark = h => { if (h !== undefined) { const k = [tank, part, h]; affected.set(k.join('|'), k); } };
      mark(hour); mark(prev.get(...key)?.hour); mark(next.get(...key)?.hour);
      if (known !== undefined) { mark(known); mark(prev.get(tank, part, known)?.hour); }
    }
    for (const [k, key] of affected) publish(key, groups.get(k)?.rows);
  };
}

function writer(db, dir, check) {
  const old = db.prepare('select * from request where k=?');
  const put = db.prepare('insert or replace into request values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  // Only a longer existing new-provider row needs its detail consulted. The
  // request's ON DELETE CASCADE clears detail for pruned rows.
  const oldDetail = db.prepare('select reasoning from request_detail where k=?');
  const putDetail = db.prepare('insert or replace into request_detail values(?,?)');
  const add = db.prepare(`insert into total values(?,?,?,?,?,?,?,?,?,1,?,?,?,?,?) on conflict do update set
    n=n+1, input=input+excluded.input, cached=cached+excluded.cached, write5=write5+excluded.write5,
    write1=write1+excluded.write1, output=output+excluded.output`);
  const group = 'where slot=? and app=? and tank=? and machine=? and model=? and effort=? and speed=? and band=? and unsure=?';
  const take = db.prepare('update total set n=n-1,input=input-?,cached=cached-?,write5=write5-?,write1=write1-?,output=output-? ' + group);
  const drop = db.prepare('delete from total ' + group + ' and n=0');
  const contact = db.prepare(`insert into sender values(?,?,?) on conflict do update set heard=excluded.heard,
    caught=case when excluded.caught is null then caught
      when caught>excluded.heard or caught is null or excluded.caught>caught then excluded.caught else caught end`);
  const through = db.prepare('select max(slot) as last from heard where machine=? and slot<=?');
  const previous = db.prepare('select caught from sender where machine=?');
  const oldest = db.prepare('select min(at) as first from request where machine=?');
  const hear = db.prepare(`with recursive slots(at) as (select ? union all select at+? from slots where at<?)
    insert or ignore into heard select ?,at from slots`);
  const history = barHistory(db);
  // The next ten-minute tick closes this slot for this limit. A gap can
  // be a jump into the future, so a distant slot alone can't close it.
  // Nor can one whose reading is older than the one that just came in.
  const fresher = `on conflict do update set left=excluded.left,resets=excluded.resets,read=excluded.read,seen=excluded.seen
    where excluded.read>snap.read and not exists (select 1 from snap s
      where s.tank=snap.tank and s.part=snap.part and s.slot=snap.slot+${STEP} and s.read>=excluded.read)`;
  const latest = db.prepare('insert into snap values(?,?,?,?,?,?,?) ' + fresher);
  const carry = db.prepare(`insert into snap select tank,part,?,left,resets,read,seen from snap
    where slot=(select max(slot) from snap where slot<?) ` + fresher);

  function write(f) {
    check();
    room(dir);
    db.exec('begin immediate');
    try { const result = f(); check(); db.exec('commit'); check(); return result; }
    catch (e) { try { db.exec('rollback'); } catch {} throw e; }
  }

  // A longer stream may even have crossed into a new slot. Undo the old
  // reading in its original group before adding the whole new reading.
  function request(machine, r) {
    const k = r.k.toLowerCase(), o = old.get(k);
    let account = r.tank, unsure = +(r.unsure === true), reasoning = Object.hasOwn(r, 'reasoning') ? r.reasoning : null;
    if (o) {
      // A short copy can tell us the account. Keep the longer stream's
      // counts, time and machine whichever copy arrived first.
      if (o.output >= r.output && (!o.unsure || unsure)) return;
      const same = o.output === r.output, longer = o.output > r.output;
      if (longer) { r = o; machine = o.machine; }
      // A longer stored row or a same-output account correction may omit
      // reasoning: preserve the stored value from the longer row.
      if (NEW_ROW_APPS.includes(o.app) && (longer || same && !Object.hasOwn(r, 'reasoning'))) reasoning = oldDetail.get(k)?.reasoning ?? null;
      if (!o.unsure && unsure) { account = o.tank; unsure = 0; }
      const was = [slot(o.at), o.app, o.tank, o.machine, o.model || '', o.effort || '', o.speed || '', band(o), o.unsure];
      take.run(o.input, o.cached, o.write5, o.write1, o.output, ...was);
      drop.run(...was);
    }
    const model = id(r.model), effort = id(r.effort), speed = id(r.speed);
    const counts = [r.input, r.cached, r.write5, r.write1, r.output];
    put.run(k, r.at, r.app, account, machine, model, effort, speed, ...counts, r.source, unsure);
    // insert or replace above deletes any prior request and cascades its detail
    // away, so only a supplied reasoning value needs writing here.
    if (reasoning !== null) putDetail.run(k, reasoning);
    add.run(slot(r.at), r.app, account, machine, model || '', effort || '', speed || '', band(r), unsure, ...counts);
  }

  // Carry the last known reading forward, including its real age. A late log
  // entry belongs in the history but can't displace a fresher reading.
  function readings(bars, now) {
    const at = slot(now);
    carry.run(at, at);
    let bad = 0;
    const valid = [];
    for (const b of bars) {
      if (!bar(b)) { bad++; continue; }
      valid.push({tank: b.tank, part: b.part, read: b.read, app: b.app, name: b.name, scoped: +b.scoped, mins: b.mins,
        left: b.left, resets: b.resets, seen: b.seen, plan: id(b.plan)});
      // A flight report has no retry queue. Save the provider's reading
      // even on a slow tower, but never date an old snapshot with it.
      if (b.read <= now + SKEW && b.seen <= now + SKEW)
        latest.run(b.tank, b.part, at, b.left, b.resets, b.read, b.seen);
    }
    history(valid);
    return bad;
  }

  function save(machine, b, now) {
    if (!batch(b)) return null;
    // The sender drops a batch on success. Even one valid future entry
    // must leave the whole batch in its outbox for another try.
    const ahead = t => whole(t) && t > now + SKEW;
    if (Math.abs(b.sent - now) > SKEW || b.rows.some(r => ahead(r?.at) && row(r)) ||
        b.bars.some(r => (ahead(r?.read) || ahead(r?.seen)) && bar(r))) return {ok: false, reason: 'clock'};
    return write(() => {
      let bad = readings(b.bars, now);
      for (const r of b.rows) {
        if (row(r)) request(machine, r);
        else bad++;
      }
      // Only complete slots can be covered. After a long absence the
      // sender may have thrown older rows away. Keep that gap visible.
      const caught = b.caught === undefined ? null : Math.min(b.caught, now);
      if (caught !== null) {
        const end = slot(caught) - STEP, last = through.get(machine, end).last;
        let first = last === null ? slot(oldest.get(machine).first ?? caught) : last + STEP;
        // A fast clock may have filled slots beyond a real gap. Start
        // again at the last catch-up and let the primary key skip repeats.
        const prior = previous.get(machine)?.caught;
        if (prior != null && prior <= now) first = Math.min(first, slot(prior));
        const start = Math.max(first, Math.ceil((now - 89 * DAY) / STEP) * STEP);
        if (start <= end) hear.run(start, STEP, end, machine);
      }
      contact.run(machine, now, caught);
      return {ok: true, batch: b.batch, ...(bad ? {bad} : {})};
    });
  }

  // Recover the latest reports on every restart. Only those have the
  // true time and precision. The old Fuel table holds display values.
  function copy(fuel, now) {
    write(() => readings(fuel, now));
    let {through} = db.prepare('select through from fuel_copy where id=1').get();
    if (!through) return;
    const known = new Map(fuel.filter(bar).map(b => [b.tank + '|' + b.part, b]));
    const progress = db.prepare('update fuel_copy set through=? where id=1');
    const tower = new DatabaseSync(dir + '/tower.db', {readOnly: true});
    try {
      const read = tower.prepare('select rowid,* from fuel where rowid<=? order by rowid desc limit 1000');
      while (through) {
        const rows = read.all(through);
        write(() => {
          const valid = [];
          for (const r of rows) {
            if (!validFuel(r.tank, r.part, r.at, r.left, r.resets)) continue;
            const b = known.get(r.tank + '|' + r.part);
            valid.push({tank: r.tank, part: r.part, read: r.at, app: b?.app ?? null, name: b?.name ?? null, scoped: b ? +b.scoped : null,
              mins: b?.mins ?? null, left: r.left, resets: r.resets, seen: null, plan: null});
            if (r.at <= now + SKEW) latest.run(r.tank, r.part, slot(now), r.left, r.resets, r.at, null);
          }
          history(valid);
          // Commit the next starting point with the rows it accounts for.
          through = rows.length < 1000 ? 0 : rows.at(-1).rowid - 1;
          progress.run(through);
        });
      }
    } finally { tower.close(); }
  }

  return {save, copy, check, fuel: (bars, now) => write(() => readings(bars, now)), close: () => db.close()};
}

// Ranges include the start and exclude the end. Use sums for partial slots.
// A corrected clock can put whole slots in the future. Leave them on file.
export function readUsage(dir) {
  const db = new DatabaseSync(dir + '/usage.db', {readOnly: true});
  try { db.exec('pragma busy_timeout=3000'); return reader(db, dir); } catch (e) { db.close(); throw e; }
}

function reader(db, dir) {
  // A flight report can't tell us the plan. Look it up at the time of
  // each reading so even an out-of-order backfill can fill in a blank.
  const bars = db.prepare(`select tank,part,read,app,name,scoped,mins,left,resets,seen,coalesce(plan,
    (select plan from bar p where p.tank=b.tank and p.read<=b.read and p.plan is not null order by p.read desc limit 1)) plan
    from bar b where tank=? and part=? and read>=? and read<? order by read`);
  const totals = db.prepare('select * from total where tank=? and slot>=? and slot<? order by slot');
  const sums = db.prepare(`select app,tank,machine,coalesce(model,'') model,coalesce(effort,'') effort,coalesce(speed,'') speed,
    case when input+cached+write5+write1>${LARGE} then 2 when input+cached+write5+write1>${SMALL} then 1 else 0 end band,
    unsure,count(*) n,sum(input) input,sum(cached) cached,sum(write5) write5,sum(write1) write1,sum(output) output
    from request where tank=? and at>=? and at<? group by app,tank,machine,model,effort,speed,band,unsure`);
  const covered = `from heard join sender using(machine) where slot<? and slot<=caught-${STEP}`;
  const coverage = db.prepare('select machine,min(slot) as first,max(slot) as through ' + covered + ' group by machine');
  const heard = db.prepare('select slot ' + covered + ' and machine=? and slot>=? order by slot');
  const senders = db.prepare('select machine,case when heard<=? then heard end heard,case when caught<=? then caught end caught from sender order by machine');
  return {bars: (tank, part, from, to) => bars.all(tank, part, from, to),
    totals: (tank, from, to, now = Date.now()) => totals.all(tank, from, Math.min(to, slot(now) + STEP)),
    sums: (tank, from, to) => sums.all(tank, from, to),
    heard: (machine, from, to, now = Date.now()) => heard.all(Math.min(to, slot(now)), machine, from).map(r => r.slot),
    coverage: (now = Date.now()) => coverage.all(slot(now)), senders: (now = Date.now()) => senders.all(now, now),
    backup: () => backupStatus(dir), close: () => db.close()};
}

// The page can still report the last failure if the database was locked.
function backupStatus(dir) {
  try { return JSON.parse(fs.readFileSync(dir + '/usage-backup.json', 'utf8')); }
  catch (e) { return {at: null, error: e.code === 'ENOENT' ? null : e.code || e.name}; }
}

// What the page should say about it: nothing, unless the last try failed or the last good copy is over two days old.
// Only a small file is read, so a locked database can't hold up the tower.
export function backupTrouble(dir, now = Date.now()) {
  const s = backupStatus(dir), at = Number.isFinite(s?.at) ? s.at : null, failed = !s || !!s.error;
  return failed || at != null && now - at > 2 * 864e5 ? {at, failed} : null;
}

// A single large disk flush can stall even an unrelated flight write.
// Give SQLite a fixed WAL snapshot and flush a MiB at a time, with a
// pause for the tower between steps. Only the backup worker waits here.
async function copyPages(db, temp) {
  if (!sqlite.backup) return db.prepare('vacuum into ?').run(temp); // early Node 22
  const fd = fs.openSync(temp, 'r+'), pause = new Int32Array(new SharedArrayBuffer(4));
  try {
    await sqlite.backup(db, temp, {rate: 256, progress({remainingPages}) {
      if (remainingPages) { fs.fdatasyncSync(fd); Atomics.wait(pause, 0, 0, 10); }
    }});
  } finally { fs.closeSync(fd); }
  const copy = new DatabaseSync(temp);
  try { copy.exec('pragma journal_mode=delete'); } finally { copy.close(); }
}

// Keep a week, and leave future dates alone if the clock was wrong.
// Never rotate a good copy out for a different or mostly empty database.
export async function backupUsage(dir, day, expected) {
  const live = dir + '/usage.db', today = 'usage-' + day + '.db', file = dir + '/' + today;
  const temp = dir + '/usage-copy.tmp', status = dir + '/usage-backup.json';
  let db, at = backupStatus(dir).at, error = null;
  try {
    const key = identity(live, expected), days = copies(dir).filter(name => name <= today);
    db = new DatabaseSync(live, {readOnly: true});
    db.exec('pragma busy_timeout=3000');
    const last = newest(dir, days, true);
    at = last?.at ?? null;
    if (sqlite.backup) db.exec('begin');
    if (last && token(db) !== last.id) throw fault('UsageReplaced');
    if (last && count(db) * 2 < last.n) throw fault('UsageCountDrop');
    if (last?.file !== file) {
      fs.rmSync(temp, {force: true});
      room(dir, bytes(db));
      privateFile(temp);
      await copyPages(db, temp);
      identity(live, key);
      fs.renameSync(temp, file);
      at = Math.floor(fs.statSync(file).mtimeMs);
      if (!days.includes(today)) days.push(today);
    }
    identity(live, key);
    for (const f of days.slice(0, -7)) fs.unlinkSync(dir + '/' + f);
  } catch (e) { error = e.code || e.name; throw e; }
  finally {
    db?.close();
    fs.rmSync(temp, {force: true});
    fs.writeFileSync(status + '.tmp', JSON.stringify({at, error}), {mode: 0o600});
    fs.renameSync(status + '.tmp', status);
  }
}

const warn = e => console.error('usage', e.code || e.name, e.errcode ?? '');
function run(dir, fuel) {
  let store, copied = false, last, backing = false, done;
  const open = () => store ??= usageStore(dir, workerData.lastFuel);
  function tick() {
    const now = Date.now(), day = new Date(now).toISOString().slice(0, 10);
    try {
      const key = open().check();
      if (!copied) {
        store.copy(fuel, now);
        parentPort.postMessage({copied: true});
        copied = true;
      }
      if (slot(now) !== last) {
        store.fuel([], now);
        last = slot(now);
      }
      if (!backing && done !== day) {
        const copy = new Worker(new URL(import.meta.url), {workerData: {usage: 'backup', dir, day, key}});
        backing = true;
        copy.on('error', warn);
        copy.on('exit', code => { backing = false; if (!code) done = day; });
      }
    } catch (e) { warn(e); }
  }

  const decode = new TextDecoder('utf-8', {fatal: true});
  parentPort.on('message', ({id, machine, body, bars}) => {
    try {
      if (bars) return open().fuel(bars, Date.now());
      let b;
      try { b = JSON.parse(decode.decode(body)); }
      catch { return parentPort.postMessage({id, status: 400}); }
      const result = open().save(machine, b, Date.now());
      parentPort.postMessage({id, status: !result ? 400 : result.ok ? 200 : 503, result});
    } catch (e) {
      warn(e);
      if (id) parentPort.postMessage({id, status: 503});
    }
  });
  tick();
  setInterval(tick, 60e3);
}

if (workerData?.usage === 'writer') run(workerData.dir, workerData.fuel);
if (workerData?.usage === 'backup') {
  try { await backupUsage(workerData.dir, workerData.day, workerData.key); }
  catch (e) { warn(e); process.exitCode = 1; }
}

// Hand over the bytes before parsing. Bound the queue so a backfill or a
// stuck disk can't leave the tower holding an unlimited number of batches.
export function startUsage(dir, lastFuel, fuel, copied) {
  let worker, next = 0, delay = 500;
  const waiting = new Map();
  function restart() {
    setTimeout(start, delay).unref();
    delay = Math.min(60e3, delay * 2);
  }
  function start() {
    const since = performance.now();
    try { worker = new Worker(new URL(import.meta.url), {workerData: {usage: 'writer', dir, lastFuel, fuel: fuel()},
      resourceLimits: {maxYoungGenerationSizeMb: 4, maxOldGenerationSizeMb: 40}}); }
    catch (e) { warn(e); return restart(); }
    worker.on('message', m => {
      if (m.copied) {
        try { copied(); } catch (e) { warn(e); }
        return;
      }
      waiting.get(m.id)?.answer(m.status, m.result);
      waiting.delete(m.id);
    });
    worker.on('error', warn);
    worker.on('exit', code => {
      console.error('usage WorkerExit', code);
      worker = null;
      for (const {answer} of waiting.values()) answer(503);
      waiting.clear();
      if (performance.now() - since > 60e3) delay = 500;
      restart();
    });
  }
  start();
  return {
    post(machine, body, answer) {
      // A disk flush can take longer than a whole batch. Let senders
      // retry instead of stacking more work behind a slow write.
      const first = waiting.values().next().value, at = performance.now();
      if (!worker || waiting.size >= 2 || first && at - first.at > 50) return answer(503);
      const id = ++next;
      try {
        worker.postMessage({id, machine, body}, [body.buffer]);
        waiting.set(id, {answer, at});
      } catch (e) { warn(e); answer(503); }
    },
    fuel(bars) {
      try { if (bars.length) worker?.postMessage({bars}); } catch (e) { warn(e); }
    }
  };
}
