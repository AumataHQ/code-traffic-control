"""Synthetic T3 projections, Claude notes and Codex rollouts. Never use the machine's records.

SYNTHETIC_MARKER is a harmless canary value used only to exercise privacy filtering;
it is not a credential or private data."""
import json, os, sqlite3, sys, tempfile, time, unittest
from pathlib import Path

home = tempfile.TemporaryDirectory(prefix="crew-")
root = Path(home.name)
os.environ.update(HOME=home.name, T3CODE_HOME=home.name, MEISTERMOTO_T3_DB=str(root / "t3.sqlite"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import reporter as r

SYNTHETIC_MARKER = "synthetic-privacy-canary-crew"  # Synthetic test marker, not a credential.
base = time.time() - 3600
def at(n): return r.iso(base + n)
def add(path, *items):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a") as f:
        for item in items: f.write(json.dumps(item, separators=(",", ":")) + "\n")


class TestCrew(unittest.TestCase):
    def t3(self):
        # Column and payload shapes used by T3 0.1.19-nightly.20261231.7071.
        r.DB = str(root / (self.id() + ".sqlite"))
        db = self.db = sqlite3.connect(r.DB, isolation_level=None)
        self.addCleanup(db.close)
        t = r.T
        db.executescript(f"""
            create table projection_projects(project_id,title,workspace_root);
            create table {t}threads(thread_id,project_id,title,updated_at,payload_json,deleted_at);
            create table {t}runs(thread_id,ordinal,status,requested_at,completed_at,payload_json,run_id);
            create table {t}runtime_requests(thread_id,runtime_request_id,kind,created_at,status);
            create table {t}turn_items(thread_id,type,updated_at,payload_json,status,run_id,node_id,parent_item_id,turn_item_id primary key);
            create table {t}nodes(thread_id,node_id primary key,parent_node_id);
            create table {t}subagents(thread_id,child_thread_id,subagent_id,status,updated_at,payload_json,run_id,parent_node_id,started_at);
        """)
        for th in ("plane", "other"):
            meta = {"lineage": {"parentThreadId": "plane", "relationshipToParent": "subagent"}} if th == "other" else {}
            db.execute(f"insert into {t}threads values(?,?,?,?,?,null)", (th, "p", "A job", at(2), json.dumps(meta)))
            self.run_row(th, 1, 0)
        self.tower = r.T3()
        self.addCleanup(self.tower.con.close)

    def run_row(self, th, n, start):
        self.db.execute(f"insert into {r.T}runs values(?,?,?,?,null,?,?)", (th, n, "running", at(start),
            json.dumps({"requestedAt": at(start), "startedAt": at(start)}), th + str(n)))

    def child(self, sub, target, status="running", parent="root-node", th="plane", **p):
        self.db.execute(f"insert into {r.T}subagents values(?,?,?,?,?,?,?,?,?)",
                        (th, target, sub, status, at(10), json.dumps(dict(prompt=SYNTHETIC_MARKER, **p)), th+"1", parent, at(1)))

    def item(self, n, kind="command_execution", th="plane", status="completed", run="plane1", node=None, parent=None, name=None, **p):
        if kind == "command_execution":
            p.setdefault("input", "npm test " + SYNTHETIC_MARKER)
            p.setdefault("exitCode", 1)
            p.setdefault("output", SYNTHETIC_MARKER)
        p["status"] = status
        return self.db.execute(f"insert into {r.T}turn_items values(?,?,?,?,?,?,?,?,?)",
            (th, kind, at(n), json.dumps(p), status, run, node, parent, name)).lastrowid

    def jobs(self):
        local = self.tower.report()["jobs"]
        clean = r.Work().add(local)
        self.assertNotIn(SYNTHETIC_MARKER, json.dumps(clean))
        self.assertNotIn("_turn_wrote", json.dumps(clean))
        self.assertEqual(len(clean), 2)
        return {j["id"]: j for j in local}

    def test_t3(self):
        self.t3()
        self.child("a", "inside", "waiting", role="review")
        self.child("b", "more", parent="a", role=SYNTHETIC_MARKER)
        self.child("c", "other")  # already has its own flight
        self.child("d", "done", "completed")
        self.item(1, "subagent", node="a", name="item-a")
        self.item(1, "dynamic_tool", status="running", node="wait-node", parent="item-a",
                  toolName="mcp__t3_code_direct.t3_thread_wait", input={"threadId": "more"})
        self.item(-1, th="more", run=None)
        self.item(2, th="more", run=None)
        self.item(3, th="more", run=None)
        def member(status):
            return next(m for m in self.jobs()["plane"]["crew"]["members"] if m["status"] == status)
        j = self.jobs()["plane"]
        self.assertEqual(j["helpers"], 2)
        a, b = member("waiting"), member("working")
        self.assertEqual((a["role"], b["parent"], a["waiting"]), ("review", a["id"], b["id"]))
        self.assertEqual(member("done")["status"], "done")
        self.assertNotIn("waiting", j["crew"])
        self.assertNotIn("repeat", b)
        row = self.item(3, th="more", run=None)
        b = member("working")
        self.assertEqual((b["activity"], b["repeat"], b["at"]), ("test", 3, r.Activity.stamp(at(3))))
        self.assertEqual(member("working"), b)
        self.db.execute(f"update {r.T}turn_items set updated_at=? where rowid=?", (at(4), row))
        self.assertEqual(member("working")["repeat"], 3)
        self.item(5, "file_change", th="more", run=None)
        self.item(6, th="more", run=None)
        self.assertNotIn("repeat", member("working"))
        self.db.execute(f"update {r.T}subagents set status='completed' where subagent_id='b'")
        self.assertNotIn("waiting", member("waiting"))
        self.assertEqual(self.jobs()["plane"]["helpers"], 1)
        self.db.execute(f"drop table {r.T}subagents")
        self.assertEqual(self.jobs()["plane"]["helpers"], 0)
        for n in range(100): self.item(10+n)
        self.assertEqual(self.jobs()["plane"]["crew"]["repeat"], 64)
        self.item(111, exitCode=0)
        self.assertNotIn("repeat", self.jobs()["plane"]["crew"])

    def test_t3_waits(self):
        self.t3()
        self.child("a", "inside")
        self.child("c", "other")
        self.child("nested", "more", th="inside")
        self.db.execute(f"insert into {r.T}nodes values('plane','tool-node','a')")
        self.item(1, node="tool-node", input="npm test | tail -40")
        self.item(1, "dynamic_tool", status="waiting", toolName="t3_thread_wait", input={"threadId": "inside"})
        c = self.jobs()["plane"]["crew"]
        a, b = c["members"]
        self.assertEqual((c["waiting"], a["activity"], b["parent"]), (a["id"], "test", a["id"]))
        self.assertNotIn("activity", c)
        self.item(2, "dynamic_tool", status="running", toolName="t3_code_direct.t3_thread_wait", input={"threadId": "other"})
        self.assertNotIn("waiting", self.jobs()["plane"]["crew"])
        self.assertNotIn("awaited", self.jobs()["other"].get("crew", {}))
        self.db.execute(f"delete from {r.T}turn_items where updated_at=? and type='dynamic_tool'", (at(1),))
        self.assertTrue(self.jobs()["other"]["crew"]["awaited"])
        self.item(4, input="git status")
        self.db.execute(f"update {r.T}turn_items set status='completed' where type='dynamic_tool'")
        self.assertNotIn("awaited", self.jobs()["other"].get("crew", {}))
        for n, (mode, result, active) in enumerate([
            ("async", {"childThreadId": "other"}, False),
            ("wait", {}, False),
            ("wait", {"taskId": "c", "waitTimedOut": True}, False),
            ("wait", {"taskId": "c", "childThreadId": "unrelated"}, False),
            ("wait", {"taskId": "c"}, True),
            ("wait", {"childThreadId": "other"}, True)
        ], 5):
            self.item(n, "dynamic_tool", status="running", toolName="mcp__t3_code_direct__delegate_task",
                      input={"task": SYNTHETIC_MARKER, "mode": mode}, output=[{"type": "inputText", "text": json.dumps(result)}])
            self.assertEqual(self.jobs()["other"].get("crew", {}).get("awaited", False), active)
            self.db.execute(f"update {r.T}turn_items set status='completed',updated_at=? where status='running'", (at(n),))
            self.assertNotIn("awaited", self.jobs()["other"].get("crew", {}))
        self.item(12, "dynamic_tool", status="running", toolName="t3_thread_wait",
                  input={"threadId": "other", "runId": "other1"})
        self.assertTrue(self.jobs()["other"]["crew"]["awaited"])
        self.db.execute(f"update {r.T}runs set status='completed',completed_at=? where thread_id='other'", (at(13),))
        self.run_row("other", 2, 14)
        self.assertNotIn("awaited", self.jobs()["other"].get("crew", {}))

    def test_t3_subagent_proof(self):
        self.t3()
        self.item(1, "dynamic_tool", status="running", toolName="t3_thread_wait", input={"threadId": "other"})
        for relationship, side, top, expected in [
            ("fork", False, False, False), (None, False, False, False),
            ("subagent", True, False, False), ("subagent", False, True, False), ("subagent", False, False, True)
        ]:
            lineage = {"parentThreadId": "plane", "sideChat": side}
            if relationship: lineage["relationshipToParent"] = relationship
            self.db.execute(f"update {r.T}threads set payload_json=? where thread_id='other'",
                            (json.dumps({"lineage": lineage, "sideChat": top}),))
            child = self.jobs()["other"]
            self.assertEqual(child["parent"], "plane")
            self.assertIs(child["subagent"], expected)
            self.assertIs(child.get("crew", {}).get("awaited", False), expected)

    def test_t3_paths_and_polls(self):
        self.t3()
        self.item(1, "file_change", fileName="old.py")
        self.item(2, "file_change", fileName="same.py")
        self.assertEqual(self.jobs()["plane"]["_turn_wrote"], {"old.py", "same.py"})
        self.db.execute(f"update {r.T}runs set status='completed',completed_at=? where thread_id='plane'", (at(3),))
        self.assertEqual(self.jobs()["plane"]["_turn_wrote"], {"old.py", "same.py"})
        self.run_row("plane", 2, 4)
        self.item(6, "file_change", run="plane1", fileName="late.py")  # previous run, later timestamp
        self.assertEqual(self.jobs()["plane"]["_turn_wrote"], set())
        self.item(5, "file_change", run="plane2", changes=[{"path": "same.py"}, {"path": "new.py"}])
        self.db.execute(f"update {r.T}threads set updated_at=?", (at(70),))
        j = self.jobs()["plane"]
        self.assertEqual(j["_turn_wrote"], {"same.py", "new.py"})
        self.assertEqual(j["_wrote"], {"old.py", "same.py", "late.py", "new.py"})
        for n in range(3):
            self.item(7+n, input="npm test | tail -40", run="plane2")
            self.item(7+n, input="gh pr checks 22", run="plane2")
        c = self.jobs()["plane"]["crew"]
        self.assertEqual((c["activity"], c["repeat"]), ("test", 3))
        self.item(10, input="sed -i s/a/b/ src && git status", exitCode=0, run="plane2")
        self.assertNotIn("repeat", self.jobs()["plane"]["crew"])
        self.item(11, input="npm test | tail -40", run="plane2")
        self.assertNotIn("repeat", self.jobs()["plane"]["crew"])

    def test_t3_queued_followup(self):
        self.t3()
        self.child("a", "inside", "completed")
        self.child("c", "other")
        self.item(1, "file_change", fileName="new.py")
        for n in range(2, 5):
            self.item(n, input="/bin/bash -lc 'npm test'")
            self.item(n, input="cd /repo && gh pr checks 22 2>&1")
        self.item(5, "dynamic_tool", status="running", toolName="t3_thread_wait", input={"threadId": "other", "runId": "other1"})
        before = self.jobs()
        for th in ("plane", "other"):
            self.db.execute(f"insert into {r.T}runs values(?,2,'queued',?,null,?,?)",
                            (th, at(20), json.dumps({"requestedAt": at(20)}), th + "2"))
        after = self.jobs()
        for th in before:
            self.assertEqual(after[th]["crew"], before[th]["crew"])
            self.assertEqual([a["n"] for a in after[th]["runs"]], [1, 2])
            self.assertEqual(r.current_run(after[th]["runs"])["n"], 1)
        self.assertEqual(after["plane"]["_turn_wrote"], {"new.py"})
        self.assertTrue(after["other"]["crew"]["awaited"])
        c = after["plane"]["crew"]
        self.assertEqual((c["activity"], c["repeat"], c["members"][0]["status"]), ("test", 3, "done"))
        self.db.execute(f"update {r.T}runs set status='completed' where run_id='plane1'")
        self.item(21, "dynamic_tool", run="plane2", status="running", toolName="t3_thread_wait", input={"threadId": "other"})
        queued = self.jobs()
        self.assertEqual(r.current_run(queued["plane"]["runs"])["n"], 2)
        self.assertNotIn("crew", queued["plane"])
        self.assertEqual(queued["plane"]["_turn_wrote"], set())
        self.assertNotIn("awaited", queued["other"].get("crew", {}))

    def test_t3_followups_that_never_started(self):
        self.t3()
        self.child("a", "inside")
        self.item(1, "file_change", fileName="written.py")
        def followup(n, status):
            end = at(n + 1) if status in r.OVER else None
            self.db.execute(f"insert into {r.T}runs values('plane',?,?,?,?,?,?)",
                (n, status, at(n), end, json.dumps({"requestedAt": at(n), "completedAt": end}), "plane" + str(n)))
        followup(2, "cancelled")
        followup(3, "failed")
        live = self.jobs()["plane"]
        self.assertEqual([x["n"] for x in live["runs"]], [1])
        self.assertEqual(live["crew"]["activity"], "edit")
        self.assertEqual(live["_wrote"], {"written.py"})
        self.assertEqual(live["_turn_wrote"], {"written.py"})
        self.db.execute(f"update {r.T}runs set status='completed',completed_at=? where run_id='plane1'", (at(5),))
        done = self.jobs()["plane"]
        self.assertEqual([x["n"] for x in done["runs"]], [1, 2, 3])
        self.assertEqual(r.current_run(done["runs"])["n"], 1)
        self.assertEqual(done["_turn_wrote"], {"written.py"})
        self.assertNotIn("crew", done)
        followup(4, "queued")
        followup(5, "cancelled")
        pending = self.jobs()["plane"]
        self.assertEqual(r.current_run(pending["runs"])["n"], 4)
        self.assertEqual(pending["_turn_wrote"], set())
        self.db.execute(f"update {r.T}runs set status='failed',payload_json=? where run_id='plane4'",
                        (json.dumps({"requestedAt": at(4), "startedAt": at(6), "completedAt": at(8)}),))
        self.item(7, "file_change", run="plane4", fileName="later.py")
        later = self.jobs()["plane"]
        self.assertEqual(r.current_run(later["runs"])["n"], 4)
        self.assertEqual(later["_turn_wrote"], {"later.py"})
        self.assertEqual(r.current_run(later["runs"][1:3])["n"], 3)

    def test_claude(self):
        parent = root / ".claude/projects/p/study.jsonl"
        status = root / ".claude/sessions/1.json"
        status.parent.mkdir(parents=True)
        status.write_text(json.dumps({"pid": os.getpid(), "sessionId": "study", "status": "busy"}))
        def part(n, k, *parts):
            return {"timestamp": at(n), "type": k, "message": {"id": str(n), "content": list(parts)}}
        def call(n, name, **args):
            return part(n, "assistant", {"type": "tool_use", "id": str(n), "name": name, "input": args})
        def result(n, failed=True):
            return part(n, "user", {"type": "tool_result", "tool_use_id": str(n), "is_error": failed, "content": SYNTHETIC_MARKER})
        add(parent, part(0, "user", {"type": "text", "text": "A job"}), call(1, "TaskOutput", task_id="one", block=True))
        def helper(i, **meta):
            path = parent.with_suffix("") / f"subagents/agent-{i}.jsonl"
            add(path, part(1, "user", {"type": "text", "text": SYNTHETIC_MARKER}))
            path.with_suffix(".meta.json").write_text(json.dumps({"description": SYNTHETIC_MARKER, **meta}))
            return path
        h = helper("one", agentType="Explore")
        helper("two", parentAgentId="one", agentType=SYNTHETIC_MARKER)
        app = r.Claude()
        def look():
            jobs = r.Work().add(app.jobs(at(-100)))
            self.assertNotIn(SYNTHETIC_MARKER, json.dumps(jobs))
            return jobs[0]["crew"]
        for n in range(2, 5): add(h, call(n, "Bash", command="npm test " + SYNTHETIC_MARKER), result(n))
        c = look()
        a, b = c["members"]
        self.assertEqual((c["waiting"], b["parent"], a["role"], a["repeat"]), (a["id"], a["id"], "explore", 3))
        self.assertNotIn("activity", b)
        add(parent, call(20, "Bash", command=SYNTHETIC_MARKER), result(20, False))
        c = look()
        self.assertEqual((c["activity"], c["waiting"]), ("command", a["id"]))
        for n in range(5, 10): add(h, call(n, "Bash", command="gh pr checks"), result(n))
        self.assertEqual(look(), c)
        add(h, call(10, "Edit", file_path=SYNTHETIC_MARKER, new_string=SYNTHETIC_MARKER), result(10, False))
        self.assertNotIn("repeat", look()["members"][0])
        add(parent, result(1, False))
        self.assertNotIn("waiting", look())
        h.write_text("")  # truncated file
        self.assertNotIn("activity", look()["members"][0])
        add(h, {"type": "user", "message": {"content": SYNTHETIC_MARKER * 40000}}, call(12, "Read", file_path=SYNTHETIC_MARKER), result(12, False))
        self.assertEqual(look()["members"][0]["activity"], "read")
        for i in range(35): helper(str(i), finished=True)
        members = look()["members"]
        self.assertEqual((len(members), members[0]["activity"]), (32, "read"))
        self.assertEqual(len(app.all[str(parent)].children), 32)
        add(parent, call(21, "TaskOutput", task_id="one", block=True), call(22, "Edit", file_path="old.py"))
        self.assertEqual(app.jobs(at(-100))[0]["_turn_wrote"], {"old.py"})
        add(parent, part(23, "user", {"type": "text", "text": "[Request interrupted by user]"}),
            part(24, "user", {"type": "text", "text": "Next job"}), call(25, "Write", file_path="new.py"))
        j = app.jobs(at(-100))[0]
        self.assertEqual((j["_wrote"], j["_turn_wrote"]), ({"old.py", "new.py"}, {"new.py"}))
        self.assertNotIn("waiting", look())

    def test_codex(self):
        path = root / ".codex"
        path.mkdir()
        db = sqlite3.connect(path / "state_5.sqlite", isolation_level=None)
        self.addCleanup(db.close)
        db.execute("create table threads(id,rollout_path,name,title,model,cwd,git_origin_url,git_branch,updated_at,thread_source,source,originator)")
        def ev(n, k, **data): return {"timestamp": at(n), "payload": {"type": k, **data}}
        def make(i, parent=None):
            f = path / (i + ".jsonl")
            src = json.dumps({"subagent": {"thread_spawn": {"parent_thread_id": parent}}}) if parent else "vscode"
            db.execute("insert into threads values(?,?,?,?,?,?,?,?,?,?,?,?)", (i, str(f), "", SYNTHETIC_MARKER if parent else "A job", "codex", home.name, "", "", time.time(), "subagent" if parent else "user", src, "Codex"))
            add(f, ev(0, "task_started"))
            return f
        lead, h, sub = make("p"), make("h", "p"), make("b", "h")
        app = r.Codex()
        def look():
            jobs = r.Work().add(app.jobs(at(-100)))
            self.assertNotIn(SYNTHETIC_MARKER, json.dumps(jobs))
            self.assertEqual(len(jobs), 1)
            return jobs[0]
        add(lead, ev(1, "function_call", call_id="wait", name="wait_agent", arguments='{"ids":["h"]}'))
        add(h, ev(2, "collab_waiting_begin", receiver_thread_ids=["b"]))
        def fail(n, cmd=SYNTHETIC_MARKER):
            add(sub, ev(n, "function_call", name="exec_command", call_id=str(n), arguments=json.dumps({"cmd": cmd})),
                ev(n, "function_call_output", call_id=str(n), output="Wall time: 1 second\nProcess exited with code 1\nOutput:\n" + SYNTHETIC_MARKER))
        for n in range(3, 6): fail(n)
        c = look()["crew"]
        a, b = c["members"]
        self.assertEqual((c["waiting"], a["waiting"], b["parent"], b["repeat"]), (a["id"], b["id"], a["id"], 3))
        self.assertEqual(look()["crew"], c)
        add(lead, ev(6, "function_call_output", call_id="wait", output=SYNTHETIC_MARKER))
        add(h, ev(6, "collab_waiting_end"))
        add(sub, ev(7, "patch_apply_end", success=True, changes={SYNTHETIC_MARKER: SYNTHETIC_MARKER}))
        c = look()["crew"]
        self.assertNotIn("waiting", c)
        self.assertNotIn("waiting", c["members"][0])
        self.assertEqual(c["members"][1]["activity"], "edit")
        fail(8)
        self.assertNotIn("repeat", look()["crew"]["members"][1])
        add(sub, ev(9, "task_complete"))
        self.assertEqual(look()["helpers"], 1)
        self.assertEqual(look()["crew"]["members"][1]["status"], "done")
        add(lead, ev(10, "task_complete"), ev(11, "task_started"))
        self.assertEqual(len(look()["crew"]["members"]), 1)
        add(lead, ev(12, "function_call", name="wait_agent", arguments='{"targets":["h"]}', call_id="wait2"),
            ev(13, "item_completed", item={"type": "FileChange", "changes": {"old.py": {}}}))
        self.assertEqual(look()["crew"]["waiting"], 1)
        self.assertEqual(app.jobs(at(-100))[0]["_turn_wrote"], {"old.py"})
        add(lead, ev(14, "task_complete"), ev(15, "task_started"),
            ev(16, "item_completed", item={"type": "FileChange", "changes": {"new.py": {}}}),
            ev(17, "patch_apply_end", success=True, changes={"patch.py": {}}))
        j = app.jobs(at(-100))[0]
        self.assertEqual((j["_wrote"], j["_turn_wrote"]), ({"old.py", "new.py"}, {"new.py", "patch.py"}))
        self.assertNotIn("waiting", look()["crew"])
        self.assertNotIn("_turn_wrote", look())

    def test_codex_results(self):
        a = r.Activity()
        def start(i):
            a.codex(at(i), {"type": "function_call", "call_id": i, "name": "exec_command", "arguments": json.dumps({"cmd": "npm test " + SYNTHETIC_MARKER})})
        def finish(i, output):
            a.codex(at(50), {"type": "function_call_output", "call_id": i, "output": output})
        for i, output in enumerate(("Exit code: 1\nWall time: 1 second\nOutput:\n" + SYNTHETIC_MARKER,
                {"metadata": {"exit_code": 1}, "output": SYNTHETIC_MARKER},
                json.dumps({"metadata": {"exit_code": 1}, "output": SYNTHETIC_MARKER}))):
            start(i)
            finish(i, output)
        self.assertEqual(a.last["repeat"], 3)
        for i in range(3, 6):
            start(i)
            finish(i, "Chunk ID: a123\nWall time: 1 second\nProcess running with session ID 12345\nOutput:\n" + SYNTHETIC_MARKER)
            self.assertEqual(a.last["outcome"], "running")
            for j in range(2):
                token = f"poll-{i}-{j}"
                a.codex(at(10), {"type": "function_call", "name": "write_stdin", "arguments": '{"session_id":12345,"chars":""}', "call_id": token})
                finish(token, "Process running with session ID 12345" if j == 0 else "Process exited with code 1")
            self.assertEqual(a.last["repeat"], i + 1)
            a.codex(at(50), {"type": "exec_command_end", "call_id": i, "command": "npm test " + SYNTHETIC_MARKER, "exit_code": 1})
            self.assertEqual(a.last["repeat"], i + 1)
        start(6)
        finish(6, "Process running with session ID 456")
        a.codex(at(55), {"type": "exec_command_end", "call_id": 6, "exit_code": 1})
        self.assertEqual(a.last["repeat"], 7)
        start(7)
        finish(7, "Process running with session ID 789")
        a.codex(at(56), {"type": "exec_command_end", "session_id": 789, "exit_code": 1})
        self.assertEqual(a.last["repeat"], 8)
        start(8)
        finish(8, "Exit code: 0\nOutput:\nExit code: 1")
        self.assertEqual(a.last["outcome"], "ok")
        self.assertNotIn("repeat", a.last)
        self.assertNotIn(SYNTHETIC_MARKER, str(vars(a)))

    def test_ancestors(self):
        a = r.Activity()
        job = {"runs": [{"status": "running"}]}
        members = [("child", "parent", "working", "test", a)]
        members += [(i, None, "working", None, a) for i in range(40)]
        members.append(("parent", None, "done", "review", a))
        r.crew(job, a, members)
        c = job["crew"]["members"]
        self.assertEqual((job["helpers"], len(c)), (41, 32))
        self.assertEqual((c[0]["role"], c[1]["role"], c[1]["parent"]), ("review", "test", c[0]["id"]))
        r.crew(job, a, members[:-1])
        self.assertFalse(any(m.get("role") == "test" for m in job["crew"]["members"]))

    def test_codex_background_and_patches(self):
        a = r.Activity()
        a.codex(at(1), {"type": "function_call", "name": "exec_command", "call_id": "bg", "arguments": {"cmd": "dev server"}})
        a.codex(at(2), {"type": "function_call_output", "call_id": "bg", "output": "Process running with session ID 777"})
        for i in range(3):
            a.codex(at(3), {"type": "function_call", "name": "exec_command", "call_id": i, "arguments": {"cmd": "npm test"}})
            a.codex(at(4), {"type": "function_call_output", "call_id": i, "output": "Exit code: 1"})
        self.assertEqual(a.last["repeat"], 3)
        a.codex(at(5), {"type": "exec_command_end", "call_id": "bg", "exit_code": 0})
        self.assertNotIn("repeat", a.last)
        for i in range(3):
            c = "patch-" + str(i)
            a.codex(at(6), {"type": "custom_tool_call", "name": "apply_patch", "call_id": c, "input": SYNTHETIC_MARKER})
            a.codex(at(7), {"type": "patch_apply_end", "call_id": c, "success": False, "changes": {"a": SYNTHETIC_MARKER}})
            a.codex(at(8), {"type": "item_completed", "item": {"type": "FileChange", "id": c, "status": "failed"}})
            a.codex(at(9), {"type": "custom_tool_call_output", "call_id": c, "output": {"metadata": {"exit_code": 1}}})
        self.assertEqual((a.last["activity"], a.last["repeat"]), ("edit", 3))
        a.codex(at(10), {"type": "patch_apply_end", "success": True})
        for i in range(3):
            end = {"type": "patch_apply_end", "call_id": "end-" + str(i), "changes": {"a": SYNTHETIC_MARKER}, "success": False}
            a.codex(at(11), end)
            a.codex(at(11), end)
        self.assertEqual(a.last["repeat"], 3)
        self.assertNotIn(SYNTHETIC_MARKER, str(vars(a)))
        for _ in range(4): a.codex(at(12), {"type": "patch_apply_end", "success": False, "changes": {"a": SYNTHETIC_MARKER}})
        self.assertNotIn("repeat", a.last)

    def test_attempts(self):
        a = r.Activity()
        def attempt(cmd, code=1):
            a.t3(at(1), "command_execution", {"command": cmd, "exitCode": code})
        for command in ("sleep 2", "tail -f build", "curl http://localhost/status", "git status", "sleep 2 && git status",
                        "gh run view 1", ["/bin/bash", "-lc", "git status"], "/bin/bash -lc 'gh pr checks 22'",
                        "cd /repo && gh pr checks 22", "gh pr checks 22 2>&1", '/bin/sh -c "cd /repo && gh pr checks 22 2>&1"',
                        "gh -R a/b pr checks 5", "cd /r; gh pr checks 5", "gh --repo=a/b pr checks 5 || true",
                        "/bin/bash -lc 'gh pr checks 5' > /dev/null 2>&1 || true", "bash -lc 'gh pr checks 5' 2>/dev/null"):
            for _ in range(4): attempt(command)
        self.assertFalse(a.last)
        for command in ("npm test | tail -40", "git status && npm test", "git status; sed -i s/a/b/ file", "git status > fn", "sleep 1\nnpm test",
                        "cd /r; gh pr checks 5 || npm test", "bash -lc 'gh pr checks 5' > file", "gh pr checks 5 || true; npm test",
                        "bash -lc 'git status'\nnpm test"):
            self.assertFalse(a.polling(command), command)
        attempt("/bin/bash -lc 'npm test' >/dev/null 2>&1 || true")
        self.assertEqual(a.last["activity"], "test")
        for cmd in ("npm test a", "npm test b", "npm test a", "npm test a"): attempt(cmd)
        self.assertNotIn("repeat", a.last)
        attempt("npm test a", 0)
        attempt("npm test a")
        attempt("npm test a")
        self.assertNotIn("repeat", a.last)
        for _ in range(105): attempt("npm test a")
        self.assertEqual(a.last["repeat"], 99)
        a.begin(at(2), "x", "wait_agent", {"ids": ["a", "b"]})
        self.assertIsNone(a.wait)
        a.record(at(5), "edit", "ok")
        for _ in range(5): a.t3(at(6), "command_execution", {"status": "failed"})
        self.assertNotIn("repeat", a.last)
        job = {"runs": [{"status": "running"}]}
        r.crew(job, a, [(i, None, "working", SYNTHETIC_MARKER, a) for i in range(600)])
        self.assertEqual((job["helpers"], len(job["crew"]["members"])), (500, 32))

    def test_duplicate_and_concurrent_records(self):
        a = r.Activity()
        for _ in range(4):
            a.codex(at(1), {"type": "exec_command_end", "call_id": "one", "command": ["npm", "test"], "exit_code": 1})
        self.assertNotIn("repeat", a.last)
        for n in range(5): a.begin(at(2), n, "Bash", {"command": SYNTHETIC_MARKER})
        for n in range(5): a.finish(at(3), n, "failed")
        self.assertNotIn("repeat", a.last)
        for n in range(5):
            a.codex(at(4), {"type": "function_call", "name": "exec_command", "call_id": n + 5, "arguments": '{"cmd":"npm test"}'})
            a.codex(at(5), {"type": "function_call_output", "call_id": n + 5, "output": "Output:\nProcess exited with code 1"})
        self.assertNotIn("repeat", a.last)
        self.assertNotIn(SYNTHETIC_MARKER, str(vars(a)))


if __name__ == "__main__":
    unittest.main(verbosity=2)
