#!/usr/bin/env python3
"""Optional lz4 launcher for an independently verified Android ramdisk."""
import hashlib
import os
import re
import sys
import tempfile
from pathlib import Path

RAMDISK_ARGS = ["-l", "-12", "--favor-decSpeed"]
CHUNK = 1024 * 1024
MAX_CACHE_BYTES = 128 * CHUNK


def exec_lz4(real_lz4, args):
    os.execv(real_lz4, [real_lz4, *args])


def main():
    args = sys.argv[1:]
    real_lz4 = os.environ["AWAI_LZ4_REAL"]
    source_pin = os.environ.get("AWAI_LZ4_CPIO_SHA256", "")
    result_pin = os.environ.get("AWAI_LZ4_COMPRESSED_SHA256", "")
    cache_path = os.environ.get("AWAI_LZ4_COMPRESSED")
    if args != RAMDISK_ARGS or not cache_path or not all(
        re.fullmatch(r"[0-9a-f]{64}", pin) for pin in (source_pin, result_pin)
    ):
        exec_lz4(real_lz4, args)

    try:
        with Path(cache_path).open("rb") as cache:
            candidate = cache.read(MAX_CACHE_BYTES + 1)
    except OSError:
        exec_lz4(real_lz4, args)
    if len(candidate) > MAX_CACHE_BYTES or hashlib.sha256(candidate).hexdigest() != result_pin:
        exec_lz4(real_lz4, args)

    with tempfile.TemporaryFile() as replay:
        digest = hashlib.sha256()
        for block in iter(lambda: sys.stdin.buffer.read(CHUNK), b""):
            replay.write(block)
            digest.update(block)
        if digest.hexdigest() == source_pin:
            print("Awai lz4: reused verified ramdisk compression", file=sys.stderr)
            sys.stdout.buffer.write(candidate)
            sys.stdout.buffer.flush()
            return

        # Releasetools may issue the same arguments for the boot ramdisk.
        # Send the original input from byte zero on every cache miss.
        replay.seek(0)
        os.dup2(replay.fileno(), sys.stdin.fileno())
        exec_lz4(real_lz4, args)


if __name__ == "__main__":
    main()
