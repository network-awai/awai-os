# SPDX-License-Identifier: Apache-2.0
"""AWAI-4683: minimal LineageSetupWizard script, Awai OS branding, and zero overlap with existing patches."""
from pathlib import Path
import re
import unittest

HERE = Path(__file__).resolve().parent
PATCHES = HERE / "patches"
NAME = "setupwizard-awai-minimal-branding.patch"
BUILDERS_MTS = HERE.parent / "pc-ab-device/osdk/fleet-builders.mts"
OTHER_PATCHES = (
    "setupwizard-awai-desktop-welcome.patch",
    "setupwizard-close-factory-reset.patch",
    "setupwizard-itonami-taskbar-navigation.patch",
    "setupwizard-region-time-zone.patch",
)


def touched_files(patch_path: Path) -> set[str]:
    return {
        m.group(1)
        for m in re.finditer(r"^diff --git a/(\S+) b/\S+$", patch_path.read_text(encoding="utf-8"), re.M)
    }


def section(patch_text: str, suffix: str) -> str:
    for part in patch_text.split("diff --git ")[1:]:
        if part.splitlines()[0].endswith(suffix):
            return part
    raise AssertionError(f"{NAME} does not modify {suffix}")


class MinimalBrandingPatchTest(unittest.TestCase):
    def test_script_trims_redundant_steps_and_preserves_required_flow(self):
        script_diff = section((PATCHES / NAME).read_text(encoding="utf-8"), "lineage_wizard_script.xml")
        for removed in ('id="restore"', 'id="recovery_update"', 'id="lineage_settings"', 'id="theme_settings"'):
            self.assertIn("-" + "        " + removed, script_diff)
        for target in ('wizard:action="location_settings"', 'wizard:action="biometric_settings"', 'wizard:action="navigation_settings"'):
            self.assertIn("         <result " + target + " />", script_diff)
        added = [ln[1:] for ln in script_diff.splitlines() if re.match(r"\+(?!\+\+ )", ln)]
        for dropped_action in ("restore", "recovery_update", "lineage_settings", "theme_settings"):
            self.assertFalse(any(f'action="{dropped_action}"' in ln for ln in added), dropped_action)

    def test_strings_replace_lineageos_with_awai_os(self):
        text = (PATCHES / NAME).read_text(encoding="utf-8")
        for rel in ("res/values/strings.xml", "res/values-ja/strings.xml"):
            part = section(text, rel)
            added = "\n".join(ln[1:] for ln in part.splitlines() if re.match(r"\+(?!\+\+ )", ln))
            self.assertNotIn("LineageOS", added, rel)
            self.assertNotIn("Lineage Recovery", added, rel)
            self.assertIn("Awai OS", added, rel)
        en_added = "\n".join(ln[1:] for ln in section(text, "res/values/strings.xml").splitlines() if re.match(r"\+(?!\+\+ )", ln))
        self.assertIn('<string name="os_name" translatable="false">Awai OS</string>', en_added)
        self.assertIn("https://awai.network/legal", en_added)

    def test_zero_overlap_with_other_setupwizard_patches(self):
        mine = touched_files(PATCHES / NAME)
        self.assertEqual(
            mine,
            {
                "app/src/main/res/raw/lineage_wizard_script.xml",
                "app/src/main/res/values/strings.xml",
                "app/src/main/res/values-ja/strings.xml",
            },
        )
        for other in OTHER_PATCHES:
            self.assertEqual(mine & touched_files(PATCHES / other), set(), other)

    def test_wired_into_all_build_paths_alongside_factory_reset_patch(self):
        applier = (HERE / "apply-setupwizard-welcome.py").read_text(encoding="utf-8")
        nix = (HERE / "robotnix/awai-pc.nix").read_text(encoding="utf-8")
        builders = BUILDERS_MTS.read_text(encoding="utf-8")
        for needle in (NAME.removesuffix(".patch"), "setupwizard-close-factory-reset"):
            self.assertIn(needle, applier)
            self.assertIn(needle, nix)
            self.assertIn(needle, builders)
        self.assertIn("receiver.FactoryResetReceiver", builders)


if __name__ == "__main__":
    unittest.main()
