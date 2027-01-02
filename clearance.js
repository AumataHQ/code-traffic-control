// GitHub's view of one head and destination. These observations never drive flight phases.
import {oid} from './after.js';

const FRESH = 120000;
const reviews = [null, 'APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'];
const outcomes = {SUCCESS: 'pass', FAILURE: 'fail', ERROR: 'fail', PENDING: 'pending', EXPECTED: 'pending'};
const outcome = s => typeof s === 'string' && Object.hasOwn(outcomes, s) ? outcomes[s] : undefined;
const branch = s => typeof s === 'string' && s.length && s.length <= 255;
export const fresh = (at, now) => Number.isSafeInteger(at) && at > 0 && at <= now && now - at < FRESH;

// A null rollup is an explicit "no checks". A missing field or a different
// commit tells us nothing, even if the timestamps on two pushes are identical.
export function rollup(n) {
  const list = n.commits?.nodes, c = list?.[0]?.commit;
  if (!oid(n.headRefOid) || !Array.isArray(list) || list.length !== 1 || c?.oid !== n.headRefOid) return;
  const r = c.statusCheckRollup;
  if (r === null) return 'none';
  return outcome(r?.state);
}

function check(k) {
  if (k?.__typename === 'StatusContext') return outcome(k.state);
  if (k?.__typename !== 'CheckRun') return;
  if (['QUEUED', 'IN_PROGRESS', 'PENDING', 'WAITING', 'REQUESTED'].includes(k.status)) return 'pending';
  if (k.status !== 'COMPLETED') return;
  if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(k.conclusion)) return 'pass';
  if (['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'].includes(k.conclusion)) return 'fail';
}

// Keep only short names for outstanding checks. A rollup can hide a running
// job behind a failure. Never infer success from the first page of contexts.
function checks(n, expected, why) {
  const state = rollup(n);
  if (state !== expected) return;
  if (!state || state === 'none') return state;
  const list = n.commits.nodes[0].commit.statusCheckRollup.contexts, nodes = list?.nodes;
  const groups = new Map();
  let whole = Array.isArray(nodes) && nodes.length > 0 && nodes.length === list.totalCount;
  for (const k of Array.isArray(nodes) ? nodes : []) {
    const result = check(k), name = k?.__typename === 'CheckRun' ? k.name : k?.context;
    if (!result || typeof k?.isRequired !== 'boolean' || typeof name !== 'string' || !name.trim()) whole = false;
    if (!result || result === 'pass') continue;
    // GitHub can include an older attempt beside a successful rerun. A name
    // alone can't identify replacements or distinguish two independent jobs.
    if (state === 'pass') return;
    const label = (k.isRequired === true ? 'Required checks' : k.isRequired === false ? 'Optional checks' : 'Checks') +
      (result === 'fail' ? ' failed' : ' running');
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(typeof name === 'string' ? name.trim().slice(0, 60) : '');
  }
  for (const [label, names] of groups) {
    const shown = names.slice(0, 2).filter(Boolean).join(', ');
    why.push(label + (shown ? ' · ' + shown : '') + (names.length > 2 ? ' +' + (names.length - 2) : ''));
  }
  if (state === 'fail' && ![...groups.keys()].some(s => s.endsWith('failed'))) why.push('Checks failed');
  if (state === 'pending' && ![...groups.keys()].some(s => s.endsWith('running'))) why.push('Checks running');
  if (whole) return state;
}

// An open PR whose same-repository head is this exact base is a stack
// dependency. A fork's identically named branch is unrelated.
function stack(n, list) {
  if (!oid(n.baseRefOid) || !Array.isArray(list?.nodes) || list.totalCount !== list.nodes.length) return;
  const bases = [];
  for (const b of list.nodes) {
    if (b?.isCrossRepository === true) continue;
    if (b?.isCrossRepository !== false || b.state !== 'OPEN' || b.headRefName !== n.baseRefName ||
        !Number.isSafeInteger(b.number) || b.number <= 0 || b.number === n.number) return;
    bases.push(b);
  }
  if (!bases.length) return {known: true};
  const [b] = bases;
  if (bases.length !== 1 || !oid(b.headRefOid)) return;
  if (b.headRefOid !== n.baseRefOid) return {known: false, why: 'Possible base PR #' + b.number + ' · revision differs'};
  return {known: true, why: 'Based on open PR #' + b.number};
}

export function matches(p, e) {
  return e && p.key === e.key && p.head === e.head && p.base === e.base && p.github?.base === e.baseOid &&
    p.draft === e.draft && p.github?.updated === e.updated && p.github?.checks === e.rollup;
}

export function readiness(p, n, bases, at) {
  if (!n || n.state !== 'OPEN' || n.number !== p.number || !oid(n.headRefOid) || !branch(n.baseRefName) ||
      n.headRefOid !== p.head || n.baseRefName !== p.base || n.baseRefOid !== p.github?.base ||
      n.updatedAt !== p.github?.updated || n.isDraft !== p.draft) return;
  const why = [], merge = n.mergeStateStatus, review = n.reviewDecision;
  if (n.isDraft || merge === 'DRAFT') why.push('Draft');
  if (n.mergeable === 'CONFLICTING' || merge === 'DIRTY') why.push('Merge conflicts');
  if (merge === 'BEHIND') why.push('Behind ' + n.baseRefName);
  if (merge === 'HAS_HOOKS') why.push('Merge hooks apply');
  if (review === 'CHANGES_REQUESTED') why.push('Changes requested');
  if (review === 'REVIEW_REQUIRED') why.push('Review required');
  const base = stack(n, bases);
  if (!base || base.why) why.push(base?.why || 'Stack base uncertain');
  const result = checks(n, p.github?.checks, why);
  if (!result) why.push('Checks unconfirmed');
  if (!reviews.includes(review)) why.push('Review status unavailable');
  const mergeKnown = ['MERGEABLE', 'CONFLICTING'].includes(n.mergeable) &&
    ['CLEAN', 'BEHIND', 'BLOCKED', 'DIRTY', 'DRAFT', 'HAS_HOOKS', 'UNSTABLE'].includes(merge);
  if (!mergeKnown) why.push('Merge status unavailable');
  if (merge === 'BLOCKED') why.push('GitHub blocks merge');
  if (merge === 'UNSTABLE' && !['fail', 'pending'].includes(result)) why.push('Unstable checks');
  const complete = typeof n.isDraft === 'boolean' && typeof n.updatedAt === 'string' && Number.isFinite(Date.parse(n.updatedAt)) &&
    reviews.includes(review) && base?.known && mergeKnown && !!result;
  const clear = complete && !why.length && !n.isDraft && n.mergeable === 'MERGEABLE' && merge === 'CLEAN' &&
    (review === null || review === 'APPROVED') && (result === 'pass' || result === 'none');
  const state = clear ? 'ready' : complete && why.length ? 'waiting' : 'unknown';
  return {key: p.key, head: p.head, base: p.base, baseOid: n.baseRefOid, draft: p.draft, updated: n.updatedAt,
    rollup: p.github?.checks, checks: result, at, state, why};
}

export function clearance(p, e, now, online = true) {
  const row = {key: p.key, head: oid(p.head) ? p.head : null, base: branch(p.base) ? p.base : null};
  if (p.merged || p.closed) return {...row, state: p.merged ? 'merged' : 'closed', at: Date.parse(p.merged || p.closed)};
  const core = p.github, same = matches(p, e);
  if (online && same && fresh(core?.at, now) && fresh(e.at, now)) return {...row, state: e.state, at: e.at, why: e.why, checks: e.checks};
  const why = [], at = core?.at;
  if (online && fresh(at, now)) {
    if (p.draft) why.push('Draft');
    if (core.checks === 'fail') why.push('Checks failed');
    if (core.checks === 'pending') why.push('Checks running');
  }
  const stale = !online || at && !fresh(at, now);
  return {...row, state: 'unknown', why, at, stale: !!stale};
}

// Nothing else from the reporter's local test observation goes on the record.
const labels = ['npm test', 'yarn test', 'pnpm test', 'bun test', 'cargo test', 'go test', 'dotnet test', 'node --test', 'pytest', 'unittest'];
export function cleanLocal(x, runs, now = Date.now()) {
  if (!labels.includes(x?.label) || !Number.isSafeInteger(x.run) || x.run < 0 || !Number.isSafeInteger(x.at) || x.at <= 0 ||
      x.at > now + 300000 || !Number.isSafeInteger(x.edits) || x.edits < 0) return;
  const match = runs.filter(r => r.n === x.run);
  if (match.length !== 1 || !(Date.parse(match[0].started) <= x.at) || match[0].done && !(x.at <= Date.parse(match[0].done))) return;
  return {run: x.run, label: x.label, result: ['passed', 'failed'].includes(x.result) ? x.result : 'unknown',
    at: x.at, edits: Math.min(999, x.edits)};
}
