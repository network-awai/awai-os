"""Populate a freshly formatted FAT32 volume with one OTA ZIP."""

import hashlib
import math
import struct
import sys
from pathlib import Path


def populate(volume, source):
    byte_count = source.stat().st_size
    with volume.open("r+b") as disk:
        boot = disk.read(512)
        sector = struct.unpack_from("<H", boot, 11)[0]
        cluster_size = sector * boot[13]
        reserved = struct.unpack_from("<H", boot, 14)[0]
        table_count = boot[16]
        table_sectors = struct.unpack_from("<I", boot, 36)[0]
        root = struct.unpack_from("<I", boot, 44)[0]
        fsinfo = struct.unpack_from("<H", boot, 48)[0]
        backup_boot = struct.unpack_from("<H", boot, 50)[0]
        table_start = reserved * sector
        table_size = table_sectors * sector
        data_start = table_start + table_count * table_size
        clusters = math.ceil(byte_count / cluster_size)
        first = root + 1
        end = first + clusters
        assert sector == 512 and boot[510:] == b"\x55\xaa"
        assert table_count == 2 and root == 2 and fsinfo == 1
        assert 0 < byte_count <= 0xFFFFFFFF and end * 4 <= table_size
        assert data_start + (end - 2) * cluster_size <= volume.stat().st_size

        disk.seek(data_start)
        assert disk.read(cluster_size) == bytes(cluster_size)
        disk.seek(table_start + first * 4)
        assert disk.read(clusters * 4) == bytes(clusters * 4)
        table = bytearray(clusters * 4)
        for index in range(clusters - 1):
            struct.pack_into("<I", table, index * 4, first + index + 1)
        struct.pack_into("<I", table, len(table) - 4, 0x0FFFFFFF)
        for copy in range(table_count):
            disk.seek(table_start + copy * table_size + first * 4)
            disk.write(table)

        entry = bytearray(32)
        entry[:11] = b"UPPER   ZIP"
        entry[11] = 0x20
        struct.pack_into("<H", entry, 20, first >> 16)
        struct.pack_into("<H", entry, 26, first & 0xFFFF)
        struct.pack_into("<I", entry, 28, byte_count)
        disk.seek(data_start)
        disk.write(entry)
        disk.seek(data_start + (first - 2) * cluster_size)
        with source.open("rb") as ota:
            while block := ota.read(1024 * 1024):
                disk.write(block)
        for info_sector in (fsinfo, backup_boot + fsinfo):
            disk.seek(info_sector * sector)
            info = bytearray(disk.read(sector))
            assert struct.unpack_from("<I", info)[0] == 0x41615252
            free = struct.unpack_from("<I", info, 488)[0]
            assert free >= clusters and free < 0xFFFFFFFF
            struct.pack_into("<II", info, 488, free - clusters, end)
            disk.seek(info_sector * sector)
            disk.write(info)


def verify(media, expected_size, expected_hash):
    with media.open("rb") as disk:
        mbr = disk.read(512)
        assert mbr[510:] == b"\x55\xaa" and mbr[450] == 0x0C
        base = struct.unpack_from("<I", mbr, 454)[0] * 512
        disk.seek(base)
        boot = disk.read(512)
        sector = struct.unpack_from("<H", boot, 11)[0]
        cluster_size = sector * boot[13]
        table = base + sector * struct.unpack_from("<H", boot, 14)[0]
        data = table + boot[16] * sector * struct.unpack_from("<I", boot, 36)[0]
        root = struct.unpack_from("<I", boot, 44)[0]
        disk.seek(data + (root - 2) * cluster_size)
        entry = disk.read(32)
        assert entry[:11] == b"UPPER   ZIP"
        remaining = struct.unpack_from("<I", entry, 28)[0]
        assert remaining == expected_size
        cluster = (struct.unpack_from("<H", entry, 20)[0] << 16) | struct.unpack_from("<H", entry, 26)[0]
        digest = hashlib.sha256()
        maximum = math.ceil(remaining / cluster_size)
        for _ in range(maximum):
            assert 2 <= cluster < 0x0FFFFFF8
            disk.seek(data + (cluster - 2) * cluster_size)
            block = disk.read(min(cluster_size, remaining))
            digest.update(block)
            remaining -= len(block)
            disk.seek(table + cluster * 4)
            cluster = struct.unpack("<I", disk.read(4))[0] & 0x0FFFFFFF
        assert remaining == 0 and cluster >= 0x0FFFFFF8 and digest.hexdigest() == expected_hash
        print(f"UPPER.ZIP {expected_size} {digest.hexdigest()}")


if sys.argv[1] == "verify":
    verify(Path(sys.argv[2]), int(sys.argv[3]), sys.argv[4])
else:
    populate(Path(sys.argv[1]), Path(sys.argv[2]))
