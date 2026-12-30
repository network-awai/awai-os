// The build-record Function (AWAI-3061): what a finished target-files package was made of, read from the package itself, from
// the packages it was derived from and from the source tree it was compiled from. Nothing is written but the record.

/** Appended to PRELUDE_PY by build-ops.mts. */
export const BUILD_RECORD_BODY = String.raw`
import concurrent.futures, lzma, struct, tempfile, zlib
import xml.etree.ElementTree as ET
MANIFEST = "SYSTEM/product/etc/build-manifest.xml"
def members(path):
    with zipfile.ZipFile(path) as z: return {i.filename: (i.CRC, i.file_size) for i in z.infolist() if not i.is_dir()}
def manifest(data):
    root = ET.fromstring(data); default = root.find("default"); default = default.get("revision") if default is not None else None
    return {p.get("path") or p.get("name"): p.get("revision") or default for p in root.iter("project")}
def unpack_kernel(raw):
    """The kernel inside an x86 bzImage (setup header) or an EFI zboot image; a plain image is returned as it is."""
    if raw[0x202:0x206] == b"HdrS":
        at, size = struct.unpack_from("<II", raw, 0x248); at += (raw[0x1f1] + 1) * 512
    elif raw[4:8] == b"zimg": at, size = struct.unpack_from("<II", raw, 8)
    else: return raw
    data = raw[at:at + size]
    if data[:2] == b"\x1f\x8b": return zlib.decompressobj(31).decompress(data)
    if data[:3] == b"\x5d\x00\x00": return lzma.LZMADecompressor(lzma.FORMAT_ALONE).decompress(data)
    if data[:6] == b"\xfd7zXZ\x00": return lzma.LZMADecompressor(lzma.FORMAT_XZ).decompress(data)
    raise ValueError("kernel payload format " + data[:4].hex())
def kernel_record(raw):
    """Release and built-in configuration of the kernel."""
    body = unpack_kernel(raw)
    out = {"sha256": hashlib.sha256(raw).hexdigest()}
    release = re.search(rb"Linux version (\S+)", body); out["release"] = release.group(1).decode() if release else None
    at = body.find(b"IKCFG_ST")
    if at >= 0:
        config = zlib.decompressobj(31).decompress(body[at + 8:])
        out["configSha256"] = hashlib.sha256(config).hexdigest(); out["configOptions"] = sum(1 for l in config.split(b"\n") if l.startswith(b"CONFIG_"))
    else: out["error"] = "no built-in configuration"
    return out
def hunks(text):
    """file -> the blocks a patch leaves behind, each a list of (line, added)."""
    files, current, block = {}, None, None
    for line in text.split("\n"):
        if line.startswith("+++ "): name = line[4:].split("\t")[0]; current = None if name == "/dev/null" else name.split("/", 1)[-1]; block = None
        elif line.startswith("--- ") or line.startswith("diff "): block = None
        elif line.startswith("@@") and current: block = []; files.setdefault(current, []).append(block)
        elif block is not None and line[:1] in ("+", " "): block.append((line[1:], line[0] == "+"))
    return files
def patch_state(text, places):
    """Where a patch is present: every block it leaves ("applied"), or one block and all its added lines ("applied, changed again later")."""
    files = hunks(text); best = ("not found", None)
    if not files: return ("no file", None)
    for label, find in places(files):
        found = [(find(name), blocks) for name, blocks in files.items()]
        if not all(path for path, _ in found): continue
        found = [(open(path, encoding="utf-8", errors="replace").read(), blocks) for path, blocks in found]
        added = [(set(body.split("\n")), l) for body, blocks in found for b in blocks for l, new in b if new and l.strip()]
        whole = ["\n".join(l for l, _ in b) in body for body, blocks in found for b in blocks]
        if added and all(whole): return ("applied", label)
        # One block has to be there as a whole: a few common lines also turn up in unrelated files of the same name.
        if added and any(whole) and all(l in have for have, l in added): best = ("applied, changed again later", label)
    return best
def places(files):
    """The compiled source tree, project by project, then the sources of parts that were built separately afterwards."""
    here = lambda path: path if os.path.isfile(path) else None
    in_tree = lambda project: lambda name: here(os.path.join(a["sourceUpper"], project, name)) or here(os.path.join(a["source"], project, name))
    for project in projects + [""]:
        find = in_tree(project)
        if find(next(iter(files))): yield ("source tree: " + (project or "."), find)
    for c in a["componentSources"]:
        yield (c["dir"], lambda name, c=c: here(os.path.join(c["dir"], name[len(c["prefix"]):])) if name.startswith(c["prefix"]) else None)
def listed(name, digest):
    """What the source record of the product says of a patch; compare-pc-source proves that the tree equals the record."""
    r = a["sourceRecord"]
    for project, v in r["projects"].items():
        for p in v.get("patches", []):
            if p["patch"] == name: return {"project": project} if p["sha256"] == digest else {"problem": "recorded with another SHA-256"}
    return {"notUsed": r["notUsed"][name]} if name in r.get("notUsed", {}) else {"problem": "neither taken nor given a reason"}
try:
    if os.path.exists(a["out"]): raise ValueError("out exists")
    target = a["targetFiles"]
    if sha256_file(target) != a["targetSha256"]: raise ValueError("target-files digest")
    chain, before = [], None
    for path in a["derivedFrom"] + [target]:
        now = members(path); step = {"file": path, "sha256": a["targetSha256"] if path == target else sha256_file(path)}
        with zipfile.ZipFile(path) as z:
            props = dict(l.split("=", 1) for l in z.read("SYSTEM/build.prop").decode().split("\n") if "=" in l and not l.startswith("#"))
            step["build"] = props.get("ro.build.version.incremental")
            if before is None: step["base"] = True
            else:
                content = lambda names: sorted(n for n in names if not n.startswith(("IMAGES/", "META/")) and not n.endswith("build.prop") and not n.endswith(".prop"))
                step.update(changed=content(n for n in now if n in before and now[n] != before[n]), added=content(n for n in now if n not in before and not n.startswith("ROOT/")), removed=content(n for n in before if n not in now))
        chain.append(step); before = now
    with zipfile.ZipFile(target) as z:
        source = z.read(MANIFEST); revisions = manifest(source); kernel = kernel_record(z.read("BOOT/kernel"))
        names = sorted(n for n in before if n.endswith(".apk"))
        with tempfile.TemporaryDirectory(dir=a.get("scratch") or None) as tmp:
            def app(item):
                n, data = item; path = os.path.join(tmp, hashlib.sha256(n.encode()).hexdigest() + ".apk"); open(path, "wb").write(data)
                p = subprocess.run([a["aapt2"], "dump", "packagename", path], capture_output=True, text=True); b = subprocess.run([a["aapt2"], "dump", "badging", path], capture_output=True, text=True).stdout
                os.remove(path); code = re.search(r"versionCode='(\d+)'", b); label = re.search(r"versionName='([^']*)'", b)
                return {"path": n, "sha256": hashlib.sha256(data).hexdigest(), "package": p.stdout.strip(), "versionCode": code.group(1) if code else None, "versionName": label.group(1) if label else None}
            apps = []
            with concurrent.futures.ThreadPoolExecutor(8) as pool:
                for i in range(0, len(names), 16): apps += list(pool.map(app, [(n, z.read(n)) for n in names[i:i + 16]]))
    pinned = manifest(a["pinnedManifest"].encode())
    differ = {p: {"build": r, "pinned": pinned.get(p)} for p, r in sorted(revisions.items()) if pinned.get(p) != r}
    projects = sorted(revisions, key=lambda p: (p.count("/"), p))
    patches = []
    for name, text in sorted(a["patches"].items()):
        state, where = patch_state(text, places)
        patches.append({"patch": name, "sha256": hashlib.sha256(text.encode()).hexdigest(), "state": state, "where": where, **({"sourceRecord": listed(name, hashlib.sha256(text.encode()).hexdigest())} if a.get("sourceRecord") else {})})
    record = {"schema": "awai.build-record.v1", "build": chain[-1]["build"], "targetFiles": {"file": target, "sha256": a["targetSha256"], "bytes": os.path.getsize(target)},
              "sourceManifest": {"sha256": hashlib.sha256(source).hexdigest(), "projects": len(revisions), "unpinned": sorted(p for p, r in revisions.items() if not re.fullmatch(r"[0-9a-f]{40}", r or "")),
                                 "repositoryPinSha256": hashlib.sha256(a["pinnedManifest"].encode()).hexdigest(), "differFromRepositoryPin": differ, "onlyInRepositoryPin": sorted(set(pinned) - set(revisions))},
              "kernel": kernel, "derivation": chain, "patches": patches, **({"sourceRecordSha256": a["sourceRecordSha256"]} if a.get("sourceRecord") else {}), "apps": apps, "awaiOsRevision": a["rev"]}
    text = json.dumps(record, indent=1, sort_keys=True) + "\n"
    with open(a["out"], "x") as f: f.write(text)
    problems = (["unpinned projects"] if record["sourceManifest"]["unpinned"] else []) + (["kernel: " + kernel["error"]] if kernel.get("error") else []) + \
        ["app not read: " + x["path"] for x in apps if not x["package"]] + [p["patch"] + ": " + p["sourceRecord"]["problem"] for p in patches if "problem" in p.get("sourceRecord", {})]
    finish({"ok": not problems, "error": "; ".join(problems)[:1500] or None, "record": a["out"], "recordSha256": hashlib.sha256(text.encode()).hexdigest(), "build": record["build"], "targetSha256": a["targetSha256"],
            "projects": len(revisions), "differFromRepositoryPin": len(differ), "kernelRelease": kernel.get("release"), "kernelConfigSha256": kernel.get("configSha256"), "apps": len(apps),
            "patches": {s: sum(1 for p in patches if p["state"] == s) for s in sorted({p["state"] for p in patches})},
            "recordedPatches": sum(1 for p in patches if "project" in p.get("sourceRecord", {})), "patchesNotUsed": sum(1 for p in patches if "notUsed" in p.get("sourceRecord", {}))})
except (OSError, ValueError, KeyError, zipfile.BadZipFile, zlib.error, lzma.LZMAError, subprocess.SubprocessError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;
