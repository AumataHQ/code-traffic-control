"""Which files an agent is changing, judged on real Git folders in a throwaway home."""
import json, os, shutil, sqlite3, subprocess, sys, tempfile, time
D = os.path.realpath(tempfile.mkdtemp(prefix="mm-")); os.environ["HOME"] = D; os.environ["T3CODE_HOME"] = D + "/none"
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")); import reporter
fails = 0


def ok(n, v, x=""):
    global fails; fails += not v; print("pass" if v else "FAIL", n, "" if v else x)


def g(where, *a, at=None):
    t = {"GIT_AUTHOR_DATE": f"@{int(at)} +0000", "GIT_COMMITTER_DATE": f"@{int(at)} +0000"} if at else {}
    return subprocess.run(["git", "-C", where, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *a], check=True, capture_output=True, text=True, env={**os.environ, **t}).stdout.strip()


def put(where, f, s, at=None):
    p = os.path.join(where, f); os.makedirs(os.path.dirname(p), exist_ok=True); open(p, "w").write(s); at and os.utime(p, (at, at))


now = time.time(); old, start = now - 7200, now - 600
up, A = D + "/up.git", D + "/shop"; subprocess.run(["git", "init", "-q", "--bare", "-b", "main", up], check=True); subprocess.run(["git", "init", "-q", "-b", "main", A], check=True)
for f in ("a.js", "b.js", "c.js", "d.js", "stale.js"): put(A, f, "1\n", old)
put(A, ".gitignore", "junk/\n", old); g(A, "add", "."); g(A, "commit", "-qm", "one", at=old); g(A, "remote", "add", "origin", up); g(A, "push", "-qu", "origin", "main"); g(A, "remote", "set-url", "origin", "https://github.com/Acme/Shop.git")
B = D + "/wt/two"; g(A, "worktree", "add", "-q", "-b", "two", B)
job = lambda i, cwd, wrote=(), status="running": {"id": i, "runs": [{"status": status, "started": reporter.iso(start)}], "_cwd": cwd, "_wrote": set(wrote)}


def see(*jobs):
    W = reporter.Work(); r = {j["id"]: j for j in W.add(list(jobs))}; ok.last = r
    return {i: {f for w in j["work"] for f in w["files"]} for i, j in r.items()}


put(A, "stale.js", "left over\n", old + 60)
ok("nothing changed, nothing said", see(job("x", B)) == {"x": set()} and not any(k[0] == "_" for k in ok.last["x"]))
put(B, "a.js", "2\n"); put(B, "new/page.tsx", "x"); put(B, "junk/x.js", "x")
r = see(job("x", B)); w = ok.last["x"]["work"][0]; ok("alone in a folder: what changed since it took off, however it was changed", r["x"] == {"a.js", "new/page.tsx"}, r)
ok("with the project, the branch and the version it started from", (w["repo"], w["branch"], w["base"]) == ("acme/shop", "two", reporter.iso(int(old))), w)
r = see(job("y", A)); ok("what was already lying there isn't its doing", r["y"] == set(), r)
r = see(job("y", A, [A + "/stale.js"])); ok("unless its own record says it wrote it", r["y"] == {"stale.js"}, r)
r = see(job("x", B, [B + "/a.js"]), job("z", B, ["new/page.tsx"])); ok("two in one folder: each only has what it wrote", r == {"x": {"a.js"}, "z": {"new/page.tsx"}} and ok.last["x"]["work"][0]["dir"] == ok.last["z"]["work"][0]["dir"], r)
g(B, "add", "."); g(B, "commit", "-qm", "two"); r = see(job("x", B)); ok("still counts once it's committed", r["x"] == {"a.js", "new/page.tsx"}, r)
r = see(job("x", A, [B + "/a.js"])); ok("an agent working in another folder than its own", r["x"] == {"a.js", "new/page.tsx"} and ok.last["x"]["work"][0]["branch"] == "two", r)
put(B, "b.js", "2\n"); put(B, "b.js", "1\n"); r = see(job("x", B, [B + "/b.js"])); ok("changed and changed back is not a change", "b.js" not in r["x"], r)
os.remove(B + "/c.js"); r = see(job("x", B)); ok("a deleted file counts", "c.js" in r["x"], r)
C = D + "/wt/review"; g(A, "worktree", "add", "-q", "--detach", C, g(B, "rev-parse", "HEAD")); g(C, "checkout", "-q", "HEAD"); start = time.time() + 1; time.sleep(1.1); r = see(job("r", C)); ok("looking at someone's branch isn't changing it", r["r"] == set(), r); start = now - 600
r = see(job("x", B, status="completed")); ok("only while it's running", r["x"] == set(), r)
g(A, "checkout", "-q", "stale.js"); g(A, "merge", "-q", "--ff-only", "two"); g(A, "remote", "set-url", "origin", up); g(A, "push", "-q", "origin", "main"); g(A, "remote", "set-url", "origin", "https://github.com/Acme/Shop.git"); g(B, "checkout", "-q", "c.js")
r = see(job("x", B, [B + "/a.js"])); ok("landed work isn't pending any more", r["x"] == set(), r)
put(D + "/plain", "x.js", "x"); r = see(job("p", D + "/plain", [D + "/plain/x.js"])); ok("a folder without Git is left alone", r["p"] == set(), r)
E = D + "/evil"; subprocess.run(["git", "init", "-q", "-b", "main", E], check=True); put(E, "a.js", "1\n"); g(E, "add", "."); g(E, "commit", "-qm", "x", at=old); put(D, "bad.sh", "#!/bin/sh\ntouch " + D + "/ran\n"); os.chmod(D + "/bad.sh", 0o755); g(E, "config", "core.fsmonitor", D + "/bad.sh"); g(E, "config", "diff.external", D + "/bad.sh"); put(E, "a.js", "2\n"); os.path.exists(D + "/ran") and os.remove(D + "/ran")
before = os.stat(E + "/.git/index").st_mtime_ns; r = see(job("e", E)); ok("a project can't make it run anything, and nothing in the folder is written", r["e"] == {"a.js"} and not os.path.exists(D + "/ran") and os.stat(E + "/.git/index").st_mtime_ns == before, r)
shutil.rmtree(E + "/.git/objects"); sys.stderr = open(os.devnull, "w"); r = see(job("e", E), job("x", B, [])); ok("one broken folder doesn't stop the rest", r["e"] == set() and "x" in r, r)
# what each app's own records say it wrote
sys.stderr = sys.__stderr__; t = reporter.T3.__new__(reporter.T3); t.files = {}; t.con = sqlite3.connect(":memory:"); t.con.execute(f"create table {reporter.T}turn_items(thread_id,type,updated_at,payload_json)")
add = lambda at, **p: t.con.execute(f"insert into {reporter.T}turn_items values('th','file_change',?,?)", (at, json.dumps(p))); add("1", fileName="/w/a.js"); add("1", fileName="/w/b.js", changes=[{"path": "/w/b.js"}, {"path": "/w/c.js"}])
ok("T3 Code: every file of every change", t.wrote("th", "1") == {"/w/a.js", "/w/b.js", "/w/c.js"}); add("2", fileName="/w/d.js"); ok("T3 Code: and only what's new the next time", "/w/d.js" in t.wrote("th", "2") and "/w/d.js" not in reporter.T3.wrote(t, "other", "2"))
def session(app, *rows):
    open(D + "/s.jsonl", "w").writelines(json.dumps(r, separators=(",", ":")) + "\n" for r in rows); s = reporter.Session(D + "/s.jsonl"); app.read(s); return s.wrote
use = lambda name, **i: {"type": "assistant", "timestamp": "2026-01-01T00:00:00Z", "message": {"id": "m", "content": [{"type": "tool_use", "id": "t", "name": name, "input": i}]}}
ok("Claude Code: edits and new files, its helpers' too, not what it only read", session(reporter.Claude(), use("Edit", file_path="/w/a.js"), {**use("Write", file_path="/w/b.js"), "isSidechain": True}, use("Read", file_path="/w/c.js"), use("NotebookEdit", notebook_path="/w/n.ipynb")) == {"/w/a.js", "/w/b.js", "/w/n.ipynb"})
ok("Codex: its own list of changed files", session(reporter.Codex(), {"timestamp": "2026-01-01T00:00:00Z", "type": "event_msg", "payload": {"type": "item_completed", "item": {"type": "FileChange", "id": "e", "changes": {"/w/a.js": {"type": "add"}, "/w/b.js": {"type": "update"}}}}}) == {"/w/a.js", "/w/b.js"})
shutil.rmtree(D); sys.exit(bool(fails))
