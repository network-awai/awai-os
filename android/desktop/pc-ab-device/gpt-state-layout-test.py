"""Synthetic GPT admission checks. This fixture allocates no product GUID or space."""

from dataclasses import dataclass
import struct
import tempfile
import unittest
import uuid
import zlib

HEADER = struct.Struct("<8sIIIIQQQQ16sQIII")
ENTRY = struct.Struct("<16s16sQQQ72s")
ESP_TYPE = uuid.UUID("c12a7328-f81f-11d2-ba4b-00a0c93ec93b")
TEST_STATE_TYPE = uuid.UUID("079da0ad-204a-4a09-a00c-d42eafda6064")


def crc(blob):
    return zlib.crc32(blob) & 0xffffffff


@dataclass(frozen=True)
class Partition:
    kind: uuid.UUID
    identifier: uuid.UUID
    start: int
    end: int  # inclusive LBA


@dataclass(frozen=True)
class Contract:
    disk: uuid.UUID
    esp: Partition
    state: Partition
    logical: int = 512
    physical: int = 4096
    alignment: int = 1024 * 1024
    abi: int = 1


FIXTURE = Contract(
    uuid.UUID(int=1),
    Partition(ESP_TYPE, uuid.UUID(int=2), 2048, 4095),
    Partition(TEST_STATE_TYPE, uuid.UUID(int=3), 4096, 6143),
)
SECTORS = 32768
ENTRIES = 128


def read_at(disk, lba, size, logical):
    disk.seek(lba * logical)
    data = disk.read(size)
    if len(data) != size:
        raise ValueError("short GPT read")
    return data


def read_table(disk, location, peer, sectors, logical):
    raw = read_at(disk, location, logical, logical)
    sig, revision, size, checksum, reserved, current, backup, first, last, disk_id, start, count, entry_size, entries_crc = HEADER.unpack_from(raw)
    if (sig != b"EFI PART" or revision != 0x10000 or size != HEADER.size or reserved
            or current != location or backup != peer or count != ENTRIES
            or entry_size != ENTRY.size):
        raise ValueError("unsupported or inconsistent GPT header")
    if crc(raw[:16] + bytes(4) + raw[20:size]) != checksum:
        raise ValueError("invalid GPT header CRC")
    span = (count * entry_size + logical - 1) // logical
    expected_start = 2 if location == 1 else sectors - 1 - span
    if start != expected_start or not 2 + span <= first <= last < sectors - 1 - span:
        raise ValueError("invalid GPT ranges")
    table = read_at(disk, start, count * entry_size, logical)
    if crc(table) != entries_crc:
        raise ValueError("invalid GPT entry CRC")
    return (first, last, uuid.UUID(bytes_le=disk_id), table)


def admit(disk, contract, observed_blocks):
    if (contract.abi != 1 or (contract.logical, contract.physical) != observed_blocks
            or contract.logical != 512 or contract.physical != 4096
            or contract.alignment != 1024 * 1024 or contract.disk.int == 0
            or contract.esp.kind != ESP_TYPE or contract.state.kind != TEST_STATE_TYPE):
        raise ValueError("unsupported fixture contract or geometry")
    disk.seek(0, 2)
    sectors, remainder = divmod(disk.tell(), contract.logical)
    if remainder or sectors < 68:
        raise ValueError("invalid image size")
    primary = read_table(disk, 1, sectors - 1, sectors, contract.logical)
    if primary != read_table(disk, sectors - 1, 1, sectors, contract.logical):
        raise ValueError("primary and backup GPT disagree")
    first, last, disk_id, table = primary
    if disk_id != contract.disk:
        raise ValueError("wrong disk identity")

    parts = []
    seen = set()
    for kind, identifier, start, end, _, _ in ENTRY.iter_unpack(table):
        if not any(kind):
            continue
        part = Partition(uuid.UUID(bytes_le=kind), uuid.UUID(bytes_le=identifier), start, end)
        if part.identifier.int == 0 or part.identifier in seen or not first <= start <= end <= last:
            raise ValueError("duplicate identity or invalid partition range")
        seen.add(part.identifier)
        parts.append(part)
    ordered = sorted(parts, key=lambda part: part.start)
    if any(left.end >= right.start for left, right in zip(ordered, ordered[1:])):
        raise ValueError("overlapping partitions")
    for required in (contract.esp, contract.state):
        if [part for part in parts if part.kind == required.kind] != [required]:
            raise ValueError("missing, duplicate or mismatched required partition")
        if any(lba * contract.logical % contract.alignment for lba in (required.start, required.end + 1)):
            raise ValueError("partition not aligned at both ends")
    return contract.state


def write_fixture(disk, parts, backup=None):
    disk.truncate(SECTORS * FIXTURE.logical)
    disk.seek(446)
    disk.write(struct.pack("<B3sB3sII", 0, bytes(3), 0xee, bytes(3), 1, SECTORS - 1))
    disk.seek(510)
    disk.write(b"\x55\xaa")
    for location, peer, start, entries in (
        (1, SECTORS - 1, 2, parts),
        (SECTORS - 1, 1, SECTORS - 33, parts if backup is None else backup),
    ):
        table = b"".join(ENTRY.pack(p.kind.bytes_le, p.identifier.bytes_le, p.start, p.end, 0, bytes(72))
                         for p in entries).ljust(ENTRIES * ENTRY.size, bytes(1))
        values = [b"EFI PART", 0x10000, HEADER.size, 0, 0, location, peer,
                  34, SECTORS - 34, FIXTURE.disk.bytes_le, start, ENTRIES, ENTRY.size, crc(table)]
        values[3] = crc(HEADER.pack(*values))
        disk.seek(location * FIXTURE.logical)
        disk.write(HEADER.pack(*values))
        disk.seek(start * FIXTURE.logical)
        disk.write(table)


class LayoutTest(unittest.TestCase):
    parts = (FIXTURE.esp, FIXTURE.state)

    def check(self, parts, *, backup=None, contract=FIXTURE, blocks=(512, 4096)):
        with tempfile.TemporaryFile() as disk:
            write_fixture(disk, parts, backup)
            return admit(disk, contract, blocks)

    def test_valid(self):
        self.assertEqual(self.check(self.parts), FIXTURE.state)

    def test_missing_duplicate_and_overlap(self):
        from dataclasses import replace
        for parts in (
            self.parts[:1],
            self.parts + (replace(FIXTURE.state, identifier=uuid.UUID(int=4), start=8192, end=10239),),
            (FIXTURE.esp, replace(FIXTURE.state, identifier=FIXTURE.esp.identifier)),
            (FIXTURE.esp, replace(FIXTURE.state, start=4095)),
        ):
            with self.subTest(parts=parts), self.assertRaises(ValueError):
                self.check(parts)

    def test_valid_crcs_but_disagreeing_copies(self):
        with self.assertRaisesRegex(ValueError, "disagree"):
            self.check(self.parts, backup=self.parts[:1])

    def test_geometry_abi_identity_and_alignment(self):
        from dataclasses import replace
        with self.assertRaises(ValueError):
            self.check(self.parts, blocks=(512, 512))
        for contract in (replace(FIXTURE, abi=2), replace(FIXTURE, disk=uuid.UUID(int=4))):
            with self.assertRaises(ValueError):
                self.check(self.parts, contract=contract)
        unaligned = replace(FIXTURE.state, start=4097)
        with self.assertRaisesRegex(ValueError, "aligned"):
            self.check((FIXTURE.esp, unaligned), contract=replace(FIXTURE, state=unaligned))


if __name__ == "__main__":
    unittest.main()
