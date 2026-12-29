// AWAI-4098: the build-ops Action that prepares the arm64 VM source on gad (android/desktop/vm-arm64/README.md).
// build-ops.mts passes its Python prelude and parameter helpers in, so this file has no runtime import of it.
import { readFileSync } from "node:fs";
import type { BuildActionSpec } from "./build-ops.mts";

const manifest = (name: string) => readFileSync(new URL(`../../manifest/${name}`, import.meta.url), "utf8");

/**
 * prepare-vm-arm64-source (as root): one btrfs image of this task on the external build disk, and an overlay whose
 * lower layer is the shared pinned checkout. The shared checkout is only read. Every project must be at its pinned
 * revision; a project with local changes is reset, and an unmanaged directory hidden, in the overlay alone. The two
 * kernel projects that the 7735HS kernel is built from (kernel-manifest.xml) are fetched at their pins. A second run mounts what is there again and repeats the checks.
 */
export const PREPARE_VM_ARM64_SOURCE_BODY = String.raw`
import pwd
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
gad = None if allow_any else pwd.getpwnam("gad")
def as_gad(argv, **kw):
    user = {} if allow_any else {"user": "gad", "group": "gad", "extra_groups": []}
    env = dict(PATH="/usr/local/bin:/usr/bin:/bin", HOME=gad.pw_dir if gad else w, GIT_OPTIONAL_LOCKS="0", GIT_TERMINAL_PROMPT="0")
    return subprocess.run(argv, capture_output=True, text=True, cwd="/", env=env, **user, **kw)
# gad has no git-lfs: files are read as they are, and changes() compares a downloaded one with its pointer.
NO_LFS = [x for k in ("process=", "clean=cat", "smudge=cat", "required=false") for x in ("-c", "filter.lfs." + k)]
def git(repo, *args):
    p = as_gad(["git", "-C", repo, *NO_LFS, *args])
    if p.returncode:
        raise ValueError("git %s in %s: %s" % (args[0], repo, p.stderr.strip()[-300:]))
    return p.stdout.strip()
def changes(repo):
    left = []
    for line in p.splitlines() if (p := git(repo, "status", "--porcelain", "--ignore-submodules")) else []:
        rel = line.strip().split(" ", 1)[1].strip('"')
        if line.strip().startswith("M "):
            head = as_gad(["git", "-C", repo, *NO_LFS, "show", "HEAD:" + rel], errors="replace").stdout
            oid = re.match(r"version https://git-lfs[^\n]*\noid sha256:([0-9a-f]{64})\n", head)
            if oid:
                with open(os.path.join(repo, rel), "rb") as f:
                    if hashlib.file_digest(f, "sha256").hexdigest() == oid[1]:
                        continue
        left.append(line)
    return left
def projects(text):
    root = ET.fromstring(text)
    fetch = {r.get("name"): r.get("fetch") for r in root.findall("remote")}
    return {p.get("path") or p.get("name"): (p.get("revision"), p.get("remote"), p.get("name")) for p in root.findall("project")}, fetch
try:
    lower, root, size = a["lowerSource"], host_path(a["root"], "root"), int(a["sizeGiB"])
    if not allow_any and not re.fullmatch(re.escape(gad.pw_dir) + r"/awai-desktop-[0-9a-f]{8}/src", lower):
        raise ValueError("lowerSource is not a shared source tree")
    pins, fetch = projects(a["pinnedManifest"])
    extra, extraFetch = projects(a["extraManifest"])
    fetch.update(extraFetch)
    # Repo leaves out the projects of another build host unless they are asked for.
    otherHost = sorted(p.get("path") for p in ET.fromstring(a["pinnedManifest"]).findall("project")
                       if "platform-darwin" in re.split(r"[,\s]+", p.get("groups") or "") and not os.path.isdir(os.path.join(lower, p.get("path") or "")))
    for p in otherHost:
        del pins[p]
    with ThreadPoolExecutor(16) as pool:
        heads = dict(zip(pins, pool.map(lambda p: git(os.path.join(lower, p), "rev-parse", "HEAD") if os.path.isdir(os.path.join(lower, p)) else "missing", pins)))
        wrong = {p: heads[p] for p in pins if heads[p] != pins[p][0]}
        if wrong:
            raise ValueError("projects not at their pinned revision: " + json.dumps(wrong)[:1500])
        states = dict(zip(pins, pool.map(lambda p: changes(os.path.join(lower, p)), pins)))
    dirty = sorted(p for p in pins if states[p])
    known = set(pins) | set(extra)
    parents = {"/".join(p.split("/")[:i]) for p in known for i in range(1, p.count("/") + 1)}
    unmanaged = []
    for parent in sorted(parents):
        if parent in known or not os.path.isdir(os.path.join(lower, parent)):
            continue
        for name in sorted(os.listdir(os.path.join(lower, parent))):
            rel = parent + "/" + name
            if os.path.isdir(os.path.join(lower, rel)) and not os.path.islink(os.path.join(lower, rel)) and rel not in known and rel not in parents:
                unmanaged.append(rel)
    disk, merged = os.path.join(root, "disk"), os.path.join(root, "source")
    image = a["imageDir"] + "/awai-4098-vm-arm64-%dg.qcow2" % size
    if allow_any:
        shutil.copytree(lower, merged, symlinks=True)
    else:
        if not os.path.ismount(a["imageDir"]):
            raise ValueError("the external build disk is not mounted")
        for d in (root, disk, merged):
            os.makedirs(d, exist_ok=True)
        new_image = False
        if not os.path.exists(image):
            if shutil.disk_usage(a["imageDir"]).free < (size + 100) * 2**30:
                raise ValueError("less than the image and 100 GiB free on the external build disk")
            subprocess.run(["qemu-img", "create", "-q", "-f", "qcow2", "-o", "cluster_size=1M,lazy_refcounts=on", image, "%dG" % size], check=True, capture_output=True, text=True)
            new_image = True
        if not os.path.ismount(disk):
            # exFAT has no sparse files: a raw image would first be filled with zeros. qcow2 grows with its content.
            free = [n for n in range(16) if os.path.exists("/sys/block/nbd%d" % n) and not os.path.exists("/sys/block/nbd%d/pid" % n)]
            if not free:
                raise ValueError("no free nbd device")
            nbd = "/dev/nbd%d" % free[-1]
            # Its own unit: this Action's unit ends, and its processes with it. Direct I/O and a write limit keep this
            # image from filling the page cache, which slows every other writer on the shared host.
            subprocess.run(["systemd-run", "--quiet", "--collect", "--unit=awai-4098-vm-arm64-nbd", "--property=Type=forking", "--property=IOWriteBandwidthMax=%s 250M" % a["imageDir"], "qemu-nbd", "--persistent", "--format=qcow2",
                            "--cache=none", "--aio=threads", "--discard=unmap", "--connect=" + nbd, image], check=True, capture_output=True, text=True)
            for _ in range(50):
                if os.path.exists("/sys/block/%s/pid" % nbd[5:]) and int(open("/sys/block/%s/size" % nbd[5:]).read()):
                    break
                time.sleep(0.2)
            else:
                raise ValueError(nbd + " did not come up")
            if new_image:
                subprocess.run(["mkfs.btrfs", "-q", "-L", "awai4098-arm64", nbd], check=True, capture_output=True, text=True)
            subprocess.run(["mount", "-t", "btrfs", "-o", "compress-force=zstd:1,noatime,nosuid,nodev", nbd, disk], check=True, capture_output=True, text=True)
        upper, work = os.path.join(disk, "upper"), os.path.join(disk, "work")
        for d in (upper, work):
            os.makedirs(d, exist_ok=True)
        if not os.path.ismount(merged):
            subprocess.run(["mount", "-t", "overlay", "overlay", "-o", "lowerdir=%s,upperdir=%s,workdir=%s,redirect_dir=on" % (lower, upper, work), merged], check=True, capture_output=True, text=True)
        for d in (root, disk, upper, merged):
            os.chown(d, gad.pw_uid, gad.pw_gid)
    marker = os.path.join(merged, ".awai-vm-arm64.json")
    first = not os.path.exists(marker)
    if first:
        # A patched project belongs to an earlier task; this tree starts from the pins. Only the overlay is written.
        for p in dirty:
            repo = os.path.join(merged, p)
            if not os.path.realpath(git(repo, "rev-parse", "--absolute-git-dir")).startswith(os.path.realpath(merged) + "/"):
                raise ValueError(p + ": its Git directory is outside the overlay")
            git(repo, "reset", "-q", "--hard", "HEAD"); git(repo, "clean", "-qfd")
        for rel in unmanaged:
            shutil.rmtree(os.path.join(merged, rel))
    for p, (revision, remote, name) in extra.items():
        repo = os.path.join(merged, p)
        if not os.path.isdir(os.path.join(repo, ".git")):
            made = as_gad(["git", "init", "-q", repo])
            if made.returncode:
                raise ValueError(made.stderr[-300:])
            git(repo, "fetch", "-q", "--depth=1", fetch[remote].rstrip("/") + "/" + name, revision)
            git(repo, "checkout", "-q", "--detach", "FETCH_HEAD")
        if git(repo, "rev-parse", "HEAD") != revision:
            raise ValueError(p + ": not at its pinned revision")
    info = {"projects": len(pins), "notOnThisHost": otherHost, "reset": dirty, "hidden": unmanaged, "added": sorted(extra)}
    if first:
        left = [p for p in dirty if changes(os.path.join(merged, p))]
        if left:
            raise ValueError("still changed after the reset: " + ", ".join(left))
        with open(marker, "w") as f:
            json.dump(info, f)
    finish({"ok": True, "source": merged, "image": image, "firstRun": first, **info,
            "freeGiB": shutil.disk_usage(merged).free >> 30, "externalFreeGiB": shutil.disk_usage(a["imageDir"]).free >> 30})
except subprocess.CalledProcessError as exc:
    finish({"ok": False, "error": (str(exc) + " " + str(exc.stderr))[-2000:]})
except (OSError, ValueError, KeyError, ET.ParseError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/** unmount-vm-arm64-source (as root): the staged layer must not be mounted while source-build-overlay builds on it. */
export const UNMOUNT_VM_ARM64_SOURCE_BODY = String.raw`
try:
    root, done = host_path(a["root"], "root"), []
    for d in ("source", *(["disk"] if a["disk"] else [])):
        path = os.path.join(root, d)
        if os.path.ismount(path):
            subprocess.run(["umount", path], check=True, capture_output=True, text=True)
            done.append(path)
    if a["disk"] and subprocess.run(["systemctl", "is-active", "--quiet", "awai-4098-vm-arm64-nbd"]).returncode == 0:
        subprocess.run(["systemctl", "stop", "awai-4098-vm-arm64-nbd"], check=True, capture_output=True, text=True)
        done.append("nbd")
    finish({"ok": True, "unmounted": done})
except subprocess.CalledProcessError as exc:
    finish({"ok": False, "error": (str(exc) + " " + str(exc.stderr))[-2000:]})
except (OSError, ValueError, KeyError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/** A disk or firmware image on this Mac. */
const MAC_FILE = /^\/[A-Za-z0-9 ._/-]+\.(img|fd)$/;

type Params = BuildActionSpec["params"];
export function vmArm64Actions(prelude: string, host: (doc: string) => Params[string]): Record<string, BuildActionSpec> {
  return {
    "prepare-vm-arm64-source": {
      effect: "state-changing", stage: "source",
      params: {
        lowerSource: { re: /^\/home\/gad\/awai-desktop-[0-9a-f]{8}\/src$/, required: true, doc: "shared pinned checkout: only read, the overlay's lower layer" },
        root: host("this task's directory: disk/ (its image) and source/ (the tree to stage and build)"),
        sizeGiB: { re: /^(1[5-9]\d|2[0-4]\d|250)$/, default: "250", doc: "size of the task's image on the external build disk" },
      },
      impl: {
        kind: "hosted", step: prelude + PREPARE_VM_ARM64_SOURCE_BODY, user: "root", timeoutMs: 3600_000,
        input: (p) => ({
          lowerSource: p.lowerSource, root: p.root, sizeGiB: Number(p.sizeGiB), imageDir: "/mnt/gad-extreme-ro",
          pinnedManifest: manifest("pinned-manifest.xml"), extraManifest: readFileSync(new URL("../../mainline-generic/ab/kernel-manifest.xml", import.meta.url), "utf8"),
        }),
      },
      replaces: ["mount of a build image and an overlay, git reset in it (typed in a shell on gad)"],
    },
    "unmount-vm-arm64-source": {
      effect: "state-changing", stage: "source",
      params: {
        root: host("this task's directory"),
        disk: { re: /^(yes|no)$/, default: "no", doc: "yes: also the image, when the work is finished; no file is deleted" },
      },
      impl: {
        kind: "hosted", step: prelude + UNMOUNT_VM_ARM64_SOURCE_BODY, user: "root", timeoutMs: 300_000,
        input: (p) => ({ root: p.root, disk: p.disk === "yes" }),
      },
      replaces: ["umount of the overlay and the build image (typed in a shell on gad)"],
    },
    "vm-arm64-run": {
      effect: "state-changing", stage: "vm",
      params: {
        command: { re: /^(start|do|status|stop|cut)$/, required: true, doc: "cut ends QEMU at once, as a power cut" },
        dir: { re: /^\/(Volumes\/[A-Za-z0-9 ._-]+|Users\/[a-z]+\/github)\/[A-Za-z0-9._/-]*awai-4098[A-Za-z0-9._/-]*$/, required: true, doc: "the VM's directory on this Mac" },
        system: { re: MAC_FILE, doc: "built disk image; only read" },
        firmware: { re: MAC_FILE, doc: "Secure Boot build of AAVMF" }, variables: { re: MAC_FILE, doc: "UEFI variables with the test certificate enrolled" },
        memory: { re: /^[2-8]\d{3}$/, default: "4096" },
        steps: { re: /^\[[^\n\r]{0,4000}\]$/, default: "[]", doc: "JSON steps of `do` (android/desktop/vm-arm64/vm.py)" },
      },
      impl: {
        kind: "local", script: "android/desktop/vm-arm64/vm.py",
        argv: (p) => [p.command, p.dir, p.steps, "--memory", p.memory, ...["system", "firmware", "variables"].flatMap((k) => (p[k] ? [`--${k}`, p[k]] : []))],
      },
      replaces: ["qemu-system-aarch64 and QMP commands typed in a terminal"],
    },
  };
}
