// One local stdio server per project. No tower routes or agent controls.
import {once} from 'node:events';
import {bind, available, compare, dependencies, validRef} from './preflight-git.js';
import {snapshot} from './preflight-snapshot.js';

const MAX_FRAME = 65536, MAX_FILES = 10000, MAX_MATCHES = 100;
const idPattern = /^[a-zA-Z0-9][\w.-]{0,47}$/;
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const fields = (x, keys) => object(x) && Object.keys(x).every(k => keys.includes(k));
const validPath = s => typeof s === 'string' && s.length <= 400 && s.isWellFormed() && s.trim() &&
  !/[\\:\x00-\x1f\x7f*?]/.test(s) && s.split('/').every(p => p && p !== '.' && p !== '..' && p.toLowerCase() !== '.git');

function valid(args) {
  if (!fields(args, ['plans', 'compare']) || !Array.isArray(args.plans) || !args.plans.length || args.plans.length > 8) return false;
  const ids = new Set();
  for (const p of args.plans) {
    if (!fields(p, ['id', 'paths']) || typeof p.id !== 'string' || !idPattern.test(p.id) || ids.has(p.id) ||
        !Array.isArray(p.paths) || !p.paths.length || p.paths.length > 40 || !p.paths.every(validPath)) return false;
    ids.add(p.id);
  }
  return !('compare' in args) || fields(args.compare, ['left', 'right']) && validRef(args.compare.left) && validRef(args.compare.right);
}

const ref = {type: 'string', maxLength: 171, description: 'HEAD, a local branch, or a full commit ID'};
const tool = {
  name: 'ctc_preflight',
  description: 'Check proposed project files against other plans, reported edits and cached open PRs. Optional local commit comparison. Empty matches do not imply safety.',
  annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  inputSchema: {type: 'object', additionalProperties: false, required: ['plans'], properties: {
    plans: {type: 'array', minItems: 1, maxItems: 8, items: {
      type: 'object', additionalProperties: false, required: ['id', 'paths'], properties: {
        id: {type: 'string', pattern: idPattern.source, description: 'Unique plan identifier'},
        paths: {type: 'array', minItems: 1, maxItems: 40, items: {type: 'string', minLength: 1, maxLength: 400,
          description: 'Literal project-relative file with forward slashes, no dot segments or wildcards'}}
      }
    }},
    compare: {type: 'object', additionalProperties: false, required: ['left', 'right'], properties: {left: ref, right: ref}}
  }}
};

function preflight(config, args) {
  const warnings = new Set(), issue = s => warnings.add(s);
  const files = new Map(), matches = [];
  function add(path, key, source) {
    if (!validPath(path)) { issue('invalid_path_in_snapshot'); return; }
    if (!files.has(path)) {
      if (files.size >= MAX_FILES) { issue('files_limited'); return; }
      files.set(path, new Map());
    }
    const sources = files.get(path);
    if (sources.size >= 16 && !sources.has(key)) { issue('sources_limited'); return; }
    sources.set(key, source);
  }
  for (const {id, paths} of args.plans)
    for (const file of paths) add(file, 'plan:' + id, {kind: 'plan', id});
  const {asOf, entries} = snapshot(config.db, config.project, issue);
  for (const {key, paths, source} of entries)
    for (const file of paths) add(file, source.kind + ':' + key, source);

  const root = available(config) ? config.root : null;
  const metadata = path => ({path, sources: [...files.get(path).values()]});
  const proposed = p => p.sources.some(s => s.kind === 'plan');
  let budget = 48 * 1024;
  function inspect(file) {
    for (const s of file.sources) {
      if (s.kind === 'open_pr' && s.freshness !== 'recent') issue('old_pull_cache');
      for (const owner of s.kind === 'edit' ? [s] : s.owners || []) {
        if (owner.freshness !== 'recent') issue('reporter_quiet');
        if (!owner.callsign) issue('callsign_missing');
      }
    }
  }
  function record(match) {
    if (match.type === 'same_file') inspect(match);
    else { inspect(match.importer); inspect(match.dependency); }
    if (matches.length >= MAX_MATCHES || budget <= 0) return issue('matches_limited');
    budget -= Buffer.byteLength(JSON.stringify(match)) + 1;
    if (budget < 0) return issue('matches_limited');
    matches.push(match);
  }
  for (const path of files.keys()) {
    const file = metadata(path);
    if (proposed(file) && file.sources.length > 1) record({type: 'same_file', ...file});
  }
  for (const [a, b] of dependencies(root, files, issue)) {
    const importer = metadata(a), dependency = metadata(b);
    if (!proposed(importer) && !proposed(dependency)) continue;
    if (importer.sources.length === 1 && dependency.sources.length === 1 && importer.sources[0].id === dependency.sources[0].id) continue;
    record({type: 'possible_dependency_breakage', evidence: 'relative_import_at_head', importer, dependency});
  }
  // A PR's last change isn't a heartbeat. An idle PR cannot invalidate a
  // check of two local commits, nor can a quiet machine on unrelated work.
  const incomplete = warnings.has('snapshot_unavailable') || warnings.has('no_reports') || warnings.has('reporter_quiet');
  return {project: config.project, asOf, snapshot: warnings.has('snapshot_unavailable') ? 'unavailable' : 'read',
    pullCoverage: 'cache_only', warnings: [...warnings], matches,
    ...(args.compare ? {comparison: compare(root, args.compare, incomplete)} : {})};
}

const versions = ['2025-11-25', '2025-06-18', '2024-11-05'];
const invalid = 'Expected 1–8 uniquely named plans with 1–40 relative file paths each and optional local compare.left and compare.right.';
function session(config) {
  let version;
  return request => {
    const error = (code, message, id = null) => ({jsonrpc: '2.0', id, error: {code, message}});
    if (!object(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string') return error(-32600, 'Invalid request');
    const {method, id, params = {}} = request;
    if (id === undefined) return;
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return error(-32600, 'Invalid request');
    const fail = (code, message) => error(code, message, id);
    const ok = result => ({jsonrpc: '2.0', id, result});
    if (!object(params)) return fail(-32602, 'Invalid params');
    if (method === 'ping') return ok({});
    if (method === 'initialize') {
      if (version || typeof params.protocolVersion !== 'string' || !object(params.capabilities) ||
          typeof params.clientInfo?.name !== 'string' || typeof params.clientInfo?.version !== 'string') return fail(-32602, 'Invalid initialization');
      version = versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0];
      return ok({protocolVersion: version, capabilities: {tools: {}}, serverInfo: {name: 'ctc-preflight', version: '1.0.0'}});
    }
    if (!version) return fail(-32002, 'Initialize first');
    if (method === 'tools/list') return ok({tools: [tool]});
    if (method !== 'tools/call') return fail(-32601, 'Method not found');
    if (params.name !== tool.name) return fail(-32602, 'Unknown tool');
    if (!fields(params, ['name', 'arguments', '_meta']) || !valid(params.arguments)) return fail(-32602, invalid);
    try {
      const data = preflight(config, params.arguments);
      return ok({content: [{type: 'text', text: JSON.stringify(data)}],
        ...(version >= '2025-06-18' ? {structuredContent: data} : {})});
    } catch { return fail(-32603, 'Preflight unavailable'); }
  };
}

// MCP stdio is UTF-8, one JSON-RPC message per line. Keep at most one bounded
// frame, including when a client splits a character or never sends a newline.
async function serve(config) {
  const dispatch = session(config), decoder = new TextDecoder('utf-8', {fatal: true});
  const buffer = Buffer.alloc(MAX_FRAME);
  let used = 0;
  async function line() {
    let message;
    try {
      if (used > MAX_FRAME) throw Error();
      message = dispatch(JSON.parse(decoder.decode(buffer.subarray(0, used))));
    } catch { message = {jsonrpc: '2.0', id: null, error: {code: -32700, message: 'Invalid JSON frame'}}; }
    used = 0;
    if (message && !process.stdout.write(JSON.stringify(message) + '\n')) await once(process.stdout, 'drain');
  }
  for await (const chunk of process.stdin) {
    let start = 0;
    while (start < chunk.length) {
      const lf = chunk.indexOf(10, start), end = lf === -1 ? chunk.length : lf;
      if (used + end - start <= MAX_FRAME) chunk.copy(buffer, used, start, end);
      used += end - start;
      if (lf !== -1) await line();
      start = end + 1;
    }
  }
  if (used) await line();
}

const {CTC_PREFLIGHT_DB: standalone, CTC_PREFLIGHT_LIVE_DB: live} = process.env;
if (standalone !== undefined && live !== undefined) {
  console.error('Set only one of CTC_PREFLIGHT_LIVE_DB and CTC_PREFLIGHT_DB.');
  process.exitCode = 2;
} else try {
  const config = {...bind(process.env), db: {file: live ?? standalone, live: live !== undefined}};
  const [mode, json, ...rest] = process.argv.slice(2);
  if (mode === undefined || mode === '--stdio' && json === undefined) await serve(config);
  else if (mode === '--check' && json && !rest.length && Buffer.byteLength(json) <= MAX_FRAME) {
    const args = JSON.parse(json);
    if (!valid(args)) throw Error();
    console.log(JSON.stringify(preflight(config, args), null, 2));
  } else throw Error();
} catch {
  console.error('Check CTC_PREFLIGHT_PROJECT, CTC_PREFLIGHT_REPO and arguments. Use --stdio or --check JSON. ' + invalid);
  process.exitCode = 2;
}
