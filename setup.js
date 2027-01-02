#!/usr/bin/env node
// Sets up the tower on this computer: writes its settings, then starts the tower and this computer's own reporter as your services.
// It won't touch settings that are already there. Run it with nothing after it to see your devices and what to type.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import {execFileSync} from 'node:child_process'; import {parseArgs} from 'node:util';

const HOME = os.homedir(), DIR = import.meta.dirname, CONFIG = process.env.MEISTERMOTO_CONFIG || HOME + '/.config/meistermoto/config.json';
const quit = m => { console.error(m); process.exit(1); };
const run = (c, ...a) => { try { return execFileSync(c, a, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20e3}).trim(); } catch { return null; } };
const which = c => (process.env.PATH || '').split(':').map(d => path.join(d, c)).find(f => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } });

let o; try {
  o = parseArgs({options: {view: {type: 'string', multiple: true}, machine: {type: 'string', multiple: true}, org: {type: 'string'}, port: {type: 'string', default: '4320'}, local: {type: 'boolean'}, help: {type: 'boolean', short: 'h'}}}).values;
} catch (e) { quit(e.message); }
const names = l => (l || []).flatMap(x => x.split(',')).map(x => x.trim().toLowerCase()).filter(Boolean), view = names(o.view), machine = names(o.machine), port = +o.port;
if (!Number.isInteger(port) || port < 1024 || port > 65535) quit('The port has to be a number from 1024 to 65535.');

// ---- what it needs
if (process.platform !== 'linux') quit('The tower only runs on Linux for now.');
const [major, minor] = process.versions.node.split('.').map(Number); if (major < 22 || major === 22 && minor < 13) quit(`This needs Node 22.13 or newer. This is ${process.versions.node}.`);
const python = which('python3'), gh = which('gh'); if (!python) quit('This needs python3.');

// ---- your devices, as Tailscale knows them
let me = {id: os.hostname().split('.')[0].toLowerCase(), names: [], ips: []}, others = [];
if (!o.local) {
  let t; try { t = JSON.parse(run('tailscale', 'status', '--json')); } catch {}
  if (t?.BackendState !== 'Running') quit('Tailscale isn’t running here. The tower uses it to know who is allowed in.\nStart it and run this again, or add --local to use the tower on this computer only.');
  const read = d => { const full = (d.DNSName || '').replace(/\.$/, '').toLowerCase(), id = full.split('.')[0] || String(d.HostName).toLowerCase(); return {id, os: d.OS || '', names: [...new Set([id, full].filter(Boolean))], ips: d.TailscaleIPs || []}; };
  me = read(t.Self); others = Object.values(t.Peer || {}).map(read).filter(d => d.ips.length).sort((a, b) => a.id.localeCompare(b.id));
}
if (o.help || !o.local && !view.length) {
  console.log(`Say which devices may open the tower, and which other computers run agents:

  node setup.js --view my-phone,my-laptop --machine my-server

--view      phones and computers that may look, and answer agents
--machine   other computers with agents on them. This one is always included
--org       the GitHub account or organization to watch. Left out, it's the one gh is signed in to
--port      ${port}
--local     no Tailscale: the tower opens on this computer only, and can't be answered from
${o.local ? '' : `\nThis computer: ${me.id}\nYour other devices:\n${others.map(d => `  ${d.id.padEnd(28)} ${d.os}`).join('\n') || '  none'}`}`);
  process.exit(o.help ? 0 : 1);
}
if (o.local && (view.length || machine.length)) quit('--local is for this computer only, so it can’t be used with --view or --machine.');
if (fs.existsSync(CONFIG)) quit(`There are settings already, so nothing was changed: ${CONFIG}\nTo add a device, edit that file and restart the tower. To start over, move it away first.`);
const find = n => { const l = others.filter(d => d.names.includes(n)); if (l.length !== 1) quit(`${l.length ? 'More than one device is' : 'No device is'} called “${n}”. Run this with nothing after it to see their names.`); return l[0]; };
const viewers = view.filter(n => !me.names.includes(n)).map(find), machines = machine.filter(n => !me.names.includes(n)).map(find);
if (!o.local && !viewers.length) quit('Name at least one other device for --view. This computer can always look, but it can’t answer, because agents run on it.');
if (!gh || run('gh', 'auth', 'status') === null) quit('This reads pull requests with GitHub’s own command, gh. Install it, run  gh auth login  and try again.');
const org = o.org || run('gh', 'api', 'user', '--jq', '.login'); if (!/^[\w.-]+$/.test(org || '')) quit('Say which GitHub account or organization to watch, with --org.');

// ---- the settings
const card = d => ({name: d.id, ips: d.ips}), address = o.local ? '127.0.0.1' : me.ips.find(i => /^\d+(\.\d+){3}$/.test(i)); if (!address) quit('Tailscale hasn’t given this computer an address yet.');
fs.mkdirSync(path.dirname(CONFIG), {recursive: true, mode: 0o700});
fs.writeFileSync(CONFIG, JSON.stringify({address, port, names: me.names, self: me.id, org, machines: Object.fromEntries([me, ...machines].map(d => [d.id, card(d)])), viewers: Object.fromEntries(viewers.map(d => [d.id, d.ips]))}, null, 2) + '\n', {mode: 0o600, flag: 'wx'});
console.log(`Settings written to ${CONFIG}`);

// ---- the two services
const units = HOME + '/.config/systemd/user', q = s => `"${s.replace(/[\\"]/g, '\\$&').replaceAll('%', '%%')}"`, PATHS = [...new Set([path.dirname(process.execPath), path.dirname(gh), '/usr/local/bin', '/usr/bin', '/bin', HOME + '/.local/bin'])].join(':');
const unit = (about, after, body) => `[Unit]\nDescription=${about}\nAfter=${after}\n[Service]\n${body}\nRestart=always\nRestartSec=5\nMemoryMax=600M\nNoNewPrivileges=yes\n[Install]\nWantedBy=default.target\n`;
fs.mkdirSync(units, {recursive: true});
// The tower starts a helper to work out what a plan is worth. If that runs out of memory, only the helper stops
fs.writeFileSync(units + '/meistermoto.service', unit('CTC tower', 'network-online.target', `WorkingDirectory=${DIR.replaceAll('%', '%%')}\nEnvironment=${q('PATH=' + PATHS)}\nExecStart=${q(process.execPath)} --disable-warning=ExperimentalWarning server.js\nOOMPolicy=continue`));
fs.writeFileSync(units + '/meistermoto-reporter.service', unit('CTC reporter', 'meistermoto.service', `Environment=MEISTERMOTO_TOWER=http://127.0.0.1:${port}\nEnvironment=${q('T3CODE_HOME=' + (process.env.T3CODE_HOME || HOME + '/.t3'))}\nExecStart=${q(python)} -I ${q(DIR + '/reporter.py')}\nNice=10`));
process.env.XDG_RUNTIME_DIR ||= `/run/user/${process.getuid()}`;
const started = run('systemctl', '--user', 'daemon-reload') !== null && run('systemctl', '--user', 'enable', '--now', 'meistermoto', 'meistermoto-reporter') !== null;
await new Promise(r => setTimeout(r, 2500));
if (!started || ['meistermoto', 'meistermoto-reporter'].some(s => run('systemctl', '--user', 'is-active', s) !== 'active')) quit('The services were written but aren’t running. See:  journalctl --user -u meistermoto -u meistermoto-reporter -n 30');
if (run('loginctl', 'show-user', os.userInfo().username, '-p', 'Linger', '--value') !== 'yes') console.log('Note: the tower stops when you log out. To keep it running:  loginctl enable-linger');
const at = `http://${me.names.at(-1)}:${port}`;
console.log(`\nThe tower is up.\n  On this computer:    http://localhost:${port}${o.local ? '' : `\n  On ${viewers.map(d => d.id).join(', ')}:    ${at}`}`);
if (machines.length) console.log(`\nRun this on ${machines.map(d => d.id).join(' and ')}, as the person who runs the agents there:\n  curl -fsS ${at}/install | sh`);
