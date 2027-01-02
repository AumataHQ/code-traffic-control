# Coordinator preflight

Run `preflight.js` on the tower before splitting work. It compares proposed files with one another, with active edits across machines, and with cached open PRs, including drafts. It offers one local MCP tool, `ctc_preflight`, and the same check as a CLI. It never reserves files or contacts an agent.

## Run it

Use the CTC checkout with Node 22.13 or newer. The optional Git checks need a trusted local checkout of the project. Commit comparison needs Linux with procfs and Git supporting `merge-tree --quiet` (tested on 2.53). There are no packages to install or tower routes to enable.

For current data, launch under an account that can read the existing database on the tower. Set these in the launching process and substitute your own absolute paths. The shell example uses the same data directory as the tower.

```sh
unset CTC_PREFLIGHT_DB
export CTC_PREFLIGHT_LIVE_DB="${MEISTERMOTO_DATA:-$HOME/.local/share/meistermoto}/tower.db"
export CTC_PREFLIGHT_PROJECT=acme/shop
export CTC_PREFLIGHT_REPO=/srv/repos/shop

node /srv/ctc/preflight.js --check '{"plans":[{"id":"api","paths":["src/item.ts"]},{"id":"ui","paths":["src/item.ts","src/page.ts"]}]}'
node /srv/ctc/preflight.js --check '{"plans":[{"id":"api","paths":["src/item.ts"]}],"compare":{"left":"main","right":"topic"}}'
```

* `CTC_PREFLIGHT_LIVE_DB` names the existing tower database. Each call opens a read-only connection by filename, enables query-only mode, sets a 250 ms busy timeout, reads all evidence in one transaction and closes the connection before checking Git. The next call sees newly committed reports, including those still in the WAL. SQLite may take transient read locks and maintain shared memory. The tool makes no application writes and needs no separate copy or publisher.
* `CTC_PREFLIGHT_PROJECT` pins a single GitHub `owner/name`, lowercased. With just this and a database path, no Git checkout is accessed.
* `CTC_PREFLIGHT_REPO` enables Git at that checkout root. Its GitHub origin must agree with the project. A checkout without an origin needs both settings. Omit the project to infer it from the checkout's GitHub origin. Omit both to use the Git checkout containing the launch directory. Failed or conflicting project identification stops startup.

The CLI prints JSON. A successful check exits 0 even with warnings or conflicts. Invalid configuration or arguments exit 2. Inspect the result before dispatching.

### Standalone snapshots

For offline use, unset `CTC_PREFLIGHT_LIVE_DB` and set `CTC_PREFLIGHT_DB` to the absolute path of a consistent, standalone SQLite backup. Setting both variables is a startup error. A missing or unreadable source in either mode returns `snapshot: "unavailable"` and a warning. Plan comparisons still work.

Use a backup in SQLite DELETE journal mode for compatibility with Node 22.13. If necessary, run `PRAGMA journal_mode=DELETE` on a separate offline backup before publishing it. Never change the tower's journal mode. Only Node versions that accept SQLite file URIs can read a standalone WAL-format backup with `immutable=1`. Standalone mode rejects adjacent WAL, shared memory or rollback journal files. Replace a backup atomically between calls and never copy only the main file of a running WAL database.

Both sources contain **private tower data**, including answers. Keep them private on the tower and expose only the stdio interface.

## MCP over stdio

Launch one process per project. A client can use this server entry with its own paths. No global configuration change is required.

```json
{
  "command": "node",
  "args": ["/srv/ctc/preflight.js", "--stdio"],
  "env": {
    "CTC_PREFLIGHT_LIVE_DB": "/home/tower/.local/share/meistermoto/tower.db",
    "CTC_PREFLIGHT_PROJECT": "acme/shop",
    "CTC_PREFLIGHT_REPO": "/srv/repos/shop"
  }
}
```

To try the protocol directly with the launch variables above, send one UTF-8 JSON-RPC message per line. The server writes one line per reply and stays silent for notifications.

```sh
node /srv/ctc/preflight.js --stdio <<'JSON'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"coordinator","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"ctc_preflight","arguments":{"plans":[{"id":"api","paths":["src/item.ts"]},{"id":"ui","paths":["src/page.ts"]}]}}}
JSON
```

The CLI JSON is the tool's `arguments`. Each request allows 1–8 plans, each with a unique 1–48 character identifier starting with an ASCII letter or digit and continuing with letters, digits, dots, underscores or hyphens. Supply 1–40 literal, case-sensitive project-relative files per plan. Use forward slashes, up to 400 characters per path. No dot segments, empty segments, `.git`, backslashes, colons, control characters, `*` or `?`. Extra properties are rejected. The optional `compare` accepts exactly two local refs, `left` and `right`. Use `HEAD`, ordinary local branch names such as `team/topic` or `refs/heads/main`, or full lowercase commit IDs. No revision operators or remote-tracking refs.

Requests are limited to 64 KiB. Invalid tool arguments return JSON-RPC error `-32602`. Results appear as JSON in `content[0].text` and also in `structuredContent` for MCP 2025-06-18 and 2025-11-25. MCP 2024-11-05 clients receive text. The server processes one message per line and does not support batches. The tool accepts no project, database path, checkout, SQL, URL or command.

## Read the evidence

**An empty list of matches never establishes safety.** Read `warnings`, `snapshot` and `pullCoverage` first. `asOf` is sampled in Unix milliseconds after SQLite establishes the read snapshot. Each match involves a plan. The output excludes unrelated files, titles, questions, answers, commands, prompts, job IDs and file contents.

* `same_file` groups one exact path and its sources. A `plan` is a proposal. An `edit` is a running job's reported unlanded work, which can include committed changes. An `open_pr` includes its number, draft flag and PR callsign. Repeated paths from one job, PR or plan count once. An agent and its PR can both supply evidence in the same match. Explicitly proposed lockfiles and frequently changed notes count too.
* An edit carries the machine ID and persisted flight callsign, or `null` if unavailable. PR `owners` gives the associated flights. A reported PR takes precedence over branch hints. `head` and `work_branch` associations are inferred and may be ambiguous. A single owner supplies the callsign. Multiple owners leave it `null`. An empty list means no owner could be linked and the fallback is `PR` followed by the number. A quick restart can inherit a PR. Otherwise a reported PR stays with the flight that opened it, or with just its machine when the flight has aged out. Timing from closed, merged or other-project PRs can determine when one flight ended and another began. Only open PRs from this project appear in matches.
* `ageMs` and `freshness` refer to the machine heartbeat for edits and owners. Over 45 seconds is stale. For PRs they measure the **last change to the cached record**. Over two minutes triggers `old_pull_cache` on matched PRs. The PR field `ageBasis` is `last_cache_change`. The tower does not persist each successful poll. `cache_only` cannot prove a PR is still open or that every open PR was observed. Missing or future timestamps are unknown. Stale evidence stays visible. A machine removed from tower configuration can leave a stale report in the database, so its last reported edits may still appear.
* `possible_dependency_breakage` means a direct relative JS or TypeScript import at local HEAD connects files from different sources. It can match a comment or guess the wrong extension. It misses aliases, transitive dependencies, dynamic paths, new files and uncommitted edits. It never runs project code or follows a worktree symlink.
* `comparison` is a separate whole-commit Git check. `conflict` means Git reported a conflict between the returned commit IDs. The conflict could be outside the planned files. `no_conflict_in_commits` applies only to those commits. Neither claim covers future edits, remote worktrees or dependency compatibility. The reporter supplies no trustworthy remote head IDs, so the tool never substitutes a cached PR branch or merge SHA for a requested ref.

Git uses no optional locks, hooks, lazy fetching or allowed transport protocols. Its quiet merge reads the configured object store as an alternate and points output at non-writable Linux procfs. A comparison that would need to write objects can fail and yield `unknown`. A dirty checkout, changed or missing refs, unsupported configuration, missing database or reports, quiet reporter on matched evidence, or Git error prevents a positive no-conflict result. An idle PR or an unrelated quiet machine does not change the comparison of two specific local commits. Always check tower warnings separately. A confirmed conflict remains evidence even with dirty or stale data. The tool can check dirtiness only in the configured checkout.

Limits include 64 machine reports totaling 32 MiB, 4,096 relevant jobs, 512 open PRs, 4,096 additional PR history rows and 64 repository branch lookups for flight timing, 10,000 distinct paths, 16 sources per path and four owners per PR. The tower itself caps reported work at 300 files per checkout and PRs at 100 files. The import check considers up to 256 candidate scripts, 256 KiB per blob and 1 MiB total. Git subprocesses have a two-second timeout each. Results stop at 100 matches or 48 KiB of match data. Warnings indicate detected limits or missing coverage. Narrow the plans when results are truncated.
