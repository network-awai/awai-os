/**
 * What a hosted step does so that its Cuttlefish device stays its own (AWAI-5076). gad cannot give a user service a private /tmp, so
 * the runs of all sessions share it: /tmp/cf_avd_<uid>/cvd-N has the sockets of device N. Python for build-ops.mts, after PRELUDE_PY.
 *
 * - cvd_take: one run has a number at a time. The lock is taken before anything is looked at, and kept until cvd_end.
 * - cvd_env: HOME, TMPDIR and the runtime folder (netsim's address) are the run's; nothing names another session's device.
 * - cvd_end: stop_cvd knows the device by the config in HOME. Without one (the start failed early) it stops nothing, so every process
 *   that is still in the unit of this step is ended after it. Then the run's folder and the socket folder of its number are removed.
 */
export const CVD_OWN_PY = String.raw`
import fcntl, signal
CVD = {}
def cvd_take(inst):
    if not 1 <= inst <= 99:
        raise ValueError("baseInstanceNum out of range")
    root = a.get("lockRoot", w) if allow_any else os.path.join(os.path.dirname(w), "cvd-locks")
    os.makedirs(root, exist_ok=True)
    lock = open(os.path.join(root, "cvd-%02d.lock" % inst), "a")  # the file stays: a new one would be another lock
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        raise ValueError("instance %d is in use (another run has its lock)" % inst)
    # A device that no run of this step started has no lock: its adb port, its vsock number and its taps tell.
    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1", 6519 + inst)) == 0:
            raise ValueError("instance %d is in use (adb port %d listens)" % (inst, 6519 + inst))
    for p in [] if allow_any else glob.glob("/proc/[0-9]*/cmdline"):
        try:
            if re.search(rb"\bcid=%d\b" % (inst + 2), open(p, "rb").read()):
                raise ValueError("instance %d is in use (vsock %d, process %s)" % (inst, inst + 2, p.split("/")[2]))
        except OSError:
            pass
    # crosvm opens the host's cvd-{m,e,w}tap-NN; gad provides them only for some instances, and a tap with carrier is in use.
    net = a.get("netRoot", "/sys/class/net")
    if net != "/sys/class/net" and not allow_any:
        raise ValueError("taps must be read from /sys/class/net")
    for kind in ("mtap", "etap", "wtap"):
        tap = os.path.join(net, "cvd-%s-%02d" % (kind, inst))
        if not os.path.isdir(tap):
            raise ValueError("instance %d has no host tap %s" % (inst, os.path.basename(tap)))
        try:
            carrier = open(os.path.join(tap, "carrier")).read().strip()
        except OSError:
            carrier = "0"
        if carrier == "1":
            raise ValueError("instance %d is in use (%s has carrier)" % (inst, os.path.basename(tap)))
    CVD.update(inst=inst, lock=lock)
def cvd_env(run, **more):
    # assemble_cvd unpacks the boot image under TMPDIR (default /tmp); netsim leaves its address in XDG_RUNTIME_DIR.
    for name in ("tmp", "xdg"):
        os.makedirs(os.path.join(run, name), mode=0o700, exist_ok=True)
    clean = {k: v for k, v in os.environ.items() if not k.startswith(("CUTTLEFISH", "ANDROID_"))}
    return dict(clean, HOME=run, TMPDIR=os.path.join(run, "tmp"), XDG_RUNTIME_DIR=os.path.join(run, "xdg"), **more)
def cvd_processes():
    """The other processes of this step's unit. Outside a unit nothing is claimed."""
    unit = open("/proc/self/cgroup").read().strip().split("::", 1)[-1] if os.path.exists("/proc/self/cgroup") else ""
    if not re.search(r"/awai-fleet-op-[0-9a-f]{12}\.service$", unit):
        return []
    return [p for p in map(int, open("/sys/fs/cgroup" + unit + "/cgroup.procs").read().split()) if p != os.getpid()]
def cvd_end(host, run):
    """Only after cvd_take. Says what was left; the lock goes when the device is gone."""
    done = {"stopRc": None}
    stop = os.path.join(host, "bin/stop_cvd")
    if os.path.isfile(stop) and (allow_any or os.path.exists(os.path.join(run, ".cuttlefish_config.json"))):
        try:
            done["stopRc"] = subprocess.run([stop], env=cvd_env(run), capture_output=True, timeout=300).returncode
        except subprocess.TimeoutExpired:
            done["stopRc"] = -1
    done["endedAfterStop"] = len(cvd_processes())
    for sig, tries in ((signal.SIGTERM, 40), (signal.SIGKILL, 40)):
        for p in cvd_processes():
            try:
                os.kill(p, sig)
            except ProcessLookupError:
                pass
        while cvd_processes() and tries:
            time.sleep(0.25); tries -= 1
    done["processesLeft"] = len(cvd_processes())
    shutil.rmtree(run, ignore_errors=True)
    if not allow_any and not done["processesLeft"]:
        shutil.rmtree("/tmp/cf_avd_%d/cvd-%d" % (os.getuid(), CVD["inst"]), ignore_errors=True)
    CVD.pop("lock").close()
    return done
`;
