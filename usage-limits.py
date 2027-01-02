"""Provider quota bars from `t3 usage limits` -> private SQLite store.

Run: python3 -I usage-limits.py            (one collection)
     MEISTERMOTO_USAGE_DIR=/dir python3 -I usage-limits.py

By default it runs the local `t3 usage limits` CLI once (bounded time and input,
stderr discarded) and records only sanitized observations of the cached account
limits. The tower uses --fresh after requesting new limits. For a mapped
default Muse instance it also checks the local allowance if T3 has no fresh
reading for that instance. No model turns, settings changes or quota resets.

Privacy: every observation row carries source_pseudonym = first 20 hex of
SHA-256("ctc.usage-limits.v1\\0" + driver + "\\0" + t3 account id). Nothing else
about the account is kept: no id, email, path, name, plan, label, notice or error
text. Display text, titles, notices, quota sources and errors are never read.

The store directory and database file are kept at mode 0700 and 0600. Only
those two fixed names are tightened; symlinks and unrelated paths are refused.

Exit status: 0 when the read succeeded (fresh mode needs usable bars), nonzero
when `t3 usage limits` is missing, times out, fails, emits too much output, or
emits invalid JSON. Either way the only stdout is one fixed counter line.
"""
import datetime
import hashlib
import json
import math
import os
import re
import signal
import sqlite3
import stat
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path

DB_NAME = "provider-bars.db"
DEFAULT_DIR = "~/.local/share/meistermoto-usage"
DRIVERS = ("muse", "cursor")
DRIVER_POOLS = {"muse": ("session", "weekly"), "cursor": ("apiPercentUsed", "autoPercentUsed", "totalPercentUsed")}
POOLS = DRIVER_POOLS["muse"] + DRIVER_POOLS["cursor"]
PSEUDONYM_DOMAIN = "ctc.usage-limits.v1"
PSEUDONYM_HEX = 20
MAX_PERCENT = 100.0
CLI_TIMEOUT_SECS = 25
CLI_MAX_BYTES = 4 * 1024 * 1024


SCHEMA = """
CREATE TABLE IF NOT EXISTS observations (
  source_pseudonym   TEXT    NOT NULL,
  driver             TEXT    NOT NULL CHECK (driver IN ('muse', 'cursor')),
  pool               TEXT    NOT NULL CHECK (pool IN ('session', 'weekly', 'apiPercentUsed', 'autoPercentUsed', 'totalPercentUsed')),
  used_percent       REAL    NOT NULL CHECK (used_percent >= 0 AND used_percent <= 100),
  checked_at         INTEGER NOT NULL,
  resets_at          INTEGER,
  window_duration_mins INTEGER,
  observed_at        INTEGER NOT NULL,
  PRIMARY KEY (source_pseudonym, driver, pool, checked_at)
) WITHOUT ROWID
"""
TABLE = "observations"

_EPOCH = datetime.datetime(1970, 1, 1)
# UTC instants outside year 1..9999 (or SQLite's 64-bit millisecond range) are
# out of bounds; the bounds are the year-1 and year-9999 edges in microseconds.
_MIN_UTC_US = -62135596800_000_000
_MAX_UTC_US = 253402300799_999_999
_STAMP = re.compile(
    r"^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})$")


class CliError(Exception):
    """The local `t3 usage limits` read did not produce usable JSON."""


def utc_ms(stamp):
    """ISO-8601 timestamp with a zone -> UTC milliseconds (int), or None if invalid."""
    if not isinstance(stamp, str):
        return None
    match = _STAMP.match(stamp.strip())
    if not match:
        return None
    year, month, day, hour, minute, second, fraction, zone = match.groups()
    try:
        naive = datetime.datetime(int(year), int(month), int(day), int(hour), int(minute), int(second),
                                  int((fraction or "0")[:6].ljust(6, "0")), tzinfo=datetime.timezone.utc)
        if zone == "Z":
            offset_minutes = 0
        else:
            sign = -1 if zone[0] == "-" else 1
            digits = zone[1:].replace(":", "")
            hours, minutes = int(digits[:2]), int(digits[2:])
            if hours > 23 or minutes > 59:
                return None
            offset_minutes = sign * (hours * 60 + minutes)
        # Subtracting the offset at the edge of the datetime range raises
        # OverflowError; compute it in integers, then range-check explicitly.
        delta_days = (naive.date() - _EPOCH.date()).days
        delta_seconds = delta_days * 86400 + naive.hour * 3600 + naive.minute * 60 + naive.second
        delta_us = (delta_seconds - offset_minutes * 60) * 1_000_000 + naive.microsecond
        if delta_us < _MIN_UTC_US or delta_us > _MAX_UTC_US:
            return None
    except (ValueError, OverflowError):
        return None
    ms = delta_us // 1000
    if fraction and len(fraction) > 3 and int(fraction[3]) >= 5:
        ms += 1
    return ms


def pseudonym(account_id, driver):
    if not isinstance(account_id, str) or not account_id or not isinstance(driver, str) or not driver:
        return None
    # domain \0 driver \0 account id, then truncated; driver before id keeps a
    # stable pseudonym when the same account id appears under another driver.
    parts = (PSEUDONYM_DOMAIN.encode(), driver.encode("utf-8"), account_id.encode("utf-8"))
    digest = hashlib.sha256()
    for index, part in enumerate(parts):
        if index:
            digest.update(b"\0")
        digest.update(part)
    digest = digest.hexdigest()[:PSEUDONYM_HEX]
    return digest or None


def used_percent(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        # A huge JSON integer (e.g. 400 digits) overflows float conversion.
        value = float(value)
    except (OverflowError, ValueError, TypeError):
        return None
    if not math.isfinite(value) or value < 0 or value > MAX_PERCENT:
        return None
    return value


def duration_mins(value):
    """Positive whole minutes; integral floats such as 10080.0 are accepted, booleans are not."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float):
        if not math.isfinite(value) or not value.is_integer() or value > 10 ** 9:
            return None
        value = int(value)
    # Integers are compared before any conversion, so a 400-digit JSON integer
    # is simply out of bounds rather than an overflow.
    return value if 0 < value <= 10 ** 9 else None


def observations_from_limits(limits, driver, source, now_ms=None):
    """Yield sanitized observation tuples from one account's `limits` object.

    Only `accounts[].limits` is authoritative (checkedAt and windows). Caller
    supplied readAt is deliberately never consulted. A window keeps its fixed
    pool id; its `kind` and label never rename or merge a pool, so two different
    pools with equal percentages (or an unusual kind for a window) stay apart.
    """
    if not isinstance(limits, dict) or limits.get("unavailable"):
        return
    checked_at = utc_ms(limits.get("checkedAt"))
    if checked_at is None:
        return
    windows = limits.get("windows")
    if not isinstance(windows, list):
        return
    if now_ms is None:
        now_ms = int(time.time() * 1000)
    for window in windows:
        # One bad window is skipped locally; the other valid windows survive.
        try:
            if not isinstance(window, dict):
                continue
            pool = window.get("id")
            if pool not in DRIVER_POOLS.get(driver, ()):
                continue
            percent = used_percent(window.get("usedPercent"))
            if percent is None:
                continue
            resets_at = None
            if "resetsAt" in window and window["resetsAt"] is not None:
                resets_at = utc_ms(window["resetsAt"])
                if resets_at is None:
                    continue
            # Duration is metadata: a missing/garbled duration never blocks the bar
            # and never overrides the fixed pool id or kind.
            mins = duration_mins(window.get("windowDurationMins"))
        except (OverflowError, ValueError, TypeError):
            continue
        yield (source, driver, pool, percent, checked_at, resets_at, mins, now_ms)


def observations_from_payload(payload, now_ms=None):
    """Rows from the decoded JSON of `t3 usage limits` (or any same-shaped object)."""
    rows = []
    if not isinstance(payload, dict):
        return rows
    accounts = payload.get("accounts")
    if not isinstance(accounts, list):
        return rows
    for account in accounts:
        try:
            if not isinstance(account, dict):
                continue
            driver = account.get("driver")
            if driver not in DRIVERS:
                continue
            source = pseudonym(account.get("id"), driver)
            if source is None:
                continue
            rows.extend(observations_from_limits(account.get("limits"), driver, source, now_ms))
        except (OverflowError, ValueError, TypeError):
            continue
    return rows


@contextmanager
def private_umask():
    """Temporarily force 0700/0600 on every file and directory created inside."""
    old = os.umask(0o077)
    try:
        yield
    finally:
        os.umask(old)


def _private_path_target(path, want_dir):
    """Refuse symlinks and non-regular targets; return True when the path exists."""
    try:
        info = os.lstat(path)
    except FileNotFoundError:
        return False
    if stat.S_ISLNK(info.st_mode):
        raise OSError("refusing symlink")
    if want_dir:
        if not stat.S_ISDIR(info.st_mode):
            raise OSError("store parent is not a directory")
    elif not stat.S_ISREG(info.st_mode):
        raise OSError("store path is not a regular file")
    return True


def _tighten(path, mode):
    """chmod only our own fixed-name directory/file, and only when it is not already tight."""
    info = os.lstat(path)
    if stat.S_ISLNK(info.st_mode):
        raise OSError("refusing symlink")
    if stat.S_IMODE(info.st_mode) != mode:
        os.chmod(path, mode)


def open_store(db_path):
    """Open (creating if needed) the private store.

    The directory and database are our own fixed names. An existing directory
    or file with permissions looser than 0700/0600 is tightened, but only after
    confirming neither is a symlink and the directory is a real directory.
    """
    db_path = Path(db_path)
    parent = db_path.parent
    with private_umask():
        if _private_path_target(db_path, want_dir=False):
            # The file exists: validate it and its parent before touching either.
            _private_path_target(parent, want_dir=True)
        if not parent.exists():
            os.makedirs(parent, mode=0o700, exist_ok=True)
        _private_path_target(parent, want_dir=True)
        _tighten(parent, 0o700)
        conn = sqlite3.connect(str(db_path), timeout=5)
        try:
            _private_path_target(db_path, want_dir=False)
            conn.execute(SCHEMA)
            try:
                conn.execute("PRAGMA journal_mode=DELETE")  # no -wal/-shm side files left behind
            except sqlite3.Error:
                pass
            conn.commit()
            _tighten(db_path, 0o600)
        except (sqlite3.Error, OSError):
            conn.close()
            raise
    return conn


def store_rows(conn, rows):
    """Insert only unseen (source, driver, pool, checkedAt) observations; returns (added, duplicate)."""
    before = conn.total_changes
    conn.executemany(
        f"INSERT OR IGNORE INTO {TABLE} "
        "(source_pseudonym, driver, pool, used_percent, checked_at, resets_at, window_duration_mins, observed_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)", rows)
    conn.commit()
    added = conn.total_changes - before
    return added, len(rows) - added


def read_json(cmd, env=None):
    """Run a quota command with bounded time, input and no diagnostic output."""
    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                                env=env if env is not None else os.environ.copy(), start_new_session=True)
    except (OSError, ValueError):
        raise CliError("cli unavailable")
    chunks, size, deadline = [], 0, time.monotonic() + CLI_TIMEOUT_SECS

    def kill_tree():
        # start_new_session makes the child its own session and process group
        # leader. When the child exited before the kill (e.g. into the drain
        # path) its pid may be reused, so never signal a group we no longer own.
        if proc.poll() is not None:
            return
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except (OSError, ProcessLookupError):
            pass
        try:
            proc.kill()
        except OSError:
            pass

    # Bounded input: the main thread polls the non-blocking pipe itself with
    # time.sleep, reading at most CLI_MAX_BYTES and stopping at the wall-clock
    # deadline. No helper thread is needed, so nothing can outlive the run, and
    # a silent or flooding child cannot block collection: it is killed with its
    # whole process group.
    def take() -> bool:
        """Read what is ready without blocking; True when more data may follow."""
        nonlocal size
        while True:
            try:
                chunk = os.read(proc.stdout.fileno(), 1 << 20)
            except BlockingIOError:
                return True
            if not chunk:
                return False
            chunks.append(chunk)
            size += len(chunk)
            if size > CLI_MAX_BYTES:
                raise CliError("too much output")

    try:
        os.set_blocking(proc.stdout.fileno(), False)
        while True:
            # Drain everything currently ready, so a flooding child hits the
            # byte cap at once instead of one read per sleep tick.
            if time.monotonic() > deadline:
                raise CliError("timeout")
            if not take():
                break
            if proc.poll() is not None:
                # The child has exited and closed its write end; drain the
                # buffered tail (take stops at EOF or byte cap).
                take()
                break
            time.sleep(0.02)
        if proc.poll() is not None and proc.returncode not in (0, None):
            raise CliError("nonzero exit")
        returncode = proc.wait(timeout=max(0.0, deadline - time.monotonic()))
        if returncode != 0:
            raise CliError("nonzero exit")
    except CliError:
        raise
    except (TimeoutError, OSError, subprocess.TimeoutExpired):
        raise CliError("cli failed")
    finally:
        try:
            proc.stdout.close()
        except Exception:
            pass
        if proc.poll() is None:
            kill_tree()
            try:
                proc.wait(timeout=1)
            except subprocess.TimeoutExpired:
                pass
    raw = b"".join(chunks)
    try:
        payload = json.loads(raw.decode("utf-8"), parse_constant=lambda _: None)
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise CliError("invalid json")
    return payload


def read_limits(env=None):
    payload = read_json(["t3", "usage", "limits"], env)
    if not isinstance(payload, dict) or not isinstance(payload.get("accounts"), list):
        raise CliError("missing accounts list")
    return payload


def muse_rows(data, source, since, now):
    """A successful quota response has its own observation time, even at 0%."""
    if not isinstance(data, dict) or type(data.get("schemaVersion")) is not int or data["schemaVersion"] != 1:
        return []
    allowance = data.get("allowance")
    checked = allowance.get("asOfMs") if isinstance(allowance, dict) else None
    if type(checked) is not int or not since <= checked <= now:
        return []
    rows = []
    for key, pool, mins in (("window", "session", 300), ("weekly", "weekly", 10080)):
        block = allowance.get(key)
        if not isinstance(block, dict):
            return []
        used, reset = used_percent(block.get("usedPercent")), block.get("resetsAtMs")
        if used is None or type(reset) is not int or not now < reset <= _MAX_UTC_US // 1000:
            return []
        rows.append((source, "muse", pool, used, checked, reset, mins, now))
    return rows


def fresh_rows(since, request):
    home = Path(os.environ.get("T3CODE_HOME") or "~/.t3").expanduser()
    try:
        env_id = (home / "userdata/environment-id").read_text().strip()
    except (OSError, UnicodeError):
        env_id = ""
    native = request["providers"]
    accounts = [{"driver": p["driver"], "id": env_id + ":" + p["instanceId"], "limits": p["limits"]}
                for p in native if env_id and p.get("instanceId")]
    try:
        rows = observations_from_payload({"accounts": accounts} if accounts else read_limits())
    except CliError:
        rows = []
    # An invocation time, readAt, or a successful cache read is never proof
    # of a new observation. Do not import future, stale or expired readings.
    now = int(time.time() * 1000)
    rows = [r for r in rows if since <= r[4] <= now and (r[5] is None or r[5] > now) and r[6]]
    if request.get("muse"):
        try:
            # Only the default local instance can be identified by the local
            # CLI. Never assign its result to an arbitrary mapped account.
            source = pseudonym(env_id + ":muse", "muse")
            have = {r[2] for r in rows if r[0] == source and r[1] == "muse"}
            if env_id and request["muse"] == source and not set(DRIVER_POOLS["muse"]).issubset(have):
                # The tower's PATH can put the unrelated MusE audio sequencer
                # ahead of the user-local Muse Code launcher. Never run it.
                launcher = str(Path.home() / ".local/bin/muse")
                data = read_json([launcher, "usage", "--json"], dict(os.environ, MUSE_NO_AUTO_UPDATE="1", MUSE_LOGIN="0"))
                rows.extend(r for r in muse_rows(data, source, since, int(time.time() * 1000)) if r[2] not in have)
        except (CliError, OSError, UnicodeError):
            pass
    return rows


def store_path(env=None):
    env = os.environ if env is None else env
    base = env.get("MEISTERMOTO_USAGE_DIR")
    if base is None or not str(base).strip():
        base = DEFAULT_DIR
    return Path(base).expanduser() / DB_NAME


def collect(db_path, payload):
    return save(db_path, observations_from_payload(payload))


def save(db_path, rows):
    conn = open_store(db_path)
    try:
        added, seen = store_rows(conn, rows)
    finally:
        conn.close()
    return added, seen


def main():
    sys.dont_write_bytecode = True
    rejected = "limits: added=0 duplicate=0 rejected=1"
    try:
        db_path = store_path()
        if sys.argv[1:2] == ["--fresh"]:
            raw = sys.stdin.buffer.read(CLI_MAX_BYTES + 1)
            if len(raw) > CLI_MAX_BYTES:
                raise CliError()
            rows = fresh_rows(int(sys.argv[2]), json.loads(raw))
            if not rows:
                raise CliError()
        else:
            rows = observations_from_payload(read_limits())
    except CliError:
        # Missing, timed-out, failed, oversized or invalid CLI output: no store
        # write, one fixed counter line, nonzero exit.
        print(rejected)
        return 1
    except KeyboardInterrupt:
        print(rejected)
        return 130
    except BaseException:
        print(rejected)
        return 1
    try:
        added, duplicate = save(db_path, rows)
        line = f"limits: added={int(added)} duplicate={int(duplicate)}"
    except KeyboardInterrupt:
        print(rejected)
        return 130
    except BaseException:
        # Store/permission errors and any residual parsing problem.
        print(rejected)
        return 1
    print(line)
    return 0


if __name__ == "__main__":
    sys.exit(main())
