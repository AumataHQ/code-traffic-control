# After landing

A flight keeps the time it landed. Open it to see what happened to each merged pull request, just above **So far**. A failed job stays on the tower’s home panel after it leaves the gate. Click the flight to see its history or the job to open that attempt in GitHub. The panel includes overnight failures while the tower still shows the last 24 hours of flights.

## Reading the result

- **Unknown** means there’s no matching job with a verdict. A missing permission, an older record without a destination or event, or a cancelled job can leave the result unknown. A workflow that ends with `startup_failure` before it produces any jobs may also stay unknown.
- **Pending** means GitHub has a run or job waiting or in progress.
- **Failed** includes jobs that timed out or couldn’t start. Another passing job on the commit can’t clear a failure.
- **Passed** covers the matching jobs the tower has seen. GitHub can report more jobs later.
- **Rerun passed** keeps the failed attempt and its link on the flight. While the rerun is pending, the failure stays on the home panel. Once the failure clears, the warning goes away.
- **Later passed on** names the destination branch and links to the job on a different commit. That leaves the original failure visible.

The tower only counts runs triggered by a push. It matches the repository, the destination branch with its exact spelling, and the full merge commit ID. Both the run and its job must have been created at or after the merge, even if the agent kept working after that. A scheduled run, an issue comment or a downstream workflow on the same commit gives no merge verdict. A known fork head with the same branch name and commit is ambiguous and is excluded.

The tower recognizes a retry by a higher GitHub attempt number for the same run, workflow and job name, created after the failed job ended. Identically named jobs in one attempt cannot clear each other’s failures. Without an attempt number the failure stays visible. A later branch pass needs another observed merge or a confirmed branch tip, passing jobs for the work that failed and no outstanding failures or pending jobs on that commit.

## Deployments and reverts

Only an explicit [GitHub deployment](https://docs.github.com/en/graphql/reference/deployments#object-deployment) for that destination branch and merge commit, created at or after the merge, supplies an environment and deployment result. The tower shows the latest deployment per environment. A deployment with no branch, such as one made solely by commit ID, is left out. A job called “Deploy” gives no deployment verdict.

**Reverted** links to a later commit in the destination’s history with Git’s explicit “This reverts commit” line naming the full merge ID. It recognizes the standard merge-revert wording and checks every notice in a squashed commit. If a subsequent notice names the revert itself, the flight shows **Restored** with links to both commits. That clears the revert warning on the home panel. Any independent job or deployment failure stays visible. It cannot verify the resulting file contents or detect a manual undo without that notice. A title, a failing job or a failed deployment alone won’t trigger it.

A restoration can also name the merge that brought the revert into the destination. The tower traces first parents from the destination tip. It accepts a two-parent merge when the revert was the only commit on the incoming branch and its parent is on that first-parent path. If the notice names a mainline parent, it must match the merge’s first parent. Missing ancestry, extra side commits or more than two parents leave the revert warning in place.

## What the tower reads and saves

The existing Actions reader supplies jobs and attempts. Alongside the regular pull request search, the tower makes at most one extra read-only GraphQL query per minute for merges in the last day. It rotates through up to eight destination branches per query, reading at most 30 recent deployments per repository and 30 recent commits per branch. Quiet branches and unavailable repositories wait ten minutes between reads. Optional reads pause when the search reports 300 or fewer points left. Busy branches can move beyond those limits between reads.

The extra query uses the existing GitHub CLI sign-in. Missing permissions leave the last evidence in place. Each commit supplies up to three parent IDs so the tower can detect merges with extra parents. The tower discards commit messages after checking the revert notice. It never asks for deployment payloads, log URLs or environment URLs. Job and commit links are built from the repository and validated IDs.

After an upgrade, the normal one-day Actions list can supply a missing trigger and creation time for a cached run. The tower checks the repository, run ID, update time, full commit ID, exact branch and job times. Every saved job for that run must be present, completed and consistent. Otherwise the tower leaves the whole run alone. This prevents a passing job from hiding a failure with an invalid timestamp. The tower saves the details together in `job_meta` so After landing and Weather can use them after a restart. This takes no extra requests or permissions.

Only an individual job can supply its attempt number. If the list shows a successful rerun but a cached failure has no attempt number, the tower skips restoring that run. It cannot tell which attempt failed. This leaves existing evidence intact, and a previously unknown result stays unknown until the tower receives more evidence.

The tower starts saving results in the flight’s existing JSON record as each pull request merges, even when the agent is still working or another pull request is open. While the flight is active, it keeps up to 60 of the most recent merges. The panel waits until the flight lands. If a late pull request reopens that flight, the earlier results follow the same merges through the change of phase.

A stopped flight exposes no landing result or saved jobs. The tower keeps up to 60 observations in a private SQLite record in case the flight reopens. It checks the flight ID, project and start time before reusing evidence. A changed destination, commit or merge time cannot inherit another merge’s failure. The tower removes private records older than 21 days during its six-hour cleanup.

After a restart the tower can rebuild completed results from the pull requests and jobs in the same database while GitHub is offline. For long flights it also reconciles saved attempts with the current jobs. A recorded failure and its recovery stay visible even after the job or pull request leaves memory. A run that hasn’t produced any jobs yet needs a fresh reading.

One limit applies when two agent runs overlap an open pull request. Once the merged pull request leaves the two-day cache, the tower may split the runs into different flights. If the later run changes flight ID, for example from `t@1` to `t@2`, its new flight does not inherit the earlier flight’s observations.

## Data for other views

`flight.after` is present on landed flights with merged pull requests. There is one entry per merge. Active flights use `flight.observedMerges` for the same records until landing. Times are Unix milliseconds.

- `repo`, `pr`, `base`, `sha`, `merged` identify the merge. The pull request reader also exposes `p.head` for its head commit and `p.base` for its destination.
- `state` is `unknown`, `pending`, `failed`, `passed` or `recovered`. The representative `job`, when present, has `n`, `flow`, `state`, `at`, `u`, `event`, `run`, `attempt` and `created`. The entry’s `at` is that job’s time or null.
- `failures` lists failed attempts, newest first. Each has the job fields and may have a `retry` job. An attempt with `retry.state` equal to `passed` has recovered.
- Optional `branch` and `revert` each contain `sha`, `at` and `u`. A restored merge has `restored` with the restoration’s `sha`, `at`, `u` and the earlier `revert` inside it. Its top-level `revert` is absent. Optional `deployments` contains entries with `environment`, `state`, `created`, `at` and `u`. These are separate from the job verdict.
- A revert or restoration may include `merge` with `sha`, `at` and the first `parent`. This keeps the verified association available if that merge leaves the history window before a later undo.

Run `npm test` for the rules and `node test/live-after.cjs` for the disposable tower, simulated GitHub, desktop and phone checks.
