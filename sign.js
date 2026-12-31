// Callsigns, like GH 214: the machine's code, then a number given at takeoff. No clocks, files or network in here, so it can be tested on its own.
export const LOW = 100, HIGH = 999, MINE = 'PR'; // PR is kept for planes seen only on GitHub, which fly under their pull request number
const good = c => /^[A-Z][A-Z0-9]{1,2}$/.test(c) && c !== MINE;

// GlassHouse is GH, OVA Box01 is OV, studio is ST
export function initials(name) {
  const w = String(name).normalize('NFKD').replace(/[^\w\s-]/g, '').replace(/([a-z\d])([A-Z])/g, '$1 $2').split(/[\s_-]+/).filter(Boolean), first = w[0] || '';
  return (/^[A-Z]{2,}$/.test(first) || w.length < 2 ? first.slice(0, 2) : first[0] + w[1][0]).toUpperCase();
}

// one code for each machine, no two the same. Codes you chose come first, then the rest in the order they're listed.
export function codes(machines) {
  const out = {}, used = new Set(), take = (id, c) => { out[id] = c; used.add(c); };
  for (const [id, m] of Object.entries(machines)) { const c = String(m.code || '').toUpperCase(); if (good(c) && !used.has(c)) take(id, c); }
  for (const [id, m] of Object.entries(machines)) if (!out[id]) {
    const name = String(m.name || id), c = initials(name), abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', a = /^[A-Z]/.test(c) ? c[0] : 'X', rest = name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(1);
    take(id, [c, ...[...rest, ...abc, ...'123456789'].map(x => a + x), ...[...abc].flatMap(x => [...abc].map(y => x + y))].find(x => good(x) && !used.has(x)));
  }
  return out;
}

// the number after the last one given, skipping any still in use, and starting over after 999
export function next(last, busy) {
  const n = HIGH - LOW + 1; let k = last >= LOW && last < HIGH ? last + 1 : LOW;
  for (let i = 0; i < n; i++, k = k < HIGH ? k + 1 : LOW) if (!busy.has(k)) return k;
  return null;
}
// a session's second plane, taking off while its first is still up, adds a letter: GH 214B
export const letter = taken => (taken.has('') ? [...'BCDEFGHIJKLMNOPQRSTUVWXYZ'].find(x => !taken.has(x)) || 'Z' : '');
