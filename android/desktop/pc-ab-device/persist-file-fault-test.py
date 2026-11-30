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
    legacy_paths = frozenset({"grub", "installer", "android-hal", "recovery-hal", "misc-fastboot"})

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

    def consume(self, operation_id, generation, *, writer="efi", crash=None):
        if writer not in {"efi", "android-hal-shared", "recovery-hal-shared", "fastboot-shared"}:
            raise ValueError("legacy writer is not admitted")
        request = {"slot": "b", "generation": generation}

        def update(state):
            if (state["mode"] != "shared" or generation != state["generation"]
                    or state["remaining"] == 0):
                raise ValueError("not migrated, stale generation or no attempts left")
            state["remaining"] -= 1
            return state["remaining"]

        return self.transact(operation_id, request, update, crash)

    def migrate(self, operation_id, baseline_sha, blocked_paths, *, crash=None):
        if blocked_paths != self.legacy_paths:
            raise ValueError("legacy writer isolation incomplete")
        request = {"cutover": baseline_sha}

        def update(state):
            if (state["mode"] != "legacy"
                    or hashlib.sha256(pack(state)).hexdigest() != baseline_sha):
                raise ValueError("stale or already migrated baseline")
            state["mode"] = "shared"
            return state["remaining"]

        return self.transact(operation_id, request, update, crash)

    def ota_pending(self, operation_id, request, *, writer, verified_digest, crash=None):
        self.ota_authorize(writer, request, verified_digest)

        def update(state):
            self.ota_check_baseline(state, request)
            if state["pending"] is not None:
                raise ValueError("another operation is pending")
            state["pending"] = {"id": operation_id, "request": request}
            return state["remaining"]

        return self.transact("pending:" + operation_id, request, update, crash)

    def ota_activate(self, slot, operation_id, request, *, writer, verified_digest, crash=None):
        self.ota_authorize(writer, request, verified_digest)
        if slot != request["target"][0]:
            raise ValueError("slot-only HAL argument does not match authenticated intent")

        def update(state):
            self.ota_check_baseline(state, request)
            if state["pending"] != {"id": operation_id, "request": request}:
                raise ValueError("no matching pending operation")
            state["active"] = slot
            state["remaining"] = 3
            state["generation"] += 1
            state["activation_count"] += 1
            state["pending"] = None
            return state["remaining"]

        return self.transact("activate:" + operation_id, request, update, crash)

    @staticmethod
    def ota_authorize(writer, request, verified_digest):
        if (writer not in {"normal-ota", "recovery"} or not verified_digest
                or verified_digest != request["digest"]):
            raise ValueError("unverified update or writer")

    @staticmethod
    def ota_check_baseline(state, request):
        if (state["mode"] != "shared" or state["merge"] != "none"
                or state["media"] != request["media"]
                or state["generation"] != request["expected"]
                or state["running"] != request["source"]
                or state["prepared"] != request["target"]
                or request["source"][0] == request["target"][0]):
            raise ValueError("stale or mismatched activation baseline")

    def transact(self, operation_id, request, update, crash):
        if not self.transaction_supported:
            raise OSError("transaction capability unavailable")
        with (self.directory / "lock").open("a+b") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            state = self.read()
            receipt = state["receipts"].get(operation_id)
            if receipt is not None:
                if receipt["request"] != request:
                    raise ValueError("operation ID reused for a different request")
                # A previous process could have exited after rename and before
                # syncing the directory. Complete that step before acknowledging.
                self.sync_directory()
                return receipt["remaining"]
            remaining = update(state)
            state["receipts"][operation_id] = {
                "request": request, "remaining": remaining,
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
            return remaining


class FileFaultTest(unittest.TestCase):
    old = {"mode": "shared", "generation": 2, "remaining": 3, "merge": "none",
           "known_successful": "a", "unknown": {"vendor": "keep"}, "receipts": {}}

    def fixture(self, path, *, supported=True, mode="shared"):
        writer = FixtureWriter(path, transaction_supported=supported)
        with writer.state.open("wb") as initial:
            initial.write(pack(dict(self.old, mode=mode)))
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

    def test_cutover_fences_legacy_writers_and_replays(self):
        for point in ("before-rename", "after-sync"):
            with self.subTest(point=point), tempfile.TemporaryDirectory() as tmp:
                writer = self.fixture(Path(tmp), mode="legacy")
                old = writer.read()
                baseline = hashlib.sha256(pack(old)).hexdigest()
                with self.assertRaises(ValueError):
                    writer.consume("attempt-1", 2)
                with self.assertRaises(ValueError):
                    writer.migrate("cutover", baseline, writer.legacy_paths - {"installer"})
                with self.assertRaises(ValueError):
                    writer.migrate("cutover", "wrong digest", writer.legacy_paths)
                self.assertEqual(writer.read(), old)

                pid = os.fork()
                if pid == 0:
                    writer.migrate("cutover", baseline, writer.legacy_paths, crash=point)
                    os._exit(74)
                _, status = os.waitpid(pid, 0)
                self.assertEqual(os.waitstatus_to_exitcode(status), 73)
                new = dict(old, mode="shared", receipts={
                    "cutover": {"request": {"cutover": baseline}, "remaining": 3},
                })
                self.assertEqual(writer.read(), old if point == "before-rename" else new)
                self.assertEqual(writer.migrate("cutover", baseline, writer.legacy_paths), 3)
                self.assertEqual(writer.read(), new)
                for legacy in writer.legacy_paths:
                    with self.assertRaises(ValueError):
                        writer.consume("attempt-1", 2, writer=legacy)
                self.assertEqual(writer.read(), new)

                self.assertEqual(writer.consume("attempt-1", 2, writer="efi"), 2)
                self.assertEqual(writer.consume("attempt-1", 2, writer="recovery-hal-shared"), 2)
                self.assertEqual(writer.read()["remaining"], 2)

    def test_ota_recovery_pending_receipt(self):
        request = {"digest": "a" * 64, "media": "fixture-disk", "expected": 2,
                   "source": ["a", 3], "target": ["b", 7]}
        for first, second in (("normal-ota", "recovery"), ("recovery", "normal-ota")):
            for stage, fault_point in (
                ("pending", "before-rename"), ("pending", "after-sync"),
                ("activate", "partial-file"), ("activate", "after-sync"),
            ):
                with self.subTest(first=first, stage=stage, fault=fault_point), tempfile.TemporaryDirectory() as tmp:
                    writer = self.fixture(Path(tmp))
                    old = dict(writer.read(), media="fixture-disk", running=["a", 3],
                               prepared=["b", 7], pending=None, active="a", activation_count=0,
                               remaining=1, rollback_floor=7, b_successful=False)
                    with writer.state.open("wb") as initial:
                        initial.write(pack(old))
                        initial.flush()
                        os.fsync(initial.fileno())
                    def prepare(actor, **kwargs):
                        return writer.ota_pending("fixed-id", request, writer=actor,
                                                  verified_digest=request["digest"], **kwargs)
                    def activate(actor, **kwargs):
                        return writer.ota_activate("b", "fixed-id", request, writer=actor,
                                                   verified_digest=request["digest"], **kwargs)
                    if stage == "activate":
                        prepare(first)
                    else:
                        with self.assertRaises(ValueError):
                            activate(first)
                    child = os.fork()
                    if child == 0:
                        (prepare if stage == "pending" else activate)(first, crash=fault_point)
                        os._exit(74)
                    _, status = os.waitpid(child, 0)
                    self.assertEqual(os.waitstatus_to_exitcode(status), 73)

                    writer = FixtureWriter(Path(tmp), transaction_supported=True)
                    reopened = writer.read()
                    if stage == "pending":
                        self.assertEqual(reopened["active"], "a")
                        self.assertEqual(reopened["pending"] is not None, fault_point == "after-sync")
                        prepare(second)
                    else:
                        self.assertEqual(reopened["active"], "b" if fault_point == "after-sync" else "a")
                    self.assertEqual(activate(second), 3)
                    self.assertEqual(activate(first), 3)
                    new = writer.read()
                    self.assertEqual((new["generation"], new["activation_count"], new["active"]),
                                     (3, 1, "b"))
                    self.assertEqual((new["rollback_floor"], new["b_successful"]), (7, False))
                    self.assertEqual(new["known_successful"], "a")
                    for changed in (dict(request, media="other"), dict(request, target=["b", 8]),
                                    dict(request, digest="b" * 64), dict(request, expected=1)):
                        with self.assertRaises(ValueError):
                            writer.ota_activate("b", "fixed-id", changed, writer=second,
                                                verified_digest=changed["digest"])
                    with self.assertRaises(ValueError):
                        writer.ota_pending("new-id", request, writer=second,
                                           verified_digest=request["digest"])
                    with self.assertRaises(ValueError):
                        writer.ota_activate("a", "fixed-id", request, writer=second,
                                            verified_digest=request["digest"])
                    self.assertEqual(writer.read(), new)

    def test_missing_capability_refuses_write(self):
        with tempfile.TemporaryDirectory() as tmp:
            writer = self.fixture(Path(tmp), supported=False)
            with self.assertRaises(OSError):
                writer.consume("attempt-1", 2)
            self.assertEqual(writer.read(), self.old)


if __name__ == "__main__":
    unittest.main()
