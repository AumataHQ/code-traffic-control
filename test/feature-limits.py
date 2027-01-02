"""Cached quota-bar collector: synthetic inputs in private temp directories only.

CANARY_* values are harmless synthetic markers used only to exercise privacy
filtering; they are not credentials or private data.

Never runs the real `t3` CLI: a fake `t3` on PATH prints canned JSON (or fails,
hangs, or floods stdout) so timeouts, bad data and privacy are exercised.
"""
import hashlib
import importlib.util
import json
import os
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "usage-limits.py"

spec = importlib.util.spec_from_file_location("usage_limits", SCRIPT)
ul = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ul)

CANARY_ACCOUNT_ID = "synthetic-canary-account-1"
CANARY_ACCOUNT_ID_2 = "synthetic-canary-account-2"
CANARY_EMAIL = "synthetic-canary-owner@example.invalid"
CANARY_DISPLAY_NAME = "Synthetic Privacy Canary Name"
CANARY_PLAN = "synthetic-canary-plan-tier"
CANARY_NOTICE = "SYNTHETIC CANARY NOTICE"
CANARY_ERROR = "SYNTHETIC CANARY ERROR"
CANARY_PATH = "/home/synthetic-canary/user/.config/t3"
CANARY_LABEL = "synthetic-canary-label"
CANARY_QUOTA_SOURCE = "synthetic-canary-quota-source"
CANARY_MARKERS = (CANARY_ACCOUNT_ID, CANARY_ACCOUNT_ID_2, CANARY_EMAIL, CANARY_DISPLAY_NAME,
                  CANARY_PLAN, CANARY_NOTICE, CANARY_ERROR, CANARY_PATH, CANARY_LABEL, CANARY_QUOTA_SOURCE)

CHECKED = "2027-01-01T21:01:50.070Z"
CHECKED_MS = 1798837310070
READ_AT = "2027-01-01T21:06:00.000Z"
RESETS = "2027-01-08T19:05:11.490Z"
RESETS_MS = 1799435111490
CHECKED_2 = "2027-01-01T21:03:49.093Z"
CHECKED_2_MS = 1798837429093
CHECKED_3 = "2027-01-01T21:01:50.846Z"
CHECKED_3_MS = 1798837310846

FAKE_T3 = """#!{python}
import sys, time
mode = {mode!r}
if mode == "ok":
    sys.stdout.write({body!r})
elif mode == "stderr-json":
    sys.stdout.write({body!r})
    sys.stderr.write({err!r})
elif mode == "fail":
    sys.stdout.write("not json")
    sys.stderr.write({err!r})
    sys.exit(2)
elif mode == "valid-nonzero":
    sys.stdout.write({body!r})
    sys.stderr.write({err!r})
    sys.exit(3)
elif mode == "garbage":
    sys.stdout.write("{{{{ not json")
elif mode == "empty":
    pass
elif mode == "hang":
    time.sleep(30)
elif mode == "flood":
    chunk = "x" * 65536
    for _ in range(200):
        sys.stdout.write(chunk)
"""


def window(pool, used, resets=RESETS, mins=10080, kind="monthly"):
    remaining = 100 - used if isinstance(used, (int, float)) and not isinstance(used, bool) else None
    return {"id": pool, "kind": kind, "label": CANARY_DISPLAY_NAME, "usedPercent": used,
            "resetsAt": resets, "windowDurationMins": mins, "remainingPercent": remaining}


def account(driver="cursor", acct_id=CANARY_ACCOUNT_ID, checked=CHECKED, windows=None):
    return {"id": acct_id, "driver": driver, "displayName": CANARY_DISPLAY_NAME, "email": CANARY_EMAIL,
            "plan": CANARY_PLAN, "sourceLabel": CANARY_LABEL,
            "limits": {"checkedAt": checked, "windows": windows if windows is not None else [
                window("apiPercentUsed", 66.86999999999999, mins=44640),
                window("autoPercentUsed", 5.035833333333333, mins=44640),
                window("totalPercentUsed", 6.707027027027027, mins=44640),
            ], "resetCredits": {"availableCount": 3}}}


def payload(accounts, read_at=READ_AT):
    return {"readAt": read_at, "cached": True, "accounts": accounts,
            "quotaSources": [{"id": CANARY_QUOTA_SOURCE, "driver": "cursor"}],
            "notices": [CANARY_NOTICE], "error": CANARY_ERROR}


def full_payload():
    return payload([
        account("muse", checked=CHECKED_2, windows=[
            window("session", 90, resets="2027-01-01T23:18:19.000Z", mins=300, kind="session"),
            window("weekly", 45, resets="2027-01-04T00:00:00.000Z", mins=10080, kind="weekly"),
        ]),
        account(),
        account(acct_id=CANARY_ACCOUNT_ID_2, checked=CHECKED_3, windows=[
            window("autoPercentUsed", 2.5056413033667297, mins=10080),
            window("totalPercentUsed", 2.5056413033667297, mins=10080),
        ]),
        # Out-of-scope drivers are dropped, including plausible pool ids.
        account("codex", acct_id="acct-codex", windows=[window("weekly", 10, mins=10080, kind="weekly")]),
        account("claudeAgent", acct_id="acct-claude", windows=[window("session", 10, mins=300, kind="session")]),
        account("antigravity", acct_id="acct-gem", windows=[window("weekly", 10, mins=10080, kind="weekly")]),
    ])


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ctc-limits-")
        self.addCleanup(self.tmp.cleanup)
        os.chmod(self.tmp.name, 0o700)
        self.home = Path(self.tmp.name)
        self.dir = self.home / "store"
        self.db = self.dir / ul.DB_NAME

    def fake_cli(self, mode, body=None, err=None):
        bin_dir = self.home / "bin"
        bin_dir.mkdir(exist_ok=True)
        exe = bin_dir / "t3"
        if body is None:
            body = json.dumps(full_payload())
        exe.write_text(FAKE_T3.format(python=sys.executable, mode=mode, body=body, err=err or CANARY_ERROR))
        exe.chmod(0o755)
        return str(bin_dir)

    def run_cli(self, mode, body=None, err=None, extra_env=None, timeout=20):
        bin_dir = self.fake_cli(mode, body, err)
        env = {"PATH": bin_dir + os.pathsep + "/usr/bin:/bin", "HOME": str(self.home),
               "MEISTERMOTO_USAGE_DIR": str(self.dir)}
        if extra_env:
            env.update(extra_env)
        start = time.monotonic()
        proc = subprocess.run([sys.executable, "-I", str(SCRIPT)], capture_output=True, text=True,
                              env=env, timeout=timeout)
        return proc, time.monotonic() - start

    def rows(self, db=None):
        conn = sqlite3.connect(str(db or self.db))
        try:
            return list(conn.execute(
                "SELECT source_pseudonym, driver, pool, used_percent, checked_at, resets_at, "
                "window_duration_mins, observed_at FROM observations ORDER BY driver, pool, checked_at, resets_at"))
        finally:
            conn.close()

    def collect(self, data, now_ms=1798837600000):
        rows = ul.observations_from_payload(data, now_ms=now_ms)
        conn = ul.open_store(self.db)
        try:
            added, dup = ul.store_rows(conn, rows)
        finally:
            conn.close()
        return rows, added, dup


class TestStore(Base):
    def test_schema_and_modes(self):
        self.collect(full_payload())
        conn = sqlite3.connect(str(self.db))
        cols = {r[1] for r in conn.execute("PRAGMA table_info(observations)")}
        self.assertEqual(cols, {"source_pseudonym", "driver", "pool", "used_percent", "checked_at",
                                "resets_at", "window_duration_mins", "observed_at"})
        sql = conn.execute("SELECT sql FROM sqlite_master WHERE name='observations'").fetchone()[0]
        self.assertIn("PRIMARY KEY (source_pseudonym, driver, pool, checked_at)", sql)
        for driver in ("muse", "cursor"):
            self.assertIn(driver, sql)
        for pool in ul.POOLS:
            self.assertIn(pool, sql)
        conn.close()
        self.assertEqual(stat.S_IMODE(os.stat(self.dir).st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(os.stat(self.db).st_mode), 0o600)
        self.assertEqual(sorted(p.name for p in self.dir.iterdir()), [ul.DB_NAME])

    def test_pools_kept_separate_even_with_equal_percentages(self):
        self.collect(full_payload())
        got = {(d, pool, checked, resets, mins) for _, d, pool, _, checked, resets, mins, _ in self.rows()}
        self.assertEqual(got, {
            ("cursor", "apiPercentUsed", CHECKED_MS, RESETS_MS, 44640),
            ("cursor", "autoPercentUsed", CHECKED_MS, RESETS_MS, 44640),
            ("cursor", "totalPercentUsed", CHECKED_MS, RESETS_MS, 44640),
            ("cursor", "autoPercentUsed", CHECKED_3_MS, RESETS_MS, 10080),
            ("cursor", "totalPercentUsed", CHECKED_3_MS, RESETS_MS, 10080),
            ("muse", "session", CHECKED_2_MS, 1798845499000, 300),
            ("muse", "weekly", CHECKED_2_MS, 1799020800000, 10080),
        })
        self.assertEqual(len(self.rows()), 7)

    def test_equal_percentages_distinct_windows_both_kept(self):
        data = payload([account("muse", windows=[
            window("session", 40.0, resets="2027-01-01T23:00:00.000Z", mins=300, kind="session"),
            window("weekly", 40.0, resets="2027-01-04T00:00:00.000Z", mins=10080, kind="weekly"),
        ])])
        _, added, dup = self.collect(data)
        self.assertEqual((added, dup), (2, 0))

    def test_pool_must_belong_to_driver(self):
        data = payload([account("cursor", windows=[window("weekly", 10), window("totalPercentUsed", 20)]),
                        account("muse", windows=[window("apiPercentUsed", 10), window("session", 30)])])
        self.assertEqual([r[2] for r in ul.observations_from_payload(data)], ["totalPercentUsed", "session"])

    def test_full_precision_percentages(self):
        self.collect(full_payload())
        by_key = {(d, pool, checked): used for _, d, pool, used, checked, _, _, _ in self.rows()}
        self.assertEqual(by_key[("cursor", "apiPercentUsed", CHECKED_MS)], 66.86999999999999)
        self.assertEqual(by_key[("cursor", "autoPercentUsed", CHECKED_MS)], 5.035833333333333)
        self.assertEqual(by_key[("cursor", "totalPercentUsed", CHECKED_MS)], 6.707027027027027)
        self.assertEqual(by_key[("cursor", "autoPercentUsed", CHECKED_3_MS)], 2.5056413033667297)
        self.assertEqual(by_key[("cursor", "totalPercentUsed", CHECKED_3_MS)], 2.5056413033667297)
        self.assertIsInstance(by_key[("cursor", "apiPercentUsed", CHECKED_MS)], float)
        self.assertEqual(by_key[("muse", "session", CHECKED_2_MS)], 90.0)
        self.assertEqual(by_key[("muse", "weekly", CHECKED_2_MS)], 45.0)

    def test_duration_override_kind_never_renames_pool(self):
        data = payload([account("muse", windows=[
            window("weekly", 50, mins=10080, kind="monthly"),
            window("session", 20, resets="2027-01-01T23:00:00.000Z", mins=10080, kind="session"),
        ]), account("cursor", windows=[
            window("apiPercentUsed", 30, mins=10080, kind="session"),
            window("autoPercentUsed", 30, mins=300, kind="weekly"),
            window("totalPercentUsed", 30, resets="2027-01-08T19:05:11.490Z", mins=10080, kind="monthly"),
        ])])
        rows, added, _ = self.collect(data)
        self.assertEqual(added, 5)
        self.assertEqual({(pool, mins) for _, _, pool, _, _, _, mins, _ in rows}, {
            ("weekly", 10080), ("session", 10080), ("apiPercentUsed", 10080),
            ("autoPercentUsed", 300), ("totalPercentUsed", 10080)})
        # Labels and kind text never reach storage.
        self.assertNotIn("monthly", json.dumps(self.rows()))
        self.assertNotIn("weekly", [r[2] for r in self.rows() if r[6] == 300])

    def test_checked_at_not_read_at(self):
        data = payload([account()], read_at="2030-01-01T00:00:00.000Z")
        rows, _, _ = self.collect(data, now_ms=1798837600123)
        self.assertEqual({r[4] for r in rows}, {CHECKED_MS})
        self.assertEqual({r[7] for r in rows}, {1798837600123})
        # Moving readAt (or now) while keeping limits.checkedAt identical deduplicates.
        data["readAt"] = "2027-01-01T22:00:00.000Z"
        _, added, dup = self.collect(data, now_ms=1798999999999)
        self.assertEqual((added, dup), (0, 3))

    def test_duplicate_reads_add_nothing_and_no_fresh_observation(self):
        data = full_payload()
        _, added, dup = self.collect(data, now_ms=1000)
        self.assertEqual((added, dup), (7, 0))
        before = self.rows()
        _, added, dup = self.collect(data, now_ms=2000)
        self.assertEqual((added, dup), (0, 7))
        self.assertEqual(self.rows(), before)
        # Same checkedAt again inside a single payload is collapsed too.
        data2 = payload([account()] + [account()])
        _, added, dup = self.collect(data2, now_ms=3000)
        self.assertEqual((added, dup), (0, 6))
        # A changed percentage at the same checkedAt is still the same cached read.
        changed = payload([account(windows=[window("apiPercentUsed", 1.5, mins=44640)])])
        _, added, dup = self.collect(changed, now_ms=4000)
        self.assertEqual((added, dup), (0, 1))

    def test_new_checked_at_adds_new_observation(self):
        self.collect(full_payload(), now_ms=1000)
        data = payload([account(checked="2027-01-01T21:10:00.000Z", windows=[window("apiPercentUsed", 67.5)])])
        rows, added, dup = self.collect(data, now_ms=2000)
        self.assertEqual((added, dup), (1, 0))
        self.assertEqual(rows[0][4], ul.utc_ms("2027-01-01T21:10:00.000Z"))
        self.assertEqual(rows[0][7], 2000)

    def test_pseudonym_stable_and_domain_separated(self):
        self.collect(full_payload())
        sources = {r[0] for r in self.rows()}
        self.assertEqual(len(sources), 3)
        for source in sources:
            self.assertEqual(len(source), 20)
            self.assertRegex(source, r"^[0-9a-f]{20}$")
        expected_cursor = hashlib.sha256(
            b"ctc.usage-limits.v1\x00cursor\x00" + CANARY_ACCOUNT_ID.encode()).hexdigest()[:20]
        self.assertIn(expected_cursor, sources)
        self.assertEqual(ul.pseudonym(CANARY_ACCOUNT_ID, "cursor"), expected_cursor)
        self.assertNotEqual(ul.pseudonym(CANARY_ACCOUNT_ID, "cursor"), ul.pseudonym(CANARY_ACCOUNT_ID, "muse"))
        self.assertNotEqual(ul.pseudonym(CANARY_ACCOUNT_ID, "cursor"), ul.pseudonym(CANARY_ACCOUNT_ID_2, "cursor"))
        self.assertNotEqual(ul.pseudonym(CANARY_ACCOUNT_ID, "cursor"), hashlib.sha256(CANARY_ACCOUNT_ID.encode()).hexdigest()[:20])
        # Same id under another driver gets its own pseudonym, and the same
        # (source, pool, checkedAt) still keeps pools apart.
        same_id = payload([account("cursor", acct_id="shared-id"), account("muse", acct_id="shared-id", windows=[window("weekly", 10)])])
        rows = ul.observations_from_payload(same_id, now_ms=1)
        self.assertEqual(len({r[0] for r in rows}), 2)
        self.assertEqual(ul.pseudonym("", "cursor"), None)
        self.assertEqual(ul.pseudonym(CANARY_ACCOUNT_ID, ""), None)
        self.assertEqual(ul.pseudonym(None, "cursor"), None)

    def test_privacy_marker_nothing_personal_stored_or_printed(self):
        marker_values = []

        def tracer(sql):
            marker_values.append(sql)
        rows, added, _ = self.collect(full_payload())
        self.assertEqual(added, 7)
        conn = sqlite3.connect(str(self.db))
        conn.set_trace_callback(tracer)
        dump = conn.execute("SELECT * FROM observations").fetchall()
        conn.close()
        self.assertEqual(len(dump), 7)
        blob = json.dumps(dump) + "\n".join(marker_values) + json.dumps(rows)
        for marker in CANARY_MARKERS:
            self.assertNotIn(marker, blob)
            self.assertNotIn(marker.encode(), self.db.read_bytes())
        # The schema itself has no account-descriptive columns; only the
        # sanitized observation columns plus the fixed driver/pool vocabulary.
        create = sqlite3.connect(str(self.db)).execute(
            "SELECT sql FROM sqlite_master WHERE name='observations'").fetchone()[0]
        self.assertEqual(sorted(col for col in ("email", "displayname", "plan", "label", "name", "notice",
                                                "error", "readat", "cached", "quotasources")
                                if col in create.lower()), [])

    def test_empty_safe_inputs_store_nothing_valid(self):
        cases = [
            None, {}, [], "text", 5,
            {"accounts": None}, {"accounts": "x"}, {"accounts": [None, 3, "x"]},
            payload([]),
            payload([{"driver": "muse"}]),  # missing id
            payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": None}]),
            payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"windows": [window("weekly", 5)]}}]),  # no checkedAt
            payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": "not-a-date", "windows": [window("weekly", 5)]}}]),
            payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": "2027-01-01T25:00:00Z", "windows": [window("weekly", 5)]}}]),
            payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": "2027-02-30T00:00:00Z", "windows": [window("weekly", 5)]}}]),
            payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": 1798837310070, "windows": [window("weekly", 5)]}}]),
            payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": CHECKED}}]),  # no windows
            payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": CHECKED, "windows": "x"}}]),
            payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": CHECKED, "windows": [None, 1]}}]),
            payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": CHECKED, "windows": [window("primary", 5)]}}]),
            payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": CHECKED, "windows": [window("gemini-weekly", 5)]}}]),
        ]
        for data in cases:
            rows = ul.observations_from_payload(data, now_ms=1)
            self.assertEqual(rows, [], data)
        # An unusual kind never blocks a known pool; only pool id matters.
        rows = ul.observations_from_payload(payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {
            "checkedAt": CHECKED, "windows": [window("weekly", 5, kind="hourly")]}}]), now_ms=1)
        self.assertEqual(len(rows), 1)

    def test_bad_window_values_rejected_individually_no_guesses(self):
        # A window is always compared alongside one good session window so a
        # rejected bar is visibly absent rather than merely missing from a list.
        good = window("session", 10, resets="2027-01-01T23:00:00.000Z", mins=300, kind="session")
        bad_windows = [
            (window("weekly", -0.01), False), (window("weekly", 100.01), False),
            (window("weekly", float("nan")), False), (window("weekly", float("inf")), False),
            (window("weekly", "50"), False), (window("weekly", None), False),
            (window("weekly", True), False), (window("weekly", [5]), False), (window("weekly", {}), False),
            (window("weekly", 5, resets="whenever"), False),
            (window("weekly", 5, resets="2027-13-01T00:00:00Z"), False),
            (window("weekly", 5, mins=0), True), (window("weekly", 5, mins=-5), True),
            (window("weekly", 5, mins=1.5), True), (window("weekly", 5, mins="10080"), True),
            (window("weekly", 5, mins=True), True), (window("weekly", 5, mins=None), True),
            (window("weekly", 5, mins=-10080), True), (window("weekly", 5, mins=float("nan")), True),
            (window("weekly", 5, mins=float("inf")), True), (window("weekly", 5, mins=10 ** 12), True),
            (window("pinned", 5), False), (window("5h", 5), False), (window("monthly", 5), False),
        ]
        for bad, duration_ok in bad_windows:
            data = payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": CHECKED, "windows": [
                bad, good]}}])
            rows = ul.observations_from_payload(data, now_ms=1)
            expected = [("weekly", 5.0), ("session", 10.0)] if duration_ok else [("session", 10.0)]
            self.assertEqual([(r[2], r[3]) for r in rows], expected, bad)
            if duration_ok:
                self.assertIsNone(rows[0][6], bad)
                self.assertEqual(rows[1][6], 300)
            else:
                self.assertEqual(rows[0][6], 300)
        # A non-object window is skipped, a JSON number resetsAt is rejected.
        for bad_window in (None, 1, "weekly", []):
            data = payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": CHECKED, "windows": [
                bad_window, good]}}])
            self.assertEqual([(r[2], r[3]) for r in ul.observations_from_payload(data, now_ms=1)], [("session", 10.0)])
        num_reset = payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": CHECKED, "windows": [
            window("weekly", 5, resets=1799435111490), good]}}])
        self.assertEqual([(r[2], r[3]) for r in ul.observations_from_payload(num_reset, now_ms=1)], [("session", 10.0)])
        # Integral float minutes are still whole minutes.
        whole = payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": CHECKED, "windows": [
            window("weekly", 5, mins=10080.0)]}}])
        self.assertEqual(ul.observations_from_payload(whole, now_ms=1)[0][6], 10080)
        # Window without resetsAt: kept with NULL resets (no invented reset time).
        data = payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": CHECKED, "windows": [
            {"id": "weekly", "usedPercent": 12.5, "windowDurationMins": 10080}]}}])
        rows = ul.observations_from_payload(data, now_ms=1)
        self.assertEqual(rows[0][5], None)
        self.assertEqual(rows[0][6], 10080)
        # resetsAt null explicitly is also NULL.
        data["accounts"][0]["limits"]["windows"][0]["resetsAt"] = None
        self.assertIsNone(ul.observations_from_payload(data, now_ms=1)[0][5])

    def test_huge_ints_rejected_locally_other_windows_survive(self):
        huge = int("9" * 400)
        good = window("session", 10, resets="2027-01-01T23:00:00.000Z", mins=300, kind="session")
        # (window, survives?, stored window_duration_mins if it survives)
        bad_windows = [
            (window("weekly", huge), False, None), (window("apiPercentUsed", -huge), False, None),
            (window("autoPercentUsed", 5, mins=huge), True, None),
            (window("totalPercentUsed", 5, mins=-huge), True, None),
            (window("weekly", 5, resets="9999-12-31T23:59:59.999-14:00"), False, None),
            (window("weekly", 5, resets="0001-01-01T00:00:00.000+14:00"), False, None),
            (window("weekly", 5, resets="9999-12-31T23:59:59Z"), True, 10080),
        ]
        for bad, survives, stored_mins in bad_windows:
            driver = "muse" if bad["id"] == "weekly" else "cursor"
            keep = good if driver == "muse" else window("totalPercentUsed", 10, mins=300)
            data = payload([{"id": CANARY_ACCOUNT_ID, "driver": driver, "limits": {"checkedAt": CHECKED, "windows": [bad, keep]}}])
            rows = ul.observations_from_payload(data, now_ms=1)
            expected = ([(bad["id"], 5.0, stored_mins)] if survives else []) + [(keep["id"], 10.0, 300)]
            self.assertEqual([(r[2], r[3], r[6]) for r in rows], expected, bad)
        # Huge windowDurationMins is only metadata: the bar survives with NULL duration.
        data = payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": CHECKED, "windows": [
            window("weekly", 5, mins=huge), good]}}])
        rows = ul.observations_from_payload(data, now_ms=1)
        self.assertEqual([(r[2], r[3], r[6]) for r in rows], [("weekly", 5.0, None), ("session", 10.0, 300)])
        # A 400-digit integer decoded from JSON text (not just a Python object) is handled.
        text = json.dumps(payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": CHECKED, "windows": [
            {"id": "weekly", "usedPercent": 5, "windowDurationMins": 1, "resetsAt": RESETS},
            good]}}]))
        text = text.replace('"windowDurationMins": 1', '"windowDurationMins": ' + "9" * 400)
        decoded = json.loads(text)
        rows = ul.observations_from_payload(decoded, now_ms=1)
        self.assertEqual([(r[2], r[3], r[6]) for r in rows], [("weekly", 5.0, None), ("session", 10.0, 300)])
        self.assertEqual(ul.used_percent(huge), None)
        self.assertEqual(ul.used_percent(-huge), None)
        self.assertEqual(ul.duration_mins(huge), None)
        self.assertEqual(ul.duration_mins(-huge), None)
        self.assertEqual(ul.duration_mins(10080), 10080)

    def test_out_of_bounds_utc_conversion(self):
        # An offset that would push the instant past the datetime range (or the
        # 64-bit ms store) is invalid, not a crash. The stored range is exactly
        # what SQLite INTEGER accepts.
        self.assertEqual(ul.utc_ms("9999-12-31T23:59:59.999-14:00"), None)
        self.assertEqual(ul.utc_ms("0001-01-01T00:00:00+14:00"), None)
        self.assertEqual(ul.utc_ms("9999-12-31T23:59:59.999Z"), 253402300799999)
        self.assertEqual(ul.utc_ms("0001-01-01T00:00:00Z"), -62135596800000)
        self.assertEqual(ul.utc_ms("0001-01-01T00:00:00+00:00"), -62135596800000)
        self.assertEqual(ul.utc_ms("9999-12-31T23:59:59.999Z") + 1, 253402300800000)
        self.assertEqual(ul.utc_ms("0001-01-01T00:00:00Z"), -62135596800000)
        # A timestamp just inside the range round-trips through SQLite.
        conn = sqlite3.connect(":memory:")
        ms = ul.utc_ms("9999-12-31T23:59:59.999Z")
        conn.execute("CREATE TABLE t (x INTEGER)")
        conn.execute("INSERT INTO t VALUES (?)", (ms,))
        self.assertEqual(conn.execute("SELECT x FROM t").fetchone()[0], ms)
        conn.close()
        # A checkedAt at the edge is accepted; an overflowing one drops only that account.
        bad = payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": "9999-12-31T23:59:59.999-14:00",
                       "windows": [window("weekly", 5)]}}])
        self.assertEqual(ul.observations_from_payload(bad, now_ms=1), [])
        good = payload([{"id": CANARY_ACCOUNT_ID, "driver": "muse", "limits": {"checkedAt": CHECKED,
                       "windows": [window("weekly", 5)]}}])
        self.assertEqual(len(ul.observations_from_payload(good, now_ms=1)), 1)

    def test_boundary_percentages(self):
        data = payload([account("muse", windows=[
            window("session", 0, resets="2027-01-01T23:00:00.000Z", mins=300, kind="session"),
            window("weekly", 100, resets="2027-01-04T00:00:00.000Z", mins=10080, kind="weekly"),
        ])])
        rows = ul.observations_from_payload(data, now_ms=1)
        self.assertEqual({(r[2], r[3]) for r in rows}, {("session", 0.0), ("weekly", 100.0)})

    def test_timestamps_utc_ms(self):
        self.assertEqual(ul.utc_ms("1970-01-01T00:00:00Z"), 0)
        self.assertEqual(ul.utc_ms("1970-01-01T00:00:00.001Z"), 1)
        self.assertEqual(ul.utc_ms("1970-01-01T00:00:00.0009Z"), 1)
        self.assertEqual(ul.utc_ms("1970-01-01T00:00:00.0004Z"), 0)
        self.assertEqual(ul.utc_ms("1970-01-01T01:00:00+01:00"), 0)
        self.assertEqual(ul.utc_ms("1969-12-31T19:00:00-05:00"), 0)
        self.assertEqual(ul.utc_ms("1970-01-01T00:00:00+00:00"), 0)
        self.assertEqual(ul.utc_ms("1970-01-01T05:30:00+05:30"), 0)
        self.assertEqual(ul.utc_ms("1970-01-01T00:00:00.000-00:00"), 0)
        self.assertEqual(ul.utc_ms("1970-01-01T09:00:00+09:00"), 0)
        self.assertEqual(ul.utc_ms("1970-01-01T00:00:00"), None)  # no zone: ambiguous -> reject
        self.assertEqual(ul.utc_ms("1970-01-01"), None)
        self.assertEqual(ul.utc_ms("1970-01-01T00:00:00+25:00"), None)
        self.assertEqual(ul.utc_ms("1970-01-01T00:00:00+00:60"), None)
        self.assertEqual(ul.utc_ms(""), None)
        self.assertEqual(ul.utc_ms(None), None)
        self.assertEqual(ul.utc_ms(0), None)
        self.assertEqual(ul.utc_ms(CHECKED), CHECKED_MS)
        self.assertEqual(ul.utc_ms(RESETS), RESETS_MS)
        self.assertEqual(ul.utc_ms(CHECKED_2), CHECKED_2_MS)
        self.assertEqual(ul.utc_ms("2027-01-01T21:01:50.070+00:00"), CHECKED_MS)
        self.assertEqual(ul.utc_ms("2027-01-01T16:01:50.070-05:00"), CHECKED_MS)
        # Negative epoch (pre-1970) still maps to integer ms via calendar.
        self.assertEqual(ul.utc_ms("1969-12-31T23:59:59.500Z"), -500)
        self.assertEqual(ul.utc_ms("2024-02-29T12:00:00Z"), 1709208000000)
        self.assertEqual(ul.utc_ms("2023-02-29T12:00:00Z"), None)


class TestCli(Base):
    def test_muse_provider_time_is_required_even_when_allowance_is_unchanged(self):
        now, since = CHECKED_MS + 1000, CHECKED_MS - 1000
        source = ul.pseudonym(CANARY_ACCOUNT_ID, "muse")
        block = {"usedPercent": 0, "resetsAtMs": RESETS_MS}
        allowance = {"asOfMs": CHECKED_MS, "window": block, "weekly": block}
        data = {"schemaVersion": 1, "allowance": allowance}
        rows = ul.muse_rows(data, source, since, now)
        self.assertEqual([(r[2], r[3], r[4], r[6]) for r in rows],
                         [("session", 0, CHECKED_MS, 300), ("weekly", 0, CHECKED_MS, 10080)])
        for bad in (None, {}, dict(allowance, asOfMs=since - 1), dict(allowance, asOfMs=now + 1),
                    dict(allowance, weekly=dict(block, usedPercent=True)),
                    dict(allowance, window=dict(block, resetsAtMs=now))):
            self.assertEqual(ul.muse_rows(dict(data, allowance=bad), source, since, now), [])
        self.assertEqual(ul.observations_from_payload(payload([dict(account(), limits=dict(
            account()["limits"], unavailable=True))])), [])

    def test_native_muse_stale_missing_wrong_instance_and_already_fresh(self):
        from unittest.mock import patch
        (self.home / "userdata").mkdir()
        (self.home / "userdata/environment-id").write_text("fixture")
        source = ul.pseudonym("fixture:muse", "muse")
        other_source = ul.pseudonym("fixture:muse-alt", "muse")
        def native(stamp, windows=None, instance="muse"):
            return {"driver": "muse", "instanceId": instance, "limits": {"checkedAt": stamp,
                    "windows": windows if windows is not None else [
                        window("session", 25, resets=RESETS, mins=300, kind="session"),
                        window("weekly", 40, resets=RESETS, mins=10080, kind="weekly"),
                    ]}}
        fallback_ok = {"schemaVersion": 1, "allowance": {
            "asOfMs": CHECKED_3_MS,
            "window": {"usedPercent": 11, "resetsAtMs": RESETS_MS},
            "weekly": {"usedPercent": 91, "resetsAtMs": RESETS_MS},
        }}
        with patch.dict(os.environ, HOME=str(self.home), T3CODE_HOME=str(self.home)), patch.object(ul.time, "time", return_value=CHECKED_3_MS / 1000), \
             patch.object(ul, "read_json", return_value={"schemaVersion": 1, "allowance": None}) as cli:
            # Stale native on a non-default mapped account never runs the local CLI.
            stale = {"providers": [native(CHECKED)]}
            self.assertEqual(ul.fresh_rows(CHECKED_MS + 1, dict(stale, muse="a" * 20)), [])
            cli.assert_not_called()
            # Non-default mapped Muse instance with only one fresh window never misattributes local CLI.
            partial_alt = {"providers": [native(CHECKED_3, [window("weekly", 40)], instance="muse-alt")], "muse": other_source}
            self.assertEqual([(r[0], r[2], r[3]) for r in ul.fresh_rows(CHECKED_MS + 1, partial_alt)],
                             [(other_source, "weekly", 40.0)])
            cli.assert_not_called()
            # Complete fresh native Muse reading (both session and weekly) skips fallback.
            rows = ul.fresh_rows(CHECKED_MS + 1, {"providers": [native(CHECKED_3)], "muse": source})
            self.assertEqual([(r[2], r[3], r[4]) for r in rows],
                             [("session", 25.0, CHECKED_3_MS), ("weekly", 40.0, CHECKED_3_MS)])
            cli.assert_not_called()
            # Single fresh native Muse window + failed fallback attempts CLI and keeps valid fresh native row.
            partial_weekly = {"providers": [native(CHECKED_3, [window("weekly", 40)])], "muse": source}
            rows = ul.fresh_rows(CHECKED_MS + 1, partial_weekly)
            self.assertEqual([(r[0], r[2], r[3], r[4]) for r in rows], [(source, "weekly", 40.0, CHECKED_3_MS)])
            cli.assert_called_once()
            self.assertEqual(cli.call_args.args[0], [str(self.home / ".local/bin/muse"), "usage", "--json"])
            # Stale native for default Muse attempts fallback.
            cli.reset_mock()
            self.assertEqual(ul.fresh_rows(CHECKED_MS + 1, dict(stale, muse=source)), [])
            cli.assert_called_once()
        with patch.dict(os.environ, HOME=str(self.home), T3CODE_HOME=str(self.home)), patch.object(ul.time, "time", return_value=CHECKED_3_MS / 1000), \
             patch.object(ul, "read_json", return_value=fallback_ok) as cli:
            # Single fresh native weekly + successful fallback keeps native weekly, adds only session, no duplicates.
            rows = ul.fresh_rows(CHECKED_MS + 1, {"providers": [native(CHECKED_3, [window("weekly", 40)])], "muse": source})
            self.assertEqual([(r[0], r[2], r[3], r[4]) for r in rows], [
                (source, "weekly", 40.0, CHECKED_3_MS),
                (source, "session", 11.0, CHECKED_3_MS),
            ])
            cli.assert_called_once()
            added, dup = ul.save(self.db, rows)
            self.assertEqual((added, dup), (2, 0))
            # Single fresh native session + successful fallback keeps native session, adds only weekly.
            cli.reset_mock()
            rows = ul.fresh_rows(CHECKED_MS + 1, {"providers": [native(CHECKED_3, [window("session", 25, mins=300)])], "muse": source})
            self.assertEqual([(r[0], r[2], r[3], r[4]) for r in rows], [
                (source, "session", 25.0, CHECKED_3_MS),
                (source, "weekly", 91.0, CHECKED_3_MS),
            ])
            cli.assert_called_once()
            # Fresh weekly + expired session triggers fallback and fills fresh session.
            cli.reset_mock()
            expired_session = window("session", 50, resets=CHECKED, mins=300)
            rows = ul.fresh_rows(CHECKED_MS + 1, {"providers": [native(CHECKED_3, [expired_session, window("weekly", 40)])], "muse": source})
            self.assertEqual([(r[0], r[2], r[3]) for r in rows], [
                (source, "weekly", 40.0),
                (source, "session", 11.0),
            ])
            cli.assert_called_once()
            # Fresh non-default Muse account does not satisfy default Muse fallback check or absorb fallback rows.
            cli.reset_mock()
            rows = ul.fresh_rows(CHECKED_MS + 1, {"providers": [native(CHECKED_3, instance="muse-alt")], "muse": source})
            self.assertEqual([(r[0], r[2], r[3]) for r in rows], [
                (other_source, "session", 25.0),
                (other_source, "weekly", 40.0),
                (source, "session", 11.0),
                (source, "weekly", 91.0),
            ])
            cli.assert_called_once()

    def test_cli_end_to_end_idempotent_and_private(self):
        proc, _ = self.run_cli("ok")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(proc.stdout.strip(), "limits: added=7 duplicate=0")
        self.assertEqual(proc.stderr, "")
        self.assertEqual(stat.S_IMODE(os.stat(self.dir).st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(os.stat(self.db).st_mode), 0o600)
        first = self.rows()
        self.assertEqual(len(first), 7)
        proc2, _ = self.run_cli("ok")
        self.assertEqual(proc2.returncode, 0)
        self.assertEqual(proc2.stdout.strip(), "limits: added=0 duplicate=7")
        self.assertEqual(self.rows(), first)
        # No output may contain anything outside fixed counters.
        for text in (proc.stdout, proc2.stdout):
            for marker in CANARY_MARKERS:
                self.assertNotIn(marker, text)
            self.assertRegex(text, r"^limits: added=\d+ duplicate=\d+\n$")

    def test_cli_stderr_never_reaches_output(self):
        proc, _ = self.run_cli("stderr-json", err=CANARY_ERROR + " " + CANARY_EMAIL)
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout.strip(), "limits: added=7 duplicate=0")
        self.assertEqual(proc.stderr, "")
        self.assertNotIn(CANARY_ERROR.encode(), self.db.read_bytes())

    def test_cli_missing_provider_is_safe(self):
        env = {"PATH": "/usr/bin:/bin", "HOME": str(self.home), "MEISTERMOTO_USAGE_DIR": str(self.dir)}
        proc = subprocess.run([sys.executable, "-I", str(SCRIPT)], capture_output=True, text=True, env=env)
        self.assertNotEqual(proc.returncode, 0)
        self.assertEqual(proc.stderr, "")
        self.assertEqual(proc.stdout.strip(), "limits: added=0 duplicate=0 rejected=1")
        # No live store write on a failed read: the store was not created.
        self.assertFalse(self.db.exists())
        self.assertFalse(self.dir.exists())

    def test_cli_requires_accounts_list(self):
        for body in ('{}', 'null', '[]', '{"accounts":null}', '{"data":{"accounts":[]}}'):
            proc, _ = self.run_cli("ok", body=body)
            self.assertEqual((proc.returncode, proc.stderr, self.db.exists()), (1, "", False), body)
        self.assertEqual(self.run_cli("ok", body='{"accounts":[]}')[0].returncode, 0)

    def test_cli_failing_provider_is_safe(self):
        for mode in ("fail", "garbage", "empty", "valid-nonzero"):
            with self.subTest(mode=mode):
                target = self.home / ("dir-" + mode)
                proc, _ = self.run_cli(mode, extra_env={"MEISTERMOTO_USAGE_DIR": str(target)})
                self.assertNotEqual(proc.returncode, 0, mode)
                self.assertEqual(proc.stderr, "")
                self.assertEqual(proc.stdout.strip(), "limits: added=0 duplicate=0 rejected=1")
                # Failed reads do not create or write the store; valid JSON with a
                # nonzero exit is rejected alongside invalid JSON and empty output.
                self.assertFalse((target / ul.DB_NAME).exists(), mode)
                proc2, _ = self.run_cli("ok", extra_env={"MEISTERMOTO_USAGE_DIR": str(target)})
                self.assertEqual(proc2.returncode, 0)
                self.assertEqual(proc2.stdout.strip(), "limits: added=7 duplicate=0")

    def test_cli_unwritable_store_fails_safely_without_stderr(self):
        bin_dir = self.fake_cli("ok")
        blocker = self.home / "not-a-dir"
        blocker.write_text("file where a directory is expected")
        env = {"PATH": bin_dir + os.pathsep + "/usr/bin:/bin", "HOME": str(self.home),
               "MEISTERMOTO_USAGE_DIR": str(blocker)}
        proc = subprocess.run([sys.executable, "-I", str(SCRIPT)], capture_output=True, text=True, env=env, timeout=20)
        self.assertEqual(proc.returncode, 1)
        self.assertEqual(proc.stderr, "")
        self.assertEqual(proc.stdout.strip(), "limits: added=0 duplicate=0 rejected=1")
        for marker in CANARY_MARKERS:
            self.assertNotIn(marker, proc.stdout + proc.stderr)

    def test_cli_notices_and_out_of_scope_dropped(self):
        proc, _ = self.run_cli("ok")
        self.assertEqual(proc.returncode, 0)
        dump = json.dumps(self.rows())
        for marker in CANARY_MARKERS:
            self.assertNotIn(marker, dump)
        self.assertNotIn("codex", dump)
        self.assertNotIn("claudeAgent", dump)
        self.assertNotIn("antigravity", dump)
        self.assertEqual({r[1] for r in self.rows()}, {"muse", "cursor"})

    def test_cli_timeout_and_flood_are_bounded(self):
        # A silent child that never writes is abandoned at the deadline. The
        # short deadline is patched into a private copy of the script so the
        # real 25s bound is exercised as-is; no real provider CLI is involved.
        with tempfile.TemporaryDirectory(prefix="ctc-limits-t-", dir=self.home) as work:
            copy = Path(work) / "usage-limits.py"
            copy.write_text(SCRIPT.read_text().replace("CLI_TIMEOUT_SECS = 25", "CLI_TIMEOUT_SECS = 0.7"))
            bin_dir = self.fake_cli("hang")
            env = {"PATH": bin_dir + os.pathsep + "/usr/bin:/bin", "HOME": str(self.home),
                   "MEISTERMOTO_USAGE_DIR": str(self.dir)}
            start = time.monotonic()
            proc = subprocess.run([sys.executable, "-I", str(copy)], capture_output=True, text=True,
                                  env=env, timeout=20)
            elapsed = time.monotonic() - start
            self.assertNotEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(proc.stdout.strip(), "limits: added=0 duplicate=0 rejected=1")
            self.assertEqual(proc.stderr, "")
            self.assertLess(elapsed, 10, "timeout must not wait for the hanging child")
            self.assertFalse(self.db.exists())
        # A child that floods stdout is cut off at the byte cap.
        proc, _ = self.run_cli("flood", timeout=20)
        self.assertNotEqual(proc.returncode, 0)
        self.assertEqual(proc.stderr, "")
        self.assertEqual(proc.stdout.strip(), "limits: added=0 duplicate=0 rejected=1")
        self.assertFalse(self.db.exists())

    def test_cli_default_dir_from_env_and_no_override_writes(self):
        proc, _ = self.run_cli("ok", extra_env={"MEISTERMOTO_USAGE_DIR": str(self.dir)})
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(ul.store_path({"MEISTERMOTO_USAGE_DIR": str(self.dir)}), self.db)
        self.assertEqual(ul.store_path({}), Path(ul.DEFAULT_DIR).expanduser() / ul.DB_NAME)
        self.assertEqual(ul.store_path({"MEISTERMOTO_USAGE_DIR": "  "}), Path(ul.DEFAULT_DIR).expanduser() / ul.DB_NAME)
        # The store is still only the observations table; no extra tables or files.
        conn = sqlite3.connect(str(self.db))
        tables = [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")]
        conn.close()
        self.assertEqual(tables, ["observations"])
        self.assertEqual(sorted(p.name for p in self.dir.iterdir()), [ul.DB_NAME])

    def test_cli_does_not_touch_existing_unrelated_db(self):
        self.dir.mkdir(mode=0o700)
        other = self.dir / "usage.db"
        conn = sqlite3.connect(str(other))
        conn.execute("CREATE TABLE keep (x)")
        conn.execute("INSERT INTO keep VALUES (1)")
        conn.commit()
        conn.close()
        before = other.read_bytes()
        proc, _ = self.run_cli("ok")
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(other.read_bytes(), before)
        self.assertTrue(self.db.exists())
        self.assertEqual(len(self.rows()), 7)

    def test_cli_tightens_existing_loose_store_dir_and_file(self):
        # Pre-existing dedicated store dir 0755 and DB 0644 must become 0700/0600.
        self.collect(full_payload())
        self.assertEqual(stat.S_IMODE(os.stat(self.db).st_mode), 0o600)
        os.chmod(self.dir, 0o755)
        os.chmod(self.db, 0o644)
        os.chmod(self.home, 0o755)
        proc, _ = self.run_cli("ok", extra_env={"MEISTERMOTO_USAGE_DIR": str(self.dir)})
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout.strip(), "limits: added=0 duplicate=7")
        self.assertEqual(stat.S_IMODE(os.stat(self.dir).st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(os.stat(self.db).st_mode), 0o600)
        # The unrelated parent/home directory is not tightened.
        self.assertEqual(stat.S_IMODE(os.stat(self.home).st_mode), 0o755)

    def test_cli_tightens_loose_dir_on_first_create(self):
        self.dir.mkdir(mode=0o755)
        os.chmod(self.dir, 0o755)
        proc, _ = self.run_cli("ok")
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(stat.S_IMODE(os.stat(self.dir).st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(os.stat(self.db).st_mode), 0o600)
        self.assertEqual(len(self.rows()), 7)

    def test_cli_refuses_symlinked_store_dir(self):
        real = self.home / "real-dir"
        real.mkdir(mode=0o700)
        link = self.home / "link-dir"
        link.symlink_to(real, target_is_directory=True)
        proc, _ = self.run_cli("ok", extra_env={"MEISTERMOTO_USAGE_DIR": str(link)})
        self.assertEqual(proc.returncode, 1)
        self.assertEqual(proc.stderr, "")
        self.assertEqual(proc.stdout.strip(), "limits: added=0 duplicate=0 rejected=1")
        self.assertEqual(stat.S_IMODE(os.stat(real).st_mode), 0o700)
        self.assertFalse((real / ul.DB_NAME).exists())

    def test_cli_refuses_symlinked_store_file(self):
        self.dir.mkdir(mode=0o700)
        victim = self.home / "victim.db"
        victim.write_bytes(b"keep")
        os.chmod(victim, 0o644)
        (self.dir / ul.DB_NAME).symlink_to(victim)
        proc, _ = self.run_cli("ok")
        self.assertEqual(proc.returncode, 1)
        self.assertEqual(proc.stderr, "")
        self.assertEqual(proc.stdout.strip(), "limits: added=0 duplicate=0 rejected=1")
        self.assertEqual(victim.read_bytes(), b"keep")
        self.assertEqual(stat.S_IMODE(os.stat(victim).st_mode), 0o644)
        self.assertTrue((self.dir / ul.DB_NAME).is_symlink())
        # Parent dir is still our dedicated store dir and was tightened.
        self.assertEqual(stat.S_IMODE(os.stat(self.dir).st_mode), 0o700)

    def test_cli_does_not_touch_unrelated_paths(self):
        # Looser sibling directory and a loose unrelated file stay as they are.
        sibling = self.home / "sibling"
        sibling.mkdir(mode=0o755)
        os.chmod(sibling, 0o755)
        other = self.home / "other.db"
        other.write_bytes(b"other")
        os.chmod(other, 0o644)
        proc, _ = self.run_cli("ok")
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(stat.S_IMODE(os.stat(sibling).st_mode), 0o755)
        self.assertEqual(stat.S_IMODE(os.stat(other).st_mode), 0o644)
        self.assertEqual(other.read_bytes(), b"other")
        # Only the dedicated fixed names were tightened.
        self.assertEqual(stat.S_IMODE(os.stat(self.dir).st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(os.stat(self.db).st_mode), 0o600)

    def test_cli_creates_missing_store_dir_private(self):
        nested = self.home / "a" / "b"
        proc, _ = self.run_cli("ok", extra_env={"MEISTERMOTO_USAGE_DIR": str(nested)})
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(stat.S_IMODE(os.stat(nested).st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(os.stat(nested / ul.DB_NAME).st_mode), 0o600)
        self.assertEqual(len(self.rows(nested / ul.DB_NAME)), 7)

    def test_cli_two_accounts_same_driver_different_ids(self):
        data = payload([
            account(acct_id=CANARY_ACCOUNT_ID, windows=[window("apiPercentUsed", 10, mins=44640)]),
            account(acct_id=CANARY_ACCOUNT_ID_2, windows=[window("apiPercentUsed", 10, mins=44640)]),
        ])
        proc, _ = self.run_cli("ok", body=json.dumps(data))
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout.strip(), "limits: added=2 duplicate=0")
        rows = self.rows()
        self.assertEqual(len({r[0] for r in rows}), 2)

    def test_cli_overflow_window_kept_locally_other_window_recorded(self):
        huge = "9" * 400
        text = json.dumps(payload([account("muse", windows=[
            window("session", 90, resets="2027-01-01T23:18:19.000Z", mins=300, kind="session"),
            window("weekly", 5, mins=10080, kind="weekly"),
        ])]))
        # Inflate one window's percentage to a 400-digit integer in the raw JSON text.
        text = text.replace('"usedPercent": 5', '"usedPercent": ' + huge)
        proc, _ = self.run_cli("ok", body=text)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(proc.stderr, "")
        self.assertEqual(proc.stdout.strip(), "limits: added=1 duplicate=0")
        self.assertEqual([(r[1], r[2]) for r in self.rows()], [("muse", "session")])

    def test_cli_new_checked_at_new_row_same_percent(self):
        self.run_cli("ok")
        data = payload([account(checked="2027-01-01T21:30:00.000Z", windows=[
            window("apiPercentUsed", 66.86999999999999, mins=44640)])])
        proc, _ = self.run_cli("ok", body=json.dumps(data))
        self.assertEqual(proc.stdout.strip(), "limits: added=1 duplicate=0")
        times = sorted(r[4] for r in self.rows() if r[1] == "cursor" and r[2] == "apiPercentUsed" and r[0] == self.rows()[0][0])
        self.assertEqual(len(times), 2)

    def test_cli_partial_account_keeps_good_windows(self):
        data = payload([account("muse", windows=[
            window("session", 90, resets="2027-01-01T23:18:19.000Z", mins=300, kind="session"),
            window("weekly", "bad", resets="2027-01-04T00:00:00.000Z", mins=10080, kind="weekly"),
        ])])
        proc, _ = self.run_cli("ok", body=json.dumps(data))
        self.assertEqual(proc.stdout.strip(), "limits: added=1 duplicate=0")
        self.assertEqual([(r[1], r[2]) for r in self.rows()], [("muse", "session")])

    def test_cli_never_calls_provider_or_consumes_resets(self):
        # The fake t3 only answers `usage limits`; anything else exits loudly.
        sentinel = self.home / "unexpected-call"
        bin_dir = self.home / "bin"
        bin_dir.mkdir(exist_ok=True)
        exe = bin_dir / "t3"
        exe.write_text(
            f"#!{sys.executable}\nimport sys, pathlib\n"
            f"if sys.argv[1:] != ['usage', 'limits']:\n"
            f"    pathlib.Path({str(sentinel)!r}).write_text('called')\n    sys.exit(9)\n"
            f"sys.stdout.write({json.dumps(full_payload())!r})\n")
        exe.chmod(0o755)
        env = {"PATH": str(bin_dir) + os.pathsep + "/usr/bin:/bin", "HOME": str(self.home),
               "MEISTERMOTO_USAGE_DIR": str(self.dir)}
        proc = subprocess.run([sys.executable, "-I", str(SCRIPT)], capture_output=True, text=True, env=env)
        self.assertEqual(proc.returncode, 0)
        self.assertFalse(sentinel.exists())
        self.assertEqual(proc.stderr, "")


if __name__ == "__main__":
    unittest.main()
