"""Real Git checkouts in a throwaway home. Advance the reporter clock instead of sleeping."""
import json, os, shutil, sqlite3, subprocess, sys, tempfile, time, unittest
from pathlib import Path
from unittest.mock import patch

home = tempfile.TemporaryDirectory(prefix="ctc-luggage-")
os.environ.update(HOME=home.name, T3CODE_HOME=home.name + "/none", MEISTERMOTO_ANSWERS=home.name + "/answers.json")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import reporter


def git(root, *args, at=None):
    env = dict(os.environ, GIT_AUTHOR_DATE=f"@{at} +0000", GIT_COMMITTER_DATE=f"@{at} +0000") if at else os.environ
    return subprocess.run(["git", "-C", root, "-c", "user.name=A", "-c", "user.email=t@example.test",
                           "-c", "commit.gpgsign=false", *args], env=env, check=True, capture_output=True, text=True).stdout.strip()


class Bags(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(dir=home.name))
        self.addCleanup(shutil.rmtree, self.dir)
        reporter.STORE = str(self.dir / "answers.json")
        self.base, self.up, self.root = self.dir / "base", self.dir / "up.git", self.dir / "worker"
        self.end = int(time.time()) + 2
        self.start = self.end - 600
        git(self.dir, "init", "-q", "-b", "main", self.base)
        git(self.dir, "init", "-q", "--bare", "-b", "main", self.up)
        for f in ("mine", "other", "old", "deleted", "partial"):
            (self.base / f).write_text("before\n")
        git(self.base, "add", ".")
        git(self.base, "commit", "-qm", "first", at=self.start - 1000)
        git(self.base, "remote", "add", "origin", self.up)
        git(self.base, "push", "-qu", "origin", "main")
        git(self.base, "worktree", "add", "-qb", "change", self.root)
        self.worker = reporter.Work()
        self.now = self.end + 1

    def write(self, f, text="PRIVATE CONTENT\n", at=None):
        (self.root / f).write_text(text)
        if at: os.utime(self.root / f, (at, at))

    def job(self, status, paths=(), i="child", root=None):
        return {"id": i, "parent": "parent", "via": "t3", "subagent": True,
                "_cwd": str(root or self.root), "_wrote": set(paths), "_turn_wrote": set(paths),
                "runs": [{"n": 1, "status": status, "started": reporter.iso(self.start),
                          "done": reporter.iso(self.end) if status != "running" else None}]}

    def see(self, job, *others, later=0):
        self.now += later
        with patch("reporter.time.time", return_value=self.now):
            data = self.worker.add([job, *others])[0]
        wire = json.dumps(data)
        for private in (str(self.dir), "PRIVATE CONTENT", "SECRET SUBJECT", "_wrote", "_turn_wrote", "_cwd"):
            self.assertNotIn(private, wire)
        return data["work"]

    def finished(self, paths=(), status="completed", restart=False):
        self.see(self.job("running", paths))
        if restart: self.worker = reporter.Work()
        job = self.job(status)
        self.assertEqual(self.see(job), [])
        with patch("reporter.subprocess.run", side_effect=AssertionError("heartbeat should be free")):
            self.assertEqual(self.see(job, later=59), [])
        if restart: self.worker = reporter.Work()
        return self.see(job, later=2)

    def commit(self, f="mine", text="new\n", offset=40):
        self.write(f, text)
        git(self.root, "add", f)
        git(self.root, "commit", "-qm", "SECRET SUBJECT", at=self.end - offset)
        return git(self.root, "rev-parse", "HEAD")

    def test_dirty(self):
        self.write("mine")
        self.write("untracked")
        self.write("other")  # just as recent, but no writer evidence
        self.write("old", at=self.start - 60)
        self.write("partial")
        git(self.root, "add", "partial")
        self.write("partial", "before\n")
        (self.root / "deleted").unlink()
        self.write("later", at=self.end + 120)
        work = self.finished(["mine", "untracked", "old", "partial", "deleted", "later"], restart=True)
        self.assertEqual(work[0]["files"], [])
        bag = work[0]["luggage"]
        self.assertEqual(bag["dirty"], ["deleted", "mine", "partial", "untracked"])
        self.assertEqual(bag["tree"], "worker")
        self.assertGreaterEqual(bag["checked"] - bag["first"], 60000)
        self.assertEqual(Path(self.worker.luggage.path).stat().st_mode & 0o777, 0o600)
        git(self.root, "restore", "--staged", "--worktree", "partial", "mine", "deleted")
        (self.root / "untracked").unlink()
        self.assertEqual(self.see(self.job("completed"), later=61), [])
        self.write("mine")
        self.assertEqual(self.see(self.job("completed"), later=61), [])
        self.assertEqual(self.see(self.job("completed"), later=61), [])

    def test_t3_completion(self):
        db = self.dir / "state.sqlite"
        c = sqlite3.connect(db, isolation_level=None)
        self.addCleanup(c.close)
        t = reporter.T
        c.executescript(f"""
            create table projection_projects(project_id,title,workspace_root);
            create table {t}threads(thread_id,project_id,title,updated_at,payload_json,deleted_at);
            create table {t}runs(thread_id,ordinal,status,requested_at,completed_at,payload_json,run_id);
            create table {t}runtime_requests(thread_id,runtime_request_id,kind,created_at,status);
            create table {t}turn_items(thread_id,type,updated_at,payload_json,run_id);
        """)
        start, end = reporter.iso(self.start), reporter.iso(self.end)
        c.execute("insert into projection_projects values ('p','Shop',?)", (str(self.base),))
        c.execute(f"insert into {t}threads values ('c','p','Cart',?,?,null)", (end, json.dumps({
            "worktreePath": str(self.root), "lineage": {"parentThreadId": "p", "relationshipToParent": "subagent"}})))
        run = {"requestedAt": start, "startedAt": start}
        c.execute(f"insert into {t}runs values ('c',1,'running',?,null,?,'run-1')", (start, json.dumps(run)))
        self.write("mine")
        self.write("other")
        c.execute(f"insert into {t}turn_items values ('c','file_change',?,?,'run-1')", (end, json.dumps({
            "fileName": str(self.root / "mine"), "content": "PRIVATE CONTENT"})))
        with patch.object(reporter, "DB", str(db)):
            app = reporter.T3()
        self.addCleanup(app.con.close)
        active = app.report()["jobs"][0]
        self.assertEqual(active["_turn_wrote"], {str(self.root / "mine")})
        self.see(active)
        c.execute(f"update {t}runs set status='completed',completed_at=?,payload_json=?",
                  (end, json.dumps(dict(run, completedAt=end))))
        self.worker = reporter.Work()
        job = app.report()["jobs"][0]
        self.assertEqual(job["_turn_wrote"], active["_turn_wrote"])
        self.assertEqual(job["parent"], "p")
        self.assertIs(job.get("subagent"), True)
        self.assertFalse(self.see(job))
        self.assertEqual(self.see(job, later=61)[0]["luggage"]["dirty"], ["mine"])
        for kind, side, nested in [("fork", False, False), (None, False, False), ("subagent", True, False), ("subagent", False, True)]:
            lineage = {"parentThreadId": "p", "relationshipToParent": kind, "sideChat": nested}
            c.execute(f"update {t}threads set payload_json=?", (json.dumps({"lineage": lineage, "sideChat": side}),))
            fork = app.report()["jobs"][0]
            self.assertEqual(fork["parent"], "p")
            self.assertFalse(fork.get("subagent"))

    def test_quiet(self):
        self.write("other")
        self.assertEqual(self.finished(), [])
        self.assertEqual(self.finished(["mine"]), [])
        self.assertEqual(self.see(self.job("completed"), later=86400), [])

    def test_session_history_is_only_for_clashes(self):
        self.write("mine")
        self.write("other")
        active = self.job("running", ["mine"])
        active["_wrote"].add("other")
        self.assertEqual(self.see(active)[0]["files"], ["mine", "other"])
        done = self.job("completed", ["mine"])
        done["_wrote"].add("other")
        self.assertFalse(self.see(done))
        self.assertEqual(self.see(done, later=61)[0]["luggage"]["dirty"], ["mine"])
        # An older parser has only the session list, even for a job first seen after completion.
        previous = self.job("completed", ["other"], "previous")
        del previous["_turn_wrote"]
        self.assertFalse(self.see(previous))
        self.assertFalse(self.see(previous, later=61))

    def test_shared_once_is_not_exclusive_after_restart(self):
        job = self.job("running")
        self.see(job, self.job("running", i="coworker"))
        self.worker = reporter.Work()
        self.see(job)
        self.commit("other")
        self.assertFalse(self.see(self.job("completed")))
        self.assertFalse(self.see(self.job("completed"), later=61))

    def test_final_branch_is_observed_after_completion(self):
        self.see(self.job("running", ["mine"]))
        git(self.root, "switch", "-qc", "just-before-finish")
        head = self.commit()
        done = self.job("completed")
        self.assertFalse(self.see(done, later=1))
        result = self.see(done, later=61)[0]
        self.assertEqual(result["branch"], "just-before-finish")
        self.assertEqual(result["luggage"]["commits"], [head[:12]])
        git(self.root, "switch", "-qc", "now-reused")
        self.assertFalse(self.see(done, later=61))

    def test_alias_is_one_checkout(self):
        alias = self.dir / "alias"
        alias.symlink_to(self.root, target_is_directory=True)
        self.write("mine")
        active = self.job("running", [str(self.root / "mine"), str(alias / "mine")], root=alias)
        work = self.see(active)
        self.assertEqual(len(work), 1)
        self.assertEqual(work[0]["dir"], reporter.stable(str(self.root)))
        self.assertEqual(work[0]["files"], ["mine"])
        self.assertFalse(self.see(self.job("completed")))
        self.assertTrue(self.see(self.job("completed"), later=61))
        self.assertFalse(self.see(self.job("completed"), self.job("running", i="new", root=alias)))
        self.assertFalse(self.see(self.job("completed"), later=61))

    def test_old_session_paths_do_not_claim_another_checkout(self):
        self.write("mine")
        self.assertTrue(self.finished(["mine"]))
        active = self.job("running", i="other", root=self.base)
        active["_wrote"].add(str(self.root / "mine"))
        with patch("reporter.time.time", return_value=self.now):
            child, other = self.worker.add([self.job("completed"), active])
            self.assertTrue(child["work"])
            self.assertEqual(other["work"][0]["files"], ["mine"])
            self.assertTrue(other["work"][0].get("historical"))
            # A recorded edit this turn transfers ownership, even outside the current directory.
            active["_turn_wrote"].add(str(self.root / "mine"))
            child, other = self.worker.add([self.job("completed"), active])
            self.assertFalse(child["work"])
            self.assertFalse(other["work"][0].get("historical"))

    def test_missing_turn_records_cannot_prove_history_or_attribute_a_file(self):
        self.write("mine")
        active = self.job("running", [str(self.root / "mine")], root=self.base)
        del active["_turn_wrote"]
        work = self.see(active)[0]
        self.assertEqual(work["files"], ["mine"])
        self.assertNotIn("historical", work)
        done = self.job("completed", root=self.base)
        self.assertFalse(self.see(done))
        self.assertFalse(self.see(done, later=61))

    def test_queued_messages_keep_the_running_turn_as_writer(self):
        self.write("mine")
        self.write("other")
        active = self.job("running", ["mine"])
        active["runs"] += [dict(n=n, status="queued", started=None, done=None) for n in (2, 3)]
        with patch("reporter.time.time", return_value=self.now):
            report = self.worker.add([active])[0]
        self.assertEqual([run["n"] for run in report["runs"]], [1, 2, 3])
        self.assertEqual(report["work"][0]["files"], ["mine", "other"])
        # The queued messages go away. The original run's evidence must survive restart.
        self.worker = reporter.Work()
        done = self.job("completed")
        self.assertFalse(self.see(done))
        self.assertEqual(self.see(done, later=61)[0]["luggage"]["dirty"], ["mine"])

    def test_queued_message_keeps_first_turn_prepared_checkout(self):
        when = self.start - 10
        os.utime(self.root / ".git", (when, when))
        active = dict(self.job("waiting"), via="t3")
        active["runs"].append(dict(n=2, status="queued", started=None, done=None))
        self.see(active)
        done = dict(self.job("interrupted"), via="t3")
        self.assertFalse(self.see(done))
        self.assertTrue(self.see(done, later=61)[0]["luggage"]["unused"])

    def test_queued_cancellation_during_work_keeps_the_writer_after_restart(self):
        self.write("mine")
        self.write("other")
        cancelled = dict(n=2, status="cancelled", started=None, done=reporter.iso(self.end - 30))
        active = self.job("running", ["mine"])
        active["runs"].append(cancelled)
        self.assertEqual(self.see(active)[0]["files"], ["mine", "other"])
        done = self.job("completed")
        done["runs"].append(cancelled)
        self.assertFalse(self.see(done))
        self.worker = reporter.Work()
        self.assertEqual(self.see(done, later=61)[0]["luggage"]["dirty"], ["mine"])

    def test_pending_followup_holds_evidence_until_cancelled_or_started(self):
        self.write("mine")
        self.see(self.job("running", ["mine"]))
        done = self.job("completed")
        queued = dict(n=2, status="queued", started=None, done=None)
        done["runs"].extend([queued, dict(n=3, status="failed", started=None, done=reporter.iso(self.end))])
        self.assertIs(reporter.Work.run(done), queued)
        self.assertFalse(any("luggage" in w for w in self.see(done)))
        self.worker = reporter.Work()
        queued.update(status="cancelled", done=reporter.iso(self.end + 10))
        self.assertIs(reporter.Work.run(done), done["runs"][0])
        self.assertFalse(self.see(done, later=11))
        self.assertEqual(self.see(done, later=61)[0]["luggage"]["dirty"], ["mine"])
        # A real next turn, even one that stops, supersedes the old writer.
        done["runs"].append(dict(n=4, status="cancelled", started=reporter.iso(self.end + 20), done=reporter.iso(self.end + 40)))
        self.assertFalse(self.see(done, later=61))
        self.assertFalse(self.see(done, later=61))

    def test_unstarted_failure_after_completion_keeps_matching_checks(self):
        self.write("mine")
        bag = self.finished(["mine"])[0]["luggage"]
        for status in ("failed", "interrupted", "rolled_back"):
            with self.subTest(status=status):
                done = self.job("completed")
                done["runs"].append(dict(n=2, status=status, started=None, done=reporter.iso(self.now)))
                self.worker = reporter.Work()
                again = self.see(done, later=61)[0]["luggage"]
                self.assertEqual((again["first"], again["dirty"]), (bag["first"], ["mine"]))

    def test_ledger_is_private_to_the_live_reporter(self):
        self.write("mine")
        self.see(self.job("running", ["mine"]))
        ledger = Path(self.worker.luggage.path)
        before = ledger.read_bytes(), ledger.stat().st_mtime_ns
        with patch.object(reporter, "STORE", str(self.dir / "second.json")):
            other = reporter.Work()
            self.assertNotEqual(other.luggage.path, str(ledger))
            self.assertFalse(other.luggage.notes)
            other.add([])
        env = dict(HOME=home.name, PATH=str(self.dir), MEISTERMOTO_ANSWERS=reporter.STORE, MEISTERMOTO_T3_DB=str(self.dir / "none"))
        run = subprocess.run([sys.executable, "-I", reporter.__file__, "--once"], env=env, capture_output=True, check=True)
        self.assertTrue(json.loads(run.stdout)["ok"])
        self.assertEqual(before, (ledger.read_bytes(), ledger.stat().st_mtime_ns))

    def test_prepared_t3_checkout(self):
        # A delegated T3 checkout can exist while its worker is still starting.
        when = self.start - 10
        os.utime(self.root / ".git", (when, when))
        active = dict(self.job("running"), via="t3")
        self.see(active)
        self.worker = reporter.Work()
        done = dict(self.job("interrupted"), via="t3")
        self.assertFalse(self.see(done))
        self.assertTrue(self.see(done, later=61)[0]["luggage"]["unused"])
        # A different job taking over the same checkout doesn't inherit sole use.
        second = dict(self.job("running", i="next"), via="t3")
        self.see(second)
        again = dict(self.job("interrupted", i="next"), via="t3")
        self.assertFalse(self.see(again))
        self.assertFalse(self.see(again, later=61))

    def test_preexisting_checkouts_without_launch_evidence(self):
        for i, via, turn, age in [("ordinary", "codex", 1, 10), ("old", "t3", 1, 90), ("reused", "t3", 2, 10)]:
            when = self.start - age
            os.utime(self.root / ".git", (when, when))
            active = dict(self.job("running", i=i), via=via)
            active["runs"][0]["n"] = turn
            self.see(active)
            done = dict(self.job("interrupted", i=i), via=via)
            done["runs"][0]["n"] = turn
            self.assertFalse(self.see(done))
            self.assertFalse(self.see(done, later=61))

    def test_prepared_checkout_already_listed_by_another_finished_job(self):
        when = self.start - 10
        os.utime(self.root / ".git", (when, when))
        older = self.job("completed", i="already-done")
        older["runs"][0]["done"] = reporter.iso(self.start - 1)
        older["runs"][0]["started"] = reporter.iso(self.start - 8)
        self.see(dict(self.job("running"), via="t3"), older)
        done = dict(self.job("interrupted"), via="t3")
        self.assertFalse(self.see(done, older))
        self.assertFalse(self.see(done, older, later=61))

    def test_partial_index_even_when_the_file_matches_head(self):
        self.write("partial", "keep this staged\n")
        git(self.root, "add", "partial")
        self.write("partial", "before\n")
        self.assertEqual(git(self.root, "diff", "--name-only", "HEAD"), "")
        self.assertEqual(self.finished(["partial"])[0]["luggage"]["dirty"], ["partial"])
        git(self.root, "restore", "--staged", "partial")
        self.assertFalse(self.see(self.job("completed"), later=61))

    def test_reassigned(self):
        self.write("mine")
        self.assertTrue(self.finished(["mine"]))
        self.assertTrue(self.see(self.job("completed"), self.job("running", i="parent")))
        self.assertFalse(self.see(self.job("completed"), self.job("running", i="another")))
        self.assertFalse(self.see(self.job("completed"), later=62))

    def test_t3_fork_has_no_parent_checkout_for_adoption_or_reassignment(self):
        head = self.commit()
        self.assertTrue(self.finished(["mine"]))
        git(self.base, "switch", "-qc", "fork-source")
        git(self.base, "merge", "--ff-only", "change")
        source = self.job("completed", i="parent", root=self.base)
        fork = self.job("completed")
        del fork["subagent"]
        self.assertEqual(self.see(fork, source, later=61)[0]["luggage"]["commits"], [head[:12]])
        fork["subagent"] = "true"
        self.assertEqual(self.see(fork, source, later=61)[0]["luggage"]["commits"], [head[:12]])
        # An active source taking over the fork's folder is a new owner.
        self.assertFalse(self.see(fork, self.job("running", i="parent")))

    def test_t3_fork_parent_id_alone_cannot_establish_prepared_checkout(self):
        when = self.start - 10
        os.utime(self.root / ".git", (when, when))
        self.see(dict(self.job("running"), subagent=False))
        done = dict(self.job("interrupted"), subagent=False)
        self.assertFalse(self.see(done))
        self.assertFalse(self.see(done, later=61))

    def test_worktree(self):
        self.assertTrue(self.finished(status="interrupted")[0]["luggage"]["unused"])
        git(self.base, "worktree", "remove", self.root)
        self.assertFalse(self.see(self.job("interrupted"), later=61))

    def test_push(self):
        head = self.commit()
        self.commit("other", offset=30)
        git(self.base, "fetch", "-q", "origin")
        b = self.finished(["mine"])[0]["luggage"]
        self.assertEqual(b["commits"], [head[:12]])
        self.assertGreaterEqual(b["fetched"], b["committed"])
        git(self.root, "push", "-q", "origin", "HEAD:refs/heads/somewhere-else")
        self.assertEqual(self.see(self.job("completed"), later=61), [])

    def test_cherry_pick(self):
        head = self.commit()
        b = self.finished(["mine"])[0]["luggage"]
        self.assertIsNone(b["fetched"])
        git(self.base, "cherry-pick", head, at=self.end + 5)
        self.assertNotEqual(git(self.base, "rev-parse", "HEAD"), head)
        (self.base / "mine").write_text("edited after picking\n")
        git(self.base, "commit", "-qam", "later")
        self.assertFalse(self.see(self.job("completed"), later=61))

    def test_backup_branch_is_not_integration(self):
        head = self.commit()
        git(self.base, "fetch", "-q", "origin")
        self.assertTrue(self.finished(["mine"]))
        git(self.root, "branch", "backup")
        job = self.job("completed")
        self.assertEqual(self.see(job, later=61)[0]["luggage"]["commits"], [head[:12]])
        # The same SHA on the actual trunk does establish integration.
        git(self.base, "merge", "--ff-only", "change")
        self.assertFalse(self.see(job, later=61))

    def test_new_worktree_and_descendant_do_not_take_the_worker_commit(self):
        head = self.commit()
        next_tree = self.dir / "next"
        git(self.base, "worktree", "add", "-qb", "next", next_tree, "change")
        self.assertEqual(self.finished(["mine"])[0]["luggage"]["commits"], [head[:12]])
        (next_tree / "other").write_text("unrelated\n")
        git(next_tree, "commit", "-qam", "next job", at=self.end + 10)
        self.assertEqual(self.see(self.job("completed"), later=61)[0]["luggage"]["commits"], [head[:12]])
        (self.base / "old").write_text("separate change\n")
        git(self.base, "commit", "-qam", "separate change", at=self.end + 15)
        git(next_tree, "merge", "--no-ff", "-qm", "pick up trunk", "main", at=self.end + 20)
        self.assertEqual(self.see(self.job("completed"), later=61)[0]["luggage"]["commits"], [head[:12]])

    def test_backup_before_amend_does_not_cover_equivalent_patch(self):
        before = self.commit()
        git(self.root, "branch", "backup")
        git(self.root, "commit", "--amend", "-qm", "amended message", at=self.end - 10)
        after = git(self.root, "rev-parse", "HEAD")
        self.assertNotEqual(before, after)
        git(self.base, "fetch", "-q", "origin")
        bag = self.finished(["mine"])[0]["luggage"]
        self.assertEqual(bag["commits"], [after[:12]])
        self.assertGreaterEqual(bag["fetched"], bag["committed"])
        # A remote copy of that same patch is independent evidence.
        git(self.root, "push", "-q", "origin", "backup:refs/heads/adopted")
        self.assertFalse(self.see(self.job("completed"), later=61))

    def test_rebased_copy_with_more_work_cannot_clear_the_original(self):
        head = self.commit()
        git(self.base, "switch", "-qc", "copy", "change")
        (self.base / "other").write_text("later\n")
        git(self.base, "commit", "-qam", "later", at=self.end + 10)
        git(self.base, "switch", "-q", "main")
        (self.base / "old").write_text("new base\n")
        git(self.base, "commit", "-qam", "new base", at=self.end + 15)
        git(self.base, "rebase", "-q", "main", "copy", at=self.end + 20)
        self.assertNotEqual(git(self.base, "rev-parse", "HEAD~"), head)
        self.assertEqual(self.finished(["mine"])[0]["luggage"]["commits"], [head[:12]])

    def test_local_copy_with_shared_and_cherry_picked_commits_keeps_both(self):
        first = self.commit()
        second = self.commit("other", offset=10)
        git(self.base, "switch", "-qc", "copy", first)
        git(self.base, "cherry-pick", second, at=self.end + 10)
        self.assertCountEqual(self.finished(["mine", "other"])[0]["luggage"]["commits"], [first[:12], second[:12]])

    def test_local_merge_without_a_known_parent_needs_trunk_or_remote(self):
        head = self.commit()
        self.assertTrue(self.finished(["mine"]))
        git(self.base, "switch", "-qc", "integration")
        git(self.base, "merge", "--no-ff", "-qm", "take worker change", "change", at=self.end + 10)
        self.assertEqual(self.see(self.job("completed"), later=61)[0]["luggage"]["commits"], [head[:12]])
        git(self.base, "switch", "-q", "main")
        git(self.base, "merge", "--ff-only", "integration")
        self.assertFalse(self.see(self.job("completed"), later=61))

    def test_fast_forward_to_parent_stays_pending_until_it_finishes(self):
        head = self.commit()
        self.assertTrue(self.finished(["mine"]))
        git(self.base, "switch", "-qc", "parent-branch")
        git(self.base, "merge", "--ff-only", "change")
        job = self.job("completed")
        active = self.job("running", i="parent", root=self.base)
        self.assertEqual(self.see(job, active, later=61)[0]["luggage"]["commits"], [head[:12]])
        parent = self.job("completed", i="parent", root=self.base)
        parent["runs"][-1]["done"] = reporter.iso(self.end - 1)
        self.assertEqual(self.see(job, parent, later=61)[0]["luggage"]["commits"], [head[:12]])
        parent["runs"][-1]["done"] = reporter.iso(self.end + 120)
        self.assertFalse(self.see(job, parent, later=61))

    def test_local_squash_only_counts_on_completed_parent(self):
        self.commit()
        self.commit(text="both changes\n", offset=10)
        self.assertTrue(self.finished(["mine"]))
        git(self.base, "switch", "-qc", "integration")
        git(self.base, "merge", "--squash", "change")
        git(self.base, "commit", "-qm", "squashed", at=self.end + 10)
        job = self.job("completed")
        self.assertEqual(len(self.see(job, later=61)[0]["luggage"]["commits"]), 2)
        parent = self.job("completed", i="parent", root=self.base)
        parent["runs"][-1]["done"] = reporter.iso(self.end + 25)
        self.assertFalse(self.see(job, parent, later=61))

    def test_squash(self):
        self.commit()
        self.commit(text="even newer\n", offset=10)
        self.assertEqual(len(self.finished(["mine"])[0]["luggage"]["commits"]), 2)
        git(self.base, "merge", "--squash", "change")
        (self.base / "other").write_text("other work\n")
        git(self.base, "commit", "-qam", "whole change")
        self.assertFalse(self.see(self.job("completed"), later=61))

    def test_integrated_on_parent_branch(self):
        head = self.commit()
        self.assertTrue(self.finished(["mine"]))
        git(self.base, "switch", "-qc", "integration")
        git(self.base, "cherry-pick", head, at=self.end + 10)
        job = self.job("completed")
        active = self.job("running", i="parent", root=self.base)
        self.assertEqual(self.see(job, active, later=61)[0]["luggage"]["commits"], [head[:12]])
        parent = self.job("completed", i="parent", root=self.base)
        parent["runs"][-1]["done"] = reporter.iso(self.end + 25)
        self.assertFalse(self.see(job, parent, later=61))

    def test_local_copy_of_tracked_and_new_files_cannot_clear_them(self):
        self.write("mine")
        self.write("untracked")
        git(self.base, "switch", "-qc", "backup")
        for f in ("mine", "untracked"):
            shutil.copyfile(self.root / f, self.base / f)
        git(self.base, "add", "mine", "untracked")
        git(self.base, "commit", "-qm", "copy work", at=self.end + 10)
        self.assertEqual(self.finished(["mine", "untracked"])[0]["luggage"]["dirty"], ["mine", "untracked"])
        git(self.base, "push", "-q", "origin", "backup")
        self.assertFalse(self.see(self.job("completed"), later=61))

    def test_equivalent_dirty_change(self):
        self.write("mine", "adopted\n")
        self.assertTrue(self.finished(["mine"]))
        (self.base / "mine").write_text("adopted\n")
        git(self.base, "commit", "-qam", "integrated")
        self.assertFalse(self.see(self.job("completed"), later=61))

    def test_adopted_new_file_and_final_write(self):
        self.see(self.job("running", ["mine"]))
        self.write("new file", "the change\n")
        job = self.job("completed", ["mine", "new file"])
        self.assertFalse(self.see(job))
        self.assertEqual(self.see(job, later=61)[0]["luggage"]["dirty"], ["new file"])
        (self.base / "new file").write_text("the change\n")
        git(self.base, "add", "new file")
        git(self.base, "commit", "-qm", "adopted")
        self.assertFalse(self.see(job, later=61))

    def test_budget(self):
        self.write("mine")
        jobs = [self.job("completed", ["mine"], str(i)) for i in range(80)]
        with patch("reporter.time.time", return_value=self.now), patch.object(self.worker.luggage, "check", return_value=None) as check:
            self.worker.add(jobs)
            self.assertEqual(check.call_count, 2)

    def test_no_checkout_code_or_writes(self):
        marker = self.dir / "ran"
        tool = self.dir / "filter"
        tool.write_text("#!/bin/sh\ntouch " + str(marker) + "\nexit 1\n")
        tool.chmod(0o755)
        for key in ("core.fsmonitor", "diff.external", "filter.danger.clean", "filter.danger.process", "diff.bad.textconv"):
            git(self.root, "config", key, str(tool))
        self.write(".gitattributes", "other filter=danger diff=bad\n")
        self.write("other")
        self.write("mine")
        index = self.base / ".git/worktrees/worker/index"
        before = index.stat().st_mtime_ns
        real = subprocess.run
        def check(args, **kw):
            self.assertEqual(kw["env"]["GIT_OPTIONAL_LOCKS"], "0")
            self.assertEqual(kw["env"]["GIT_ALLOW_PROTOCOL"], "")
            self.assertEqual(kw["env"]["GIT_NO_LAZY_FETCH"], "1")
            self.assertNotIn("fetch", args)
            return real(args, **kw)
        with patch("reporter.subprocess.run", side_effect=check):
            self.assertTrue(self.finished(["mine"]))
        self.assertEqual(index.stat().st_mtime_ns, before)
        self.assertFalse(marker.exists())

    def test_changed_evidence_starts_over(self):
        self.write("mine")
        job = self.job("completed", ["mine", "other"])
        self.assertFalse(self.see(job))
        self.write("other")
        self.assertFalse(self.see(job, later=61))
        self.assertEqual(self.see(job, later=61)[0]["luggage"]["dirty"], ["mine", "other"])
        git(self.root, "switch", "-qc", "reuse")
        self.assertFalse(self.see(job, later=61))


if __name__ == "__main__":
    unittest.main(testRunner=unittest.TextTestRunner(verbosity=2))
