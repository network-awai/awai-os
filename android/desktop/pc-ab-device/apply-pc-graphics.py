#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-4863: apply the AMD graphics patches of the Awai PC build, in order, to a pinned source tree.

Usage: apply-pc-graphics.py [--check] <source tree root>

Mesa's Radeon drivers need a newer libdrm than the pinned one, and minigbm's AMD backend needs an interface that the
Mesa patch adds. Each patch is applied only as the file named here by its SHA-256. Where each change comes from is in
android/desktop/manifest/pc-source-record.json.
"""

import hashlib
from pathlib import Path
import subprocess
import sys

VIRTIO = "device/virt/virtio_x86_64"
PATCHES = (
    ("external/libdrm", "libdrm-2.4.133-radeon.patch", "92088ff77f34679ca3e5bf6e568b4ee355921e92708447de60131a81e531997b"),
    ("external/mesa", "mesa-26.2.3-radeon.patch", "6a14be4dbae76263fcad95e40255fee34322b2fbf2b65f487252f87e9e267c14"),
    ("external/minigbm-upstream", "minigbm-upstream-radeon.patch", "393320b4e6495dbc14929dd39dd4e15e283070b8f7d2bae4c292abeeb1c84388"),
    (VIRTIO, "virtio-x86-64-awai-radeon-minigbm.patch", "44052a969dd67436bc81b575db4b7e058002ebfa2716e18a1470aaba4089756f"),
)
# virtio-x86-64-awai-radeon.patch, which pc-firmware.py prepare applies, writes this flag; the last patch replaces it.
VIRTIO_BEFORE = "-DDRV_AMDGPU"


def state(repo: Path, patch: Path) -> str:
    def fits(*options: str) -> bool:
        return subprocess.run(["git", "-C", str(repo), "apply", *options, "--check", str(patch)], capture_output=True).returncode == 0
    return "already applied" if fits("--reverse") else "pending" if fits() else "conflict"


def main(argv: list[str]) -> int:
    check_only = argv[:1] == ["--check"]
    args = argv[1:] if check_only else argv
    if len(args) != 1 or not args[0] or args[0].startswith("--"):
        print("usage: apply-pc-graphics.py [--check] <source tree root>", file=sys.stderr)
        return 2
    src, here = Path(args[0]), Path(__file__).resolve().parent / "patches"
    pending = []
    # Every check comes before the first change, so a conflict leaves the tree as it was.
    for project, name, sha256 in PATCHES:
        repo, patch = src / project, here / name
        if hashlib.sha256(patch.read_bytes()).hexdigest() != sha256:
            print(f"{name}: not the pinned SHA-256", file=sys.stderr)
            return 1
        if not repo.is_dir():
            print(f"no {repo}", file=sys.stderr)
            return 1
        found = state(repo, patch)
        if found == "conflict" and project == VIRTIO and VIRTIO_BEFORE not in (repo / "BoardConfig.mk").read_text(encoding="utf-8"):
            print(f"{project} {name}: not needed, virtio-x86-64-awai-radeon.patch is not in this tree")
            continue
        if found == "conflict":
            print(f"{project} {name}: does not apply", file=sys.stderr)
            return 1
        if found == "pending":
            pending.append((repo, patch))
        print(f"{project} {name}: {found}")
    if check_only:
        return 0
    for repo, patch in pending:
        subprocess.run(["git", "-C", str(repo), "apply", "--whitespace=nowarn", str(patch)], check=True)
        print(f"{patch.name}: applied")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
