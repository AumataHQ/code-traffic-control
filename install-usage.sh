#!/bin/sh
# Install or update the separate CTC usage collector, as the user running the agents.
# Before removal let all three queues drain while the collector is running.
# Check for zero pending reports with
#   sqlite3 -readonly ~/.local/share/meistermoto-usage/usage.db 'select (select count(*) from outbox)+(select count(*) from pending)+(select count(*) from opening)'
# Remove on Linux
#   systemctl --user disable --now meistermoto-usage
#   rm ~/.config/systemd/user/meistermoto-usage.service
#   systemctl --user daemon-reload
# Remove on macOS
#   launchctl bootout "gui/$(id -u)/meistermoto-usage"
#   rm ~/Library/LaunchAgents/meistermoto-usage.plist
# Then, on either system
#   rm -r ~/.local/share/meistermoto-usage
set -eu
umask 077
os=$(uname -s)
case "$os" in
    Linux) command -v systemctl >/dev/null ;;
    Darwin) command -v launchctl >/dev/null ;;
    *) echo "Requires Linux with systemd or macOS." >&2; exit 1 ;;
esac
python=$(command -v python3) || { echo "Requires Python 3.9 or newer." >&2; exit 1; }
"$python" -I -c 'import sys; sys.exit(sys.version_info < (3, 9))' || {
    echo "Requires Python 3.9 or newer." >&2; exit 1
}
dir="$HOME/.local/share/meistermoto-usage"
mkdir -p "$dir"
chmod 700 "$dir"
tmp=$(mktemp -d "$dir/check.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
curl -fsS "@TOWER@/usage.py" -o "$tmp/usage.py"
# Smoke-test the download with an empty home, even on multi-GB installations.
HOME="$tmp" T3CODE_HOME="$tmp" CODEX_HOME= CLAUDE_CONFIG_DIR= \
    "$python" -I "$tmp/usage.py" --once > "$tmp/result"
"$python" -I -c 'import json,sys
report = json.load(sys.stdin)
sys.exit(any(report[k] != 0 for k in ("files", "rows", "bars", "errors")))' < "$tmp/result"
export MEISTERMOTO_TOWER="@TOWER@"
export T3CODE_HOME="${T3CODE_HOME:-$HOME/.t3}"
if [ "$os" = Linux ]; then
    export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
    unit="$HOME/.config/systemd/user/meistermoto-usage.service"
    sed 's/%/%%/g' > "$tmp/job" <<UNIT
[Unit]
Description=CTC usage collector
[Service]
Environment="MEISTERMOTO_TOWER=$MEISTERMOTO_TOWER"
Environment="T3CODE_HOME=$T3CODE_HOME"
Environment="CLAUDE_CONFIG_DIR=${CLAUDE_CONFIG_DIR:-}"
Environment="CODEX_HOME=${CODEX_HOME:-}"
ExecStart="$python" -I "$dir/usage.py"
Restart=always
RestartSec=10
Nice=19
IOSchedulingClass=idle
MemoryMax=192M
UMask=0077
[Install]
WantedBy=default.target
UNIT
else
    unit="$HOME/Library/LaunchAgents/meistermoto-usage.plist"
    "$python" -I - "$python" "$dir/usage.py" > "$tmp/job" <<'PY'
import os, plistlib, sys
env = {k: os.environ[k] for k in ("MEISTERMOTO_TOWER", "T3CODE_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME")
       if os.environ.get(k)}
plistlib.dump(dict(Label="meistermoto-usage", ProgramArguments=[sys.argv[1], "-I", sys.argv[2]],
                   EnvironmentVariables=env, RunAtLoad=True, KeepAlive=True, Nice=19,
                   ProcessType="Background", LowPriorityIO=True, ThrottleInterval=10), sys.stdout.buffer)
PY
    domain="gui/$(id -u)"
fi

stop_agent() {
    launchctl bootout "$domain/meistermoto-usage" 2>/dev/null || :
    for attempt in 1 2 3 4 5 6 7 8 9 10; do
        launchctl print "$domain/meistermoto-usage" >/dev/null 2>&1 || return 0
        sleep 1
    done
    return 1
}

collector_pid() {
    if [ "$os" = Linux ]; then
        systemctl --user is-active -q meistermoto-usage || return 1
        systemctl --user show -p MainPID --value meistermoto-usage
    else
        launchctl print "$domain/meistermoto-usage" | awk '$1=="pid" && $2=="=" {print $3; exit}'
    fi
}

old_unreachable() {
    # Try just an empty heartbeat using the previous code and a disposable
    # database. Even a rejection proves the old version can reach the tower.
    "$python" -I - "$tmp/old-script" 2>/dev/null <<'PY'
import runpy, sys, urllib.error
old = runpy.run_path(sys.argv[1])
sender = old["Sender"](old["open_db"](None))
request = sender.opener.open
def check(*args, **kwargs):
    try:
        return request(*args, **kwargs)
    except urllib.error.HTTPError:
        raise
    except OSError:
        sys.exit(0)
sender.opener.open = check
sender.send(0)
sys.exit(1)
PY
}

start_collector() {
    rm -f "$dir/contact" || return 1
    if [ "$os" = Linux ]; then
        systemctl --user daemon-reload || return 1
        systemctl --user enable -q meistermoto-usage || return 1
        systemctl --user restart meistermoto-usage || return 1
    else
        stop_agent || return 1
        for attempt in 1 2 3 4 5; do
            launchctl bootstrap "$domain" "$unit" && break
            [ "$attempt" != 5 ] || return 1
            sleep 1
        done
    fi
    sleep 1
    pid=$(collector_pid) || return 1
    [ "${pid:-0}" -gt 0 ] || return 1
    sleep 8
    [ "$(collector_pid)" = "$pid" ] || return 1
    [ "$1" != restore ] || return 0
    # Allow a full upload timeout and a retry on a slow link. Don't mistake
    # a successful smoke test, a stale marker or an HTTP error for a commit.
    remaining=55
    while [ "$remaining" -gt 0 ]; do
        status=$(cat "$dir/contact" 2>/dev/null || :)
        [ "$status" != "$pid ok" ] || return 0
        if [ "$status" = "$pid offline" ] && [ -f "$tmp/old-script" ]; then
            if old_unreachable; then
                [ "$(collector_pid)" = "$pid" ] || return 1
                echo "Neither version could reach the tower. Keeping the new collector unverified." >&2
                verified=no
                return 0
            fi
            return 1
        fi
        sleep 1
        [ "$(collector_pid)" = "$pid" ] || return 1
        remaining=$((remaining - 1))
    done
    return 1
}

verified=yes
mkdir -p "$(dirname "$unit")"
if [ -f "$unit" ]; then cp "$unit" "$tmp/old-job"; fi
if [ -f "$dir/usage.py" ]; then cp "$dir/usage.py" "$tmp/old-script"; fi
if ! cp "$tmp/job" "$unit" || ! mv "$tmp/usage.py" "$dir/usage.py" || ! start_collector check; then
    if [ "$os" = Linux ]; then
        systemctl --user disable --now meistermoto-usage || :
    else
        stop_agent || :
    fi
    if [ -f "$tmp/old-job" ]; then cp "$tmp/old-job" "$unit"; else rm -f "$unit"; fi
    if [ -f "$tmp/old-script" ]; then mv "$tmp/old-script" "$dir/usage.py"; else rm -f "$dir/usage.py"; fi
    if [ -f "$unit" ] && [ -f "$dir/usage.py" ]; then
        start_collector restore || echo "The previous version was restored but did not start." >&2
    fi
    echo "Collector update failed." >&2
    exit 1
fi
if [ -f "$tmp/old-script" ] && [ ! -f "$dir/unverified" ]; then
    mv "$tmp/old-script" "$dir/usage.py.previous"
fi
if [ "$verified" = no ]; then
    touch "$dir/unverified"
    exit 0
fi
rm -f "$dir/unverified"
if [ "$os" = Linux ] && [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != yes ]; then
    echo "The collector stops at logout. To keep it running, use loginctl enable-linger."
fi
echo "CTC usage collector installed."
