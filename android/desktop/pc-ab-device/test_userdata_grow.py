#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-4332: the awai_userdata_grow vendor step and its virtio-common patch."""
from __future__ import annotations

import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = pathlib.Path(__file__).resolve().parent
SRC = HERE / "userdata-grow"
PATCH = HERE / "patches" / "virtio-common-awai-userdata-grow.patch"
PATCH_DIR = "awai-userdata-grow"


def added_files(patch_text: str) -> dict[str, str]:
    """Return {path: content} for the files the patch creates."""
    files: dict[str, str] = {}
    for block in re.split(r"^diff --git ", patch_text, flags=re.M)[1:]:
        if "\nnew file mode" not in block:
            continue
        m = re.search(r"^\+\+\+ b/(.+)$", block, re.M)
        assert m is not None
        path = m.group(1)
        body = block.split("\n@@", 1)[1].split("\n", 1)[1]
        lines = [line[1:] for line in body.split("\n") if line.startswith("+")]
        files[path] = "\n".join(lines) + "\n"
    return files


class PatchMatchesSourcesTest(unittest.TestCase):
    def setUp(self) -> None:
        self.patch = PATCH.read_text(encoding="utf-8")
        self.files = added_files(self.patch)

    def test_patch_carries_the_reviewed_sources_byte_for_byte(self) -> None:
        sources = {
            f"{PATCH_DIR}/{p.relative_to(SRC).as_posix()}": p.read_text(encoding="utf-8")
            for p in sorted(SRC.rglob("*"))
            if p.is_file()
        }
        self.assertEqual(sorted(self.files), sorted(sources))
        for path, content in sources.items():
            with self.subTest(path=path):
                self.assertEqual(self.files[path], content)

    def test_board_and_product_wiring(self) -> None:
        self.assertIn("+# AWAI-4332: grow /data to the size of its partition\n", self.patch)
        self.assertIn("+    $(COMMON_PATH)/awai-userdata-grow/sepolicy\n", self.patch)
        self.assertIn("+PRODUCT_PACKAGES += \\\n+    awai_userdata_grow\n", self.patch)
        self.assertIn("diff --git a/BoardConfigCommon.mk b/BoardConfigCommon.mk", self.patch)
        self.assertIn("diff --git a/device-common.mk b/device-common.mk", self.patch)

    def test_apply_and_fleet_ops_ship_the_patch(self) -> None:
        apply = (HERE / "apply.py").read_text(encoding="utf-8")
        self.assertIn('"virtio-common-awai-userdata-grow.patch", "AWAI-4332: grow /data"', apply)
        # apply.py finds the marker in *.mk files to tell an applied tree.
        self.assertIn("AWAI-4332: grow /data", "".join(l for l in self.patch.splitlines() if l.startswith("+#")))
        builders = (HERE / "osdk" / "fleet-builders.mts").read_text(encoding="utf-8")
        self.assertIn('"android/desktop/pc-ab-device/patches/virtio-common-awai-userdata-grow.patch"', builders)


class ServiceAndPolicyTest(unittest.TestCase):
    def setUp(self) -> None:
        self.c = (SRC / "awai_userdata_grow.c").read_text(encoding="utf-8")
        self.rc = (SRC / "awai_userdata_grow.rc").read_text(encoding="utf-8")
        self.te = (SRC / "sepolicy" / "awai_userdata_grow.te").read_text(encoding="utf-8")
        self.fc = (SRC / "sepolicy" / "file_contexts").read_text(encoding="utf-8")
        self.pc = (SRC / "sepolicy" / "property_contexts").read_text(encoding="utf-8")
        self.bp = (SRC / "Android.bp").read_text(encoding="utf-8")

    def test_service_runs_after_boot_and_after_checkpoint_commit_with_one_capability(self) -> None:
        self.assertIn("service vendor.awai_userdata_grow /vendor/bin/awai_userdata_grow /data/vendor\n", self.rc)
        for line in ("    user root\n", "    capabilities SYS_RESOURCE\n", "    oneshot\n", "    disabled\n"):
            self.assertIn(line, self.rc)
        self.assertIn("on property:sys.boot_completed=1\n    start vendor.awai_userdata_grow\n", self.rc)
        self.assertIn("on property:vold.checkpoint_committed=1\n    start vendor.awai_userdata_grow\n", self.rc)
        # It must never run before /data is mounted or block the boot.
        self.assertNotIn("exec", self.rc)
        self.assertNotIn("class ", self.rc)

    def test_build_names_and_labels_agree(self) -> None:
        self.assertIn('name: "awai_userdata_grow"', self.bp)
        self.assertIn('init_rc: ["awai_userdata_grow.rc"]', self.bp)
        self.assertIn("vendor: true", self.bp)
        self.assertRegex(self.fc, re.compile(r"^/vendor/bin/awai_userdata_grow\s+u:object_r:awai_userdata_grow_exec:s0$", re.M))
        self.assertIn("init_daemon_domain(awai_userdata_grow)", self.te)
        m = re.search(r'property_set\("([^"]+)"', self.c)
        assert m is not None
        prop = m.group(1)
        self.assertRegex(
            self.pc, re.compile(rf"^{re.escape(prop)}\s+u:object_r:vendor_awai_userdata_grow_prop:s0 exact string$", re.M)
        )
        self.assertIn("vendor_restricted_prop(vendor_awai_userdata_grow_prop)", self.te)

    def test_policy_allows_only_the_resize_ioctl(self) -> None:
        # EXT4_IOC_RESIZE_FS = _IOW('f', 16, __u64) = 0x40086610; SELinux xperms use the low 16 bits.
        ioc = (1 << 30) | (8 << 16) | (ord("f") << 8) | 16
        self.assertEqual(ioc, 0x40086610)
        self.assertIn(f"allowxperm awai_userdata_grow vendor_data_file:dir ioctl {ioc & 0xFFFF:#06x};", self.te)
        self.assertIn("allow awai_userdata_grow self:capability sys_resource;", self.te)
        for forbidden in ("block_device", "blk_file", "dac_override", "sys_admin", "userdata_block_device"):
            self.assertNotIn(forbidden, self.te)

    def test_tool_never_formats_or_writes_the_device(self) -> None:
        for forbidden in ("mke2fs", "resize2fs", "O_WRONLY", "O_RDWR", "BLKPG", '"/dev/block'):
            self.assertNotIn(forbidden, self.c)
        self.assertIn("EXT4_IOC_RESIZE_FS", self.c)
        self.assertIn('"%s/bow/state"', self.c)


CC = shutil.which("cc") or shutil.which("gcc") or shutil.which("clang")


@unittest.skipUnless(sys.platform.startswith("linux") and CC, "Linux C compiler required")
class ToolOnLinuxTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = tempfile.TemporaryDirectory(prefix="awai-userdata-grow-")
        cls.bin = pathlib.Path(cls.tmp.name) / "awai_userdata_grow"
        subprocess.run(
            [str(CC), "-O2", "-Wall", "-Wextra", "-Werror", "-o", str(cls.bin), str(SRC / "awai_userdata_grow.c")],
            check=True,
        )

    @classmethod
    def tearDownClass(cls) -> None:
        cls.tmp.cleanup()

    def run_tool(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run([str(self.bin), *args], capture_output=True, text=True)

    def test_usage_and_guards_without_privileges(self) -> None:
        self.assertEqual(self.run_tool("--bogus").returncode, 2)
        root = pathlib.Path(self.tmp.name)
        (root / "vendor").mkdir(exist_ok=True)
        # A path on another filesystem than the mount root is left alone.
        other = self.run_tool(f"--mount-root={root}", "/proc")
        self.assertEqual(other.returncode, 0, other.stderr)
        self.assertIn("skip:not-on-", other.stdout)
        res = self.run_tool(f"--mount-root={root}", str(root / "vendor"))
        self.assertEqual(res.returncode, 0, res.stderr)
        if "fstype=" not in res.stdout:
            self.skipTest(f"temporary directory is on ext4 ({res.stdout.strip()})")
        self.assertIn("skip:fstype=", res.stdout)

    @unittest.skipUnless(
        hasattr(os, "geteuid") and os.geteuid() == 0 and shutil.which("losetup") and shutil.which("mkfs.ext4"),
        "root, losetup and mkfs.ext4 required",
    )
    def test_grows_a_mounted_ext4_to_its_loop_device_and_honours_the_checkpoint(self) -> None:
        root = pathlib.Path(self.tmp.name)
        img, mnt = root / "data.img", root / "mnt"
        mnt.mkdir(exist_ok=True)
        with open(img, "wb") as f:
            f.truncate(64 * 1024 * 1024)
        subprocess.run(["mkfs.ext4", "-q", "-F", "-b", "4096", str(img), "32M"], check=True)
        with open(img, "r+b") as f:
            f.truncate(128 * 1024 * 1024)
        loop = subprocess.run(["losetup", "-f", "--show", str(img)], check=True, capture_output=True, text=True).stdout.strip()
        try:
            subprocess.run(["mount", loop, str(mnt)], check=True)
            try:
                vendor = mnt / "vendor"
                vendor.mkdir()
                (vendor / "marker").write_bytes(b"AWAI-4332" * 1000)
                st = os.stat(mnt)
                fake = root / "sys"
                dev = fake / "dev" / "block" / f"{os.major(st.st_dev)}:{os.minor(st.st_dev)}"
                (dev / "slaves" / "dm-9" / "bow").mkdir(parents=True)
                (dev / "size").write_text(f"{128 * 1024 * 1024 // 512}\n")
                (dev / "slaves" / "dm-9" / "bow" / "state").write_text("1\n")
                common = (f"--mount-root={mnt}", str(vendor))
                pending = self.run_tool(f"--sysfs={fake}", *common)
                self.assertIn("skip:checkpoint-pending", pending.stdout)
                (dev / "slaves" / "dm-9" / "bow" / "state").write_text("2\n")
                dry = self.run_tool(f"--sysfs={fake}", "--dry-run", *common)
                self.assertIn("dry-run:device=32768,", dry.stdout)
                (dev / "size").write_text("99999999\n")
                beyond = self.run_tool(f"--sysfs={fake}", *common)
                self.assertEqual(beyond.returncode, 1)
                self.assertIn("error:resize:", beyond.stdout)

                grown = self.run_tool(*common)
                self.assertEqual(grown.returncode, 0, grown.stdout + grown.stderr)
                self.assertRegex(grown.stdout, r"grown:device=32768,fs=\d+->\d+")
                again = self.run_tool(*common)
                self.assertIn("full:device=32768,", again.stdout)
                self.assertEqual((vendor / "marker").read_bytes(), b"AWAI-4332" * 1000)
            finally:
                subprocess.run(["umount", str(mnt)], check=True)
            fsck = subprocess.run(["e2fsck", "-fn", loop], capture_output=True, text=True)
            self.assertEqual(fsck.returncode, 0, fsck.stdout + fsck.stderr)
            self.assertIn("/32768 blocks", fsck.stdout)
        finally:
            subprocess.run(["losetup", "-d", loop], check=True)


if __name__ == "__main__":
    unittest.main()
