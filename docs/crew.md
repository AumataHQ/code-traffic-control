# Flight crew

Open a plane on the scope or the board. **With it** keeps the count of working helpers. Indented rows show who started whom, their reported state and their last recognizable action. Times use the tower page’s local clock. A completed helper can stay in the list for the rest of the turn. Only active helpers contribute to the count, including helpers that outlive their parent turn.

**Attached** lists active T3 subagents that have planes of their own. Each row shows the existing callsign, title, phase and last recognizable action. Select a row to open that flight and see its own children. **Parent** takes you back up one level. These flights add nothing to helper counts. Links disappear when either flight ends or the machine goes quiet.

A yellow line identifies a helper the flight or its immediate parent is explicitly waiting on. For an attached flight, **Waiting on** appears beside its callsign at the top of the list. The parent run can still be marked running. A long silence, several possible targets or an ordinary parent relationship cannot identify a delay.

Red text reports three or more consecutive failures of the same operation by one actor. The reporter compares local fingerprints of a command and working directory, or a recognized read or edit and its inputs. It uses explicit results, including exit codes, Claude tool errors and Codex runner headers. It ignores common polls such as sleeps, status requests, GitHub checks and waits, including common shell wrappers, directory changes before a poll and stderr merged into stdout. A test piped through `tail` or an edit followed by `git status` still counts as work. Edits, other work, successes, unknown outcomes and new turns break the streak. Concurrent calls do not count as retries. A repeated failure is evidence of retries only. The flight status and ETA stay unchanged.

## Sources and limits

- T3 reads `command_execution` text from `payload.input` and uses `exitCode` or `status` for the outcome. It follows child threads and matches subagent IDs to parent nodes. Tool ownership can come from the tool’s `node_id`, a subagent item linked by `parent_item_id`, or the node’s `parent_node_id`. Without matching records, a helper’s activity can be unknown. The reporter reads up to 4,096 candidate helpers, preferring live ones, and up to 64 recent tool items per observed thread. A revision of a known row replays that bounded window. Items over 64 KiB break the streak.
- T3 waits require a running or waiting `dynamic_tool` item. A local `t3_thread_wait` supplies `input.threadId` and optionally the run ID. A `delegate_task` in wait mode must expose a child thread ID or a resolvable task ID in its output while the call is still open. Some versions only return the ID after completion. Those calls, async delegations, explicit environment targets, timeouts and ambiguous or unmatched targets produce no link.
- Claude Code uses helper notes next to the session, explicit parent agent IDs when present and each helper’s own tool records. It keeps the existing live count rule for unfinished helpers with a recently updated file. A workflow directory alone gives no parent ID. A blocking `TaskOutput` request must match a helper ID to show a wait. The matching tool result or a new turn clears the wait. Other parallel results leave it intact.
- Codex follows the parent thread IDs in the local thread index. An outstanding wait must name exactly one child through `ids`, `targets` or a collaboration event. A matching result or wait-end event clears it. Commands can finish through an exit header, `metadata.exit_code` or `exec_command_end`. A session ID keeps a long command open across empty `write_stdin` polls. Unrelated foreground work can still show retries. Patch completions with matching call or item IDs count once. Missing identifiers, missing patch inputs or unknown results can leave a failure streak unconfirmed. Existing turn and open-file checks still decide which helpers are working.
- Session reading resumes at the previous complete line. Extra tool observations cover the last 512 KiB on startup or after a gap. Claude helper logs use a bounded tail. The ordinary session reader still collects turn boundaries from the full record. Missing records, older formats and unusual tools can leave the action, result, role or relationship unknown. A generic numbered helper always means a report-local label. Numbers can change as the roster changes.

## Report format

Version 1 keeps the numeric `job.helpers` count, capped at 500. An older reporter can send just that count. Its panel says that details are unavailable. A new reporter can also send this optional `job.crew` object.

```json
{
  "activity": "read",
  "outcome": "ok",
  "at": 1798742100000,
  "waiting": 1,
  "members": [
    {"id": 1, "parent": 0, "role": "review", "status": "waiting", "waiting": 2},
    {"id": 2, "parent": 1, "status": "working", "activity": "test", "outcome": "failed", "at": 1798742200000, "repeat": 3}
  ]
}
```

The outer activity and wait belong to the lead. Each of up to 32 members has a numeric ID from 1 to 32. Parent 0 means the flight. A wait references a direct, active child in the same snapshot. The reporter reserves space for each helper’s ancestors. If a chain is incomplete, exceeds five levels or cannot fit, a live helper still contributes to the count. The tower also checks the links.

The reporter sets `job.subagent` to true only when T3 gives a parent ID, identifies the relationship as `subagent` and has no side chat flag set. The tower requires the boolean true for both attachments and waits. Forks, side chats and older reports without this flag keep `job.parent` for clash checks.

The tower derives `flight.crew.parent` and `flight.crew.children` from current T3 jobs on the same machine. They contain existing flight IDs. The page looks up the details from the same live update. The tower skips ambiguous IDs, cycles and chains beyond 32 levels. It lists at most 32 direct children and sets `more` when the list is truncated. An optional boolean `job.crew.awaited` lets it mark a single matching child with `flight.crew.flight`. That child always fits in the list. Reporters cannot provide these flight IDs as crew metadata.

| Field | Accepted values |
| --- | --- |
| status | queued, working, waiting, blocked, done, failed, stopped, unknown |
| role | review, research, test, design, implementation, explore |
| activity | start, read, edit, command, test, delegate, tool |
| outcome | running, ok, failed, unknown |
| at | Unix milliseconds or null |
| repeat | 3 through 99, capped at 99 |

The tower rebuilds these fields from allowlists before saving the machine report or the flight. The page receives `flight.help` and `flight.crew` for the current run. The terminal’s top-level `crew` is separate. No helper name, task text, prompt, command, argument, output, transcript, file content, source identifier or local fingerprint goes into crew metadata. Existing job titles, questions and changed-file reporting are unchanged.

## Extending local test freshness

In [reporter.py](../reporter.py), `T3.observe` feeds `Activity.t3`. The standalone session readers feed `Activity.claude` and `Activity.codex`. They share `Activity.begin` for local classification, `finish` for paired results and `record` for the resulting action, outcome and timestamp. A test freshness collector can retain the last completed test result and last edit time in `record`, before a later action replaces `last`. Use the event time so a projection replay cannot make an old test look fresh. Keep uncertainty across gaps and unknown outcomes. Reset any new local state with the actor’s Activity instance.

`Activity.details` and `crew` are the explicit export boundary. For a separate flight-level summary, project only bounded metadata onto the job in `crew` and validate it independently at the tower. The existing Work collector needs no access to commands or results.

Use `current_run(job["runs"])` for crew activity, waits and paths. It selects the latest started active run first. Otherwise it skips trailing cancellations and failures that never started, falling back to the final row if all were skipped. A pending follow-up takes precedence over a finished writer. To keep an active plane visible, the reporter omits discarded follow-ups behind it until that turn ends, then restores them in ordinal order.

The raw job also carries a local `_turn_wrote` set of paths for that run, including after completion. Read it before `Work.add` strips private fields. T3 filters file changes by `run_id` and returns an empty set when that key is unavailable. Claude and Codex clear this set at each new turn. An empty set means no paths were observed. Shell edits can escape these sources and Claude write requests can fail. Keep `_wrote` for the existing collision checks, which can span multiple turns. Neither set belongs in the report.
