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
import zipfile
import time
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import create_publisher_keys  # noqa: E402
import signer_check  # noqa: E402

OS_ROLES = "platform,agent-access,com.android.adbd.payload"
SECRET = re.compile(rb"PRIVATE KEY|MII[A-Za-z0-9+/]{60}")


def tool(name, *args, env=None):
    return subprocess.run([sys.executable, HERE / name, *map(str, args)], capture_output=True, env={**os.environ, **(env or {})}, timeout=120)


def before_the_publisher_keys(table):
    for app, (_, name) in create_publisher_keys.APPS.items():
        table["publishers"].pop(f"publisher-{app}", None)
        for target in table["targets"].values():
            target["presigned"].pop(f"AwaiStandard{name}.apk", None)
    return table


@unittest.skipUnless(shutil.which("openssl"), "openssl is required")
class Rehearsal(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        base = tempfile.TemporaryDirectory(dir="/tmp", prefix="a4885")
        cls.addClassCleanup(base.cleanup)
        cls.base = Path(base.name)
        made = tool("rehearsal.py", cls.base / "fresh", "--os-roles", OS_ROLES)
        assert made.returncode == 0, made.stderr
        # The tests start before the keys of these apps exist, also when roles.json has them.
        roles = cls.base / "fresh/roles.json"
        roles.write_text(json.dumps(before_the_publisher_keys(json.loads(roles.read_text()))))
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


class PublisherKeys(Rehearsal):
    def test_keys_of_apps_and_a_second_run(self):
        self.fresh()
        command = ["create_publisher_keys.py", "--out", self.dir / "public", "--rehearsal", self.dir, "--apps"]
        done = tool(*command, "nyuryoku,talkback", env={"REHEARSAL_OP_FAIL": "create:2,create:3,create:4"})
        self.assertEqual(done.returncode, 1)
        self.assertIn("Stored so far: Awai Android Publisher — network.awai.nyuryoku REHEARSAL.".encode(), done.stderr)
        self.quiet(done)
        calls = self.index(self.dir)["calls"]
        self.assertIn(b"nyuryoku already has a publisher key", tool(*command, "nyuryoku,talkback").stderr)
        self.assertEqual(self.index(self.dir)["calls"], calls)
        self.assertEqual(tool(*command, "talkback").returncode, 0)
        table = json.loads((self.dir / "roles.json").read_text())
        for app, package, module in (("nyuryoku", "network.awai.nyuryoku", "AwaiStandardNyuryoku.apk"), ("talkback", "com.android.talkback", "AwaiStandardTalkback.apk")):
            role = table["publishers"][f"publisher-{app}"]
            self.assertEqual(role["packages"], [package])
            self.assertEqual({t["presigned"][module] for t in table["targets"].values()}, {role["sha256"]})
        shutil.copy(self.base / "fresh/roles.json", self.dir / "roles.json")
        (self.dir / "public/publisher-talkback-REHEARSAL.x509.pem").unlink()
        self.assertIn(b"1Password already has", tool(*command, "talkback").stderr)
        self.assertIn(b"--apps takes", tool(*command, "drive").stderr)


class Session(Rehearsal):
    def serve(self, directory, *more):
        self.dir, name = directory, f"t{os.getpid()}-{int(time.time() * 1000) % 10**8}"
        self.socket = self.base / f"{name}.sock"
        self.agent = subprocess.Popen([sys.executable, HERE / "signing_agent.py", "serve", "--target", "vm-arm64", "--scopes", "os,ota,avb,db", "--session", name, "--log", self.base / f"{name}.jsonl",
                                       "--rehearsal", directory, "--local-relay", self.socket, *more], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.addCleanup(self.agent.kill)
        self.session, self.log = name, self.base / f"{name}.jsonl"
        return self.agent

    def connect(self):
        while (done := tool("signing_agent.py", "open", "--session", self.session)).returncode and self.agent.poll() is None:
            time.sleep(0.2)
        self.assertEqual(done.returncode, 0, done.stderr)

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
        self.connect()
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

    def test_a_failed_call_leaves_its_role_and_exit_code_in_the_log_only(self):
        import signing_agent
        from types import SimpleNamespace
        from unittest import mock
        log = self.base / "failed.jsonl"
        agent = signing_agent.Agent(SimpleNamespace(log=log, limit=10))
        self.addCleanup(agent.log.close)
        agent.keys, agent.roles = {"ota": b"the-key"}, {"ota": {"scope": "ota"}}
        for code in (1, -9):
            with mock.patch.object(signing_agent, "with_key", return_value=SimpleNamespace(returncode=code, stdout=b"", stderr=b"the-key in an error")) as call:
                self.assertEqual(agent.answer({"role": "ota", "digest": "sha256", "value": "ab" * 32}), {"error": "signing failed"})
                self.assertEqual(call.call_count, 1)  # no second try
        lines = [json.loads(line) for line in log.read_text().splitlines()]
        self.assertEqual([{k: v for k, v in l.items() if k != "at"} for l in lines if l["event"] == "sign-failed"], [{"event": "sign-failed", "role": "ota", "exit": 1}, {"event": "sign-failed", "role": "ota", "exit": -9}])
        self.assertNotIn("the-key", log.read_text())

    def apksigner(self, tools):
        tools.mkdir()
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
        (tools / "apksigner").chmod(0o700)

    def test_an_app_gets_the_signature_of_its_publisher_on_this_mac_only(self):
        tools, apk = self.base / "sdk", self.base / "app.apk"
        self.apksigner(tools)
        badging = "package: name='{}' versionCode='1000' versionName='1'\n{}"
        (tools / "aapt2").write_text(f"#!{sys.executable}\nprint(open({str(self.base / 'badging')!r}).read())\n")
        (tools / "aapt2").chmod(0o700)
        apk.write_bytes(b"an unsigned app")
        self.serve(self.base / "full", "--scopes", "ota,apps")
        self.connect()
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
        ipc = ["network.awai.murakumo", "network.awai.murakumo.net", "network.itonami.app", "network.itonami.dougaka"]
        self.assertEqual(json.loads((Path(__file__).parent / "roles.json").read_text())["publishers"]["publisher-murakumo-ipc"]["packages"], ipc)
        for package, role in (("network.awai.drive", "publisher-drive"), *((p, "publisher-murakumo-ipc") for p in ipc)):
            (self.base / "badging").write_text(badging.format(package, ""))
            done = sign(f"{package}.apk")
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(json.loads(done.stdout)["signerSha256"], table[role]["sha256"])
        signed = self.base / "network.awai.drive.apk"
        self.assertIn(b"already carries a signature", sign("y.apk", hashlib.sha256(signed.read_bytes()).hexdigest(), signed).stderr)
        # A test build carries the public AOSP test key: its signature is replaced.
        signed.write_bytes(b"a test build" + b"SIGNED" + signer_check.AOSP_TEST_KEY.encode())
        (self.base / "badging").write_text(badging.format("network.awai.drive", ""))
        self.assertEqual(sign("z.apk", hashlib.sha256(signed.read_bytes()).hexdigest(), signed).returncode, 0)
        self.end()
        self.assertNotRegex(self.log.read_bytes(), SECRET)
        self.quiet(done)

    def test_a_repository_gets_an_entry_jar_for_its_one_index_and_nothing_else(self):
        tools, repo = self.base / "sdk-index", self.base / "repo"
        self.apksigner(tools)
        repo.mkdir()
        role = json.loads((self.base / "full/roles.json").read_text())["index"]["fdroid-repository"]
        def write(address=role["repository"], **changes):
            data = json.dumps({"repo": {"address": address, "timestamp": 5}, "packages": {}}).encode()
            (repo / "index-v2.json").write_bytes(data)
            index = {"name": "/index-v2.json", "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}
            (repo / "entry.json").write_text(json.dumps({"timestamp": 5, "version": 30000, "index": {**index, **changes.pop("index", {})}, "diffs": {}, **changes}))
        self.serve(self.base / "full", "--target", "7735hs", "--scopes", "index")
        self.connect()
        # `fdroid update --nosign` needs the certificate, which is public.
        certificate = bytes.fromhex(json.loads(self.log.read_text().splitlines()[0])["certificates"]["fdroid-repository"])
        self.assertEqual(hashlib.sha256(certificate).hexdigest(), role["sha256"])
        (repo / "hash").write_bytes(b"x" * 32)
        self.assertIn(b"unknown role", self.ask("payload", "fdroid-repository", "-in", repo / "hash", "-out", repo / "none").stderr)
        def sign(out="entry.jar", digest=None, source="index-v2.json"):
            return tool("signing_agent.py", "index", "--session", self.session, tools / "apksigner", repo / source, digest or hashlib.sha256((repo / source).read_bytes()).hexdigest(), repo / out)
        write()
        self.assertIn(b"stated SHA-256", sign(digest="0" * 64).stderr)
        self.assertIn(b"not index-v2.json", sign(source="entry.json").stderr)
        self.assertIn(b"not a new entry.jar", sign("app.apk").stderr)
        for wrong in ({"index": {"name": "/other.json"}}, {"index": {"sha256": "0" * 64}}, {"index": {"size": 1}}, {"diffs": {"4": {}}}):
            write(**wrong)
            self.assertIn(b"points to another index", sign().stderr)
        for wrong in ({"address": "https://example.org/repo"}, {"timestamp": 6}):
            write(**wrong)
            self.assertIn(b"another repository or of another time", sign().stderr)
        self.assertFalse((repo / "entry.jar").exists())
        write()
        done = sign()
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(json.loads(done.stdout)["signerSha256"], role["sha256"])
        with zipfile.ZipFile(repo / "entry.jar") as jar:
            self.assertEqual({n: jar.read(n) for n in jar.namelist()}, {"entry.json": (repo / "entry.json").read_bytes()})
        self.assertIn(b"not a new entry.jar", sign().stderr)
        self.end()
        self.assertNotRegex(self.log.read_bytes(), SECRET)

    def test_a_repository_key_with_another_certificate_is_refused(self):
        directory = self.base / "other-index"
        shutil.copytree(self.base / "full", directory)
        table = json.loads((directory / "roles.json").read_text())
        table["index"]["fdroid-repository"]["sha256"] = "0" * 64
        (directory / "roles.json").write_text(json.dumps(table))
        self.serve(directory, "--target", "7735hs", "--scopes", "index")
        out, error = self.agent.communicate(timeout=60)
        self.assertIn(b"fdroid-repository: the certificate in 1Password is not the pinned one", error)
        self.assertNotRegex(out + error, SECRET)

    def test_the_build_host_is_connected_only_on_request(self):
        self.serve(self.base / "full")
        while not self.log.exists() or "keys-loaded" not in self.log.read_text():
            time.sleep(0.1)
        time.sleep(2)  # the serving loops look once a second
        self.assertFalse(self.socket.exists())
        self.assertNotIn("connected", self.log.read_text())
        self.connect()
        self.assertTrue(self.socket.exists())
        self.end()
        self.assertEqual([json.loads(l)["event"] for l in self.log.read_text().splitlines()], ["keys-loaded", "open", "connected", "stopped"])

    def test_the_limit_of_signatures(self):
        self.serve(self.base / "full", "--limit", "1")
        self.connect()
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
        self.assertIn("avb: the key in 1Password does not match its pinned public key", self.refused(swap))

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

    def match(self, roles, titles):
        import signing_agent
        return signing_agent.match_titles(roles, type("V", (), {"titles": lambda self, where: {t: (t, where) for t in titles}})())

    def os_role(self, name, kind="certificate"):
        import base64
        role = json.loads((HERE / "roles.json").read_text())["os"][name]
        return {**role, "public": base64.b64decode(role["public"])}

    def test_an_os_role_is_found_by_the_name_in_its_pinned_certificate(self):
        item = lambda kind, name: f"Awai OS Production Signing {kind} — {name} (2020-01-01)"
        both = lambda name: [item(k, name) for k in ("Keystore", "Password")]
        long = "com-android-hardware-biometrics-fingerprint-virtual"
        names = {"com.android.adbd": "apex-container-com-android-adbd", "com.android.adbd.payload": "apex-payload-com-android-adbd",
                 "com.android.wifi.resources": "apk-servicewifiresources", "testkey-apex": "apex-container-com-android-ondevicepersonalization",
                 "com.android.hardware": f"apex-container-{long}", "com.android.hardware.payload": f"apex-payload-{long}"}
        titles = [t for n in names.values() for t in both(n)] + [item("Keystore", "nfc")]
        roles = {n: self.os_role(n) for n in (*names, "nfc", "shared")} | {"ota": {"scope": "ota", "kind": "certificate", "title": None}}
        roles["nfc"]["title"] = None
        items, missing, _ = self.match(roles, titles)
        self.assertEqual({n: i[0] for n, i in items.items()}, {n: item("Keystore", v) for n, v in names.items()})
        self.assertEqual(missing, ["nfc", "ota", "shared"])  # no password, never by name, no item

    def test_the_item_of_a_publisher_is_found_by_its_name(self):
        role = lambda name: {"scope": "apps", "kind": "certificate", "title": None, "passwordTitle": None, "publisher": name}
        note = "Awai Android Publisher — Murakumo IPC"
        store = [f"Awai OS Production Signing {k} — Store APK Release (2020-01-01)" for k in ("Keystore", "Password")]
        other = ["Awai OS Production Signing Keystore — Store Catalog (2020-01-01)", "Awai Android Publisher — network.awai.drive.old"]
        items, missing, _ = self.match({"ipc": role("Murakumo IPC"), "store": role("Store"), "drive": role("network.awai.drive")}, [note, *store, *other])
        self.assertEqual(items, {"ipc": (note, (note, "Private"), "android-publisher.p12"), "store": (store[0], (store[1], "Private"), None)})
        self.assertEqual(missing, ["drive"])

    def test_two_items_that_could_be_meant_are_no_item(self):
        titles = [f"Awai OS Production Signing {k} — apex-container-com-android-adbd (2020-01-{d})" for k in ("Keystore", "Password") for d in (27, 28)]
        self.assertEqual(self.match({"com.android.adbd": self.os_role("com.android.adbd")}, titles)[1], ["com.android.adbd"])

    def test_the_forms_and_names_of_the_real_items(self):
        """A vault in which the items have the names of a real run: every role finds its item, and every key opens and is the pinned one."""
        base = self.base / "names"
        base.mkdir()
        table, titles = json.loads((HERE / "roles.json").read_text()), []
        for name in ("apex-container-com-android-adbd", "apex-payload-com-android-adbd", "Store APK Release", "Store Catalog"):
            titles += [f"Awai OS Production Signing {k} — {name} (2020-01-01)" for k in ("Keystore", "Password")]
        titles += [f"Awai Android Publisher — {r['publisher']}" for r in table["publishers"].values() if r["publisher"] != "Store"]
        (base / "titles.json").write_text(json.dumps({"matched": {}, "missing": [], "otherSigningTitles": titles}))
        made = tool("rehearsal.py", base / "vault", "--os-roles", "com.android.adbd,com.android.adbd.payload,platform", "--names", base / "titles.json")
        self.assertEqual(made.returncode, 0, made.stderr)
        done = tool("signing_agent.py", "titles", "--target", "7735hs", "--rehearsal", base / "vault")
        self.assertEqual(json.loads(done.stdout)["missing"], [])
        import signing_agent
        import vault
        _, roles = signing_agent.load_roles("7735hs", base / "vault")
        box = vault.Vault(base / "vault")
        for name, item in signing_agent.match_titles(roles, box)[0].items():
            role = roles[name]
            if role["kind"] == "keystore":
                key, certificate = box.keystore(*item[1:])
                self.assertEqual((vault.sha(certificate), vault.public_of(key, name)), (role["sha256"], vault.public_of_certificate(certificate)))
                continue
            pinned = role["public"] if role["kind"] == "public-key" else vault.public_of_certificate(role["public"])
            self.assertEqual(vault.public_of(box.key("Private", *item), name), pinned, name)

    def test_a_missing_attachment_names_the_role_and_what_the_item_has_but_no_value(self):
        import signing_agent
        import vault
        item = ("0123456789abcdef", "Private")
        box = self.base / "attachment/vault"
        box.mkdir(parents=True)
        shutil.copy(self.base / "fresh/op", box.parent / "op")
        (box / "index.json").write_text(json.dumps({"calls": {}, "items": []}))
        (box / item[0]).write_bytes(b"the-password")
        (box / f"{item[0]}.other.p12").write_bytes(b"the-keystore")
        with self.assertRaises(vault.Refused) as refused:
            vault.Vault(box.parent).key("Private", "note", item, signing_agent.PUBLISHER_FILE)
        self.assertEqual(str(refused.exception), "its item has no 'android-publisher.p12'. It has the attachments ['other.p12'] and the fields ['password'].")


class SignArchive(unittest.TestCase):
    def signing(self, **config):
        import sign_target_files
        return sign_target_files.Signing({"target": "vm-arm64", "work": "/w", "source": "/s", "tools": "/t", **config})

    def test_the_rollback_index_is_the_one_of_the_archive_and_never_lower(self):
        built, none = {"avb_vbmeta_args": "--padding_size 4096 --rollback_index 5"}, {}
        self.assertEqual([self.signing(rollbackIndex=stated).rollback_index(misc) for stated, misc in ((None, built), (5, built), (6, built), (1, none))], [5, 5, 6, 1])
        for stated, misc, message in ((4, built, "4 is lower"), (None, none, "has no rollback index")):
            with self.assertRaisesRegex(SystemExit, message):
                self.signing(rollbackIndex=stated).rollback_index(misc)

    def test_the_archive_gets_a_neutral_path_of_the_avb_key_and_its_helper(self):
        import io
        import zipfile
        signing, made = self.signing(threads=1), io.BytesIO()
        signing.rollback = 5
        with zipfile.ZipFile(made, "w") as z:
            z.writestr("META/apexkeys.txt", "")
        with zipfile.ZipFile(made) as archive:
            args = signing.arguments(archive)
        value = lambda name: args[args.index(name) + 1]
        self.assertEqual(value("--avb_vbmeta_key"), "product-signing/public/avb.pem")
        self.assertEqual(value("--avb_vbmeta_extra_args"), "--signing_helper=product-signing/bin/awai-sign-avb --rollback_index 5")
        self.assertEqual(value("--avb_apex_extra_args"), "--signing_helper=/w/bin/awai-sign-avb")  # is not written into the archive

    def test_a_path_of_the_build_host_under_meta_is_found(self):
        import io
        import zipfile
        import sign_target_files
        def found(files, paths=("/w/one",)):
            made = io.BytesIO()
            with zipfile.ZipFile(made, "w") as z:
                for name, text in files.items():
                    z.writestr(name, text)
            with zipfile.ZipFile(made) as archive:
                return sign_target_files.build_host_paths(archive, paths)
        home = "/home"
        clean = {"META/misc_info.txt": "avb_vbmeta_key_path=product-signing/public/avb.pem\n", "META/file_contexts.bin": "/mnt/user /data/app"}
        self.assertEqual(found(clean), {})
        self.assertEqual(found({**clean, "META/misc_info.txt": f"avb_vbmeta_key_path={home}/a/x.pem\n"}), {"META/misc_info.txt": "/home/"})
        self.assertEqual(found({**clean, "META/other/list.txt": "a=/w/one/public"}), {"META/other/list.txt": "/w/one"})
        self.assertEqual(found({"SYSTEM/build.prop": f"{home}/a"}), {})  # the images have their own check

    def test_an_app_without_the_signer_of_its_publisher_stops_the_run_first(self):
        import io
        import zipfile
        from unittest import mock
        import read_signers
        signing = self.signing()
        signing.roles.target["presigned"].pop("AwaiStandardYomiage.apk", None)
        signers = {"AwaiStandardDrive.apk": signing.roles.target["presigned"]["AwaiStandardDrive.apk"], "AwaiStandardYomiage.apk": signer_check.AOSP_TEST_KEY, "Other.apk": signer_check.AOSP_TEST_KEY}
        def archive(names):
            made = io.BytesIO()
            with zipfile.ZipFile(made, "w") as z:
                z.writestr("META/apkcerts.txt", "".join(f'name="{n}" certificate="{"x.x509.pem" if n == "Other.apk" else "PRESIGNED"}" private_key=""\n' for n in signers))
                for n in names:
                    z.writestr(f"SYSTEM/product/app/{n}", signers[n])
            return zipfile.ZipFile(made)
        with mock.patch.object(read_signers.Reader, "package", lambda self, data: {"cert": data.decode()}):
            signing.publishers(archive(["AwaiStandardDrive.apk", "Other.apk"]))
            with mock.patch.object(signer_check, "is_placeholder", lambda data: True):
                with self.assertRaisesRegex(SystemExit, "AwaiStandardDrive.apk is a placeholder"):
                    signing.publishers(archive(["AwaiStandardDrive.apk"]))
                signing.table = {**signing.table, "source": "REHEARSAL: throw-away keys"}
                signing.publishers(archive(["AwaiStandardDrive.apk"]))
            with self.assertRaisesRegex(SystemExit, "Nothing was signed. AwaiStandardYomiage.apk has AOSP test key, the table names no signer.$"):
                signing.publishers(archive(signers))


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

    def test_a_public_aosp_certificate_is_found_everywhere_but_in_the_cts_shim(self):
        public = json.loads((HERE / "aosp-public-certificates.json").read_text())["certificates"]
        test, archive = signer_check.AOSP_TEST_KEY, "a" * 64
        self.assertIn("build/make/target/product/security/testkey.x509.pem", public[test])
        ours = {r["sha256"] for r in self.table["os"].values() if r["kind"] == "certificate"} | {d for t in self.table["targets"].values() for d in t["presigned"].values()}
        self.assertEqual(ours & set(public), set(), "no key of Awai is a public one")
        clean = self.reading()
        clean["apex"]["SYSTEM/apex/com.android.apex.cts.shim.apex"] = {"cert": test}
        clean["nested"]["com.android.apex.cts.shim.apex!priv-app/CtsShimPriv/CtsShimPriv.apk"] = {"cert": test}
        result = signer_check.public(clean, public, archive)
        self.assertEqual((result["ok"], result["signers"]), (True, {"targetFilesSha256": archive, "packages": 6, "publicAosp": [], "unread": []}))
        self.assertEqual(len(result["exempt"]), 2)
        for section, name, entry in (
            ("apk", "SYSTEM/app/X/X.apk", {"cert": test}),
            ("apk", "SYSTEM/app/com.android.apex.cts.shim.apex.apk", {"cert": test}),
            ("apk", "SYSTEM/app/X/X.apk", {"cert": "0" * 64, "certs": {"v3": "0" * 64, "v2": test}}),
            ("apex", "VENDOR/apex/com.android.x.capex", {"cert": test}),
            ("nested", "com.android.x.apex!app/Y/Y.apk", {"cert": test}),
        ):
            reading = self.reading()
            reading[section][name] = entry
            result = signer_check.public(reading, public, archive)
            self.assertEqual((result["ok"], result["signers"]["publicAosp"]), (False, [name]))
        reading = self.reading()
        reading["apk"]["SYSTEM/app/X/X.apk"]["cert"] = None
        self.assertEqual(signer_check.public(reading, public, archive)["signers"]["unread"], ["SYSTEM/app/X/X.apk"])
        self.assertFalse(signer_check.public(reading, public, archive)["ok"])
        with self.assertRaises(SystemExit):
            signer_check.public({**self.reading(), "apex": {}}, public, archive)

    def test_the_keys_of_two_products_never_meet(self):
        """AWAI-4953: both products are signed in one sitting, so an arm64 key in a PC image, and the reverse, has to be found by its own name."""
        import copy
        table = copy.deepcopy(self.table)
        pc, vm = table["targets"]["7735hs"]["roles"], table["targets"]["vm-arm64"]["roles"]
        stand_in = {"ota": table["os"]["shared"], "avb": table["os"]["com.android.wifi.payload"], "uefi-db": table["os"]["com.android.wifi"]}
        for name, role in vm.items():
            role.update({k: stand_in[name][k] for k in ("sha256", "public")})
        avb = signer_check.sha(signer_check.avb_public_key(base64.b64decode(vm["avb"]["public"])))
        for change, text in ((lambda r: r["otacerts"].update({"VENDOR/otacerts.zip": [vm["ota"]["sha256"]]}), "The image holds the ota key of vm-arm64"),
                             (lambda r: r["avb"]["vbmeta"].update(key=avb), "The image holds the avb key of vm-arm64")):
            reading = self.reading()
            self.assertEqual(signer_check.check(reading, table, "7735hs")["problems"], [])
            change(reading)
            self.assertIn(text, signer_check.check(reading, table, "7735hs")["problems"])
            self.assertFalse(signer_check.check(reading, table, "7735hs")["ok"])
        self.assertEqual(signer_check.of_other_products(table, "vm-arm64", [pc["avb"]["sha256"], vm["avb"]["sha256"], table["os"]["platform"]["sha256"]]), ["the avb key of 7735hs"])
        vm["ota"].update({k: pc["ota"][k] for k in ("sha256", "public")})
        with self.assertRaisesRegex(SystemExit, "the same key"):
            signer_check.Roles(table, "vm-arm64")

    def test_every_publisher_and_both_images_name_the_same_signer(self):
        products = json.loads((HERE.parents[1] / "desktop/products.json").read_text())
        module = {a["package"]: a["module"] + ".apk" for a in products["apps"]}
        table = json.loads((HERE / "roles.json").read_text())
        rows = [(p, r["sha256"]) for r in table["publishers"].values() for p in r["packages"]]
        self.assertEqual(len(rows), len({p for p, _ in rows}), "a package with two publishers")
        for package, signer in rows:
            for name, target in table["targets"].items():
                self.assertEqual(target["presigned"].get(module[package]), signer, f"{package} in {name}")

    def test_two_images(self):
        roles, a, b = signer_check.Roles(self.table, "7735hs"), self.reading(), self.reading()
        b["apk"]["SYSTEM/app/New/New.apk"] = b["apk"]["SYSTEM/app/X/X.apk"]
        result = signer_check.compare(a, roles, b, roles, True)
        self.assertEqual((result["ok"], result["common"], result["onlyB"]), (True, 5, {"SYSTEM/app/New/New.apk": "releasekey"}))
        b["apk"]["SYSTEM/app/X/X.apk"] = b["apk"]["SYSTEM/framework/framework-res.apk"]
        self.assertEqual(signer_check.compare(a, roles, b, roles, False)["different"], {"SYSTEM/app/X/X.apk": ["releasekey 614bd915", "platform f4387023"]})

    def test_relay_command_uses_non_root_gad_without_runuser(self):
        import signing_agent
        self.assertEqual(signing_agent.HOST, "gad@gad")
        agent = object.__new__(signing_agent.Agent)
        agent.args = type("Args", (), {"local_relay": None, "session": "sess-1"})()
        cmd = agent.relay_command()
        self.assertIn("gad@gad", cmd)
        self.assertNotIn("root@", " ".join(cmd))
        self.assertNotIn("runuser", " ".join(cmd))
        self.assertIn("~/.awai-signing/sess-1.sock", cmd[-1])


if __name__ == "__main__":
    unittest.main()
