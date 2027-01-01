// recompile-parts (AWAI-4861): a few compiled files of a finished build made again with a patch, without a mount and without a new
// build. A source build on gad needs the overlay that only the owner can mount.
//
// The step takes the commands that the finished build recorded and runs them in a tree of links: source and output of that build are
// only read, and the changed projects are the only real copies. It runs them twice. Without the patch every output has to be the same
// file as in the finished build, byte for byte; only then does it apply the patch and run them again. Its record is what
// derived-source.mts accepts as the reason for these files, and stage-target-files puts them into an image.
//
// A part has patches for whole projects, or sources: files of this repository that the finished build had in its source layer
// (AWAI-5088). For a source the step first proves that the layer has the file it is told to replace.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { BUILD_GUARD_PY, buildLimits } from "./build-guard.mts";
import type { BuildActionSpec } from "./build-ops.mts";
import { SHARED_SOURCE_RE } from "./pc-source-compare.mts";

type Param = BuildActionSpec["params"][string];
export type RecompiledPart = {
  schema: "awai.recompiled-part.v1"; part: string; /** the archive of the finished build */ targetFilesSha256: string;
  projects: { project: string; commit: string; patch: string; patchSha256: string }[];
  /** Files of this repository that took the place of an older version: the SHA-256 of both, as they are in the repository. */
  sources?: { path: string; source: string; was: string; sha256: string }[];
  compiler: { path: string; sha256: string }; commands: { run: number; sha256: string };
  /** The run without the patch: how many outputs were compared with the finished build, and how many were not the same file. */
  unchanged: { outputs: number; different: number; /** work files of Kotlin that differ only in the name of the folder they were made in */ onlyTheFolder?: number };
  files: { entry: string; /** in the archive */ was: string; /** made again without the patch */ without: string; /** with the patch */ sha256: string }[];
};
/** One text file of a pinned project with a patch. Nothing is compiled: the file in the image is the file in the source. */
export type PatchedFile = Pick<RecompiledPart, "part" | "targetFilesSha256" | "projects" | "files"> & { schema: "awai.patched-file.v1" };
/** The keyboard table of both products (AWAI-5170). Both versions are pinned, so no other change of the file can come from here. */
export const KEY_TABLE = {
  part: "keyboard-esc", entry: "VENDOR/usr/keylayout/Generic.kl", project: "device/mainline/generic", path: "configs/input/Generic.kl",
  patch: "android/desktop/mainline-generic/ab/protected-v3/keyboard-esc.patch",
  was: "bd9314e88af5fe9e5e4a9633d3ef6f969b70f6c846a7e3a69553f3f98db361a7", is: "d58c6cf5d51915acfaf52685058d2ce5cad37da1f949902df9cee729e82f32c6",
} as const;
/** The only entries of an image that may come from here. */
const LAUNCHER_DIR = "SYSTEM/system_ext/priv-app/Launcher3QuickStep", AGENT_DIR = "SYSTEM/system_ext/priv-app/AwaiAgentAccess";
export const PART_ENTRY = String.raw`(?:${LAUNCHER_DIR}/(?:Launcher3QuickStep\.apk|oat/(?:x86_64|arm64)/Launcher3QuickStep\.(?:odex|vdex))|${AGENT_DIR}/(?:AwaiAgentAccess\.apk|oat/(?:x86_64|arm64)/AwaiAgentAccess\.(?:odex|vdex))|VENDOR/usr/keylayout/Generic\.kl|VENDOR/(?:apex/com\.android\.hardware\.graphics\.[a-z_.]+\.apex|lib64/(?:hw/)?[a-z_]*\.?(?:lib)?minigbm_[a-z_]+\.so))`;

const ALLOCATOR = "com.android.hardware.graphics.allocator.minigbm_upstream", COMPOSER = "com.android.hardware.graphics.composer.drm_hwcomposer_upstream";
const LIB = "android_vendor_arm64_armv8-a_shared";
/** One edit that the stage step of a target makes in a file of this repository. */
type Edit = readonly [string, string];
type Part = { product: string; files: Record<string, string>; /** project -> patch */ projects: Record<string, string>;
  /** path in the source tree -> file of this repository */ sources?: Record<string, { source: string; edit?: Edit }>;
  /** source and output folders with real copies, and the commands that count; for sources only */ copies?: string[]; modules?: string[]; commands?: string };
const LAUNCHER = "packages/apps/Launcher3", BAR = "android/desktop/mainline-generic/itonami-launcher/ItonamiTaskbar.java";
/** The launcher's APK and the code made from it for the device. Everything from the Java files on runs again: Dagger, Kotlin, javac, R8, signature, dex2oat. */
const launcher = (product: string, arch: string, edit?: Edit): Part & Required<Pick<Part, "sources" | "copies">> => {
  const app = `${LAUNCHER}/Launcher3QuickStep/android_common`, oat = `${app}/dexpreopt/Launcher3QuickStep/oat/${arch}/package`;
  return { product, projects: {}, sources: { [`${LAUNCHER}/quickstep/src/com/android/launcher3/taskbar/ItonamiTaskbar.java`]: { source: BAR, ...(edit ? { edit } : {}) } },
    copies: [LAUNCHER], modules: [`${LAUNCHER}/Launcher3QuickStep`, `${LAUNCHER}/Launcher3QuickStepLib`],
    commands: "/Launcher3QuickStep(?:Lib)?/android_common/(?:kapt|turbine-apt|kotlinc?|repackaged-jarjar|javac|dex|aligned|withres|dex-withres|package-res|Launcher3QuickStep|dexpreopt)",
    files: { [`${LAUNCHER_DIR}/Launcher3QuickStep.apk`]: `${app}/Launcher3QuickStep.apk`, [`${LAUNCHER_DIR}/oat/${arch}/Launcher3QuickStep.odex`]: `${oat}.odex`, [`${LAUNCHER_DIR}/oat/${arch}/Launcher3QuickStep.vdex`]: `${oat}.vdex` } };
};
const AGENT = "packages/apps/AwaiAgentAccess", AGENT_SOURCE = "android/desktop/pc-ab-device/agent-access";
/** Agent access: its APK and the code made from it for the device, from javac on. */
const agentAccess = (product: string, arch: string): Part & Required<Pick<Part, "sources" | "copies">> => {
  const app = `${AGENT}/AwaiAgentAccess/android_common`, oat = `${app}/dexpreopt/AwaiAgentAccess/oat/${arch}/package`;
  return { product, projects: {}, sources: Object.fromEntries(["EscStopPolicy", "LeaseOverlayService"].map((n) => `src/network/awai/agentaccess/${n}.java`).map((f) => [`${AGENT}/${f}`, { source: `${AGENT_SOURCE}/${f}` }])),
    copies: [AGENT], modules: [`${AGENT}/AwaiAgentAccess`], commands: "/AwaiAgentAccess/android_common/(?:javac|repackaged-jarjar|combined|dex|aligned|manifest_check|AwaiAgentAccess|dexpreopt)",
    files: { [`${AGENT_DIR}/AwaiAgentAccess.apk`]: `${app}/AwaiAgentAccess.apk`, [`${AGENT_DIR}/oat/${arch}/AwaiAgentAccess.odex`]: `${oat}.odex`, [`${AGENT_DIR}/oat/${arch}/AwaiAgentAccess.vdex`]: `${oat}.vdex` } };
};
export const PARTS = {
  // The bar and the notification speak of Esc only while a service hears it everywhere (AWAI-5170).
  "agent-access-7735hs": agentAccess("lineage_Generic_x86_64_awai_ab", "x86_64"),
  "agent-access-vm-arm64": agentAccess("lineage_Generic_arm64_awai_ab", "arm64"),
  // The bar of the launcher over Home after an unlock (AWAI-5088). stage-vm-arm64.py makes the same edit for arm64.
  "launcher-7735hs": launcher("lineage_Generic_x86_64_awai_ab", "x86_64"),
  "launcher-vm-arm64": launcher("lineage_Generic_arm64_awai_ab", "arm64", ['"Generic_x86_64".equals(Build.DEVICE)', '"Generic_arm64".equals(Build.DEVICE)']),
  // The colours of a screen without 3D. mapper.minigbm_upstream.so comes from the same source and stays the same file.
  "graphics-2d": {
    product: "lineage_Generic_arm64_awai_ab",
    projects: {
      "external/minigbm-upstream": "android/desktop/vm-arm64/patches/minigbm-upstream-2d-real-format.patch",
      "external/drm_hwcomposer-upstream": "android/desktop/vm-arm64/patches/drm-hwcomposer-upstream-2d-send-frames.patch",
    },
    files: {
      [`VENDOR/apex/${ALLOCATOR}.apex`]: `external/minigbm-upstream/apex/${ALLOCATOR}/android_common_${ALLOCATOR}/${ALLOCATOR}.apex`,
      [`VENDOR/apex/${COMPOSER}.apex`]: `external/drm_hwcomposer-upstream/${COMPOSER}/android_common_${COMPOSER}/${COMPOSER}.apex`,
      "VENDOR/lib64/libminigbm_gralloc_upstream.so": `external/minigbm-upstream/libminigbm_gralloc_upstream/${LIB}/libminigbm_gralloc_upstream.so`,
      "VENDOR/lib64/hw/mapper.minigbm_upstream.so": `external/minigbm-upstream/cros_gralloc/mapper_stablec/mapper.minigbm_upstream/${LIB}/mapper.minigbm_upstream.so`,
    },
  },
} as const satisfies Record<string, Part>;

export const RECOMPILE_PARTS_BODY = BUILD_GUARD_PY + String.raw`
from concurrent.futures import ThreadPoolExecutor
SOONG = "soong/.intermediates/"
def white_out(p):
    return stat.S_ISCHR(os.lstat(p).st_mode)
def link_source(layer, lower, tree, own, rel=""):
    """The patched source as links: the layer over the shared checkout. The changed projects are real copies."""
    up, low = os.path.join(layer, rel), os.path.join(lower, rel)
    os.makedirs(os.path.join(tree, rel), exist_ok=True)
    upper = set(os.listdir(up)) if os.path.isdir(up) else set()
    for name in sorted(upper | (set(os.listdir(low)) if os.path.isdir(low) else set())):
        r = os.path.join(rel, name); u, l, t = (os.path.join(x, r) for x in (layer, lower, tree))
        inside = any(r.startswith(p + "/") for p in own)
        if name in upper and white_out(u) or inside and name == ".git":
            continue
        real = lambda p: os.path.isdir(p) and not os.path.islink(p)
        if name in upper and real(u) or real(l) and name not in upper and (inside or any((p + "/").startswith(r + "/") for p in own)):
            link_source(layer, lower, tree, own, r)
        elif inside:
            shutil.copy2(u if name in upper else l, t, follow_symlinks=False)
        else:
            os.symlink(u if name in upper else l, t)
def link_output(built, out, own, rel=""):
    """The finished output as links, with real copies of the two projects' intermediates. Returns the folders that were mirrored."""
    os.makedirs(os.path.join(out, rel), exist_ok=True); seen = [rel]
    for name in sorted(os.listdir(os.path.join(built, rel))):
        r = os.path.join(rel, name)
        if r == "soong/.temp":          # the sandbox of a command writes here
            os.makedirs(os.path.join(out, r))
        elif r in own:
            shutil.copytree(os.path.join(built, r), os.path.join(out, r), symlinks=True)
        elif any(p.startswith(r + "/") for p in own):
            seen += link_output(built, out, own, r)
        else:
            os.symlink(os.path.join(built, r), os.path.join(out, r))
    return seen
def check_commit(repo, commit, copy):
    """The copied project has to be the pinned commit, file by file."""
    listed = subprocess.run(["git", "-C", repo, "ls-tree", "-r", "-z", commit], capture_output=True, check=True, env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"}).stdout
    want = {}
    for line in listed.split(b"\0")[:-1]:
        head, path = line.split(b"\t", 1); want[path.decode()] = head.split()[2].decode()
    have = {}
    for d, dirs, files in os.walk(copy):
        for n in files + [x for x in dirs if os.path.islink(os.path.join(d, x))]:
            p = os.path.join(d, n); data = os.readlink(p).encode() if os.path.islink(p) else open(p, "rb").read()
            have[os.path.relpath(p, copy)] = hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()
    wrong = sorted(p for p in set(want) | set(have) if want.get(p) != have.get(p))
    if wrong:
        raise ValueError("%s is not commit %s: %s" % (copy, commit, ", ".join(wrong[:5])))
def statements(files, words):
    """The ninja statements that name one of the projects."""
    found = []
    for path in files:
        cur = []
        with open(path, encoding="utf-8") as f:
            for line in f:
                if line[:1] not in " \n" and cur:
                    found.append("".join(cur)); cur = []
                if cur or line.startswith("build "):
                    cur.append(line)
        found.append("".join(cur))
        found = [s for s in found if any(x in s for x in words)]
    return found
def response(stmts, out):
    """The content of a linker's response file, which ninja writes and deletes again: $in and the libraries."""
    for s in stmts:
        head, *rest = s.replace("$\n", " ").split("\n")
        outs, rule = head[6:].split(": ", 1)
        if out in outs.split():
            words = rule.split()[1:]
            words = words[:next((n for n, x in enumerate(words) if x in ("|", "||")), len(words))]
            text = " ".join(words) + " " + next((l.split("=", 1)[1].strip() for l in rest if l.strip().startswith("libFlags =")), "")
            if "$" in text:
                raise ValueError("a response file with a variable: " + out)
            return text
    raise ValueError("no statement for " + out)
def run_commands(tree, commands, stmts, tmp):
    env = {"PATH": "/usr/bin:/bin", "HOME": tmp, "TMPDIR": tmp, "LANG": "C.UTF-8"}
    def one(c):
        for r in re.findall(r"@(\S+\.rsp)", c):
            if "/unstripped/" in r:
                if not any(("/" + SOONG + q + "/") in "/" + r for q in a["part"]["projects"]):
                    raise ValueError("a response file outside the projects: " + r)
                open(os.path.join(tree, r), "w").write(response(stmts, r[:-4]))
        p = subprocess.run(["/bin/bash", "-c", c], cwd=tree, env=env, capture_output=True, text=True)
        if p.returncode:
            raise ValueError("a command failed: " + c[:200] + "\n" + (p.stdout + p.stderr)[-1200:])
    compiles = [c for c in commands if " -c " in c and "clang" in c[:120]] if a["part"]["projects"] else []
    with ThreadPoolExecutor(a["jobs"]) as pool:
        list(pool.map(one, compiles))
    for c in commands:
        if c not in compiles:
            one(c)
def joined(data):
    """The content of a Java object stream that holds only bytes, without the headers of its blocks."""
    if data[:4] != b"\xac\xed\0\x05":
        return data
    out, n = b"", 4
    while n < len(data):
        if data[n] not in (0x77, 0x7a):
            return data
        head = 2 if data[n] == 0x77 else 5
        size = int.from_bytes(data[n + 1:n + head], "big"); out += data[n + head:n + head + size]; n += head + size
    return out
def without_folder(path, root):
    """The content without the folder of the build. Kotlin writes that folder, and a length of two bytes before it, into its work files."""
    cut = lambda data: re.sub(rb"(?s).." + re.escape(root.encode()) + rb"/", b"", joined(data))
    if zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as z:
            return [(i.filename, i.date_time, cut(z.read(i))) for i in z.infolist()]
    with open(path, "rb") as f:
        return cut(f.read())
def source_text(x, text):
    """The file of the repository as the stage step of this target writes it."""
    if "edit" not in x:
        return text
    if text.count(x["edit"][0]) != 1:
        raise ValueError("the edit does not fit: " + x["source"])
    return text.replace(*x["edit"])
try:
    part, lower, layer, built, archive, out = a["part"], a["source"], *(host_path(a[k], k) for k in ("layer", "built", "targetFiles", "out"))
    if os.path.lexists(out):
        raise ValueError("out already exists")
    if sha256_file(archive) != a["targetFilesSha256"]:
        raise ValueError("target-files digest mismatch")
    why = not_now()
    if why:
        raise ValueError(why)
    with zipfile.ZipFile(archive) as z:
        was = {e: hashlib.sha256(z.read(e)).hexdigest() for e in part["files"]}
    tree, tmp, name = out + "/tree", out + "/tmp", os.path.basename(built)
    os.makedirs(tmp)
    sources = part.get("sources", {})
    own = [SOONG + p for p in [*part["projects"], *part.get("modules", [])]]
    link_source(layer, lower, tree, [*part["projects"], *part.get("copies", [])])
    if os.path.lexists(os.path.join(tree, name)):
        raise ValueError("the source has a file named as the output")
    for p, x in part["projects"].items():
        check_commit(os.path.join(lower, p), x["commit"], os.path.join(tree, p))
    for p, x in sources.items():
        text = open(os.path.join(tree, p), encoding="utf-8").read()
        if "edit" in x:
            text = source_text({"source": p, "edit": x["edit"][::-1]}, text)
        x["was"] = hashlib.sha256(text.encode()).hexdigest()
    mirrored = link_output(built, os.path.join(tree, name), own)
    dates = lambda: {os.path.join(d, n): os.lstat(os.path.join(built, d, n)).st_mtime_ns for d in mirrored + ["soong/.temp"] for n in ([""] + os.listdir(os.path.join(built, d)) if os.path.isdir(os.path.join(built, d)) else [])}
    before = dates()
    # The commands the finished build recorded, for these files and only from these projects.
    open(out + "/part.ninja", "w").write("pool highmem_pool\n depth = 1\nsubninja %s/soong/build.%s.ninja\n" % (name, part["product"]))
    p = subprocess.run(["prebuilts/build-tools/linux-x86/bin/ninja", "-f", "../part.ninja", "-t", "commands", *("%s/%s%s" % (name, SOONG, f) for f in part["files"].values())], cwd=tree, capture_output=True, text=True)
    if p.returncode:
        raise ValueError("ninja: " + p.stderr[-600:])
    words = {w for q in part["projects"] for w in (os.path.basename(q), os.path.basename(q).replace("-", "_"))}
    mine = [c for c in p.stdout.split("\n") if any(x in c for x in words)]
    licence = lambda c: "build_license_metadata" in c[:200] or "htmlnotice" in c or "NOTICE.html" in c and "image.apex" not in c
    if sources:
        mine = [c for c in p.stdout.split("\n") if re.search(part["commands"], c)]
    commands = [c for c in mine if not licence(c)]
    compiler = next((t for c in commands for t in c.split() if re.search(r"/javac$" if sources else r"/clang(\+\+)?$", t)), None)
    if not commands or not compiler:
        raise ValueError("no recorded command for this part")
    stmts = [] if sources else statements(sorted(glob.glob(built + "/soong/build.*.ninja")), words)
    made = lambda f: os.path.join(tree, name, SOONG, f)
    mark = time.time() - 1; time.sleep(1.1)
    run_commands(tree, commands, stmts, tmp)
    equal, folder, different, root = 0, 0, [], None
    if sources:             # the folder in which the finished build ran, from its own list for the compiler
        lists = sorted(glob.glob(os.path.join(built, own[-1], "**", "kotlinc-build.xml"), recursive=True))
        found = re.search(r'path="(/[^"]*?)/%s/soong/' % re.escape(name), open(lists[0], encoding="utf-8").read()) if lists else None
        root = found and found[1]
    for o in own:
        for d, _, files in os.walk(os.path.join(tree, name, o)):
            for n in files:
                f = os.path.join(d, n)
                if os.path.islink(f) or os.lstat(f).st_mtime <= mark:
                    continue
                first = os.path.join(built, os.path.relpath(f, os.path.join(tree, name)))
                if n.endswith((".rsp", ".jar.tmp", ".srcjar.tmp") if sources else ".rsp") and not os.path.exists(first):
                    continue
                if os.path.isfile(first) and sha256_file(first) == sha256_file(f): equal += 1
                elif root and "/android_common/k" in f and os.path.isfile(first) and without_folder(first, root) == without_folder(f, os.path.realpath(tree)): folder += 1
                else: different.append(os.path.relpath(f, tree))
    without = {e: sha256_file(made(f)) for e, f in part["files"].items()}
    different += [e for e in was if without[e] != was[e]]
    if different or not equal:
        raise ValueError("without the patch %d of %d outputs are not the file of the finished build: %s" % (len(different), equal + len(different), ", ".join(different[:5])))
    for q, x in part["projects"].items():
        patch = os.path.join(out, os.path.basename(x["patch"]))
        open(patch, "w", encoding="utf-8").write(x["text"])
        if sha256_file(patch) != x["patchSha256"]:
            raise ValueError("patch digest mismatch: " + x["patch"])
        subprocess.run(["git", "-C", os.path.join(tree, q), "apply", "--whitespace=nowarn", patch], check=True, capture_output=True, text=True, env={**os.environ, "GIT_CEILING_DIRECTORIES": tree})
    for q, x in sources.items():
        if os.path.islink(os.path.join(tree, q)):
            raise ValueError("not a copy: " + q)
        open(os.path.join(tree, q), "w", encoding="utf-8").write(source_text(x, x["text"]))
    run_commands(tree, commands, stmts, tmp)
    files = []
    for e, f in part["files"].items():
        dst = os.path.join(out, "files", e); os.makedirs(os.path.dirname(dst), exist_ok=True); shutil.copyfile(made(f), dst)
        files.append({"entry": e, "was": was[e], "without": without[e], "sha256": sha256_file(dst)})
    if all(f["sha256"] == f["was"] for f in files):
        raise ValueError("the patch changes none of the files")
    if dates() != before:
        raise ValueError("a command wrote into the finished build")
    record = {"schema": "awai.recompiled-part.v1", "part": a["name"], "targetFilesSha256": a["targetFilesSha256"],
              "projects": [{"project": q, "commit": x["commit"], "patch": x["patch"], "patchSha256": x["patchSha256"]} for q, x in part["projects"].items()],
              **({"sources": [{"path": q, "source": x["source"], "was": x["was"], "sha256": hashlib.sha256(x["text"].encode()).hexdigest()} for q, x in sources.items()]} if sources else {}),
              "compiler": {"path": compiler, "sha256": sha256_file(os.path.realpath(os.path.join(tree, compiler)))},
              "commands": {"run": len(commands), "sha256": hashlib.sha256("\n".join(commands).encode()).hexdigest()},
              "unchanged": {"outputs": equal, "different": 0, **({"onlyTheFolder": folder} if sources else {})}, "files": files}
    json.dump(record, open(out + "/record.json", "w"), indent=1)
    shutil.rmtree(tree); shutil.rmtree(tmp)
    finish({"ok": True, "record": record, "files": out + "/files"})
except (OSError, ValueError, KeyError, zipfile.BadZipFile, subprocess.CalledProcessError) as exc:
    finish({"ok": False, "error": (str(exc) + " " + str(getattr(exc, "stderr", "") or ""))[-2500:]})
`;

const KEY_TABLE_BODY = String.raw`
try:
    k, archive, out = a["table"], host_path(a["targetFiles"], "targetFiles"), host_path(a["out"], "out")
    if os.path.lexists(out):
        raise ValueError("out already exists")
    if sha256_file(archive) != a["targetFilesSha256"]:
        raise ValueError("target-files digest mismatch")
    digest = lambda data: hashlib.sha256(data).hexdigest()
    with zipfile.ZipFile(archive) as z:
        was = digest(z.read(k["entry"]))
    env = {**os.environ, "GIT_OPTIONAL_LOCKS": "0"}
    text = subprocess.run(["git", "-C", os.path.join(a["source"], k["project"]), "show", "%s:%s" % (k["commit"], k["path"])], capture_output=True, check=True, env=env).stdout
    if was != k["was"] or digest(text) != was:
        raise ValueError("the image or the pinned source has another " + k["entry"])
    dst = os.path.join(out, "files", k["entry"]); tree = os.path.join(out, "tree"); file = os.path.join(tree, k["path"]); patch = os.path.join(out, os.path.basename(k["patch"]))
    os.makedirs(os.path.dirname(dst)); os.makedirs(os.path.dirname(file))
    open(file, "wb").write(text); open(patch, "w", encoding="utf-8").write(k["text"])
    subprocess.run(["git", "-C", tree, "apply", "--whitespace=nowarn", patch], check=True, capture_output=True, env={**env, "GIT_CEILING_DIRECTORIES": out})
    if sha256_file(file) != k["is"]:
        raise ValueError("the patch makes another file than the pinned one")
    os.rename(file, dst); shutil.rmtree(tree)
    record = {"schema": "awai.patched-file.v1", "part": k["part"], "targetFilesSha256": a["targetFilesSha256"],
              "projects": [{"project": k["project"], "commit": k["commit"], "patch": k["patch"], "patchSha256": sha256_file(patch)}],
              "files": [{"entry": k["entry"], "was": was, "without": digest(text), "sha256": k["is"]}]}
    json.dump(record, open(out + "/record.json", "w"), indent=1)
    finish({"ok": True, "record": record, "files": out + "/files"})
except (OSError, ValueError, KeyError, zipfile.BadZipFile, subprocess.CalledProcessError) as exc:
    finish({"ok": False, "error": (str(exc) + " " + str(getattr(exc, "stderr", "") or ""))[-2500:]})
`;

const repo = (f: string): string => readFileSync(new URL(`../../../../${f}`, import.meta.url), "utf8");
export const pinnedRevision = (manifest: string, project: string): string => {
  const line = manifest.split("\n").find((l) => l.includes("<project ") && l.includes(`"${project}"`));
  const revision = /revision="([0-9a-f]{40})"/.exec(line ?? "")?.[1];
  if (!revision) throw new Error(`${project} has no pinned revision`);
  return revision;
};
export function recompileActions(prelude: string, host: (doc: string) => Param): Record<string, BuildActionSpec> {
  return {
    "patch-key-table": {
      effect: "state-changing", stage: "build",
      params: {
        source: { re: SHARED_SOURCE_RE, required: true, doc: "shared pinned checkout: only read" },
        targetFiles: host("the finished build's target-files archive"), targetFilesSha256: { re: /^[0-9a-f]{64}$/, required: true, doc: "its SHA-256 in the build record" },
        out: host("new directory for files/ and record.json"),
      },
      impl: {
        kind: "hosted", step: prelude + KEY_TABLE_BODY, user: "gad", timeoutMs: 300_000,
        input: (p) => ({ source: p.source, targetFiles: p.targetFiles, targetFilesSha256: p.targetFilesSha256, out: p.out,
          table: { ...KEY_TABLE, commit: pinnedRevision(repo("android/desktop/manifest/pinned-manifest.xml"), KEY_TABLE.project), text: repo(KEY_TABLE.patch) } }),
      },
      replaces: ["an edited key layout file put into an image by hand (AWAI-5170)"],
    },
    "recompile-parts": {
      effect: "state-changing", stage: "build",
      params: {
        part: { re: /^(?:graphics-2d|(?:launcher|agent-access)-(?:7735hs|vm-arm64))$/, required: true, doc: "the files and their patches or sources (PARTS in recompile-parts.mts)" },
        source: { re: SHARED_SOURCE_RE, required: true, doc: "shared pinned checkout: only read" },
        layer: host("the finished build's source layer over it (disk/upper): only read"), built: host("the finished build's output directory: only read"),
        targetFiles: host("the finished build's target-files archive"), targetFilesSha256: { re: /^[0-9a-f]{64}$/, required: true, doc: "its SHA-256 in the build record" },
        out: host("new directory for files/ and record.json"), jobs: { re: /^[1-8]$/, default: "4" },
      },
      impl: {
        kind: "hosted", step: prelude + "import stat\n" + RECOMPILE_PARTS_BODY, user: "gad", timeoutMs: 1800_000,
        input: (p) => {
          const part: Part = PARTS[p.part as keyof typeof PARTS], pins = repo("android/desktop/manifest/pinned-manifest.xml");
          return { name: p.part, source: p.source, layer: p.layer, built: p.built, targetFiles: p.targetFiles, targetFilesSha256: p.targetFilesSha256, out: p.out, jobs: Number(p.jobs), ...buildLimits(true),
            part: { product: part.product, files: part.files, ...(part.sources ? { copies: part.copies, modules: part.modules, commands: part.commands, sources: Object.fromEntries(Object.entries(part.sources).map(([k, x]) => [k, { ...x, text: repo(x.source) }])) } : {}), projects: Object.fromEntries(Object.entries(part.projects).map(([project, patch]) => {
              const text = repo(patch);
              return [project, { commit: pinnedRevision(pins, project), patch, patchSha256: createHash("sha256").update(text).digest("hex"), text }];
            })) } };
        },
      },
      replaces: ["clang and apexer commands of a finished build, run again by hand in a shell on gad (AWAI-4861)"],
    },
  };
}
