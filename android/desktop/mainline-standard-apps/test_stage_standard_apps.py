"""Unit tests for android/desktop/mainline-standard-apps/stage-standard-apps.py (AWAI-4357).

Host-only, no network, no real Android build tools: uses minimal ZIP files and
executable stub tools (aapt2, zipalign, apksigner) plus GNU make when available.
"""

import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile


HERE = Path(__file__).resolve().parent
STAGER_PATH = HERE / "stage-standard-apps.py"
SPEC = spec_from_file_location("mainline_standard_app_stager", STAGER_PATH)
STAGER = module_from_spec(SPEC)
SPEC.loader.exec_module(STAGER)

HOME_SIGNER = "1" * 64
STORE_SIGNER = "424f814de7f56a3302f38dcb5a72ed14c2eb7692816a435145dfbc4493f849d5"
ANDROID_NS = "http://schemas.android.com/apk/res/android"


def _launcher3_manifest_xml(priority):
    attr = f' android:priority="{priority}"' if priority is not None else ""
    return (
        f'<manifest xmlns:android="{ANDROID_NS}" package="com.android.launcher3">\n'
        "  <application>\n"
        '    <activity android:name="com.android.launcher3.Launcher" android:exported="true">\n'
        f"      <intent-filter{attr}>\n"
        '        <action android:name="android.intent.action.MAIN" />\n'
        '        <category android:name="android.intent.category.HOME" />\n'
        '        <category android:name="android.intent.category.DEFAULT" />\n'
        "      </intent-filter>\n"
        "    </activity>\n"
        "  </application>\n"
        "</manifest>\n"
    )


def _xmltree(home_filter=True, home_priority=None):
    lines = [
        "N: android=http://schemas.android.com/apk/res/android (line=1)",
        "  E: manifest (line=1)",
        "    E: application (line=2)",
        "      E: activity (line=3)",
        '        A: http://schemas.android.com/apk/res/android:name(0x01010003)="network.awai.home.HomeActivity"',
        "        E: intent-filter (line=4)",
        "          E: action (line=5)",
        '            A: http://schemas.android.com/apk/res/android:name(0x01010003)="android.intent.action.MAIN"',
        "          E: category (line=6)",
        '            A: http://schemas.android.com/apk/res/android:name(0x01010003)="android.intent.category.LAUNCHER"',
    ]
    if home_filter:
        lines.append("        E: intent-filter (line=8)")
        if home_priority is not None:
            lines.append(
                f"          A: http://schemas.android.com/apk/res/android:priority(0x0101001c)={home_priority}"
            )
        lines.extend([
            "          E: action (line=9)",
            '            A: http://schemas.android.com/apk/res/android:name(0x01010003)="android.intent.action.MAIN"',
            "          E: category (line=10)",
            '            A: http://schemas.android.com/apk/res/android:name(0x01010003)="android.intent.category.HOME"',
            "          E: category (line=11)",
            '            A: http://schemas.android.com/apk/res/android:name(0x01010003)="android.intent.category.DEFAULT"',
        ])
    return "\n".join(lines) + "\n"


def _write_stub_apk(path, meta):
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("META-INF/stub-meta.json", json.dumps(meta))
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _write_stub_tools(tools_dir):
    tools_dir.mkdir(parents=True, exist_ok=True)
    py = sys.executable

    aapt2 = tools_dir / "aapt2"
    aapt2.write_text(
        f"#!{py}\n"
        "import json, sys, zipfile\n"
        "args = sys.argv[1:]\n"
        "apk = args[-1]\n"
        "with zipfile.ZipFile(apk) as z:\n"
        "    meta = json.loads(z.read('META-INF/stub-meta.json'))\n"
        "if args[:2] == ['dump', 'badging']:\n"
        "    print(meta['badging'])\n"
        "elif args[:4] == ['dump', 'xmltree', '--file', 'AndroidManifest.xml']:\n"
        "    print(meta.get('xmltree', ''))\n"
        "else:\n"
        "    sys.exit(f'unexpected aapt2 args: {args}')\n",
        encoding="utf-8",
    )
    aapt2.chmod(0o755)

    zipalign = tools_dir / "zipalign"
    zipalign.write_text(
        f"#!{py}\n"
        "import sys\n"
        "if sys.argv[1:5] != ['-c', '-P', '16', '4']:\n"
        "    sys.exit(f'unexpected zipalign args: {sys.argv[1:]}')\n",
        encoding="utf-8",
    )
    zipalign.chmod(0o755)

    apksigner = tools_dir / "apksigner"
    apksigner.write_text(
        f"#!{py}\n"
        "import json, sys, zipfile\n"
        "if sys.argv[1:3] != ['verify', '--print-certs']:\n"
        "    sys.exit(f'unexpected apksigner args: {sys.argv[1:]}')\n"
        "with zipfile.ZipFile(sys.argv[3]) as z:\n"
        "    meta = json.loads(z.read('META-INF/stub-meta.json'))\n"
        "for idx, digest in enumerate(meta['signers'], start=1):\n"
        "    print(f'Signer #{idx} certificate SHA-256 digest: {digest}')\n",
        encoding="utf-8",
    )
    apksigner.chmod(0o755)


class StageStandardAppsHomeTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.source = self.root / "lineage"
        self.tools = self.root / "build-tools"
        self.inputs = self.root / "inputs"
        self.inputs.mkdir()
        _write_stub_tools(self.tools)
        self._setup_source_tree()

    def tearDown(self):
        self._tmp.cleanup()

    def _setup_source_tree(self, launcher3_priority="-1", quickstep_priority="-1"):
        generic = self.source / "device/mainline/generic/Generic_x86_64"
        generic.mkdir(parents=True, exist_ok=True)
        (generic / "lineage_Generic_x86_64.mk").write_text("# stub product\n", encoding="utf-8")

        launcher_dir = self.source / "packages/apps/Launcher3"
        (launcher_dir / "quickstep").mkdir(parents=True, exist_ok=True)
        (launcher_dir / "AndroidManifest.xml").write_text(
            _launcher3_manifest_xml(launcher3_priority), encoding="utf-8"
        )
        (launcher_dir / "quickstep/AndroidManifest-launcher.xml").write_text(
            _launcher3_manifest_xml(quickstep_priority), encoding="utf-8"
        )

    def _make_inputs(
        self,
        *,
        include_home=True,
        home_lock_package="network.awai.home",
        home_apk_package="network.awai.home",
        home_version=16,
        home_signer=HOME_SIGNER,
        home_apk_signer=None,
        home_debuggable=False,
        home_filter=True,
        home_priority=None,
        create_home_file=True,
    ):
        store_path = self.inputs / "AwaiStore.apk"
        store_sha = _write_stub_apk(
            store_path,
            {
                "badging": (
                    "package: name='network.awai.store' versionCode='16' versionName='0.1.15'\n"
                    "launchable-activity: name='network.awai.store.StoreActivity'\n"
                ),
                "signers": [STORE_SIGNER],
            },
        )
        doc = {
            "schema": STAGER.SCHEMA,
            "apps": [
                {
                    "id": "itonami-store",
                    "package": "network.awai.store",
                    "versionCode": 16,
                    "sha256": store_sha,
                    "signerSha256": STORE_SIGNER,
                    "path": "AwaiStore.apk",
                }
            ],
        }
        if include_home:
            home_path = self.inputs / "AwaiHome.apk"
            if create_home_file:
                badging = (
                    f"package: name='{home_apk_package}' versionCode='{home_version}' versionName='0.1.15'\n"
                    "launchable-activity: name='network.awai.home.HomeActivity'\n"
                )
                if home_debuggable:
                    badging += "application-debuggable\n"
                home_sha = _write_stub_apk(
                    home_path,
                    {
                        "badging": badging,
                        "xmltree": _xmltree(home_filter=home_filter, home_priority=home_priority),
                        "signers": [home_apk_signer or home_signer],
                    },
                )
            else:
                home_sha = "a" * 64
            doc["home"] = {
                "id": "home",
                "package": home_lock_package,
                "versionCode": home_version,
                "sha256": home_sha,
                "signerSha256": home_signer,
                "path": "AwaiHome.apk",
            }
        lock_path = self.inputs / "standard-apps.lock.json"
        lock_path.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
        return lock_path

    def test_home_accepted_and_generates_product_and_default_home_inputs(self):
        lock = self._make_inputs()
        receipt_path = STAGER.stage_apps(self.source, self.tools, lock)
        stage_dir = self.source / STAGER.STAGE

        self.assertEqual(receipt_path, stage_dir / "receipt.json")
        self.assertTrue((stage_dir / "AwaiHome.apk").is_file())
        self.assertTrue((stage_dir / "AwaiStandardItonamiStore.apk").is_file())
        self.assertTrue((stage_dir / "check-home-fallback.py").is_file())

        android_bp = (stage_dir / "Android.bp").read_text(encoding="utf-8")
        self.assertIn('name: "AwaiHome"', android_bp)
        self.assertIn('apk: "AwaiHome.apk"', android_bp)
        self.assertIn('name: "AwaiStandardItonamiStore"', android_bp)
        # AWAI-4094: Home stays non-privileged (priority 0) and Launcher3 stays as fallback.
        self.assertNotIn("privileged: true", android_bp)
        self.assertNotIn("overrides:", android_bp)

        product_mk = (stage_dir / "product.mk").read_text(encoding="utf-8")
        self.assertIn("PRODUCT_PACKAGES += AwaiHome AwaiStandardItonamiStore", product_mk)
        self.assertIn("sha256sum -c --status SHA256SUMS", product_mk)
        self.assertIn("check-home-fallback.py", product_mk)

        sums = (stage_dir / "SHA256SUMS").read_text(encoding="utf-8")
        self.assertIn("  AwaiHome.apk\n", sums)
        self.assertIn("  AwaiStandardItonamiStore.apk\n", sums)

        # Receipt stays compatible with deploy/fdroid/stage-installer.py (load_lock returns only APPS).
        receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
        self.assertEqual(receipt["home"]["package"], "network.awai.home")
        self.assertEqual(receipt["home"]["path"], f"{STAGER.STAGE}/AwaiHome.apk")
        self.assertEqual([pin["id"] for pin in STAGER.load_lock(receipt_path)], ["itonami-store"])

        # Staged build-time default-home checker passes on patched Launcher3 and fails if unpatched.
        ok = subprocess.run(
            [sys.executable, str(stage_dir / "check-home-fallback.py"), str(self.source)],
            capture_output=True,
            text=True,
        )
        self.assertEqual(ok.returncode, 0, ok.stdout + ok.stderr)
        self.assertIn("AWAI_HOME_FALLBACK_OK:", ok.stdout)

        if shutil.which("make") and shutil.which("sha256sum"):
            driver = self.root / "driver.mk"
            driver.write_text(
                f"include {STAGER.STAGE}/product.mk\n"
                "all:\n"
                "\t@echo PACKAGES=$(PRODUCT_PACKAGES)\n",
                encoding="utf-8",
            )
            mk_ok = subprocess.run(
                ["make", "-f", str(driver), "all"],
                cwd=self.source,
                capture_output=True,
                text=True,
            )
            self.assertEqual(mk_ok.returncode, 0, mk_ok.stdout + mk_ok.stderr)
            self.assertIn("PACKAGES=AwaiHome AwaiStandardItonamiStore", mk_ok.stdout)

            # Revert quickstep Launcher3 priority to 0 -> product.mk must fail closed.
            (self.source / "packages/apps/Launcher3/quickstep/AndroidManifest-launcher.xml").write_text(
                _launcher3_manifest_xml(None), encoding="utf-8"
            )
            mk_fail = subprocess.run(
                ["make", "-f", str(driver), "all"],
                cwd=self.source,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(mk_fail.returncode, 0)
            self.assertIn("AWAI-4357: default-home fallback check failed", mk_fail.stderr)

    def test_missing_home_entry_in_lock_is_rejected(self):
        lock = self._make_inputs(include_home=False)
        # F-Droid callers can still read a lock without "home".
        self.assertEqual([pin["id"] for pin in STAGER.load_lock(lock)], ["itonami-store"])
        # Mainline staging fails closed when "home" is absent.
        with self.assertRaisesRegex(ValueError, "requires a 'home' entry"):
            STAGER.stage_apps(self.source, self.tools, lock)
        self.assertFalse((self.source / STAGER.STAGE).exists())

    def test_wrong_package_in_lock_is_rejected(self):
        lock = self._make_inputs(home_lock_package="com.example.not.home")
        with self.assertRaisesRegex(ValueError, "unexpected package"):
            STAGER.stage_apps(self.source, self.tools, lock)
        self.assertFalse((self.source / STAGER.STAGE).exists())

    def test_wrong_package_in_apk_badging_is_rejected(self):
        lock = self._make_inputs(home_apk_package="com.example.spoofed")
        with self.assertRaisesRegex(ValueError, "package or versionCode differs from lock"):
            STAGER.stage_apps(self.source, self.tools, lock)
        self.assertFalse((self.source / STAGER.STAGE).exists())

    def test_debug_signer_is_rejected(self):
        lock = self._make_inputs(home_signer=STAGER.KNOWN_DEBUG_SIGNER)
        with self.assertRaisesRegex(ValueError, "debug build or known debug signer"):
            STAGER.stage_apps(self.source, self.tools, lock)
        self.assertFalse((self.source / STAGER.STAGE).exists())

    def test_debuggable_home_apk_is_rejected(self):
        lock = self._make_inputs(home_debuggable=True)
        with self.assertRaisesRegex(ValueError, "debug build or known debug signer"):
            STAGER.stage_apps(self.source, self.tools, lock)
        self.assertFalse((self.source / STAGER.STAGE).exists())

    def test_signer_mismatch_is_rejected(self):
        lock = self._make_inputs(home_apk_signer="2" * 64)
        with self.assertRaisesRegex(ValueError, "pinned signing certificate"):
            STAGER.stage_apps(self.source, self.tools, lock)
        self.assertFalse((self.source / STAGER.STAGE).exists())

    def test_missing_home_apk_file_is_rejected(self):
        lock = self._make_inputs(create_home_file=False)
        with self.assertRaisesRegex(ValueError, "home: missing APK file"):
            STAGER.stage_apps(self.source, self.tools, lock)
        self.assertFalse((self.source / STAGER.STAGE).exists())

    def test_home_apk_missing_home_intent_filter_is_rejected(self):
        lock = self._make_inputs(home_filter=False)
        with self.assertRaisesRegex(ValueError, "missing MAIN/HOME/DEFAULT intent filter"):
            STAGER.stage_apps(self.source, self.tools, lock)
        self.assertFalse((self.source / STAGER.STAGE).exists())

    def test_home_apk_nonzero_priority_is_rejected(self):
        lock = self._make_inputs(home_priority="999")
        with self.assertRaisesRegex(ValueError, "non-zero android:priority"):
            STAGER.stage_apps(self.source, self.tools, lock)
        self.assertFalse((self.source / STAGER.STAGE).exists())

    def test_unpatched_launcher3_is_rejected(self):
        self._setup_source_tree(launcher3_priority="-1", quickstep_priority=None)
        lock = self._make_inputs()
        with self.assertRaisesRegex(ValueError, 'android:priority="-1"'):
            STAGER.stage_apps(self.source, self.tools, lock)
        self.assertFalse((self.source / STAGER.STAGE).exists())

    def test_murakumo_net_stages_when_present_in_lock(self):
        self.assertEqual(STAGER.APPS["murakumo-net"], ("network.awai.murakumo.net", "AwaiStandardMurakumoNet"))
        net_apk = self.inputs / "murakumo-net.apk"
        net_sha = _write_stub_apk(
            net_apk,
            {
                "badging": (
                    "package: name='network.awai.murakumo.net' versionCode='1000' versionName='0.1.0'\n"
                    "launchable-activity: name='network.awai.murakumo.net.MainActivity'\n"
                ),
                "signers": [STORE_SIGNER],
            },
        )
        lock = self._make_inputs()
        data = json.loads(lock.read_text(encoding="utf-8"))
        data["apps"].append(
            {
                "id": "murakumo-net",
                "package": "network.awai.murakumo.net",
                "versionCode": 1000,
                "sha256": net_sha,
                "signerSha256": STORE_SIGNER,
                "path": net_apk.name,
            }
        )
        lock.write_text(json.dumps(data), encoding="utf-8")
        STAGER.stage_apps(self.source, self.tools, lock)
        staged = self.source / STAGER.STAGE / "AwaiStandardMurakumoNet.apk"
        self.assertTrue(staged.is_file())
        self.assertEqual(hashlib.sha256(staged.read_bytes()).hexdigest(), net_sha)

    def test_the_japanese_keyboard_stages_when_present_in_lock(self):
        apk = self.inputs / "nyuryoku.apk"
        sha = _write_stub_apk(
            apk,
            {
                "badging": (
                    "package: name='network.awai.nyuryoku' versionCode='1' versionName='3.35.6354-awai1'\n"
                    "launchable-activity: name='org.mozc.android.inputmethod.japanese.preference.MozcFragmentPreferenceActivity'\n"
                ),
                "signers": [STORE_SIGNER],
            },
        )
        lock = self._make_inputs()
        data = json.loads(lock.read_text(encoding="utf-8"))
        data["apps"].append({
            "id": "nyuryoku", "package": "network.awai.nyuryoku", "versionCode": 1,
            "sha256": sha, "signerSha256": STORE_SIGNER, "path": apk.name,
        })
        lock.write_text(json.dumps(data), encoding="utf-8")
        STAGER.stage_apps(self.source, self.tools, lock)
        self.assertIn("AwaiStandardNyuryoku", (self.source / STAGER.STAGE / "product.mk").read_text(encoding="utf-8"))

    def _add_service_app(self, lock, app, declared):
        package = STAGER.APPS[app][0]
        apk = self.inputs / f"{app}.apk"
        sha = _write_stub_apk(apk, {
            "badging": f"package: name='{package}' versionCode='1' versionName='1'\n",
            "xmltree": f'A: http://schemas.android.com/apk/res/android:name(0x01010003)="{declared}"\n',
            "signers": [STORE_SIGNER],
        })
        data = json.loads(lock.read_text(encoding="utf-8"))
        data["apps"].append({
            "id": app, "package": package, "versionCode": 1,
            "sha256": sha, "signerSha256": STORE_SIGNER, "path": apk.name,
        })
        lock.write_text(json.dumps(data), encoding="utf-8")

    def test_the_speech_engine_stages_without_an_icon_and_without_the_reader(self):
        lock = self._make_inputs()
        self._add_service_app(lock, "yomiage", "android.intent.action.TTS_SERVICE")
        STAGER.stage_apps(self.source, self.tools, lock)
        product = (self.source / STAGER.STAGE / "product.mk").read_text(encoding="utf-8")
        self.assertIn("AwaiStandardYomiage", product)
        self.assertNotIn("AwaiStandardTalkback", product)

    def test_the_screen_reader_stages_without_an_icon(self):
        lock = self._make_inputs()
        self._add_service_app(lock, "talkback", "android.accessibilityservice.AccessibilityService")
        STAGER.stage_apps(self.source, self.tools, lock)
        self.assertIn("AwaiStandardTalkback", (self.source / STAGER.STAGE / "product.mk").read_text(encoding="utf-8"))

    def test_an_app_without_an_icon_must_declare_its_service(self):
        lock = self._make_inputs()
        self._add_service_app(lock, "yomiage", "android.intent.action.VIEW")
        with self.assertRaisesRegex(ValueError, "does not declare android.intent.action.TTS_SERVICE"):
            STAGER.stage_apps(self.source, self.tools, lock)

    def test_any_other_app_still_needs_an_icon(self):
        lock = self._make_inputs()
        self._add_service_app(lock, "nyuryoku", "android.view.InputMethod")
        with self.assertRaisesRegex(ValueError, "no MAIN/LAUNCHER activity"):
            STAGER.stage_apps(self.source, self.tools, lock)

    def test_kagitaba_and_burauza_stage_when_present_in_lock(self):
        self.assertEqual(STAGER.APPS["kagitaba"], ("network.awai.kagitaba", "AwaiStandardKagitaba"))
        self.assertEqual(STAGER.APPS["burauza"], ("network.awai.burauza", "AwaiStandardBurauza"))
        # Omitted from lock: staging still succeeds cleanly (main stays green before signed APKs exist).
        base_lock = self._make_inputs()
        data = json.loads(base_lock.read_text(encoding="utf-8"))
        kagitaba_apk = self.inputs / "kagitaba.apk"
        kagitaba_sha = _write_stub_apk(
            kagitaba_apk,
            {
                "badging": (
                    "package: name='network.awai.kagitaba' versionCode='1000' versionName='0.1.0'\n"
                    "launchable-activity: name='network.awai.kagitaba.MainActivity'\n"
                ),
                "signers": [STORE_SIGNER],
            },
        )
        burauza_apk = self.inputs / "burauza.apk"
        burauza_sha = _write_stub_apk(
            burauza_apk,
            {
                "badging": (
                    "package: name='network.awai.burauza' versionCode='1000' versionName='0.1.0'\n"
                    "launchable-activity: name='network.awai.burauza.MainActivity'\n"
                ),
                "signers": [STORE_SIGNER],
            },
        )
        data["apps"].extend([
            {
                "id": "kagitaba",
                "package": "network.awai.kagitaba",
                "versionCode": 1000,
                "sha256": kagitaba_sha,
                "signerSha256": STORE_SIGNER,
                "path": kagitaba_apk.name,
            },
            {
                "id": "burauza",
                "package": "network.awai.burauza",
                "versionCode": 1000,
                "sha256": burauza_sha,
                "signerSha256": STORE_SIGNER,
                "path": burauza_apk.name,
            },
        ])
        base_lock.write_text(json.dumps(data), encoding="utf-8")
        receipt_path = STAGER.stage_apps(self.source, self.tools, base_lock)
        for module, expected_sha in (
            ("AwaiStandardKagitaba", kagitaba_sha),
            ("AwaiStandardBurauza", burauza_sha),
        ):
            staged = self.source / STAGER.STAGE / f"{module}.apk"
            self.assertTrue(staged.is_file())
            self.assertEqual(hashlib.sha256(staged.read_bytes()).hexdigest(), expected_sha)
        bp = (self.source / STAGER.STAGE / "Android.bp").read_text(encoding="utf-8")
        product = (self.source / STAGER.STAGE / "product.mk").read_text(encoding="utf-8")
        receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
        self.assertIn('name: "AwaiStandardKagitaba"', bp)
        self.assertIn('name: "AwaiStandardBurauza"', bp)
        self.assertIn("AwaiStandardKagitaba", product)
        self.assertIn("AwaiStandardBurauza", product)
        self.assertEqual(
            {entry["id"]: entry["package"] for entry in receipt["apps"]},
            {
                "itonami-store": "network.awai.store",
                "kagitaba": "network.awai.kagitaba",
                "burauza": "network.awai.burauza",
            },
        )

    def test_kagitaba_or_burauza_mismatched_package_is_rejected(self):
        for app_id, wrong_pkg in (
            ("kagitaba", "network.awai.burauza"),
            ("burauza", "network.awai.kagitaba"),
        ):
            with self.subTest(app_id=app_id):
                lock = self._make_inputs()
                data = json.loads(lock.read_text(encoding="utf-8"))
                apk = self.inputs / f"{app_id}-bad.apk"
                sha = _write_stub_apk(
                    apk,
                    {
                        "badging": (
                            f"package: name='{wrong_pkg}' versionCode='1000' versionName='0.1.0'\n"
                            f"launchable-activity: name='{wrong_pkg}.MainActivity'\n"
                        ),
                        "signers": [STORE_SIGNER],
                    },
                )
                data["apps"].append(
                    {
                        "id": app_id,
                        "package": wrong_pkg,
                        "versionCode": 1000,
                        "sha256": sha,
                        "signerSha256": STORE_SIGNER,
                        "path": apk.name,
                    }
                )
                lock.write_text(json.dumps(data), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "unexpected package"):
                    STAGER.stage_apps(self.source, self.tools, lock)
                self.assertFalse((self.source / STAGER.STAGE).exists())


class MurakumoPins(unittest.TestCase):
    """native-pins.json follows the source, so the Murakumo in a lock needs the pins of its own commit (AWAI-4953)."""

    def test_every_locked_murakumo_has_its_pins(self):
        root = HERE.parents[2]
        pins = root / "apps/murakumo/released-pins"
        recipes = (root / "android/desktop/pc-ab-device/osdk/build-recipes.mts").read_text()
        for lock in sorted(HERE.glob("lock-*.json")):
            for app in json.loads(lock.read_text())["apps"]:
                if app["package"] != "network.awai.murakumo":
                    continue
                with self.subTest(lock=lock.name):
                    self.assertTrue((pins / f"{app['sha256']}.json").is_file(), "no released-pins file for the signed APK")
                    self.assertIn(f"| `{app['sha256'][:8]}…` | {app['versionCode']} ", (pins / "README.md").read_text())
                    self.assertIn(f'"apps/murakumo/released-pins/{app["sha256"]}.json"', recipes)


if __name__ == "__main__":
    unittest.main()
