// All Git processes stay in one checkout. Don't inherit Git overrides, tracing,
// helpers or credentials from the client that launched the stdio server.
import {spawnSync} from 'node:child_process';
import {existsSync, realpathSync} from 'node:fs';
import path from 'node:path';

const projectName = /^[\w-][\w.-]*\/[\w-][\w.-]*$/;
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export function validRef(ref) {
  if (typeof ref !== 'string' || ref.startsWith('refs/') && !ref.startsWith('refs/heads/')) return false;
  const name = ref.replace(/^refs\/heads\//, '');
  return /^[a-zA-Z0-9_][\w./-]{0,159}$/.test(name) && !name.includes('..') &&
    name.split('/').every(p => p && !p.startsWith('.') && !p.endsWith('.') && !p.endsWith('.lock'));
}

function git(cwd, args, {input, env} = {}) {
  return spawnSync('git', ['--no-optional-locks', '--no-replace-objects', '--literal-pathspecs',
    '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.untrackedCache=false',
    '-c', 'submodule.recurse=false', '-c', 'merge.renormalize=false', ...args], {
    cwd, input, timeout: 2000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024,
    env: {PATH: process.env.PATH, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_ATTR_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', ...env}
  });
}

function read(cwd, args, options) {
  const r = git(cwd, args, options);
  if (r.status !== 0 || r.error) throw Error();
  return r.stdout;
}

function checkout(cwd) {
  const root = realpathSync(read(cwd, ['rev-parse', '--show-toplevel']).toString().trimEnd());
  if (path.relative(root, realpathSync(cwd)).split(path.sep)[0] === '..') throw Error();
  const url = git(root, ['config', '--get', 'remote.origin.url']);
  if (url.status === 1) return {root, project: null};
  const match = url.stdout?.toString().trim().match(/^(?:https?:\/\/|ssh:\/\/(?:git@)?|git@)github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i);
  if (url.status !== 0 || !match) throw Error();
  return {root, project: match[1].toLowerCase()};
}

// With an explicit project and no checkout path, the service needs no repo at all.
export function bind(env) {
  const fixed = env.CTC_PREFLIGHT_PROJECT?.toLowerCase(), cwd = env.CTC_PREFLIGHT_REPO;
  const local = cwd || !fixed ? checkout(cwd || process.cwd()) : null;
  const project = fixed || local?.project;
  if (!project || !projectName.test(project) || local?.project && local.project !== project ||
      cwd && realpathSync(cwd) !== local.root) throw Error();
  return {project, root: local?.root, origin: local?.project};
}

export function available(config) {
  if (!config.root) return false;
  try {
    const {root, project} = checkout(config.root);
    return root === config.root && project === config.origin;
  } catch { return false; }
}

function resolve(root, ref) {
  const name = ref === 'HEAD' || oid.test(ref) || ref.startsWith('refs/heads/') ? ref : 'refs/heads/' + ref;
  const sha = read(root, ['rev-parse', '--verify', '--end-of-options', name + '^{commit}']).toString().trim();
  if (!oid.test(sha)) throw Error();
  return sha;
}

export function compare(root, pair, incomplete) {
  const unknown = reason => ({type: 'git', result: 'unknown', reason});
  if (!root) return unknown('repository_unavailable');
  try {
    // status can invoke a clean filter, merge-tree a driver. Decline both.
    const settings = read(root, ['config', '--name-only', '--list', '-z']).toString().split('\0');
    if (settings.some(k => /^(filter\..*\.(clean|process)|merge\..*\.driver|core\.worktree|remote\..*\.promisor|extensions\.partialclone)$/i.test(k)))
      return unknown('unsupported_configuration');
    const objects = read(root, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']).toString().trimEnd();
    if (!path.isAbsolute(objects) || objects.includes(':') || process.platform !== 'linux' ||
        existsSync(path.join(objects, 'info/alternates'))) return unknown('unsupported_object_store');
    const left = resolve(root, pair.left), right = resolve(root, pair.right);
    // Even --quiet can need intermediate objects. Expose the real store only
    // as an alternate. Linux procfs cannot accept loose objects or pack files.
    const r = git(root, ['merge-tree', '--quiet', left, right], {env: {
      GIT_OBJECT_DIRECTORY: '/proc/self/fdinfo', GIT_ALTERNATE_OBJECT_DIRECTORIES: objects
    }});
    if (r.error || r.stderr.length || ![0, 1].includes(r.status)) return unknown('merge_unavailable');
    if (r.status === 1) return {type: 'git', result: 'conflict', left, right};
    if (read(root, ['ls-files', '--format=%(objectmode)']).includes('160000')) return unknown('submodule_checkout');
    const dirty = read(root, ['status', '--porcelain=v1', '--no-renames', '--ignore-submodules=all', '-unormal']);
    if (dirty.length) return unknown('dirty_checkout');
    if (left !== resolve(root, pair.left) || right !== resolve(root, pair.right)) return unknown('refs_changed');
    if (incomplete) return unknown('incomplete_snapshot');
    return {type: 'git', result: 'no_conflict_in_commits', left, right};
  } catch { return unknown('git_unavailable'); }
}

const script = /\.[cm]?[jt]sx?$/;
const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'];

// Consider only tracked, small, regular files at HEAD. Neither a path supplied
// by a caller nor a symlink from a checkout is ever opened as a filesystem path.
export function dependencies(root, files, issue) {
  if (!root) { issue('dependencies_unavailable'); return []; }
  const paths = [...files.keys()].filter(f => script.test(f));
  if (!paths.length) return [];
  if (paths.length > 256) issue('dependencies_limited');
  try {
    const tree = read(root, ['ls-tree', '-lz', 'HEAD', '--', ...paths.slice(0, 256)]);
    const blobs = [];
    let total = 0;
    for (const row of tree.toString().split('\0')) {
      const match = row.match(/^100(?:644|755) blob ([0-9a-f]+)\s+(\d+)\t(.+)$/);
      if (!match || !files.has(match[3])) continue;
      const [, hash, size, file] = match;
      if (+size > 256 * 1024 || total + +size > 1024 * 1024) { issue('dependencies_limited'); continue; }
      blobs.push({hash, file, size: +size}); total += +size;
    }
    if (!blobs.length) return [];
    const input = blobs.map(b => b.hash + '\n').join('');
    const data = read(root, ['cat-file', '--batch'], {input}), edges = [];
    let offset = 0;
    for (const {hash, file, size} of blobs) {
      const end = data.indexOf(10, offset);
      if (data.toString('utf8', offset, end) !== hash + ' blob ' + size) throw Error();
      const source = data.toString('utf8', end + 1, end + 1 + size);
      offset = end + 2 + size;
      const imports = /\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)['"](\.\.?\/[^'"\r\n]{1,400})['"]/g;
      const seen = new Set();
      for (const [, spec] of source.matchAll(imports)) {
        const target = path.posix.join(path.posix.dirname(file), spec);
        const stem = target.replace(/\.jsx?$/, '');
        const dep = [target, ...extensions.map(e => stem + e), ...extensions.map(e => target + '/index' + e)]
          .find(p => files.has(p));
        if (dep && dep !== file && !seen.has(dep)) { edges.push([file, dep]); seen.add(dep); }
      }
    }
    return edges;
  } catch { issue('dependencies_unavailable'); return []; }
}
