// The comparison of a build's Android source with its pinned manifest, and the read-only Function compare-pc-source built
// on it (AWAI-4863): the pinned revisions plus the patches and files of a record in android/desktop/manifest/ must give
// every changed file, byte for byte. pc-source-record.json is the shared checkout on the build host; source-record-<target>.json
// is the source of one product, which a build sees through lowerLayers and binds on top of that checkout (AWAI-4866).
// build-ops.mts runs it before a build. prepare-source-layer (vm-arm64-actions.mts) uses it to reset changed projects.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FleetError, HOSTED_PROGRAM, hostedInput, type HostRunner } from "./fleet-ops.mts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
export const SHARED_SOURCE_RE = /^\/home\/gad\/awai-desktop-[0-9a-f]{8}\/src$/;

/** Appended to PRELUDE_PY. Git runs as gad and takes no lock, so the checkout and its index stay as they are. */
export const PC_SOURCE_PY = String.raw`
import pwd
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
gad = None if allow_any else pwd.getpwnam("gad")
def as_gad(argv, index=None, **kw):
    user = {} if allow_any or os.getuid() == gad.pw_uid else {"user": "gad", "group": "gad", "extra_groups": []}
    env = dict(PATH="/usr/local/bin:/usr/bin:/bin", HOME=gad.pw_dir if gad else w, GIT_OPTIONAL_LOCKS="0", GIT_TERMINAL_PROMPT="0", **({"GIT_INDEX_FILE": index} if index else {}))
    return subprocess.run(argv, capture_output=True, cwd="/", env=env, **{"text": True, **user, **kw})
# gad has no git-lfs: files are read as they are, and changes() compares a downloaded one with its pointer.
NO_LFS = [x for k in ("process=", "clean=cat", "smudge=cat", "required=false") for x in ("-c", "filter.lfs." + k)]
# A tree seen through a build's layers: its Git directory, and an index of its own that makes git status read every file.
OTHER_GIT = {}
def git_at(repo, *args, **kw):
    where, index = OTHER_GIT.get(repo, ([], None))
    return as_gad(["git", "-C", repo, *where, *NO_LFS, *args], index=index, **kw)
def git(repo, *args):
    p = git_at(repo, *args)
    if p.returncode:
        raise ValueError("git %s in %s: %s" % (args[0], repo, p.stderr.strip()[-300:]))
    return p.stdout.strip()
def changes(repo, *options):
    left = []
    for line in p.splitlines() if (p := git(repo, "status", "--porcelain", "--ignore-submodules", *options)) else []:
        rel = line.strip().split(" ", 1)[1].strip('"')
        if line.strip().startswith("M "):
            head = git_at(repo, "show", "HEAD:" + rel, errors="replace").stdout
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
def compare_pins(lower, text, *options):
    """Every project of the manifest: its pin, whether HEAD differs, and git's list of changes."""
    pins, _ = projects(text)
    # Repo leaves out the projects of another build host unless they are asked for.
    other = sorted(p.get("path") for p in ET.fromstring(text).findall("project")
                   if "platform-darwin" in re.split(r"[,\s]+", p.get("groups") or "") and not os.path.isdir(os.path.join(lower, p.get("path") or "")))
    for p in other:
        del pins[p]
    with ThreadPoolExecutor(16) as pool:
        heads = dict(zip(pins, pool.map(lambda p: git(os.path.join(lower, p), "rev-parse", "HEAD") if os.path.isdir(os.path.join(lower, p)) else "missing", pins)))
        wrong = {p: heads[p] for p in pins if heads[p] != pins[p][0]}
        here = [p for p in pins if p not in wrong]
        states = dict(zip(here, pool.map(lambda p: changes(os.path.join(lower, p), *options), here)))
    return pins, other, wrong, {p: s for p, s in states.items() if s}
def outside_projects(lower, known):
    """Names beside the projects, from the top of the checkout down."""
    parents = {"/".join(p.split("/")[:i]) for p in known for i in range(p.count("/") + 1)}
    return [rel for parent in sorted(parents - set(known)) if os.path.isdir(os.path.join(lower, parent))
            for name in sorted(os.listdir(os.path.join(lower, parent)))
            if (rel := (parent + "/" + name).lstrip("/")) not in known and rel not in parents]
`;

export const COMPARE_PC_SOURCE_BODY = PC_SOURCE_PY + String.raw`
def content(p):
    """What Git keeps of a path: kind, execute bit, bytes."""
    if os.path.islink(p):
        return ("link", False, os.readlink(p).encode())
    if not os.path.isfile(p):
        return None
    with open(p, "rb") as f:
        return ("file", bool(os.stat(p).st_mode & 0o100), f.read())
def touched(patch):
    # A patch without Git's headers names its files only in the ---/+++ pair before each first hunk.
    pairs = re.findall(r"^diff --git a/(\S+) b/(\S+)$", patch, re.M) or re.findall(r"^--- (?:a/)?(\S+).*\n\+\+\+ (?:b/)?(\S+).*\n@@ ", patch, re.M)
    return {name for pair in pairs for name in pair} - {"/dev/null"}
def own(p):
    """Git runs as gad, also when the step itself runs as root."""
    if gad and os.getuid() != gad.pw_uid:
        os.lchown(p, gad.pw_uid, gad.pw_gid)
def rebuild(repo, dest, names, patches):
    """The pinned files of these names with the recorded patches applied in order, in a scratch directory."""
    os.makedirs(dest); own(os.path.dirname(dest)); own(dest)
    as_gad(["git", "init", "-q", dest])
    for name in names:
        entry = git(repo, "ls-tree", "HEAD", "--", name)
        if not entry:
            continue
        blob = git_at(repo, "cat-file", "blob", entry.split()[2], text=False).stdout
        target = os.path.join(dest, name); folder = dest
        for part in name.split("/")[:-1]:
            folder = os.path.join(folder, part)
            if not os.path.isdir(folder):
                os.mkdir(folder); own(folder)
        if entry.startswith("120000"):
            os.symlink(blob.decode(), target); own(target)
            continue
        with open(target, "wb") as f:
            f.write(blob)
        os.chmod(target, 0o755 if entry.startswith("100755") else 0o644); own(target)
    for i, (name, text) in enumerate(patches):
        file = "%s.%d.patch" % (dest, i)
        with open(file, "w", encoding="utf-8", newline="") as f:
            f.write(text)
        p = as_gad(["git", "-C", dest, "apply", "--unidiff-zero", "--whitespace=nowarn", file])
        if p.returncode:
            raise ValueError("%s does not apply to the pinned files: %s" % (name, p.stderr.strip()[-300:]))
OUT_DIR = r"out[a-z0-9_]{0,30}"
def digest(now):
    return None if now is None else hashlib.sha256(now[2]).hexdigest()
def owner(rel, pins):
    """The project a path belongs to, by its longest prefix."""
    parts = rel.split("/")
    return next((p for i in range(len(parts), 0, -1) if (p := "/".join(parts[:i])) in pins), None)
def touched_by_layer(layer, pins):
    """The projects a build layer has something of, and what it holds beside the projects."""
    parents = {"/".join(p.split("/")[:i]) for p in pins for i in range(p.count("/") + 1)}
    here, beside, todo = set(), set(), [""]
    while todo:
        for e in os.scandir(os.path.join(layer, rel := todo.pop())):
            name = (rel + "/" + e.name).lstrip("/")
            if not rel and re.fullmatch(OUT_DIR, name) and e.is_dir(follow_symlinks=False):
                continue
            if name == ".repo" or name.startswith(".repo/"):
                # A project's Git directory; the rest of .repo is Repo's own state and its content-addressed objects.
                p = name[len(".repo/projects/"):-len(".git")]
                if name.startswith(".repo/projects/") and name.endswith(".git"):
                    here.update({p} & set(pins))
                elif e.is_dir(follow_symlinks=False) and (".repo/projects/".startswith(name + "/") or name.startswith(".repo/projects/")):
                    todo.append(name)
                continue
            if name in pins:
                here.add(name)
            if name in parents and e.is_dir(follow_symlinks=False):
                todo.append(name)
            elif name not in pins:
                p = owner(name, pins)
                (here if p else beside).add(p or name)
    return here, beside
def enter_view(lower):
    """The tree the build will see: the shared checkout, the layers, the binds. In this step's own mount namespace."""
    view, upper, work = (os.path.join(w, d) for d in ("view", "view-upper", "view-work"))
    if allow_any:
        shutil.copytree(lower, view, symlinks=True)
        for layer in reversed(a["layers"]):
            shutil.copytree(layer, view, symlinks=True, dirs_exist_ok=True)
        for h in a["hide"]:
            shutil.rmtree(os.path.join(view, h), ignore_errors=True)
        for b in a["binds"]:
            shutil.rmtree(os.path.join(view, b["target"]), ignore_errors=True)
            shutil.copytree(b["source"], os.path.join(view, b["target"]), symlinks=True)
        return view
    def mnt(*args):
        p = subprocess.run(["mount", *args], capture_output=True, text=True)
        if p.returncode:
            raise ValueError("mount: " + p.stderr.strip()[-300:])
    for d in (view, upper, work):
        os.makedirs(d)
    os.unshare(os.CLONE_NEWNS); mnt("--make-rprivate", "/")
    mnt("-t", "overlay", "overlay", "-o", "lowerdir=%s,upperdir=%s,workdir=%s,redirect_dir=on" % (":".join([*a["layers"], lower]), upper, work), view)
    empty = os.path.join(w, "empty"); os.makedirs(empty)
    for h in a["hide"]:
        if os.path.isdir(os.path.join(view, h)):
            mnt("--bind", empty, os.path.join(view, h))
    for b in a["binds"]:
        t = os.path.join(view, b["target"]); os.makedirs(t, exist_ok=True)
        mnt("--bind", b["source"], t); mnt("-o", "remount,bind,ro", t)
    return view
def check_layers(lower, pins):
    """The build's view of the tree, and what its layers, binds and hidden directories change in it."""
    for x in [*a["layers"], *(b["source"] for b in a["binds"])]:
        if not os.path.isdir(host_path(x, "layer")):
            raise ValueError("no directory: " + x)
    own(w)
    here, beside, reused = set(), set(), []
    for layer in a["layers"]:
        one, two = touched_by_layer(layer, pins)
        here |= one; beside |= two
        reused += [os.path.join(layer, n) for n in sorted(os.listdir(layer)) if re.fullmatch(OUT_DIR, n)]
    for rel in [*(b["target"] for b in a["binds"]), *a["hide"]]:
        inside = {p for p in pins if p.startswith(rel + "/")}
        p = owner(rel, pins)
        here |= inside | ({p} if p else set())
        if not p and not inside:
            beside.add(rel)
    view = enter_view(lower)
    for i, p in enumerate(sorted(here)):
        repo = os.path.join(view, p)
        if not os.path.isdir(repo):
            continue
        own_git = os.path.lexists(os.path.join(repo, ".git"))
        index = os.path.join(w, "index", str(i)); os.makedirs(os.path.dirname(index), exist_ok=True); own(os.path.dirname(index))
        OTHER_GIT[repo] = (["--git-dir=" + os.path.join(repo if own_git else os.path.join(lower, p), ".git"), "--work-tree=" + repo], index)
        git(repo, "read-tree", "HEAD")
    return view, here, beside, reused
keyed = {}
try:
    lower, record = a["source"], a["record"]
    if not allow_any and not re.fullmatch(re.escape(gad.pw_dir) + r"/awai-desktop-[0-9a-f]{8}/src", lower):
        raise ValueError("source is not a shared source tree")
    texts = {}
    for spec in record["projects"].values():
        for x in spec["patches"]:
            texts[x["patch"]] = a["patches"][x["patch"]]
            if hashlib.sha256(texts[x["patch"]].encode()).hexdigest() != x["sha256"]:
                raise ValueError(x["patch"] + ": not the recorded SHA-256")
    layered, whole = "layers" in a, a.get("whole", True)
    added = projects(a["extraManifest"])[0] if a.get("extraManifest") else {}
    status = ("--untracked-files=all", "--ignored")
    if whole:
        pins, other, wrong, states = compare_pins(lower, a["pinnedManifest"], *status)
    else:
        pins, other, wrong, states = projects(a["pinnedManifest"])[0], [], {}, {}
    pins = {**pins, **added}
    unknown = sorted(set(record["projects"]) - set(pins))
    if unknown:
        raise ValueError("recorded projects that the manifest does not have: " + ", ".join(unknown))
    here, beside, reused, tree = set(), set(), [], lower
    if layered:
        tree, here, beside, reused = check_layers(lower, pins)
    at = lambda p: os.path.join(tree if p in here else lower, p)
    # A project the layers change is read through them, every file of it.
    for p in sorted(here | (set(added) if whole else set())):
        states.pop(p, None); wrong.pop(p, None)
        head = git(at(p), "rev-parse", "HEAD") if os.path.isdir(at(p)) else "missing"
        if head != pins[p][0]:
            wrong[p] = head
        elif s := changes(at(p), *status):
            states[p] = s
    names = [p for p in pins if whole or p in here]
    differences = [{"project": p, "path": "", "why": "at %s, pinned %s" % (h, pins[p][0])} for p, h in wrong.items()]
    # git status trusts these index flags and would not show a change below them.
    def flagged(p):
        return [l[2:] for l in git(at(p), "ls-files", "-v").splitlines() if l[0].islower() or l[0] == "S"]
    with ThreadPoolExecutor(16) as pool:
        at_pin = [p for p in names if p not in wrong and p not in here]
        for p, hidden in zip(at_pin, pool.map(flagged, at_pin)):
            differences += [{"project": p, "path": n, "why": "hidden from git status by an index flag"} for n in hidden]
    scratch, compared, caches = os.path.join(w, "rebuilt"), {}, 0
    emptied = set(record.get("emptied", []))
    for p in sorted(emptied & set(names) - set(wrong)):
        for name in sorted(set(os.listdir(at(p))) - {".git"}):
            differences.append({"project": p, "path": name, "why": "this project is recorded as empty"})
    for p in sorted((set(record["projects"]) & set(names) | set(states)) - emptied - set(wrong)):
        spec, repo = record["projects"].get(p, {"patches": []}), at(p)
        changed = set()
        for line in states.get(p, []):
            name = line.strip().split(" ", 1)[1].strip('"')
            if line.startswith("!!") and re.search(r"(^|/)__pycache__/([^/]+\.pyc)?$", name):
                caches += 1
            elif line.startswith("!!") and name.endswith("/"):
                differences.append({"project": p, "path": name, "why": "ignored directory, not recorded"})
            else:
                changed.add(name)
        patches = [(x["patch"], texts[x["patch"]]) for x in spec["patches"]]
        by_patch = set().union(*(touched(t) for _, t in patches)) if patches else set()
        dest = os.path.join(scratch, p.replace("/", "__"))
        rebuild(repo, dest, sorted(by_patch), patches)
        files = {x["path"]: x["sha256"] for x in spec.get("files", [])}
        for name in sorted(changed | by_patch | set(files)):
            now = content(os.path.join(repo, name))
            if name in files:
                same = now is not None and digest(now) == files[name]
            else:
                same = name in by_patch and now == content(os.path.join(dest, name))
            if not same:
                why = "changed, not recorded" if name not in by_patch and name not in files else "missing" if now is None else "recorded change is not in the tree" if name not in changed else "differs from the recorded change"
                differences.append({"project": p, "path": name, "why": why, "sha256": digest(now)})
        compared[p] = {"files": len(changed | by_patch | set(files)), "patches": len(patches)}
    extra = []
    links = {os.path.normpath(x.get("dest")): (x.tag, os.path.join(q.get("path") or q.get("name"), x.get("src")))
             for q in ET.fromstring(a["pinnedManifest"]).findall("project") for x in q if x.tag in ("linkfile", "copyfile")}
    def down(rel):
        """A path, or what is in it where a recorded directory lies further down."""
        if any(d.startswith(rel + "/") for d in record["directories"]) and os.path.isdir(os.path.join(tree, rel)):
            return [x for name in sorted(os.listdir(os.path.join(tree, rel))) for x in down(rel + "/" + name)]
        return [rel]
    outside = outside_projects(tree, set(pins) | set(other)) if whole else sorted(beside)
    for rel in [x for found in outside for x in down(found)]:
        full = os.path.join(tree, rel)
        # A bound directory can lie below a recorded one.
        top = next((d for d in record["directories"] if rel == d or rel.startswith(d + "/")), None)
        spec = record["directories"].get(top)
        if rel == ".repo" or re.fullmatch(OUT_DIR, rel) or not os.path.lexists(full):
            continue
        if rel in links:
            kind, src = links[rel]; src = os.path.join(tree, src)
            if (os.path.realpath(full) == os.path.realpath(src)) if kind == "linkfile" else (content(full) == content(src)):
                continue
        if rel in a.get("keys", {}):
            # Throwaway evaluation keys: which one is part of the result, the key itself is not.
            for name in sorted(os.listdir(full)):
                file = os.path.join(full, name)
                if name not in a["keys"][rel] or os.path.islink(file) or not os.path.isfile(file):
                    differences.append({"project": "", "path": rel + "/" + name, "why": "not an evaluation key file", "sha256": digest(content(file))})
                    continue
                public = subprocess.run(["openssl", "pkey", "-in", file, "-pubout", "-outform", "DER"], capture_output=True, stdin=subprocess.DEVNULL) if name.endswith(".pem") else None
                if public is not None and public.returncode:
                    differences.append({"project": "", "path": rel + "/" + name, "why": "not a private key"})
                keyed[rel + "/" + name] = hashlib.sha256(public.stdout).hexdigest() if public else sha256_file(file)
            continue
        if spec is None:
            differences.append({"project": "", "path": rel, "why": "in no project, not recorded", **({"sha256": digest(content(full))} if os.path.isfile(full) else {})})
            continue
        base = os.path.join(tree, top)
        want = {x["path"]: x["sha256"] for x in spec["files"] if (top + "/" + x["path"]).startswith(rel + "/") or rel == top}
        have = {os.path.relpath(os.path.join(d, f), base): content(os.path.join(d, f)) for d, _, fs in os.walk(full) for f in fs}
        have.update({os.path.relpath(os.path.join(d, s), base): content(os.path.join(d, s)) for d, ds, _ in os.walk(full) for s in ds if os.path.islink(os.path.join(d, s))})
        for name in sorted(set(want) | set(have)):
            if have.get(name) is None or have[name][0] != "file" or digest(have[name]) != want.get(name):
                differences.append({"project": "", "path": top + "/" + name, "why": "missing" if name not in have else "differs from the record" if name in want else "in no project, not recorded", "sha256": digest(have.get(name))})
        extra.append(top)
    for rel in sorted(set(record["directories"]) - set(extra)) if whole else []:
        differences.append({"project": "", "path": rel, "why": "recorded directory is missing"})
    shutil.rmtree(scratch, ignore_errors=True)
    out = {"ok": not differences, "source": lower, "projects": len(names), "notOnThisHost": other, "compared": compared, "recordedDirectories": extra,
           "pythonCaches": caches, "differenceCount": len(differences), "differences": differences[:2000]}
    if layered:
        out.update(layers=a["layers"], binds=a["binds"], hide=a["hide"], changedByLayers=sorted(here), whole=whole, evaluationKeys=keyed, reusedOutput=reused)
    if differences:
        out["error"] = "%d differences from the recorded source: " % len(differences) + "; ".join("%s: %s" % ("/".join(x for x in (d["project"], d["path"]) if x), d["why"]) for d in differences[:5])
    finish(out)
except (OSError, ValueError, KeyError, ET.ParseError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

type RecordedFile = { path: string; sha256?: string; origin?: string; source?: string; stagedBy?: string };
export type PcSourceRecord = {
  schema: "awai.pc-source-record.v1"; pinnedManifestSha256: string;
  /** The kernel projects of mainline-generic/ab/kernel-manifest.xml belong to this source too. */
  kernelManifestSha256?: string;
  /** Projects of the manifest that keep only their Git directory: the product does not build them, and they do not parse. */
  emptied?: string[];
  /** Patches of android/desktop that this product does not take, each with the reason. */
  notUsed?: Record<string, string>;
  projects: Record<string, { patches: { patch: string; sha256: string; origin: string }[]; files?: RecordedFile[] }>;
  directories: Record<string, { origin: string; files: RecordedFile[] }>;
};

const read = (rel: string) => readFileSync(path.join(REPO_ROOT, rel), "utf8");
const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const SHARED_RECORD = "pc-source-record.json";
/** The products with a record of their own, by target (android/desktop/products.json). The others build from the shared checkout as it is. */
const PRODUCT_TARGETS: Record<string, string> = Object.fromEntries(
  (JSON.parse(read("android/desktop/products.json")) as { targets: { id: string; product: string }[] }).targets.map((t) => [t.product, t.id]));
/** Development Cuttlefish for the launcher QA: it tries changes that are not merged yet, and is never a release product. */
const DEVELOPMENT_PRODUCT = "lineage_cf_phone_x86_64";
/** Input directories of a build that hold throwaway evaluation keys, and the only files they may have. */
export const EVALUATION_KEYS = { ".awai-qa-inputs": ["qa-avb.pem", "qa-avb.avbpubkey"] };

export const pcSourceRecord = (name = SHARED_RECORD): PcSourceRecord => JSON.parse(read(`android/desktop/manifest/${name}`));

/** The step's input from this checkout. The manifests and every patch must have their recorded SHA-256. */
export function pcSourceInput(source: string, name = SHARED_RECORD) {
  const record = pcSourceRecord(name), pinnedManifest = read("android/desktop/manifest/pinned-manifest.xml");
  const pinned = (file: string, text: string, sha256: string) => {
    if (sha(text) !== sha256) throw new FleetError("FUNCTION_FAILED", `${file} is not the file ${name} names`);
    return text;
  };
  pinned("pinned-manifest.xml", pinnedManifest, record.pinnedManifestSha256);
  const extraManifest = record.kernelManifestSha256 && pinned("kernel-manifest.xml", read("android/desktop/mainline-generic/ab/kernel-manifest.xml"), record.kernelManifestSha256);
  const patches = Object.fromEntries(Object.values(record.projects).flatMap((p) => p.patches).map((p) => [p.patch, pinned(p.patch, read(p.patch), p.sha256)]));
  // A file copied from this repository is whatever this checkout has.
  for (const spec of [...Object.values(record.projects), ...Object.values(record.directories)]) {
    for (const f of spec.files ?? []) if (f.source) f.sha256 = sha(readFileSync(path.join(REPO_ROOT, f.source)));
  }
  return { source, record, pinnedManifest, patches, ...(extraManifest ? { extraManifest } : {}) };
}

/** A build's source beyond the shared checkout, as source-build-overlay takes it. */
type Layers = { layers: string[]; binds: { target: string; source: string }[]; hide: string[]; whole: boolean };

function run(runner: HostRunner, prelude: string, user: "gad" | "root", input: object, now: string): Record<string, unknown> {
  const id = sha(JSON.stringify([input, now, "compare-pc-source"])).slice(0, 8);
  return runner(HOSTED_PROGRAM, hostedInput(`op-${now.slice(0, 10)}-${id}`, prelude + COMPARE_PC_SOURCE_BODY, user, input as Record<string, unknown>), 3600_000);
}

/** The Function compare-pc-source on the shared checkout: runs as gad on the build host and changes nothing in it. */
export function comparePcSource(runner: HostRunner, prelude: string, source: string, now: string): Record<string, unknown> {
  if (!SHARED_SOURCE_RE.test(source)) throw new FleetError("INVALID_ARGUMENT", "param source");
  return run(runner, prelude, "gad", pcSourceInput(source), now);
}

/**
 * The source of one product as a build sees it, against that product's record. It mounts the layers and binds in its own
 * mount namespace, so it runs as root; the mounts end with it and no layer is written.
 */
export function compareSourceLayers(runner: HostRunner, prelude: string, source: string, product: string, layers: Layers, now: string): Record<string, unknown> {
  if (!SHARED_SOURCE_RE.test(source)) throw new FleetError("INVALID_ARGUMENT", "param source");
  const target = PRODUCT_TARGETS[product], name = target ? `source-record-${target}.json` : SHARED_RECORD;
  if (!existsSync(path.join(REPO_ROOT, "android/desktop/manifest", name))) {
    throw new FleetError("UNRECORDED_SOURCE", `${product}: there is no ${name}; android/desktop/manifest/README.md says how a target gets one`);
  }
  return { record: name, ...run(runner, prelude, "root", { ...pcSourceInput(source, name), ...layers, keys: EVALUATION_KEYS }, now) };
}

const list = (v?: string) => (v ? v.split(",") : []);
const HOST_PATH = "/[A-Za-z0-9._/-]+", REL = "[A-Za-z0-9._/-]+";
const layersOf = (p: Record<string, string>, whole: boolean): Layers => ({
  layers: list(p.lowerLayers), hide: list(p.hide), whole,
  binds: list(p.binds).map((b) => ({ target: b.slice(0, b.indexOf("=")), source: b.slice(b.indexOf("=") + 1) })),
});

/** Parameters of the Function: without a product it reads the shared checkout alone. */
export const COMPARE_PC_SOURCE_PARAMS = (source: string) => ({
  source: { re: SHARED_SOURCE_RE, default: source },
  product: { re: /^lineage_[A-Za-z0-9_]{1,60}$/, doc: "compare a build's source for this product: the checkout with lowerLayers, binds and hide" },
  lowerLayers: { re: new RegExp(`^${HOST_PATH}(,${HOST_PATH})*$`), doc: "as in source-build-overlay" },
  binds: { re: new RegExp(`^${REL}=${HOST_PATH}(,${REL}=${HOST_PATH})*$`), doc: "as in source-build-overlay" }, hide: { re: new RegExp(`^${REL}(,${REL})*$`), doc: "as in source-build-overlay" },
  whole: { re: /^(true|false)$/, default: "true", doc: "false: only the projects that the layers and binds change, as before a component build" },
  propose: { re: /^(true|false)$/, default: "false", doc: "also return the record with every differing file added, to review and commit" },
});

export function compareFunction(runner: HostRunner, prelude: string, p: Record<string, string>, now: string): Record<string, unknown> {
  if (!p.product) return comparePcSource(runner, prelude, p.source, now);
  const r = compareSourceLayers(runner, prelude, p.source, p.product, layersOf(p, p.whole === "true"), now);
  return p.propose === "true" ? { ...r, proposed: proposeRecord(pcSourceRecord(String(r.record)), r) } : r;
}

/**
 * The record with the files of a comparison that differ: one from this repository by its path here, any other by its
 * SHA-256 and the step that wrote it. A person or agent reads the result before it is committed: it says what is there, not why.
 */
export function proposeRecord(record: PcSourceRecord, result: Record<string, unknown>): PcSourceRecord {
  const tracked = new Map(execFileSync("git", ["-C", REPO_ROOT, "ls-files", "-z", "--", "android"], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\0")
    .filter((f) => f && !f.includes("/docs/") && existsSync(path.join(REPO_ROOT, f))).map((f) => [sha(readFileSync(path.join(REPO_ROOT, f))), f]));
  for (const d of (result.differences ?? []) as { project: string; path: string; sha256?: string }[]) {
    if (!d.sha256) continue;
    const top = d.project ? "" : Object.keys(record.directories).find((x) => d.path.startsWith(`${x}/`));
    if (top === undefined) continue;
    const spec = d.project ? (record.projects[d.project] ??= { patches: [] }) : record.directories[top], rel = d.project ? d.path : d.path.slice(top.length + 1);
    const source = tracked.get(d.sha256);
    spec.files = [...(spec.files ?? []).filter((f) => f.path !== rel), source ? { path: rel, source } : { path: rel, sha256: d.sha256, stagedBy: "" }]
      .sort((x, y) => (x.path < y.path ? -1 : 1));
  }
  return record;
}

/** The awai-os commit this checkout is at: the record, the patches and the Actions a build was checked with. */
function awaiOsCommit() {
  const git = (...args: string[]) => execFileSync("git", ["-C", REPO_ROOT, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const known = (f: () => unknown) => { try { return f(); } catch { return false; } };
  return { commit: known(() => git("rev-parse", "HEAD")), clean: known(() => git("status", "--porcelain", "--", "android") === ""),
    onMain: known(() => { git("merge-base", "--is-ancestor", "HEAD", "origin/main"); return true; }) };
}

/**
 * Before a build: any difference from the record stops it. A whole build of a recorded product is compared as the build
 * will see it, project by project. A component build is compared where its layers and binds change something, and the
 * shared checkout below them as it is. What was compared goes with the build's result.
 */
export function requireRecordedSource(runner: HostRunner, prelude: string, params: Record<string, string>, now: string): Record<string, unknown> {
  const stop = (r: Record<string, unknown>) => {
    if (r.ok !== true) throw new FleetError("UNRECORDED_SOURCE", `${params.lowerSource}: ${String(r.error ?? "no result").slice(0, 600)}`);
    return r;
  };
  const whole = (params.targets ?? "target-files-package otatools") === "target-files-package otatools", target = PRODUCT_TARGETS[params.product];
  const layers = layersOf(params, whole), changed = layers.layers.length + layers.binds.length + layers.hide.length > 0;
  const shared = whole && target ? undefined : stop(comparePcSource(runner, prelude, params.lowerSource, now));
  const seen = (whole && target) || (changed && params.product !== DEVELOPMENT_PRODUCT)
    ? stop(compareSourceLayers(runner, prelude, params.lowerSource, params.product, layers, now)) : undefined;
  const { compared: _c, recordedDirectories: _d, differences: _e, ...shown } = seen ?? shared!;
  return { awaiOs: awaiOsCommit(), sharedCheckoutCompared: Boolean(shared), ...shown };
}
