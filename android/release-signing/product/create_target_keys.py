#!/usr/bin/env python3
"""Create the product keys of one target in 1Password (AWAI-4885): OTA, AVB, and UEFI PK, KEK and db.

  create_target_keys.py --target vm-arm64 --out DIR [--version v1] [--only ota,avb,uefi] [--delegated-copy] [--rehearsal DIR] [--roles FILE]

All keys are made by openssl in this process first, with their certificates. Then each is stored as one document (key and
certificate) through `op document create -`, read back once and compared. Only public files are written to DIR: a certificate
per key, and for AVB the public key as PEM and in the AVB format. The run refuses, before it makes a key, if a public file or a
1Password item of one of the names exists. The public keys
of OTA, AVB and db are pinned in the role table (roles.json, or the one of the rehearsal). 1Password can make RSA keys itself, but not their certificates; the key would have
to be read back for that, so it would not be better protected.

--delegated-copy also stores OTA and AVB in the vault of the delegated signer, as for the PC. That is the owner's decision; PK,
KEK and db are never copied. --only is for a new run after a failure: the UEFI keys are one set.
--rehearsal DIR uses DIR/op instead of 1Password and marks every name and subject with REHEARSAL.
"""
import argparse
import base64
import json
import os
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from signer_check import avb_public_key  # noqa: E402
from vault import MARK, PRIVATE_BLOCK, Refused, Vault, openssl, public_of, public_of_certificate, quiet_errors, sha  # noqa: E402

TARGETS = {"vm-arm64": "Awai OS VM arm64"}
VAULT, DELEGATED = "Private", "Awai Release Signing (delegated)"
CODE_SIGNING = ("basicConstraints=critical,CA:FALSE", "keyUsage=critical,digitalSignature", "extendedKeyUsage=codeSigning", "subjectKeyIdentifier=hash")
AUTHORITY = ("basicConstraints=critical,CA:TRUE", "keyUsage=critical,digitalSignature,keyCertSign", "subjectKeyIdentifier=hash")
# name: (set, title part, bits, days, extensions). An OTA certificate is built into every image and cannot expire in use.
KEYS = {
    "ota": ("ota", "OTA", 4096, 10950, ()),
    "avb": ("avb", "Production AVB", 4096, 10950, ()),
    "uefi-PK": ("uefi", "UEFI Secure Boot PK", 2048, 5475, AUTHORITY),
    "uefi-KEK": ("uefi", "UEFI Secure Boot KEK", 2048, 5475, AUTHORITY),
    "uefi-db": ("uefi", "UEFI Secure Boot db", 2048, 1825, CODE_SIGNING),
}


def title(target, name, version, rehearsal):
    return f"{TARGETS[target]} {KEYS[name][1]} {version}" + (f" {MARK}" if rehearsal else "")


def public_files(target, name, version, rehearsal):
    base = f"{target}-{name}-{version}" + (f"-{MARK}" if rehearsal else "")
    return {"certificate": f"{base}.x509.pem", **({"public": f"{base}-public.pem", "avb": f"{base}.avbpubkey"} if name == "avb" else {})}


def make(name, subject):
    _, _, bits, days, extensions = KEYS[name]
    made = openssl("genpkey", "-algorithm", "RSA", "-pkeyopt", f"rsa_keygen_bits:{bits}", what="Key generation failed.")
    if len(PRIVATE_BLOCK.findall(made)) != 1:
        raise Refused("openssl did not make one private key.")
    certificate = openssl("req", "-new", "-x509", "-sha256", "-key", "KEY", "-days", str(days), "-subj", f"/CN={subject}/O=Awai OS",
                          *[x for e in extensions for x in ("-addext", e)], key=made, what="Making the certificate failed.")
    der = openssl("x509", "-outform", "DER", data=certificate)
    if public_of(made, name) != public_of_certificate(der):
        raise Refused("The certificate does not belong to its key.")
    return made, certificate, der


def pin(path, target, name, title, der, public):
    """Put a new public key into the role table, which names what the signing agent may use."""
    table = json.loads(path.read_text())
    role = table["targets"][target]["roles"][name]
    pinned = public if role["kind"] == "public-key" else der
    role.update(title=title, sha256=sha(pinned), public=base64.b64encode(pinned).decode(), **({"avbKey": avb_public_key(public).hex()} if "avbKey" in role else {}))
    part = path.with_name(path.name + ".part")
    part.write_text(json.dumps(table, indent=1, ensure_ascii=False) + "\n")
    os.replace(part, path)


def store(vault, where, name, file_name, document, tries=3):
    for attempt in range(1, tries + 1):
        if vault.store(where, name, file_name, document):
            if vault.document(where, name) != document:
                raise Refused(f"'{name}' in '{where}' does not read back as it was stored. Do not use it.")
            return
        print(f"1Password did not store '{name}' in '{where}' (try {attempt} of {tries}). The key is still in memory.", flush=True)
        time.sleep(0 if vault.rehearsal else 5)
    raise Refused(f"'{name}' is not stored in '{where}'.")


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--target", required=True, choices=sorted(TARGETS))
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--version", default="v1")
    parser.add_argument("--only", default="ota,avb,uefi")
    parser.add_argument("--delegated-copy", action="store_true")
    parser.add_argument("--rehearsal", type=Path)
    parser.add_argument("--roles", type=Path)
    args = parser.parse_args(argv)
    if not (args.version[:1] == "v" and args.version[1:].isdigit()):
        raise Refused("--version is v and a number.")
    sets = set(args.only.split(","))
    if not sets <= {"ota", "avb", "uefi"}:
        raise Refused("--only takes ota, avb and uefi.")
    names = [n for n in KEYS if KEYS[n][0] in sets]
    if not args.out.is_dir():
        raise Refused(f"{args.out} is not a directory.")
    titles = {n: title(args.target, n, args.version, args.rehearsal) for n in names}
    files = {n: {k: args.out / f for k, f in public_files(args.target, n, args.version, args.rehearsal).items()} for n in names}
    for path in (p for group in files.values() for p in group.values()):
        if path.exists():
            raise Refused(f"{path.name} exists: that key is already in use.")

    roles = args.roles or (args.rehearsal or Path(__file__).resolve().parent) / "roles.json"
    pinned = json.loads(roles.read_text())["targets"][args.target]["roles"]
    if known := [n for n in names if pinned.get(n, {}).get("public")]:
        raise Refused(f"{roles.name} already has a public key for: {', '.join(known)}.")
    vault = Vault(args.rehearsal)
    copies = {n: [VAULT, *([DELEGATED] if args.delegated_copy and KEYS[n][0] != "uefi" else [])] for n in names}
    for where in sorted({v for group in copies.values() for v in group}):
        present = vault.titles(where)
        for name in names:
            if where in copies[name] and titles[name] in present:
                raise Refused(f"'{titles[name]}' already exists in '{where}'.")

    keys = {n: make(n, titles[n]) for n in names}
    stored = []
    try:
        for name in names:
            key, certificate, der = keys[name]
            for where in copies[name]:
                store(vault, where, titles[name], files[name]["certificate"].name.replace(".x509", ""), key + certificate)
                stored.append(f"{titles[name]} ({where})")
            files[name]["certificate"].write_bytes(certificate)
            line = f"{titles[name]}: certificate SHA-256 {sha(der)}"
            public = public_of(key, name)
            if name in pinned:
                pin(roles, args.target, name, titles[name], der, public)
            if name == "avb":
                files[name]["public"].write_bytes(openssl("pkey", "-pubin", "-inform", "DER", data=public))
                files[name]["avb"].write_bytes(avb_public_key(public))
                line += f", public key SHA-256 {sha(public)}, AVB key SHA-256 {sha(avb_public_key(public))}"
            print(line, flush=True)
            del key
    except Refused as error:
        raise Refused(f"{error} Stored so far: {', '.join(stored) or 'nothing'}. Keys that were not stored are gone; "
                      "the runbook says how to go on.") from None
    finally:
        keys.clear()


if __name__ == "__main__":
    quiet_errors()
    main(sys.argv[1:])
