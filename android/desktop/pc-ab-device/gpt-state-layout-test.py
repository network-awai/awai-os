"""Synthetic GPT admission checks. This fixture allocates no product GUID or space."""

from dataclasses import dataclass, replace
import json
import hashlib
import os
from pathlib import Path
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


def fixture_contract():
    data = json.loads(Path(__file__).with_name("gpt-state-layout-fixture.json").read_text())
    data["disk"] = uuid.UUID(data["disk"])
    for role in ("esp", "state"):
        part = data[role]
        data[role] = Partition(
            uuid.UUID(part["kind"]), uuid.UUID(part["identifier"]), part["start"], part["end"],
        )
    return Contract(**data)


FIXTURE = fixture_contract()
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
        with self.assertRaises(ValueError):
            self.check(self.parts, blocks=(512, 512))
        for contract in (replace(FIXTURE, abi=2), replace(FIXTURE, disk=uuid.UUID(int=4))):
            with self.assertRaises(ValueError):
                self.check(self.parts, contract=contract)
        unaligned = replace(FIXTURE.state, start=4097)
        with self.assertRaisesRegex(ValueError, "aligned"):
            self.check((FIXTURE.esp, unaligned), contract=replace(FIXTURE, state=unaligned))


class SyntheticRecords:
    """Two data/commit pairs. Sync order is exercised on host files only."""

    def __init__(self, disk):
        self.disk = disk
        part = admit(disk, FIXTURE, (512, 4096))
        self.start = part.start * FIXTURE.logical
        self.block = FIXTURE.physical
        if self.start + 4 * self.block > (part.end + 1) * FIXTURE.logical:
            raise ValueError("records exceed state partition")

    def at(self, slot, marker):
        return self.start + (2 * slot + int(marker)) * self.block

    def write(self, payload, offset, short=False):
        self.disk.seek(offset)
        self.disk.write(payload[:len(payload) // 2] if short else payload)
        self.disk.flush()
        os.fsync(self.disk.fileno())

    def read_slot(self, slot):
        self.disk.seek(self.at(slot, False))
        data, marker = self.disk.read(self.block), self.disk.read(self.block)
        if marker != self.marker(data):
            return None
        try:
            result = json.loads(data.rstrip(bytes(1)))
        except (ValueError, UnicodeError):
            return None
        if (not isinstance(result, dict) or type(result.get("generation")) is not int
                or result["generation"] < 1 or result.get("abi") != FIXTURE.abi):
            return None
        return result

    def marker(self, data):
        # Put an identical stamp at both ends so the fault harness can detect
        # a prefix-only marker write even over an initially empty record.
        stamp = b"AWAI-TEST-COMMIT" + hashlib.sha256(data).digest()
        return stamp + bytes(self.block - 2 * len(stamp)) + stamp

    def latest(self):
        records = [(value["generation"], slot, value)
                   for slot in range(2) if (value := self.read_slot(slot)) is not None]
        if not records:
            raise ValueError("no committed generation")
        if len(records) == 2 and records[0][0] == records[1][0] and records[0][2] != records[1][2]:
            raise ValueError("conflicting committed generation")
        return max(records, key=lambda item: item[:2])

    def install(self, slot, state, fault=None):
        data = json.dumps(state, sort_keys=True).encode()
        if len(data) > self.block:
            raise ValueError("record too large")
        data = data.ljust(self.block, bytes(1))
        self.write(data, self.at(slot, False), short=fault == "short-data")
        if fault in ("short-data", "after-data"):
            raise InterruptedError
        self.write(self.marker(data), self.at(slot, True), short=fault == "short-marker")
        if fault in ("short-marker", "lost-response"):
            raise InterruptedError

    def consume(self, operation, expected_generation, fault=None):
        generation, slot, state = self.latest()
        if operation in state["receipts"]:
            original, result = state["receipts"][operation]
            if original != expected_generation:
                raise ValueError("operation ID reused")
            return result
        if generation != expected_generation or state["remaining"] <= 0:
            raise ValueError("stale generation or exhausted")
        state["generation"] += 1
        state["remaining"] -= 1
        state["receipts"][operation] = [expected_generation, state["remaining"]]
        self.install(1 - slot, state, fault)
        return state["remaining"]


class RecordTest(unittest.TestCase):
    initial = {"abi": 1, "generation": 1, "remaining": 3, "receipts": {},
               "merge": "none", "successful": "a", "unknown": {"vendor": "keep"}}

    def test_faults_and_reopen(self):
        for fault in ("short-data", "after-data", "short-marker", "lost-response"):
            with self.subTest(fault=fault), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "fixture.img"
                with path.open("w+b") as disk:
                    write_fixture(disk, (FIXTURE.esp, FIXTURE.state))
                    records = SyntheticRecords(disk)
                    records.install(0, self.initial)
                    disk.seek(0)
                    before = disk.read()
                    with self.assertRaises(InterruptedError):
                        records.consume("attempt-1", 1, fault)
                with path.open("r+b") as disk:
                    records = SyntheticRecords(disk)
                    new = dict(self.initial, generation=2, remaining=2, receipts={"attempt-1": [1, 2]})
                    self.assertEqual(records.latest()[2], new if fault == "lost-response" else self.initial)
                    self.assertEqual(records.read_slot(0), self.initial)
                    self.assertEqual(records.consume("attempt-1", 1), 2)
                    self.assertEqual(records.consume("attempt-1", 1), 2)
                    with self.assertRaises(ValueError):
                        records.consume("attempt-1", 2)
                    self.assertEqual(records.latest()[2], new)
                    disk.seek(0)
                    after = disk.read()
                    start, end = records.start, (FIXTURE.state.end + 1) * FIXTURE.logical
                    self.assertEqual(after[:start], before[:start])
                    self.assertEqual(after[end:], before[end:])
                    self.assertEqual(after[start + 4 * records.block:end],
                                     before[start + 4 * records.block:end])

    def test_no_unambiguous_commit(self):
        with tempfile.TemporaryFile() as disk:
            write_fixture(disk, (FIXTURE.esp, FIXTURE.state))
            records = SyntheticRecords(disk)
            with self.assertRaisesRegex(ValueError, "no committed"):
                records.latest()
            records.install(0, self.initial)
            records.install(1, dict(self.initial, remaining=0))
            with self.assertRaisesRegex(ValueError, "conflicting"):
                records.latest()


if __name__ == "__main__":
    unittest.main()
