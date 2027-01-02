"""Synthetic ProviderAir tests in a throwaway home: privacy, clocks, duplicates, bad input.

SYNTHETIC_MARKER is a harmless canary value used only to exercise privacy filtering;
it is not a credential or private data.

Run: python3 -I test/feature-air-providers.py
"""
import builtins, io, json, os, shutil, stat, sys, tempfile, time, unittest
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
TMP = tempfile.TemporaryDirectory(prefix="ctc-air-")
ROOT = Path(TMP.name)
HOME0 = ROOT / "home"
os.environ["HOME"] = str(HOME0)
import reporter as ap
from reporter import ProviderAir  # noqa: E402

T0 = 1_800_000_000_000_000  # microseconds; 1.8e15
M0 = T0 // 1000             # same instant in ms
SYNTHETIC_MARKER = "synthetic-privacy-canary-air-provider"  # Synthetic test marker, not a credential.
PID = "synthetic-session-0001"


def us(ms): return (M0 + ms) * 1000
def ms_of(u): return u // 1000
def mh(*parts): return HOME0.joinpath(*parts)


def muse_row(recorded_us, out, dur_ms, reasoning=0, run="run-1", kind="model_completed",
             payload_type="runtime.session", finish="stop", extra=None):
    row = {"payload_type": payload_type, "recorded_at": recorded_us,
           "payload": {"kind": "run", "run_id": run,
                       "event": {"kind": kind, "duration_ms": dur_ms, "finish_reason": finish,
                                 "usage": {"input_tokens": 999, "output_tokens": out, "reasoning_tokens": reasoning},
                                 "text": SYNTHETIC_MARKER}}}
    if extra:
        row.update(extra)
    return row


def grok_row(timestamp_us, out, api_ms, reasoning=0, sid=PID, prompt="p-1", kind="turn_completed",
             session_update=None, method="_x.ai/session/update", stamp_s=None, usage_extra=None, extra=None):
    usage = {"inputTokens": 999, "outputTokens": out, "reasoningTokens": reasoning, "apiDurationMs": api_ms,
             "modelUsage": {"model-a": {"outputTokens": out, "apiDurationMs": api_ms}},
             "elapsed_ms": 999999}
    if usage_extra:
        usage.update(usage_extra)

    upd = {"sessionUpdate": session_update or kind, "prompt_id": prompt, "usage": usage,
           "text": SYNTHETIC_MARKER}
    row = {"timestamp": stamp_s if stamp_s is not None else timestamp_us // 1_000_000,
           "timestamp_us": timestamp_us, "method": method,
           "params": {"sessionId": sid, "update": upd}}
    if extra and "timestamp" in extra:
        row["timestamp"] = extra.pop("timestamp")
    if extra:
        row.update(extra)
    return row


def write_lines(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as f:
        for r in rows:
            f.write((r if isinstance(r, str) else json.dumps(r, separators=(",", ":"))) + "\n")


def muse_path(pid=PID, year="2027", month="01", day="01"):
    return mh(".local", "share", "muse", "sessions", year, month, day, pid, "session.jsonl")


def grok_path(place="%2Fwork%2Fproject", sid="folder-x"):
    return mh(".grok", "sessions", place, sid, "updates.jsonl")


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(dir=str(ROOT)))
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.air = ap.ProviderAir(home=str(self.dir))

    def assert_shape(self, got):
        self.assertIsInstance(got, tuple)
        self.assertEqual(len(got), 3)
        rate, basis, ended = got
        self.assertIs(type(rate), int)
        self.assertIn(basis, ("reply", "api"))
        self.assertIs(type(ended), int)
        self.assertTrue(0 <= rate <= ap.PROV_AIR_MAX_RATE)


class Reading(Base):
    def test_muse_one_completed_reply_uses_own_duration_not_elapsed(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        # 60 output tokens in 1000 ms (reasoning 30 inside them) = 60 tok/s, not 90 and not 120.
        write_lines(p, [muse_row(us(60000), 60, 1000, reasoning=30)])
        got = self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 60000)
        self.assertEqual(got, (60, "reply", ms_of(us(60000))))
        self.assert_shape(got)
        # Session totals and input tokens on the same record are never used.
        self.assertNotIn(999, got)

    def test_grok_uses_turn_completed_turn_usage_not_model_usage_sum_or_elapsed(self):
        p = self.dir / ".grok/sessions/%2Fwork%2Fproject/folder-x/updates.jsonl"
        # outputTokens 200 over 2000 ms apiDurationMs = 100 tok/s; reasoning 100 is inside it.
        # elapsed_ms and inputTokens are larger decoys and must not be read.
        write_lines(p, [grok_row(us(90000), 200, 2000, reasoning=100)])
        got = self.air.sample("grok", PID, ms_of(T0), ms_of(T0) + 90000)
        self.assertEqual(got, (100, "api", ms_of(us(90000))))
        self.assert_shape(got)

    def test_grok_bound_by_session_id_not_folder_name(self):
        # Folder is named like the native id, but its record names someone else.
        p = self.dir / ".grok/sessions/place-a" / PID / "updates.jsonl"
        write_lines(p, [grok_row(us(5000), 50, 1000, sid="other-session")])
        self.assertIsNone(self.air.sample("grok", PID, ms_of(T0), ms_of(T0) + 5000))
        # A different folder whose record names this id is the real binding. The failed lookup
        # is cached for 30s, so the next try waits until then.
        q = self.dir / ".grok/sessions/place-b/unrelated-folder/updates.jsonl"
        write_lines(q, [grok_row(us(31000), 80, 2000, sid=PID, prompt="p-2")])
        # The failed lookup is cached for 30s of record-clock time.
        self.assertIsNone(self.air.sample("grok", PID, ms_of(T0), ms_of(T0) + 34000))
        self.assertEqual(self.air.sample("grok", PID, ms_of(T0), ms_of(T0) + 36001), (40, "api", ms_of(T0) + 31000))

    def test_muse_path_is_formed_from_id_exactly(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(4000), 30, 1000)])
        # A lookalike id in another directory is never matched.
        self.assertIsNone(self.air.sample("muse", PID + "-other", ms_of(T0), ms_of(T0) + 4000))
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 4000), (30, "reply", ms_of(us(4000))))


class Unknowns(Base):
    def test_unreliable_drivers_and_bad_inputs_return_none(self):
        for driver, nid in (("cursor", PID), ("antigravity", PID), ("cursor-sdk", PID), ("", PID),
                            (None, PID), ("muse", None), ("muse", ""), ("muse", "../escape"),
                            ("muse", "a/b"), ("muse", "a\\b"), ("muse", "x" * 201), ("muse", 7),
                            ("muse", ".."), ("grok", "a\0b"), ("grok", [PID])):
            self.assertIsNone(self.air.sample(driver, nid, M0, M0 + 1000), (driver, nid))
        for bad in (None, "0", 0.0, True, -1, float("nan"), float("inf")):
            self.assertIsNone(self.air.sample("muse", PID, bad, M0 + 1000))
            self.assertIsNone(self.air.sample("muse", PID, M0, bad))
        # now before start
        self.assertIsNone(self.air.sample("muse", PID, M0 + 1000, M0))

    def test_cursor_and_antigravity_files_are_never_read(self):
        # Files that look like provider transcripts exist, but these drivers stay unknown.
        for base, name in ((".cursor", "session.jsonl"), (".antigravity", "transcript.jsonl")):
            p = self.dir / base / PID / name
            write_lines(p, [{"started_at": "x", "finished_at": "y", "created_at": "z",
                             "duration_ms": 1000, "output_tokens": 50, "recorded_at": us(3000)}])
        for d in ("cursor", "antigravity", "Cursor", "Antigravity"):
            self.assertIsNone(self.air.sample(d, PID, M0, M0 + 3000))
        self.assertEqual(self.air.cache, {})

    def test_missing_or_empty_opts_in_none(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(3000), 0, 1000)])
        self.assertIsNone(self.air.sample("muse", PID, M0, M0 + 3000))
        write_lines(p, [muse_row(us(3001), 10, 0)])
        self.assertIsNone(self.air.sample("muse", PID, M0, M0 + 3001))


class Clock(Base):
    def test_stale_older_than_120s_is_unknown_not_zero(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(10000), 60, 1000)])
        now = ms_of(T0) + 10000
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), now + 120000), (60, "reply", now))
        self.assertIsNone(self.air.sample("muse", PID, ms_of(T0), now + 120001))

    def test_future_record_is_skew_and_not_a_result(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(3000), 60, 1000, run="run-1")])
        now = ms_of(T0) + 10000
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), now), (60, "reply", ms_of(T0) + 3000))
        # A new record 190s after our clock is skew: never returned, and the earlier valid
        # reply for this run still answers.
        write_lines(p, [muse_row(us(200000), 60, 1000, run="run-2")])
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), now), (60, "reply", ms_of(T0) + 3000))
        # A newer valid reply for the same run becomes the answer.
        write_lines(p, [muse_row(us(6000), 60, 1000, run="run-3")])
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), now), (60, "reply", ms_of(T0) + 6000))
        # A fresh reader looking at only the skew reply stays unknown.
        self.air.reset()
        p.unlink()
        write_lines(p, [muse_row(us(200000), 60, 1000, run="run-4")])
        self.assertIsNone(self.air.sample("muse", PID, ms_of(T0), now))

    def test_record_before_start_is_not_used(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(2000), 60, 1000)])
        # start is 60s after the reply ended: outside tolerance
        self.assertIsNone(self.air.sample("muse", PID, ms_of(T0) + 62000, ms_of(T0) + 70000))
        # within the 5s tolerance of start, a new start can read the fresh record
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0) + 1000, ms_of(T0) + 70000),
                         (60, "reply", ms_of(T0) + 2000))

    def test_duration_longer_than_run_means_incomplete_and_unknown(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        # 20s reply ended 2s after start: cannot fit, so this run did not make it.
        write_lines(p, [muse_row(us(2000), 60, 20000)])
        self.assertIsNone(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 2000))
        # The same reply is fine for a fresh reader with a start 30s earlier.
        self.air.reset()
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0) - 30000, ms_of(T0) + 2000),
                         (3, "reply", ms_of(T0) + 2000))

    def test_millisecond_or_bad_timestamps_are_not_guessed(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        for i, stamp in enumerate((ms_of(T0) + 5000, us(5000) * 1000, "18000000005000000",
                                   float(us(5000)), -us(5000), 0)):
            # a fresh cache per bad record so a good reply from another iteration cannot answer
            self.air.reset()
            write_lines(p, [muse_row(stamp, 40, 1000, run=f"r{i}")])
            self.assertIsNone(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000), stamp)
        # the documented microsecond clock is read as such
        self.air.reset()
        write_lines(p, [muse_row(us(5000), 40, 1000, run="good")])
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000),
                         (40, "reply", ms_of(T0) + 5000))

    def test_grok_seconds_must_agree_with_microseconds(self):
        p = self.dir / ".grok/sessions/place-a/folder-x/updates.jsonl"
        write_lines(p, [grok_row(us(5000), 60, 1000, stamp_s=12345)])
        self.assertIsNone(self.air.sample("grok", PID, ms_of(T0), ms_of(T0) + 5000))
        self.air.reset()
        write_lines(p, [grok_row(us(6000), 60, 1000, prompt="p2", stamp_s=None)])
        self.assertEqual(self.air.sample("grok", PID, ms_of(T0), ms_of(T0) + 6000), (60, "api", ms_of(us(6000))))


class Runs(Base):
    def test_new_start_does_not_reuse_previous_run_timing(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(5000), 60, 1000)])
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000), (60, "reply", ms_of(T0) + 5000))
        # Same file, new run start: no record at or after the new start yet.
        self.assertIsNone(self.air.sample("muse", PID, ms_of(T0) + 5000, ms_of(T0) + 6000))
        # A reply for the new run then counts.
        write_lines(p, [muse_row(us(8000), 20, 1000, run="run-2")])
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0) + 5000, ms_of(T0) + 8000),
                         (20, "reply", ms_of(T0) + 8000))

    def test_newer_run_record_ignores_old_then_new_start_can_be_retried(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(5000), 60, 1000, run="old")])
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000)[0], 60)
        # A new run has started in the provider; its start is later than ours.
        write_lines(p, [muse_row(us(9000), 40, 1000, run="new")])
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0) + 2000, ms_of(T0) + 9000),
                         (40, "reply", ms_of(T0) + 9000))
        self.air.reset()
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 9000)[0], 40)

    def test_new_start_with_only_old_records_is_unknown(self):
        p = self.dir / ".grok/sessions/place-a/folder-x/updates.jsonl"
        write_lines(p, [grok_row(us(5000), 60, 1000)])
        self.assertEqual(self.air.sample("grok", PID, ms_of(T0), ms_of(T0) + 5000)[0], 60)
        # A second call with a later start where the only work is the stale reply
        self.assertIsNone(self.air.sample("grok", PID, ms_of(T0) + 5000, ms_of(T0) + 8000))


class Duplicates(Base):
    def test_repeat_of_same_muse_record_does_not_change_rate(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        row = muse_row(us(5000), 60, 1000)
        write_lines(p, [row])
        a = self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000)
        # replaying the same record (e.g. file appended twice) must not turn 60 into 120 or 30
        write_lines(p, [row, row])
        b = self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000)
        self.assertEqual(a, b)
        self.assertEqual(b[0], 60)

    def test_repeat_of_same_grok_prompt_does_not_double_count(self):
        p = self.dir / ".grok/sessions/place-a/folder-x/updates.jsonl"
        row = grok_row(us(5000), 60, 1000)
        write_lines(p, [row, row])
        got = self.air.sample("grok", PID, ms_of(T0), ms_of(T0) + 5000)
        self.assertEqual(got[0], 60)
        # A genuinely new prompt with its own numbers is used as-is.
        write_lines(p, [grok_row(us(6000), 30, 1000, prompt="p-2")])
        self.assertEqual(self.air.sample("grok", PID, ms_of(T0), ms_of(T0) + 6000)[0], 30)

    def test_duplicate_identity_from_different_runs_keeps_identity(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        # Same milliseconds and duration but different run ids are different replies; newest wins.
        write_lines(p, [muse_row(us(5000), 60, 1000, run="a"), muse_row(us(5000), 30, 1000, run="b")])
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000)[0], 30)


class Safety(Base):
    def test_file_reads_are_skipped_once_cached_no_rescan_per_tick(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(5000), 60, 1000)])
        self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000)
        st = self.air.cache[("muse", PID)]
        self.assertEqual(st["path"], str(p))
        reads = {"n": 0}
        real = builtins.open
        def counting(file, *a, **k):
            if os.fspath(file) == os.fspath(p):
                reads["n"] += 1
            return real(file, *a, **k)
        with patch.object(ap.ProviderAir, "_open_regular") as opener:
            for step in range(20):
                self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000 + step * 100)
            opener.assert_not_called()

    def test_grok_binding_scan_not_repeated_after_a_miss(self):
        # No matching session exists. The first miss lists the dirs; within 30s no relisting.
        self.air.sample("grok", PID, ms_of(T0), ms_of(T0) + 1000)
        with patch.object(self.air, "_grok_find", side_effect=AssertionError("rescanned")) as m:
            self.assertIsNone(self.air.sample("grok", PID, ms_of(T0), ms_of(T0) + 2000))
            m.assert_not_called()

    def test_symlinked_muse_session_file_is_refused(self):
        outside = self.dir / "elsewhere.jsonl"
        write_lines(outside, [muse_row(us(5000), 60, 1000)])
        link = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        link.parent.mkdir(parents=True)
        os.symlink(outside, link)
        self.assertIsNone(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000))

    def test_symlinked_directory_on_the_way_is_refused(self):
        real = self.dir / "real-tree"
        write_lines(real / "2027/01/01" / PID / "session.jsonl", [muse_row(us(5000), 60, 1000)])
        link = self.dir / ".local/share/muse/sessions"
        link.parent.mkdir(parents=True)
        os.symlink(real, link)
        self.assertIsNone(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000))

    def test_grok_symlinked_dir_is_not_a_binding(self):
        real = self.dir / "elsewhere-grok"
        write_lines(real / PID / "updates.jsonl", [grok_row(us(5000), 60, 1000)])
        place = self.dir / ".grok/sessions/place-a"
        place.mkdir(parents=True)
        os.symlink(real, place / "folder-x")
        self.assertIsNone(self.air.sample("grok", PID, ms_of(T0), ms_of(T0) + 5000))

    def test_cache_is_bounded_and_reset_clears(self):
        rows = []
        for i in range(ap.PROV_AIR_MAX_SESSIONS + 10):
            pid = f"id-{i}"
            p = self.dir / ".local/share/muse/sessions/2027/01/01" / pid / "session.jsonl"
            write_lines(p, [muse_row(us(5000), 60, 1000, run=f"r{i}")])
            self.air.sample("muse", pid, ms_of(T0), ms_of(T0) + 5000)
            rows.append(pid)
        self.assertLessEqual(len(self.air.cache), ap.PROV_AIR_MAX_SESSIONS)
        self.air.reset()
        self.assertEqual(self.air.cache, {})

    def test_output_and_cache_never_hold_secret_content_or_paths_in_result(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(5000), 60, 1000)])
        got = self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000)
        self.assertEqual(got, (60, "reply", int(ms_of(T0)) + 5000))
        flat = json.dumps(got)
        for bad in (SYNTHETIC_MARKER, str(self.dir), PID, "output_tokens", "recorded_at"):
            self.assertNotIn(bad, flat)
        # the result tuple contains exactly three plain scalars, nothing else
        self.assertTrue(all(isinstance(x, (int, str)) for x in got))

    def test_sample_prints_nothing(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(5000), 60, 1000)])
        buf = io.StringIO()
        out, err = sys.stdout, sys.stderr
        sys.stdout = sys.stderr = buf
        try:
            self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000)
            self.air.sample("muse", "../../etc/passwd", M0, M0 + 1)
            self.air.sample("nope", PID, M0, M0 + 1)
        finally:
            sys.stdout, sys.stderr = out, err
        self.assertEqual(buf.getvalue(), "")


class BadRecords(Base):
    def test_partial_and_bad_json_never_count(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        p.parent.mkdir(parents=True)
        good = json.dumps(muse_row(us(5000), 60, 1000))
        # truncated line (no newline yet) then junk line then malformed types
        p.write_text(good[:40] + "\nnot json\n[]\n" + json.dumps(muse_row(us(5000), "60", 1000)) + "\n"
                     + json.dumps(muse_row(us(5000), 60, "1000")) + "\n"
                     + json.dumps(muse_row(us(5000), -5, 1000)) + "\n"
                     + json.dumps(muse_row(us(5000), 10, 1000, reasoning=20)) + "\n"
                     + json.dumps(muse_row(us(5000), 60, 1000, kind="model_started")) + "\n"
                     + json.dumps(muse_row(us(5000), 60, 1000, payload_type="other")) + "\n"
                     + json.dumps(muse_row(us(5000), True, 1000)) + "\n")
        self.assertIsNone(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000))
        # the good line arrives later and is picked up
        write_lines(p, [muse_row(us(6000), 30, 1000)])
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 6000)[0], 30)

    def test_incomplete_line_waits_for_newline(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        p.parent.mkdir(parents=True)
        text = json.dumps(muse_row(us(5000), 60, 1000))
        p.write_text(text[:-3])  # no newline yet
        self.assertIsNone(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000))
        with p.open("a") as f:
            f.write(text[-3:] + "\n")
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000)[0], 60)

    def test_malformed_grok_usage_ignored(self):
        p = self.dir / ".grok/sessions/place-a/folder-x/updates.jsonl"
        write_lines(p, [
            grok_row(us(5000), 0, 1000),           # zero output
            grok_row(us(5000), 60, 0),             # zero duration
            grok_row(us(5000), 60, 1000, reasoning=99),  # reasoning exceeds output
            grok_row(us(5000), 60, 1000, session_update="turn_started"),
            grok_row(us(5000), 60, 1000, method="session/update"),
            grok_row(us(5000), 60, 1000, sid="someone-else"),
        ])
        self.assertIsNone(self.air.sample("grok", PID, ms_of(T0), ms_of(T0) + 5000))
        write_lines(p, [grok_row(us(7000), 90, 3000, reasoning=10, prompt="ok")])
        self.assertEqual(self.air.sample("grok", PID, ms_of(T0), ms_of(T0) + 7000), (30, "api", ms_of(T0) + 7000))

    def test_missing_files_and_dirs_are_unknown(self):
        self.assertIsNone(self.air.sample("muse", PID, M0, M0 + 1000))
        self.assertIsNone(self.air.sample("grok", PID, M0, M0 + 1000))
        real = tempfile.TemporaryDirectory(prefix="ctc-air-empty-")
        self.addCleanup(real.cleanup)
        self.assertIsNone(ap.ProviderAir(home=real.name).sample("muse", PID, M0, M0 + 1000))

    def test_unknown_driver_does_no_disk_work(self):
        air = ap.ProviderAir(home="/nonexistent-ctc-test-home")
        with patch.object(ap.ProviderAir, "_open_regular", side_effect=AssertionError("touched disk")):
            self.assertIsNone(air.sample("cursor", PID, M0, M0 + 1))
            self.assertIsNone(air.sample("antigravity", PID, M0, M0 + 1))
            self.assertIsNone(air.sample("muse", "../../x", M0, M0 + 1))

    def test_default_home_is_respected_and_injected_home_isolated(self):
        # The module default roots are strings; no test touches real homes.
        self.assertTrue(ap.PROV_AIR_MUSE_HOME.startswith(str(HOME0)) or str(HOME0) in ap.PROV_AIR_MUSE_HOME)
        self.assertTrue(ap.PROV_AIR_GROK_HOME.startswith(str(HOME0)) or str(HOME0) in ap.PROV_AIR_GROK_HOME)
        air = ap.ProviderAir(home=str(self.dir))
        self.assertIsNone(air.sample("muse", PID, M0, M0 + 1000))


class CrossRun(Base):
    def test_truncated_log_forgets_speed_and_resumes_at_zero(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(3000), 60, 1000)])
        self.assertEqual(self.air.sample("muse", PID, M0, M0 + 3000)[0], 60)
        p.write_text("")
        self.assertIsNone(self.air.sample("muse", PID, M0, M0 + 4000))
        write_lines(p, [muse_row(us(5000), 42, 1000)])
        self.assertEqual(self.air.sample("muse", PID, M0, M0 + 5000)[0], 42)

    def test_first_poll_rejects_reply_ending_before_start_same_start_boundary(self):
        # A previous run's reply ends 2s before the job start: the first poll must not use it,
        # and neither may a later poll with the same start.
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(2000), 60, 1000)])
        start = ms_of(T0) + 5000
        self.assertIsNone(self.air.sample("muse", PID, start, start + 1000))
        self.assertIsNone(self.air.sample("muse", PID, start, start + 2000))
        # Same for a reply ending exactly at the start, and for the same file re-polled.
        p.unlink()
        write_lines(p, [muse_row(start * 1000, 60, 1000)])
        self.air.reset()
        self.assertIsNone(self.air.sample("muse", PID, start, start + 1000))
        self.assertIsNone(self.air.sample("muse", PID, start, start + 2000))
        # The first reply strictly after the start is accepted on the first and later polls.
        write_lines(p, [muse_row((start + 500) * 1000, 60, 1000)])
        self.assertEqual(self.air.sample("muse", PID, start, start + 2000), (60, "reply", start + 500))
        self.assertEqual(self.air.sample("muse", PID, start, start + 2000), (60, "reply", start + 500))

    def test_first_poll_grok_reply_before_start_rejected(self):
        p = self.dir / ".grok/sessions/place-a/folder-x/updates.jsonl"
        write_lines(p, [grok_row(us(4000), 60, 1000)])
        start = ms_of(T0) + 5000
        self.assertIsNone(self.air.sample("grok", PID, start, start + 1000))
        self.assertIsNone(self.air.sample("grok", PID, start, start + 2000))
        write_lines(p, [grok_row(us(6500), 60, 1000, prompt="p-2")])
        self.assertEqual(self.air.sample("grok", PID, start, start + 2000), (60, "api", ms_of(T0) + 6500))

    def test_oversized_gap_drops_recent_and_sample(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(3000), 60, 1000)])
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 3000)[0], 60)
        # Append more than MAX_SCAN of filler in one go. The old sample must not survive,
        # and no partial line from the scan boundary may be parsed.
        with p.open("a") as f:
            line = (json.dumps({"padding": SYNTHETIC_MARKER}) + "\n")
            for _ in range((ap.PROV_AIR_MAX_SCAN // len(line)) + 4):
                f.write(line)
        self.assertIsNone(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 4000))
        st = self.air.cache[("muse", PID)]
        self.assertEqual(st["sample"], None)
        self.assertEqual(st["recent"], [])
        self.assertEqual(st["seen"], set())
        # A fresh reply after the gap is then accepted on the next poll.
        write_lines(p, [muse_row(us(5000), 30, 1000)])
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000)[0], 30)

    def test_scan_boundary_partial_first_line_is_skipped(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        p.parent.mkdir(parents=True)
        good = json.dumps(muse_row(us(5000), 60, 1000)) + "\n"
        pad = b"x"  # no newline: joins the first byte of the good record into a partial line
        p.write_bytes(b"\n" + b"y" * (ap.PROV_AIR_MAX_SCAN - len(good) - 2) + b"\n" + pad + good.encode())
        # Start of the tail window is inside the 'y' line; only the joined partial line could
        # look like a record, and it must not. No complete good record survives the window.
        self.assertIsNone(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 5000))

    def test_path_disappears_then_reappears_old_recent_not_returned(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(3000), 60, 1000)])
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 3000)[0], 60)
        # File disappears: the poll is unknown and the cached evidence is gone.
        old = p.read_bytes()
        p.unlink()
        self.assertIsNone(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 4000))
        st = self.air.cache[("muse", PID)]
        self.assertIsNone(st["path"])
        self.assertEqual(st["recent"], [])
        self.assertIsNone(st["sample"])
        # It reappears with the same old reply; after the 30s miss window a lookup may find it,
        # but the previous poll's evidence must not be what answers.
        write_lines(p, [])
        p.write_bytes(old)
        now = ms_of(T0) + 4000 + 31000
        # T0-relative reply is now stale (>120s), so either way no result; also check the
        # period just after re-locate with a non-stale reply added at the end.
        write_lines(p, [muse_row(now * 1000 + 500_000, 40, 1000)])
        got = self.air.sample("muse", PID, ms_of(T0), now + 1000)
        self.assertEqual(got, (40, "reply", now + 500))

    def test_stat_larger_than_open_shrink_reads_bounded_real_size(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(3000), 60, 1000)])
        real = ap.ProviderAir._open_regular
        calls = {"n": 0}
        def shrink_open(path):
            got = real(path)
            if got:
                f, st = got
                # Shrink after the stat, before the read: the actual file is now empty.
                if calls["n"] == 0:
                    with open(path, "wb"):
                        pass
                calls["n"] += 1
            return got
        with patch.object(ap.ProviderAir, "_open_regular", side_effect=shrink_open):
            self.assertIsNone(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 3000))
        st = self.air.cache[("muse", PID)]
        self.assertEqual(st["offset"], 0)
        self.assertEqual(st["recent"], [])

    def test_rotation_between_stat_and_open_does_not_read_negative(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(3000), 60, 1000)])
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 3000)[0], 60)
        # Big new content appended, then the file is replaced by a smaller one just before open.
        with p.open("a") as f:
            line = json.dumps({"padding": "z"}) + "\n"
            for _ in range(20):
                f.write(line)
        real = ap.ProviderAir._open_regular
        done = {"n": 0}
        def rotate(path):
            if done["n"] == 0:
                done["n"] = 1
                tmp = p.with_suffix(".tmp")
                write_lines(tmp, [muse_row(us(6500), 90, 3000, run="rot")])
                os.replace(tmp, p)
            return real(path)
        with patch.object(ap.ProviderAir, "_open_regular", side_effect=rotate):
            got = self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 6500)
        self.assertEqual(got, (30, "reply", ms_of(T0) + 6500))
        self.assertGreaterEqual(self.air.cache[("muse", PID)]["offset"], 0)

    def test_cursor_never_inferred_from_grok_records(self):
        p = self.dir / ".grok/sessions/place-a/folder-x/updates.jsonl"
        write_lines(p, [grok_row(us(5000), 60, 1000)])
        whole = self.dir / ".grok/sessions/place-a/folder-x/cursor.jsonl"
        shutil.copyfile(p, whole)
        for d in ("cursor", "cursor-sdk", "Cursor", "antigravity"):
            self.assertIsNone(self.air.sample(d, PID, ms_of(T0), ms_of(T0) + 5000))
        # The same id and file still answer only for Grok.
        self.assertEqual(self.air.sample("grok", PID, ms_of(T0), ms_of(T0) + 5000)[0], 60)

    def test_start_far_in_past_never_answers_from_first_poll(self):
        p = self.dir / ".local/share/muse/sessions/2027/01/01" / PID / "session.jsonl"
        write_lines(p, [muse_row(us(200000), 60, 1000)])
        # reply is 200s old at this clock: stale, so unknown though it ended after the start.
        self.assertIsNone(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 200001 + 120001))
        # A fresh reply (ended 4s before the start, outside 5s? no, inside) with a new start:
        # no start slack on any poll.
        p.unlink()
        self.air.reset()
        write_lines(p, [muse_row(us(5000), 60, 1000)])
        self.assertIsNone(self.air.sample("muse", PID, ms_of(T0) + 9000, ms_of(T0) + 9001))
        # The same reply is accepted when the start is before it.
        self.air.reset()
        self.assertEqual(self.air.sample("muse", PID, ms_of(T0), ms_of(T0) + 9001),
                         (60, "reply", ms_of(T0) + 5000))

if __name__ == "__main__":
    unittest.main(verbosity=2)
