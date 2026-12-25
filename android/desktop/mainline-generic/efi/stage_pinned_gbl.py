#!/usr/bin/env python3
"""Stage the Awai EFI adapter into a clean checkout of the retained GBL overlay.

    python3 -I stage_pinned_gbl.py GBL_CHECKOUT [PRODUCT_BACKEND_C PRODUCT_BACKEND_SHA256]

Replaces stage-pinned-gbl.sh (AWAI-4373) with the same checks: the checkout is at the pinned revision, is its own
top level and is clean; none of the staged files exist yet; the patches apply; and a product backend is a separate
C source whose SHA-256 matches the pinned one. Prints AWAI_GBL_BACKEND_MODE and AWAI_GBL_BACKEND_SHA256 last, and
with --json one JSON object instead.
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

PIN = "f0b55183f5bff06ebe0d7b6877ef35c4d35c91a5"
HERE = Path(__file__).resolve().parent
PROVIDER_FILES = (
    "linked-backend.c", "linked-backend.h", "locked-boot-policy.c", "locked-boot-policy.h", "factory-slot-state.h",
    "release-avb-key.h", "secure-boot-efi.h", "boot-pcr-evidence.h", "tpm-nv-rollback.c", "tpm-nv-rollback.h",
    "tpm-nv-tcg2.c", "tpm-nv-tcg2.h", "boot-state-record.c", "boot-state-record.h", "boot-state-efi.c",
    "boot-state-efi.h", "start-guard.c", "start-guard.h", "stop-message.h",
)
PATCHES = ("verified-generic-handoff.patch", "product-boot-console.patch", "recovery-request.patch", "start-guard.patch")


class StageError(Exception):
    pass


def git(root: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(root), *args], check=True, capture_output=True, text=True).stdout


def absent(path: Path) -> None:
    if path.exists() or path.is_symlink():
        raise StageError(f"{path} already exists")


def stage(root: Path, backend: Path | None = None, backend_sha256: str | None = None) -> dict:
    root = root.resolve()
    if git(root, "rev-parse", "HEAD").strip() != PIN:
        raise StageError(f"the GBL checkout is not at {PIN}")
    if Path(git(root, "rev-parse", "--show-toplevel").strip()).resolve() != root:
        raise StageError("the GBL checkout must be its own repository top level")
    if git(root, "status", "--porcelain", "--untracked-files=normal").strip():
        raise StageError("the retained GBL checkout must be clean before staging")
    provider = root / "gbl" / "efi" / "awai"
    boot = root / "gbl" / "libgbl" / "src" / "android_boot"
    for directory in (provider, boot):
        if directory.resolve() != directory:
            raise StageError(f"{directory} must not go through a symbolic link")
    for name in PROVIDER_FILES:
        absent(provider / name)
    absent(boot / "awai_generic.rs")
    profile = provider / "linked-backend-profile.c"
    absent(profile)

    none = HERE / "linked-backend-none.c"
    mode = "reference"
    if backend is None:
        backend = none
    else:
        mode = "product"
        if (not backend.is_file() or not re.fullmatch(r"[0-9a-f]{64}", backend_sha256 or "")
                or backend.read_bytes() == none.read_bytes()):
            raise StageError("product staging requires a separate backend C source and its SHA-256")

    # One stream, because the later patches change lines the first patch adds.
    patches = b"".join((HERE / name).read_bytes() for name in PATCHES)
    subprocess.run(["git", "-C", str(root), "apply", "--index", "--check"], input=patches, check=True)
    # Hash the staged copy so the compiled source is the one checked.
    fd, scratch = tempfile.mkstemp(prefix=".linked-backend.", dir=provider)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(backend.read_bytes())
        os.chmod(scratch, 0o644)
        digest = hashlib.sha256(Path(scratch).read_bytes()).hexdigest()
        if mode == "product" and digest != backend_sha256:
            raise StageError("product backend SHA-256 does not match")
        subprocess.run(["git", "-C", str(root), "apply"], input=patches, check=True)
        os.replace(scratch, profile)
    finally:
        if os.path.exists(scratch):
            os.unlink(scratch)
    for name in PROVIDER_FILES:
        target = provider / name
        target.write_bytes((HERE / name).read_bytes())
        os.chmod(target, 0o644)
    rs = boot / "awai_generic.rs"
    rs.write_bytes((HERE / "awai_generic.rs").read_bytes())
    os.chmod(rs, 0o644)
    return {"mode": mode, "backendSha256": digest}


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("backend", type=Path, nargs="?")
    parser.add_argument("backend_sha256", nargs="?")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    if (args.backend is None) != (args.backend_sha256 is None):
        parser.error("give both the product backend C source and its SHA-256, or neither")
    try:
        result = stage(args.checkout, args.backend, args.backend_sha256)
    except (StageError, subprocess.CalledProcessError) as error:
        print(f"staging refused: {error}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(result))
    else:
        print(f"AWAI_GBL_BACKEND_MODE={result['mode']}\nAWAI_GBL_BACKEND_SHA256={result['backendSha256']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
