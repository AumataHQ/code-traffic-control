# Changelog

All notable changes to Code Traffic Control (CTC) are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.3.0] - 2027-01-02

### Added

- **Airspeed evidence and age:** Airspeed readings now carry their measurement time and basis from the reporter through the tower to the scope, flight details and departure board. The display shows each reading's age, marks only a fresh live-stream reading as **Live**, and expires stream readings after 15 seconds and other timed readings after two minutes. Future-dated and expired readings are rejected instead of being shown as current, and untimed readings from older reporters are labelled `age unknown`.

### Changed

- **Measured output versus approximate reply throughput:** Rates timed from measured output (the output stream, visible output, or first to last token) are shown plainly, while estimates over the last reply, recent replies or the whole turn are marked with `≈`. Verified tool and test intervals are excluded from the estimates. When a tool or test blocks output, the flight shows `0 tok/s` with that reason alongside its last timed reading and its age; waiting for a person shows `0 tok/s (waiting)`.
- **Smoother relative plane motion:** Building planes move at a pace that follows their own airspeed reading, eased when the reading changes and scaled by screen distance, and faster planes pass slower ones through nearby lanes instead of bunching up. A plane without a usable reading uses the average pace of the measured planes for movement only, without inventing a displayed reading. The scope still keeps planes still when the device requests reduced motion.

### Fixed

- **Missing airspeed estimates stay missing:** A flight with no matched provider clocks and output counters, an older reporter, or an ambiguous, stale or implausible possible reading now shows **Not known** (or **No reading** when quiet) instead of a stale value or a misleading zero, and waiting and landed flights keep their explicit zero after a previous reading expires.

## [1.2.0] - 2027-01-02

### Added

- **On-demand and periodic usage checks:** Adds a **Refresh** control in **Fuel** and automatic tower checks every ten minutes even when no browser page is open, sharing an active check across viewers. Reporters pick up requests on their usual heartbeat to query Antigravity and reread local Claude Code and Codex records, while optional local Muse and Grok Build checks run read-only when configured on the tower. Not every provider supports live refresh and local records may remain unchanged until an account is used again; **Last read** keeps each provider's actual observation time (per window when readings differ) and never advances on retries, cache reads or failed checks.
- **Per-browser dashboard time zone:** Lets each browser choose **Automatic** (device default), **UTC** or another supported time zone from the header clock. The preference stays local to that browser and updates displayed times, day boundaries for today's flights (including daylight saving transitions) and aged Fuel plan-worth dates while leaving elapsed durations and subscription windows unchanged.

### Changed

- **Multi-station Emergent.FM header radio tuner:** Expands the optional header radio into a six-station Emergent.FM tuner (**Lo-fi hip hop**, **Chillhop**, **Chillstep and downtempo**, **Ambient**, **Neoclassical piano** and **Christmas lo-fi**) with volume and mute controls, keyboard navigation, per-browser station and volume persistence, continuous playback across views and clean stop/retry handling on stream errors or offline events. Playback stays off by default with no autoplay on reload and no remote audio requested until **Play** is pressed.

### Security

- Updated the dashboard Content Security Policy `media-src` directive to allow only the six specific `https://stream.emergent.fm/` channel stream URLs while keeping `connect-src` restricted to `'self'`.

## [1.1.1] - 2027-01-02

### Added

- Added a code of conduct and guidance on finding reviewers and recording independent review evidence.
- Added CI checks for Node.js 22.13.0 and Python 3.9 and enabled weekly Dependabot checks for Ruff.

### Changed

- Clarified how to install, update and remove the Linux tower, additional reporters and optional usage collectors. Documented which Fuel readings come from local quota data.
- Updated Playwright from 1.65.1 to 1.66.1 for browser tests.

### Fixed

- The Linux setup test now waits for services in both temporary homes to exit before deleting test data.

## [1.1.0] - 2027-01-02

### Added

- **Since you left (Briefing):** Tracks open questions, shared failures, and state changes since each browser's last visit, with per-browser markers, snoozes, and bounded history (`briefing.js`, `docs/briefing.md`).
- **Clearance:** Explains per-PR readiness blockers and displays local test freshness separately from CI checks (`clearance.js`, `docs/clearance.md`).
- **After landing:** Follows post-merge checks, deployments, reverts, and recoveries on landed flights (`after.js`, `docs/after.md`).
- **Weather:** Groups repeated check failures, long shared runner queues, and optional public provider status summaries in Terminal (`weather.js`, `docs/weather.md`).
- **Flight crew:** Displays helper counts, parent/child flight lineage, explicit waits, and repeated failures without double-counting attached flights (`helpers.js`, `docs/crew.md`).
- **Lost luggage and opt-in cleanup:** Flags local uncommitted or unmerged work left behind after a run ends, distinguishes pending handoffs, and supports optional cleanup requests for single or all ready items (`luggage.js`, `cleanup.js`, `docs/luggage.md`).
- **Coordinator preflight:** Adds a read-only CLI and stdio overlap check comparing planned edits against active flights, open PRs, and local commits (`preflight.js`, `preflight-git.js`, `preflight-snapshot.js`, `docs/preflight.md`).
- **Airspeed and elevation:** Estimates live output speed (tokens per second, with measurement basis) and branch size elevation (changed lines, excluding lock and generated files) on the radar and flight details across Claude Code, Codex, OpenCode, and provider session records (`reporter.py`, `web/app.js`).
- **Usage collector and plan valuation:** Collects local token usage from Claude Code and Codex logs, estimates full-plan API value in Fuel, exports local JSON summaries (`node usage-summary.js`), keeps quota pools separate, supports optional local quota gauges and cached limit sampling, and allows optional private plan-price overrides (`usage.py`, `usage-store.js`, `usage-meter.js`, `usage-rates.js`, `usage-value.js`, `usage-summary.js`, `usage-limits.py`, `fuel-local.js`, `install-usage.sh`, `docs/usage.md`, `docs/usage-limits.md`, `docs/usage-provider-records.md`).
- **Held gates:** Optional SSH check for runner hosts that intentionally hold gates back, showing `Held` instead of `Missing` in Terminal (`held.js`).
- **Optional Emergent.FM header radio:** Adds an optional ambient radio stream toggle in the dashboard header (`web/app.js`, `web/page.html`, `web/style.css`).
- **In-place dashboard explanations:** Adds contextual explanations for Weather, Lost luggage, and other dashboard labels.
- **Public release documentation and automation:** Adds README status badges and links to project policies, `CHANGELOG.md`, and `.github/workflows/release.yml` for tag-triggered GitHub Releases.

### Changed

- **Compact persistent quota gauges:** Persists usage bars and renders provider quota gauges in a compact layout with separate quota pools.
- **Multi-PR flight tracking:** Follows the pull request whose checks are actively running and preserves open pull requests when a run is cut short and resumed.
- **Modular flight data and test discovery:** Splits flight data and panel templates into sections and auto-discovers test suites in `test/run.js`.

### Fixed

- Queued follow-up messages no longer overwrite an active plane's working state or writer attribution.
- Landed flights stay off the Checks ring and live arrivals are counted immediately without double-counting attached flights.
- Usage readings remain accurate across system clock jumps.
- Verified workflow triggers are recovered for jobs cached before upgrades.
- Radar redraws cleanly after zero-width layouts, and mobile header navigation stays clear of the radio control and double-digit badges.

### Security

- Restricted the dashboard Content Security Policy `media-src` directive to permit only the Emergent.FM station stream.
- Failed closed on local quota refresh errors and rejected ambiguous local label maps.
- Added tag-triggered GitHub Release publishing that requires a strict stable semver tag, matching `package.json` version, verified `main` commit with a passing `ci.yml` `Quality gate`, and executes no untrusted repository code with a write token.

## [1.0.0] - 2026-12-31

### Added

- Initial public release of Code Traffic Control (CTC): live radar scope and wall display, split-flap departure board, callsigns, ETAs, remote answering, file collision warnings, subscription fuel gauges, and Terminal runner gate tracking.

[1.3.0]: https://github.com/AumataHQ/code-traffic-control/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/AumataHQ/code-traffic-control/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/AumataHQ/code-traffic-control/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/AumataHQ/code-traffic-control/compare/dea4a0c...v1.1.0
[1.0.0]: https://github.com/AumataHQ/code-traffic-control/commit/dea4a0c
