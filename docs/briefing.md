# Since you left

Open **Tower**. The briefing is at the top of the details panel on a wide screen and above the questions and scope on a phone. Its first line might read “2 questions open · 1 failure across 3 flights · 4 warnings resolved”. Tap **Since you left** or press Enter on it for the list.

- **First visit** starts a count from the first update this browser receives. You can see what's open immediately. Earlier activity stays out of your counts.
- **Mark seen** starts a new count and shows the time you marked it. Open issues stay visible. Opening the list, refreshing, switching views, leaving the tab in the background and reconnecting don't mark changes seen.
- **Snooze 1h** moves one issue into **snoozed** for an hour. Use **Resume** to bring it back sooner. This affects the briefing on this browser only. The ordinary question cards and warnings stay in place. A new occurrence after a confirmed recovery gets a new number.
- Select a question to reach its card, even if there are more than three. The usual [answering rules](../README.md#who-can-answer-an-agent) apply. Select a callsign to see the flight, a shared failure or incident to open its report in Terminal, or **Job** for the failed GitHub job. Escape returns from the flight. Older entries lose their links when the target leaves the dashboard.

The list shows up to four open items, with questions and permission prompts at the top. Expand the other rows for more open items, warnings that cleared, questions that closed, landings and stops. A question can close without an answer from the tower. A warning clearing means its reporting condition ended. It doesn't prove the underlying problem was fixed.

## What counts

The tower records changes it observes, even with no browsers connected. A warning that appears and clears between visits can still count. If the tower never observes a change, for example between two reports or while the tower itself is stopped, it can't reconstruct it. Times in the history are when the tower saw the changes.

- One open request counts once, including a form with several fields. Permission prompts have their own open and closed counts. A pending delivery stays out of the action list. A failed delivery can put the same question back. If a reporter can't read one app, fresh questions and repeated failures from the others still show. The briefing waits for a complete report to confirm that a request closed.
- A finished run can appear to land before the tower learns about its pull request. If the flight returns to work or checks, the next landing counts again. Learning about a merge or changing the owner while the flight stays landed doesn't count twice.
- The briefing includes failed pull request checks and [repeated failures by a flight or its helpers](crew.md). Waiting for a routine check, a changing ETA and isolated failed commands don't generate alerts.
- [Weather](weather.md) groups failures and long queues. A shared failure counts once, with the number of linked flights when known. The briefing skips the separate failed-check warning on those flights. Reruns and changing sample sizes don't create another issue. Once the last observed failure ages out of the 30-minute window, a complete report of failures on entirely different changes can start a new warning. An old snooze won't hide it. Expiry alone never counts as a recovery. A provider incident needs a successful feed reading.
- [After landing](after.md) contributes failed jobs, failed deployments and reverts. A job in the same repository and workflow with the same name shares a warning with Weather. If Weather ages out, the same warning can still link to a failed job on a landing. The briefing links to one representative job and tracks up to eight current failed runs per check. If more are present it waits for a smaller set before it can verify a recovery. A pending rerun or a pass on another commit doesn't clear that landing's failure.
- [Lost luggage](luggage.md) counts a flight once, only with confirmed evidence. A pending handoff, an uncertain push or an expired observation doesn't count as a recovery. The reporter can stop sending evidence for several reasons, so the briefing doesn't claim that missing luggage was recovered.

When a warning moves between Weather and After landing, a retry of the same run keeps the original warning and snooze. A complete report of unrelated runs failing more than 30 minutes later starts a new warning. The tower compares the times the jobs failed, so a delayed report alone won't trigger a second alert.

A quiet or unhealthy machine, an omitted flight and an unavailable source can't establish that a warning cleared. A new issue without a current reading or confirmed end can appear under **No current report**. **Partial coverage** flags missing or stale reports, including a request in the retained history that disappeared without a confirmed end. Marking changes seen won't clear this hint. Check the machine list and Terminal for coverage. While reconnecting, the page shows its last update and disables **Mark seen**.

## What the tower keeps

The tower adds three small tables to its existing private database and backups. `briefing_origin` identifies this record. `briefing_event` keeps the latest 192 changes, with sequence numbers, observation times, categories, hashed references and links between an opening and its close. `briefing_item` tracks up to 1,536 identities, including already counted finishes, so unchanged reports and restarts don't repeat them. The time covered depends on how busy the tower is. Forgotten identities can count again.

For each shared check, the tower keeps the latest failure time and hashes for up to four Weather samples and eight failed runs from landings. The first live update, a reconnect and `/state` carry the retained history and up to 64 current items. **Partial history** means the marker predates that history or the current list exceeded a limit. Later live updates carry new events and any changed open list. Heartbeats don't resend the journal. The tower joins references to IDs in the current dashboard for navigation. It adds no prompt, question text, choices, answers, commands, job logs or file names to these tables.

The browser keeps a marker, snooze numbers and expiry times, and the alert setting in local storage for this tower address. Tabs in the same profile share them. A different device, profile, address or port has its own first visit. Clearing site data resets these settings. With storage blocked, the marker lasts only in the current tab. There is no server-side list of readers or acknowledgements for this feature.

## Notifications

Notifications are off until you open **Notifications** and choose **Turn on notifications**. Only that action can ask for permission. **Turn off notifications** stops the alerts here. Browser settings control permission.

When a new issue arrives while the tab is hidden, the browser can display “CTC” and “Something needs attention in the tower.” It may also show the site's address. No issue details go into the alert. Reconnecting doesn't replay notifications. The briefing uses no push service or third-party delivery system.

Browsers generally require HTTPS or localhost for notifications. The default plain HTTP tower address on another machine usually can't use them, even over Tailscale. Some mobile browsers lack page notifications or require a service worker or an installed web app. CTC relies on an open, connected tab. Closing it, suspending it or losing the connection prevents delivery. Check the briefing on return.

## Testing

Run `npm test` for the rules. With Playwright and Chromium installed, run `node test/live-briefing.cjs` for the synthetic desktop and phone checks. They use a disposable database, a local Actions mock on ports 26170 and 26171 and simulated browser permissions.
