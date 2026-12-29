"""Delegated OTA signing for Awai OS (AWAI-4298).

The owner sets this up once: a 1Password service account that can read one vault holding the
signing keys the owner chose to delegate, with its token stored in the macOS Keychain by the owner. After that an
agent can sign OTA and vbmeta digests with no approval prompt. Every signature is checked against the rules
below and written to a hash-chained ledger before the signature file appears.

  delegated-sign.py check --state DIR
  delegated-sign.py sign --state DIR --key ota-release --kind ota-payload --digest FILE \\
      --build N --issue AWAI-123 --cert ota-release.x509.pem --out SIG
  delegated-sign.py sign --state DIR --key ota-release --kind ota-whole-file --artifact OTA.zip \\
      --build N --issue AWAI-123 --cert ota-release.x509.pem --out SIG

  delegated-sign.py sign --state DIR --key avb-release --kind vbmeta --digest FILE \\
      --build N --issue AWAI-123 --cert avb-release-v2-public.pem --out SIG

  delegated-sign.py sign --state DIR --stream rehearsal --key avb-release --kind vbmeta-image \\
      --artifact vbmeta.img --reference PRODUCTION_vbmeta.img --build 17964509NN --issue AWAI-123 \\
      --cert avb-release-v2-public.pem --out signed-vbmeta.img

  delegated-sign.py sign --state DIR --key agent-access-apk --kind apk --artifact unsigned.apk \\
      --build VERSION_CODE --issue AWAI-123 --cert agent-access-apk.x509.pem --out signed.apk

Not delegated, and refused here: the UEFI PK and KEK, the Ed25519 release manifest key, any key
not listed in KEYS. A key is usable only if the owner copied its item into the delegated vault. Publishing an OTA feed is a separate step and is not done by this tool.

The checks run in the caller's own process, so they guard against mistakes and leave a record;
they are not a boundary against a process that already holds the token. The boundary is the
service account's vault scope, 1Password's usage log, and revoking the account.
"""
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from pathlib import Path
import argparse
import base64
import contextlib
import fcntl
import json
import os
import re
import resource
import struct
import subprocess
import sys

KEYCHAIN_SERVICE = "awai-release-signing"
KEYCHAIN_ACCOUNT = "op-service-account"
DEFAULT_VAULT = "Awai Release Signing (delegated)"
# Owner decision 2026-12-19 (AWAI-4296, item 1329): "じゃあ上限を上げて. 100". Was 12, ceiling 24.
DAILY_LIMIT = 100  # one new build needs four: the vbmeta, two payload digests and the whole file
# The OSDK signer-limit policy (osdk/delegation.json, owner decision 2026-12-09) may raise the rolling
# 24 h limit by writing limit.json into the state directory. It is clamped to this ceiling, which only
# the owner changes, and falls back to DAILY_LIMIT when missing, expired or malformed.
HARD_CEILING = 100

KEYS = {
    "ota-release": {
        "kinds": ("ota-payload", "ota-whole-file"),
        "certificate_sha256": "7e0b9ffd7f423b8967ceadd810fdcd85c8ff908e25c23d1c7a6663667f946327",
        "keystore": ("Awai OS OTA v0.1 — ota-release Keystore", "ota-release.p12"),
        "password": ("Awai OS OTA v0.1 — ota-release Password", "password"),
        "signature_bytes": 512,
    },
    # The AVB root key of the 7735HS image. The digest is the one avbtool hands to its signing
    # helper for the top-level vbmeta. Pinned by public key: there is no certificate.
    "avb-release": {
        "kinds": ("vbmeta",),
        "public_key_sha256": "d8fef036ae1197e2b0489e77760a292bad21f0b8ac670189bab4f968969616e8",
        "document": "Awai OS 7735HS Production AVB v2",
        "signature_bytes": 512,
    },
}
# AWAI-4349: the APK signing key of network.awai.agentaccess (AwaiAgentAccess). Owner decision
# 2026-12-08: kept in 1Password and delegated. The key is a PEM document; the build is the versionCode.
KEYS["agent-access-apk"] = {
    "kinds": ("apk",),
    "certificate_sha256": "a27a93b01dc8538dfd9a902a5eda65f323b274bd9dc6ac1fcab9fda6ed819547",
    "document": "Awai OS AwaiAgentAccess APK signing key",
}
# AWAI-4357: owner decision 2026-12-08 ("鍵を委任する"): the APK keys RC 126 needs. The owner's Private vault
# items were copied into the delegated vault with their titles. Each key is pinned to its certificate
# (platform and releasekey as shipped in RC 125) and limited to the packages it may sign, because a
# platform-signed APK runs as the system user.
def _production_keystore(name, file_name):
    return {"keystore": (f"Awai OS Production Signing Keystore — {name}", file_name),
            "password": (f"Awai OS Production Signing Password — {name}", "password")}


KEYS["platform-apk"] = {
    "kinds": ("apk",),
    "certificate_sha256": "f4387023c0e9c3bac91e0d74ae8b9ee72f9b84a6173011030bfe2aea634ac819",
    **_production_keystore("platform (2026-11-28)", "awai-os-platform-release.p12"),
    # AWAI-4296: owner decision 2026-12-19: the platform key may also sign the Updater (org.lineageos.updater),
    # which installs A/B updates as the system user.
    # AWAI-3595 / AWAI-4605: owner decision 2026-12-21 (orca:item:1473#e25388): the platform key may also sign
    # DocumentsUI (com.android.documentsui) for RC 1796450148+ wagara icon overlay support.
    # Before shipping RC 1796450148, verify signer-change upgrade safety over existing /data in QEMU.
    # AWAI-4683 / AWAI-4694 / AWAI-3563: owner decision 2026-12-29 (orca:item:1550#e31437): the platform key may also
    # sign LineageSettingsProvider (org.lineageos.lineagesettings) for RC 1796450149+ Trust welcome removal (#1475).
    "packages": ("org.lineageos.setupwizard", "org.lineageos.updater", "com.android.documentsui", "org.lineageos.lineagesettings"),
}
KEYS["releasekey-apk"] = {
    "kinds": ("apk",),
    "certificate_sha256": "614bd9150c132c4306816a15c69e39835eb8ad776bed5e7d3643cf1d0cd8a467",
    **_production_keystore("releasekey (2026-11-28)", "awai-os-releasekey-release.p12"),
    "packages": ("com.android.launcher3",),
}
KEYS["home-apk"] = {
    "kinds": ("apk",),
    "certificate_sha256": "c1bb6041453636e7c872303e9d3bb7d5e35291b8de79582adc17ba37aedfecfb",
    **_production_keystore("Home APK Release (2026-11-27)", "awai-home-apk-release.p12"),
    "packages": ("network.awai.home",),
}
# AWAI-4683 / AWAI-4593: owner decision 2026-12-23 (orca:item:1550#e30226): three independent
# delegated APK release signing keys held in the 21mbp macOS login Keychain (ADR-0093; PKCS#8 DER
# base64, no 1Password prompt, no private key on disk). Each key signs only its own package.
KEYS["kagitaba-apk"] = {
    "kinds": ("apk",),
    "certificate_sha256": "829764328c3acf28373e13014db6986a4c7d4e321f7cd5ee63f8d3788349be5c",
    "keychain": ("awai-apk-kagitaba-20261223", "apk-rsa4096-pkcs8-der-b64"),
    "packages": ("network.awai.kagitaba",),
}
KEYS["burauza-apk"] = {
    "kinds": ("apk",),
    "certificate_sha256": "3c60dcdb0ab81fa02591b410f28b73ae3b841e2d337380e450b58f30bc973bb2",
    "keychain": ("awai-apk-burauza-20261223", "apk-rsa4096-pkcs8-der-b64"),
    "packages": ("network.awai.burauza",),
}
KEYS["inference-broker-apk"] = {
    "kinds": ("apk",),
    "certificate_sha256": "9d2f70b6d26aa0fefbbbc30edd6165cdc60e1a1bbda514edef9c68bb80a6e009",
    "keychain": ("awai-apk-inference-broker-20261223", "apk-rsa4096-pkcs8-der-b64"),
    "packages": ("network.awai.inference.broker",),
}
# Owner decision 2026-12-19 (codex:rehearsal-signing, item 1341): rehearsal builds are signed with the production AVB
# key, but as their own ledger stream with build numbers in this reserved range. A rehearsal signature never moves the
# production counter, and the production stream never signs a build in this range.
REHEARSAL_BUILDS = range(1796450900, 1796451000)
# The only rehearsal use: a whole vbmeta image (the signer reads its rollback index, so it can hold it at the
# production value). No OTA, APK or other key signs in the rehearsal stream.
REHEARSAL = {"avb-release": ("vbmeta-image",)}
STREAMS = ("production", "rehearsal")
AVB_SHA256_RSA4096 = 2

APKSIGNER = os.environ.get("AWAI_APKSIGNER") or str(Path.home() / "Library/Android/sdk/build-tools/36.1.0/apksigner")
AAPT2 = os.environ.get("AWAI_AAPT2") or str(Path(APKSIGNER).with_name("aapt2"))
NOT_DELEGATED = ("uefi-pk", "uefi-kek", "release-manifest")


class Refused(Exception):
    pass


def run(args, data=None, env=None, pass_fds=()):
    return subprocess.run(args, input=data, capture_output=True, env=env, pass_fds=pass_fds, timeout=180)


# --- ledger -----------------------------------------------------------------------------------

def read_ledger(state):
    """Returns the entries, after checking that each line chains to the one before it."""
    path = state / "ledger.jsonl"
    if not path.exists():
        return []
    entries, previous = [], "0" * 64
    for number, line in enumerate(path.read_bytes().splitlines(), 1):
        entry = json.loads(line)
        if entry.get("previous") != previous or entry.get("n") != number:
            raise Refused(f"The ledger is broken at line {number}. Signing is stopped until the owner looks at it.")
        entries.append(entry)
        previous = sha256(line).hexdigest()
    return entries


@contextlib.contextmanager
def ledger_lock(state):
    """An exclusive lock on state/ledger.lock, held from reading the ledger to appending the new line, so two
    signers (production and rehearsal streams, or two sessions) never decide on the same ledger and interleave."""
    with open(Path(state) / "ledger.lock", "a") as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(lock.fileno(), fcntl.LOCK_UN)


def append_ledger(state, entries, fields):
    path = state / "ledger.jsonl"
    lines = path.read_bytes().splitlines() if path.exists() else []
    if len(lines) != len(entries):
        raise Refused("The ledger changed after it was read. Nothing was appended; run the request again.")
    previous = "0" * 64
    if entries:
        previous = sha256(lines[-1]).hexdigest()
    entry = {"n": len(entries) + 1, "previous": previous, **fields}
    line = json.dumps(entry, sort_keys=True, ensure_ascii=False).encode() + b"\n"
    with path.open("ab") as ledger:
        ledger.write(line)
        ledger.flush()
        os.fsync(ledger.fileno())
    return entry


# --- rules ------------------------------------------------------------------------------------

def effective_limit(state, now):
    """DAILY_LIMIT, or the OSDK-decided limit in state/limit.json while it is valid (never above HARD_CEILING)."""
    try:
        decided = json.loads((Path(state) / "limit.json").read_text())
        limit, expires = int(decided["limit"]), datetime.fromisoformat(decided["expires"])
    except (OSError, ValueError, KeyError, TypeError):
        return DAILY_LIMIT
    if decided.get("policy") != "signer-limit" or expires <= now or expires > now + timedelta(hours=24):
        return DAILY_LIMIT
    return max(DAILY_LIMIT, min(limit, HARD_CEILING))


def stream_of(entry):
    """Ledger lines written before item 1341 have no stream: they are production."""
    return entry.get("stream", "production")


def decide(request, entries, now, stopped, limit=DAILY_LIMIT):
    """Raises Refused when the request is outside what the owner delegated."""
    if stopped:
        raise Refused("Signing is stopped (STOP file in the state directory).")
    key = request["key"]
    if key in NOT_DELEGATED or key not in KEYS:
        raise Refused(f"The key '{key}' is not delegated. It needs the owner's own approval.")
    stream = request.get("stream", "production")
    if stream not in STREAMS:
        raise Refused(f"Unknown stream '{stream}'.")
    if stream == "rehearsal":
        if request["kind"] not in REHEARSAL.get(key, ()):
            raise Refused(f"'{request['kind']}' with {key} is not a rehearsal use. Only avb-release vbmeta-image is.")
        if request["build"] not in REHEARSAL_BUILDS:
            raise Refused(f"A rehearsal build number must be in {REHEARSAL_BUILDS.start}-{REHEARSAL_BUILDS.stop - 1}.")
        check_rehearsal_rollback(request, entries)
        if any(entry["key"] == key and entry["digest"] == request["digest"] for entry in entries):
            raise Refused("This vbmeta digest was already signed (in either stream).")
    elif request["kind"] not in KEYS[key]["kinds"]:
        raise Refused(f"'{request['kind']}' is not a use the owner delegated for {key}.")
    elif request["build"] in REHEARSAL_BUILDS and request["kind"] != "apk":
        raise Refused(f"Build {request['build']} is in the rehearsal range; the production stream does not sign it.")
    if not re.fullmatch(r"[A-Z]+-\d+", request["issue"]):
        raise Refused("Name the Linear issue this signature belongs to, for example AWAI-123.")
    build = request["build"]
    if build <= 0:
        raise Refused("The build number must be a positive integer.")
    package = request.get("package")
    allowed = KEYS[key].get("packages")
    if allowed is not None and package not in allowed:
        raise Refused(f"{key} may sign only {', '.join(allowed)}, not {package}.")
    # A key that signs several packages keeps one versionCode counter per package.
    same_key = [entry for entry in entries if entry["key"] == key and entry.get("package") == package
                and stream_of(entry) == stream]
    newest = max((entry["build"] for entry in same_key), default=0)
    if build < newest:
        raise Refused(f"Build {build} is older than build {newest}, which was already signed.")
    day_ago = now - timedelta(hours=24)
    recent = [entry for entry in entries if datetime.fromisoformat(entry["time"]) > day_ago]
    if len(recent) >= limit:
        raise Refused(f"{limit} signatures were made in the last 24 hours. Wait, or let the OSDK signer-limit policy decide.")
    if any(entry["key"] == key and entry["kind"] == request["kind"] and entry["digest"] == request["digest"]
           for entry in entries):
        raise Refused("This digest was already signed. Reuse the earlier signature.")


def check_rehearsal_rollback(request, entries):
    """The rehearsal vbmeta keeps the rollback index at the production value: never above the index of a vbmeta the
    production stream signed (production indexes only rise), at the same location, with the same public key."""
    reference = request.get("reference_digest")
    production = [entry for entry in entries if stream_of(entry) == "production" and entry["key"] == "avb-release"
                  and entry["kind"] == "vbmeta"]
    if not reference or not any(entry["digest"] == reference for entry in production):
        raise Refused("The reference vbmeta is not one the production stream signed (its digest is not in the ledger).")
    if request.get("rollback_location") != 0 or request.get("reference_rollback_location") != 0:
        raise Refused("The rehearsal and reference vbmeta must both use rollback index location 0.")
    if request.get("rollback_index") is None or request["rollback_index"] > request.get("reference_rollback_index", -1):
        raise Refused(f"The rehearsal rollback index {request.get('rollback_index')} is above the production index "
                      f"{request.get('reference_rollback_index')}; it could raise a device's rollback floor.")
    if not request.get("public_key_matches"):
        raise Refused("The rehearsal vbmeta does not carry the production AVB public key of the reference.")


def parse_vbmeta(data):
    """The AVB header fields this signer needs, the signed digest SHA-256(header || auxiliary block) and the embedded
    public key. Refuses anything that is not a complete SHA256_RSA4096 vbmeta image."""
    if len(data) < 256 or data[:4] != b"AVB0":
        raise Refused("Expected a vbmeta image (AVB0 header).")
    auth_size, aux_size, algorithm = struct.unpack_from(">QQI", data, 12)
    hash_offset, hash_size, sig_offset, sig_size, key_offset, key_size = struct.unpack_from(">QQQQQQ", data, 32)
    rollback_index, flags, location = struct.unpack_from(">QII", data, 112)
    if algorithm != AVB_SHA256_RSA4096 or hash_size != 32 or sig_size != 512:
        raise Refused("Only SHA256_RSA4096 vbmeta images are signed here.")
    if 256 + auth_size + aux_size > len(data) or hash_offset + hash_size > auth_size or sig_offset + sig_size > auth_size:
        raise Refused("The vbmeta blocks do not fit in the image.")
    aux = data[256 + auth_size:256 + auth_size + aux_size]
    if key_size == 0 or key_offset + key_size > aux_size:
        raise Refused("The vbmeta carries no public key.")
    return {"digest": sha256(data[:256] + aux).digest(), "rollback_index": rollback_index, "flags": flags,
            "rollback_location": location, "public_key": aux[key_offset:key_offset + key_size],
            "hash_at": 256 + hash_offset, "signature_at": 256 + sig_offset}


def whole_file_digest(path):
    """SHA-256 of the bytes signapk -w signs: the ZIP without its 2-byte comment length."""
    size = path.stat().st_size
    with path.open("rb") as archive:
        archive.seek(size - 22)
        end = archive.read(22)
        if end[:4] != b"PK\x05\x06" or end[20:22] != b"\x00\x00":
            raise Refused("Expected a ZIP with an empty archive comment.")
        archive.seek(0)
        digest, whole, left = sha256(), sha256(), size - 2
        while left:
            block = archive.read(min(1 << 20, left))
            digest.update(block)
            whole.update(block)
            left -= len(block)
        whole.update(archive.read(2))
    return digest.digest(), whole.hexdigest()


# --- key access -------------------------------------------------------------------------------

def service_token():
    found = run(["security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT, "-w"])
    if found.returncode or not found.stdout.strip():
        raise Refused("The owner has not stored the service account token in the Keychain yet.")
    return found.stdout.strip().decode()


def token_present():
    return run(["security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT]).returncode == 0


def load_private_key(key):
    """Reads the key from the macOS Keychain or delegated vault into memory. Nothing secret reaches disk or output."""
    if "keychain" in KEYS[key]:
        service, account = KEYS[key]["keychain"]
        found = run(["/usr/bin/security", "find-generic-password", "-s", service, "-a", account, "-w"])
        if found.returncode or not found.stdout.strip():
            raise Refused(f"The signing key '{key}' is not stored in the macOS Keychain.")
        try:
            raw = base64.b64decode(found.stdout.strip(), validate=True)
        except Exception:
            raise Refused(f"The Keychain item for '{key}' is not valid base64.")
        if b"PRIVATE KEY" in raw:
            return raw
        converted = run(["openssl", "pkcs8", "-inform", "DER", "-nocrypt"], data=raw)
        if converted.returncode or b"PRIVATE KEY" not in converted.stdout:
            raise Refused("The Keychain key is neither a PEM private key nor an unencrypted DER PKCS#8 key.")
        return converted.stdout
    env = {"PATH": os.environ.get("PATH", ""), "HOME": os.environ.get("HOME", ""),
           "OP_SERVICE_ACCOUNT_TOKEN": service_token()}
    vault = os.environ.get("AWAI_SIGNING_VAULT", DEFAULT_VAULT)

    def read(title, field):
        # Item titles contain characters a secret reference cannot carry, so resolve the IDs first.
        item = run(["op", "item", "get", title, "--vault", vault, "--format", "json"], env=env)
        if item.returncode:
            raise Refused("1Password did not return the item to the service account.")
        found = json.loads(item.stdout)
        value = run(["op", "read", "--no-newline", f"op://{found['vault']['id']}/{found['id']}/{field}"], env=env)
        if value.returncode or not value.stdout:
            raise Refused("1Password did not return the item to the service account.")
        return value.stdout

    if "document" in KEYS[key]:
        document = run(["op", "document", "get", KEYS[key]["document"], "--vault", vault], env=env)
        if document.returncode or not document.stdout:
            raise Refused("1Password did not return the key document to the service account.")
        if b"PRIVATE KEY" in document.stdout:
            return document.stdout
        # AOSP keys (platform.pk8, releasekey.pk8) are unencrypted DER PKCS#8: convert in memory.
        converted = run(["openssl", "pkcs8", "-inform", "DER", "-nocrypt"], data=document.stdout)
        if converted.returncode or b"PRIVATE KEY" not in converted.stdout:
            raise Refused("The key document is neither a PEM private key nor an unencrypted DER PKCS#8 key.")
        return converted.stdout
    bundle = read(*KEYS[key]["keystore"])
    password = read(*KEYS[key]["password"])
    for extra in ([], ["-legacy"]):
        read_end, write_end = os.pipe()
        os.write(write_end, password + b"\n")
        os.close(write_end)
        opened = run(["openssl", "pkcs12", "-nocerts", "-nodes", "-passin", f"fd:{read_end}", *extra],
                     data=bundle, pass_fds=(read_end,))
        os.close(read_end)
        if opened.returncode == 0 and b"PRIVATE KEY" in opened.stdout:
            return opened.stdout
    raise Refused("The keystore could not be opened.")


def check_key(key, certificate, private_key):
    """Refuses unless the certificate is the pinned one and the private key belongs to it."""
    if "certificate_sha256" in KEYS[key]:
        der = run(["openssl", "x509", "-in", certificate, "-outform", "DER"]).stdout
        if sha256(der).hexdigest() != KEYS[key]["certificate_sha256"]:
            raise Refused("The certificate differs from the one the device trusts.")
        public = run(["openssl", "x509", "-in", certificate, "-noout", "-pubkey"]).stdout
    else:
        der = run(["openssl", "pkey", "-pubin", "-in", certificate, "-outform", "DER"]).stdout
        if sha256(der).hexdigest() != KEYS[key]["public_key_sha256"]:
            raise Refused("The public key differs from the one the device trusts.")
        public = run(["openssl", "pkey", "-pubin", "-in", certificate]).stdout
    own = run(["openssl", "pkey", "-pubout"], data=private_key)
    if own.returncode or own.stdout != public:
        raise Refused("The key in the vault does not match the pinned public key.")
    return der


def sign_digest(key, digest_path, certificate, private_key):
    """RSA PKCS#1 v1.5 over DigestInfo(SHA-256, digest); checked against the pinned certificate."""
    check_key(key, certificate, private_key)
    signed = run(["openssl", "pkeyutl", "-sign", "-inkey", "/dev/stdin", "-pkeyopt", "digest:sha256",
                  "-pkeyopt", "rsa_padding_mode:pkcs1", "-in", digest_path], data=private_key)
    if signed.returncode or len(signed.stdout) != KEYS[key]["signature_bytes"]:
        raise Refused("Signing failed.")
    return signed.stdout


def sign_apk(key, apk, certificate, private_key, out):
    """apksigner with the key passed through a pipe: the private key never reaches disk."""
    cert_der = check_key(key, certificate, private_key)
    pk8 = run(["openssl", "pkcs8", "-topk8", "-nocrypt", "-outform", "DER"], data=private_key)
    if pk8.returncode or not pk8.stdout:
        raise Refused("The key could not be converted for apksigner.")
    read_end, write_end = os.pipe()
    try:
        os.write(write_end, pk8.stdout)
    finally:
        os.close(write_end)
    try:
        signed = run([APKSIGNER, "sign", "--key", f"/dev/fd/{read_end}", "--cert", str(certificate),
                      "--v4-signing-enabled", "false", "--out", str(out), str(apk)], pass_fds=(read_end,))
    finally:
        os.close(read_end)
    if signed.returncode or not Path(out).exists():
        raise Refused("apksigner failed.")
    verified = run([APKSIGNER, "verify", "--print-certs", str(out)])
    if verified.returncode or f"certificate SHA-256 digest: {sha256(cert_der).hexdigest()}".encode() not in verified.stdout:
        Path(out).unlink(missing_ok=True)
        raise Refused("The signed APK does not verify with the pinned certificate.")


# --- commands ---------------------------------------------------------------------------------

def sign(args, now=None, key_loader=load_private_key):
    state = Path(args.state)
    state.mkdir(parents=True, exist_ok=True)
    with ledger_lock(state):
        return sign_locked(args, state, now, key_loader)


def sign_locked(args, state, now, key_loader):
    out = Path(args.out)
    if out.exists():
        raise Refused("The output path already exists.")
    artifact_sha256 = None
    if args.kind == "apk":
        if not args.artifact or args.digest:
            raise Refused("An APK signature takes --artifact (the unsigned APK).")
        return sign_apk_command(args, state, out, now, key_loader)
    if args.kind == "vbmeta-image":
        return sign_vbmeta_image(args, state, out, now, key_loader)
    if getattr(args, "stream", "production") != "production":
        raise Refused("Only a vbmeta image is signed in the rehearsal stream.")
    if args.kind == "ota-whole-file":
        if not args.artifact or args.digest:
            raise Refused("A whole-file signature takes --artifact: the digest is computed here, not supplied.")
        digest, artifact_sha256 = whole_file_digest(Path(args.artifact))
    else:
        if not args.digest or args.artifact:
            raise Refused("A payload or vbmeta signature takes --digest.")
        digest = Path(args.digest).read_bytes()
    if len(digest) != 32:
        raise Refused("Expected a 32-byte SHA-256 digest.")
    now = now or datetime.now(timezone.utc)
    entries = read_ledger(state)
    request = {"key": args.key, "kind": args.kind, "build": args.build, "issue": args.issue, "digest": digest.hex()}
    decide(request, entries, now, (state / "STOP").exists(), effective_limit(state, now))
    digest_path = state / "pending.digest"
    digest_path.write_bytes(digest)
    try:
        private_key = key_loader(args.key)
        signature = sign_digest(args.key, digest_path, args.cert, private_key)
        del private_key
    finally:
        digest_path.unlink()
    # The ledger line is written first: a signature never exists without its record.
    entry = append_ledger(state, entries, {
        **request, "time": now.isoformat(timespec="seconds"), "session": args.session or "unknown",
        "artifact_sha256": artifact_sha256, "signature_sha256": sha256(signature).hexdigest()})
    out.write_bytes(signature)
    print(f"signed #{entry['n']} {args.key} {args.kind} build {args.build} {args.issue} digest {digest.hex()[:16]}")


def sign_vbmeta_image(args, state, out, now, key_loader):
    """Rehearsal stream: the signer reads the whole vbmeta image, so it sees the rollback index and the public key,
    computes the digest itself, signs it, and writes the image with the hash and signature in place."""
    if getattr(args, "stream", "production") != "rehearsal":
        raise Refused("A whole vbmeta image is signed only in the rehearsal stream.")
    if not args.artifact or args.digest or not getattr(args, "reference", None):
        raise Refused("A rehearsal vbmeta takes --artifact (the vbmeta image) and --reference (a production vbmeta).")
    image = bytearray(Path(args.artifact).read_bytes())
    found, reference = parse_vbmeta(bytes(image)), parse_vbmeta(Path(args.reference).read_bytes())
    now = now or datetime.now(timezone.utc)
    entries = read_ledger(state)
    request = {"key": args.key, "kind": args.kind, "build": args.build, "issue": args.issue,
               "digest": found["digest"].hex(), "stream": "rehearsal"}
    facts = {"rollback_index": found["rollback_index"], "rollback_location": found["rollback_location"],
             "reference_digest": reference["digest"].hex(), "reference_rollback_index": reference["rollback_index"],
             "reference_rollback_location": reference["rollback_location"],
             "public_key_matches": found["public_key"] == reference["public_key"]}
    decide({**request, **facts}, entries, now, (state / "STOP").exists(), effective_limit(state, now))
    digest_path = state / "pending.digest"
    digest_path.write_bytes(found["digest"])
    try:
        private_key = key_loader(args.key)
        signature = sign_digest(args.key, digest_path, args.cert, private_key)
        del private_key
    finally:
        digest_path.unlink()
    image[found["hash_at"]:found["hash_at"] + 32] = found["digest"]
    image[found["signature_at"]:found["signature_at"] + 512] = signature
    signed = bytes(image)
    if parse_vbmeta(signed)["digest"] != found["digest"]:
        raise Refused("The signed image no longer has the digest that was signed.")
    # The ledger line is written first: a signed image never exists without its record.
    entry = append_ledger(state, entries, {
        **request, "time": now.isoformat(timespec="seconds"), "session": args.session or "unknown",
        "artifact_sha256": sha256(Path(args.artifact).read_bytes()).hexdigest(),
        "rollback_index": found["rollback_index"], "reference_digest": facts["reference_digest"],
        "signature_sha256": sha256(signature).hexdigest(), "output_sha256": sha256(signed).hexdigest()})
    out.write_bytes(signed)
    print(f"signed #{entry['n']} rehearsal {args.key} vbmeta-image build {args.build} {args.issue} "
          f"rollback {found['rollback_index']} digest {found['digest'].hex()[:16]}")


def sign_apk_command(args, state, out, now, key_loader):
    if getattr(args, "stream", "production") != "production":
        raise Refused("Only a vbmeta image is signed in the rehearsal stream.")
    apk = Path(args.artifact)
    apk_sha256 = sha256(apk.read_bytes()).hexdigest()
    now = now or datetime.now(timezone.utc)
    entries = read_ledger(state)
    request = {"key": args.key, "kind": args.kind, "build": args.build, "issue": args.issue, "digest": apk_sha256}
    if args.key in KEYS and "packages" in KEYS[args.key]:
        package, version_code = apk_identity(apk)
        if version_code != args.build:
            raise Refused(f"--build {args.build} differs from the APK versionCode {version_code}.")
        request["package"] = package
    decide(request, entries, now, (state / "STOP").exists(), effective_limit(state, now))
    pending = state / "pending.apk"
    staged = out.parent / f".{out.name}.pending.{os.getpid()}"
    pending.unlink(missing_ok=True)
    staged.unlink(missing_ok=True)
    try:
        private_key = key_loader(args.key)
        sign_apk(args.key, apk, args.cert, private_key, pending)
        del private_key
        signed_bytes = pending.read_bytes()
        signed_sha256 = sha256(signed_bytes).hexdigest()
        # Stage in out.parent before appending to the ledger so EXDEV/ENOSPC/permission errors
        # cannot burn a ledger entry and discard the signed APK.
        staged.write_bytes(signed_bytes)
        entry = append_ledger(state, entries, {
            **request, "time": now.isoformat(timespec="seconds"), "session": args.session or "unknown",
            "artifact_sha256": apk_sha256, "signature_sha256": signed_sha256})
        staged.replace(out)
    finally:
        pending.unlink(missing_ok=True)
        staged.unlink(missing_ok=True)
    print(f"signed #{entry['n']} {args.key} apk versionCode {args.build} {args.issue} {signed_sha256[:16]}")


def apk_identity(apk):
    """Package name and versionCode from the unsigned APK, read with aapt2."""
    badging = run([AAPT2, "dump", "badging", str(apk)])
    found = re.search(rb"^package: name='([^']+)' versionCode='(\d+)'", badging.stdout, re.M)
    if badging.returncode or not found:
        raise Refused("aapt2 could not read the package name and versionCode of the APK.")
    return found.group(1).decode(), int(found.group(2))


def check(args):
    state = Path(args.state)
    entries = read_ledger(state) if state.exists() else []
    day_ago = datetime.now(timezone.utc) - timedelta(hours=24)
    recent = sum(datetime.fromisoformat(entry["time"]) > day_ago for entry in entries)
    print(json.dumps({
        "ledgerEntries": len(entries), "ledgerChain": "ok", "signedInLast24h": recent, "dailyLimit": DAILY_LIMIT,
        "effectiveLimit": effective_limit(state, datetime.now(timezone.utc)), "hardCeiling": HARD_CEILING,
        "stopped": (state / "STOP").exists(), "tokenInKeychain": token_present(),
        "delegatedKeys": {name: list(spec["kinds"]) for name, spec in KEYS.items()},
        "notDelegated": list(NOT_DELEGATED),
        "newestBuild": {name: max((e["build"] for e in entries if e["key"] == name and stream_of(e) == "production"),
                                  default=None) for name in KEYS},
        "rehearsal": {"builds": [REHEARSAL_BUILDS.start, REHEARSAL_BUILDS.stop - 1],
                      "uses": {name: list(kinds) for name, kinds in REHEARSAL.items()},
                      "newestBuild": {name: max((e["build"] for e in entries if e["key"] == name
                                                 and stream_of(e) == "rehearsal"), default=None) for name in REHEARSAL}},
    }, indent=2))


def main(argv):
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    parser = argparse.ArgumentParser(description="Delegated OTA signing with rules and a ledger.")
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("check", "sign"):
        command = commands.add_parser(name)
        command.add_argument("--state", required=True, help="directory holding ledger.jsonl and the STOP file")
    signer = commands.choices["sign"]
    signer.add_argument("--key", required=True)
    signer.add_argument("--kind", required=True)
    signer.add_argument("--build", required=True, type=int)
    signer.add_argument("--issue", required=True)
    signer.add_argument("--cert", required=True, help="pinned X.509 certificate, or the public key PEM for avb-release")
    signer.add_argument("--digest")
    signer.add_argument("--artifact")
    signer.add_argument("--out", required=True)
    signer.add_argument("--session")
    signer.add_argument("--stream", choices=STREAMS, default="production")
    signer.add_argument("--reference", help="rehearsal: a production vbmeta image whose digest is in the ledger")
    args = parser.parse_args(argv)
    try:
        (sign if args.command == "sign" else check)(args)
    except Refused as refusal:
        raise SystemExit(f"REFUSED: {refusal}")


if __name__ == "__main__":
    main(sys.argv[1:])
