#!/usr/bin/python3
"""What the Mac's CPU, memory, disk, network and energy go to: the figures Activity Monitor shows, read from the same
macOS counters (it has no export). Prints one JSON object and changes nothing.

    activity.py [--seconds 5]

Reads no arguments or paths into the output except the name of a task folder under ~/github (wt/ or workspaces/) or of an
application. Processes of other users give only CPU, memory and energy (from top); their disk figures stay unknown.
"""
import ctypes, json, os, re, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor

HOME = os.path.expanduser("~")
PROC = ctypes.CDLL("/usr/lib/libproc.dylib")
TASK = re.compile(re.escape(HOME) + r"/github/(?:wt|workspaces)/[^/\s\"'=]+/[^/\s\"'=:,]+")
APP = re.compile(r"^/(?:System/)?(?:Applications|Library)/(?:[^/]+/)*?([^/]+)\.app/")
OTHER = "macOS"


def sh(*cmd, timeout=60):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, errors="replace", timeout=timeout).stdout
    except (OSError, subprocess.TimeoutExpired):
        return ""


def rusage(pid):
    """user, sys (ns), bytes read, bytes written; None when macOS refuses (another user's process)."""
    b = (ctypes.c_uint64 * 64)()
    if PROC.proc_pid_rusage(pid, 4, b) != 0:
        return None
    return (b[2] + b[3]) * 125 / 3, b[18], b[19]


def cwd(pid):
    b = ctypes.create_string_buffer(2352)  # struct proc_vnodepathinfo: vnode_info (152 bytes) then the path, twice
    return b.raw[152:1176].split(b"\0")[0].decode("utf8", "replace") if PROC.proc_pidinfo(pid, 9, 0, b, 2352) > 0 else ""


def table():
    rows = {}
    for line in sh("ps", "-Axo", "pid=,ppid=,args=").split("\n"):
        m = re.match(r"\s*(\d+)\s+(\d+)\s+(.*)", line)
        if m:
            rows[int(m[1])] = (int(m[2]), m[3])
    return rows


def size(s):
    m = re.match(r"([\d.]+)([BKMGT]?)", s)
    return float(m[1]) * 1024 ** "BKMGT".index(m[2] or "B") if m else 0


def task_of(where, args):
    m = TASK.match(where) or TASK.search(args)
    return m[0][len(HOME) + 8:] if m else None


def label(pid, procs, seen):
    """The nearest task among the process and its ancestors, else the application, else macOS."""
    app, at, hops = None, pid, 0
    while at in procs and at > 1 and hops < 40:
        ppid, args = procs[at]
        if at not in seen:
            a = APP.match(args)
            seen[at] = (task_of(cwd(at), args), a[1] if a else None)
        task, here = seen[at]
        if task:
            return "task", task
        app = app or here
        at, hops = ppid, hops + 1
    if app:
        return "app", app
    path = procs[pid][1].split(" -")[0] if pid in procs else ""
    return "system", os.path.basename(path) if path.startswith(("/usr/", "/System/")) else OTHER


def top(seconds):
    """Every process: CPU %, memory, energy. The second sample covers the interval."""
    out = sh("top", "-l", "2", "-s", str(seconds), "-stats", "pid,cpu,mem,power", timeout=seconds + 60)
    last = out[out.rfind("Processes:"):]
    rows = {}
    for line in last.split("\n"):
        m = re.match(r"(\d+)\*?\s+([\d.]+)\s+([\d.]+[BKMGT]?)[+-]?\s+([\d.]+)", line)
        if m:
            rows[int(m[1])] = (float(m[2]), size(m[3]), float(m[4]))
    idle = re.search(r"([\d.]+)% idle", last)
    load = re.search(r"Load Avg: ([\d.]+)", last)
    return rows, float(idle[1]) / 100 if idle else None, float(load[1]) if load else None


def network(seconds):
    out = sh("nettop", "-P", "-x", "-d", "-L", "2", "-s", str(seconds), "-J", "bytes_in,bytes_out", timeout=seconds + 60)
    blocks = out.split(",bytes_in,bytes_out,")
    rows = {}
    if len(blocks) < 3:
        return None
    for line in blocks[-1].split("\n"):
        m = re.match(r".*\.(\d+),(\d+),(\d+),", line)
        if m:
            rows[int(m[1])] = (int(m[2]), int(m[3]))
    return rows


def drive():
    """The busiest physical drive's counters: operations, time spent (ns), bytes read, bytes written."""
    best = None
    for line in sh("ioreg", "-c", "IOBlockStorageDriver", "-r", "-w0").split("\n"):
        if '"Statistics"' not in line:
            continue
        g = lambda k: int(re.search('"' + re.escape(k) + r'"=(\d+)', line)[1])
        one = (g("Operations (Read)") + g("Operations (Write)"), g("Total Time (Read)") + g("Total Time (Write)"), g("Bytes (Read)"), g("Bytes (Write)"))
        best = max(best or one, one, key=lambda x: x[2] + x[3])
    return best


def swaps():
    out = sh("vm_stat")
    m, page = re.search(r"Swapins:\s+(\d+)", out), re.search(r"page size of (\d+)", out)
    return int(m[1]) * int(page[1]) if m and page else None


def energy():
    batt, therm = sh("pmset", "-g", "batt"), sh("pmset", "-g", "therm")
    pct, speed, warn = re.search(r"(\d+)%", batt), re.search(r"CPU_Speed_Limit\s*=\s*(\d+)", therm), re.search(r"warning level[^\n]*=\s*(\d+)", therm, re.I)
    amps = re.search(r'"InstantAmperage" = (\d+)', sh("ioreg", "-rn", "AppleSmartBattery", "-w0"))
    flow = int(amps[1]) - (1 << 64 if int(amps[1]) >> 63 else 0) if amps else None  # mA; below 0 the battery is running down
    return {"onBattery": "Battery Power" in batt, "batteryMilliamps": flow, "batteryPercent": int(pct[1]) if pct else None, "hot": bool((speed and int(speed[1]) < 100) or (warn and int(warn[1]) > 0))}


def measure(seconds):
    procs, d0, s0 = table(), drive(), swaps()
    t0, use0 = time.time(), {p: rusage(p) for p in procs}
    with ThreadPoolExecutor(2) as pool:
        tt, nn = pool.submit(top, seconds), pool.submit(network, seconds)
        (rows, idle, load), net = tt.result(), nn.result()
    use1 = {p: rusage(p) for p in procs}
    took, d1, s1 = time.time() - t0, drive(), swaps()
    groups, seen, readable = {}, {}, 0
    for pid in set(procs) | set(rows):
        kind, name = label(pid, procs, seen)
        g = groups.setdefault((kind, name), {"kind": kind, "name": name, "processes": 0, "cores": 0.0, "memoryBytes": 0.0, "energy": 0.0, "diskBytesPerSec": 0.0, "networkBytesPerSec": 0.0, "diskUnknown": 0})
        g["processes"] += 1
        a, b, r = use0.get(pid), use1.get(pid), rows.get(pid)
        if a and b and b[0] >= a[0]:  # a reused pid would go backwards
            readable += 1
            g["cores"] += (b[0] - a[0]) / 1e9 / took
            g["diskBytesPerSec"] += max(0, b[1] + b[2] - a[1] - a[2]) / took
        else:
            g["diskUnknown"] += 1
            g["cores"] += r[0] / 100 if r else 0
        if r:
            g["memoryBytes"] += r[1]
            g["energy"] += r[2]
        if net and pid in net:
            g["networkBytesPerSec"] += sum(net[pid]) / seconds
    ops = d1[0] - d0[0] if d0 and d1 else 0
    mem = lambda k: int(sh("sysctl", "-n", k).strip() or 0)
    swap = re.search(r"used = ([\d.]+)M", sh("sysctl", "-n", "vm.swapusage"))
    for key in [k for k, g in groups.items() if k[0] == "system" and k[1] != OTHER and g["cores"] < 0.1 and g["memoryBytes"] < 1 << 29 and g["diskBytesPerSec"] + g["networkBytesPerSec"] < 1 << 20]:
        rest = groups.setdefault(("system", OTHER), {**{k: 0 for k in groups[key]}, "kind": "system", "name": OTHER})
        for k, v in groups.pop(key).items():
            if k not in ("kind", "name"):
                rest[k] += v
    for g in groups.values():
        for k, v in g.items():
            if isinstance(v, float):
                g[k] = round(v, 2)
    return {"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "seconds": round(took, 1), "cores": os.cpu_count(),
            "processes": len(procs), "readable": readable,
            "cpu": {"free": idle, "load": load},
            "memory": {"totalBytes": mem("hw.memsize"), "pressure": mem("kern.memorystatus_vm_pressure_level"), "swapUsedBytes": float(swap[1]) * 1048576 if swap else None,
                       "swapInBytesPerSec": round((s1 - s0) / took) if s0 is not None and s1 is not None else None},
            "disk": {"readBytesPerSec": round((d1[2] - d0[2]) / took), "writeBytesPerSec": round((d1[3] - d0[3]) / took), "msPerOperation": round((d1[1] - d0[1]) / 1e6 / ops, 2) if ops else 0} if d0 and d1 else None,
            "network": {"bytesPerSec": round(sum(a + b for a, b in net.values()) / seconds)} if net is not None else None,
            "energy": energy(),
            "groups": sorted(groups.values(), key=lambda g: -g["cores"])}


if __name__ == "__main__":
    n = int(sys.argv[sys.argv.index("--seconds") + 1]) if "--seconds" in sys.argv else 5
    print(json.dumps(measure(n), ensure_ascii=False))
