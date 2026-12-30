"""Tests of the product signing tools with throw-away keys and the stand-in for op (AWAI-4885). The real op is never started."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import signer_check  # noqa: E402

OS_ROLES = "platform,agent-access,com.android.adbd.payload"
SECRET = re.compile(rb"PRIVATE KEY|MII[A-Za-z0-9+/]{60}")


def tool(name, *args, env=None):
    return subprocess.run([sys.executable, HERE / name, *map(str, args)], capture_output=True, env={**os.environ, **(env or {})}, timeout=120)


@unittest.skipUnless(shutil.which("openssl"), "openssl is required")
class Rehearsal(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        base = tempfile.TemporaryDirectory(dir="/tmp", prefix="a4885")
        cls.addClassCleanup(base.cleanup)
        cls.base = Path(base.name)
        made = tool("rehearsal.py", cls.base / "fresh", "--os-roles", OS_ROLES)
        assert made.returncode == 0, made.stderr
        shutil.copytree(cls.base / "fresh", cls.base / "full")
        (cls.base / "full/public").mkdir()
        made = tool("create_target_keys.py", "--target", "vm-arm64", "--out", cls.base / "full/public", "--rehearsal", cls.base / "full", "--delegated-copy")
        assert made.returncode == 0, made.stderr
        cls.created = made.stdout.decode()

    def fresh(self):
        self.dir = self.base / self._testMethodName
        shutil.copytree(self.base / "fresh", self.dir)
        (self.dir / "public").mkdir()
        return ["create_target_keys.py", "--target", "vm-arm64", "--out", self.dir / "public", "--rehearsal", self.dir]

    def index(self, directory):
        return json.loads((directory / "vault/index.json").read_text())

    def quiet(self, done):
        """Neither the output nor a file outside the stand-in vault holds key material."""
        self.assertNotRegex(done.stdout + done.stderr, SECRET)
        for path in (p for p in self.dir.rglob("*") if p.is_file() and "vault" not in p.parts and p.name != "roles.json"):
            self.assertNotRegex(path.read_bytes(), rb"PRIVATE KEY")


class CreateKeys(Rehearsal):
    def test_five_keys_and_their_places(self):
        full = self.base / "full"
        items = [i for i in self.index(full)["items"] if "VM arm64" in i["title"]]
        self.assertEqual(len(items), 7)
        self.assertEqual(sorted(i["title"] for i in items if "delegated" in i["vault"]), ["Awai OS VM arm64 OTA v1 REHEARSAL", "Awai OS VM arm64 Production AVB v1 REHEARSAL"])
        roles = json.loads((full / "roles.json").read_text())["targets"]["vm-arm64"]["roles"]
        self.assertEqual((full / "public/vm-arm64-avb-v1-REHEARSAL.avbpubkey").read_bytes().hex(), roles["avb"]["avbKey"])
        self.assertIn(roles["ota"]["sha256"], self.created)
        self.assertTrue(all(r["public"] for r in roles.values()))
        for path in (full / "public").iterdir():
            self.assertNotIn(b"PRIVATE", path.read_bytes())
            self.assertIn("REHEARSAL", path.name)
        text = subprocess.run(["openssl", "x509", "-in", full / "public/vm-arm64-uefi-db-v1-REHEARSAL.x509.pem", "-noout", "-text"], capture_output=True, text=True).stdout
        self.assertIn("Code Signing", text)
        self.assertIn("REHEARSAL", text)

    def test_a_second_run_changes_nothing(self):
        self.dir = self.base / "second"
        shutil.copytree(self.base / "full", self.dir)
        command = ["create_target_keys.py", "--target", "vm-arm64", "--rehearsal", self.dir, "--out"]
        calls = self.index(self.dir)["calls"]
        done = tool(*command, self.dir / "public")
        self.assertEqual((done.returncode, self.index(self.dir)["calls"]), (1, calls))
        self.assertIn(b"is already in use", done.stderr)
        (self.dir / "empty").mkdir()
        done = tool(*command, self.dir / "empty")
        self.assertIn(b"already has a public key", done.stderr)
        shutil.copy(self.base / "fresh/roles.json", self.dir / "roles.json")
        done = tool(*command, self.dir / "empty")
        self.assertIn(b"already exists in 'Private'", done.stderr)
        self.assertEqual(self.index(self.dir)["calls"]["create"], calls["create"])
        self.quiet(done)

    def test_one_refusal_of_1password_is_repeated(self):
        done = tool(*self.fresh(), "--only", "avb", env={"REHEARSAL_OP_FAIL": "create:1"})
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn(b"try 1 of 3", done.stdout)
        self.quiet(done)

    def test_failure_halfway_shows_no_key_and_can_be_continued(self):
        command = self.fresh()
        done = tool(*command, env={"REHEARSAL_OP_FAIL": "create:3,create:4,create:5"})
        self.assertEqual(done.returncode, 1)
        self.assertIn(b"Stored so far: Awai OS VM arm64 OTA v1 REHEARSAL (Private), Awai OS VM arm64 Production AVB v1 REHEARSAL (Private)", done.stderr)
        self.quiet(done)
        again = tool(*command, "--only", "uefi")
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual(len([i for i in self.index(self.dir)["items"] if "VM arm64" in i["title"]]), 5)

    def test_read_back_failure_shows_no_key(self):
        done = tool(*self.fresh(), "--only", "ota", env={"REHEARSAL_OP_FAIL": "get:1"})
        self.assertEqual(done.returncode, 1)
        self.quiet(done)

    def test_an_unexpected_error_names_its_place_only(self):
        done = subprocess.run([sys.executable, "-c", f"import sys; sys.path.insert(0, {str(HERE)!r}); import vault; vault.quiet_errors(); raise ValueError('-----BEGIN ' + 'PRIVATE KEY-----')"], capture_output=True)
        self.assertEqual(done.returncode, 1)
        self.assertIn(b"FAILED: ValueError at <string>:1", done.stderr)
        self.assertNotIn(b"PRIVATE", done.stderr)


class Session(Rehearsal):
    def serve(self, directory, *more):
        self.dir, name = directory, f"t{os.getpid()}-{int(time.time() * 1000) % 10**8}"
        self.socket = self.base / f"{name}.sock"
        self.agent = subprocess.Popen([sys.executable, HERE / "signing_agent.py", "serve", "--target", "vm-arm64", "--scopes", "os,ota,avb,db", "--session", name, "--log", self.base / f"{name}.jsonl",
                                       "--rehearsal", directory, "--local-relay", self.socket, *more], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.addCleanup(self.agent.kill)
        self.session, self.log = name, self.base / f"{name}.jsonl"
        return self.agent

    def end(self):
        stopped = tool("signing_agent.py", "stop", "--session", self.session)
        self.assertEqual(stopped.returncode, 0, stopped.stderr)
        out, error = self.agent.communicate(timeout=30)
        self.assertEqual(self.agent.returncode, 0, error)
        self.assertNotRegex(out + error, SECRET)
        return out.decode()

    def ask(self, *args, data=None):
        return subprocess.run([sys.executable, HERE / "remote_signer.py", *map(str, args)], input=data, capture_output=True, env={**os.environ, "AWAI_SIGN_SOCKET": str(self.socket), "AWAI_SIGN_WAIT": "60"}, timeout=90)

    def test_signatures_verify_and_the_log_has_no_secret(self):
        self.serve(self.base / "full")
        table = json.loads((self.dir / "roles.json").read_text())
        digest = bytes(range(32))
        (self.base / "hash").write_bytes(digest)
        done = self.ask("payload", "ota", "-in", self.base / "hash", "-out", self.base / "sig")
        self.assertEqual(done.returncode, 0, done.stderr)
        certificate = self.dir / "public/vm-arm64-ota-v1-REHEARSAL.x509.pem"
        verified = subprocess.run(["openssl", "pkeyutl", "-verify", "-certin", "-inkey", certificate, "-pkeyopt", "digest:sha256", "-in", self.base / "hash", "-sigfile", self.base / "sig"], capture_output=True)
        self.assertEqual(verified.returncode, 0, verified.stderr)

        padded = b"\0\1" + b"\xff" * (512 - 3 - 51) + b"\0" + bytes.fromhex("3031300d060960864801650304020105000420") + digest
        signature = self.ask("avb", "SHA256_RSA4096", "/x/com.android.adbd.payload.pem", data=padded).stdout
        n = signer_check.modulus(base64.b64decode(table["os"]["com.android.adbd.payload"]["public"]))
        self.assertEqual(pow(int.from_bytes(signature, "big"), 65537, n), int.from_bytes(padded, "big"))
        self.assertNotEqual(self.ask("avb", "SHA256_RSA4096", "/x/com.android.adbd.payload.pem", data=b"\0" + padded[1:-1] + b"x" * 0).returncode, 0)

        for role in ("uefi-db", "nobody"):
            refused = self.ask("payload", role, "-in", self.base / "hash", "-out", self.base / "none")
            self.assertIn(b"unknown role", refused.stderr)
        self.assertFalse((self.base / "none").exists())
        self.assertIn("2 signatures; the keys are gone", self.end())
        log = self.log.read_text()
        self.assertEqual([json.loads(l)["role"] for l in log.splitlines() if '"sign"' in l], ["ota", "com.android.adbd.payload"])
        self.assertNotIn(signature.hex(), log)
        self.assertNotRegex(log.encode(), SECRET)
        self.assertFalse(self.socket.exists())

    def test_an_app_gets_the_signature_of_its_publisher_on_this_mac_only(self):
        tools, apk = self.base / "sdk", self.base / "app.apk"
        tools.mkdir()
        badging = "package: name='{}' versionCode='1000' versionName='1'\n{}"
        # Stand-ins: apksigner copies the APK and names the certificate, if the key on the pipe belongs to it.
        (tools / "apksigner").write_text("""#!/usr/bin/env python3
import hashlib, pathlib, subprocess, sys
a, o = sys.argv[1:], lambda n: sys.argv[sys.argv.index(n) + 1]
ssl = lambda *c, d=None: subprocess.run(["openssl", *c], input=d, capture_output=True, check=True).stdout
if a[0] == "sign":
    key, cert = open(o("--key"), "rb").read(), open(o("--cert"), "rb").read()
    assert ssl("pkey", "-inform", "DER", "-pubout", d=key) == ssl("x509", "-noout", "-pubkey", d=cert)
    pathlib.Path(o("--out")).write_bytes(open(a[-1], "rb").read() + b"SIGNED" + hashlib.sha256(ssl("x509", "-outform", "DER", d=cert)).hexdigest().encode())
else:
    data = open(a[-1], "rb").read()
    print("Signer #1 certificate SHA-256 digest:", data[-64:].decode()) if b"SIGNED" in data else sys.exit(1)
""")
        (tools / "aapt2").write_text(f"#!{sys.executable}\nprint(open({str(self.base / 'badging')!r}).read())\n")
        for name in ("apksigner", "aapt2"):
            (tools / name).chmod(0o700)
        apk.write_bytes(b"an unsigned app")
        self.serve(self.base / "full", "--scopes", "ota,apps")
        (self.base / "hash3").write_bytes(b"x" * 32)
        self.assertIn(b"unknown role", self.ask("payload", "publisher-drive", "-in", self.base / "hash3", "-out", self.base / "none3").stderr)
        sign = lambda out, digest=hashlib.sha256(apk.read_bytes()).hexdigest(), source=apk: tool("signing_agent.py", "apk", "--session", self.session, tools / "apksigner", source, digest, self.base / out)
        for package, more, digest, message in (("network.awai.home", "", None, b"no publisher key"), ("network.awai.drive", "application-debuggable", None, b"is debuggable"),
                                               ("network.awai.drive", "", "0" * 64, b"does not match")):
            (self.base / "badging").write_text(badging.format(package, more))
            refused = sign("x.apk", digest) if digest else sign("x.apk")
            self.assertIn(message, refused.stderr)
        self.assertFalse((self.base / "x.apk").exists())
        table = json.loads((self.dir / "roles.json").read_text())["publishers"]
        for package, role in (("network.awai.drive", "publisher-drive"), ("network.itonami.dougaka", "publisher-murakumo-ipc")):
            (self.base / "badging").write_text(badging.format(package, ""))
            done = sign(f"{role}.apk")
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(json.loads(done.stdout)["signerSha256"], table[role]["sha256"])
        signed = self.base / "publisher-drive.apk"
        self.assertIn(b"already carries a signature", sign("y.apk", hashlib.sha256(signed.read_bytes()).hexdigest(), signed).stderr)
        self.end()
        self.assertNotRegex(self.log.read_bytes(), SECRET)
        self.quiet(done)

    def test_the_limit_of_signatures(self):
        self.serve(self.base / "full", "--limit", "1")
        (self.base / "hash1").write_bytes(b"x" * 32)
        self.assertEqual(self.ask("payload", "ota", "-in", self.base / "hash1", "-out", self.base / "a").returncode, 0)
        self.assertIn(b"limit reached", self.ask("payload", "ota", "-in", self.base / "hash1", "-out", self.base / "b").stderr)
        self.end()

    def refused(self, change):
        directory = self.base / self._testMethodName
        shutil.copytree(self.base / "full", directory)
        change(directory)
        out, error = self.serve(directory).communicate(timeout=60)
        self.assertEqual(self.agent.returncode, 1)
        self.assertNotRegex(out + error, SECRET)
        return error.decode()

    def test_a_key_that_is_not_the_pinned_one(self):
        def swap(directory):
            index = self.index(directory)
            ids = {i["title"]: i["id"] for i in index["items"] if i["vault"] == "Private"}
            shutil.copy(directory / "vault" / ids["Awai OS VM arm64 OTA v1 REHEARSAL"], directory / "vault" / ids["Awai OS VM arm64 Production AVB v1 REHEARSAL"])
        self.assertIn("'avb' does not match its pinned public key", self.refused(swap))

    def test_a_missing_item_stops_before_a_key_is_read(self):
        def drop(directory):
            index = self.index(directory)
            index["items"] = [i for i in index["items"] if "platform Password" not in i["title"]]
            (directory / "vault/index.json").write_text(json.dumps({**index, "calls": {}}))
        self.assertIn("No 1Password item for 1 of 6 roles: platform. No key was read.", self.refused(drop))
        self.assertEqual(self.index(self.dir)["calls"], {"list": 1})

    def test_a_real_certificate_is_no_rehearsal_key(self):
        def real(directory):
            table = json.loads((directory / "roles.json").read_text())
            role = json.loads((HERE / "roles.json").read_text())["os"]["platform"]
            table["os"]["platform"].update(public=role["public"], sha256=role["sha256"])
            (directory / "roles.json").write_text(json.dumps(table))
        self.assertIn("is not a rehearsal key", self.refused(real))

    def test_titles_reads_no_key(self):
        done = tool("signing_agent.py", "titles", "--target", "vm-arm64", "--rehearsal", self.base / "full")
        self.assertEqual(json.loads(done.stdout)["missing"], [])

    def test_a_role_without_a_recorded_title_is_found_by_the_pattern_of_the_pc_items(self):
        import signing_agent
        item = lambda kind, name: f"Awai OS Production Signing {kind} — {name} (2026-11-28)"
        titles = [item(k, n) for n in ("com.android.adbd", "com.android.adbd payload", "media") for k in ("Keystore", "Password")] + [item("Keystore", "nfc")]
        vault = type("V", (), {"titles": lambda self, where: {t: ("item", "vault") for t in titles}})()
        os_role = {"scope": "os", "title": None, "passwordTitle": None}
        items, missing, _ = signing_agent.match_titles({n: os_role for n in ("com.android.adbd", "com.android.adbd.payload", "nfc", "shared")} | {"ota": {"scope": "ota", "title": None}}, vault)
        self.assertEqual({n: i[0] for n, i in items.items()}, {"com.android.adbd": titles[0], "com.android.adbd.payload": titles[2]})
        self.assertEqual(missing, ["nfc", "ota", "shared"])  # no password, never by pattern, no item

    def test_the_items_of_a_publisher_are_found_by_its_name(self):
        import signing_agent
        titles = [f"Awai Android Publisher — {n}" for n in ("Murakumo IPC", "Murakumo IPC password", "network.awai.drive")]
        vault = type("V", (), {"titles": lambda self, where: {t: ("item", "vault") for t in titles}})()
        role = lambda name: {"scope": "apps", "title": None, "passwordTitle": None, "publisher": name}
        items, missing, _ = signing_agent.match_titles({"ipc": role("Murakumo IPC"), "drive": role("network.awai.drive")}, vault)
        self.assertEqual({n: i[0] for n, i in items.items()}, {"ipc": titles[0]})
        self.assertEqual(missing, ["drive"])  # one item only: the title goes into roles.json by hand


class SignerCheck(unittest.TestCase):
    table = json.loads((HERE / "roles.json").read_text())

    def test_avb_form_of_a_public_key(self):
        avb = self.table["targets"]["7735hs"]["roles"]["avb"]
        self.assertEqual(signer_check.avb_public_key(base64.b64decode(avb["public"])).hex(), avb["avbKey"])

    def reading(self):
        roles = signer_check.Roles(self.table, "7735hs")
        c, k = roles.certificate, roles.key
        apk = lambda role, key: {"cert": c[role], "schemes": ["v3"], "aospKey": [key]}
        security = "build/make/target/product/security/"
        return {"apk": {"SYSTEM/framework/framework-res.apk": apk("platform", security + "platform"), "SYSTEM/app/X/X.apk": apk("releasekey", security + "testkey"),
                        "SYSTEM/product/app/AwaiHome/AwaiHome.apk": {"cert": self.table["targets"]["7735hs"]["presigned"]["AwaiHome.apk"], "schemes": ["v3"], "aospKey": ["PRESIGNED"]}},
                "apex": {"SYSTEM/apex/com.android.adbd.apex": {"cert": c["com.android.adbd"], "containerKey": "packages/modules/adb/apex/com.android.adbd", "payloadKey": "packages/modules/adb/apex/com.android.adbd", "payload": k["com.android.adbd.payload"]}},
                "nested": {}, "policy": {"SYSTEM/etc/selinux/plat_mac_permissions.xml": {s: c[r] for s, r in signer_check.POLICY_ROLES.items()}}, "otacerts": {"SYSTEM/etc/security/otacerts.zip": [c["ota"]]},
                "props": {"SYSTEM/build.prop": {"ro.system.build.tags": "release-keys"}}, "avb": {"vbmeta": {"key": k["avb"], "flags": 0, "rollbackIndex": 5}}}

    def problems(self, change=lambda r: None):
        reading = self.reading()
        change(reading)
        return signer_check.check(reading, self.table, "7735hs")["problems"]

    def test_a_signed_image_and_each_fault(self):
        self.assertEqual(self.problems(), [])
        test = signer_check.AOSP_TEST_KEY
        for change, text in (
            (lambda r: r["apk"]["SYSTEM/app/X/X.apk"].update(cert=test), "must be signed by releasekey 614bd915, has AOSP test key"),
            (lambda r: r["apk"]["SYSTEM/app/X/X.apk"].update(aospKey=["PRESIGNED"]), "the table names no signer"),
            (lambda r: r["apex"]["SYSTEM/apex/com.android.adbd.apex"].update(payload="0" * 64), "payload: must be signed by com.android.adbd.payload"),
            (lambda r: r["policy"]["SYSTEM/etc/selinux/plat_mac_permissions.xml"].update(platform=test), "plat_mac_permissions.xml platform: must be signed by platform"),
            (lambda r: r["policy"]["SYSTEM/etc/selinux/plat_mac_permissions.xml"].pop("nfc"), "No SELinux policy names: nfc"),
            (lambda r: r["otacerts"]["SYSTEM/etc/security/otacerts.zip"].append(test), "must hold the OTA certificate 7e0b9ffd only"),
            (lambda r: r["props"]["SYSTEM/build.prop"].update({"ro.system.build.tags": "test-keys"}), "ro.system.build.tags is test-keys"),
            (lambda r: r["avb"]["vbmeta"].update(key="0" * 64), "vbmeta: must be signed by avb"),
            (lambda r: r["avb"]["vbmeta"].update(flags=2), "vbmeta disables verification"),
        ):
            found = self.problems(change)
            self.assertEqual(len(found), 1, found)
            self.assertIn(text, found[0])

    def test_two_images(self):
        roles, a, b = signer_check.Roles(self.table, "7735hs"), self.reading(), self.reading()
        b["apk"]["SYSTEM/app/New/New.apk"] = b["apk"]["SYSTEM/app/X/X.apk"]
        result = signer_check.compare(a, roles, b, roles, True)
        self.assertEqual((result["ok"], result["common"], result["onlyB"]), (True, 5, {"SYSTEM/app/New/New.apk": "releasekey"}))
        b["apk"]["SYSTEM/app/X/X.apk"] = b["apk"]["SYSTEM/framework/framework-res.apk"]
        self.assertEqual(signer_check.compare(a, roles, b, roles, False)["different"], {"SYSTEM/app/X/X.apk": ["releasekey 614bd915", "platform f4387023"]})


if __name__ == "__main__":
    unittest.main()
