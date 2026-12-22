#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-4244: prepare the development Cuttlefish product (lineage_cf_phone_x86_64) for the
Awai Launcher QA on gad. It is never a release product. Leaves out the Trusty security VM,
whose payload is built with nsjail, keeps the Motorola vendor trees out of Soong and lets the QA host use adb
without a key exchange."""

from pathlib import Path
import subprocess
import sys

EXPECTED_VENDOR = "5a1814d916321aecb72d60d13b5e52bc719251bd"
PATCH = "lineage-cf-phone-dev-product.patch"


def main(argv: list[str]) -> int:
    args = list(argv)
    check_only = bool(args) and args[0] == "--check"
    if check_only:
        args = args[1:]
    if len(args) != 1 or not args[0]:
        print("usage: apply-cf-dev-product.py [--check] LINEAGE_SOURCE_ROOT", file=sys.stderr)
        return 2
    vendor = Path(args[0]) / "vendor/lineage"
    patch = Path(__file__).resolve().parent / "patches" / PATCH
    head = subprocess.run(["git", "-C", str(vendor), "rev-parse", "HEAD"], capture_output=True, text=True)
    if head.returncode != 0 or head.stdout.strip() != EXPECTED_VENDOR:
        print("Expected the pinned LineageOS vendor/lineage revision.", file=sys.stderr)
        return 1
    applied = subprocess.run(["git", "-C", str(vendor), "apply", "--reverse", "--check", str(patch)], capture_output=True)
    if applied.returncode == 0:
        return 0
    check = subprocess.run(["git", "-C", str(vendor), "apply", "--check", str(patch)])
    if check.returncode != 0 or check_only:
        return check.returncode
    return subprocess.run(["git", "-C", str(vendor), "apply", str(patch)]).returncode


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
