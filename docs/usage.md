# Usage meter

The usage meter shows what a full bar of a subscription is worth, going by API list prices. If $500 of tokens moves the bar 20 points, a full bar is worth $2,500. That's what the same tokens would cost through the API, without [charges that ChatGPT plans don't have](#what-chatgpt-charges-differently). It isn't a bill or a credit balance.

The dollar amounts in the examples are illustrative.

## Install the collector

The [tower and Linux reporters](../README.md#set-it-up) show flights and fuel levels. For usage estimates, install the collector separately on each computer that runs Claude Code or Codex. Use the same user account as the agent, with curl and Python 3.9 or newer.

A machine already in `machines` can send usage. For a usage-only Linux host or Mac, add a top-level entry like this to the tower's `~/.config/meistermoto/config.json`. Substitute the device's Tailscale address and preserve any existing entries.

```json
{"meters": {"my-mac": {"name": "My Mac", "ips": ["DEVICE_TAILSCALE_IP"]}}}
```

Restart the tower with `systemctl --user restart meistermoto` after editing. A meter entry alone grants no viewing, answering or flight reporting rights.

On each collector host, replace `TOWER` with the trusted tower address and use its configured port. For a local-only tower use `127.0.0.1`. Run the same command again to update after checking [account IDs](#account-ids-and-upgrading).

```sh
curl -fsS http://TOWER:4320/install-usage | sh
```

Look for `CTC usage collector installed.` Check `systemctl --user status meistermoto-usage` on Linux or `launchctl print "gui/$(id -u)/meistermoto-usage"` on macOS. If an update reports that both versions were offline, restore connectivity and rerun the installer to verify delivery. Estimates need enough use to measure a change in the limit.

## Remove the collector

Pause agent work and leave the tower and collector running. With the SQLite CLI installed, check all three queues. Wait for a result of `0` before stopping the service. If the query fails or the queues stay full, keep the database and check connectivity.

```sh
sqlite3 -readonly ~/.local/share/meistermoto-usage/usage.db 'select (select count(*) from outbox)+(select count(*) from pending)+(select count(*) from opening)'
```

On Linux, run these commands.

```sh
systemctl --user disable --now meistermoto-usage
rm ~/.config/systemd/user/meistermoto-usage.service
systemctl --user daemon-reload
```

On macOS, run these commands instead.

```sh
launchctl bootout "gui/$(id -u)/meistermoto-usage"
rm ~/Library/LaunchAgents/meistermoto-usage.plist
```

Keep `~/.local/share/meistermoto-usage` if you need local history or the reporter still uses its account aliases. Deleting it removes the local database, log positions and any alias file there. It leaves the tower's copy intact. Remove retired devices from `meters` and restart the tower.

## Where you see it

Open **Fuel**. Each plan with logged use has one line, for example: "A full week is worth about $2,600 of API use. Measured over 24 points." A point is 1% of the bar.

- The line is for the plan's longest limit that isn't for one model alone. That's usually the week.
- If the real value may be more than 5% higher or lower, you see the range instead: "A full week is worth $2,300 to $2,900 of API use." The middle of a wide range can be far off. Amounts have two digits, and cents only when the whole range is below $2.
- While it's still measuring, the line says what it's waiting for, such as four more points of use.
- If the plan's own rules changed the amount, the line says "of use" instead of "of API use", and a note says that some API charges are left out. Another note says so when a rule isn't confirmed.
- If the last usable measurement ended more than three days ago, the line gives its date: "Measured over 24 points, through December 12."
- During an offer, the amount is for a normal week, and the line says until when usage counts for less.
- The tower works it out 3 seconds after it starts and then every 10 minutes, in a process of its own. If that fails, the lines go away and nothing else changes. That process stops by itself after two minutes, or when the tower is gone.
- It uses the last 35 days, however much is stored. With 28,000 requests a day that takes 5 to 10 seconds and about 130 MB of memory while it runs. If the tower's service runs out of memory, this process is the first to stop.

`/state` has the same answer under each account's `worth`.

## Backups

The tower copies the usage record, `usage.db`, once a day. **Fuel** mentions this only when the last try failed or the last good copy is more than two days old. It gives the date of the last good copy. The **Fuel** button then shows even when no account has a fresh reading. `/state` then has `copy`, with the time of the last good copy (`at`) and whether the last try `failed`.

After replacing or restoring `usage.db`, restart the tower so it opens the restored file before accepting new usage.

## Account IDs and upgrading

Claude and Codex accounts are identified locally by the first 20 lowercase hex characters of `sha256("<app>:<account>")`, where `<app>` is `claude` or `codex`. The reporter (**Fuel**) and the usage collector use exactly the same ID for the same account, so their records join up. The raw account ID is never stored or sent, and no new field was added to anything either program sends. Antigravity has no account ID from its provider, so its per-machine ID is unchanged.

Older records were keyed by a different established ID. Without help, an upgraded machine would start a new, empty history under the new ID. You can keep the established history by adding a small private file on that machine:

`~/.local/share/meistermoto-usage/tank-aliases.json`

Set `MEISTERMOTO_TANK_ALIASES` to another path if you need to. The file is a flat JSON object that maps each new 20-character lowercase hex ID to the established 20-character lowercase hex ID already in the local record. Made-up example:

```json
{
  "0123456789abcdef0123": "fedcba9876543210fedc",
  "456789abcdef01234567": "ba9876543210fedcba98"
}
```

Keep this file private and local. It's never sent to the tower and holds only hashed IDs, never raw account data, names, or credentials.

To upgrade a machine:

1. Note each account's established tank ID from its existing local usage record.
2. After upgrading, note the new ID the account appears under, and add one entry that maps that new ID to the established ID.
3. Restart the reporter and the usage collector so both read the file.

Both programs then report the established ID again, so new readings and usage join the existing history instead of starting over. If the file is missing, there's no mapping and the new IDs are used as they are. If the file is malformed, isn't a flat object, has a key or value that isn't exactly 20 lowercase hex characters, or maps two new IDs to the same established ID, both programs reject it with an error instead of guessing. Fix or remove the file and restart them.

## When some use is missing

The line always says so:

- **"At least"** — A machine in the settings has never sent all its usage, or none at all, or more than 2% of the app's value couldn't be matched to an account, or the logs don't explain more than 5% of the measured points. In that last case the line adds "Some use isn't in the logs, so this may be low." The amount is the low end of the range, rounded down, so the real figure may be higher. If the low end is zero, the line says it's still measuring. CTC doesn't wait for a machine that never reported, because it may not use this account at all.
- **"Hasn't sent its latest usage"** — A machine is more than 30 minutes behind. The figure stops where that machine stopped. After 12 hours CTC goes on without it, and leaves out the time it was silent.
- **"A best guess"** — For more than 2% of the app's value, the account was worked out and not known.
- **"The plan may not include Fable"** — CTC can't tell whether Fable uses this plan or is paid for separately. The range allows for both.
- **"Left out"** — See [What's left out](#whats-left-out).

A machine you take out of the settings counts only up to its last report. Anything dated ahead of the tower's clock is ignored until its time comes.

If a newer version of CTC wrote the record in a layout this one doesn't know, there's no line. The command then ends with `UsageLayout`.

## The command

On the tower, run `node usage-summary.js` for the full answer as JSON. It only reads, and it runs on this computer alone. Add `--days 90` to look further back: it uses single requests for the last 90 days and 10-minute totals before that. A longer period takes more time and memory: 100 busy days took about 17 seconds and 400 MB.

It shows no account IDs, machine names, project names or credit balances. Accounts are called "Claude 1" and "Claude 2". A model or limit that isn't in CTC's own price list shows as `other` or `one model only`.

| Field | What it is |
|---|---|
| `made`, `through`, `days` | When it ran, the time it counts up to, and how far back it looked |
| `basis`, `currency`, `pricesChecked` | API list prices, less what the plan doesn't charge for, in US dollars, and the day they were last checked |
| `machines` | How many are `listed` in the settings, and how many of those have `reported` all their usage at least once |
| `plans` | One entry for each account, limit and plan. The fields below are for one entry |
| `account`, `current` | The account's label. `current` is false for a plan it had before |
| `plan`, `planUsdMonth`, `planVersion` | The plan's name, its monthly price and the price entry used. Null if CTC doesn't know them. See [Private plan prices](#private-plan-prices) |
| `limit` | `week`, `5 hours`, or for example `Fable only, week` |
| `state`, `reason`, `pointsNeeded` | `ready` or `measuring`, why it's [still measuring](#when-it-says-still-measuring), and how many more points the stretch that's going on now needs. The page goes by the same answer |
| `from`, `to`, `points`, `stretches`, `fullCycles` | What the figure was measured over |
| `old`, `measuredThrough` | `old` is true when that ended more than three days ago. `measuredThrough` is then the date, and otherwise null |
| `atLeast` | The amount the page shows after "at least", or null when the figure isn't a least amount |
| `value.normal`, `value.measured` | The worth without offers, and as measured, going by what the plan charges (`value.basis` is `plan charges`). Null while measuring. `full` is one full bar, so a week for a weekly limit. `month` is null for other limits. Each has a middle value (`mid`) and a range (`low`, `high`), to the cent |
| `value.atApiPrices` | The same two figures with every token at its full API price (`basis` is `API list prices`). They differ from `normal` and `measured` only where [ChatGPT charges its own way](#what-chatgpt-charges-differently) |
| `models`, `mix` | Figures for single models, and each model's share of the value |
| `offPlan` | Use that doesn't draw on the plan: requests, tokens and list price. `prices` has the price entries used and whether all of them are confirmed |
| `doubtful` | Use that may or may not draw on the plan. It's in the figure, and the range allows for both |
| `excluded` | What was left out, by `reason`: `silent` (a machine hadn't sent its logs), `unpriced`, `unlogged` or `unclear`. With the number of stretches, points and machines |
| `unloggedPoints` | Points that went while nothing was logged, and the points of a last reading before a rise that looks far too low. Above 5% of `points`, the figure is a least amount |
| `machinesNeverCaughtUp`, `machinesBehind` | How many machines have never sent all their usage, and how many are late |
| `unassignedShare` | The share of the app's value that couldn't be matched to an account, from 0 to 1 |
| `inferredShare` | The share of the app's value that counts for this account as a best guess |
| `complete` | True if nothing is missing, late, unmatched or left out, and the logs explain at least 95% of the measured points |
| `offers` | Offers that applied or apply now, with their dates. `counts` is how much of the use reaches the bar |
| `prices` | The price entries used, and whether all of them are confirmed |
| `planCharges` | The rules used for what ChatGPT charges differently, and whether all of them are confirmed. This covers use that a rule applies to, also when the rule changes nothing. `changedFigure` is true when the figure differs from the one at API prices |

## How it's measured

1. CTC reads each limit's bar and the token counts in the app's logs.
2. It cuts the readings into **stretches**. A new one starts at a reset, a plan change, the start or end of an offer, a gap in readings, a silent machine, or when the bar [rises](#when-the-bar-rises).
3. For each stretch, it prices the tokens and divides by the share of the bar that moved.

Each account and limit gets its own figure:

- **Middle value** — The middle of the usable stretches. A stretch that covers more points weighs more, so a full cycle outweighs a short one. There are two of these:
  - `measured` is the bar as it was in the latest usable stretch. It uses only stretches with the same offer, or with none if that one had none.
  - `normal` uses every usable stretch, with offers taken off. If use counts at half, a bar measured at $5,000 is worth $2,500 in a normal week.
- **Range** — The lowest and highest value the stretches allow. It allows for rounding at both ends (1 point for Codex, 0.1 for Claude), for a bar that trails the log by any steady delay up to five minutes, for 10-minute totals that are only partly inside, and for full refills that show as small rises, up to five in one stretch. It doesn't allow for use that CTC can't see, tokens without a price, a longer delay, a refill that no reading shows, or a partial refill that shows as a small rise.
- **Month** — A weekly limit times 4.345. Other limits have no monthly figure.
- **Model** — A model gets its own figure from stretches where it makes up at least 90% of the value. The mix is there for everything else. Fast mode counts separately from standard.

A limit on one model, such as Claude's Fable limit, counts only that model's tokens.

## When it says "Still measuring"

There is no usable stretch yet. The result gives a reason:

- **`few`** — No stretch has reached 10 points. A bar that went from 90 to 84 needs four more. Only the stretch that's going on now counts, so after a reset it starts again at 10.
- **`brief`** — A stretch has 10 points but is too short. It must be longer than 10 minutes, or at least 20 when CTC only has 10-minute totals.
- **`emptied`** — The bar ran empty between two readings, so nobody knows how much of the use it covered.
- **`out`** — Every long enough stretch was left out for one of the reasons below.
- **`wide`** — There is a figure, but the low end of its range is zero, so it says nothing yet.

## What's left out

Something is left out only for one of these reasons, never because its number looks odd:

- **A machine was silent** (`silent`) — It hadn't sent all its logs for that time, counted from five minutes before the first reading up to the last one. Only the silent part is left out, and it comes back once the machine catches up.
- **No price** (`unpriced`) — More than 2% of the tokens had no known list price. CTC names the models and doesn't guess.
- **No logged use** (`unlogged`) — The bar moved, but the logs show nothing.
- **The bar rose** (`unclear`) — Nobody can tell yet whether it was a refill or an old reading. See [When the bar rises](#when-the-bar-rises).

Some use doesn't draw on the plan, so it isn't part of the figure or any of the checks above:

- Claude's fast mode, which is paid for with usage credits.
- Claude Fable on a Pro plan, which is paid for with usage credits too.
- Codex's automatic reviews (`codex-auto-review`) from 7 October 2026. OpenAI says they are free with a ChatGPT sign-in.

CTC counts all of it over the whole period, also between stretches, and shows it separately.

For Fable, the plan code decides first: on Pro it's never part of the plan. On other plans, credits pay once the Fable limit is empty, so use from then until the reset is off the plan too. If CTC doesn't know the code, it goes by whether the account had a Fable limit at the time. Sometimes that doesn't settle it, for example when the limit ran empty between two readings. CTC then counts the use, shows it under `doubtful`, and makes the range wide enough for both answers.

OpenAI's Fast and Ultrafast do use the plan and count at their own API prices. See [Fast and Ultrafast](#fast-and-ultrafast).

Use after a bar is empty isn't counted either, because the bar can't show it. The last reading above empty ends the stretch, so the final points before empty aren't counted. A plan you had before keeps its own figure.

## When the bar rises

Within one window a bar can only fall. So a rise is either a refill or an old reading, because several machines report the same bar. Any rise of more than 0.3 points for Claude or 1 point for others ends the stretch:

- **Before the rise** — The fall counts up to the first reading of the last level. Later readings of that level may have been old already, so the use after the first one is left out.
- **After the rise** — The next stretch starts where both explanations agree:
  - The reset time or the plan changed. That settles it at once.
  - The bar is lower than it was before the rise.
  - The bar stayed high for an hour, so it was a refill. Or it was back at the old level for an hour, so it was an old reading.
  - It never starts at a level that was already seen in the hour before, because that reading may be old as well.
- **In between** — This part is left out as `unclear`. Its points are the least that went down in it.

An account with many old readings loses points this way and can stay at "Still measuring" for longer.

Smaller rises don't end a stretch. With several machines on one account, a ChatGPT bar goes up and down by a point all day, and ending there would leave nothing to measure. But a small rise can also be a refill that was nearly used up again before the next reading. So the low end of the range allows for that.

CTC looks for the lowest value that still fits the log. At a given value, a full refill can hide at a small rise only if the use around it pays for everything from 100 down to the next new low, counted from five minutes before. All the use in the stretch must then fit in the points that the bar shows plus the points those refills hide. CTC checks all small rises together, and allows for up to five hidden refills in one stretch. Without that limit, a normal week of noise would also fit a value of almost nothing, with a refill at every rise. Ordinary noise hardly changes the range, because the use around it can't pay for a full bar. The middle value takes all small rises for noise.

## Limits

- **Use without a log** — claude.ai, a phone, a cloud task or someone else on the account moves the bar without a log. The figure then usually comes out too low. If 30% of the use is hidden, $2,500 looks like $1,750. CTC counts the points that went while nothing was logged and says "at least" when they're more than 5%, but it can't see hidden use that happens alongside logged use.
- **Use without a known account** — Some logs don't say which account they belong to. CTC never adds that use to a plan. Use whose account is a guess does count. Both are shown as a share of everything the app logged in the measured time, on every account and off the plan too. For a limit on one model, that means everything from that model.
- **Different models** — A provider can count a model against the bar differently from its API price. The figure can change with the mix. OpenAI says so itself: included use goes about three times as far with GPT-6.3 Astra as with GPT-6.2 Astra, at the same API price.
- **Refills that don't show** — If the bar is refilled and used down again between two readings, no reading shows a rise. The use from before and after the refill is then joined, and the figure is too high. It can be far too high when a full refill is used up within one gap. In tests with made-up histories and readings 5 to 20 minutes apart, this touched 1 to 2 in 100 stretches: the value was typically 10% above the range, for 1 in 20 of them more than twice as high, and at worst about 4.5 times. Readings every minute make this rare. This goes for a full refill too: if it's used down to the old level or lower before the next reading, CTC can't know that it happened.
- **Partial refills that show as a small rise** — CTC takes every refill to be a full one. If a bar is only partly refilled and then used down again to within 1 point (0.3 for Claude) of where it was, CTC takes the rise for noise and the figure can be too high. A partial refill that shows as a larger rise ends the stretch, like any other.
- **Many hidden refills** — With more than five full refills in one stretch that all show as small rises, the figure can be too high as well.
- **Old readings** — CTC assumes that old readings stop within an hour and show something the bar really showed. It takes the first reading of a level as a real one. A single reading that is far too low looks the same as real use followed by a refill, so it counts as use and makes the figure too low. If the log shows less than half of the use such a fall would take, CTC counts those points as use that isn't in the logs, so the line says "at least". It can't tell when the rest of the stretch moved the bar by no more than 1 point for Codex or 0.1 for Claude.
- **Gaps** — A week's limit allows six hours without a reading, and a five-hour limit allows 30 minutes.
- **Offers** — CTC can't see whether an account qualifies, so it assumes that it does.

## Prices

Some models charge more for the whole request when the prompt is long. CTC uses the long price for those, except where ChatGPT doesn't.

### What ChatGPT charges differently

ChatGPT plans don't follow API prices everywhere. The main figure leaves out what the plan doesn't charge for, and `value.atApiPrices` keeps it in. The page shows only the main figure. Claude has no such rules, so its two figures are always the same. All of this was checked on 1 January 2027:

| Rule | In the main figure | Confirmed |
|---|---|---|
| GPT-6.1 Sol, prompts over 272,000 tokens | The normal price, from 12 October 2026 | Yes. The [pricing page](https://learn.chatgpt.com/docs/pricing) says that use from a subscription "has no long-context surcharge in Codex or ChatGPT" |
| Other ChatGPT models, prompts over 272,000 tokens | The long price, as in the API | No. The page names only GPT-6.1 Sol. Its credit table has no long price for any model, but that table is for credits, not for included use |
| Cache writes, all ChatGPT models | The price of plain input. The tokens still have to be read, so they aren't free | No. The pricing page and the [credit rates](https://help.openai.com/en/articles/12642688-chatgpt-rate-card-for-plus-pro-and-business) say there's no charge for cache writes, but only about credits |

The rules are in the `CHARGES` list in `usage-rates.js`, with their dates and sources.

### Fast and Ultrafast

ChatGPT's plans and the API don't raise the price of speed by the same amount:

| | API | Plan |
|---|---|---|
| Fast, GPT-6.2 and GPT-6.3 | 2 times | 2 times |
| Fast, GPT-6 and GPT-6.1 | 2 times | 2.5 times |
| Ultrafast, GPT-6.2 | 3 times until the end of February 2027, then 6 | 6 times |

CTC uses the API's number. The bar already shows what the plan took, because CTC reads it and doesn't work it out. What's missing is what the same tokens cost in the API. With the plan's number, $100 of Fast use on GPT-6.1 would count as $125, which nobody would pay in the API. So a bar spent on Fast with those models really is worth less: 2 ÷ 2.5, or 20% less than at normal speed.

### Where prices are kept

Prices, plans, offers and announced resets are in [`usage-rates.js`](../usage-rates.js), each with its dates, a source and the day it was checked. Use is priced by the day it happened. To change a price, give the old entry a `to` date and add one with a new `id` and `from` date. Older results then stay the same. Every result names the entries behind its middle value and both ends of its range, and says whether all of them are confirmed. Use that doesn't draw on the plan has its own list. An announced reset can explain a cut in the readings, but only the bar itself can make one.

### Private plan prices

Some plan codes don't say which price tier an account is on. You can fill in a monthly price yourself in the tower's `config.json`. Add a `planPrices` map under the top level, keyed by the account's exact tank and then by the exact `planVersion` from the summary. The value is a plain number of US dollars per month, positive and to the cent. This works only for a current plan row that has a known version and no price in `usage-rates.js`.

Here is a made-up setting with a synthetic tank, version `codex:pro@1` and an invented price of 42.75. Put this in `config.json` under the top level.

```json
{
  "planPrices": {
    "0123456789abcdef0123": {
      "codex:pro@1": 42.75
    }
  }
}
```

The setting changes only that `planUsdMonth` value in the JSON. Plan names, versions, past plan rows, known prices, estimates and everything else stay the same. A bad or missing entry counts as absent, and CTC ignores it without printing anything about it. Prices for different tanks don't cross over, and labels and plan names never match.

Run the tests with `node --test test/usage-value.test.js test/usage-meter.test.js test/usage-private-price.test.js`.
