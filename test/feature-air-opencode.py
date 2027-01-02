"""Synthetic OpenCode airspeed reader tests in a throwaway directory. No live records.
Run: python3 -I test/feature-air-opencode.py

Contract: OpenCodeAir.sample(native_id, start_ms, now_ms) -> None or (tok/s, 'reply'|'decode', ended_ms).
Covered: single-step clocks (decode preferred: firstToken->streamed; reply: created->streamed of
the same step), provider output only, tool-calls steps measured when output+timestamps are valid
and no tool execution overlaps the clock, preceding tools permitted, carry of the latest recent
reading during subsequent streaming in the same run, no crossing into a new user message / failed
or ambiguous run, stale/future, multi-step, exact session isolation, malformed metadata, locked
or missing db, bounded newest-step projection that never reads part payloads, index query plans,
bounded reads and privacy (nothing returned/logged carries text, ids or credentials).
"""
import io
import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import reporter as air  # noqa: E402
from reporter import OpenCodeAir  # noqa: E402

SECRET_TEXT = "SECRET-MESSAGE-TEXT-DO-NOT-LEAK-9384"
SECRET_ID = "ses_secret_native_identifier_7711"
SECRET_ID2 = "ses_other_session_5522"
SECRET_KEY = "sk-do-not-leak-9921"
T0 = 1_790_000_000_000


def schema(db):
    con = sqlite3.connect(db)
    con.executescript("""
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, title TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL,
        seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE UNIQUE INDEX session_message_session_seq_idx ON session_message(session_id, seq);
    CREATE INDEX session_message_session_time_created_id_idx ON session_message(session_id, time_created, id);
    CREATE TABLE session_part (message_id TEXT NOT NULL, session_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
        type TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(message_id, ordinal));
    CREATE INDEX session_part_session_message_idx ON session_part(session_id, message_id, ordinal);
    """)
    con.commit()
    return con


def add_session(con, sid):
    con.execute("INSERT OR IGNORE INTO session_v2 VALUES (?,?,?,?)", (sid, SECRET_TEXT, T0, T0))


def add_user(con, sid, seq, ms):
    con.execute("INSERT INTO session_message VALUES (?,?,?,?,?,?,?)",
                (f"{sid}-u{seq}", sid, "user", seq, ms, ms,
                 json.dumps({"text": SECRET_TEXT, "time": {"created": ms}}, separators=(",", ":"))))


def add_assistant(con, sid, seq, created, first, streamed, out, finish="stop", reasoning=0, input_=999,
                  cache=888, raw=None, completed=None, data_override=None):
    data = {"tokens": {"output": out, "reasoning": reasoning, "input": input_, "cache": cache},
            "time": {}, "finish": finish, "rawFinish": raw or finish, "credentialID": SECRET_KEY,
            "content": SECRET_TEXT}
    if created is not None:
        data["time"]["created"] = created
    if first is not None:
        data["time"]["firstToken"] = first
    if streamed is not None:
        data["time"]["streamed"] = streamed
    if completed is not None:
        data["time"]["completed"] = completed
    mid = f"{sid}-a{seq}"
    tc = created if isinstance(created, int) else 0
    raw_data = data_override if data_override is not None else json.dumps(data, separators=(",", ":"))
    con.execute("INSERT INTO session_message VALUES (?,?,?,?,?,?,?)", (mid, sid, "assistant", seq, tc, tc, raw_data))
    return mid


def add_part(con, sid, mid, ordinal, ptype, text=SECRET_TEXT, status="completed",
             created=None, ran=None, completed=None, data_override=None):
    if data_override is not None:
        raw = data_override
    elif ptype == "tool":
        t = {}
        if created is not None:
            t["created"] = created
        if ran is not None:
            t["ran"] = ran
        if completed is not None:
            t["completed"] = completed
        raw = json.dumps({"type": "tool", "name": "bash",
                          "state": {"status": status, "input": {"command": text}, "content": [{"text": text}]},
                          "time": t}, separators=(",", ":"))
    else:
        raw = json.dumps({"type": ptype, "text": text}, separators=(",", ":"))
    con.execute("INSERT INTO session_part VALUES (?,?,?,?,?,?,?)", (mid, sid, ordinal, ptype, T0, T0, raw))


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ctc-air-")
        self.addCleanup(self.tmp.cleanup)
        self.db = os.path.join(self.tmp.name, "opencode.db")
        self.con = schema(self.db)
        self.addCleanup(self.con.close)
        add_session(self.con, SECRET_ID)

    def reader(self, **kw):
        kw.setdefault("lock_timeout", 0.05)
        return air.OpenCodeAir(self.db, **kw)

    def sample(self, now_ms, start_ms=T0, sid=SECRET_ID, prev_end_ms=None, **kw):
        return self.reader(**kw).sample(sid, start_ms, now_ms, prev_end_ms=prev_end_ms)


class SingleStep(Base):
    def test_decode_preferred_first_token_to_streamed(self):
        # created 0, first 300, streamed 1300 -> decode 1.0 s; reply would be 1.3 s
        mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 300, T0 + 1300, 200)
        add_part(self.con, SECRET_ID, mid, 0, "text")
        self.con.commit()
        self.assertEqual(self.sample(T0 + 2000), (200, "decode", T0 + 1300))

    def test_reply_basis_created_to_streamed_when_decode_disabled(self):
        add_assistant(self.con, SECRET_ID, 1, T0, T0 + 300, T0 + 1300, 200)
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        self.con.commit()
        self.assertEqual(self.sample(T0 + 2000, allow_decode=False), (154, "reply", T0 + 1300))  # 200/1.3

    def test_reply_basis_when_first_token_missing(self):
        add_assistant(self.con, SECRET_ID, 1, T0, None, T0 + 1000, 100)
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        self.con.commit()
        self.assertEqual(self.sample(T0 + 2000), (100, "reply", T0 + 1000))

    def test_provider_output_only(self):
        add_assistant(self.con, SECRET_ID, 1, T0, T0, T0 + 600, 60, reasoning=5000, input_=90000, cache=40000)
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "reasoning")  # reasoning text part
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 1, "text")
        self.con.commit()
        # reasoning part present but no tool part: stop step still measured with provider output only
        self.assertEqual(self.sample(T0 + 1000), (100, "decode", T0 + 600))

    def test_never_uses_time_completed(self):
        # time.completed far later than streamed: rate must use streamed end
        add_assistant(self.con, SECRET_ID, 1, T0, T0 + 100, T0 + 500, 100, completed=T0 + 9100)
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        self.con.commit()
        self.assertEqual(self.sample(T0 + 9200), (250, "decode", T0 + 500))

    def test_invalid_first_token_falls_back_to_reply(self):
        # integer firstToken outside [created, streamed] is ignored -> reply clock (no fabricated decode)
        for bad_first in (T0 - 10, T0 + 1001):
            with self.subTest(bad_first=bad_first):
                self.con.execute("DELETE FROM session_message")
                self.con.execute("DELETE FROM session_part")
                mid = add_assistant(self.con, SECRET_ID, 1, T0, bad_first, T0 + 1000, 100)
                add_part(self.con, SECRET_ID, mid, 0, "text")
                self.con.commit()
                self.assertEqual(self.sample(T0 + 2000), (100, "reply", T0 + 1000))

    def test_malformed_first_token_type_refuses(self):
        for bad_first in ("abc", 1.5):
            with self.subTest(bad_first=bad_first):
                self.con.execute("DELETE FROM session_message")
                self.con.execute("DELETE FROM session_part")
                mid = add_assistant(self.con, SECRET_ID, 1, T0, bad_first, T0 + 1000, 100)
                add_part(self.con, SECRET_ID, mid, 0, "text")
                self.con.commit()
                self.assertIsNone(self.sample(T0 + 2000))

    def test_short_decode_span_falls_back_to_reply(self):
        # firstToken only 50 ms before streamed: decode span < MIN_SPAN -> reply clock
        mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 950, T0 + 1000, 100)
        add_part(self.con, SECRET_ID, mid, 0, "text")
        self.con.commit()
        self.assertEqual(self.sample(T0 + 1500), (100, "reply", T0 + 1000))

    def test_hidden_reasoning_and_bursts_never_get_a_decode_clock(self):
        for out, reasoning, expected in [(120, 80, (60, "reply", T0 + 2000)),
                                         (2000, 0, (1000, "reply", T0 + 2000)), (6200, 0, None)]:
            with self.subTest(out=out):
                self.con.execute("DELETE FROM session_message")
                self.con.execute("DELETE FROM session_part")
                mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 1600, T0 + 2000, out, reasoning=reasoning)
                add_part(self.con, SECRET_ID, mid, 0, "text")
                self.con.commit()
                self.assertEqual(self.sample(T0 + 2500), expected)

    def test_stop_step_with_tool_part_is_refused(self):
        add_assistant(self.con, SECRET_ID, 1, T0, T0, T0 + 1000, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "tool", created=T0 + 10, completed=T0 + 20)
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 1500))

    def test_stop_with_reasoning_part_and_text_is_measured(self):
        add_assistant(self.con, SECRET_ID, 1, T0, T0, T0 + 1000, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "reasoning")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 1, "text")
        self.con.commit()
        self.assertEqual(self.sample(T0 + 1500), (100, "decode", T0 + 1000))


class ToolCalls(Base):
    def test_tool_calls_completed_no_execution_overlap_is_measured(self):
        # tool execution (ran) AFTER streamed ends: never included in the clock
        mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 200, T0 + 1200, 150, finish="tool-calls")
        add_part(self.con, SECRET_ID, mid, 0, "tool", created=T0 + 1190, ran=T0 + 1305, completed=T0 + 1400)
        self.con.commit()
        self.assertEqual(self.sample(T0 + 2000), (150, "decode", T0 + 1200))

    def test_created_is_argument_writing_not_tool_execution(self):
        # time.created early (model writes args at firstToken); time.ran after streamed: no overlap
        mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 200, T0 + 1200, 150, finish="tool-calls")
        add_part(self.con, SECRET_ID, mid, 0, "tool", created=T0 + 201, ran=T0 + 1190, completed=T0 + 1800)
        self.con.commit()
        self.assertEqual(self.sample(T0 + 2000), (150, "decode", T0 + 1200))

    def test_tool_ran_overlapping_clock_by_more_than_100ms_is_refused(self):
        # tool actually starts executing (ran) well before stream end while model still streams
        mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 200, T0 + 1200, 150, finish="tool-calls")
        add_part(self.con, SECRET_ID, mid, 0, "tool", created=T0 + 201, ran=T0 + 210, completed=T0 + 500)
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 2000))

    def test_tool_ran_near_streamed_is_observed_stream_rate(self):
        # observed shape: ran within 100 ms of streamed (small concurrent activity included)
        for delta, ok in ((-100, True), (-101, False), (50, True)):
            with self.subTest(delta=delta):
                self.con.execute("DELETE FROM session_message")
                self.con.execute("DELETE FROM session_part")
                mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 200, T0 + 1200, 150, finish="tool-calls")
                add_part(self.con, SECRET_ID, mid, 0, "tool", created=T0 + 201, ran=T0 + 1200 + delta, completed=T0 + 1500 + delta)
                self.con.commit()
                got = self.sample(T0 + 2000)
                self.assertEqual(got is not None, ok, delta)
                if ok:
                    self.assertEqual(got, (150, "decode", T0 + 1200))

    def test_tool_execution_error_status_with_valid_times_ok_if_no_overlap(self):
        mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 200, T0 + 1200, 150, finish="tool-calls")
        add_part(self.con, SECRET_ID, mid, 0, "tool", status="error", created=T0 + 1190, ran=T0 + 1200, completed=T0 + 1250)
        self.con.commit()
        self.assertEqual(self.sample(T0 + 2000), (150, "decode", T0 + 1200))

    def test_tool_status_streaming_refused(self):
        mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 200, T0 + 1200, 150, finish="tool-calls")
        add_part(self.con, SECRET_ID, mid, 0, "tool", status="streaming", created=T0 + 1300, ran=T0 + 1300, completed=T0 + 1400)
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 2000))

    def test_tool_calls_with_ran_at_or_after_stream_end_measured(self):
        mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 200, T0 + 1200, 150, finish="tool-calls")
        add_part(self.con, SECRET_ID, mid, 0, "tool", created=T0 + 1195, ran=T0 + 1200, completed=T0 + 1300)
        self.con.commit()
        self.assertEqual(self.sample(T0 + 2000), (150, "decode", T0 + 1200))

    def test_tool_calls_requiring_missing_ran_refused(self):
        # ran absent: never assumed equal to created (execution window unknown)
        mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 200, T0 + 1200, 150, finish="tool-calls")
        add_part(self.con, SECRET_ID, mid, 0, "tool", created=T0 + 1300, completed=T0 + 1400)  # no ran
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 2000))

    def test_tool_ran_with_unknown_completion_refused(self):
        mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 200, T0 + 1200, 150, finish="tool-calls")
        add_part(self.con, SECRET_ID, mid, 0, "tool", created=T0 + 1190, ran=T0 + 1200)  # running, no completed
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 2000))

    def test_tool_ordering_violations_refused(self):
        for ran, Created in ((T0 + 100, T0 + 200), (T0 + 1300, T0 + 1400)):
            with self.subTest(ran=ran, created=Created):
                self.con.execute("DELETE FROM session_message")
                self.con.execute("DELETE FROM session_part")
                mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 200, T0 + 1200, 150, finish="tool-calls")
                add_part(self.con, SECRET_ID, mid, 0, "tool", created=Created, ran=ran, completed=T0 + 1500)
                self.con.commit()
                self.assertIsNone(self.sample(T0 + 2000))

    def test_preceding_tools_permitted(self):
        mid1 = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 100, T0 + 400, 50, finish="tool-calls")
        add_part(self.con, SECRET_ID, mid1, 0, "tool", created=T0 + 100, ran=T0 + 500, completed=T0 + 600)
        add_assistant(self.con, SECRET_ID, 2, T0 + 700, T0 + 700, T0 + 1700, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a2", 0, "text")
        self.con.commit()
        self.assertEqual(self.sample(T0 + 2000), (100, "decode", T0 + 1700))

    def test_tool_calls_requiring_newest_to_be_measured_when_no_stop_yet(self):
        mid1 = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 100, T0 + 400, 50, finish="tool-calls")
        add_part(self.con, SECRET_ID, mid1, 0, "tool", created=T0 + 100, ran=T0 + 400, completed=T0 + 600)
        self.con.commit()
        self.assertEqual(self.sample(T0 + 800), (167, "decode", T0 + 400))  # 50/0.3 = 167


class MultiStep(Base):
    def test_previous_step_required_is_gone(self):
        # step 1 stop -> step 2 stop: newest wins; immediate predecessor is assistant, not user
        add_assistant(self.con, SECRET_ID, 1, T0, T0, T0 + 500, 40, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        add_assistant(self.con, SECRET_ID, 2, T0 + 600, T0 + 600, T0 + 1200, 60, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a2", 0, "text")
        self.con.commit()
        self.assertEqual(self.sample(T0 + 1500), (100, "decode", T0 + 1200))

    def test_carry_latest_valid_reading_while_next_step_streams(self):
        # step 1 measured; step 2 streaming (finish None, created after step1 streamed)
        add_assistant(self.con, SECRET_ID, 1, T0, T0 + 100, T0 + 1100, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        add_assistant(self.con, SECRET_ID, 2, T0 + 1200, T0 + 1300, None, None, finish=None)
        self.con.commit()
        got = self.sample(T0 + 2000)
        self.assertEqual(got, (100, "decode", T0 + 1100))
        self.assertEqual(got[2], T0 + 1100)  # ended timestamp of the measured step

    def test_carry_expires_as_stale(self):
        add_assistant(self.con, SECRET_ID, 1, T0, T0 + 100, T0 + 1100, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        add_assistant(self.con, SECRET_ID, 2, T0 + 1200, T0 + 1300, None, None, finish=None)
        self.con.commit()
        self.assertEqual(self.sample(T0 + 1100 + 120000), (100, "decode", T0 + 1100))
        self.assertIsNone(self.sample(T0 + 1100 + 120001))

    def test_carry_stops_at_new_user_message(self):
        add_assistant(self.con, SECRET_ID, 1, T0 + 100, T0 + 100, T0 + 1100, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        add_assistant(self.con, SECRET_ID, 2, T0 + 1200, T0 + 1300, None, None, finish=None)
        add_user(self.con, SECRET_ID, 3, T0 + 1500)
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 2000))

    def test_carry_stops_at_failed_streaming_step(self):
        add_assistant(self.con, SECRET_ID, 1, T0 + 100, T0 + 100, T0 + 1100, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        add_assistant(self.con, SECRET_ID, 2, T0 + 1200, T0 + 1300, None, None, finish="error", completed=T0 + 1600)
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 2000))

    def test_failed_newest_step_refuses_instead_of_reusing_older_rate(self):
        add_assistant(self.con, SECRET_ID, 1, T0 + 100, T0 + 100, T0 + 1100, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        add_assistant(self.con, SECRET_ID, 2, T0 + 1200, T0 + 1300, T0 + 1600, 20, finish="error")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a2", 0, "text")
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 2000))

    def test_newer_streaming_that_started_before_previous_ended_is_ambiguous(self):
        add_assistant(self.con, SECRET_ID, 1, T0 + 100, T0 + 100, T0 + 1100, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        add_assistant(self.con, SECRET_ID, 2, T0 + 900, T0 + 1000, None, None, finish=None)
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 2000))

    def test_carry_refused_when_streaming_step_started_before_run(self):
        add_assistant(self.con, SECRET_ID, 1, T0 + 100, T0 + 100, T0 + 1100, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        add_assistant(self.con, SECRET_ID, 2, T0 + 1200, T0 + 1300, None, None, finish=None)
        self.con.commit()
        # streaming step created 20 s before the run start: not this run
        self.assertIsNone(self.sample(T0 + 2000, start_ms=T0 + 25000))

    def test_newest_step_with_no_output_refused_even_if_older_valid(self):
        add_assistant(self.con, SECRET_ID, 1, T0 + 100, T0 + 100, T0 + 1100, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        add_assistant(self.con, SECRET_ID, 2, T0 + 1200, T0 + 1300, T0 + 1600, None, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a2", 0, "text")
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 2000))


class Timing(Base):
    def test_stale_future_and_strict_limits(self):
        add_assistant(self.con, SECRET_ID, 1, T0, T0 + 100, T0 + 1000, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        self.con.commit()
        self.assertIsNotNone(self.sample(T0 + 1000 + 120000, start_ms=T0 - 3000))
        self.assertIsNone(self.sample(T0 + 1000 + 120001, start_ms=T0 - 3000))
        self.assertIsNotNone(self.sample(T0 + 1000 - 2000, start_ms=T0 - 3000))  # future end inside slack
        self.assertIsNone(self.sample(T0 + 1000 - 2001, start_ms=T0 - 3000))     # future end beyond slack

    def test_cross_run_refused(self):
        add_assistant(self.con, SECRET_ID, 1, T0, T0 + 100, T0 + 1000, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 2000, start_ms=T0 + 5000))  # ended >2s before run start
        self.assertIsNone(self.sample(T0 + 2000, start_ms=T0 + 1000))  # ended == start: previous run
        self.assertIsNotNone(self.sample(T0 + 2000, start_ms=T0 + 900))  # ended strictly after run start

    def test_previous_run_completion_exclusion(self):
        # reply ending at or before prev_end_ms belongs to the finished previous run: refuse
        add_assistant(self.con, SECRET_ID, 1, T0, T0 + 100, T0 + 1000, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 1500, start_ms=T0 + 1000, prev_end_ms=T0 + 1000))
        self.assertIsNone(self.sample(T0 + 1500, start_ms=T0 + 900, prev_end_ms=T0 + 1200))
        self.assertIsNotNone(self.sample(T0 + 1500, start_ms=T0 + 900, prev_end_ms=T0 + 999))
        self.assertEqual(self.sample(T0 + 1500, start_ms=T0 + 900, prev_end_ms=T0 + 999), (111, "decode", T0 + 1000))
        # bad prev_end_ms type refused
        self.assertIsNone(self.sample(T0 + 1500, start_ms=T0 + 900, prev_end_ms="x"))
        self.assertIsNone(self.sample(T0 + 1500, start_ms=T0 + 900, prev_end_ms=-1))

    def test_span_limits(self):
        for span, ok in ((100, False), (300, True)):
            self.con.execute("DELETE FROM session_message")
            self.con.execute("DELETE FROM session_part")
            add_assistant(self.con, SECRET_ID, 1, T0, T0, T0 + span, 50, finish="stop")
            add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
            self.con.commit()
            self.assertEqual(self.sample(T0 + span + 10) is not None, ok, span)

    def test_time_order_violations_refused(self):
        # created after streamed: impossible, refuse; first outside range falls back to reply
        self.con.execute("DELETE FROM session_message")
        self.con.execute("DELETE FROM session_part")
        mid = add_assistant(self.con, SECRET_ID, 1, T0 + 2000, T0 + 100, T0 + 1000, 100, finish="stop")
        add_part(self.con, SECRET_ID, mid, 0, "text")
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 3000))


class Isolation(Base):
    def test_exact_session_only(self):
        add_assistant(self.con, SECRET_ID, 1, T0, T0 + 100, T0 + 1000, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        add_session(self.con, SECRET_ID2)
        add_assistant(self.con, SECRET_ID2, 1, T0, T0 + 100, T0 + 2500, 900, finish="stop")
        add_part(self.con, SECRET_ID2, f"{SECRET_ID2}-a1", 0, "text")
        self.con.commit()
        self.assertEqual(self.sample(T0 + 3000), (111, "decode", T0 + 1000))  # 100/0.9
        self.assertEqual(self.sample(T0 + 3000, sid=SECRET_ID2), (375, "decode", T0 + 2500))  # 900/2.4
        self.assertIsNone(self.sample(T0 + 3000, sid="ses_unknown"))
        self.assertIsNone(self.sample(T0 + 3000, sid=SECRET_ID + "x"))
        self.assertIsNone(self.sample(T0 + 3000, sid=SECRET_ID[:-1]))

    def test_invalid_arguments(self):
        add_assistant(self.con, SECRET_ID, 1, T0, T0 + 100, T0 + 1000, 100, finish="stop")
        self.con.commit()
        r = self.reader()
        now = T0 + 2000
        for bad in (None, "", "../x", "a/b", "a\\b", "x" * 200, 123, b"x"):
            self.assertIsNone(r.sample(bad, T0, now), bad)
        for bad in (None, "1", 1.0, True, -1, 0, now + 10):
            self.assertIsNone(r.sample(SECRET_ID, bad, now), bad)
        for bad in (None, "1", 1.0, True, -1, 0):
            self.assertIsNone(r.sample(SECRET_ID, T0, bad), bad)

    def test_new_user_step_ignored_only_when_older(self):
        # newest assistant step is valid; an older user row is fine
        add_user(self.con, SECRET_ID, 1, T0 - 5000)
        add_assistant(self.con, SECRET_ID, 2, T0, T0 + 100, T0 + 1000, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a2", 0, "text")
        self.con.commit()
        self.assertEqual(self.sample(T0 + 1500), (111, "decode", T0 + 1000))


class Malformed(Base):
    def _fresh(self):
        self.con.execute("DELETE FROM session_message")
        self.con.execute("DELETE FROM session_part")

    def test_bad_json_row_does_not_crash_or_fabricate(self):
        self._fresh()
        add_assistant(self.con, SECRET_ID, 1, T0, T0, T0 + 1000, 100, finish="stop", data_override="{not json")
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 1500))

    def test_bad_types_refused(self):
        for kw in ({"out": 100.0}, {"out": -5}, {"out": "100"}, {"out": True}, {"out": 0},
                   {"out": 10 ** 9}, {"created": float(T0)}, {"streamed": "x"}):
            with self.subTest(kw=kw):
                self._fresh()
                created = kw.get("created", T0) if not isinstance(kw.get("created"), float) else kw["created"]
                mid = add_assistant(self.con, SECRET_ID, 1, created, kw.get("first", T0 + 100),
                                    kw.get("streamed", T0 + 1000), kw["out"] if "out" in kw else 100, finish="stop")
                add_part(self.con, SECRET_ID, mid, 0, "text")
                self.con.commit()
                self.assertIsNone(self.sample(T0 + 6000))

    def test_huge_row_refused(self):
        self._fresh()
        mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 100, T0 + 1000, 100, finish="stop")
        huge = "{" + "\"a\":" + "1" * (5 << 20) + "}"
        self.con.execute("UPDATE session_message SET data=? WHERE id=?", (huge, mid))
        add_part(self.con, SECRET_ID, mid, 0, "text")
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 1500))

    def test_malformed_newest_refuses(self):
        add_assistant(self.con, SECRET_ID, 1, T0, T0 + 100, T0 + 1000, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        add_assistant(self.con, SECRET_ID, 2, T0 + 1100, None, None, None, finish="stop", data_override="{bad")
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 2000))


class Projection(Base):
    def test_never_selects_part_payload_and_index_plans(self):
        src = Path(air.__file__).read_text()
        # part reads only touch typed metadata (json_type / json_extract), never raw data blob.
        self.assertNotIn("SELECT data FROM session_part", src)
        self.assertNotIn("SELECT data,", src)
        con = sqlite3.connect(self.db)
        msg = con.execute("EXPLAIN QUERY PLAN " + air._OC_AIR_STEPS_SQL, (SECRET_ID, 120)).fetchall()
        tool = con.execute("EXPLAIN QUERY PLAN " + air._OC_AIR_TOOLS_SQL, (SECRET_ID, "m", 61)).fetchall()
        con.close()
        plans = " ".join(" ".join(map(str, p)) for p in msg + tool)
        self.assertIn("session_message_session_seq_idx", plans)
        self.assertIn("session_part_session_message_idx", plans)
        self.assertNotIn("SCAN session_message", plans)
        self.assertNotIn("SCAN session_part", plans)

    def test_bounded_newest_steps(self):
        for i in range(air.OC_AIR_MAX_STEPS + 30):
            add_assistant(self.con, SECRET_ID, i * 2 + 1, T0 + i, T0 + i, T0 + i + 300, 10, finish="stop")
            add_part(self.con, SECRET_ID, f"{SECRET_ID}-a{i * 2 + 1}", 0, "text")
        self.con.commit()
        snap = self.reader()._steps(self.reader()._connect(), SECRET_ID)
        self.assertEqual(len(snap), air.OC_AIR_MAX_STEPS)
        # newest step is present despite many older rows (no truncation can skip it)
        self.assertEqual(snap[0]["seq"], (air.OC_AIR_MAX_STEPS + 29) * 2 + 1)

    def test_truncation_cannot_skip_newest_part_metadata(self):
        # the measured newest step's tool metadata is read for that step only, never capped by
        # a global part limit across older messages.
        mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 200, T0 + 1200, 150, finish="tool-calls")
        add_part(self.con, SECRET_ID, mid, 0, "tool", created=T0 + 1300, completed=T0 + 1400)
        for i in range(50):
            add_assistant(self.con, SECRET_ID, 2 + i, T0 + 1300 + i, T0 + 1300 + i, T0 + 1300 + i, 10, finish="error")
        self.con.commit()
        # newest rows are errors -> refused; the tool part's created/completed of the old step never read
        self.assertIsNone(self.sample(T0 + 2000))

    def test_tool_metadata_overflow_refused(self):
        mid = add_assistant(self.con, SECRET_ID, 1, T0, T0 + 200, T0 + 1200, 150, finish="tool-calls")
        for i in range(air.OC_AIR_MAX_TOOL_ROWS + 1):
            add_part(self.con, SECRET_ID, mid, i, "tool", created=T0 + 1300, completed=T0 + 1400)
        self.con.commit()
        self.assertIsNone(self.sample(T0 + 2000))


class Availability(Base):
    def test_missing_db_returns_none(self):
        self.assertIsNone(air.OpenCodeAir(os.path.join(self.tmp.name, "nope.db"), lock_timeout=0.01).sample(SECRET_ID, T0, T0 + 5000))
        self.assertIsNone(air.OpenCodeAir("", lock_timeout=0.01).sample(SECRET_ID, T0, T0 + 5000))

    def test_directory_or_garbage_file_returns_none(self):
        self.assertIsNone(air.OpenCodeAir(self.tmp.name, lock_timeout=0.01).sample(SECRET_ID, T0, T0 + 5000))
        bad = os.path.join(self.tmp.name, "bad.db")
        Path(bad).write_bytes(b"not a sqlite database" * 10)
        self.assertIsNone(air.OpenCodeAir(bad, lock_timeout=0.01).sample(SECRET_ID, T0, T0 + 5000))

    def test_locked_db_returns_none_within_timeout(self):
        add_assistant(self.con, SECRET_ID, 1, T0, T0 + 100, T0 + 1000, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        self.con.commit()
        self.con.close()
        locker = sqlite3.connect(self.db, timeout=5)
        locker.execute("BEGIN EXCLUSIVE")
        locker.execute("INSERT INTO session_v2 VALUES ('x','x',?,?)", (T0, T0))
        try:
            t = time.monotonic()
            got = self.reader(lock_timeout=0.05).sample(SECRET_ID, T0, T0 + 1500)
            elapsed = time.monotonic() - t
        finally:
            locker.rollback()
            locker.close()
        self.assertIsNone(got)
        self.assertLess(elapsed, 2.0)

    def test_reader_opens_read_only_no_writes(self):
        add_assistant(self.con, SECRET_ID, 1, T0, T0 + 100, T0 + 1000, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        self.con.commit()
        before = Path(self.db).read_bytes()
        self.assertEqual(self.sample(T0 + 1500), (111, "decode", T0 + 1000))
        self.assertEqual(Path(self.db).read_bytes(), before)


class Privacy(Base):
    def test_return_and_output_carry_no_content(self):
        add_assistant(self.con, SECRET_ID, 1, T0, T0 + 100, T0 + 1000, 100, finish="stop")
        add_part(self.con, SECRET_ID, f"{SECRET_ID}-a1", 0, "text")
        add_session(self.con, SECRET_ID2)
        add_assistant(self.con, SECRET_ID2, 1, T0, T0 + 100, T0 + 2500, 900, finish="stop")
        add_part(self.con, SECRET_ID2, f"{SECRET_ID2}-a1", 0, "text")
        self.con.commit()
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            got = self.sample(T0 + 3000)
            got2 = self.sample(T0 + 3000, sid=SECRET_ID2)
            bad = self.sample(T0 + 3000, sid="ses_unknown")
        blob = repr((got, got2, bad)) + out.getvalue() + err.getvalue()
        for secret in (SECRET_TEXT, SECRET_ID, SECRET_ID2, SECRET_KEY):
            self.assertNotIn(secret, blob)
        self.assertEqual(out.getvalue() + err.getvalue(), "")
        self.assertEqual(got, (111, "decode", T0 + 1000))
        self.assertIsInstance(got[0], int)
        self.assertIn(got[1], ("reply", "decode"))
        self.assertIsInstance(got[2], int)

    def test_reader_does_not_reference_credentials_tables(self):
        src = Path(air.__file__).read_text().lower()
        for banned in (" from account", " from credential", " from env_secret", " from kv"):
            self.assertNotIn(banned, src)


if __name__ == "__main__":
    unittest.main(verbosity=2)
