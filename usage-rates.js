// API list prices, plan names and prices, offers and announced resets, all dated. Data only.
// Every entry has from and to (null: no known start or end), where it came from and the day it was checked.
// When a price changes, give the old entry a `to`, and add a new one with its own id and `from`. Use is priced by the day it happened, so older results stay the same.
// The sources give days, not hours, so a price starts at 00:00 UTC that day. `confirmed: false` means no official page says it.
const DOCS = 'https://platform.claude.com/docs/en/', CLAUDE = DOCS + 'about-claude/pricing', OPENAI = 'https://developers.openai.com/api/docs/pricing', CHECKED = '2027-01-01';
const entry = {from: null, to: null, checked: CHECKED, confirmed: true}, KINDS = ['input', 'cached', 'write5', 'write1', 'output'];
const priced = (l, times = 1) => Object.fromEntries(KINDS.map((k, i) => [k, l[i] == null ? null : +(l[i] * times).toFixed(6)]));

// usd: dollars per million tokens: input, cache read, the normal cache write (5 minutes for Claude, 30 for OpenAI), the long one (1 hour, 12 hours) and output.
// long: a prompt over this many tokens, cached ones included, puts the whole request at the second price. The limits are the edges of the tower's `band`.
const rate = (id, app, model, speed, from, source, short, long, times, o) => ({...entry, id, app, model, speed, usd: priced(short, times), long: long ? {over: long.over, usd: priced(long.usd, times)} : null, from, source, ...o});
const claude = (model, from, short, o, long, n = 1) => rate(`${model}@${n}`, 'claude', model, 'standard', from, `${DOCS}models/${model.replace('claude-', '')}/overview`, short, long, 1, o);
// Claude's fast prices for input and output are published. Those for cache are worked out from "multipliers apply on top", so these stay unconfirmed. The plan doesn't pay for them anyway: see OFFPLAN
const quick = (model, from, short) => rate(`${model}:fast@1`, 'claude', model, 'fast', from, CLAUDE, short, null, 1, {confirmed: false});
// OpenAI's Fast is twice Standard throughout. Ultrafast is three times until the end of February 2027, Pacific time, and then six
const MARCH = '2027-03-01T00:00:00-08:00';
const openai = (model, from, short, long, ultra, v = 1, end = null, source = OPENAI) => [
  ['standard', 1, v, from, end], ['fast', 2, v, from, end], ...ultra ? [['ultrafast', 3, 1, from, MARCH], ['ultrafast', 6, 2, MARCH, null]] : [],
].map(([speed, times, n, start, to]) => rate(`${model}${speed === 'standard' ? '' : ':' + speed}@${n}`, 'codex', model, speed, start, source, short, {over: 272000, usd: long}, times, {to}));
const ASTRA = [[8, .4, 10, 20, 40], [16, .8, 20, 40, 60]];
export const RATES = [
  claude('claude-opus-5-6', '2026-12-21', [4, .2, 5, 8, 20]), claude('claude-opus-5-5', '2026-09-22', [4, .2, 5, 8, 20]),
  claude('claude-sonnet-5-6', '2026-12-21', [2, .1, 2.5, 4, 10]),
  claude('claude-sonnet-5-5', '2026-09-28', [2, .2, 2.5, 4, 10], {to: '2026-10-07', source: DOCS + 'release-notes/overview'}), claude('claude-sonnet-5-5', '2026-10-07', [2, .1, 2.5, 4, 10], {}, null, 2),
  claude('claude-haiku-5-5', '2026-10-07', [.1, .01, .125, .2, .5], {}, {over: 100000, usd: [.5, .05, .625, 1, 2.5]}),
  claude('claude-fable-5-2', '2026-11-09', [8, .2, 10, 16, 40]),
  quick('claude-opus-5-6', '2026-12-21', [8, .4, 10, 16, 40]), quick('claude-opus-5-5', '2026-09-22', [8, .4, 10, 16, 40]), quick('claude-fable-5-2', '2026-11-09', [16, .4, 20, 32, 80]),
  ...openai('gpt-6.3-astra', '2026-12-11', ...ASTRA), ...openai('gpt-6.2-astra', '2026-11-17', ...ASTRA, true),
  ...openai('gpt-6.2-sol', '2026-11-17', [2, .1, 2.5, 5, 10], [4, .2, 5, 10, 15], true),
  // GPT-6.1 Sol's Ultrafast has a price too, but no known start, so it stays without one here
  ...openai('gpt-6.1-sol', '2026-09-29', [2, .1, 2.5, null, 10], [4, .2, 5, null, 15], false, 1, '2026-10-20', OPENAI + '.md'), ...openai('gpt-6.1-sol', '2026-10-20', [2, .1, 2.5, 5, 10], [4, .2, 5, 10, 15], false, 2, null, OPENAI + '.md'),
  ...openai('gpt-6.1-terra', '2026-10-26', [1, .05, 1.25, 2.5, 5], [2, .1, 2.5, 5, 7.5]),
  // 12-hour cache writes came on 20 October 2026. The other models here are newer than that
  ...openai('gpt-6-luna', '2026-09-22', [.1, .01, .125, null, .5], [.2, .02, .25, null, .75], false, 1, '2026-10-20', 'https://developers.openai.com/api/docs/changelog'), ...openai('gpt-6-luna', '2026-10-20', [.1, .01, .125, .25, .5], [.2, .02, .25, .5, .75], false, 2),
];

// Where a plan charges its own use differently from the API. The first rule that fits decides, for long prompts and for cache writes apart. Claude has none.
// long: whether a prompt over the limit costs the plan more. writes: 'input' means a cache write costs the plan the same as plain input.
// Speeds aren't in here. The bar already shows what Fast and Ultrafast cost the plan, and the value needs what they cost in the API. The plan's own multipliers
// (Fast: 2 for GPT-6.2 and 6.3, 2.5 for GPT-6 and 6.1. Ultrafast: 6 for GPT-6.2, 8 for GPT-6 Astra and GPT-6.1 Sol) are on https://learn.chatgpt.com/docs/pricing#speed-multipliers
export const CHARGES = [
  // "GPT-6.1 Sol usage drawn from your subscription has no long-context surcharge in Codex or ChatGPT." Announced late on 11 Oct 2026, and the day of the change stays out: https://x.com/thsottiaux/status/2109430894604026039
  {...entry, id: 'codex-long-6.1-sol@1', app: 'codex', model: 'gpt-6.1-sol', long: false, from: '2026-10-12', source: 'https://learn.chatgpt.com/docs/pricing#included-usage'},
  // For every other model the page says nothing, so the surcharge stays in
  {...entry, id: 'codex-long-other@1', app: 'codex', model: null, long: true, source: 'https://learn.chatgpt.com/docs/pricing#included-usage', confirmed: false},
  // "Codex doesn't charge for cache writes." It says so about credits. Nothing says it about included use, so this isn't confirmed
  {...entry, id: 'codex-writes@1', app: 'codex', model: null, writes: 'input', source: 'https://help.openai.com/en/articles/12642688-chatgpt-rate-card-for-plus-pro-and-business', confirmed: false},
];

// use that doesn't draw on the plan, so it never moves the bar. model and speed: null means any.
// plans: the rule holds for these plan codes only. except: codes of plans it doesn't hold for. bar: an account with this limit isn't on such a plan either. With any other code nobody can tell, and the result says so.
export const OFFPLAN = [
  {...entry, id: 'claude-fast@1', app: 'claude', model: null, speed: 'fast', source: 'https://code.claude.com/docs/en/fast-mode'}, // paid for with usage credits
  // Fable is part of Max and Ultra. On Pro it's paid for with usage credits. `default_claude_ai` isn't listed, because Pro isn't the only plan that has it
  {...entry, id: 'claude-fable-pro@1', app: 'claude', model: 'claude-fable-5-2', speed: null, plans: ['claude_pro'], except: ['default_claude_max_5x', 'default_claude_max_20x'], bar: 'weekly_scoped:Fable', from: '2026-11-09', source: 'https://support.claude.com/en/articles/15424964-claude-fable-models-on-your-plan'},
  // free with a ChatGPT sign-in since 6 Oct 2026, a date that comes from https://x.com/thsottiaux/status/2107368734981517634. The day of the change stays out
  {...entry, id: 'codex-auto-review@1', app: 'codex', model: 'codex-auto-review', speed: null, from: '2026-10-07T00:00:00Z', source: 'https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan'},
];

// usd: a month, for web sign-ups. code: what the provider calls the plan in its usage reply. Codes aren't published, so a plan whose code isn't known has null and never matches.
// ChatGPT's three Pro plans cost different amounts and `pro` doesn't say which one it is, so it has no price.
const plan = (app, code, name, usd, source, o) => ({...entry, id: `${app}:${name.toLowerCase().replace(/ /g, '-')}@1`, app, code, name, usd, source, ...o}), HELP = 'https://support.claude.com/en/articles/', TIERS = 'https://help.openai.com/en/articles/9793128-about-chatgpt-pro-tiers';
export const PLANS = [
  plan('claude', null, 'Pro', 20, HELP + '8325606-what-is-the-pro-plan'), plan('claude', 'default_claude_max_5x', 'Max', 100, HELP + '11049741-what-is-the-max-plan'), plan('claude', 'default_claude_max_20x', 'Ultra', 200, HELP + '17728952-what-is-the-ultra-plan'),
  plan('codex', 'plus', 'Plus', 20, 'https://help.openai.com/en/articles/6950777-what-is-chatgpt-plus'), plan('codex', 'pro', 'Pro', null, TIERS, {confirmed: false}),
  ...[100, 200, 500].map(usd => plan('codex', null, `Pro ${usd}`, usd, TIERS)),
];

// counts: how much of normal use reaches the bar. At .5 a full bar holds twice as much, so the normal figure is half the measured one.
// parts: the limits it covers. The holiday offer covers the five-hour limit, the weekly limit and, on plans with Fable included, Fable's own weekly limit.
// An account made after 21 Dec 2026 10:00 PT and some Enterprise plans don't get it. The bar doesn't say, so that can't be checked here.
export const OFFERS = [
  {...entry, id: 'claude-holiday-2026', app: 'claude', name: 'Holiday 2026', parts: ['session', 'weekly_all', 'weekly_scoped:Fable'], counts: .5, from: '2026-12-21T11:00:00-08:00', to: '2027-01-03T16:00:00-08:00',
    source: HELP + '19096155-holiday-2026-usage-promotion'},
];

// resets announced on X. The times are what the post said, not when a bar was filled, and most don't say which plans. They can explain a cut that the bar shows, and never make one.
const reset = (at, post) => ({...entry, id: 'codex-reset-' + at.slice(0, 10), app: 'codex', from: at, to: at, source: 'https://x.com/thsottiaux/status/' + post, confirmed: false});
export const RESETS = [reset('2026-12-25T21:00:00Z', '2136547424890200433'), reset('2026-12-27T00:00:00Z', '2136995950824673692'), reset('2026-12-28T00:00:00Z', '2137338978378641753'), reset('2026-12-29T00:00:00Z', '2137685978311720999'), reset('2026-12-30T02:00:00Z', '2138086935554113935'), reset('2027-01-01T01:00:00Z', '2138805081932001443')];
