from datetime import datetime, timedelta, timezone
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
import zipfile

module_path = Path(__file__).with_name("delegated-sign.py")
spec = importlib.util.spec_from_file_location("delegated_sign", module_path)
signer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(signer)

NOW = datetime(2026, 12, 6, 5, 0, tzinfo=timezone.utc)


def request(**changes):
    return {"key": "ota-release", "kind": "ota-payload", "build": 1796450120, "issue": "AWAI-4298",
            "digest": "11" * 32, **changes}


def entry(**changes):
    return {"key": "ota-release", "kind": "ota-payload", "build": 1796450119, "issue": "AWAI-1",
            "digest": "22" * 32, "time": (NOW - timedelta(hours=1)).isoformat(), **changes}


class RulesTest(unittest.TestCase):
    def refused(self, text, *args):
        with self.assertRaisesRegex(signer.Refused, text):
            signer.decide(*args)

    def test_a_newer_build_for_a_delegated_key_is_allowed(self):
        signer.decide(request(), [entry()], NOW, False)
        signer.decide(request(kind="ota-whole-file", build=1796450119), [entry()], NOW, False)

    def test_keys_outside_the_delegation_are_refused(self):
        for key in ("uefi-pk", "uefi-kek", "release-manifest", "something-else"):
            self.refused("not delegated", request(key=key), [], NOW, False)

    def test_a_use_outside_the_delegation_is_refused(self):
        self.refused("not a use", request(kind="apk"), [], NOW, False)
        # Each key signs only its own kind of digest.
        self.refused("not a use", request(key="avb-release", kind="ota-payload"), [], NOW, False)
        self.refused("not a use", request(kind="vbmeta"), [], NOW, False)
        signer.decide(request(key="avb-release", kind="vbmeta"), [], NOW, False)

    def test_build_numbers_are_tracked_per_key(self):
        # The vbmeta of a build is signed before its OTA, so the keys do not share a counter.
        signer.decide(request(build=1796450119), [entry(key="avb-release", kind="vbmeta", build=1796450120)], NOW, False)

    def test_an_older_build_is_refused(self):
        self.refused("older than build 1796450119", request(build=1796450118), [entry()], NOW, False)

    def test_apk_keys_sign_only_their_packages(self):
        # AWAI-4357, AWAI-4296: the platform key may sign the setup wizard and the Updater, and nothing else.
        apk = dict(kind="apk", build=7)
        signer.decide(request(key="platform-apk", package="org.lineageos.setupwizard", **apk), [], NOW, False)
        signer.decide(request(key="platform-apk", package="org.lineageos.updater", **apk), [], NOW, False)
        self.refused("may sign only", request(key="platform-apk", package="com.android.settings", **apk), [], NOW, False)
        self.refused("may sign only", request(key="platform-apk", **apk), [], NOW, False)
        self.refused("may sign only", request(key="releasekey-apk", package="network.awai.home", **apk), [], NOW, False)
        signer.decide(request(key="home-apk", package="network.awai.home", **apk), [], NOW, False)
        self.refused("may sign only", request(key="home-apk", package="network.awai.store", **apk), [], NOW, False)

    def test_build_numbers_are_tracked_per_package_for_a_shared_key(self):
        limited = signer.KEYS["home-apk"]["packages"]
        signer.KEYS["home-apk"]["packages"] = ("network.awai.home", "network.awai.store")
        self.addCleanup(signer.KEYS["home-apk"].__setitem__, "packages", limited)
        signed = [entry(key="home-apk", kind="apk", package="network.awai.store", build=30)]
        signer.decide(request(key="home-apk", kind="apk", package="network.awai.home", build=16), signed, NOW, False)
        self.refused("older than build 30", request(key="home-apk", kind="apk", package="network.awai.store",
                                                    build=29), signed, NOW, False)

    def test_an_issue_is_required(self):
        self.refused("Linear issue", request(issue="later"), [], NOW, False)

    def test_the_stop_file_refuses_everything(self):
        self.refused("stopped", request(), [], NOW, True)

    def test_the_daily_limit_counts_only_the_last_24_hours(self):
        old = [entry(digest=f"{n:064x}", time=(NOW - timedelta(hours=30)).isoformat()) for n in range(20)]
        signer.decide(request(), old, NOW, False)
        recent = [entry(digest=f"{n:064x}") for n in range(signer.DAILY_LIMIT)]
        self.refused("last 24 hours", request(), recent, NOW, False)

    def test_the_owner_set_limit_and_ceiling_to_100(self):
        # Owner decision 2026-12-19 (AWAI-4296): 100 signatures per rolling 24 h, ceiling 100.
        self.assertEqual((signer.DAILY_LIMIT, signer.HARD_CEILING), (100, 100))

    def test_an_osdk_limit_raises_the_window_up_to_the_ceiling_only_while_valid(self):
        # The mechanism, checked with a default below the ceiling (the 2026-12-09 values).
        for name, value in (("DAILY_LIMIT", 12), ("HARD_CEILING", 24)):
            self.addCleanup(setattr, signer, name, getattr(signer, name))
            setattr(signer, name, value)
        with TemporaryDirectory() as d:
            state = Path(d)
            self.assertEqual(signer.effective_limit(state, NOW), signer.DAILY_LIMIT)
            def write(**f):
                (state / "limit.json").write_text(json.dumps({"policy": "signer-limit", "limit": 17,
                    "expires": (NOW + timedelta(hours=6)).isoformat(), **f}))
            write()
            self.assertEqual(signer.effective_limit(state, NOW), 17)
            write(limit=99)
            self.assertEqual(signer.effective_limit(state, NOW), signer.HARD_CEILING)
            write(limit=3)
            self.assertEqual(signer.effective_limit(state, NOW), signer.DAILY_LIMIT)
            write(expires=(NOW - timedelta(minutes=1)).isoformat())
            self.assertEqual(signer.effective_limit(state, NOW), signer.DAILY_LIMIT)
            write(expires=(NOW + timedelta(hours=48)).isoformat())
            self.assertEqual(signer.effective_limit(state, NOW), signer.DAILY_LIMIT)
            write(policy="other")
            self.assertEqual(signer.effective_limit(state, NOW), signer.DAILY_LIMIT)
            (state / "limit.json").write_text("{")
            self.assertEqual(signer.effective_limit(state, NOW), signer.DAILY_LIMIT)
        recent = [entry(digest=f"{n:064x}") for n in range(signer.DAILY_LIMIT)]
        signer.decide(request(), recent, NOW, False, 17)
        self.refused("17 signatures", request(), recent + [entry(digest=f"{n:064x}") for n in range(20, 25)], NOW, False, 17)

    def test_a_digest_is_signed_once(self):
        self.refused("already signed", request(digest="22" * 32, build=1796450119), [entry()], NOW, False)


class LedgerTest(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.state = Path(scratch.name)

    def test_entries_chain_and_an_edit_is_detected(self):
        entries = []
        for number in range(3):
            entries.append(signer.append_ledger(self.state, entries, entry(digest=f"{number:064x}")))
        self.assertEqual([item["n"] for item in signer.read_ledger(self.state)], [1, 2, 3])
        path = self.state / "ledger.jsonl"
        lines = path.read_bytes().splitlines()
        lines[1] = lines[1].replace(b"1796450119", b"1796450110")
        path.write_bytes(b"\n".join(lines) + b"\n")
        with self.assertRaisesRegex(signer.Refused, "broken at line 3"):
            signer.read_ledger(self.state)

    def test_a_removed_line_is_detected(self):
        entries = []
        for number in range(3):
            entries.append(signer.append_ledger(self.state, entries, entry(digest=f"{number:064x}")))
        path = self.state / "ledger.jsonl"
        path.write_bytes(b"\n".join(path.read_bytes().splitlines()[1:]) + b"\n")
        with self.assertRaisesRegex(signer.Refused, "broken at line 1"):
            signer.read_ledger(self.state)


@unittest.skipUnless(shutil.which("openssl"), "openssl is needed for the signing path")
class SignTest(unittest.TestCase):
    """The whole path with a throwaway key in place of the vault."""

    @classmethod
    def setUpClass(cls):
        cls.scratch = TemporaryDirectory()
        root = Path(cls.scratch.name)
        cls.key = subprocess.run(["openssl", "genrsa", "4096"], capture_output=True, check=True).stdout
        cls.cert = root / "test.x509.pem"
        subprocess.run(["openssl", "req", "-new", "-x509", "-key", "/dev/stdin", "-days", "1", "-subj",
                        "/CN=delegated-sign-test", "-out", cls.cert], input=cls.key, capture_output=True, check=True)
        der = subprocess.run(["openssl", "x509", "-in", cls.cert, "-outform", "DER"], capture_output=True, check=True).stdout
        cls.pinned = signer.KEYS["ota-release"]["certificate_sha256"]
        signer.KEYS["ota-release"]["certificate_sha256"] = sha256(der).hexdigest()

    @classmethod
    def tearDownClass(cls):
        signer.KEYS["ota-release"]["certificate_sha256"] = cls.pinned
        cls.scratch.cleanup()

    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.state = self.root / "state"

    def args(self, **changes):
        return SimpleNamespace(**{"state": self.state, "key": "ota-release", "kind": "ota-payload", "build": 1796450120,
                                  "issue": "AWAI-4298", "cert": self.cert, "digest": None, "artifact": None,
                                  "out": self.root / "out.sig", "session": "test", **changes})

    def test_a_payload_digest_is_signed_and_recorded(self):
        digest = self.root / "payload.digest"
        digest.write_bytes(sha256(b"payload").digest())
        signer.sign(self.args(digest=digest), now=NOW, key_loader=lambda key: self.key)
        signature = (self.root / "out.sig").read_bytes()
        self.assertEqual(len(signature), 512)
        public = self.root / "public.pem"
        public.write_bytes(subprocess.run(["openssl", "x509", "-in", self.cert, "-noout", "-pubkey"],
                                          capture_output=True, check=True).stdout)
        verified = subprocess.run(["openssl", "pkeyutl", "-verify", "-pubin", "-inkey", public, "-pkeyopt",
                                   "digest:sha256", "-in", digest, "-sigfile", self.root / "out.sig"], capture_output=True)
        self.assertEqual(verified.returncode, 0)
        (recorded,) = signer.read_ledger(self.state)
        self.assertEqual(recorded["signature_sha256"], sha256(signature).hexdigest())
        self.assertEqual((recorded["build"], recorded["issue"], recorded["session"]), (1796450120, "AWAI-4298", "test"))
        self.assertFalse((self.state / "pending.digest").exists())

    def test_the_whole_file_digest_is_computed_from_the_archive(self):
        archive = self.root / "ota.zip"
        with zipfile.ZipFile(archive, "w") as package:
            package.writestr("payload.bin", b"payload")
        signer.sign(self.args(kind="ota-whole-file", artifact=archive), now=NOW, key_loader=lambda key: self.key)
        (recorded,) = signer.read_ledger(self.state)
        self.assertEqual(recorded["digest"], sha256(archive.read_bytes()[:-2]).hexdigest())
        self.assertEqual(recorded["artifact_sha256"], sha256(archive.read_bytes()).hexdigest())
        with self.assertRaisesRegex(signer.Refused, "computed here"):
            signer.sign(self.args(kind="ota-whole-file", digest=archive, out=self.root / "b.sig"), now=NOW,
                        key_loader=lambda key: self.key)

    def test_a_refusal_leaves_no_signature_and_no_record(self):
        digest = self.root / "payload.digest"
        digest.write_bytes(sha256(b"payload").digest())
        self.state.mkdir()
        (self.state / "STOP").write_text("owner stop\n")
        loaded = []
        with self.assertRaisesRegex(signer.Refused, "stopped"):
            signer.sign(self.args(digest=digest), now=NOW, key_loader=lambda key: loaded.append(key))
        self.assertEqual(loaded, [])  # the key is not read when the rules refuse
        self.assertFalse((self.root / "out.sig").exists())
        self.assertEqual(signer.read_ledger(self.state), [])

    def test_a_vbmeta_digest_is_signed_against_the_pinned_public_key(self):
        public = self.root / "avb-public.pem"
        public.write_bytes(subprocess.run(["openssl", "pkey", "-pubout"], input=self.key, capture_output=True, check=True).stdout)
        der = subprocess.run(["openssl", "pkey", "-pubin", "-in", public, "-outform", "DER"], capture_output=True, check=True).stdout
        pinned = signer.KEYS["avb-release"]["public_key_sha256"]
        digest = self.root / "vbmeta.digest"
        digest.write_bytes(sha256(b"vbmeta").digest())
        with self.assertRaisesRegex(signer.Refused, "public key differs"):
            signer.sign(self.args(key="avb-release", kind="vbmeta", digest=digest, cert=public), now=NOW,
                        key_loader=lambda key: self.key)
        signer.KEYS["avb-release"]["public_key_sha256"] = sha256(der).hexdigest()
        try:
            signer.sign(self.args(key="avb-release", kind="vbmeta", digest=digest, cert=public), now=NOW,
                        key_loader=lambda key: self.key)
        finally:
            signer.KEYS["avb-release"]["public_key_sha256"] = pinned
        (recorded,) = signer.read_ledger(self.state)
        self.assertEqual((recorded["key"], recorded["kind"]), ("avb-release", "vbmeta"))

    def test_a_key_that_does_not_match_the_certificate_is_refused(self):
        other = subprocess.run(["openssl", "genrsa", "2048"], capture_output=True, check=True).stdout
        digest = self.root / "payload.digest"
        digest.write_bytes(sha256(b"payload").digest())
        with self.assertRaisesRegex(signer.Refused, "does not match"):
            signer.sign(self.args(digest=digest), now=NOW, key_loader=lambda key: other)
        self.assertEqual(signer.read_ledger(self.state), [])


class PinnedCertificateTest(unittest.TestCase):
    def test_committed_certificates_match_the_pins(self):
        for key in ("agent-access-apk", "platform-apk", "releasekey-apk", "home-apk"):
            der = subprocess.run(["openssl", "x509", "-in", module_path.with_name(f"{key}.x509.pem"), "-outform", "DER"],
                                 capture_output=True, check=True).stdout
            self.assertEqual(sha256(der).hexdigest(), signer.KEYS[key]["certificate_sha256"], key)


class CheckTest(unittest.TestCase):
    def test_check_reports_the_delegation(self):
        with TemporaryDirectory() as scratch:
            result = subprocess.run(["python3", module_path, "check", "--state", scratch], capture_output=True, check=True)
        report = json.loads(result.stdout)
        self.assertEqual(report["delegatedKeys"], {"ota-release": ["ota-payload", "ota-whole-file"], "avb-release": ["vbmeta"],
                                                    "agent-access-apk": ["apk"], "platform-apk": ["apk"],
                                                    "releasekey-apk": ["apk"], "home-apk": ["apk"]})
        self.assertIn("uefi-pk", report["notDelegated"])
        self.assertEqual((report["ledgerEntries"], report["stopped"]), (0, False))


if __name__ == "__main__":
    unittest.main()


BUILD_TOOLS = Path.home() / "Library/Android/sdk/build-tools/36.1.0"
PLATFORM_JAR = Path.home() / "Library/Android/sdk/platforms/android-36/android.jar"


@unittest.skipUnless(shutil.which("openssl") and (BUILD_TOOLS / "aapt2").exists() and PLATFORM_JAR.exists(),
                     "openssl, aapt2 and an SDK android.jar are needed for the APK path")
class ApkSignTest(unittest.TestCase):
    """AWAI-4349: the APK kind, with a throwaway key in place of the vault."""

    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.state = self.root / "state"
        self.key = subprocess.run(["openssl", "genrsa", "2048"], capture_output=True, check=True).stdout
        self.cert = self.root / "apk.x509.pem"
        subprocess.run(["openssl", "req", "-new", "-x509", "-key", "/dev/stdin", "-days", "1", "-subj",
                        "/CN=agent-access-test", "-out", self.cert], input=self.key, capture_output=True, check=True)
        der = subprocess.run(["openssl", "x509", "-in", self.cert, "-outform", "DER"], capture_output=True, check=True).stdout
        pinned = signer.KEYS["agent-access-apk"]["certificate_sha256"]
        signer.KEYS["agent-access-apk"]["certificate_sha256"] = sha256(der).hexdigest()
        self.addCleanup(signer.KEYS["agent-access-apk"].__setitem__, "certificate_sha256", pinned)
        signer.APKSIGNER = str(BUILD_TOOLS / "apksigner")
        manifest = self.root / "AndroidManifest.xml"
        manifest.write_text('<manifest xmlns:android="http://schemas.android.com/apk/res/android" '
                            'package="network.awai.agentaccess.test" android:versionCode="3">'
                            '<uses-sdk android:minSdkVersion="28"/><application/></manifest>')
        self.apk = self.root / "unsigned.apk"
        subprocess.run([BUILD_TOOLS / "aapt2", "link", "-I", PLATFORM_JAR, "--manifest", manifest, "-o", self.apk],
                       capture_output=True, check=True)

    def args(self, **changes):
        return SimpleNamespace(**{"state": self.state, "key": "agent-access-apk", "kind": "apk", "build": 3,
                                  "issue": "AWAI-4349", "cert": self.cert, "digest": None, "artifact": self.apk,
                                  "out": self.root / "signed.apk", "session": "test", **changes})

    def test_an_apk_is_signed_with_the_pinned_certificate_and_recorded(self):
        signer.sign(self.args(), now=NOW, key_loader=lambda key: self.key)
        entry = signer.read_ledger(self.state)[-1]
        self.assertEqual((entry["key"], entry["kind"], entry["build"]), ("agent-access-apk", "apk", 3))
        self.assertEqual(entry["artifact_sha256"], sha256(self.apk.read_bytes()).hexdigest())
        self.assertEqual(entry["signature_sha256"], sha256((self.root / "signed.apk").read_bytes()).hexdigest())
        self.assertFalse((self.state / "pending.apk").exists())

    def test_the_same_apk_is_signed_once(self):
        signer.sign(self.args(), now=NOW, key_loader=lambda key: self.key)
        with self.assertRaises(signer.Refused):
            signer.sign(self.args(out=self.root / "again.apk"), now=NOW, key_loader=lambda key: self.key)

    def test_a_key_for_another_certificate_is_refused_without_output_or_record(self):
        other = subprocess.run(["openssl", "genrsa", "2048"], capture_output=True, check=True).stdout
        with self.assertRaises(signer.Refused):
            signer.sign(self.args(), now=NOW, key_loader=lambda key: other)
        self.assertFalse((self.root / "signed.apk").exists())
        self.assertEqual(signer.read_ledger(self.state), [])

    def pin(self, key):
        der = subprocess.run(["openssl", "x509", "-in", self.cert, "-outform", "DER"], capture_output=True, check=True).stdout
        pinned = signer.KEYS[key]["certificate_sha256"]
        signer.KEYS[key]["certificate_sha256"] = sha256(der).hexdigest()
        self.addCleanup(signer.KEYS[key].__setitem__, "certificate_sha256", pinned)
        signer.AAPT2 = str(BUILD_TOOLS / "aapt2")

    def test_a_package_limited_key_refuses_another_package_before_loading_the_key(self):
        self.pin("platform-apk")
        def must_not_load(key):
            raise AssertionError("the key was loaded")
        with self.assertRaisesRegex(signer.Refused, "may sign only"):
            signer.sign(self.args(key="platform-apk"), now=NOW, key_loader=must_not_load)
        self.assertEqual(signer.read_ledger(self.state), [])

    def test_the_build_must_be_the_apk_version_code(self):
        self.pin("platform-apk")
        with self.assertRaisesRegex(signer.Refused, "versionCode 3"):
            signer.sign(self.args(key="platform-apk", build=4), now=NOW, key_loader=lambda key: self.key)

    def test_an_allowed_package_is_signed_and_its_package_recorded(self):
        self.pin("platform-apk")
        limited = signer.KEYS["platform-apk"]["packages"]
        signer.KEYS["platform-apk"]["packages"] = ("network.awai.agentaccess.test",)
        self.addCleanup(signer.KEYS["platform-apk"].__setitem__, "packages", limited)
        signer.sign(self.args(key="platform-apk"), now=NOW, key_loader=lambda key: self.key)
        entry = signer.read_ledger(self.state)[-1]
        self.assertEqual((entry["key"], entry["package"], entry["build"]), ("platform-apk", "network.awai.agentaccess.test", 3))

    def test_the_apk_key_signs_nothing_but_apks(self):
        digest = self.root / "d"
        digest.write_bytes(b"\0" * 32)
        with self.assertRaises(signer.Refused):
            signer.sign(self.args(kind="ota-payload", artifact=None, digest=digest), now=NOW,
                        key_loader=lambda key: self.key)
