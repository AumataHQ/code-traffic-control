"""Compares the running tower with T3 Code's own records on this machine, every 30 seconds.  python3 test/day.py HOURS
A difference only counts if it is still there 8 seconds later. Writes one line per hour, and every real difference."""
import json, os, sqlite3, sys, time, urllib.request
LOG = os.path.expanduser("~/.local/share/meistermoto/day-check.log"); C = json.load(open(os.path.expanduser("~/.config/meistermoto/config.json"))); NAME = C["machines"][C["self"]]["name"]
OVER = ("completed", "failed", "cancelled", "interrupted", "rolled_back"); T = "orchestration_v2_projection_"
con = sqlite3.connect("file:" + os.path.expanduser("~/.t3/userdata/statev2.sqlite") + "?mode=ro", uri=True, timeout=5)


def say(s):
    with open(LOG, "a") as f: f.write(time.strftime("%Y-%m-%d %H:%M:%SZ ", time.gmtime()) + s + "\n")


def look():
    t3 = {r[0] for r in con.execute(f"select r.thread_id from {T}runs r join {T}threads h on h.thread_id=r.thread_id where h.deleted_at is null and r.status not in ({','.join('?' * 5)})", OVER)}
    s = json.load(urllib.request.urlopen(f"http://127.0.0.1:{C['port']}/state", timeout=5))
    up = {f["id"].rsplit("@", 1)[0]: f["ph"][-1] for f in s["flights"] if f["on"] == NAME and f["via"] == "t3" and f["ph"][-1][1] not in ("land", "stop")}
    running = {k for k, p in up.items() if p[1] in ("air", "hold") or p[2] in ("Waiting for its turn", "Waiting on another agent")}
    return t3, t3 ^ running


end, n, bad, most, hour = time.time() + 3600 * float(sys.argv[1]), 0, 0, 0, time.time() + 3600
say(f"started, {sys.argv[1]} hours")
while time.time() < end:
    try:
        t3, diff = look()
        if diff:
            time.sleep(8); diff &= look()[1]
        n += 1; most = max(most, len(t3))
        if diff: bad += 1; say(f"DIFFERENT {sorted(diff)}")
    except Exception as e:
        bad += 1; say(f"could not compare: {type(e).__name__} {e}")
    if time.time() > hour: say(f"so far {n} checks, {bad} different, up to {most} running at once"); hour += 3600
    time.sleep(min(30, max(0, end - time.time())))
say(f"finished: {n} checks, {bad} different, up to {most} running at once")
