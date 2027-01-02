# Weather

Open **Terminal** to see checks failing on several changes, runs sharing a long queue, and any incidents the providers you chose have published. The number beside Terminal counts each active warning once. Weather stays out of the way when there’s nothing to show.

Choose **Compare runs** for the branch, short commit ID, time and gate. A run link opens the job on GitHub. Choose a numbered gate to find it in Terminal or a callsign to see the flight. A flight in the air also links back to its active warnings. Only the first three reports are expanded into the list. Choose **more** for the rest.

## What counts

- **Repeated failures.** Within the last 30 minutes, the same job in the same workflow and repository failed on at least two different commits. Timeouts and failures to start count. Cancelled and skipped jobs don’t. The tower uses the branch when a commit ID is missing and no known commit already represents that branch. Runs without a pull request count too.
- **Reruns.** Within one run, CTC checks each job’s attempt number and start time. A retry has to start after the failure. A copied result with an earlier start doesn’t count, even with a higher attempt number. If an attempt number is missing, the retry must also have been created after the failure. Matrix jobs with the same name and attempt count once. A second failed attempt adds to the rerun count. Even separate runs on one commit only count as one change. Compare runs shows the latest failed attempt for each sampled change. Job and workflow names can match even when the causes differ. CTC doesn’t read logs.
- **Recovery.** A pass has to clear every known failure of that check in its run, including failures outside the 30-minute window. If the latest attempt has both a pass and a failure, that run can’t clear any warnings. A passing job in another run on the same commit must have started after the failure. For different commits on one branch, CTC looks for the newest qualifying run using GitHub’s original workflow creation times. A newer run can pass before the older one finishes failing. Rerunning the older one won’t clear a newer failure, even after the original job leaves the tower’s history. Tied or missing times or missing commit IDs leave the order uncertain, so CTC keeps the warning. With fewer than two changes still failing, the badge and flight warnings clear. Recent results stay in Weather until the failures age out.
- **Shared queue.** At least two runs have each had a job waiting a minute or more for the same group of runners, and the first job has waited over five minutes. This includes GitHub’s machines. Jobs held for a person or another run are left out. The line moves from **Needs attention** into Weather. A queue can have several explanations, even when every gate looks busy.
- **Provider reports.** Weather links to named unresolved incidents when the provider publishes them. OpenAI can also return a service summary without an incident list. In that case, degradation or an outage on the page or a component produces one warning linked to [OpenAI’s status page](https://status.openai.com/). The time is when the page changed. The tower can’t tell when the problem started. An operational summary clears the warning, and maintenance alone stays quiet. These reports stay separate from flight warnings.

## Turn on provider reports

Public feeds are **off by default**. Add a `weather` entry to the tower’s existing `~/.config/meistermoto/config.json`. Keep only the providers you want.

```json
{
  "weather": {
    "providers": ["github", "claude", "openai"]
  }
}
```

Restart the tower with `systemctl --user restart meistermoto`. Remove the entry or use an empty list and restart to turn the feeds off. Local checks and queues work either way.

The only recognized names are `github`, `claude` and `openai`. Each selects a fixed public summary from [GitHub](https://www.githubstatus.com/api), [Claude](https://status.claude.com/api) or [OpenAI](https://status.openai.com/api/v2/summary.json). The tower makes a plain HTTPS GET at startup and at most once every five minutes per provider. The provider can see the tower’s public IP address. CTC sends no account, repository, job, flight, token or other user data. It follows no redirects. The browser only visits a provider when you open its link.

Each request has five seconds and a 256 KiB response limit. The tower keeps the latest result in memory. A failed request or unreadable summary marks the feed unavailable. Cached reports are labeled as old, lose their badge and disappear 15 minutes after the last good read. A successful read replaces the cache, including when there are no incidents. A slow or unavailable feed never holds up Terminal.

## For readers of the tower state

`crew.weather` is an array of up to eight checks, four queues and two reports per configured provider. Each has `id`, `kind` (`failure`, `queue` or `provider`), `active`, `title`, `since`, `updated` (Unix milliseconds), `flights` (up to 12 flight IDs) and `runs` (up to four examples). Use `active` for current warnings. A report has `partial: true` when the tower limits its evidence or the list it belongs to. `moreReports` and `moreFlights` flag omitted reports and flights. Compare `n` to the number of runs and `busy` to the number of gates to spot samples.

Local IDs stay the same for a check or runner group across reruns, changing counts and restarts. A later recurrence can reuse that ID. Named provider reports include the source and its incident ID. OpenAI’s aggregate uses `provider:openai:summary` with `summary: true`, `since: null` and `updated` from `page.updated_at`. The time the tower checked the feed is separate.

For a check, `n` counts distinct changes, `remaining` counts those without a later pass, and `attempts` and `reruns` count failures. An example can include a `pass`. For a queue, `n` counts distinct runs. Provider incidents have a `status` and source link `u`. A cached report after a failed poll has `stale: true` and `active: false`. Feed availability is separate in `crew.providers` with the provider’s name, `ok` (null until the first answer) and `at` (last good read).

The tower keeps `event` (the workflow trigger), `runCreated` (the workflow’s original creation time in Unix milliseconds) and `attempt` (the job’s positive integer `run_attempt`) alongside saved jobs in `job_meta`. Unknown values are null. The original `job` table stays compatible with older towers. There’s no backfill or extra polling. Runs waiting for their first job also have `event` and `runCreated` in `bare()`.

## Testing

Run `npm test` for the rules and feed handling. After installing the project’s Playwright dependencies and Chromium, run `node test/live-weather.cjs` for a private tower with synthetic jobs, flights and provider reports. The test uses loopback ports 46130 and 46131.
