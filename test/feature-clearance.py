"""Exercise the reporter against private synthetic records, including a single-file install."""
import json, runpy, shutil, subprocess, sys, unittest
from pathlib import Path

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


if __name__ == "__main__":
    unittest.main(verbosity=2)
