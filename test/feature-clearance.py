"""Exercise the reporter against private synthetic records, including a single-file install."""
import hashlib, importlib.util, json, os, runpy, shutil, socket, sqlite3, subprocess, sys, time, unittest
from pathlib import Path
from unittest.mock import patch

fixtures = runpy.run_path(str(Path(__file__).with_name("feature-crew.py")))
r, root, add, at, SYNTHETIC_MARKER = (fixtures[k] for k in ("r", "root", "add", "at", "SYNTHETIC_MARKER"))


def local(label, n, result="passed", edits=0, run=1):
    return dict(label=label, at=r.Activity.stamp(at(n)), result=result, edits=edits, run=run)


class TestClearance(unittest.TestCase):
    def test_t3(self):
        f = fixtures["TestCrew"]("test_t3")
        self.addCleanup(f.doCleanups)
        f.t3()
        f.child("helper", "inside", "completed")
        f.item(0, "subagent", name="orphan", node="missing")
        f.item(1, parent="orphan", input="pytest", exitCode=0)
        self.assertNotIn("local", f.jobs()["plane"])
        f.item(1, node="helper")
        self.assertNotIn("local", f.jobs()["plane"])
        f.item(1, node="inside", input="pytest", exitCode=0)
        self.assertNotIn("local", f.jobs()["plane"])
        f.item(2, input="/bin/bash -lc 'TMPDIR=/var/tmp npm test -- " + SYNTHETIC_MARKER + "'", exitCode=0)
        f.item(3, "file_change", fileName=SYNTHETIC_MARKER)
        f.item(4, "file_change", node="helper", fileName=SYNTHETIC_MARKER)
        f.item(5, node="helper")
        f.item(6, input="git status")
        self.assertEqual(f.jobs()["plane"]["local"], local("npm test", 2, edits=1))
        self.assertEqual(f.jobs()["plane"]["local"], local("npm test", 2, edits=1))
        f.item(7, input="go test ./...", exitCode=1)
        f.item(8, "file_change", fileName=SYNTHETIC_MARKER)
        f.db.execute(f"update {r.T}runs set status='completed',completed_at=? where thread_id='plane'", (at(9),))
        self.assertEqual(f.jobs()["plane"]["local"], local("go test", 7, "failed", 1))
        self.assertEqual(f.jobs()["plane"]["local"], local("go test", 7, "failed", 1))
        f.run_row("plane", 2, 10)
        self.assertNotIn("local", f.jobs()["plane"])
        f.item(11, run="plane2", input="python3 -m pytest -q", status="running", exitCode=None)
        self.assertEqual(f.jobs()["plane"]["local"], local("pytest", 11, "unknown", run=2))
        f.db.execute(f"update {r.T}turn_items set updated_at=?, status='completed',payload_json=? where run_id='plane2'",
                     (at(12), json.dumps(dict(input="python3 -m pytest -q", exitCode=0))))
        self.assertEqual(f.jobs()["plane"]["local"], local("pytest", 12, run=2))
        f.item(13, run="plane2", output=SYNTHETIC_MARKER * 5000)
        self.assertNotIn("local", f.jobs()["plane"])

    def test_claude(self):
        path = root / "claude.jsonl"
        def msg(n, kind, *parts, **values):
            return dict(timestamp=at(n), type=kind, message=dict(id=str(n), content=parts), **values)
        def call(i, name="Bash", **args):
            return dict(type="tool_use", id=str(i), name=name, input=args)
        def result(i, **fields):
            return dict(type="tool_result", tool_use_id=str(i), content=SYNTHETIC_MARKER + " Exit code: 0", **fields)
        s, app = r.Session(path), r.Claude()
        def look():
            app.read(s)
            j = s.job("agent", at(-1))
            app.with_crew(s, j, False)
            self.assertNotIn(SYNTHETIC_MARKER, json.dumps(r.Work().add([j])))
            return j.get("local")
        add(path, msg(0, "user", {"type": "text", "text": "Job"}),
            msg(1, "assistant", call(1, command="pytest " + SYNTHETIC_MARKER)),
            msg(2, "user", result(1, is_error=False)))
        self.assertEqual(look(), local("pytest", 2, "unknown"))
        add(path, msg(3, "assistant", call(3, command="python -m unittest " + SYNTHETIC_MARKER)),
            msg(4, "user", result(3, is_error=False), toolUseResult={"exitCode": 0, "stdout": SYNTHETIC_MARKER}),
            msg(5, "assistant", call(5, "Edit", file_path=SYNTHETIC_MARKER)), msg(6, "user", result(5, is_error=False)),
            msg(7, "assistant", call(7, "Write", file_path=SYNTHETIC_MARKER)), msg(8, "user", result(7, is_error=True)),
            msg(9, "assistant", call(9, command="npm test"), isSidechain=True), msg(10, "user", result(9, exitCode=1), isSidechain=True))
        self.assertEqual(look(), local("unittest", 4, edits=1))
        add(path, msg(11, "assistant", call(11, command="npm test", run_in_background=True)), msg(12, "user", result(11, exitCode=0)))
        self.assertEqual(look()["result"], "unknown")
        add(path, msg(13, "user", {"type": "text", "text": "[Request interrupted by user]"}), msg(14, "user", {"type": "text", "text": "Next job"}))
        self.assertIsNone(look())

    def test_codex(self):
        path = root / "codex.jsonl"
        s, app = r.Session(path), r.Codex()
        def event(n, k, **values):
            add(path, {"timestamp": at(n), "payload": {"type": k, **values}})
        def call(n, cmd):
            event(n, "function_call", name="exec_command", call_id=str(n), arguments=json.dumps(dict(cmd=cmd)))
        def look():
            app.read(s)
            j = s.job("agent", at(-1))
            r.crew(j, s.activity, [])
            self.assertNotIn(SYNTHETIC_MARKER, json.dumps(r.Work().add([j])))
            return j.get("local")
        event(0, "task_started")
        call(1, "node --test " + SYNTHETIC_MARKER)
        event(2, "function_call_output", call_id="1", output="Wall time: 1s\nProcess exited with code 0\nOutput:\n" + SYNTHETIC_MARKER)
        event(3, "patch_apply_end", call_id="edit", success=True, changes={SYNTHETIC_MARKER: {}})
        event(4, "item_completed", item={"id": "edit", "type": "FileChange", "changes": {SYNTHETIC_MARKER: {}}, "status": "completed"})
        event(5, "function_call", name="read_file", call_id="read", arguments=SYNTHETIC_MARKER)
        self.assertEqual(look(), local("node --test", 2, edits=1))
        call(6, "npm test")
        event(7, "function_call_output", call_id="6", output="Output:\nExit code: 0")
        self.assertEqual(look(), local("npm test", 7, "unknown"))
        call(8, "pnpm run test")
        event(9, "function_call_output", call_id="8", output="Process running with session ID 33")
        event(10, "function_call", name="write_stdin", arguments={"session_id": 33, "chars": ""}, call_id="poll")
        event(11, "function_call_output", call_id="poll", output="Exit code: 0")
        self.assertEqual(look()["result"], "unknown")
        call(12, "cargo test")
        event(13, "function_call_output", call_id="12", output={"metadata": {"exit_code": 1}, "output": SYNTHETIC_MARKER})
        self.assertEqual(look(), local("cargo test", 13, "failed"))
        event(14, "exec_command_end", command=["npm", "test"], call_id="test", exit_code=0)
        event(15, "task_complete")
        self.assertEqual(look(), local("npm test", 14))
        event(16, "task_started")
        self.assertIsNone(look())

    def test_shell(self):
        for cmd in ["npm test || true", "npm test | tail", "npm test >file", "npm test &", "npm test; echo ok",
                    "npm test\ntrue", "bash -lc 'npm test' 2>&1", "bash -lc 'npm test || true'", "npm test $(echo 1)",
                    "echo npm test", "printf 'npm test'", "npm test:unit", "bash -lc 'git status'\nnpm test",
                    ["echo", "npm test"], ["sh", "-c", "npm test &"], "git status && npm test", "npm test --if-present",
                    "cargo run test", "echo;/bin/bash -lc 'npm test'", "npm test --dry-run"]:
            a = r.Activity()
            a.t3(at(1), "command_execution", dict(input=cmd, exitCode=0))
            self.assertTrue(not a.local or a.local["result"] == "unknown", cmd)
        for data in [{"status": "completed"}, {"exitCode": False}, {"exitCode": "0"}, {"exitCode": 0, "exit_code": 1},
                     {"exitCode": 0, "status": "running"}, {"exitCode": 0, "session_id": 123}, {"exitCode": 0, "status": "failed"},
                     {"exitCode": 0, "success": False}, {"status": "failed"}]:
            a = r.Activity()
            a.t3(at(2), "command_execution", dict(input="npm test", **data))
            self.assertEqual(a.local["result"], "unknown", data)
        self.assertTrue(r.Activity.polling("bash -lc 'git status'\ngh pr checks 4"))

    def test_uncertain_exits(self):
        for output in ["Process exited with code 0.1", "Exit code: 0 and then some", {"metadata": {"exit_code": True}},
                       {"exit_code": 0, "session_id": 33}, {"exit_code": 0, "is_error": True}]:
            a = r.Activity()
            a.codex(at(1), {"type": "function_call", "name": "exec_command", "call_id": "c", "arguments": {"cmd": "npm test"}})
            a.codex(at(2), {"type": "function_call_output", "call_id": "c", "output": output})
            self.assertEqual(a.local["result"], "unknown", output)
        a = r.Activity()
        a.begin(at(1), "duplicate", "Bash", {"command": "pytest"})
        a.begin(at(2), "duplicate", "Bash", {"command": "echo hello"})
        a.finish(at(3), "duplicate", "ok", exit_result="passed")
        self.assertEqual(a.local["result"], "unknown")

    def test_later_attempt_invalidates_pass(self):
        for cmd in ["cd /repo && npm test", "git status\nnpm test", "bash -lc 'git status'\nnpm test",
                    "npm run test:unit", "npx vitest run", "timeout 60 npm test", "npm test || true",
                    ["bash", "-lc", "cd /repo && pnpm run test:unit"], "pnpm exec jest", "yarn test:integration",
                    "if npm test; then echo ok; fi", "for p in a b; do npm test; done", "{ npm test; }", "! npm test",
                    "nohup npm test", "sudo npm test", "python3.12 -m pytest", "node --import tsx --test", "node --no-warnings --test",
                    "sudo -E npm test", "python3 -B -m pytest", "python3 -u -m unittest", "python3 -X dev -m pytest", "cargo +nightly test",
                    "sudo nohup npm test", "sudo -u user npm test", "cd /repo && python3 -m pytest>out.txt",
                    "echo hello;pytest", "TMPDIR=/tmp timeout 60s python3 -m unittest", "npm test >file",
                    "pytest --co -q", "python3 -m pytest --collect-only", "go test -list . ./...", "go test -c ./x",
                    "cargo test --no-run", "go test -list=Example ./...", "dotnet test --list-tests"]:
            for code in (0, 1):
                a = r.Activity()
                a.t3(at(1), "command_execution", dict(input="npm test", exitCode=0))
                self.assertEqual(a.local["result"], "passed")
                a.t3(at(2), "command_execution", dict(input=cmd, exitCode=code))
                self.assertTrue(not a.local or a.local["result"] == "unknown", (cmd, code, a.local))
                a.t3(at(3), "command_execution", dict(input="git status", exitCode=0))
                self.assertTrue(not a.local or a.local["result"] == "unknown", cmd)

    def test_information_flags(self):
        for cmd in ["dotnet test -t", "go test -n ./...", "pytest --fixtures", "pytest --markers",
                    "python3 -m pytest --setup-plan", "pytest -V", "node --test -v", "npm test -- --showConfig"]:
            a = r.Activity()
            a.t3(at(1), "command_execution", dict(input="npm test", exitCode=0))
            a.t3(at(2), "command_execution", dict(input=cmd, exitCode=0))
            self.assertEqual(a.local["result"], "unknown", cmd)
        for cmd in ["pytest -v", "go test -v ./...", "dotnet test", "node --test", "npm test -- --verbose"]:
            for code, result in [(0, "passed"), (1, "failed")]:
                a = r.Activity()
                a.t3(at(1), "command_execution", dict(input=cmd, exitCode=code))
                self.assertEqual(a.local["result"], result, cmd)

    def test_reads_and_polls_keep_evidence(self):
        a = r.Activity()
        a.t3(at(1), "command_execution", dict(input="npm test", exitCode=0))
        before = dict(a.local)
        for cmd in ["git status", "bash -lc 'git status'\ngh pr checks 11", "cat package.json",
                    "npm ls vitest", "pnpm why jest", "npm view test", "if git status; then echo npm test; fi",
                    "echo 'node --import tsx --test'", "echo sudo npm test", "grep 'python3.12 -m pytest' notes",
                    "rg 'npm test' README.md", "grep 'cd /repo && npm test' notes", "echo npm test",
                    "printf 'npx vitest run'", "git log --grep='npm test'", "gh pr view 2", "ls tests/"]:
            a.t3(at(2), "command_execution", dict(input=cmd, exitCode=1))
            self.assertEqual(a.local, before, cmd)
        a.begin(at(3), "other", "Read", {"file_path": SYNTHETIC_MARKER})
        a.finish(at(4), "other", "ok")
        self.assertEqual(a.local, before)

    def test_ambiguous_attempt_cannot_be_overwritten_by_an_earlier_completion(self):
        a = r.Activity()
        a.begin(at(1), "old", "exec_command", {"cmd": "npm test"})
        a.begin(at(2), "next", "exec_command", {"cmd": "npx vitest run"})
        a.finish(at(3), "next", "failed", exit_result="failed")
        a.finish(at(4), "old", "ok", exit_result="passed")
        self.assertIsNone(a.local)
        for text in ["Exit code: 0", "Process exited with code 1", '{"exitCode":0}']:
            a = r.Activity()
            a.claude(at(1), [{"type": "tool_use", "id": "test", "name": "Bash", "input": {"command": "npm test"}}])
            a.claude(at(2), [{"type": "tool_result", "tool_use_id": "test", "content": text, "is_error": False}],
                     {"stdout": text, "stderr": text})
            self.assertEqual(a.local["result"], "unknown")

    def test_standalone(self):
        # Exactly the one file fetched by install.sh. No local package or helper.
        d = root / "installed"
        d.mkdir()
        single = shutil.copyfile(r.__file__, d / "reporter.py")
        path = d / ".claude/projects/example/session.jsonl"
        add(path, {"timestamp": at(0), "type": "user", "message": {"content": "Job"}},
            {"timestamp": at(1), "type": "assistant", "message": {"id": "m", "content": [
                {"type": "tool_use", "id": "i", "name": "Bash", "input": {"command": "yarn test " + SYNTHETIC_MARKER}}]}},
            {"timestamp": at(2), "type": "user", "message": {"content": [
                {"type": "tool_result", "tool_use_id": "i", "exitCode": 1, "content": SYNTHETIC_MARKER}]}})
        raw = subprocess.check_output([sys.executable, "-I", single, "--once"], env={"HOME": str(d), "PATH": str(d)}, cwd=d)
        self.assertNotIn(SYNTHETIC_MARKER, raw.decode())
        self.assertEqual(json.loads(raw)["jobs"][0]["local"], local("yarn test", 2, "failed"))


class TestShortIds(unittest.TestCase):
    def test_makes_pr_needs_the_command_with_an_option(self):
        for payload in [{"command": "gh pr create --title Ready"},
                        {"command": "gh pr create\n--title Ready"},
                        {"command": "gh pr create \\n --fill"},
                        {"input": "pull_request_create"}]:
            self.assertTrue(r.MAKES_PR.search(json.dumps(payload)), payload)
        for payload in [{"command": "gh pr create"},
                        {"command": "gh pr create Ready please"},
                        {"command": "gh pr create a --title mentioned later"},
                        {"command": "please run gh pr create"}]:
            self.assertFalse(r.MAKES_PR.search(json.dumps(payload)), payload)
        self.assertFalse(r.MAKES_PR.search("gh pr create" + "\\n" * 20000 + "later"))

    def test_short_ids_are_sha256_at_the_existing_length(self):
        old = lambda value: hashlib.sha1(str(value).encode(), usedforsecurity=False).hexdigest()[:20]
        for value in ["request-1", 123, ("thread", 2)]:
            self.assertEqual(r.short(value), hashlib.sha256(str(value).encode()).hexdigest()[:20])
            self.assertEqual(len(r.short(value)), 20)
            self.assertNotEqual(r.short(value), old(value))
            self.assertTrue(r.same_id(value, r.tag(value)))
            # A pre-upgrade ID fails closed: the reporter never derives it from the raw ID.
            self.assertFalse(r.same_id(value, old(value)))
            self.assertFalse(r.same_id(value, r.tag("other")))
        self.assertFalse(hasattr(r, "was"))

    def test_t3_answer_accepts_the_current_id_and_fails_closed_on_the_old_one(self):
        t = object.__new__(r.T3)
        t.rows = lambda *a: [("request-1",)]
        t.asked = lambda thread, rid: [{"question": "Which?", "options": [{"label": "A"}, {"label": "B"}]}]
        self.assertTrue(callable(t.answer("plane", r.tag("request-1"), [{"pick": [1]}])))
        old = hashlib.sha1(b"request-1", usedforsecurity=False).hexdigest()[:20]
        for ask in [old, r.tag("request-2")]:
            with self.assertRaises(r.Refused):
                t.answer("plane", ask, [{"pick": [1]}])

    def test_codex_answer_accepts_the_current_id_and_fails_closed_on_the_old_one(self):
        s = object.__new__(r.Session)
        s.ask = {"id": "call-1", "qs": [{"question": "Which?", "options": [{"label": "A"}, {"label": "B"}]}]}
        s.runs = [{"status": "running"}]
        app = object.__new__(r.Codex)
        app.all, app.read = {"job-1": s}, lambda session, helper=False: None
        self.assertTrue(callable(app.answer("job-1", r.tag("call-1"), [{"pick": [0]}])))
        old = hashlib.sha1(b"call-1", usedforsecurity=False).hexdigest()[:20]
        for ask in [old, r.tag("call-2")]:
            with self.assertRaises(r.Refused):
                app.answer("job-1", ask, [{"pick": [0]}])

    def test_machine_passes_an_answer_on_only_once(self):
        sent = []
        class FakeCodex:
            def answer(self, job, ask, given):
                sent.append((job, ask))
                return lambda: sent.append("sent")
        store, old_store = root / "short-id-answers.json", r.STORE
        r.STORE = str(store)
        self.addCleanup(setattr, r, "STORE", old_store)
        m = object.__new__(r.Machine)
        m.given, m.t3, m.ver, m.apps = {}, None, "before", {"Codex": FakeCodex()}
        answer = {"id": "envelope-1", "job": "codex:job-1", "ask": r.tag("call-1"), "answers": [{"pick": [0]}]}
        self.assertTrue(m.answer(answer)["ok"])
        self.assertTrue(m.answer(answer)["ok"])
        self.assertEqual(sent, [("job-1", r.tag("call-1")), "sent"])
        self.assertEqual(json.loads(store.read_text())["envelope-1"]["ask"], r.tag("call-1"))

    def quota_usage(self):
        spec = importlib.util.spec_from_file_location("usage_for_test", Path(r.__file__).resolve().parent / "usage.py")
        usage = importlib.util.module_from_spec(spec); spec.loader.exec_module(usage)
        return usage

    def test_quota_ids_match_usage_tank_exactly(self):
        usage = self.quota_usage()
        old = lambda text: hashlib.sha1(text.encode(), usedforsecurity=False).hexdigest()[:20]
        new = lambda text: hashlib.sha256(text.encode()).hexdigest()[:20]
        home = root / "quota-home"; home.mkdir()
        (home / ".claude.json").write_text(json.dumps(
            {"cachedUsageUtilization": {"accountUuid": "acct-claude", "fetchedAtMs": 1700000000000,
                                        "utilization": {"limits": [{"kind": "session", "percent": 25}]}}}))
        with patch.dict(os.environ, {"MEISTERMOTO_TANK_ALIASES": str(root / "no-tank-aliases.json")}):
            claude = r.Fuel.claude(str(home), None)
            self.assertEqual(claude["id"], usage.tank("claude", "acct-claude"))
            self.assertEqual(claude["id"], new("claude:acct-claude"))
            self.assertNotEqual(claude["id"], old("claude:acct-claude"))
            self.assertNotIn("acct-claude", json.dumps(claude))
            (home / "auth.json").write_text(json.dumps({"tokens": {"account_id": "acct-codex"}}))
            session = home / "sessions" / "a" / "b" / "c" / "x.jsonl"; session.parent.mkdir(parents=True)
            session.write_text(json.dumps({"timestamp": "2027-01-01T00:00:00Z", "payload": {"type": "token_count",
                "rate_limits": {"limit_id": "codex", "primary": {"window_minutes": 300, "used_percent": 10, "resets_at": 1700000000}}}}, separators=(",", ":")) + "\n")
            codex = r.Fuel.codex(str(home), None)
            self.assertEqual(codex["id"], usage.tank("codex", "acct-codex"))
            self.assertEqual(codex["id"], new("codex:acct-codex"))
            self.assertNotEqual(codex["id"], old("codex:acct-codex"))
            self.assertNotIn("acct-codex", json.dumps(codex))
        fake = home / "fake-agy"; fake.write_text("#!/bin/sh\nprintf '%s' '{\"command\":{\"data\":{\"groups\":[{\"name\":\"Gemini models\",\"buckets\":[{\"id\":\"b1\",\"window\":\"5h\",\"remaining_fraction\":0.5}]}]}}}'\n")
        fake.chmod(0o755)
        fuel = object.__new__(r.Fuel); fuel.AGY = str(fake)
        fuel.ask()
        self.assertEqual(fuel.agy["id"], old("antigravity:" + socket.gethostname()))
        self.assertEqual(fuel.agy["id"], r.stable("antigravity:" + socket.gethostname()))

    def test_quota_ids_use_synthetic_alias_mapping(self):
        usage = self.quota_usage()
        new = lambda text: hashlib.sha256(text.encode()).hexdigest()[:20]
        established = {"claude": "c" * 20, "codex": "d" * 20}
        aliases = {new("claude:acct-claude"): established["claude"], new("codex:acct-codex"): established["codex"]}
        path = root / "tank-aliases.json"; path.write_text(json.dumps(aliases))
        self.assertNotIn(b"acct-", path.read_bytes())
        home = root / "quota-alias-home"; home.mkdir()
        (home / ".claude.json").write_text(json.dumps(
            {"cachedUsageUtilization": {"accountUuid": "acct-claude", "fetchedAtMs": 1700000000000,
                                        "utilization": {"limits": [{"kind": "session", "percent": 25}]}}}))
        (home / "auth.json").write_text(json.dumps({"tokens": {"account_id": "acct-codex"}}))
        session = home / "sessions" / "a" / "b" / "c" / "x.jsonl"; session.parent.mkdir(parents=True)
        session.write_text(json.dumps({"timestamp": "2027-01-01T00:00:00Z", "payload": {"type": "token_count",
            "rate_limits": {"limit_id": "codex", "primary": {"window_minutes": 300, "used_percent": 10, "resets_at": 1700000000}}}}, separators=(",", ":")) + "\n")
        with patch.dict(os.environ, {"MEISTERMOTO_TANK_ALIASES": str(path)}):
            self.assertEqual(r.Fuel.claude(str(home), None)["id"], established["claude"])
            self.assertEqual(usage.tank("claude", "acct-claude"), established["claude"])
            self.assertEqual(r.Fuel.codex(str(home), None)["id"], established["codex"])
            self.assertEqual(usage.tank("codex", "acct-codex"), established["codex"])

    def test_quota_alias_mapping_rejects_invalid_and_non_injective(self):
        usage = self.quota_usage()
        new = lambda text: hashlib.sha256(text.encode()).hexdigest()[:20]
        cases = ["not json", json.dumps(["x"]), json.dumps({new("claude:acct-claude"): "A" * 20}),
                 json.dumps({new("claude:acct-claude"): "abc"}),
                 json.dumps({new("claude:acct-claude"): "a" * 20, new("codex:acct-codex"): "a" * 20})]
        for i, text in enumerate(cases):
            path = root / ("bad-tank-aliases-%d.json" % i); path.write_text(text)
            with patch.dict(os.environ, {"MEISTERMOTO_TANK_ALIASES": str(path)}):
                with self.assertRaises(ValueError, msg=text):
                    usage.tank("claude", "acct-claude")
                with self.assertRaises(ValueError, msg=text):
                    r.mapped_tank_id("claude", "acct-claude")

    def test_persisted_luggage_notes_survive_with_established_key_and_identity(self):
        old = lambda value: hashlib.sha1(str(value).encode(), usedforsecurity=False).hexdigest()[:20]
        job = {"id": "job-1", "runs": [{"n": 2, "started": "2027-01-01T00:00:00Z", "status": "completed"}]}
        self.assertEqual(r.Luggage.key(job), old(("job-1", 2, "2027-01-01T00:00:00Z")))
        repo = Path(r.__file__).resolve().parent
        stat = (repo / ".git").lstat()
        self.assertEqual(r.Luggage.identity(str(repo)), old((stat.st_dev, stat.st_ino)))
        store, old_store = root / "luggage-answers.json", r.STORE
        r.STORE = str(store); self.addCleanup(setattr, r, "STORE", old_store)
        note = {"paths": ["mine"], "branch": "change", "identity": old((stat.st_dev, stat.st_ino)),
                "match": old(("change", ["mine"], [], None)), "alone": True}
        (root / "luggage-answers.json.luggage.json").write_text(json.dumps({r.Luggage.key(job): {str(repo): note}}))
        loaded = r.Luggage()
        self.assertEqual(loaded.notes[r.Luggage.key(job)][str(repo)], note)
        self.assertEqual(loaded.notes[r.Luggage.key(job)][str(repo)]["identity"], r.Luggage.identity(str(repo)))

    def test_cleanup_group_matches_a_persisted_batch_without_relaunching(self):
        old = lambda value: hashlib.sha1(str(value).encode(), usedforsecurity=False).hexdigest()[:20]
        batch = "123e4567-e89b-12d3-a456-426614174000"
        group = old((batch.lower(), "project-1"))
        self.assertEqual(r.stable((batch.lower(), "project-1")), group)
        self.assertNotEqual(r.short((batch.lower(), "project-1")), group)
        i, expires = "123e4567-e89b-12d3-a456-426614174001", int(time.time() * 1000) + 3600000
        db = sqlite3.connect(":memory:"); self.addCleanup(db.close)
        db.execute("create table launches(id text primary key collate nocase, token text, batch text, until integer, state text, url text)")
        db.execute("insert into launches values ('other', 'old-token', ?, ?, 'done', null)", (group, expires))
        cleanup = object.__new__(r.Cleanup)
        job = {"id": "job-1", "_project": "project-1"}
        cleanup.active = {i: ({"id": i, "job": "job-1", "batch": batch, "token": "new-token", "expires": expires},
                                (job, str(root), {}, time.time(), None))}
        launched = []
        cleanup.verify = lambda targets: {x: object() for x in targets}
        cleanup.launch = lambda live: launched.append(live) or ("done", "https://example.invalid/pr")
        answers = {i: {"id": i, "state": "failed"}}
        cleanup.dispatch(db, answers)
        self.assertEqual(launched, [])
        self.assertEqual(answers[i]["state"], "failed")

    def machine(self, name, **attrs):
        store, old_store = root / name, r.STORE
        r.STORE = str(store)
        self.addCleanup(setattr, r, "STORE", old_store)
        m = object.__new__(r.Machine)
        m.given, m.t3, m.ver, m.apps = {}, None, "before", {}
        for k, v in attrs.items(): setattr(m, k, v)
        return m

    def test_uncertain_delivery_allows_only_an_explicit_retry(self):
        calls = []
        def send():
            calls.append(1)
            if len(calls) == 1: raise TimeoutError("synthetic timeout")
        send.key, send.forms = "t3:job:q", ("q",)
        m = self.machine("retry.json", t3=type("Stub", (), {"answer": lambda *args: send})())
        results = [m.answer(dict(id=i, job="job", ask="q", answers=[]))["ok"] for i in ("a", "a", "b", "b", "c")]
        self.assertEqual(results, [False, False, True, True, True])
        self.assertEqual(len(calls), 2)

    def test_codex_old_envelope_fails_closed_and_the_fresh_one_sends_once(self):
        old = hashlib.sha1(b"call-1", usedforsecurity=False).hexdigest()[:20]
        for n, order in enumerate([(old, r.tag("call-1")), (r.tag("call-1"), old)]):
            calls = []
            class FakeWire:
                def __init__(self, path): self.path = path
                def call(self, method, params): calls.append((method, params))
            s = object.__new__(r.Session)
            s.ask = {"id": "call-1", "qs": [{"question": "Which?", "options": [{"label": "A"}, {"label": "B"}]}]}
            s.runs, s.turn, s.root = [{"status": "running"}], "turn-1", str(root)
            app = object.__new__(r.Codex)
            app.all, app.read = {"job-1": s}, lambda session, helper=False: None
            m = self.machine(f"once-codex-{n}.json", apps={"Codex": app})
            with patch.object(r, "Wire", FakeWire):
                results = [m.answer({"id": f"env-{i}", "job": "codex:job-1", "ask": ask,
                                     "answers": [{"pick": [i]}]})["ok"] for i, ask in enumerate(order)]
            # The old ID is never delivered; the fresh ID is delivered exactly once, so a
            # retry after the failed old envelope cannot double-deliver.
            self.assertEqual(results, [ask == r.tag("call-1") for ask in order])
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0][0], "turn/steer")

    def test_t3_old_envelope_fails_closed_and_the_fresh_one_sends_once(self):
        old_id = hashlib.sha1(b"request-1", usedforsecurity=False).hexdigest()[:20]
        for n, order in enumerate([(old_id, r.tag("request-1")), (r.tag("request-1"), old_id)]):
            log = root / f"t3-sends-{n}.log"
            cli = root / f"fake-t3-once-{n}"
            cli.write_text(f"#!{sys.executable}\nimport sys\nopen({str(log)!r}, 'a').write(sys.stdin.read() + chr(10))\n")
            cli.chmod(0o755)
            old_bin, r.T3BIN = r.T3BIN, str(cli)
            self.addCleanup(setattr, r, "T3BIN", old_bin)
            t = object.__new__(r.T3)
            t.rows = lambda *a: [("request-1",)]
            t.asked = lambda thread, rid: [{"question": "Which?", "options": [{"label": "A"}, {"label": "B"}]}]
            m = self.machine(f"once-t3-{n}.json", t3=t)
            results = [m.answer({"id": f"env-{i}", "job": "plane", "ask": ask,
                                 "answers": [{"pick": [i]}]})["ok"] for i, ask in enumerate(order)]
            self.assertEqual(results, [ask == r.tag("request-1") for ask in order])
            self.assertEqual(log.read_text().splitlines(), ["B" if order[0] == old_id else "A"])

    def test_t3_job_sends_only_the_current_question_id(self):
        f = fixtures["TestCrew"]("test_t3_waits")
        self.addCleanup(f.doCleanups)
        f.t3()
        f.db.execute(f"insert into {r.T}runtime_requests values (?,?,?,?,?)", ("plane", "request-1", "user_input", at(1), "pending"))
        f.item(2, "user_input_request", requestId="request-1",
               questions=[{"question": "Which?", "options": [{"label": "A"}]}])
        job = next(j for j in f.tower.report()["jobs"] if j["id"] == "plane")
        self.assertEqual(job["ask"]["id"], r.tag("request-1"))
        self.assertNotIn("_askwas", job)
        sent = json.dumps(r.Work().add([job]))
        old = hashlib.sha1(b"request-1", usedforsecurity=False).hexdigest()[:20]
        self.assertNotIn(old, sent)

    def test_session_job_sends_only_the_current_question_id(self):
        s = object.__new__(r.Session)
        s.runs = [{"n": 1, "status": "running", "started": at(0), "done": None, "model": None}]
        s.ask = {"id": "call-1", "since": at(1), "qs": [{"question": "Which?", "options": [{"label": "A"}]}], "why": None}
        s.title = s.first = s.repo = s.model = s.native = None
        s.cwd, s.prs, s.heads, s.wrote, s.turn_wrote = "", set(), set(), set(), set()
        j = s.job("codex:job-1", at(-1))
        self.assertEqual(j["ask"]["id"], r.tag("call-1"))
        self.assertNotIn("_askwas", j)
        old = hashlib.sha1(b"call-1", usedforsecurity=False).hexdigest()[:20]
        self.assertNotIn(old, json.dumps(r.Work().add([j])))


if __name__ == "__main__":
    unittest.main(verbosity=2)
