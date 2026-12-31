// Reads pull requests and their checks. Every request is a query: this file has no way to write to GitHub.
import {execFile} from 'node:child_process';
const gh = q => new Promise((ok, no) => {
  if (!/^\s*(query\b|\{)/.test(q)) return no(new Error('only queries are allowed'));
  execFile('gh', ['api', 'graphql', '-f', 'query=' + q], {timeout: 25000, maxBuffer: 2e7}, (e, out, err) => {
    let j; try { j = JSON.parse(out); } catch { return no(new Error(String(err || e?.message || 'no answer').split('\n')[0].slice(0, 200))); }
    j.data ? ok(j.data) : no(new Error(String(j.errors?.[0]?.message || j.message || 'no data').slice(0, 200)));
  });
});
const BASE = 'number title url state isDraft createdAt mergedAt closedAt headRefName mergeCommit{oid} author{login} repository{nameWithOwner} files(first:100){nodes{path}}';
const CHECKS = 'commits(last:1){nodes{commit{committedDate statusCheckRollup{state contexts(first:60){nodes{__typename ... on CheckRun{status startedAt completedAt} ... on StatusContext{state createdAt}}}}}}}';
const LIGHT = 'commits(last:1){nodes{commit{committedDate statusCheckRollup{state}}}}';
const STATE = {SUCCESS: 'pass', FAILURE: 'fail', ERROR: 'fail', PENDING: 'pending', EXPECTED: 'pending'};

export function read(n, old) {
  const c = n.commits?.nodes?.[0]?.commit, r = c?.statusCheckRollup, x = r?.contexts?.nodes, repo = n.repository.nameWithOwner.toLowerCase();
  const checks = {state: r ? STATE[r.state] || 'pending' : 'none'};
  if (x) {
    const s = x.map(k => k.startedAt || k.createdAt).filter(Boolean).sort(), e = x.map(k => k.completedAt || (k.state !== 'PENDING' && k.createdAt)).filter(Boolean).sort();
    checks.started = s[0]; if (checks.state === 'pass' || checks.state === 'fail') checks.finished = e.at(-1);
  } else if (old?.checks?.state === checks.state && old.pushed === c?.committedDate) Object.assign(checks, old.checks);
  return {key: `${repo}#${n.number}`, repo, number: n.number, title: n.title, url: n.url, draft: n.isDraft, created: n.createdAt, merged: n.mergedAt, closed: n.mergedAt ? null : n.closedAt, branch: n.headRefName, sha: n.mergeCommit?.oid || null, author: n.author?.login || '', files: n.files?.nodes ? n.files.nodes.map(f => f.path) : old?.files || [], pushed: c?.committedDate, checks};
}
export async function recent(org, since, known) {
  const got = []; let after = null;
  do {
    const d = await gh(`query{search(query:"org:${org} is:pr updated:>=${since} sort:updated-desc",type:ISSUE,first:100${after ? `,after:"${after}"` : ''}){pageInfo{hasNextPage endCursor} nodes{... on PullRequest{${BASE} ${LIGHT}}}}}`);
    got.push(...d.search.nodes.filter(n => n.number)); after = d.search.pageInfo.hasNextPage && got.length < 500 ? d.search.pageInfo.endCursor : null;
  } while (after);
  return got.map(n => read(n, known.get(`${n.repository.nameWithOwner.toLowerCase()}#${n.number}`)));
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
export async function some(keys) {
  const out = [];
  for (let i = 0; i < keys.length; i += 20) {
    const part = keys.slice(i, i + 20).map(k => k.match(/^([\w.-]+)\/([\w.-]+)#(\d+)$/)).filter(Boolean); if (!part.length) continue;
    const d = await gh(`query{${part.map((m, j) => `a${j}:repository(owner:"${m[1]}",name:"${m[2]}"){pullRequest(number:${m[3]}){${BASE} ${CHECKS}}}`).join(' ')}}`);
    out.push(...Object.values(d).map(r => r?.pullRequest).filter(Boolean).map(n => read(n)));
  }
  return out;
}
