// Reads pull requests and their checks. Every request is a query: this file has no way to write to GitHub.
import {execFile} from 'node:child_process';
import {identified, oid} from './after.js';
import {fresh, readiness, matches, rollup} from './clearance.js';
let points = 0;
// gh can exit nonzero with useful data and scoped GraphQL errors. Discard
// the affected selection, including nulls that could mean "no rule" on success.
function isolate(data, errors, query) {
  if (!Array.isArray(errors) || !errors.length) return false;
  for (const error of errors) {
    if (!Array.isArray(error?.path)) return false;
    const [alias, field, index] = error.path;
    if (alias === 'search' && field === 'nodes' && Number.isInteger(index)) {
      const nodes = data.search?.nodes;
      if (!Array.isArray(nodes) || index < 0 || index >= nodes.length) return false;
      const n = nodes[index];
      if (n === null) continue;
      if (!n?.number || !n.repository?.nameWithOwner) return false;
      n.incomplete = true;
      continue;
    }
    if (typeof alias !== 'string' || !/^a\d+$/.test(alias) || !query.includes(alias + ':repository(')) return false;
    const repo = data[alias];
    if (field === 'pullRequest' && index === 'files' && repo?.pullRequest) {
      repo.pullRequest.incomplete = true;
      delete repo.pullRequest.files;
    } else if (repo && typeof field === 'string' && /^[pb]\d+$/.test(field) && Object.hasOwn(repo, field)) repo[field] = undefined;
    else delete data[alias];
  }
  return true;
}

const gh = (q, timeout = 25000, strict = false) => new Promise((ok, no) => {
  if (!/^\s*(query\b|\{)/.test(q)) return no(new Error('only queries are allowed'));
  execFile('gh', ['api', 'graphql', '-f', 'query=' + q], {timeout, maxBuffer: 2e7}, (e, out, err) => {
    let j; try { j = JSON.parse(out); } catch { return no(new Error(String(err || e?.message || 'no answer').split('\n')[0].slice(0, 200))); }
    if (q.includes('rateLimit{remaining}')) {
      const remaining = j.data?.rateLimit?.remaining;
      points = Number.isSafeInteger(remaining) && remaining >= 0 ? remaining : 0;
    }
    const partial = e || j.errors && (!Array.isArray(j.errors) || j.errors.length);
    if (strict && j.data && partial && !isolate(j.data, j.errors, q)) return no(new Error('Incomplete GitHub response'));
    j.data ? ok(j.data) : no(new Error(String(j.errors?.[0]?.message || j.message || 'no data').slice(0, 200)));
  });
});
const BASE = 'number title url state isDraft createdAt mergedAt closedAt headRefName headRefOid baseRefName baseRefOid updatedAt isCrossRepository mergeCommit{oid} author{login} repository{nameWithOwner} files(first:100){nodes{path}}';
const CHECKS = 'commits(last:1){nodes{commit{oid committedDate statusCheckRollup{state contexts(first:60){nodes{__typename ... on CheckRun{status startedAt completedAt} ... on StatusContext{state createdAt}}}}}}}';
const LIGHT = 'commits(last:1){nodes{commit{oid committedDate statusCheckRollup{state}}}}';
const STATE = {SUCCESS: 'pass', FAILURE: 'fail', ERROR: 'fail', PENDING: 'pending', EXPECTED: 'pending'};

export function read(n, old) {
  const c = n.commits?.nodes?.[0]?.commit, r = c?.statusCheckRollup, x = r?.contexts?.nodes, repo = n.repository.nameWithOwner.toLowerCase();
  const checks = {state: r ? STATE[r.state] || 'pending' : 'none'};
  if (x) {
    const s = x.filter(Boolean).map(k => k.startedAt || k.createdAt).filter(Boolean).sort(), e = x.filter(Boolean).map(k => k.completedAt || (k.state !== 'PENDING' && k.createdAt)).filter(Boolean).sort();
    checks.started = s[0]; if (checks.state === 'pass' || checks.state === 'fail') checks.finished = e.at(-1);
  } else if (old?.checks?.state === checks.state && old.head === n.headRefOid && old.pushed === c?.committedDate) Object.assign(checks, old.checks);
  const p = {key: `${repo}#${n.number}`, repo, number: n.number, title: n.title, url: n.url, draft: n.isDraft, created: n.createdAt, merged: n.mergedAt, closed: n.mergedAt ? null : n.closedAt, branch: n.headRefName, base: n.baseRefName || null, head: n.headRefOid || null, fork: !!n.isCrossRepository, sha: n.mergeCommit?.oid || null, author: n.author?.login || '', files: n.files?.nodes ? n.files.nodes.filter(Boolean).map(f => f.path) : old?.files || [], pushed: c?.committedDate, checks};
  if (n.state === 'OPEN' && !n.incomplete) p.github = {at: Date.now(), updated: n.updatedAt, base: n.baseRefOid, checks: rollup(n)};
  if (p.merged && old?.key === p.key && old.merged === p.merged && old.sha === p.sha && old.base === p.base) {
    for (const field of ['deployments', 'revert', 'restored', 'tip']) if (old[field]) p[field] = old[field];
  }
  return p;
}
export async function recent(org, since, known) {
  const got = []; let after = null, remaining;
  do {
    const d = await gh(`query{rateLimit{remaining} search(query:"org:${org} is:pr updated:>=${since} sort:updated-desc",type:ISSUE,first:100${after ? `,after:"${after}"` : ''}){pageInfo{hasNextPage endCursor} nodes{... on PullRequest{${BASE} ${LIGHT}}}}}`, 25000, true);
    remaining = points;
    got.push(...d.search.nodes.filter(n => n?.number && n.repository?.nameWithOwner)); after = d.search.pageInfo.hasNextPage && got.length < 500 ? d.search.pageInfo.endCursor : null;
  } while (after);
  const found = got.map(n => read(n, known.get(`${n.repository.nameWithOwner.toLowerCase()}#${n.number}`)));
  const all = new Map(known); for (const p of found) all.set(p.key, p);
  const updates = await observations(all, Date.now(), remaining);
  return [...found.filter(p => !updates.has(p.key)), ...updates.values()];
}
// the files of every pull request opened since then, once, to learn which notes nearly every change touches
export async function touched(org, since) {
  const got = []; let after = null;
  do {
    const d = await gh(`query{search(query:"org:${org} is:pr created:>=${since} sort:created-desc",type:ISSUE,first:50${after ? `,after:"${after}"` : ''}){pageInfo{hasNextPage endCursor} nodes{... on PullRequest{number createdAt repository{nameWithOwner} files(first:100){nodes{path}}}}}}`);
    got.push(...d.search.nodes.filter(n => n.number).map(n => ({key: `${n.repository.nameWithOwner.toLowerCase()}#${n.number}`, repo: n.repository.nameWithOwner.toLowerCase(), at: Date.parse(n.createdAt), files: (n.files?.nodes || []).map(f => f.path)}))); after = d.search.pageInfo.hasNextPage && got.length < 950 ? d.search.pageInfo.endCursor : null;
  } while (after);
  return got;
}
// Visible PRs can stay open long after they fall out of the updated search.
// Share the regular batch, carrying any overflow to the front of the next poll.
export function coreQueue() {
  const due = new Set();
  return (want, visible, now, remaining = points) => {
    if (remaining > 300) for (const p of visible) {
      if (!p.merged && !p.closed && (!fresh(p.github?.at, now) || now - p.github.at >= MIN)) want.add(p.key);
    }
    for (const k of due) if (!want.has(k)) due.delete(k);
    for (const k of want) due.add(k);
    const batch = new Set([...due].slice(0, 80));
    for (const k of batch) due.delete(k);
    return batch;
  };
}

export async function some(keys, known) {
  const out = [];
  for (let i = 0; i < keys.length; i += 20) {
    const part = keys.slice(i, i + 20).map(k => k.match(/^([\w.-]+)\/([\w.-]+)#(\d+)$/)).filter(Boolean); if (!part.length) continue;
    const d = await gh(`query{rateLimit{remaining} ${part.map((m, j) => `a${j}:repository(owner:"${m[1]}",name:"${m[2]}"){pullRequest(number:${m[3]}){${BASE} ${CHECKS}}}`).join(' ')}}`, 25000, true);
    part.forEach(([key], j) => {
      const n = d[`a${j}`]?.pullRequest;
      if (n?.repository?.nameWithOwner?.toLowerCase() + '#' + n?.number === key) out.push(read(n, known?.get(key)));
    });
  }
  return out;
}

// Optional evidence is read separately. A missing permission must never lose a
// pull request. Only the environment, verdict, IDs and dates go on the record.
const MIN = 60000, DAY = 1440 * MIN;
const deployments = 'deployments(first:30,orderBy:{field:CREATED_AT,direction:DESC}){nodes{commitOid ref{prefix name} environment createdAt state latestStatus{state createdAt}}}';
const head = (ref, name) => ref?.prefix === 'refs/heads/' && ref.name === name;
function deployment(d, p) {
  if (!head(d?.ref, p.base) || d.commitOid !== p.sha || !(Date.parse(d.createdAt) >= Date.parse(p.merged))) return;
  const at = Date.parse(d.latestStatus?.createdAt || d.createdAt);
  if (!(at >= Date.parse(d.createdAt))) return;
  const s = d.latestStatus?.state || d.state;
  const state = ['ERROR', 'FAILURE'].includes(s) ? 'failed' : ['ACTIVE', 'SUCCESS'].includes(s) ? 'passed' :
    ['IN_PROGRESS', 'PENDING', 'QUEUED', 'WAITING'].includes(s) ? 'pending' : s === 'INACTIVE' ? 'inactive' : 'unknown';
  return {environment: d.environment?.slice(0, 200) || null, state, created: Date.parse(d.createdAt), at, u: 'https://github.com/' + p.repo + '/deployments'};
}
// Parse each destination once. History arrives newest first. Apply Git's undo
// notices in order so a revert can itself be reverted, even across readings.
function history(ref, base) {
  if (!head(ref, base)) return [];
  const commits = new Map();
  for (const c of ref.target?.history?.nodes || []) {
    if (!oid(c?.oid)) continue;
    const notices = (c.message || '').matchAll(/^This reverts commit ([\da-f]{40})(?:\.|, reversing\r?\nchanges made to ([\da-f]{40})\.)\r?$/gim);
    const targets = new Map([...notices].map(m => [m[1].toLowerCase(), m[2]?.toLowerCase()]));
    const parents = c.parents?.nodes?.map(p => p?.oid) || [];
    commits.set(c.oid, {sha: c.oid, at: Date.parse(c.committedDate), tip: c.oid === ref.target.oid, targets, parents});
  }
  // A merge can stand for a revert only when that revert was the sole
  // side-branch commit. Trace first parents from the actual destination tip.
  const main = new Map();
  for (let sha = ref.target?.oid; oid(sha) && !main.has(sha); sha = commits.get(sha)?.parents[0]) main.set(sha, main.size);
  for (const c of commits.values()) {
    if (!main.has(c.sha) || c.parents.length !== 2) continue;
    const other = c.parents[1], side = commits.get(other);
    if (!side || main.has(other) || side.parents.length !== 1) continue;
    if (main.get(side.parents[0]) > main.get(c.sha) && c.at >= side.at) c.carries = other;
  }
  return [...commits.values()].reverse().sort((a, b) => a.at - b.at);
}
function undoes(targets, at, change) {
  if (!change) return false;
  if (targets.has(change.sha)) return true;
  const merge = change.merge;
  if (!merge || at < merge.at || !targets.has(merge.sha)) return false;
  return !targets.get(merge.sha) || targets.get(merge.sha) === merge.parent;
}
function evidence(p, repo, changes) {
  const next = {...p}, merged = Date.parse(p.merged);
  const envs = new Map((p.deployments || []).map(d => [d.environment, d]));
  for (const node of repo.deployments?.nodes || []) {
    const d = deployment(node, p);
    if (!d) continue;
    const prev = envs.get(d.environment);
    if (!prev || d.created > prev.created || d.created === prev.created && d.at >= prev.at) envs.set(d.environment, d);
  }
  if (envs.size) next.deployments = [...envs.values()].sort((a, b) => b.at - a.at).slice(0, 30);
  for (const {sha, at, targets, tip, carries, parents} of changes) {
    if (sha === p.sha || !(at > merged)) continue;
    if (tip) next.tip = {sha, at};
    const last = next.revert || next.restored;
    if (last && carries === last.sha && !last.merge && at >= last.at) {
      next[next.revert ? 'revert' : 'restored'] = {...last, merge: {sha, at, parent: parents[0]}};
    }
    if (!targets.size || last && (at < last.at || sha === last.sha || sha === next.restored?.revert.sha)) continue;
    const change = {sha, at, u: `https://github.com/${p.repo}/commit/${sha}`};
    if (undoes(targets, at, next.revert)) {
      next.restored = {...change, revert: next.revert};
      delete next.revert;
    } else if (targets.has(p.sha) || undoes(targets, at, next.restored)) {
      next.revert = change;
      delete next.restored;
    }
  }
  return next;
}

// At most one extra query per minute across the tower. Group by project, read
// each destination once, and rotate through busy projects in bounded batches.
export function landingReader(ask = gh) {
  const due = new Map(); let next = 0;
  return async (all, now, remaining) => {
    const changed = new Map();
    if (now < next || remaining <= 300) return changed;
    const branches = new Map();
    for (const p of all.values()) {
      const merged = Date.parse(p.merged);
      if (!identified(p) || merged > now || now - merged >= DAY) continue;
      const k = JSON.stringify([p.repo, p.base]);
      if (!branches.has(k)) branches.set(k, {k, repo: p.repo, base: p.base, pulls: [], due: due.get(k) || 0});
      branches.get(k).pulls.push(p);
    }
    for (const k of due.keys()) if (!branches.has(k)) due.delete(k);
    const batch = [...branches.values()].filter(x => x.due <= now).sort((a, b) => a.due - b.due).slice(0, 8);
    if (!batch.length) return changed;
    const groups = new Map();
    for (const x of batch) {
      due.set(x.k, now + 10 * MIN); // also back off if the repository is unavailable
      if (!groups.has(x.repo)) groups.set(x.repo, []);
      groups.get(x.repo).push(x);
    }
    const repos = [...groups.values()], since = new Date(now - DAY).toISOString();
    const query = repos.map((list, i) => {
      const [owner, name] = list[0].repo.split('/');
      const refs = list.map((x, j) => `b${j}:ref(qualifiedName:${JSON.stringify('refs/heads/' + x.base)}){prefix name target{... on Commit{oid history(first:30,since:"${since}"){nodes{oid committedDate message parents(first:3){nodes{oid}}}}}}}`);
      return `a${i}:repository(owner:"${owner}",name:"${name}"){nameWithOwner ${deployments} ${refs.join(' ')}}`;
    });
    next = now + MIN;
    try {
      const data = await ask(`query{${query.join(' ')}}`, 8000);
      repos.forEach((list, i) => {
        const r = data[`a${i}`];
        if (r?.nameWithOwner?.toLowerCase() !== list[0].repo) return;
        list.forEach((x, j) => {
          let active = false;
          const changes = history(r[`b${j}`], x.base);
          for (const p of x.pulls) {
            const fresh = evidence(p, r, changes);
            if (JSON.stringify(fresh) !== JSON.stringify(p)) changed.set(p.key, fresh);
            if (now - Date.parse(p.merged) < 15 * MIN || fresh.deployments?.some(d => d.state === 'pending')) active = true;
          }
          due.set(x.k, now + (active ? MIN : 10 * MIN));
        });
      });
    } catch { next = now + 5 * MIN; }
    return changed;
  };
}
const observations = landingReader();

// Read the merge decision, review policy outcome and individual check states in
// the same snapshot. Share a destination lookup across PRs targeting one branch.
function detailQuery(batch) {
  const projects = new Map();
  batch.forEach((p, i) => {
    if (!projects.has(p.repo)) projects.set(p.repo, {branches: new Map(), fields: []});
    const {branches, fields} = projects.get(p.repo);
    if (!branches.has(p.base)) {
      branches.set(p.base, i);
      fields.push(`b${i}:pullRequests(states:[OPEN],headRefName:${JSON.stringify(p.base)},first:5){totalCount nodes{number state headRefName headRefOid isCrossRepository}}`);
    }
    const required = `isRequired(pullRequestNumber:${p.number})`;
    fields.push(`p${i}:pullRequest(number:${p.number}){number state updatedAt headRefOid baseRefName baseRefOid isDraft mergeable mergeStateStatus reviewDecision
      commits(last:1){nodes{commit{oid statusCheckRollup{state contexts(first:60){totalCount nodes{__typename ... on CheckRun{name status conclusion ${required}} ... on StatusContext{context state ${required}}}}}}}}}`);
  });
  const fields = [...projects].map(([repo, group], i) => {
    const [owner, name] = repo.split('/');
    group.alias = 'a' + i;
    return `${group.alias}:repository(owner:"${owner}",name:"${name}"){nameWithOwner ${group.fields.join(' ')}}`;
  });
  return {query: `query{rateLimit{remaining} ${fields.join(' ')}}`, projects};
}

export function clearanceReader(ask = gh) {
  const seen = new Map(), tried = new Map();
  let next = 0;
  return async (pulls, now, remaining = points) => {
    const open = new Map(pulls.filter(p => fresh(p?.github?.at, now) && !p.closed && !p.merged && /^[\w-]+\/[\w.-]+$/.test(p.repo) &&
      Number.isSafeInteger(p.number) && p.number > 0 && typeof p.base === 'string' && p.base.length <= 255).map(p => [p.key, p]));
    for (const k of tried.keys()) if (!open.has(k)) tried.delete(k);
    for (const [k, e] of seen) if (!open.has(k) || !matches(open.get(k), e)) seen.delete(k);
    if (!Number.isInteger(remaining) || remaining <= 300) { seen.clear(); return seen; }
    if (now < next || !open.size) return seen;
    const batch = [...open.values()].sort((a, b) => (tried.get(a.key) || 0) - (tried.get(b.key) || 0)).slice(0, 20);
    for (const p of batch) tried.set(p.key, now);
    next = now + 15000;
    try {
      const {query, projects} = detailQuery(batch);
      const data = await ask(query, 8000, true);
      batch.forEach((p, i) => {
        seen.delete(p.key);
        const {alias, branches} = projects.get(p.repo), repo = data[alias];
        if (repo?.nameWithOwner?.toLowerCase() !== p.repo) return;
        const e = readiness(p, repo['p' + i], repo['b' + branches.get(p.base)], now);
        if (e) seen.set(p.key, e);
      });
    } catch {
      seen.clear();
      next = now + MIN;
    }
    return seen;
  };
}
