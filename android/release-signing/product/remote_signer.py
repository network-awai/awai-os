#!/usr/bin/env python3
"""The build host's side of a signing session (AWAI-4885). It has no key: it passes digests on and gets signatures.

  remote_signer.py relay SOCKET            started by the signing agent over SSH: requests of SOCKET go to it as JSON lines
  remote_signer.py java ARGS...            in place of java for releasetools: signapk takes its keys from AwaiRemote
  remote_signer.py avb ALGORITHM KEY.pem   avbtool --signing_helper: the padded digest on stdin, the signature on stdout
  remote_signer.py payload ROLE -in F -out F    the payload signer of ota_from_target_files
  remote_signer.py ota ARGS...             ota_from_target_files with the two above; -k names the public certificate

releasetools can only name a program, so it calls a link: awai-sign-java, awai-sign-avb, ...
AWAI_SIGN_SOCKET names the socket. A role is the file name of the public certificate or key that releasetools was given.
A request waits up to AWAI_SIGN_WAIT seconds (default 1800) for the agent, so a broken connection only delays the build.
RSA PKCS#1 v1.5 signatures are deterministic, so asking again is harmless.
"""
import json
import os
from pathlib import Path
import re
import socket
import sys
import threading
import time

DIGEST_INFO = {"sha256": bytes.fromhex("3031300d060960864801650304020105000420"), "sha512": bytes.fromhex("3051300d060960864801650304020305000440")}


def relay(path):
    path = Path(path)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    path.unlink(missing_ok=True)
    waiting, lock, number = {}, threading.Lock(), [0]

    def serve(peer):
        with peer:
            line = peer.makefile().readline()
            if not line:
                return
            event, slot = threading.Event(), {}
            with lock:
                number[0] += 1
                request = {**json.loads(line), "id": number[0]}
                waiting[request["id"]] = (event, slot)
                sys.stdout.write(json.dumps(request) + "\n")
                sys.stdout.flush()
            if event.wait(120):
                peer.sendall(json.dumps(slot).encode() + b"\n")

    def accept(server):
        while True:
            threading.Thread(target=serve, args=(server.accept()[0],), daemon=True).start()

    server = socket.socket(socket.AF_UNIX)
    old = os.umask(0o177)
    server.bind(str(path))
    os.umask(old)
    server.listen(64)
    threading.Thread(target=accept, args=(server,), daemon=True).start()
    print("ready", flush=True)
    inode = path.stat().st_ino
    try:
        for line in sys.stdin:
            result = json.loads(line)
            event, slot = waiting.pop(result.pop("id"), (None, None))
            if event:
                slot.update(result)
                event.set()
    finally:
        if path.exists() and path.stat().st_ino == inode:  # a newer relay may already serve this path
            path.unlink()


def request(**fields):
    path, deadline = os.environ["AWAI_SIGN_SOCKET"], time.time() + int(os.environ.get("AWAI_SIGN_WAIT", "1800"))
    while True:
        try:
            with socket.socket(socket.AF_UNIX) as peer:
                peer.settimeout(130)
                peer.connect(path)
                peer.sendall(json.dumps(fields).encode() + b"\n")
                line = peer.makefile().readline()
            if line:
                result = json.loads(line)
                if "error" in result:
                    raise SystemExit(f"The signing agent refused {fields.get('role', 'the request')}: {result['error']}.")
                return result
        except OSError:
            pass
        if time.time() > deadline:
            raise SystemExit("The signing agent is not connected.")
        time.sleep(2)


def role_of(path):
    name = os.path.basename(path)
    return name.removesuffix(".x509.pem").removesuffix(".pem").removesuffix(".pk8")


def java(args):
    real, provider = os.environ["AWAI_JAVA"], os.environ["AWAI_SIGN_PROVIDER"]
    if "-jar" in args and args[args.index("-jar") + 1].endswith("signapk.jar"):
        at = args.index("-jar")
        args = [*args[:at], "-cp", args[at + 1] + ":" + provider, "com.android.signapk.SignApk", "-providerClass", "AwaiRemote",
                "-loadPrivateKeysFromKeyStore", "AWAI", *args[at + 2:]]
    os.execv(real, [real, *args])


def avb(algorithm, key):
    digest = algorithm.split("_")[0].lower()
    padded = sys.stdin.buffer.read()
    prefix = DIGEST_INFO[digest]
    size = {"sha256": 32, "sha512": 64}[digest]
    value = padded[-size:]
    if padded != b"\x00\x01" + b"\xff" * (len(padded) - 3 - len(prefix) - size) + b"\x00" + prefix + value:
        raise SystemExit("avbtool did not send a PKCS#1 v1.5 padded digest.")
    sys.stdout.buffer.write(bytes.fromhex(request(role=role_of(key), digest=digest, value=value.hex())["signature"]))


def payload(role, args):
    source, target = args[args.index("-in") + 1], args[args.index("-out") + 1]
    value = Path(source).read_bytes()
    if len(value) != 32:
        raise SystemExit("The payload hash is not SHA-256.")
    Path(target).write_bytes(bytes.fromhex(request(role=role, digest="sha256", value=value.hex())["signature"]))


def ota(args):
    links, tools = Path(sys.argv[0]).absolute().parent, os.environ["AWAI_OTA_TOOLS"]
    program = f"{tools}/bin/ota_from_target_files"
    os.execv(program, [program, "-p", tools, "--java_path", str(links / "awai-sign-java"), "--payload_signer", str(links / "awai-sign-payload"),
                       "--payload_signer_args", role_of(args[args.index("-k") + 1]), "--payload_signer_maximum_signature_size", "512", *args])


if __name__ == "__main__":
    link = re.fullmatch(r"awai-sign-(java|avb|payload|ota)", os.path.basename(sys.argv[0]))
    command, rest = (link[1], sys.argv[1:]) if link else (sys.argv[1], sys.argv[2:])
    if command == "relay":
        relay(*rest)
    elif command == "java":
        java(rest)
    elif command == "avb":
        avb(*rest)
    elif command == "ota":
        ota(rest)
    elif command == "payload":
        payload(rest[0], rest[1:])
    else:
        raise SystemExit(__doc__)
