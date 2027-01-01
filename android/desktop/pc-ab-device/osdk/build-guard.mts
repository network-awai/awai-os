// Memory rules of an image build on gad (AWAI-4889): the build gives way before any other service on the shared host does.
// It also passes the memory limit of the analysis on to soong_build (AWAI-4902).
// The runner (HOSTED_PROGRAM in fleet-ops.mts) starts the unit with `unitLimits`; the step checks and watches with BUILD_GUARD_PY.

/**
 * Limits of the unit from its first process on. Its processes are what earlyoom and the kernel pick first.
 * OOMPolicy=continue: after a kernel kill in the unit, systemd leaves the step running, so that it can write its result.
 * No MemoryHigh: once the swap of the unit is full, it slows the processes to a crawl and nothing ends (measured on gad,
 * 2026-12-30: 78% memory pressure and no kill; with MemoryMax alone the kernel ended the same process in 0.1 s).
 */
export const BUILD_UNIT_LIMITS = {
  MemoryMax: "40G", MemorySwapMax: "4G", OOMScoreAdjust: "1000", OOMPolicy: "continue",
} as const;

/**
 * start*: what the host must have free before a build starts. With `waitMinutes` the step waits for it, reading every `everySec`. stop*: below this the build stops.
 * graceSec: how long siso may take to save the finished steps after a stop or a failed step. Then the rest is killed.
 */
export const BUILD_GUARD = { startAvailGiB: 60, startSwapGiB: 12, stopAvailGiB: 16, stopSwapGiB: 8, everySec: 3, graceSec: 240 } as const;

/**
 * A build over a finished output that keeps Soong's analysis, such as one with two APKs signed again, needs far less: 19.7 GiB
 * at most in its processes (AWAI-4901, 2026-12-31). So it gets 24 GiB and may start with as much less free on the host; what is
 * left for the other services is the same. It stops as soon as Soong starts an analysis, which needs the full limits.
 */
export const buildLimits = (reuseAnalysis: boolean) => reuseAnalysis
  ? { guard: { ...BUILD_GUARD, startAvailGiB: 44, noAnalysis: true }, unitLimits: { ...BUILD_UNIT_LIMITS, MemoryMax: "24G" } }
  : { guard: BUILD_GUARD, unitLimits: BUILD_UNIT_LIMITS };

/** Uses the names of PRELUDE_PY (a, w, allow_any). Tests give their own `guard` and `procRoot`. */
export const BUILD_GUARD_PY = String.raw`
import fcntl, signal
PROC = a.get("procRoot", "/proc") if allow_any else "/proc"
BUILD_LOCK = (a.get("procRoot") or a.get("workdir", ".")) + "/image-build.lock" if allow_any else "/run/awai-image-build.lock"
GUARD = {"startAvailGiB": 0, "startSwapGiB": 0, "stopAvailGiB": 0, "stopSwapGiB": 0, "everySec": 0.2, "graceSec": 5, **a.get("guard", {})} if allow_any else a["guard"]
SOONG_GO, SOONG_ENV = "build/soong/ui/build/soong.go", "\tinvocationEnv := make(map[string]string)\n"
SOONG_LIMIT = '\tif limit := os.Getenv("GOMEMLIMIT"); limit != "" {\n\t\tinvocationEnv["GOMEMLIMIT"] = limit\n\t}\n'
LIMITED = {"analysisLimit": None, "waitedSeconds": 0}
LOCKS = []
def limit_analysis(merged, root):
    """Let soong_build see GOMEMLIMIT (AWAI-4902).
    Soong starts it with an empty environment. Without the limit its heap grows to 40 to 45 GiB for the PC product, over the
    limit of the unit. A source with the edit is taken as it is (arm64). For any other, the edited file is bound read-only
    over the original in this unit's mount namespace: the source, its layers and its record keep the original."""
    path = os.path.join(merged, SOONG_GO)
    text = open(path, encoding="utf-8").read()
    if 'os.Getenv("GOMEMLIMIT")' in text:
        LIMITED["analysisLimit"] = "in the source"
        return
    if text.count(SOONG_ENV) != 1:
        raise ValueError(SOONG_GO + " has no single place for the memory limit of the analysis")
    own = os.path.join(root, "soong.go")
    with open(own, "w", encoding="utf-8") as f:
        f.write(text.replace(SOONG_ENV, SOONG_ENV + SOONG_LIMIT))
    os.chmod(own, 0o644)
    mnt("--bind", own, path); mnt("-o", "remount,bind,ro", path)
    LIMITED["analysisLimit"] = "bound over " + SOONG_GO + ", sha256 " + sha256_file(own)
def analysis_files(out_dir):
    """SHA-256 of what an analysis writes: the ninja files of Soong and Kati."""
    files = glob.glob(out_dir + "/*.ninja") + glob.glob(out_dir + "/soong/*.ninja")
    return {os.path.relpath(f, out_dir): sha256_file(f) for f in sorted(files)}
def host_free():
    """(available memory, free swap) of the host in GiB."""
    if allow_any and not os.path.exists(PROC + "/meminfo"):
        return float("inf"), float("inf")
    m = dict(re.findall(r"^(\w+):\s+(\d+) kB$", open(PROC + "/meminfo").read(), re.M))
    return int(m["MemAvailable"]) / 2**20, int(m["SwapFree"]) / 2**20
def short_of(kind):
    have = host_free()
    return ["%.1f GiB %s, the floor is %s" % (h, what, GUARD[kind + key]) for h, what, key in zip(have, ("memory available", "swap free"), ("AvailGiB", "SwapGiB")) if h < GUARD[kind + key]]
def own_cgroup():
    return None if allow_any else "/sys/fs/cgroup" + open("/proc/self/cgroup").read().strip().split("::", 1)[1]
def own_pids():
    return set() if allow_any else {int(p) for p in open(own_cgroup() + "/cgroup.procs").read().split()} - {os.getpid()}
def program(pid):
    try:
        argv = open("%s/%s/cmdline" % (PROC, pid)).read().split("\0")
    except OSError:
        return ""
    # A shell that runs the script shows the shell first.
    return next((n for n in map(os.path.basename, argv[:2]) if n in ("soong_ui", "soong_ui.bash", "soong_build", "siso")), "")
def analysing():
    return any(program(p) == "soong_build" for p in ([d for d in os.listdir(PROC) if d.isdigit()] if allow_any else own_pids()))
def not_now():
    """Why no build may start at this moment, or None."""
    mine = own_pids()
    other = [d for d in (os.listdir(PROC) if os.path.isdir(PROC) else []) if d.isdigit() and int(d) not in mine and program(d)]
    if other:
        return "another image build runs on this host: process " + ", ".join(sorted(other)[:5])
    return "not enough free memory to start: " + "; ".join(short_of("start")) if short_of("start") else None
def take_lock():
    """One build holds the lock until its step ends. Two steps that start in the same second see no process of each other yet."""
    lock = open(BUILD_LOCK, "a")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lock.close()
        return "another image build has just started on this host"
    # The memory may have changed, and a build by hand takes no lock.
    why = not_now()
    if why:
        lock.close()
    else:
        LOCKS.append(lock)
    return why
def check_host():
    """Start only when no other image build runs and the host has the memory. Wait for that moment for at most waitMinutes."""
    begin, most = time.time(), (0, 0)
    while True:
        why, most = not_now() or take_lock(), max(most, host_free())
        waited = time.time() - begin
        if why is None:
            LIMITED["waitedSeconds"] = int(waited)
            return
        if waited >= 60 * float(a.get("waitMinutes") or 0):
            raise ValueError(why + ("; waited %d minutes, at best %.1f GiB available with %.1f GiB swap free" % (waited // 60, *most) if a.get("waitMinutes") else ""))
        time.sleep(GUARD["everySec"])
def cgroup_value(name):
    try:
        return int(open(own_cgroup() + "/" + name).read())
    except (OSError, TypeError, ValueError):
        return None
def cgroup_field(name, field):
    try:
        return int(dict(l.split() for l in open(own_cgroup() + "/" + name))[field])
    except (OSError, TypeError, KeyError, ValueError):
        return None
def ask_to_stop(proc):
    # siso saves the finished steps when it is asked itself. soong_ui, asked too, would kill it before that.
    sisos = [p for p in own_pids() if program(p) == "siso"]
    try:
        for p in sisos:
            os.kill(p, signal.SIGINT)
        if not sisos:
            os.killpg(proc.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
def kill_all(proc):
    for _ in range(50):
        left = own_pids()
        for p in left:
            try: os.kill(p, signal.SIGKILL)
            except ProcessLookupError: pass
        try: os.killpg(proc.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError): pass
        if not left: break
        time.sleep(0.2)
    proc.wait()
def watch(proc, log, disk, floor):
    """Wait for the build. Stop it when the host gets short of memory or disk, and end it soon after a failed step."""
    why, failed_at, deadline, killed, peak, at, rest = None, None, None, False, 0, 0, b""
    while proc.poll() is None:
        time.sleep(GUARD["everySec"])
        # Memory of the processes, without the page cache that memory.peak contains.
        peak = max(peak, cgroup_field("memory.stat", "anon") or 0)
        if deadline is None:
            if shutil.disk_usage(disk).free < floor:
                why = "space"
            elif short_of("stop"):
                why = "memory: " + "; ".join(short_of("stop"))
            elif GUARD.get("noAnalysis") and analysing():
                why = "analysis: Soong repeats its analysis, which needs the full limits. Start again without reuseAnalysis"
            with open(log, "rb") as f:
                f.seek(at); new = rest + f.read(); at = f.tell()
            rest = new[new.rfind(b"\n") + 1:]
            if why:
                ask_to_stop(proc)
            elif re.search(rb"^FAILED: ", new, re.M):
                failed_at = time.time()
            if why or failed_at:
                deadline = time.time() + GUARD["graceSec"]
        elif time.time() > deadline:
            killed = True
            kill_all(proc)
    gib = lambda n: None if n is None else round(n / 2**30, 2)
    return {"stoppedForSpace": why == "space", "stoppedFor": why, "killedAfterGrace": killed,
            "memory": {"peakGiB": gib(cgroup_value("memory.peak")), "peakProcessesGiB": gib(peak or None), "peakSwapGiB": gib(cgroup_value("memory.swap.peak")),
                       "kernelKills": cgroup_field("memory.events", "oom_kill"), "guard": GUARD, **LIMITED}}
`;
