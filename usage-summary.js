#!/usr/bin/env node
// Prints what each plan is worth as JSON. Runs here, reads only, and says nothing that could tell whose accounts, machines or projects these are.
import fs from 'node:fs'; import os from 'node:os'; import {parseArgs} from 'node:util';
import {measure, complete, verdict, adjusted, cents, inCents, part, DAYS} from './usage-meter.js';
import {RATES, CHARGES, OFFERS, PLANS} from './usage-rates.js';

const quit = m => { console.error(m); process.exit(1); };
let days; try { days = +parseArgs({options: {days: {type: 'string', default: String(DAYS)}}}).values.days; } catch (e) { quit(e.message); }
if (!Number.isInteger(days) || days < 1 || days > 3660) quit('--days has to be a whole number from 1 to 3660.');

const env = process.env, CONFIG = env.MEISTERMOTO_CONFIG || os.homedir() + '/.config/meistermoto/config.json', DATA = env.MEISTERMOTO_DATA || os.homedir() + '/.local/share/meistermoto';
// An error can hold a path or a piece of the settings, so only its kind is shown
const read = (f, m) => { try { return f(); } catch (e) { quit(`${m} (${e.code || e.name})`); } };
const cfg = read(() => JSON.parse(fs.readFileSync(CONFIG, 'utf8')), 'Can’t read the tower’s settings.');
const result = read(() => measure({dir: DATA, machines: [...new Set([...Object.keys(cfg.machines || {}), ...Object.keys(cfg.meters || {})])], days}), 'Can’t read the usage record.');

// Model and limit names come from logs, where anyone can make one up. Only those in our own price list are shown.
const MODELS = new Set(RATES.map(r => r.model)), model = m => MODELS.has(m) ? m : 'other', speed = s => ['standard', 'fast', 'ultrafast'].includes(s) ? s : 'other';
const limit = l => (l.scoped ? [...MODELS].some(m => m.split('-').includes(String(l.name).toLowerCase())) ? l.name + ' only, ' : 'one model only, ' : '') + (l.mins === 10080 ? 'week' : l.mins % 60 ? l.mins + ' minutes' : l.mins / 60 + ' hours');
const day = at => new Date(at).toLocaleDateString('en-CA'), iso = at => at == null ? null : new Date(at).toISOString(), usd = n => n == null ? null : cents(n), one = n => +n.toFixed(1), share = n => +n.toFixed(2);
const range = f => f && inCents(f), figure = f => f && {full: range(f), month: range(f.month)};
const offer = (id, now) => { const o = OFFERS.find(o => o.id === id); return {name: o.name, counts: o.counts, from: o.from, to: o.to, on: Date.parse(o.from) <= now && !(Date.parse(o.to) <= now), version: o.id}; };

const NAME = {claude: 'Claude', codex: 'Codex'}, count = {}, seen = {};
const map = x => x != null && typeof x === 'object' && !Array.isArray(x) && [Object.prototype, null].includes(Object.getPrototypeOf(x));
const own = (x, k) => map(x) && Object.hasOwn(x, k) ? x[k] : undefined;
// Private monthly prices fill only a missing price from our own list, for the exact tank and version. Bad entries count as absent.
const privatePrice = (tank, r) => {
  if (r.plan.usd != null) return r.plan.usd;
  const plan = PLANS.find(p => p.id === r.plan.version), usd = own(own(own(cfg, 'planPrices'), tank), r.plan.version), cents = typeof usd === 'number' && Math.round(usd * 100);
  return map(plan) && plan.app === r.app && typeof usd === 'number' && Number.isFinite(usd) && usd > 0 && Number.isSafeInteger(cents) && cents / 100 === usd ? usd : r.plan.usd;
};
// Storage-only release: only providers with real attribution, account labels and priced pools are summarized.
// Future providers opt in here after their parser/pricing work lands.
const SUPPORTED = new Set(['claude', 'codex']);
const accounts = result.accounts.filter(a => SUPPORTED.has(a.app));
for (const a of accounts) count[a.app] = (count[a.app] || 0) + 1;
const row = (account, l, r, current) => { const all = {...r, missing: l.missing, behind: l.behind}, {state, reason, least} = verdict(all), worth = f => state === 'ready' ? figure(f) : null; return {
  account, current, plan: r.plan.name, planUsdMonth: current ? privatePrice(l.tank, r) : r.plan.usd, planVersion: r.plan.version, limit: limit(l), state, reason, pointsNeeded: one(r.need),
  from: iso(r.from), to: iso(r.to), points: one(r.points), stretches: r.count, fullCycles: r.cycles, old: r.old, measuredThrough: r.old ? day(r.to) : null, atLeast: least,
  value: {basis: 'plan charges', normal: worth(r.normal), measured: worth(r.measured), atApiPrices: {basis: 'API list prices', normal: worth(r.api.normal), measured: worth(r.api.measured)}},
  models: r.models.map(m => ({model: model(m.model), speed: speed(m.speed), normal: worth(m.normal), points: one(m.points), stretches: m.count})),
  mix: r.mix.map(m => ({model: model(m.model), speed: speed(m.speed), share: share(m.share)})),
  offPlan: r.offplan && {requests: Math.round(r.offplan.requests), tokens: Math.round(r.offplan.tokens), usd: usd(r.offplan.usd), prices: {versions: r.offplan.rates, confirmed: r.offplan.confirmed}},
  doubtful: r.doubt && {requests: Math.round(r.doubt.requests), tokens: Math.round(r.doubt.tokens), usd: usd(r.doubt.usd)},
  excluded: r.out.map(o => ({reason: o.why, stretches: o.count, points: one(o.points), machines: o.machines.length, models: [...new Set(o.models.map(model))]})),
  unloggedPoints: one(r.unlogged), machinesNeverCaughtUp: l.missing, machinesBehind: l.behind,
  unassignedShare: part(r.unassigned.share), inferredShare: part(r.unsure.share), complete: complete(all),
  offers: [...new Set([...r.offers.map(o => o.id), ...(current && l.offer ? [l.offer.id] : [])])].map(id => offer(id, result.now)),
  prices: {versions: r.rates, confirmed: r.confirmed}, planCharges: {versions: r.charges.rules, confirmed: r.charges.confirmed, changedFigure: adjusted(r)},
}; };
const plans = accounts.flatMap(a => {
  const n = seen[a.app] = (seen[a.app] || 0) + 1, account = NAME[a.app] + (count[a.app] > 1 ? ' ' + n : '');
  return a.limits.toSorted((x, y) => x.scoped - y.scoped || y.mins - x.mins).flatMap(l => [row(account, l, l, true), ...l.before.map(b => row(account, l, b, false))]);
});
console.log(JSON.stringify({version: 1, made: iso(result.now), through: iso(result.until), days, currency: 'USD', basis: 'API list prices, less what the plan doesn’t charge for',
  pricesChecked: [...RATES, ...CHARGES, ...PLANS, ...OFFERS].map(r => r.checked).sort().at(-1), machines: {listed: result.machines, reported: result.reported}, plans}, null, 2));
