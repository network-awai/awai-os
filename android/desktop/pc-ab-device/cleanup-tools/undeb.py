import sys, os, tarfile, lzma, io, glob

def ar_members(path):
    data = open(path, 'rb').read()
    assert data[:8] == b'!<arch>\n', 'not an ar archive'
    off = 8
    out = {}
    while off + 60 <= len(data):
        hdr = data[off:off+60]
        name = hdr[0:16].decode().strip().rstrip('/')
        size = int(hdr[48:58].decode().strip())
        body = data[off+60:off+60+size]
        out[name] = body
        off += 60 + size + (size % 2)
    return out

deb = sys.argv[1]
dest = sys.argv[2]
os.makedirs(dest, exist_ok=True)
m = ar_members(deb)
print("members:", list(m.keys()))
name = [k for k in m if k.startswith('data.tar')][0]
raw = m[name]
if name.endswith('.xz'):
    raw = lzma.decompress(raw)
    tf = tarfile.open(fileobj=io.BytesIO(raw), mode='r:')
elif name.endswith('.gz'):
    import gzip
    tf = tarfile.open(fileobj=io.BytesIO(gzip.decompress(raw)), mode='r:')
else:
    tf = tarfile.open(fileobj=io.BytesIO(raw), mode='r:')
found = []
for mem in tf.getmembers():
    if mem.name.lower().endswith('.efi'):
        found.append((mem.name, mem.size))
        target = os.path.join(dest, os.path.basename(mem.name))
        with open(target, 'wb') as f:
            f.write(tf.extractfile(mem).read())
for n, s in found:
    print("efi:", n, s)
if not found:
    print("no efi members")
