// When a flight should land, judged only by how long similar flights really took. No clocks, files or network in here.
// The ETA is the likely time: half of similar flights are quicker and half are slower. It's worked out again during the flight from the ones that took at least this long, so it gets better as it goes.
// The first ETA is kept as it was made, and early and late are judged by that one. Time spent waiting for a person doesn't count.
// Too few similar flights means no ETA, rather than a guess.
export const MIN = 60e3, GRACE = 15 * MIN, LAST = 30, SLOW = .85;
const session = f => f.id.replace(/@\d+$/, ''), opener = f => /@1$/.test(f.id), agent = f => [f.via, f.by].join('|'), first = f => opener(f) ? 'first' : 'later';
// from the most alike to the least: [what it's based on, how many are needed, what makes two flights alike]. A session's first job runs longer than the ones that follow it, so those are kept apart where there are enough.
const AGENT = [['this session', 3, session], ['this agent on this project', 5, f => [f.p, agent(f), first(f)].join('|')], ['this agent on this project', 8, f => [f.p, agent(f)].join('|')],
  ['this agent on any project', 8, f => [agent(f), first(f)].join('|')], ['this agent on any project', 8, agent], ['any agent', 8, () => '']];
const PULL = [['pull requests in this project', 8, f => f.p], ['pull requests in any project', 8, () => '']];
export const begun = f => (f.ph.find(p => p[1] === 'air') || (f.machine ? null : f.ph[0]))?.[0] ?? null;
const at = (a, q) => { const i = q * (a.length - 1), k = Math.floor(i); return a[k] + (a[Math.min(k + 1, a.length - 1)] - a[k]) * (i - k); };

// past: flights that have landed, oldest landing first, each {id, p, via, by, machine, took} with took in ms. spent: how long this one has been going.
// ms is the likely length, and slow is one that about 5 in 6 similar flights beat
export function guess(f, past, spent = 0) {
  const left = past.filter(h => !h.machine === !f.machine && h.took > spent);
  for (const [from, need, like] of f.machine ? AGENT : PULL) {
    const k = like(f), a = left.filter(h => like(h) === k).slice(-LAST).map(h => h.took).sort((x, y) => x - y);
    if (a.length >= need) return {ms: Math.max(spent + MIN, at(a, .5)), slow: Math.max(spent + MIN, at(a, SLOW)), n: a.length, from};
  }
  return null;
}
// an ETA that changed every few seconds would be no use, so it only moves for a real difference: three minutes, and a fifth of what's left
export const moved = (was, next, now) => was === null || now >= was || Math.abs(next - was) >= Math.max(3 * MIN, (next - now) / 5);
// late: more than 15 minutes past its first ETA, and slower than most work like it
export const lateAfter = (due, slow) => Math.max(due + GRACE, slow || 0);
