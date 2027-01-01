// The build-ops Actions that prepare the source layer of one product on gad (android/desktop/manifest/README.md), for the PC
// (AWAI-4866) and the arm64 VM (AWAI-4098), and the one that runs that VM on the Mac (android/desktop/vm-arm64/README.md).
// build-ops.mts passes its Python prelude and parameter helpers in, so this file has no runtime import of it.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import type { BuildActionSpec } from "./build-ops.mts";
import { PC_SOURCE_PY, SHARED_SOURCE_RE } from "./pc-source-compare.mts";

const manifest = (name: string) => readFileSync(new URL(`../../manifest/${name}`, import.meta.url), "utf8");

/** One qcow2 image with btrfs per task on the external build disk (exFAT: no permissions, links or sparse files). */
export const MOUNT_IMAGE_PY = String.raw`
def mount_image(image, size, disk, name):
    """Mount the task's btrfs image on the external build disk at disk; make it first if it is not there."""
    new_image = False
    if not os.path.exists(image):
        if shutil.disk_usage(os.path.dirname(image)).free < (size + 100) * 2**30:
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
        subprocess.run(["systemd-run", "--quiet", "--collect", "--unit=%s-nbd" % name, "--property=Type=forking", "--property=IOWriteBandwidthMax=%s 250M" % os.path.dirname(image), "qemu-nbd", "--persistent", "--format=qcow2",
                        "--cache=none", "--aio=threads", "--discard=unmap", "--connect=" + nbd, image], check=True, capture_output=True, text=True)
        for _ in range(50):
            if os.path.exists("/sys/block/%s/pid" % nbd[5:]) and int(open("/sys/block/%s/size" % nbd[5:]).read()):
                break
            time.sleep(0.2)
        else:
            raise ValueError(nbd + " did not come up")
        if new_image:
            subprocess.run(["mkfs.btrfs", "-q", "-L", name, nbd], check=True, capture_output=True, text=True)
        subprocess.run(["mount", "-t", "btrfs", "-o", "compress-force=zstd:1,noatime,nosuid,nodev", nbd, disk], check=True, capture_output=True, text=True)
`;

/**
 * prepare-source-layer (as root): one btrfs image of this task on the external build disk, and an overlay whose
 * lower layer is the shared pinned checkout. The shared checkout is only read. Every project must be at its pinned
 * revision; a project with local changes is reset, and an unmanaged directory hidden, in the overlay alone. The two
 * kernel projects that the 7735HS kernel is built from (kernel-manifest.xml) are fetched at their pins, and the projects
 * no Awai product can parse are emptied. The task's directory also gets the board inputs and a throwaway root key.
 * A second run mounts what is there again and repeats the checks.
 */
export const PREPARE_SOURCE_LAYER_BODY = PC_SOURCE_PY + MOUNT_IMAGE_PY + String.raw`
try:
    lower, root, size = a["lowerSource"], host_path(a["root"], "root"), int(a["sizeGiB"])
    if not allow_any and not re.fullmatch(re.escape(gad.pw_dir) + r"/awai-desktop-[0-9a-f]{8}/src", lower):
        raise ValueError("lowerSource is not a shared source tree")
    fetch = projects(a["pinnedManifest"])[1]
    extra, extraFetch = projects(a["extraManifest"])
    fetch.update(extraFetch)
    pins, otherHost, wrong, states = compare_pins(lower, a["pinnedManifest"])
    if wrong:
        raise ValueError("projects not at their pinned revision: " + json.dumps(wrong)[:1500])
    dirty = sorted(states)
    unmanaged = [rel for rel in outside_projects(lower, set(pins) | set(extra))
                 if "/" in rel and os.path.isdir(os.path.join(lower, rel)) and not os.path.islink(os.path.join(lower, rel))]
    disk, merged = os.path.join(root, "disk"), os.path.join(root, "source")
    image = a["imageDir"] + "/%s-%dg.qcow2" % (a["disk"], size)
    if allow_any:
        shutil.copytree(lower, merged, symlinks=True)
    else:
        if not os.path.ismount(a["imageDir"]):
            raise ValueError("the external build disk is not mounted")
        for d in (root, disk, merged):
            os.makedirs(d, exist_ok=True)
        mount_image(image, size, disk, a["disk"])
        upper, work = os.path.join(disk, "upper"), os.path.join(disk, "work")
        for d in (upper, work):
            os.makedirs(d, exist_ok=True)
        if not os.path.ismount(merged):
            subprocess.run(["mount", "-t", "overlay", "overlay", "-o", "lowerdir=%s,upperdir=%s,workdir=%s,redirect_dir=on" % (lower, upper, work), merged], check=True, capture_output=True, text=True)
        for d in (root, disk, upper, merged):
            os.chown(d, gad.pw_uid, gad.pw_gid)
    # Beside the layer, not in it: the layer holds source only. The first layers had the marker inside.
    marker = os.path.join(root, "source-layer.json" if allow_any else "disk/source-layer.json")
    first = not os.path.exists(marker) and not os.path.exists(os.path.join(merged, ".awai-vm-arm64.json"))
    if first:
        # A patched project belongs to an earlier task; this tree starts from the pins. Only the overlay is written.
        for p in dirty:
            repo = os.path.join(merged, p)
            if not os.path.realpath(git(repo, "rev-parse", "--absolute-git-dir")).startswith(os.path.realpath(merged) + "/"):
                raise ValueError(p + ": its Git directory is outside the overlay")
            git(repo, "reset", "-q", "--hard", "HEAD"); git(repo, "clean", "-qfdx")
        for rel in unmanaged:
            shutil.rmtree(os.path.join(merged, rel))
        # build-manifest.xml asks Git for the revision of every project, so the Git directory stays.
        for p in set(a["emptied"]) & set(pins):
            for e in os.scandir(os.path.join(merged, p)):
                if e.name != ".git":
                    shutil.rmtree(e.path) if e.is_dir(follow_symlinks=False) else os.unlink(e.path)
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
        left = [p for p in dirty if p not in a["emptied"] and changes(os.path.join(merged, p))]
        if left:
            raise ValueError("still changed after the reset: " + ", ".join(left))
        with open(marker, "w") as f:
            json.dump(info, f)
    if a.get("firmware"):
        # stage-build-candidate reads the few files it needs from this commit, and Git fetches only those.
        repo = os.path.join(root, "linux-firmware")
        if not os.path.isdir(repo):
            for command in (["git", "init", "-q", repo], ["git", "-C", repo, "remote", "add", "origin", a["firmware"]["url"]]):
                if (made := as_gad(command)).returncode:
                    raise ValueError(made.stderr[-300:])
            git(repo, "config", "remote.origin.promisor", "true"); git(repo, "config", "remote.origin.partialclonefilter", "blob:none")
        git(repo, "fetch", "-q", "--depth=1", "--filter=blob:none", "origin", a["firmware"]["revision"])
        info["firmware"] = {"path": repo, **a["firmware"]}
    key = os.path.join(root, "build-inputs/qa-avb.pem")
    for d in ("inputs", "build-inputs"):
        os.makedirs(os.path.join(root, d), exist_ok=True)
    with open(os.path.join(root, "inputs/board.mk"), "w") as f:
        f.write(a["boardInputs"])
    if not os.path.exists(key):
        with open(os.open(key, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as f:
            f.write(subprocess.run(["openssl", "genrsa", "4096"], check=True, capture_output=True).stdout)
    if gad:
        for d in ("inputs", "inputs/board.mk", "build-inputs", "build-inputs/qa-avb.pem"):
            os.chown(os.path.join(root, d), gad.pw_uid, gad.pw_gid)
    finish({"ok": True, "source": merged, "image": image, "firstRun": first, **info,
            "freeGiB": shutil.disk_usage(merged).free >> 30, "externalFreeGiB": shutil.disk_usage(a["imageDir"]).free >> 30})
except subprocess.CalledProcessError as exc:
    finish({"ok": False, "error": (str(exc) + " " + str(exc.stderr))[-2000:]})
except (OSError, ValueError, KeyError, ET.ParseError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/** unmount-source-layer (as root): the staged layer must not be mounted while source-build-overlay builds on it. */
export const UNMOUNT_SOURCE_LAYER_BODY = String.raw`
try:
    root, done = host_path(a["root"], "root"), []
    for d in ("source", *(["disk"] if a["disk"] else [])):
        path = os.path.join(root, d)
        if os.path.ismount(path):
            subprocess.run(["umount", path], check=True, capture_output=True, text=True)
            done.append(path)
    unit = a["disk"] and a["disk"] + "-nbd"
    if unit and subprocess.run(["systemctl", "is-active", "--quiet", unit]).returncode == 0:
        subprocess.run(["systemctl", "stop", unit], check=True, capture_output=True, text=True)
        done.append("nbd")
    finish({"ok": True, "unmounted": done})
except subprocess.CalledProcessError as exc:
    finish({"ok": False, "error": (str(exc) + " " + str(exc.stderr))[-2000:]})
except (OSError, ValueError, KeyError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/**
 * app-layer (as gad): a source layer that holds other APK files for apps the image already has, with the two lists that name
 * their digests (SHA256SUMS, which the build checks, and receipt.json), and nothing else.
 * source-build-overlay takes it above the finished build, so only what contains these apps is built again. It compares the
 * whole source with the source record before it starts: a file that the record does not name stops the build.
 */
export const APP_LAYER_BODY = String.raw`
try:
    layer, made = host_path(a["layer"], "layer"), {}
    rel = os.path.join(a["deviceTree"], "awai-standard-apps")
    base = os.path.join(host_path(a["base"], "base"), rel)
    sums = open(os.path.join(base, "SHA256SUMS"), encoding="utf-8").read()
    receipt = json.load(open(os.path.join(base, "receipt.json"), encoding="utf-8"))
    lists = {n: open(os.path.join(base, n), encoding="utf-8").read() for n in ("Android.bp", "product.mk") if any("id" in x for x in a["apks"])}
    if os.path.exists(layer):
        raise ValueError("layer already exists")
    for app in a["apks"]:
        source = host_path(app["source"], "source")
        home = app["module"] == "AwaiHome"
        if home and app["sha256"] not in a["quietHomes"]:
            raise ValueError("no passing app check network.awai.home/contacts-nobody for this AwaiHome.apk (AWAI-4999)")
        if app["module"] not in a["modules"] and not home or app["module"] in made:
            raise ValueError("no app of this image, or named twice: %s" % app["module"])
        if sha256_file(source) != app["sha256"]:
            raise ValueError("SHA-256 mismatch: " + source)
        if not re.fullmatch(r"[0-9a-f]{64}", app["signerSha256"]):
            raise ValueError("no signer certificate SHA-256: " + app["module"])
        name = app["module"] + ".apk"
        if "versionCode" in app and (type(app["versionCode"]) is not int or app["versionCode"] < 1):
            raise ValueError("no version code: " + app["module"])
        if "id" in app:
            # An app the staged source does not have yet, written as stage-standard-apps.py writes one.
            if a["apps"].get(app["id"]) != {"module": app["module"], "package": app.get("package")} or "versionCode" not in app:
                raise ValueError("id, package and module are not those of products.json, or no version code: " + app["module"])
            bp, mk = lists["Android.bp"], lists["product.mk"]
            packages = re.findall(r"(?m)^PRODUCT_PACKAGES \+= .*$", mk)
            if name in sums or '"%s"' % app["module"] in bp or len(packages) != 1 or not mk.endswith(packages[0] + "\n"):
                raise ValueError("the staged source has this app already, or its lists are not as staged: " + name)
            entry = '''android_app_import {\n    name: "%s",\n    apk: "%s",\n    preprocessed: true,\n    product_specific: true,\n    dex_preopt: { enabled: false },\n}\n\n''' % (app["module"], name)
            lists = {"Android.bp": bp + entry, "product.mk": mk[:-1] + " " + app["module"] + "\n"}
            sums += app["sha256"] + "  " + name + "\n"
            receipt["apps"].append({"id": app["id"], "package": app["package"], "versionCode": app["versionCode"], "sha256": app["sha256"], "signerSha256": app["signerSha256"], "path": os.path.join(rel, name)})
            made[app["module"]] = source
            continue
        sums, lines = re.subn(r"(?m)^[0-9a-f]{64}  %s$" % re.escape(name), app["sha256"] + "  " + name, sums)
        entries = [e for e in ([receipt["home"]] if home else receipt["apps"]) if os.path.basename(e["path"]) == name]
        if lines != 1 or len(entries) != 1:
            raise ValueError("the staged source does not name this app once: " + name)
        entries[0].update({k: app[k] for k in ("versionCode", "sha256", "signerSha256") if k in app})
        made[app["module"]] = source
    if not made:
        raise ValueError("no app named")
    stage = os.path.join(layer, rel)
    os.makedirs(stage)
    for module, source in made.items():
        shutil.copyfile(source, os.path.join(stage, module + ".apk"))
        os.chmod(os.path.join(stage, module + ".apk"), 0o644)
    for name, text in (("SHA256SUMS", sums), ("receipt.json", json.dumps(receipt, indent=2) + "\n"), *lists.items()):
        with open(os.path.join(stage, name), "w", encoding="utf-8") as f:
            f.write(text)
        os.chmod(os.path.join(stage, name), 0o644)
    finish({"ok": True, "layer": layer, "files": {os.path.join(rel, n): sha256_file(os.path.join(stage, n)) for n in sorted(os.listdir(stage))}})
except (OSError, ValueError, KeyError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/** AwaiHome.apk files that were seen on a device to contact nobody (AWAI-4999), from the results kept in docs/evidence. */
export function quietHomes(dir = new URL("../../../../docs/evidence/home-contacts-nobody/", import.meta.url)): string[] {
  type Checked = { id?: string; sha256?: string; complete?: boolean; webLog?: unknown[]; network?: { expected?: string; packetsLeft?: number | null } };
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).flatMap((f) => (JSON.parse(readFileSync(new URL(f, dir), "utf8")).apps as Checked[])
    .filter((a) => a.id === "network.awai.home/contacts-nobody" && a.complete === true && !!a.webLog?.length && a.network?.expected === "none" && a.network.packetsLeft === 0).map((a) => a.sha256!));
}

/** A disk or firmware image on this Mac. */
const MAC_FILE = /^\/[A-Za-z0-9 ._/-]+\.(img|fd)$/;

type Params = BuildActionSpec["params"];
const DISK = { re: /^awai-\d{4}-[a-z0-9-]{1,30}$/, doc: "name of this task's image and its nbd unit" };
const LINUX_FIRMWARE = "https://git.kernel.org/pub/scm/linux/kernel/git/firmware/linux-firmware.git";
/** Projects of the pinned manifest that keep only their Git directory: they need sources this tree does not have. */
export const EMPTIED_PROJECTS = ["vendor/motorola/lamu", "vendor/motorola/mt6768-common"];
export function vmArm64Actions(prelude: string, host: (doc: string) => Params[string]): Record<string, BuildActionSpec> {
  return {
    "prepare-source-layer": {
      effect: "state-changing", stage: "source",
      params: {
        lowerSource: { re: SHARED_SOURCE_RE, required: true, doc: "shared pinned checkout: only read, the overlay's lower layer" },
        root: host("this task's directory: disk/ (its image), source/ (the tree to stage), inputs/ and build-inputs/"),
        disk: { ...DISK, required: true },
        pcFirmware: { re: /^(true|false)$/, default: "false", doc: "also fetch the pinned Linux firmware commit (pc-firmware.py) that stage-build-candidate takes the PC's files from" },
        sizeGiB: { re: /^(1[5-9]\d|2\d\d|300)$/, default: "250", doc: "size of the task's image on the external build disk" },
      },
      impl: {
        kind: "hosted", step: prelude + PREPARE_SOURCE_LAYER_BODY, user: "root", timeoutMs: 3600_000,
        input: (p) => ({
          lowerSource: p.lowerSource, root: p.root, disk: p.disk, sizeGiB: Number(p.sizeGiB), imageDir: "/mnt/gad-extreme-ro", emptied: EMPTIED_PROJECTS,
          firmware: p.pcFirmware === "true" ? { url: LINUX_FIRMWARE, revision: readFileSync(new URL("../pc-firmware.py", import.meta.url), "utf8").match(/^REVISION = "([0-9a-f]{40})"$/m)![1] } : undefined,
          boardInputs: readFileSync(new URL("../../mainline-generic/ab/board-inputs.mk", import.meta.url), "utf8"),
          pinnedManifest: manifest("pinned-manifest.xml"), extraManifest: readFileSync(new URL("../../mainline-generic/ab/kernel-manifest.xml", import.meta.url), "utf8"),
        }),
      },
      replaces: ["mount of a build image and an overlay, git reset in it (typed in a shell on gad)"],
    },
    "unmount-source-layer": {
      effect: "state-changing", stage: "source",
      params: {
        root: host("this task's directory"),
        disk: { ...DISK, doc: "also unmount this image, when the work is finished; no file is deleted" },
      },
      impl: {
        kind: "hosted", step: prelude + UNMOUNT_SOURCE_LAYER_BODY, user: "root", timeoutMs: 300_000,
        input: (p) => ({ root: p.root, disk: p.disk ?? "" }),
      },
      replaces: ["umount of the overlay and the build image (typed in a shell on gad)"],
    },
    "app-layer": {
      effect: "state-changing", stage: "source",
      params: {
        target: { re: /^(7735hs|vm-arm64)$/, required: true },
        layer: host("new directory of this layer, for lowerLayers of source-build-overlay"),
        base: host("the staged source layer of the finished build, whose SHA256SUMS and receipt.json are taken over"),
        apks: { re: /^\[.{2,8000}\]$/, required: true, doc: 'JSON [{"module":"AwaiStandardDrive" or "AwaiHome","source":"APK on gad","sha256":"...","signerSha256":"...","versionCode":2}]; versionCode only for a new version. With "id" and "package" too, an app the staged source does not have yet: that build needs a new analysis' },
      },
      impl: {
        kind: "hosted", step: prelude + APP_LAYER_BODY, user: "gad", timeoutMs: 300_000,
        input: (p) => {
          const products = JSON.parse(readFileSync(new URL("../../products.json", import.meta.url), "utf8"));
          return { layer: p.layer, base: p.base, apks: JSON.parse(p.apks), quietHomes: quietHomes(), modules: products.apps.map((x: { module: string }) => x.module),
            apps: Object.fromEntries(products.apps.map((x: { id: string; module: string; package: string }) => [x.id, { module: x.module, package: x.package }])), deviceTree: products.targets.find((t: { id: string }) => t.id === p.target).deviceTree };
        },
      },
      replaces: ["cp of a signed APK into the source layer of a build (typed in a shell on gad)"],
    },
    "vm-arm64-run": {
      effect: "state-changing", stage: "vm",
      params: {
        command: { re: /^(start|do|status|stop|cut)$/, required: true, doc: "cut ends QEMU at once, as a power cut" },
        dir: { re: /^\/(Volumes\/[A-Za-z0-9 ._-]+|Users\/[a-z]+\/github)\/[A-Za-z0-9._/-]*awai-\d{4}[A-Za-z0-9._/-]*$/, required: true, doc: "the VM's directory on this Mac" },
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
    "pc-vm-run": {
      effect: "state-changing", stage: "vm",
      params: {
        command: { re: /^(disk|start|do|status|stop|cut)$/, required: true, doc: "disk writes the VM's disk; cut ends QEMU at once, as a power cut" },
        dir: { re: /^\/home\/gad\/github\/workspaces\/[a-z]+\/awai-\d{4}[A-Za-z0-9._/-]*\/vm[A-Za-z0-9._-]*$/, required: true, doc: "the VM's directory on gad; start this Action there" },
        base: { ...host("factory image: partitions and empty user data"), required: false }, targetFiles: { ...host("target-files archive for both slots"), required: false },
        targetFilesSha256: { re: /^[0-9a-f]{64}$/ }, loader: { ...host("unsigned loader that holds the AVB key of the archive"), required: false }, loaderSha256: { re: /^[0-9a-f]{64}$/ },
        hostTools: { ...host("host output of a build"), required: false }, memory: { re: /^[4-8]\d{3}$/, default: "6144" },
        network: { re: /^(none|recorded|linking)$/, default: "none", doc: "start: recorded = a false internet that writes down every name and address (net.jsonl); linking = the same, and the relay for account links is real" },
        allow: { re: /^auth\.awai\.network$/, doc: "start, with network recorded or linking: this run also reaches auth.awai.network on port 443, for a sign-in with a passkey" },
        clock: { re: /^20\d\d-[01]\d-[0-3]\dT[0-2]\d:[0-5]\d:[0-5]\d$/, doc: "start: the VM's time, UTC" },
        steps: { re: /^\[[^\n\r]{0,4000}\]$/, default: "[]", doc: "JSON steps of `do` (android/desktop/vm-arm64/vm.py)" },
      },
      impl: {
        kind: "local", script: "android/desktop/pc-ab-device/pc_vm.py",
        argv: (p) => [p.command, p.dir, p.steps, "--memory", p.memory, "--network", p.network, ...(p.allow ? ["--allow", p.allow] : []), ...(p.clock ? ["--clock", p.clock] : []),
          ...([["base", "base"], ["targetFiles", "target-files"], ["targetFilesSha256", "sha256"], ["loader", "loader"], ["loaderSha256", "loader-sha256"], ["hostTools", "tools"]] as const).flatMap(([k, o]) => (p[k] ? [`--${o}`, p[k]] : []))],
      },
      replaces: ["qemu-system-x86_64, dd and QMP commands typed in a shell on gad"],
    },
  };
}
