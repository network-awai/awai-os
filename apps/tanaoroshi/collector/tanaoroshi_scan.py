#!/usr/bin/env python3
"""Tanaoroshi collector (AWAI-4392): put every file and directory of one volume in a SQLite ledger, with the evidence
of where each came from. Read-only on the volume. Python standard library only, so it runs on any host over ssh.

  tanaoroshi_scan.py scan   --root / --volume gad:/ --host gad --out gad-root.db [--display-root /] [--exclude PATH]...
  tanaoroshi_scan.py traces --db gad-root.db --in traces.jsonl      add agent-session evidence, then grade again
  tanaoroshi_scan.py diff   --old A.db --new B.db                    what was created, changed, moved, removed -> B.event
  tanaoroshi_scan.py why    --db X.db PATH
  tanaoroshi_scan.py report --db X.db

Grades. A claim never rises above its evidence, and a path without evidence stays unknown:
  4 recorded   a record names this very path (package list, git index, ninja log, model cache)
  3 traced     a log or a session names this path, which shows a link but does not prove who made it
  2 inherited  an ancestor directory is recorded or traced
  1 inferred   only the directory naming rule or the file name says so
  0 unknown
"""
import argparse, calendar, ctypes, json, os, re, socket, sqlite3, stat, subprocess, sys, time

RECORDED, TRACED, INHERITED, INFERRED, UNKNOWN = 4, 3, 2, 1, 0
ISSUE = re.compile(r"(?<![a-z0-9])(awai|jun|kotoba|mithril|gft)-?(\d{2,5})(?!\d)", re.I)

SCHEMA = """
CREATE TABLE volume(id TEXT PRIMARY KEY, host TEXT, root TEXT, display_root TEXT, fstype TEXT, size INTEGER, free INTEGER,
  scanned_at TEXT, seconds REAL, entries INTEGER, errors INTEGER, container TEXT);
CREATE TABLE entry(id INTEGER PRIMARY KEY, parent INTEGER, name TEXT, kind TEXT, size INTEGER, alloc INTEGER, mtime INTEGER,
  btime INTEGER, uid INTEGER, mode INTEGER, nlink INTEGER, ino INTEGER, tree_alloc INTEGER, tree_files INTEGER, tree_unknown INTEGER,
  grade INTEGER DEFAULT 0, claim INTEGER);
CREATE TABLE claim(id INTEGER PRIMARY KEY, entry INTEGER, grade INTEGER, source TEXT, origin TEXT, evidence TEXT, actor TEXT,
  issue TEXT, at TEXT, inherit INTEGER DEFAULT 1);
CREATE TABLE unread(path TEXT, reason TEXT);
CREATE TABLE owner(uid INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE summary(grade INTEGER PRIMARY KEY, entries INTEGER, bytes INTEGER);
CREATE TABLE event(at TEXT, kind TEXT, path TEXT, was TEXT, size INTEGER);
"""


class _Ts(ctypes.Structure):
    _fields_ = [("sec", ctypes.c_int64), ("nsec", ctypes.c_uint32), ("pad", ctypes.c_int32)]


class _Statx(ctypes.Structure):
    _fields_ = [("mask", ctypes.c_uint32), ("blksize", ctypes.c_uint32), ("attributes", ctypes.c_uint64), ("nlink", ctypes.c_uint32),
                ("uid", ctypes.c_uint32), ("gid", ctypes.c_uint32), ("mode", ctypes.c_uint16), ("_s", ctypes.c_uint16), ("ino", ctypes.c_uint64),
                ("size", ctypes.c_uint64), ("blocks", ctypes.c_uint64), ("attributes_mask", ctypes.c_uint64), ("atime", _Ts), ("btime", _Ts),
                ("ctime", _Ts), ("mtime", _Ts), ("rdev_major", ctypes.c_uint32), ("rdev_minor", ctypes.c_uint32), ("dev_major", ctypes.c_uint32),
                ("dev_minor", ctypes.c_uint32), ("spare", ctypes.c_uint64 * 14)]


def make_stat():
    """lstat plus the birth time. Linux Python has no st_birthtime, so call statx(2)."""
    if sys.platform.startswith("linux"):
        fn = ctypes.CDLL(None, use_errno=True).statx
        buf = _Statx()
        ref = ctypes.byref(buf)

        def st(path):
            if fn(-100, os.fsencode(path), 0x100 | 0x800, 0xFFF, ref) != 0:  # AT_SYMLINK_NOFOLLOW | NO_AUTOMOUNT, BASIC_STATS | BTIME
                e = ctypes.get_errno()
                raise OSError(e, os.strerror(e), path)
            return (buf.mode, buf.size, buf.blocks * 512, buf.mtime.sec, buf.btime.sec if buf.mask & 0x800 else None, buf.uid, buf.nlink,
                    buf.ino, (buf.dev_major, buf.dev_minor))
        return st

    def st(path):
        s = os.lstat(path)
        b = getattr(s, "st_birthtime", None)
        return (s.st_mode, s.st_size, s.st_blocks * 512, int(s.st_mtime), int(b) if b else None, s.st_uid, s.st_nlink, s.st_ino, s.st_dev)
    return st


def text(name):
    return os.fsencode(name).decode("utf-8", "backslashreplace")


def iso(t):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t)) if t else None


def issue_of(s):
    m = ISSUE.search(s)
    return f"{m.group(1).upper()}-{m.group(2)}" if m else None


def strip_url(u):
    """Keep where it came from, never the credentials or signed query in the URL."""
    u = re.sub(r"[?#].*$", "", u.strip().strip("'\""))
    return re.sub(r"://[^/@]*@", "://", u)


def read_small(path, limit=200_000):
    try:
        if not stat.S_ISREG(os.lstat(path).st_mode):
            return ""
        with open(path, "rb") as f:
            return f.read(limit).decode("utf-8", "replace")
    except OSError:
        return ""


class Scan:
    def __init__(self, root, db, exclude=()):
        self.root, self.db, self.exclude = root, db, {os.path.abspath(x) for x in exclude}
        self.paths = {}      # directory path -> id: every claim rule looks directories up by path
        self.repos, self.venvs, self.ninja, self.hf, self.aosp, self.sums = [], [], [], [], [], []
        self.claims, self.errors, self.count = [], 0, 0

    def claim(self, entry, grade, source, origin, evidence, actor=None, issue=None, at=None, inherit=1):
        if entry is not None:
            self.claims.append((entry, grade, source, origin[:400], (evidence or "")[:400], actor, issue, at, inherit))

    # -- walk ---------------------------------------------------------------------------------------------------------
    def walk(self):
        st, cur, root = make_stat(), self.db.cursor(), self.root
        rows, unread, hard, eid = [], [], set(), 1
        top = st(root)
        dev = top[8]
        rows.append((1, None, root, "d", top[1], top[2], top[3], top[4], top[5], top[0], top[6], top[7]))
        self.paths[root] = 1
        stack = [(root, 1)]
        put = "INSERT INTO entry(id,parent,name,kind,size,alloc,mtime,btime,uid,mode,nlink,ino) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
        while stack:
            d, did = stack.pop()
            try:
                with os.scandir(d) as it:
                    items = sorted(it, key=lambda e: e.name)
            except OSError as e:
                unread.append((text(d), e.strerror or str(e)))
                continue
            names = {e.name for e in items}
            self.markers(d, did, names)
            for e in items:
                p = e.path
                try:
                    s = st(p)
                except OSError as err:
                    unread.append((text(p), err.strerror or str(err)))
                    continue
                eid += 1
                m, alloc = s[0], s[2]
                if stat.S_ISDIR(m):
                    kind = "d"
                    if s[8] != dev:
                        kind = "m"      # another filesystem is mounted here: its own volume, not counted in this one
                        alloc = 0
                    elif p in self.exclude:
                        unread.append((text(p), "excluded"))
                    else:
                        self.paths[p] = eid
                        stack.append((p, eid))
                else:
                    kind = "f" if stat.S_ISREG(m) else "l" if stat.S_ISLNK(m) else "o"
                    if s[6] > 1:         # a hard link's bytes count once
                        if s[7] in hard:
                            alloc = 0
                        else:
                            hard.add(s[7])
                rows.append((eid, did, text(e.name), kind, s[1], alloc, s[3], s[4], s[5], m, s[6], s[7] if s[7] < 1 << 63 else s[7] - (1 << 64)))
            if len(rows) > 20000:
                cur.executemany(put, rows)
                rows.clear()
        cur.executemany(put, rows)
        cur.executemany("INSERT INTO unread VALUES(?,?)", unread)
        self.count, self.errors = eid, sum(1 for u in unread if u[1] != "excluded")
        cur.execute("CREATE INDEX entry_parent ON entry(parent)")

    def markers(self, d, did, names):
        if ".git" in names:
            self.repos.append((d, did))
        if "pyvenv.cfg" in names:
            self.venvs.append((d, did))
        if ".ninja_log" in names:
            self.ninja.append((d, did))
        if ".repo" in names:
            self.aosp.append((d, did))
        base = os.path.basename(d)
        if base.startswith(("models--", "datasets--", "spaces--")):
            self.hf.append((d, did))
        for n in names:
            if n.upper().startswith("SHA256SUMS"):
                self.sums.append((d, did, n))

    # -- evidence -----------------------------------------------------------------------------------------------------
    def child(self, path):
        """Entry id of any path, or None."""
        if path in self.paths:
            return self.paths[path]
        parent = self.paths.get(os.path.dirname(path))
        if parent is None:
            return None
        r = self.db.execute("SELECT id FROM entry WHERE parent=? AND name=?", (parent, text(os.path.basename(path)))).fetchone()
        return r[0] if r else None

    def children(self, did):
        return dict(self.db.execute("SELECT name,id FROM entry WHERE parent=?", (did,)))

    def bulk(self, names_by_dir, grade, source, origin, evidence, **kw):
        for d, names in names_by_dir.items():
            did = self.paths.get(d)
            if did is None:
                continue
            kids = self.children(did)
            for n in names:
                if n in kids:
                    self.claim(kids[n], grade, source, origin, evidence, **kw)

    def git(self):
        env = dict(os.environ, GIT_CONFIG_NOSYSTEM="1", GIT_OPTIONAL_LOCKS="0", GIT_TERMINAL_PROMPT="0", HOME="/nonexistent")
        safe = ["git", "-c", "safe.directory=*", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.untrackedCache=false"]

        def run(d, *a):
            try:
                r = subprocess.run([*safe, "-C", d, *a], capture_output=True, env=env, timeout=120)
                return r.stdout if r.returncode == 0 else b""
            except (OSError, subprocess.TimeoutExpired):
                return b""
        for d, did in self.repos:
            head = run(d, "rev-parse", "--verify", "-q", "HEAD").decode().strip()
            cfg = run(d, "config", "--local", "--get-regexp", r"^remote\..*\.(url|projectname)$").decode("utf-8", "replace").splitlines()
            url = next((c.split(" ", 1)[1] for c in cfg if ".url " in c), "")
            proj = next((c.split(" ", 1)[1] for c in cfg if ".projectname " in c), "")
            branch = run(d, "symbolic-ref", "-q", "--short", "HEAD").decode().strip()
            if not head and not url:
                self.claim(did, INFERRED, "git", "git の作業場所（中身を読めない .git）", os.path.join(d, ".git"), issue=issue_of(d))
                continue
            where = strip_url(url) or "remote なし"
            origin = f"git: {where}{' ' + proj if proj and proj not in where else ''} @ {head[:12] or '?'}{' (' + branch + ')' if branch else ''}"
            self.claim(did, RECORDED, "git", origin, os.path.join(d, ".git"), issue=issue_of(branch or d))
            tracked = {}
            for f in run(d, "ls-files", "-z").split(b"\0"):
                if f:
                    p = os.path.join(d, os.fsdecode(f))
                    tracked.setdefault(os.path.dirname(p), []).append(text(os.path.basename(p)))
            self.bulk(tracked, RECORDED, "git", origin, "git index にある")

    def dpkg(self):
        info = os.path.join(self.root, "var/lib/dpkg/info")
        if not os.path.isdir(info):
            return
        ver = {}
        for block in read_small(os.path.join(self.root, "var/lib/dpkg/status"), 50_000_000).split("\n\n"):
            f = dict(x.split(": ", 1) for x in block.splitlines() if ": " in x and not x.startswith(" "))
            if "Package" in f:
                ver[f["Package"]] = f.get("Version", "?")
        real = {}
        for lst in sorted(os.listdir(info)):
            if not lst.endswith(".list"):
                continue
            pkg = lst[:-5].split(":")[0]
            names = {}
            for line in read_small(os.path.join(info, lst), 20_000_000).splitlines():
                p = os.path.join(self.root, line.lstrip("/"))
                par = os.path.dirname(p)
                if par not in real:
                    real[par] = os.path.realpath(par)
                names.setdefault(real[par], []).append(os.path.basename(p))
            for d, ns in names.items():   # files only: a package does not own a shared directory such as /usr/share
                did = self.paths.get(d)
                if did is None:
                    continue
                for n, i, k in self.db.execute("SELECT name,id,kind FROM entry WHERE parent=?", (did,)).fetchall():
                    if n in ns and k != "d":
                        self.claim(i, RECORDED, "dpkg", f"Ubuntu package {pkg} {ver.get(pkg, '?')}", f"/var/lib/dpkg/info/{lst}")

    def python_packages(self):
        for d, did in self.venvs:
            made = re.search(r"^command\s*=\s*(.+)$", read_small(os.path.join(d, "pyvenv.cfg")), re.M)
            self.claim(did, RECORDED, "venv", "Python の仮想環境" + (f": {made.group(1)}" if made else ""), os.path.join(d, "pyvenv.cfg"))
        for d, did in list(self.paths.items()):
            if not d.endswith(".dist-info"):
                continue
            rec = read_small(os.path.join(d, "RECORD"), 5_000_000)
            if not rec:
                continue
            m = re.match(r"(.+)-([^-]+)\.dist-info$", os.path.basename(d))
            site, names = os.path.dirname(d), {}
            for line in rec.splitlines():
                p = os.path.normpath(os.path.join(site, line.rsplit(",", 2)[0].strip('"')))
                names.setdefault(os.path.dirname(p), []).append(os.path.basename(p))
            self.bulk(names, RECORDED, "pip", f"Python package {m.group(1)} {m.group(2)}" if m else "Python package", os.path.join(d, "RECORD"))

    def node_packages(self):
        for d, did in list(self.paths.items()):
            par = os.path.basename(os.path.dirname(d))
            if par != "node_modules" and not (par.startswith("@") and "/node_modules/@" in d):
                continue
            try:
                j = json.loads(read_small(os.path.join(d, "package.json")) or "{}")
            except ValueError:
                continue
            if isinstance(j, dict) and isinstance(j.get("name"), str):
                self.claim(did, RECORDED, "npm", f"npm package {j['name']} {j.get('version', '?')}", os.path.join(d, "package.json"))

    def models(self):
        for d, did in self.hf:
            kind, *name = os.path.basename(d).split("--")
            rev = read_small(os.path.join(d, "refs/main"), 80).strip()
            self.claim(did, RECORDED, "huggingface", f"Hugging Face {kind} {'/'.join(name)}{' @ ' + rev[:12] if rev else ''}", d)

    def stores(self):
        """Ollama manifests name their blobs. A Docker volume keeps the name it was created with."""
        for d, did in list(self.paths.items()):
            if d.endswith("/manifests") and os.path.dirname(d) + "/blobs" in self.paths:
                for p in [x for x in self.paths if x.startswith(d + "/")]:
                    for n in self.children(self.paths[p]):
                        try:
                            j = json.loads(read_small(os.path.join(p, n)) or "{}")
                            digests = [x["digest"] for x in [j["config"], *j["layers"]]]
                        except (ValueError, KeyError, TypeError):
                            continue
                        self.bulk({os.path.dirname(d) + "/blobs": [x.replace(":", "-") for x in digests]}, RECORDED, "ollama",
                                  f"Ollama model {os.path.relpath(p, d)}:{n}", os.path.join(p, n))
            elif os.path.basename(os.path.dirname(d)) == "volumes" and d.startswith(os.path.join(self.root, "var/lib/docker/")):
                self.claim(did, RECORDED, "docker", f"Docker volume {os.path.basename(d)}", "Docker の volume 一覧", issue=issue_of(d))

    def builds(self):
        for d, did in self.aosp:
            inc = re.search(r'include name="([^"]+)"', read_small(os.path.join(d, ".repo/manifest.xml")))
            url = re.search(r"url\s*=\s*(\S+)", read_small(os.path.join(d, ".repo/manifests.git/config")))
            self.claim(did, RECORDED, "repo", f"repo sync: {strip_url(url.group(1)) if url else '?'}{' ' + inc.group(1) if inc else ''}", os.path.join(d, ".repo"))
        for d, did in self.ninja:
            tree = os.path.dirname(d)
            self.claim(did, RECORDED, "ninja", f"{tree} の build 生成物", os.path.join(d, ".ninja_log"), issue=issue_of(tree))
            made = {}
            try:
                with open(os.path.join(d, ".ninja_log"), "r", errors="replace") as f:
                    for line in f:
                        c = line.rstrip("\n").split("\t")
                        if len(c) == 5:
                            p = os.path.normpath(os.path.join(tree if c[3].startswith(os.path.basename(d) + "/") else d, c[3]))
                            made.setdefault(os.path.dirname(p), set()).add(os.path.basename(p))
            except OSError:
                continue
            self.bulk(made, RECORDED, "ninja", f"{tree} の build 生成物", os.path.join(d, ".ninja_log"), issue=issue_of(tree))
        for d, did, n in self.sums:
            names = {}
            for line in read_small(os.path.join(d, n), 5_000_000).splitlines():
                m = re.match(r"[0-9a-f]{64} [ *](.+)$", line)
                if m:
                    p = os.path.normpath(os.path.join(d, m.group(1)))
                    names.setdefault(os.path.dirname(p), []).append(text(os.path.basename(p)))
            self.bulk(names, TRACED, "sha256", "作業の成果物（チェックサムつき）", os.path.join(d, n), issue=issue_of(d))

    LAYOUT = [
        (r"/workspaces/(?P<agent>claude|codex|kanji|west|shared)/(?P<task>[^/]+)$", "{agent} の作業「{task}」"),
        (r"/home/[^/]+/(?P<task>awai-[^/]+)$", "Awai の作業「{task}」"),
        (r"/\.agent-output/(?P<task>[^/]+)$", "agent の出力「{task}」"),
        (r"/var/lib/docker$|/var/lib/containerd$", "Docker / containerd の image と container"),
        (r"/usr/local/lib/ollama$", "Ollama の install"), (r"^/opt/rocm[^/]*$", "AMD ROCm の install"),
        (r"^/tmp/tmp[a-z0-9_]{8}$", "Python の一時フォルダー"),
        (r"/var/lib/snapd$|^/snap$", "snap の package"),
        (r"/var/log$", "OS の log"), (r"/var/cache$", "OS の cache"), (r"/var/lib/apt$", "apt の package 一覧"),
        (r"/boot$", "OS の kernel と起動"), (r"/lost\+found$", "fsck の復旧場所"),
        (r"/\.cache/(?P<task>[^/]+)$", "{task} の cache"), (r"/\.npm$", "npm の cache"), (r"/\.gradle$", "Gradle の cache"),
        (r"/\.cargo$", "Rust cargo の cache"), (r"/\.ccache$|/awai-ccache$", "ccache（build の cache）"),
        (r"/etc/ssl/certs$", "CA 証明書（update-ca-certificates が生成）"),
        (r"/usr/lib/modules$|/lib/modules$", "kernel module"), (r"/usr/src$", "kernel header"),
        (r"/usr/share/man$|/var/cache/man$", "man page"), (r"^/swap[^/]*$", "swap"), (r"/__pycache__$", "Python の byte code"),
    ]

    def layout(self):
        rules = [(re.compile(rx), t) for rx, t in self.LAYOUT]
        pre = "" if self.root == "/" else self.root
        for d, did in self.paths.items():
            p = d[len(pre):] if pre and d.startswith(pre) else d
            for rx, t in rules:
                m = rx.search(p)
                if m:
                    g = m.groupdict()
                    self.claim(did, INFERRED, "layout", t.format(**g), "場所の決まり", actor=g.get("agent"), issue=issue_of(g.get("task") or ""))
                    break
        for i, n in self.db.execute("SELECT id,name FROM entry WHERE parent=1 AND kind!='d'").fetchall():
            if n.startswith("swap"):
                self.claim(i, INFERRED, "layout", "swap", "場所の決まり")
            elif issue_of(n):
                self.claim(i, INFERRED, "layout", f"名前に {issue_of(n)}", "ファイル名", issue=issue_of(n))

    TEXT = (".sh", ".log", ".md", ".txt", ".json", ".py", ".yml", ".yaml", ".service", ".mts", ".jsonl", ".toml")

    def scripts(self):
        """A large file whose full path or name appears in a script or log near it was used or made there."""
        big = {}
        for i, par, n in self.db.execute("SELECT id,parent,name FROM entry WHERE kind='f' AND alloc>=33554432 AND id NOT IN (SELECT entry FROM claim_seen)"):
            if len(n) >= 8 and n not in ("system.img", "vendor.img", "product.img", "userdata.img", "disk.raw"):
                big.setdefault(n, []).append((i, par))
        if not big:
            return
        byid = {i: p for p, i in self.paths.items()}
        token = re.compile(r"[A-Za-z0-9._+@=-]{8,}")
        url = re.compile(r"https?://[^\s'\"<>)]+")
        q = "SELECT parent,name FROM entry WHERE kind='f' AND size BETWEEN 20 AND 2000000 AND (" + " OR ".join(f"name LIKE '%{x}'" for x in self.TEXT) + ")"
        seen = set()
        for par, n in self.db.execute(q).fetchall():
            d = byid.get(par)
            if d is None or not re.search(r"^/(home|root|srv|data|mnt)|^/opt/[^/]*$|/workspaces/", d[len(self.root):] if self.root != "/" else d):
                continue
            if re.search(r"inventory|bigfiles|dedupe|refscan|mac-refs|prune|sha256", n, re.I):
                continue            # a list of files says that they exist, not where they came from
            if "/node_modules/" in d or "/site-packages/" in d or "/.repo/" in d or d.count("/") > 12:
                continue
            body = read_small(os.path.join(d, n), 2_000_000)
            for hit in set(token.findall(body)) & big.keys():
                for i, bpar in big[hit]:
                    bd = byid.get(bpar, "")
                    near = "/.git/" not in bd + "/" and "/objects/" not in bd and os.path.commonpath([d, bd]).count("/") >= 3
                    if not near or (i, d, n) in seen:
                        continue
                    seen.add((i, d, n))
                    src = next((strip_url(u) for u in url.findall(body) if u.split("?")[0].endswith("/" + hit)), None)
                    full = os.path.join(bd, hit) in body
                    self.claim(i, TRACED if src or full else INFERRED, "script", f"{src} から取得" if src else f"{n} に{'path' if full else '名前'}がある", os.path.join(d, n), issue=issue_of(bd))

    def journal(self):
        """sudo writes every command to the journal. Only the time, the user and the program are kept, never the arguments."""
        if self.root != "/":
            return
        try:
            out = subprocess.run(["journalctl", "-q", "--no-pager", "-o", "json", "--output-fields=MESSAGE,__REALTIME_TIMESTAMP", "_COMM=sudo"],
                                 capture_output=True, timeout=180).stdout
        except (OSError, subprocess.TimeoutExpired):
            return
        path = re.compile(r"(/(?:home|root|mnt|opt|srv|var|tmp|usr/local)/[A-Za-z0-9._+@=/-]{6,})")
        first = {}
        for line in out.splitlines():
            try:
                j = json.loads(line)
            except ValueError:
                continue
            msg = j.get("MESSAGE")
            m = re.match(r"\s*(\S+) : .*COMMAND=(\S+)(.*)", msg) if isinstance(msg, str) else None
            if not m:
                continue
            for p in path.findall(m.group(3)):
                first.setdefault(p.rstrip("/."), (int(j["__REALTIME_TIMESTAMP"]) // 1_000_000, m.group(1), os.path.basename(m.group(2))))
        for p, (t, user, prog) in first.items():
            e = self.child(p)
            if e:
                self.claim(e, TRACED, "sudo", f"{user} が {prog} を実行した対象", "gad の sudo の記録", actor=user, issue=issue_of(p), at=iso(t), inherit=0)

    def collect(self):
        steps = [self.layout, self.git, self.dpkg, self.python_packages, self.node_packages, self.models, self.stores, self.builds, self.journal]
        for step in steps:
            t = time.time()
            step()
            print(f"  {step.__name__}: {len(self.claims)} claims so far, {time.time() - t:.0f}s", flush=True)
            self.flush()
        self.db.execute("CREATE TEMP TABLE claim_seen AS SELECT DISTINCT entry FROM claim WHERE grade>=3")
        t = time.time()
        self.scripts()
        self.flush()
        print(f"  scripts: {time.time() - t:.0f}s", flush=True)

    def flush(self):
        self.db.executemany("INSERT INTO claim(entry,grade,source,origin,evidence,actor,issue,at,inherit) VALUES(?,?,?,?,?,?,?,?,?)", self.claims)
        self.claims.clear()
        self.db.commit()


def grade(db):
    """Tree totals, then each entry's best claim: its own, or the nearest ancestor's. Parents always have a lower id than children."""
    db.execute("CREATE INDEX IF NOT EXISTS claim_entry ON claim(entry)")
    best, passes = {}, {}    # the best claim about an entry, and the best one that also speaks for what is inside it
    for cid, e, g, inh in db.execute("SELECT id,entry,grade,inherit FROM claim ORDER BY grade, id DESC"):
        best[e] = (g, cid)
        if inh:
            passes[e] = (g, cid)
    n = db.execute("SELECT max(id) FROM entry").fetchone()[0]
    alloc, files, parent = [0] * (n + 1), [0] * (n + 1), [0] * (n + 1)
    ups, dirs = [], {}
    for i, p, k, a in db.execute("SELECT id,parent,kind,alloc FROM entry ORDER BY id"):
        parent[i] = p or 0
        alloc[i] = a or 0
        files[i] = 0 if k == "d" else 1
        own, up = best.get(i), dirs.get(p)
        down = (INHERITED if up[0] >= TRACED else up[0], up[1]) if up else (UNKNOWN, None)
        res = own if own and own[0] >= down[0] else down
        if k == "d":                # the nearest claim wins, unless it is weaker than what an ancestor gives
            mine = passes.get(i)
            top = mine if mine and mine[0] >= down[0] else up
            if top:
                dirs[i] = top
        ups.append((res[0], res[1], i))
        if len(ups) > 50000:
            eff_write(db, ups)
    eff_write(db, ups)
    isdir = [False] * (n + 1)
    unknown = [0] * (n + 1)
    for i, a in db.execute("SELECT id,alloc FROM entry WHERE grade=0"):
        unknown[i] = a or 0
    for (i,) in db.execute("SELECT id FROM entry WHERE kind='d'"):
        isdir[i] = True
    for i in range(n, 1, -1):
        p = parent[i]
        alloc[p] += alloc[i]
        files[p] += files[i]
        unknown[p] += unknown[i]
    db.execute("DELETE FROM summary")
    db.execute("INSERT INTO summary SELECT grade,count(*),sum(alloc) FROM entry WHERE kind!='m' GROUP BY grade")
    db.executemany("UPDATE entry SET tree_alloc=?, tree_files=?, tree_unknown=? WHERE id=?", ((alloc[i], files[i], unknown[i], i) for i in range(1, n + 1) if isdir[i]))
    db.commit()


def eff_write(db, ups):
    db.executemany("UPDATE entry SET grade=?, claim=? WHERE id=?", ups)
    ups.clear()


def path_of(db, i):
    parts = []
    while i:
        r = db.execute("SELECT parent,name FROM entry WHERE id=?", (i,)).fetchone()
        parts.append(r[1])
        i = r[0]
    parts.reverse()
    return os.path.join(*parts)


def find(db, path):
    root = db.execute("SELECT name FROM entry WHERE id=1").fetchone()[0]
    disp = db.execute("SELECT display_root FROM volume").fetchone()[0] or root
    base = disp if path == disp or path.startswith(disp.rstrip("/") + "/") else root
    if path != base and not path.startswith(base.rstrip("/") + "/"):
        return None
    i = 1
    for part in [x for x in path[len(base.rstrip("/")):].split("/") if x]:
        r = db.execute("SELECT id FROM entry WHERE parent=? AND name=?", (i, part)).fetchone()
        if not r:
            return None
        i = r[0]
    return i


def near(btime, at, hours=6):
    """A command that would create this path, run within hours of the file's birth, is taken as what made it."""
    try:
        return btime is not None and abs(calendar.timegm(time.strptime(at, "%Y-%m-%dT%H:%M:%SZ")) - btime) <= hours * 3600
    except ValueError:
        return False


def add_traces(db, lines, alias=None):
    """Agent-session evidence: one JSON per line {path, at, agent, session, issue, wrote}. At most 4 sessions are kept per path: those
    that made it first, then the earliest. alias: places this volume used to be mounted, for an image that was scanned elsewhere."""
    disp = db.execute("SELECT display_root FROM volume").fetchone()[0]
    db.execute("DELETE FROM claim WHERE source='session'")
    db.execute("CREATE INDEX IF NOT EXISTS entry_pn ON entry(parent,name)")
    hits, n, miss = {}, 0, 0
    for line in lines:
        j = json.loads(line)
        p = j["path"]
        if alias:
            was = next((x for x in alias if p == x or p.startswith(x.rstrip("/") + "/")), None)
            if not was:
                miss += 1
                continue
            p = os.path.normpath(disp + "/" + p[len(was):])
        e = find(db, p)
        if not e or e == 1:
            miss += 1
            continue
        hits.setdefault(e, []).append((j, p))
        n += 1
    for e, rows in hits.items():
        b = db.execute("SELECT btime FROM entry WHERE id=?", (e,)).fetchone()[0]
        best = {}
        for j, p in rows:
            made = bool(j.get("wrote")) and near(b, j["at"])
            k = best.get(j["session"])
            if k is None or (not made, j["at"]) < (not k[1], k[0]["at"]):
                best[j["session"]] = (j, made, p)
        for j, made, p in sorted(best.values(), key=lambda x: (not x[1], x[0]["at"]))[:4]:
            issue = j.get("issue")
            # only a task directory speaks for what is inside it
            inh = 1 if made and issue and issue_of(os.path.basename(p)) else 0
            db.execute("INSERT INTO claim(entry,grade,source,origin,evidence,actor,issue,at,inherit) VALUES(?,?,?,?,?,?,?,?,?)",
                       (e, RECORDED if made else TRACED, "session", f"{j['agent']} が{'作成' if made else '操作'}" + (f"（{issue}）" if issue else ""),
                        f"session {j['session']}", j["agent"], issue, j["at"], inh))
    db.commit()
    grade(db)
    return n, miss


def diff(old, new, at):
    """History between two scans. A file that kept its inode and birth time under another path has moved."""
    def load(db):
        pth, out = {}, {}
        for i, p, name, k, size, m, b, ino in db.execute("SELECT id,parent,name,kind,size,mtime,btime,ino FROM entry ORDER BY id"):
            full = name if not p else os.path.join(pth[p], name)
            if k == "d":
                pth[i] = full
            out[full] = (k, size, m, (ino, b) if b else None)
        return out
    a, b = load(old), load(new)
    # Also a path that still exists but now names another file: log rotation gives every old name to a new file.
    gone = {v[3]: p for p, v in a.items() if v[3] and (p not in b or b[p][3] != v[3])}
    ev = []
    for p, v in b.items():
        o = a.get(p)
        src = gone.pop(v[3], None) if v[3] and (o is None or o[3] != v[3]) else None
        if src or o is None:
            ev.append((at, "moved" if src else "created", p, src, v[1]))
        elif v[0] == "f" and (o[1], o[2]) != (v[1], v[2]):
            ev.append((at, "changed", p, None, v[1]))
    moved = {e[3] for e in ev if e[1] == "moved"}
    ev += [(at, "removed", p, None, v[1]) for p, v in a.items() if p not in b and p not in moved]
    new.executemany("INSERT INTO event VALUES(?,?,?,?,?)", ev)
    new.commit()
    return ev


def coverage(db):
    rows = {g: (c, b or 0) for g, c, b in db.execute("SELECT grade,entries,bytes FROM summary")}
    n, b = sum(v[0] for v in rows.values()), sum(v[1] for v in rows.values())
    k = {g: rows.get(g, (0, 0)) for g in (4, 3, 2, 1, 0)}
    return {"entries": n, "bytes": b, "byGrade": k, "knownEntries": 1 - k[0][0] / n, "knownBytes": 1 - k[0][1] / b if b else None,
            "evidencedBytes": sum(k[g][1] for g in (4, 3, 2)) / b if b else None}


def main():
    ap = argparse.ArgumentParser()
    sp = ap.add_subparsers(dest="cmd", required=True)
    s = sp.add_parser("scan")
    for a in ("root", "volume", "out"):
        s.add_argument("--" + a, required=True)
    s.add_argument("--host", default=socket.gethostname())
    s.add_argument("--display-root")
    s.add_argument("--container")
    s.add_argument("--exclude", action="append", default=[])
    t = sp.add_parser("traces"); t.add_argument("--db", required=True); t.add_argument("--in", dest="src", required=True); t.add_argument("--alias", action="append")
    d = sp.add_parser("diff"); d.add_argument("--old", required=True); d.add_argument("--new", required=True)
    w = sp.add_parser("why"); w.add_argument("--db", required=True); w.add_argument("path")
    r = sp.add_parser("report"); r.add_argument("--db", required=True)
    a = ap.parse_args()
    if a.cmd == "scan":
        if os.path.exists(a.out):
            sys.exit(f"{a.out} exists")
        t0 = time.time()
        db = sqlite3.connect(a.out)
        db.executescript("PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-400000;" + SCHEMA)
        root = os.path.abspath(a.root)
        x = Scan(root, db, a.exclude)
        x.walk()
        db.commit()
        print(f"{a.volume}: {x.count} entries, {x.errors} unread, {time.time() - t0:.0f}s", flush=True)
        try:
            import pwd
            db.executemany("INSERT OR IGNORE INTO owner VALUES(?,?)", [(p.pw_uid, p.pw_name) for p in pwd.getpwall()])
        except ImportError:
            pass
        x.collect()
        v = os.statvfs(root)
        fstype = next((l.split()[2] for l in reversed(read_small("/proc/mounts").splitlines()) if len(l.split()) > 2 and l.split()[1] == root), None)
        db.execute("INSERT INTO volume VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", (a.volume, a.host, root, a.display_root or root, fstype, v.f_blocks * v.f_frsize,
                   v.f_bavail * v.f_frsize, iso(t0), time.time() - t0, x.count, x.errors, a.container))
        grade(db)
        print(json.dumps(coverage(db)), f"{time.time() - t0:.0f}s", flush=True)
    elif a.cmd == "traces":
        db = sqlite3.connect(a.db)
        with open(a.src) as f:
            print("matched %d, not on this volume or gone %d" % add_traces(db, f, a.alias), json.dumps(coverage(db)))
    elif a.cmd == "diff":
        ev = diff(sqlite3.connect(a.old), sqlite3.connect(a.new), iso(time.time()))
        print({k: sum(1 for e in ev if e[1] == k) for k in ("created", "changed", "moved", "removed")})
    elif a.cmd == "why":
        db = sqlite3.connect(a.db)
        i = find(db, a.path)
        if not i:
            sys.exit("not in the ledger")
        while i:
            for c in db.execute("SELECT grade,source,origin,evidence,actor,issue,at FROM claim WHERE entry=? ORDER BY grade DESC", (i,)):
                print(path_of(db, i), c)
            i = db.execute("SELECT parent FROM entry WHERE id=?", (i,)).fetchone()[0]
    else:
        print(json.dumps(coverage(sqlite3.connect(a.db)), indent=1))


if __name__ == "__main__":
    main()
