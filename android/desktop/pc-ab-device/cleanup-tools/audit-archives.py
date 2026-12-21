import hashlib
import json
import posixpath
import sys
import tarfile
from pathlib import Path, PurePosixPath

records = json.loads(Path(sys.argv[1]).read_text())
entries = {}
directories = set()
compressed = 0
for record in records:
    source = Path(record["archive"])
    digest = hashlib.sha256()
    with source.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    assert digest.hexdigest() == record["sha256"], source
    compressed += source.stat().st_size
    with tarfile.open(source, "r:gz") as archive:
        for member in archive:
            relative = PurePosixPath(member.name)
            assert not relative.is_absolute() and ".." not in relative.parts, relative
            name = PurePosixPath(record["prefix"]) / relative
            directories.update(p for p in name.parents if p != PurePosixPath("."))
            if member.isdir():
                directories.add(name)
                continue
            assert name not in entries, name
            if member.issym():
                target = PurePosixPath(posixpath.normpath(posixpath.join(str(name.parent), member.linkname)))
                assert not target.is_absolute() and ".." not in target.parts, (name, target)
                entries[name] = (0, target)
            else:
                assert member.isreg(), name
                entries[name] = (member.size, None)

assert not directories.intersection(entries)
for name, (_, target) in entries.items():
    visited = {name}
    while target is not None and target not in directories:
        assert target in entries and target not in visited, (name, target)
        visited.add(target)
        target = entries[target][1]

regular = [size for size, target in entries.values() if target is None]
print(json.dumps({
    "archives": len(records),
    "files": len(regular),
    "directories": len(directories),
    "symlinks": len(entries) - len(regular),
    "archive_bytes": compressed,
    "content_bytes": sum(regular),
    "regular_4k_blocks_bytes": sum((size + 4095) // 4096 * 4096 for size in regular),
}, indent=2))
