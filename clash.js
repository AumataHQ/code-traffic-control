// Which agents are changing the same files. No clocks, files or network in here.
// Two agents clash when both are up and both have changed the same file, or when a change landed on a file that an agent is
// still working on from an older version. It's judged by files only: sharing a folder or a project isn't a clash.
// Checked against three weeks of overlapping pull requests: 26 of 35 pairs that this rule picks really did conflict in Git.
const ms = s => Date.parse(s), GAP = 5e3;
const LOCK = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|composer\.lock|Gemfile\.lock|go\.sum)$|\.snap$/;
const NOTES = /\.(md|txt|json)$/, STEPS = /(^|\/)(drizzle|migrations?)\//; // numbered database steps always count

// Status pages and other notes that nearly every change touches. lists: the files of a project's last pull requests.
export function crowded(lists) {
  if (lists.length < 8) return new Set();
  const n = new Map(); for (const l of lists) for (const f of l) if (NOTES.test(f) && !STEPS.test(f)) n.set(f, (n.get(f) || 0) + 1);
  return new Set([...n].filter(([, k]) => k / lists.length >= .2).map(([f]) => f));
}

// everything a plane has changed that hasn't landed: what its agent's machine sees, and its open pull requests
function parts(f, prs) {
  const out = (f.work || []).map(w => ({place: w.repo || f.machine + ':' + w.place, dir: f.machine + ':' + w.dir, branch: w.branch, base: ms(w.base), files: new Set(w.files), pr: false}));
  for (const p of (f.prs || []).map(k => prs.get(k))) {
    if (!p?.files || p.merged || p.closed) continue;
    const same = out.find(x => x.place === p.repo && x.branch === p.branch);
    if (same) { p.files.forEach(x => same.files.add(x)); same.pr = true; } else out.push({place: p.repo, dir: null, branch: p.branch, base: ms(p.pushed || p.created), files: new Set(p.files), pr: true});
  }
  return out;
}
const kin = (f, g) => f.job === g.job || f.parent === g.job || g.parent === f.job;

// flights: the ones in the air. crowd: project -> its crowded files. Returns [{id, kind, place, a, b, pr, files, same}], where a is always up.
export function clashes(flights, prs, crowd) {
  const found = new Map(), all = flights.map(f => ({f, parts: parts(f, prs)})).filter(x => x.parts.length), landed = [...prs.values()].filter(p => p.merged && p.files?.length), owner = new Map();
  const shared = (place, a, b) => [...a].filter(x => b.has(x) && !LOCK.test(x) && !crowd.get(place)?.has(x));
  const add = (id, more, files) => { const c = found.get(id); if (!c) found.set(id, {id, ...more, files: files.sort()}); else { c.files = [...new Set([...c.files, ...files])].sort(); c.same ||= more.same; } };
  for (const f of flights) for (const k of f.own || f.prs || []) owner.set(k, f);
  all.forEach(({f, parts: A}, i) => {
    for (const {f: g, parts: B} of all.slice(i + 1)) if (!kin(f, g)) for (const a of A) for (const b of B) {
      // one branch in two places, one of them its pull request: that's one piece of work being handed over
      if (a.place !== b.place || a.branch && a.branch === b.branch && (a.pr || b.pr) && (!a.dir || a.dir !== b.dir)) continue;
      const files = shared(a.place, a.files, b.files); if (files.length) add([f.job, g.job].sort().join('~'), {kind: 'both', place: a.place, a: f.id, b: g.id, pr: null, same: !!a.dir && a.dir === b.dir}, files);
    }
  });
  for (const {f, parts: A} of all) for (const a of A) for (const p of landed) {
    const g = owner.get(p.key), id = [f.job, g?.job || 'pr:' + p.key].sort().join('~');
    if (p.repo !== a.place || ms(p.merged) <= a.base + GAP || p.branch === a.branch || g && kin(f, g) || f.own?.includes(p.key) || found.get(id)?.kind === 'both') continue;
    const files = shared(a.place, a.files, new Set(p.files)); if (files.length) add(id, {kind: 'under', place: a.place, a: f.id, b: g?.id || null, pr: p.key, same: false}, files);
  }
  return [...found.values()];
}
