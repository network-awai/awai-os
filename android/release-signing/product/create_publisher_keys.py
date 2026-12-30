#!/usr/bin/env python3
"""Create the publisher keys of apps that have none in 1Password (AWAI-4885, AWAI-168): one key per app.

  create_publisher_keys.py --apps nyuryoku,yomiage,talkback --out DIR [--rehearsal DIR] [--roles FILE]

Only for the apps in APPS, and only with the owner's decision on these keys. It works as create_target_keys.py does: every key is
made in this process first, stored as one document (key and certificate), read back once and compared. It refuses, before it
makes a key, if a public file, a 1Password item or a role of one of the names exists. DIR gets the certificates. The role
table gets a publisher role per app, and the app with this signer in the lists of both products, which use the same APK.
"""
import argparse
import base64
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from create_target_keys import VAULT, make, store  # noqa: E402
from vault import MARK, Refused, Vault, quiet_errors, sha  # noqa: E402

APPS = {"nyuryoku": ("network.awai.nyuryoku", "Nyuryoku"), "yomiage": ("network.awai.yomiage", "Yomiage"), "talkback": ("com.android.talkback", "Talkback")}
BITS, DAYS = 4096, 10000  # as the publisher keys of 3 December 2026


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--apps", required=True, type=lambda v: v.split(","))
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--rehearsal", type=Path)
    parser.add_argument("--roles", type=Path)
    args = parser.parse_args(argv)
    if not set(args.apps) <= set(APPS) or len(set(args.apps)) != len(args.apps):
        raise Refused(f"--apps takes {', '.join(APPS)}, each once.")
    if not args.out.is_dir():
        raise Refused(f"{args.out} is not a directory.")
    mark = f" {MARK}" if args.rehearsal else ""
    titles = {a: f"Awai Android Publisher — {APPS[a][0]}{mark}" for a in args.apps}
    files = {a: args.out / f"publisher-{a}{mark.replace(' ', '-')}.x509.pem" for a in args.apps}
    roles = args.roles or (args.rehearsal or Path(__file__).resolve().parent) / "roles.json"
    table = json.loads(roles.read_text())
    for app in args.apps:
        if files[app].exists() or f"publisher-{app}" in table["publishers"]:
            raise Refused(f"{app} already has a publisher key.")
    vault = Vault(args.rehearsal)
    present = vault.titles(VAULT)
    if known := [t for t in present if t and any(APPS[a][0] in t for a in args.apps)]:
        raise Refused(f"1Password already has: {', '.join(sorted(known))}.")

    keys, stored = {a: make(a, f"/O=Awai Network/CN=Awai Android {APPS[a][1]}{mark}", BITS, DAYS, ()) for a in args.apps}, []
    try:
        for app in args.apps:
            key, certificate, der = keys.pop(app)
            store(vault, VAULT, titles[app], files[app].name.replace(".x509", ""), key + certificate)
            del key
            stored.append(titles[app])
            files[app].write_bytes(certificate)
            package, name = APPS[app]
            table["publishers"][f"publisher-{app}"] = {"scope": "apps", "kind": "certificate", "title": titles[app], "passwordTitle": None, "publisher": package,
                                                       "packages": [package], "sha256": sha(der), "public": base64.b64encode(der).decode()}
            for target in table["targets"].values():
                target["presigned"][f"AwaiStandard{name}.apk"] = sha(der)
            part = roles.with_name(roles.name + ".part")
            part.write_text(json.dumps(table, indent=1, ensure_ascii=False) + "\n")
            os.replace(part, roles)
            print(f"{titles[app]}: certificate SHA-256 {sha(der)}", flush=True)
    except Refused as error:
        raise Refused(f"{error} Stored so far: {', '.join(stored) or 'nothing'}. Keys that were not stored are gone; run again with the other apps.") from None
    finally:
        keys.clear()


if __name__ == "__main__":
    quiet_errors()
    main(sys.argv[1:])
