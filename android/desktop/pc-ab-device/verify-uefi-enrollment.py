#!/usr/bin/env python3
"""Read Linux efivarfs and match the enrolled Awai Secure Boot certificate pins."""
import argparse
import hashlib
import json
import re
import struct
from pathlib import Path
from uuid import UUID


GLOBAL_VARIABLES = "8be4df61-93ca-11d2-aa0d-00e098032b8c"
IMAGE_SECURITY_DATABASE = "d719b2cb-3d3a-4596-a3bc-dad00e67656f"
CERT_X509 = UUID("a5c059a1-94e4-4aa7-87b5-ab155c2bf072").bytes_le
SIGNATURE_LIST = struct.Struct("<16sIII")
MAX_VARIABLE_BYTES = 4 * 1024 * 1024


def read_variable(variables, name, namespace):
    with (variables / f"{name}-{namespace}").open("rb") as file:
        raw = file.read(MAX_VARIABLE_BYTES + 1)
    if not 4 < len(raw) <= MAX_VARIABLE_BYTES:
        raise ValueError(f"invalid efivarfs variable size for {name}")
    return raw[4:]


def x509_fingerprints(database, name):
    offset = 0
    fingerprints = set()
    while offset < len(database):
        if len(database) - offset < SIGNATURE_LIST.size:
            raise ValueError(f"truncated EFI signature list in {name}")
        kind, size, header_size, entry_size = SIGNATURE_LIST.unpack_from(database, offset)
        start = SIGNATURE_LIST.size + header_size
        if not start <= size <= len(database) - offset or entry_size <= 16 or (size - start) % entry_size:
            raise ValueError(f"invalid EFI signature list bounds in {name}")
        if kind == CERT_X509:
            if header_size:
                raise ValueError(f"unexpected X.509 signature header in {name}")
            for entry in range(offset + start, offset + size, entry_size):
                fingerprints.add(hashlib.sha256(database[entry + 16:entry + entry_size]).hexdigest())
        offset += size
    return fingerprints


def verify(variables, pk, kek, db):
    setup_mode = read_variable(variables, "SetupMode", GLOBAL_VARIABLES)
    secure_boot = read_variable(variables, "SecureBoot", GLOBAL_VARIABLES)
    if setup_mode == b"\x01":
        raise ValueError("firmware is in Setup Mode")
    if setup_mode != b"\x00" or secure_boot != b"\x01":
        raise ValueError("firmware does not report Secure Boot enforcement")
    pins = {}
    for name, namespace, expected in (
            ("PK", GLOBAL_VARIABLES, pk), ("KEK", GLOBAL_VARIABLES, kek),
            ("db", IMAGE_SECURITY_DATABASE, db)):
        enrolled = x509_fingerprints(read_variable(variables, name, namespace), name)
        if expected not in enrolled:
            raise ValueError(f"approved X.509 certificate is absent from {name}")
        pins[name] = expected
    try:
        dbx = read_variable(variables, "dbx", IMAGE_SECURITY_DATABASE)
    except FileNotFoundError:
        dbx = None
    return {"secureBootEnforcing": True, "enrolledCertificateSha256": pins,
            "dbxSha256": hashlib.sha256(dbx).hexdigest() if dbx else None}


def sha256_pin(value):
    if not re.fullmatch(r"[0-9a-fA-F]{64}", value):
        raise argparse.ArgumentTypeError("expected a SHA-256 certificate fingerprint")
    return value.lower()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--efivars", type=Path, default=Path("/sys/firmware/efi/efivars"))
    parser.add_argument("--pk-sha256", required=True, type=sha256_pin)
    parser.add_argument("--kek-sha256", required=True, type=sha256_pin)
    parser.add_argument("--db-sha256", required=True, type=sha256_pin)
    args = parser.parse_args()
    try:
        receipt = verify(args.efivars, args.pk_sha256, args.kek_sha256, args.db_sha256)
    except (OSError, ValueError) as error:
        parser.exit(1, f"UEFI enrollment verification failed: {error}\n")
    print(json.dumps(receipt, sort_keys=True))


if __name__ == "__main__":
    main()
