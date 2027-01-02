// One quota check for the tower, regardless of how many pages are open.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {mappedSources} from './fuel-local.js';

const run = promisify(execFile);
const auth = async (...args) => (await run('t3', ['auth', 'session', ...args], {timeout: 5000, maxBuffer: 16384})).stdout;

// Same read-only, limits-only refresh as the T3 Usage page. Never put a
// bearer in the URL, arguments, logs, or a file. Only connect to loopback.
export async function refreshProviders() {
  const home = process.env.T3CODE_HOME || join(homedir(), '.t3');
  const {port} = JSON.parse(readFileSync(join(home, 'userdata/server-runtime.json'), 'utf8'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error();
  const {sessionId, token} = JSON.parse(await auth('issue', '--json', '--scope', 'orchestration:read', '--ttl', '30s', '--label', 'CTC usage'));
  if (!token || !sessionId) throw Error();
  try {
    return await new Promise((resolve, reject) => {
      const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws?orchestrationProtocol=2', {headers: {Authorization: 'Bearer ' + token}});
      const request = (id, tag, payload) => ws.send(JSON.stringify({_tag: 'Request', id, tag, payload, headers: []}));
      const stop = providers => {
        clearTimeout(timer);
        ws.onerror = ws.onclose = ws.onmessage = null;
        ws.close();
        if (providers) resolve(providers); else reject(Error());
      };
      const timer = setTimeout(() => stop(), 20000);
      ws.onopen = () => request('1', 'server.refreshProviders', {limitsOnly: true, fresh: true, omitProviders: true});
      ws.onmessage = ({data}) => {
        try {
          if (typeof data !== 'string' || data.length > 4 * 1024 * 1024) return stop();
          const m = JSON.parse(data);
          if (m.requestId !== '1' && m.requestId !== '2') return;
          if (m.exit?._tag !== 'Success') return stop();
          // The CLI can collapse distinct SDK windows into one subscription.
          // Read the refreshed local instances before that aggregation.
          if (m.requestId === '1') return request('2', 'server.getConfig', {providerCatalogsOnDemand: true});
          const providers = [];
          for (const {driver, instanceId, enabled, usageLimits: limits} of m.exit.value.providers) {
            if (!enabled || !['muse', 'cursor'].includes(driver) || typeof instanceId !== 'string' ||
                !limits || limits.unavailable || !Array.isArray(limits.windows)) continue;
            const windows = limits.windows.map(({id, usedPercent, resetsAt, windowDurationMins}) =>
              ({id, usedPercent, resetsAt, windowDurationMins}));
            providers.push({driver, instanceId, limits: {checkedAt: limits.checkedAt, windows}});
          }
          stop(providers);
        } catch { stop(); }
      };
      ws.onerror = ws.onclose = () => stop();
    });
  } finally {
    // A failed revoke is bounded by the short TTL.
    await auth('revoke', sessionId).catch(() => {});
  }
}

const REQUIRED_POOLS = {muse: ['session', 'weekly']};

export function freshTank(tank, since) {
  if (!tank || !Array.isArray(tank.limits) || !tank.limits.length) return false;
  if (!(tank.read >= since) || !tank.limits.every(l => l.read >= since)) return false;
  const required = REQUIRED_POOLS[tank.app];
  return !required || required.every(id => tank.limits.some(l => l.id === id && l.read >= since));
}

// The read-only bridge alone never authorizes writing to an arbitrary
// directory. Only the collector's own store can receive fresh observations.
export async function collectLocal(dir, local, since) {
  const sources = mappedSources(dir);
  if (!sources?.size) return null;
  const labels = [...sources.values()].map(s => s.label);
  const store = process.env.MEISTERMOTO_USAGE_DIR || join(homedir(), '.local/share/meistermoto-usage');
  if (resolve(dir) !== resolve(store)) return labels;
  try {
    const providers = await refreshProviders().catch(() => []); // Muse can still answer independently.
    const args = ['-I', join(import.meta.dirname, 'usage-limits.py'), '--fresh', String(since)];
    const muse = [...sources].find(([, s]) => s.app === 'muse')?.[0];
    const task = run('python3', args, {timeout: 65000, maxBuffer: 1024});
    task.child.stdin.on('error', () => {});
    task.child.stdin.end(JSON.stringify({providers, muse}));
    await task;
  } catch { return labels; }
  const tanks = local(true);
  return labels.filter(label => !tanks.some(t => t.name === label && freshTank(t, since)));
}

export function startRefresh({collect, reporters, changed}) {
  let running, state = {busy: false};
  const check = () => {
    if (running) return running;
    const since = Date.now();
    state = {busy: true, since};
    running = Promise.allSettled([collect(since), reporters(since)]).then(([local, machines]) => {
      state = local.status === 'rejected' || machines.status === 'rejected'
        ? {busy: false, since, failed: true}
        : {busy: false, since, missing: local.value, reported: machines.value};
    }).finally(() => {
      running = null;
      changed();
    });
    changed();
    return running;
  };
  const timer = setInterval(check, 10 * 60_000);
  timer.unref();
  return {check, status: () => state, stop: () => clearInterval(timer)};
}
