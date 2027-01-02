"""The real reporter and a private tower, on a small copy of this machine's T3 Code records. The copy is changed the way T3 Code would change it."""
import http.client, json, os, shutil, socket, sqlite3, subprocess, sys, tempfile, time, urllib.request
from datetime import datetime, timezone
R = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."); D = tempfile.mkdtemp(prefix="mm-"); T = "orchestration_v2_projection_"; DB = D + "/t3/userdata/statev2.sqlite"; os.makedirs(os.path.dirname(DB))
now = lambda: datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"); fails = 0


def ok(n, v, x=""):
    global fails; fails += not v; print("pass" if v else "FAIL", n, x, flush=True)


src = sqlite3.connect("file:" + os.path.expanduser("~/.t3/userdata/statev2.sqlite") + "?mode=ro", uri=True); c = sqlite3.connect(DB, isolation_level=None); c.execute("pragma journal_mode=wal")
for t, w in (("projection_projects", ""), (T + "threads", ""), (T + "runs", ""), (T + "runtime_requests", ""), (T + "subagents", " limit 0"), (T + "turn_items", " where type='user_input_request' limit 50")):
    c.execute(src.execute("select sql from sqlite_master where type='table' and name=?", (t,)).fetchone()[0]); rows = src.execute(f"select * from {t}{w}").fetchall()
    if rows: c.executemany(f"insert into {t} values({','.join('?' * len(rows[0]))})", rows)
s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
json.dump({"address": "127.0.0.1", "port": port, "names": [], "self": "server", "org": "x", "machines": {"server": {"name": "Server", "ips": []}}, "viewers": {"phone": ["127.0.0.9"]}}, open(D + "/c.json", "w"))
open(D + "/t3bin", "w").write(f"""#!{sys.executable}
import json, sqlite3, sys, time
said = sys.stdin.read(); open({D + "/said"!r}, "a").write(json.dumps([sys.argv[1:], said]) + "\\n")
if said == "Refuse": sys.exit("Thread is waiting on a question this message does not answer.")
sqlite3.connect({DB!r}, isolation_level=None, timeout=5).execute("update {T}runtime_requests set status='resolved' where runtime_request_id=?", ("test-request",))
"""); os.chmod(D + "/t3bin", 0o755)
# This fixture owns the helper count. Don't import an arbitrary T3 helper or live standalone sessions.
env = {**os.environ, "HOME": D, "MEISTERMOTO_T3": D + "/t3bin", "MEISTERMOTO_ANSWERS": D + "/answers.json", "MEISTERMOTO_CONFIG": D + "/c.json", "MEISTERMOTO_DATA": D + "/data", "MEISTERMOTO_LOCAL": "1", "MEISTERMOTO_NO_GITHUB": "1", "MEISTERMOTO_T3_DB": DB, "MEISTERMOTO_TOWER": f"http://127.0.0.1:{port}"}
P = [subprocess.Popen(["node", "--disable-warning=ExperimentalWarning", "server.js"], cwd=R, env=env, stdout=subprocess.DEVNULL)]; time.sleep(1); P.append(subprocess.Popen([sys.executable, "-I", R + "/reporter.py"], env=env))
state = lambda: json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/state", timeout=5))


def until(f, secs=12):
    a = time.time()
    while time.time() - a < secs:
        try:
            if f(): return round(time.time() - a, 1)
        except OSError: pass
        time.sleep(.2)


try:
    run, th, raw = c.execute(f"select r.run_id, r.thread_id, r.payload_json from {T}runs r join {T}threads t on t.thread_id=r.thread_id where t.deleted_at is null and r.status='completed' and r.ordinal=(select max(ordinal) from {T}runs where thread_id=r.thread_id) order by r.requested_at desc limit 1").fetchone(); j = json.loads(raw)
    last = lambda: next((f["ph"][-1] for f in reversed(state()["flights"]) if f["id"].startswith(th + "@")), None); is_ = lambda k: (lambda: (last() or [0, ""])[1] == k)
    ok("it starts on the ground", until(is_("land")) is not None)

    def put(status, done=None, start=None):
        j.update(status=status, requestedAt=now() if start == "new" else j["requestedAt"], startedAt=now() if start else j.get("startedAt"), completedAt=done); c.execute(f"update {T}runs set status=?, requested_at=?, completed_at=?, payload_json=? where run_id=?", (status, j["requestedAt"], done, json.dumps(j), run)); c.execute(f"update {T}threads set updated_at=? where thread_id=?", (now(), th))

    put("running", start="new"); t = until(is_("air")); ok("a run starts, a plane takes off", t is not None, f"{t} s")
    cols = [r[1] for r in c.execute(f"pragma table_info({T}runtime_requests)")]; q = dict(zip(cols, c.execute(f"select * from {T}runtime_requests where kind='user_input' limit 1").fetchone())); key = next(r[1] for r in c.execute(f"pragma table_info({T}runtime_requests)") if r[5])
    q.update({key: "test-request", "thread_id": th, "status": "pending", "created_at": now(), "resolved_at": None}); c.execute(f"insert into {T}runtime_requests values({','.join('?' * len(cols))})", [q[k] for k in cols])
    item = lambda *o: c.execute(f"update {T}turn_items set thread_id=?, payload_json=? where rowid=(select min(rowid) from {T}turn_items)", (th, json.dumps({"requestId": "test-request", "questions": [{"id": "a", "question": "Which runway?", "options": [{"label": x} for x in o], "multiSelect": False}]})))
    item("Runway 1", "Runway 2"); t = until(is_("hold")); ok("it asks something, the tower says so", t is not None, f"{t} s")
    flight = lambda: next(f for f in reversed(state()["flights"]) if f["id"].startswith(th + "@")); said = lambda: [json.loads(l) for l in open(D + "/said")] if os.path.exists(D + "/said") else []

    def reply(**a):
        h = http.client.HTTPConnection("127.0.0.1", port, source_address=("127.0.0.9", 0)); f = flight(); h.request("POST", "/answer", json.dumps({"flight": f["id"], "ask": f["ask"]["id"], "answers": [a]}), {"content-type": "application/json", "origin": f"http://127.0.0.1:{port}"}); return h.getresponse().status

    ok("a refusal comes back", reply(say="Refuse") == 200 and until(lambda: flight()["ask"].get("sent", {}).get("state") == "failed") is not None and "does not answer" in flight()["ask"]["sent"]["error"], flight().get("ask")); ok("the choice goes out", reply(pick=[1]) == 200)
    t = until(is_("air")); ok("T3 Code's own command is given that thread and those words, once", said()[1:] == [[["thread", "send", "--json", th, "-"], "Runway 2"]], said()); ok("the flight keeps your answer", flight()["told"][0][1] == "Runway 2"); ok("answered, back to work", t is not None, f"{t} s")
    cols = [r[1] for r in c.execute(f"pragma table_info({T}subagents)")]; help_ = lambda: (state()["machines"][0]["help"], flight().get("help"))
    for i, st, child in (("h1", "running", "thread:subagent:x"), ("h2", "completed", "thread:subagent:y"), ("h3", "running", th)): c.execute(f"insert into {T}subagents values({','.join('?' * len(cols))})", [{**dict.fromkeys(cols, ""), "subagent_id": i, "thread_id": th, "status": st, "child_thread_id": child}[k] for k in cols])
    t = until(lambda: help_() == (1, 1)); ok("a helper inside its run is counted, one with a run of its own isn't counted twice", t is not None, help_())
    put("completed", done=now()); t = until(is_("land")); ok("the run ends, it lands", t is not None, f"{t} s")
    c.execute(f"alter table {T}runs rename column status to phase"); t = until(lambda: not state()["machines"][0]["ok"], 30); ok("T3 Code changes its records: the tower says it can't read them, planes stay", t is not None and len(state()["flights"]) > 0, f"{t} s, {state()['machines'][0]['error'][:60]}")
    c.execute(f"alter table {T}runs rename column phase to status"); t = until(lambda: state()["machines"][0]["ok"], 30); ok("and it recovers by itself", t is not None, f"{t} s")
finally:
    for p in P[::-1]: p.terminate(); p.wait()
    c.close(); shutil.rmtree(D)
sys.exit(bool(fails))
