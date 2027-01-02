// What the browser tests share: a private copy of the tower, made-up machines, and a browser.
const {spawn, execFileSync} = require('child_process'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const {chromium} = require(process.env.PLAYWRIGHT || 'playwright'), exe = process.env.CHROMIUM; // both can point at a copy you already have
const ok = (n, v, x = '') => { console.log(v ? 'pass' : 'FAIL', n, x); if (!v) process.exitCode = 1; }, wait = m => new Promise(r => setTimeout(r, m));
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-')), ROOT = path.join(__dirname, '..'), ago = m => new Date(Date.now() - m * 6e4).toISOString();
fs.writeFileSync(D + '/config.json', JSON.stringify({address: '127.0.0.1', port: 0, names: ['tower.test'], self: 'server', org: 'x', machines: {studio: {name: 'Studio', ips: ['127.0.0.2']}, laptop: {name: 'Laptop', ips: ['127.0.0.3']}, server: {name: 'Server', ips: ['127.0.0.4']}}, viewers: {phone: ['127.0.0.9']}}));
const ask = (port, from, method, url, body, host) => new Promise((r, j) => { const q = http.request({port, host: '127.0.0.1', localAddress: from, method, path: url, headers: host ? {host} : {}}, s => { let b = ''; s.on('data', d => b += d); s.on('end', () => r([s.statusCode, b])); }); q.on('error', j); q.end(body && (typeof body === 'string' ? body : JSON.stringify(body))); });
const start = (port, data, extra = {}) => {
  const env = {...process.env, MEISTERMOTO_CONFIG: D + '/config.json', MEISTERMOTO_DATA: D + '/' + data, MEISTERMOTO_PORT: port, MEISTERMOTO_LOCAL: '1', MEISTERMOTO_NO_GITHUB: '1'};
  // Never inherit live fuel or usage locations; pass only the test fixture's own paths, if any.
  for (const key of ['MEISTERMOTO_FUEL_DIR', 'MEISTERMOTO_USAGE_DIR']) {
    delete env[key];
    if (typeof extra[key] === 'string') env[key] = extra[key];
  }
  const p = spawn('node', ['--disable-warning=ExperimentalWarning', 'server.js'], {cwd: ROOT, env});
  process.on('exit', () => p.kill()); p.log = ''; p.stderr.on('data', d => p.log += d);
  return new Promise((resolve, reject) => {
    let ready = false;
    p.once('error', reject);
    p.once('close', code => {
      if (!ready) reject(new Error(`Tower on port ${port} exited before startup (${code}) ${p.log.slice(0, 200)}`));
      else if (code) ok('the tower stayed up', false, p.log.slice(0, 200));
    });
    p.stdout.once('data', () => { ready = true; resolve(p); });
  });
};
const stop = p => new Promise(r => { p.on('exit', r); p.kill(); });
const J = (i, o = {}) => ({id: 't' + i, title: 'Job number ' + i, project: 'P', repo: 'acme/' + ['shop', 'site', 'api', 'blog', 'docs', 'app'][i % 6], app: 'codex', url: 'https://app.t3.codes/threads/x/' + i, ask: null, prs: [], runs: [{n: 1, status: 'running', asked: ago(5 + i % 40), started: ago(5 + i % 40), done: null, model: 'gemini-4-neon'}], ...o});
const done = (i, m, status = 'completed') => J(i, {runs: [{n: 1, status, asked: ago(m + 9), started: ago(m + 9), done: ago(m), model: 'gemini-4-neon'}]}), rep = jobs => ({v: 1, ok: true, jobs});
module.exports = {fs, os, path, chromium, exe, ok, wait, D, ago, ask, start, stop, J, done, rep};
