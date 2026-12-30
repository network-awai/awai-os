// Memory rules of an image build on gad (AWAI-4889): the build gives way before any other service on the shared host does.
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
 * start*: what the host must have free before a build starts. stop*: below this the build stops.
 * graceSec: how long siso may take to save the finished steps after a stop or a failed step. Then the rest is killed.
 */
export const BUILD_GUARD = { startAvailGiB: 60, startSwapGiB: 12, stopAvailGiB: 16, stopSwapGiB: 8, everySec: 3, graceSec: 240 } as const;

/** Uses the names of PRELUDE_PY (a, w, allow_any). Tests give their own `guard` and `procRoot`. */
export const BUILD_GUARD_PY = String.raw`
import signal
PROC = a.get("procRoot", "/proc") if allow_any else "/proc"
GUARD = {"startAvailGiB": 0, "startSwapGiB": 0, "stopAvailGiB": 0, "stopSwapGiB": 0, "everySec": 0.2, "graceSec": 5, **a.get("guard", {})} if allow_any else a["guard"]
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
    return next((n for n in map(os.path.basename, argv[:2]) if n in ("soong_ui", "soong_ui.bash", "siso")), "")
def check_host():
    """Refuse to start while another image build runs or the host is short of memory."""
    mine = own_pids()
    other = [d for d in (os.listdir(PROC) if os.path.isdir(PROC) else []) if d.isdigit() and int(d) not in mine and program(d)]
    if other:
        raise ValueError("another image build runs on this host: process " + ", ".join(sorted(other)[:5]))
    if short_of("start"):
        raise ValueError("not enough free memory to start: " + "; ".join(short_of("start")))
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
                       "kernelKills": cgroup_field("memory.events", "oom_kill"), "guard": GUARD}}
`;
