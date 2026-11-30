"""Host-only process interruption tests. This format is not an Awai disk ABI."""

import fcntl
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


def pack(state):
    return hashlib.sha256(encode(state)).hexdigest().encode() + b"\n" + encode(state)


def fault(requested, reached):
    if requested == reached:
        os._exit(73)


class FixtureWriter:
    def __init__(self, directory, *, transaction_supported):
        self.directory = directory
        self.state = directory / "state"
        self.transaction_supported = transaction_supported

    def read(self):
        checksum, payload = self.state.read_bytes().split(b"\n", 1)
        if checksum != hashlib.sha256(payload).hexdigest().encode():
            raise ValueError("incomplete or corrupt fixture state")
        return json.loads(payload)

    def sync_directory(self):
        fd = os.open(self.directory, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)

    def consume(self, operation_id, generation, *, crash=None):
        if not self.transaction_supported:
            raise OSError("transaction capability unavailable")
        with (self.directory / "lock").open("a+b") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            state = self.read()
            request = {"slot": "b", "generation": generation}
            receipt = state["receipts"].get(operation_id)
            if receipt is not None:
                if receipt["request"] != request:
                    raise ValueError("operation ID reused for a different request")
                # A previous process could have exited after rename and before
                # syncing the directory. Complete that step before acknowledging.
                self.sync_directory()
                return receipt["remaining"]
            if generation != state["generation"] or state["remaining"] == 0:
                raise ValueError("stale generation or no attempts left")
            state["remaining"] -= 1
            state["receipts"][operation_id] = {
                "request": request, "remaining": state["remaining"],
            }

            payload = pack(state)
            with tempfile.NamedTemporaryFile(dir=self.directory, delete=False) as pending:
                split = len(payload) // 2
                pending.write(payload[:split])
                pending.flush()
                fault(crash, "partial-file")
                pending.write(payload[split:])
                pending.flush()
                os.fsync(pending.fileno())
                fault(crash, "before-rename")
            os.replace(pending.name, self.state)
            fault(crash, "after-rename")
            self.sync_directory()
            fault(crash, "after-sync")
            return state["remaining"]


class FileFaultTest(unittest.TestCase):
    old = {"generation": 2, "remaining": 3, "merge": "none",
           "known_successful": "a", "unknown": {"vendor": "keep"}, "receipts": {}}

    def fixture(self, path, *, supported=True):
        writer = FixtureWriter(path, transaction_supported=supported)
        with writer.state.open("wb") as initial:
            initial.write(pack(self.old))
            initial.flush()
            os.fsync(initial.fileno())
        writer.sync_directory()
        return writer

    def test_different_reopen_points(self):
        for point in ("partial-file", "before-rename", "after-rename", "after-sync"):
            with self.subTest(point=point), tempfile.TemporaryDirectory() as tmp:
                writer = self.fixture(Path(tmp))
                pid = os.fork()
                if pid == 0:
                    writer.consume("attempt-1", 2, crash=point)
                    os._exit(74)
                _, status = os.waitpid(pid, 0)
                self.assertEqual(os.waitstatus_to_exitcode(status), 73)
                reader = FixtureWriter(Path(tmp), transaction_supported=True)
                new = dict(self.old, remaining=2, receipts={
                    "attempt-1": {"request": {"slot": "b", "generation": 2}, "remaining": 2},
                })
                expected = self.old if point in ("partial-file", "before-rename") else new
                self.assertEqual(reader.read(), expected)
                self.assertEqual(reader.consume("attempt-1", 2), 2)
                self.assertEqual(reader.read(), new)
                with self.assertRaises(ValueError):
                    reader.consume("attempt-1", 3)
                self.assertEqual(reader.read(), new)

    def test_missing_capability_refuses_write(self):
        with tempfile.TemporaryDirectory() as tmp:
            writer = self.fixture(Path(tmp), supported=False)
            with self.assertRaises(OSError):
                writer.consume("attempt-1", 2)
            self.assertEqual(writer.read(), self.old)


if __name__ == "__main__":
    unittest.main()
