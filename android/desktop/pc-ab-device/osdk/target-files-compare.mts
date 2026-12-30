// The Function-like Action compare-target-files (AWAI-4866): two target-files ZIPs of one product, file by file. For every file
// that differs it says what differs inside it (signature, build number, build ID, code, content), looking into APK, JAR and
// APEX files. It reads only; why two files differ is for a reader of the record to say.
import type { BuildActionSpec } from "./build-ops.mts";

/** Appended to PRELUDE_PY. */
export const COMPARE_TARGET_FILES_BODY = String.raw`
import io, multiprocessing, struct, tempfile, xml.etree.ElementTree as ET
from concurrent.futures import ProcessPoolExecutor
SIGNED = re.compile(r"^META-INF/([^/]+\.(RSA|DSA|EC|SF)|MANIFEST\.MF)$|^stamp-cert-sha256$")
TEXT = (".prop", ".xml", ".txt", ".rc", ".cil", ".pb.txt", ".json", ".conf", ".mk", ".sh")
def members(z): return {i.filename: (i.CRC, i.file_size) for i in z.infolist() if not i.is_dir()}
def differing(x, y): return sorted(k for k in set(x) | set(y) if x.get(k) != y.get(k))
def sections(d):
    """ELF section name -> bytes; None when this is no ELF file with sections."""
    if d[:4] != b"\x7fELF": return None
    wide = d[4] == 2
    off, = struct.unpack_from("<Q" if wide else "<I", d, 40 if wide else 32); size, n, strings = struct.unpack_from("<HHH", d, 58 if wide else 46)
    if not off or not n: return None
    s = [struct.unpack_from("<IIQQQQIIQQ" if wide else "<IIIIIIIIII", d, off + i * size) for i in range(n)]
    out = {}
    for h in s:
        at = s[strings][4] + h[0]; out[d[at:d.index(b"\0", at)].decode("latin1")] = b"" if h[1] == 8 else d[h[4]:h[4] + h[5]]
    return out
def unsigned_module(d):
    """A kernel module without its appended signature."""
    end = b"~Module signature appended~\n"
    if not d.endswith(end): return d
    size, = struct.unpack(">I", d[-len(end) - 4:-len(end)]); return d[:-len(end) - 12 - size]
def scrub(text, swap):
    for pattern, by in swap: text = re.sub(pattern, by, text)
    return text
def payload_files(apex, tmp):
    """Files of an APEX's ext4 or EROFS payload."""
    with tempfile.TemporaryDirectory(dir=tmp) as d:
        img, out = os.path.join(d, "p.img"), os.path.join(d, "o"); os.mkdir(out)
        data = apex.read("apex_payload.img")
        with open(img, "wb") as f: f.write(data)
        erofs = data[1024:1028] == b"\xe2\xe1\xf5\xe0"
        subprocess.run([a["fsckErofs"], "--extract=" + out, "--overwrite", img] if erofs else ["debugfs", "-R", "rdump / " + out, img], check=True, capture_output=True)
        found = {}
        for r, ds, fs in os.walk(out):
            if r == out: ds[:] = [x for x in ds if x != "lost+found"]
            for f in fs:
                p = os.path.join(r, f); found[os.path.relpath(p, out)] = os.readlink(p).encode() if os.path.islink(p) else open(p, "rb").read()
        if not found: raise ValueError("empty APEX payload")
        return found
def cert(data):
    """SHA-256 of the first signer certificate in the APK signing block (v2 or v3), or None."""
    end = data.rfind(b"PK\x05\x06"); cd, = struct.unpack_from("<I", data, end + 16)
    if data[cd - 16:cd] != b"APK Sig Block 42": return None
    size, = struct.unpack_from("<Q", data, cd - 24); at, stop = cd - size, cd - 24
    while at < stop:
        n, = struct.unpack_from("<Q", data, at); kind, = struct.unpack_from("<I", data, at + 8)
        if kind in (0x7109871a, 0xf05368c0, 0x1b93ad61):
            b = data[at + 12:at + 8 + n]; p = 4 + 4 + 4          # signers, signer, signed data
            digests, = struct.unpack_from("<I", b, p); p += 4 + digests + 4
            length, = struct.unpack_from("<I", b, p); return hashlib.sha256(b[p + 4:p + 4 + length]).hexdigest()
        at += 8 + n
    return None
def what(name, x, y, swap, tmp):
    """(kind, detail): what is different between two versions of one file."""
    if x == y: return "same", []
    if name.endswith(".ko") and unsigned_module(x) == unsigned_module(y): return "signature", ["module signature"]
    sx, sy = sections(x), sections(y)
    if sx is not None and sy is not None:
        d = [s for s in differing(sx, sy)]
        if not d: return "layout", ["section padding"]
        if set(d) <= {".note.gnu.build-id", ".gnu_debuglink"}: return "build-id", d
        if all(scrub(sx.get(s, b"").decode("latin1"), swap) == scrub(sy.get(s, b"").decode("latin1"), swap) for s in d if s != ".note.gnu.build-id"): return "build-number", d
        return "code", d
    if x[:2] == b"PK" and y[:2] == b"PK":
        zx, zy = zipfile.ZipFile(io.BytesIO(x)), zipfile.ZipFile(io.BytesIO(y)); d = [k for k in differing(members(zx), members(zy)) if not SIGNED.match(k)]
        if "apex_payload.img" in d:
            fx, fy = payload_files(zx, tmp), payload_files(zy, tmp)
            rest = [k for k in d if k not in ("apex_payload.img", "apex_pubkey")]; inner = [(k, what(k, fx.get(k, b""), fy.get(k, b""), swap, tmp)) for k in differing(fx, fy)]
            inner += [(k, what(k, zx.read(k) if k in zx.namelist() else b"", zy.read(k) if k in zy.namelist() else b"", swap, tmp)) for k in rest]
        elif not d: return "signature", sorted({str(cert(x))[:16], str(cert(y))[:16]}) if cert(x) != cert(y) else ["zip layout or signature, same certificate"]
        else: inner = [(k, what(k, zx.read(k) if k in zx.namelist() else b"", zy.read(k) if k in zy.namelist() else b"", swap, tmp)) for k in d]
        kinds = {k for _, (k, _) in inner}
        if not inner: return "signature", ["payload signature"]
        for k in ("content", "code", "build-number", "build-id", "layout", "signature"):
            if k in kinds: return k, ["%s: %s %s" % (n, kk, ",".join(dd)[:80]) for n, (kk, dd) in inner if kk == k][:12] + (["%d entries differ" % len(inner)] if len(inner) > 12 else [])
    try: tx, ty = x.decode(), y.decode()
    except UnicodeDecodeError: tx, ty = None, None
    if tx is not None:
        lx, ly = scrub(tx, swap).split("\n"), scrub(ty, swap).split("\n")
        if lx == ly: return "build-number", []
        if sorted(lx) == sorted(ly): return "layout", ["line order"]
        gone, new = sorted(set(lx) - set(ly)), sorted(set(ly) - set(lx)); return "content", ["- " + l[:160] for l in gone[:12]] + ["+ " + l[:160] for l in new[:12]] + (["%d lines gone, %d new" % (len(gone), len(new))] if len(gone) + len(new) > 24 else [])
    if scrub(x.decode("latin1"), swap) == scrub(y.decode("latin1"), swap): return "build-number", []
    return "content", ["binary, %d and %d bytes" % (len(x), len(y))]
def props(z):
    out = {}
    for n in z.namelist():
        if n.endswith("build.prop") or n.endswith("default.prop") or n.endswith("/prop.default"):
            for l in z.read(n).decode("utf-8", "replace").split("\n"):
                if "=" in l and not l.startswith("#"): out.setdefault(l.split("=", 1)[0], l.split("=", 1)[1])
    return out
def swaps(p):
    """What stands for a build's number, time and output directory in its files."""
    s = [(r"\bout[a-z0-9_]*/soong/", "<out>/soong/")]
    for k in ("ro.build.version.incremental", "ro.build.date.utc", "ro.build.date"):
        if len(p.get(k, "")) > 5: s.append((re.escape(p[k]), "<" + k + ">"))
    return s
Z = {}
def start(ref, cand, third, swap, tmp):
    Z.update(ref=zipfile.ZipFile(ref), cand=zipfile.ZipFile(cand), third=zipfile.ZipFile(third) if third else None, swap=swap, tmp=tmp)
def one(name):
    x, y = Z["ref"].read(name), Z["cand"].read(name)
    if len(x) + len(y) > 1 << 30: return {"path": name, "kind": "image", "detail": []}
    kind, detail = what(name, x, y, Z["swap"], Z["tmp"]); out = {"path": name, "kind": kind, "detail": detail, "sha256": [hashlib.sha256(x).hexdigest(), hashlib.sha256(y).hexdigest()]}
    if Z["third"] is not None and name in Z["third"].NameToInfo and kind not in ("signature", "build-number", "build-id"):
        t = Z["third"].read(name); out["third"] = {"toReference": what(name, x, t, Z["swap"], Z["tmp"])[0], "toCandidate": what(name, t, y, Z["swap"], Z["tmp"])[0]}
    return out
try:
    if os.path.exists(a["out"]): raise ValueError("out exists")
    for k in ("reference", "candidate"):
        if sha256_file(a[k]) != a[k + "Sha256"]: raise ValueError(k + " digest")
    with zipfile.ZipFile(a["reference"]) as r, zipfile.ZipFile(a["candidate"]) as c:
        x, y, pr, pc = members(r), members(c), props(r), props(c)
        swap = swaps(pr) + swaps(pc)
        if a.get("third"):
            with zipfile.ZipFile(a["third"]) as t: swap += swaps(props(t))
        changed = [n for n in sorted(x) if n in y and x[n] != y[n]]
        images = [n for n in changed if n.startswith("IMAGES/")]
    with tempfile.TemporaryDirectory(dir=a.get("scratch") or None) as tmp:
        with ProcessPoolExecutor(int(a.get("jobs") or 6), mp_context=multiprocessing.get_context("fork"), initializer=start, initargs=(a["reference"], a["candidate"], a.get("third"), swap, tmp)) as pool:
            files = list(pool.map(one, [n for n in changed if n not in images], chunksize=4))
    files += [{"path": n, "kind": "image", "detail": ["built from the files compared here"]} for n in images]
    record = {"schema": "awai.target-files-comparison.v1", **{k: {"file": a[k], "sha256": a[k + "Sha256"]} for k in ("reference", "candidate")}, "third": a.get("third"),
              "equal": sum(1 for n in x if y.get(n) == x[n]), "onlyInReference": sorted(set(x) - set(y)), "onlyInCandidate": sorted(set(y) - set(x)), "different": files}
    text = json.dumps(record, indent=1) + "\n"
    with open(a["out"], "x") as f: f.write(text)
    kinds = {}
    for f in files: kinds[f["kind"]] = kinds.get(f["kind"], 0) + 1
    finish({"ok": True, "record": a["out"], "recordSha256": hashlib.sha256(text.encode()).hexdigest(), "equal": record["equal"], "onlyInReference": len(record["onlyInReference"]), "onlyInCandidate": len(record["onlyInCandidate"]), "different": len(files), "kinds": kinds})
except (OSError, ValueError, KeyError, zipfile.BadZipFile, struct.error, subprocess.SubprocessError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

type Param = BuildActionSpec["params"][string];
const SHA256 = /^[0-9a-f]{64}$/;
export function targetFilesActions(prelude: string, host: (doc: string, required?: boolean) => Param): Record<string, BuildActionSpec> {
  return {
    "compare-target-files": {
      effect: "read-only", stage: "image",
      params: {
        reference: host("target-files ZIP to compare with, for example the release candidate"), referenceSha256: { re: SHA256, required: true, doc: "its SHA-256" },
        candidate: host("target-files ZIP of the build in question"), candidateSha256: { re: SHA256, required: true, doc: "its SHA-256" },
        third: host("one more build of the product: a file that differs between all three may be one no build reproduces", false),
        fsckErofs: host("fsck.erofs of the build's host tools, for APEX files with an EROFS payload"),
        scratch: host("existing directory for the unpacked APEX payloads"), out: host("new record file"),
        jobs: { re: /^([1-9]|1[0-6])$/, default: "6" },
      },
      impl: {
        kind: "hosted", step: prelude + COMPARE_TARGET_FILES_BODY, user: "root", timeoutMs: 1800_000,
        input: (p) => ({ reference: p.reference, referenceSha256: p.referenceSha256, candidate: p.candidate, candidateSha256: p.candidateSha256, third: p.third,
          fsckErofs: p.fsckErofs, scratch: p.scratch, out: p.out, jobs: Number(p.jobs) }),
      },
      replaces: ["zip directory listings compared in a shell on gad (AWAI-4866)"],
    },
  };
}
