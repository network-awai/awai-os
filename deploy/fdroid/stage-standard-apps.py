#!/usr/bin/env python3
"""Stage the approved Mainline Generic APKs for a local F-Droid index build."""

import argparse
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import os
import shutil
import tempfile
import zipfile


stager_path = (
    Path(__file__).resolve().parents[2]
    / "android/desktop/mainline-standard-apps/stage-standard-apps.py"
)
spec = spec_from_file_location("standard_app_stager", stager_path)
stager = module_from_spec(spec)
spec.loader.exec_module(stager)


def stage(lock, build_tools, repo):
    pins = stager.load_lock(lock)
    with tempfile.TemporaryDirectory(prefix=".awai-apks-", dir=repo) as work:
        staging = Path(work)
        verified = []
        for pin in pins:
            filename = f"{pin['package']}_{pin['versionCode']}.apk"
            apk = staging / filename
            shutil.copyfile(lock.parent / pin["path"], apk)
            stager.verify_apk(apk, pin, build_tools)
            verified.append((apk, pin["sha256"]))

        for apk, digest in verified:
            destination = repo / apk.name
            try:
                os.link(apk, destination)
            except FileExistsError:
                if destination.is_symlink() or not destination.is_file():
                    raise ValueError(f"{destination.name}: expected a regular existing APK")
                with destination.open("rb") as existing:
                    if hashlib.file_digest(existing, "sha256").hexdigest() != digest:
                        raise ValueError(f"{destination.name}: same version already has different bytes")
    return len(verified)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lock", type=Path, required=True)
    parser.add_argument("--build-tools", type=Path, required=True)
    parser.add_argument("--repo", type=Path, required=True, help="local fdroidserver repo directory")
    args = parser.parse_args()
    try:
        count = stage(args.lock.resolve(), args.build_tools.resolve(), args.repo.resolve())
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        parser.exit(1, f"{error}\n")
    print(f"Verified {count} APK(s) in {args.repo}")


if __name__ == "__main__":
    main()
