#!/usr/bin/env python3
"""Stage the approved Mainline Generic APKs for a local F-Droid index build."""

import argparse
from contextlib import ExitStack
import fcntl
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


def install_publisher_pin(staged, destination, signer, created):
    from ruamel.yaml import YAML
    from ruamel.yaml.error import YAMLError

    try:
        os.link(staged, destination)
    except FileExistsError:
        if destination.is_symlink() or not destination.is_file():
            raise ValueError(f"{destination.name}: expected a regular metadata file")
        try:
            with destination.open(encoding="utf-8") as existing:
                document = YAML(typ="safe").load(existing)
        except YAMLError as error:
            raise ValueError(f"{destination.name}: invalid F-Droid metadata") from error
        allowed = document.get("AllowedAPKSigningKeys") if isinstance(document, dict) else None
        if allowed not in (signer, [signer]):
            raise ValueError(f"{destination.name}: AllowedAPKSigningKeys must match the locked signer")
    else:
        created.append(destination)


def install_batch(verified, repo, publisher_pins=()):
    # Serialize cooperating stagers while a failed batch rolls back its new links.
    directory = os.open(repo, os.O_RDONLY | os.O_DIRECTORY)
    created = []
    try:
        fcntl.flock(directory, fcntl.LOCK_EX)
        for staged, destination, signer in publisher_pins:
            install_publisher_pin(staged, destination, signer, created)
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
            else:
                created.append(destination)
    except (OSError, ValueError, KeyboardInterrupt):
        for destination in created:
            destination.unlink()
        raise
    finally:
        os.close(directory)


def stage(lock, build_tools, repo, metadata_dir=None):
    pins = stager.load_lock(lock)
    with ExitStack() as temporary:
        staging = Path(temporary.enter_context(tempfile.TemporaryDirectory(prefix=".awai-apks-", dir=repo)))
        if metadata_dir is not None:
            staged_metadata = Path(temporary.enter_context(
                tempfile.TemporaryDirectory(prefix=".awai-pins-", dir=metadata_dir)
            ))
        verified = []
        publisher_pins = []
        for pin in pins:
            filename = f"{pin['package']}_{pin['versionCode']}.apk"
            apk = staging / filename
            shutil.copyfile(lock.parent / pin["path"], apk)
            stager.verify_apk(apk, pin, build_tools)
            verified.append((apk, pin["sha256"]))
            if metadata_dir is not None:
                name = f"{pin['package']}.yml"
                signer = pin["signerSha256"]
                metadata = staged_metadata / name
                metadata.write_text(f"AllowedAPKSigningKeys:\n  - '{signer}'\n", encoding="utf-8")
                publisher_pins.append((metadata, metadata_dir / name, signer))

        install_batch(verified, repo, publisher_pins)
    return len(verified)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lock", type=Path, required=True)
    parser.add_argument("--build-tools", type=Path, required=True)
    parser.add_argument("--repo", type=Path, required=True, help="local fdroidserver repo directory")
    parser.add_argument("--metadata-dir", type=Path, help="F-Droid metadata directory for exact publisher pins")
    args = parser.parse_args()
    try:
        count = stage(args.lock.resolve(), args.build_tools.resolve(), args.repo.resolve(), args.metadata_dir)
    except (OSError, ValueError, ImportError, zipfile.BadZipFile) as error:
        parser.exit(1, f"{error}\n")
    print(f"Verified {count} APK(s) in {args.repo}")


if __name__ == "__main__":
    main()
