#!/usr/bin/env python3
"""CTC subscription usage. Run under python3 -I. --once scans into a disposable
database, prints counts only and never contacts the tower. The service keeps
hashed file cursors, account observations and a durable outbox in MEISTERMOTO_USAGE_DIR.
"""
import collections
import contextlib
import datetime
import fcntl
import glob
import hashlib
import http.client
import json
import os
import re
import secrets
import shutil
import socket
import sqlite3
import stat
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

TOWER = os.environ.get("MEISTERMOTO_TOWER", "http://127.0.0.1:4320")
STATE = os.path.expanduser(os.environ.get("MEISTERMOTO_USAGE_DIR", "~/.local/share/meistermoto-usage"))
T3 = os.path.expanduser(os.environ.get("T3CODE_HOME", "~/.t3"))
CHUNK = 4 * 1024 * 1024
LINE = 256 * 1024
PAUSE = 0.005
IDENTIFIER = re.compile(r"[A-Za-z0-9._:\[\]-]{1,60}")
BAR_TEXT = re.compile(r"[A-Za-z0-9 ._:+()\-]+")
reported = set()
ERROR_LOG = None


def error(e):
    kind = type(e).__name__
    if kind not in reported:
        print(kind, file=sys.stderr, flush=True)
        reported.add(kind)
        if ERROR_LOG:
            # launchd has no journal. Keep only exception types, even when a
            # server reply, file name or malformed record is in the exception.
            with contextlib.suppress(OSError):
                with open(ERROR_LOG, "ab") as stream:
                    os.fchmod(stream.fileno(), 0o600)
                    line = (kind + "\n").encode()
                    if stream.tell() + len(line) > 32768:
                        stream.truncate(0)
                    stream.write(line)


def now():
    return time.time_ns() // 1_000_000


def clock():
    return int(time.monotonic() * 1000)


def stamp(value):
    if isinstance(value, str):
        # Python 3.9 doesn't understand Z or arbitrary fractional precision.
        value = re.sub(r"\.(\d+)", lambda m: "." + m[1][:6].ljust(6, "0"), value)
        try:
            t = datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
            if not t.tzinfo:
                t = t.replace(tzinfo=datetime.timezone.utc)
            return round(t.timestamp() * 1000)
        except (ValueError, OverflowError, OSError):
            return None
    if type(value) in (int, float) and 0 < value < 1e15:
        return int(value if value >= 1e12 else value * 1000)
    return None


def ident(value):
    if isinstance(value, str) and IDENTIFIER.fullmatch(value):
        return value


def count(n):
    return n if type(n) is int and 0 <= n < 2**53 else 0


def lost(db, n):
    if n:
        db.execute("""insert into counter values('lost',?)
            on conflict(name) do update set n=n+excluded.n""", (n,))


def obj(value):
    return value if isinstance(value, dict) else {}


def pack(value):
    return json.dumps(value, separators=(",", ":"), allow_nan=False)


def key(*fields):
    return hashlib.sha256(pack(fields).encode()).hexdigest()[:32]


_TANK_HEX = re.compile(r"[0-9a-f]{20}")
_tank_alias_state = [None, None]


def unique_aliases(pairs):
    if len(dict(pairs)) != len(pairs):
        raise ValueError("duplicate tank alias")
    return dict(pairs)


def tank_aliases():
    """Optional private local map of new account tank IDs to established ones.

    The file is never sent anywhere and holds only hashed IDs, never raw account data.
    A missing file means no mapping. Anything malformed is rejected with ValueError.
    """
    path = os.path.expanduser(os.environ.get("MEISTERMOTO_TANK_ALIASES") or "~/.local/share/meistermoto-usage/tank-aliases.json")
    try:
        info = os.stat(path)
    except FileNotFoundError:
        return {}
    except OSError as e:
        raise ValueError("invalid tank aliases") from e
    key = (path, info.st_ino, info.st_mtime_ns, info.st_size)
    if _tank_alias_state[0] == key:
        return _tank_alias_state[1]
    try:
        with open(path, "rb") as f:
            data = json.loads(f.read(), object_pairs_hook=unique_aliases)
    except (OSError, ValueError) as e:
        raise ValueError("invalid tank aliases") from e
    if (not isinstance(data, dict)
            or any(not isinstance(k, str) or not isinstance(v, str)
                   or not _TANK_HEX.fullmatch(k) or not _TANK_HEX.fullmatch(v) for k, v in data.items())
            or len(set(data.values())) != len(data) or set(data).intersection(data.values())):
        raise ValueError("invalid tank aliases")
    _tank_alias_state[0], _tank_alias_state[1] = key, data
    return data


def mapped_tank_id(app, account):
    # Deliberately identical to reporter.Fuel: sha256 of "app:account", then any local alias.
    new = hashlib.sha256((app + ":" + account).encode()).hexdigest()[:20]
    return tank_aliases().get(new, new)


def tank(app, account):
    if isinstance(account, str) and account:
        return mapped_tank_id(app, account)


def config(path, failed=error):
    try:
        with open(path, "rb") as f:
            data = json.loads(f.read(8 * 1024 * 1024))
            if not isinstance(data, dict):
                raise ValueError()
            return data
    except FileNotFoundError:
        return {}
    except (OSError, ValueError, RecursionError) as e:
        e.filename = path
        failed(e)
        return None


def homes(failed):
    """Provider home, including nonstandard homes configured in T3."""
    paths = {
        "claude": ["~/.claude*", "~/fleet-evals/runs/*/*/*/home/.claude", T3 + "/*/claude*"],
        "codex": ["~/.codex*", "~/multica_workspaces/*/*/codex-home",
                  "~/.paperclip/instances/*/companies/*/codex-home",
                  "~/Library/Application Support/Turnstone/provider-state/.account-homes/*/home",
                  T3 + "/*/codex*", "~/.hermes/*codex*"],
    }
    found = {(app, os.path.expanduser("~/." + app)) for app in ("claude", "codex")}
    for app, patterns in paths.items():
        for pattern in patterns:
            for d in glob.iglob(os.path.expanduser(pattern) + "/"):
                found.add((app, os.path.normpath(d)))
    for app, var in (("claude", "CLAUDE_CONFIG_DIR"), ("codex", "CODEX_HOME")):
        if os.environ.get(var):
            found.add((app, os.path.expanduser(os.environ[var])))
    settings = config(os.path.join(T3, "userdata", "settings.json"), failed) or {}
    for provider in obj(settings.get("providerInstances")).values():
        app = {"claudeAgent": "claude", "codex": "codex"}.get(obj(provider).get("driver"))
        path = obj(obj(provider).get("config")).get("homePath")
        if app and isinstance(path, str) and path:
            found.add((app, os.path.expanduser(path)))
    return found


def bar_text(value, maximum=60):
    return isinstance(value, str) and len(value) <= maximum and BAR_TEXT.fullmatch(value)


def bar(app, who, part, name, minutes, used, reset, read, plan, seen=None):
    if not (who and read and bar_text(part) and (name is None or bar_text(name, 40)) and count(minutes) and
            type(used) in (int, float) and 0 <= used <= 100):
        return
    return dict(app=app, tank=who, part=part, name=name, scoped=bool(name), mins=minutes,
                left=100 - used, resets=stamp(reset), read=read, seen=seen, plan=ident(plan))


def claude_bars(cache, plan, seen):
    who = tank("claude", cache.get("accountUuid"))
    read = stamp(cache.get("fetchedAtMs"))
    data = obj(cache.get("utilization"))
    limits = data.get("limits")
    if not limits:
        for field, part, mins in (("five_hour", "session", 300), ("seven_day", "weekly_all", 10080)):
            x = obj(data.get(field))
            yield bar("claude", who, part, None, mins, x.get("utilization"), x.get("resets_at"), read, plan, seen)
    elif isinstance(limits, list):
        for x in limits:
            x = obj(x)
            name = obj(obj(x.get("scope")).get("model")).get("display_name")
            part = x.get("kind")
            if not bar_text(part) or (x.get("scope") and not bar_text(name, 40)):
                continue
            yield bar("claude", who, part + (":" + name if name else ""), name,
                      300 if x.get("group") == "session" else 10080,
                      x.get("percent_precise", x.get("percent")), x.get("resets_at"), read, plan, seen)


def codex_bars(limits, who, read):
    part = limits.get("limit_id") or "codex"
    if not bar_text(part):
        return
    name = None if part == "codex" else limits.get("limit_name") or part
    for window in ("primary", "secondary"):
        w = obj(limits.get(window))
        if w:
            yield bar("codex", who, part + ":" + window, name, w.get("window_minutes"),
                      w.get("used_percent"), w.get("resets_at"), read, limits.get("plan_type"))


def due(data):
    return max(data.get("at") or 0, data.get("read") or 0, data.get("seen") or 0)


def open_db(folder):
    path = ":memory:"
    if folder:
        os.makedirs(folder, mode=0o700, exist_ok=True)
        os.chmod(folder, 0o700)
        path = os.path.join(folder, "usage.db")
        os.close(os.open(path, os.O_CREAT | os.O_RDWR, 0o600))
        os.chmod(path, 0o600)
    db = sqlite3.connect(path)
    db.executescript("""
        pragma journal_mode=wal;
        pragma synchronous=full;
        create table if not exists cursor(file primary key, inode, size, mtime, pos, checkhash, context, complete);
        create table if not exists login(home, since, tank, confirmed, primary key(home,since));
        create table if not exists request(k primary key, output, uncertain, unassigned, tank, at) without rowid;
        create table if not exists session(id primary key, independent default 0);
        create table if not exists alias(child primary key, final);
        create table if not exists stall(file primary key, signature, since);
        create table if not exists counter(name primary key, n);
        create table if not exists damage(signature primary key, pos);
        create table if not exists opening(k primary key, parent, inherited, body, uncertain, unassigned,
                                          child, origin, first_seen, ordinal);
        create table if not exists anchor(signal primary key, tank, plan, trusted);
        create table if not exists pending(signal, fallback, body);
        create table if not exists deferred(signal, id, expires, fallback, body, primary key(signal,id));
        create table if not exists reading(tank, part, read, primary key(tank,part,read)) without rowid;
        create table if not exists latest(tank, part, read, body, primary key(tank,part));
        create table if not exists outbox(id text primary key, body text, due integer);
    """)
    if not folder:
        db.execute("pragma temp_store=memory")
    elif "confirmed" not in {r[1] for r in db.execute("pragma table_info(login)")}:
        # Rescan early collector databases for creator IDs and corrections.
        db.executescript("""
            begin;
            alter table login add column confirmed;
            update login set confirmed=since;
            alter table request add column tank;
            alter table request add column at;
            alter table opening add column child;
            alter table opening add column origin;
            alter table opening add column first_seen;
            alter table opening add column ordinal;
            delete from cursor;
            commit;
        """)
    db.execute("create index if not exists fork_order on opening(child,ordinal)")
    if "due" not in {r[1] for r in db.execute("pragma table_info(outbox)")}:
        with db:
            db.execute("begin")
            db.execute("alter table outbox add column due integer")
            for i, body in db.execute("select rowid,body from outbox"):
                db.execute("update outbox set due=? where rowid=?", (due(json.loads(body)), i))
    if "trusted" not in {r[1] for r in db.execute("pragma table_info(anchor)")}:
        # Earlier anchors and cached limits were seeded by session creators.
        db.executescript("""
            begin;
            drop table anchor;
            create table anchor(signal primary key, tank, plan, trusted);
            delete from latest;
            commit;
        """)
    return db


def session_index(home):
    """Only consult the local Codex index for shared folders. Read the last
    checkpoint without touching the app's WAL, locks or shared-memory files.
    """
    entries = {}
    for path in glob.iglob(os.path.join(home, "state_*.sqlite")):
        try:
            uri = "file:" + urllib.parse.quote(path) + "?mode=ro&immutable=1"
            with contextlib.closing(sqlite3.connect(uri, uri=True)) as con:
                for sid, updated in con.execute("select id,updated_at from threads"):
                    if isinstance(sid, str) and count(updated):
                        entries[key(sid)] = stamp(updated)
        except (sqlite3.Error, OSError) as e:
            error(e)
    return entries


class Accounts:
    """A login is evidence for its home from the observation forward. Extend
    the earliest observation backwards for backfill, explicitly counted as
    uncertain. A shared folder may have an index in each home. An index
    which hasn't seen this request can't identify its account.
    """

    def __init__(self, db, failed):
        self.db = db
        self.failed = failed
        self.direct = None
        self.history = collections.defaultdict(list)
        for home, since, who, until in db.execute("select home,since,tank,confirmed from login order by since"):
            self.history[home].append((since, who, until))

    def read(self, path):
        data = config(path, self.failed)
        if data is None:
            self.broken = True
        return data or {}

    def login(self, app, account):
        try:
            return tank(app, account)
        except UnicodeError as e:
            self.failed(e)
            self.broken = True

    def refresh(self, seen):
        self.seen = seen
        roots = collections.defaultdict(set)
        self.paths, self.index = {}, {}
        self.active, self.bars = set(), {}
        for app, path in homes(self.failed):
            home = key(app, os.path.realpath(path))
            self.paths[home] = os.path.realpath(path)
            self.broken = False
            if app == "codex":
                data = self.read(os.path.join(path, "auth.json"))
                who = self.login(app, obj(data.get("tokens")).get("account_id"))
                dirs = ["sessions", "archived_sessions"]
            else:
                # Default and sandbox homes put the login beside .claude.
                parent = os.path.dirname(path) if os.path.basename(path) == ".claude" else path
                data = self.read(os.path.join(parent, ".claude.json"))
                if not data and parent != path:
                    data = self.read(os.path.join(path, ".claude.json"))
                cache, oauth = obj(data.get("cachedUsageUtilization")), obj(data.get("oauthAccount"))
                cached = self.login(app, cache.get("accountUuid"))
                who = self.login(app, oauth.get("accountUuid")) or cached
                plan = oauth.get("organizationRateLimitTier") or oauth.get("subscriptionType")
                if cached:
                    try:
                        for b in claude_bars(cache, plan if who == cached else None, seen):
                            if b:
                                k = (cached, b["part"])
                                if k not in self.bars or b["read"] > self.bars[k]["read"]:
                                    self.bars[k] = b
                    except (ValueError, OverflowError, OSError) as e:
                        error(e)
                dirs = [".claude/projects"]
                if path != os.path.expanduser("~"):
                    dirs.append("projects")
            history = self.history[home]
            if self.broken:
                who = history[-1][1] if history else None
            elif not history or history[-1][1] != who or (who and seen - history[-1][2] > 300000):
                # The same login after sleep doesn't prove who used the gap.
                self.db.execute("insert or replace into login values(?,?,?,?)", (home, seen, who, seen))
                history.append((seen, who, seen))
            elif who:
                since, _, confirmed = history[-1]
                confirmed = max(confirmed, seen)
                self.db.execute("update login set confirmed=? where home=? and since=?", (confirmed, home, since))
                history[-1] = (since, who, confirmed)
            if who:
                self.active.add(who)
            for sub in dirs:
                root = os.path.join(path, sub)
                try:
                    if stat.S_ISDIR(os.stat(root).st_mode):
                        roots[app, os.path.realpath(root)].add(home)
                except FileNotFoundError:
                    pass
                except OSError as e:
                    self.failed(e)
        self.roots = roots

    def folder(self, path, owners):
        # Use the owner of the actual sessions directory as a last, explicitly
        # uncertain hint. If all homes link elsewhere, none owns the directory.
        direct = [h for h in owners if h in self.paths and path.startswith(self.paths[h] + os.sep)]
        self.direct = direct[0] if len(direct) == 1 else None

    def resolve(self, app, owners, at, explicit, session=None, creator=None):
        """Return a fallback tank and, separately, any login covering the request."""
        if explicit and app == "claude":
            return explicit, explicit
        logins, uncertain = {}, False
        for home in owners:
            history = self.history[home]
            if not history:
                uncertain = True
                continue
            start, who, until = next((x for x in reversed(history) if x[0] <= at), history[0])
            uncertain |= not (who and start <= at <= until)
            if who:
                logins[home] = who
        choices = set(logins.values())
        if len(choices) == 1 and not uncertain:
            observed = choices.pop()
            return observed, observed
        if explicit or creator:
            return explicit or creator, None
        if len(choices) == 1:
            return choices.pop(), None
        if session and len(choices) > 1:
            current = set()
            for home, who in logins.items():
                if home not in self.paths:
                    continue
                if home not in self.index:
                    self.index[home] = session_index(self.paths[home])
                if self.index[home].get(session, 0) + 120000 >= at:
                    current.add(who)
            if len(current) == 1:
                return current.pop(), None
        return logins.get(self.direct, "unassigned:" + app), None


def claude(o):
    m = obj(o.get("message"))
    u = obj(m.get("usage"))
    mid = m.get("id")
    if o.get("type") != "assistant" or not u or not isinstance(mid, str) or not mid:
        return
    creation = obj(u.get("cache_creation"))
    hour = count(creation.get("ephemeral_1h_input_tokens"))
    normal = count(creation.get("ephemeral_5m_input_tokens"))
    if "ephemeral_5m_input_tokens" not in creation:
        normal = max(0, count(u.get("cache_creation_input_tokens")) - hour)
    return dict(k=key("claude", mid), model=ident(m.get("model")), effort=None, speed=ident(u.get("speed")),
                input=count(u.get("input_tokens")), cached=count(u.get("cache_read_input_tokens")),
                write5=normal, write1=hour, output=count(u.get("output_tokens")))


def session_meta(ctx, q):
    # A fork can contain a second session_meta describing its parent.
    if "session" in ctx:
        return
    sub = obj(obj(q.get("source")).get("subagent"))
    parent = (q.get("forked_from_id") or q.get("parent_thread_id") or q.get("forked_from")
              or obj(sub.get("thread_spawn")).get("parent_thread_id"))
    ctx["session"] = key(q["id"]) if isinstance(q.get("id"), str) and q["id"] else None
    ctx["creator"] = tank("codex", q.get("creator_account_id") or q.get("account_id"))
    if isinstance(parent, str) and parent and parent != q.get("id"):
        ctx["parent"] = key(parent)


def codex(q, ctx, at):
    info = obj(q.get("info"))
    usage = obj(info.get("last_token_usage"))
    total = obj(info.get("total_token_usage")).get("total_tokens")
    if type(total) is not int or total < 0 or total >= 2**53:
        total = None
    if not usage:
        return
    if total is not None:
        if total == ctx.get("total"):
            return
        ctx["total"] = total
    raw = count(usage.get("input_tokens"))
    cached = count(usage.get("cached_input_tokens"))
    written = count(usage.get("cache_write_input_tokens"))
    long_write = count(usage.get("cache_write_12h_input_tokens"))
    written = max(written, long_write)
    output = count(usage.get("output_tokens"))
    # Treat input as inclusive unless this record explicitly sums writes
    # separately or cached + written cannot fit inside its input.
    separate = usage.get("total_tokens") == raw + written + output or raw < cached + written
    fields = dict(input=max(0, raw - cached - (0 if separate else written)), cached=cached,
                  write5=written - long_write, write1=long_write, output=output)
    # A copied session can have different timestamps and paths. Compare the
    # cumulative count and last request within the session, falling back to
    # turn or timestamp for older logs missing metadata.
    session = ctx.get("session") or ctx.get("turn")
    signature = (total, None if session and total is not None else at, raw, cached, written, long_write, output)
    speed = (usage.get("speed") or usage.get("service_tier") or q.get("speed")
             or q.get("service_tier") or ctx.get("speed"))
    row = dict(k=key("codex", session, *signature), model=ctx.get("model"), effort=ctx.get("effort"),
               speed=None if speed == "default" else ident(speed), **fields)
    parent = ctx.get("parent")
    candidate = None
    if parent and total is not None:
        last = count(usage.get("total_tokens")) or raw + output
        ctx["ordinal"] = ctx.get("ordinal", 0) + 1
        candidate = (key("codex", parent, *signature), total > last, ctx.get("session"), parent, ctx["ordinal"])
    return row, candidate


class Ledger:
    def __init__(self, db, failed, dry):
        self.db = db
        self.accounts = Accounts(db, failed)
        self.dry, self.bars = dry, 0
        self.waiting = {}

    def refresh(self, seen, report):
        with self.db:
            self.accounts.refresh(seen)
            if report:
                for b in self.accounts.bars.values():
                    self.live(b)

    def current_codex(self, seen):
        # Re-observe even unchanged limits. The log timestamp stays in read.
        for who, body in self.db.execute("select tank,body from latest"):
            if who in self.accounts.active:
                self.live(dict(json.loads(body), seen=seen))

    def live(self, b):
        self.queue("s" + key(b["tank"], b["part"], b["seen"]), b)

    def historical(self, b):
        identity = (b["tank"], b["part"], b["read"])
        if self.db.execute("insert or ignore into reading values(?,?,?)", identity).rowcount:
            self.db.execute("""insert into latest values(?,?,?,?) on conflict(tank,part)
                do update set read=excluded.read, body=excluded.body where excluded.read > latest.read""",
                            (*identity, pack(b)))
            self.queue("b" + key(*identity), b)

    def queue(self, item, data):
        if self.dry:
            self.bars += int(not item.startswith("r"))
            return
        self.db.execute("insert or replace into outbox values(?,?,?)", (item, pack(data), due(data)))

    def request(self, row, uncertain, unassigned):
        k = row["k"]
        largest, at = row["output"], row["at"]
        previous = self.db.execute("select output,uncertain,tank,at from request where k=?", (k,)).fetchone()
        if previous:
            output, unsure, who, old_at = previous
            if largest <= output:
                if uncertain or not unsure:
                    return
                # If the larger copy was acknowledged, the tower already has
                # the counts. Otherwise carry them forward in this correction.
                largest, at = output, old_at
                waiting = self.db.execute("select body from outbox where id=?", ("r" + k,)).fetchone()
                if waiting:
                    row = dict(json.loads(waiting[0]), tank=row["tank"])
                    row.pop("unsure", None)
            if uncertain and not unsure and who:
                row["tank"], uncertain, unassigned = who, False, False
        if uncertain:
            row["unsure"] = True
        self.db.execute("insert or replace into request values(?,?,?,?,?,?)",
                        (k, largest, uncertain, unassigned, row["tank"], at))
        self.queue("r" + k, row)

    def canonical(self, k):
        visited = set()
        while k not in visited:
            visited.add(k)
            alias = self.db.execute("select final from alias where child=?", (k,)).fetchone()
            if not alias:
                break
            k = alias[0]
        return k

    def finish_forks(self, blocked):
        # Hold the prefix through a clean pass. Only compare up to the first
        # independent request. An absent parent gets five minutes to arrive.
        held = False
        with self.db:
            groups = self.db.execute("select child,origin,min(first_seen) from opening group by child,origin").fetchall()
            done = []
            for child, origin, first_seen in groups:
                if child in blocked or origin in blocked:
                    held = True
                    continue
                exists = self.db.execute("select 1 from session where id=?", (origin,)).fetchone()
                independent = False
                for k, parent, inherited, body, unsure, missing in self.db.execute(
                        "select k,parent,inherited,body,uncertain,unassigned from opening where child is ? order by ordinal",
                        (child,)):
                    if not independent:
                        parent = self.canonical(parent)
                        if self.db.execute("select 1 from request where k=? union all select 1 from opening where k=?",
                                           (parent, parent)).fetchone():
                            self.db.execute("insert or replace into alias values(?,?)", (k, parent))
                            continue
                        if not exists and not inherited and not self.dry:
                            if child not in self.waiting:
                                elapsed = max(0, now() - first_seen)
                                self.waiting[child] = clock() + max(0, 300000 - elapsed)
                            if clock() < self.waiting[child]:
                                held = True
                                break
                    row = json.loads(body)
                    if not independent and not exists and inherited:
                        row["k"] = parent
                        self.db.execute("insert or replace into alias values(?,?)", (k, parent))
                    independent = True
                    self.request(row, unsure, missing)
                else:
                    if independent:
                        self.db.execute("update session set independent=1 where id=?", (child,))
                    self.waiting.pop(child, None)
                    done.append((child,))
            self.db.executemany("delete from opening where child is ?", done)
        return not held

    @staticmethod
    def signals(bars):
        for b in bars:
            reset = b["resets"]
            if reset and b["read"] < reset <= b["read"] + (b["mins"] + 1) * 60000:
                yield key(b["part"], reset), b["plan"], reset

    def stage(self, app, owners, at, explicit, session, creator, _legacy_plan_change, row, candidate, bars):
        fallback, observed = self.accounts.resolve(app, owners, at, explicit, session, creator)
        if app == "claude":
            self.accept(fallback, not observed, row, candidate, bars)
            return
        hints = {v for v in (creator, explicit) if v}
        conflict = bool(explicit and observed and explicit != observed)
        consistent = not (hints - {observed})
        windows = list(self.signals(bars))
        if not windows:
            self.accept(fallback, not consistent or not observed, row, candidate, bars)
            return
        # Only a login confirmed across the request can establish a window.
        # Retain conflicts even when two accounts have different plan codes.
        if observed:
            for signal, plan, _ in windows:
                self.db.execute("""insert into anchor values(?,?,?,?) on conflict(signal) do update set
                    tank=case when anchor.tank=excluded.tank then anchor.tank end,
                    plan=case when excluded.trusted=0 then anchor.plan
                              when anchor.trusted=0 then excluded.plan
                              when anchor.plan != excluded.plan then ''
                              else coalesce(anchor.plan,excluded.plan) end,
                    trusted=max(anchor.trusted,excluded.trusted)""", (signal, observed, plan, int(consistent)))
        # Settle after every file, including older files, has contributed its
        # observations. Staging the bars also covers readings without usage.
        self.db.execute("insert into pending values(?,?,?)",
                        ("window", fallback, pack([observed, list(hints), conflict, row, candidate, bars])))

    def settle(self, fallback, body):
        observed, hints, conflict, row, candidate, bars = body
        matches = set()
        windows = list(self.signals(bars))
        for signal, plan, _ in windows:
            anchor = self.db.execute("select tank,plan,trusted from anchor where signal=?", (signal,)).fetchone()
            if not anchor:
                continue
            who, code, trusted = anchor
            if not who or trusted < 0 or (not observed and code and plan and code != plan):
                conflict = True
            if who and trusted == 1:
                matches.add(who)
        match = next(iter(matches)) if len(matches) == 1 else None
        # A resumed session can keep the old creator or change plans. Only
        # an observed login matching a proven window overrides those hints.
        disagrees = observed != match if observed else bool(set(hints) - {match})
        uncertain = conflict or not match or disagrees
        if not matches and not conflict and not self.dry:
            for signal, _, reset in windows:
                if reset > now():
                    self.db.execute("insert or ignore into deferred values(?,?,?,?,?)",
                                    (signal, key(body), reset, fallback, pack(body)))
        self.accept(observed or match or fallback, uncertain, row, candidate, bars)

    def finish_pending(self, tick):
        # A line can arrive after discovery during a slow pass. Recheck login
        # intervals before classifying these rows, including after a crash.
        if self.db.execute("select 1 from pending where signal='late' limit 1").fetchone():
            self.refresh(now(), False)
            while True:
                late = self.db.execute("select rowid,body from pending where signal='late' limit 500").fetchall()
                if not late:
                    break
                with self.db:
                    for i, body in late:
                        self.stage(*json.loads(body))
                        self.db.execute("delete from pending where rowid=?", (i,))
                tick()
        # The original estimates can already be acknowledged. Move the
        # evidence back to the durable decision queue atomically, so a kill
        # here cannot lose corrections. A second matching limit is harmless.
        with self.db:
            self.db.execute("delete from deferred where expires<=?", (now(),))
            ready = "where signal in (select signal from anchor where tank is not null and trusted=1)"
            self.db.execute("insert into pending select 'window',fallback,body from deferred " + ready)
            self.db.execute("delete from deferred " + ready)
        while True:
            batch = self.db.execute("select rowid,signal,fallback,body from pending order by rowid limit 500").fetchall()
            if not batch:
                return
            with self.db:
                for _, kind, fallback, body in batch:
                    if kind == "window":
                        self.settle(fallback, json.loads(body))
                    else:  # Legacy pending rows had no reliable window proof.
                        self.accept(fallback, True, *json.loads(body))
                self.db.execute("delete from pending where rowid<=?", (batch[-1][0],))
            tick()

    def accept(self, who, uncertain, row, candidate, bars):
        # A move, recompression or replacement restarts the file from byte
        # zero, even when the child subsequently became independent.
        alias = row and self.db.execute("select final from alias where child=?", (row["k"],)).fetchone()
        if alias:
            # Only a re-keyed orphan can correct its own estimate. A replay
            # must never change the account of a parent we actually read.
            if uncertain or not candidate or self.db.execute("select 1 from session where id=?", (candidate[3],)).fetchone():
                return
            row["k"], candidate = alias[0], None
        unassigned = who.startswith("unassigned:")
        if not uncertain:
            for b in bars:
                self.historical(dict(b, tank=who))
        if not row:
            return
        row["tank"] = who
        if candidate and not self.db.execute("select 1 from session where id=? and independent", (candidate[2],)).fetchone():
            parent, inherited, child, origin, ordinal = candidate
            self.db.execute("""insert into opening values(?,?,?,?,?,?,?,?,?,?) on conflict(k) do update set
                            body=excluded.body, uncertain=0, unassigned=0
                            where opening.uncertain and not excluded.uncertain""",
                            (row["k"], parent, inherited, pack(row), uncertain, unassigned, child, origin, now(), ordinal))
        else:
            self.request(row, uncertain, unassigned)

    def record(self, app, owners, ctx, o):
        candidate = None
        if app == "claude":
            row = claude(o)
            if not row:
                if o.get("type") == "assistant" and obj(o.get("message")).get("usage"):
                    raise ValueError()
                return
            explicit = tank(app, o.get("accountUuid") or obj(o.get("message")).get("accountUuid"))
        else:
            q = obj(o.get("payload"))
            event = q.get("type")
            if o.get("type") == "session_meta":
                session_meta(ctx, q)
                if ctx.get("session"):
                    self.db.execute("insert or ignore into session(id) values(?)", (ctx["session"],))
                return
            if o.get("type") == "turn_context" or event == "task_started":
                if isinstance(q.get("turn_id"), str):
                    ctx["turn"] = key(q["turn_id"])
                if o.get("type") == "turn_context":
                    ctx.update(model=ident(q.get("model")), effort=ident(q.get("effort")),
                               account=tank(app, q.get("account_id")))
                return
            if event == "thread_settings_applied":
                speed = ident(obj(q.get("thread_settings")).get("service_tier"))
                ctx["speed"] = None if speed == "default" else speed
                return
            if event != "token_count":
                return
            limits = obj(q.get("rate_limits"))
            explicit = tank(app, q.get("account_id") or limits.get("account_id")) or ctx.get("account")
        at = stamp(o.get("timestamp"))
        if not at:
            raise ValueError()
        bars = []
        if app == "codex":
            bars = [b for b in codex_bars(limits, "unassigned:codex", at) if b]
            record = codex(q, ctx, at)
            if not record and not bars:
                return
            row, candidate = record or (None, None)
        if row:
            row.update(at=at, app=app, source="log")
        args = (app, list(owners), at, explicit, ctx.get("session"), ctx.get("creator"), False, row, candidate, bars)
        if at > self.accounts.seen:
            self.db.execute("insert into pending values('late',null,?)", (pack(args),))
        else:
            self.stage(*args)


# No arrays in either provider's metering fields. On exceptionally large
# lines discard arrays and oversized strings as they pass, even when a quoted
# escape or UTF-8 sequence straddles a read. Never spool raw data to disk.
SPECIAL = re.compile(rb'\\.|["\[\]]')


def long_line(stream, first):
    out, string = bytearray(), None
    depth = size = 0
    piece, carry = first, b""
    while piece:
        size += len(piece)
        data = carry + piece
        carry = b""
        start = 0
        for match in SPECIAL.finditer(data):
            symbol = match[0]
            if symbol.startswith(b"\\"):
                continue
            if string is not None:
                if symbol != b'"':
                    continue
                if not depth:
                    string.extend(data[start:match.start()])
                    out.extend(b'"' + string + b'"' if len(string) <= 4096 else b"null")
                string = None
            else:
                if not depth:
                    out.extend(data[start:match.start()])
                if symbol == b'"':
                    string = bytearray()
                elif symbol == b"[":
                    if not depth:
                        out.extend(b"[]")
                    depth += 1
                else:
                    depth -= 1
            start = match.end()
            if len(out) > LINE:
                break
        if len(out) > LINE:
            while piece and not piece.endswith(b"\n"):
                piece = stream.readline(LINE)
                size += len(piece)
            return b"", size, bool(piece)
        if not depth:
            if string is None:
                out.extend(data[start:])
            elif len(string) <= 4096:
                string.extend(data[start:])
        if piece.endswith(b"\n"):
            return bytes(out), size, True
        if data.endswith(b"\\") and (len(data) - len(data.rstrip(b"\\"))) % 2:
            carry = b"\\"
            if not depth and string is not None and string[-1:] == carry:
                string.pop()
        piece = stream.readline(LINE)
    return b"", size, False


CODEX = (b'"token_count"', b'"turn_context"', b'"task_started"', b'"session_meta"', b'"thread_settings_applied"')


def read_chunk(stream, ledger, app, owners, ctx, pos, signature):
    def damaged(exc):
        error(exc)
        ctx["damaged"] = True
        # Rename preserves the file signature. Count each bad offset once.
        lost(ledger.db, ledger.db.execute("""insert into damage values(?,?) on conflict(signature)
            do update set pos=excluded.pos where damage.pos<excluded.pos""", (signature, pos)).rowcount)

    start = pos
    ctx.pop("partial", None)
    while pos - start < CHUNK:
        data = stream.readline(LINE)
        length = len(data)
        if not data.endswith(b"\n"):
            if length < LINE:
                if length:
                    ctx["partial"] = True
                return pos, True
            data, length, complete = long_line(stream, data)
            if not complete:
                ctx["partial"] = True
                return pos, True
        pos += length
        if not data:
            damaged(OversizedLine())
            continue
        relevant = b'"usage"' in data if app == "claude" else any(tag in data for tag in CODEX)
        if not relevant:
            if data and not (data.startswith(b"{") and data.endswith(b"}\n")) and data.strip():
                if not (data.lstrip().startswith(b"{") and data.rstrip().endswith(b"}")):
                    damaged(ValueError())
            continue
        try:
            ledger.record(app, owners, ctx, obj(json.loads(data)))
        except (ValueError, OverflowError, RecursionError, TypeError, UnicodeError) as e:
            damaged(e)
    return pos, False


class OversizedLine(Exception):
    pass


class ZstdUnavailable(Exception):
    pass


@contextlib.contextmanager
def source(f, compressed):
    if not compressed:
        yield f
        return
    zstd = shutil.which("zstd") or shutil.which("zstd", path="/opt/homebrew/bin:/usr/local/bin")
    if not zstd:
        raise ZstdUnavailable()
    with subprocess.Popen([zstd, "-dcq", "-M64MB"], stdin=f, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL) as proc:
        try:
            yield proc.stdout
        finally:
            proc.stdout.close()
        if proc.wait():
            raise subprocess.CalledProcessError(proc.returncode, "zstd")


def fingerprint(f, pos):
    # Detect a copy/truncate followed by fast regrowth beyond the cursor.
    start = f.tell()
    h = hashlib.sha256()
    for offset in (0, max(0, pos - 4096)):
        f.seek(offset)
        h.update(f.read(min(4096, pos)))
    f.seek(start)
    return h.hexdigest()


def files(roots, failed):
    """Follow linked session directories once per owner, including links
    below the root. Only the digest of the canonical path reaches SQLite.
    """
    found = {}
    for (app, root), owners in sorted(roots.items(), key=lambda pair: os.path.basename(pair[0][1]) == "archived_sessions"):
        visited = set()
        for path, dirs, names in os.walk(root, onerror=failed, followlinks=True):
            real = os.path.realpath(path)
            if real in visited:
                dirs.clear()
                continue
            visited.add(real)
            for name in names:
                if not name.endswith(".jsonl") and not (app == "codex" and name.endswith(".zst")):
                    continue
                p = os.path.realpath(os.path.join(real, name))
                if (app, p) not in found:
                    try:
                        s = os.stat(p)
                    except OSError as e:
                        if isinstance(e, FileNotFoundError) and os.path.islink(os.path.join(real, name)):
                            continue
                        failed(e)
                        continue
                    if not stat.S_ISREG(s.st_mode):
                        continue
                    found[app, p] = (s, set())
                found[app, p][1].update(owners)
    return sorted(found.items(), key=lambda item: item[1][0].st_mtime_ns, reverse=True)


class Scanner:
    def __init__(self, db, sender=None, dry=False):
        self.db = db
        self.ledger = Ledger(db, self.failed, dry)
        self.sender = sender
        self.refresh_at = 0
        self.deadlines = {}
        self.active_file = None

    def tick(self):
        if not self.sender:
            return
        t = clock()
        if t >= self.refresh_at:
            self.ledger.refresh(now(), True)
            with self.db:
                self.ledger.current_codex(now())
            self.refresh_at = t + 60000
        self.sender.send(t)

    def scan(self):
        # A successful pass can cover only lines present before discovery.
        self.errors = self.scanned = 0
        self.incomplete = False
        self.blocked, self.bad, self.stalled = set(), set(), set()
        started = now()
        t = clock()
        refresh = t >= self.refresh_at
        self.ledger.refresh(started, refresh)
        if refresh:
            self.refresh_at = t + 60000
        for (app, path), (s, owners) in files(self.ledger.accounts.roots, self.failed):
            self.active_file = key(app, path)
            self.signature = key(s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns)
            try:
                self.follow(app, path, s, owners)
            except (OSError, subprocess.SubprocessError, ZstdUnavailable) as e:
                self.failed(e)
                if self.active_file not in self.bad:
                    saved = self.db.execute("select context from cursor where file=?", (self.active_file,)).fetchone()
                    if saved:
                        self.blocked.add(json.loads(saved[0]).get("session"))
                    if app == "codex":
                        self.blocked.add(key(os.path.basename(path).split(".jsonl")[0][-36:]))
            finally:
                self.active_file = None
            self.tick()
        self.ledger.finish_pending(self.tick)
        if not self.ledger.finish_forks(self.blocked):
            self.incomplete = True
        if refresh and self.refresh_at == t + 60000:
            with self.db:
                self.ledger.current_codex(now())
        with self.db:
            for file, in self.db.execute("select file from stall").fetchall():
                if file not in self.stalled:
                    self.db.execute("delete from stall where file=?", (file,))
                    self.deadlines.pop(file, None)
            self.bad_files = len(self.bad)
            self.db.execute("insert or replace into counter values('bad_files',?)", (self.bad_files,))
            self.lost = self.db.execute("select coalesce(sum(n),0) from counter where name='lost'").fetchone()[0]
        return started if not self.incomplete else None

    def stall(self, file, signature):
        """Retry indefinitely. After ten unchanged minutes, count the file
        separately so one stale tail doesn't hold up other sessions."""
        self.stalled.add(file)
        row = self.db.execute("select signature,since from stall where file=?", (file,)).fetchone()
        if not row or row[0] != signature:
            self.db.execute("insert or replace into stall values(?,?,?)", (file, signature, now()))
            self.deadlines[file] = clock() + 600000
        elif file not in self.deadlines:
            elapsed = max(0, now() - row[1])
            self.deadlines[file] = clock() + max(0, 600000 - elapsed)
        if clock() >= self.deadlines[file]:
            self.bad.add(file)
            return False
        self.incomplete = True
        return True

    def coverage(self, ctx):
        if ctx.get("partial") and self.stall(self.active_file, self.signature):
            self.blocked.add(ctx.get("session"))
        if ctx.get("damaged"):
            self.bad.add(self.active_file)

    def failed(self, exc):
        self.errors += 1
        error(exc)
        path = getattr(exc, "filename", None)
        file = self.active_file or key(type(exc).__name__, path)
        self.stall(file, self.signature if self.active_file else type(exc).__name__)

    def follow(self, app, path, s, owners):
        file = key(app, path)
        saved = self.db.execute("select inode,size,mtime,pos,checkhash,context,complete from cursor where file=?",
                                (file,)).fetchone()
        inode = str((s.st_dev, s.st_ino))
        same = saved and saved[:3] == (inode, s.st_size, s.st_mtime_ns)
        if same and saved[6]:
            self.coverage(json.loads(saved[5]))
            return
        self.scanned += 1
        self.ledger.accounts.folder(path, owners)
        compressed = path.endswith(".zst")
        with open(path, "rb") as f:
            pos, ctx = 0, {}
            if not compressed and saved and saved[0] == inode and (same or s.st_size > saved[1]):
                if saved[4] == fingerprint(f, saved[3]):
                    pos, ctx = saved[3], json.loads(saved[5])
                    f.seek(pos)
            with source(f, compressed) as stream:
                if compressed and same:
                    # zstd streams aren't seekable. Discard the committed
                    # prefix in bounded reads, restoring the parser context.
                    while pos < saved[3]:
                        block = stream.read(min(saved[3] - pos, CHUNK))
                        if not block:
                            raise OSError()
                        pos += len(block)
                        time.sleep(PAUSE)
                    ctx = json.loads(saved[5])
                while True:
                    with self.db:
                        pos, end = read_chunk(stream, self.ledger, app, owners, ctx, pos, self.signature)
                        check = None if compressed else fingerprint(f, pos)
                        self.save(file, inode, s, pos, check, ctx, end and not compressed)
                    self.tick()
                    if end:
                        break
                    time.sleep(PAUSE)
            if compressed:
                # Only a successful exit confirms the final frame.
                with self.db:
                    self.db.execute("update cursor set complete=1 where file=?", (file,))
            self.coverage(ctx)

    def save(self, file, inode, s, pos, check, ctx, end):
        self.db.execute("insert or replace into cursor values(?,?,?,?,?,?,?,?)",
                        (file, inode, s.st_size, s.st_mtime_ns, pos, check, pack(ctx), end))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class ClockSkew(Exception):
    pass


class Sender:
    def __init__(self, db, tower=TOWER, contact=None):
        self.db = db
        self.url = tower.rstrip("/") + "/usage"
        self.opener = urllib.request.build_opener(NoRedirect())
        self.contact = contact
        self.status = None
        self.covered = False
        self.limit = 1000
        self.next = self.heartbeat = self.delay = 0

    def announce(self, status):
        # A service manager may already have restarted a broken update. The
        # installer needs an acknowledgement from the same, still-live PID.
        if self.status in ("ok", status):
            return
        if self.contact:
            tmp = self.contact + ".tmp"
            with open(tmp, "w") as f:
                os.fchmod(f.fileno(), 0o600)
                print(os.getpid(), status, file=f)
            os.replace(tmp, self.contact)
        self.status = status

    def send(self, t, caught=None):
        if t < self.next:
            return
        # One writer. No changes to queued records while the POST is in flight.
        batch = secrets.token_hex(16)
        sent = now()
        data = dict(v=1, batch=batch, sent=sent, rows=[], bars=[])
        last = None
        for last, item, body in self.db.execute("select rowid,id,body from outbox where due<=? order by rowid limit ?",
                                                (sent, self.limit)):
            data["rows" if item.startswith("r") else "bars"].append(json.loads(body))
        if last is None:
            # The query found nothing due through sent. Later timestamps
            # cannot block coverage up to that point.
            if caught and caught > sent:
                caught = None
            if t < self.heartbeat and (not caught or self.covered):
                self.next = t + 250
                return
            if caught:
                data["caught"] = caught
        started = clock()
        try:
            request = urllib.request.Request(self.url, pack(data).encode(), {"Content-Type": "application/json"})
            with self.opener.open(request, timeout=40) as reply:
                ack = obj(json.loads(reply.read(65536)))
                if reply.status != 200 or ack.get("ok") is not True or ack.get("batch") != batch:
                    raise ValueError()
        except (OSError, ValueError, RecursionError, http.client.HTTPException) as e:
            problem = e
            if isinstance(e, urllib.error.HTTPError):
                if e.code == 503:
                    with contextlib.suppress(OSError, http.client.HTTPException, ValueError, RecursionError):
                        if obj(json.loads(e.read(4096))).get("reason") == "clock":
                            problem = ClockSkew()
                e.close()
            error(problem)
            unreachable = isinstance(e, OSError) and not isinstance(e, urllib.error.HTTPError)
            self.announce("offline" if unreachable else "rejected")
            if getattr(e, "code", None) in (408, 504) or isinstance(getattr(e, "reason", e),
                    (socket.timeout, TimeoutError, ConnectionResetError, BrokenPipeError)):
                self.limit = max(25, self.limit // 2)
            self.delay = 300000 if getattr(e, "code", None) in (404, 405) else min(300000, max(2000, self.delay * 2))
            self.next = t + clock() - started + self.delay
            return
        if last is None:
            self.heartbeat = t + 240000
            self.covered = bool(caught)
        else:
            with self.db:
                self.db.execute("delete from outbox where rowid<=? and due<=?", (last, sent))
                lost(self.db, count(ack.get("bad")))
            self.limit = min(1000, self.limit + 25)
        self.delay = 0
        self.next = t + 100
        self.announce("ok")


def lower_priority():
    try:
        os.nice(19)
        ionice = shutil.which("ionice")
        if ionice:
            subprocess.run([ionice, "-c3", "-p", str(os.getpid())], stderr=subprocess.DEVNULL)
    except OSError as e:
        error(e)


def main():
    global ERROR_LOG
    os.umask(0o077)
    if sys.platform == "darwin" and not sys.argv[1:]:
        ERROR_LOG = os.path.join(STATE, "errors.log")
    lower_priority()
    if sys.argv[1:] == ["--once"]:
        with contextlib.closing(open_db(None)) as db:
            scanner = Scanner(db, dry=True)
            scanner.scan()
            summary = dict(files=scanner.scanned, bars=scanner.ledger.bars, errors=scanner.errors,
                           bad_files=scanner.bad_files, lost=scanner.lost)
            t = now()
            for suffix, start, end in (("", 0, 10**16), ("24h", t-86400000, 10**16),
                                       ("7d", t-604800000, 10**16), ("Older", 0, t-604800000)):
                values = db.execute("select count(*),total(uncertain),total(unassigned) from request "
                                    "where at>=? and at<?", (start, end)).fetchone()
                for field, n in zip(("rows", "uncertain", "unassigned"), values):
                    summary[field + suffix] = int(n)
            print(pack(summary))
        return
    if sys.argv[1:]:
        raise ValueError()
    with contextlib.closing(open_db(STATE)) as db, open(os.path.join(STATE, "lock"), "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        sender = Sender(db, contact=os.path.join(STATE, "contact"))
        scanner = Scanner(db, sender)
        while True:
            caught = scanner.scan()
            until = clock() + 10000
            while clock() < until:
                sender.send(clock(), caught)
                time.sleep(0.25)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        error(exc)
        sys.exit(1)
