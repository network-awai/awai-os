# SPDX-License-Identifier: Apache-2.0
"""AWAI-3563: no page a person can open calls the product by the name of the upstream project.

brand-inventory.json lists every text of the image that holds the name. Each one is either internal
(an address, a class name) or must be replaced by an overlay, or by the setup wizard patch."""
from pathlib import Path
import json
import re
import unittest
import xml.etree.ElementTree as ET

HERE = Path(__file__).resolve().parent
RRO = HERE / "framework-defaults-overlay/rro"
WIZARD_PATCH = HERE.parent / "mainline-generic/patches/setupwizard-awai-minimal-branding.patch"
ANDROID = "{http://schemas.android.com/apk/res/android}"
WORD = re.compile("lineage", re.I)


def overlays() -> dict[str, dict[str, dict[str, str]]]:
    out: dict[str, dict[str, dict[str, str]]] = {}
    for d in sorted(RRO.glob("AwaiBrandOverlay*")):
        target = ET.parse(d / "AndroidManifest.xml").getroot().find("overlay").get(ANDROID + "targetPackage")
        for lang, folder in (("en", "values"), ("ja", "values-ja")):
            f = d / "res" / folder / "strings.xml"
            if f.is_file():
                out.setdefault(target, {})[lang] = {n.get("name"): n.text or "" for n in ET.parse(f).getroot()}
    return out


def uncovered(inventory: dict, texts: dict) -> list[str]:
    left = []
    for package, names in inventory["packages"].items():
        for name, entry in names.items():
            for lang in entry["langs"]:
                if "internal" not in entry and name not in texts.get(package, {}).get(lang, {}):
                    left.append(f"{package} {lang} {name}")
    return left


class BrandOverlayTest(unittest.TestCase):
    def setUp(self):
        self.inventory = json.loads((HERE / "brand-inventory.json").read_text(encoding="utf-8"))
        self.texts = overlays()
        patch = WIZARD_PATCH.read_text(encoding="utf-8")
        wizard = {}
        for lang, folder in (("en", "values"), ("ja", "values-ja")):
            part = patch.split(f"b/app/src/main/res/{folder}/strings.xml", 1)[1].split("diff --git ")[0]
            wizard[lang] = dict(re.findall(r'^\+    <string name="(\w+)"[^>]*>(.*)</string>$', part, re.M))
        self.texts["org.lineageos.setupwizard"] = wizard

    def test_every_listed_text_is_replaced(self):
        self.assertEqual(uncovered(self.inventory, self.texts), [])

    def test_a_missing_replacement_is_found(self):
        del self.texts["org.lineageos.lineageparts"]["ja"]["anonymous_statistics_title"]
        self.assertEqual(uncovered(self.inventory, self.texts), ["org.lineageos.lineageparts ja anonymous_statistics_title"])

    def test_no_replacement_holds_the_name(self):
        for package, langs in self.texts.items():
            for lang, names in langs.items():
                for name, text in names.items():
                    self.assertIsNone(WORD.search(re.sub(r"<[^>]*>", "", text)), f"{package} {lang} {name}: {text}")

    def test_japanese_exists_wherever_english_is_a_sentence(self):
        for package, langs in self.texts.items():
            for name, text in langs["en"].items():
                if " " in text and not text.startswith("Awai OS") and "wizard" not in package:
                    self.assertIn(name, langs.get("ja", {}), f"{package} {name}")

    def test_every_overlay_is_in_the_product(self):
        makefile = (HERE / "framework-defaults-overlay/framework-defaults-overlay.mk").read_text(encoding="utf-8").split()
        for d in RRO.iterdir():
            self.assertIn(d.name, makefile)
            self.assertIn(f'name: "{d.name}"', (d / "Android.bp").read_text(encoding="utf-8"))

    def test_the_upstream_legal_link_is_not_a_property(self):
        patch = (HERE / "patches/vendor-lineage-no-upstream-legal-link.patch").read_text(encoding="utf-8")
        self.assertIn("-    ro.lineagelegal.url=https://lineageos.org/legal\n", patch)
        self.assertIn('"vendor-lineage-no-upstream-legal-link.patch"', (HERE / "apply.py").read_text(encoding="utf-8"))


class NoAttestationServer(unittest.TestCase):
    def test_the_product_names_no_server_for_attestation_keys(self):
        """AWAI-4345: an empty host name is what keeps AOSP's key provisioning from asking a server."""
        mk = (RRO.parent / "framework-defaults-overlay.mk").read_text()
        props = dict(re.findall(r"^\s+(remote_provisioning\.[a-z_.]+)=(\S*?)\s*\\?$", mk, re.M))
        self.assertEqual(props, {"remote_provisioning.hostname": "", "remote_provisioning.tee.rkp_only": "0",
                                 "remote_provisioning.strongbox.rkp_only": "0"})


if __name__ == "__main__":
    unittest.main()
