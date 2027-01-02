// Read-only local quota bridge for the Fuel gauges. Optional and off unless
// MEISTERMOTO_FUEL_DIR names a directory holding provider-bars.db (written by
// usage-limits.py) and a private fuel-sources.json label map. No network, no
// writes, and never any account identifier, pseudonym or path in its output.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

const EVERY = 30e3, DAY = 864e5, MAX_MAP_BYTES = 256 * 1024;
const LABELS = new Map([['Muse', 'muse'], ['Grok Build 1', 'grok'], ['Grok Build 2', 'grok']]);
// driver -> pool -> what that pool is. Only exact drivers and pools are read.
// Muse labels read only the exact 'muse' driver; Grok Build labels read only
// the exact 'cursor' driver, and only for sources the private map names.
// Nothing is inferred from a Cursor job or account, and no CLI is invoked.
const POOLS = {
  muse: {session: {name: 'Session', part: false}, weekly: {name: 'Weekly', part: false}},
  cursor: {totalPercentUsed: {name: 'Overall', part: false}, autoPercentUsed: {name: 'Cursor Models', part: true}, apiPercentUsed: {name: 'Other Models', part: true}},
};
const SOURCE = /^[0-9a-f]{20}$/;
const safe = o => o !== null && typeof o === 'object' && !Array.isArray(o);
const int = n => typeof n === 'number' && Number.isSafeInteger(n);
const okPercent = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100;

// True when any JSON object in the text repeats a key. JSON.parse would keep
// only the last one silently, which for the label map would pick an ambiguous
// source instead of refusing it.
export function hasDuplicateKeys(text) {
  let i = 0, dup = false;
  const space = c => c === ' ' || c === '\t' || c === '\n' || c === '\r';
  const ws = () => { while (i < text.length && space(text[i])) i++; };
  const str = () => {
    const start = i++; while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1; i++;
    return JSON.parse(text.slice(start, i));
  };
  const val = () => {
    ws(); const c = text[i];
    if (c === '{') {
      i++; ws(); const keys = new Set(); if (text[i] === '}') { i++; return; }
      for (;;) {
        ws(); const k = str(); if (keys.has(k)) dup = true; keys.add(k);
        ws(); i++; val(); ws();
        if (text[i++] === ',') continue; if (text[i - 1] === '}') return; throw 1;
      }
    } else if (c === '[') {
      i++; ws(); if (text[i] === ']') { i++; return; }
      for (;;) { val(); ws(); if (text[i++] === ',') continue; if (text[i - 1] === ']') return; throw 1; }
    } else if (c === '"') str();
    else { while (i < text.length && !space(text[i]) && text[i] !== ',' && text[i] !== '}' && text[i] !== ']') i++; }
  };
  try { val(); } catch { return true; }
  return dup;
}

// The private label map: keys are exact 20 lowercase hex pseudonyms, values
// only the three allowlisted labels. A duplicate key voids the whole map; a
// single bad entry is skipped and the valid ones still work.
export function readSources(text) {
  if (typeof text !== 'string' || text.length > MAX_MAP_BYTES || hasDuplicateKeys(text)) return null;
  let root; try { root = JSON.parse(text); } catch { return null; }
  if (!safe(root)) return null;
  const out = new Map(), seen = new Map(); // a label claimed by two valid sources is ambiguous: both are skipped
  for (const [k, v] of Object.entries(root)) {
    if (!SOURCE.test(k) || typeof v !== 'string' || !LABELS.has(v)) continue;
    if (!seen.has(v)) { seen.set(v, []); out.set(k, {label: v, app: LABELS.get(v)}); }
    seen.get(v).push(k);
  }
  for (const [label, keys] of seen) if (keys.length > 1) for (const k of keys) out.delete(k);
  return out;
}

// Unique, stable public ids derived from the safe label alone. No pseudonym,
// driver or account detail is part of the id.
export const publicId = label => 'local-' + createHash('sha256').update('ctc.fuel-local.v1\0' + label).digest('hex').slice(0, 16);

// Open the store read-only and confirm the per-pool lookup uses only the
// primary key (no table scan, no temp sort). Returns null when unavailable.
export function openDb(file) {
  let db;
  try {
    db = new DatabaseSync(file, {readOnly: true, timeout: 250});
    const rows = db.prepare(`explain query plan select used_percent, checked_at, resets_at, window_duration_mins, observed_at from observations where source_pseudonym = ? and driver = ? and pool = ? and checked_at between ? and ? order by checked_at desc limit 1`).all('0'.repeat(20), 'muse', 'session', 0, 1);
    const detail = rows.map(r => r.detail || '').join('\n');
    if (!/SEARCH observations USING PRIMARY KEY/.test(detail) || /SCAN|USE TEMP|TEMP B-TREE/i.test(detail)) { db.close(); return null; }
    return db;
  } catch { try { db?.close(); } catch {} return null; }
}

// One exact (source, driver, pool): its newest row in a bounded primary-key
// range, which is then validated. Other drivers and other pools are never
// consulted, and an invalid newest row simply drops that pool.
function pick(db, source, driver, pool, now) {
  const stmt = db.prepare(`select used_percent, checked_at, resets_at, window_duration_mins, observed_at from observations where source_pseudonym = ? and driver = ? and pool = ? and checked_at between ? and ? order by checked_at desc limit 1`);
  const row = stmt.get(source, driver, pool, now - DAY + 1, now);
  if (!row) return null;
  const used = row.used_percent, checked = row.checked_at, resets = row.resets_at, mins = row.window_duration_mins, observed = row.observed_at;
  if (!okPercent(used) || !int(checked) || checked <= 0 || checked > now || now - checked >= DAY) return null;
  // A window duration is required to judge freshness and pacing; it is never guessed.
  if (!(int(mins) && mins > 0)) return null;
  const windowMs = mins * 60e3;
  const hasReset = resets !== null && resets !== undefined;
  if (hasReset) {
    if (!int(resets) || resets <= 0 || resets <= now) return null;
  } else if (now - checked >= windowMs) return null; // no reset: live only inside its window
  // Freshness: every limit must be inside its own window and within the day;
  // a long window (e.g. monthly) still expires after a day without a fresh read.
  if (now - checked >= Math.min(DAY, windowMs)) return null;
  if (!int(observed) || observed <= 0 || observed > now || now - observed >= Math.min(DAY, windowMs)) return null; // newest observation invalid, future or stale
  return {id: pool, name: POOLS[driver][pool].name, part: POOLS[driver][pool].part, mins, left: 100 - used, resets: hasReset ? resets : null, read: checked};
}

export function mappedSources(dir) {
  if (typeof dir !== 'string' || !dir.trim()) return null;
  try {
    const file = fs.realpathSync(dir) + '/fuel-sources.json';
    const stat = fs.lstatSync(file);
    if (stat.isFile() && stat.size <= MAX_MAP_BYTES) return readSources(fs.readFileSync(file, 'utf8'));
  } catch {}
  return null;
}

// Tanks from a mapped directory as of now. Returns [] on any missing, bad or
// unreadable input. Nothing here writes to the store or tower.
export function localTanks(dir, now, {db: injected} = {}) {
  if (typeof dir !== 'string' || !dir.trim() || !int(now)) return [];
  let db = injected;
  try {
    const base = fs.realpathSync(dir); if (!fs.statSync(base).isDirectory()) return [];
    const dbPath = base + '/provider-bars.db';
    if (!db && !fs.lstatSync(dbPath).isFile()) return [];
    const sources = mappedSources(base);
    if (!sources || !sources.size) return [];
    if (!db && !(db = openDb(dbPath))) return [];
    const out = [];
    for (const [source, {label, app}] of sources) {
      const driver = app === 'muse' ? 'muse' : 'cursor';
      const limits = [];
      for (const [pool, meta] of Object.entries(POOLS[driver])) {
        const limit = pick(db, source, driver, pool, now);
        if (limit) limits.push(limit);
      }
      if (!limits.length) continue;
      out.push({id: publicId(label), app, name: label, read: Math.min(...limits.map(l => l.read)), credits: null, limits});
    }
    return out;
  } catch { return []; } finally { if (db && !injected) try { db.close(); } catch {} }
}

// Low-frequency cache: refresh at most once every 30 seconds. Each refresh
// replaces the cache with exactly what the store says now, including an empty
// list (map cleared, entries removed or stale); a missing or invalid map, or
// an unreadable store, fails closed to no local tanks. Never throws.
export function localFuel(dir, {every = EVERY, now = Date.now, read = localTanks} = {}) {
  if (typeof dir !== 'string' || !dir.trim()) return () => [];
  let at = null, tanks = [];
  return (force = false) => {
    const t = now();
    if (!force && at !== null && t - at < every) return tanks;
    at = t; // failed refreshes wait a full interval too
    try { const r = read(dir, t); tanks = Array.isArray(r) ? r : []; } catch { tanks = []; }
    return tanks;
  };
}
