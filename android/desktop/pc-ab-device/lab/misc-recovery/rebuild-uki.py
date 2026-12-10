"""Replace the last PE section (.initrd) of an unsigned UKI. Usage: rebuild-uki.py BASE.efi INITRD OUT.efi"""
import struct, sys
base, initrd, out = sys.argv[1:]
d = bytearray(open(base, "rb").read()); new = open(initrd, "rb").read()
pe = struct.unpack_from("<I", d, 0x3c)[0]; assert d[pe:pe+4] == b"PE\0\0"
n = struct.unpack_from("<H", d, pe + 6)[0]; opt = struct.unpack_from("<H", d, pe + 20)[0]
assert struct.unpack_from("<H", d, pe + 24)[0] == 0x20b
file_align, sect_align = struct.unpack_from("<I", d, pe + 24 + 36)[0], struct.unpack_from("<I", d, pe + 24 + 32)[0]
entry = pe + 24 + opt + 40 * (n - 1)
name, vsize, va, rsize, rptr = struct.unpack_from("<8sIIII", d, entry)
assert name.rstrip(b"\0") == b".initrd" and rptr + rsize == len(d)
# No certificate table may be present in the unsigned base.
assert struct.unpack_from("<II", d, pe + 24 + 112 + 8 * 4) == (0, 0)
pad = -len(new) % file_align
struct.pack_into("<II", d, entry + 8, len(new), va); struct.pack_into("<II", d, entry + 16, len(new) + pad, rptr)
struct.pack_into("<I", d, pe + 24 + 56, (va + len(new) + sect_align - 1) // sect_align * sect_align)
struct.pack_into("<I", d, pe + 24 + 64, 0)
open(out, "wb").write(bytes(d[:rptr]) + new + bytes(pad))
