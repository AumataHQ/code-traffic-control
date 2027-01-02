#!/usr/bin/env python3
"""Runs the real reporter and replay tests against a private, synthetic T3 history.

No machine history is read: a throwaway HOME is created, a minimal T3 SQLite
projection is built from the schema used by the repo's own tests, and the two
test scripts are exercised as subprocesses. The synthetic history contains
overlapping runs so replay has several moments with more than one plane in
the air. The HOME is removed at the end, whatever the outcome.
"""
import json, os, shutil, sqlite3, subprocess, sys, tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TT = "orchestration_v2_projection_"
from datetime import datetime, timedelta, timezone
# Keep the final 00:09 run in the past and within the 30-hour history window.
BASE = (datetime.now(timezone.utc) - timedelta(minutes=10)).strftime("%Y-%m-%dT")
# Synthetic runs: (thread, run, ordinal, status, started, completed). Several
# overlap so replay checks moments with multiple concurrent runs.
RUNS = [
    ("t1", "r1", 1, "completed", BASE + "00:00:00.000Z", BASE + "00:05:00.000Z"),
    ("t2", "r2", 1, "completed", BASE + "00:02:00.000Z", None),  # still live; overlaps r1/r3
    ("t3", "r3", 1, "completed", BASE + "00:03:00.000Z", BASE + "00:06:00.000Z"),
    ("t4", "r4", 1, "running", BASE + "00:04:00.000Z", None),
    ("t5", "r5", 1, "completed", BASE + "00:07:00.000Z", BASE + "00:08:00.000Z"),
    ("t6", "r6", 2, "running", BASE + "00:09:00.000Z", None),
]


def make_projection(path):
    """Minimal synthetic projection; columns match reporter.py's SQL and the repo's fixture schema."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    c = sqlite3.connect(path)
    c.executescript(f"""
        pragma journal_mode=wal;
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
    c.execute("insert into projection_projects values(?,?,?)", ("p1", "Sample project", "/nonexistent/sample-project"))
    for th, rid, ordinal, status, started, completed in RUNS:
        payload = {"requestedAt": started, "startedAt": started, "completedAt": completed,
                   "modelSelection": {"model": "sample-model"}, "pullRequests": [],
                   "worktreePath": "/nonexistent/sample-project", "sideChat": False}
        c.execute(f"insert into {TT}threads values(?,?,?,?,?,?)",
                  (th, "p1", f"Sample thread {th}", completed or started,
                   json.dumps({"worktreePath": "/nonexistent/sample-project", "sideChat": False}), None))
        c.execute(f"insert into {TT}runs values(?,?,?,?,?,?,?,?,?,?,?)",
                  (rid, th, ordinal, "sample", f"pt-{th}", status, started, completed,
                   json.dumps(payload), "instance-sample", 0))
        c.execute(f"insert into {TT}provider_threads values(?,?,?,?,?,?,?,?,?,?,?,?)",
                  (f"pt-{th}", th, None, "sample", f"sess-{th}", "active", ordinal, ordinal,
                   started, json.dumps({"nativeThreadRef": {"nativeId": f"native-{th}"}}), "sample", "instance-sample"))
    # A resolved user-input request template, as the reporter test copies it and makes it pending.
    c.execute(f"insert into {TT}runtime_requests values(?,?,?,?,?,?)",
              ("request-template", "t5", "user_input", "resolved", BASE + "00:07:30.000Z", BASE + "00:07:40.000Z"))
    c.execute(f"insert into {TT}turn_items values(?,?,?,?,?,?,?)",
              ("item-1", "t5", "user_input_request",
               json.dumps({"requestId": "request-template", "questions": [{"id": "a", "question": "Which runway?",
                   "options": [{"label": "Runway 1"}, {"label": "Runway 2"}], "multiSelect": False}]}),
               BASE + "00:07:30.000Z", "r5", None))
    c.commit()
    return c


def main():
    home = tempfile.mkdtemp(prefix="ctc-history-")
    db = os.path.join(home, ".t3", "userdata", "statev2.sqlite")
    os.makedirs(os.path.dirname(db), exist_ok=True)
    c = make_projection(db)
    c.close()
    env = {"PATH": os.environ["PATH"], "TZ": "UTC", "LANG": "C.UTF-8"}
    env.update(HOME=home, T3CODE_HOME=os.path.join(home, ".t3"), MEISTERMOTO_T3_DB=db,
               MEISTERMOTO_NO_GITHUB="1", MEISTERMOTO_LOCAL="1")
    # No real T3 binary or tower should be reachable from the fixture HOME.
    env.pop("MEISTERMOTO_T3", None)
    env["MEISTERMOTO_TOWER"] = "http://127.0.0.1:1"

    results = []
    try:
        for script, check in (("test/reporter.py", None), ("test/replay.py", "nonempty")):
            p = subprocess.run([sys.executable, script], cwd=ROOT, env=env,
                               capture_output=True, text=True)
            sys.stdout.write(p.stdout)
            sys.stderr.write(p.stderr)
            ok = p.returncode == 0
            if check == "nonempty" and ok:
                # replay must have reported results and zero mismatches
                ok = "mismatches" in p.stdout and ", 0 mismatches" in p.stdout
            results.append((script, ok, p.returncode))
            print(f"{'pass' if ok else 'FAIL'} {script} (exit {p.returncode})", flush=True)
    finally:
        shutil.rmtree(home, ignore_errors=True)
    sys.exit(0 if all(ok for _, ok, _ in results) else 1)


if __name__ == "__main__":
    main()
