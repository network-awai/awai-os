#!/usr/bin/env python3
"""Prepare Android target-files for local signing without access to release keys."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile


METADATA = "META/misc_info.txt"
OTA_KEYS = "META/otakeys.txt"
DEDICATED_OTA_KEY = "awai-ota-release"


def archive_receipt(archive, metadata_members):
    members = archive.infolist()
    for name in metadata_members:
        if sum(member.filename == name for member in members) != 1:
            raise ValueError(f"expected one {name} entry")
    return sorted(
        (member.filename, member.file_size, member.CRC)
        for member in members if member.filename not in metadata_members
    )


def prepare(source, expected_sha256, destination, *, dedicated_ota_key=False):
    if os.path.lexists(destination):
        raise FileExistsError(f"destination already exists: {destination}")
    with TemporaryDirectory(dir=destination.parent, prefix=".prepare-target-files-") as directory:
        work = Path(directory)
        candidate = work / "target-files.zip"
        digest = hashlib.sha256()
        with source.open("rb") as raw, candidate.open("xb") as prepared:
            for chunk in iter(lambda: raw.read(4 * 1024 * 1024), b""):
                digest.update(chunk)
                prepared.write(chunk)
        if digest.hexdigest() != expected_sha256:
            raise ValueError("source SHA-256 differs from the build record")

        checked_members = {METADATA}
        if dedicated_ota_key:
            checked_members.add(OTA_KEYS)
        with ZipFile(candidate) as archive:
            unchanged = archive_receipt(archive, checked_members)
            metadata = archive.read(METADATA).decode("utf-8")
        tool_entries = [line for line in metadata.splitlines() if line.startswith("avb_avbtool=")]
        if len(tool_entries) > 1 or tool_entries == ["avb_avbtool="]:
            raise ValueError("invalid avb_avbtool declaration")
        edits = {}
        if not tool_entries:
            metadata = metadata.rstrip("\n") + "\navb_avbtool=avbtool\n"
            edits[METADATA] = metadata
        if dedicated_ota_key:
            edits[OTA_KEYS] = f"{DEDICATED_OTA_KEY}.x509.pem\n"
        if edits:
            (work / "META").mkdir()
            for name, content in edits.items():
                (work / name).write_text(content, encoding="utf-8")
            subprocess.run(["zip", "-q", "-X", str(candidate), *edits], cwd=work, check=True)

        with ZipFile(candidate) as archive:
            if (archive_receipt(archive, checked_members) != unchanged
                    or archive.read(METADATA) != metadata.encode()
                    or any(archive.read(name) != content.encode() for name, content in edits.items())):
                raise ValueError("unexpected target-files member changes")
        finished = hashlib.sha256()
        with candidate.open("rb") as prepared:
            for chunk in iter(lambda: prepared.read(4 * 1024 * 1024), b""):
                finished.update(chunk)
        os.link(candidate, destination)
    receipt = {"sourceSha256": expected_sha256, "preparedSha256": finished.hexdigest(),
               "unchangedMembers": len(unchanged), "addedAvbTool": not tool_entries}
    if dedicated_ota_key:
        receipt["otaKeyRole"] = DEDICATED_OTA_KEY
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--source-sha256", required=True)
    parser.add_argument("--dedicated-ota-key", action="store_true",
                        help="stage a separately mapped OTA certificate role for local signing")
    args = parser.parse_args()
    try:
        receipt = prepare(args.source, args.source_sha256, args.destination.parent.resolve() / args.destination.name,
                          dedicated_ota_key=args.dedicated_ota_key)
    except (BadZipFile, OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(receipt, indent=2))


if __name__ == "__main__":
    main()
