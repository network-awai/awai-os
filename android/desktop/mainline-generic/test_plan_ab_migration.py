"""Regression tests for the read-only 7735HS A/B placement plan."""

from pathlib import Path
import runpy
import unittest
from uuid import UUID


plan = runpy.run_path(str(Path(__file__).with_name("plan-ab-migration.py")))
make_plan = plan["make_plan"]
make_userdata_label_transition = plan["make_userdata_label_transition"]
GiB = (1 << 30) // plan["SECTOR"]


def partition(number, name, start, end):
    return {"number": number, "name": name, "start": start, "end": end, "guid": f"GUID-{number}"}


class MainlineMigrationPlanTest(unittest.TestCase):
    def setUp(self):
        self.current = [
            partition(1, "EFI", 2048, 264191),
            partition(2, "awai_generic", 264192, 6555647),
            partition(3, "metadata", 6555648, 6686719),
            partition(4, "userdata", 6686720, 12978175),
        ]
        names = (
            "EFI", "super", "persist", "firmware",
            "vendor_boot_a", "vendor_boot_b", "boot_a", "boot_b", "vbmeta_a", "vbmeta_b",
        )
        self.source = [partition(number, name, number * 2048, number * 2048 + 2047)
                       for number, name in enumerate(names, 1)]

    def test_existing_partitions_are_preserved_and_new_storage_uses_separate_labels(self):
        result = make_plan(self.current, 64 * GiB - 34, self.source)
        self.assertEqual(result["preserve"], self.current)
        additions = result["additions"]
        self.assertEqual(additions[0]["start"], self.current[-1]["end"] + 1)
        self.assertTrue(all(part["start"] % 2048 == 0 for part in additions))
        labels = {part["name"]: part for part in additions}
        self.assertTrue({"metadata", "userdata"}.isdisjoint(labels))
        self.assertEqual(labels["awai_ab_metadata"]["end"] - labels["awai_ab_metadata"]["start"] + 1,
                         self.current[2]["end"] - self.current[2]["start"] + 1)
        self.assertEqual(labels["awai_ab_userdata"]["end"] - labels["awai_ab_userdata"]["start"] + 1,
                         16 * GiB)
        self.assertIsNone(labels["awai_ab_userdata"]["sourceName"])

    def test_copies_optional_boot_state_on_aligned_partition_before_userdata(self):
        boot_state = partition(11, "awai_boot_state", 22528, 24575)
        result = make_plan(self.current, 64 * GiB - 34, self.source + [boot_state])
        state, userdata = result["additions"][-2:]
        self.assertEqual(state["name"], boot_state["name"])
        self.assertEqual(state["sourceName"], boot_state["name"])
        self.assertEqual(state["start"] % 2048, 0)
        self.assertEqual(state["end"] - state["start"] + 1, 2048)
        self.assertGreater(userdata["start"], state["end"])
        self.assertEqual(result["preserve"], self.current)

    def test_rejects_non_generic_layout_or_insufficient_tail(self):
        with self.assertRaisesRegex(ValueError, "four Mainline Generic"):
            make_plan(self.current[1:], 64 * GiB - 34, self.source)
        with self.assertRaisesRegex(ValueError, "insufficient trailing space"):
            make_plan(self.current, 8 * GiB - 34, self.source)

    def test_rejects_incomplete_boot_and_avb_slots(self):
        for missing, error in (("boot_b", "no boot_b"), ("vbmeta_b", "both AVB root")):
            with self.subTest(missing=missing), self.assertRaisesRegex(ValueError, error):
                make_plan(self.current, 64 * GiB - 34,
                          [part for part in self.source if part["name"] != missing])

    def test_rejects_a_fixed_guid_already_used_by_a_preserved_partition(self):
        self.current[0]["guid"] = next(
            guid.lower() for name, _, guid, _ in plan["PC_INSTALLER"]["LAYOUT"]
            if name == "boot_a"
        )
        with self.assertRaisesRegex(ValueError, "fixed A/B partition GUID for boot_a is already in use"):
            make_plan(self.current, 64 * GiB - 34, self.source)


    def test_userdata_label_transition_is_reversible_and_bound_to_both_partitions(self):
        placement = make_plan(self.current, 64 * GiB - 34, self.source)
        staged = [
            {**part, "guid": part.get("fixedGuid") or str(UUID(int=part["number"]))}
            for part in placement["preserve"] + placement["additions"]
        ]
        legacy_guid = staged[3]["guid"]
        ab_guid = staged[-1]["guid"]
        forward = make_userdata_label_transition(staged, legacy_guid, ab_guid)
        self.assertEqual((forward["state"], forward["nextState"]), ("staged", "active"))
        self.assertEqual(
            forward["labelChanges"],
            [{**staged[3], "newName": "awai_legacy_userdata"}, {**staged[-1], "newName": "userdata"}],
        )

        active = [part.copy() for part in staged]
        active[3]["name"] = "awai_legacy_userdata"
        active[-1]["name"] = "userdata"
        reverse = make_userdata_label_transition(active, legacy_guid, ab_guid)
        self.assertEqual((reverse["state"], reverse["nextState"]), ("active", "staged"))
        self.assertEqual([change["newName"] for change in reverse["labelChanges"]],
                         ["userdata", "awai_ab_userdata"])
        with self.assertRaisesRegex(ValueError, "do not match this GPT"):
            make_userdata_label_transition(staged, legacy_guid, str(UUID(int=65535)))
        with self.assertRaisesRegex(ValueError, "outside their respective regions"):
            make_userdata_label_transition(staged, ab_guid, legacy_guid)
        active[3]["name"] = "userdata"
        with self.assertRaisesRegex(ValueError, "duplicate GPT labels"):
            make_userdata_label_transition(active, legacy_guid, ab_guid)


if __name__ == "__main__":
    unittest.main()
