"""Synthesised end-to-end coverage of OpenCodeAir and ProviderAir through Instruments (no live data).

Builds a throwaway HOME/XDG_DATA_HOME, a synthetic T3 projection, a synthetic OpenCode database
and a synthetic Muse session, then runs the real T3.report() -> Instruments.refresh_paths ->
Work.add(begin/end) path and checks the outgoing jobs. No live records, no network.
Run: python3 -I test/feature-air-instruments.py
"""
import json, os, sqlite3, sys, tempfile, time, unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
TMP = tempfile.TemporaryDirectory(prefix="ctc-air-e2e-")
BASE = Path(TMP.name)
HOME0 = BASE / "home"
HOME0.mkdir()
os.environ.update(HOME=str(HOME0), XDG_DATA_HOME=str(HOME0 / ".local" / "share"),
                  T3CODE_HOME=str(BASE / "none"), MEISTERMOTO_ANSWERS=str(BASE / "answers.json"))
sys.path.insert(0, str(ROOT))
import reporter as r  # noqa: E402

TT = r.T
SECRET = "PRIVATE-AIR-E2E-CONTENT-DO-NOT-SEND"
OPEN_ID = "ses_e2e_native_0001"
MUSE_ID = "e2e-muse-native-0001"


def iso(ms):
    return datetime.fromtimestamp(ms / 1000.0, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{ms % 1000:03d}Z"


def make_projection(path):
    c = sqlite3.connect(path)
    c.executescript(f"""
        create table projection_projects(project_id text, title text, workspace_root text);
        create table {TT}threads(thread_id text primary key, project_id text, title text, updated_at text, payload_json text, deleted_at text);
        create table {TT}runs(run_id text, thread_id text, ordinal integer, provider text, provider_thread_id text, status text,
            requested_at text, completed_at text, payload_json text, provider_instance_id text, model_anchor integer default 0);
        create table {TT}provider_threads(provider_thread_id text primary key, thread_id text, owner_node_id text, provider text,
            provider_session_id text, status text, first_run_ordinal integer, last_run_ordinal integer, updated_at text, payload_json text,
            driver text, provider_instance_id text);
        create table {TT}run_attempts(attempt_id text primary key, thread_id text, run_id text, attempt_ordinal integer, root_node_id text,
            provider text, provider_thread_id text, provider_turn_id text, status text, payload_json text, provider_instance_id text);
        create table {TT}runtime_requests(runtime_request_id text primary key, thread_id text, kind text, status text, created_at text, resolved_at text);
        create table {TT}subagents(subagent_id text, thread_id text, status text, child_thread_id text, payload_json text, updated_at text, started_at text, run_id text, parent_node_id text, node_id text, role text);
        create table {TT}turn_items(id text, thread_id text, type text, payload_json text, updated_at text, run_id text, node_id text);
        create table {TT}nodes(node_id text);
    """)
    return c


def make_opencode(db, sid, created, first, streamed, out, now_ms):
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
    con.execute("INSERT INTO session_v2 VALUES (?,?,?,?)", (sid, SECRET, created, now_ms))
    data = {"tokens": {"output": out, "reasoning": 0, "input": 5000, "cache": 4000},
            "time": {"created": created, "firstToken": first, "streamed": streamed, "completed": now_ms},
            "finish": "stop", "credentialID": SECRET, "content": SECRET}
    con.execute("INSERT INTO session_message VALUES (?,?,?,?,?,?,?)",
                (sid + "-a1", sid, "assistant", 1, created, created, json.dumps(data)))
    con.execute("INSERT INTO session_part VALUES (?,?,?,?,?,?,?)",
                (sid + "-a1", sid, 0, "text", created, created, json.dumps({"type": "text", "text": SECRET})))
    con.commit()
    con.close()


def muse_file(home, pid, recorded_us, out, dur_ms, reasoning=0):
    p = home / ".local" / "share" / "muse" / "sessions" / "2027" / "01" / "01" / pid / "session.jsonl"
    p.parent.mkdir(parents=True, exist_ok=True)
    row = {"payload_type": "runtime.session", "recorded_at": recorded_us,
           "payload": {"kind": "run", "run_id": "run-1",
                       "event": {"kind": "model_completed", "duration_ms": dur_ms,
                                 "usage": {"input_tokens": 999, "output_tokens": out, "reasoning_tokens": reasoning},
                                 "text": SECRET}}}
    with p.open("a") as f:
        f.write(json.dumps(row, separators=(",", ":")) + "\n")
    return p


class E2E(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(dir=str(BASE)))
        self.addCleanup(lambda: __import__("shutil").rmtree(self.dir, ignore_errors=True))
        # Each test gets fresh explicit data homes so no cached reader state carries across tests.
        self.home = self.dir / "home"; self.home.mkdir()
        self.xdg = self.dir / "xdg"; self.xdg.mkdir()
        # Home() was expanded at import; provider/reporter globals that captured it must follow the
        # per-test synthetic home too (no test ever uses a real home).
        self._g = patch.multiple(r, HOME=str(BASE / "none"), T3BIN="")
        import gc as _gc
        self.addCleanup(_gc.collect)
        self._g.start(); self.addCleanup(self._g.stop)
        self._h = patch.dict(os.environ, {"HOME": str(self.home), "XDG_DATA_HOME": str(self.xdg),
                                           "T3CODE_HOME": str(BASE / "none")})
        self._h.start(); self.addCleanup(self._h.stop)
        self._t3_handles = []
        self.addCleanup(lambda: [self._safe_close(c) for c in self._t3_handles])
        self.dbpath = self.dir / "statev2.sqlite"
        self.c = make_projection(self.dbpath)
        self.addCleanup(self.c.close)
        self.now = int(time.time() * 1000)
        self.t3 = None

    def add_thread(self, th, provider, nid, run_id, start_ms, sid="sess-x"):
        ptid = "pt-" + th
        self.c.execute(f"insert into {TT}threads values(?,?,?,?,?,?)",
                       (th, "p", "T " + th, iso(start_ms), json.dumps({"worktreePath": "", "sideChat": False}), None))
        self.c.execute(f"insert into {TT}provider_threads values(?,?,?,?,?,?,?,?,?,?,?,?)",
                       (ptid, th, None, provider, sid, "active", 1, 1, iso(start_ms),
                        json.dumps({"nativeThreadRef": {"nativeId": nid}}), provider, "pi"))
        payload = {"activeAttemptId": "att-" + th, "requestedAt": iso(start_ms - 1000),
                   "startedAt": iso(start_ms), "completedAt": None, "providerThreadId": "provider-thread:" + ptid,
                   "modelSelection": {"model": "m"}}
        self.c.execute(f"insert into {TT}runs values(?,?,?,?,?,?,?,?,?,?,?)",
                       (run_id, th, 1, provider, ptid, "running", iso(start_ms - 1000), None, json.dumps(payload), "pi", 0))
        self.c.execute(f"insert into {TT}run_attempts values(?,?,?,?,?,?,?,?,?,?,?)",
                       ("att-" + th, th, run_id, 1, "n", provider, ptid, "turn", "running",
                        json.dumps({"nativeThreadId": nid}), "pi"))
        self.c.commit()

    def report(self, now_s):
        """Real T3.report -> Instruments with a synthetic DB and clock, returning the sent jobs by id."""
        env = {**os.environ, "MEISTERMOTO_T3_DB": str(self.dbpath), "HOME": str(self.home),
               "XDG_DATA_HOME": str(self.xdg)}
        with patch.dict(os.environ, env):
            r.HOME = str(self.home / ".t3")
            r.DB = str(self.dbpath)
            r.TOWER = "http://127.0.0.1:1"
            t3 = self._track_t3(r.T3())
            jobs = t3.report()["jobs"]
            ins = r.Instruments(); ins._t3 = t3
            active = {j["id"] for j in jobs if j.get("via") == "t3" and j.get("_provider") in ins.KNOWN
                      and j.get("runs") and r.Work.run(j).get("status") not in r.OVER}
            ins.refresh_paths(active)
            with patch.object(r.time, "time", return_value=now_s):
                return {x["id"]: x for x in r.Work().add(jobs, ins)}, ins, t3

    def assert_private(self, jobs):
        blob = json.dumps(jobs)
        for bad in (SECRET, OPEN_ID, MUSE_ID, "nativeId"):
            self.assertNotIn(bad, blob)

    def test_active_opencode_and_muse_through_instruments(self):
        start = self.now - 20000
        self.add_thread("th-open", "opencode", OPEN_ID, "run-open", start, sid="sess-open")
        self.add_thread("th-muse", "muse", MUSE_ID, "run-muse", start, sid="sess-muse")
        # OpenCode: created -> first -> streamed decode clock; 3.0 s decode, 400 output = 133 tok/s
        oc_db = self.xdg / "opencode" / "opencode.db"
        oc_db.parent.mkdir(parents=True, exist_ok=True)
        make_opencode(oc_db, OPEN_ID,
                      start + 2000, start + 5000, start + 8000, 400, self.now)
        # Muse: 120 output tokens over 2000 ms = 60 tok/s, reply basis
        muse_file(self.home, MUSE_ID, (start + 10000) * 1000, 120, 2000, reasoning=50)
        self.c.commit()
        out, ins, _ = self.report(self.now / 1000.0)
        self.assertEqual(out["th-open"].get("airspeed"), 133)
        self.assertEqual(out["th-open"].get("speedBasis"), "decode")
        self.assertNotIn("speedReason", out["th-open"])
        self.assertEqual(out["th-open"]["airspeedSample"], {"tps": 133, "basis": "decode", "at": start + 8000})
        self.assertEqual(out["th-muse"]["airspeedSample"], {"tps": 60, "basis": "reply", "at": start + 10000})
        self.assertEqual(out["th-muse"].get("airspeed"), 60)
        self.assertEqual(out["th-muse"].get("speedBasis"), "reply")
        # all old wire fields remain
        for jid in ("th-open", "th-muse"):
            for k in ("id", "title", "project", "repo", "model", "app", "runs", "ask", "prs", "parent", "subagent", "via", "url", "work"):
                self.assertIn(k, out[jid], k)
            for k in ("airspeed", "speedReason", "linesChanged", "speedBasis"):
                if k in out[jid]: self.assertNotIn(k, out[jid].keys() & {"_native", "_provider", "_run_id"})
        self.assert_private(out)

    def test_waiting_reason_beats_measured_speed_and_never_sets_basis(self):
        start = self.now - 20000
        self.add_thread("th-wait", "muse", MUSE_ID, "run-wait", start)
        muse_file(self.home, MUSE_ID, (start + 10000) * 1000, 120, 2000)
        self.c.execute(f"insert into {TT}runtime_requests values(?,?,?,?,?,?)",
                       ("req-1", "th-wait", "user_input", "pending", iso(start), None))
        self.c.commit()
        out, _, _ = self.report(self.now / 1000.0)
        self.assertEqual((out["th-wait"].get("airspeed"), out["th-wait"].get("speedReason")), (0, "waiting"))
        self.assertNotIn("speedBasis", out["th-wait"])
        self.assertIn("ask", out["th-wait"])

    def test_nonrunning_wait_requires_an_open_question_or_crew_wait_without_sampling(self):
        start = self.now - 20000
        for th, status in (("question", "waiting"), ("queued", "queued"), ("crew", "waiting"),
                           ("quiet", "waiting"), ("queue", "queued"), ("finished", "completed")):
            self.add_thread(th, "codex", "native-" + th, "run-" + th, start)
            self.c.execute(f"update {TT}runs set status=? where thread_id=?", (status, th))
            if status == "queued":
                self.c.execute(f"update {TT}runs set payload_json=json_remove(payload_json,'$.startedAt') "
                               "where thread_id=?", (th,))
            if th in ("question", "queued", "finished"):
                self.c.execute(f"insert into {TT}runtime_requests values(?,?,?,?,?,?)",
                               ("req-" + th, th, "user_input", "pending", iso(start), None))
        self.c.execute(f"insert into {TT}subagents(subagent_id,thread_id,status,child_thread_id,run_id) "
                       "values('helper','crew','running','child','run-crew')")
        wait = {"status": "waiting", "toolName": "t3_thread_wait", "input": {"threadId": "child"}}
        self.c.execute(f"insert into {TT}turn_items values(?,?,?,?,?,?,?)",
                       ("item", "crew", "dynamic_tool", json.dumps(wait), iso(self.now), "run-crew", "node"))
        self.c.commit()
        with patch.object(r.Instruments, "_file_reading") as files, patch.object(r.Instruments, "_reader_sample") as db:
            out, ins, _ = self.report(self.now / 1000)
            files.assert_not_called()
            db.assert_not_called()
        self.assertFalse(ins.live_sessions or ins.live_air)
        self.assertTrue(out["crew"]["crew"]["waiting"])
        self.assertIsNone(out["queued"]["runs"][0]["started"])
        for th, job in out.items():
            with self.subTest(th=th):
                self.assertNotIn("airspeedSample", job)
                self.assertNotIn("speedBasis", job)
                expected = (0, "waiting") if th in ("question", "queued", "crew") else (None, None)
                self.assertEqual((job.get("airspeed"), job.get("speedReason")), expected)

    def test_stale_over_120s_and_missing_data_omit_speed(self):
        start = self.now - 400000
        self.add_thread("th-stale", "muse", MUSE_ID, "run-stale", start)
        self.add_thread("th-none", "opencode", "ses_missing_0002", "run-none", start)
        # Muse reply ended at start+100s, and 200s have passed since then -> stale (>120s)
        muse_file(self.home, MUSE_ID, (start + 100000) * 1000, 120, 2000)
        self.c.commit()
        out, _, _ = self.report((start + 300000) / 1000.0)
        self.assertNotIn("airspeed", out["th-stale"]); self.assertNotIn("speedBasis", out["th-stale"])
        self.assertNotIn("airspeed", out["th-none"])
        # no opencode db exists yet -> missing data omitted, no error
        self.assert_private(out)

    def test_cursor_and_cursor_emergent_grok_never_read_as_grok(self):
        start = self.now - 20000
        # Grok records exist for these Cursor native ids, but Cursor is never inferred as Grok.
        self.add_thread("th-cur", "cursor", "agent-1", "r1", start)
        self.add_thread("th-ceg", "cursor_emergent_grok", "agent-2", "r2", start)
        for sid in ("agent-1", "agent-2"):
            p = self.home / ".grok" / "sessions" / "place" / "folder" / "updates.jsonl"
            p.parent.mkdir(parents=True, exist_ok=True)
            row = {"timestamp": (start + 12000) // 1000, "timestamp_us": (start + 12000) * 1000,
                   "method": "_x.ai/session/update",
                   "params": {"sessionId": sid, "update": {"sessionUpdate": "turn_completed", "prompt_id": "p",
                               "usage": {"outputTokens": 200, "reasoningTokens": 0, "apiDurationMs": 2000}}}}
            with p.open("a") as f: f.write(json.dumps(row) + "\n")
        self.c.commit()
        out, ins, _ = self.report(self.now / 1000.0)
        self.assertNotIn("airspeed", out["th-cur"]); self.assertNotIn("airspeed", out["th-ceg"])
        self.assertNotIn("th-cur", getattr(ins, "live_air", {}))
        self.assertNotIn("th-ceg", getattr(ins, "live_air", {}))

    def test_exact_standalone_grok_driver_through_instruments_airspeed(self):
        # The embedded ProviderAir reads Grok only when the driver is exactly "grok" (a standalone
        # native id match via the record's own params.sessionId), mapped through Instruments.
        start = self.now - 20000
        p = self.home / ".grok" / "sessions" / "place" / "folder" / "updates.jsonl"
        p.parent.mkdir(parents=True, exist_ok=True)
        row = {"timestamp": (start + 12000) // 1000, "timestamp_us": (start + 12000) * 1000,
               "method": "_x.ai/session/update",
               "params": {"sessionId": "grok-exact-1", "update": {"sessionUpdate": "turn_completed", "prompt_id": "p",
                           "usage": {"outputTokens": 200, "reasoningTokens": 0, "apiDurationMs": 2000}}}}
        with p.open("a") as f: f.write(json.dumps(row) + "\n")
        self.add_thread("th-grok", "grok", "grok-exact-1", "rg", start)
        out, ins, _ = self.report(self.now / 1000)
        self.assertEqual(ins.airspeed("th-grok", self.now / 1000), (100, "api"))
        self.assertEqual(out["th-grok"]["speedBasis"], "api")
        self.assertEqual(out["th-grok"]["airspeedSample"], {"tps": 100, "basis": "turn", "at": start + 12000})
        self.assertIsNone(ins.airspeed("th-grok", self.now / 1000 + 121))
        self.assert_private(out)

    def active(self, provider="codex", *, done=False):
        """The reverse provider_turn_id on run_attempts can be null in current projections."""
        self.now = self.now // 1000 * 1000
        self.start = self.now - 30000
        self.add_thread("flight", provider, "private-native", "flight-run", self.start, "private-session")
        self.c.executescript(f"""
            create table {TT}provider_turns(provider_turn_id text, thread_id text, provider_thread_id text,
                node_id text, run_attempt_id text, ordinal integer, status text, started_at text,
                completed_at text, payload_json text);
            create index by_attempt on {TT}provider_turns(run_attempt_id);
            alter table {TT}turn_items add column provider_turn_id text;
            alter table {TT}turn_items add column status text;
            update {TT}run_attempts set provider_turn_id=null;
        """)
        if provider == "cursor_emergent_grok":
            self.c.execute(f"update {TT}provider_threads set driver='cursor'")
        payload = {"nativeTurnRef": {"nativeId": "private-turn"}, "tokenUsage": {"outputTokens": 50000},
                   "turnTokenUsage": {"outputTokens": 180, "reasoningTokens": 50}}
        self.c.execute(f"insert into {TT}provider_turns values(?,?,?,?,?,?,?,?,?,?)",
                       ("projection-turn", "flight", "pt-flight", "n", "att-flight", 1,
                        "completed" if done else "running", iso(self.start), iso(self.start + 10000) if done else None,
                        json.dumps(payload)))
        self.c.commit()
        if provider == "codex":
            home = self.home / ".codex"
            home.mkdir()
            self.rollout = home / "rollout.jsonl"
            db = sqlite3.connect(home / "state_5.sqlite")
            db.execute("create table threads(id text primary key, rollout_path text)")
            db.execute("insert into threads values(?,?)", ("private-native", str(self.rollout)))
            db.commit()
            db.close()

    def write(self, path, *rows, mode="a"):
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open(mode) as f:
            for row in rows: f.write((row if isinstance(row, str) else json.dumps(row)) + "\n")

    def event(self, sec, ty, **kw):
        return {"timestamp": iso(self.start + sec * 1000), "type": "event_msg",
                "payload": {"type": ty, "thread_id": "private-native", "turn_id": "private-turn", **kw}}

    def visible(self, a, b, count=120, **kw):
        return self.event(b, "item_completed", item={"type": "AgentMessage", "id": "private-mid", "content": SECRET},
                          content_token_count=count, started_at_ms=self.start + a * 1000,
                          completed_at_ms=self.start + b * 1000, **kw)

    def usage(self, sec, rid, count, **kw):
        return {"timestamp": iso(self.start + sec * 1000), "type": "token_usage_record",
                "payload": {"thread_id": "private-native", "session_id": "private-native", "turn_id": "private-turn",
                            "response_id": rid, "usage": {"output_tokens": count, "reasoning_output_tokens": 40},
                            "turn_token_usage": {"output_tokens": 8000}, "thread_token_usage": {"output_tokens": 9000}, **kw}}

    def flight(self):
        out, _, _ = self.report(self.now / 1000)
        self.assert_private(out)
        self.assertNotIn("private-", json.dumps(out))
        return out["flight"]

    def test_codex_visible_after_tool_then_zero_and_original_clock(self):
        self.active()
        self.write(self.rollout, self.event(0, "task_started", started_at=iso(self.start)),
                   self.event(2, "function_call", name="exec_command", arguments="sleep 14", call_id="one"),
                   self.event(16, "function_call_output", call_id="one"), self.visible(18, 21),
                   self.usage(21, "private-reply", 210), self.event(22, "token_count", info={
                       "last_token_usage": {"output_tokens": 210}, "total_token_usage": {"output_tokens": 9000}}),
                   self.event(23, "custom_tool_call", name="edit", call_id="two"))
        ins, jobs, t3 = self.wired()
        with patch.object(ins, "_tail", wraps=ins._tail) as reads:
            for delay in [0, 2, 9, 11]:
                out = self.tick(ins, self.now / 1000 + delay, jobs)["flight"]
                self.assertEqual((out["airspeed"], out["speedReason"]), (0, "tool"))
                self.assertNotIn("speedBasis", out)
                self.assertEqual(out["airspeedSample"], {"at": self.start + 21000, "basis": "visible", "tps": 40})
                self.assertNotIn("private-", json.dumps(out))
            self.assertEqual(reads.call_count, 2)
            self.assertEqual(next(iter(ins.sessions.values()))["offset"], self.rollout.stat().st_size)
        self.assertNotIn("airspeedSample", self.tick(ins, self.now / 1000 + 112, jobs)["flight"])
        jobs[0]["runs"][0]["status"] = "completed"
        self.assertNotIn("airspeedSample", self.tick(ins, self.now / 1000 + 113, jobs)["flight"])
        self.assertEqual(ins.sessions, {})

    def test_codex_parallel_tools_do_not_shorten_the_reply(self):
        self.active()
        self.write(self.rollout, self.usage(1, "a", 50),
                   self.event(3, "function_call", call_id="one", name="exec_command", arguments="ls"),
                   self.event(12, "function_call", call_id="two", name="exec_command", arguments="ls"),
                   self.usage(13, "b", 1000), self.event(14, "function_call_output", call_id="one"),
                   self.event(14, "function_call_output", call_id="two"))
        job = self.flight()
        self.assertEqual(job["airspeedSample"], {"tps": 83, "basis": "recent", "at": self.start + 13000})
        self.assertEqual(job["airspeed"], 83)
        self.assertNotIn("speedReason", job)

    def test_codex_per_response_consecutive_minus_tool_union_no_legacy_duplicates(self):
        self.active()
        self.write(self.rollout, self.event(0, "task_started", started_at=iso(self.start)),
                   self.usage(2, "a", 60), self.usage(3, "a", 60),
                   self.event(4, "function_call", call_id="one"), self.event(5, "function_call", call_id="two"),
                   self.event(10, "function_call_output", call_id="one"), self.event(12, "function_call_output", call_id="two"),
                   self.usage(14, "b", 120), self.usage(15, "b", 120),
                   self.event(16, "token_count", info={"last_token_usage": {"output_tokens": 2500}}))
        self.assertEqual(self.flight()["airspeedSample"], {"tps": 30, "basis": "recent", "at": self.start + 14000})
        self.write(self.rollout, self.event(17, "context_compacted"), self.usage(19, "c", 100))
        self.assertNotIn("airspeedSample", self.flight())
        self.write(self.rollout, self.usage(23, "c", 120))
        self.assertNotIn("airspeedSample", self.flight())

    def test_attempt_node_provider_mismatch_ambiguity_retry_and_cache(self):
        self.active()
        self.write(self.rollout, self.visible(18, 21))
        ins, jobs, t3 = self.wired()
        self.assertEqual(self.tick(ins, self.now / 1000, jobs)["flight"]["airspeed"], 40)
        jobs[0]["_attempt_id"] = "different"
        self.assertNotIn("airspeedSample", self.tick(ins, self.now / 1000 + 1, jobs)["flight"])
        for sql in ["update {t}provider_turns set node_id='another'", "update {t}provider_turns set thread_id='other'",
                    "update {t}run_attempts set provider='claudeAgent'", "update {t}run_attempts set attempt_ordinal=2",
                    "update {t}run_attempts set attempt_id='old'", "insert into {t}provider_turns select * from {t}provider_turns"]:
            with self.subTest(sql=sql):
                self.c.execute("savepoint wrong")
                self.c.execute(sql.format(t=TT))
                reader = r.Instruments()
                reader._t3 = type("Projection", (), {"rows": lambda _, q, *args: self.c.execute(q, args).fetchall()})()
                reader.refresh_paths({"flight"})
                self.assertNotIn("flight", reader.t3_ids)
                self.c.execute("rollback to wrong")
                self.c.execute("release wrong")

    def test_codex_reject_wrong_ids_missing_burst_short_overlap_future_and_rotation(self):
        self.active()
        for row in [self.visible(18, 21, turn_id="other"), self.visible(18, 21, thread_id="other"),
                    self.visible(18, 21, True), self.visible(18, 19, 3001), self.visible(18, 18), self.visible(30, 32)]:
            self.write(self.rollout, row, mode="w")
            self.assertNotIn("airspeedSample", self.flight())
        self.write(self.rollout, self.event(16, "function_call", call_id="one"),
                   self.event(19, "function_call_output", call_id="one"), self.visible(18, 21), mode="w")
        self.assertNotIn("airspeedSample", self.flight())
        self.write(self.rollout, self.visible(28, 31), mode="w")
        ins, jobs, _ = self.wired()
        self.assertNotIn("airspeedSample", self.tick(ins, self.now / 1000, jobs)["flight"])
        self.assertEqual(self.tick(ins, self.now / 1000 + 2, jobs)["flight"]["airspeedSample"]["at"], self.now + 1000)
        self.rollout.rename(self.rollout.with_suffix(".old"))
        self.write(self.rollout, self.usage(29, "x", 10))
        self.assertNotIn("airspeedSample", self.tick(ins, self.now / 1000 + 11, jobs)["flight"])

    def test_item_only_tool_clock_and_rollout_rewrite_reset(self):
        self.active()
        self.write(self.rollout, self.usage(3, "a", 10), self.event(8, "item_completed",
                   item={"type": "McpToolCall", "id": "tool"}, started_at_ms=self.start + 5000,
                   completed_at_ms=self.start + 8000), self.usage(10, "b", 120))
        ins, jobs, _ = self.wired()
        self.assertEqual(self.tick(ins, self.now / 1000, jobs)["flight"]["airspeedSample"],
                         {"tps": 30, "at": self.start + 10000, "basis": "recent"})
        self.write(self.rollout, self.usage(20, "x", 100, ignored="x" * 2000), mode="w")
        self.assertNotIn("airspeedSample", self.tick(ins, self.now / 1000 + 11, jobs)["flight"])
        self.write(self.rollout, self.visible(21, 24), self.usage(26, "y", 100, is_retry=True))
        self.assertNotIn("airspeedSample", self.tick(ins, self.now / 1000 + 22, jobs)["flight"])

    def test_tool_status_on_lead_and_idle_waiting_finished_never_live(self):
        self.active()
        self.write(self.rollout, self.visible(18, 21))
        ins, jobs, _ = self.wired()
        jobs[0]["crew"] = {"activity": "test", "outcome": "running", "members": []}
        out = self.tick(ins, self.now / 1000, jobs)["flight"]
        self.assertEqual((out["airspeed"], out["speedReason"]), (0, "tests"))
        self.assertEqual(out["airspeedSample"]["at"], self.start + 21000)
        for status in ("idle", "waiting", "completed", "queued"):
            jobs[0]["runs"][0]["status"] = status
            self.assertNotIn("airspeedSample", self.tick(ins, self.now / 1000, jobs)["flight"])

    def test_matched_turn_fallback_subtracts_blocking_union_and_refuses_unverified(self):
        self.active(done=True)
        for a, b in [(2, 5), (3, 6)]:
            self.c.execute(f"insert into {TT}turn_items values(?,?,?,?,?,?,?,?,?)",
                           (str(a), "flight", "dynamic_tool", json.dumps({"startedAt": iso(self.start + a * 1000),
                            "completedAt": iso(self.start + b * 1000)}), iso(self.now), "flight-run", "n",
                            "projection-turn", "completed"))
        self.c.commit()
        ins, jobs, _ = self.wired()
        self.assertEqual(self.tick(ins, self.now / 1000, jobs)["flight"]["airspeedSample"],
                         {"tps": 30, "basis": "turn", "at": self.start + 10000})
        self.c.execute(f"update {TT}turn_items set status='running'")
        self.c.commit()
        ins.refresh_paths({"flight"})
        self.assertNotIn("airspeedSample", self.tick(ins, self.now / 1000, jobs)["flight"])

    def log(self, driver, sec, payload, session="private-session"):
        return iso(self.start + sec * 1000) + " provider " + json.dumps({
            "provider": driver, "providerSessionId": session, "event": {"payload": payload}, "data": SECRET})

    def test_claude_lifecycle_stream_expires_then_decode_and_wait(self):
        self.active("claudeAgent")
        path = self.dir / "logs/provider/events.flight.log"
        def msg(sec, ty, mid="private-message", **kw):
            return self.log("claudeAgent", sec, {"type": "stream_event", "session_id": "private-native",
                           "api_message_id": mid, "event": {"type": ty, **kw}})
        self.write(path, msg(23, "message_start", message={"id": "private-message", "usage": {"output_tokens": 0}}),
                   msg(25, "message_delta", usage={"output_tokens": 30}),
                   msg(27, "message_delta", mid="different", usage={"output_tokens": 450}),
                   msg(28, "message_delta", usage={"output_tokens": 90}))
        ins, jobs, _ = self.wired()
        sample = self.tick(ins, self.now / 1000, jobs)["flight"]["airspeedSample"]
        self.assertEqual(sample, {"tps": 20, "basis": "stream", "at": self.start + 28000})
        self.assertNotIn("airspeedSample", self.tick(ins, self.now / 1000 + 14, jobs)["flight"])
        self.write(path, msg(46, "message_delta", delta={"stop_reason": "end_turn"}, usage={"output_tokens": 240}),
                   msg(47, "message_stop"))
        self.assertEqual(self.tick(ins, self.now / 1000 + 25, jobs)["flight"]["airspeedSample"],
                         {"tps": 10, "basis": "decode", "at": self.start + 47000})
        jobs[0]["ask"] = {"id": "pending"}
        waiting = self.tick(ins, self.now / 1000 + 26, jobs)["flight"]
        self.assertEqual((waiting.get("airspeed"), waiting.get("speedReason")), (0, "waiting"))
        self.assertNotIn("airspeedSample", waiting)

    def test_cursor_exact_model_call_and_step_match_never_times_tool_as_reply(self):
        self.active("cursor_emergent_grok")
        path = self.dir / "logs/provider/events.flight.log"
        def update(sec, ty, run="private-turn", **kw):
            return self.log("cursor", sec, {"type": "interaction.update", "runId": run, "update": {"type": ty, **kw}})
        def model(sec, key, run="private-turn"):
            return update(sec, "model-call-completed", run, modelCallId=key, usage={"outputTokens": 120, "reasoningTokens": 80})
        self.write(path, update(5, "step-started", stepId="s"), model(9, "model", "elsewhere"),
                   update(9, "step-completed", stepId="s", stepDurationMs=4000))
        self.assertNotIn("airspeedSample", self.flight())
        self.write(path, update(10, "step-started", stepId="s2"), model(14, "m2"),
                   update(14, "step-completed", stepId="s2", stepDurationMs=4000))
        self.assertEqual(self.flight()["airspeedSample"], {"tps": 30, "basis": "reply", "at": self.start + 14000})
        self.write(path, update(15, "step-started", stepId="s3"),
                   update(16, "tool-call-started", modelCallId="m3", callId="call"),
                   update(25, "tool-call-completed", modelCallId="m3", callId="call"), model(26, "m3"),
                   update(26, "step-completed", stepId="s3", stepDurationMs=11000))
        self.assertEqual(self.flight()["airspeedSample"], {"tps": 30, "basis": "reply", "at": self.start + 14000})
        self.write(path, update(27, "step-started", stepId="s4"), model(29, "m4"),
                   update(29, "step-completed", stepId="bad", stepDurationMs=2000))
        self.assertNotIn("airspeedSample", self.flight())

    def test_cursor_two_steps_deduct_only_linked_tool_intervals(self):
        self.active("cursor")
        rows = []
        for start, end, key in [(1, 6, "first"), (6, 14, "second")]:
            for sec, kind, details in [
                    (start, "step-started", {"stepId": key}),
                    (start + 1, "tool-call-started", {"callId": key, "modelCallId": key}),
                    (start + 4, "tool-call-completed", {"callId": key, "modelCallId": key}),
                    (end, "model-call-completed", {"modelCallId": key, "usage": {"outputTokens": 100}}),
                    (end, "step-completed", {"stepId": key, "stepDurationMs": (end - start) * 1000})]:
                rows.append(self.log("cursor", sec, {"type": "interaction.update", "runId": "private-turn",
                                                     "update": {"type": kind, **details}}))
        path = self.dir / "logs/provider/events.flight.log"
        self.write(path, *rows)
        self.assertEqual(self.flight()["airspeedSample"], {"tps": 20, "at": self.start + 14000, "basis": "recent"})
        self.write(path, *(row.replace("private-session", "other") for row in rows), mode="w")
        self.assertNotIn("airspeedSample", self.flight())

    def test_antigravity_coarse_planner_boundaries_and_ambiguous_homes(self):
        self.active("antigravity")
        base = self.home / ".t3/userdata/providers/antigravity"
        tail = "antigravity-acp/brain/private-native/.system_generated/logs/transcript.jsonl"
        path = base / "profile" / tail
        planner = {"step_index": 10, "type": "PLANNER_RESPONSE", "status": "DONE", "output_tokens": 150,
                   "created_at": iso(self.start + 4000), "tool_calls": [{"name": SECRET}]}
        boundary = {"step_index": 11, "type": "GENERIC", "status": "DONE", "created_at": iso(self.start + 9000)}
        for bad in [dict(boundary, step_index=12), dict(boundary, status="ERROR"),
                    dict(boundary, created_at=iso(self.start + 5000)), dict(boundary, type="USER_INPUT")]:
            self.write(path, planner, bad, mode="w")
            self.assertNotIn("airspeedSample", self.flight())
        self.write(path, planner, boundary, mode="w")
        self.assertEqual(self.flight()["airspeedSample"], {"tps": 30, "at": self.start + 9000, "basis": "recent"})
        self.write(base / "another" / tail, planner, boundary)
        self.assertNotIn("airspeedSample", self.flight())

    def test_antigravity_messages_break_pending_clock_but_keep_completed_sample(self):
        self.active("antigravity")
        path = (self.home / ".t3/userdata/providers/antigravity/profile/antigravity-acp/brain"
                / "private-native/.system_generated/logs/transcript.jsonl")
        def step(index, kind, sec, **extra):
            return {"step_index": index, "type": kind, "status": "DONE",
                    "created_at": iso(self.start + int(sec * 1000)), **extra}
        planner = step(1, "PLANNER_RESPONSE", 5, output_tokens=150, tool_calls=[{}])
        pair = [planner, step(2, "GENERIC", 10)]
        pending = step(3, "PLANNER_RESPONSE", 15, output_tokens=500, tool_calls=[{}])
        expected = {"tps": 30, "at": self.start + 10000, "basis": "recent"}
        now = self.now / 1000
        for kind in ("USER_INPUT", "SYSTEM_MESSAGE"):
            with self.subTest(boundary=kind):
                self.write(path, *pair, pending, mode="w")
                ins, jobs, _ = self.wired()
                self.assertEqual(self.tick(ins, now, jobs)["flight"]["airspeedSample"], expected)
                self.write(path, step(4, kind, 31))
                jobs[0]["crew"] = {"activity": "command", "outcome": "running"}
                job = self.tick(ins, now + 11, jobs)["flight"]
                self.assertEqual((job.get("airspeed"), job.get("speedReason")), (0, "tool"))
                self.assertEqual(job.get("airspeedSample"), expected)
                jobs[0].pop("crew")
                self.write(path, step(5, "GENERIC", 42))
                self.assertEqual(self.tick(ins, now + 100, jobs)["flight"]["airspeedSample"], expected)
                self.assertNotIn("airspeedSample", self.tick(ins, now + 101, jobs)["flight"])
                self.write(path, pending, step(4, kind, 18), step(5, "GENERIC", 20), mode="w")
                self.assertNotIn("airspeedSample", self.flight())
        for invalid in (step(3, "USER_INPUT", 14, status="ERROR"), step(3, "SYSTEM_MESSAGE", 14.5),
                        step(2, "USER_INPUT", 14)):
            self.write(path, *pair, invalid, mode="w")
            self.assertNotIn("airspeedSample", self.flight())

    def tick(self, ins, now_s, jobs=None, t3=None):
        """One real work.add(begin+end) tick using the same Instruments across reports."""
        sent = [{k: v for k, v in j.items() if k[0] != "_"} for j in jobs]
        with patch.object(r.time, "time", return_value=now_s):
            ins.begin(jobs)
            ins.end(jobs, sent, {}, {}, {}, {}, {})
        return {x["id"]: x for x in sent}

    @staticmethod
    def _safe_close(c):
        try: c.close()
        except Exception: pass

    def _track_t3(self, t3):
        self._t3_handles.append(t3.con)
        return t3

    def t3report(self):
        """Current synthetic T3 report (re-run so refreshed run rows and t3_ids are visible)."""
        r.HOME = str(self.home / ".t3"); r.DB = str(self.dbpath); r.TOWER = "http://127.0.0.1:1"
        r.T3BIN = ""
        t3 = self._track_t3(r.T3())
        jobs = t3.report()["jobs"]
        return jobs, t3

    def wired(self, t3=None):
        """Fresh Instruments wired to the synthetic T3 handle, with no live files mapped from disk."""
        jobs, fresh = self.t3report()
        t3 = t3 or fresh
        ins = r.Instruments(); ins._t3 = t3
        active = {j["id"] for j in jobs if j.get("via") == "t3" and j.get("_provider") in ins.KNOWN
                  and j.get("runs") and r.Work.run(j).get("status") not in r.OVER}
        ins.refresh_paths(active)
        return ins, jobs, t3

    def test_sampling_cadence_persists_across_begin_end_ticks_and_reader_is_reused(self):
        start = self.now - 30000
        self.add_thread("th-m", "muse", MUSE_ID, "run-m", start)
        self.c.commit()
        muse_file(self.home, MUSE_ID, (start + 10000) * 1000, 120, 2000)
        ins, jobs, t3 = self.wired()
        # Count real reader invocations and the ProviderAir instance identity across ticks.
        calls, instances = [], []
        orig = ins._air_sample
        def spy(*a):
            instances.append(id(ins._provider_air()))
            calls.append((a[0], a[2])); return orig(*a)
        ins._air_sample = spy
        t0 = self.now / 1000.0
        # Tick 1: first sample reads the reader once and yields 60 reply.
        out1 = self.tick(ins, t0, *[jobs, t3])
        self.assertEqual((out1["th-m"].get("airspeed"), out1["th-m"].get("speedBasis")), (60, "reply"))
        self.assertEqual(len(calls), 1)
        # Tick 2 (+5 s, same begin+end): inside SAMPLE -> cached reading kept, no new reader call.
        out2 = self.tick(ins, t0 + 5, *[jobs, t3])
        self.assertEqual(out2["th-m"].get("airspeed"), 60)
        self.assertEqual(len(calls), 1)
        self.assertEqual(len(set(instances)), 1, "same ProviderAir reused across ticks")
        # Tick 3 (+10.2 s): cadence elapsed -> one new reader call on the SAME ProviderAir instance.
        out3 = self.tick(ins, t0 + 10.2, *[jobs, t3])
        self.assertEqual(out3["th-m"].get("airspeed"), 60)
        self.assertEqual(len(calls), 2)
        self.assertEqual(len(set(instances)), 1, "ProviderAir reused and incremental")
        # Cache keys carry full identity: job, provider, nativeId, run and run start ms.
        keys = set(ins._air_sampled)
        self.assertEqual(len(keys), 1)
        k = next(iter(keys))
        self.assertEqual((k[0], k[1], k[2], k[4]), ("th-m", "muse", MUSE_ID, start))
        self.assertIn("run-m", k[3])

    def test_muse_file_read_is_incremental_and_miss_cache_avoids_rescan(self):
        from unittest.mock import patch as _patch
        start = self.now - 30000
        self.add_thread("th-m", "muse", MUSE_ID, "run-m", start)
        self.c.commit()
        f = muse_file(self.home, MUSE_ID, (start + 10000) * 1000, 120, 2000)
        ins, jobs, t3 = self.wired()
        t0 = self.now / 1000.0
        out1 = self.tick(ins, t0, *[jobs, t3])
        self.assertEqual(out1["th-m"].get("airspeed"), 60)
        st = ins._prov_air.cache[("muse", MUSE_ID)]
        self.assertEqual(st["offset"], f.stat().st_size, "read up to EOF")
        # Next sample (>10s) with no new bytes must NOT reopen/read the file nor rescan dirs.
        with _patch.object(r.ProviderAir, "_open_regular", side_effect=AssertionError("re-read without new bytes")):
            out2 = self.tick(ins, t0 + 10.2, *[jobs, t3])
        self.assertEqual(out2["th-m"].get("airspeed"), 60)
        self.assertEqual(ins._prov_air.cache[("muse", MUSE_ID)]["offset"], st["offset"])
        # Append one new completed reply (30 tok/s): the SAME ProviderAir reads only the new bytes.
        row = {"payload_type": "runtime.session", "recorded_at": (start + 16000) * 1000,
               "payload": {"kind": "run", "run_id": "run-1", "event": {"kind": "model_completed", "duration_ms": 2000,
                           "usage": {"input_tokens": 999, "output_tokens": 60, "reasoning_tokens": 0}, "text": SECRET}}}
        before = st["offset"]
        with f.open("a") as h: h.write(json.dumps(row, separators=(",", ":")) + "\n")
        out3 = self.tick(ins, t0 + 20.3, *[jobs, t3])
        self.assertEqual(out3["th-m"].get("airspeed"), 30)
        st3 = ins._prov_air.cache[("muse", MUSE_ID)]
        self.assertGreater(st3["offset"], before)
        self.assertEqual(st3["offset"], f.stat().st_size)
        # Miss cache: a missing Muse id does not rescan dirs within 30 s, even across ticks.
        self.c.execute(f"update {r.T}run_attempts set payload_json=? where thread_id='th-m'", (json.dumps({"nativeThreadId": "muse-missing-x"}),))
        self.c.execute(f"update {r.T}provider_threads set payload_json=? where thread_id='th-m'", (json.dumps({"nativeThreadRef": {"nativeId": "muse-missing-x"}}),))
        self.c.commit()
        ins2, jobs2, _ = self.wired(t3)
        self.assertEqual(ins2.t3_ids["th-m"]["nativeId"], "muse-missing-x")
        # The first sample of the missing id locates once (30 s miss cache keyed by record clock); the
        # next ticks within that window do not rescan directories.
        ins2.refresh_paths({"th-m"})
        with _patch.object(r.ProviderAir, "_muse_file", wraps=r.ProviderAir._muse_file) as mf:
            out0 = self.tick(ins2, t0 + 31, jobs2, t3)
            self.assertNotIn("airspeed", out0["th-m"])
            self.assertEqual(mf.call_count, 1)
            for step in (0, 3, 6, 9):
                out = self.tick(ins2, t0 + 31 + step, jobs2, t3)
                self.assertNotIn("airspeed", out["th-m"])
            self.assertEqual(mf.call_count, 1, "no rescan inside the 30 s miss window")
        # Same lazy ProviderAir instance survived ticks (offset/miss state retained).
        self.assertEqual(len(ins._prov_air.cache) >= 1, True)

    def test_changed_run_or_session_refreshes_and_drops_old_sample(self):
        start = self.now - 30000
        self.add_thread("th-m", "muse", MUSE_ID, "run-m", start)
        self.c.commit()
        muse_file(self.home, MUSE_ID, (start + 10000) * 1000, 120, 2000)
        ins, jobs, t3 = self.wired()
        t0 = self.now / 1000.0
        out1 = self.tick(ins, t0, *[jobs, t3])
        self.assertEqual(out1["th-m"].get("airspeed"), 60)
        old_key = next(iter(ins._air_sampled))
        # Same session file, NEW run (run_m2, started later) with no reply yet for it: the old
        # cached reading must be dropped and the new run must stay unknown (never 60).
        self.c.execute(f"update {r.T}runs set status='completed', completed_at=? where run_id='run-m'", (iso(self.now),))
        self.c.execute(f"insert into {r.T}runs values(?,?,?,?,?,?,?,?,?,?,?)",
                       ("run-m2", "th-m", 2, "muse", "pt-th-m", "running", iso(self.now - 1000), None,
                        json.dumps({"activeAttemptId": "att-th-m2", "requestedAt": iso(self.now - 1000),
                                    "startedAt": iso(self.now), "completedAt": None}), "pi", 0))
        self.c.execute(f"insert into {r.T}run_attempts values(?,?,?,?,?,?,?,?,?,?,?)",
                       ("att-th-m2", "th-m", "run-m2", 2, "n", "muse", "pt-th-m", "turn", "running",
                        json.dumps({"nativeThreadId": MUSE_ID}), "pi"))
        self.c.commit()
        ins2, jobs2, _ = self.wired()
        ins2._air_sampled = ins._air_sampled  # carry the prior cache as across reports (same instance)
        ins2._prov_air = ins._prov_air; ins2._prov_home = ins._prov_home
        out2 = self.tick(ins2, t0 + 10.5, jobs2, _)
        self.assertNotIn("airspeed", out2["th-m"])
        self.assertNotIn(old_key, ins2._air_sampled)
        # A reply strictly after the new run start is accepted.
        row = {"payload_type": "runtime.session", "recorded_at": (self.now + 3000) * 1000,
               "payload": {"kind": "run", "run_id": "run-2", "event": {"kind": "model_completed", "duration_ms": 1000,
                           "usage": {"input_tokens": 1, "output_tokens": 40, "reasoning_tokens": 0}, "text": SECRET}}}
        f = self.home / ".local" / "share" / "muse" / "sessions" / "2027" / "01" / "01" / MUSE_ID / "session.jsonl"
        with f.open("a") as h: h.write(json.dumps(row, separators=(",", ":")) + "\n")
        ins2.refresh_paths({j["id"] for j in jobs2})
        out3 = self.tick(ins2, t0 + 21.0, jobs2, t3)
        self.assertEqual(out3["th-m"].get("airspeed"), 40)
        # Changed native session id on the same thread/run drops the old sample too.
        ins3, jobs3, _ = self.wired()
        ins3._air_sampled = dict(ins2._air_sampled)
        self.c.execute(f"update {r.T}run_attempts set payload_json=? where thread_id='th-m' and run_id='run-m2'",
                       (json.dumps({"nativeThreadId": "muse-other-session"}),))
        self.c.commit()
        ins4, jobs4, t3c = self.wired()
        ins4._air_sampled = ins3._air_sampled
        ins4.refresh_paths({j["id"] for j in jobs4})
        out4 = self.tick(ins4, t0 + 31.0, jobs4, t3c)
        self.assertNotIn("airspeed", out4["th-m"])
        # Old native-id key dropped; only the new unknown identity remains (no stale reading).
        self.assertNotIn(MUSE_ID, [k[2] for k in ins4._air_sampled])
        self.assertTrue(all(v[1] is None for v in ins4._air_sampled.values()))

    def test_cached_sample_with_ended_at_or_before_start_is_refused(self):
        start = self.now - 30000
        self.add_thread("th-m", "muse", MUSE_ID, "run-m", start)
        self.c.commit()
        ins, jobs, t3 = self.wired()
        t0 = self.now / 1000.0
        ins.begin(jobs)
        # Seed a cached fresh sample whose ended_ms is exactly start_ms (previous-run boundary): refused
        # without calling the reader, and it does not get replaced by an old file reply.
        key = (("th-m", "muse", MUSE_ID, ("run-m", "muse", MUSE_ID), int(start)))
        ins.live_air = {"th-m": {"pid": "th-m", "provider": "muse", "nativeId": MUSE_ID, "start": start / 1000.0,
                                 "run": ("run-m", "muse", MUSE_ID), "run_n": 1, "started": iso(start), "asked": iso(start)}}
        calls = []
        ins._air_sample = lambda *a: (calls.append(a), None)[1]
        for ended in (start, start - 1):
            ins._air_sampled = {key: (self.now / 1000.0, (60, "reply", ended))}
            self.assertIsNone(ins.airspeed("th-m", t0), ended)
            self.assertIsNone(ins.airspeed("th-m", t0 + 1), ended)
        self.assertEqual(calls, [], "boundary sample refused from cache, no resample inside SAMPLE")
        # A sample ended only 1 ms after start is valid and used from cache.
        ins._air_sampled = {key: (self.now / 1000.0, (60, "reply", start + 1))}
        self.assertEqual(ins.airspeed("th-m", t0), (60, "reply"))
        self.assertEqual(calls, [], "boundary sample refused from cache, no resample inside SAMPLE")
        # A sample ended only 1 ms after start is valid and used from cache.
        ins._air_sampled = {key: (self.now / 1000.0, (60, "reply", start + 1))}
        self.assertEqual(ins.airspeed("th-m", t0), (60, "reply"))
        # Stale (>120 s) and future cached samples are refused too; the reader returning a boundary
        # sample is refused as well (no fabricated fallback to an old reply).
        ins._air_sampled = {key: (t0, (60, "reply", int(self.now) + 1))}
        self.assertIsNone(ins.airspeed("th-m", t0 + 121))
        ins._air_sampled = {key: (self.now / 1000.0, (60, "reply", int(self.now) + 6000))}
        self.assertIsNone(ins.airspeed("th-m", t0))
        ins._air_sample = lambda *a: (0, "reply", start)
        ins._air_sampled = {}
        self.assertIsNone(ins.airspeed("th-m", t0 + 11))

    def test_no_active_reader_provider_clears_provider_state(self):
        start = self.now - 30000
        self.add_thread("th-m", "muse", MUSE_ID, "run-m", start)
        self.c.commit()
        muse_file(self.home, MUSE_ID, (start + 10000) * 1000, 120, 2000)
        ins, jobs, t3 = self.wired()
        out = self.tick(ins, self.now / 1000.0, *[jobs])
        self.assertEqual(out["th-m"].get("airspeed"), 60)
        self.assertIsNotNone(ins._prov_air)
        # Next tick: the thread completes -> no active reader-class job -> state cleared.
        jobs_done = [{**j, "runs": [{**x, "status": "completed", "done": iso(self.now)} for x in j["runs"]]} for j in jobs]
        with patch.object(r.time, "time", return_value=self.now / 1000.0 + 20):
            sent = [{k: v for k, v in j.items() if k[0] != "_"} for j in jobs_done]
            ins.begin(jobs_done); ins.end(jobs_done, sent, {}, {}, {}, {}, {})
        self.assertEqual(ins.live_air, {})
        self.assertEqual(ins._air_sampled, {})
        self.assertIsNone(ins._prov_air)
        # A later report with a different reader-class thread starts clean (no old cache keys).
        self.c.execute(f"update {r.T}runs set status='completed' where thread_id='th-m'"); self.c.commit()
        self.add_thread("th-o", "opencode", "ses_unknown_new", "run-o", self.now - 1000)
        self.c.commit()
        ins2, jobs2, t3b = self.wired()
        out2 = self.tick(ins2, self.now / 1000.0 +40, jobs2, t3b)
        self.assertNotIn("airspeed", out2["th-o"])
        self.assertTrue(all(v[1] is None for v in ins2._air_sampled.values()))
        self.assertNotIn(MUSE_ID, [k[2] for k in ins2._air_sampled])

def tearDownModule():
    import shutil
    shutil.rmtree(TMP.name, ignore_errors=True)
    TMP._finalizer.detach()


if __name__ == "__main__":
    unittest.main(verbosity=2)
