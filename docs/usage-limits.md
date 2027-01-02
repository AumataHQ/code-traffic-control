# Usage limits refresh

A Linux `systemd --user` timer runs `/usr/bin/python3 -I ~/meistermoto/usage-limits.py` as a oneshot every minute. It reads only cached quota through `t3` in `~/.local/bin`, with `PATH` set to include that directory, `/usr/bin` and `/bin`, and writes `~/.local/share/meistermoto-usage/provider-bars.db`. It does not use the tower or open a network service.

The service allows 45 seconds, runs at `Nice=10` under `UMask=0077` and discards output, so failures appear only as a non-zero exit status. systemd skips a tick while a run is active, so runs never overlap.

## Install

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

## Check and run on demand

```sh
systemd-analyze --user verify ~/.config/systemd/user/meistermoto-limits.service ~/.config/systemd/user/meistermoto-limits.timer
systemctl --user list-timers meistermoto-limits.timer
systemctl --user status meistermoto-limits.service
systemctl --user start meistermoto-limits.service
systemctl --user show meistermoto-limits.service -p Result -p ExecMainStatus
ls -l ~/.local/share/meistermoto-usage/provider-bars.db
```

A good run reports `Result=success` and `ExecMainStatus=0`. `203/EXEC` means `/usr/bin/python3` is missing or not executable. A Python exit status such as 1 or 2 means the script failed or was not found, and `Result=timeout` means it exceeded 45 seconds. A failed refresh leaves the cache as it was and retries next minute.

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
