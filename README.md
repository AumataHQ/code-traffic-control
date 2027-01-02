# CTC: Code Traffic Control

[![CI](https://github.com/AumataHQ/code-traffic-control/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/AumataHQ/code-traffic-control/actions/workflows/ci.yml)
[![Security Policy](https://img.shields.io/badge/security-policy-blue)](SECURITY.md)
[![Release](https://img.shields.io/github/v/release/AumataHQ/code-traffic-control)](https://github.com/AumataHQ/code-traffic-control/releases/latest)

A live tower for your coding agents. Every agent on a job is a plane: it takes off when it starts, circles while it works, and lands when it's done.

![The scope with nine agents in the air, one of them asking a question](docs/scope.png)

![A plane landing: lights run around the center, then it says who came down](docs/landing.gif)

- See every agent from T3 Code, Claude Code and Codex on one page, across all your machines.
- Each plane has a callsign, like GH 214: the machine's code and a number of its own.
- Each plane's label shows its callsign and the time it has left.
- One color per project. Click a plane for its job, agent, machine and pull request.
- An ETA for each job, worked out from how long similar ones took.
- Answer an agent's question from your phone.
- A warning when two agents change the same files.
- A fuel gauge for each subscription, with a warning when one is low or won't last until it refills.
- What a full week of each plan is worth at API prices. CTC measures it from your own [Claude Code and Codex usage](docs/usage.md).
- A departure board with split flaps that turn over when something changes. They keep still if your computer is set to reduce motion.
- A wall display: the scope on its own, in words you can read from across the room. Press F, or open the address with `#wall` at the end.
- The terminal: your GitHub runners are the gates. See which flight is at each, what's waiting for one, and how the last 24 hours went.

You can opt in to starting a cleanup agent for confirmed [Lost luggage](docs/luggage.md#send-to-a-cleanup-agent). The tower can't stop or hold agents or approve permission prompts.

## Find your way around

- [Since you left](docs/briefing.md) shows open questions, shared failures and changes since you last marked them seen.
- [Clearance](docs/clearance.md) shows readiness for each pull request and how recent the local tests are.
- [After landing](docs/after.md) follows checks, deployments and reverts after a merge.
- [Weather](docs/weather.md) groups repeated failures, long shared queues and optional provider reports in Terminal.
- [Flight crew](docs/crew.md) shows helpers, attached flights, waits and repeated failures.
- [Lost luggage](docs/luggage.md) points out work that may need recovering after a run ends.
- [Coordinator preflight](docs/preflight.md) compares proposed edits with other plans and reported work before you split a job.

## What you need

- **Linux with systemd**, for the tower and for every machine it watches. Any browser can open the page.
- **[Tailscale](https://tailscale.com)**, on the tower, your machines and your phone. The tower has no password: it goes by the Tailscale address. You can skip it if you only want the tower on one computer.
- **Node 22.13 or newer** on the tower. It has been run on Node 24.
- **Python 3** on every machine. No packages.
- **[gh](https://cli.github.com)**, signed in, on the tower. It's used to read pull requests, their checks, and the jobs in GitHub Actions.

It reads files that belong to T3 Code, Claude Code and Codex. They aren't a public format, so an update to one of them can break this. The page then says what it can't read, and shows the rest.

## Set it up

On the computer that will run the tower:

```
git clone https://github.com/AumataHQ/code-traffic-control && cd code-traffic-control
node setup.js
```

That lists your devices and changes nothing. Then say which ones may open the page, and which other machines run agents:

```
node setup.js --view my-phone,my-laptop --machine my-server
```

It writes the settings, starts the tower, and prints the address and one line to run on each other machine. Keep the folder where it is, because the tower runs from it.

By default it watches pull requests in the account `gh` is signed in to. For an organization, add `--org its-name`.

**One computer, no Tailscale:** `node setup.js --local`, then open http://localhost:4320.

Update the tower and reporters together for the latest flight details. The briefing needs no extra service. Browser notifications are off by default and usually unavailable at the tower's plain HTTP address on a phone. [Public status feeds](docs/weather.md#turn-on-provider-reports) are optional and off by default. [Preflight](docs/preflight.md#run-it) runs separately on the tower and needs read access to its private database.

### Who can answer an agent

Only a device under `--view` that runs no agents. The tower's own computer and every `--machine` can never answer, so that no agent can answer another. If you have one laptop and nothing else, you can watch from it, but you answer in the agent's own app. Add your phone to answer from the tower.

The same devices can request cleanup if you enable it. Open a **Lost luggage** flight and choose **Send to cleanup agent** beside an item. Or choose **Send all to cleanup** on Tower for every ready item. Each original machine starts one T3 thread per project. Follow the thread to see what the agent did.

### Changing things later

- **Add or remove a device:** edit `~/.config/meistermoto/config.json`, then restart the tower. `tailscale ip NAME` gives you a device's addresses. A new machine then runs the `/install` line: `curl -fsS http://TOWER:4320/install | sh`
- **Count a Mac's usage too:** add it under `meters` in the same file, in the same shape as `machines`: `"meters": {"my-mac": {"name": "My Mac", "ips": ["100.64.0.7"]}}`. Restart the tower, then run this on the Mac: `curl -fsS http://TOWER:4320/install-usage | sh`. It only sends usage. It gets no planes and can't open the page or answer.
- **Pick a machine's code:** add `"code": "GH"` to that machine in the same file, then restart the tower. Without one, CTC makes it from the name.
- **Enable cleanup requests** by adding `"cleanup": true` to the tower's config and restarting the tower. It's off by default. The machine needs an updated reporter and the T3 CLI. Read the [cleanup instructions and limits](docs/luggage.md#send-to-a-cleanup-agent) first.
- **Show open and missing gates:** see [Terminal](#terminal).
- **Update:** `git pull`, then restart both services. Run the `/install` line again on the other machines.
- **Remove it from the tower:** `systemctl --user disable --now meistermoto meistermoto-reporter`, then delete `~/.config/meistermoto`, `~/.local/share/meistermoto` and this folder.
- **Remove it from another machine:** `systemctl --user disable --now meistermoto-reporter`, then delete `~/.local/share/meistermoto-reporter`.

```
systemctl --user status meistermoto meistermoto-reporter
systemctl --user restart meistermoto meistermoto-reporter
journalctl --user -u meistermoto -n 50
```

CTC was first called Meistermoto. Its services, settings and data folders still use that name.

## What leaves a machine

The reporter sends the tower titles, times, open questions with their choices, folder and branch names, pull request numbers and changed file names. A session without a title can be named from the first 120 characters of its first prompt. Answers go back through the tower, which records them with the device and time.

Flight details can include helper counts and relationships, activity types, waits, outcomes, retry counts, and a local test label, time, status and edit count. For recently finished work, the reporter can send worktree names, relative file names, short commit IDs and Git check times. It keeps local checkout and file tracking records beside its answer ledger. These features don't send command lines, test output, diffs or file contents.

It also sends how much is left of each subscription, when it refills, any credits, and the name T3 Code has for the account. The account's ID is scrambled first. To get it, the reporter opens Codex's sign-in file and takes only the ID.

The usage collector, where you install it, reads the logs of Claude Code and Codex. For each request it sends the time, the app, the model, effort and speed, the token counts, a scrambled request ID and a scrambled account ID, and whether that account is a guess. For each limit it sends the name, how much is left, when it refills, when that was read and the plan's code. It also says up to what time it has read everything. To learn which account is signed in, it opens the apps' sign-in and settings files, and T3 Code's settings to find those apps. It keeps its place in each log, past sign-ins and unsent usage on that machine, in `~/.local/share/meistermoto-usage`. It never sends prompts, replies, titles, folder names, commands, email addresses, project names, sign-in keys or credit balances.

The tower reads pull requests, checks, Actions jobs and, where available, deployments and commit history from GitHub. It checks commit messages for revert notices and discards the messages. If you enable provider reports, the tower requests the selected public status summaries. The page loads its font from Google.

Keep `tower.db` and `usage.db` in `~/.local/share/meistermoto` private, and the seven daily backups of each. The briefing adds a [limited history](docs/briefing.md#what-the-tower-keeps) with times, categories and hashed references. Each browser keeps its own marker, snoozes and notification setting. Alerts contain only a generic reminder to check the tower.

## How it works

- `reporter.py` runs on each machine. It reads T3 Code's database and the session records of Claude Code and Codex, all read-only. It can pass an answer to an agent and, when enabled and requested, launch a cleanup thread through T3.
- `server.js` is the tower. It takes the reports, reads GitHub, keeps the record and serves the page.
- `flights.js` holds the rules: what counts as building, waiting, checks, landed and stopped.
- `sign.js` gives out callsigns, `fuel.js` works out the fuel gauges, `usage-meter.js` works out what a full plan is worth, `eta.js` works out ETAs, `clash.js` decides which agents are in each other's way, `terminal.js` holds the rules for the gates, `held.js` asks which gates are held back, and `github.js` and `runners.js` can only read from GitHub.
- `web/` is the page. `setup.js` sets up the tower, and `install.sh` is what another machine runs once to join.

### Flights

- A run that ends without a pull request lands when it ends. A pull request the agent opened keeps the plane up until it's merged. With several open, the plane shows the one whose checks are running. If a run is cut short and the agent goes on within the hour, its open pull requests go with it.
- Failed, cancelled and closed work is "Stopped", never "Landed".
- A run status T3 Code adds later counts as running.
- In Claude Code and Codex, each turn is one flight: from a prompt to the final answer. Sessions T3 Code started aren't counted again, and one-off commands (`claude -p`, `codex exec`) aren't counted.
- Helpers an agent starts inside its own session aren't planes. Each machine shows how many are working, next to its planes, and so does the plane they belong to.
- A pull request whose agent runs on a computer that isn't connected still gets a plane. Those are counted under **Elsewhere**.
- A pull request belongs to the agent that was seen opening it or pushing its branch.
- A machine that hasn't been heard from for 45 seconds is marked quiet and its planes fade. They aren't removed.
- If T3 Code's records can't be read, the tower says so and keeps the last good picture.
- Pull requests no machine reported are shown too, without a machine. An agent that never told T3 Code about its pull request can therefore show up twice.

### Callsigns

- A plane gets its number at takeoff and keeps it. Each machine counts from 100 to 999, then starts over and skips numbers still in the air.
- The number belongs to the session, so a follow-up flies under the same one. If a session has two planes up at once, the second gets a letter, like GH 214B.
- It isn't the pull request's number, because most planes take off before they have one and some never do. Once there is one, it shows next to the callsign.
- A pull request with no known machine flies as PR and its number.
- The scope names its planes when there's room: up to 16 in the air, or 7 on a small screen.

### ETAs

- An ETA is the likely time: half of similar flights are quicker and half are slower. It comes from the last 30 similar ones that landed: this session's own turns first (3 needed), then this agent on this project (5 if they're alike in being a session's first job or a later one, otherwise 8), then this agent anywhere (8), then any agent (8). With too few, there's no ETA.
- It's worked out again during the flight, using only flights that ran at least this long. It moves only for a real difference: at least three minutes, and a fifth of the time left. The clock stops while the agent waits for a person.
- The panel also gives the time that about 5 in 6 similar flights beat.
- Early and late are judged by the first ETA, which is kept. Early is more than 15 minutes before it. Late is more than 15 minutes after it and slower than about 5 in 6 similar flights.
- Inside its ring, a plane starts at the outer line and reaches the inner line at its ETA. If the ETA moves back, the plane waits where it is. With no ETA it keeps to the middle.

### Airspeed and elevation

- With an updated reporter, a flight can show two estimates. **Airspeed** is estimated output speed over recent replies in tokens per second. **Elevation** is branch size. The reporter counts lines added and removed, excluding lock and generated files, and 10 feet is one changed line.
- Each live job's recent activity is sampled at most every 10 seconds from small bounded tails of local Claude Code and Codex records, including T3 jobs with a matching session. Changed lines are counted at most once a minute per active checkout. Readings are optional. Older reporters and missing readings show Not known, never zero.
- On a wide screen with room, a small line under the callsign shows known values, like `62 tok/s · 4,200 ft`. Alerts, ETAs and the selected flight come first, and crowded scopes drop the line. Tapping a plane, on a phone or computer, opens Airspeed and Elevation details, including why a speed is zero, such as running tests, running a tool, waiting or idle.
- For these estimates, the reporter sends only the two counts and a reason when speed is zero. Reply text, diffs and file contents stay on the machine.

### Answers

- The tower holds an answer until the agent's own machine collects it, usually within two seconds, or ten minutes at most. Nothing connects in to the machines.
- The machine checks that the same question is still open, writes the answer down, then sends it once. A restart can't send it twice.
- T3 Code: through its own command, `t3 thread send`. That takes one question at a time, so a form with several is answered in T3 Code.
- Codex: through its app's local connection, as a reply inside the turn that is asking. This part of Codex is experimental, so an update could break it. The card then says so.
- Claude Code outside T3 Code has no way to take an answer from outside, so its card links to the session.
- Every answer is kept in the `answer` table with its time and the device it came from.

### Collisions

- A warning means one of two things: two agents in the air have changed the same file, or a change landed on a file that an agent is still working on from an older version.
- It only warns, and only on the page. No agent is told and no plane is held.
- A file counts when Git says it differs from the main version, and either the agent's own record says it wrote it, or the agent is alone in that folder and the file changed since it took off. Git is only asked questions: it takes no locks and downloads nothing.
- Lock files don't count, and neither do notes (`.md`, `.txt`, `.json`) that a fifth of a project's last 40 pull requests touch, such as a status page. Code and database steps always count.
- Sharing a folder isn't a warning on its own, and neither is a branch and its own pull request, or an agent and a helper it started.
- Checked on three weeks of real pull requests that were open together: the rule picked 35 pairs, and 26 of them really conflicted in Git.
- Warnings that share a plane show as one. Each is kept in the `clash` table, with how it ended and whether you marked it worth telling or a false alarm.

### Fuel

- A tank is one account. Machines on the same account share it, and the newest reading counts.
- Codex and Claude Code write down what's left as they work, so a gauge is as fresh as their last use. Accounts added in T3 Code are found through its settings. Antigravity is asked every five minutes with its own command, `agy usage`, on machines where it's signed in there. It doesn't say whose account it is, so two machines on one Antigravity account show as two tanks.
- Cursor, Grok, Muse and OpenCode have no gauge yet.
- Low is 25% left, critical is 10%. A tank also gets a warning when, at its pace, it runs dry before it refills and is either under half or less than a day from empty. The pace is what was used in the last 12 hours for a weekly limit, or about 20 minutes for a five-hour one.
- A limit on one model alone is listed, but doesn't count as the tank being empty.
- A reading from before the last refill isn't shown as a level.
- Every change is kept for three weeks in the `fuel` table.
- A plan with enough logged use also shows [what a full week is worth](docs/usage.md). `node usage-summary.js` prints the details as JSON.

### Terminal

- Each of your own runners is a gate, and each group of runners is a concourse. The runner's real name is at the bottom of its gate, in full while it's on a job.
- A gate is numbered the first time it's seen, like A2, and keeps that number. A runner that's gone for two weeks gives its number up. One that only came for a single job gives it up right away.
- Remote gates are the machines GitHub rents out. Jobs often go there when your own runners are busy or a project doesn't use them. Each job gets a new machine, so remote gates have no numbers, and they're only shown while a job is running.
- The sign shows the flight whose job is at the gate. Otherwise it says Open, Turning (getting ready for its next job), Held, or Missing. When a job ends, it says Cleared, Failed or Stopped for 12 seconds, unless the next job is already there.
- The plane itself stays in the air. It can have jobs at several gates at once, and it lands when its work is done.
- A runner that is replaced after each job comes back under a new name. If only the ending changes, like `box-01-3fa9c2`, it keeps its gate. It counts as missing after three minutes away, if it had been around for at least an hour.
- A job is matched to its plane by its pull request, its branch, or the commit it was merged as. Without a plane, the sign shows the pull request, or just Working.
- Waiting for a gate is every job that has no runner yet. It goes by each job, so a run that has started can still have jobs in it. A job that waits for a person or for another run isn't in it.
- Runs with no jobs yet are listed apart, once they're a minute old. They wait for GitHub, a person or another run, not for a gate.
- Needs attention: a missing gate, a concourse whose first job has waited five minutes, a job that has waited two minutes for a kind of runner nobody has, and a gate that's delayed. Delayed is twice what 9 in 10 of the job's past runs took and at least five minutes over the middle one, once it has worked five times.
- The last 24 hours start on the hour, so the last bar is the hour you're in. Cancelled jobs aren't counted as done, but they do count as busy. If gates are added or taken away, each hour is measured against the gates there were then. The wait runs from when a job was created to when a runner took it.
- It asks GitHub every 20 seconds about projects with something going on, and less often about the rest. An answer that hasn't changed is free. It stops when 300 requests of the hourly limit are left.
- Jobs are kept for three weeks in the `job` table.

**The key.** GitHub only shows an organization's list of runners to an admin, and what `gh` has usually isn't enough. Without a key, a runner shows up only while it's on a job or after it had one that day. To see the open and missing ones too, [make a fine-grained token](https://github.com/settings/personal-access-tokens/new) with the organization as its owner and one permission: **Organization > Self-hosted runners > Read-only**. Then, on the tower:

```
(umask 077; cat > ~/.config/meistermoto/runners.key)
```

Paste it, press Enter and Ctrl+D. It's picked up within seconds. It's only used for the list of runners, and the page never gets it. CTC tells you two weeks before it runs out.

**Names.** Groups go by their names on GitHub. To give one another name, add it to `config.json` and restart the tower: `"crews": {"Default": "Main"}`.

**Held gates.** If the computer your runners live on sometimes holds them back on purpose, it can say so, and those gates show Held instead of Missing. Add it to `config.json` and restart the tower: `"hold": {"host": "my-host", "ask": "runners", "runner": "box-"}`. While a gate whose runner's name starts with `box-` is away, CTC runs `ssh my-host runners` every 20 seconds and looks for one line, like `PR_CAPACITY slots=8 held=04,07 at=1798742219`. That means `box-04` and `box-07` are held, as of that time in Unix seconds. With none held it's `held=none`. An answer older than two minutes, or none at all, changes nothing. A runner that's back on GitHub is never shown as held.

## Tests

```
npm test                         # the rules, the session records, changed files and setup. Needs nothing installed
npm ci && npx playwright install chromium
npm run test:page                # private copies of the tower, used like a person would
```

These need a machine with your own history on it:

```
python3 test/reporter.py         # the real reporter on a small copy of your T3 Code records
python3 test/replay.py           # the rules against your real T3 Code history
python3 test/day.py 24           # the running tower against T3 Code, for a day
node test/score.mjs              # how good the ETAs have been
node test/clash-score.mjs        # how the collision warnings have done
```

## Project docs

- [Changelog](CHANGELOG.md) — release history and notable changes
- [Contributing](CONTRIBUTING.md) — how to report issues and contribute changes
- [Code quality](CODE_QUALITY.md) — verification standards and quality gates
- [Security](SECURITY.md) — security model and vulnerability reporting

## License

[MIT](LICENSE)
