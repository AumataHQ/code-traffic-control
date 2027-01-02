// Which missing gates the runners' own computer is holding back on purpose. It's asked over ssh, with one command that only reads, and only while one of its gates is missing.
// Not knowing is never the same as held or healthy: without a fresh answer the gates go by their usual rules.
import {execFile} from 'node:child_process';
export const FRESH = 120e3, AHEAD = 30e3;

// PR_CAPACITY slots=8 held=04,07 at=1798742219, or held=none, or PR_CAPACITY unavailable
export function read(text) {
  const l = String(text).split(/\r?\n/).filter(x => /^PR_CAPACITY\b/.test(x)), m = l.length === 1 && /^PR_CAPACITY slots=(\d{1,3}) held=(none|\d{1,3}(?:,\d{1,3})*) at=(\d{10})\s*$/.exec(l[0]); if (!m) return null;
  const held = m[2] === 'none' ? [] : m[2].split(','); return held.every(x => +x < +m[1]) ? {held, at: m[3] * 1000} : null;
}
export const fresh = (r, now) => !!r && now - r.at <= FRESH && r.at - now <= AHEAD;

// `set` is {host, ask, runner}: the name ssh knows the computer by, the command, and how the names of its runners start
export function holder(set, {missing, wake = () => {}, log = () => {}, every = 20e3}) {
  if (![set.host, set.ask].every(x => /^[a-z0-9][\w.@-]*$/i.test(x || '')) || !set.runner) throw Error('The "hold" setting needs a host, a command to ask it, and how its runners’ names start.');
  let last = null, busy = false, said = false;
  const ask = () => { if (busy || !missing(set.runner)) return; busy = true; execFile('ssh', ['-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oConnectTimeout=8', set.host, set.ask], {timeout: 15e3, maxBuffer: 1e6}, (e, out) => { busy = false; last = e ? null : read(out); if (e && !said) log('no answer about held gates'); said = !!e; wake(); }); };
  return {start() { ask(); setInterval(ask, every).unref(); }, now: t => new Set(fresh(last, t) ? last.held.map(x => set.runner + x) : [])};
}
