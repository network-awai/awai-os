// The comparison of a shared Android checkout on the build host with its pinned manifest, and the read-only Function
// compare-pc-source built on it (AWAI-4863): the pinned revisions plus the patches in android/desktop/manifest/
// pc-source-record.json must give every changed file of the checkout, byte for byte. build-ops.mts runs it before a PC
// build. prepare-vm-arm64-source (vm-arm64-actions.mts) uses the same comparison to reset changed projects.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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
def as_gad(argv, **kw):
    user = {} if allow_any or os.getuid() == gad.pw_uid else {"user": "gad", "group": "gad", "extra_groups": []}
    env = dict(PATH="/usr/local/bin:/usr/bin:/bin", HOME=gad.pw_dir if gad else w, GIT_OPTIONAL_LOCKS="0", GIT_TERMINAL_PROMPT="0")
    return subprocess.run(argv, capture_output=True, cwd="/", env=env, **{"text": True, **user, **kw})
# gad has no git-lfs: files are read as they are, and changes() compares a downloaded one with its pointer.
NO_LFS = [x for k in ("process=", "clean=cat", "smudge=cat", "required=false") for x in ("-c", "filter.lfs." + k)]
def git(repo, *args):
    p = as_gad(["git", "-C", repo, *NO_LFS, *args])
    if p.returncode:
        raise ValueError("git %s in %s: %s" % (args[0], repo, p.stderr.strip()[-300:]))
    return p.stdout.strip()
def changes(repo, *options):
    left = []
    for line in p.splitlines() if (p := git(repo, "status", "--porcelain", "--ignore-submodules", *options)) else []:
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
    return {name for pair in re.findall(r"^diff --git a/(\S+) b/(\S+)$", patch, re.M) for name in pair}
def rebuild(repo, dest, names, patches):
    """The pinned files of these names with the recorded patches applied in order, in a scratch directory."""
    os.makedirs(dest)
    as_gad(["git", "init", "-q", dest])
    for name in names:
        entry = git(repo, "ls-tree", "HEAD", "--", name)
        if not entry:
            continue
        blob = as_gad(["git", "-C", repo, *NO_LFS, "cat-file", "blob", entry.split()[2]], text=False).stdout
        target = os.path.join(dest, name); os.makedirs(os.path.dirname(target), exist_ok=True)
        if entry.startswith("120000"):
            os.symlink(blob.decode(), target)
            continue
        with open(target, "wb") as f:
            f.write(blob)
        os.chmod(target, 0o755 if entry.startswith("100755") else 0o644)
    for i, (name, text) in enumerate(patches):
        file = "%s.%d.patch" % (dest, i)
        with open(file, "w", encoding="utf-8", newline="") as f:
            f.write(text)
        p = as_gad(["git", "-C", dest, "apply", "--unidiff-zero", "--whitespace=nowarn", file])
        if p.returncode:
            raise ValueError("%s does not apply to the pinned files: %s" % (name, p.stderr.strip()[-300:]))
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
    pins, other, wrong, states = compare_pins(lower, a["pinnedManifest"], "--untracked-files=all", "--ignored")
    differences = [{"project": p, "path": "", "why": "at %s, pinned %s" % (h, pins[p][0])} for p, h in wrong.items()]
    unknown = sorted(set(record["projects"]) - set(pins))
    if unknown:
        raise ValueError("recorded projects that the manifest does not have: " + ", ".join(unknown))
    # git status trusts these index flags and would not show a change below them.
    def flagged(p):
        return [l[2:] for l in git(os.path.join(lower, p), "ls-files", "-v").splitlines() if l[0].islower() or l[0] == "S"]
    with ThreadPoolExecutor(16) as pool:
        here = [p for p in pins if p not in wrong]
        for p, names in zip(here, pool.map(flagged, here)):
            differences += [{"project": p, "path": n, "why": "hidden from git status by an index flag"} for n in names]
    scratch, compared, caches = os.path.join(w, "rebuilt"), {}, 0
    for p in sorted(set(record["projects"]) | set(states)):
        if p in wrong:
            continue
        spec, repo = record["projects"].get(p, {"patches": []}), os.path.join(lower, p)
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
                same = now is not None and hashlib.sha256(now[2]).hexdigest() == files[name]
            else:
                same = name in by_patch and now == content(os.path.join(dest, name))
            if not same:
                why = "changed, not recorded" if name not in by_patch and name not in files else "missing" if now is None else "recorded change is not in the tree" if name not in changed else "differs from the recorded change"
                differences.append({"project": p, "path": name, "why": why})
        compared[p] = {"files": len(changed | by_patch | set(files)), "patches": len(patches)}
    extra = []
    links = {os.path.normpath(x.get("dest")): (x.tag, os.path.join(q.get("path") or q.get("name"), x.get("src")))
             for q in ET.fromstring(a["pinnedManifest"]).findall("project") for x in q if x.tag in ("linkfile", "copyfile")}
    for rel in outside_projects(lower, set(pins) | set(other)):
        full, spec = os.path.join(lower, rel), record["directories"].get(rel)
        if rel == ".repo" or re.fullmatch(r"out[a-z0-9_]{0,30}", rel):
            continue
        if rel in links:
            kind, src = links[rel]; src = os.path.join(lower, src)
            if (os.path.realpath(full) == os.path.realpath(src)) if kind == "linkfile" else (content(full) == content(src)):
                continue
        if spec is None:
            differences.append({"project": "", "path": rel, "why": "in no project, not recorded"})
            continue
        want = {x["path"]: x["sha256"] for x in spec["files"]}
        have = {os.path.relpath(os.path.join(d, f), full): content(os.path.join(d, f)) for d, _, fs in os.walk(full) for f in fs}
        have.update({os.path.relpath(os.path.join(d, s), full): content(os.path.join(d, s)) for d, ds, _ in os.walk(full) for s in ds if os.path.islink(os.path.join(d, s))})
        for name in sorted(set(want) | set(have)):
            if have.get(name) is None or have[name][0] != "file" or hashlib.sha256(have[name][2]).hexdigest() != want.get(name):
                differences.append({"project": "", "path": rel + "/" + name, "why": "missing" if name not in have else "differs from the record" if name in want else "in no project, not recorded"})
        extra.append(rel)
    for rel in sorted(set(record["directories"]) - set(extra)):
        differences.append({"project": "", "path": rel, "why": "recorded directory is missing"})
    shutil.rmtree(scratch, ignore_errors=True)
    out = {"ok": not differences, "source": lower, "projects": len(pins), "notOnThisHost": other, "compared": compared, "recordedDirectories": extra,
           "pythonCaches": caches, "differenceCount": len(differences), "differences": differences[:200]}
    if differences:
        out["error"] = "%d differences from the recorded source: " % len(differences) + "; ".join("%s: %s" % ("/".join(x for x in (d["project"], d["path"]) if x), d["why"]) for d in differences[:5])
    finish(out)
except (OSError, ValueError, KeyError, ET.ParseError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

export type PcSourceRecord = {
  schema: "awai.pc-source-record.v1"; pinnedManifestSha256: string;
  projects: Record<string, { patches: { patch: string; sha256: string; origin: string }[]; files?: { path: string; sha256: string; origin?: string; source?: string }[] }>;
  directories: Record<string, { origin: string; files: { path: string; sha256: string }[] }>;
};

const read = (rel: string) => readFileSync(path.join(REPO_ROOT, rel), "utf8");
export const pcSourceRecord = (): PcSourceRecord => JSON.parse(read("android/desktop/manifest/pc-source-record.json"));

/** The step's input from this checkout. The manifest and every patch must have their recorded SHA-256. */
export function pcSourceInput(source: string) {
  const record = pcSourceRecord(), pinnedManifest = read("android/desktop/manifest/pinned-manifest.xml");
  const pinned = (name: string, text: string, sha256: string) => {
    if (createHash("sha256").update(text).digest("hex") !== sha256) throw new FleetError("FUNCTION_FAILED", `${name} is not the file pc-source-record.json names`);
    return text;
  };
  pinned("pinned-manifest.xml", pinnedManifest, record.pinnedManifestSha256);
  const patches = Object.fromEntries(Object.values(record.projects).flatMap((p) => p.patches).map((p) => [p.patch, pinned(p.patch, read(p.patch), p.sha256)]));
  return { source, record, pinnedManifest, patches };
}

/** The Function compare-pc-source: runs as gad on the build host and changes nothing in the checkout. */
export function comparePcSource(runner: HostRunner, prelude: string, source: string, now: string): Record<string, unknown> {
  if (!SHARED_SOURCE_RE.test(source)) throw new FleetError("INVALID_ARGUMENT", "param source");
  const input = pcSourceInput(source), id = createHash("sha256").update(JSON.stringify([source, now, "compare-pc-source"])).digest("hex").slice(0, 8);
  return runner(HOSTED_PROGRAM, hostedInput(`op-${now.slice(0, 10)}-${id}`, prelude + COMPARE_PC_SOURCE_BODY, "gad", input), 1800_000);
}

/**
 * Before a build that uses the shared checkout: any difference stops it. The arm64 VM product is left out, because
 * prepare-vm-arm64-source resets every changed project to its pin in that build's own layer.
 */
export function requireRecordedSource(runner: HostRunner, prelude: string, params: Record<string, string>, now: string): void {
  if (params.product === "lineage_Generic_arm64_awai_ab") return;
  const r = comparePcSource(runner, prelude, params.lowerSource, now);
  if (r.ok !== true) throw new FleetError("UNRECORDED_SOURCE", `${params.lowerSource}: ${String(r.error ?? "no result").slice(0, 600)}`);
}
