#!/bin/sh
# Starts the CTC (Code Traffic Control) reporter on this machine. It reads what the agents here are doing, and passes on answers you give in the tower.
# To remove it:  systemctl --user disable --now meistermoto-reporter && rm -r ~/.local/share/meistermoto-reporter
set -eu
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
found=; for d in "${T3CODE_HOME:-$HOME/.t3}" "$HOME"/.claude*/projects "$HOME"/.codex*/sessions; do [ -d "$d" ] && found=1; done
[ "$found" ] || { echo "There's no T3 Code, Claude Code or Codex here yet. Run this as the person who runs the agents." >&2; exit 1; }
command -v systemctl >/dev/null || { echo "This needs Linux with systemd." >&2; exit 1; }
command -v python3 >/dev/null || { echo "This needs python3." >&2; exit 1; }
dir="$HOME/.local/share/meistermoto-reporter"; unit="$HOME/.config/systemd/user/meistermoto-reporter.service"
mkdir -p "$dir" "$(dirname "$unit")"
curl -fsS "@TOWER@/reporter.py" -o "$dir/reporter.py.new"
python3 -I "$dir/reporter.py.new" --once | grep '^ "ok": true' >/dev/null || { echo "It couldn't read the agents' records, so nothing was started." >&2; exit 1; }
mv "$dir/reporter.py.new" "$dir/reporter.py"
cat > "$unit" <<UNIT
[Unit]
Description=CTC reporter
[Service]
Environment=MEISTERMOTO_TOWER=@TOWER@
Environment=T3CODE_HOME=${T3CODE_HOME:-$HOME/.t3}
ExecStart=$(command -v python3) -I $dir/reporter.py
Restart=always
RestartSec=10
Nice=10
MemoryMax=600M
[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable -q meistermoto-reporter
systemctl --user restart meistermoto-reporter
[ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" = yes ] || echo "Note: it stops when you log out. To keep it running: loginctl enable-linger"
sleep 3
if systemctl --user is-active -q meistermoto-reporter; then echo "Done. $(hostname) is reporting to the tower."
else echo "It was installed but isn't running. See: journalctl --user -u meistermoto-reporter -n 20" >&2; exit 1; fi
