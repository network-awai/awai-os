"""Synthetic FAT negative control for the legacy in-place GRUB writer."""

import mmap
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

BLOCK_SIZE = 1024
FILENAME = "::grubenv_abootctrl"


def env(active, current, b_success, b_retries):
    lines = [
        "# GRUB Environment Block", f"abootctrl_global_active_slot={active}",
        f"abootctrl_global_current_slot={current}",
        "abootctrl_global_no_auto_slot_switch=false",
        "abootctrl_global_snapshot_merge_status=none",
        "abootctrl_slot_a_is_bootable=true", "abootctrl_slot_a_is_successful=true",
        "abootctrl_slot_a_retry_count=", "abootctrl_slot_b_is_bootable=true",
        f"abootctrl_slot_b_is_successful={b_success}",
        f"abootctrl_slot_b_retry_count={b_retries}", "vendor_extension=unchanged",
    ]
    return ("\n".join(lines) + "\n").encode().ljust(BLOCK_SIZE, b"#")


def invoke(tool, image, *args):
    return subprocess.check_output([tool, "-i", image, *args])


def create(path, fat32, initial):
    image = path / "synthetic.fat"
    # Standard cluster-count thresholds require a larger synthetic FAT32 than
    # the 16 MiB production fixture. These are independent control files.
    sectors = 131072 if fat32 else 32768
    args = ["-C", "-T", str(sectors), "-c", "1" if fat32 else "4"]
    if fat32:
        args.append("-F")
    invoke("mformat", image, *args, "::")
    with image.open("rb") as formatted:
        bpb = formatted.read(512)
    if (int.from_bytes(bpb[22:24], "little") == 0) != fat32:
        raise ValueError("unexpected FAT geometry")
    file = path / "source"
    file.write_bytes(initial)
    invoke("mcopy", image, file, FILENAME)
    return image


class LegacyFatTest(unittest.TestCase):
    def test_short_write_can_leave_parseable_hybrid(self):
        initial_a = env("a", "a", "false", "XX")
        ota_b = env("b", "b", "true", "")
        # The prefix is long enough to change active and current, but never
        # reaches the success or retry fields. Both records remain parseable.
        prefix = initial_a.index(b"abootctrl_slot_b_is_successful=")
        self.assertEqual(prefix, ota_b.index(b"abootctrl_slot_b_is_successful="))
        for fat32 in (False, True):
            with self.subTest(fat32=fat32), tempfile.TemporaryDirectory() as tmp:
                image = create(Path(tmp), fat32, initial_a)
                self.assertEqual(invoke("mtype", image, FILENAME), initial_a)
                with image.open("r+b") as file:
                    with mmap.mmap(file.fileno(), 0, access=mmap.ACCESS_READ) as data:
                        offset = data.find(initial_a)
                        self.assertGreater(offset, 0)
                        self.assertEqual(offset % 512, 0)
                        self.assertEqual(data.find(initial_a, offset + 1), -1)
                    # The independent fixture proves a contiguous single
                    # extent by finding the complete GRUB block exactly once.
                    file.seek(offset)
                    self.assertEqual(file.write(ota_b[:prefix]), prefix)
                    file.flush()
                    os.fsync(file.fileno())
                hybrid = invoke("mtype", image, FILENAME)
                self.assertEqual(hybrid, env("b", "b", "false", "XX"))
                self.assertNotIn(hybrid, (initial_a, ota_b))
                self.assertIn(b"vendor_extension=unchanged", hybrid)
                # A completed write followed by loss of its response is
                # indistinguishable from a successful acknowledgement using
                # the legacy file alone: no operation identity is persisted.
                with image.open("r+b") as file:
                    file.seek(offset)
                    self.assertEqual(file.write(ota_b), BLOCK_SIZE)
                    file.flush()
                    os.fsync(file.fileno())
                self.assertEqual(invoke("mtype", image, FILENAME), ota_b)
                print(f"FAT{32 if fat32 else 16}: old, short-write hybrid, complete B read back")


if __name__ == "__main__":
    unittest.main()
