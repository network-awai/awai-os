// The program of the build-ops Action cuttlefish-app-check. build-ops.mts puts the device part shared by its Cuttlefish checks around it.

/**
 * cuttlefish-app-check (as gad, cvd groups; AWAI-4687): the same short check for every app that has an APK, on one
 * disposable development Cuttlefish. The plan (a digest-pinned JSON file, app-check-plan.json) names each APK by SHA-256 and
 * a few fixed UI steps. Per app: install, cold start, the steps, a forced stop as soon as the app shows the saved text, a second start,
 * and the saved text looked for again; then crashes, ANRs, the app's sockets and its byte counters. One app's failure is
 * its result and the next app is still checked. Plans carry labels and ASCII text only, never a device command.
 * An entry with `web` is a page instead of an APK: the shell of web-check-shell/ opens it in the device's WebView and reports
 * what it asked for, its errors and what it offers a person to use. Its data is cleared before each page.
 * `over` lists earlier builds to install and use first, in order (the published build, or the old package of a handover).
 * The app is then installed over them, and `carried`, an entry saved in an earlier build, must be on its screen.
 * `model` on an earlier build of Murakumo puts the pinned model where its file picker does. `data` keeps a copy of the app's data
 * folder with the evidence: after each earlier build, after the first start of the new one before anything is stored, and at the end, with the log.
 */
export const appCheckStep = (head: string, tail: string): string => head + String.raw`    import shlex, struct, tarfile, zipfile
    PKG_RE, SHA_RE = re.compile(r"[a-z][a-z0-9_]*(\.[a-z0-9_]+){1,6}"), re.compile(r"[0-9a-f]{64}")
    KEYS = {"back": "KEYCODE_BACK", "enter": "KEYCODE_ENTER", "tab": "KEYCODE_TAB", "home": "KEYCODE_HOME"}
    wait = lambda secs: time.sleep(0 if allow_any else secs)
    MURAKUMO = "network.awai.murakumo"
    plan_path, apk_dir = host_path(a["plan"], "plan"), host_path(a["apkDir"], "apkDir")
    if sha256_file(plan_path) != a["planSha256"]:
        raise ValueError("plan does not match its expected digest")
    plan = json.load(open(plan_path))
    wanted = [p for p in str(a.get("only") or "").split(",") if p]
    # A web entry opens its https address in the WebView shell (web-check-shell/) and is named by its id, not by the shell.
    # An APK may also carry an id, so that one app can be checked in several situations.
    key = lambda p: p.get("id") or p["package"]
    apps = [p for p in plan["apps"] if not wanted or key(p) in wanted]
    if not apps or set(wanted) - {key(p) for p in apps}:
        raise ValueError("the plan has no such app: %s" % ",".join(sorted(set(wanted) - {key(p) for p in apps})))
    def check_steps(steps_):
        for s in steps_:
            kind = [k for k in ("see", "tap", "type", "key", "swipe", "shot", "wait") if k in s]
            if len(kind) != 1:
                raise ValueError("a step has exactly one of see/tap/type/key/swipe/shot/wait: %s" % json.dumps(s)[:200])
            k, v = kind[0], s[kind[0]]
            if (k == "type" and not re.fullmatch(r"[A-Za-z0-9 .,@:/-]{1,60}", str(v))) or (k == "key" and v not in KEYS) or (k == "swipe" and v not in ("up", "down")) \
                    or (k == "shot" and not re.fullmatch(r"[a-z0-9-]{1,40}", str(v))) or (k == "wait" and not 0 < int(v) <= 30):
                raise ValueError("step value refused: %s" % json.dumps(s)[:200])
    for p in apps:
        if not PKG_RE.fullmatch(p["package"]) or not SHA_RE.fullmatch(p["sha256"]) or p.get("network", "none") not in ("none", "declared"):
            raise ValueError("plan entry refused: %s" % json.dumps(p)[:200])
        if any(type(p.get(k, False)) is not bool for k in ("netLog", "screenLock")):
            raise ValueError("netLog and screenLock are true or false")
        if type(p.get("data", False)) is not bool or (p.get("data") and "web" in p):
            raise ValueError("data is true or false, for an app")
        if type(p.get("stopAfterMs", 1)) is not int or not 0 < p.get("stopAfterMs", 1) <= 10000:
            raise ValueError("stopAfterMs is 1 to 10000")
        if "id" in p and not re.fullmatch(r"[A-Za-z0-9:/._-]{3,120}", p["id"]):
            raise ValueError("entry id refused: %s" % json.dumps(p)[:200])
        if "web" in p and (p["package"] != "network.awai.webcheck" or "id" not in p
                or not re.fullmatch(r"https://[a-z0-9.-]+(/[A-Za-z0-9._/#-]*)?", p["web"]) or any(not re.fullmatch(r"[a-z0-9.-]{4,253}", h) for h in p.get("hosts", []))):
            raise ValueError("web entry refused: %s" % json.dumps(p)[:200])
        if "open" in p and ("web" in p or not re.fullmatch(r"https://[a-z0-9.-]+(/[A-Za-z0-9._/#-]*)?", str(p["open"]))):
            raise ValueError("address to open refused: %s" % json.dumps(p)[:200])
        if "filler" in p and (not re.fullmatch(r"[a-z][a-z0-9_.]*/[A-Za-z0-9_.$]+", str(p["filler"])) or p["filler"].split("/")[0] not in [o["package"] for o in p.get("over", [])]):
            raise ValueError("the filler is a service of an app in over: %s" % json.dumps(p)[:200])
        check_steps(p.get("steps", [])); check_steps(p.get("reopen", []))
        for o in p.get("over", []):
            if "web" in p or not PKG_RE.fullmatch(o["package"]) or not SHA_RE.fullmatch(o["sha256"]):
                raise ValueError("earlier build refused: %s" % json.dumps(o)[:200])
            if o.get("model") and (o["package"] != MURAKUMO or not a.get("modelGguf")):
                raise ValueError("the model goes with Murakumo and needs modelGguf")
            check_steps(o.get("steps", []))
        if ("carried" in p) != any(o.get("proof") for o in p.get("over", [])):
            raise ValueError("carried goes with an earlier build that saves an entry: %s" % p["package"])
    sh("svc power stayon true"); sh("settings put system screen_off_timeout 1800000")
    sh("cmd locale set-device-locale ja-JP"); wait(2)
    checks["abilist"] = sh("getprop ro.product.cpu.abilist").strip()
    checks["online"] = "VALIDATED" in sh("dumpsys connectivity | grep -m1 VALIDATED")
    def top():
        return sh("dumpsys activity activities | grep -E 'topResumedActivity|ResumedActivity:' | head -2").strip()[:300]
    def hits(ns, label):
        want, part = (label[1:], True) if label.startswith("~") else (label, False)
        found = []
        for n in ns:
            vals = [n.get("text") or "", n.get("content-desc") or "", n.get("hint") or ""]
            if any((want in v) if part else (want == v.strip()) for v in vals) and center(n):
                x1, y1, x2, y2 = map(int, re.findall(r"\d+", n.get("bounds")))
                if x2 > x1 and y2 > y1:
                    found.append(n)
        return found
    def beside(ns, label):
        # An older WebView gives a field no label. Then it is the text field in the row of the button that the step names, left of it.
        box = lambda n: list(map(int, re.findall(r"\d+", n.get("bounds"))))
        rows = [box(b) for b in hits(ns, label)] if label else []
        return [n for n in ns if n.get("class") == "android.widget.EditText" and center(n)
                and any(box(n)[2] <= b[0] and box(n)[1] < b[3] and box(n)[3] > b[1] for b in rows)]
    def look(tag, label, secs=20):
        end = time.time() + (0 if allow_any else secs)
        while True:
            got = hits(nodes(tag), label)
            if got or time.time() >= end:
                return got
            time.sleep(1.5)
    def app_labels(tag, pkg):
        # A WebView fills the accessibility tree only after the first read, so an empty answer is read again.
        for _ in range(1 if allow_any else 6):
            got = labels([n for n in nodes(tag) if n.get("package") == pkg])
            if got:
                return got
            time.sleep(2)
        return []
    def traffic(uid):
        m = re.search(r"^\s*%s\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$" % uid, sh("dumpsys netstats", timeout=60).split("mAppUidStatsMap", 1)[-1], re.M)
        return [int(v) for v in m.groups()] if m else None
    # The byte counters above hold loopback too: the WebView rule that turns the form service off answers on a closed local
    # port. A firewall counter of the same app counts only packets that leave the device's own interface.
    LEAVING = "OUTPUT %s ! -o lo -m owner --uid-owner %s"
    def leaving(uid):
        n = [re.search(r"^\s*(\d+)\s+\d+\s.*owner UID match %s\b" % uid, sh("%s -w -nvxL OUTPUT" % t), re.M) for t in ("iptables", "ip6tables")]
        return sum(int(m.group(1)) for m in n) if all(n) else None
    def count_leaving(uid, on):
        for t in ("iptables", "ip6tables"):
            sh("%s -w %s %s" % (t, "-I" if on else "-D", LEAVING % ("1" if on else "", uid)))
    PCAP = "/data/local/tmp/app-check.pcap"
    # WebView's own network log. A userdebug device reads this file for every app; the log goes into the app's cache.
    WEBVIEW_FLAGS = "/data/local/tmp/webview-command-line"
    def net_log_on(pkg):
        sh("echo '_ --log-net-log=/data/user/0/%s/cache/awai-net-log.json --net-log-capture-mode=Everything' > %s && chmod 644 %s" % (pkg, WEBVIEW_FLAGS, WEBVIEW_FLAGS))
    def net_log(pkg, name, typed):
        # What WebView asked for: method, address without its query, bytes sent and how it ended. "typedSent" names the texts of
        # the steps that are in the bytes it sent, also as base64 or UTF-16. The whole log stays with the evidence.
        local = os.path.join(ev, name + "-net-log.json")
        if adb("pull", "/data/user/0/%s/cache/awai-net-log.json" % pkg, local, timeout=60)[0] or not os.path.isfile(local):
            return None
        lines = open(local, encoding="utf-8", errors="replace").read().splitlines()
        try:
            const = json.loads(lines[0].rstrip().rstrip(",") + "}")["constants"]
        except (IndexError, KeyError, ValueError):
            return None
        kinds, errors = {v: k for k, v in const["logEventTypes"].items()}, {v: k for k, v in const.get("netError", {}).items()}
        asked, looked, sent = {}, set(), b""
        for l in lines[1:]:
            try:
                e = json.JSONDecoder().raw_decode(l.strip().removeprefix('"events": ['))[0]  # the last line also closes the list
                kind, q, src = kinds.get(e["type"], ""), e.get("params") or {}, e["source"]["id"]
            except (ValueError, KeyError, TypeError):
                continue
            if kind == "URL_REQUEST_START_JOB" and re.match(r"(https?|wss?)://", q.get("url", "")):
                asked[src] = {"method": q.get("method"), "url": q["url"].split("?")[0][:300], "queryBytes": len(q["url"].partition("?")[2])}
                sent += q["url"].encode() + b"\n"
            elif src in asked and q.get("net_error"):
                asked[src]["error"] = errors.get(q["net_error"], str(q["net_error"]))
            elif kind.startswith("HOST_RESOLVER") and q.get("host"):
                looked.add(str(q["host"])[:253])
            if kind in ("SOCKET_BYTES_SENT", "SSL_SOCKET_BYTES_SENT", "UDP_BYTES_SENT") and q.get("bytes"):
                sent += base64.b64decode(q["bytes"]) + b"\n"
        def forms(t):
            raw = t.encode()
            yield from (raw, t.replace(" ", "+").encode(), t.replace(" ", "%20").encode(), t.encode("utf-16-le"))
            # The three ways the text can lie in base64, without the characters that its neighbours change.
            for i in range(3):
                b = base64.b64encode(bytes(i) + raw)[(0, 2, 3)[i]:].rstrip(b"=")
                yield b[:len(b) - 1]
                yield b[:len(b) - 1].replace(b"+", b"-").replace(b"/", b"_")
        return {"requests": list(asked.values())[:60], "looked": sorted(looked), "bytesSent": len(sent), "typedSent": sorted({t for t in typed if any(f in sent for f in forms(t))})}
    def names(tag, seen):
        # The host name from the TLS hello of each connection to an address this app had open. The second list has the names
        # that everybody else on the device connected to in the same time: the system, WebView's own services, other apps.
        local = os.path.join(ev, tag + ".pcap")
        try:
            if adb("pull", PCAP, local, timeout=60)[0] or not os.path.isfile(local):
                return [], []
            d = open(local, "rb").read()
        finally:
            if os.path.isfile(local):
                os.remove(local)
        if len(d) < 24:
            return [], []
        mine = {socket.inet_ntoa(bytes.fromhex(x.split(":")[0][-8:])[::-1]) for x in seen}
        head, at, found = {1: 14, 113: 16, 276: 20}.get(struct.unpack("<I", d[20:24])[0]), 24, (set(), set())
        while head and at + 16 <= len(d):
            size = struct.unpack("<I", d[at + 8:at + 12])[0]
            ip, at = d[at + 16 + head:at + 16 + size], at + 16 + size
            if len(ip) < 20 or ip[0] >> 4 != 4:
                continue
            for m in re.finditer(rb"\x00\x00(..)(..)\x00(..)([a-z0-9.-]{4,253})", ip, re.S):
                n = int.from_bytes(m[3], "big")
                if int.from_bytes(m[2], "big") == n + 3 and int.from_bytes(m[1], "big") == n + 5 and n <= len(m[4]):
                    found[socket.inet_ntoa(ip[16:20]) not in mine].add(m[4][:n].decode())
        return sorted(found[0]), sorted(found[1])
    def sockets(uid, seen):
        # Fields of /proc/net/tcp*: remote address in column 3, uid in column 8. The all-zero address is a listener.
        for l in sh("cat /proc/net/tcp /proc/net/tcp6 /proc/net/udp /proc/net/udp6 2>/dev/null").splitlines():
            f = l.split()
            if len(f) > 8 and f[7] == uid and not re.match(r"^0+:", f[2]):
                seen.add(f[2])
    def start(comp, url=None, view=None):
        text = sh("am start -W -n " + shlex.quote(comp) + (" -d " + shlex.quote(url) if url else "") + (" -a android.intent.action.VIEW -d " + shlex.quote(view) if view else ""), timeout=90)
        ms = re.search(r"TotalTime: (\d+)", text)
        return int(ms.group(1)) if ms else None
    def web_log(secs):
        # What the shell saw, one JSON object per line. The page is ready when it was measured twice after it finished and does not say that it is still loading.
        end = time.time() + (0 if allow_any else secs)
        while True:
            seen_ = []
            for l in sh("logcat -d -s awai-webcheck:I -v raw").splitlines():
                try:
                    seen_.append(json.loads(l))
                except ValueError:
                    pass
            facts_ = [e["facts"] for e in seen_ if e.get("event") == "facts"]
            if len(facts_) >= 2 and not facts_[-1].get("loading") or time.time() >= end:
                return seen_
            time.sleep(2)
    def web_result(p, r, log):
        of = lambda name: [e for e in log if e.get("event") == name]
        facts = (of("facts") or [{"facts": None}])[-1]["facts"]
        own = p["web"].split("/")[2]
        hosts_ = sorted({e["host"] for e in of("request")})
        short = lambda es: [{k: v for k, v in e.items() if k != "event"} for e in es][:10]
        r["web"] = {"url": p["web"], "loaded": bool(of("finished")) and not any(e.get("main") for e in of("load-error") + of("http-error")), "facts": facts, "hosts": hosts_,
            "undeclaredHosts": sorted(set(hosts_) - {own} - set(p.get("hosts", []))), "loadErrors": short(of("load-error") + of("http-error")), "consoleErrors": short(of("console-error"))}
        w, bad_ = r["web"], r["problems"].append
        if not w["loaded"] or not facts:
            bad_("page-did-not-load"); return
        if facts["text"] < 20 and not facts["fields"] + facts["buttons"]:
            bad_("first-screen-empty")
        elif not facts["fields"] + facts["buttons"] and not p.get("steps"):
            bad_("nothing-to-use")
        if facts.get("loading"):
            bad_("still-loading")
        if w["consoleErrors"] or w["loadErrors"]:
            bad_("page-errors")
        if w["undeclaredHosts"]:
            bad_("undeclared-hosts")
    tapped, locked = [0.0], [False]
    def do(tag, steps_, uid, seen):
        for i, s in enumerate(steps_):
            name = "%s-%d" % (tag, i)
            if "wait" in s:
                wait(int(s["wait"]))
            elif "shot" in s:
                capture(tag + "-" + s["shot"], 1); r["labels"][s["shot"]] = app_labels(tag + "-" + s["shot"], r["package"])[:60]
            elif "key" in s:
                sh("input keyevent " + KEYS[s["key"]]); wait(1)
            elif "swipe" in s:
                sh("input swipe 960 760 960 300 400" if s["swipe"] == "up" else "input swipe 960 300 960 760 400"); wait(1)
            elif "type" in s:
                if s.get("into"):
                    got = look(name, s["into"]) or beside(nodes(name), s.get("beside"))
                    if not got:
                        return "no field: " + s["into"]
                    sh("input tap %d %d" % center(got[-1] if s.get("pick") == "last" else got[0])); wait(1)
                sh("input text " + shlex.quote(str(s["type"]).replace(" ", "%s"))); wait(1)
            else:
                label = s.get("tap") or s["see"]
                got = look(name, label, int(s.get("secs", 20)))
                if not got:
                    if s.get("optional"):
                        continue
                    return "not on screen: " + label
                if "tap" in s:
                    sh("input tap %d %d" % center(got[-1] if s.get("pick") == "last" else got[0]))
                    tapped[0] = time.time()
                    # No pause after the last step: the forced stop must come right after the app shows the save.
                    if s is not steps_[-1]:
                        wait(1.5)
            sockets(uid, seen)
        return None
    def launcher(pkg):
        line = re.compile(r"^\s*(%s/[A-Za-z0-9_.$]+)\s*$" % re.escape(pkg), re.M)
        for cmd_ in ("query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER", "resolve-activity --brief " + pkg):
            got = line.findall(sh("cmd package " + cmd_))
            if got:
                return got[0]
        return None
    def version(pkg):
        return int((re.search(r"versionCode=(\d+)", sh("dumpsys package " + pkg)) or [0, 0])[1])
    def place_model():
        # Where Murakumo's document-picker import puts the file. Murakumo checks its size and SHA-256 again before it loads it.
        gguf, pin = host_path(a["modelGguf"], "modelGguf"), a["modelPin"]
        if os.path.getsize(gguf) != pin["bytes"] or sha256_file(gguf) != pin["sha256"]:
            raise ValueError("model file does not match the Murakumo pin")
        home = "/data/data/" + MURAKUMO
        user, dest, tmp = sh("stat -c %u " + home).strip(), "%s/files/models/%s.gguf" % (home, pin["id"]), "/data/local/tmp/app-check.gguf"
        if not re.fullmatch(r"\d{5,6}", user):
            raise ValueError("no data folder of Murakumo")
        sh("am force-stop " + MURAKUMO); adb("push", gguf, tmp, timeout=1200)
        sh("mkdir -p %s/files/models && cp %s %s && chown -R %s:%s %s/files && chmod 600 %s && restorecon -R %s/files; rm -f %s" % (home, tmp, dest, user, user, home, dest, home, tmp), timeout=600)
        return sh("sha256sum " + dest, timeout=300).split(" ")[0].strip()[:64] == pin["sha256"]
    def keep_data(name, pkg):
        # A copy of the data folder without models and caches: the files and their sizes, and the archive with the evidence.
        local, tmp = os.path.join(ev, name + "-data.tar"), "/data/local/tmp/app-data.tar"
        sh("tar -C /data/data -cf %s --exclude=models --exclude=cache --exclude=code_cache %s" % (tmp, pkg), timeout=300)
        try:
            if adb("pull", tmp, local, timeout=300)[0]:
                return None
            with tarfile.open(local) as t:
                return {m.name: m.size for m in t if m.isfile()}
        except (OSError, tarfile.TarError):
            return None
        finally:
            sh("rm -f " + tmp)
    def earlier(tag, i, o, data):
        # One earlier build, installed over what is there, started, used and stopped. Returns what it did.
        apk, name, e = os.path.join(apk_dir, o["sha256"] + ".apk"), "%s-over-%d" % (tag, i), {"package": o["package"], "sha256": o["sha256"], "ok": False}
        if not os.path.isfile(apk) or sha256_file(apk) != o["sha256"]:
            e["error"] = "apk missing or changed"; return e
        rc, text = adb("install", "-r", apk, timeout=600)
        e["versionCode"], comp = version(o["package"]), launcher(o["package"])
        if rc or not comp:
            e["error"] = text.strip()[-200:]; return e
        start(comp); wait(6)
        if o.get("model"):
            e["model"] = place_model(); start(comp); wait(6)
        e["stoppedAt"] = do(name, o.get("steps", []), "-", set())
        e["ok"] = e["stoppedAt"] is None and (not o.get("proof") or any(not (n.get("class") or "").endswith("EditText") for n in look(name + "-saved", o["proof"])))
        capture(name, 1); e["labels"] = app_labels(name, o["package"])[:60]
        sh("am force-stop " + o["package"])
        if data == o["package"]:
            e["data"] = keep_data(name, data)
        return e
    results, installed = [], {}
    for p in apps:
        pkg, tag = p["package"], (re.sub(r"[^a-z0-9]+", "-", p["id"].lower())[-60:].strip("-") if "id" in p else p["package"].split(".", 1)[1].replace(".", "-").replace("_", "-"))
        r = {"package": pkg, "sha256": p["sha256"], "problems": [], "labels": {}}
        if "id" in p:
            r["id"] = p["id"]
        results.append(r); tapped[0] = 0.0
        bad = r["problems"].append
        try:
            apk = os.path.join(apk_dir, p["sha256"] + ".apk")
            if not os.path.isfile(apk) or sha256_file(apk) != p["sha256"]:
                bad("apk-missing-or-changed"); continue
            with zipfile.ZipFile(apk) as z:
                r["abis"] = sorted({n.split("/")[1] for n in z.namelist() if n.startswith("lib/") and n.count("/") == 2})
            if p.get("over"):
                r["over"] = [earlier(tag, i, o, pkg if p.get("data") else None) for i, o in enumerate(p["over"])]
                if not all(e["ok"] for e in r["over"]):
                    bad("earlier-build-failed"); continue
            # The WebView shell stays installed; its data is cleared before each page.
            rc, text = (0, sh("pm clear " + pkg)) if installed.get(pkg) == p["sha256"] else adb("install", "-r", apk, timeout=600)
            r["install"] = {"rc": rc, "out": text.strip()[-200:]}
            if rc:
                bad("install-failed"); continue
            info = sh("dumpsys package " + pkg)
            uid = (re.search(r"(?:appId|userId)=(\d+)", info) or [None, ""])[1]
            r["versionCode"] = int((re.search(r"versionCode=(\d+)", info) or [0, 0])[1])
            r["internetPermission"] = "android.permission.INTERNET" in info
            comp = launcher(pkg)
            r["activity"] = comp
            if not comp:
                bad("no-launcher-activity"); continue
            if "web" in p:
                installed[pkg] = p["sha256"]
            typed = [str(s["type"]) for s in p.get("steps", []) + p.get("reopen", []) if len(str(s.get("type", ""))) > 5]
            if "filler" in p:
                sh("settings put secure autofill_service " + shlex.quote(p["filler"]))
            if p.get("screenLock"):
                # The setup of Home ends only on a device with a screen lock.
                sh("locksettings set-pin 4999"); locked[0] = True
            if p.get("netLog"):
                net_log_on(pkg)
            sh("logcat -b all -c"); before, seen = traffic(uid), set(); count_leaving(uid, True)
            sh("nohup tcpdump -i any -U -s 2048 -w %s 'tcp port 443' >/dev/null 2>&1 &" % PCAP); wait(1)
            r["coldStartMs"] = start(comp, p.get("web"), p.get("open"))
            if "web" in p:
                web_result(p, r, web_log(45))
            else:
                wait(6)
            first = capture(tag + "-start", 1)
            r["startLabels"] = app_labels(tag + "-start", pkg)[:60]
            sockets(uid, seen)
            r["inFront"] = pkg in first["top"]
            if not r["inFront"]:
                r["front"] = first["top"]; bad("not-in-front-after-start")
            if p.get("data"):
                r["data"] = {"start": keep_data(tag + "-start", pkg)}
            if "carried" in p:
                r["carriedOver"] = do(tag + "-carried", p.get("reopen", []), uid, seen) is None and bool(look(tag + "-carried", p["carried"]))
                if not r["carriedOver"]:
                    bad("data-lost-on-update")
            if p.get("steps"):
                stopped_at = do(tag, p["steps"], uid, seen)
                r["mainScreenUsed"] = stopped_at is None
                if stopped_at:
                    r["stoppedAt"] = stopped_at; bad("main-screen-step-failed")
                    capture(tag + "-stopped", 1); r["stoppedLabels"] = app_labels(tag + "-stopped", pkg)[:60]
            ready = bool(p.get("steps") and p.get("proof") and not r.get("stoppedAt"))
            if ready and "stopAfterMs" in p:
                # Reading the screen takes seconds. A fixed delay reaches earlier than that; it proves a loss only next to
                # another build of the same app that keeps the entry at the same delay.
                r["stopAfterMs"] = p["stopAfterMs"]; time.sleep(0 if allow_any else max(0, tapped[0] + p["stopAfterMs"] / 1000 - time.time()))
            elif ready:
                # The app has to show the entry itself, outside the field it was typed into. Stopping it before that would
                # only test whether a tap is handled in no time, not whether data shown as saved is kept.
                shown = [n for n in look(tag + "-saved", p["proof"]) if not (n.get("class") or "").endswith("EditText")]
                end = time.time() + (0 if allow_any else 20)
                while not shown and time.time() < end:
                    shown = [n for n in look(tag + "-saved", p["proof"], 1) if not (n.get("class") or "").endswith("EditText")]
                r["savedShown"] = bool(shown)
                if shown and tapped[0]:
                    r["savedShownMs"] = int((time.time() - tapped[0]) * 1000)
                if not shown:
                    bad("save-not-shown"); capture(tag + "-unsaved", 1); r["unsavedLabels"] = app_labels(tag + "-unsaved", pkg)[:60]
            if "filler" in p:
                # What the service was told about each field, one JSON object per line.
                told = sh("logcat -d -s awai-fillcheck:I -v raw").splitlines()
                r["filler"] = [json.loads(l) for l in told if l.startswith("{") and l.endswith("}")][:200]
            if p.get("netLog"):
                r["webLog"] = [net_log(pkg, tag, typed)]
            sh("am force-stop " + pkg)
            r["warmRestartMs"] = start(comp, p.get("web"), p.get("open")); wait(4)
            if r.get("savedShown") or "stopAfterMs" in r:
                back = do(tag + "-again", p.get("reopen", []), uid, seen)
                r["dataFoundAgain"] = back is None and bool(look(tag + "-proof", p["proof"]))
                if not r["dataFoundAgain"]:
                    r["reopenStoppedAt"] = back; bad("saved-data-not-found-after-forced-stop")
            capture(tag + "-again", 1)
            r["againLabels"] = app_labels(tag + "-again", pkg)[:60]
            sockets(uid, seen)
            if p.get("netLog"):
                r["webLog"].append(net_log(pkg, tag + "-again", typed)); sh("rm -f " + WEBVIEW_FLAGS)
                if None in r["webLog"]:
                    bad("no-web-log")
            after, left = traffic(uid), leaving(uid); count_leaving(uid, False); sh("pkill -INT tcpdump"); wait(1)
            hosts_seen = names(tag, seen) if "web" not in p else ([], [])
            r["network"] = {"uid": uid, "bytesBefore": before, "bytesAfter": after, "packetsLeft": left, "remotes": sorted(seen)[:20], "hosts": hosts_seen[0][:20] if "web" not in p else [], "otherHosts": hosts_seen[1][:20] if "web" not in p else [], "guestOnline": checks["online"], "expected": p.get("network", "none")}
            if "web" not in p and p.get("network", "none") == "none" and (seen or (left if left is not None else after and after != before)):
                bad("unexpected-network")
                with open(os.path.join(ev, tag + "-network.txt"), "w") as f:
                    f.write(sh("dumpsys dnsresolver", timeout=60)[-40000:] + sh("logcat -d -b main,system,events | grep -iE 'cr_|chromium|webview|dns|connect|%s'" % uid, timeout=120)[-40000:])
            crash = sh("logcat -b crash -d", timeout=120)
            r["crashes"], r["anrs"] = len(re.findall(r"Process: %s\b|>>> %s <<<" % (re.escape(pkg), re.escape(pkg)), crash)), sh("logcat -d -b system,main", timeout=180).count("ANR in " + pkg)
            if r["crashes"] or r["anrs"]:
                open(os.path.join(ev, tag + "-crash.txt"), "w").write(crash[-60000:]); bad("no-x86-64-code" if r["abis"] and "x86_64" not in r["abis"] else "crashed-or-not-responding")
            # The next app starts on a clean device: no dialog left over this one, and none of its data.
            for b in hits(nodes(tag + "-left"), "OK")[:1]:
                if r["crashes"]:
                    sh("input tap %d %d" % center(b))
            sh("am force-stop " + pkg)
            if p.get("data"):
                r["data"]["end"] = keep_data(tag + "-end", pkg)
                # The log since the start of this build, with what the other apps of the entry and the system said.
                open(os.path.join(ev, tag + "-log.txt"), "w").write(sh("logcat -d -b main,system,crash,events", timeout=180)[-4000000:])
            if "web" not in p:
                adb("uninstall", pkg, timeout=120)
        except (OSError, ValueError, KeyError, subprocess.TimeoutExpired) as exc:
            r["error"] = str(exc)[-400:]; bad("check-stopped")
        finally:
            # Also after a failure: no earlier build or its data may be there for the next app.
            if "filler" in p:
                sh("settings delete secure autofill_service")
            if locked[0]:
                sh("locksettings clear --old 4999"); locked[0] = False
            for old in sorted({o["package"] for o in p.get("over", [])}):
                sh("am force-stop " + old); adb("uninstall", old, timeout=120)
            r["complete"] = not r["problems"] and bool(r.get("mainScreenUsed") or ("web" in p and not p.get("steps"))) and r.get("dataFoundAgain") is not False
            open(os.path.join(ev, "results.json"), "w").write(json.dumps({"schema": "awai.app-check.v1", "date": time.strftime("%Y-%m-%d", time.gmtime()), "product": checks.get("product"), "bootCompleted": checks.get("bootCompleted"), "apps": results}, ensure_ascii=False, indent=1))
    checks["apps"] = results
    # The check itself worked when every app has a result; an app's own failure is in its result, not hidden here.
    out = {"ok": True, "checks": checks, "steps": steps}
` + tail;
