"""Collector integration tests. Only synthetic homes and a loopback tower.

SYNTHETIC_MARKER is a harmless canary value used only to exercise privacy filtering;
it is not a credential or private data."""
import contextlib
import datetime
import hashlib
import http.server
import io
import json
import os
from pathlib import Path
import plistlib
import random
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import reporter
import usage

SYNTHETIC_MARKER = "DO NOT EXPORT"  # Harmless synthetic canary marker, not a credential or private data.
BASE = 1750000000000
ACCOUNT = "example-account"
ROW = set("k at app tank model effort speed input cached write5 write1 output source".split())
BAR = set("app tank part name scoped mins left resets read seen plan".split())


def iso(n):
    return datetime.datetime.fromtimestamp((BASE + n) / 1000, datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data))


def append(path, *events):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("ab") as stream:
        for e in events:
            stream.write(e if isinstance(e, bytes) else (usage.pack(e) + "\n").encode())


def assistant(mid="msg", output=7, at=1):
    return dict(type="assistant", timestamp=iso(at), title=SYNTHETIC_MARKER, sessionId=SYNTHETIC_MARKER,
                message=dict(id=mid, content=[dict(text=SYNTHETIC_MARKER)], model="claude-example",
                             usage=dict(input_tokens=4, cache_read_input_tokens=21,
                                        cache_creation_input_tokens=11, cache_creation=dict(ephemeral_1h_input_tokens=8),
                                        output_tokens=output, speed="fast")))


def context(turn="turn", model="gpt-example"):
    return dict(type="turn_context", payload=dict(turn_id=turn, model=model, effort="high", cwd=SYNTHETIC_MARKER))


def event(kind, at=0, **kw):
    return dict(type="event_msg", timestamp=iso(at), payload=dict(type=kind, **kw))


def token(total=73, at=10, limits=True):
    last = dict(input_tokens=60, cached_input_tokens=31, cache_write_input_tokens=9, output_tokens=13,
                reasoning_output_tokens=6, total_tokens=73)
    rates = dict(plan_type="pro", limit_id="codex", credits=dict(balance="123456.789", has_credits=True),
                 primary=dict(used_percent=3.125, window_minutes=300, resets_at=BASE // 1000 + 513)) if limits else None
    return event("token_count", at, info=dict(total_token_usage=dict(total_tokens=total), last_token_usage=last),
                 rate_limits=rates)


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.followed = True
        self.send_response(200)
        self.end_headers()

    def log_message(self, *args):
        pass

    def do_POST(self):
        tower = self.server
        size = int(self.headers["Content-Length"])
        data = json.loads(self.rfile.read(size))
        tower.received.append((self.path, data))
        status = tower.status
        if type(data.get("sent")) is not int:
            status = 400
        elif tower.clock and (abs(tower.clock - data["sent"]) > 300000 or
                              any(usage.due(r) > tower.clock + 300000 for r in data["rows"] + data["bars"])):
            status = 503
        elif tower.bps and size * 8 / tower.bps > 30:
            status = 408
        if status == 200:
            for r in data["rows"]:
                old = tower.rows.get(r["k"])
                if not old or old["output"] < r["output"] or (old.get("unsure") and not r.get("unsure")):
                    tower.rows[r["k"]] = r
        tower.arrived.set()
        tower.reply.wait(10)
        try:
            self.send_response(status)
            if status == 302:
                self.send_header("Location", "/redirected")
            self.end_headers()
            reply = dict(ok=True, batch=tower.wrong or data["batch"], bad=tower.bad)
            if status == 503:
                reply = dict(ok=False, reason="clock")
            self.wfile.write(usage.pack(reply).encode())
        except OSError:
            pass


@contextlib.contextmanager
def fake_tower():
    for port in range(45100, 45150):
        try:
            server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
            break
        except OSError:
            continue
    else:
        raise RuntimeError("No free test port")
    server.url = "http://127.0.0.1:%s" % port
    server.status, server.wrong = 200, None
    server.clock = server.bps = server.bad = 0
    server.rows, server.received = {}, []
    server.arrived, server.reply = threading.Event(), threading.Event()
    server.reply.set()
    worker = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
    worker.start()
    try:
        yield server
    finally:
        server.reply.set()
        server.shutdown()
        server.server_close()
        worker.join()


class Collector(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=ROOT)
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.state = self.home / "meter"
        self.cc = self.home / ".claude" / "projects" / SYNTHETIC_MARKER / "main.jsonl"
        self.cx = self.home / ".codex" / "sessions" / "2025/06/16/rollout-fixture.jsonl"
        self.auth = self.home / ".codex" / "auth.json"
        self.t3 = self.home / ".t3"
        self.env = dict(HOME=tmp.name, T3CODE_HOME=str(self.t3), CODEX_HOME="", CLAUDE_CONFIG_DIR="",
                        MEISTERMOTO_USAGE_DIR=str(self.state), MEISTERMOTO_TANK_ALIASES=str(self.home / "no-tank-aliases.json"),
                        TMPDIR=tmp.name, NO_PROXY="127.0.0.1")
        self.enter(patch.dict(os.environ, self.env))
        self.enter(patch.object(usage, "T3", str(self.t3)))
        self.enter(patch.object(usage, "reported", set()))
        self.db = usage.open_db(self.state)
        self.addCleanup(self.db.close)
        self.scanner = usage.Scanner(self.db)

    def enter(self, cm):
        result = cm.__enter__()
        self.addCleanup(cm.__exit__, None, None, None)
        return result

    def pending(self, prefix="r"):
        return [json.loads(body) for (body,) in self.db.execute("select body from outbox where id like ? order by rowid",
                                                               (prefix + "%",))]

    def scan(self):
        self.assertTrue(self.scanner.scan())

    def observe(self):
        # Keep the scan in the same synthetic login period as the fixture.
        self.enter(patch.object(usage, "now", return_value=BASE + 1000))
        self.scanner.ledger.refresh(BASE - 1, False)

    def test_creator_is_only_a_hint_and_login_conflict_prevents_bars(self):
        write(self.auth, dict(tokens=dict(account_id="today")))
        append(self.cx, dict(type="session_meta", payload=dict(id="s", creator_account_id="past")), token())
        with patch.object(usage, "now", return_value=BASE + 100):
            self.scan()
        old = usage.tank("codex", "past")
        self.assertEqual(self.pending()[0]["tank"], old)
        self.assertFalse(self.pending("b"))
        self.assertTrue(self.pending()[0]["unsure"])
        self.assertEqual(self.db.execute("select count(*) from anchor").fetchone()[0], 0)
        append(self.cx, token(146, 130))
        with patch.object(usage, "now", return_value=BASE + 200):
            self.scan()
        self.assertEqual(self.pending()[-1]["tank"], usage.tank("codex", "today"))
        self.assertTrue(self.pending()[-1]["unsure"])
        self.assertFalse(self.pending("b"))

    def test_creator_cannot_seed_another_home(self):
        append(self.cx, dict(type="session_meta", payload=dict(id="s", creator_account_id="past")), token())
        append(self.home / ".codex-alt/sessions/other.jsonl", context("other"), token(at=18))
        self.scan()
        self.assertEqual({r["tank"] for r in self.pending()}, {"unassigned:codex", usage.tank("codex", "past")})
        self.assertFalse(self.pending("b"))

    def test_resumed_session_and_changed_plan_under_a_trusted_login(self):
        write(self.auth, dict(tokens=dict(account_id=ACCOUNT)))
        self.observe()
        append(self.cx, context("seed"), token())
        self.scan()
        other = self.cx.with_name("resumed.jsonl")
        changed = token(146, 30)
        changed["payload"]["rate_limits"]["plan_type"] = "plus"
        contradicted = token(219, 40)
        contradicted["payload"]["account_id"] = "elsewhere"
        append(other, dict(type="session_meta", payload=dict(id="resume", creator_account_id="old")),
               token(at=20), changed, contradicted)
        self.scan()
        rows = {r["at"]-BASE: r for r in self.pending()}
        for at in (10, 20, 30):
            self.assertNotIn("unsure", rows[at])
            self.assertEqual(rows[at]["tank"], usage.tank("codex", ACCOUNT))
        self.assertTrue(rows[40]["unsure"])
        self.assertEqual({b["read"]-BASE: b["plan"] for b in self.pending("b")},
                         {10: "pro", 20: "pro", 30: "plus"})

    def test_revisit_unobserved_requests_and_bars_only_while_window_open(self):
        write(self.auth, dict(tokens=dict(account_id=ACCOUNT)))
        append(self.cx, context("backfill"), token(), token(at=12))
        expired = token(146, 20)
        expired["payload"]["rate_limits"]["primary"]["resets_at"] = BASE // 1000 + 2
        append(self.cx, expired)
        with patch.object(usage, "now", return_value=BASE + 100):
            self.scan()
        self.assertEqual(len(self.pending()), 2)
        self.assertTrue(all(r["unsure"] for r in self.pending()))
        self.assertFalse(self.pending("b"))
        with self.db:
            self.db.execute("delete from outbox")  # original rows acknowledged
        self.scanner = usage.Scanner(self.db)
        # Prove both windows after the first one has already closed. Keep
        # the original log untouched so the cursor cannot cause a correction.
        copy = token(at=1500)
        copy["payload"]["rate_limits"] = expired["payload"]["rate_limits"]
        append(self.cx.with_name("fresh.jsonl"), context("fresh"), copy, token(146, 2400))
        with patch.object(usage, "now", return_value=BASE + 2600):
            self.scan()
        self.assertEqual(sorted(r["at"] - BASE for r in self.pending()), [10, 1500, 2400])
        self.assertTrue(all("unsure" not in r for r in self.pending()))
        self.assertEqual(sorted(b["read"] - BASE for b in self.pending("b")), [10, 12, 1500, 2400])
        self.assertEqual(self.db.execute("select count(*) from deferred").fetchone()[0], 0)

    def test_switch_in_gap_only_corrected_with_independent_window_proof(self):
        write(self.auth, dict(tokens=dict(account_id="first")))
        with patch.object(usage, "now", return_value=BASE):
            self.scan()
        append(self.cx, context(), token(at=80000))
        with patch.object(usage, "now", return_value=BASE + 310000):
            self.scan()
        self.assertTrue(self.pending()[0]["unsure"])
        self.assertFalse(self.pending("b"))
        write(self.auth, dict(tokens=dict(account_id="second")))
        with patch.object(usage, "now", return_value=BASE + 320000):
            self.scan()
        append(self.cx, token(146, 321000))
        with patch.object(usage, "now", return_value=BASE + 322000):
            self.scan()
        self.assertEqual(len(self.pending()), 2)
        self.assertEqual(len(self.pending("b")), 2)
        for record in self.pending() + self.pending("b"):
            self.assertEqual(record["tank"], usage.tank("codex", "second"))
            self.assertNotIn("unsure", record)

    def test_kill_during_window_correction(self):
        write(self.auth, dict(tokens=dict(account_id=ACCOUNT)))
        append(self.cx, context(), token())
        with fake_tower() as tower:
            with patch.object(usage, "now", return_value=BASE + 100):
                self.scan()
            usage.Sender(self.db, tower.url).send(0)
            self.assertTrue(next(iter(tower.rows.values()))["unsure"])
            append(self.cx, token(146, 200))
            # Die inside the transaction that upgrades an acknowledged row.
            crash = """
import os, signal, sys
sys.path.insert(0, os.getcwd())
import usage
usage.now = lambda: int(sys.argv[1]) + 300
scanner = usage.Scanner(usage.open_db(usage.STATE))
accept = scanner.ledger.accept
def interrupt(who, uncertain, row, *args):
    accept(who, uncertain, row, *args)
    if not uncertain and row and row['at'] == int(sys.argv[1]) + 10:
        os.kill(os.getpid(), signal.SIGKILL)
scanner.ledger.accept = interrupt
scanner.scan()
"""
            proc = subprocess.run([sys.executable, "-I", "-B", "-c", crash, str(BASE)], timeout=10)
            self.assertEqual(proc.returncode, -9)
            self.scanner = usage.Scanner(self.db)
            with patch.object(usage, "now", return_value=BASE + 400):
                self.scan()
            usage.Sender(self.db, tower.url).send(0)
            self.assertEqual(len(tower.rows), 2)
            self.assertTrue(all("unsure" not in r for r in tower.rows.values()))
            self.assertEqual(sorted(b["read"] - BASE for b in tower.received[-1][1]["bars"] if b["seen"] is None),
                             [10, 200])
            self.assertFalse(self.pending(""))
            self.assertEqual(self.db.execute("select count(*) from deferred").fetchone()[0], 0)

    def test_random_switches_collisions_and_disagreeing_evidence(self):
        rng = random.Random(319)
        truth, ambiguous, guaranteed = {}, set(), set()
        def add(at, account, shared, creator=None, explicit=None, plan="pro"):
            record = token(at=at)
            rates = record["payload"]["rate_limits"]
            rates["primary"]["resets_at"] += 9 if shared else account
            rates["plan_type"] = plan
            if explicit is not None:
                record["payload"]["account_id"] = str(explicit)
            path = self.cx.with_name("record%d.jsonl" % at)
            meta = dict(id=str(at), creator_account_id=str(creator) if creator is not None else None)
            append(path, dict(type="session_meta", payload=meta), record)
            truth[BASE + at] = usage.tank("codex", str(account))
            if shared or (explicit is not None and explicit != account):
                ambiguous.add(BASE + at)
            elif creator in (None, account) or at > 1000:
                guaranteed.add(BASE + at)

        for at in range(1, 121):
            add(at, rng.randrange(2), rng.randrange(3) == 0, rng.choice([None, 0, 1]), rng.choice([None, 0, 1]))
        with patch.object(usage, "now", return_value=BASE + 500):
            self.scan()
        self.assertEqual(len(self.pending()), 120)
        self.assertTrue(all(r["unsure"] for r in self.pending()))
        self.assertFalse(self.pending("b"))
        # Both accounts prove an individual reset and collide on another
        # reset. Present the whole history in one pass.
        self.scanner = usage.Scanner(self.db)
        for period, who in enumerate([0, 1] + [rng.randrange(2) for _ in range(8)]):
            start = 2000 + 1000 * period
            write(self.auth, dict(tokens=dict(account_id=str(who))))
            self.scanner.ledger.refresh(BASE + start, False)
            add(start + 1, who, False)
            add(start + 2, who, True)
            for at in range(start + 3, start + 21):
                add(at, who, rng.randrange(3) == 0, rng.choice([None, 0, 1]), rng.choice([None, 0, 1]),
                    rng.choice(["plus", "pro"]))
            self.scanner.ledger.refresh(BASE + start + 30, False)
        with patch.object(usage, "now", return_value=BASE + 12000):
            self.scan()
        self.assertEqual(len(self.pending()), len(truth))
        known = {r["at"]: r["tank"] for r in self.pending() if not r.get("unsure")}
        bars = {b["read"]: b["tank"] for b in self.pending("b")}
        self.assertTrue(guaranteed <= set(known))
        self.assertFalse(ambiguous & set(known))
        self.assertEqual(known, {at: truth[at] for at in known})
        self.assertEqual(bars, known)

    def test_window_conflicts_do_not_emit_bars(self):
        write(self.auth, dict(tokens=dict(account_id=ACCOUNT)))
        self.observe()
        append(self.cx, context("origin"), token())
        self.scan()
        other = self.home / ".codex-alt/sessions/other.jsonl"
        append(other, dict(type="session_meta", payload=dict(id="s", creator_account_id="someone-else")), token(at=18))
        changed = token(at=20)
        changed["payload"]["rate_limits"]["plan_type"] = "plus"
        append(other.with_name("other-plan.jsonl"), context("other-plan"), changed)
        self.scan()
        self.assertEqual(len(self.pending("b")), 1)
        self.assertTrue(all(r["unsure"] for r in self.pending()[1:]))
        self.assertEqual(self.pending()[1]["tank"], usage.tank("codex", ACCOUNT))

    def test_reconfirm_during_scan_and_preserve_confirmed_on_rollback(self):
        write(self.auth, dict(tokens=dict(account_id=ACCOUNT)))
        write(self.home / ".claude.json", dict(oauthAccount=dict(accountUuid=ACCOUNT)))
        append(self.cc, assistant(at=10))
        append(self.cx, token())
        t = [BASE]
        real = self.scanner.follow
        def follow(*args):
            real(*args)
            t[0] = BASE + 50
        with patch.object(usage, "now", side_effect=lambda: t[0]), patch.object(self.scanner, "follow", side_effect=follow):
            self.scan()
        self.assertTrue(all("unsure" not in r for r in self.pending()))
        self.assertEqual(len(self.pending("b")), 1)

    def test_confirmation_never_moves_backwards(self):
        write(self.auth, dict(tokens=dict(account_id=ACCOUNT)))
        self.observe()
        self.scanner.ledger.refresh(BASE + 100, False)
        self.scanner.ledger.refresh(BASE - 500, False)
        self.assertEqual(self.db.execute("select confirmed from login where tank is not null").fetchone()[0], BASE + 100)

    def test_sleep_or_restart_cannot_certify_an_unobserved_account_switch(self):
        write(self.auth, dict(tokens=dict(account_id=ACCOUNT)))
        write(self.home / ".claude.json", dict(oauthAccount=dict(accountUuid=ACCOUNT)))
        with patch.object(usage, "now", return_value=BASE):
            self.scan()
        # A -> B -> A while the collector is asleep. Neither provider logs
        # the switch. The account at the two ends doesn't cover the gap.
        append(self.cx, context(), token(at=80000, limits=False))
        append(self.cc, assistant("gap", at=80000))
        self.scanner = usage.Scanner(self.db)
        with patch.object(usage, "now", return_value=BASE + 300001):
            self.scan()
        self.assertEqual(len(self.pending()), 2)
        self.assertTrue(all(r["unsure"] for r in self.pending()))
        append(self.cx, token(146, 300010, False))
        append(self.cc, assistant("awake", at=300010))
        with patch.object(usage, "now", return_value=BASE + 600001):
            self.scan()
        self.assertEqual(len(self.pending()), 4)
        self.assertTrue(all("unsure" not in r for r in self.pending()[2:]))

    def test_slow_pass_keeps_confirming_the_login(self):
        write(self.auth, dict(tokens=dict(account_id=ACCOUNT)))
        append(self.cx, context(), token(at=360100, limits=False))
        t = [0]
        with fake_tower() as tower, patch.object(usage, "now", side_effect=lambda: BASE + t[0]), \
                patch.object(usage, "clock", side_effect=lambda: t[0]):
            scanner = usage.Scanner(self.db, usage.Sender(self.db, tower.url))
            follow = scanner.follow
            def slow(*args):
                for _ in range(7):
                    t[0] += 60000
                    scanner.tick()
                follow(*args)
            with patch.object(scanner, "follow", side_effect=slow):
                self.assertTrue(scanner.scan())
            scanner.sender.send(t[0] + 500)
            self.assertEqual(len(tower.rows), 1)
            self.assertNotIn("unsure", next(iter(tower.rows.values())))

    def test_switch_gap_and_corrections(self):
        write(self.auth, dict(tokens=dict(account_id="before")))
        with patch.object(usage, "now", return_value=BASE):
            self.scan()
        write(self.auth, dict(tokens=dict(account_id="after")))
        append(self.cx, token())
        with patch.object(usage, "now", return_value=BASE + 5000):
            self.scan()
        self.assertTrue(self.pending()[0]["unsure"])
        self.assertEqual(self.pending("b"), [])
        append(self.cc, assistant())
        self.scan()
        self.assertEqual(self.pending()[-1]["tank"], "unassigned:claude")
        append(self.cc, dict(assistant(), accountUuid=ACCOUNT))
        self.scan()
        self.assertNotIn("unsure", self.pending()[-1])
        append(self.cc, assistant(output=16))
        self.scan()
        self.assertEqual(self.pending()[-1]["tank"], usage.tank("claude", ACCOUNT))
        self.assertEqual(self.pending()[-1]["output"], 16)
        self.assertNotIn("unsure", self.pending()[-1])

    def test_smaller_known_copy_preserves_larger_counts_in_either_order(self):
        append(self.cc, assistant("a", 90), assistant("b", 90))
        self.scan()
        with self.db:
            self.db.execute("delete from outbox where id=?", ("r" + self.pending()[1]["k"],))
        append(self.cc, dict(assistant("a", 20), accountUuid=ACCOUNT),
               dict(assistant("b", 20), accountUuid=ACCOUNT))
        self.scan()
        self.assertEqual(len(self.pending()), 2)
        self.assertEqual(self.pending()[0]["output"], 90)
        self.assertTrue(all("unsure" not in r for r in self.pending()))
        self.assertEqual(self.db.execute("select count(*) from request where output=90 and uncertain=0").fetchone()[0], 2)

    def test_incomplete_login_and_bad_unicode_are_not_logouts(self):
        write(self.auth, dict(tokens=dict(account_id=ACCOUNT)))
        self.scan()
        for i, data in enumerate(("{", json.dumps(dict(tokens=dict(account_id="\ud800"))))):
            self.auth.write_text(data)
            append(self.cx, token(100 + i, 20 + i))
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertIsNone(self.scanner.scan())
            self.assertEqual(self.pending()[-1]["tank"], usage.tank("codex", ACCOUNT))
            self.assertEqual(self.db.execute("select count(*) from login where tank is null").fetchone()[0], 1)

    def test_incomplete_lines_block_coverage_and_recover(self):
        for size in (20, usage.LINE + 100):
            self.cc.parent.mkdir(parents=True, exist_ok=True)
            self.cc.write_bytes(b'{"data":"' + b'x' * size)
            self.assertIsNone(self.scanner.scan())
            self.assertIsNone(usage.Scanner(self.db).scan())
            append(self.cc, b'"}\n')
            self.scan()
        append(self.cc, dict(assistant(), extra={str(i):"a" * 800 for i in range(400)}))
        with contextlib.redirect_stderr(io.StringIO()):
            self.scan()
            self.scan()
            self.assertEqual((self.scanner.bad_files, self.scanner.lost), (1, 1))

    def test_unreadable_folder_and_dangling_link(self):
        append(self.cc, assistant())
        (self.cc.parent / "broken.jsonl").symlink_to(self.home / "gone")
        self.scan()
        real = os.stat
        def denied(path, *args, **kw):
            if os.fspath(path) == str(self.home / ".claude/projects"):
                raise PermissionError()
            return real(path, *args, **kw)
        with patch.object(os, "stat", side_effect=denied), contextlib.redirect_stderr(io.StringIO()):
            self.assertIsNone(self.scanner.scan())

    def test_walk_active_before_archive(self):
        path = self.home / ".codex"
        append(self.cx, token())
        target = path / "archived_sessions"
        target.mkdir()
        ordered = {("codex", str(target)): {"a"}, ("codex", str(path / "sessions")): {"a"}}
        walk = os.walk
        def move(root, **options):
            if root.endswith("/sessions") and self.cx.exists():
                self.cx.rename(target / "moved.jsonl")
            yield from walk(root, **options)
        with patch.object(os, "walk", side_effect=move):
            self.assertEqual(len(usage.files(ordered, self.fail)), 1)

    def test_fork_history_and_first_independent_request(self):
        append(self.cx, dict(type="session_meta", payload=dict(id="a")),
               token(), token(146, 20), token(219, 30), token(365, 50))
        append(self.cx.with_name("fork.jsonl"), dict(type="session_meta", payload=dict(id="b", forked_from_id="a")),
               token(at=11), token(146, 21), token(219, 31), token(292, 41), token(365, 51))
        self.scan()
        self.assertEqual(sorted(r["at"] - BASE for r in self.pending()), [10, 20, 30, 41, 50, 51])

    def test_replayed_and_rekeyed_forks_survive_archive_compression_replacement_and_restore(self):
        append(self.cx, dict(type="session_meta", payload=dict(id="a")), token(), token(146, 20), token(219, 30))
        fork = self.cx.with_name("fork.jsonl")
        append(fork, dict(type="session_meta", payload=dict(id="b", forked_from_id="a")),
               token(at=11), token(146, 21), token(219, 31), token(292, 41))
        other = self.cx.with_name("orphan.jsonl")
        append(other, dict(type="session_meta", payload=dict(id="c", forked_from_id="elsewhere")),
               token(146, 22), token(219, 32))
        self.scan()
        self.assertEqual(len(self.pending()), 6)
        archive = self.auth.parent / "archived_sessions"
        archive.mkdir()
        def restart():
            with self.db:
                self.db.execute("delete from outbox")
            with contextlib.closing(usage.open_db(self.state)) as db:
                self.assertTrue(usage.Scanner(db).scan())
                self.assertEqual(db.execute("select count(*) from request").fetchone()[0], 6)
            self.assertFalse(self.pending())
        for path in (fork, other):
            content = path.read_bytes()
            moved = path.rename(archive / path.name)
            restart()
            if shutil.which("zstd"):
                subprocess.run(["zstd", "-q", "--rm", str(moved)], check=True)
                restart()
            replacement = archive / "replacement"
            replacement.write_bytes(content)
            replacement.replace(moved)
            restart()
            path.write_bytes(content)
            restart()

    def test_unrelated_partial_and_broken_files_do_not_hold_forks(self):
        append(self.cx, dict(type="session_meta", payload=dict(id="p")), token())
        append(self.cx.with_name("q.jsonl"), dict(type="session_meta", payload=dict(id="q", forked_from_id="p")),
               token(), token(146, 20))
        append(self.cc, b'{"usage":\n', b'{"usage":')
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertIsNone(self.scanner.scan())
            self.assertEqual(len(self.pending()), 2)
            self.assertEqual(self.scanner.bad_files, 1)
            self.assertEqual(self.scanner.lost, 1)
            self.assertIsNone(self.scanner.scan())
            self.assertEqual(self.scanner.lost, 1)

    def test_broken_records_count_once_without_blocking_valid_neighbors(self):
        append(self.cc, assistant("a"), b"broken\n", dict(assistant("lost"), timestamp=None), assistant("b"))
        with contextlib.redirect_stderr(io.StringIO()):
            self.scan()
            self.scanner = usage.Scanner(self.db)
            self.scan()
        self.assertEqual(len(self.pending()), 2)
        self.assertEqual((self.scanner.bad_files, self.scanner.lost), (1, 2))

    def test_partial_tail_expires_and_is_read_when_file_grows(self):
        raw = usage.pack(assistant()).encode()
        append(self.cc, raw[:25])
        with patch.object(usage, "now", return_value=BASE), patch.object(usage, "clock", return_value=1000):
            self.assertIsNone(self.scanner.scan())
        with patch.object(usage, "now", return_value=BASE + 601000), patch.object(usage, "clock", return_value=602000):
            self.scanner = usage.Scanner(self.db)
            self.scan()
            self.assertEqual(self.scanner.bad_files, 1)
            append(self.cc, raw[25:] + b"\n")
            self.scan()
            self.assertEqual(len(self.pending()), 1)
            self.assertEqual(self.scanner.bad_files, 0)

    def test_unreadable_file_expires_independently_and_recovers(self):
        append(self.cc, assistant())
        with patch.object(self.scanner, "follow", side_effect=PermissionError()), contextlib.redirect_stderr(io.StringIO()):
            with patch.object(usage, "clock", return_value=1000):
                self.assertIsNone(self.scanner.scan())
            with patch.object(usage, "clock", return_value=602000):
                self.scan()
                self.assertEqual(self.scanner.bad_files, 1)
        self.scan()
        self.assertEqual(len(self.pending()), 1)
        self.assertEqual(self.scanner.bad_files, 0)

    def test_fork_missing_and_unreadable_parent(self):
        append(self.cx, dict(type="session_meta", payload=dict(id="q", parent_thread_id="p")), token(at=20))
        self.assertIsNone(self.scanner.scan())
        self.assertEqual(self.pending(), [])
        parent = self.cx.with_name("parent.jsonl")
        append(parent, dict(type="session_meta", payload=dict(id="p")), token())
        with patch.object(self.scanner, "follow", side_effect=PermissionError()), contextlib.redirect_stderr(io.StringIO()):
            self.assertIsNone(self.scanner.scan())
        self.assertEqual(self.pending(), [])
        self.scan()
        self.assertEqual([r["at"] for r in self.pending()], [BASE + 10])

    def test_fork_parent_timeout_during_clock_rollback(self):
        append(self.cx, dict(type="session_meta", payload=dict(id="q", parent_thread_id="p")), token())
        with patch.object(usage, "clock", return_value=10000):
            self.assertIsNone(self.scanner.scan())
        with patch.object(usage, "clock", return_value=320000), patch.object(usage, "now", return_value=BASE):
            self.scan()
        self.assertEqual(len(self.pending()), 1)

    def test_heartbeat_without_coverage_and_no_redirects(self):
        with fake_tower() as tower, contextlib.redirect_stderr(io.StringIO()):
            sender = usage.Sender(self.db, tower.url)
            sender.send(0)
            self.assertEqual(len(tower.received), 1)
            self.assertNotIn("caught", tower.received[0][1])
            tower.status = 302
            append(self.cc, assistant())
            self.scan()
            sender.send(301000)
            self.assertFalse(getattr(tower, "followed", False))
            self.assertTrue(self.pending())

    def test_monotonic_refresh_after_wall_clock_rollback(self):
        write(self.home / ".claude.json", dict(cachedUsageUtilization=dict(
            fetchedAtMs=BASE, accountUuid=ACCOUNT, utilization=dict(five_hour=dict(utilization=55)))))
        with patch.object(usage, "now", return_value=BASE), patch.object(time, "monotonic", return_value=10):
            self.scan()
        with patch.object(usage, "now", return_value=BASE-3600000), patch.object(time, "monotonic", return_value=71):
            self.scan()
        self.assertEqual(len(self.pending("s")), 2)

    def test_scoped_bar_text(self):
        limit = dict(kind="weekly", group="week", percent=7, scope=dict(model=dict(display_name="Opus 5.6")))
        cache = dict(accountUuid=ACCOUNT, fetchedAtMs=BASE, utilization=dict(limits=[limit]))
        b, = usage.claude_bars(cache, None, BASE)
        self.assertEqual((b["name"], b["part"]), ("Opus 5.6", "weekly:Opus 5.6"))
        limit["scope"]["model"]["display_name"] = "bad/name"
        self.assertFalse(any(usage.claude_bars(cache, None, BASE)))

    def test_fuel_privacy_and_precision(self):
        write(self.auth, dict(tokens=dict(account_id=ACCOUNT, email=SYNTHETIC_MARKER + "@example.org")))
        write(self.home / ".claude.json", dict(
            oauthAccount=dict(accountUuid=ACCOUNT, organizationRateLimitTier="tier_a", emailAddress=SYNTHETIC_MARKER),
            cachedUsageUtilization=dict(accountUuid=ACCOUNT, fetchedAtMs=BASE,
                utilization=dict(limits=[dict(kind="weekly_all", group="week", percent=8, percent_precise=8.125,
                                             resets_at=iso(1000)), dict(kind="weekly", percent=12,
                                             scope=dict(model=dict(display_name="Opus")))]))))
        self.observe()
        sample = assistant(SYNTHETIC_MARKER)
        sample["message"]["model"] = "model/" + SYNTHETIC_MARKER
        sample["message"]["usage"]["speed"] = "odd " + SYNTHETIC_MARKER
        append(self.cc, dict(type="user", message=dict(content=SYNTHETIC_MARKER)), sample)
        append(self.cx, dict(type="response_item", payload=dict(command=SYNTHETIC_MARKER)),
               dict(type="session_meta", payload=dict(id=SYNTHETIC_MARKER, creator_account_id=ACCOUNT)),
               context(SYNTHETIC_MARKER, "gpt-" + SYNTHETIC_MARKER), token())
        self.scan()
        rows = {r["app"]: r for r in self.pending()}
        live = {b["part"]: b for b in self.pending("s")}
        self.assertEqual(rows["claude"]["tank"], reporter.Fuel.claude(self.home, None)["id"])
        self.assertEqual(rows["codex"]["tank"], reporter.Fuel.codex(self.auth.parent, None)["id"])
        self.assertEqual(live["weekly_all"]["left"], 91.875)
        self.assertEqual(live["weekly_all"]["plan"], "tier_a")
        self.assertTrue(live["weekly:Opus"]["scoped"])
        self.assertEqual(live["weekly_all"]["resets"], BASE + 1000)
        self.assertEqual(live["codex:primary"]["left"], 96.875)
        self.assertEqual(live["codex:primary"]["read"], BASE + 10)
        self.assertEqual(live["codex:primary"]["plan"], "pro")
        self.assertGreater(live["codex:primary"]["seen"], BASE)
        self.assertIsNone(self.pending("b")[0]["seen"])
        self.assertIsNone(rows["claude"]["speed"])
        for r in rows.values():
            self.assertIsNone(r["model"])
            self.assertRegex(r["k"], "^[0-9a-f]{32}$")
        self.assertEqual(self.state.stat().st_mode & 0o777, 0o700)
        for path in self.state.iterdir():
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertNotIn(SYNTHETIC_MARKER.encode(), path.read_bytes())
            self.assertNotIn(ACCOUNT.encode(), path.read_bytes())
            self.assertNotIn(b"123456.789", path.read_bytes())
        with fake_tower() as tower:
            usage.Sender(self.db, tower.url).send(usage.now())
            path, data = tower.received[0]
            self.assertEqual(path, "/usage")
            self.assertEqual(set(data), {"v", "batch", "rows", "bars", "sent"})
            self.assertTrue(all(set(r) - {"unsure"} == ROW for r in data["rows"]))
            self.assertNotIn("unsure", rows["claude"])
            self.assertNotIn("unsure", rows["codex"])
            self.assertTrue(all(set(b) == BAR for b in data["bars"]))
            self.assertNotIn(SYNTHETIC_MARKER, json.dumps(data))
            self.assertNotIn(ACCOUNT, json.dumps(data))
            self.assertNotIn("123456.789", json.dumps(data))
            append(self.cc, b'{"usage":"DO NOT EXPORT"\n')
            result = subprocess.run([sys.executable, "-I", "usage.py", "--once"], capture_output=True, check=True,
                                    env=dict(os.environ, MEISTERMOTO_TOWER=tower.url))
            self.assertEqual(len(tower.received), 1)
            self.assertNotIn(SYNTHETIC_MARKER.encode(), result.stdout + result.stderr)
            self.assertEqual(result.stderr.strip(), b"JSONDecodeError")
            summary = json.loads(result.stdout)
            self.assertEqual(summary["rows"], 2)
            self.assertEqual(summary["uncertain"], 2)
            self.assertTrue(all(type(value) is int for value in summary.values()))
        self.assertEqual(self.pending(""), [])

    def test_tank_ids_are_sha256_without_alias_mapping(self):
        # Frozen outputs from the previous collector for the synthetic example-account.
        legacy = {"claude": "096894e96300b4e77b79", "codex": "899fadefd399483ded4d"}
        for app in ("claude", "codex"):
            new = hashlib.sha256((app + ":" + ACCOUNT).encode()).hexdigest()[:20]
            self.assertEqual(usage.tank(app, ACCOUNT), new)
            self.assertEqual(reporter.mapped_tank_id(app, ACCOUNT), new)
            self.assertNotEqual(usage.tank(app, ACCOUNT), legacy[app])
            self.assertNotIn(ACCOUNT, usage.tank(app, ACCOUNT))
        self.assertRegex(usage.tank("claude", ACCOUNT), "^[0-9a-f]{20}$")

    def test_tank_alias_mapping_preserves_established_ids(self):
        established = {"claude": "a" * 20, "codex": "b" * 20}
        aliases = {hashlib.sha256((app + ":" + ACCOUNT).encode()).hexdigest()[:20]: established[app]
                   for app in established}
        path = self.home / "tank-aliases.json"
        path.write_text(json.dumps(aliases))
        self.assertNotIn(ACCOUNT.encode(), path.read_bytes())
        with patch.dict(os.environ, dict(MEISTERMOTO_TANK_ALIASES=str(path))):
            for app in established:
                self.assertEqual(usage.tank(app, ACCOUNT), established[app])
                self.assertEqual(reporter.mapped_tank_id(app, ACCOUNT), established[app])
            write(self.home / ".claude.json", dict(cachedUsageUtilization=dict(
                accountUuid=ACCOUNT, fetchedAtMs=BASE,
                utilization=dict(limits=[dict(kind="session", percent=25)]))))
            self.assertEqual(reporter.Fuel.claude(self.home, None)["id"], established["claude"])

    def test_tank_alias_mapping_rejects_invalid_and_non_injective(self):
        new = hashlib.sha256(("claude:" + ACCOUNT).encode()).hexdigest()[:20]
        other = hashlib.sha256(("codex:" + ACCOUNT).encode()).hexdigest()[:20]
        cases = ["not json", json.dumps(["x"]), json.dumps({new: "A" * 20}),
                 json.dumps({new.upper(): "a" * 20}), json.dumps({new: "abc"}),
                 json.dumps({new: "a" * 20, other: "a" * 20}), json.dumps({new: {"x": 1}})]
        for i, text in enumerate(cases):
            path = self.home / ("bad-aliases-%d.json" % i)
            path.write_text(text)
            with patch.dict(os.environ, dict(MEISTERMOTO_TANK_ALIASES=str(path))):
                with self.assertRaises(ValueError, msg=text):
                    usage.tank("claude", ACCOUNT)
                with self.assertRaises(ValueError, msg=text):
                    reporter.mapped_tank_id("claude", ACCOUNT)

    def test_claude_stream_resume_fork_subagent_and_reinstall(self):
        append(self.cc, assistant(output=1), assistant(output=6), assistant(output=2))
        fork = self.cc.with_name("fork.jsonl")
        append(fork, dict(assistant(output=7, at=9), forkedFrom=SYNTHETIC_MARKER), assistant("other"))
        append(self.cc.parent / "subagents" / "child.jsonl", assistant("child"))
        self.scan()
        rows = self.pending()
        self.assertEqual(len(rows), 3)
        self.assertTrue(all((r["input"], r["cached"], r["write5"], r["write1"], r["output"], r["speed"])
                            == (4, 21, 3, 8, 7, "fast") for r in rows))
        before = {r["k"] for r in rows}
        self.db.execute("delete from outbox")
        self.db.commit()
        append(self.cc, assistant(output=7, at=12))
        self.scan()
        self.assertEqual(self.pending(), [])
        append(self.cc, assistant(output=15, at=14))
        self.scan()
        self.assertEqual([r["output"] for r in self.pending()], [15])
        self.assertIn(self.pending()[0]["k"], before)
        with contextlib.closing(usage.open_db(self.home / "new")) as db:
            usage.Scanner(db).scan()
            self.assertEqual({k for k, in db.execute("select k from request")}, before)

    def test_codex_resume_fork_compaction_and_copies(self):
        write(self.auth, dict(tokens=dict(account_id=ACCOUNT)))
        self.observe()
        settings = event("thread_settings_applied", thread_settings=dict(service_tier="fast"))
        parent = [dict(type="session_meta", payload=dict(id="p", creator_account_id=ACCOUNT)), settings, context(), token()]
        append(self.cx, *parent, token(at=12))
        self.scan()
        self.assertEqual(len(self.pending("b")), 2)
        self.assertEqual(len(self.pending()), 1)
        self.scanner = usage.Scanner(self.db)
        append(self.cx, token(at=13), dict(type="compacted"), token(99, 15))
        # A copied rollout replays prior counts. A fork can contain just the
        # parent's context, followed by an independent turn of identical size.
        append(self.cx.with_name("copy.jsonl"), *parent, token(99, 15))
        append(self.cx.with_name("child.jsonl"), dict(type="session_meta", payload=dict(
            id="q", forked_from_id="p", parent_thread_id="p")), parent[0], context(), settings,
            context("new"), token(79, 49))
        self.scan()
        self.assertEqual(len(self.pending()), 3)
        for r in self.pending():
            self.assertEqual((r["model"], r["effort"], r["speed"]), ("gpt-example", "high", "fast"))
            self.assertEqual((r["input"], r["cached"], r["write5"], r["write1"], r["output"]),
                             (20, 31, 9, 0, 13))
        # Even after throwing away the cursors, no requests or historical
        # readings should be re-enqueued.
        with self.db:
            self.db.execute("delete from cursor")
            self.db.execute("delete from outbox")
        self.scan()
        self.assertEqual(self.pending(""), [])

    def test_separate_writes_missing_turn_and_missing_total(self):
        a = token()
        u = a["payload"]["info"]["last_token_usage"]
        u.update(total_tokens=82, cache_write_12h_input_tokens=3, speed="priority")
        append(self.cx, a, a)
        b = token(at=56)
        b["payload"]["info"].pop("total_token_usage")
        append(self.cx, b, b)
        self.scan()
        first, other = self.pending()
        self.assertEqual((first["input"], first["write5"], first["write1"], first["speed"]), (29, 6, 3, "priority"))
        self.assertEqual(other["input"], 20)

    def test_fork_opening_parent_in_other_home_read_later(self):
        parent = self.home / ".codex-other/sessions/parent.jsonl"
        write(self.home / ".codex-other/auth.json", dict(tokens=dict(account_id="parent-login")))
        write(self.auth, dict(tokens=dict(account_id="child-login")))
        append(parent, dict(type="session_meta", payload=dict(id="p")), context(), token(), token(146, 20))
        os.utime(parent, (1, 1))
        append(self.cx, dict(type="session_meta", payload=dict(id="child", forked_from_id="p")),
               dict(type="session_meta", payload=dict(id="p")), context("different"), token(146, 30), token(219, 40))
        append(self.cx.with_name("independent.jsonl"), dict(type="session_meta", payload=dict(id="other")),
               context("different"), token(146, 30))
        self.scan()
        rows = self.pending()
        self.assertEqual(sorted(r["at"] - BASE for r in rows), [10, 20, 30, 40])
        self.assertEqual(sum(r["tank"] == usage.tank("codex", "parent-login") for r in rows), 2)
        self.assertEqual(len({r["k"] for r in rows}), 4)
        # Read a second linked child after the parent is already committed.
        append(self.cx.with_name("second.jsonl"), dict(type="session_meta", payload=dict(
            id="second", source=dict(subagent=dict(thread_spawn=dict(parent_thread_id="p"))))), token(146, 50))
        self.scan()
        self.assertEqual(len(self.pending()), 4)

    def test_missing_parent_durable_opening_and_cross_machine_key(self):
        append(self.cx, dict(type="session_meta", payload=dict(id="child", parent_thread_id="p")), token(146, 30))
        with patch.object(self.scanner.ledger, "finish_forks", side_effect=InterruptedError()):
            with self.assertRaises(InterruptedError):
                self.scanner.scan()
        self.assertEqual(self.pending(), [])
        self.scanner = usage.Scanner(self.db)
        self.scan()
        self.assertEqual(len(self.pending()), 1)
        k = self.pending()[0]["k"]
        with self.db:
            self.db.execute("delete from outbox")
        self.cx.unlink()
        append(self.cx, dict(type="session_meta", payload=dict(id="p")), token(73, 10), token(146, 20))
        self.scan()
        self.assertEqual([r["at"] for r in self.pending()], [BASE + 10])
        with contextlib.closing(usage.open_db(self.home / "other")) as db:
            usage.Scanner(db).scan()
            self.assertTrue(db.execute("select 1 from request where k=?", (k,)).fetchone())

    def test_missing_parent_correction_keeps_the_rekeyed_id(self):
        write(self.auth, dict(tokens=dict(account_id=ACCOUNT)))
        append(self.cx, dict(type="session_meta", payload=dict(id="child", forked_from_id="absent")), token(146))
        with patch.object(usage, "now", return_value=BASE + 100):
            self.scan()
        first, = self.pending()
        self.assertTrue(first["unsure"])
        append(self.cx, token(219, 120))
        with patch.object(usage, "now", return_value=BASE + 200):
            self.scan()
        self.assertEqual(len(self.pending()), 2)
        self.assertIn(first["k"], {r["k"] for r in self.pending()})
        self.assertTrue(all("unsure" not in r for r in self.pending()))
        self.assertEqual(len(self.pending("b")), 2)

    def test_archiving_a_damaged_file_does_not_repeat_losses(self):
        append(self.cx, b"broken\n", b'{"token_count":\n', token())
        target = self.auth.parent / "archived_sessions/file.jsonl"
        target.parent.mkdir()
        with contextlib.redirect_stderr(io.StringIO()):
            self.scan()
            self.assertEqual(self.scanner.lost, 2)
            self.cx.rename(target)
            self.scanner = usage.Scanner(self.db)
            self.scan()
            self.assertEqual((self.scanner.bad_files, self.scanner.lost), (1, 2))
            append(target, b"broken\n")
            self.scan()
            self.assertEqual(self.scanner.lost, 3)

    def test_current_bars_every_minute_and_malformed_reset(self):
        write(self.auth, dict(tokens=dict(account_id=ACCOUNT)))
        self.observe()
        sample = token()
        sample["payload"]["rate_limits"]["primary"]["resets_at"] = SYNTHETIC_MARKER
        sample["payload"]["account_id"] = ACCOUNT
        append(self.cx, sample)
        write(self.home / ".claude.json", dict(cachedUsageUtilization=dict(
            fetchedAtMs=BASE, accountUuid=ACCOUNT, utilization=dict(five_hour=dict(utilization=55)))))
        for elapsed in (100, 30100, 60100):
            with patch.object(usage, "now", return_value=BASE + elapsed), patch.object(usage, "clock", return_value=elapsed):
                self.scan()
        self.assertEqual(len(self.pending()), 1)
        self.assertEqual(len(self.pending("b")), 1)
        self.assertEqual(len(self.pending("s")), 4)
        for b in self.pending("s"):
            self.assertIn(b["read"], (BASE, BASE + 10))
            self.assertIn(b["seen"], (BASE + 100, BASE + 60100))
            self.assertIsNone(b["resets"])

    def test_t3_custom_homes_shared_and_switched_accounts(self):
        custom = self.home / SYNTHETIC_MARKER
        write(self.t3 / "userdata/settings.json", dict(providerInstances={
            "x": dict(driver="codex", config=dict(homePath=str(custom)), displayName=SYNTHETIC_MARKER)}))
        write(custom / "auth.json", dict(tokens=dict(account_id="first")))
        path = custom / "sessions" / "a.jsonl"
        append(path, context(), token(limits=False))
        with patch.object(usage, "now", return_value=BASE + 100):
            self.scan()
        write(custom / "auth.json", dict(tokens=dict(account_id="second")))
        self.scanner = usage.Scanner(self.db)
        with patch.object(usage, "now", return_value=BASE + 70100):
            append(path, token(95, 500, False), token(130, 70101, False))
            self.scan()
        self.assertEqual([r["tank"] for r in self.pending()],
                         [usage.tank("codex", v) for v in ("first", "first", "second")])
        self.assertEqual(self.db.execute("select sum(uncertain) from request").fetchone()[0], 3)
        write(self.auth, dict(tokens=dict(account_id="different")))
        (self.auth.parent / "sessions").symlink_to(custom / "sessions", target_is_directory=True)
        (custom / "sessions" / "loop").symlink_to(custom / "sessions", target_is_directory=True)
        explicit = token(165, 150100)
        explicit["payload"]["rate_limits"]["account_id"] = "third"
        append(path, token(155, 150000, False), explicit)
        self.scanner = usage.Scanner(self.db)
        self.scan()
        self.assertEqual(self.scanner.scanned, 1)
        self.assertEqual(self.pending()[-1]["tank"], usage.tank("codex", "third"))
        self.assertTrue(self.pending()[-1]["unsure"])
        self.assertEqual(self.pending()[-2]["tank"], usage.tank("codex", "second"))
        self.assertTrue(self.pending()[-2]["unsure"])
        self.assertEqual(self.db.execute("select sum(unassigned) from request").fetchone()[0], 0)

    def test_shared_session_current_index_overrides_directory_owner(self):
        write(self.auth, dict(tokens=dict(account_id="owner")))
        alt = self.home / ".codex-other"
        write(alt / "auth.json", dict(tokens=dict(account_id="alternate")))
        append(self.cx, dict(type="session_meta", payload=dict(id=SYNTHETIC_MARKER)), token())
        (alt / "sessions").symlink_to(self.auth.parent / "sessions", target_is_directory=True)
        for path, delta in ((self.auth.parent, -3600), (alt, 60)):
            with contextlib.closing(sqlite3.connect(path / "state_5.sqlite")) as index:
                index.execute("create table threads(id,updated_at)")
                index.execute("insert into threads values(?,?)", (SYNTHETIC_MARKER, BASE // 1000 + delta))
                index.commit()
        self.scan()
        self.assertEqual(self.pending()[0]["tank"], usage.tank("codex", "alternate"))
        self.assertTrue(self.pending()[0]["unsure"])
        self.assertFalse(list(alt.glob("*.sqlite-*")))
        for path in self.state.iterdir():
            self.assertNotIn(SYNTHETIC_MARKER.encode(), path.read_bytes())

    def test_unique_bar_anchor_read_later_and_restart(self):
        write(self.auth, dict(tokens=dict(account_id="known")))
        self.observe()
        append(self.cx, dict(type="session_meta", payload=dict(id="s", creator_account_id="known")), context("first"), token())
        os.utime(self.cx, (1, 1))
        path = self.home / ".codex-other/sessions/unknown.jsonl"
        match = token(at=99)
        match["payload"]["rate_limits"]["primary"]["used_percent"] = 11
        append(path, context("other"), match)
        with patch.object(self.scanner.ledger, "finish_pending", side_effect=RuntimeError()):
            with self.assertRaises(RuntimeError):
                self.scanner.scan()
        self.assertGreaterEqual(self.db.execute("select count(*) from pending").fetchone()[0], 1)
        self.scanner = usage.Scanner(self.db)
        self.scan()
        self.assertEqual(len(self.pending()), 2)
        self.assertTrue(all(r["tank"] == usage.tank("codex", "known") for r in self.pending()))
        self.assertTrue(all("unsure" not in r for r in self.pending()))
        self.assertEqual(len(self.pending("b")), 2)
        # Shared reset + plan no longer identifies one account.
        write(self.home / ".codex-alt/auth.json", dict(tokens=dict(account_id="also")))
        self.observe()
        append(self.home / ".codex-alt/sessions/b.jsonl", dict(type="session_meta", payload=dict(
            id="new", creator_account_id="also")), context("third"), token(at=19))
        append(path, token(123, 140))
        self.scan()
        new = next(r for r in self.pending() if r["at"] == BASE + 140)
        self.assertEqual(new["tank"], "unassigned:codex")
        self.assertTrue(new["unsure"])
        self.assertFalse(any(b["tank"].startswith("unassigned:") for b in self.pending("b")))

    def test_no_login_or_shared_external_folder_is_visible(self):
        write(self.auth, dict(tokens=dict(account_id="first")))
        write(self.home / ".codex-other/auth.json", dict(tokens=dict(account_id="second")))
        outside = self.home / "shared"
        append(outside / "a.jsonl", context(), token())
        for home in (self.auth.parent, self.home / ".codex-other"):
            (home / "sessions").symlink_to(outside, target_is_directory=True)
        append(self.cc, assistant())
        self.scan()
        self.assertEqual({r["tank"] for r in self.pending()}, {"unassigned:claude", "unassigned:codex"})
        self.assertTrue(all(r["unsure"] for r in self.pending()))
        self.assertEqual(self.db.execute("select sum(unassigned) from request").fetchone()[0], 2)

    def test_partial_huge_truncate_rotate_and_newest_first(self):
        older = self.cc.with_name("old.jsonl")
        append(older, assistant("old", 10))
        os.utime(older, (1, 1))
        huge = assistant("huge", 20)
        huge["message"]["content"] = [dict(text='["\\]' * 200000 + SYNTHETIC_MARKER)]
        partial = usage.pack(assistant("partial", 30)).encode()
        append(self.cc, huge, partial[:99])
        self.assertIsNone(self.scanner.scan())
        self.assertEqual([r["output"] for r in self.pending()], [20, 10])
        self.assertEqual(self.scanner.scanned, 2)
        self.assertIsNone(self.scanner.scan())
        self.assertEqual(self.scanner.scanned, 0)
        append(self.cc, partial[99:] + b"\n")
        self.scan()
        self.assertEqual(self.pending()[-1]["output"], 30)
        self.cc.write_bytes(b"")
        append(self.cc, assistant("truncated", 40))
        self.scan()
        self.cc.write_bytes(b"")
        append(self.cc, assistant("regrown", 50), assistant("another", 60))
        self.scan()
        self.cc.rename(self.cc.with_name("rotated.jsonl"))
        append(self.cc, assistant("replaced", 70))
        self.scan()
        self.assertEqual(sorted(r["output"] for r in self.pending()), list(range(10, 71, 10)))
        # Quoted escapes crossing a block boundary, and usage after a huge field.
        data = context("large")
        data["payload"] = dict(instructions="x" * (usage.LINE + 77), **data["payload"])
        append(self.cx, data, token())
        self.scan()
        self.assertEqual(self.pending()[-1]["model"], "gpt-example")

    def test_archive_compression_and_missing_zstd(self):
        write(self.auth, dict(tokens=dict(account_id=ACCOUNT)))
        append(self.cx, context(), token())
        self.scan()
        archived = self.auth.parent / "archived_sessions" / "moved.jsonl"
        archived.parent.mkdir()
        self.cx.rename(archived)
        append(archived, token(110, 44))
        self.scan()
        self.assertEqual(len(self.pending()), 2)
        zstd = shutil.which("zstd")
        compressed = archived.with_suffix(".jsonl.zst")
        compressed.write_bytes(b"fixture")
        with patch.object(usage.shutil, "which", return_value=None), contextlib.redirect_stderr(io.StringIO()) as log:
            self.assertIsNone(self.scanner.scan())
            append(self.cc, assistant())
            self.assertIsNone(self.scanner.scan())
            self.assertEqual(len(self.pending()), 3)
            self.assertEqual(log.getvalue().strip(), "ZstdUnavailable")
        if zstd:
            append(archived, token(151, 59))
            subprocess.run([zstd, "-fq", str(archived)], check=True)
            archived.unlink()
            with patch.object(usage, "CHUNK", 10), patch.object(usage, "PAUSE", 0):
                def interrupt():
                    if self.db.execute("select 1 from cursor where complete=0").fetchone():
                        raise RuntimeError()
                with patch.object(self.scanner, "tick", side_effect=interrupt):
                    with self.assertRaises(RuntimeError):
                        self.scanner.scan()
                self.assertEqual(self.db.execute("select count(*) from cursor where complete=0").fetchone()[0], 1)
                self.scanner = usage.Scanner(self.db)
                self.scan()
            self.assertEqual(len(self.pending()), 4)
            self.assertEqual(self.pending()[-1]["model"], "gpt-example")
            self.scan()
            self.assertEqual(self.scanner.scanned, 0)

    def test_rollback_chunk_and_restore_context(self):
        write(self.auth, dict(tokens=dict(account_id=ACCOUNT)))
        self.observe()
        append(self.cx, dict(type="session_meta", payload=dict(id="s", creator_account_id=ACCOUNT)),
               context(), token(77, 50), token(78, 80))
        with patch.object(usage, "CHUNK", 10), patch.object(usage, "PAUSE", 0):
            original = self.scanner.save
            def crash(*args):
                original(*args)
                if len(self.pending()) + self.db.execute("select count(*) from pending").fetchone()[0] == 2:
                    raise InterruptedError()
            with patch.object(self.scanner, "save", side_effect=crash), contextlib.redirect_stderr(io.StringIO()):
                self.assertIsNone(self.scanner.scan())
            self.assertEqual(len(self.pending()), 1)
            self.scanner = usage.Scanner(self.db)
            self.scan()
            self.assertEqual([r["model"] for r in self.pending()], ["gpt-example"] * 2)
            self.assertEqual(len(self.pending("b")), 2)

    def test_clock_skew_and_bad_count(self):
        append(self.cc, assistant())
        self.scan()
        with fake_tower() as tower, contextlib.redirect_stderr(io.StringIO()) as log:
            sender = usage.Sender(self.db, tower.url)
            tower.clock = BASE
            with patch.object(usage, "now", return_value=BASE + 310000):
                sender.send(0)
            self.assertEqual(len(self.pending()), 1)
            self.assertFalse(tower.rows)
            self.assertGreater(sender.next, 0)
            tower.clock = BASE + 900000
            with patch.object(usage, "now", return_value=BASE + 1000):
                sender.send(sender.next)
            self.assertFalse(tower.rows)
            self.assertEqual(log.getvalue().count("ClockSkew"), 1)
            tower.clock = BASE + 2000
            tower.bad = 1
            with patch.object(usage, "now", return_value=tower.clock):
                sender.send(sender.next)
            self.assertEqual([d["sent"] - BASE for _, d in tower.received], [310000, 1000, 2000])
            self.assertFalse(self.pending())
            self.scan()
            self.assertEqual(self.scanner.lost, 1)

    def test_future_rows_and_bars_wait_without_blocking_older_rows(self):
        append(self.cc, assistant("future", at=70000), assistant("past", at=2))
        self.scan()
        with self.db:
            self.scanner.ledger.live(usage.bar("codex", "test", "codex:primary", None, 300, 20,
                                               BASE + 300000, BASE + 60000, "pro", BASE + 80000))
        with fake_tower() as tower:
            sender = usage.Sender(self.db, tower.url)
            with patch.object(usage, "now", return_value=BASE + 10):
                sender.send(100, BASE + 90000)
                sender.send(500, BASE + 90000)
            self.assertEqual(len(tower.rows), 1)
            self.assertEqual(len(self.pending("")), 2)
            self.assertFalse(any(d["bars"] or "caught" in d for _, d in tower.received))
            with patch.object(usage, "now", return_value=BASE + 90000):
                sender.send(1000, BASE + 90000)
                sender.send(1600, BASE + 90000)
            self.assertEqual(len(tower.rows), 2)
            self.assertEqual(len(tower.received[-2][1]["bars"]), 1)
            self.assertEqual(tower.received[-1][1]["caught"], BASE + 90000)

    def test_future_usage_does_not_block_earlier_coverage(self):
        append(self.cc, assistant("future", at=30 * 86400000))
        self.scan()
        with fake_tower() as tower:
            sender = usage.Sender(self.db, tower.url)
            for elapsed in (0, 300000, 600000):
                with patch.object(usage, "now", return_value=BASE + elapsed):
                    sender.send(elapsed, BASE + elapsed)
                self.assertEqual(tower.received[-1][1].get("caught"), BASE + elapsed)
            self.assertEqual(len(self.pending()), 1)
            self.assertFalse(tower.rows)

    def test_coverage_after_a_fast_sender_clock_is_corrected(self):
        for skew in (6 * 60000, 200 * 86400000):
            with self.subTest(skew=skew), fake_tower() as tower, contextlib.redirect_stderr(io.StringIO()):
                sender = usage.Sender(self.db, tower.url)
                tower.clock = BASE
                append(self.cc, assistant(str(skew), at=skew))
                with patch.object(usage, "now", return_value=BASE + skew):
                    self.scan()
                    with self.db:
                        self.scanner.ledger.live(usage.bar("codex", "test", "codex:primary", None, 300, 10,
                                                           BASE + skew + 60000, BASE, "pro", BASE + skew))
                    sender.send(0, BASE + skew)
                self.assertEqual(len(self.pending("")), 2)
                self.assertFalse(tower.rows)
                with patch.object(usage, "now", return_value=BASE):
                    sender.send(sender.next, BASE)
                heartbeat = tower.received[-1][1]
                self.assertEqual((heartbeat.get("caught"), heartbeat["sent"]), (BASE, BASE))
                self.assertFalse(heartbeat["rows"] or heartbeat["bars"])
                self.assertEqual(len(self.pending("")), 2)
                tower.clock += skew
                with patch.object(usage, "now", return_value=tower.clock):
                    sender.send(sender.next, tower.clock)
                self.assertEqual(len(tower.rows), 1)
                self.assertEqual(len(tower.received[-1][1]["bars"]), 1)
                self.assertFalse(self.pending(""))

    def test_slow_link_and_timeout_floor(self):
        with self.db:
            for i in range(1100):
                row = dict(usage.claude(assistant(str(i))), at=BASE, tank="a"*20, source="log", app="claude",
                           model="m"*60, speed="s"*60, effort="e"*60)
                self.scanner.ledger.queue("r" + row["k"], row)
        with fake_tower() as tower, contextlib.redirect_stderr(io.StringIO()):
            sender = usage.Sender(self.db, tower.url)
            tower.bps = 100000
            sender.send(0)
            self.assertEqual(len(self.pending()), 1100)
            sender.send(sender.next)
            self.assertEqual(len(tower.rows), 500)
            self.assertGreater(sender.limit, 500)
            with patch.object(sender.opener, "open", side_effect=TimeoutError()) as request:
                for _ in range(8):
                    sender.send(sender.next)
                self.assertEqual(request.call_args.kwargs["timeout"], 40)
                self.assertEqual(sender.limit, 25)
            self.assertEqual(len(self.pending()), 600)
            sender.send(sender.next)
            self.assertEqual(len(self.pending()), 575)
            self.assertGreater(sender.limit, 25)

    def test_retry_backoff_old_tower_heartbeat_and_sleep(self):
        append(self.cc, assistant())
        self.scan()
        with fake_tower() as tower, contextlib.redirect_stderr(io.StringIO()) as log:
            sender = usage.Sender(self.db, tower.url)
            tower.wrong = SYNTHETIC_MARKER
            sender.send(usage.now(), BASE)
            self.assertEqual(len(self.pending()), 1)
            sender.send(usage.now(), BASE)
            self.assertEqual(len(tower.received), 1)
            tower.status = 405
            sender.send(sender.next, BASE)
            self.assertEqual(len(self.pending()), 1)
            self.assertEqual(sender.delay, 300000)
            tower.wrong, tower.status = None, 200
            t = sender.next
            sender.send(t, BASE)
            self.assertFalse(self.pending())
            self.assertTrue(all("caught" not in data for _, data in tower.received))
            sender.send(t + 1000, BASE)
            self.assertEqual(tower.received[-1][1]["caught"], BASE)
            sender.send(t + 2000, BASE)
            self.assertEqual(len(tower.received), 4)
            sender.send(t + 250000, BASE + 250000)
            self.assertEqual(len(tower.received), 5)
            # Long sleep, with new lines. No coverage advance before acknowledgement.
            append(self.cc, assistant("wake"))
            self.scan()
            sender.send(t + 7200000, BASE + 7200000)
            self.assertNotIn("caught", tower.received[-1][1])
            sender.send(t + 7200500, BASE + 7200000)
            self.assertEqual(tower.received[-1][1]["caught"], BASE + 7200000)
            self.assertNotIn(SYNTHETIC_MARKER, log.getvalue())

    def test_kill_after_commit_before_ack(self):
        # Real child, SQLite WAL and HTTP. The tower commits the first batch
        # but withholds its acknowledgement until after SIGKILL.
        append(self.cc, *(assistant(str(i)) for i in range(1207)))
        with fake_tower() as tower:
            def start():
                return subprocess.Popen([sys.executable, "-I", "usage.py"], stdout=subprocess.PIPE,
                                        stderr=subprocess.PIPE, env=dict(os.environ, MEISTERMOTO_TOWER=tower.url))
            tower.reply.clear()
            proc = start()
            try:
                self.assertTrue(tower.arrived.wait(8))
            finally:
                proc.kill()
                out, err = proc.communicate(timeout=5)
                tower.reply.set()
            self.assertNotIn(SYNTHETIC_MARKER.encode(), out + err)
            self.assertEqual(len(self.pending()), 1207)
            self.assertEqual(len(tower.rows), 1000)
            proc = start()
            try:
                until = time.monotonic() + 8
                while time.monotonic() < until and not any("caught" in d for _, d in tower.received):
                    time.sleep(.02)
                self.assertIn("caught", tower.received[-1][1])
                self.assertEqual(len(tower.rows), 1207)
                self.assertEqual(self.pending(""), [])
                self.assertEqual(tower.received[0][1]["rows"], tower.received[1][1]["rows"])
                for _, d in tower.received:
                    self.assertLessEqual(len(d["rows"]), 1000)
                    self.assertLess(len(usage.pack(d)), 4000000)
                    self.assertNotIn(SYNTHETIC_MARKER, usage.pack(d))
            finally:
                proc.terminate()
                out, err = proc.communicate(timeout=5)
            self.assertFalse(out + err)

    def test_kill_while_moving_fork(self):
        append(self.cx, dict(type="session_meta", payload=dict(id="p")), token(limits=False))
        first = self.cx.with_name("fork.jsonl")
        second = self.auth.parent / "archived_sessions/fork.jsonl"
        second.parent.mkdir()
        append(first, dict(type="session_meta", payload=dict(id="f", forked_from_id="p")),
               token(at=12, limits=False), token(146, 23, False))
        self.scan()
        with fake_tower() as tower:
            for _ in range(3):
                tower.reply.clear()
                tower.arrived.clear()
                proc = subprocess.Popen([sys.executable, "-I", "usage.py"], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                        env=dict(os.environ, MEISTERMOTO_TOWER=tower.url))
                try:
                    self.assertTrue(tower.arrived.wait(5))
                    first.rename(second)
                    first, second = second, first
                finally:
                    proc.kill()
                    proc.communicate(timeout=5)
                    tower.reply.set()
                self.scanner = usage.Scanner(self.db)
                self.scan()
                self.assertEqual(len(self.pending()), 2)
            usage.Sender(self.db, tower.url).send(usage.clock())
            self.assertEqual(len(tower.rows), 2)
            self.assertFalse(self.pending())

    def test_service_contact_and_bounded_private_error_log(self):
        contact, log = self.state / "contact", self.state / "errors.log"
        with fake_tower() as tower, contextlib.redirect_stderr(io.StringIO()), patch.object(usage, "ERROR_LOG", str(log)):
            log.write_bytes(b"\n" * 32767)
            sender = usage.Sender(self.db, tower.url, str(contact))
            with patch.object(sender.opener, "open", side_effect=ConnectionRefusedError(SYNTHETIC_MARKER)):
                sender.send(0)
            self.assertEqual(contact.read_text().strip(), "%s offline" % os.getpid())
            tower.wrong = SYNTHETIC_MARKER
            sender.send(sender.next)
            self.assertEqual(contact.read_text().strip(), "%s rejected" % os.getpid())
            tower.wrong = None
            sender.send(sender.next)
            self.assertEqual(contact.read_text().strip(), "%s ok" % os.getpid())
            self.assertTrue(all(b["sent"] for _, b in tower.received))
            self.assertEqual(log.read_text().splitlines(), ["ConnectionRefusedError", "ValueError"])
            for path in (contact, log):
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_removal_checks_held_rows(self):
        instructions = (ROOT / "install-usage.sh").read_text().split("disable --now")[0]
        sql = re.search(r"usage\.db '([^']+)'", instructions)[1]
        self.assertEqual(self.db.execute(sql).fetchone()[0], 0)
        for n, table in enumerate(("pending", "opening", "outbox"), 1):
            self.db.execute("insert into " + table + " default values")
            self.assertEqual(self.db.execute(sql).fetchone()[0], n)

    def test_installer_with_stubbed_tools(self):
        # Neither service manager nor curl is contacted.
        bindir = self.home / "bin"
        bindir.mkdir()
        launch = """case "$1" in
            bootout) rm -f "$HOME/job"; touch "$HOME/stopping";;
            print)
                if [ -e "$HOME/stopping" ]; then rm "$HOME/stopping"; exit 0; fi
                [ -e "$HOME/job" ] || exit 1
                echo 'state = running'; echo 'pid = 42';;
            bootstrap)
                [ ! -e "$HOME/stopping" ] || exit 5
                if [ ! -e "$HOME/retried" ]; then touch "$HOME/retried"; exit 5; fi
                touch "$HOME/job"; echo "42 $RESULT" > "$CONTACT";;
        esac"""
        system = """case "$2" in
            restart) echo 0 > "$HOME/waited"; echo "42 $RESULT" > "$CONTACT";;
            show) echo 42;;
            is-active)
                if [ -e "$HOME/fail" ] && [ "$(cat "$HOME/waited")" -ge 7 ]; then
                    rm "$HOME/fail"; exit 1
                fi;;
        esac"""
        for name, body in dict(uname='echo "$PLATFORM"', systemctl=system, launchctl=launch,
                               loginctl='echo no', sleep='echo $(( $(cat "$HOME/waited") + $1 )) > "$HOME/waited"',
                               curl='cp "$DOWNLOAD" "$4"').items():
            program = bindir / name
            program.write_text("#!/bin/sh\n" + body + "\n")
            program.chmod(0o700)
        install = (ROOT / "install-usage.sh").read_text()
        dest = self.home / ".local/share/meistermoto-usage/usage.py"
        dest.parent.mkdir(parents=True)
        dest.write_text("preserve")
        bad = self.home / "bad"
        bad.write_text("print('bad download')")
        def run(platform, download, status="ok", url="http://127.0.0.1:45100"):
            env = dict(os.environ, PATH=str(bindir) + ":" + os.environ["PATH"], PLATFORM=platform, DOWNLOAD=str(download),
                       T3CODE_HOME=str(self.home / "100%"), RESULT=status, CONTACT=str(dest.parent / "contact"))
            return subprocess.run(["sh"], input=install.replace("@TOWER@", url), text=True, env=env, capture_output=True)
        self.assertNotEqual(run("Linux", bad).returncode, 0)
        self.assertEqual(dest.read_text(), "preserve")
        for platform in ("Linux", "Darwin"):
            result = run(platform, ROOT / "usage.py")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(dest.read_bytes(), (ROOT / "usage.py").read_bytes())
            if platform == "Linux":
                self.assertIn("enable-linger", result.stdout)
            else:
                self.assertTrue((self.home / "retried").exists())
        self.assertLess(install.index("drain"), install.index("disable --now"))
        (self.home / "waited").unlink()
        (self.home / "fail").touch()
        bad.write_text((ROOT / "usage.py").read_text() + "\n# passes smoke test but service fails")
        self.assertNotEqual(run("Linux", bad).returncode, 0)
        self.assertFalse((self.home / "fail").exists())
        self.assertEqual(dest.read_bytes(), (ROOT / "usage.py").read_bytes())
        self.assertNotEqual(run("Linux", bad, "rejected").returncode, 0)
        self.assertEqual(dest.read_bytes(), (ROOT / "usage.py").read_bytes())
        with fake_tower() as tower:
            self.assertNotEqual(run("Linux", bad, "offline", tower.url).returncode, 0)
            self.assertEqual(dest.read_bytes(), (ROOT / "usage.py").read_bytes())
            self.assertTrue(tower.received)
            self.assertEqual(tower.received[0][1]["rows"], [])
        with socket.socket() as refused:
            for port in range(45100, 45150):
                try:
                    refused.bind(("127.0.0.1", port))
                    break
                except OSError:
                    continue
            else:
                self.fail("No free test port")
            offline = run("Linux", bad, "offline", "http://127.0.0.1:%d" % port)
            self.assertEqual(offline.returncode, 0, offline.stderr)
            self.assertIn("unverified", offline.stderr)
            self.assertEqual(dest.read_bytes(), bad.read_bytes())
            self.assertEqual(dest.with_suffix(".py.previous").read_bytes(), (ROOT / "usage.py").read_bytes())
        unit = (self.home / ".config/systemd/user/meistermoto-usage.service").read_text()
        self.assertIn("100%%", unit)
        for field in ("Nice=19", "IOSchedulingClass=idle", "MemoryMax=", " -I ", "MEISTERMOTO_TOWER=http"):
            self.assertIn(field, unit)
        plist = plistlib.loads((self.home / "Library/LaunchAgents/meistermoto-usage.plist").read_bytes())
        self.assertEqual(plist["ProcessType"], "Background")
        self.assertTrue(plist["LowPriorityIO"] and plist["KeepAlive"])
        self.assertEqual(plist["Nice"], 19)
        self.assertEqual(plist["ProgramArguments"][-2:], ["-I", str(dest)])


if __name__ == "__main__":
    unittest.main()
