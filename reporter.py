#!/usr/bin/env python3
"""Tells the CTC tower what the agents on this machine are doing, and passes on answers given there.

It reads T3 Code's database, and the session records of Claude Code and Codex, all opened read-only. It sends
titles, times, open questions with their choices, folder and branch names, pull request numbers, how many helpers an
agent has working, and the names of the project files a running agent has changed. A session without a title is named by the start of its first prompt.
Nothing else from the conversation is sent, and nothing from inside the files.
It also sends how much is left of each subscription, with the account's ID scrambled so that two machines on one account can be told to share it.

The one thing it can do to an agent is answer a question that agent is asking right now, once, in words the
tower got from a listed phone or computer. It can't approve a permission prompt, start, stop or message an agent.
Only the Python standard library is needed.  --once prints one report and exits.
"""
import base64, datetime as dt, glob, hashlib, json, os, re, shutil, socket, sqlite3, struct, subprocess, sys, threading, time, urllib.parse, urllib.request

HOME = os.path.expanduser(os.environ.get("T3CODE_HOME", "~/.t3"))
DB = os.environ.get("MEISTERMOTO_T3_DB", os.path.join(HOME, "userdata", "statev2.sqlite"))
TOWER = os.environ.get("MEISTERMOTO_TOWER", "http://127.0.0.1:4320")
T3BIN = os.environ.get("MEISTERMOTO_T3") or shutil.which("t3") or shutil.which("t3", path=os.path.expanduser("~/.local/bin"))
STORE = os.environ.get("MEISTERMOTO_ANSWERS", os.path.expanduser("~/.local/share/meistermoto-reporter/answers.json"))
KEEP_HOURS = 30
OVER = ("completed", "failed", "cancelled", "interrupted", "rolled_back")
PR = re.compile(r"github\.com/([\w.-]+/[\w.-]+)/pull/(\d+)", re.I)
# the command with its options, so that only talking about it doesn't count
MAKES_PR = re.compile(r"gh pr create(?:\s|\\+n?)*-|pull_request_create")
T = "orchestration_v2_projection_"


def clip(s, n):
    s = " ".join(str(s or "").split())
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


# ---- questions, and passing on their answers
short = lambda s: hashlib.sha1(str(s).encode()).hexdigest()[:20]
FORM = 8  # more questions than this at once are answered in the app


class Refused(Exception):
    """The answer didn't get through, and why."""


def form(qs):
    """The questions the same way for every app. Choices are answered by their place in the list."""
    out = []
    for q in qs or []:
        opts = [o if isinstance(o, dict) else {"label": o} for o in q.get("options") or []]
        out.append({"text": str(q.get("question") or q.get("title") or q.get("header") or "It has a question.").strip()[:2000],
                    "options": [{"label": str(o.get("label") or o.get("title") or ""), "about": clip(o.get("description"), 300)} for o in opts],
                    "multi": bool(q.get("multiSelect")), "free": q.get("allowCustomAnswer") is not False})
    return out


def asking(i, since, qs, why):
    """What the tower is told about an open question. `why` says why it can't be answered from there, if it can't."""
    f = form(qs)
    if not why and not 0 < len(f) <= FORM:
        why = "many"
    return {"id": short(i), "since": since, "kind": "user_input", "text": clip(f[0]["text"] if f else "It has a question.", 400), "qs": f[:FORM], "can": not why, "why": why}


def words(q, a):
    """One answer as the text the agent gets: the labels that were picked, or the person's own words."""
    if a.get("say"):
        say = str(a["say"]).strip()
        if not q["free"]: raise Refused("It only takes one of its own choices.")
        if not say or len(say) > 4000: raise Refused("The answer is empty or too long.")
        return say
    pick = a.get("pick") or []
    if not pick or any(type(i) is not int or not 0 <= i < len(q["options"]) for i in pick) or len(pick) > 1 and not q["multi"]:
        raise Refused("That choice isn't on its list any more.")
    return ", ".join(q["options"][i]["label"] for i in sorted(set(pick)))


class Wire:
    """Codex's own local connection, the one its app uses: messages over a socket only this user can open."""

    def __init__(self, path):
        self.s, self.b, self.n = socket.socket(socket.AF_UNIX), b"", 0
        self.s.settimeout(10)
        self.s.connect(os.path.realpath(path))
        key = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall(f"GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n".encode())
        while b"\r\n\r\n" not in self.b: self.more()
        head, self.b = self.b.split(b"\r\n\r\n", 1)
        if b" 101 " not in head: raise OSError("Codex didn't take the connection")
        self.call("initialize", {"clientInfo": {"name": "ctc", "title": "CTC", "version": "1"}, "capabilities": {"experimentalApi": True}})
        self.send({"method": "initialized"})

    def more(self):
        d = self.s.recv(65536)
        if not d: raise OSError("Codex closed the connection")
        self.b += d

    def take(self, n):
        while len(self.b) < n: self.more()
        r, self.b = self.b[:n], self.b[n:]
        return r

    def frame(self, op, d):
        k, n = os.urandom(4), len(d)
        size = bytes([128 | n]) if n < 126 else b"\xfe" + struct.pack(">H", n) if n < 65536 else b"\xff" + struct.pack(">Q", n)
        self.s.sendall(bytes([128 | op]) + size + k + bytes(c ^ k[i % 4] for i, c in enumerate(d)))

    def send(self, o): self.frame(1, json.dumps(o).encode())

    def get(self):
        m = b""
        while True:
            a, b = self.take(2)
            n = b & 127
            if n > 125: n = struct.unpack(">H" if n == 126 else ">Q", self.take(2 if n == 126 else 8))[0]
            d = self.take(n)
            if a & 15 == 9: self.frame(10, d)
            elif a & 15 == 8: raise OSError("Codex closed the connection")
            elif a & 15 < 3:
                m += d
                if a & 128: return json.loads(m)

    def call(self, method, params):
        self.n += 1
        self.send({"id": self.n, "method": method, "params": params})
        end = time.time() + 15
        while time.time() < end:
            r = self.get()
            if r.get("id") == self.n and "method" not in r:
                if "error" in r: raise Refused(clip((r["error"] or {}).get("message") or "Codex refused it.", 200))
                return r.get("result")
        raise OSError("Codex didn't reply")


def git_root(path):
    """The Git folder a file or folder is in, if any."""
    while path not in ("/", ""):
        if os.path.exists(os.path.join(path, ".git")): return path
        path = os.path.dirname(path)
    return None


def git(root, *ask):
    """Asks Git one thing. It only reads: no locks, no hooks, no downloads, and nothing from the project is run."""
    r = subprocess.run(["git", "-C", root, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", *ask], stdin=subprocess.DEVNULL, capture_output=True, timeout=6,
                       env={**os.environ, "GIT_OPTIONAL_LOCKS": "0", "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0"})
    return r.stdout.decode("utf-8", "replace") if r.returncode == 0 else None


class Work:
    """Which files each running agent has changed and not landed yet, so the tower can see two agents on the same one.

    A file counts when Git says it differs from the main version, and either the agent's own record says it wrote it, or
    nobody else is in that folder and it changed since the agent took off."""
    DIFF = ("diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--ignore-submodules")
    MOST = 300

    def __init__(self):
        self.seen, self.repos = {}, {}

    def look(self, root):
        at, got = self.seen.get(root, (0, None))
        if time.time() - at < (12 if got else 60): return got
        got, names = None, lambda o: {x for x in (o or "").split("\0") if x}
        try:
            trunk = next((t for t in ((git(root, "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD") or "").strip(), "origin/main", "origin/master") if t and git(root, "rev-parse", "-q", "--verify", t + "^{commit}")), None)
            base = (git(root, "merge-base", "HEAD", trunk or "HEAD") or "").strip()
            if base:
                new, dirty = names(git(root, "ls-files", "-o", "--exclude-standard", "-z")), names(git(root, *self.DIFF, "HEAD"))
                got = {"base": base, "at": int(git(root, "show", "-s", "--format=%ct", base)), "branch": (git(root, "symbolic-ref", "-q", "--short", "HEAD") or "").strip(),
                       "all": names(git(root, *self.DIFF, base)) | new, "dirty": dirty | new, "common": (git(root, "rev-parse", "--path-format=absolute", "--git-common-dir") or root).strip()}
        except (OSError, subprocess.SubprocessError, ValueError) as e:
            print(f"can't ask Git about a folder: {type(e).__name__}", file=sys.stderr, flush=True)
        self.seen[root] = (time.time(), got)
        return got

    def since(self, root, g, start):
        """Files changed after `start`: by a commit made here, or not committed yet."""
        t = dt.datetime.fromisoformat(start.replace("Z", "+00:00")).timestamp()
        got = {x.strip("\n") for x in (git(root, "log", "--format=", "--name-only", "-z", "--no-merges", "--no-renames", f"--since=@{int(t)}", g["base"] + "..HEAD") or "").split("\0")}
        for f in g["dirty"]:
            p = os.path.join(root, f)
            while not os.path.lexists(p): p = os.path.dirname(p)  # a deleted file: when its folder last changed
            if os.lstat(p).st_mtime >= t: got.add(f)
        return got

    def add(self, jobs):
        """The jobs as they're sent: without the reporter's own notes, and with the work of the ones that are running."""
        mine, users = {}, {}
        for j in jobs:
            if j["runs"][-1]["status"] in OVER: continue
            wrote = {}
            for p in j.get("_wrote") or ():
                p = os.path.normpath(os.path.join(j.get("_cwd") or "/", p)); r = git_root(os.path.dirname(p))
                if r: wrote.setdefault(r, set()).add(os.path.relpath(p, r))
            home = git_root(j.get("_cwd") or "")
            if home: wrote.setdefault(home, set())
            mine[j["id"]] = wrote
            for r in wrote: users.setdefault(r, set()).add(j["id"])
        self.seen = {r: v for r, v in self.seen.items() if r in users}
        out = []
        for j in jobs:
            work, start = [], j["runs"][-1].get("started")
            for r, own in list(mine.get(j["id"], {}).items())[:8]:
                g = self.look(r)
                if not g: continue
                files = own & g["all"]
                try:
                    if start and len(users[r]) == 1: files |= self.since(r, g, start) & g["all"]
                except (OSError, subprocess.SubprocessError, ValueError): pass
                if not files: continue
                if r not in self.repos: self.repos[r] = repo_of(r)
                work.append({"repo": self.repos[r], "place": short(g["common"]), "dir": short(r), "branch": g["branch"], "base": iso(g["at"]), "files": sorted(files)[: self.MOST]})
            out.append({**{k: v for k, v in j.items() if k[0] != "_"}, "work": work})
        return out


def repo_of(root):
    """owner/name of a folder's GitHub remote, read from its git files."""
    try:
        while root != "/" and not os.path.exists(os.path.join(root, ".git")):
            root = os.path.dirname(root)
        g = os.path.join(root, ".git")
        if os.path.isfile(g):
            g = os.path.join(root, open(g).read().split("gitdir:", 1)[1].strip())
            common = os.path.join(g, "commondir")
            if os.path.isfile(common):
                g = os.path.normpath(os.path.join(g, open(common).read().strip()))
        urls = re.findall(r'\[remote "([^"]+)"\][^\[]*?url\s*=\s*(\S+)', open(os.path.join(g, "config")).read())
        url = dict(urls).get("origin") or (urls[0][1] if urls else "")
        m = re.search(r"github\.com[:/]([\w.-]+)/([\w.-]+?)(?:\.git)?/?$", url)
        return f"{m[1]}/{m[2]}".lower() if m else None
    except (OSError, IndexError):
        return None


class T3:
    def __init__(self):
        self.con = sqlite3.connect("file:" + urllib.parse.quote(DB) + "?mode=ro", uri=True, timeout=3)
        self.repos, self.prs, self.seen, self.files = {}, {}, {}, {}
        try:
            self.env = open(os.path.join(os.path.dirname(DB), "environment-id")).read().strip()
        except OSError:
            self.env = ""

    def rows(self, sql, *a):
        return self.con.execute(sql, a).fetchall()

    def version(self):
        return self.rows("pragma data_version")[0][0]

    def opened(self, thread, updated, p):
        """Pull requests this agent opened itself. One it only reviewed or mentioned doesn't count."""
        got = self.prs.setdefault(thread, set())
        for x in p.get("pullRequests") or []:
            if x.get("source") == "created":
                got.add(f"{x['repository'].lower()}#{x['number']}")
        since = self.seen.get(thread, "")
        if updated > since:
            for (raw,) in self.rows(
                f"select payload_json from {T}turn_items where thread_id=? and type in ('command_execution','dynamic_tool') and updated_at>=?"
                " and (instr(payload_json,'gh pr create')>0 or instr(payload_json,'pull_request_create')>0)", thread, since):
                j = json.loads(raw)
                out = j.get("output") if j.get("output") is not None else j.get("result")
                asked = json.dumps({k: v for k, v in j.items() if k not in ("output", "result")})
                if MAKES_PR.search(asked):
                    got.update(f"{r.lower()}#{n}" for r, n in PR.findall(out if isinstance(out, str) else json.dumps(out)))
            self.seen[thread] = updated
        return sorted(got)

    def wrote(self, thread, updated):
        """The files its agent changed, from T3 Code's own record of each change."""
        got, since = self.files.get(thread, (set(), ""))
        if updated > since:
            for one, many in self.rows(f"select json_extract(payload_json,'$.fileName'),json_extract(payload_json,'$.changes') from {T}turn_items where thread_id=? and type='file_change' and updated_at>=?", thread, since):
                got.update(p for p in [one] + [c.get("path") for c in json.loads(many or "[]")] if p)
            self.files[thread] = (got, updated)
        return got

    def asked(self, thread, rid):
        r = self.rows(f"select payload_json from {T}turn_items where thread_id=? and type='user_input_request' and instr(payload_json,?)>0 order by updated_at desc limit 1", thread, json.dumps(rid)[1:-1])
        return (json.loads(r[0][0]).get("questions") or []) if r else []

    def question(self, thread, rid, kind, at, n):
        """T3 Code's own command answers one question at a time, so a form with several is left to the app."""
        if kind != "user_input":
            return {"id": short(rid), "since": at, "kind": kind, "text": "It wants permission to go on.", "qs": [], "can": False, "why": "permission"}
        qs = self.asked(thread, rid)
        return asking(rid, at, qs, "t3" if not T3BIN else "many" if n > 1 or len(qs) != 1 or (qs[0].get("minSelections") or 1) > 1 else None)

    def answer(self, thread, ask, given):
        open_ = [r for (r,) in self.rows(f"select runtime_request_id from {T}runtime_requests where thread_id=? and status='pending' and kind='user_input'", thread)]
        rid = next((r for r in open_ if short(r) == ask), None)
        if not rid: raise Refused("It was already answered somewhere else.")
        said = words(form(self.asked(thread, rid))[0], given[0])
        def go():
            r = subprocess.run([T3BIN, "thread", "send", "--json", thread, "-"], input=said, text=True, capture_output=True, timeout=45, env={**os.environ, "T3CODE_HOME": HOME})
            if r.returncode: raise Refused(clip((r.stderr.strip() or r.stdout.strip() or "T3 Code refused it.").split("\n")[-1], 200))
        return go

    def helpers(self):
        """How many helpers each agent has working inside its own run. One with a run of its own is a job already."""
        try:
            return dict(self.rows(f"select thread_id,count(*) from {T}subagents where status not in ({','.join('?' * len(OVER))}) and coalesce(child_thread_id,'') not in (select thread_id from {T}runs) group by 1", *OVER))
        except sqlite3.Error:
            return {}  # an older T3 Code

    def report(self):
        cut = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=KEEP_HOURS)).strftime("%Y-%m-%dT%H:%M:%S")
        projects = {i: (n, w) for i, n, w in self.rows("select project_id,title,workspace_root from projection_projects")}
        over = ",".join("?" * len(OVER))
        runs, asks, jobs, helpers = {}, {}, [], self.helpers()
        for th, n, st, raw in self.rows(
            f"select thread_id,ordinal,status,payload_json from {T}runs where requested_at>=? or completed_at>=? or status not in ({over}) order by ordinal", cut, cut, *OVER):
            j = json.loads(raw)
            runs.setdefault(th, []).append({"n": n, "status": st, "asked": j.get("requestedAt"), "started": j.get("startedAt"), "done": j.get("completedAt"), "model": (j.get("modelSelection") or {}).get("model")})
        for th, rid, kind, at in self.rows(f"select thread_id,runtime_request_id,kind,created_at from {T}runtime_requests where status='pending' order by created_at"):
            asks.setdefault(th, []).append((rid, kind, at))
        for th, rs in runs.items():
            r = self.rows(f"select project_id,title,updated_at,payload_json,deleted_at from {T}threads where thread_id=?", th)
            if not r or r[0][4]:
                continue
            pid, title, updated, raw, _ = r[0]
            name, root = projects.get(pid, ("", ""))
            if root not in self.repos:
                self.repos[root] = repo_of(root) if root else None
            p, ask = json.loads(raw), asks.get(th)
            if ask:
                ask = self.question(th, *ask[0], len(ask))
            jobs.append({"id": th, "title": clip(title, 120), "project": clip(name, 60), "repo": self.repos[root], "model": rs[-1]["model"],
                         "app": p.get("providerInstanceId"), "runs": rs, "ask": ask, "prs": self.opened(th, updated, p), "parent": (p.get("lineage") or {}).get("parentThreadId"), "helpers": helpers.get(th, 0),
                         "_cwd": p.get("worktreePath") or root, "_wrote": set(self.wrote(th, updated)) if rs[-1]["status"] not in OVER else (),
                         "via": "t3", "url": f"https://app.t3.codes/threads/{self.env}/{urllib.parse.quote(th, safe='')}" if self.env else None})
        return {"v": 1, "ok": True, "jobs": jobs}


iso = lambda t: dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
HEAD = re.compile(r"--head[ =]+[\\'\"]*([\w./-]+)|branch '([\w./-]+)' set up to track")
TRUNK = ("main", "master", "HEAD", "")


class Session:
    """One Claude Code or Codex conversation. Each turn, from a prompt to the final answer, is one run."""

    def __init__(self, path):
        self.path, self.at = path, 0
        self.runs, self.ask, self.prs, self.heads = [], None, set(), set()
        self.title = self.first = self.model = self.cwd = self.entry = self.bridge = self.repo = None
        self.last, self.makes, self.msg, self.turn, self.root, self.wrote = "", set(), None, None, None, set()

    def lines(self):
        """What was added since the last look. A line still being written waits for the next one."""
        if os.path.getsize(self.path) < self.at:
            self.__init__(self.path)
        with open(self.path, "rb") as f:
            f.seek(self.at)
            for line in f:
                if not line.endswith(b"\n"):
                    return
                self.at += len(line)
                yield line

    @property
    def running(self):
        return bool(self.runs) and self.runs[-1]["status"] == "running"

    def start(self, t):
        if not self.running:
            self.runs.append({"n": len(self.runs) + 1, "status": "running", "asked": t, "started": t, "done": None, "model": self.model})

    def end(self, t, status):
        if self.running:
            self.runs[-1].update(status=status, done=max(t, self.runs[-1]["started"]))
        self.ask = None

    def job(self, key, cut, **more):
        runs = [{**r, "model": r["model"] or self.model} for r in self.runs if not r["done"] or r["done"] >= cut]
        repo = self.repo or (max(self.prs, key=lambda k: int(k.split("#")[1])).split("#")[0] if self.prs else None)
        ask = asking(self.ask["id"], self.ask["since"], self.ask["qs"], self.ask["why"]) if self.ask and self.running else None
        return {"id": key, "title": clip(self.title or self.first or "Untitled", 120), "project": clip(os.path.basename(self.cwd or ""), 60), "repo": repo,
                "model": self.model, "runs": runs, "ask": ask, "prs": sorted(self.prs), "heads": sorted(self.heads - set(TRUNK)), "url": None, "_cwd": self.cwd, "_wrote": set(self.wrote), **more} if runs else None


def stopped(job, t):
    """The program behind this session is gone, so its last turn never finished."""
    job["runs"][-1].update(status="interrupted", done=max(t, job["runs"][-1]["started"]))
    job["ask"] = None


class Claude:
    """Claude Code: one file per conversation, plus a small status file for each one that is open."""
    ASKS = ("AskUserQuestion", "ExitPlanMode")
    WRITES = {"Edit": "file_path", "Write": "file_path", "MultiEdit": "file_path", "NotebookEdit": "notebook_path"}
    WANT = (b'"type":"user"', b'"type":"assistant"', b'"type":"custom-title"', b'"type":"ai-title"', b'"type":"bridge-session"')

    def __init__(self):
        self.all, self.looked = {}, 0

    def read(self, s):
        for line in s.lines():
            if not any(w in line for w in self.WANT):
                continue
            try:
                j = json.loads(line)
            except ValueError:
                continue
            k, t = j.get("type"), max(j.get("timestamp") or "", s.last)
            if k == "custom-title": s.title = j.get("customTitle") or s.title
            elif k == "ai-title": s.title = s.title or j.get("aiTitle")
            elif k == "bridge-session": s.bridge = j.get("bridgeSessionId") or s.bridge
            if k == "assistant": s.wrote.update(filter(None, ((p.get("input") or {}).get(self.WRITES[p["name"]]) for p in (j.get("message") or {}).get("content") or [] if isinstance(p, dict) and p.get("type") == "tool_use" and p.get("name") in self.WRITES)))
            if k not in ("user", "assistant") or j.get("isSidechain"):
                continue
            s.heads.add(j.get("gitBranch") or "")
            s.last, s.entry, s.cwd = t, j.get("entrypoint") or s.entry, j.get("cwd") or s.cwd
            m = j.get("message") or {}
            parts = m.get("content") if isinstance(m.get("content"), list) else [{"type": "text", "text": str(m.get("content") or "")}]
            if k == "user":
                done = [p.get("tool_use_id") for p in parts if p.get("type") == "tool_result"]
                if done:
                    if s.ask and s.ask["id"] in done: s.ask = None
                    if s.makes & set(done): s.makes -= set(done); s.prs.update(f"{r.lower()}#{n}" for r, n in PR.findall(json.dumps(parts))[-1:])
                    continue
                text = " ".join(p.get("text", "") for p in parts if p.get("type") == "text").strip()
                if text.startswith("[Request interrupted"): s.end(t, "interrupted")
                elif not (j.get("isMeta") or j.get("isCompactSummary") or text.startswith(("<local-command", "<command-"))):
                    s.first = s.first or text; s.start(t)
                continue
            if j.get("isApiErrorMessage"):
                s.end(t, "failed"); continue
            if m.get("model") and m["model"] != "<synthetic>": s.model = m["model"]
            if not s.running:
                if m.get("id") == s.msg: continue
                if s.runs and s.runs[-1]["status"] == "completed" and m.get("stop_reason") == "tool_use": s.runs[-1].update(status="running", done=None)
                else: s.start(t)
            s.msg = m.get("id")
            for p in parts:
                if p.get("type") != "tool_use": continue
                asked = json.dumps(p.get("input"))
                if MAKES_PR.search(asked) or str(p.get("name")).endswith("pull_request_create"): s.makes.add(p.get("id")); s.heads.update(a or b for a, b in HEAD.findall(asked))
                if p.get("name") in self.ASKS:
                    s.ask = {"id": p.get("id"), "since": t, "qs": (p.get("input") or {}).get("questions") or [{"question": "It has a plan for you to look at."}], "why": "claude"}
            if m.get("stop_reason") in ("end_turn", "stop_sequence", "max_tokens", "refusal"): s.end(t, "completed")

    def helpers(self, f):
        """How many helpers it has working: each has a note that says when it finished, next to a record that grows until then."""
        n = 0
        for note in glob.glob(glob.escape(f[:-6]) + "/subagents/**/agent-*.meta.json", recursive=True):
            try: n += time.time() - os.path.getmtime(note[:-10] + ".jsonl") < 900 and not json.load(open(note)).get("finished")
            except (OSError, ValueError, AttributeError): pass
        return n

    def jobs(self, cut):
        if time.time() - self.looked > 10:
            self.looked, new = time.time(), {}
            for root in {os.path.realpath(p) for p in glob.glob(os.path.expanduser("~/.claude*/projects"))}:
                for f in glob.glob(root + "/*/*.jsonl"):
                    if os.path.getmtime(f) > time.time() - KEEP_HOURS * 3600: new[f] = self.all.get(f) or Session(f)
            self.all = new
        live, tells = {}, bool(glob.glob(os.path.expanduser("~/.claude*/sessions/")))
        for f in glob.glob(os.path.expanduser("~/.claude*/sessions/*.json")):
            try:
                j = json.load(open(f))
                if os.path.exists(f"/proc/{j['pid']}"): live[j["sessionId"]] = j
            except (OSError, ValueError, KeyError):
                pass
        out = []
        for f, s in list(self.all.items()):
            if s.entry == "t3-code" or not os.path.exists(f): continue
            self.read(s)
            sid = os.path.basename(f)[:-6]; now = live.get(sid) or {}; bridge = str(now.get("bridgeSessionId") or s.bridge or "").replace("cse_", "session_")
            # T3 Code's own sessions come from its database, and "claude -p" is a command another program ran
            if s.entry == "t3-code" or str(s.entry).startswith("sdk") and not bridge: continue
            s.repo = s.repo or (repo_of(s.cwd) if s.cwd else None)
            if now.get("nameSource") == "user": s.title = now.get("name") or s.title
            j = s.job("claude:" + sid, cut, via="claude", app="claudeAgent", url=f"https://claude.ai/code/{bridge}" if bridge else None)
            if not j: continue
            j["helpers"] = self.helpers(f) if now else 0
            if s.running:
                since = (now.get("statusUpdatedAt") or 0) / 1000
                if not now and (tells or time.time() - os.path.getmtime(f) > 900): stopped(j, s.last)
                elif now.get("status") == "idle" and iso(since) > s.last and time.time() - since > 6: j["runs"][-1].update(status="completed", done=iso(since)); j["ask"] = None
                elif (now.get("status") == "waiting" or now.get("waitingFor")) and not j["ask"]: j["ask"] = {"id": short(sid + str(since)), "since": iso(since), "kind": "command", "text": "It wants permission to go on.", "qs": [], "can": False, "why": "permission"}
            out.append(j)
        return out


class Codex:
    """Codex: a small database lists the conversations, and each one has a file that records its turns."""
    door = staticmethod(lambda s: os.path.join(s.root or "", "app-server-control/app-server-control.sock"))

    def answer(self, i, ask, given):
        """Sends it the way Codex's own app does: as a reply inside the turn that is asking."""
        s = self.all.get(i)
        if s: self.read(s)
        if not s or not s.ask or not s.running or short(s.ask["id"]) != ask: raise Refused("It was already answered somewhere else.")
        fs = form(s.ask["qs"])
        if len(given) != len(fs): raise Refused("It asked something else in the meantime.")
        reply = [{"questionItemId": json.dumps(["request_user_input_async", s.ask["id"], n], separators=(",", ":")), "question": f["text"], "answer": words(f, g)} for n, (f, g) in enumerate(zip(fs, given))]
        body = "<send_user_message_question_reply>\n" + json.dumps(reply, ensure_ascii=False) + "\n</send_user_message_question_reply>\n"
        return lambda: Wire(self.door(s)).call("turn/steer", {"threadId": i, "expectedTurnId": s.turn, "input": [{"type": "text", "text": body}]})

    def __init__(self):
        self.all, self.looked, self.open, self.checked, self.under = {}, 0, set(), 0, {}

    def read(self, s):
        for line in s.lines():
            h = line[:400]
            turn = b'"task_started"' in h or b'"task_complete"' in h or b'"turn_aborted"' in h
            if not (turn or b'"FileChange"' in h or b"request_user_input" in line or b"gh pr create" in line or b"set up to track" in line or b'_output"' in h and s.makes or s.ask and b'"role":"user"' in line[:900]):
                continue
            try:
                j = json.loads(line)
            except ValueError:
                continue
            p, t = j.get("payload") or {}, max(j.get("timestamp") or "", s.last)
            k, c = p.get("type"), p.get("call_id")
            s.last = t
            if k == "task_started": s.start(t); s.turn = p.get("turn_id")
            elif k == "task_complete": s.end(t, "completed")
            elif k == "turn_aborted": s.end(t, "interrupted")
            elif k == "item_completed": s.wrote.update((p.get("item") or {}).get("changes") or ())
            elif k == "message" and p.get("role") == "user": s.ask = None
            elif k in ("function_call", "custom_tool_call"):
                asked = str(p.get("arguments") or p.get("input") or "")
                if str(p.get("name")).startswith("request_user_input"):
                    try: qs = json.loads(asked).get("questions") or [{}]
                    except ValueError: qs = [{}]
                    waits = not str(p["name"]).endswith("async")
                    s.ask = {"id": c, "since": t, "qs": qs, "waits": waits, "why": "codex" if waits or not os.path.exists(self.door(s)) else None}
                if MAKES_PR.search(asked): s.makes.add(c); s.heads.update(a or b for a, b in HEAD.findall(asked))
            elif k in ("function_call_output", "custom_tool_call_output"):
                if s.ask and s.ask["id"] == c and s.ask["waits"]: s.ask = None
                o = json.dumps(p.get("output")); s.heads.update(b for a, b in HEAD.findall(o) if b)
                if c in s.makes: s.makes.discard(c); s.prs.update(f"{r.lower()}#{n}" for r, n in PR.findall(o)[-1:])

    def held(self):
        """The session files some program on this machine has open."""
        if time.time() - self.checked > 15:
            self.checked, self.open = time.time(), set()
            for d in glob.glob("/proc/[0-9]*/fd/*"):
                try: self.open.add(os.readlink(d))
                except OSError: pass
        return self.open

    def works(self, s):
        """Whether its turn is really going on. Once no program has its file open, the turn was cut off."""
        return s.running and (time.time() - os.path.getmtime(s.path) <= 30 or os.path.realpath(s.path) in self.held())

    def helpers(self):
        """How many helpers each conversation has working, counting a helper's own helpers too."""
        n = {}
        for i, (up, s) in self.under.items():
            if not os.path.exists(s.path): continue
            self.read(s)
            if not self.works(s): continue
            for _ in range(9):
                if up not in self.under: break
                up = self.under[up][0]
            n[up] = n.get(up, 0) + 1
        return n

    def jobs(self, cut):
        if time.time() - self.looked > 10:
            self.looked, new, under = time.time(), {}, {}
            for root in {os.path.realpath(p) for p in glob.glob(os.path.expanduser("~/.codex*/"))}:
                dbs = sorted(glob.glob(root + "/state_*.sqlite"), key=lambda p: int(re.sub(r"\D", "", os.path.basename(p)) or 0))
                if not dbs: continue
                con = sqlite3.connect("file:" + urllib.parse.quote(dbs[-1]) + "?mode=ro", uri=True, timeout=3)
                try:
                    for i, f, title, model, cwd, url, branch in con.execute(
                        "select id,rollout_path,coalesce(nullif(name,''),title),model,cwd,git_origin_url,git_branch from threads"
                        " where updated_at>=? and thread_source='user' and source<>'exec' and originator not like 'T3%'", (time.time() - KEEP_HOURS * 3600,)):
                        if not os.path.exists(f): continue
                        s = new[i] = self.all.get(i) or Session(f)
                        s.path = f  # archiving a conversation moves its file
                        m = re.search(r"github\.com[:/]([\w.-]+)/([\w.-]+?)(?:\.git)?/?$", url or "")
                        s.root, s.title, s.model, s.cwd, s.repo = root, title, model, cwd, f"{m[1]}/{m[2]}".lower() if m else s.repo or repo_of(cwd)
                        s.heads.add(branch or "")
                    for i, f, src in con.execute("select id,rollout_path,source from threads where updated_at>=? and thread_source='subagent'", (time.time() - KEEP_HOURS * 3600,)):
                        up = re.search(r'"parent_thread_id"\s*:\s*"([^"]+)"', src or "")
                        if not up or not os.path.exists(f): continue
                        s = self.under.get(i, (None, None))[1] or Session(f)
                        s.path, under[i] = f, (up[1], s)
                finally:
                    con.close()
            self.all, self.under = new, under
        out, helpers = [], self.helpers()
        for i, s in self.all.items():
            if not os.path.exists(s.path): continue  # just moved: the next look finds it
            self.read(s)
            j = s.job("codex:" + i, cut, via="codex", app="codex", url="codex://threads/" + i)
            if not j: continue
            j["helpers"] = helpers.get(i, 0)
            if s.running and not self.works(s): stopped(j, iso(os.path.getmtime(s.path)))
            out.append(j)
        return out


class Fuel:
    """How much is left of each subscription. Codex and Claude Code write it down themselves; Antigravity is asked, with its own command."""
    AGY = shutil.which("agy") or shutil.which("agy", path=os.path.expanduser("~/.local/bin"))

    def __init__(self):
        self.looked = self.asked = 0
        self.tanks, self.agy = [], None

    def homes(self):
        """The folder of every account: the usual ones, and those T3 Code was given, with the names they have there."""
        claude, codex = {os.path.expanduser("~"): None}, {os.path.realpath(p): None for p in glob.glob(os.path.expanduser("~/.codex*/"))}
        try: more = json.load(open(os.path.join(HOME, "userdata", "settings.json"))).get("providerInstances") or {}
        except (OSError, ValueError, AttributeError): more = {}
        for v in more.values():
            at = (v.get("config") or {}).get("homePath")
            to = {"claudeAgent": claude, "codex": codex}.get(v.get("driver"))
            if at and to is not None: to.setdefault(os.path.realpath(os.path.expanduser(at)), clip(v.get("displayName"), 40) or None)
        return claude, codex

    @staticmethod
    def claude(home, name):
        with open(os.path.join(home, ".claude.json")) as f: u = json.load(f).get("cachedUsageUtilization") or {}
        x, out = u.get("utilization") or {}, []
        for l in x.get("limits") or []:
            only = ((l.get("scope") or {}).get("model") or {}).get("display_name") if l.get("scope") else None
            if l.get("scope") and not only: continue
            out.append({"id": l["kind"] + (":" + only if only else ""), "name": only, "part": bool(only), "mins": 300 if l.get("group") == "session" else 10080, "left": 100 - l.get("percent_precise", l["percent"]), "resets": l.get("resets_at")})
        if not out:
            out = [{"id": i, "name": None, "part": False, "mins": m, "left": 100 - x[k]["utilization"], "resets": x[k].get("resets_at")} for k, i, m in (("five_hour", "session", 300), ("seven_day", "weekly_all", 10080)) if x.get(k)]
        if out: return {"app": "claude", "id": short("claude:" + u["accountUuid"]), "name": name, "read": iso(u["fetchedAtMs"] / 1000), "limits": out}

    @staticmethod
    def codex(home, name):
        with open(os.path.join(home, "auth.json")) as f: who = (json.load(f).get("tokens") or {}).get("account_id")
        if not who: return  # paid by the token, so there's no allowance
        new, files = {}, []
        for p in glob.iglob(os.path.join(home, "sessions/*/*/*/*.jsonl")):
            try: files.append((os.path.getmtime(p), p))
            except OSError: pass
        for _, p in sorted(files)[-8:]:
            with open(p, "rb") as f:
                f.seek(max(0, os.path.getsize(p) - 400_000))
                for line in reversed(f.read().split(b"\n")):
                    if b'"rate_limits":{' not in line[:3000]: continue
                    try: j = json.loads(line)
                    except ValueError: continue
                    r = (j.get("payload") or {}).get("rate_limits") if (j.get("payload") or {}).get("type") == "token_count" else None
                    if not r: continue
                    k = r.get("limit_id") or "codex"
                    if k not in new or j["timestamp"] > new[k][0]: new[k] = (j["timestamp"], r)
                    break
        out = []
        for k, (at, r) in new.items():
            for w in ("primary", "secondary"):
                if r.get(w): out.append({"id": f"{k}:{w}", "name": None if k == "codex" else r.get("limit_name") or k, "part": k != "codex", "mins": r[w]["window_minutes"], "left": 100 - r[w]["used_percent"], "resets": iso(r[w]["resets_at"]) if r[w].get("resets_at") else None, "read": at})
        if not out: return
        at, r = max(new.values(), key=lambda v: v[0]); c = r.get("credits") or {}
        return {"app": "codex", "id": short("codex:" + who), "name": name, "read": at, "limits": out, "credits": float(c["balance"]) if c.get("has_credits") and c.get("balance") else None}

    def ask(self):
        try:
            r = subprocess.run([self.AGY, "usage", "--json"], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=40)
            groups = json.loads(r.stdout)["command"]["data"]["groups"] if r.returncode == 0 else []
            out = [{"id": b["id"], "name": re.sub(r"\s+models$", "", g["name"], flags=re.I), "part": False, "mins": 300 if b["window"] == "5h" else 10080, "left": 100 * b["remaining_fraction"], "resets": b.get("reset_time")} for g in groups for b in g["buckets"] if b.get("window") in ("5h", "weekly")]
            # it doesn't say whose account it is, so each machine counts as its own
            if out: self.agy = {"app": "antigravity", "id": short("antigravity:" + socket.gethostname()), "name": None, "read": iso(time.time()), "limits": out}
        except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as e: print(f"can't read Antigravity's allowance: {type(e).__name__}", file=sys.stderr, flush=True)

    def look(self):
        if self.AGY and time.time() - self.asked > 300:
            self.asked = time.time()
            threading.Thread(target=self.ask, daemon=True).start()
        if time.time() - self.looked > 60:
            self.looked, self.tanks = time.time(), []
            for read, homes in zip((self.claude, self.codex), self.homes()):
                for home, name in homes.items():
                    try: self.tanks.append(read(home, name))
                    except FileNotFoundError: pass
                    except (OSError, ValueError, KeyError, TypeError, AttributeError) as e: print(f"can't read an allowance: {type(e).__name__}", file=sys.stderr, flush=True)
        return [t for t in [*self.tanks, self.agy] if t]


class Machine:
    """Everything on this machine. If one app's records can't be read, the others still count."""

    def __init__(self):
        self.t3 = self.ver = None
        self.looked, self.t3jobs = 0, []
        self.apps = {"Claude Code": Claude(), "Codex": Codex()}
        self.kept, self.work, self.fuel = {k: [] for k in self.apps}, Work(), Fuel()
        try: self.given = json.load(open(STORE))
        except (OSError, ValueError): self.given = {}

    def keep(self, i, **v):
        self.given[i] = v
        self.given = dict(list(self.given.items())[-300:])
        os.makedirs(os.path.dirname(STORE), exist_ok=True)
        with open(STORE + ".new", "w") as f: json.dump(self.given, f)
        os.replace(STORE + ".new", STORE)

    def answer(self, a):
        """Passes one answer on, at most once. It's written down before it's sent, so a restart can't send it again."""
        i, job, ask = str(a["id"]), str(a["job"]), str(a["ask"])
        old = self.given.get(i)
        if not old:
            try:
                if job.startswith("claude:"): raise Refused("Claude Code can't be answered from here.")
                go = self.apps["Codex"].answer(job[6:], ask, a["answers"]) if job.startswith("codex:") else (self.t3 or T3()).answer(job, ask, a["answers"])
                self.keep(i, ask=ask, ok=None)
                go()
                self.keep(i, ask=ask, ok=True)
            except Refused as e: self.keep(i, ask=ask, ok=False, error=str(e))
            except (OSError, sqlite3.Error, subprocess.SubprocessError, KeyError, IndexError, TypeError, ValueError) as e:
                print(f"answer not passed on: {type(e).__name__} {e}", file=sys.stderr, flush=True)
                self.keep(i, ask=ask, ok=None if i in self.given else False, error="" if i in self.given else "It couldn't be passed on.")
            self.ver = None
            old = self.given[i]
        return {"id": i, "ok": old["ok"] is True, "error": old.get("error") or ("" if old["ok"] else "It may not have arrived.")}

    def report(self):
        cut = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=KEEP_HOURS)).strftime("%Y-%m-%dT%H:%M:%S")
        cant = []
        for name, app in self.apps.items():
            try:
                self.kept[name] = app.jobs(cut)
            except (OSError, sqlite3.Error, KeyError, TypeError, ValueError, AttributeError) as e:
                cant.append(name)
                print(f"can't read {name}: {type(e).__name__} {e}", file=sys.stderr, flush=True)
        if os.path.exists(DB):
            try:
                self.t3 = self.t3 or T3()
                v = self.t3.version()
                if v != self.ver or time.time() - self.looked > 20:
                    self.t3jobs, self.ver, self.looked = self.t3.report()["jobs"], v, time.time()
            except (sqlite3.Error, KeyError, TypeError, ValueError) as e:
                self.t3 = self.ver = None
                return {"v": 1, "ok": False, "error": clip(f"{type(e).__name__}: {e}", 200), "jobs": []}
        # Codex writes an answer down only when its agent reads it, which can take a minute. It counts as answered once it's sent.
        sent = {v["ask"] for v in self.given.values() if v["ok"]}
        for j in self.kept["Codex"]:
            if j["ask"] and j["ask"]["id"] in sent: j["ask"] = None
        return {"v": 1, "ok": True, "cant": cant, "fuel": self.fuel.look(), "jobs": self.work.add(self.t3jobs + [j for k in self.kept for j in self.kept[k]])}


def send(body):
    req = urllib.request.Request(TOWER + "/report", json.dumps(body).encode(), {"content-type": "application/json", "user-agent": "meistermoto-reporter"})
    with urllib.request.urlopen(req, timeout=8) as r:
        return json.loads(r.read() or b"{}")


def main():
    here = Machine()
    if "--once" in sys.argv:
        print(json.dumps(here.report(), indent=1))
        return
    beat, told, results = 0, None, []
    while True:
        try:
            r = here.report()
            mark = hashlib.sha1(json.dumps(r, sort_keys=True).encode()).hexdigest()
            # it looks in more often while a question is open, so an answer doesn't wait
            if mark != told or results or time.time() - beat > (1 if any((j["ask"] or {}).get("can") for j in r["jobs"]) else 10):
                a = send({**(r if mark != told else {"v": 1, "same": True}), "results": results})
                told, beat, results = (None if a.get("again") else mark), time.time(), []
                results = [here.answer(x) for x in a.get("answers") or []]
                if results: continue
        except OSError as e:
            told = None
            print("tower not reached:", e, file=sys.stderr, flush=True)
            time.sleep(8)
        time.sleep(2)


if __name__ == "__main__":
    main()
