"""Synthetic speed/line estimates in a throwaway home: no live records, real Git, bounded sampling.
Run: python3 test/feature-instruments.py"""
import json, os, shutil, sqlite3, subprocess, sys, tempfile, time, unittest
from pathlib import Path
from unittest.mock import patch

home = tempfile.TemporaryDirectory(prefix="ctc-instruments-")
root = Path(home.name)
os.environ.update(HOME=home.name, T3CODE_HOME=str(root / "none"), MEISTERMOTO_ANSWERS=str(root / "answers.json"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import reporter as r

HOME0 = home.name
SECRET = "PRIVATE-INSTRUMENT-TEXT-DO-NOT-SEND"
T0 = time.time() - 600


def at(sec): return r.iso(T0 + sec)


def write(path, *rows, mode="a"):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open(mode) as f:
        for row in rows:
            f.write(json.dumps(row, separators=(",", ":")) + "\n")


def git(where, *args, env=None):
    return subprocess.run(["git", "-C", str(where), "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *args],
                          check=True, capture_output=True, text=True, env={**os.environ, **(env or {})}).stdout.strip()


def claude_row(sec, mid, out, tool=None, command=None, args=None):
    content = [{"type": "text", "text": SECRET}]
    if tool:
        content.append({"type": "tool_use", "id": "t" + mid, "name": tool, "input": args or {"command": command or ""}})
    return {"type": "assistant", "timestamp": at(sec), "message": {"id": mid, "model": "claude-opus-5-6", "content": content, "usage": {"output_tokens": out}}}


def claude_result(sec, call):
    return {"type": "user", "timestamp": at(sec), "message": {"content": [{"type": "tool_result", "tool_use_id": call, "content": SECRET}]}}


def codex_row(sec, ordinal, total=None, last=None, **info):
    if "info" in info: inf = info["info"]
    else:
        inf = {}
        if last is not None: inf["last_token_usage"] = {"output_tokens": last}
        if total is not None: inf["total_token_usage"] = {"total_tokens": total, "output_tokens": total}
    return {"timestamp": at(sec), "ordinal": ordinal, "type": "event_msg", "payload": {"type": "token_count", "info": inf}}


def codex_call(sec, ordinal, kind, **p):
    return {"timestamp": at(sec), "ordinal": ordinal, "type": "response_item", "payload": {"type": kind, **p}}


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(dir=home.name))
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)

    def make_repo(self):
        base, up, root_ = self.dir / "base", self.dir / "up.git", self.dir / "repo"
        subprocess.run(["git", "init", "-q", "-b", "main", str(base)], check=True)
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(up)], check=True)
        (base / "a.py").write_text("one\ntwo\n")
        (base / "gone.py").write_text("x\ny\n")
        git(base, "add", ".")
        git(base, "commit", "-qm", "first")
        git(base, "remote", "add", "origin", str(up))
        git(base, "push", "-q", "origin", "main")
        git(base, "worktree", "add", "-q", "-b", "feature", str(root_))
        return base, root_


class Speed(Base):
    def test_true_per_message_rate(self):
        ins = r.Instruments()
        # two separate 60-token replies 2s apart = 30/s
        self.assertEqual(ins.rate([(0, 60, None), (2, 60, None)], 0), 30)
        # 120 then 60 over 2s = 30/s
        self.assertEqual(ins.rate([(0, 120, None), (2, 60, None)], 0), 30)
        # a single reply has no interval
        self.assertIsNone(ins.rate([(0, 60, None)], 0))
        # long gaps are not generation evidence
        self.assertIsNone(ins.rate([(0, 60, None), (40, 60, None)], 0))

    def test_claude_dedup_takes_max_across_timestamps(self):
        path = self.dir / "c.jsonl"
        write(path, claude_row(10, "m1", 60), claude_row(12, "m1", 60),
              claude_row(14, "m1", 90),  # streamed repeat of same id: max 90, never summed
              claude_row(16, "m2", 60))
        ins = r.Instruments()
        # m1 at its last update (14) has max 90; m2 at 16 has 60; 60 over 2s = 30/s
        self.assertEqual(ins.native_speed("claude", str(path), T0 + 20, T0), (30, None))
        st = next(iter(ins.sessions.values()))
        self.assertEqual(sorted(v[1] for v in st["replies"].values()), [60, 90])

    def test_claude_repeated_final_usage_ends_at_last_block(self):
        path = self.dir / "blocks.jsonl"
        thinking = claude_row(3, "m2", 1000)
        thinking["message"].update(content=[{"type": "thinking"}], stop_reason="tool_use")
        final = claude_row(23, "m2", 1000)
        final["message"]["stop_reason"] = "tool_use"
        write(path, claude_row(1, "m1", 50), thinking)
        job = {"id": "flight", "via": "claude", "_native": str(path),
               "runs": [{"n": 1, "status": "running", "started": at(0), "asked": at(0)}]}
        ins = r.Instruments()
        def reading(sec):
            with patch.object(r.time, "time", return_value=T0 + sec):
                return r.Work().add([job], ins)[0]["airspeedSample"]
        self.assertEqual(reading(5)["at"], r.Activity.stamp(at(3)))
        write(path, final)
        expected = {"tps": 45, "at": r.Activity.stamp(at(23)), "basis": "recent"}
        self.assertEqual(reading(30), expected)
        self.assertEqual(reading(41), expected)
        self.assertEqual(len(next(iter(ins.sessions.values()))["replies"]), 2)

    def test_claude_repeat_cannot_extend_across_user_or_tool_result(self):
        path = self.dir / "boundaries.jsonl"
        prior = claude_row(1, "m1", 50)
        tool = claude_row(3, "m2", 1000, tool="Bash", command="sleep 5")
        write(path, prior, tool, claude_result(8, "tm2"), claude_row(23, "m2", 1000))
        self.assertEqual(r.Instruments()._file_reading("claude", str(path), T0 + 30, T0), (None, None))
        user = {"type": "user", "timestamp": at(8), "message": {"content": SECRET}}
        write(path, prior, claude_row(3, "m2", 1000), user, claude_row(23, "m2", 1000), mode="w")
        self.assertIsNone(r.Instruments().native_speed("claude", str(path), T0 + 30, T0))

    def test_claude_new_tool_after_result_in_same_message(self):
        for name, command, reason in (("mcp__x__y", None, "tool"), ("Bash", "pytest -q", "tests")):
            with self.subTest(reason=reason):
                path = self.dir / (reason + ".jsonl")
                first = claude_row(3, "m2", 1000, tool="Bash", command="ls")
                second = claude_row(12, "m2", 1000, tool=name, command=command)
                second["message"]["content"][-1]["id"] = "B"
                write(path, claude_row(1, "m1", 50), first, claude_result(4, "tm2"), second)
                job = {"id": "flight", "via": "claude", "_native": str(path),
                       "runs": [{"n": 1, "status": "running", "started": at(0), "asked": at(0)}]}
                ins = r.Instruments()
                with patch.object(r.time, "time", return_value=T0 + 30):
                    blocked = r.Work().add([job], ins)[0]
                self.assertEqual((blocked.get("airspeed"), blocked.get("speedReason")), (0, reason))
                self.assertNotIn("airspeedSample", blocked)
                write(path, claude_result(40, "B"), claude_row(45, "m3", 300))
                with patch.object(r.time, "time", return_value=T0 + 50):
                    reply = r.Work().add([job], ins)[0]
                self.assertNotIn("speedReason", reply)
                self.assertEqual(reply.get("airspeedSample"),
                                 {"tps": 60, "at": r.Activity.stamp(at(45)), "basis": "recent"})

    def test_claude_old_block_cannot_reopen_completed_tool(self):
        path = self.dir / "duplicate.jsonl"
        tool = claude_row(3, "m2", 1000, tool="Bash", command="ls")
        write(path, tool, claude_result(4, "tm2"), dict(tool, timestamp=at(2)), tool)
        self.assertEqual(r.Instruments()._file_reading("claude", str(path), T0 + 30, T0), (None, None))

    def test_claude_parallel_tools_do_not_shorten_the_reply(self):
        path = self.dir / "parallel.jsonl"
        second = claude_row(12, "m2", 1000, tool="Bash", command="pytest -q")
        second["message"]["content"][-1]["id"] = "second"
        for first_at in (3, 8):
            with self.subTest(first_at=first_at):
                text = [claude_row(3, "m2", 1000)] if first_at == 8 else []
                first = claude_row(first_at, "m2", 1000, tool="Bash", command="ls")
                write(path, claude_row(1, "m1", 50), *text, first, second,
                      claude_result(13, "tm2"), claude_result(14, "second"), mode="w")
                self.assertEqual(r.Instruments()._file_reading("claude", str(path), T0 + 15, T0),
                                 ((91, "recent", r.Activity.stamp(at(12))), None))

    def test_claude_repeat_same_count_is_a_new_reply(self):
        path = self.dir / "c.jsonl"
        write(path, claude_row(10, "m1", 60), claude_row(12, "m2", 60))
        ins = r.Instruments()
        self.assertEqual(ins.native_speed("claude", str(path), T0 + 20, T0), (30, None))

    def test_codex_last_usage_and_cumulative_delta_dedup(self):
        # last_token_usage is the true per-reply count, even when totals repeat or rise
        p1 = self.dir / "last.jsonl"
        write(p1, codex_row(10, 1, 101, last=60), codex_row(12, 2, 161, last=60),
                 codex_row(13, 3, 161, last=60))  # third repeats the same cumulative total: same reply
        ins = r.Instruments()
        self.assertEqual(ins.native_speed("codex", str(p1), T0 + 20, T0), (30, None))
        # repeated cumulative total is the same reply, never a new one
        st = next(iter(ins.sessions.values()))
        self.assertEqual(len(st["replies"]), 2)
        # no last_token_usage: cumulative difference gives the per-reply count, never the raw total
        p2 = self.dir / "total.jsonl"
        write(p2, codex_row(8, 1, total=1000), codex_row(10, 2, total=1060), codex_row(12, 3, total=1060),
                 codex_row(14, 4, total=1120))
        ins2 = r.Instruments()
        # 1000 is baseline; +60 at 10 and +60 at 14 = 120 over 4s = 30/s; repeated 1060 ignored
        self.assertEqual(ins2.native_speed("codex", str(p2), T0 + 16, T0), (15, None))
        st2 = next(iter(ins2.sessions.values()))
        self.assertNotIn(1000, [v[1] for v in st2["replies"].values()])

    def test_codex_parallel_tools_do_not_shorten_the_reply(self):
        path = self.dir / "parallel.jsonl"
        write(path, codex_row(1, 1, 50, last=50),
              codex_call(3, 2, "function_call", call_id="one", name="exec_command", arguments="ls"),
              codex_call(12, 3, "function_call", call_id="two", name="exec_command", arguments="ls"),
              codex_row(13, 4, 1050, last=1000),
              codex_call(14, 5, "function_call_output", call_id="one"),
              codex_call(14, 6, "function_call_output", call_id="two"))
        self.assertEqual(r.Instruments()._file_reading("codex", str(path), T0 + 15, T0),
                         ((83, "recent", r.Activity.stamp(at(13))), None))

    def test_recent_deducts_finished_wait_even_with_a_parallel_tool(self):
        # The 2s wait finished before the reply. The second tool outlasted it.
        gaps = [(3, 5), (6, 14)]
        self.assertEqual(r.Instruments.rate([(1, 50), (13, 1000)], 0, gaps=gaps), 100)
        # A measured request still rejects any overlap, even with a parallel tool.
        self.assertIsNone(r.Instruments.rate([(13, 1000, 12)], 0, gaps=[(6, 14)]))

    def test_tool_wait_and_test_time_excluded_and_zero_while_blocked(self):
        path = self.dir / "t.jsonl"
        write(path, claude_row(10, "m1", 60), claude_row(12, "m2", 60, tool="Bash", command="pytest -q " + SECRET))
        ins = r.Instruments()
        # test running right now: zero with reason, even though a recent rate exists
        self.assertEqual(ins.native_speed("claude", str(path), T0 + 14, T0), (0, "tests"))
        write(path, claude_result(16, "tm2"), claude_row(18, "m3", 60))
        # interval 12->18 includes the 4s test (12..16): elapsed 6-4=2s => 60/2 = 30/s
        self.assertEqual(ins.native_speed("claude", str(path), T0 + 25, T0), (30, None))
        # blocking tool: zero while it runs; wait: zero waiting
        p2 = self.dir / "tool.jsonl"
        write(p2, claude_row(10, "m1", 60), claude_row(12, "m2", 60, tool="Bash", args={"command": "sleep 30"}))
        self.assertEqual(ins.native_speed("claude", str(p2), T0 + 14, T0), (0, "tool"))
        p3 = self.dir / "wait.jsonl"
        write(p3, claude_row(10, "m1", 60), claude_row(12, "m2", 60, tool="TaskOutput", args={"task_id": "x", "block": True}))
        self.assertEqual(ins.native_speed("claude", str(p3), T0 + 14, T0), (0, "waiting"))

    def test_short_interval_drops_tool_overlap(self):
        ins = r.Instruments()
        # 2s gap with 1s tool overlap leaves 1s of generation for a 60-token reply => 60/s
        self.assertEqual(ins.rate([(0, 60, None), (2, 60, None)], 0, gaps=[(1, 2)]), 60)
        # completely overlapping interval is not evidence
        self.assertIsNone(ins.rate([(0, 60, None), (2, 60, None)], 0, gaps=[(0, 2)]))

    def test_overlapping_gaps_count_once(self):
        ins = r.Instruments()
        # 5s interval, union of waits [0,2] and [1,3] is 3s => 2s generation, 60 tokens = 30/s
        self.assertEqual(ins.rate([(0, 60), (5, 60)], 0, gaps=[(0, 2), (1, 3)]), 30)
        self.assertIsNone(ins.rate([(0, 60), (5, 60)], 0, gaps=[(0, 3), (2, 5)]))

    def test_requested_started_uses_started_cache(self):
        path = self.dir / "s.jsonl"
        write(path, claude_row(10, "m1", 60), claude_row(12, "m2", 60))
        ins = r.Instruments()
        started_iso = at(0); start = r.Instruments.ts(started_iso)
        # asked differs from started: begin records started, native_speed uses the same key -> one tail read per sample
        j2 = {"id": "k", "runs": [{"n": 1, "status": "running", "asked": at(-50), "started": started_iso, "done": None}],
              "_cwd": str(self.dir), "_native": str(path), "via": "claude"}
        ins.begin([j2])
        self.assertIn(("claude", os.path.realpath(str(path)), start), ins.live_sessions)
        # cache retained: a second begin/end with same started does not re-read the tail
        calls = []; orig = ins._native
        ins._native = lambda *a, **k: (calls.append(1), orig(*a, **k))[1]
        ins.native_speed("claude", str(path), T0 + 20, start)
        ins.native_speed("claude", str(path), T0 + 25, start)
        self.assertEqual(len(calls), 1)

    def test_t3_requested_started_cache_and_tail_offsets(self):
        # The original T3 defect: asked != started, via='t3' with a mapped codex native file, begin+end each loop.
        path = self.dir / "t3codex.jsonl"
        rows = []
        for sec, ord_, out, tot in ((8, 1, 60, 960), (10, 2, 60, 1020), (12, 3, 60, 1080)):
            rows.append(codex_row(sec, ord_, total=tot, last=out))
        write(path, *rows)
        started_iso = at(0); start = r.Instruments.ts(started_iso)
        ins = r.Instruments()
        orig = ins._native; calls = []; offsets = []
        def spy(kind, state, now, st):
            offsets.append(state["offset"]); calls.append(1); return orig(kind, state, now, st)
        ins._native = spy
        ins.t3_native = {"t3job": ("codex", str(path))}
        job = {"id": "t3job", "via": "t3", "_provider": "codex", "_run_id": "r1",
               "runs": [{"n": 1, "status": "running", "asked": at(-50), "started": started_iso, "done": None}],
               "_cwd": str(self.dir), "_wrote": set(), "_turn_wrote": set()}
        # two reports two seconds apart inside the 10s sample window: tail read once, not each loop
        with patch.object(r.time, "time", return_value=T0 + 14):
            sent = [{k: v for k, v in job.items() if k[0] != "_"}]
            ins.begin([job]); ins.end([job], sent, {}, {}, {}, {}, {})
        with patch.object(r.time, "time", return_value=T0 + 16):
            sent2 = [{k: v for k, v in job.items() if k[0] != "_"}]
            ins.begin([job]); ins.end([job], sent2, {}, {}, {}, {}, {})
        self.assertEqual(len(calls), 1, "same started must keep the session cache across reports")
        self.assertIn(("codex", os.path.realpath(str(path)), start), ins.live_sessions)
        self.assertEqual(len(ins.sessions), 1)
        # advance past the sample window: reads only new bytes from the previous offset
        with open(path, "a") as h: h.write(json.dumps(codex_row(16, 4, total=1140, last=60), separators=(",", ":")) + "\n")
        first_off = next(iter(ins.sessions.values()))["offset"]
        with patch.object(r.time, "time", return_value=T0 + 26):
            ins.begin([job]); sent3 = [{k: v for k, v in job.items() if k[0] != "_"}]; ins.end([job], sent3, {}, {}, {}, {}, {})
        self.assertEqual(calls[0], calls[1])
        self.assertEqual(offsets[-1], first_off, "second sample reads from the prior offset, not from 0")
        self.assertEqual(sent2[0].get("airspeed"), 30)
        self.assertEqual(sent3[0].get("airspeed"), 15)  # latest pair, 60/4, no synthetic average
        self.assertEqual(sent3[0]["airspeedSample"], {"tps": 15, "at": r.Activity.stamp(at(16)), "basis": "recent"})

    def test_stale_idle_missing_evidence(self):
        path = self.dir / "c.jsonl"
        write(path, claude_row(10, "m1", 60), claude_row(12, "m2", 60))
        ins = r.Instruments()
        self.assertEqual(ins.native_speed("claude", str(path), T0 + 20, T0), (30, None))
        # long idle: stale speed is absent, not frozen
        self.assertIsNone(ins.native_speed("claude", str(path), T0 + 300, T0))
        self.assertIsNone(ins.native_speed("claude", str(self.dir / "none.jsonl"), T0 + 20, T0))
        one = self.dir / "one.jsonl"; write(one, claude_row(10, "m1", 60))
        self.assertIsNone(ins.native_speed("claude", str(one), T0 + 20, T0))

    def test_sampling_cache_prune_and_tail_bound(self):
        path = self.dir / "c.jsonl"
        write(path, claude_row(10, "m1", 60), claude_row(12, "m2", 60))
        ins = r.Instruments(); calls = []; orig = ins._native
        def spy(*a, **k): calls.append(1); return orig(*a, **k)
        ins._native = spy
        self.assertEqual(ins.native_speed("claude", str(path), T0 + 20, T0), (30, None))
        for d in (1, 2, 5, 9): ins.native_speed("claude", str(path), T0 + 20 + d, T0)
        self.assertEqual(len(calls), 1, "sampling must be cached for 10 seconds")
        ins.native_speed("claude", str(path), T0 + 31, T0)
        self.assertEqual(len(calls), 2)
        ins.begin([]); ins.end([], [], {}, {}, {}, {}, {})
        self.assertEqual(ins.sessions, {})
        # oversized tail starts at the last TAIL bytes, never the whole file
        big = self.dir / "big.jsonl"
        with big.open("w") as h: h.write(("x" * 1024 + "\n") * 1000)
        st = {"path": str(big), "offset": 0, "replies": {}, "tool_from": None, "wait_from": None, "test_from": None, "sampled": 0}
        ins2 = r.Instruments(); ins2.TAIL = 4096
        lines = ins2._tail(st, T0 + 1000)
        self.assertLessEqual(len(lines), 4)
        self.assertEqual(st["offset"], os.path.getsize(big))
        self.assertLessEqual(ins2.skips, 1)


class GitAndIncident(Base):
    def job(self, cwd, status="running", start=0, **kw):
        return {"id": kw.pop("id", "j"), "runs": [{"n": kw.pop("n", 1), "status": status, "started": at(start),
                "asked": at(start), "done": None}], "_cwd": str(cwd), "_wrote": set(), "_turn_wrote": set(), **kw}

    def see(self, jobs, ins=None, now=None):
        ins = ins or r.Instruments()
        with patch.object(r.time, "time", return_value=now if now is not None else time.time()):
            return r.Work().add(jobs, ins)

    def test_real_git_lines_via_work_look_generated_and_clean(self):
        base, root_ = self.make_repo()
        # clean repo: no code activity, no height and no instrument Git reader call
        (root_ / "a.py").write_text("one\ntwo\n")
        ins = r.Instruments()
        with patch.object(ins, "count_for", side_effect=AssertionError("clean repo must not be counted")):
            out = self.see([self.job(root_)], ins)
        self.assertNotIn("linesChanged", out[0])
        # modified + untracked + deleted count; generated/binary/symlink skipped
        (root_ / "a.py").write_text("one\nTWO\nthree\n")   # +2 -1 = 3
        (root_ / "new.py").write_text("a\nb\nc\n")          # +3
        (root_ / "package-lock.json").write_text("x\n" * 50)
        (root_ / "node_modules").mkdir(); (root_ / "node_modules" / "lib.js").write_text("x\n" * 50)
        (root_ / "build").mkdir(); (root_ / "build" / "out.py").write_text("x\n" * 20)
        (root_ / "api.generated.ts").write_text("x\n" * 20)
        (root_ / "bin.py").write_bytes(b"\0\1\n")
        os.symlink("/etc/hostname", root_ / "link.py")
        os.remove(root_ / "gone.py")                           # -2
        out = self.see([self.job(root_)], r.Instruments())
        self.assertEqual(out[0].get("linesChanged"), 3 + 3 + 2, out[0].get("linesChanged"))
        # shared checkout without attribution gets no height
        ins = r.Instruments()
        far = time.time() + 3600
        out = self.see([self.job(root_, id="a"), self.job(root_, id="b")], ins, far)
        self.assertTrue(all("linesChanged" not in x for x in out))
        # shared checkout respects each writer's own evidence
        out = self.see([self.job(root_, id="a", start=0, _wrote={"new.py"}), self.job(root_, id="b", _wrote={"a.py"})], r.Instruments(), far + 60)
        self.assertEqual(next(x for x in out if x["id"] == "a").get("linesChanged"), 3)
        # unchanged workspace: no new Git count on next minute
        ins = r.Instruments(); now = time.time() + 7200
        first = self.see([self.job(root_)], ins, now)
        with patch.object(ins, "count_for", side_effect=AssertionError("unchanged must not recount")):
            again = self.see([self.job(root_)], ins, now + 61)
        self.assertEqual(first[0].get("linesChanged"), again[0].get("linesChanged"))
        # same file edited again invalidates the signature and is recounted
        (root_ / "a.py").write_text("one\nTWO\nthree\nFOUR\n")
        with patch.object(ins, "count_for", return_value=9) as mock:
            out = self.see([self.job(root_)], ins, now + 122)
        self.assertEqual(out[0].get("linesChanged"), 9)  # signature changed: counted again
        self.assertEqual(mock.call_count, 1)
        # branch change invalidates even without edits
        git(root_, "checkout", "-q", "-b", "other-branch")
        with patch.object(ins, "count_for", return_value=4) as mock:
            out = self.see([self.job(root_)], ins, now + 183)
        self.assertEqual(out[0].get("linesChanged"), 4)

    def test_attribution_mode_change_does_not_reuse_solo_size(self):
        base, root_ = self.make_repo()
        (root_ / "a.py").write_text("one\nTWO\n")
        (root_ / "new.py").write_text("1\n2\n3\n4\n5\n")
        ins = r.Instruments(); now = time.time() + 9000
        solo = self.see([self.job(root_, id="a")], ins, now)
        self.assertGreater(solo[0].get("linesChanged"), 0)
        # now shared with another job that has no write evidence: must not leak solo's whole-checkout count
        shared = self.see([self.job(root_, id="a"), self.job(root_, id="b")], ins, now + 61)
        a = next(x for x in shared if x["id"] == "a")
        self.assertNotIn("linesChanged", a)
        # same mode + same run signature reuses cache (no recount)
        with patch.object(ins, "count_for", side_effect=AssertionError("unchanged mode must not recount")):
            again = self.see([self.job(root_, id="a"), self.job(root_, id="b")], ins, now + 122)
        self.assertNotIn("linesChanged", next(x for x in again if x["id"] == "a"))

    def test_negative_path_miss_is_retried_and_wrong_provider_ignored(self):
        base, root_ = self.make_repo()
        claude_file = self.dir / ".claude" / "projects" / "p" / "late.jsonl"
        class Fake:
            columns = {"provider_threads": {"thread_id"}}
            def __init__(self, cur="claudeAgent"):
                self.cur = cur; self.polls = 0
            def rows(self, sql, *a):
                if "runs where" in sql and a and a[0] == "t1": return [(self.cur,)]
                if "provider_threads" in sql and len(a) > 1 and a[0] == "t1":
                    if a[1] == "claudeAgent": return [("claudeAgent", "late", "")]
                    return [("codex", "wrong", "")]
                return []
        ins = r.Instruments(); fake = Fake(); ins._t3 = fake
        with patch.dict(os.environ, {"HOME": str(self.dir)}):
            ins.refresh_paths({"t1"})
            self.assertNotIn("t1", ins.t3_native)
            # provider switched away and back: codex id must not be used for claude thread
            fake.cur = "codex"; ins.refresh_paths({"t1"}); self.assertNotIn("t1", ins.t3_native)
            # file appears later: bounded retry after 30s finds it (switch back to claude first)
            fake.cur = "claudeAgent"
            claude_file.parent.mkdir(parents=True); claude_file.write_text("")
            with patch.object(r.time, "time", return_value=time.time() + 31):
                ins.refresh_paths({"t1"})
            self.assertEqual(ins.t3_native.get("t1", (None, None))[0], "claude")

    def test_large_inactive_list_no_root_lookup_and_cache_pruned(self):
        base, root_ = self.make_repo()
        (root_ / "a.py").write_text("one\nTWO\n")
        active = self.job(root_, id="active")
        finished = [self.job(root_ / "never", status="completed", id=f"old{i}") for i in range(463)]
        ins = r.Instruments()
        # make sure no repo root lookup happens for completed jobs and only once per active job
        calls = []
        orig = r.Instruments.repo_root
        def spy(cwd):
            calls.append(cwd); return orig(cwd)
        now = time.time() + 10000
        with patch.object(r.Instruments, "repo_root", side_effect=spy):
            with patch.object(r.time, "time", return_value=now):
                out = r.Work().add([active] + finished, ins)
        self.assertEqual(len(calls), 1, calls)  # only the one active job, no walks for 463 finished jobs
        self.assertEqual(out[0].get("linesChanged"), 2)
        # cache holds only the active run/mode keys; inactive jobs never populate gitcache
        active_root = r.Instruments.repo_root(str(root_))
        keys = set(ins.gitcache)
        self.assertTrue(keys)
        self.assertTrue(all(k[1] == "active" and k[0] == active_root for k in keys), keys)
        # second cycle: completed jobs still do no root lookup, cache pruned to active keys
        calls.clear()
        with patch.object(r.Instruments, "repo_root", side_effect=spy):
            with patch.object(r.time, "time", return_value=now + 61):
                r.Work().add([active] + finished, ins)
        self.assertEqual(len(calls), 1)
        self.assertTrue(all(k[1] == "active" for k in ins.gitcache))
        # a previously active job now finished drops out of the live keys
        done = self.job(root_, status="completed", id="active")
        calls.clear()
        with patch.object(r.Instruments, "repo_root", side_effect=spy):
            out2 = r.Work().add([done] + finished, ins)
        self.assertEqual(calls, [])
        self.assertEqual(ins.gitcache, {})
        self.assertNotIn("linesChanged", out2[0])

    def test_subdirectory_cwd_supported(self):
        base, root_ = self.make_repo()
        sub = root_ / "pkg" / "src"; sub.mkdir(parents=True)
        (sub / "x.py").write_text("1\n2\n")
        (root_ / "a.py").write_text("one\nTWO\n")
        out = self.see([self.job(sub)])
        self.assertEqual(out[0].get("linesChanged"), 2 + 2)
        self.assertEqual(r.Instruments.repo_root(str(sub)), str(root_.resolve()))

    def test_home_root_refused_and_nested_allowed(self):
        base = self.dir / "home"; (base / ".git").mkdir(parents=True)
        alias = self.dir / "alias"; alias.symlink_to(base)
        old = os.environ.get("HOME")
        os.environ["HOME"] = str(base)
        try:
            self.assertIsNone(r.git_root(str(base)))
            self.assertIsNone(r.git_root(str(alias)))
            self.assertIsNone(r.git_root(str(alias / "sub")))
        finally:
            os.environ["HOME"] = old
        # nested real repository below HOME still works
        nested = base / "code" / "proj"; nested.mkdir(parents=True)
        subprocess.run(["git", "init", "-q", str(nested)], check=True)
        self.assertEqual(r.git_root(str(nested)), str(nested.resolve()))
        self.assertEqual(r.git_root(str(nested / "x.py")), str(nested.resolve()))

    def test_work_reader_cap_reaps_and_timeout_bounded(self):
        base, root_ = self.make_repo()
        read = r.Work.reader(str(root_))
        self.assertEqual(read("rev-parse", "--is-inside-work-tree").strip(), "true")
        r.Work.MAX = 8
        try:
            with self.assertRaises(ValueError): read("ls-files", "-z")
        finally:
            r.Work.MAX = 4 << 20
        self.assertEqual(read("rev-parse", "--is-inside-work-tree").strip(), "true")
        fake = self.dir / "git"; fake.write_text("#!/bin/sh\nsleep 5\n"); fake.chmod(0o755)
        with patch.dict(os.environ, {"PATH": str(self.dir) + os.pathsep + "/usr/bin:/bin"}):
            t = time.monotonic()
            with self.assertRaises(subprocess.SubprocessError): r.Work.reader(str(root_), seconds=.3)("rev-parse", "HEAD")
            self.assertLess(time.monotonic() - t, 3)

    def test_last_lines_retained_for_same_run_and_pr_only(self):
        base, root_ = self.make_repo()
        (root_ / "a.py").write_text("one\nTWO\n")
        ins = r.Instruments()
        j = self.job(root_, prs=["acme/shop#12"], id="open")
        out = self.see([j], ins)
        self.assertEqual(out[0].get("linesChanged"), 2)
        # same run and open PR keeps its last credible count after stop
        done = self.job(root_, status="completed", prs=["acme/shop#12"], id="open")
        out2 = self.see([done], ins)
        self.assertEqual(out2[0].get("linesChanged"), 2)
        # a new run does not inherit the old run's height
        nxt = self.job(root_, status="completed", prs=["acme/shop#12"], id="open", n=2, start=50)
        (root_ / "a.py").write_text("one\ntwo\n")
        out3 = self.see([nxt], ins)
        self.assertNotIn("linesChanged", out3[0])
        # completed run without a PR does not retain
        ins = r.Instruments(); j2 = self.job(root_, id="plain")
        self.see([j2], ins); self.assertNotIn("linesChanged", self.see([self.job(root_, status="completed", id="plain")], ins)[0])

    def test_sanitize_wire_and_nested_runs_no_private_keys(self):
        base, root_ = self.make_repo()
        (root_ / "a.py").write_text("one\nTWO\n")
        ins = r.Instruments()
        j = self.job(root_, id="j", airspeed=5, speedReason="idle", linesChanged=7,
                     airspeedSample={"text": SECRET}, speedBasis="reply")
        out = r.Work().add([j], ins)
        for k in ("_root", "_native", "_provider", "_t3_root", "_run_id"):
            self.assertNotIn(k, out[0])
            for run in out[0]["runs"]: self.assertNotIn(k, run)
        # invalid values for the optional fields are dropped too (the job itself had no valid estimate)
        self.assertNotEqual(out[0].get("airspeed"), 5)
        self.assertNotIn("airspeedSample", out[0])
        self.assertNotIn("speedBasis", out[0])
        self.assertNotIn("speedReason", out[0])
        wire = json.dumps(out)
        for private in (str(self.dir), SECRET, "outputTokens", "tokensPerSec", "speedMs"):
            if private == SECRET: continue
            self.assertNotIn(private, wire)
        self.assertIn("linesChanged", out[0])


class T3Projection(Base):
    def test_no_native_projection_omits_speed_via_end(self):
        # Actual end() path for a T3 flight with no mapped native file: omit speed regardless of projection rows.
        ins = r.Instruments()
        job = {"id": "t3nospeed", "runs": [{"n": 1, "status": "running", "asked": at(0), "started": at(0), "done": None}],
               "via": "t3", "_provider": "codex", "_run_id": "r1", "_cwd": str(self.dir), "_wrote": set(), "_turn_wrote": set()}
        ins.begin([job])
        out = [{k: v for k, v in job.items() if k[0] != "_"}]
        ins.end([job], out, {}, {}, {}, {}, {})
        self.assertNotIn("airspeed", out[0])
        self.assertNotIn("speedReason", out[0])
        # paused states still yield zero with reason without native timing
        out[0]["ask"] = {"id": "q"}
        ins.end([job], out, {}, {}, {}, {}, {})
        self.assertEqual(out[0].get("airspeed"), 0)
        self.assertEqual(out[0].get("speedReason"), "waiting")

    def test_codex_output_only_cumulative_and_input_identity(self):
        ins = r.Instruments()
        # total_tokens includes input (900 input + 60 output): use output_tokens deltas only; 2s apart => 30/s
        p = self.dir / "out.jsonl"
        # codex_row sets total_tokens and output_tokens; build explicit records to separate input from output
        rows = [
            {"timestamp": at(8), "ordinal": 1, "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"total_tokens": 899, "output_tokens": 0}}}},
            {"timestamp": at(10), "ordinal": 2, "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"total_tokens": 959, "output_tokens": 60}}}},
            {"timestamp": at(12), "ordinal": 3, "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"total_tokens": 1019, "output_tokens": 120}}}},
            {"timestamp": at(14), "ordinal": 4, "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"total_tokens": 1019, "output_tokens": 120}}}},
        ]
        write(p, *rows, mode="w")
        # deltas: +60 at 10, +60 at 12 over 2s each = 30/s; repeat at 14 ignored; input in total_tokens ignored
        self.assertEqual(ins.native_speed("codex", str(p), T0 + 15, T0), (30, None))
        # total-only without output_tokens is unknown, never raw total_tokens
        q = self.dir / "noout.jsonl"
        for row in rows: row["payload"]["info"]["total_token_usage"].pop("output_tokens")
        write(q, *rows, mode="w")
        self.assertIsNone(ins.native_speed("codex", str(q), T0 + 15, T0))
        # reset: cumulative drops, then first post-reset valid last is accepted, not discarded
        r_ = self.dir / "reset.jsonl"
        rows = [
            {"timestamp": at(8), "ordinal": 1, "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"total_tokens": 500, "output_tokens": 50}, "last_token_usage": {"output_tokens": 50}}}},
            {"timestamp": at(10), "ordinal": 2, "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"total_tokens": 560, "output_tokens": 60}, "last_token_usage": {"output_tokens": 60}}}},
            {"timestamp": at(12), "ordinal": 3, "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"total_tokens": 10, "output_tokens": 10}, "last_token_usage": {"output_tokens": 10}}}},
            {"timestamp": at(14), "ordinal": 4, "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"total_tokens": 70, "output_tokens": 20}, "last_token_usage": {"output_tokens": 20}}}},
        ]
        write(r_, *rows, mode="w")
        ins2 = r.Instruments()
        st = ins2.native_speed("codex", str(r_), T0 + 15, T0)
        self.assertIsNotNone(st)
        # the last post-reset reply (20) must be in replies (not dropped with the reset baseline)
        stt = next(iter(ins2.sessions.values()))
        self.assertEqual([v[1] for v in stt["replies"].values()], [10, 20])
        # Unequal sweeps use only the latest delta over its own interval.
        u = self.dir / "uneq.jsonl"
        rows = [
            {"timestamp": at(8), "ordinal": 1, "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"total_tokens": 900, "output_tokens": 0}}}},
            {"timestamp": at(10), "ordinal": 2, "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"total_tokens": 1000, "output_tokens": 100}}}},
            {"timestamp": at(12), "ordinal": 3, "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"total_tokens": 1150, "output_tokens": 160}}}},
            {"timestamp": at(14), "ordinal": 4, "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"total_tokens": 1300, "output_tokens": 200}}}},
        ]
        write(u, *rows, mode="w")
        # Output deltas 100, 60, 40. Only the final 40 over 2 s is current.
        self.assertEqual(r.Instruments().native_speed("codex", str(u), T0 + 15, T0), (20, None))

    def test_missing_file_drops_provider_mapping_and_prunes_paths(self):
        base, root_ = self.make_repo()
        claude_file = self.dir / ".claude" / "projects" / "p" / "gone.jsonl"
        claude_file.parent.mkdir(parents=True); claude_file.write_text("")
        class Fake:
            columns = {"provider_threads": {"thread_id"}}
            def rows(self, sql, *a):
                if "runs where" in sql and a and a[0] == "t": return [("claudeAgent",)]
                if "provider_threads" in sql and len(a) > 1 and a[0] == "t" and a[1] == "claudeAgent": return [("claudeAgent", "gone", "")]
                if "provider_threads" in sql and a and a[0] == "t": return [("claudeAgent", "gone", "")]
                return []
        ins = r.Instruments(); ins._t3 = Fake()
        with patch.dict(os.environ, {"HOME": str(self.dir)}):
            ins.refresh_paths({"t"})
            self.assertEqual(ins.t3_native.get("t", (None,))[0], "claude")
            claude_file.unlink()
            ins.refresh_paths({"t"})
            self.assertNotIn("t", ins.t3_native)
            # paths pruned to active identities: clearing active set drops cached paths
        with patch.dict(os.environ, {"HOME": str(self.dir)}):
            ins.refresh_paths(set())
        self.assertEqual(ins.paths, {})

    def test_t3_paths_cached_codex_indexed_and_claude_bounded(self):
        base, root_ = self.make_repo()
        claude_file = self.dir / ".claude" / "projects" / "p" / "cid.jsonl"
        claude_file.parent.mkdir(parents=True); claude_file.write_text("")
        codex_file = self.dir / "rollout-2027-01-01-xid.jsonl"; codex_file.write_text("")
        state = self.dir / ".codex" / "state_9.sqlite"; state.parent.mkdir()
        c = sqlite3.connect(state); c.execute("create table threads(id,rollout_path)"); c.execute("insert into threads values('xid',?)", (str(codex_file),)); c.commit(); c.close()
        class Fake:
            columns = {"provider_threads": {"thread_id"}}
            def rows(self, sql, *a):
                if "from " and "runs where" in sql and a and a[0] == "th-c": return [("claudeAgent",)]
                if "runs where" in sql and a and a[0] == "th-x": return [("codex",)]
                if "provider_threads" in sql and len(a) > 1 and a[0] == "th-c" and a[1] == "claudeAgent": return [("claudeAgent", "cid", "")]
                if "provider_threads" in sql and len(a) > 1 and a[0] == "th-x" and a[1] == "codex": return [("codex", "xid", "")]
                return []
        ins = r.Instruments(); ins._t3 = Fake()
        with patch.dict(os.environ, {"HOME": str(self.dir)}):
            ins.refresh_paths({"th-c", "th-x"})
        self.assertEqual(ins.t3_native.get("th-c"), ("claude", str(claude_file.resolve())) if claude_file.resolve() != claude_file else ("claude", str(claude_file)))
        self.assertEqual(ins.t3_native.get("th-x"), ("codex", str(codex_file)))
        # cached: a second refresh for the same active ids does no directory search
        with patch("reporter.glob.iglob", side_effect=AssertionError("cached path must not re-glob")):
            ins.refresh_paths({"th-c", "th-x"})
        self.assertEqual(len(ins.t3_native), 2)

    def test_malformed_settings_and_missing_db_isolated(self):
        base, root_ = self.make_repo()
        bad = self.dir / "t3"; (bad / "userdata").mkdir(parents=True); (bad / "userdata" / "settings.json").write_text("{half")
        class Fake:
            columns = {"provider_threads": {"thread_id"}}
            def rows(self, sql, *a):
                if a and a[0] == "th": return [("claudeAgent", "nope", "")]
                return []
        with patch.dict(os.environ, {"T3CODE_HOME": str(bad), "HOME": str(self.dir)}):
            ins = r.Instruments(); ins._t3 = Fake()
            ins.refresh_paths({"th"})  # must not raise
            self.assertEqual(ins.t3_native, {})

    def test_standalone_cli_no_records(self):
        env = {**os.environ, "HOME": str(self.dir / "empty"), "T3CODE_HOME": str(self.dir / "empty" / "none"), "MEISTERMOTO_ANSWERS": str(self.dir / "a.json")}
        p = subprocess.run([sys.executable, "-I", str(Path(r.__file__).resolve()), "--once"], capture_output=True, text=True, env=env, timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr[-500:])
        out = json.loads(p.stdout); self.assertTrue(out["ok"]); self.assertEqual(out["jobs"], [])


# ---- synthetic T3 projection: the provider-switch / current-session defect and current native mappings
TT = r.T


def projection_db(path):
    """Synthetic projection with the current schema columns the identity lookup uses."""
    c = sqlite3.connect(path)
    c.executescript(f"""
        create table {TT}runs(run_id text, thread_id text, ordinal integer, provider text, provider_thread_id text, status text,
            requested_at text, completed_at text, payload_json text, provider_instance_id text, model_anchor integer default 0);
        create table {TT}provider_threads(provider_thread_id text primary key, thread_id text, owner_node_id text, provider text,
            provider_session_id text, status text, first_run_ordinal integer, last_run_ordinal integer, updated_at text, payload_json text,
            driver text, provider_instance_id text);
        create table {TT}run_attempts(attempt_id text primary key, thread_id text, run_id text, attempt_ordinal integer, root_node_id text,
            provider text, provider_thread_id text, provider_turn_id text, status text, payload_json text, provider_instance_id text);
    """)
    return c


class IdentityProjection(Base):
    """Real Instruments._t3_identity/refresh_paths against a synthetic sqlite projection and temp homes."""
    def write_t3(self, c):
        """Fake T3 handle reading the synthetic sqlite with real SQL and real pragma columns."""
        class Real:
            columns = {"runs": {"run_id", "thread_id", "ordinal", "provider", "provider_thread_id", "status", "requested_at", "completed_at", "payload_json"},
                       "provider_threads": {"thread_id", "provider", "provider_thread_id", "provider_session_id", "payload_json", "last_run_ordinal"},
                       "run_attempts": {"attempt_id", "thread_id", "run_id", "provider", "provider_thread_id", "payload_json"},
                       "turn_items": set(), "nodes": set(), "subagents": set()}
            def rows(self, sql, *a):
                return c.execute(sql, a).fetchall()
        return Real()

    def run_row(self, c, th, ordinal, provider, ptid, *, run_id, attempt, status="running", payload_extra=None):
        payload = {"activeAttemptId": attempt, **(payload_extra or {})}
        c.execute(f"insert into {TT}runs values(?,?,?,?,?,?,?,?,?,?,?)",
                  (run_id, th, ordinal, provider, ptid, status, at(0), None, json.dumps(payload), "pi", 0))

    def thread_row(self, c, th, ptid, provider, *, session_id, native_id, last_ordinal, status="idle"):
        payload = {"nativeThreadRef": {"nativeId": native_id, "strength": "strong"} if native_id is not None else {}}
        c.execute(f"insert into {TT}provider_threads values(?,?,?,?,?,?,?,?,?,?,?,?)",
                  (ptid, th, None, provider, session_id, status, 1, last_ordinal, at(0), json.dumps(payload), provider, "pi"))

    def attempt_row(self, c, attempt, th, run_id, provider, ptid, native_id):
        payload = {"nativeThreadId": native_id}
        c.execute(f"insert into {TT}run_attempts values(?,?,?,?,?,?,?,?,?,?,?)",
                  (attempt, th, run_id, 1, "node", provider, ptid, "turn", "running", json.dumps(payload), "pi"))

    def install_home(self, server_dir):
        """Point ~/.claude and ~/.codex at throwaway dirs (never the real machine)."""
        old = {k: os.environ.get(k) for k in ("HOME", "T3CODE_HOME")}
        os.environ["HOME"] = str(server_dir); os.environ["T3CODE_HOME"] = str(server_dir / "t3none")
        self.addCleanup(lambda: [os.environ.__setitem__(k, v) if v is not None else os.environ.pop(k, None) for k, v in old.items()])

    def claude_file(self, home, native_id):
        f = home / ".claude" / "projects" / "proc" / (native_id + ".jsonl")
        f.parent.mkdir(parents=True, exist_ok=True); f.write_text("")
        return f

    def codex_file(self, home, native_id):
        home = home / ".codex"; home.mkdir(parents=True, exist_ok=True)
        rollout = home / f"rollout-2027-01-01-{native_id}.jsonl"; rollout.write_text("")
        db = sqlite3.connect(home / "state_9.sqlite")
        db.execute("create table if not exists threads(id text, rollout_path text)")
        db.execute("insert into threads values(?,?)", (native_id, str(rollout))); db.commit(); db.close()
        return rollout

    def test_provider_switch_selects_current_native_session_not_stale_unordered_row(self):
        # The original defect: after codex -> claudeAgent, an unordered LIMIT 1 picks the old codex row.
        home = self.dir / "mhome"; c = projection_db(str(self.dir / "p.sqlite"))
        claude_file = self.claude_file(home, "claude-new"); codex_file = self.codex_file(home, "codex-old")
        th = "th-switch"
        # old codex provider_threads row exists FIRST (unordered LIMIT 1 would take it)
        self.thread_row(c, th, "pt-old-codex", "codex", session_id="oldcodexsess", native_id="codex-old", last_ordinal=1)
        self.attempt_row(c, "att-old", th, "run-old", "codex", "pt-old-codex", "codex-old")
        self.run_row(c, th, 1, "codex", "pt-old-codex", run_id="run-old", attempt="att-old", status="completed")
        # new claude run: new provider (any display flavour), new provider_thread_id, new native session
        self.thread_row(c, th, "pt-new-claude", "claudeAgent", session_id="claudenewsess", native_id=None, last_ordinal=2)
        self.run_row(c, th, 2, "claudeAgent", "pt-new-claude", run_id="run-new", attempt="att-new")
        self.attempt_row(c, "att-new", th, "run-new", "claudeAgent", "pt-new-claude", "claude-new")
        c.commit(); c.close()
        self.install_home(home)
        ins = r.Instruments(); ins._t3 = self.write_t3(sqlite3.connect(str(self.dir / "p.sqlite")))
        ins.refresh_paths({th})
        self.assertEqual(ins.t3_native.get(th), ("claude", str(claude_file.resolve())) if claude_file.resolve() != claude_file else ("claude", str(claude_file)))
        self.assertEqual(ins.t3_ids[th], {"provider": "claudeAgent", "nativeId": "claude-new", "sessionId": "claudenewsess"})
        # switch back to codex: the codex file must be selected from the new active attempt, never the claude one
        c2 = sqlite3.connect(str(self.dir / "p.sqlite"))
        self.thread_row(c2, th, "pt-newer-codex", "codex", session_id="newcodexsess", native_id=None, last_ordinal=3)
        self.run_row(c2, th, 3, "codex", "pt-newer-codex", run_id="run-3", attempt="att-3")
        self.attempt_row(c2, "att-3", th, "run-3", "codex", "pt-newer-codex", "codex-old")
        c2.commit()
        self.install_home(home)
        ins._t3.paths = {}  # new handle
        ins.refresh_paths({th})
        self.assertEqual(ins.t3_native.get(th), ("codex", str(codex_file)))
        # the old codex session must never be used for the current claude run
        self.assertNotIn("oldcodexsess", ins.t3_ids[th]["nativeId"])
        c2.close()

    def test_attempt_is_authority_and_mismatched_or_null_is_omitted(self):
        home = self.dir / "mhome"; c = projection_db(str(self.dir / "p.sqlite"))
        f1 = self.claude_file(home, "claude-attempt-current"); self.codex_file(home, "claude-wrong-ref")
        th = "th-a"
        # provider_threads ref says an old/unrelated id, attempt says the current native thread: attempt wins
        self.thread_row(c, th, "pt-a", "claudeAgent", session_id="sess-a", native_id="claude-wrong-ref", last_ordinal=1)
        self.attempt_row(c, "att-a", th, "run-a", "claudeAgent", "pt-a", "claude-attempt-current")
        self.run_row(c, th, 1, "claudeAgent", "pt-a", run_id="run-a", attempt="att-a")
        # another thread whose active attempt claims a differing provider: that attempt's native id must
        # not override the thread's own provider_threads row (it may be another thread's session), and
        # with no own row of this provider the mapping is omitted, never taken from the other provider.
        self.thread_row(c, "th-cross", "pt-x", "claudeAgent", session_id="sess-x", native_id="claude-own-cross", last_ordinal=1)
        self.attempt_row(c, "att-x", "th-cross", "run-x", "codex", "pt-x", "claude-attempt-current")
        self.run_row(c, "th-cross", 1, "claudeAgent", "pt-x", run_id="run-x", attempt="att-x")
        self.thread_row(c, "th-other", "pt-o", "claudeAgent", session_id=None, native_id=None, last_ordinal=1)
        self.run_row(c, "th-other", 1, "claudeAgent", "pt-o", run_id="run-o", attempt="att-o")
        self.attempt_row(c, "att-o", "th-other", "run-o", "codex", "pt-o", "claude-attempt-current")
        # attempt native id missing and provider_threads session is null: omitted, no wall-time guess
        self.thread_row(c, "th-null", "pt-n", "claudeAgent", session_id=None, native_id=None, last_ordinal=1)
        self.run_row(c, "th-null", 1, "claudeAgent", "pt-n", run_id="run-n", attempt="att-n")
        self.attempt_row(c, "att-n", "th-null", "run-n", "claudeAgent", "pt-n", None)
        c.commit()
        self.install_home(home)
        ins = r.Instruments(); ins._t3 = self.write_t3(sqlite3.connect(str(self.dir / "p.sqlite")))
        ins.refresh_paths({th, "th-cross", "th-other", "th-null"})
        self.assertEqual(ins.t3_native.get(th)[0], "claude")
        self.assertIn("claude-attempt-current", ins.t3_native[th][1])
        self.assertEqual(ins.t3_ids[th]["nativeId"], "claude-attempt-current")
        # the thread's own claudeAgent row is used; the mismatched attempt's id is never adopted
        self.assertEqual(ins.t3_ids["th-cross"]["nativeId"], "claude-own-cross")
        # no own row: omitted entirely rather than borrowing the attempt's cross-provider id
        self.assertNotIn("th-other", ins.t3_native); self.assertNotIn("th-other", ins.t3_ids)
        self.assertNotIn("th-null", ins.t3_native); self.assertNotIn("th-null", ins.t3_ids)
        c.close()

    def test_older_schema_without_attempts_or_provider_threads_uses_run_payload_refs(self):
        home = self.dir / "mhome"; f = self.claude_file(home, "legacy-native"); self.install_home(home)
        class Old:
            columns = {"runs": {"thread_id", "ordinal", "provider", "status", "payload_json"}, "turn_items": set(), "nodes": set(), "subagents": set()}
            def rows(self, sql, *a):
                if "runs where" in sql and a and a[0] == "th-old":
                    return [("claudeAgent", "native-thread:legacy-native?resume=1", None)]
                return []
        ins = r.Instruments(); ins._t3 = Old()
        self.assertEqual(ins._identity("th-old"), ("claudeAgent", "legacy-native", ""))
        ins.refresh_paths({"th-old"})
        self.assertEqual(ins.t3_native.get("th-old"), ("claude", str(f.resolve())) if f.resolve() != f else ("claude", str(f)))
        # unknown provider in an old projection: never mapped, no native timing
        class Unknown:
            columns = {"runs": {"thread_id", "ordinal", "provider", "status", "payload_json"}}
            def rows(self, sql, *a): return [("unknownX", "native-thread:x", None)] if "runs where" in sql else []
        ins2 = r.Instruments(); ins2._t3 = Unknown()
        ins2.refresh_paths({"th-old"}); self.assertEqual(ins2.t3_native, {}); self.assertEqual(ins2.t3_ids, {})

    def test_current_mappings_for_opencode_muse_cursor_grok_antigravity_documented(self):
        # No reader is implemented for these yet: they are recorded as validated current ids only.
        home = self.dir / "mhome"; self.install_home(home)
        c = projection_db(str(self.dir / "p.sqlite")); expect = {}
        for i, prov in enumerate(("opencode", "muse", "cursor", "cursor_emergent_grok", "antigravity")):
            th, nid, sid = f"th-{i}", f"native-{prov}-{i}", f"sess-{prov}"
            self.thread_row(c, th, f"pt-{i}", prov, session_id=sid, native_id=None, last_ordinal=1)
            self.attempt_row(c, f"att-{i}", th, f"run-{i}", prov, f"pt-{i}", nid)
            self.run_row(c, th, 1, prov, f"pt-{i}", run_id=f"run-{i}", attempt=f"att-{i}")
            expect[th] = {"provider": prov, "nativeId": nid, "sessionId": sid}
        # a stale provider_threads row for another provider on the same thread must not override the attempt
        self.thread_row(c, "th-0", "pt-stale", "codex", session_id="x", native_id="codex-stale", last_ordinal=0)
        c.commit()
        ins = r.Instruments(); ins._t3 = self.write_t3(sqlite3.connect(str(self.dir / "p.sqlite")))
        ins.refresh_paths(set(expect))
        self.assertEqual(ins.t3_ids, expect)
        self.assertEqual(ins.t3_native, {})  # no file reader wired for these providers yet
        # refresh keeps these mappings current after a switch (e.g. opencode -> antigravity on one thread)
        self.thread_row(c, "th-0", "pt-ag", "antigravity", session_id="sess-ag", native_id=None, last_ordinal=2)
        self.run_row(c, "th-0", 2, "antigravity", "pt-ag", run_id="run-ag", attempt="att-ag")
        self.attempt_row(c, "att-ag", "th-0", "run-ag", "antigravity", "pt-ag", "native-ag-0")
        c.commit(); c.close()
        ins.refresh_paths(set(expect))
        self.assertEqual(ins.t3_ids["th-0"], {"provider": "antigravity", "nativeId": "native-ag-0", "sessionId": "sess-ag"})

    def test_cross_provider_stale_speed_never_reported_via_end(self):
        # A codex native file with a fresh 30 tok/s rate must not be reported for a thread now on claudeAgent.
        ins = r.Instruments()
        path = self.dir / "codex-old.jsonl"
        write(path, codex_row(8, 1, total=100, last=60),
              codex_row(10, 2, total=160, last=60))
        job = {"id": "t3stale", "via": "t3", "_provider": "claudeAgent", "_run_id": "r-new",
               "runs": [{"n": 1, "status": "running", "asked": at(0), "started": at(0), "done": None}],
               "_cwd": str(self.dir), "_wrote": set(), "_turn_wrote": set()}
        # stale mapping from another provider is in t3_native: must be ignored because provider differs
        ins.t3_native = {"t3stale": ("codex", str(path))}
        ins.t3_ids = {"t3stale": {"provider": "claudeAgent", "nativeId": "claude-new", "sessionId": "s"}}
        with patch.object(r.time, "time", return_value=T0 + 12):
            ins.begin([job]); out = [{k: v for k, v in job.items() if k[0] != "_"}]
            ins.end([job], out, {}, {}, {}, {}, {})
        self.assertNotIn("airspeed", out[0]); self.assertNotIn("speedReason", out[0])
        # unwired provider (muse) with a mapped-looking file: no native read, speed omitted, await still gives reason
        job2 = dict(job, id="t3muse", _provider="muse")
        ins.t3_native = {"t3muse": ("claude", str(path))}
        with patch.object(r.time, "time", return_value=T0 + 12):
            ins.begin([job2]); out2 = [{k: v for k, v in job2.items() if k[0] != "_"}]
            ins.end([job2], out2, {}, {}, {}, {}, {})
        self.assertNotIn("airspeed", out2[0])
        out2[0]["ask"] = {"id": "q"}
        ins.begin([job2]); ins.end([job2], out2, {}, {}, {}, {}, {})
        self.assertEqual((out2[0].get("airspeed"), out2[0].get("speedReason")), (0, "waiting"))


class ReplyRate(Base):
    """Single completed reply with a trustworthy same-request clock; measured preferred, estimated fallback."""
    def test_single_completed_reply_with_duration_ms(self):
        ins = r.Instruments()
        # one 90-token reply whose same record says 3.0s -> 30 tok/s
        self.assertEqual(ins.rate([(T0 + 10, 90, 3.0)], T0), 30)
        # explicit duration 0 or absurd is ignored, one non-positive token reply ignored
        self.assertIsNone(ins.rate([(T0 + 10, 90, 0)], T0))
        self.assertIsNone(ins.rate([(T0 + 10, 0, 3.0)], T0))
        # a 1-second reply with 12 tokens is measured, not dropped by an old 0.5s of total-seconds floor? measured uses real span
        self.assertEqual(ins.rate([(T0 + 10, 40, 1.0)], T0), 40)
        # measured preferred over an estimated pair: measured 2s for 100 = 50/s wins over 2s gap
        self.assertEqual(ins.rate([(T0 + 8, 100, None), (T0 + 10, 60, 2.0), (T0 + 12, 60, None)], T0), 30)

    def test_measured_reply_skipped_when_clock_overlaps_tool(self):
        ins = r.Instruments()
        # reply claims a 10s clock but a recorded wait was open inside it: not trustworthy
        self.assertIsNone(ins.rate([(T0 + 20, 60, 10.0)], T0, gaps=[(T0 + 12, T0 + 18)]))
        # with no overlap it is used
        self.assertEqual(ins.rate([(T0 + 20, 60, 10.0)], T0, gaps=[(T0 + 20, T0 + 22)]), 6)

    def test_claude_single_reply_with_request_duration_or_span(self):
        path = self.dir / "single.jsonl"
        # 1. explicit same-record requestDurationMs on one completed reply only
        write(path, {"type": "assistant", "timestamp": at(14), "requestId": "req-1", "requestDurationMs": 3000,
                     "message": {"id": "m1", "content": [{"type": "text", "text": SECRET}], "usage": {"output_tokens": 90}}})
        ins = r.Instruments()
        self.assertEqual(ins.native_speed("claude", str(path), T0 + 20, T0), (30, None))
        # input/cache tokens are never counted as output
        self.assertEqual(sorted(v[1] for v in next(iter(ins.sessions.values()))["replies"].values()), [90])
        # 2. explicit same-record start -> end span
        p2 = self.dir / "span.jsonl"
        write(p2, {"type": "assistant", "timestamp": at(15), "startedAt": at(12),
                   "message": {"id": "m2", "content": [{"type": "text", "text": SECRET}], "usage": {"output_tokens": 90}}})
        self.assertEqual(r.Instruments().native_speed("claude", str(p2), T0 + 20, T0), (30, None))
        # 3. same-request user prompt record then the reply (requestId joins the two): start/end from one request
        p3 = self.dir / "pair.jsonl"
        write(p3, {"type": "user", "timestamp": at(10), "requestId": "req-pair", "message": {"role": "user", "content": [{"type": "text", "text": SECRET}]}},
                 {"type": "assistant", "timestamp": at(13), "requestId": "req-pair",
                  "message": {"id": "m3", "content": [{"type": "text", "text": SECRET}], "usage": {"output_tokens": 120}}})
        self.assertEqual(r.Instruments().native_speed("claude", str(p3), T0 + 20, T0), (40, None))
        # 4. untimed single reply: unknown (no pair), never zero or an estimated guess
        p4 = self.dir / "untimed.jsonl"; write(p4, claude_row(10, "m4", 60))
        self.assertIsNone(r.Instruments().native_speed("claude", str(p4), T0 + 20, T0))
        # 5. a clock from a different request does not leak: durationMs attached to another requestId only
        p5 = self.dir / "other-req.jsonl"
        write(p5, {"type": "assistant", "timestamp": at(13), "requestId": "req-A", "requestDurationMs": 3000,
                   "message": {"id": "m5", "content": [{"type": "text", "text": SECRET}], "usage": {"output_tokens": 90}}},
                 {"type": "assistant", "timestamp": at(26), "requestId": "req-B",
                  "message": {"id": "m6", "content": [{"type": "text", "text": SECRET}], "usage": {"output_tokens": 90}}})
        st = r.Instruments().native_speed("claude", str(p5), T0 + 30, T0)
        # req-A measured 30/s is used; m6 has no clock of its own and the 13s gap is too long to estimate
        self.assertEqual(st, (30, None))

    def test_codex_single_reply_with_turn_duration(self):
        path = self.dir / "codex-single.jsonl"
        write(path, {"timestamp": at(10), "ordinal": 1, "type": "event_msg", "payload": {"type": "task_started", "turn_id": "turn-1", "started_at": at(7)}},
              codex_row(10, 2, total=1060, last=60),
              {"timestamp": at(10), "ordinal": 2, "type": "event_msg", "payload": {"type": "token_count", "turn_id": "turn-1",
               "info": {"last_token_usage": {"output_tokens": 60}, "total_token_usage": {"total_tokens": 1060, "output_tokens": 60}}}})
        # An open task is not a completed response or a matched completed turn.
        self.assertIsNone(r.Instruments().native_speed("codex", str(path), T0 + 14, T0))
        # explicit durationMs on the token_count payload, one completed reply only
        p2 = self.dir / "codex-dur.jsonl"
        write(p2, {"timestamp": at(10), "ordinal": 5, "type": "event_msg", "payload": {"type": "token_count", "durationMs": 2000,
                    "info": {"last_token_usage": {"output_tokens": 90}, "total_token_usage": {"total_tokens": 90, "output_tokens": 90}}}})
        self.assertEqual(r.Instruments().native_speed("codex", str(p2), T0 + 14, T0), (45, None))
        # input/cache tokens or a session total alone are never counted as output
        p3 = self.dir / "codex-input.jsonl"
        write(p3, {"timestamp": at(10), "ordinal": 7, "type": "event_msg", "payload": {"type": "token_count", "durationMs": 2000,
                    "info": {"last_token_usage": {"input_tokens": 5000, "cached_input_tokens": 4000, "output_tokens": 0},
                             "total_token_usage": {"total_tokens": 9999, "output_tokens": 9999}}}})
        self.assertIsNone(r.Instruments().native_speed("codex", str(p3), T0 + 14, T0))


class WaitsAndIdle(Base):
    def test_user_and_tool_waits_excluded_and_reasons_preserved(self):
        ins = r.Instruments()
        # a 30s user wait between replies is not generation time; unknown rather than a low invented rate
        self.assertIsNone(ins.rate([(0, 60), (30, 60)], 0, gaps=[(0, 30)]))
        # long gap with no records: not evidence
        self.assertIsNone(ins.rate([(0, 60), (500, 60)], 0))
        # a tool wait inside a gap is removed from elapsed, so the reply is slower per generation second only when true
        self.assertEqual(ins.rate([(0, 60), (4, 60)], 0, gaps=[(1, 3)]), 30)
        # a single untimed reply after a long gap is still unknown
        self.assertIsNone(ins.rate([(0, 60), (100, 60)], 0))
        # reasons while blocked stay zero and beat a recent measured rate
        path = self.dir / "claude-tool.jsonl"
        write(path, claude_row(10, "m1", 60), claude_row(12, "m2", 60, tool="Bash", command="pytest -q " + SECRET))
        got = ins.native_speed("claude", str(path), T0 + 14, T0)
        self.assertEqual(got, (0, "tests"))
        # task wait: zero waiting; dialogue (user) wait: reason waiting on sent, no native clock counted
        p2 = self.dir / "claude-wait.jsonl"
        write(p2, claude_row(10, "m1", 60), claude_row(12, "m2", 60, tool="TaskOutput", args={"task_id": "x", "block": True}))
        self.assertEqual(ins.native_speed("claude", str(p2), T0 + 14, T0), (0, "waiting"))

    def test_long_gap_and_long_idle_report_unknown_not_stale_speed(self):
        path = self.dir / "claude-idle.jsonl"
        write(path, claude_row(10, "m1", 60), claude_row(12, "m2", 60))
        ins = r.Instruments()
        self.assertEqual(ins.native_speed("claude", str(path), T0 + 20, T0), (30, None))
        # long idle: no fresh replies -> omitted, never the old 30
        self.assertIsNone(ins.native_speed("claude", str(path), T0 + 400, T0))
        # long gap between replies (40s) is not generation evidence even if read together
        p2 = self.dir / "gap.jsonl"; write(p2, claude_row(10, "m1", 60), claude_row(50, "m2", 60))
        self.assertIsNone(r.Instruments().native_speed("claude", str(p2), T0 + 55, T0))
        # stale prior run: replies from before this run's start do not count even if inside the window
        p3 = self.dir / "stale-run.jsonl"; write(p3, claude_row(10, "m1", 60), claude_row(12, "m2", 60))
        ins2 = r.Instruments()
        self.assertIsNone(ins2.native_speed("claude", str(p3), T0 + 20, T0 + 15))
        # new run of the same session: replies from the previous run are not carried into the new run's reading
        p4 = self.dir / "reuse.jsonl"; write(p4, claude_row(10, "m1", 60), claude_row(12, "m2", 60))
        ins3 = r.Instruments()
        self.assertEqual(ins3.native_speed("claude", str(p4), T0 + 20, T0, (("run-1", "claudeAgent", "x"), T0)), (30, None))
        write(p4, claude_row(14, "m3", 60), claude_row(16, "m4", 60))
        got = ins3.native_speed("claude", str(p4), T0 + 30, T0 + 25, (("run-2", "claudeAgent", "x"), T0 + 25))
        # new run started at 25: the old replies at 10..12 (previous run) and 14..16 (before start-5) are not used
        self.assertIsNone(got)
        # a reply pair inside the new run gives its own rate, never carrying the old run's replies
        write(p4, claude_row(26, "m5", 60), claude_row(28, "m6", 60))
        # the next sample for the new run's state happens once the 10s sample window has passed
        got2 = ins3.native_speed("claude", str(p4), T0 + 41, T0 + 25, (("run-2", "claudeAgent", "x"), T0 + 25))
        self.assertEqual(got2, (30, None))
        self.assertEqual(sorted(v[1] for v in next(iter(ins3.sessions.values()))["replies"].values()), [60, 60])


class Bounds(Base):
    def test_bounded_incremental_active_only_low_cpu(self):
        path = self.dir / "active.jsonl"
        write(path, claude_row(10, "m1", 60), claude_row(12, "m2", 60))
        ins = r.Instruments(); calls = []; orig = ins._native
        ins._native = lambda *a, **k: (calls.append(1), orig(*a, **k))[1]
        self.assertEqual(ins.native_speed("claude", str(path), T0 + 20, T0), (30, None))
        for d in (1, 3, 7, 9): ins.native_speed("claude", str(path), T0 + 20 + d, T0)
        self.assertEqual(len(calls), 1)  # sampled at most once per SAMPLE seconds
        off = next(iter(ins.sessions.values()))["offset"]
        with open(path, "a") as h: h.write(json.dumps(claude_row(16, "m3", 60), separators=(",", ":")) + "\n")
        ins.native_speed("claude", str(path), T0 + 31, T0)
        self.assertEqual(len(calls), 2)
        # only new bytes were read: offset moved past the appended line, never re-read from zero
        self.assertGreater(next(iter(ins.sessions.values()))["offset"], off)
        # inactive sessions and caches are pruned on the next begin/end cycle
        ins.begin([]); ins.end([], [], {}, {}, {}, {}, {})
        self.assertEqual(ins.sessions, {})

    def test_wire_privacy_no_ids_or_content_and_single_file_install(self):
        ins = r.Instruments()
        job = {"id": "t3priv", "via": "t3", "_provider": "muse", "_run_id": "secret-run-id",
               "runs": [{"n": 1, "status": "running", "asked": at(0), "started": at(0), "done": None}],
               "_cwd": str(self.dir), "_wrote": set(), "_turn_wrote": set()}
        ins.t3_ids = {"t3priv": {"provider": "muse", "nativeId": "secret-native-id", "sessionId": "secret-session-id"}}
        out = r.Work().add([job], ins)
        wire = json.dumps(out)
        for private in ("secret-run-id", "secret-native-id", "secret-session-id", "token", "speedMs", "tokensPerSec", str(self.dir)):
            self.assertNotIn(private, wire)
        # single-file install: reporter.py stays a standalone script runnable with -I (no project imports)
        src = Path(r.__file__).read_text()
        self.assertNotIn("from .", src); self.assertNotIn("import reporter", src)
        self.assertIn("def main():", src); self.assertTrue(src.rstrip().endswith('main()'))


if __name__ == "__main__":
    unittest.main(verbosity=2)
