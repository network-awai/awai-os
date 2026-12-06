#!/usr/bin/env python3
"""Check that the SELinux app policies of an extracted target-files tree name the certificates that sign its APKs.

A system app whose signing certificate is absent from *_mac_permissions.xml gets seinfo "default". Apps that need
"platform" or "network_stack" then find no seapp_contexts entry, the zygote child aborts and the device never
finishes booting. This check reads only public certificates. It needs openssl on PATH.
"""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import xml.etree.ElementTree as ET
from zipfile import BadZipFile, ZipFile

DEFAULT_APKS = {
    "platform": "SYSTEM/framework/framework-res.apk",
    "network_stack": "SYSTEM/priv-app/NetworkStack/NetworkStack.apk",
    "media": "SYSTEM/priv-app/DownloadProvider/DownloadProvider.apk",
}
APEX_ROLES = {"bluetooth", "nfc", "sdk_sandbox"}  # their APKs live inside APEX payloads; pass them with --apk


def apk_certificate(path):
    with ZipFile(path) as apk:
        blocks = [name for name in apk.namelist() if name.startswith("META-INF/") and name.endswith((".RSA", ".EC"))]
        if len(blocks) != 1:
            raise ValueError(f"expected one v1 signature block in {path}")
        block = apk.read(blocks[0])
    pem = subprocess.run(["openssl", "pkcs7", "-inform", "DER", "-print_certs"], input=block, capture_output=True, check=True)
    der = subprocess.run(["openssl", "x509", "-outform", "DER"], input=pem.stdout, capture_output=True, check=True)
    return der.stdout.hex()


def policy_signers(root):
    signers = {}
    for path in sorted(root.rglob("*_mac_permissions.xml")):
        if "IMAGES" in path.relative_to(root).parts:
            continue
        for signer in ET.parse(path).getroot().findall("signer"):
            for seinfo in signer.findall("seinfo"):
                signers.setdefault(seinfo.attrib["value"], {})[str(path.relative_to(root))] = signer.attrib["signature"].lower()
    return signers


def check(root, apks):
    signers = policy_signers(root)
    sha = lambda value: hashlib.sha256(bytes.fromhex(value)).hexdigest()
    roles, mismatches = {}, []
    for role, apk in sorted(apks.items()):
        if role not in signers:
            raise ValueError(f"no policy names seinfo {role}")
        actual = apk_certificate(root / apk if not Path(apk).is_absolute() else Path(apk))
        roles[role] = {"apk": str(apk), "apkCertSha256": sha(actual)}
        for policy, expected in sorted(signers[role].items()):
            if expected != actual:
                mismatches.append({"role": role, "policy": policy, "policyCertSha256": sha(expected), "apkCertSha256": sha(actual)})
    unchecked = sorted(set(signers) - set(apks))
    return {"roles": roles, "mismatches": mismatches, "unchecked": unchecked}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target_files", type=Path, help="extracted target-files directory")
    parser.add_argument("--apk", action="append", default=[], metavar="SEINFO=PATH",
                        help="an APK signed for that seinfo; relative to the tree, or absolute (APEX contents)")
    parser.add_argument("--require", action="append", default=[], metavar="SEINFO",
                        help="fail when this seinfo was not checked; repeatable")
    args = parser.parse_args()
    apks = dict(DEFAULT_APKS)
    try:
        for item in args.apk:
            role, _, path = item.partition("=")
            if not role or not path:
                raise ValueError(f"expected SEINFO=PATH: {item}")
            apks[role] = path
        receipt = check(args.target_files, apks)
        missing = sorted(set(args.require) - set(receipt["roles"]))
        if missing:
            raise ValueError(f"not checked: {', '.join(missing)}")
    except (BadZipFile, ET.ParseError, KeyError, OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(receipt, indent=2))
    if receipt["mismatches"]:
        parser.exit(1, "SELinux app policy certificates differ from the APK signing certificates\n")


if __name__ == "__main__":
    main()
