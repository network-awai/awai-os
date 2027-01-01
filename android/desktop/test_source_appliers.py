#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-4378 (Batch 4 of AWAI-4374): tests for the 14 Python source-patch
appliers, the Bazel Python test runner, and the android/desktop .sh inventory.

Every applier is exercised against real temporary Git repositories using the
actual committed .patch files in this repository: --check dry-run, apply,
idempotency on re-run, and fail-closed refusal cases (wrong pinned HEAD,
mismatch, symlink, modified asset, missing project).
"""

import fnmatch
import os
from pathlib import Path
import re
import runpy
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

DESKTOP = Path(__file__).resolve().parent
REPO_ROOT = DESKTOP.parent.parent
REAL_GIT = shutil.which("git")

DELETED_15_SH = (
    "android/desktop/mainline-generic/apply-gralloc-keep-stdio.sh",
    "android/desktop/mainline-generic/apply-graphics-mapper-labels.sh",
    "android/desktop/mainline-generic/apply-itonami-launcher.sh",
    "android/desktop/mainline-generic/apply-setupwizard-welcome.sh",
    "android/desktop/mainline-generic/apply-swcodec-seccomp.sh",
    "android/desktop/mainline-generic/apply-taskbar-default.sh",
    "android/desktop/mainline-generic/apply-wifi-sta-overlay.sh",
    "android/desktop/mainline-bootanimation/apply-bootanimation.sh",
    "android/desktop/pc-ab-device/apply-agent-access.sh",
    "android/desktop/pc-ab-device/apply-pc-avb-build.sh",
    "android/desktop/pc-ab-device/apply-pc-avb-disk.sh",
    "android/desktop/pc-ab-device/apply-shipping-debug-lockdown.sh",
    "android/desktop/pc-ab-device/apply.sh",
    "android/desktop/target-files/apply.sh",
    "android/desktop/pc-ab-device/run-python-test.sh",
)

EXPECTED_REMAINING_24_SH = (
    "android/desktop/netboot/init.sh",
    "android/desktop/pc-ab-device/devices/fleets/golden/7735hs-fleet-1.autorun.sh",
    "android/desktop/pc-ab-device/devices/golden/lab-6600h-1.factory-v4-lab.autorun.sh",
    "android/desktop/pc-ab-device/installer/start.sh",
    "android/desktop/pc-ab-device/installer/xsession.sh",
    "android/desktop/pc-ab-device/lab/misc-recovery/autorun.sh",
    "android/desktop/pc-ab-device/lab/misc-recovery/clear-misc.sh",
    "android/desktop/pc-ab-device/probe-unit.sh",
    "android/desktop/pc-ab-device/uefi-keys/append-autorun.sh",
    "android/desktop/pc-ab-device/uefi-keys/enroll-autorun.sh",
    "android/desktop/pc-ab-device/uefi-keys/vm-chain-609d34.sh",
    "android/desktop/persistence/init-audit.sh",
    "android/desktop/persistence/init-gpt-audit.sh",
    "android/desktop/persistence/init-install.sh",
    "android/desktop/persistence/init-persistent.sh",
    "android/desktop/persistence/init-recovery.sh",
    "android/desktop/persistence/migrate-small-images.sh",
    "android/desktop/persistence/readonly-nvme.sh",
    "android/desktop/persistence/repair-os-journal.sh",
    "android/desktop/persistence/repair-small-images.sh",
    "android/desktop/persistence/replay-root-journal.sh",
    "android/desktop/persistence/serve-gpt-audit.sh",
    "android/desktop/persistence/stream-boot-log.sh",
    "android/desktop/persistence/verify-images.sh",
)


def parse_patch_preimages(patch_path: Path) -> dict[str, tuple[list[str], bool]]:
    """Reconstruct minimal preimage lines for every modified file in a unified diff."""
    result: dict[str, tuple[list[str], bool]] = {}
    text = patch_path.read_text(encoding="utf-8")
    if re.search(r"^diff --git ", text, flags=re.M):
        sections = re.split(r"^diff --git ", text, flags=re.M)[1:]
    else:
        sections = re.split(r"(?=^--- )", text, flags=re.M)
        sections = [s for s in sections if s.startswith("--- ")]
    for sec in sections:
        lines = sec.splitlines()
        rel_path = None
        m_hdr = re.match(r"a/(\S+) b/(\S+)", lines[0])
        if m_hdr:
            rel_path = m_hdr.group(1)
        else:
            for hdr_line in lines[:4]:
                m_minus = re.match(r"^--- a/([^\t\s]+)", hdr_line)
                if m_minus:
                    rel_path = m_minus.group(1)
                    break
        if not rel_path:
            continue
        if any(line == "--- /dev/null" for line in lines[:6]):
            # New file created by patch; does not exist in preimage.
            continue
        pre_lines, trailing_nl = result.get(rel_path, ([], True))
        i = 0
        while i < len(lines):
            hunk = re.match(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", lines[i])
            if not hunk:
                i += 1
                continue
            old_start = int(hunk.group(1))
            old_count = int(hunk.group(2)) if hunk.group(2) is not None else 1
            while len(pre_lines) < max(0, old_start - 1):
                pre_lines.append(f"# pad {len(pre_lines) + 1}")
            i += 1
            consumed_old = 0
            while i < len(lines) and not lines[i].startswith("@@ "):
                ln = lines[i]
                if ln == r"\ No newline at end of file":
                    if i > 0 and (lines[i - 1].startswith(" ") or lines[i - 1].startswith("-")):
                        trailing_nl = False
                    i += 1
                    continue
                if ln.startswith(" ") or ln.startswith("-"):
                    idx = old_start - 1 + consumed_old
                    val = ln[1:]
                    if idx < len(pre_lines):
                        pre_lines[idx] = val
                    else:
                        while len(pre_lines) < idx:
                            pre_lines.append(f"# pad {len(pre_lines) + 1}")
                        pre_lines.append(val)
                    consumed_old += 1
                elif ln.startswith("+"):
                    pass
                else:
                    # Empty context line in stripped patches
                    if consumed_old < old_count:
                        idx = old_start - 1 + consumed_old
                        if idx < len(pre_lines):
                            pre_lines[idx] = ""
                        else:
                            pre_lines.append("")
                        consumed_old += 1
                i += 1
        result[rel_path] = (pre_lines, trailing_nl)
    return result


def init_git_repo(repo_dir: Path, patches: list[Path], fake_head: str | None = None) -> None:
    """Create a real git repository populated with preimages for the given patches."""
    repo_dir.mkdir(parents=True, exist_ok=True)
    subprocess.run([REAL_GIT, "init", "-q", str(repo_dir)], check=True)
    subprocess.run([REAL_GIT, "-C", str(repo_dir), "config", "user.email", "test@awai.invalid"], check=True)
    subprocess.run([REAL_GIT, "-C", str(repo_dir), "config", "user.name", "Test"], check=True)

    merged: dict[str, tuple[list[str], bool]] = {}
    for patch_path in patches:
        pre = parse_patch_preimages(patch_path)
        for rel, (lines, nl) in pre.items():
            if rel not in merged:
                merged[rel] = (list(lines), nl)
            else:
                existing, ex_nl = merged[rel]
                # Merge non-pad lines into existing array
                for idx, val in enumerate(lines):
                    if idx >= len(existing):
                        existing.append(val)
                    elif not val.startswith("# pad ") and existing[idx].startswith("# pad "):
                        existing[idx] = val
                merged[rel] = (existing, ex_nl and nl)

    if not merged:
        (repo_dir / "README").write_text("placeholder\n", encoding="utf-8")
    else:
        for rel, (lines, nl) in merged.items():
            target = repo_dir / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            body = "\n".join(lines) + ("\n" if nl else "")
            target.write_text(body, encoding="utf-8")

    subprocess.run([REAL_GIT, "-C", str(repo_dir), "add", "."], check=True)
    subprocess.run([REAL_GIT, "-C", str(repo_dir), "commit", "-q", "-m", "preimage"], check=True)
    if fake_head:
        (repo_dir / ".git" / "awai_fake_head").write_text(fake_head + "\n", encoding="utf-8")


def git_status_clean(repo_dir: Path) -> bool:
    out = subprocess.check_output(
        [REAL_GIT, "-C", str(repo_dir), "status", "--porcelain"],
        text=True,
    )
    return out.strip() == ""


def make_git_head_shim(shim_dir: Path) -> dict[str, str]:
    """Create a tiny Python shim named 'git' that returns .git/awai_fake_head
    only for `git -C <dir> rev-parse HEAD`, and delegates every other git command
    (apply --check, apply, apply --reverse --check, rev-parse --show-toplevel, etc.)
    straight to the real git binary.
    """
    shim_dir.mkdir(parents=True, exist_ok=True)
    shim = shim_dir / "git"
    shim.write_text(
        f"#!{sys.executable}\n"
        "import os, sys\n"
        f"REAL_GIT = {REAL_GIT!r}\n"
        "args = sys.argv[1:]\n"
        "if len(args) == 4 and args[0] == '-C' and args[2] == 'rev-parse' and args[3] == 'HEAD':\n"
        "    marker = os.path.join(args[1], '.git', 'awai_fake_head')\n"
        "    if os.path.isfile(marker):\n"
        "        sys.stdout.write(open(marker, encoding='utf-8').read())\n"
        "        sys.exit(0)\n"
        "os.execv(REAL_GIT, [REAL_GIT] + args)\n",
        encoding="utf-8",
    )
    os.chmod(shim, 0o755)
    env = dict(os.environ)
    env["PATH"] = f"{shim_dir}{os.pathsep}{env.get('PATH', '')}"
    return env


class MainlineGenericAppliersTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.src = self.root / "src"
        self.src.mkdir()
        self.env = make_git_head_shim(self.root / "bin")
        self.mg = DESKTOP / "mainline-generic"

    def tearDown(self):
        self._tmp.cleanup()

    def run_py(self, script: Path, *args: str, use_shim: bool = True) -> subprocess.CompletedProcess:
        return subprocess.run(
            [sys.executable, str(script), *args],
            capture_output=True,
            text=True,
            env=self.env if use_shim else os.environ,
            timeout=30,
        )

    def _assert_single_pinned_applier(
        self, script_name: str, repo_rel: str, patch_name: str, pinned_rev: str, already_msg: str
    ):
        script = self.mg / script_name
        patch = self.mg / "patches" / patch_name
        repo = self.src / repo_rel
        init_git_repo(repo, [patch], fake_head=pinned_rev)

        # Wrong HEAD revision (without shim) must refuse and leave tree clean.
        bad = self.run_py(script, str(self.src), use_shim=False)
        self.assertEqual(bad.returncode, 1)
        self.assertTrue(git_status_clean(repo))

        # --check dry-run succeeds and leaves tree clean.
        chk = self.run_py(script, "--check", str(self.src))
        self.assertEqual(chk.returncode, 0, chk.stderr)
        self.assertTrue(git_status_clean(repo))

        # Apply succeeds and modifies tree.
        app = self.run_py(script, str(self.src))
        self.assertEqual(app.returncode, 0, app.stderr)
        self.assertFalse(git_status_clean(repo))

        # Second run is idempotent.
        again = self.run_py(script, str(self.src))
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn(already_msg, again.stdout)

    def test_apply_gralloc_keep_stdio(self):
        self._assert_single_pinned_applier(
            "apply-gralloc-keep-stdio.py",
            "hardware/mainline/common",
            "mainline-hardware-gralloc-keep-stdio.patch",
            "2856c8d4c52007add6f79480dba29987ec68c6b0",
            "already applied",
        )

    def test_apply_graphics_mapper_labels(self):
        self._assert_single_pinned_applier(
            "apply-graphics-mapper-labels.py",
            "device/mainline/common",
            "mainline-common-graphics-mapper-labels.patch",
            "e237088ec3475c6b93e7148bdcc32218e36f782f",
            "already applied",
        )

    def test_apply_swcodec_seccomp(self):
        self._assert_single_pinned_applier(
            "apply-swcodec-seccomp.py",
            "device/mainline/common",
            "mainline-common-swcodec-seccomp.patch",
            "e237088ec3475c6b93e7148bdcc32218e36f782f",
            "already applied",
        )

    def test_apply_wifi_sta_overlay(self):
        self._assert_single_pinned_applier(
            "apply-wifi-sta-overlay.py",
            "device/mainline/common",
            "mainline-common-wifi-sta-p2p-disabled.patch",
            "e237088ec3475c6b93e7148bdcc32218e36f782f",
            "already applied",
        )

    def test_apply_taskbar_default(self):
        script = self.mg / "apply-taskbar-default.py"
        p1 = self.mg / "patches/launcher3-pin-taskbar-by-default.patch"
        p2 = self.mg / "patches/launcher3-show-pinned-taskbar-on-home.patch"
        dev = self.src / "device/mainline/generic"
        launcher = self.src / "packages/apps/Launcher3"
        init_git_repo(dev, [], fake_head="3d402dc58aa2086a960abd076204836259387a79")
        init_git_repo(launcher, [p1, p2], fake_head="3e0e4f1955992788768547ae2c4115537bc957a6")

        self.assertEqual(self.run_py(script, str(self.src), use_shim=False).returncode, 1)
        chk = self.run_py(script, "--check", str(self.src))
        self.assertEqual(chk.returncode, 0, chk.stderr)
        self.assertTrue(git_status_clean(launcher))

        app = self.run_py(script, str(self.src))
        self.assertEqual(app.returncode, 0, app.stderr)
        self.assertFalse(git_status_clean(launcher))

        again = self.run_py(script, str(self.src))
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn("already applied", again.stdout)

    def test_apply_setupwizard_welcome_and_refusals(self):
        script = self.mg / "apply-setupwizard-welcome.py"
        p1 = self.mg / "patches/setupwizard-awai-desktop-welcome.patch"
        p2 = self.mg / "patches/setupwizard-close-factory-reset.patch"
        p3 = self.mg / "patches/setupwizard-awai-minimal-branding.patch"
        p4 = self.mg / "patches/setupwizard-region-time-zone.patch"
        dev = self.src / "device/mainline/generic"
        wiz = self.src / "packages/apps/SetupWizard"
        init_git_repo(dev, [], fake_head="3d402dc58aa2086a960abd076204836259387a79")
        init_git_repo(wiz, [p1, p2, p3, p4], fake_head="1d158e23847b5d9f9523ce6cfc51df2b0c54f6cd")
        drawables = wiz / "app/src/main/res/drawable-nodpi"
        drawables.mkdir(parents=True, exist_ok=True)
        dest = drawables / "awai_desktop_welcome_mark.png"

        # Symlink refusal leaves tree untouched.
        dest.symlink_to("/tmp/does-not-exist")
        sym_res = self.run_py(script, str(self.src))
        self.assertEqual(sym_res.returncode, 1)
        dest.unlink()
        self.assertTrue(git_status_clean(wiz))

        # Differing existing file refusal leaves tree untouched.
        dest.write_bytes(b"wrong-png")
        diff_res = self.run_py(script, str(self.src))
        self.assertEqual(diff_res.returncode, 1)
        dest.unlink()

        # --check dry-run
        chk = self.run_py(script, "--check", str(self.src))
        self.assertEqual(chk.returncode, 0, chk.stderr)
        self.assertFalse(dest.exists())
        self.assertTrue(git_status_clean(wiz))

        # Apply + idempotent re-run
        app = self.run_py(script, str(self.src))
        self.assertEqual(app.returncode, 0, app.stderr)
        self.assertTrue(dest.is_file())
        self.assertEqual(stat.S_IMODE(dest.stat().st_mode), 0o644)
        self.assertEqual(dest.read_bytes(), (DESKTOP.parent / "client/assets/awai-startup-mark.png").read_bytes())
        again = self.run_py(script, str(self.src))
        self.assertEqual(again.returncode, 0, again.stderr)

    def test_apply_itonami_launcher_and_refusals(self):
        script = self.mg / "apply-itonami-launcher.py"
        p_launcher = self.mg / "patches/launcher3-itonami-taskbar.patch"
        p_wiz = self.mg / "patches/setupwizard-itonami-taskbar-navigation.patch"
        dev = self.src / "device/mainline/generic"
        launcher = self.src / "packages/apps/Launcher3"
        wiz = self.src / "packages/apps/SetupWizard"
        init_git_repo(dev, [], fake_head="3d402dc58aa2086a960abd076204836259387a79")
        init_git_repo(launcher, [p_launcher], fake_head="3e0e4f1955992788768547ae2c4115537bc957a6")
        init_git_repo(wiz, [p_wiz], fake_head="1d158e23847b5d9f9523ce6cfc51df2b0c54f6cd")

        # Modified existing asset must refuse before touching either repo.
        dst_java = launcher / "quickstep/src/com/android/launcher3/taskbar/ItonamiTaskbar.java"
        dst_java.parent.mkdir(parents=True, exist_ok=True)
        dst_java.write_text("modified\n", encoding="utf-8")
        bad = self.run_py(script, str(self.src))
        self.assertEqual(bad.returncode, 1)
        self.assertIn("Refusing to replace", bad.stderr)
        self.assertTrue(git_status_clean(wiz))
        dst_java.unlink()

        # --check dry-run
        chk = self.run_py(script, "--check", str(self.src))
        self.assertEqual(chk.returncode, 0, chk.stderr)
        self.assertFalse(dst_java.exists())
        self.assertTrue(git_status_clean(launcher))
        self.assertTrue(git_status_clean(wiz))

        # Apply + idempotent re-run
        app = self.run_py(script, str(self.src))
        self.assertEqual(app.returncode, 0, app.stderr)
        self.assertTrue(dst_java.is_file())
        self.assertTrue((launcher / "quickstep/res/values/strings_itonami.xml").is_file())
        self.assertTrue((launcher / "quickstep/res/values-ja/strings_itonami.xml").is_file())
        again = self.run_py(script, str(self.src))
        self.assertEqual(again.returncode, 0, again.stderr)
        taskbar = dst_java.read_text(encoding="utf-8")
        for rule in ("!mPanelContext.getPackageName().equals(task.topActivity.getPackageName())", "(mSysuiFlags & BLOCKED_STATES) != 0 && (flags & BLOCKED_STATES) == 0"): self.assertIn(rule, taskbar)  # AWAI-5088
        # AWAI-5177: the row of app icons comes back after "recent apps", but not while that is on the screen.
        self.assertIn("if (!showsRecents(tasks)) {\n            bringBackAppRow();", taskbar)
        self.assertIn("stash.updateStateForFlag(FLAG_IN_STASHED_LAUNCHER_STATE, false);", taskbar)
        self.assertIn("overlapsRailFreeform(task)", taskbar)
        self.assertIn("bounds.left < display.left + insets.left + dp(RAIL_WIDTH_DP)", taskbar)
        self.assertIn("insets.left + dp(RAIL_WIDTH_DP) + margin", taskbar)
        # AWAI-181: the rail, the bar, the app list and its split-screen menu ask Home's rule before they start an app.
        self.assertTrue((launcher / "src/com/android/launcher3/util/AwaiLaunchRule.java").is_file())
        self.assertIn("if (!canShow() || AwaiLaunchRule.refuses(mPanelContext, intent)) {", taskbar)
        self.assertEqual(taskbar.count("startActivity("), 1)
        for name, count in {
            "src/com/android/launcher3/views/ActivityContext.java": 1,
            "quickstep/src/com/android/launcher3/taskbar/TaskbarActivityContext.java": 2,
            "quickstep/src/com/android/launcher3/taskbar/TaskbarPopupController.java": 1,
        }.items():
            self.assertEqual((launcher / name).read_text(encoding="utf-8").count("if (AwaiLaunchRule.refuses("), count, name)


class BootanimationAndTargetFilesAppliersTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.src = Path(self._tmp.name) / "src"
        self.src.mkdir()

    def tearDown(self):
        self._tmp.cleanup()

    def test_apply_bootanimation(self):
        ba_dir = DESKTOP / "mainline-bootanimation"
        script = ba_dir / "apply-bootanimation.py"
        patch = ba_dir / "mainline-awai-bootanimation.patch"
        dev = self.src / "device/mainline/generic"
        init_git_repo(dev, [patch])

        # Usage error on bad argc
        bad_argc = subprocess.run([sys.executable, str(script)], capture_output=True, text=True)
        self.assertEqual(bad_argc.returncode, 2)

        # --check leaves tree clean
        chk = subprocess.run([sys.executable, str(script), "--check", str(self.src)], capture_output=True, text=True)
        self.assertEqual(chk.returncode, 0, chk.stderr)
        self.assertFalse((dev / "awai-bootanimation").exists())
        self.assertTrue(git_status_clean(dev))

        # Symlink at destination refused
        (dev / "awai-bootanimation").symlink_to("/tmp/nowhere")
        sym = subprocess.run([sys.executable, str(script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(sym.returncode, 1)
        (dev / "awai-bootanimation").unlink()

        # Apply + idempotent re-run
        app = subprocess.run([sys.executable, str(script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(app.returncode, 0, app.stderr)
        self.assertTrue((dev / "awai-bootanimation/product.mk").is_file())
        self.assertTrue((dev / "awai-bootanimation/bootanimation.zip").is_file())
        again = subprocess.run([sys.executable, str(script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(again.returncode, 0, again.stderr)

        # Modified staged file refused
        (dev / "awai-bootanimation/product.mk").write_text("tampered\n", encoding="utf-8")
        tampered = subprocess.run([sys.executable, str(script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(tampered.returncode, 1)

    def test_apply_bootanimation_refuses_non_toplevel_git(self):
        ba_dir = DESKTOP / "mainline-bootanimation"
        script = ba_dir / "apply-bootanimation.py"
        # Git repo at parent, NOT at device/mainline/generic
        init_git_repo(self.src, [])
        (self.src / "device/mainline/generic").mkdir(parents=True)
        res = subprocess.run([sys.executable, str(script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(res.returncode, 1)
        self.assertIn("separate Git project", res.stderr)

    def test_target_files_apply(self):
        tf_dir = DESKTOP / "target-files"
        script = tf_dir / "apply.py"
        patch = tf_dir / "mkbootimg-header-version.patch"
        dev = self.src / "device/mainline/generic"

        # Missing BoardConfig.mk refused
        miss = subprocess.run([sys.executable, str(script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(miss.returncode, 1)

        init_git_repo(dev, [patch])
        chk = subprocess.run([sys.executable, str(script), "--check", str(self.src)], capture_output=True, text=True)
        self.assertEqual(chk.returncode, 0, chk.stderr)
        self.assertTrue(git_status_clean(dev))

        app = subprocess.run([sys.executable, str(script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(app.returncode, 0, app.stderr)
        self.assertIn("applied to", app.stdout)

        again = subprocess.run([sys.executable, str(script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn("already applied", again.stdout)


class PcAbDeviceAppliersTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.src = Path(self._tmp.name) / "src"
        self.src.mkdir()
        self.pc = DESKTOP / "pc-ab-device"

    def tearDown(self):
        self._tmp.cleanup()

    def test_apply_agent_access(self):
        script = self.pc / "apply-agent-access.py"
        patch_eth = self.pc / "patches/frameworks-base-adb-ethernet.patch"
        patch_overlay = self.pc / "patches/frameworks-base-agent-access-overlay.patch"
        fw = self.src / "frameworks/base"
        init_git_repo(fw, [patch_eth, patch_overlay])

        # --check dry-run
        chk = subprocess.run([sys.executable, str(script), "--check", str(self.src)], capture_output=True, text=True)
        self.assertEqual(chk.returncode, 0, chk.stderr)
        self.assertIn("pending", chk.stdout)
        self.assertFalse((self.src / "packages/apps/AwaiAgentAccess").exists())
        self.assertTrue(git_status_clean(fw))

        # Apply
        app = subprocess.run([sys.executable, str(script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(app.returncode, 0, app.stderr)
        self.assertTrue((self.src / "packages/apps/AwaiAgentAccess/Android.bp").is_file())
        self.assertFalse(git_status_clean(fw))

        # Idempotent re-run
        again = subprocess.run([sys.executable, str(script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn("applied", again.stdout)
        self.assertIn("present", again.stdout)

        # Differing destination refused
        (self.src / "packages/apps/AwaiAgentAccess/extra.txt").write_text("x", encoding="utf-8")
        diff = subprocess.run([sys.executable, str(script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(diff.returncode, 1)
        self.assertIn("differs", diff.stderr)

    def test_apply_pc_avb_build_and_disk(self):
        b_script = self.pc / "apply-pc-avb-build.py"
        b_patch = self.pc / "patches/virtio-x86-64-awai-avb-build.patch"
        board = self.src / "device/virt/virtio_x86_64"
        init_git_repo(board, [b_patch])

        self.assertEqual(subprocess.run([sys.executable, str(b_script), "--check", str(self.src)], capture_output=True).returncode, 0)
        self.assertTrue(git_status_clean(board))
        app = subprocess.run([sys.executable, str(b_script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(app.returncode, 0, app.stderr)
        self.assertIn("applied", app.stdout)
        again = subprocess.run([sys.executable, str(b_script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn("already applied", again.stdout)

        d_script = self.pc / "apply-pc-avb-disk.py"
        d_patch = self.pc / "patches/virt-common-awai-vbmeta-stock.patch"
        vc = self.src / "device/virt/virt-common"
        init_git_repo(vc, [d_patch])

        self.assertEqual(subprocess.run([sys.executable, str(d_script), "--check", str(self.src)], capture_output=True).returncode, 0)
        self.assertTrue(git_status_clean(vc))
        app2 = subprocess.run([sys.executable, str(d_script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(app2.returncode, 0, app2.stderr)
        self.assertIn("applied", app2.stdout)
        again2 = subprocess.run([sys.executable, str(d_script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(again2.returncode, 0, again2.stderr)
        self.assertIn("already applied", again2.stdout)

    def test_apply_shipping_debug_lockdown_atomic(self):
        script = self.pc / "apply-shipping-debug-lockdown.py"
        pairs = [
            ("device/virt/virt-common", "virt-common-user-no-adb-tcp.patch"),
            ("device/mainline/common", "mainline-common-user-no-insecure-debugging.patch"),
            ("build/make", "build-no-trade-in-mode-trigger.patch"),
        ]
        for rel, patch_name in pairs:
            init_git_repo(self.src / rel, [self.pc / "patches" / patch_name])

        # If one repo mismatches, NOTHING is applied to any of the three.
        bm = self.src / "build/make/target/product/handheld_system.mk"
        saved = bm.read_text(encoding="utf-8")
        bm.write_text("completely different\n", encoding="utf-8")
        mismatch = subprocess.run([sys.executable, str(script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(mismatch.returncode, 1)
        self.assertIn("nothing applied", mismatch.stderr)
        for rel, _ in pairs[:2]:
            self.assertTrue(git_status_clean(self.src / rel))
        bm.write_text(saved, encoding="utf-8")

        # --check reports pending and mutates nothing.
        chk = subprocess.run([sys.executable, str(script), "--check", str(self.src)], capture_output=True, text=True)
        self.assertEqual(chk.returncode, 0, chk.stderr)
        self.assertEqual(chk.stdout.count(": pending"), 3)
        for rel, _ in pairs:
            self.assertTrue(git_status_clean(self.src / rel))

        # Apply applies all three; second run reports applied.
        app = subprocess.run([sys.executable, str(script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(app.returncode, 0, app.stderr)
        self.assertEqual(app.stdout.count(": applied "), 3)
        again = subprocess.run([sys.executable, str(script), str(self.src)], capture_output=True, text=True)
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual(again.stdout.count(": applied\n"), 3)

    def _build_pc_ab_source_tree(self, root: Path, fstab_patch_name: str):
        p = self.pc / "patches"
        # virtio-common chained patches (rtw89, aw-mesa-sphal, aw-mesa-drm-labels) apply on top
        # of awai-pc.patch; only include base patches when generating the clean preimage.
        virtio_base_patches = [
            p / "virtio-common-awai-partition-labels.patch", p / "virtio-common-awai-pc.patch",
            p / "virtio-common-awai-pc-gpu-sysfs.patch",
            p / "virtio-common-awai-apps.patch",
            p / "virtio-common-awai-userdata-grow.patch",
            p / "virtio-common-awai-wagara-icon-overlays.patch",
            p / fstab_patch_name,
        ]
        init_git_repo(root / "device/virt/virtio-common", virtio_base_patches)

        init_git_repo(root / "packages/apps/Launcher3", [
            p / "launcher3-home-priority-fallback.patch",
            p / "launcher3-taskbar-single-app-without-recents.patch",
        ])
        init_git_repo(root / "packages/apps/Settings", [p / "settings-internet-skip-keyboard.patch", p / "settings-screen-reader-in-setup.patch"])
        init_git_repo(root / "packages/apps/DocumentsUI", [p / "documentsui-overlayable-launcher-icons.patch"])
        init_git_repo(root / "device/virt/virt-common", [
            p / "virt-common-awai-pc.patch",
            p / "virt-common-awai-boot-name.patch",
        ])
        init_git_repo(root / "vendor/lineage", [
            p / "vendor-lineage-no-ota-downgrade.patch",
            p / "vendor-lineage-kernel-output-prefix.patch",
            p / "vendor-lineage-stats-default-off.patch",
            p / "vendor-lineage-exclude-audiofx.patch",
            p / "vendor-lineage-no-upstream-legal-link.patch",
        ])
        for rel, name in (("lineage-sdk", "lineage-sdk-no-trust-welcome.patch"), ("build/make", "build-exclude-musicfx.patch")): init_git_repo(root / rel, [p / name])

    def test_apply_py_both_fstab_variants_and_idempotency(self):
        script = self.pc / "apply.py"
        for variant in ("virtio-userdata.patch", "virtio-userdata-block-checkpoint.patch"):
            with self.subTest(variant=variant):
                tree = self.src / variant.replace(".patch", "")
                self._build_pc_ab_source_tree(tree, variant)

                # --check leaves all repos clean
                chk = subprocess.run([sys.executable, str(script), "--check", str(tree)], capture_output=True, text=True)
                self.assertEqual(chk.returncode, 0, chk.stderr + chk.stdout)
                self.assertTrue(git_status_clean(tree / "device/virt/virtio-common"))
                self.assertTrue(git_status_clean(tree / "packages/apps/DocumentsUI"))
                self.assertTrue(git_status_clean(tree / "vendor/lineage") and git_status_clean(tree / "lineage-sdk"))

                # Apply succeeds end-to-end
                app = subprocess.run([sys.executable, str(script), str(tree)], capture_output=True, text=True)
                self.assertEqual(app.returncode, 0, app.stderr + app.stdout)
                fstab = (tree / "device/virt/virtio-common/configs/fstab/fstab.virtio-common").read_text(encoding="utf-8")
                self.assertIn("wait,latemount", fstab)
                self.assertIn("checkpoint=block", fstab)
                device_common = (tree / "device/virt/virtio-common/device-common.mk").read_text(encoding="utf-8")
                self.assertIn("include $(COMMON_PATH)/wagara-icon-overlays/wagara-icon-overlays.mk", device_common)
                self.assertTrue((tree / "device/virt/virtio-common/wagara-icon-overlays/wagara-icon-overlays.mk").is_file())
                overlayable = (tree / "packages/apps/DocumentsUI/res/values/overlayable.xml").read_text(encoding="utf-8")
                for icon_name in ("ic_launcher_background", "ic_launcher_foreground", "ic_launcher_monochrome"):
                    self.assertIn(f'<item type="drawable" name="{icon_name}"/>', overlayable)
                mobile_full = (tree / "vendor/lineage/config/common_mobile_full.mk").read_text(encoding="utf-8")
                self.assertNotIn("AudioFX\n", mobile_full)
                self.assertIn("AWAI-3595: AudioFX excluded", mobile_full); self.assertNotIn("MusicFX", (tree / "build/make/target/product/handheld_system.mk").read_text(encoding="utf-8"))

                # Second run is idempotent
                again = subprocess.run([sys.executable, str(script), str(tree)], capture_output=True, text=True)
                self.assertEqual(again.returncode, 0, again.stderr + again.stdout)
                self.assertIn("already applied", again.stdout)

    def test_every_marker_is_added_by_its_own_patch(self):
        """A marker its patch does not add makes the second run apply the patch again and fail."""
        apply_py = runpy.run_path(str(self.pc / "apply.py"))
        for _, patch_name, marker in apply_py["VIRTIO_COMMON_PATCHES"] + apply_py["VIRT_COMMON_PATCHES"]:
            with self.subTest(patch=patch_name):
                target, found = "", False
                for line in (self.pc / "patches" / patch_name).read_text(encoding="utf-8").splitlines():
                    if line.startswith("+++ b/"):
                        target = line.rsplit("/", 1)[-1]
                    elif line.startswith("+") and marker in line:
                        found |= any(fnmatch.fnmatchcase(target, glob) for glob in apply_py["MARKER_GLOBS"])
                self.assertTrue(found, f"{patch_name} does not add {marker!r} to a scanned file")

    def test_apply_py_refuses_unsupported_fstab(self):
        script = self.pc / "apply.py"
        tree = self.src / "bad-fstab"
        self._build_pc_ab_source_tree(tree, "virtio-userdata.patch")
        (tree / "device/virt/virtio-common/configs/fstab/fstab.virtio-common").write_text("unrelated\n", encoding="utf-8")
        res = subprocess.run([sys.executable, str(script), str(tree)], capture_output=True, text=True)
        self.assertEqual(res.returncode, 1)
        self.assertIn("unsupported userdata fstab", res.stderr)


class RunPythonTestWrapperTest(unittest.TestCase):
    def test_executes_suite_and_sets_env(self):
        runner = DESKTOP / "pc-ab-device/run-python-test.py"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            scratch = root / "scratch"
            scratch.mkdir()
            suite_dir = root / "runfiles/_main/android/desktop/pc-ab-device"
            suite_dir.mkdir(parents=True)
            marker = root / "out.txt"
            (suite_dir / "test_dummy.py").write_text(
                "import os, sys\n"
                f"open({str(marker)!r}, 'w').write("
                "f\"{os.environ.get('PYTHONDONTWRITEBYTECODE')}|{os.environ.get('TMPDIR')}|{sys.version_info >= (3, 11)}\")\n",
                encoding="utf-8",
            )
            env = {
                **os.environ,
                "TEST_TMPDIR": str(scratch),
                "TEST_SRCDIR": str(root / "runfiles"),
                "TEST_WORKSPACE": "_main",
            }
            proc = subprocess.run([sys.executable, str(runner), "test_dummy.py"], env=env, capture_output=True, text=True)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(marker.read_text(encoding="utf-8"), f"1|{scratch}|True")

            # Missing required env var fails cleanly
            bad_env = dict(env)
            del bad_env["TEST_TMPDIR"]
            miss = subprocess.run([sys.executable, str(runner), "test_dummy.py"], env=bad_env, capture_output=True, text=True)
            self.assertEqual(miss.returncode, 1)
            self.assertIn("TEST_TMPDIR", miss.stderr)

            # Missing filename arg fails cleanly
            no_arg = subprocess.run([sys.executable, str(runner)], env=env, capture_output=True, text=True)
            self.assertEqual(no_arg.returncode, 1)
            self.assertIn("filename missing", no_arg.stderr)


class ShInventoryAndCallerReferencesTest(unittest.TestCase):
    def test_exact_15_sh_deleted_and_15_py_present_executable(self):
        for rel in DELETED_15_SH:
            sh_path = REPO_ROOT / rel
            py_path = REPO_ROOT / (rel[:-3] + ".py")
            self.assertFalse(sh_path.exists(), f"{rel} must be deleted")
            self.assertTrue(py_path.is_file(), f"{py_path} must exist")
            self.assertTrue(os.access(py_path, os.X_OK), f"{py_path} must be executable")

    def test_exact_24_sh_remain_under_android_desktop(self):
        actual = sorted(
            p.relative_to(REPO_ROOT).as_posix()
            for p in DESKTOP.rglob("*.sh")
        )
        self.assertEqual(actual, list(EXPECTED_REMAINING_24_SH))
        self.assertEqual(len(actual), 24)
        self.assertIn("android/desktop/pc-ab-device/probe-unit.sh", actual)
        self.assertIn("android/desktop/pc-ab-device/uefi-keys/vm-chain-609d34.sh", actual)

    def test_no_active_caller_references_deleted_sh(self):
        deleted_basenames = [
            "apply-gralloc-keep-stdio.sh",
            "apply-graphics-mapper-labels.sh",
            "apply-itonami-launcher.sh",
            "apply-setupwizard-welcome.sh",
            "apply-swcodec-seccomp.sh",
            "apply-taskbar-default.sh",
            "apply-wifi-sta-overlay.sh",
            "apply-bootanimation.sh",
            "apply-agent-access.sh",
            "apply-pc-avb-build.sh",
            "apply-pc-avb-disk.sh",
            "apply-shipping-debug-lockdown.sh",
            "run-python-test.sh",
        ]
        caller_files = [
            REPO_ROOT / "android/desktop/mainline-generic/robotnix/awai-ab.nix",
            REPO_ROOT / "android/desktop/mainline-generic/robotnix/awai-pc.nix",
            REPO_ROOT / "android/desktop/pc-ab-device/BUILD.bazel",
            REPO_ROOT / "android/desktop/mainline-generic/test_close_factory_reset.py",
            REPO_ROOT / "android/desktop/pc-ab-device/test_diagnostics_off.py",
            REPO_ROOT / "android/desktop/pc-ab-device/test_gpu_sysfs.py",
            REPO_ROOT / "android/desktop/pc-ab-device/test_home_apps.py",
            REPO_ROOT / "android/desktop/pc-ab-device/test_rtw8851be.py",
            REPO_ROOT / "android/desktop/mainline-bootanimation/README.md",
            REPO_ROOT / "android/desktop/mainline-generic/README.md",
            REPO_ROOT / "android/desktop/pc-ab-device/README.md",
            REPO_ROOT / "android/desktop/pc-ab-device/agent-access/README.md",
            REPO_ROOT / "android/desktop/target-files/README.md",
            REPO_ROOT / "android/desktop/pc-ab-device/osdk/decisions-7735hs.json",
            REPO_ROOT / "android/desktop/pc-ab-device/osdk/route-7735hs-wired-adb.json",
            REPO_ROOT / "scripts/operator/virtio-dryrun/make-kit.sh",
            REPO_ROOT / "scripts/operator/virtio-dryrun/build-inside.sh",
            REPO_ROOT / "scripts/operator/virtio-dryrun/check-home-store-integration.py",
            REPO_ROOT / "scripts/operator/virtio-dryrun/virtio-dryrun.test.mts",
            REPO_ROOT / "scripts/operator/virtio-dryrun/README.md",
        ]
        for path in caller_files:
            text = path.read_text(encoding="utf-8")
            for name in deleted_basenames:
                self.assertNotIn(name, text, f"stale reference to {name} in {path}")
            self.assertNotRegex(text, r"(?<![A-Za-z0-9_-])apply\.sh(?![A-Za-z0-9_-])", f"stale apply.sh reference in {path}")


if __name__ == "__main__":
    unittest.main()
