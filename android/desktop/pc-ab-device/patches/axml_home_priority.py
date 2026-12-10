#!/usr/bin/env python3
"""AWAI-4357: add android:priority="-1" to every HOME intent-filter of a compiled
AndroidManifest.xml (binary XML). Equivalent of launcher3-home-priority-fallback.patch
applied to an already-built APK; dex and resources.arsc are untouched.

usage: axml_home_priority.py IN_MANIFEST OUT_MANIFEST
"""
import struct
import sys

PRIORITY_RES_ID = 0x0101001C
ANDROID_NS = "http://schemas.android.com/apk/res/android"
NONE = 0xFFFFFFFF
TYPE_STRING = 0x03
TYPE_INT_DEC = 0x10


def read_pool(buf, off):
    typ, hsz, size, count, scount, flags, sstart, _ = struct.unpack_from("<HHIIIIII", buf, off)
    assert typ == 0x0001
    if scount:
        raise SystemExit("string pool has styles; not supported")
    utf8 = bool(flags & 0x100)
    offs = struct.unpack_from(f"<{count}I", buf, off + hsz)
    base = off + sstart
    strings = []
    for o in offs:
        p = base + o
        if utf8:
            def ln8(p):
                n = buf[p]
                if n & 0x80:
                    return ((n & 0x7F) << 8) | buf[p + 1], p + 2
                return n, p + 1
            _, p = ln8(p)
            blen, p = ln8(p)
            strings.append(buf[p:p + blen].decode("utf-8"))
        else:
            n = struct.unpack_from("<H", buf, p)[0]
            p += 2
            if n & 0x8000:
                n = ((n & 0x7FFF) << 16) | struct.unpack_from("<H", buf, p)[0]
                p += 2
            strings.append(buf[p:p + 2 * n].decode("utf-16-le"))
    return strings, flags, size


def write_pool(strings, flags):
    utf8 = bool(flags & 0x100)
    data = bytearray()
    offs = []
    for s in strings:
        offs.append(len(data))
        if utf8:
            b = s.encode("utf-8")
            for n in (len(s), len(b)):
                if n > 0x7F:
                    data += bytes([0x80 | (n >> 8), n & 0xFF])
                else:
                    data.append(n)
            data += b + b"\0"
        else:
            b = s.encode("utf-16-le")
            n = len(b) // 2
            if n > 0x7FFF:
                data += struct.pack("<HH", 0x8000 | (n >> 16), n & 0xFFFF)
            else:
                data += struct.pack("<H", n)
            data += b + b"\0\0"
    while len(data) % 4:
        data.append(0)
    hsz = 28
    sstart = hsz + 4 * len(strings)
    size = sstart + len(data)
    return struct.pack("<HHIIIIII", 0x0001, hsz, size, len(strings), 0, flags & ~0x1, sstart, 0) + \
        struct.pack(f"<{len(strings)}I", *offs) + bytes(data)


def main(src, dst):
    buf = open(src, "rb").read()
    typ, hsz, total = struct.unpack_from("<HHI", buf, 0)
    assert typ == 0x0003 and total == len(buf)
    off = hsz
    strings, flags, psize = read_pool(buf, off)
    off += psize
    rtyp, rhsz, rsize = struct.unpack_from("<HHI", buf, off)
    assert rtyp == 0x0180
    resmap = list(struct.unpack_from(f"<{(rsize - rhsz) // 4}I", buf, off + rhsz))
    off += rsize
    nodes_start = off

    if PRIORITY_RES_ID in resmap:
        pidx = resmap.index(PRIORITY_RES_ID)
        shift_from = None
    else:
        pidx = len(resmap)
        strings.insert(pidx, "priority")
        resmap.append(PRIORITY_RES_ID)
        shift_from = pidx

    def ref(i):
        if i == NONE or shift_from is None or i < shift_from:
            return i
        return i + 1

    ns_idx = strings.index(ANDROID_NS)
    home_idx = strings.index("android.intent.category.HOME")
    name_idx = resmap.index(0x01010003)  # android:name

    # First pass: parse nodes (indices already remapped).
    nodes = []
    p = nodes_start
    while p < len(buf):
        t, nh, ns = struct.unpack_from("<HHI", buf, p)
        line, comment = struct.unpack_from("<II", buf, p + 8)
        body = buf[p + nh:p + ns]
        node = {"type": t, "hsz": nh, "line": line, "comment": ref(comment)}
        if t in (0x0100, 0x0101):
            a, b = struct.unpack_from("<II", body, 0)
            node["ext"] = (ref(a), ref(b))
        elif t == 0x0102:
            ens, ename, astart, asize, acount, idi, cli, sti = struct.unpack_from("<IIHHHHHH", body, 0)
            assert astart == 20 and asize == 20
            attrs = []
            for k in range(acount):
                ans, aname, raw, vsz, r0, dt, data = struct.unpack_from("<IIIHBBI", body, 20 + 20 * k)
                if dt == TYPE_STRING:
                    data = ref(data)
                attrs.append([ref(ans), ref(aname), ref(raw), vsz, r0, dt, data])
            node.update(ns=ref(ens), name=ref(ename), attrs=attrs, idi=idi, cli=cli, sti=sti)
        elif t == 0x0103:
            a, b = struct.unpack_from("<II", body, 0)
            node["ext"] = (ref(a), ref(b))
        elif t == 0x0104:
            d, vsz, r0, dt, data = struct.unpack_from("<IHBBI", body, 0)
            if dt == TYPE_STRING:
                data = ref(data)
            node["ext"] = (ref(d), vsz, r0, dt, data)
        else:
            raise SystemExit(f"unknown node type {t:#x}")
        nodes.append(node)
        p += ns

    # ns_idx and home_idx were looked up after the insertion: already final indices.
    assert strings[ns_idx] == ANDROID_NS and strings[home_idx] == "android.intent.category.HOME"

    # Find intent-filters containing <category android:name="...HOME"/>.
    stack, patched = [], 0
    for n in nodes:
        if n["type"] == 0x0102:
            stack.append(n)
            if strings[n["name"]] == "category" and any(a[1] == name_idx and a[2] == home_idx for a in n["attrs"]):
                f = stack[-2]
                assert strings[f["name"]] == "intent-filter"
                f["home"] = True
        elif n["type"] == 0x0103:
            stack.pop()
    for n in nodes:
        if n.get("home"):
            if any(a[1] == pidx for a in n["attrs"]):
                raise SystemExit("HOME intent-filter already has a priority")
            new = [ns_idx, pidx, NONE, 8, 0, TYPE_INT_DEC, 0xFFFFFFFF]
            ids = [resmap[a[1]] if a[1] < len(resmap) else 0xFFFFFFFF for a in n["attrs"]]
            pos = sum(1 for r in ids if r < PRIORITY_RES_ID)
            n["attrs"].insert(pos, new)
            for key in ("idi", "cli", "sti"):
                if n[key] and n[key] > pos:
                    n[key] += 1
            patched += 1
    if not patched:
        raise SystemExit("no HOME intent-filter found")

    out = bytearray()
    for n in nodes:
        t = n["type"]
        if t in (0x0100, 0x0101, 0x0103):
            body = struct.pack("<II", *n["ext"])
        elif t == 0x0102:
            body = struct.pack("<IIHHHHHH", n["ns"], n["name"], 20, 20, len(n["attrs"]), n["idi"], n["cli"], n["sti"])
            for a in n["attrs"]:
                body += struct.pack("<IIIHBBI", *a)
        else:
            body = struct.pack("<IHBBI", *n["ext"])
        out += struct.pack("<HHIII", t, 16, 16 + len(body), n["line"], n["comment"]) + body
    pool = write_pool(strings, flags)
    rmap = struct.pack("<HHI", 0x0180, 8, 8 + 4 * len(resmap)) + struct.pack(f"<{len(resmap)}I", *resmap)
    body = pool + rmap + bytes(out)
    open(dst, "wb").write(struct.pack("<HHI", 0x0003, 8, 8 + len(body)) + body)
    print(f"patched {patched} HOME intent-filter(s); priority string index {pidx}; inserted={shift_from is not None}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
