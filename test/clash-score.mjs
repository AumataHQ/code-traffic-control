// How the collision warnings have done so far, from the tower's own record. Reads only.  node test/clash-score.mjs [days]
import {DatabaseSync} from 'node:sqlite'; import os from 'node:os';
const days = +process.argv[2] || 7, db = new DatabaseSync(process.env.MEISTERMOTO_DB || os.homedir() + '/.local/share/meistermoto/tower.db', {readOnly: true});
const l = db.prepare('select * from clash where began>? order by began').all(Date.now() - days * 864e5), n = f => l.filter(f).length, min = c => Math.round(((c.ended || Date.now()) - c.began) / 6e4);
console.log(`${l.length} warnings in ${days} days: ${n(c => c.useful === 1)} worth telling, ${n(c => c.useful === 0)} false alarms, ${n(c => c.useful === null)} not marked`);
console.log(`${n(c => c.kind === 'both')} with both in the air, ${n(c => c.kind === 'under')} from an old version. Ended: ${n(c => c.how === 'landed')} landed, ${n(c => c.how === 'cleared')} cleared, ${n(c => c.how === 'stopped')} stopped, ${n(c => !c.ended)} still open`);
for (const c of l) console.log(new Date(c.began).toISOString().slice(0, 16).replace('T', ' '), String(min(c)).padStart(4) + ' min', (c.how || 'open').padEnd(8), ({1: 'worth telling', 0: 'false alarm'}[c.useful] || '').padEnd(13), c.place.split('/').pop(), '|', JSON.parse(c.names).join(' / '), '|', JSON.parse(c.files).slice(0, 4).join(', '));
