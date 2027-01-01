#!/usr/bin/env python3
"""Hold the product keys of one signing session on the owner's Mac and answer signing requests (AWAI-4885).

  signing_agent.py titles --target T [--rehearsal DIR]
      which 1Password item belongs to which role; reads titles, no key
  signing_agent.py serve --target T --scopes os,ota,avb,db,apps --session NAME --log FILE.jsonl [--minutes 115] [--limit N] [--rehearsal DIR]
      reads the keys once and keeps them until `stop` or the time limit; the build host cannot reach it yet
  signing_agent.py open --session NAME
      connects the build host, which can ask for signatures of os, ota and avb from now on
  signing_agent.py efi --session NAME OSSLSIGNCODE IN.efi SHA256 OUT.efi
      asks the running agent for the Secure Boot signature of a loader; this request cannot come from the build host
  signing_agent.py apk --session NAME APKSIGNER IN.apk SHA256 OUT.apk
      the same for an app that its publisher signs before the build (scope apps); the package name chooses the key. The APK
      is unsigned, or carries only the public AOSP test key, whose signature is replaced
  signing_agent.py index --session NAME APKSIGNER REPO/index-v2.json SHA256 OUT/entry.jar
      the same for the F-Droid repository (scope index): makes entry.jar from the entry.json beside the index and signs it. The
      entry has to point to this index and nothing else, and the index has to be the one of the pinned address
  signing_agent.py stop --session NAME

The build host never sees a key. It sends the role and a SHA-256 or SHA-512 digest and gets an RSA signature back. After `open` the
agent starts a relay there over SSH and starts it again when the connection breaks; a request waits until
then. Every request goes to the log: time, role, digest; never a signature or a key. Each private key is checked against the
pinned public one before the first request. Keys are piped to openssl and are gone when the process ends.
"""
import argparse
import concurrent.futures
import json
import os
from pathlib import Path
import re
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import zipfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import signer_check  # noqa: E402
from vault import MARK, Refused, Vault, check_mark, openssl, public_of, public_of_certificate, quiet_errors, run, sha, with_key  # noqa: E402

HOST = "gad@gad"
SESSION = re.compile(r"[a-z0-9-]{4,40}")
SCOPES = ("os", "ota", "avb", "db", "apps", "index")
LOCAL = ("db", "apps", "index")  # used on this Mac only; the build host gets no signature of these
MINUTES = 360  # a session can span a full build, about 2.5 hours
DIGESTS = {"sha256": 32, "sha512": 64}
AOSP_TEST_KEY = "a40da80a59d170caa950cf15c18c454d47a39b26989d8b640ecd745ba71bf5dc"  # public; its signature proves nothing
LOADER_MARK = b"AWAI_EFI_REFUSED"  # every Awai loader holds it


def load_roles(target, rehearsal):
    import base64
    table = json.loads(((Path(rehearsal) if rehearsal else HERE) / "roles.json").read_text())
    signer_check.product_keys(table)  # refuses a key that two products name
    index = {n: r for n, r in table.get("index", {}).items() if r["target"] == target}
    roles = {**table["os"], **table.get("publishers", {}), **index, **table["targets"][target]["roles"]}
    for role in roles.values():
        role["public"] = base64.b64decode(role["public"]) if role.get("public") else None
    return table, roles


PC_ITEM = re.compile(r"Awai OS Production Signing (Keystore|Password) — (.+) \(\d{4}-\d\d-\d\d\)")
PUBLISHER_FILE = "android-publisher.p12"  # the attachment of a publisher's note, which also has a password field


def label(text):
    return re.sub(r"[^a-z0-9]", "", text.lower())


def item_names(roles, present):
    """{role: the name that its 1Password item carries}, for the OS roles without a title on record.

    The PC's keys were made with one name for the item and for the common name of the certificate, so the pinned certificate
    tells which item is meant. A name of more than 64 characters is cut in the certificate and ends in the first 16 digits of
    its SHA-256. A payload key has no certificate; it is named like the container's key of the same module."""
    long = {sha(found[2].encode())[:16]: found[2] for t in present if t and (found := PC_ITEM.fullmatch(t))}
    names = {}
    for name, role in roles.items():
        if role["scope"] == "os" and role["kind"] == "certificate" and not role.get("title"):
            subject = openssl("x509", "-inform", "DER", "-noout", "-subject", "-nameopt", "multiline,utf8,-esc_msb", data=role["public"]).decode()
            common = re.search(r"commonName\s*=\s*(.+)", subject)[1].removesuffix(f" {MARK}")
            cut = re.fullmatch(r".+-([0-9a-f]{16})", common)
            names[name] = long.get(cut[1], common) if cut else common
    for name, role in roles.items():
        if role["scope"] == "os" and role["kind"] == "public-key" and not role.get("title"):
            container = names.get(name.removesuffix(".payload"), "apex-container-" + name.removesuffix(".payload"))
            names[name] = container.replace("apex-container-", "apex-payload-", 1)
    return names


def match_titles(roles, vault, where="Private"):
    """Give every role its item: by the title on record, or by the name that belongs to its pinned public key.

    An item is (title, password item or None, attachment or None). A wrong match does no harm: `serve` compares each key with
    the pinned public key of its role before it signs anything."""
    present, missing, items, by_name = vault.titles(where), [], {}, {}
    for title in present:
        if title and (found := PC_ITEM.fullmatch(title)):
            by_name.setdefault((found[1], label(found[2])), []).append(title)
    names = item_names(roles, present)
    for name, role in sorted(roles.items()):
        title, password, file = role.get("title"), role.get("passwordTitle"), None
        if role["kind"] == "keystore":
            password, file = title, PUBLISHER_FILE
        if not title and role["scope"] in ("os", "apps"):
            wanted = label(names[name] if role["scope"] == "os" else f"{role['publisher']} APK Release")
            keystores, passwords = by_name.get(("Keystore", wanted), []), by_name.get(("Password", wanted), [])
            title, password = (keystores[0], passwords[0]) if len(keystores) == len(passwords) == 1 else (None, None)
        if not title and role["scope"] == "apps" and present.get(note := f"Awai Android Publisher — {role['publisher']}"):
            title, password, file = note, note, PUBLISHER_FILE
        if not present.get(title) or (password and not present.get(password)):
            missing.append(name)
        else:
            items[name] = (title, present[password] if password else None, file)
    used = {title for title, _, _ in items.values()}
    if len(used) != len(items):
        raise Refused("Two roles would get the same 1Password item. No key was read.")
    return items, missing, sorted(t for t in present if t and t not in used and re.search(r"sign|apex|avb|key|publisher", t, re.I))


class Agent:
    def __init__(self, args):
        self.args, self.keys, self.done, self.counts = args, {}, threading.Event(), {}
        self.opened, self.connected = threading.Event(), threading.Event()
        self.lock, self.started = threading.Lock(), time.time()
        self.log = open(args.log, "x")
        self.pool = concurrent.futures.ThreadPoolExecutor(8)

    def write(self, **fields):
        with self.lock:
            self.log.write(json.dumps({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), **fields}) + "\n")
            self.log.flush()

    def load(self):
        _, roles = load_roles(self.args.target, self.args.rehearsal)
        self.roles = {n: r for n, r in roles.items() if r["scope"] in self.args.scopes}
        if open_roles := sorted(n for n, r in self.roles.items() if not (r["public"] or r["kind"] == "keystore" and r["sha256"])):
            raise Refused(f"No public key is pinned for: {', '.join(open_roles)}.")
        vault = Vault(self.args.rehearsal)
        items, missing, _ = match_titles(self.roles, vault)
        if missing:
            raise Refused(f"No 1Password item for {len(missing)} of {len(self.roles)} roles: {', '.join(missing)}. No key was read.")

        def one(name):
            role = self.roles[name]
            if role["kind"] == "keystore":
                try:
                    key, certificate = vault.keystore(items[name][1], self.args.attachment or items[name][2])
                    if sha(certificate) != role["sha256"] or public_of(key, name) != public_of_certificate(certificate):
                        raise Refused("the certificate in 1Password is not the pinned one, or the key does not belong to it.")
                    check_mark(openssl("x509", "-inform", "DER", "-noout", "-subject", data=certificate).decode(), vault.rehearsal)
                except Refused as error:
                    raise Refused(f"{name}: {error}") from None
                role["public"] = certificate
                return name, key
            if role["kind"] == "certificate":
                check_mark(openssl("x509", "-inform", "DER", "-noout", "-subject", data=role["public"]).decode(), vault.rehearsal)
                expected = public_of_certificate(role["public"])
            else:
                expected = role["public"]
            try:
                title, password, file = items[name]
                key = vault.key("Private", title, password, file and (self.args.attachment or file))
                if public_of(key, name) != expected:
                    raise Refused("the key in 1Password does not match its pinned public key.")
            except Refused as error:
                raise Refused(f"{name}: {error}") from None
            return name, key

        with concurrent.futures.ThreadPoolExecutor(4) as readers:
            for name, key in readers.map(one, sorted(self.roles)):
                self.keys[name] = key
        # A certificate that only the key store holds is public: the index of the repository is made with it (repo_pubkey).
        certificates = {n: r["public"].hex() for n, r in self.roles.items() if r["kind"] == "keystore" and r["scope"] == "index"}
        self.write(event="keys-loaded", roles=len(self.keys), scopes=self.args.scopes, seconds=round(time.time() - self.started, 1), **({"certificates": certificates} if certificates else {}))
        print(f"{len(self.keys)} keys loaded in {time.time() - self.started:.0f} s; each matches its pinned public key. The build host is not connected; `open` does that.", flush=True)

    def answer(self, request):
        """One request of the build host. The reply never says more about a failure than its kind."""
        role, algorithm, digest = request.get("role"), request.get("digest"), str(request.get("value", ""))
        if request.get("op") == "roles":
            return {"target": self.args.target, "rehearsal": bool(self.args.rehearsal), "roles": {n: sha(r["public"]) for n, r in self.roles.items()}}
        if role not in self.keys or self.roles[role]["scope"] in LOCAL:
            return {"error": "unknown role"}
        if algorithm not in DIGESTS or not re.fullmatch(r"[0-9a-f]{%d}" % (2 * DIGESTS[algorithm]), digest):
            return {"error": "bad digest"}
        with self.lock:
            if sum(self.counts.values()) >= self.args.limit:
                return {"error": "signature limit reached"}
            self.counts[role] = self.counts.get(role, 0) + 1
        self.write(event="sign", role=role, digest=algorithm, value=digest)
        signed = with_key(["openssl", "pkeyutl", "-sign", "-inkey", "KEY", "-pkeyopt", "rsa_padding_mode:pkcs1", "-pkeyopt", f"digest:{algorithm}"],
                          self.keys[role], bytes.fromhex(digest))
        if signed.returncode or not signed.stdout:
            self.write(event="sign-failed", role=role, exit=signed.returncode)  # a negative number is a signal; the error text could hold key bytes
            return {"error": "signing failed"}
        return {"signature": signed.stdout.hex()}

    # ---- the build host, over SSH
    def relay_command(self):
        program = (HERE / "remote_signer.py").read_text()
        if self.args.local_relay:
            return [sys.executable, "-I", "-c", program, "relay", str(self.args.local_relay)]
        quoted = "'" + program.replace("'", "'\\''") + "'"
        return ["ssh", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=10", "-o", "ServerAliveCountMax=3", HOST,
                f"python3 -I -c {quoted} relay ~/.awai-signing/{self.args.session}.sock"]

    def open_host(self):
        if not self.opened.is_set():
            self.write(event="open")
            self.opened.set()
        return {"ok": True} if self.connected.wait(60) else {"error": "the build host is not connected yet; the session keeps trying"}

    def serve_host(self):
        while not self.done.is_set():
            if not self.opened.wait(1):
                continue
            relay = subprocess.Popen(self.relay_command(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            self.relay = relay
            out = threading.Lock()

            def reply(line):
                request = json.loads(line)
                try:
                    result = self.answer(request)
                except Exception as error:  # the text of an error could hold key bytes
                    result = {"error": type(error).__name__}
                with out:
                    try:
                        relay.stdin.write(json.dumps({**result, "id": request["id"]}).encode() + b"\n")
                        relay.stdin.flush()
                    except (BrokenPipeError, ValueError):
                        pass

            for line in relay.stdout:
                if line.strip() == b"ready":
                    print("The build host is connected.", flush=True)
                    self.write(event="connected")
                    self.connected.set()
                    continue
                self.pool.submit(reply, line)
            relay.wait()
            self.connected.clear()
            if not self.done.wait(5):
                self.write(event="reconnect")

    # ---- this Mac: the loader, the publishers' apps and `stop`
    def sign_apk(self, request):
        tool, source, expected, output = request["tool"], Path(request["in"]), request["sha256"], Path(request["out"])
        if sha(source.read_bytes()) != expected:
            return {"error": "the APK does not match the stated SHA-256"}
        if output.exists():
            return {"error": "the output exists"}
        if not self.args.rehearsal and signer_check.is_placeholder(source.read_bytes()):
            return {"error": "the APK is a placeholder; it takes an app's place in a trial image and is never signed"}
        badging = run([Path(tool).with_name("aapt2"), "dump", "badging", source]).stdout.decode("utf-8", "replace")
        package = re.search(r"^package: name='([^']+)' versionCode='(\d+)'", badging, re.M)
        name = next((n for n, r in self.roles.items() if r["scope"] == "apps" and package and package[1] in r["packages"]), None)
        if not name:
            return {"error": "this session has no publisher key for the package"}
        if "application-debuggable" in badging:
            return {"error": "the APK is debuggable"}
        if (present := run([tool, "verify", "--print-certs", source])).returncode == 0:
            signers = set(re.findall(rb"certificate SHA-256 digest: ([0-9a-f]{64})", present.stdout))
            if signers != {AOSP_TEST_KEY.encode()}:
                return {"error": "the APK already carries a signature"}
        key = openssl("pkcs8", "-topk8", "-nocrypt", "-outform", "DER", data=self.keys[name], what="The key could not be converted.")
        with tempfile.TemporaryDirectory(dir=output.parent) as directory:
            certificate, part = Path(directory) / "publisher.pem", Path(directory) / "signed.apk"
            certificate.write_bytes(openssl("x509", "-inform", "DER", data=self.roles[name]["public"]))
            self.write(event="sign-apk", role=name, package=package[1], versionCode=int(package[2]), digest="sha256-file", value=expected)
            signed = with_key([tool, "sign", "--key", "KEY", "--cert", certificate, "--v4-signing-enabled", "false", "--out", part, source], key)
            verified = run([tool, "verify", "--print-certs", part]) if signed.returncode == 0 else signed
            if verified.returncode or f"certificate SHA-256 digest: {sha(self.roles[name]['public'])}".encode() not in verified.stdout:
                return {"error": "the APK could not be signed"}
            os.link(part, output)
        return {"ok": True, "out": str(output), "sha256": sha(output.read_bytes()), "package": package[1], "signerSha256": sha(self.roles[name]["public"])}

    def sign_index(self, request):
        tool, source, expected, output = request["tool"], Path(request["in"]), request["sha256"], Path(request["out"])
        name = next((n for n, r in self.roles.items() if r["scope"] == "index"), None)
        if not name:
            return {"error": "this session has no key of a repository"}
        if output.name != "entry.jar" or output.exists():
            return {"error": "the output is not a new entry.jar"}
        data, entry_json = source.read_bytes(), source.with_name("entry.json").read_bytes()
        if source.name != "index-v2.json" or sha(data) != expected:
            return {"error": "the index is not index-v2.json with the stated SHA-256"}
        entry, index = json.loads(entry_json), json.loads(data)
        if entry.get("index", {}).get("name") != "/index-v2.json" or entry["index"].get("sha256") != expected or entry["index"].get("size") != len(data) or entry.get("diffs"):
            return {"error": "entry.json points to another index, or to more than one"}
        if index["repo"].get("address") != self.roles[name]["repository"] or index["repo"].get("timestamp") != entry.get("timestamp"):
            return {"error": "the index is of another repository or of another time"}
        key = openssl("pkcs8", "-topk8", "-nocrypt", "-outform", "DER", data=self.keys[name], what="The key could not be converted.")
        with tempfile.TemporaryDirectory(dir=output.parent) as directory:
            certificate, jar, part = (Path(directory) / n for n in ("repository.pem", "unsigned.jar", "entry.jar"))
            certificate.write_bytes(openssl("x509", "-inform", "DER", data=self.roles[name]["public"]))
            with zipfile.ZipFile(jar, "w", zipfile.ZIP_DEFLATED) as archive:
                archive.writestr("entry.json", entry_json)
            self.write(event="sign-index", role=name, digest="sha256-file", value=expected, entrySha256=sha(entry_json))
            # The options of fdroidserver 2.4.6 (signindex.sign_jar): a JAR signature only, with the algorithms of Android 6.
            signed = with_key([tool, "sign", "--key", "KEY", "--cert", certificate, "--min-sdk-version", "23", "--max-sdk-version", "24", "--v1-signing-enabled", "true",
                               "--v2-signing-enabled", "false", "--v3-signing-enabled", "false", "--v4-signing-enabled", "false", "--out", part, jar], key)
            verified = run([tool, "verify", "--min-sdk-version", "23", "--max-sdk-version", "24", "--print-certs", part]) if signed.returncode == 0 else signed
            if verified.returncode or re.findall(rb"certificate SHA-256 digest: ([0-9a-f]{64})", verified.stdout) != [self.roles[name]["sha256"].encode()]:
                return {"error": "entry.jar could not be signed"}
            os.link(part, output)
        return {"ok": True, "out": str(output), "sha256": sha(output.read_bytes()), "indexSha256": expected, "signerSha256": self.roles[name]["sha256"]}

    def sign_efi(self, request):
        tool, source, expected, output = request["tool"], Path(request["in"]), request["sha256"], Path(request["out"])
        if "db" not in self.args.scopes:
            return {"error": "this session has no db key"}
        name = next(n for n, r in self.roles.items() if r["scope"] == "db")
        data = source.read_bytes()
        if sha(data) != expected:
            return {"error": "the loader does not match the stated SHA-256"}
        if output.exists():
            return {"error": "the output exists"}
        avb = next((r for r in load_roles(self.args.target, self.args.rehearsal)[1].values() if r["scope"] == "avb"), None)
        if LOADER_MARK in data and bytes.fromhex(avb["avbKey"]) not in data:
            return {"error": "this loader does not hold the AVB key of the target"}
        table = json.loads(((Path(self.args.rehearsal) if self.args.rehearsal else HERE) / "roles.json").read_text())
        if other := [t for t, e in table["targets"].items() if t != self.args.target and any(r.get("avbKey") and bytes.fromhex(r["avbKey"]) in data for r in e["roles"].values())]:
            return {"error": f"this loader holds the AVB key of {', '.join(other)}"}
        if "No signature found" not in (lambda r: (r.stdout + r.stderr).decode())(run([tool, "verify", "-in", source])):
            return {"error": "the loader already carries a signature"}
        with tempfile.TemporaryDirectory(dir=output.parent) as directory:
            certificate, part = Path(directory) / "db.pem", Path(directory) / "signed.efi"
            certificate.write_bytes(openssl("x509", "-inform", "DER", data=self.roles[name]["public"]))
            self.write(event="sign-efi", role=name, digest="sha256-file", value=expected)
            signed = with_key([tool, "sign", "-certs", certificate, "-key", "KEY", "-h", "sha256", "-in", source, "-out", part], self.keys[name])
            if signed.returncode or run([tool, "verify", "-CAfile", certificate, "-in", part]).returncode:
                return {"error": "the loader could not be signed"}
            os.link(part, output)
        return {"ok": True, "out": str(output), "sha256": sha(output.read_bytes())}

    def serve_local(self, path):
        with socket.socket(socket.AF_UNIX) as server:
            server.bind(str(path))
            path.chmod(0o600)
            server.listen()
            server.settimeout(1)
            while not self.done.is_set():
                try:
                    peer, _ = server.accept()
                except TimeoutError:
                    continue
                with peer:
                    peer.settimeout(120)
                    request = json.loads(peer.makefile().readline() or "{}")
                    try:
                        result = {"stop": lambda _: {"ok": True}, "open": lambda _: self.open_host(), "apk": self.sign_apk, "index": self.sign_index, "efi": self.sign_efi}[request.get("op")](request)
                    except Exception as error:
                        result = {"error": type(error).__name__}
                    peer.sendall(json.dumps(result).encode() + b"\n")
                    if request.get("op") == "stop":
                        self.stop("stop")

    def stop(self, why):
        if not self.done.is_set():
            self.done.set()
            self.keys.clear()
            self.write(event="stopped", why=why, signatures=self.counts, seconds=round(time.time() - self.started, 1))
            if relay := getattr(self, "relay", None):
                try:
                    relay.stdin.close()  # the relay ends and removes its socket
                    relay.wait(10)
                except (OSError, ValueError, subprocess.TimeoutExpired):
                    relay.terminate()

    def serve(self):
        path = local_socket(self.args.session)
        if path.exists():
            raise Refused(f"A session '{self.args.session}' is open, or was not closed: {path}.")
        for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(number, lambda *_: self.stop("signal"))
        self.load()
        threads = [threading.Thread(target=self.serve_host, daemon=True), threading.Thread(target=self.serve_local, args=(path,), daemon=True)]
        try:
            for thread in threads:
                thread.start()
            while not self.done.wait(1):
                if time.time() - self.started > self.args.minutes * 60:
                    self.stop("time limit")
        finally:
            self.stop("end")
            path.unlink(missing_ok=True)
        print(f"Session closed. {sum(self.counts.values())} signatures; the keys are gone from this process.", flush=True)


def local_socket(session):
    if not SESSION.fullmatch(session):
        raise Refused("--session is 4 to 40 of a-z, 0-9 and -.")
    directory = Path("/tmp") / f"awai-signing-{os.getuid()}"  # a socket path has about 100 characters
    directory.mkdir(mode=0o700, exist_ok=True)
    if directory.is_symlink() or directory.stat().st_uid != os.getuid() or directory.stat().st_mode & 0o077:
        raise Refused(f"{directory} is not private to this user.")
    return directory / f"{session}.sock"


def ask(session, request):
    with socket.socket(socket.AF_UNIX) as peer:
        try:
            peer.connect(str(local_socket(session)))
        except OSError:
            raise Refused(f"No signing session '{session}' is open.") from None
        peer.sendall(json.dumps(request).encode() + b"\n")
        result = json.loads(peer.makefile().readline())
    if "error" in result:
        raise Refused(result["error"])
    print(json.dumps(result))


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    commands = parser.add_subparsers(dest="command", required=True)
    titles, serve, connect, efi, apk, index, stop = (commands.add_parser(n) for n in ("titles", "serve", "open", "efi", "apk", "index", "stop"))
    for sub in (titles, serve):
        sub.add_argument("--target", required=True, choices=("7735hs", "vm-arm64"))
        sub.add_argument("--rehearsal", type=Path)
    for sub in (serve, connect, efi, apk, index, stop):
        sub.add_argument("--session", required=True)
    serve.add_argument("--scopes", required=True, type=lambda v: v.split(","))
    serve.add_argument("--log", required=True, type=Path)
    serve.add_argument("--minutes", type=int, default=115)
    serve.add_argument("--limit", type=int, default=4000)
    serve.add_argument("--attachment", help=f"the name of the attached keystore of the publishers' items, if it is not {PUBLISHER_FILE}")
    serve.add_argument("--local-relay", type=Path, help=argparse.SUPPRESS)
    for sub in (efi, apk, index):
        for name in ("tool", "source", "sha256", "output"):
            sub.add_argument(name)
    args = parser.parse_args(argv)
    if args.command == "titles":
        _, roles = load_roles(args.target, args.rehearsal)
        items, missing, similar = match_titles(roles, Vault(args.rehearsal))
        print(json.dumps({"matched": {n: i[0] for n, i in items.items()}, "missing": missing, "otherSigningTitles": similar}, indent=1, ensure_ascii=False))
    elif args.command == "serve":
        if not set(args.scopes) <= set(SCOPES) or not 1 <= args.minutes <= MINUTES:
            raise Refused(f"--scopes takes {', '.join(SCOPES)}; --minutes is 1 to {MINUTES}.")
        Agent(args).serve()
    elif args.command in ("efi", "apk", "index"):
        ask(args.session, {"op": args.command, "tool": args.tool, "in": os.path.abspath(args.source), "sha256": args.sha256, "out": os.path.abspath(args.output)})
    else:
        ask(args.session, {"op": args.command})


if __name__ == "__main__":
    quiet_errors()
    main(sys.argv[1:])
