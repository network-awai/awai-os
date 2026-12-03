#!/usr/bin/env python3
"""Stage verified APK bytes as non-privileged Mainline Generic product apps."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile


SCHEMA = "awai.desktop.standard-apps.v1"
STAGE = Path("device/mainline/generic/awai-standard-apps")
APPS = {
    "itonami-store": ("network.awai.store", "AwaiStandardItonamiStore"),
    "itonami": ("network.itonami.app", "AwaiStandardItonami"),
    "murakumo": ("network.awai.murakumo", "AwaiStandardMurakumo"),
    "gaka": ("network.awai.gaka", "AwaiStandardGaka"),
    "dougaka": ("network.itonami.dougaka", "AwaiStandardDougaka"),
    "drive": ("network.awai.drive", "AwaiStandardDrive"),
    "aozora": ("app.aozora", "AwaiStandardAozora"),
}
HEX256 = re.compile(r"[0-9a-f]{64}")
FIELDS = {"id", "package", "versionCode", "sha256", "signerSha256", "path"}
KNOWN_DEBUG_SIGNER = "2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29"


def checked_output(tool, *arguments):
    result = subprocess.run(
        [str(tool), *(str(arg) for arg in arguments)],
        capture_output=True,
        text=True,
    )
    if result.returncode:
        details = result.stderr.strip() or result.stdout.strip() or f"exit {result.returncode}"
        raise ValueError(f"{tool.name}: {details}")
    return result.stdout


def load_lock(lock):
    data = json.loads(lock.read_text(encoding="utf-8"))
    if (
        not isinstance(data, dict)
        or data.get("schema") != SCHEMA
        or not isinstance(data.get("apps"), list)
        or not data["apps"]
    ):
        raise ValueError("lock requires the standard-app schema and at least one app")
    ids = set()
    for pin in data["apps"]:
        if not isinstance(pin, dict) or pin.keys() != FIELDS:
            raise ValueError(f"each app requires exactly {', '.join(sorted(FIELDS))}")
        app_id = pin["id"]
        if not isinstance(app_id, str) or app_id not in APPS or app_id in ids:
            raise ValueError(f"unknown or duplicate app: {app_id}")
        if pin["package"] != APPS[app_id][0]:
            raise ValueError(f"{app_id}: unexpected package")
        if type(pin["versionCode"]) is not int or pin["versionCode"] < 1:
            raise ValueError(f"{app_id}: invalid versionCode")
        for key in ("sha256", "signerSha256"):
            if not isinstance(pin[key], str) or not HEX256.fullmatch(pin[key]):
                raise ValueError(f"{app_id}: invalid {key}")
        if not isinstance(pin["path"], str) or Path(pin["path"]).is_absolute():
            raise ValueError(f"{app_id}: APK path must be relative to the lock file")
        ids.add(app_id)
    return data["apps"]


def verify_apk(apk, pin, tools):
    with apk.open("rb") as source:
        sha256 = hashlib.file_digest(source, "sha256").hexdigest()
    if sha256 != pin["sha256"]:
        raise ValueError(f"{apk.name}: SHA-256 differs from lock")

    badging = checked_output(tools / "aapt2", "dump", "badging", apk)
    package = re.search(r"^package: name='([^']+)' versionCode='([0-9]+)'", badging, re.M)
    if not package or package.groups() != (pin["package"], str(pin["versionCode"])):
        raise ValueError(f"{apk.name}: package or versionCode differs from lock")
    if re.search(r"^package: .*\bsplit='", badging, re.M):
        raise ValueError(f"{apk.name}: expected a standalone APK, got a split")
    if not re.search(r"^launchable-activity:", badging, re.M):
        raise ValueError(f"{apk.name}: no MAIN/LAUNCHER activity")
    with zipfile.ZipFile(apk) as package_zip:
        native = [
            entry for entry in package_zip.infolist()
            if re.fullmatch(r"lib/[^/]+/[^/]+\.so", entry.filename)
        ]
    if native and not any(entry.filename.startswith("lib/x86_64/") for entry in native):
        raise ValueError(f"{apk.name}: native libraries do not support x86_64")
    if "application-debuggable" in badging or pin["signerSha256"] == KNOWN_DEBUG_SIGNER:
        raise ValueError(f"{apk.name}: debug build or known debug signer")
    if any(entry.compress_type != zipfile.ZIP_STORED for entry in native):
        raise ValueError(f"{apk.name}: compressed JNI must be rebuilt and signed for Soong")
    checked_output(tools / "zipalign", "-c", "-P", 16, 4, apk)
    certs = checked_output(tools / "apksigner", "verify", "--print-certs", apk)
    signers = re.findall(r"^Signer #\d+ certificate SHA-256 digest: ([0-9a-fA-F]+)$", certs, re.M)
    if signers != [pin["signerSha256"]]:
        raise ValueError(f"{apk.name}: expected exactly the pinned signing certificate")


def stage_apps(source_root, tools, lock):
    pins = load_lock(lock)
    destination = source_root / STAGE
    if not (destination.parent / "Generic_x86_64/lineage_Generic_x86_64.mk").is_file():
        raise ValueError("source root does not contain the Mainline Generic x86_64 product")
    if destination.exists():
        raise ValueError(f"stage already exists: {destination}; use a fresh source worktree")

    modules = []
    checksums = []
    receipt = []
    with tempfile.TemporaryDirectory(prefix=".awai-standard-apps-", dir=destination.parent) as temporary:
        staged = Path(temporary) / "stage"
        staged.mkdir()
        for pin in pins:
            _, module = APPS[pin["id"]]
            apk = staged / f"{module}.apk"
            shutil.copyfile(lock.parent / pin["path"], apk)
            verify_apk(apk, pin, tools)
            modules.append(module)
            checksums.append(f"{pin['sha256']}  {apk.name}\n")
            receipt.append(dict(pin, path=str(STAGE / apk.name)))

        (staged / "Android.bp").write_text(
            "".join(
                f'android_app_import {{\n    name: "{module}",\n'
                f'    apk: "{module}.apk",\n'
                '    preprocessed: true,\n    product_specific: true,\n'
                '    dex_preopt: { enabled: false },\n}\n\n'
                for module in modules
            ),
            encoding="utf-8",
        )
        (staged / "SHA256SUMS").write_text("".join(checksums), encoding="utf-8")
        (staged / "product.mk").write_text(
            f"awai_standard_apps_verified := $(shell cd {STAGE} "
            "&& sha256sum -c --status SHA256SUMS && echo verified)\n"
            "ifneq ($(awai_standard_apps_verified),verified)\n"
            "  $(error AWAI-4094: staged standard apps failed the APK digest check)\n"
            "endif\n"
            f"PRODUCT_PACKAGES += {' '.join(modules)}\n",
            encoding="utf-8",
        )
        (staged / "receipt.json").write_text(
            json.dumps({"schema": SCHEMA, "apps": receipt}, indent=2) + "\n",
            encoding="utf-8",
        )
        staged.rename(destination)
    return destination / "receipt.json"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-root", type=Path, required=True)
    parser.add_argument("--build-tools", type=Path, required=True)
    parser.add_argument("--lock", type=Path, required=True)
    args = parser.parse_args()
    try:
        print(stage_apps(args.source_root.resolve(), args.build_tools.resolve(), args.lock.resolve()))
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
