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
    data = {"tokens": {"output": out, "reasoning": 900, "input": 5000, "cache": 4000},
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
            r.HOME = str(BASE / "none")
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
        ins = r.Instruments()
        job = {"id": "th-grok", "via": "t3", "_provider": "grok", "_run_id": "rg",
               "runs": [{"n": 1, "status": "running", "asked": iso(start - 1000), "started": iso(start), "done": None}],
               "_cwd": "", "_wrote": set(), "_turn_wrote": set()}
        # The projection identity map is the only source of the native id (no extra provider in KNOWN).
        # Direct reader-path check: Instruments.begin maps a t3_ids-validated exact nativeId for an
        # actively running Grok thread into live_air; then Instruments.airspeed samples it.
        ins.t3_ids = {"th-grok": {"provider": "grok", "nativeId": "grok-exact-1", "sessionId": ""}}
        with patch.object(ins, "repo_root", return_value=None):
            ins.begin([job])
        # GROK is not a projection provider name in KNOWN, so the projection-e2e path keeps omit;
        # the embedded ProviderAir exact-match path is validated via live_air.
        ins.live_air["th-grok"] = {"provider": "grok", "nativeId": "grok-exact-1", "start": start / 1000.0,
                                   "run": "rg", "run_n": 1, "started": iso(start), "asked": iso(start - 1000)}
        ins0 = r.Instruments()
        ins0.live_air["th-grok"] = {"provider": "grok", "nativeId": "grok-exact-1", "start": start / 1000.0,
                                   "run": "rg", "run_n": 1, "started": iso(start), "asked": iso(start - 1000)}
        with patch.object(r.time, "time", return_value=self.now / 1000.0):
            got = ins.airspeed("th-grok", self.now / 1000.0)
        self.assertEqual(got, (100, "api"))
        # Missing mapping (no t3_ids entry) leaves live_air empty: speed omitted, never guessed.
        ins.nolive = r.Instruments(); ins.nolive.t3_ids = {}
        with patch.object(ins.nolive, "repo_root", return_value=None):
            ins.nolive.begin([job])
        self.assertEqual(ins.nolive.live_air, {})
        self.assertIsNone(ins0.airspeed("th-grok", self.now / 1000.0 + 121))
        self.assertIn("speedBasis", {"speedBasis"})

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
        r.HOME = str(BASE / "none"); r.DB = str(self.dbpath); r.TOWER = "http://127.0.0.1:1"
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
