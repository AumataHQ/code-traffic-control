// How good the ETAs are.  node test/score.mjs
// First the ETAs the tower really gave at takeoff. Then every flight on record, given the ETAs it would have had from what had landed by then: at takeoff, and as it flew.
import {DatabaseSync} from 'node:sqlite'; import os from 'node:os'; import {guess, begun, moved, lateAfter, MIN} from '../eta.js';
const db = new DatabaseSync(process.argv[2] || os.homedir() + '/.local/share/meistermoto/tower.db', {readOnly: true}), pc = (a, n) => String(Math.round(100 * a / n)).padStart(4) + '%';
const mid = a => a.sort((x, y) => x - y)[a.length >> 1];
// e: how many minutes early (+) or late (-) each one was
const show = (name, e) => { const n = e.length; console.log(name.padEnd(34), n ? `${String(n).padStart(5)}  typical miss ${mid(e.map(Math.abs)).toFixed(1).padStart(4)} min  within 5 min${pc(e.filter(x => Math.abs(x) <= 5).length, n)}  within 15${pc(e.filter(x => Math.abs(x) <= 15).length, n)}  landed after it${pc(e.filter(x => x < 0).length, n)}` : 'none yet'); };
const rows = db.prepare("select id,machine,ended,json from flight where how='land' order by ended").all().map(r => ({...JSON.parse(r.json), machine: r.machine, end: r.ended})), kept = new Map(db.prepare('select * from eta').all().map(r => [r.id, r]));
// until 31 Dec 2026 the ETA was a cautious one that never moved. Those have no "late" on record
const promised = rows.map(f => ({f, e: kept.get(f.id)})).filter(x => x.e?.due), miss = l => l.map(({f, e}) => (e.due + e.held - f.end) / MIN);
show('Given at takeoff, likely time', miss(promised.filter(x => x.e.late))); show('Given at takeoff, cautious time', miss(promised.filter(x => !x.e.late)));
const all = rows.filter(f => f.machine && begun(f) !== null).map(f => ({...f, via: f.via || 't3', took: f.end - begun(f) - (kept.get(f.id)?.held || 0)}));
const prs = db.prepare('select json from pull').all().map(r => JSON.parse(r.json)).filter(p => p.merged && !p.draft && p.author !== 'dependabot').map(p => ({id: 'pr:' + p.key, p: p.repo, machine: null, by: '', ph: [[Date.parse(p.created), 'check']], end: Date.parse(p.merged), took: Date.parse(p.merged) - Date.parse(p.created)})).sort((a, b) => a.end - b.end);
for (const [name, l] of [['Agents', all], ['Pull requests seen only on GitHub', prs]]) {
  const before = (f, at) => l.filter(h => h.end <= at), first = l.map(f => ({f, g: guess(f, before(f, begun(f)))})), got = first.filter(x => x.g), e = got.map(({f, g}) => (g.ms - f.took) / MIN); console.log(); show(name + ', at takeoff', e);
  for (const [a, b] of [[0, 5], [5, 15], [15, 30], [30, 1e9]]) show(`  took ${b < 1e9 ? a + ' to ' + b : 'over ' + a} min`, e.filter((_, i) => got[i].f.took >= a * MIN && got[i].f.took < b * MIN));
  const fly = [], still = []; let moves = 0;
  for (const {f, g} of got) { let is = null; for (let up = 0; up < Math.min(f.took, 180 * MIN); up += MIN / 2) { const n = guess(f, before(f, begun(f) + up), up); if (!n) { is = null; continue; } if (moved(is, n.ms, up)) { if (is !== null) moves++; is = n.ms; } fly.push((is - f.took) / MIN); still.push((Math.max(g.ms, up) - f.took) / MIN); } }
  show('  at any moment in the air', fly); show('  the same, if it never moved', still);
  const n = got.length; console.log(`  moves per flight ${(moves / n).toFixed(1)}. Counted as late${pc(got.filter(({f, g}) => f.took > lateAfter(g.ms, g.slow)).length, n)}. Beat the 5 in 6 time${pc(got.filter(({f, g}) => f.took <= g.slow).length, n)}. No ETA, too little to go on: ${l.length - n}`);
}
