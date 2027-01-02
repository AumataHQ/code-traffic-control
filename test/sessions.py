"""Claude Code and Codex records, written the way the two apps write them, in a throwaway home folder."""
import json, os, shutil, socket, sqlite3, struct, subprocess, sys, tempfile, threading, time
D = tempfile.mkdtemp(prefix="mm-"); os.environ["HOME"] = D; os.environ["T3CODE_HOME"] = D + "/none"
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")); import reporter
fails = 0; T0 = time.time() - 600


def ok(n, v, x=""):
    global fails; fails += not v; print("pass" if v else "FAIL", n, "" if v else x)


def at(m): return reporter.iso(T0 + m * 60)
def add(f, *rows):
    os.makedirs(os.path.dirname(f), exist_ok=True)
    with open(f, "a") as h: h.writelines(json.dumps(r, separators=(",", ":")) + "\n" for r in rows)


M = reporter.Machine()
def look(key):
    for a in M.apps.values(): a.looked = a.checked = 0
    r = M.report(); return next((j for j in r["jobs"] if j["id"] == key), None)


# ---- Claude Code
C = D + "/.claude/projects/-work/abc.jsonl"; os.makedirs(D + "/.claude/sessions"); os.makedirs(D + "/work/.git"); open(D + "/work/.git/config", "w").write('[remote "origin"]\n\turl = git@github.com:Acme/Shop.git\n')
base = {"entrypoint": "claude-desktop", "cwd": D + "/work", "gitBranch": "main", "isSidechain": False}
user = lambda m, text, **k: {"type": "user", "timestamp": at(m), "message": {"role": "user", "content": text}, **base, **k}
says = lambda m, i, stop, *parts, **k: {"type": "assistant", "timestamp": at(m), "message": {"id": i, "model": "claude-opus-5-6", "stop_reason": stop, "content": list(parts) or [{"type": "text", "text": "x"}]}, **base, **k}
use = lambda i, name, inp: {"type": "tool_use", "id": i, "name": name, "input": inp}
result = lambda m, i, text="ok": user(m, [{"type": "tool_result", "tool_use_id": i, "content": text}])
def live(status, m, pid=None, **k): json.dump({"pid": pid or os.getpid(), "sessionId": "abc", "status": status, "statusUpdatedAt": int((T0 + m * 60) * 1000), **k}, open(D + "/.claude/sessions/1.json", "w"))
last = lambda: look("claude:abc")["runs"][-1]
live("busy", 0); add(C, user(0, "Fix the cart")); j = look("claude:abc")
ok("Claude: a prompt starts a run, with the repo and a name", (last()["status"], j["repo"], j["title"]) == ("running", "acme/shop", "Fix the cart"), j)
add(C, says(1, "m1", "tool_use", use("t1", "AskUserQuestion", {"questions": [{"question": "Red or blue?"}]}))); ok("Claude: a question holds it", look("claude:abc")["ask"]["text"] == "Red or blue?")
add(C, result(2, "t1")); ok("Claude: an answer lets it go", look("claude:abc")["ask"] is None and last()["status"] == "running")
live("waiting", 2.5, waitingFor="permission prompt"); ok("Claude: waiting for permission holds it", look("claude:abc")["ask"]["kind"] == "command"); live("busy", 3)
add(C, says(3, "m2", "tool_use", use("t2", "Bash", {"command": "gh pr create --head fix/cart --title x"})), result(3.2, "t2", "https://github.com/Acme/Shop/pull/12\n")); j = look("claude:abc"); ok("Claude: its pull request is its own", (j["prs"], j["heads"]) == (["acme/shop#12"], ["fix/cart"]), j)
add(C, says(3.3, "m3", "tool_use", use("t3", "Bash", {"command": "grep 'gh pr create' notes"})), result(3.4, "t3", "https://github.com/Acme/Shop/pull/99")); ok("Claude: one it only read about isn't", look("claude:abc")["prs"] == ["acme/shop#12"])
add(C, user(3.5, "notes", isMeta=True), says(4, "m4", "end_turn"), says(4, "m4", "end_turn"), {"type": "custom-title", "customTitle": "Cart fix"}); live("idle", 4); j = look("claude:abc"); ok("Claude: the final answer ends the run", (len(j["runs"]), last()["status"], last()["done"], j["title"]) == (1, "completed", at(4), "Cart fix"), j)
add(C, user(5, "<local-command-stdout>x</local-command-stdout>")); ok("Claude: a local command isn't a run", len(look("claude:abc")["runs"]) == 1)
add(C, user(6, "And the header"), user(7, [{"type": "text", "text": "[Request interrupted by user]"}])); ok("Claude: stopped by hand", (last()["n"], last()["status"]) == (2, "interrupted"))
live("busy", 8); add(C, user(8, "Again")); ok("Claude: running again", last()["status"] == "running"); os.remove(D + "/.claude/sessions/1.json"); ok("Claude: closed in the middle, so it stopped", last()["status"] == "interrupted")
live("busy", 9); H = C[:-6] + "/subagents/agent-1"; add(H + ".jsonl", user(9, "Look it up", isSidechain=True)); note = lambda h=H, **k: (os.makedirs(os.path.dirname(h), exist_ok=True), json.dump({"agentType": "web-fetch", **k}, open(h + ".meta.json", "w"))); note(); ok("Claude: a helper at work is counted with its agent", look("claude:abc")["helpers"] == 1)
W = C[:-6] + "/subagents/workflows/w1/agent-2"; add(W + ".jsonl", user(9, "Check it", isSidechain=True)); note(W); ok("Claude: so is one a workflow started", look("claude:abc")["helpers"] == 2); note(finished=True); ok("Claude: a finished helper isn't", look("claude:abc")["helpers"] == 1)
os.utime(W + ".jsonl", (time.time() - 1000,) * 2); ok("Claude: nor one that went quiet long ago", look("claude:abc")["helpers"] == 0); os.utime(W + ".jsonl"); os.remove(D + "/.claude/sessions/1.json"); ok("Claude: nor any once the program is closed", look("claude:abc")["helpers"] == 0)
with open(C, "a") as h: h.write('{"type":"user","timest')
ok("Claude: a half-written line waits", look("claude:abc") is not None)
for n, e in (("t3", "t3-code"), ("cmd", "sdk-cli")): add(D + f"/.claude/projects/-work/{n}.jsonl", user(0, "x", entrypoint=e))
ok("Claude: T3 Code's own sessions and one-off commands aren't counted twice", look("claude:t3") is None and look("claude:cmd") is None)

# ---- Codex
os.makedirs(D + "/.codex"); db = sqlite3.connect(D + "/.codex/state_5.sqlite", isolation_level=None)
db.execute("create table threads(id,rollout_path,name,title,model,cwd,git_origin_url,git_branch,updated_at,thread_source,source,originator)")
row = lambda i, src="vscode", who="Codex Desktop", ts="user": (db.execute("insert into threads values(?,?,?,?,?,?,?,?,?,?,?,?)", (i, D + f"/.codex/sessions/{i}.jsonl", "", "Plan it", "gpt-6.3-astra", D, "https://github.com/Acme/Site.git", "main", time.time(), ts, src, who)), add(D + f"/.codex/sessions/{i}.jsonl", ev(0, "task_started")))
ev = lambda m, k, **p: {"timestamp": at(m), "ordinal": 1, "type": "event_msg", "payload": {"type": k, **p}}; it = lambda m, k, **p: {"timestamp": at(m), "ordinal": 1, "type": "response_item", "payload": {"type": k, **p}}
row("a"); X = D + "/.codex/sessions/a.jsonl"; last = lambda: look("codex:a")["runs"][-1]; keep = open(X)
j = look("codex:a"); ok("Codex: a turn starts a run", (last()["status"], j["repo"], j["model"]) == ("running", "acme/site", "gpt-6.3-astra"), j)
add(X, it(1, "function_call", name="request_user_input_async", call_id="q1", arguments=json.dumps({"questions": [{"title": "Ship it?"}]})), it(1, "function_call_output", call_id="q1", output='{"accepted":true}')); ok("Codex: a question holds it", look("codex:a")["ask"]["text"] == "Ship it?")
add(X, it(2, "message", role="user", content=[{"type": "input_text", "text": "yes"}])); ok("Codex: an answer lets it go", look("codex:a")["ask"] is None)
add(X, it(3, "custom_tool_call", name="exec", call_id="e1", input="git push; gh pr create --base main --head codex/ship --title x"), it(3, "custom_tool_call_output", call_id="e1", output="branch 'codex/ship' set up to track 'origin/codex/ship'.\nhttps://github.com/Acme/Site/pull/7\n")); j = look("codex:a"); ok("Codex: its pull request is its own", (j["prs"], j["heads"]) == (["acme/site#7"], ["codex/ship"]), j)
add(X, ev(4, "task_complete")); ok("Codex: the turn ends the run", (last()["status"], last()["done"]) == ("completed", at(4)))
add(X, ev(5, "task_started"), ev(6, "turn_aborted")); ok("Codex: stopped by hand", last()["status"] == "interrupted")
add(X, ev(7, "task_started")); os.utime(X, (time.time() - 60,) * 2); ok("Codex: quiet but still open, so it's running", last()["status"] == "running"); keep.close(); ok("Codex: nothing has it open any more, so it stopped", last()["status"] == "interrupted")
row("b", who="T3 Code"); row("c", src="exec"); row("d", ts="subagent"); ok("Codex: T3 Code's sessions, one-off commands and helpers aren't flights of their own", not any(look("codex:" + i) for i in "bcd"))
# helpers: each has a file of its own, and says which conversation started it
helper = lambda i, up: row(i, src=json.dumps({"subagent": {"thread_spawn": {"parent_thread_id": up, "depth": 1}}}), ts="subagent"); row("p"); [helper(*x) for x in (("h1", "p"), ("h2", "p"), ("h3", "h1"), ("h4", "b"))]
n = lambda: look("codex:p")["helpers"]; ok("Codex: helpers are counted with the agent that started them, and so are theirs", n() == 3 and not look("codex:h1"), n())
add(D + "/.codex/sessions/h2.jsonl", ev(1, "task_complete")); ok("Codex: a finished helper isn't", n() == 2, n()); os.utime(D + "/.codex/sessions/h3.jsonl", (time.time() - 60,) * 2); ok("Codex: nor one that was cut off", n() == 1, n())
add(D + "/.codex/sessions/p.jsonl", ev(2, "task_complete")); ok("Codex: one that works on after its agent finished still counts", n() == 1, n())
# answering Codex: a stand-in for its local server, which hears the same messages the real one does
door = D + "/.codex/app-server-control"; os.makedirs(door); heard, deny = [], []; srv = socket.socket(socket.AF_UNIX); srv.bind(door + "/app-server-control.sock"); srv.listen()


def serve():
    while True:
        s = srv.accept()[0]; w = reporter.Wire.__new__(reporter.Wire); w.s, w.b = s, b""
        try:
            while b"\r\n\r\n" not in w.b: w.more()
            w.b = b""; s.sendall(b"HTTP/1.1 101 Switching Protocols\r\n\r\n")
            while True:
                a, b = w.take(2); n = b & 127; n = struct.unpack(">H", w.take(2))[0] if n == 126 else n; k = w.take(4); d = bytes(c ^ k[i % 4] for i, c in enumerate(w.take(n)))
                if a & 15 != 1: continue
                m = json.loads(d); heard.append(m)
                if "id" not in m: continue
                o = json.dumps({"id": m["id"], **({"error": {"message": "no active turn"}} if deny and m["method"] == "turn/steer" else {"result": {}})}).encode(); s.sendall(b"\x89\x00" + bytes([129, len(o)]) + o)
        except OSError: s.close()


threading.Thread(target=serve, daemon=True).start(); row("e"); E = D + "/.codex/sessions/e.jsonl"; hold = open(E)
q = lambda m, c, name="request_user_input_async": add(E, ev(m, "task_started", turn_id="turn-" + c), it(m, "function_call", name=name, call_id=c, arguments=json.dumps({"questions": [{"title": "Ship it?", "options": ["Yes", "No"]}, {"title": "Why?"}]}))); give = lambda i, c, *a: M.answer({"id": i, "job": "codex:e", "ask": reporter.tag(c), "answers": list(a)})
q(8, "c1", "request_user_input"); a = look("codex:e")["ask"]; ok("Codex: one that only its app can answer isn't offered", (a["can"], a["why"]) == (False, "codex"), a); add(E, it(8, "function_call_output", call_id="c1", output="{}")); q(9, "c2"); a = look("codex:e")["ask"]; ok("Codex: the choices are passed along", a["can"] and [o["label"] for o in a["qs"][0]["options"]] == ["Yes", "No"] and len(a["qs"]) == 2, a)
r = give("x0", "c2", {"pick": [2]}, {"say": "x"}); ok("Codex: a choice that isn't there goes nowhere", not r["ok"] and not heard, r); r = give("x1", "c2", {"pick": [0]}, {"say": "It’s ready"}); m = heard[-1]; t = m["params"]["input"][0]["text"]; ok("Codex: the answer is sent into the turn that asked, in its app's own form", r["ok"] and m["method"] == "turn/steer" and (m["params"]["threadId"], m["params"]["expectedTurnId"]) == ("e", "turn-c2") and json.loads(t.split("\n")[1]) == [{"questionItemId": '["request_user_input_async","c2",0]', "question": "Ship it?", "answer": "Yes"}, {"questionItemId": '["request_user_input_async","c2",1]', "question": "Why?", "answer": "It’s ready"}], (r, m))
n = len(heard); ok("the same answer is never sent twice", give("x1", "c2", {"pick": [0]}, {"say": "It’s ready"})["ok"] and len(heard) == n); M = reporter.Machine(); look("codex:e"); ok("not even after a restart", give("x1", "c2", {"pick": [1]}, {"say": "x"})["ok"] and len(heard) == n); ok("Codex: it counts as answered once it's sent", look("codex:e")["ask"] is None)
add(E, it(10, "message", role="user", content=[])); r = give("x2", "c2", {"pick": [0]}, {"say": "x"}); ok("answered somewhere else: nothing is sent", not r["ok"] and "somewhere else" in r["error"] and len(heard) == n, r); q(11, "c3"); look("codex:e"); deny.append(1); r = give("x3", "c3", {"pick": [0]}, {"say": "x"}); ok("Codex: its refusal is passed back, and the question stays open", r["error"] == "no active turn" and look("codex:e")["ask"], r)
M.keep("x4", ask="z", ok=None); r = give("x4", "c3", {"pick": [0]}, {"say": "x"}); ok("cut off halfway: it says it may not have arrived, and doesn't try again", not r["ok"] and "may not have arrived" in r["error"], r); ok("Claude Code isn't answered from here", not M.answer({"id": "x5", "job": "claude:abc", "ask": "z", "answers": []})["ok"]); hold.close()
sys.stderr = sys.__stderr__; n = len(look("codex:e")["runs"]); os.makedirs(D + "/.codex/archived"); shutil.move(E, D + "/.codex/archived/e.jsonl"); M.apps["Codex"].looked = time.time(); r = M.report(); ok("Codex: a conversation being archived doesn't hide the others", r["cant"] == [] and any(j["id"] == "codex:a" for j in r["jobs"]), r["cant"])
db.execute("update threads set rollout_path=? where id='e'", (D + "/.codex/archived/e.jsonl",)); j = look("codex:e"); ok("Codex: and it's followed to where it went", j and len(j["runs"]) == n, j); sys.stderr = open(os.devnull, "w")
db.execute("alter table threads rename column rollout_path to elsewhere"); sys.stderr = open(os.devnull, "w"); [setattr(a, "looked", 0) for a in M.apps.values()]; r = M.report(); ok("Codex changes its records: that's said, and the rest still counts", r["cant"] == ["Codex"] and any(j["id"] == "codex:a" for j in r["jobs"]) and any(j["via"] == "claude" for j in r["jobs"]), r["cant"])
db.close()

# ---- fuel: what the apps write down about each account
F = reporter.Fuel(); F.AGY = None; get = lambda: (setattr(F, "looked", 0), F.look())[1]; ok("Fuel: nothing written down, no gauge", get() == [], F.tanks)
def cc(home, who, used, **k): os.makedirs(home, exist_ok=True); json.dump({"cachedUsageUtilization": {"fetchedAtMs": T0 * 1000, "accountUuid": who, "utilization": {"limits": [{"kind": "weekly_all", "group": "weekly", "percent": used, "percent_precise": used + .5, "resets_at": at(999), "scope": None}, {"kind": "weekly_scoped", "group": "weekly", "percent": 2, "resets_at": at(999), "scope": {"model": {"display_name": "Fable"}}}], **k}}}, open(home + "/.claude.json", "w"))
cc(D, "me@secret", 30); t = get()[0]; ok("Fuel: Claude's week, and one model's own limit", [(l["left"], l["name"], l["part"], l["mins"]) for l in t["limits"]] == [(69.5, None, False, 10080), (98, "Fable", True, 10080)], t); ok("Fuel: the account's ID stays here", "secret" not in json.dumps(t))
cc(D + "/second", "me@secret", 10); cc(D + "/third", "other", 80); os.makedirs(D + "/none/userdata"); json.dump({"providerInstances": {i: {"driver": "claudeAgent", "displayName": "Claude " + i, "config": {"homePath": D + "/" + i}} for i in ("second", "third", "gone")}}, open(D + "/none/userdata/settings.json", "w")); l = get(); ok("Fuel: T3 Code's other accounts are found, and one account in two places is one tank", len(l) == 3 and len({x["id"] for x in l}) == 2 and l[2]["name"] == "Claude third", l)
json.dump({"cachedUsageUtilization": {"fetchedAtMs": T0 * 1000, "accountUuid": "o", "utilization": {"five_hour": {"utilization": 40, "resets_at": at(60)}, "seven_day": None}}}, open(D + "/third/.claude.json", "w")); ok("Fuel: Claude's older form is read too", [(x["left"], x["mins"]) for x in get()[2]["limits"]] == [(60, 300)])
S = D + "/.codex/sessions/2026/12/31"; rate = lambda m, used, **k: ev(m, "token_count", rate_limits={"limit_id": "codex", "primary": {"used_percent": used, "window_minutes": 10080, "resets_at": int(T0) + 9999}, "secondary": None, "credits": {"has_credits": True, "balance": "12.5"}, **k})
add(S + "/a.jsonl", rate(5, 60), rate(1, 40)); add(S + "/b.jsonl", rate(3, 50), ev(4, "x")); cx = lambda: next((x for x in get() if x["app"] == "codex"), None); ok("Fuel: a Codex paid by the token has no tank", cx() is None)
json.dump({"tokens": {"account_id": "acc-secret", "access_token": "tok-secret"}}, open(D + "/.codex/auth.json", "w")); add(S + "/a.jsonl", rate(6, 61)); t = cx(); ok("Fuel: Codex's newest reading, from any session", (t["limits"][0]["left"], t["credits"]) == (39, 12.5), t); ok("Fuel: and nothing of its sign-in", "secret" not in json.dumps(t))
open(D + "/.claude.json", "w").write("{half"); ok("Fuel: one that can't be read doesn't hide the others", len(get()) == 3 and M.report()["ok"])
F.AGY = D + "/agy"; open(F.AGY, "w").write("#!/bin/sh\n[ \"$*\" = 'usage --json' ] && echo '" + json.dumps({"command": {"data": {"groups": [{"name": "Gemini Models", "buckets": [{"id": "g", "window": "weekly", "remaining_fraction": .25, "reset_time": at(99)}, {"id": "h", "window": "5h", "remaining_fraction": 1}]}]}}}) + "'\n"); os.chmod(F.AGY, 0o755); F.ask(); ok("Fuel: Antigravity is asked", [(x["name"], x["left"], x["mins"], x["resets"]) for x in F.agy["limits"]] == [("Gemini", 25, 10080, at(99)), ("Gemini", 100, 300, None)], F.agy)
F.looked = F.asked = time.time()
F.refresh(1)
ok("Fuel: a tower request bypasses both read intervals", F.looked == F.asked == 0)
F.look()
F.worker.join(3)
before = F.worker
F.refresh(1)
F.look()
ok("Fuel: a retried request never repeats a provider check", F.worker is before and not F.checking())
open(F.AGY, "w").write("#!/bin/sh\necho 'Error: Please sign in'; exit 1\n"); F.agy = None; F.ask(); ok("Fuel: signed out, no gauge", F.agy is None)
shutil.rmtree(D); sys.exit(bool(fails))
