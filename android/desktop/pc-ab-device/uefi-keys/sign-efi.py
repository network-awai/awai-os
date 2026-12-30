#!/usr/bin/env python3
"""Sign one EFI image with the 7735HS product db key held in 1Password (AWAI-4316).

  sign-efi.py [--key v1|v2] OSSLSIGNCODE IN.efi SHA256 OUT.efi      (default key: v2)

The input must match its stated SHA-256 and carry no signature. An Awai loader must hold the release AVB key: one with a
test key starts evaluation images and is for a VM only (AWAI-4866). The key is read once with `op document get`,
which asks the owner to approve in 1Password, kept in this process, passed to osslsigncode on stdin, and never
written to disk or printed. The result is verified against the pinned db certificate before it is kept.
Record every signing (subject, SHA-256 before and after, approval) in the issue and the OSDK signing ledger.
"""
from hashlib import sha256
from pathlib import Path
import re
import resource
import subprocess
import sys

resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
HERE = Path(__file__).resolve().parent
KEYS = {  # db v1 was exposed in an agent session log on 2026-12-07 and is being replaced by v2 (AWAI-4316).
    "v1": "f3cf86caba4898bd24346ab02a3646872da53b0c21f8d969b72214dc752284ab",
    "v2": "ab8a664b3c8a08b6c4455036a25b968c6553b2c050fa7b6dde4ff659a538fc8a",
}
SECRET_BLOCK = re.compile(rb"-----BEGIN (?:RSA |EC )?PRIVATE KEY-----.+?-----END (?:RSA |EC )?PRIVATE KEY-----\n?", re.S)

LOADER_MARK = b"AWAI_EFI_REFUSED"  # every Awai loader prints it, no other EFI program that is signed here
AVB_KEY_HEADER = HERE.parents[1] / "mainline-generic/efi/release-avb-key.h"


def loader_problem(data, header=AVB_KEY_HEADER):
    """Why this EFI must not get the product signature, or None."""
    key = bytes(int(value, 16) for value in re.findall(r"0x([0-9a-f]{2})\b", header.read_text()))
    if len(key) != 1032:
        return f"{header.name} does not hold the release AVB key."
    if LOADER_MARK in data and key not in data:
        return "This loader does not hold the release AVB key: it is a test loader for a VM."
    return None


def main(argv):
    version = "v2"
    if len(argv) > 2 and argv[1] == "--key":
        version, argv = argv[2], argv[:1] + argv[3:]
    if len(argv) != 5 or version not in KEYS:
        raise SystemExit(__doc__)
    TITLE, CERT, LEAF = f"Awai OS 7735HS UEFI Secure Boot db {version}", HERE / f"certs/7735hs-db-{version}.pem", KEYS[version]
    signer, source, expected, output = argv[1], Path(argv[2]), argv[3], Path(argv[4])
    part = output.with_suffix(".part")
    if output.exists() or part.exists():
        raise SystemExit(f"{output} exists.")
    if sha256(source.read_bytes()).hexdigest() != expected:
        raise SystemExit(f"{source} does not match the stated SHA-256.")
    if problem := loader_problem(source.read_bytes()):
        raise SystemExit(problem)
    listed = subprocess.run([signer, "verify", "-in", source], capture_output=True, text=True)
    if "No signature found" not in listed.stdout + listed.stderr:
        raise SystemExit(f"{source} already carries a signature.")
    der = subprocess.run(["openssl", "x509", "-in", CERT, "-outform", "DER"], capture_output=True, check=True).stdout
    if sha256(der).hexdigest() != LEAF:
        raise SystemExit("The pinned certificate file differs from the enrolled db.")
    cert_public = subprocess.run(["openssl", "x509", "-in", CERT, "-noout", "-pubkey"], capture_output=True, check=True).stdout
    document = subprocess.run(["op", "document", "get", TITLE, "--vault", "Private", "--force"], capture_output=True, timeout=1800)
    if document.returncode:
        # Never debug this by running `op document get` by hand: its output is the private key.
        raise SystemExit("1Password did not return the db document (approval declined, timed out, or the app is locked).")
    blocks = SECRET_BLOCK.findall(document.stdout)
    del document
    if len(blocks) != 1:
        raise SystemExit(f"Expected one private key block in the document, found {len(blocks)}.")
    key = blocks.pop()
    try:
        key_public = subprocess.run(["openssl", "pkey", "-pubout"], input=key, capture_output=True)
        if key_public.returncode or key_public.stdout != cert_public:
            raise SystemExit("The key in 1Password does not match the db certificate.")
        signed = subprocess.run([signer, "sign", "-certs", CERT, "-key", "/dev/stdin", "-h", "sha256",
                                 "-in", source, "-out", part], input=key, capture_output=True)
    finally:
        del key
    if signed.returncode:
        part.unlink(missing_ok=True)
        raise SystemExit("osslsigncode failed to sign.")
    checked = subprocess.run([signer, "verify", "-CAfile", CERT, "-in", part], capture_output=True)
    if checked.returncode:
        part.unlink(missing_ok=True)
        raise SystemExit("The signed image does not verify against the db certificate.")
    part.rename(output)
    print(f"{output.name} {sha256(output.read_bytes()).hexdigest()}", flush=True)


if __name__ == "__main__":
    main(sys.argv)
