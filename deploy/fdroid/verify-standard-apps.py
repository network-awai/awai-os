#!/usr/bin/env python3
"""Check the signed F-Droid v2 snapshot against the Mainline Generic APK lock."""

import argparse
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
import zipfile

from fdroidserver import common, index
from fdroidserver.exception import FDroidException


stager_path = (
    Path(__file__).resolve().parents[2]
    / "android/desktop/mainline-standard-apps/stage-standard-apps.py"
)
spec = spec_from_file_location("standard_app_stager", stager_path)
stager = module_from_spec(spec)
spec.loader.exec_module(stager)


def repo_file(repo, name):
    path = repo / name
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"{name}: expected a regular repository file")
    return path


def verify_entry(path, fingerprint):
    # fdroidserver verifies the JAR signature, then reopens it to read the JSON.
    with TemporaryDirectory(prefix=".awai-fdroid-entry-") as temporary:
        entry = Path(temporary) / path.name
        shutil.copyfile(path, entry)
        with zipfile.ZipFile(entry) as jar:
            if [name for name in jar.namelist() if not name.startswith("META-INF/")] != ["entry.json"]:
                raise ValueError("entry.jar must contain one entry.json payload")
        return index.get_index_from_jar(entry, fingerprint)


def verify_repo_apk(path, size, pin, build_tools):
    # The hash, package metadata and signing certificate must describe the same bytes.
    with TemporaryDirectory(prefix=".awai-fdroid-apk-") as temporary:
        apk = Path(temporary) / path.name
        shutil.copyfile(path, apk)
        if size != apk.stat().st_size:
            raise ValueError(f"{pin['package']}: indexed file length differs")
        stager.verify_apk(apk, pin, build_tools)


def verify_snapshot(repo, lock, build_tools, fingerprint, *, allow_subset=False):
    if not stager.HEX256.fullmatch(fingerprint):
        raise ValueError("repository fingerprint must be 64 lowercase hex digits")
    pins = stager.load_lock(lock)
    if not allow_subset and {pin["id"] for pin in pins} != stager.APPS.keys():
        raise ValueError("release lock must have all six standard apps")
    if any(pin["signerSha256"] == fingerprint for pin in pins):
        raise ValueError("repository and APKs must use separate signing certificates")

    common.config = {"apksigner": str(build_tools / "apksigner")}
    common.fill_config_defaults(common.config)
    entry, _, certificate = verify_entry(repo_file(repo, "entry.jar"), fingerprint)
    advertised = entry["index"]
    if advertised["name"] != "/index-v2.json":
        raise ValueError("signed entry must point to /index-v2.json")
    index_path = repo_file(repo, "index-v2.json")
    raw = index_path.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    if advertised["size"] != len(raw) or advertised["sha256"] != digest:
        raise ValueError("index-v2.json length or digest differs from the signed entry")

    snapshot = json.loads(raw)
    packages = snapshot["packages"]
    if (
        advertised["numPackages"] != len(packages)
        or entry["timestamp"] != snapshot["repo"]["timestamp"]
    ):
        raise ValueError("signed entry and v2 index metadata disagree")
    if set(packages) != {pin["package"] for pin in pins}:
        raise ValueError("packages in the v2 index differ from the APK lock")

    receipt = {}
    for pin in pins:
        package, version, sha256 = pin["package"], pin["versionCode"], pin["sha256"]
        versions = packages[package]["versions"]
        selected = versions.get(sha256)
        if selected is None:
            raise ValueError(f"{package}: no indexed APK with the locked digest")
        if any(
            other["manifest"]["versionCode"] >= version
            for digest_key, other in versions.items()
            if digest_key != sha256
        ):
            raise ValueError(f"{package}: the index offers another APK at or above the locked version")
        manifest = selected["manifest"]
        if (
            manifest["versionCode"] != version
            or manifest["signer"]["sha256"] != [pin["signerSha256"]]
        ):
            raise ValueError(f"{package}: indexed version or APK signer differs from the lock")

        name = f"{package}_{version}.apk"
        apk = repo_file(repo, name)
        metadata = selected["file"]
        if metadata["name"] != f"/{name}" or metadata["sha256"] != sha256:
            raise ValueError(f"{package}: indexed file name or digest differs")
        verify_repo_apk(apk, metadata["size"], pin, build_tools)
        receipt[package] = {
            "versionCode": version,
            "sha256": sha256,
            "signerSha256": pin["signerSha256"],
        }

    return {
        "repositoryFingerprint": certificate.lower(),
        "indexSha256": digest,
        "indexTimestamp": entry["timestamp"],
        "apps": receipt,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True, help="local readback of the repo directory")
    parser.add_argument("--lock", type=Path, required=True)
    parser.add_argument("--build-tools", type=Path, required=True)
    parser.add_argument("--fingerprint", required=True, help="independently obtained repo certificate SHA-256")
    parser.add_argument("--allow-subset", action="store_true", help="allow a reduced set for QA only")
    args = parser.parse_args()
    try:
        receipt = verify_snapshot(
            args.repo, args.lock, args.build_tools, args.fingerprint, allow_subset=args.allow_subset
        )
    except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile, FDroidException) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(receipt, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
