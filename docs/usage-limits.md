# Usage limits refresh

Open **Fuel** and choose **Refresh** to check subscription usage. The tower also checks every ten minutes, even with no open page. Simultaneous requests share the running check. **Last read** shows the provider’s observation time. A retry, cache read or failed check never advances it. Expired readings still disappear.

Reporters pick up the request on their usual heartbeat. They ask Antigravity for its allowance and reread the local Claude and Codex records. Those files can stay unchanged until the account is used again. Older reporters keep their usual schedule until updated.

## Local Muse and Grok Build checks

Fresh local checks run when the tower’s `MEISTERMOTO_FUEL_DIR` points at the collector’s own directory (`MEISTERMOTO_USAGE_DIR`, by default `~/.local/share/meistermoto-usage`) with a valid private `fuel-sources.json` map. A separate directory stays read-only. The tower needs the local `t3` command and a running T3 server. Each check uses a temporary read-only T3 session limited to 30 seconds, requests fresh limits over loopback and revokes the session. The collector reads the individual provider windows because the cached CLI summary can combine them.

For the mapped default Muse instance, if T3 supplies no new reading, the collector also runs `~/.local/bin/muse usage --json`. It uses that exact launcher because the system command named `muse` can be an audio sequencer. It uses the allowance’s `asOfMs` and requires valid session and weekly windows. A successful command with no allowance still counts as unavailable. No check starts a model turn, consumes a reset or changes Contributor mode. Only sanitized observations go into `provider-bars.db`. Neither the local account IDs nor their pseudonyms go to the browser.

## Optional cache importer

A Linux `systemd --user` timer runs `/usr/bin/python3 -I ~/meistermoto/usage-limits.py` as a oneshot every minute. It reads only cached quota through `t3` in `~/.local/bin`, with `PATH` set to include that directory, `/usr/bin` and `/bin`, and writes `~/.local/share/meistermoto-usage/provider-bars.db`. It does not use the tower or open a network service.

The service allows 45 seconds, runs at `Nice=10` under `UMask=0077` and discards output, so failures appear only as a non-zero exit status. systemd skips a tick while a run is active, so runs never overlap.

## Install the cache importer

Check that the script is at `~/meistermoto/usage-limits.py`, then run as yourself without `sudo`.

```sh
cd ~/meistermoto
ls -l usage-limits.py ops/meistermoto-limits.service ops/meistermoto-limits.timer
mkdir -p ~/.config/systemd/user
install -m 0644 ops/meistermoto-limits.service ops/meistermoto-limits.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now meistermoto-limits.timer
```

To update, repeat the copy, run `systemctl --user daemon-reload` and restart `meistermoto-limits.timer`.

## Check and run the cache importer on demand

```sh
systemd-analyze --user verify ~/.config/systemd/user/meistermoto-limits.service ~/.config/systemd/user/meistermoto-limits.timer
systemctl --user list-timers meistermoto-limits.timer
systemctl --user status meistermoto-limits.service
systemctl --user start meistermoto-limits.service
systemctl --user show meistermoto-limits.service -p Result -p ExecMainStatus
ls -l ~/.local/share/meistermoto-usage/provider-bars.db
```

A good run reports `Result=success` and `ExecMainStatus=0`. `203/EXEC` means `/usr/bin/python3` is missing or not executable. A Python exit status such as 1 or 2 means the script failed or was not found, and `Result=timeout` means it exceeded 45 seconds. The importer retries next minute after failure. Running the importer alone does not request new readings from providers.

## Stop, remove and protect history

```sh
systemctl --user stop meistermoto-limits.timer
systemctl --user disable --now meistermoto-limits.timer
rm -f ~/.config/systemd/user/meistermoto-limits.service ~/.config/systemd/user/meistermoto-limits.timer
systemctl --user daemon-reload
```

`stop` pauses the timer. `disable` also keeps it from starting at login. Removal does not delete `provider-bars.db`, which holds the refresh history and should be kept across pauses, updates and rollbacks. For a backup use the SQLite backup command rather than copying a live file.

```sh
umask 077
backup=$(mktemp "$HOME/meistermoto-usage-backup.XXXXXXXX") &&
python3 -I -c 'import sqlite3, sys; sqlite3.connect(sys.argv[1], uri=True).backup(sqlite3.connect(sys.argv[2]))' "file:$HOME/.local/share/meistermoto-usage/provider-bars.db?mode=ro" "$backup"
```

Keep `~/.local/share/meistermoto-usage` private with `chmod 700` if it already exists. Nothing here touches the tower's `usage.db` or settings.
