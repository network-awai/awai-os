// Part of compare-target-files (AWAI-4878). Another output directory gives longer or shorter paths in the strings of a library, and the
// linker then places everything behind them elsewhere: thousands of instructions differ, and the code is the same. This compares two
// arm64 ELF files instruction by instruction and follows each address that changed. It does not judge by size or by section name.

/** Python; needs scrub() of the comparison and struct, re. */
export const MOVED_CODE_PY = String.raw`def moved(x, y, swap):
    """([what differs between two arm64 ELF files besides the output directory in their strings and the places that this moves], addresses not followed).
    An address counts as equal when it leads to the same thing: same function and offset, same bytes, or the same text without the output directory."""
    import bisect, lzma
    from collections import Counter
    def load(d):
        off, = struct.unpack_from("<Q", d, 40); size, n, strings = struct.unpack_from("<HHH", d, 58)
        s = [struct.unpack_from("<IIQQQQIIQQ", d, off + i * size) for i in range(n)]
        def name(h): at = s[strings][4] + h[0]; return d[at:d.index(b"\0", at)].decode("latin1")
        return [(name(h), h[1], h[2], h[3], b"" if h[1] == 8 else d[h[4]:h[4] + h[5]], h[5], h[6]) for h in s]
    text = lambda b: scrub(b.decode("latin1"), swap)
    def table(s):
        """Symbols without the parts of a name that are a hash of the source path, and the places of the linker's stubs (their number depends on the layout)."""
        names, stubs = [], []
        for k in s:
            for t in ([s] if k is s[0] else []) + ([load(lzma.decompress(k[4]))] if k[0] == ".gnu_debugdata" else []):
                for h in t:
                    if h[1] not in (2, 11): continue
                    strings = t[h[6]][4]
                    for at, info, other, section, value, size in struct.iter_unpack("<IBBHQQ", h[4]):
                        n = strings[at:strings.index(b"\0", at)]
                        if n.startswith(b"__CortexA53843419_"): stubs.append(value); continue
                        names.append((h[0],) + (("rust_metadata", re.sub(rb"_[0-9a-f]+$", b"", n)) if n.startswith(b"rust_metadata_") else (re.sub(rb"\.(llvm|__uniq)\.\d+", b"", n), info, other, size)))
        return Counter(names), sorted(set(stubs))
    sx, sy = load(x), load(y); paths = [re.search(rb"(?<![a-z0-9_])out[a-z0-9_]*(?=/soong/)", d) for d in (x, y)]; longer = len(paths[1][0]) - len(paths[0][0]) if all(paths) else 0
    if [s[:3] for s in sx] != [s[:3] for s in sy]: return ["other sections"], 0
    (nx, tx), (ny, ty) = table(sx), table(sy)
    if nx != ny: return ["symbols: " + ", ".join(sorted({str(k[1])[:80] for k in (nx - ny) + (ny - nx)})[:6])], 0
    where = lambda s, v: next((i for i, h in enumerate(s) if h[2] & 2 and h[3] <= v < h[3] + max(h[5], 1)), None)
    def back(stubs, v): n = bisect.bisect_right(stubs, v - 1); return v - 8 * n
    def same(u, v, size=0):
        """Do address u of the one file and v of the other lead to the same thing?"""
        i, j = where(sx, u), where(sy, v)
        if i is None or i != j: return False
        p, q = u - sx[i][3], v - sy[i][3]
        if sx[i][2] & 4: return back([t - sx[i][3] for t in tx if sx[i][3] <= t < sx[i][3] + sx[i][5]], p) == back([t - sy[i][3] for t in ty if sy[i][3] <= t < sy[i][3] + sy[i][5]], q)
        if p == q and not sx[i][0].startswith(".rodata"): return True
        if sx[i][1] == 8: return False
        if size: return sx[i][4][p:p + size] == sy[i][4][q:q + size]
        a1, b1 = text(sx[i][4][p:p + 400]).split("\0")[0], text(sy[i][4][q:q + 400]).split("\0")[0]
        n = min(len(a1), len(b1), 12)
        if n and a1[:n] == b1[:n] or not a1 and not b1 and sx[i][4][p:p + 16] == sy[i][4][q:q + 16]: return True
        if q and p and sx[i][4][p:p + 1] == sy[i][4][q:q + 1] == b"\0" and (sx[i][4][p - 1] or sy[i][4][q - 1]): return True              # an empty string
        if min(p, q) >= 32 and sx[i][4][p - 32:p] == sy[i][4][q - 32:q] != bytes(32): return True                                        # the end of an object
        (c, e), (d, f) = struct.unpack("<ii", (sx[i][4][p:p + 8] + bytes(8))[:8]), struct.unpack("<ii", (sy[i][4][q:q + 8] + bytes(8))[:8])
        if not p % 4 and not q % 4 and max(c, d) < 0 and min(c, d) > -65536 and same(u + c, v + d): return True      # a table of distances from itself
        return False
    def value(s, v):
        """What a load from .got gives: the linker replaces it by the address itself where that is near."""
        i = where(s, v); return struct.unpack_from("<Q", s[i][4], v - s[i][3])[0] if i is not None and s[i][0] == ".got" else v
    def rodata(b):
        """Its characters without the output directory; distances (negative 32-bit numbers) and the order are the linker's."""
        n = len(b) // 4 * 4; return Counter(text(b"".join(b[i:i + 4] for i in range(0, n, 4) if b[i + 2:i + 4] != b"\xff\xff") + b[n:]).replace("\0", ""))
    bad = []
    signed = lambda v, n: v - (1 << n) if v >> (n - 1) & 1 else v
    def kind(w):
        if w & 0x1f000000 == 0x10000000: return "adrp" if w >> 31 else "adr"
        if w & 0x7f800000 == 0x11000000: return "add"
        if w & 0x3b000000 == 0x39000000: return "mem"
        if w & 0x3b000000 == 0x18000000: return "literal"
        if w & 0x7c000000 == 0x14000000: return "b"
        if w & 0xff000000 == 0x54000000 or w & 0x7e000000 == 0x34000000: return "b19"
        if w & 0x7e000000 == 0x36000000: return "b14"
        return ""
    KEEP = {"adrp": 0x9f00001f, "adr": 0x9f00001f, "add": 0xffc003ff, "mem": 0xffc003ff, "literal": 0xff00001f, "b": 0xfc000000, "b19": 0xff00001f, "b14": 0xfff8001f}
    def offset(w, k, pc):
        if k in ("adr", "adrp"): v = signed((w >> 5 & 0x7ffff) << 2 | w >> 29 & 3, 21); return pc + v if k == "adr" else (pc & ~0xfff) + (v << 12)
        if k == "b": return pc + 4 * signed(w & 0x3ffffff, 26)
        if k == "b14": return pc + 4 * signed(w >> 5 & 0x3fff, 14)
        return pc + 4 * signed(w >> 5 & 0x7ffff, 19)
    def low(w, k):
        n = w >> 10 & 0xfff
        if k == "add": return n << (12 if w >> 22 & 1 else 0)
        return n << (4 if w >> 26 & 1 and w >> 23 & 1 and not w >> 30 else w >> 30)
    def size(w): return 1 << (4 if w >> 26 & 1 and w >> 23 & 1 and not w >> 30 else w >> 30)
    def code(h, k):
        """Instructions with their address, without the stubs; a branch to a stub is the instruction that the stub holds."""
        out = []
        for s, stubs in ((h, tx), (k, ty)):
            words = [w for w, in struct.iter_unpack("<I", s[4][:len(s[4]) // 4 * 4])]; skip = {(t - s[3]) // 4 + n for t in stubs if s[3] <= t < s[3] + s[5] for n in (0, 1)}
            for t in stubs:
                if not s[3] <= t < s[3] + s[5]: continue
                at = (t - s[3]) // 4; home = at + 1 + signed(words[at + 1] & 0x3ffffff, 26) - 1
                if 0 <= home < len(words) and kind(words[home]) == "b": words[home] = words[at]
            out.append([(w, s[3] + 4 * i) for i, w in enumerate(words) if i not in skip])
        return out
    unresolved = 0
    for i, (h, k) in enumerate(zip(sx, sy)):
        name, a1, b1 = h[0], h[4], k[4]
        if a1 == b1 and h[3] == k[3]: continue
        if name in (".note.gnu.build-id", ".gnu_debugdata", ".strtab", ".shstrtab", ".symtab", ".dynsym", ".gnu_debuglink", ".eh_frame_hdr") : continue    # symbols: compared above; the index of .eh_frame
        if h[2] & 4:
            p, q = code(h, k)
            if len(p) != len(q): bad.append("%s: %d and %d instructions" % (name, len(p), len(q))); continue
            wrong = []
            for n in range(len(p)):
                (u, pu), (v, pv) = p[n], q[n]
                if u == v and kind(u) not in ("adr", "adrp", "literal", "b"): continue
                ku, kv = kind(u), kind(v)
                if ku == kv == "": wrong.append((n, u, v)); continue
                # the linker writes adrp+add as nop+adr where the target is near
                if {ku, kv} == {"add", "mem"} and kind(p[n - 1][0]) == kind(q[n - 1][0]) == "adrp" and same(*[value(s, offset(seq[n - 1][0], "adrp", seq[n - 1][1]) + low(w, c)) for s, w, c, seq in ((sx, u, ku, p), (sy, v, kv, q))]): continue
                if ku != kv or u & KEEP[ku] != v & KEEP[ku]:
                    if {ku, kv} <= {"adrp", "add", "mem", "adr", ""} and (0xd503201f in (u, v) or 0xd503201f in (p[n - 1][0], q[n - 1][0])):
                        if 0xd503201f in (u, v): continue
                        ends = []
                        for w, c, seq in ((u, ku, p), (v, kv, q)): ends.append(offset(w, "adr", seq[n][1]) if c == "adr" else offset(seq[n - 1][0], "adrp", seq[n - 1][1]) + low(w, c) if c in ("add", "mem") and kind(seq[n - 1][0]) == "adrp" else -1)
                        if same(value(sx, ends[0]), value(sy, ends[1])): continue
                    wrong.append((n, u, v)); continue
                if ku in ("adr", "b", "literal", "b19", "b14"):
                    if u == v and where(sx, offset(u, ku, pu)) is None and where(sy, offset(v, kv, pv)) is None: continue       # data between functions
                    if not same(offset(u, ku, pu), offset(v, kv, pv)): wrong.append((n, u, v))
                elif ku in ("add", "mem"):
                    r = u >> 5 & 31
                    for m in range(n - 1, max(-1, n - 600), -1):
                        if kind(p[m][0]) == "adrp" and p[m][0] & 31 == r and kind(q[m][0]) == "adrp" and q[m][0] & 31 == r:
                            if not same(offset(p[m][0], "adrp", p[m][1]) + low(u, ku), offset(q[m][0], "adrp", q[m][1]) + low(v, kv), size(u) if ku == "mem" else 0): wrong.append((n, u, v))
                            break
                        if p[m][0] & 31 == r and kind(p[m][0]) in ("", "add", "adr") and p[m][0] & 0x3b000000 != 0x38000000: unresolved += 1; break
                    else: unresolved += 1
            if wrong: bad.append("%s: %d instructions" % (name, len(wrong)))
        elif name.startswith(".rodata"):
            p, q = rodata(a1), rodata(b1)
            if p != q: bad.append("%s: %d characters" % (name, sum(((p - q) + (q - p)).values())))
        elif name == ".eh_frame":
            def frames(s):
                out, i, d = [], 0, s[4]
                while i + 4 <= len(d):
                    n, = struct.unpack_from("<I", d, i)
                    if not n: break
                    body = d[i + 8:i + 4 + n]; cie, = struct.unpack_from("<I", d, i + 4)
                    if cie: start = s[3] + i + 8 + struct.unpack_from("<i", body)[0]; out.append((start, body[4:8], body[8:]))
                    else: out.append((None, body))
                    i += 4 + n
                return out
            def personality(u, v):
                d = [n for n in range(min(len(u), len(v))) if u[n] != v[n]]; return len(u) == len(v) and d[-1] - d[0] < 4      # its address, relative to the place
            p, q = frames(h), frames(k)
            wrong = len(p) != len(q) and "%d and %d" % (len(p), len(q)) or sum(1 for u, v in zip(p, q) if u[1:] != v[1:] and (u[0] is None and not personality(u[1], v[1]) or u[0] is not None and ( len(u[2]) < 5 or u[2][:1] != v[2][:1] or u[2][5:] != v[2][5:])) or u[0] is not None and not same(u[0], v[0]))
            if wrong: bad.append(".eh_frame: %s" % wrong)
        elif len(a1) == len(b1):
            if a1 == b1 and name not in (".data", ".data.rel.ro", ".got", ".got.plt", ".init_array", ".fini_array"): continue
            p, q = [struct.unpack("<%dQ" % (len(b) // 8), b[:len(b) // 8 * 8]) for b in (a1, b1)]; wrong = []
            for n, (u, v) in enumerate(zip(p, q)):
                if u == v or same(u, v): continue
                if n and v - u == longer and same(p[n - 1], q[n - 1]): continue        # Rust keeps the length of a path next to its address
                wrong.append((n, u, v))
            if a1[len(p) * 8:] != b1[len(p) * 8:]: wrong.append("end")
            if wrong: bad.append("%s: %d of %d values" % (name, len(wrong), len(p)))
        else: bad.append("%s: %d and %d bytes" % (name, len(a1), len(b1)))
    return bad, unresolved
def newc(b):
    """Entries of an uncompressed cpio archive (initrd): name -> (mode, owner, data)."""
    i, out = 0, {}
    while b[i:i + 6] == b"070701":
        h = [int(b[i + 6 + 8 * k:i + 14 + 8 * k], 16) for k in range(13)]; n = b[i + 110:i + 109 + h[11]].decode("latin1"); at = i + 110 + h[11] + 3 & ~3
        if n == "TRAILER!!!": return out if not b[at:].strip(b"\0") else None
        out[n] = (h[1:4], b[at:at + h[6]]); i = at + h[6] + 3 & ~3
    return None
`;
