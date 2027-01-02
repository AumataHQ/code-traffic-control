// The optional part of a finished job's work entry. Only relative names, short IDs, times and flags.
const MIN = 60000, time = x => Number.isSafeInteger(x) && x > 0 ? x : null;
const name = s => typeof s === 'string' && s.length > 0 && s.length <= 400 &&
  !/^(?:\/|[a-z]:[\\/])|(?:^|\/)\.\.(?:\/|$)|[\x00-\x1f\x7f]/i.test(s);
const list = (l, n, valid) => Array.isArray(l) ? [...new Set(l.slice(0, n).filter(valid))] : [];
export const cleanupToken = s => typeof s === 'string' && /^[a-f0-9]{32}$/.test(s);
export function evidence(b, allowCleanup = true) {
  if (!time(b?.first) || !time(b.checked)) return {};
  const dirty = list(b.dirty, 12, name), commits = list(b.commits, 8, s => typeof s === 'string' && /^[a-f0-9]{12}$/.test(s));
  const tree = name(b.tree) && !b.tree.includes('/') ? b.tree.slice(0, 100) : null;
  const unused = !!(tree && b.unused === true && !dirty.length && !commits.length);
  if (!dirty.length && !commits.length && !unused) return {};
  return {luggage: {dirty, commits, tree, unused, first: b.first, checked: b.checked, committed: time(b.committed), fetched: time(b.fetched),
    ...(allowCleanup && cleanupToken(b.cleanup) ? {cleanup: b.cleanup} : {})}};
}

// Only actual rechecks count. A heartbeat and the passage of time can't promote an old observation.
export function luggage(all, prs, machines, now, quiet, onLost) {
  const result = new Map(), latest = new Map(), owners = new Map(), folders = new Map(), branches = new Map(), pushed = new Map();
  if (!all.some(f => f.luggage)) return result;
  for (const f of all) {
    latest.set(f.machine + ':' + f.job, f);
    if (!owners.has(f.job)) owners.set(f.job, f.machine);
    else if (owners.get(f.job) !== f.machine) owners.set(f.job, null);
    for (const w of f.work || []) {
      if (w.historical === true) continue; // still used for collision checks, outside this turn's checkouts
      if (w.dir) folders.set(f.machine + ':' + w.dir, f);
      if (w.repo && w.branch) branches.set(w.repo + ':' + w.branch, f);
    }
  }
  for (const p of prs.values()) {
    const key = p.repo + ':' + p.branch;
    pushed.set(key, Math.max(pushed.get(key) || 0, Date.parse(p.pushed) || 0, Date.parse(p.merged) || 0));
  }
  for (const f of all) {
    if (!f.luggage) continue;
    const m = machines[f.machine], {done, work} = f.luggage;
    if (!m?.ok || m.cant?.length || now - m.heard > quiet || !time(done)) continue;
    const parentId = f.via === 't3' && f.subagent !== true ? null : f.parent;
    const owner = parentId && (latest.get(f.machine + ':' + parentId) || latest.get(owners.get(parentId) + ':' + parentId));
    const host = owner && machines[owner.machine];
    const parent = host?.ok && now - host.heard <= quiet && !host.cant?.length ? owner : null, phase = parent?.ph?.at(-1);
    const pending = !!phase && !['land', 'stop'].includes(phase[1]);
    const after = Math.max(done, phase && !pending ? phase[0] : 0);
    const bags = [];
    for (const w of work) {
      const b = w.luggage, branch = w.repo && w.branch && w.repo + ':' + w.branch;
      if (!b || b.first < done - 1000 || b.checked - b.first < MIN || b.checked < after + 5 * MIN ||
          b.checked > now + 10000 || now - b.checked > 3 * MIN) continue;
      const tenant = folders.get(f.machine + ':' + w.dir), other = branches.get(branch);
      if (tenant && tenant !== parent) continue;
      const covered = branch && pushed.get(branch) >= (b.committed || done);
      const commits = covered || other && other !== parent ? [] : b.commits;
      if (!b.dirty.length && !commits.length && !(b.unused && !covered && !other)) continue;
      const fresh = !!b.committed && b.committed <= done && b.fetched >= b.committed && b.fetched <= b.checked && now - b.fetched <= 30 * MIN;
      const confirmed = b.dirty.length || b.unused || fresh;
      const state = pending ? 'pending' : parentId && !parent || !confirmed ? 'unconfirmed' : 'lost';
      const bag = {state, repo: w.repo, branch: w.branch, tree: b.tree, unused: b.unused, checked: b.checked, dirty: b.dirty,
        commits, fresh, ...(pending ? {parent: parent.id} : {}), ...(parentId && !parent ? {missingParent: true} : {})};
      if (state === 'lost') onLost?.(f, w, bag);
      bags.push(bag);
    }
    if (bags.length) result.set(f, bags);
  }
  return result;
}
