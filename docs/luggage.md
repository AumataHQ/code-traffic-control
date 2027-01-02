# Lost luggage

A run can finish normally without a pull request. CTC keeps its usual landing or stop and adds **Lost luggage** on the home panel only when recent Git checks still find work to recover. Select the flight to see the machine, branch, worktree name if linked, relative file names, short commit IDs and last check time. Review the files or check the remote before cleaning up. Nothing is sent for cleanup automatically.

**Pending handoff** appears on the worker's flight while its parent is active. The link opens the parent. Once the parent finishes, the worker gets another five minutes for integration and cleanup. If the parent can't be found, the flight shows **Unconfirmed**. Local commits with uncertain push status also stay off the home warning list. Confirmed dirty files can still warrant a warning in the same checkout.

## Send to a cleanup agent

Cleanup is off by default. To enable it, add `"cleanup": true` to the tower's `~/.config/meistermoto/config.json` and restart the tower. The original machine needs an updated reporter and the T3 CLI. Only [devices that can answer agents](../README.md#who-can-answer-an-agent) can send requests.

- **One item** — Open the flight from Tower or **Since you left**. Choose **Send to cleanup agent** beside the item. The reporter rechecks the evidence and asks T3 to start a new thread in the original project on that machine.
- **All ready items** — Choose **Send all to cleanup** on Tower. The button counts eligible items, including multiple items on one flight and flights beyond the first four shown. Items on the same machine in the same T3 project share a thread. The tower reports how many it queued and skipped. Later arrivals need a new request.

The fixed request tells the agent to inspect the checkout, preserve changes and report what it did. It may remove a linked worktree only if it can prove it's clean and unused. It must avoid force, deleting work, pushing and merging. These are instructions in the prompt. The agent still has the permissions T3 gives it.

**Queued** means the request is waiting for the machine. **Agent started** means T3 launched the thread. Open it to see the outcome. **Failed** means the agent couldn't start. If the launch status is **unknown**, check T3 on that machine before sending again.

## What counts

- The reporter uses only the current turn's recorded writes (`_turn_wrote`) to attribute files. A started run still in progress keeps its start time, file records and checkout ownership when more messages queue behind it. The session's full write list (`_wrote`) remains available for live collision checks. Older parsers without turn records can't establish file ownership. Neither private field goes on the wire.
- CTC checks those paths for staged, unstaged, deleted and untracked changes within the run. A deleted file uses its containing folder's timestamp. A partially staged file deliberately counts as dirty even if the working copy matches HEAD. The index can still contain a different version that would be lost on reset.
- Commit candidates must touch recorded paths and have a committer time in the run. In a new linked checkout seen in sole use, commits can count even if the app didn't provide file names. A stopped run can also leave a new, unused linked checkout. This separate check excludes locked worktrees, ordinary checkouts and successful clean finishes.
- A new checkout normally has to be created during the run. T3 can prepare one up to 60 seconds before the first turn starts. That allowance requires the checkout itself as the job's working directory and either a parent thread or a location under T3's worktrees directory. An earlier owner or another job listing that checkout rules out this allowance. Any observed sharing disqualifies the checkout from sole-use inference for the rest of the turn, including after restart.
- Directory aliases resolve to the same checkout for file mapping and ownership. The reporter takes the branch from its first Git check after completion, so a last-second branch switch and commit can count even if the live view still showed the old branch. A later branch change retires that observation.
- A commit reachable from any remote-tracking branch counts as pushed. For local integration, cherry-picks, squashes and matching file contents, the reporter trusts the default branch, remote-tracking refs and the branch checked out by a parent that successfully completed at or after the worker. The worker's own local branch cannot prove integration. A matching GitHub push or merge on the same repository and branch covers commits through that time. Independent uncommitted edits can remain.
- A backup can have the same files or patches even after the worker amends or rebases. Other local branches alone never clear evidence, even for a merge or a squash. Work integrated only there can stay visible until it reaches a trusted branch or the parent finishes with that branch checked out. Besides the default branch, the reporter examines up to six recent tips for equivalent changes. A detached parent or a tip outside that limit can go unrecognized.
- **Unpushed** means absent from the local remote-tracking refs, with evidence of a fetch of the default branch at or after the last candidate commit and within 30 minutes. The reporter checks the branch and tip in the checkout or common Git directory's FETCH_HEAD. It never contacts a remote. This is a local snapshot, so a narrow fetch, unusual refspec or a subsequent push elsewhere can leave it incomplete. Once fetch evidence ages out, the commit stops triggering a home warning. Its ID stays on the flight with **Push status unknown** while local checks still find it. Missing fetch data or more than 256 commits to compare also leaves the result unconfirmed.
- Two matching observations must be at least one minute apart. The latest must come at least five minutes after completion and be at most three minutes old. A heartbeat doesn't count. An unhealthy or quiet reporter stops producing warnings. Reuse by another active worker, a changed branch, removal or cleanup clears the evidence. A new run supersedes the previous run's observations.

## Limits and storage

Two completed checkouts can be checked per report, oldest check first, with a 1.5-second Git budget per checkout. At most 48 recent finished runs, two checkouts per run and 80 recorded paths per checkout are monitored for up to 24 hours. Lost luggage includes yesterday's flights while the tower still reports them. A check can report up to 12 file names and eight short commit IDs. Large histories, overlapping edits, changes without app write records and runs missed entirely between observations can be missed.

The standalone Python reporter uses Git read operations with optional locks, hooks, filesystem monitors, external filters, text conversion, lazy fetching and transport protocols disabled. Each answer ledger has its own private, atomically replaced file with `.luggage.json` appended to the ledger's full name. For example, `answers.json` uses `answers.json.luggage.json`. This keeps local checkout locations, turn write lists, run fingerprints and matching observations separate even in a shared directory. The old directory-wide file is ignored because it can contain session-wide writes. A `--once` report never writes the luggage file. Restarting the live reporter requires a new Git check. If local storage is unavailable, observations last only until restart. The tower keeps the most recent sanitized report in its existing machine table.

## Data for other panels

Version 1 remains compatible. A completed job can include work entries with the existing repo, place, dir, branch and base fields, an empty files list, and an optional luggage object. This keeps collision detection separate. Only the latest flight of the job receives that evidence.

For a running job, the reporter sets `work[].historical` to `true` on checkouts mentioned only in the session's older write records. The tower keeps these entries for collisions and ignores them when deciding who owns a checkout or branch for luggage. The current directory and any checkout written to this turn still count as current. If the parser lacks `_turn_wrote`, the reporter omits the flag. The tower treats unmarked entries as current, including those from older reporters. The flag stays in the machine report and adds nothing to the flight's public luggage fields.

| Reporter field | Meaning |
| --- | --- |
| dirty, commits | Arrays of relative names and 12-digit hexadecimal commit IDs |
| tree, unused | Linked worktree basename or null, and whether an unused checkout is the only evidence |
| first, checked | First matching and latest actual Git check, in Unix milliseconds |
| committed, fetched | Latest candidate commit and matching fetch in Unix milliseconds, or null |

The tower sends an optional flight.luggage array in state and live updates. Each item has state (lost, pending or unconfirmed), repo, branch, tree, unused, checked, dirty, commits and fresh. Only label commits unpushed when fresh is true. A pending item includes parent, the parent flight ID. An unknown parent sets missingParent. Count a flight once when any item has state lost. No absolute checkout path, patch, file content, commit message, command or prompt is added to the report.

Only a confirmed lost item can include `cleanup` with a 32-character lowercase hexadecimal token, a state (`ready`, `queued`, `started`, `failed` or `unknown`) and an optional T3 thread URL. The browser sends only the flight ID and item token as JSON to `POST /cleanup`. For `POST /cleanup-all`, it sends an `items` array of those pairs. Neither request accepts a custom prompt. Follow live updates for individual launch status.

Run the rules and synthetic Git tests with `npm test`. Run the private desktop and phone checks with `node test/live-luggage.cjs` and `node test/live-cleanup.cjs`. The latter simulates live updates and cleanup replies without launching agents.
