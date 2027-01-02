"""Sets up a tower the way a new person would, in an empty home folder. Tailscale, gh and systemctl are stand-ins; the tower and the reporter are real."""
import http.client, json, os, select, shutil, signal, socket, subprocess, sys, tempfile, time
R = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")); D = tempfile.mkdtemp(prefix="mm-"); fails = 0
HOME, HOME2, BIN = D + "/home", D + "/home2", D + "/bin"
for d in (HOME, HOME2 + "/.claude/projects", BIN): os.makedirs(d)


def ok(n, v, x=""):
    global fails; fails += not v; print("pass" if v else "FAIL", n, "" if v else x, flush=True)


def tool(name, body):
    with open(f"{BIN}/{name}", "w") as f: f.write(body)
    os.chmod(f"{BIN}/{name}", 0o755)


device = lambda name, ip: {"HostName": name, "DNSName": name + ".example.ts.net.", "OS": "linux", "TailscaleIPs": [ip]}
tool("tailscale", "#!/bin/sh\ncat <<'X'\n" + json.dumps({"BackendState": "Running", "Self": device("tower", "127.0.0.5"), "Peer": {"a": device("my-phone", "127.0.0.9"), "b": device("my-server", "127.0.0.6")}}) + "\nX\n")
tool("gh", '#!/bin/sh\n[ "$1 $2" = "auth status" ] && exit 0\n[ "$1 $2" = "api user" ] && echo octocat && exit 0\necho "{}"\n')
tool("curl", f'#!/bin/sh\nexec {shutil.which("curl")} --interface 127.0.0.6 "$@"\n'); tool("loginctl", "#!/bin/sh\necho yes\n")
# starts what the service files say, the way systemd would
tool("systemctl", f"""#!{sys.executable}
import glob, json, os, shlex, subprocess, sys
base, pids = os.environ["HOME"], os.environ["HOME"] + "/pids"
if "enable" in sys.argv and "--now" in sys.argv:
    ran = {{}}
    for f in sorted(glob.glob(base + "/.config/systemd/user/*.service")):
        env, where, go = {{"HOME": base, "MEISTERMOTO_NO_GITHUB": "1"}}, base, []
        for l in open(f).read().splitlines():
            k, _, v = l.partition("="); v = v.replace("%%", "%")
            if k == "Environment": a, _, b = shlex.split(v)[0].partition("="); env[a] = b
            if k == "WorkingDirectory": where = v
            if k == "ExecStart": go = shlex.split(v)
        ran[os.path.basename(f)[:-8]] = subprocess.Popen(go, cwd=where, env=env, stdout=subprocess.DEVNULL, stderr=open(base + "/log", "a"), start_new_session=True).pid
    json.dump(ran, open(pids, "w"))
if "is-active" in sys.argv:
    p = json.load(open(pids)).get(sys.argv[-1]) if os.path.exists(pids) else None
    alive = not p or os.path.exists(f"/proc/{{p}}") and open(f"/proc/{{p}}/stat").read().split(")")[-1].split()[0] != "Z"
    print("active" if alive else "failed"); sys.exit(not alive)
""")
s = socket.socket(); s.bind(("127.0.0.1", 0)); PORT = s.getsockname()[1]; s.close()
env = {"PATH": BIN + ":" + os.environ["PATH"], "HOME": HOME}; CONFIG = HOME + "/.config/meistermoto/config.json"
setup = lambda *a, **e: subprocess.run(["node", R + "/setup.js", *a], env={**env, **e}, capture_output=True, text=True, timeout=60)


def stop_services(home):
    # The systemctl stub owns these children, so we cannot waitpid them.
    # Linux pidfds become readable at exit, even before a zombie is reaped.
    path = home + "/pids"
    try:
        with open(path) as f: services = json.load(f)
    except FileNotFoundError:
        return
    pending = {}
    try:
        for unit, pid in services.items():
            try: pending[os.pidfd_open(pid)] = (unit, pid)
            except ProcessLookupError: pass
        for sig, timeout in ((signal.SIGTERM, 5), (signal.SIGKILL, 2)):
            if not pending: break
            if sig == signal.SIGKILL:
                ok("services exit on SIGTERM", False, list(pending.values()))
            for fd in pending:
                try: signal.pidfd_send_signal(fd, sig)
                except ProcessLookupError: pass
            deadline = time.monotonic() + timeout
            while pending:
                exited, _, _ = select.select(list(pending), [], [], max(0, deadline - time.monotonic()))
                if not exited: break
                for fd in exited:
                    os.close(fd)
                    del pending[fd]
        if pending:
            raise TimeoutError(f"Services still running in {home}: {list(pending.values())}")
        os.unlink(path)
    finally:
        for fd in pending: os.close(fd)


def ask(who, url, to="127.0.0.1", host="localhost", method="GET"):
    h = http.client.HTTPConnection(to, PORT, source_address=(who, 0), timeout=5); h.request(method, url, headers={"host": host}); r = h.getresponse(); return r.status, r.read().decode()


try:
    r = subprocess.run(["node", "--disable-warning=ExperimentalWarning", R + "/server.js"], env=env, capture_output=True, text=True, timeout=20)
    ok("started without settings, the tower says what to run", r.returncode == 1 and "node setup.js" in r.stderr and "at " not in r.stderr.split("first.")[-1], r.stderr)
    r = setup(); ok("with nothing after it, it lists your devices and changes nothing", r.returncode == 1 and "my-phone" in r.stdout and "my-server" in r.stdout and not os.path.exists(CONFIG), r.stdout + r.stderr)
    r = setup("--view", "my-fone"); ok("a wrong name is caught", r.returncode == 1 and "my-fone" in r.stderr and not os.path.exists(CONFIG), r.stderr)
    r = setup("--view", "tower"); ok("it says this computer can't answer", r.returncode == 1 and "can’t answer" in r.stderr and not os.path.exists(CONFIG), r.stderr)
    r = setup("--view", "my-phone", "--machine", "my-server", "--port", str(PORT)); ok("it sets up and starts", r.returncode == 0 and "The tower is up" in r.stdout and f"http://tower.example.ts.net:{PORT}/install | sh" in r.stdout, r.stdout + r.stderr)
    c = json.load(open(CONFIG)); ok("the settings are right, and only yours to read", c == {"address": "127.0.0.5", "port": PORT, "names": ["tower", "tower.example.ts.net"], "self": "tower", "org": "octocat", "machines": {"tower": {"name": "tower", "ips": ["127.0.0.5"]}, "my-server": {"name": "my-server", "ips": ["127.0.0.6"]}}, "viewers": {"my-phone": ["127.0.0.9"]}} and os.stat(CONFIG).st_mode & 0o777 == 0o600, c)
    ok("the phone can open it by name", ask("127.0.0.9", "/", "127.0.0.5", "tower.example.ts.net")[0] == 200); ok("this computer can too", ask("127.0.0.1", "/")[0] == 200); ok("a device you didn't name can't", ask("127.0.0.8", "/", "127.0.0.5", "tower")[0] == 403)
    ok("only the phone may answer", json.loads(ask("127.0.0.1", "/answer", method="POST")[1])["error"].startswith("This device can’t") and "own page" in ask("127.0.0.9", "/answer", "127.0.0.5", "tower", "POST")[1])
    a = time.time(); heard = lambda: next(m for m in json.loads(ask("127.0.0.1", "/state")[1])["machines"] if m["id"] == "tower")["heard"]
    while not heard() and time.time() - a < 12: time.sleep(.3)
    ok("its own reporter is heard", heard() > 0, open(HOME + "/log").read())
    before = open(CONFIG).read(); r = setup("--view", "my-server"); ok("a second run changes nothing", r.returncode == 1 and "nothing was changed" in r.stderr and open(CONFIG).read() == before, r.stderr)
    units = [f"{HOME}/.config/systemd/user/{u}.service" for u in ("meistermoto", "meistermoto-reporter")]
    if shutil.which("systemd-analyze"): r = subprocess.run(["systemd-analyze", "--user", "verify", *units], capture_output=True, text=True); ok("systemd accepts both services", r.returncode == 0 and HOME not in r.stderr, r.stderr)

    # another machine joins, with Claude Code only
    e2 = {**env, "HOME": HOME2}; sh = ask("127.0.0.6", "/install", "127.0.0.5", "tower")[1]; r = subprocess.run(["sh"], input=sh, env=e2, capture_output=True, text=True, timeout=60)
    u2 = HOME2 + "/.config/systemd/user/meistermoto-reporter.service"; ok("another machine joins without T3 Code", r.returncode == 0 and "is reporting" in r.stdout and f"MEISTERMOTO_TOWER=http://127.0.0.5:{PORT}" in open(u2).read(), r.stdout + r.stderr)
    shutil.rmtree(HOME2 + "/.claude"); r = subprocess.run(["sh"], input=sh, env=e2, capture_output=True, text=True, timeout=60); ok("one with no agents is told so", r.returncode == 1 and "no T3 Code, Claude Code or Codex" in r.stderr, r.stderr)

    # one computer, no Tailscale
    stop_services(HOME)
    shutil.rmtree(HOME); os.makedirs(HOME); tool("tailscale", "#!/bin/sh\nexit 1\n")
    r = setup("--view", "my-phone"); ok("without Tailscale it says so", r.returncode == 1 and "--local" in r.stderr, r.stderr)
    r = setup("--local", "--org", "acme", "--port", str(PORT)); ok("--local works without it", r.returncode == 0 and "/install" not in r.stdout and json.load(open(CONFIG))["org"] == "acme" and ask("127.0.0.1", "/")[0] == 200, r.stdout + r.stderr + (open(HOME + "/log").read() if os.path.exists(HOME + "/log") else ""))
    try: ask("127.0.0.9", "/", "127.0.0.5"); shut = False
    except OSError: shut = True
    ok("and nothing else can reach it", shut)
finally:
    try:
        stop_services(HOME)
    finally:
        stop_services(HOME2)
    shutil.rmtree(D)
sys.exit(bool(fails))
