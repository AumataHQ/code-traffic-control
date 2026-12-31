// How much is left of each subscription, and whether it will last until it refills. No clocks, files or network in here.
// A tank is one account. It can have several limits, such as one for five hours and one for the week, and the lowest one counts.
// The pace is measured over the last 1/14 of a limit's window: 12 hours for a week, about 20 minutes for five hours.
const MIN = 60e3, HOUR = 60 * MIN, LOW = 25, CRITICAL = 10;
export const NAME = {claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity'};
const RANK = ['empty', 'critical', 'low', 'short', 'ok'];
const refilled = (a, b) => b.left > a.left + 3 || !!(a.resets && b.resets && Math.abs(b.resets - a.resets) > 10 * MIN);

// machines on the same account share a tank. The newest reading of each limit counts.
export function pool(tanks) {
  const all = new Map();
  for (const t of tanks) {
    const o = all.get(t.id) || {id: t.id, app: t.app, names: [], read: 0, credits: null, limits: new Map()}; all.set(t.id, o); o.names.push(t.name || '');
    if (t.read > o.read) { o.read = t.read; o.credits = t.credits ?? null; }
    for (const l of t.limits) if (!(o.limits.get(l.id)?.read >= l.read)) o.limits.set(l.id, l);
  }
  // the account in an app's usual place goes by the app's name
  return [...all.values()].map(({names, ...t}) => ({...t, name: names.sort((a, b) => a.length - b.length)[0] || NAME[t.app] || t.app, limits: [...t.limits.values()]}));
}

// past: readings of one limit, oldest first, each {at, left, resets}. When it runs dry at this pace, or null when there's too little to go on.
export function dry(past, mins, now) {
  let from = 0; past.forEach((p, i) => { if (i && refilled(past[i - 1], p)) from = i; });
  const a = past.slice(from), last = a.at(-1), back = mins * MIN / 14; if (!last) return null;
  const base = a.findLast(p => p.at <= now - back) || a[0], took = now - Math.max(base.at, now - back), used = base.left - last.left;
  return took < back / 4 || used < 2 ? null : now + last.left / (used / took);
}

export function gauge(t, past, now) {
  const limits = t.limits.map(l => {
    const live = l.resets ? l.resets > now : now - l.read < l.mins * MIN, end = live && l.left >= 1 ? dry(past(t.id, l.id), l.mins, now) : null, soon = !!(end && l.resets && end < l.resets);
    const level = !live ? null : l.left < 1 ? 'empty' : l.left <= CRITICAL ? 'critical' : l.left <= LOW ? 'low' : soon && (l.left <= 50 || l.mins >= 1440 && end - now < 24 * HOUR) ? 'short' : 'ok';
    return {id: l.id, name: l.name, part: l.part, mins: l.mins, left: Math.round(l.left), resets: l.resets, read: l.read, level, dry: soon ? Math.round(end / (5 * MIN)) * 5 * MIN : null, paced: !!end};
  }).sort((a, b) => a.part - b.part || String(a.name || '').localeCompare(String(b.name || '')) || b.mins - a.mins);
  if (limits.some(l => l.level)) for (let i = limits.length; i--;) if (!limits[i].level) limits.splice(i, 1); // an old reading beside a new one says nothing
  // a limit on one model alone doesn't empty the tank
  const main = limits.filter(l => l.level && !l.part).sort((a, b) => RANK.indexOf(a.level) - RANK.indexOf(b.level) || a.left - b.left), low = main[0];
  return {id: t.id, app: t.app, name: t.name, read: t.read, credits: t.credits, level: low?.level || null, left: main.length ? Math.min(...main.map(l => l.left)) : null, by: low?.id || null, limits};
}
export const order = l => l.sort((a, b) => (a.level ? RANK.indexOf(a.level) : 9) - (b.level ? RANK.indexOf(b.level) : 9) || a.left - b.left || a.name.localeCompare(b.name));
