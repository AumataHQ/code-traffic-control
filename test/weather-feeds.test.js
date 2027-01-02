import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate, setTimeout} from 'node:timers/promises';
import {statusFeeds, weather} from '../weather.js';

const now = Date.parse('2026-12-31T17:30:00Z'), MIN = 6e4;
const item = {id: 'KEpt-7', name: 'Delayed checks', created_at: '2026-12-31T17:00:00Z', updated_at: '2026-12-31T17:25:00Z', status: 'identified', shortlink: 'https://other.test', incident_updates: [{body: 'private'}]};
const reply = (...incidents) => Response.json({incidents});
const openai = {
  page: {name: 'OpenAI', updated_at: '2026-12-31T15:25:00.123Z', url: 'https://other.test'},
  status: {indicator: 'none', description: 'All Systems Operational'},
  components: [{id: 'sample', name: 'API', status: 'operational'}]
};
const poll = async (read, minutes = 0) => { const t = now + minutes * MIN; read(t); await setImmediate(); return read(t); };

test('OpenAI summaries without incident lists report health, degradation, an outage and recovery', async () => {
  let data = openai;
  const read = statusFeeds(['openai'], {get: () => Response.json(data)});
  const healthy = await poll(read);
  assert.deepEqual(healthy, {providers: [{name: 'OpenAI', ok: true, at: now}], incidents: []});
  data = {...openai, status: {indicator: 'minor', description: 'Degraded performance'}};
  const degraded = await poll(read, 5), [x] = degraded.incidents;
  assert.equal(degraded.providers[0].at, now + 5 * MIN);
  assert.equal(x.kind, 'provider'); assert.equal(x.provider, 'OpenAI'); assert.equal(x.active, true);
  assert.equal(x.title, 'Degraded performance'); assert.equal(x.u, 'https://status.openai.com/');
  assert.equal(x.since, null); assert.equal(x.updated, Date.parse(openai.page.updated_at)); assert.equal(x.summary, true);
  assert.deepEqual(x.flights, []); assert.deepEqual(x.runs, []);
  data = {...openai, status: {indicator: 'major', description: 'Partial outage ' + 'x'.repeat(500)},
    components: Array.from({length: 100}, (_, i) => ({id: String(i), name: 'Service ' + i, status: 'partial_outage'}))};
  const outage = await poll(read, 10);
  assert.equal(outage.incidents.length, 1); assert.equal(outage.incidents[0].id, x.id);
  assert.ok(outage.incidents[0].title.length <= 180); assert.doesNotMatch(JSON.stringify(outage), /other.test|Service 99/);
  data = openai;
  assert.deepEqual((await poll(read, 15)).incidents, []);
});

test('an affected component counts even when the overall indicator is clear. Maintenance alone stays quiet', async () => {
  let status;
  const read = statusFeeds(['openai'], {get: () => Response.json({...openai, components: [{...openai.components[0], status}]})});
  for (const [i, value] of ['degraded_performance', 'partial_outage', 'major_outage', 'under_maintenance'].entries()) {
    status = value;
    const x = await poll(read, 5 * i);
    assert.equal(x.providers[0].ok, true);
    if (value === 'under_maintenance') assert.deepEqual(x.incidents, []);
    else { assert.equal(x.incidents.length, 1); assert.match(x.incidents[0].title, /degraded|outage/i); }
  }
});

test('incomplete or unfamiliar summaries cannot signal a recovery or invent an outage', async () => {
  let data = {...openai, status: {indicator: 'critical', description: 'Major outage'}};
  const read = statusFeeds(['openai'], {get: () => Response.json(data)});
  const [x] = (await poll(read)).incidents;
  const bad = [{page: null}, {page: {updated_at: 'bad'}}, {status: null}, {status: {indicator: 'none'}},
    {status: {indicator: 'unknown', description: 'Test'}}, {components: {}}, {components: [null]}, {components: [{status: 'operational'}]}, {incidents: {}}];
  for (const [i, change] of bad.entries()) {
    data = {...openai, ...change};
    const r = await poll(read, (i + 1) * 5);
    assert.equal(r.providers[0].ok, false);
    assert.deepEqual(r.incidents, i < 2 ? [{...x, active: false, stale: true}] : []);
  }
});

test('no provider traffic by default, from URLs, or from malformed settings', () => {
  let calls = 0;
  for (const x of [undefined, null, true, 'github', {github: true}, ['https://other.test', '__proto__', 'OpenAI', ['github']]]) {
    const read = statusFeeds(x, {get: () => calls++});
    assert.deepEqual(read(now), {providers: [], incidents: []});
  }
  assert.equal(calls, 0);
});

test('only fixed, anonymous GETs, once per configured provider, independent of local evidence', async () => {
  const seen = [], get = async (url, options) => {
    seen.push({url, options});
    return reply(item, item, {...item, id: 'resolved', resolved_at: item.updated_at}, {...item, id: 'finished', status: 'resolved'}, {...item, id: 'bad/id'}, {...item, id: 'maintenance', status: 'scheduled'});
  };
  const read = statusFeeds(['github', 'claude', 'openai', 'openai', 'example.com'], {get});
  assert.ok(read(now).providers.every(p => p.ok === null));
  read(now + 1); await setImmediate();
  const data = read(now + 4 * MIN);
  assert.deepEqual(seen.map(s => s.url), ['https://www.githubstatus.com/api/v2/summary.json', 'https://status.claude.com/api/v2/summary.json', 'https://status.openai.com/api/v2/summary.json']);
  for (const {options} of seen) {
    const {signal, ...rest} = options; assert.ok(signal instanceof AbortSignal);
    assert.deepEqual(rest, {method: 'GET', credentials: 'omit', redirect: 'error'});
  }
  assert.ok(data.providers.every(p => p.ok && p.at === now)); assert.equal(data.incidents.length, 3);
  assert.equal(data.incidents[0].u, 'https://www.githubstatus.com/incidents/KEpt-7');
  assert.deepEqual(data.incidents.map(x => x.provider), ['GitHub', 'Claude', 'OpenAI']);
  assert.equal(new Set(data.incidents.map(x => x.id)).size, 3);
  assert.doesNotMatch(JSON.stringify(data), /other.test|private/);
  const conditions = weather({now, jobs: [], yard: {line: [], crews: []}, ...data});
  assert.ok(conditions.every(x => x.active && x.kind === 'provider' && !x.flights.length));
});

test('one response in flight, bounded samples, no response URL or markup used as a link', async () => {
  let calls = 0, resolve, woke = 0;
  const read = statusFeeds(['openai'], {get: () => { calls++; return new Promise(r => resolve = r); }, wake: () => woke++});
  read(now); read(now + 6 * MIN); assert.equal(calls, 1);
  resolve(reply(...Array.from({length: 50}, (_, i) => ({...item, id: String(i), name: '<b>'.repeat(200), status: 'monitoring'}))));
  await setImmediate(); assert.equal(woke, 1);
  const x = read(now + MIN); assert.equal(x.incidents.length, 2);
  assert.ok(x.incidents.every(i => i.moreReports));
  assert.ok(x.incidents.every(i => i.title.length <= 180 && i.status === 'monitoring' && /^https:\/\/status\.openai\.com\/incidents\/\d+$/.test(i.u)));
});

test('missed polls mark the last report stale, then expire it. A good empty response clears it immediately', async () => {
  let calls = 0, down = false, next = [item];
  const read = statusFeeds(['github'], {get: () => { calls++; if (down) throw Error('network detail'); return reply(...next); }});
  const at = async m => { read(now + m * MIN); await setImmediate(); return read(now + m * MIN); };
  const first = await at(0); down = true;
  const stale = await at(5);
  assert.equal(stale.providers[0].ok, false); assert.equal(stale.providers[0].at, now);
  assert.deepEqual(stale.incidents, [{...first.incidents[0], stale: true, active: false}]); assert.equal(calls, 2);
  assert.doesNotMatch(JSON.stringify(stale), /network detail/);
  assert.equal((await at(9)).incidents.length, 1); assert.equal(calls, 2);
  assert.equal((await at(15)).incidents.length, 0); down = false;
  assert.deepEqual((await at(20)).incidents, first.incidents);
  next = [];
  const clear = await at(25); assert.equal(clear.providers[0].ok, true); assert.deepEqual(clear.incidents, []);
});

test('HTTP errors, broken or oversized responses and timeouts never become outages or block other sources', async () => {
  for (const bad of [() => new Response('oops', {status: 503}), () => new Response('{'), () => Response.json({}), () => reply({...item, name: 'x'.repeat(300000)}),
    signal => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))]) {
    const read = statusFeeds(['github', 'claude'], {get: (url, {signal}) => url.includes('githubstatus') ? bad(signal) : reply(item), timeout: 5});
    read(now); await setTimeout(20);
    const x = read(now + MIN); assert.deepEqual(x.providers.map(p => p.ok), [false, true]);
    assert.deepEqual(x.incidents.map(i => i.provider), ['Claude']);
  }
});
