"""Replays this machine's real T3 Code history. At each sampled minute the tower's rules must find exactly the runs that T3 Code's own records say were going."""
import json, os, random, sqlite3, subprocess, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..")); import reporter
reporter.KEEP_HOURS = 24 * 400; t = reporter.T3(); jobs = t.report()["jobs"]
runs = t.rows("select r.started_at, r.completed_at from (select thread_id, json_extract(payload_json,'$.startedAt') started_at, completed_at from orchestration_v2_projection_runs) r join orchestration_v2_projection_threads h on h.thread_id=r.thread_id where h.deleted_at is null")
js = """import {flights,state} from '%s/../flights.js';let s='';for await(const c of process.stdin)s+=c;const {jobs,at}=JSON.parse(s);
console.log(JSON.stringify(at.map(T=>{const now=Date.parse(T);const j=jobs.map(j=>({...j,prs:[],runs:j.runs.filter(r=>r.started&&r.started<=T).map(r=>r.done&&r.done<=T?r:{...r,done:null,status:'running'})})).filter(j=>j.runs.length);return flights({m:{jobs:j}},new Map(),now).filter(f=>state(f)[1]==='air').length})))""" % os.path.dirname(os.path.abspath(__file__))
random.seed(4); pts = sorted({a for a, b in runs if a}); at = random.sample(pts, min(400, len(pts)))
got = json.loads(subprocess.run(["node", "--input-type=module", "-e", js], input=json.dumps({"jobs": [{"id": j["id"], "runs": j["runs"]} for j in jobs], "at": at}), capture_output=True, text=True, check=True).stdout)
want = [sum(1 for a, b in runs if a and a <= T and not (b and b <= T)) for T in at]
bad = [(T, g, w) for T, g, w in zip(at, got, want) if g != w]
print(f"{len(at)} moments, up to {max(want)} at once, {len(bad)} mismatches", bad[:5]); sys.exit(bool(bad))
