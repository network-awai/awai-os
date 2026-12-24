# SPDX-License-Identifier: Apache-2.0
"""AWAI-4095: setup takes the time zone from the region, and every build path applies that patch."""
from pathlib import Path
import re
import unittest

HERE = Path(__file__).resolve().parent
NAME = "setupwizard-region-time-zone"
PATCH = HERE / "patches" / f"{NAME}.patch"


class RegionTimeZonePatchTest(unittest.TestCase):
    def test_every_build_path_applies_it(self):
        for path in (
            HERE / "apply-setupwizard-welcome.py",
            HERE / "robotnix/awai-pc.nix",
            HERE.parent / "pc-ab-device/osdk/fleet-builders.mts",
        ):
            self.assertIn(NAME, path.read_text(encoding="utf-8"), path.name)

    def test_zone_is_set_before_the_page_shows_it(self):
        added = [ln[1:].strip() for ln in PATCH.read_text(encoding="utf-8").splitlines() if re.match(r"\+(?!\+\+ )", ln)]
        self.assertIn("RegionTimeZone.toApply(Locale.getDefault(), TimeZone.getDefault().id)?.let {", added)
        self.assertIn("val region = ULocale.addLikelySubtags(ULocale.forLocale(locale)).country", added)  # plain "ja" is Japan
        self.assertIn("if (current !in UNSET && current != applied) return null", added)
        self.assertTrue(any(ln.endswith(".singleOrNull() ?: return null") for ln in added))


if __name__ == "__main__":
    unittest.main()
