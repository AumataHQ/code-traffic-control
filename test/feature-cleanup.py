"""Only throwaway T3 projections, Git checkouts and a recording fake t3."""
import json, os, sqlite3, subprocess, sys, tempfile, time, unittest, uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

home = tempfile.TemporaryDirectory(prefix="ctc-cleanup-")
os.environ.update(HOME=home.name, T3CODE_HOME=home.name, MEISTERMOTO_T3=home.name + "/fake-t3",
                  MEISTERMOTO_T3_DB=home.name + "/none", MEISTERMOTO_ANSWERS=home.name + "/none.json")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import reporter as r

r.Fuel.AGY = None
t = r.T


def git(root, *args):
    return subprocess.run(["git", "-C", root, "-c", "user.name=A", "-c", "user.email=a@example.test",
                           "-c", "commit.gpgsign=false", *args], capture_output=True, text=True, check=True).stdout.strip()


def uid(): return str(uuid.uuid4())


class Cleanup(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory(dir=home.name)
        self.addCleanup(d.cleanup)
        self.dir = Path(d.name)
        r.STORE = str(self.dir / "answers.json")
        r.DB = str(self.dir / "state.sqlite")
        (self.dir / "environment-id").write_text("local-env")
        self.ledger = Path(r.STORE + ".cleanup.sqlite")
        self.log = self.dir / "calls"
        cli = self.dir / "fake-t3"
        r.T3BIN = str(cli)
        cli.write_text('''#!/usr/bin/env python3
import json, os, sqlite3, sys, time
with sqlite3.connect(os.environ["LEDGER"]) as db:
    reserved = db.execute("select count(*) from launches where state='unknown'").fetchone()[0]
with open(os.environ["LOG"], "a") as f:
    print(json.dumps([sys.argv[1:], sys.stdin.read(), reserved]), file=f)
print("PRIVATE STDERR", file=sys.stderr)
print(os.getenv("REPLY", json.dumps({"threadId":"new-" + sys.argv[-2], "runId":None})), flush=True)
time.sleep(float(os.getenv("DELAY", 0)))
sys.exit(int(os.getenv("EXIT", 0)))
''')
        cli.chmod(0o700)
        env = patch.dict(os.environ, LOG=str(self.log), LEDGER=str(self.ledger), DELAY="0", EXIT="0")
        env.start()
        self.addCleanup(env.stop)
        self.db = sqlite3.connect(r.DB, isolation_level=None)
        self.addCleanup(self.db.close)
        self.db.executescript(f"""
            create table projection_projects(project_id,title,workspace_root);
            create table {t}threads(thread_id,project_id,title,updated_at,payload_json,deleted_at);
            create table {t}runs(thread_id,ordinal,status,requested_at,completed_at,payload_json,run_id);
            create table {t}runtime_requests(thread_id,runtime_request_id,kind,created_at,status);
            create table {t}turn_items(thread_id,type,updated_at,payload_json,run_id);
        """)
        self.end = int(time.time()) + 2
        self.now = self.end + 301
        clock = patch("reporter.time.time", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        self.projects = {}
        self.root = self.add("original")
        self.machine = r.Machine()
        self.addCleanup(self.close)
        self.worker = r.Cleanup()
        self.addCleanup(self.join)

    def close(self):
        if self.machine.t3: self.machine.t3.con.close()

    def join(self):
        if self.worker.worker:
            self.worker.worker.join(10)
            self.assertFalse(self.worker.worker.is_alive())

    def add(self, thread, project="local-project", root=None, status="completed", parent=None):
        if project not in self.projects:
            base = self.projects[project] = self.dir / project
            git(self.dir, "init", "-qb", "main", base)
            with patch.dict(os.environ, GIT_COMMITTER_DATE=f"@{self.end - 600} +0000"):
                git(base, "commit", "--allow-empty", "-qm", "base")
            self.db.execute("insert into projection_projects values (?,'Shop',?)", (project, str(base)))
        if not root:
            root = self.dir / thread
            git(self.projects[project], "worktree", "add", "-qb", thread, root)
            (root / "mine").write_text("PRIVATE CONTENT")
        start = r.iso(self.end - 60)
        end = r.iso(self.end) if status in r.OVER else None
        payload = {"worktreePath": str(root)}
        if parent: payload["lineage"] = {"relationshipToParent": "subagent", "parentThreadId": parent}
        self.db.execute(f"insert into {t}threads values (?,?,'Job',?,?,null)", (thread, project, end or start, json.dumps(payload)))
        run = json.dumps(dict(requestedAt=start, startedAt=start, completedAt=end))
        self.db.execute(f"insert into {t}runs values (?,1,?,?,?,?,?)", (thread, status, start, end, run, thread + "-run"))
        self.db.execute(f"insert into {t}turn_items values (?,'file_change',?,?,?)",
                        (thread, end or start, json.dumps(dict(fileName=str(root / "mine"))), thread + "-run"))
        return root

    def offers(self):
        for _ in range(5):
            self.now += 32
            report = self.machine.report()
        for hidden in (str(self.dir), "PRIVATE CONTENT", "local-project", "_env", "_run", "_workspace"):
            self.assertNotIn(hidden, json.dumps(report))
        return {j["id"]: w["luggage"]["cleanup"] for j in report["jobs"] for w in j["work"] if "cleanup" in w.get("luggage", {})}

    def request(self, job="original", tokens=None, **more):
        return dict(id=uid(), job=job, token=(tokens or self.offers())[job], expires=(self.now + 120) * 1000, **more)

    def send(self, *requests):
        self.worker.accept(self.machine, list(requests))
        self.assertEqual(self.worker.poll(), [])
        self.join()
        return self.worker.poll()

    def calls(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()] if self.log.exists() else []

    def test_launch_restart_replay(self):
        req = self.request(path="/tower/attack", project="evil", instructions="TOWER PROMPT")
        self.assertRegex(req["token"], "^[0-9a-f]{32}$")
        self.close()
        self.machine = r.Machine()
        self.assertEqual(self.offers()["original"], req["token"])
        req["expires"] = (self.now + 60) * 1000
        want = [{"id":req["id"], "state":"started", "url":"https://app.t3.codes/threads/local-env/new-local-project"}]
        self.assertEqual(self.send(req, req), want)
        self.assertEqual(self.ledger.stat().st_mode & 0o777, 0o600)
        self.assertFalse(Path(r.STORE).exists())
        self.close()
        self.machine, self.worker = r.Machine(), r.Cleanup()
        self.assertEqual(self.send(req), want)
        [(args, prompt, reserved)] = self.calls()
        self.assertEqual(reserved, 1)
        self.assertEqual(args, ["thread","start","--json","--local","--title","CTC · Lost luggage cleanup","local-project","-"])
        [e] = json.loads(prompt.splitlines()[-1])
        self.assertEqual(e["checkout"], str(self.root))
        self.assertEqual(e["dirty"], ["mine"])
        self.assertEqual(e["tip"], git(self.root, "rev-parse", "HEAD"))
        for s in ("PRIVATE CONTENT", "TOWER PROMPT", "evil", "/tower/", req["token"]): self.assertNotIn(s, prompt)
        for s in ("untrusted", "Preserve", "discard", "push", "merge", "publish", "delete branches", "force", "unused", "unresolved"):
            self.assertIn(s, prompt)

    def test_batch(self):
        second, stale = self.add("second"), self.add("stale")
        self.add("fourth", project="project2")
        tokens, batch = self.offers(), uid()
        requests = [self.request(j, tokens, batch=batch) for j in ("original", "second", "stale", "fourth")]
        (stale / "mine").unlink()
        results = self.send(*requests)
        self.assertEqual([v["state"] for v in results], ["started","started","failed","started"])
        self.assertEqual(results[0]["url"], results[1]["url"])
        self.assertNotEqual(results[0]["url"], results[3]["url"])
        self.assertEqual(len(self.calls()), 2)
        args, prompt, reserved = self.calls()[0]
        self.assertEqual(reserved, 2)
        self.assertEqual(args[-2], "local-project")
        self.assertEqual([e["checkout"] for e in json.loads(prompt.splitlines()[-1])], [str(self.root), str(second)])
        self.worker = r.Cleanup()
        self.assertEqual(self.send(requests[1], requests[3]), [results[1], results[3]])
        self.assertEqual(self.send(dict(requests[1], id=uid()))[0]["state"], "failed")
        self.assertEqual(len(self.calls()), 2)

    def test_partial_delivery_and_replay(self):
        self.add("second")
        tokens, batch = self.offers(), uid()
        a, b = [self.request(j, tokens, batch=batch) for j in ("original", "second")]
        [result] = self.send(a)
        self.assertEqual(result["state"], "started")
        self.assertEqual(self.send(a, b), [result, {"id":b["id"], "state":"failed"}])
        self.assertEqual(len(self.calls()), 1)

    def test_heartbeat_answers_and_retry(self):
        req, sent = self.request(), []
        answer = {"id":"old", "ok":True, "error":""}
        class Stop(Exception): pass
        def send(body):
            sent.append(body)
            if len(sent) == 1: return {}
            if len(sent) == 2:
                self.assertTrue(body["same"])
                return {"answers":[{"id":"old"}], "cleanups":[req]}
            if body.get("cleanupResults"):
                if sum("cleanupResults" in b for b in sent) == 1: raise OSError("offline")
                raise Stop()
            self.assertLess(len(sent), 10)
            return {}
        def sleep(seconds):
            self.now += seconds
            self.join()
        clock = SimpleNamespace(time=lambda: self.now, monotonic=time.monotonic, sleep=sleep)
        with patch.object(r, "Machine", return_value=self.machine), patch.object(r, "Cleanup", return_value=self.worker), \
                patch.object(self.machine, "answer", return_value=answer), patch.object(r, "send", side_effect=send), \
                patch.object(r, "time", clock), patch("builtins.print"), self.assertRaises(Stop):
            r.main()
        self.assertEqual([x for b in sent for x in b["results"]], [answer])
        self.assertTrue(sent[-2]["same"])
        self.assertEqual(sent[-2]["cleanupResults"], sent[-1]["cleanupResults"])
        self.assertEqual(sent[-1]["cleanupResults"][0]["state"], "started")
        self.assertEqual(len(self.calls()), 1)

    def test_expires_during_verification(self):
        req = self.request()
        verify = self.worker.verify
        def slow(targets):
            checked = verify(targets)
            self.now += 121
            return checked
        with patch.object(self.worker, "verify", side_effect=slow):
            self.assertEqual(self.send(req)[0]["state"], "failed")
        self.assertFalse(self.calls())

    def test_competing_reporters(self):
        req = self.request()
        other = r.Cleanup()
        def racing(live):
            other.accept(self.machine, [req])
            other.poll()
            other.worker.join(5)
            return "started", None
        with patch.object(self.worker, "launch", side_effect=racing):
            self.assertEqual(self.send(req)[0]["state"], "started")
        self.assertEqual(other.poll(), [{"id":req["id"], "state":"unknown"}])
        self.assertFalse(self.calls())

    def test_invalid_and_expired(self):
        a = self.request()
        rows = [dict(a, id=uid(), **invalid) for invalid in ({"expires":self.now * 1000}, {"expires":"later"}, {"token":"0"*32},
                {"token":["x"]}, {"job":"codex:original"}, {"batch":"x"}, {"job":"missing"})]
        self.assertEqual(self.send(*rows, None, {}, dict(a, id="invalid")), [{"id":x["id"], "state":"failed"} for x in rows])
        self.now += 181
        self.assertEqual(self.send(dict(a, expires=(self.now+60)*1000))[0]["state"], "failed")
        self.assertFalse(self.calls())

    def test_changed_git(self):
        req = self.request()
        (self.root / "mine").write_text("changed")
        self.assertEqual(self.send(req)[0]["state"], "failed")
        updated = self.request()
        self.assertNotEqual(updated["token"], req["token"])
        git(self.root, "commit", "--allow-empty", "-qm", "later")
        self.assertEqual(self.send(updated)[0]["state"], "failed")
        again = self.request()
        git(self.root, "switch", "-qc", "other")
        self.assertEqual(self.send(again)[0]["state"], "failed")
        self.assertFalse(self.calls())

    def test_checkout_replaced(self):
        req = self.request()
        pointer = self.root / ".git"
        old = self.dir / "old-git"
        pointer.rename(old)
        pointer.write_bytes(old.read_bytes())
        self.assertEqual(self.send(req)[0]["state"], "failed")
        self.assertFalse(self.calls())

    def test_unused_linked_checkout(self):
        # The empty checkout was prepared for an interrupted worker during its first run.
        root = self.add("unused", parent="original")
        (root / "mine").unlink()
        self.db.execute(f"delete from {t}turn_items where thread_id='unused'")
        self.db.execute(f"update {t}runs set status='running' where thread_id='unused'")
        self.machine.report()
        self.db.execute(f"update {t}runs set status='interrupted' where thread_id='unused'")
        req = self.request("unused")
        self.assertEqual(self.send(req)[0]["state"], "started")
        [entry] = json.loads(self.calls()[0][1].splitlines()[-1])
        self.assertTrue(entry["unused"])
        self.assertEqual(entry["checkout"], str(root))
        self.assertTrue(root.exists())

    def test_changed_owners(self):
        req = self.request()
        self.add("other", root=self.root, status="running")
        self.assertEqual(self.send(req)[0]["state"], "failed")
        self.db.execute(f"delete from {t}runs where thread_id='other'")
        self.db.execute(f"update {t}runs set run_id='different'")
        self.assertEqual(self.send(dict(req,id=uid()))[0]["state"], "failed")
        self.db.execute(f"update {t}runs set status='running', run_id='original-run'")
        self.assertEqual(self.send(dict(req,id=uid()))[0]["state"], "failed")
        self.assertFalse(self.calls())

    def test_missing_completion_only_blocks_its_own_checkout(self):
        self.add("unrelated", status="running")
        self.db.execute(f"update {t}runs set status='failed' where thread_id='unrelated'")
        self.assertEqual(self.send(self.request())[0]["state"], "started")
        self.assertEqual(len(self.calls()), 1)

    def test_unknown_end_on_same_checkout_blocks_dispatch_and_offer(self):
        req = self.request()
        self.add("other", root=self.root, status="running")
        self.db.execute(f"update {t}runs set status='failed' where thread_id='other'")
        self.assertEqual(self.send(req)[0]["state"], "failed")
        self.assertNotIn("original", self.offers())
        self.assertFalse(self.calls())

    def test_parent(self):
        self.add("child", parent="original")
        req = self.request("child")
        self.db.execute(f"update {t}runs set status='running' where thread_id='original'")
        self.assertEqual(self.send(req)[0]["state"], "failed")
        self.assertNotIn("child", self.offers())
        self.assertFalse(self.calls())

    def test_unavailable(self):
        req = self.request()
        with patch.object(sys, "argv", ["reporter.py", "--once"]):
            self.assertFalse(self.send(req))
            self.assertFalse(self.ledger.exists())
        with patch.object(r, "T3BIN", None):
            self.assertEqual(self.send(req)[0]["state"], "failed")
            self.assertFalse(self.offers())
        self.db.execute("delete from projection_projects")
        self.assertFalse(self.offers())
        self.assertFalse(self.calls())

    def test_unsupported_source(self):
        self.offers()
        job = self.machine.t3jobs[0]
        for via in ("codex", "claude"):
            self.now += 61
            report = self.machine.work.add([dict(job, via=via)])
            self.assertNotIn("cleanup", report[0]["work"][0]["luggage"])

    def test_storage_failures(self):
        req = self.request()
        self.ledger.write_bytes(b"corrupt")
        self.ledger.chmod(0o600)
        self.assertEqual(self.send(req)[0]["state"], "failed")
        self.ledger.unlink()
        with patch.object(r.Cleanup, "LIMIT", 1):
            self.assertEqual(self.send(dict(req, id=uid(), token="a"*32))[0]["state"], "failed")
            self.assertEqual(self.send(req)[0]["state"], "failed")
        self.assertFalse(self.calls())

    def test_interrupted_ledger_creation(self):
        req = self.request()
        self.ledger.touch(mode=0o600)
        [result] = self.send(req)
        self.assertEqual(result["state"], "started")
        self.worker = r.Cleanup()
        self.assertEqual(self.send(req), [result])
        self.assertEqual(len(self.calls()), 1)

    def test_timeout(self):
        req = self.request()
        with patch.dict(os.environ, DELAY="2"), patch.object(r.Cleanup, "TIMEOUT", .4):
            self.worker.accept(self.machine, [req])
            self.worker.poll()
            self.assertTrue(self.machine.report()["ok"])
            self.assertTrue(self.worker.worker.is_alive())
            self.join()
            self.assertEqual(self.worker.poll(), [{"id":req["id"], "state":"unknown"}])
        self.worker = r.Cleanup()
        self.assertEqual(self.send(req)[0]["state"], "unknown")
        self.assertEqual(self.send(dict(req, id=uid()))[0]["state"], "failed")
        self.assertEqual(len(self.calls()), 1)

    def test_cli_exits_after_launch(self):
        req = self.request()
        expected = [{"id":req["id"], "state":"unknown"}]
        with patch.dict(os.environ, REPLY="lost reply", EXIT="1"):
            self.assertEqual(self.send(req), expected)
        self.worker = r.Cleanup()
        self.assertEqual(self.send(req), expected)
        self.assertEqual(self.send(dict(req, id=uid()))[0]["state"], "failed")
        self.assertEqual(len(self.calls()), 1)

    def test_bad_cli(self):
        for reply in ("PRIVATE OUTPUT", '{"threadId":"../oops"}', '{"threadId":"original"}'):
            (self.root / "mine").write_text(uid())
            req = self.request()
            with patch.dict(os.environ, REPLY=reply):
                self.assertEqual(self.send(req), [{"id":req["id"], "state":"unknown"}])
        self.assertEqual(len(self.calls()), 3)


if __name__ == "__main__": unittest.main(verbosity=2)
