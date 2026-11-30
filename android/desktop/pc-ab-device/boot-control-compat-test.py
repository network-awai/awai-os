"""Synthetic compatibility contract. Never opens a disk or a TPM."""
from copy import deepcopy
from dataclasses import dataclass, field
import unittest


@dataclass
class Slot:
    generation: int
    successful: bool
    bootable: bool = True
    tries: int = 3


@dataclass
class Persist:
    active: str = "a"
    running: tuple[str, int] = ("a", 1)
    merge: str = "none"
    slots: dict = field(default_factory=lambda: {"a": Slot(1, True), "b": Slot(1, True)})
    unknown: dict = field(default_factory=lambda: {"vendor_key": "keep"})
    receipts: dict = field(default_factory=dict)


class Boundary:
    writers = frozenset({"hal", "efi", "gbl-fastboot", "recovery"})

    def __init__(self):
        self.persist = Persist()
        self.floor = 7

    def registerable(self, attached, *, same_state, misc_writer, protected_nv):
        return (self.writers == attached and same_state
                and not misc_writer and protected_nv)

    def change(self, writer, operation_id, action, slot, generation, interruption=None):
        if writer not in self.writers:
            raise ValueError("independent writer")
        request = (writer, action, slot, generation)
        if operation_id in self.persist.receipts:
            if self.persist.receipts[operation_id] != request:
                raise ValueError("operation ID reused")
            return
        state = deepcopy(self.persist)
        target = state.slots[slot]
        if action == "ota":
            if (writer != "hal" or state.merge != "none"
                    or slot == state.running[0] or generation <= target.generation):
                raise ValueError("invalid OTA activation")
            state.slots[slot] = Slot(generation, False)
            state.active = slot
        else:
            if generation != target.generation:
                raise ValueError("stale generation")
            if action in {"reselect", "restore", "explicit"}:
                if state.merge != "none" or (action == "restore" and not target.successful):
                    raise ValueError("slot change forbidden")
                if action == "explicit":
                    target.successful = False
                target.bootable, target.tries = True, 3
                state.active = slot
            elif action == "attempt":
                if slot != state.active or not target.bootable or not target.tries:
                    raise ValueError("slot cannot be attempted")
                target.tries -= 1
                state.running = (slot, generation)
            elif action == "success":
                if writer != "hal" or (slot, generation) != state.running:
                    raise ValueError("success must acknowledge the running generation")
                target.successful, target.bootable, target.tries = True, True, 3
            else:
                raise ValueError("unknown action")
        state.receipts[operation_id] = request
        if interruption == "before":
            raise InterruptedError
        # The model assumes one atomic commit of state and receipt.
        self.persist = state
        if interruption == "after":
            raise InterruptedError

    def advance(self, slot, generation, value, *, verified, locked):
        target = self.persist.slots[slot]
        if (not verified or not locked or not target.successful
                or self.persist.running != (slot, generation)
                or target.generation != generation or value < self.floor):
            return False
        self.floor = value
        return True


class CompatibilityTest(unittest.TestCase):
    def test_selection_and_recovery(self):
        b = Boundary()
        b.change("hal", 1, "reselect", "a", 1)
        self.assertTrue(b.persist.slots["a"].successful)
        b.change("hal", 2, "ota", "b", 2)
        self.assertFalse(b.persist.slots["b"].successful)
        b.change("efi", 3, "attempt", "b", 2)
        self.assertFalse(b.advance("b", 2, 9, verified=True, locked=True))
        self.assertEqual(b.floor, 7)
        b.change("efi", 4, "restore", "a", 1)
        self.assertTrue(b.persist.slots["a"].successful)
        b.change("gbl-fastboot", 5, "explicit", "a", 1)
        self.assertFalse(b.persist.slots["a"].successful)
        self.assertEqual(b.persist.unknown, {"vendor_key": "keep"})

    def test_success_and_nv_are_bound_to_generation(self):
        b = Boundary()
        b.change("hal", 1, "ota", "b", 2)
        with self.assertRaises(ValueError):
            b.change("hal", 2, "success", "b", 2)
        b.change("efi", 3, "attempt", "b", 2)
        with self.assertRaises(ValueError):
            b.change("hal", 4, "success", "b", 1)
        b.change("hal", 5, "success", "b", 2)
        self.assertFalse(b.advance("b", 2, 9, verified=False, locked=True))
        self.assertTrue(b.advance("b", 2, 9, verified=True, locked=True))

    def test_merge_and_writer_boundary(self):
        b = Boundary()
        args = dict(same_state=True, misc_writer=False, protected_nv=True)
        self.assertTrue(b.registerable(b.writers, **args))
        self.assertFalse(b.registerable(b.writers, same_state=False, misc_writer=False, protected_nv=True))
        self.assertFalse(b.registerable(b.writers - {"recovery"}, **args))
        self.assertFalse(b.registerable(b.writers, same_state=True, misc_writer=True, protected_nv=True))
        self.assertFalse(b.registerable(b.writers, same_state=True, misc_writer=False, protected_nv=False))
        b.persist.merge = "merging"
        before = deepcopy(b.persist)
        with self.assertRaises(ValueError):
            b.change("recovery", 1, "restore", "a", 1)
        self.assertEqual(b.persist, before)
        b.persist.merge = "none"
        with self.assertRaises(ValueError):
            b.change("hal", 2, "ota", "b", 1)

    def test_all_writers_retry_without_replay(self):
        for writer in Boundary.writers:
            b = Boundary()
            old = deepcopy(b.persist)
            with self.assertRaises(InterruptedError):
                b.change(writer, 1, "reselect", "b", 1, interruption="before")
            self.assertEqual(b.persist, old)
            with self.assertRaises(InterruptedError):
                b.change(writer, 1, "reselect", "b", 1, interruption="after")
            new = deepcopy(b.persist)
            b.change(writer, 1, "reselect", "b", 1)
            self.assertEqual(b.persist, new)
            with self.assertRaises(ValueError):
                b.change(writer, 1, "explicit", "b", 1)
        b.change("efi", 2, "attempt", "b", 1)
        b.change("efi", 2, "attempt", "b", 1)
        self.assertEqual(b.persist.slots["b"].tries, 2)


if __name__ == "__main__":
    unittest.main()
