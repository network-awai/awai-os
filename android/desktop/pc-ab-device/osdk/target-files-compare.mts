// The Function-like Action compare-target-files (AWAI-4866): two target-files ZIPs of one product, file by file. For every file
// that differs it says what differs inside it (signature, build number, build ID, code, content), looking into APK, JAR and
// APEX files, and which cause that shows (AWAI-4878). A cause is read from the two versions, never from the path alone: a property file
// counts as "build number or date" only when each changed line is one. What no rule shows stays "not classified". It reads only.
import type { BuildActionSpec } from "./build-ops.mts"; import { MOVED_CODE_PY } from "./target-files-moved-code.mts";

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
    s = [(r"(?<![a-z0-9_])out[a-z0-9_]*/soong/", "<out>/soong/")]
    for k in ("ro.build.version.incremental", "ro.build.date.utc", "ro.build.date"):
        if len(p.get(k, "")) > 5: s.append((re.escape(p[k]), "<" + k + ">"))
    return s
SIGN, NUM, KERN, MADE, LIST, WORD, RAND, ENV, OTA, SRC, NONE = ("signing key", "build number or date", "kernel build path and date", "made from other files compared here", "list of files or projects",
    "order or comments only", "not reproducible", "build environment", "OTA tool", "source difference", "not classified")
WEIGHT = [NONE, SRC, KERN, ENV, RAND, OTA, LIST, WORD, MADE, SIGN, NUM]    # a file with several causes counts under the first of these
NUMBER_KEY = re.compile(r"ro\.(?:[a-z_]+\.)?build\.(?:date|date\.utc|uuid|tags|fingerprint|description|display\.id|version\.incremental)|ro\.lineage\.(?:display\.)?version|ro\.modversion")
def plain(v):
    """A value without build number, date and kind of key: what is left has to be equal."""
    v = re.sub(r"\beng\.\w+(\.\d+)*|\b\d{10}\b", "<number>", v); v = re.sub(r"(?<![0-9])20\d{6}(?![0-9])", "<day>", v)
    return re.sub(r"\s*\b(release|test|dev)-keys\b", "", v)
def proto(b):
    """Fields of a protobuf message that has only strings and messages."""
    i = 0; out = []
    def number():
        nonlocal i; v = k = 0
        while True:
            c = b[i]; i += 1; v |= (c & 127) << k; k += 7
            if c < 128: return v
    while i < len(b):
        tag = number(); n = number()
        if tag & 7 != 2: raise ValueError("protobuf field of another type")
        out.append((tag >> 3, b[i:i + n])); i += n
    return out
def lines_of(b): return [l for l in b.decode("utf-8", "replace").split("\n") if l.strip()]
def gone_new(p, q):
    from collections import Counter
    c, d = Counter(p), Counter(q); return sorted((c - d).elements()), sorted((d - c).elements())
def listed(gone, new): return ["- " + l[:200] for l in gone[:60]] + ["+ " + l[:200] for l in new[:60]] + (["%d lines gone, %d new" % (len(gone), len(new))] if max(len(gone), len(new)) > 60 else [])
def pairs(ls):
    out = {}
    for l in ls: out.setdefault(l.split("=", 1)[0].strip(), []).append(l.split("=", 1)[1] if "=" in l else None)
    return out
def property_causes(gone, new, key_names=None):
    """Every changed line of a KEY=VALUE file: number, date, key, or a source difference."""
    p, q, out, other = pairs(gone), pairs(new), [], []
    for k in sorted(set(p) | set(q)):
        x, y = p.get(k), q.get(k)
        if k.startswith("#"): out.append((WORD, "comment")); continue
        if x and y and None not in x + y:
            if key_names and key_names.search(k): out.append((SIGN, k)); continue
            free = re.search(r"\.build\.(date|date\.utc|uuid)$", k)
            if (NUMBER_KEY.fullmatch(k) or key_names) and (free or sorted(map(plain, x)) == sorted(map(plain, y))): out.append((NUM, k)); continue
        other.append(k)
    if other: out.append((SRC, listed([l for l in gone if l.split("=", 1)[0].strip() in other], [l for l in new if l.split("=", 1)[0].strip() in other])))
    return out
def policy(b):
    """CIL statements as a set, without comments, order and the numbers of generated attributes."""
    s = set()
    for l in b.decode("utf-8", "replace").split("\n"):
        l = re.sub(r"base_typeattr_\d+", "<generated>", l.split(";")[0].strip())
        m = re.fullmatch(r"\(typeattributeset (\S+) \(([^()]*)\)\)", l) or re.fullmatch(r"\((?:allow|auditallow|dontaudit|neverallow) (\S+ \S+ \(\S+) \(([^()]*)\)\)\)", l)
        if m: s |= {(l.split(" ")[0], m[1], x) for x in m[2].split()}
        elif l: s.add(l)
    return s
def contexts(b): return {re.sub(r"\s+", " ", l.split("#")[0].strip()) for l in b.decode("utf-8", "replace").split("\n")} - {""}
def texts(b, n=6): return sorted(plain(m.decode()) for m in re.findall(rb"[\x20-\x7e]{%d,}" % n, b))
def elf(d):
    """Sections of a 64-bit ELF file: (name, type, flags, link, bytes)."""
    if d[:5] != b"\x7fELF\x02": return []
    off, = struct.unpack_from("<Q", d, 40); size, n, strings = struct.unpack_from("<HHH", d, 58)
    s = [struct.unpack_from("<IIQQQQIIQQ", d, off + i * size) for i in range(n)]
    def name(h): at = s[strings][4] + h[0]; return d[at:d.index(b"\0", at)].decode("latin1")
    return [(name(h), h[1], h[2], h[6], b"" if h[1] == 8 else d[h[4]:h[4] + h[5]]) for h in s]
def code_differs(x, y):
    ex, ey = [[(s[0], s[4]) for s in elf(d) if s[2] & 4] for d in (x, y)]; return ex != ey
def symbols(s, table):
    raw, names = s[table][4], s[s[table][3]][4]; out = []
    for i in range(0, len(raw), 24):
        at, info, _, section = struct.unpack_from("<IBBH", raw, i); label = names[at:names.index(b"\0", at)]
        out.append((label or (s[section][0].encode() if 0 < section < len(s) else b""), info, section))
    return out
def archive(b):
    """The kernel headers in kheaders.ko: a tar.xz; everything but the times of its files."""
    import lzma, tarfile
    i = b.index(b"\xfd7zXZ\0"); d = lzma.LZMADecompressor(); t = tarfile.open(fileobj=io.BytesIO(d.decompress(b[i:])))
    return b[:i], [(m.name, m.type, m.mode, m.uid, m.gid, m.linkname, t.extractfile(m).read() if m.isfile() else b"") for m in t], [k for k in d.unused_data.split(b"\0") if k]
def without_uuid(b):
    """An EROFS image up to its hash tree, without checksum and UUID in the superblock."""
    n = struct.unpack_from("<I", b, 1024 + 36)[0] << b[1024 + 12]; return b[:1028] + bytes(4) + b[1032:1072] + bytes(16) + b[1088:n]
def module_differs(x, y):
    """What differs between two builds of a kernel module besides path, date, build ID and type data."""
    sx, sy = elf(unsigned_module(x)), elf(unsigned_module(y))
    if [s[:4] for s in sx] != [s[:4] for s in sy]: return ["other sections"]
    bad = []
    strip = lambda b: re.sub(rb"/[ -~]*?/(?=(kernel/mainline|prebuilts)/)", b"<source>/", b)
    def place(s, h, r, add):
        """Section and offset a relocation points to, when it goes through the symbol of a section without code; else None."""
        t = s[h[3]][4]; info, section = t[(r >> 32) * 24 + 4], struct.unpack_from("<H", t, (r >> 32) * 24 + 6)[0]; code = any(k[0] == h[0][5:] and k[2] & 4 for k in s)
        if info & 15 != 3 or not 0 < section < len(s) or s[section][2] & 4 or s[section][0].startswith(".BTF"): return None
        return section, add + (4 if code and r & 0xffffffff == 2 else 0)
    def cuts(s):
        """Per section the places that relocations point to: data next to a string has no NUL between."""
        out = [{0} for _ in s]
        for h in s:
            if h[1] == 4:
                for _, r, add in struct.iter_unpack("<QQq", h[4]):
                    at = place(s, h, r, add)
                    if at and 0 <= at[1] <= len(s[at[0]][4]): out[at[0]].add(at[1])
        return [sorted(c) for c in out]
    def empties(s):
        """(section, offset) -> name of an object without size: what follows it by chance is not what a pointer to it means."""
        out = {}
        for h in s:
            if h[1] == 2:
                for at, info, _, section, value, size in struct.iter_unpack("<IBBHQQ", h[4]):
                    if info & 15 == 1 and not size: names = s[h[3]][4]; out[section, value] = names[at:names.index(b"\0", at)]
        return out
    def without_lengths(s):
        """Rust keeps the length next to the pointer to a source path: zero where it is the length of that path."""
        for h in s:
            home = [k for k, q in enumerate(s) if h[1] == 4 and q[0] == h[0][5:] and not q[2] & 4 and q[1] == 1]
            for o, r, add in struct.iter_unpack("<QQq", h[4]) if home else []:
                at = place(s, h, r, add); d = s[home[0]][4]
                if not at or o + 16 > len(d): continue
                n, = struct.unpack_from("<Q", d, o + 8)
                if 0 < n < 1024 and strip(s[at[0]][4][at[1]:at[1] + n]).startswith(b"<source>/") and s[at[0]][4][at[1]:at[1] + n].endswith(b".rs"): s[home[0]] = s[home[0]][:4] + (d[:o + 8] + bytes(8) + d[o + 16:],)
    without_lengths(sx); without_lengths(sy); at_x, at_y, none_x, none_y = cuts(sx), cuts(sy), empties(sx), empties(sy)
    def path(b, c): return sorted(p for i, k in enumerate(c) for p in strip(b[k:c[i + 1] if i + 1 < len(c) else len(b)]).split(b"\0") if p)     # the linker orders merged strings by their hash, the path moves them
    def targets(s, i, moved, c, none):
        """Relocations with what they point to; a place only counts in a section whose layout is the same."""
        import bisect
        table = symbols(s, s[i][3]); out = []
        for o, r, add in struct.iter_unpack("<QQq", s[i][4]):
            t = place(s, s[i], r, add); at = add
            if t:
                b, k, n = s[t[0]][4], t[1], c[t[0]]; j = bisect.bisect_right(n, k); at = strip(b[k:n[j] if j < len(n) else len(b)].split(b"\0")[0]) if 0 <= k < len(b) else None
                if t in none: at = (at, none[t])
            out.append((None if moved else o, r & 0xffffffff, table[r >> 32], at))
        return out
    for i, (p, q) in enumerate(zip(sx, sy)):
        name, kind, flags, link, a1 = p; b1 = q[4]
        if name == ".rodata" and b"\xfd7zXZ\0" in a1 and b"\xfd7zXZ\0" in b1 and archive(a1) == archive(b1): continue
        if a1 == b1 or name.startswith((".BTF", ".note.gnu.build-id")) or name in (".strtab", ".shstrtab"): continue
        if flags & 4: bad.append(name); continue
        if kind == 4:                                                       # relocations: same places, kinds and symbols
            home = [k for k, h in enumerate(sx) if h[0] == name[5:]]; moved = any(sx[k][4] != sy[k][4] for k in home)
            rx, ry = targets(sx, i, moved, at_x, none_x), targets(sy, i, moved, at_y, none_y)
            if moved: rx.sort(key=repr); ry.sort(key=repr)
            if len(rx) == len(ry):                                          # an empty object: the name counts, or what stands there
                for k, (u, v) in enumerate(zip(rx, ry)):
                    if u[3] != v[3] and (isinstance(u[3], tuple) or isinstance(v[3], tuple)):
                        m, n = [w if isinstance(w, tuple) else (w,) for w in (u[3], v[3])]
                        if m[0] == n[0] or m[1:] == n[1:] != (): ry[k] = v[:3] + (u[3],)
            if rx != ry: bad.append(name + str([k for k in zip(rx, ry) if k[0] != k[1]][:2])[:300])
        elif kind == 2:
            if sorted(symbols(sx, i)) != sorted(symbols(sy, i)): bad.append(name)
        elif path(a1, at_x[i]) != path(b1, at_y[i]): bad.append(name)
    return bad
def kernel(b):
    """Release, compiler and configuration of a kernel image."""
    import lzma, zlib
    tries = [lambda: b]
    for m in list(re.finditer(rb"\x5d\x00\x00", b))[:40]: tries.append(lambda at=m.start(): lzma.LZMADecompressor(format=lzma.FORMAT_ALONE).decompress(b[at:]))
    for m in list(re.finditer(rb"\x1f\x8b\x08", b))[:40]: tries.append(lambda at=m.start(): zlib.decompressobj(31).decompress(b[at:]))
    for t in tries:
        try: d = t()
        except (lzma.LZMAError, zlib.error): continue
        v, at = re.search(rb"Linux version (\S+) \([^)]*\) \((.{10,600}?)\) #\d+ ", d), d.find(b"IKCFG_ST")
        if v and at > 0: return v[1].decode(), v[2].decode(), hashlib.sha256(zlib.decompressobj(31).decompress(d[at + 8:])).hexdigest()
    return None
def png(d):
    i, out = 8, []
    while i + 8 <= len(d):
        n, = struct.unpack_from(">I", d, i); kind = d[i + 4:i + 8]; body = d[i + 8:i + 8 + n]; i += 12 + n
        if kind != b"tIME" and not (kind in (b"tEXt", b"iTXt") and body.startswith(b"date:")): out.append((kind, body))
    return out
def avb_properties(d):
    """Descriptors of a vbmeta image: properties without build number, of the others the kind and the partition."""
    auth, = struct.unpack_from(">Q", d, 12); at, size = struct.unpack_from(">QQ", d, 96); i = 256 + auth + at; end, out = i + size, []
    while i < end:
        tag, n = struct.unpack_from(">QQ", d, i); body = d[i + 16:i + 16 + n]; i += 16 + n
        if tag == 0: k, v = struct.unpack_from(">QQ", body, 0); out.append((body[16:16 + k].decode(), plain(body[17 + k:17 + k + v].decode())))
        else: out.append((tag, n))
    return out
def tree(d, tmp):
    """Files, links and modes in an EROFS image."""
    with tempfile.TemporaryDirectory(dir=tmp) as t:
        img, o = os.path.join(t, "p.img"), os.path.join(t, "o")
        with open(img, "wb") as f: f.write(d)
        subprocess.run([a["fsckErofs"], "--extract=" + o, "--overwrite", img], check=True, capture_output=True); files, modes = {}, {}
        for r, ds, fs in os.walk(o):
            for k in fs + [k for k in ds if os.path.islink(os.path.join(r, k))]:
                p = os.path.join(r, k); files[os.path.relpath(p, o)] = os.readlink(p).encode() if os.path.islink(p) else open(p, "rb").read()
            for k in ["."] + fs + ds: p = os.path.normpath(os.path.join(r, k)); modes[os.path.relpath(p, o)] = os.lstat(p).st_mode & 0o7777
        return files, modes
def without_footer(d):
    """The part of an image that its AVB footer describes."""
    return d[:struct.unpack_from(">Q", d, len(d) - 64 + 12)[0]] if d[-64:-60] == b"AVBf" else d
def root_mode(d):
    """An EROFS image without superblock checksum and mode of the root folder, and that mode."""
    nid, = struct.unpack_from("<H", d, 1038); block, = struct.unpack_from("<I", d, 1064); at = (block << d[1036]) + nid * 32 + 4
    return (d[:1028] + d[1032:at] + d[at + 2:], struct.unpack_from("<H", d, at)[0] & 0o7777) if at + 2 <= len(d) else (d, None)
def oat_causes(name, x, y, near):
    stem = name.rsplit(".", 1)[0]; v = near(stem + ".vdex"); app = near(re.sub(r"/oat/[^/]+/([^/]+)$", r"/\1", stem) + ".apk")
    if app and app[0] != app[1] and any(re.fullmatch(r"classes\d*\.dex", k) for k in entries(*app)): return [(MADE, "compiled from an app whose dex files differ")]
    if not v or v[0] != v[1]: return [(NONE, "the dex files are not shown to be equal")]
    if name.endswith((".odex", ".oat")): return [(SRC, "other code from the same dex files")] if code_differs(x, y) else [(RAND, "dex2oat: same dex files and same code")]
    return [(RAND, "dex2oat: heap image of the same dex files")]
def entries(x, y):
    zx, zy = zipfile.ZipFile(io.BytesIO(x)), zipfile.ZipFile(io.BytesIO(y)); return [k for k in differing(members(zx), members(zy)) if not SIGNED.match(k)]
${MOVED_CODE_PY}def causes(name, x, y, swap, tmp, near=lambda n: None):
    """[(cause, what shows it)]: read from the two versions of a file. Nothing is concluded from the path alone; what no rule shows is NONE."""
    kind, detail = what(name, x, y, swap, tmp); base = name.rsplit("/", 1)[-1]; inner = lambda n, p, q: [(c, n + ": " + ("; ".join(w) if isinstance(w, list) else w)) for c, w in causes(n, p, q, swap, tmp)]
    if kind == "same": return []
    if kind == "build-id": return [(RAND, "only the build ID differs")]
    if kind == "build-number": return [(NUM, "equal without build number, date and output directory")]
    if name.endswith(".ko"):
        if kind == "signature": return [(RAND, "module signature; the key is made in each build")]
        bad = module_differs(x, y); return [(SRC, "module: " + ", ".join(bad))] if bad else [(KERN, "code, symbols, relocations and data are equal without source path and times")]
    if kind == "signature": return [(RAND, detail[0])] if "same certificate" in detail[0] else [(SIGN, "equal without signature")]
    if name.endswith((".fsv_meta", ".idsig")):
        b = near(re.sub(r"\.(fsv_meta|idsig)$", "", name)); return [(MADE, "describes a file that differs")] if b and b[0] != b[1] else [(NONE, "the file it describes is equal")]
    if re.search(r"/oat/.*\.(odex|oat|art|vdex)$", name): return oat_causes(name, x, y, near)
    if x[:4] == y[:4] == b"\x7fELF":
        if set(detail) <= {".BTF", ".BTF.ext", ".note.gnu.build-id"}: return [(RAND, "only type data for debugging differs")]
        if x[4:5] == y[4:5] == b"\2" and x[18:20] == y[18:20] == b"\xb7\0":
            bad, lost = moved(x, y, swap)
            return [(SRC, "; ".join(bad)[:600])] if bad else [(NUM, "same code, symbols and data; the output directory in the strings moved them" + (", %d addresses were not followed" % lost if lost else ""))]
        return [(SRC, "sections: " + ",".join(detail)[:200])]
    if x[:4] == y[:4] == b"\x89PNG": return [(NUM, "PNG: only the dates differ")] if png(x) == png(y) else [(SRC, "PNG picture data")]
    if x[-64:-60] == y[-64:-60] == b"AVBf" and without_footer(x) == without_footer(y): return [(SIGN, "equal without AVB footer")]
    if x[:4] == y[:4] == b"AVB0": return [(SIGN, "AVB metadata: same properties without key, digests and build number")] if avb_properties(x) == avb_properties(y) else [(SRC, "AVB properties: " + str([avb_properties(x), avb_properties(y)])[:400])]
    if x[-12:] == y[-12:] == b"#BOOTCONFIG\n":
        cut = [re.sub(rb'androidboot\.vbmeta\.digest = "[0-9a-f]+"', b"", d[:-20]) for d in (x, y)]; return [(MADE, "names the digest of a vbmeta image")] if cut[0] == cut[1] else [(SRC, "boot configuration or ramdisk")]
    if x[1024:1028] == y[1024:1028] == b"\xe2\xe1\xf5\xe0":
        (rx, mx), (ry, my) = root_mode(x), root_mode(y)
        if rx == ry: return [(ENV, "EROFS: only the mode of the root folder differs, %o and %o (umask of the build)" % (mx, my))]
        if without_uuid(x) == without_uuid(y): return [(RAND, "EROFS: only UUID, checksum and hash tree differ")]
        (fx, mx), (fy, my) = tree(without_footer(x), tmp), tree(without_footer(y), tmp); modes = [k for k in sorted(set(mx) & set(my)) if mx[k] != my[k]]
        out = [c for k in differing(fx, fy) for c in (inner(k, fx[k], fy[k]) if k in fx and k in fy else [(SRC, k + ": only in one")])]
        if modes: out.append((ENV if all(mx[k] | 0o077 == my[k] | 0o077 for k in modes) else SRC, "EROFS: modes differ: " + ", ".join("%s %o and %o" % (k, mx[k], my[k]) for k in modes[:12])))
        return out or [(NONE, "EROFS: the same files in another image")]
    if x[:2] == y[:2] == b"PK":
        zx, zy = zipfile.ZipFile(io.BytesIO(x)), zipfile.ZipFile(io.BytesIO(y)); d = entries(x, y)
        if d and all(k.endswith(".x509.pem") for k in d): return [(SIGN, "certificates")]
        out = []
        for k in d:
            if k == "apex_pubkey": out.append((SIGN, k))
            elif k == "apex_payload.img":
                fx, fy = payload_files(zx, tmp), payload_files(zy, tmp)
                for f in differing(fx, fy): out += inner(f, fx[f], fy[f]) if f in fx and f in fy else [(SRC, f + ": only in one")]
            elif k == "assets/build_manifest.pb":
                p, q = [sorted(set(re.findall(rb"[a-z_]+/[A-Za-z0-9_./@+-]{4,}\.[a-z0-9]{2,8}", z.read(k)))) for z in (zx, zy)]; out.append((MADE, "digests of the same files") if p == q else (LIST, "digests of other files"))
            elif k in zx.namelist() and k in zy.namelist(): out += [(SRC if c == NONE else c, w) for c, w in inner(k, zx.read(k), zy.read(k))]
            else: out.append((SRC, k + ": only in one"))
        return out or [(SIGN, "equal without signature")]
    if x[:6] == y[:6] == b"070701" and newc(x) and newc(y):
        cx, cy = newc(x), newc(y); return [c for k in sorted(set(cx) | set(cy)) if cx.get(k) != cy.get(k) for c in (inner(k, cx[k][1], cy[k][1]) if k in cx and k in cy and cx[k][0] == cy[k][0] else [(SRC, k + ": only in one, or another mode or owner")])] or [(WORD, "order or times")]
    if x[:2] == y[:2] == b"\x1f\x8b":
        import gzip
        gone, new = gone_new(lines_of(gzip.decompress(x)), lines_of(gzip.decompress(y)))
        p, q = [{m[1] for l in ls for m in [re.search(r">(/[^<]*)</file-name>", l)] if m} for ls in (gone, new)]
        if gone + new and all(l.strip().startswith(("<file-name ", "<file-content ")) or m for l in gone + new for m in [re.match(r"[^<]*(\]\]></file-content>)?$", l)]) and not p & q and not (p and len(gone) > len(p)): return [(LIST, "licence list: %d file names gone, %d new, none with another licence" % (len(p), len(q)))]
        return [(SRC, listed(gone, new))] if gone + new else [(WORD, "line order")]
    if base == "kernel":
        kx, ky = kernel(x), kernel(y)
        if not kx or not ky: return [(NONE, "no version and configuration found in the kernel")]
        return [(KERN, "same release, compiler and configuration; the code was not compared")] if kx == ky else [(SRC, "kernel " + ", ".join(n for n, p, q in zip(("release", "compiler", "configuration"), kx, ky) if p != q))]
    if base == "precompiled_sepolicy":
        pol = near("*.cil"); return [(MADE, "compiled from .cil files with the same rules")] if pol else [(SRC, "the rules of the .cil files differ")]
    if base == "file_contexts.bin": return [(WORD, "same entries")] if texts(x) == texts(y) else [(SRC, "entries: " + "; ".join(sum(gone_new(texts(x), texts(y)), []))[:400])]
    if base == "care_map.pb":
        def parts(b): return [[(f, plain(v.decode())) for f, v in proto(m) if f != 2] for _, m in proto(b)]     # 2: the block ranges
        return [(MADE, "block ranges of the partition images, fingerprints")] if parts(x) == parts(y) else [(SRC, "care map: other partitions or properties")]
    try: x.decode(); y.decode()
    except UnicodeDecodeError: return [(NONE, detail[0] if detail else "binary")]
    gone, new = gone_new(lines_of(x), lines_of(y))
    if base.endswith("build.prop") or base in ("default.prop", "prop.default"): return property_causes(gone, new) or [(WORD, "line order")]
    if base == "misc_info.txt": return property_causes(gone, new, re.compile(r"(key_path|certificate|_keys?)$")) or [(WORD, "line order")]
    if all(re.fullmatch(rb"[0-9a-f]{64}\s*", d) for d in (x, y)): return [(MADE, "a digest")]
    if base == "apkcerts.txt":
        p, q = [{m[1]: l for l in ls for m in [re.match(r'name="([^"]+)"', l)] if m} for ls in (gone, new)]
        return ([(SIGN, "%d apps with another certificate" % len(set(p) & set(q)))] if set(p) & set(q) else []) + ([(LIST, "%d apps in one list only" % len(set(p) ^ set(q)))] if set(p) ^ set(q) else [])
    if base == "otakeys.txt" and all(l.endswith(".x509.pem") for l in gone + new): return [(SIGN, "certificates")]
    if base.endswith("mac_permissions.xml") and re.sub(rb'signature="[0-9a-f]+"', b"", x) == re.sub(rb'signature="[0-9a-f]+"', b"", y): return [(SIGN, "certificates")]
    if gone + new and all(l.startswith("disable_ublk=") for l in gone + new): return [(OTA, "disable_ublk is written when an OTA is made")]
    if base.endswith("filesystem_config.txt") and gone + new:
        p, q = [{l.split(" ")[0]: l for l in ls} for ls in (gone, new)]
        return [(SRC, listed([p[k] for k in sorted(set(p) & set(q))], [q[k] for k in sorted(set(p) & set(q))]))] if set(p) & set(q) else [(LIST, "%d paths gone, %d new, none with another owner or mode" % (len(p), len(q)))]
    if base == "build-manifest.xml":
        p, q = [{m[1]: l for l in ls for m in [re.search(r'(?:path|name)="([^"]+)"', l)] if m} for ls in ([re.sub(r'^(.*?) name="[^"]+"(.* path=)', r"\1\2", l) for l in side] for side in (gone, new))]
        return [(SRC, listed(gone, new))] if set(p) & set(q) else [(LIST, "in one list only: " + ", ".join(sorted(set(p) | set(q)))[:400])]
    if name.endswith(".cil"):
        p, q = policy(x), policy(y); return [(WORD, "the rules are equal")] if p == q else [(SRC, listed(sorted(map(str, p - q)), sorted(map(str, q - p))))]
    if base.endswith("_contexts"):
        p, q = contexts(x), contexts(y); return [(WORD, "the entries are equal")] if p == q else [(SRC, listed(sorted(p - q), sorted(q - p)))]
    if not gone + new: return [(WORD, "line order")]
    if base.endswith("cmdline") and sorted(x.split()) == sorted(y.split()): return [(WORD, "same arguments")]
    return [(SRC, listed(gone, new))]
def by_weight(found):
    """The cause a file counts under, and everything that was found."""
    seen = sorted({c for c, _ in found} or {NONE}, key=WEIGHT.index)
    order = {}
    for c, w in found: order.setdefault(c, []).extend(w if isinstance(w, list) else [w])
    return seen[0], [{"cause": c, "shown": order.get(c, [])[:130]} for c in seen]
def avb_body(image):
    """The image without its AVB footer and the vbmeta before it, or None when it has none."""
    if image[-64:-60] != b"AVBf": return None
    size, offset = struct.unpack(">QQ", image[-52:-36]); return image[:size] if size <= offset <= len(image) and not image[size:offset].strip(b"\0") else None
Z = {}
def start(ref, cand, third, swap, tmp):
    Z.update(ref=zipfile.ZipFile(ref), cand=zipfile.ZipFile(cand), third=zipfile.ZipFile(third) if third else None, swap=swap, tmp=tmp)
def one(name):
    x, y = Z["ref"].read(name), Z["cand"].read(name)
    if len(x) + len(y) > 1 << 30: return {"path": name, "kind": "image", "detail": [], "cause": NONE, "causes": []}
    kind, detail = what(name, x, y, Z["swap"], Z["tmp"]); out = {"path": name, "kind": kind, "detail": detail, "sha256": [hashlib.sha256(x).hexdigest(), hashlib.sha256(y).hexdigest()]}
    if Z["third"] is not None and name in Z["third"].NameToInfo and kind not in ("signature", "build-number", "build-id"):
        t = Z["third"].read(name); out["third"] = {"toReference": what(name, x, t, Z["swap"], Z["tmp"])[0], "toCandidate": what(name, t, y, Z["swap"], Z["tmp"])[0]}
    def near(n):
        if n == "*.cil":
            names = sorted(i for i in Z["ref"].namelist() if i.endswith(".cil")); return names == sorted(i for i in Z["cand"].namelist() if i.endswith(".cil")) and all(policy(Z["ref"].read(i)) == policy(Z["cand"].read(i)) for i in names)
        return (Z["ref"].read(n), Z["cand"].read(n)) if n in Z["ref"].NameToInfo and n in Z["cand"].NameToInfo else None
    out["cause"], out["causes"] = by_weight(causes(name, x, y, Z["swap"], Z["tmp"], near))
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
        new = {n: hashlib.sha256(c.read(n)).hexdigest() for n in sorted(set(y) - set(x)) if c.getinfo(n).file_size < 1 << 30}
    with tempfile.TemporaryDirectory(dir=a.get("scratch") or None) as tmp:
        with ProcessPoolExecutor(int(a.get("jobs") or 6), mp_context=multiprocessing.get_context("fork"), initializer=start, initargs=(a["reference"], a["candidate"], a.get("third"), swap, tmp)) as pool:
            files = list(pool.map(one, [n for n in changed if n not in images], chunksize=4))
        def shown(n):
            """boot images are small enough to look inside: is it only the AVB footer, which has the fingerprint and the digest?"""
            if not n.endswith("boot.img"): return "partition image"
            with zipfile.ZipFile(a["reference"]) as r, zipfile.ZipFile(a["candidate"]) as c: p, q = avb_body(r.read(n)), avb_body(c.read(n))
            return "only the AVB footer" if p is not None and p == q else "content"
        files += [{"path": n, "kind": "image", "detail": ["built from the files compared here"], "cause": MADE, "causes": [{"cause": MADE, "shown": [shown(n)]}]} for n in images]
    record = {"schema": "awai.target-files-comparison.v1", **{k: {"file": a[k], "sha256": a[k + "Sha256"]} for k in ("reference", "candidate")}, "third": a.get("third"),
              "equal": sum(1 for n in x if y.get(n) == x[n]), "onlyInReference": sorted(set(x) - set(y)), "onlyInCandidate": sorted(set(y) - set(x)), "onlyInCandidateSha256": new, "different": files}
    text = json.dumps(record, indent=1) + "\n"
    with open(a["out"], "x") as f: f.write(text)
    kinds, reasons = {}, {}
    for f in files: kinds[f["kind"]] = kinds.get(f["kind"], 0) + 1; reasons[f["cause"]] = reasons.get(f["cause"], 0) + 1
    finish({"ok": True, "record": a["out"], "recordSha256": hashlib.sha256(text.encode()).hexdigest(), "equal": record["equal"], "onlyInReference": len(record["onlyInReference"]), "onlyInCandidate": len(record["onlyInCandidate"]), "different": len(files), "kinds": kinds, "causes": reasons})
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
        kind: "hosted", step: prelude + COMPARE_TARGET_FILES_BODY, user: "gad", timeoutMs: 1800_000,
        input: (p) => ({ reference: p.reference, referenceSha256: p.referenceSha256, candidate: p.candidate, candidateSha256: p.candidateSha256, third: p.third,
          fsckErofs: p.fsckErofs, scratch: p.scratch, out: p.out, jobs: Number(p.jobs) }),
      },
      replaces: ["zip directory listings compared in a shell on gad (AWAI-4866)"],
    },
  };
}
