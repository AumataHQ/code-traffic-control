# What holds up a flight

Open the flight from the scope or board. Under **Pull requests**, each link has its own GitHub result, the first eight characters of the head revision, the destination branch and a time on the page’s local clock. For a merge or closure this is the event time. Otherwise it’s when the tower read the evidence.

A flight can have a merged PR, another waiting for a review and a third still running checks. All three stay visible. The existing rules still choose the flight’s phase and ETA. [After landing](after.md) tracks jobs on the merge commit separately.

## Reading GitHub’s answer

- **Ready to merge** needs an open, non-draft PR that GitHub reports as both mergeable and clean, with a confirmed head, destination, review decision and check result. GitHub can report a clean merge with no review requirement and no checks. An explicit null review decision or null check rollup is acceptable in that case. A missing field leaves readiness unknown.
- **Review required** and **Changes requested** come from GitHub’s review decision. The tower doesn’t count approvals or assume every project needs a review. GitHub evaluates its own merge rules. A generic block stays **GitHub blocks merge** when GitHub gives no more specific reason.
- The same row can show a draft, conflicts, a branch behind its destination, merge hooks and both failed and running checks. GitHub identifies required checks. Optional checks are labeled separately. The tower shows up to two names per group and a count of the rest. Cancelled and timed-out checks count as failed. GitHub accepts neutral and skipped conclusions in a successful rollup. The tower makes no ready claim with outstanding checks, even optional ones.
- **Checks unconfirmed** can mean GitHub reports success while individual checks still show a failure or work in progress. The tower can’t tell which attempts are current, so it withholds those names and the ready decision. Checks with the same name can be independent jobs.
- **Based on open PR** means the destination is the exact branch and commit of one open PR in the same repository. **Possible base PR** identifies a single open PR on that branch when its revision differs. Readiness stays unknown until the revisions agree. Another project’s branch with the same name doesn’t count. Multiple possible bases or an incomplete lookup leave the dependency uncertain.
- **Readiness unknown** means the tower can’t establish a current decision. The regular PR read can still show a draft or checks running or failing on that head. Unavailable data, partial replies, unknown statuses and inconsistent revisions cannot establish readiness. Open results expire after two minutes. A lost tower connection hides readiness on the page.

The regular PR queries supply the flight timeline. With more than 300 points left, a visible open PR also joins the regular refresh when its reading is missing or at least a minute old. This covers standalone flights and PRs linked only by branch after they drop out of the recent search. They share the limit of 80 PRs per poll, in batches of 20. Overflow goes first on the next poll if still needed.

The tower makes at most one additional read-only GraphQL request per poll, at least 15 seconds apart, for up to 20 open PRs on flights. It rotates through the least recently tried, groups by repository, checks up to five open PRs per distinct destination and reads up to 60 check contexts per head. A truncated result cannot clear a PR. The query has an eight-second timeout and skips reads without a known budget above 300 points. The tower asks for no check logs, output or descriptions.

When GitHub identifies an error’s location, the affected PR, destination or repository loses its decision. A null field from an error can’t establish that no rule applies. A failed file list can still leave a confirmed merge on the timeline. Other results and a valid remaining budget still count. An error without a location or outside the search results invalidates the batch. The optional reader waits a minute after a failed request. A missing, failed or expired regular PR read requires a fresh reading before the PR can be ready again.

A decision matches the repository, PR number, full head and base commit IDs, destination name, draft flag, PR update time and head check rollup. A different head invalidates it even if the commit date hasn’t changed. The tower rebuilds decisions after a restart. It can keep showing a merged or closed PR while GitHub is unavailable.

## Local test

**Local test** belongs to the lead on that turn. A helper’s command never supplies the parent’s result. An attached flight can show its own. This observation has no GitHub revision and makes no claim about what was pushed. It doesn’t affect readiness or the flight’s status.

**Passed** means a recorded zero exit. **Failed** means a recorded nonzero exit. **Unknown** includes a test still running, a tool that only reported success or failure, conflicting results and a returned background session. An observed edit after the test makes the observation older. The result stays as recorded. Zero observed edits still allows for shell commands, other agents or a person changing files outside the record.

The reporter uses the [crew activity collectors](crew.md) and their existing bounded windows. It recognizes simple literal invocations of npm, yarn, pnpm, bun, cargo, go and dotnet tests, Node’s test runner, pytest and Python’s unittest module. It handles common shell launchers, simple environment assignments and literal arguments. The exit describes the invocation as a whole. Test counts, coverage and individual assertions aren’t available.

A later recognized test attempt replaces or clears the previous result, even when the reporter can’t verify the exit. Examples include shell conditionals and loops, commands under `nohup` or `sudo`, versioned Python launchers, extra Node flags before `--test` and package test scripts. Recognized flags for listing, collecting, compiling or displaying configuration can’t establish a pass. For example, `node --test -v` can show a version while `pytest -v` runs tests. Reads, polls and echoed examples leave the observation in place. These rules cover common spellings. Custom launchers, unusual quoting and other information-only flags can escape detection.

- T3 uses the current run’s projected tool rows and explicit exit codes. A changed row replays the bounded window. Missing run IDs or an incomplete helper index can suppress the observation.
- Claude Code pairs the lead’s Bash request with its result. It needs an explicit exit code in the result or the associated tool metadata. Many records have only a tool error flag, so their result is unknown.
- Codex uses paired tool records, structured exit metadata, the runner’s leading exit header or a command-end event. A line inside the output can’t supply a verdict.
- The edit count covers later observed file-change and edit completions for that actor, excluding reported failures. One edit can affect several files. A gap can discard the observation. A new turn starts with none. A completed turn can keep its result while its PRs are open, until another turn takes over.

The optional report field `job.local` contains only the numeric run ordinal, a fixed label, result, Unix time in milliseconds and edit count capped at 999. The tower validates these independently of crew metadata. A flight exposes this as `flight.local`, separate from `flight.clearance` keyed by repository and PR number. No command text, arguments, test file paths, prompts, output or local fingerprints travel with the observation. Existing changed-file reports are unchanged. Older reporters omit the field. The installed reporter remains one Python standard-library file.

Run `npm test` for the rules and synthetic session records. Run `TMPDIR=/var/tmp node test/live-clearance.cjs` for a disposable tower with simulated GitHub responses on desktop and phone.
