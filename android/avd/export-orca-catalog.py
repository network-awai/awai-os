#!/usr/bin/env python3
"""Export the identity projection of existing local Orca bots."""

import argparse
import json
from pathlib import Path
import re
import stat


IDENTIFIER = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
PROFILE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,95}")
HOST = re.compile(r"[a-z0-9][a-z0-9-]{0,62}")


def export_catalog(root, host):
    if not HOST.fullmatch(host):
        raise ValueError("Expected a lowercase host label.")
    active = root.resolve(strict=True)
    seen = set()
    bots = []
    for folder in sorted(active.iterdir()):
        if folder.is_symlink() or not folder.is_dir():
            continue
        descriptor = folder / "bot.json"
        if not descriptor.exists() and not descriptor.is_symlink():
            continue
        metadata = descriptor.lstat()
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_size > 65_536:
            raise ValueError(f"Invalid Orca metadata for {folder.name}")
        bot = json.loads(descriptor.read_text(encoding="utf-8"))
        identity, name, agent = (bot.get(key) for key in ("id", "name", "agent"))
        if (not isinstance(identity, str) or not IDENTIFIER.fullmatch(identity) or identity in seen
                or not isinstance(name, str) or name != name.strip() or not 0 < len(name) <= 80
                or not isinstance(agent, str) or not PROFILE.fullmatch(agent)
                or not PROFILE.fullmatch(folder.name)):
            raise ValueError(f"Invalid Orca identity for {folder.name}")
        seen.add(identity)
        bots.append({"id": identity, "name": name, "profile": folder.name, "agent": agent})
    return {"schema": "awai.orca-bot-directory.v1", "host": host, "bots": bots}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path.home() / ".orca/bots")
    parser.add_argument("--host", required=True)
    args = parser.parse_args()
    print(json.dumps(export_catalog(args.root, args.host), ensure_ascii=False))


if __name__ == "__main__":
    main()
