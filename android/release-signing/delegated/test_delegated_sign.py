from datetime import datetime, timedelta, timezone
from hashlib import sha256
import base64
import importlib.util
import json
from pathlib import Path
import shutil
import fcntl
import struct
import subprocess
import threading
import time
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
        # AWAI-4357, AWAI-4296, AWAI-3595 (orca:item:1473#e25388), AWAI-4683 (orca:item:1550#e31437):
        # the platform key may sign the setup wizard, the Updater, DocumentsUI, and LineageSettingsProvider, and nothing else.
        apk = dict(kind="apk", build=7)
        signer.decide(request(key="platform-apk", package="org.lineageos.setupwizard", **apk), [], NOW, False)
        signer.decide(request(key="platform-apk", package="org.lineageos.updater", **apk), [], NOW, False)
        signer.decide(request(key="platform-apk", package="com.android.documentsui", **apk), [], NOW, False)
        signer.decide(request(key="platform-apk", package="org.lineageos.lineagesettings", **apk), [], NOW, False)
        self.refused("may sign only", request(key="platform-apk", package="com.android.settings", **apk), [], NOW, False)
        self.refused("may sign only", request(key="platform-apk", **apk), [], NOW, False)
        self.refused("may sign only", request(key="releasekey-apk", package="network.awai.home", **apk), [], NOW, False)
        signer.decide(request(key="home-apk", package="network.awai.home", **apk), [], NOW, False)
        self.refused("may sign only", request(key="home-apk", package="network.awai.store", **apk), [], NOW, False)

    def test_keychain_apk_keys_sign_only_their_packages(self):
        apk = dict(kind="apk", build=1000)
        expected = {
            "kagitaba-apk": "network.awai.kagitaba",
            "burauza-apk": "network.awai.burauza",
            "inference-broker-apk": "network.awai.inference.broker",
        }
        for key, pkg in expected.items():
            signer.decide(request(key=key, package=pkg, **apk), [], NOW, False)
            self.refused("may sign only", request(key=key, package="network.awai.home", **apk), [], NOW, False)
            self.refused("may sign only", request(key=key, **apk), [], NOW, False)

    def test_platform_key_tracks_documentsui_version_code_independently(self):
        # AWAI-3595 / AWAI-4605 (orca:item:1473#e25388): com.android.documentsui keeps its own versionCode counter.
        signed = [
            entry(key="platform-apk", kind="apk", package="org.lineageos.updater", build=30),
            entry(key="platform-apk", kind="apk", package="com.android.documentsui", build=17, digest="33" * 32),
        ]
        signer.decide(request(key="platform-apk", kind="apk", package="com.android.documentsui", build=17, digest="44" * 32), signed, NOW, False)
        self.refused("older than build 17", request(key="platform-apk", kind="apk", package="com.android.documentsui", build=16, digest="55" * 32), signed, NOW, False)

    def test_platform_key_tracks_lineagesettings_version_code_independently(self):
        # AWAI-4683 / AWAI-4694 / AWAI-3563 (orca:item:1550#e31437): org.lineageos.lineagesettings keeps its own versionCode counter.
        signed = [
            entry(key="platform-apk", kind="apk", package="org.lineageos.updater", build=30),
            entry(key="platform-apk", kind="apk", package="org.lineageos.lineagesettings", build=37, digest="66" * 32),
        ]
        signer.decide(request(key="platform-apk", kind="apk", package="org.lineageos.lineagesettings", build=37, digest="77" * 32), signed, NOW, False)
        self.refused("older than build 37", request(key="platform-apk", kind="apk", package="org.lineageos.lineagesettings", build=36, digest="88" * 32), signed, NOW, False)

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


def make_vbmeta(rollback_index=5, public_key=b"K" * 1032, location=0, descriptors=b"D" * 64, algorithm=2):
    """A SHA256_RSA4096 vbmeta image as avbtool lays it out: header, 576-byte authentication block, auxiliary block."""
    aux = public_key + descriptors
    aux += b"\0" * (-len(aux) % 64)
    header = bytearray(256)
    header[:4] = b"AVB0"
    struct.pack_into(">QQI", header, 12, 576, len(aux), algorithm)
    struct.pack_into(">QQQQQQ", header, 32, 0, 32, 32, 512, 0, len(public_key))
    struct.pack_into(">QQ", header, 96, len(public_key), len(descriptors))
    struct.pack_into(">QII", header, 112, rollback_index, 0, location)
    return bytes(header) + b"\0" * 576 + aux


def vbmeta_digest(image):
    return sha256(image[:256] + image[256 + 576:]).hexdigest()


REFERENCE = make_vbmeta()
PRODUCTION_VBMETA = dict(key="avb-release", kind="vbmeta", build=1796450141, digest=vbmeta_digest(REFERENCE))


def rehearsal(**changes):
    return {"key": "avb-release", "kind": "vbmeta-image", "build": 1796450901, "issue": "AWAI-1336",
            "digest": "33" * 32, "stream": "rehearsal", "rollback_index": 5, "rollback_location": 0,
            "reference_digest": vbmeta_digest(REFERENCE), "reference_rollback_index": 5,
            "reference_rollback_location": 0, "public_key_matches": True, **changes}


class RehearsalRulesTest(unittest.TestCase):
    """Owner decision 2026-12-19 (item 1341): the rehearsal stream of the production AVB key."""

    def refused(self, text, *args):
        with self.assertRaisesRegex(signer.Refused, text):
            signer.decide(*args)

    def test_a_rehearsal_build_needs_the_reserved_range(self):
        signer.decide(rehearsal(), [entry(**PRODUCTION_VBMETA)], NOW, False)
        for build in (1796450142, 1796450899, 1796451000):
            self.refused("rehearsal build number", rehearsal(build=build), [entry(**PRODUCTION_VBMETA)], NOW, False)

    def test_the_production_stream_refuses_the_rehearsal_range(self):
        self.refused("rehearsal range", request(key="avb-release", kind="vbmeta", build=1796450901), [], NOW, False)
        self.refused("rehearsal range", request(build=1796450950), [], NOW, False)

    def test_a_rehearsal_signature_never_makes_a_real_rc_older(self):
        signed = [entry(**PRODUCTION_VBMETA), entry(key="avb-release", kind="vbmeta-image", build=1796450901,
                                                     digest="44" * 32, stream="rehearsal")]
        # The real RC 1796450142 is still newer than everything in the production stream.
        signer.decide(request(key="avb-release", kind="vbmeta", build=1796450142), signed, NOW, False)
        signer.decide(request(build=1796450142), signed, NOW, False)
        # The rehearsal counter is its own.
        self.refused("older than build 1796450901", rehearsal(build=1796450900), signed, NOW, False)
        signer.decide(rehearsal(build=1796450901), signed, NOW, False)

    def test_production_signatures_do_not_move_the_rehearsal_counter(self):
        signed = [entry(**PRODUCTION_VBMETA), entry(key="avb-release", kind="vbmeta", build=1796450142, digest="55" * 32)]
        signer.decide(rehearsal(build=1796450900), signed, NOW, False)

    def test_only_a_whole_avb_vbmeta_image_is_a_rehearsal_use(self):
        signed = [entry(**PRODUCTION_VBMETA)]
        self.refused("not a rehearsal use", rehearsal(kind="vbmeta"), signed, NOW, False)
        self.refused("not a rehearsal use", rehearsal(key="ota-release", kind="ota-payload"), signed, NOW, False)
        self.refused("not a rehearsal use", rehearsal(key="platform-apk", kind="apk"), signed, NOW, False)
        # and a whole image is not a production use
        self.refused("not a use", request(key="avb-release", kind="vbmeta-image"), [], NOW, False)

    def test_the_rollback_index_never_rises_above_the_production_value(self):
        signed = [entry(**PRODUCTION_VBMETA)]
        signer.decide(rehearsal(rollback_index=4), signed, NOW, False)
        self.refused("above the production index", rehearsal(rollback_index=6), signed, NOW, False)
        self.refused("location 0", rehearsal(rollback_location=1), signed, NOW, False)
        self.refused("public key", rehearsal(public_key_matches=False), signed, NOW, False)

    def test_the_reference_must_be_a_production_vbmeta_in_the_ledger(self):
        self.refused("not one the production stream signed", rehearsal(), [], NOW, False)
        other = [entry(key="avb-release", kind="vbmeta-image", build=1796450900, digest=vbmeta_digest(REFERENCE),
                       stream="rehearsal")]
        self.refused("not one the production stream signed", rehearsal(), other, NOW, False)

    def test_the_stop_file_and_the_shared_daily_limit_still_apply(self):
        self.refused("stopped", rehearsal(), [entry(**PRODUCTION_VBMETA)], NOW, True)
        recent = [entry(digest=f"{n:064x}") for n in range(signer.DAILY_LIMIT - 1)] + [entry(**PRODUCTION_VBMETA)]
        self.refused("last 24 hours", rehearsal(), recent, NOW, False)

    def test_a_vbmeta_digest_is_signed_once_across_streams(self):
        signed = [entry(**PRODUCTION_VBMETA)]
        self.refused("already signed", rehearsal(digest=PRODUCTION_VBMETA["digest"]), signed, NOW, False)

    def test_parse_vbmeta_reads_the_rollback_index_and_digest(self):
        found = signer.parse_vbmeta(make_vbmeta(rollback_index=7))
        self.assertEqual((found["rollback_index"], found["rollback_location"]), (7, 0))
        self.assertEqual(found["digest"].hex(), vbmeta_digest(make_vbmeta(rollback_index=7)))
        with self.assertRaisesRegex(signer.Refused, "SHA256_RSA4096"):
            signer.parse_vbmeta(make_vbmeta(algorithm=5))
        with self.assertRaisesRegex(signer.Refused, "AVB0"):
            signer.parse_vbmeta(b"\0" * 300)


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
                                  "out": self.root / "out.sig", "session": "test", "stream": "production",
                                  "reference": None, **changes})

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

    def rehearsal_files(self, rollback_index=5):
        avb_public = subprocess.run(["openssl", "pkey", "-pubout"], input=self.key, capture_output=True, check=True).stdout
        public = self.root / "avb-public.pem"
        public.write_bytes(avb_public)
        der = subprocess.run(["openssl", "pkey", "-pubin", "-in", public, "-outform", "DER"], capture_output=True,
                             check=True).stdout
        pinned = signer.KEYS["avb-release"]["public_key_sha256"]
        signer.KEYS["avb-release"]["public_key_sha256"] = sha256(der).hexdigest()
        self.addCleanup(signer.KEYS["avb-release"].__setitem__, "public_key_sha256", pinned)
        reference, image = self.root / "production-vbmeta.img", self.root / "rehearsal-vbmeta.img"
        reference.write_bytes(make_vbmeta(rollback_index=5, descriptors=b"P" * 64))
        image.write_bytes(make_vbmeta(rollback_index=rollback_index, descriptors=b"R" * 64))
        # The production stream signed the reference earlier (build 1796450141).
        self.state.mkdir()
        signer.append_ledger(self.state, [], {**PRODUCTION_VBMETA, "digest": vbmeta_digest(reference.read_bytes()),
                                              "issue": "AWAI-4296", "time": (NOW - timedelta(hours=30)).isoformat()})
        return public, reference, image

    def test_a_rehearsal_vbmeta_image_is_signed_in_place_and_recorded_in_its_stream(self):
        public, reference, image = self.rehearsal_files()
        out = self.root / "signed-vbmeta.img"
        signer.sign(self.args(key="avb-release", kind="vbmeta-image", artifact=image, reference=reference, cert=public,
                              build=1796450901, issue="AWAI-1336", stream="rehearsal", out=out),
                    now=NOW, key_loader=lambda key: self.key)
        signed = out.read_bytes()
        self.assertEqual(signed[256:288].hex(), vbmeta_digest(image.read_bytes()))
        (digest := self.root / "d").write_bytes(signed[256:288])
        (sig := self.root / "s").write_bytes(signed[288:800])
        verified = subprocess.run(["openssl", "pkeyutl", "-verify", "-pubin", "-inkey", public, "-pkeyopt",
                                   "digest:sha256", "-in", digest, "-sigfile", sig], capture_output=True)
        self.assertEqual(verified.returncode, 0)
        production, recorded = signer.read_ledger(self.state)
        self.assertEqual((recorded["stream"], recorded["build"], recorded["rollback_index"]), ("rehearsal", 1796450901, 5))
        self.assertEqual(recorded["output_sha256"], sha256(signed).hexdigest())
        self.assertNotIn("stream", production)

    def test_a_rehearsal_vbmeta_above_the_production_index_is_refused_without_output(self):
        public, reference, image = self.rehearsal_files(rollback_index=6)
        loaded = []
        with self.assertRaisesRegex(signer.Refused, "above the production index"):
            signer.sign(self.args(key="avb-release", kind="vbmeta-image", artifact=image, reference=reference,
                                  cert=public, build=1796450901, stream="rehearsal", out=self.root / "x.img"),
                        now=NOW, key_loader=lambda key: loaded.append(key))
        self.assertEqual(loaded, [])
        self.assertFalse((self.root / "x.img").exists())
        self.assertEqual(len(signer.read_ledger(self.state)), 1)

    def test_the_rehearsal_stream_signs_nothing_but_a_vbmeta_image(self):
        digest = self.root / "payload.digest"
        digest.write_bytes(sha256(b"payload").digest())
        with self.assertRaisesRegex(signer.Refused, "rehearsal stream"):
            signer.sign(self.args(digest=digest, stream="rehearsal", build=1796450901), now=NOW,
                        key_loader=lambda key: self.key)
        with self.assertRaisesRegex(signer.Refused, "only in the rehearsal stream"):
            signer.sign(self.args(key="avb-release", kind="vbmeta-image", artifact=digest), now=NOW,
                        key_loader=lambda key: self.key)

    def test_a_second_signer_waits_for_the_ledger_lock(self):
        # Item 1341: the production and rehearsal streams share one ledger; a signer holds the lock from read to append.
        digest = self.root / "payload.digest"
        digest.write_bytes(sha256(b"payload").digest())
        self.state.mkdir()
        holder = open(self.state / "ledger.lock", "a")
        fcntl.flock(holder.fileno(), fcntl.LOCK_EX)
        done = []
        worker = threading.Thread(target=lambda: done.append(
            signer.sign(self.args(digest=digest), now=NOW, key_loader=lambda key: self.key)))
        worker.start()
        time.sleep(0.5)
        self.assertEqual((done, signer.read_ledger(self.state)), ([], []))  # blocked before reading the ledger
        fcntl.flock(holder.fileno(), fcntl.LOCK_UN)
        holder.close()
        worker.join(30)
        self.assertEqual(len(done), 1)
        self.assertEqual(len(signer.read_ledger(self.state)), 1)

    def test_an_append_on_a_ledger_that_changed_after_reading_is_refused(self):
        self.state.mkdir()
        stale = signer.read_ledger(self.state)
        signer.append_ledger(self.state, stale, {"key": "ota-release", "kind": "ota-payload", "build": 1, "issue": "AWAI-1",
                                                 "digest": "aa", "time": NOW.isoformat()})
        with self.assertRaisesRegex(signer.Refused, "changed after it was read"):
            signer.append_ledger(self.state, stale, {"key": "ota-release", "kind": "ota-payload", "build": 2,
                                                     "issue": "AWAI-1", "digest": "bb", "time": NOW.isoformat()})
        self.assertEqual(len(signer.read_ledger(self.state)), 1)

    def test_a_key_that_does_not_match_the_certificate_is_refused(self):
        other = subprocess.run(["openssl", "genrsa", "2048"], capture_output=True, check=True).stdout
        digest = self.root / "payload.digest"
        digest.write_bytes(sha256(b"payload").digest())
        with self.assertRaisesRegex(signer.Refused, "does not match"):
            signer.sign(self.args(digest=digest), now=NOW, key_loader=lambda key: other)
        self.assertEqual(signer.read_ledger(self.state), [])


class PinnedCertificateTest(unittest.TestCase):
    def test_committed_certificates_match_the_pins(self):
        for key in ("agent-access-apk", "platform-apk", "releasekey-apk", "home-apk",
                    "kagitaba-apk", "burauza-apk", "inference-broker-apk"):
            der = subprocess.run(["openssl", "x509", "-in", module_path.with_name(f"{key}.x509.pem"), "-outform", "DER"],
                                 capture_output=True, check=True).stdout
            self.assertEqual(sha256(der).hexdigest(), signer.KEYS[key]["certificate_sha256"], key)


class KeychainLoaderTest(unittest.TestCase):
    def test_loads_der_and_pem_from_keychain_without_op(self):
        pem = subprocess.run(["openssl", "genrsa", "2048"], capture_output=True, check=True).stdout
        der = subprocess.run(["openssl", "pkcs8", "-topk8", "-nocrypt", "-outform", "DER"],
                             input=pem, capture_output=True, check=True).stdout
        orig_run = signer.run
        self.addCleanup(setattr, signer, "run", orig_run)
        calls = []

        def fake_security(b64_payload, rc=0):
            def _run(args, data=None, env=None, pass_fds=()):
                calls.append(args)
                if args[0] == "op":
                    raise AssertionError("Keychain key must never invoke op")
                if args[0] == "/usr/bin/security":
                    return SimpleNamespace(returncode=rc, stdout=b64_payload, stderr=b"")
                return orig_run(args, data=data, env=env, pass_fds=pass_fds)
            return _run

        signer.run = fake_security(base64.b64encode(der) + b"\n")
        loaded_from_der = signer.load_private_key("kagitaba-apk")
        self.assertIn(b"PRIVATE KEY", loaded_from_der)
        self.assertEqual(calls[0][:4], ["/usr/bin/security", "find-generic-password", "-s", "awai-apk-kagitaba-20261223"])

        calls.clear()
        signer.run = fake_security(base64.b64encode(pem) + b"\n")
        self.assertEqual(signer.load_private_key("burauza-apk"), pem)

        signer.run = fake_security(b"", rc=44)
        with self.assertRaisesRegex(signer.Refused, "not stored in the macOS Keychain"):
            signer.load_private_key("inference-broker-apk")

        signer.run = fake_security(b"!!!not-base64!!!")
        with self.assertRaisesRegex(signer.Refused, "not valid base64"):
            signer.load_private_key("kagitaba-apk")


class CheckTest(unittest.TestCase):
    def test_check_reports_the_delegation(self):
        with TemporaryDirectory() as scratch:
            result = subprocess.run(["python3", module_path, "check", "--state", scratch], capture_output=True, check=True)
        report = json.loads(result.stdout)
        self.assertEqual(report["delegatedKeys"], {"ota-release": ["ota-payload", "ota-whole-file"], "avb-release": ["vbmeta"],
                                                    "agent-access-apk": ["apk"], "platform-apk": ["apk"],
                                                    "releasekey-apk": ["apk"], "home-apk": ["apk"],
                                                    "kagitaba-apk": ["apk"], "burauza-apk": ["apk"],
                                                    "inference-broker-apk": ["apk"]})
        self.assertIn("uefi-pk", report["notDelegated"])
        self.assertEqual(report["rehearsal"], {"builds": [1796450900, 1796450999], "uses": {"avb-release": ["vbmeta-image"]},
                                               "newestBuild": {"avb-release": None}})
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
        self.assertEqual(list(self.root.glob(".*pending*")), [])

    def test_apk_stage_failure_does_not_append_ledger_or_leave_pending_files(self):
        missing_dir = self.root / "does-not-exist" / "signed.apk"
        with self.assertRaises(FileNotFoundError):
            signer.sign(self.args(out=missing_dir), now=NOW, key_loader=lambda key: self.key)
        self.assertEqual(signer.read_ledger(self.state), [])
        self.assertFalse((self.state / "pending.apk").exists())
        self.assertFalse(missing_dir.exists())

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
