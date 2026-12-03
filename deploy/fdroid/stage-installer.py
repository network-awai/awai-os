#!/usr/bin/env python3
"""Stage the privileged update service for an isolated 7735HS A/B build."""

import argparse
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import json
import re
from pathlib import Path
import shutil
import tempfile


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DEVICE = Path("device/mainline/generic")
DESTINATION = DEVICE / "awai-update-installer"
STANDARD_APPS = DEVICE / "awai-standard-apps"
SHARED = ROOT / "android/shared/src/network/awai/platform"
PLATFORM_SOURCES = (
    "AndroidUpdateFacts.java", "Catalog.java", "Integrity.java", "KeyList.java",
    "StoreTrust.java", "UpdateApprovalRecord.java", "UpdatePolicy.java",
)
TRUST_LIMITS = {"store-root.der": 4096, "keys.txt": 16384, "keys.sig": 4096}
stager_path = ROOT / "android/desktop/mainline-standard-apps/stage-standard-apps.py"
spec = spec_from_file_location("standard_app_stager", stager_path)
stager = module_from_spec(spec)
spec.loader.exec_module(stager)


def stage(source, build_tools, store_trust, repository, earliest, latest, revision,
          repository_url=None):
    if not stager.HEX256.fullmatch(repository) or not 0 < earliest <= latest < 2**63 or not 0 < revision < 2**63:
        raise ValueError("invalid repository certificate pin, timestamp window or catalog revision floor")
    if repository_url is not None and not re.fullmatch(
            r"https://[A-Za-z0-9.-]+(?:/[A-Za-z0-9_-]+)+/", repository_url):
        raise ValueError("repository URL must be a fixed HTTPS directory")
    destination = source / DESTINATION
    if destination.parent.resolve() != destination.parent or not destination.parent.is_dir():
        raise ValueError("installer needs a private Mainline Generic checkout")
    if destination.exists() or destination.is_symlink():
        raise ValueError(f"installer stage already exists: {destination}")
    receipt = source / STANDARD_APPS / "receipt.json"
    if receipt.resolve() != receipt:
        raise ValueError("symlinked standard app receipt")
    pins = stager.load_lock(receipt)
    if {pin["id"] for pin in pins} != set(stager.APPS):
        raise ValueError(f"all {len(stager.APPS)} verified standard APKs are required for this product stage")
    for pin in pins:
        expected = STANDARD_APPS / (stager.APPS[pin["id"]][1] + ".apk")
        apk = source / expected
        if pin["path"] != str(expected) or apk.resolve() != apk:
            raise ValueError(f"unexpected staged APK location: {pin['id']}")
        stager.verify_apk(apk, pin, build_tools)

    config = {
        "schema": "awai.installer.trust.v1",
        "repositorySha256": repository,
        "repositoryEarliestMs": earliest,
        "repositoryLatestMs": latest,
        "catalogRevisionFloor": revision,
        "publishers": {pin["package"]: pin["signerSha256"] for pin in pins},
    }
    if repository_url is not None:
        config["repositoryUrl"] = repository_url
    with tempfile.TemporaryDirectory(prefix=".awai-installer-", dir=destination.parent) as temporary:
        staged = Path(temporary) / "installer"
        shutil.copytree(HERE / "installer/product", staged)
        shutil.copytree(HERE / "installer/src", staged / "src")
        shutil.copytree(HERE / "aidl", staged / "aidl")
        platform = staged / "src/network/awai/platform"
        platform.mkdir(parents=True)
        for filename in PLATFORM_SOURCES:
            shutil.copyfile(SHARED / filename, platform / filename)
        assets = staged / "assets"
        assets.mkdir()
        for filename, limit in TRUST_LIMITS.items():
            with (store_trust / filename).open("rb") as input_file:
                data = input_file.read(limit + 1)
            if not 0 < len(data) <= limit:
                raise ValueError(f"invalid trust asset size: {filename}")
            (assets / filename).write_bytes(data)
        (assets / "installer-trust.json").write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
        manifest = []
        for path in sorted(staged.rglob("*")):
            if path.is_file():
                manifest.append(f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.relative_to(staged)}\n")
        (staged / "SHA256SUMS").write_text("".join(manifest), encoding="utf-8")
        staged.rename(destination)
    return destination / "product.mk"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-root", type=Path, required=True)
    parser.add_argument("--build-tools", type=Path, required=True)
    parser.add_argument("--store-trust", type=Path, required=True)
    parser.add_argument("--repository-sha256", required=True)
    parser.add_argument("--repository-url", help="exact HTTPS repository enabled for standing approval")
    parser.add_argument("--repository-earliest-ms", type=int, required=True)
    parser.add_argument("--repository-latest-ms", type=int, required=True)
    parser.add_argument("--catalog-revision-floor", type=int, required=True)
    args = parser.parse_args()
    try:
        print(stage(args.source_root.resolve(), args.build_tools.resolve(), args.store_trust,
                    args.repository_sha256, args.repository_earliest_ms, args.repository_latest_ms,
                    args.catalog_revision_floor, repository_url=args.repository_url))
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
