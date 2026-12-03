#!/usr/bin/env python3
"""Check proposed fresh TPM NV indexes against AVB locations and a complete device inventory."""
import argparse
import hashlib
import json
import re
from pathlib import Path


def rollback_locations(info):
    root = re.findall(r"^Rollback Index Location:\s*(\d+)\s*$", info, re.MULTILINE)
    chains = re.findall(r"^ +Rollback Index Location:\s*(\d+)\s*$", info, re.MULTILINE)
    chain_count = len(re.findall(r"^ +Chain Partition descriptor:\s*$", info, re.MULTILINE))
    if root != ["0"] or len(chains) != chain_count:
        raise ValueError("expected Generic root rollback location 0 and one location per chain")
    locations = [0, *(int(location) for location in chains)]
    if len(set(locations)) != len(locations):
        raise ValueError("duplicate AVB rollback location")
    return set(locations)


def occupied_nv_indexes(console):
    lines = console.splitlines()
    states = [line for line in lines if line.startswith("AWAI_EFI_TPM2_NV_INVENTORY=")]
    if states != ["AWAI_EFI_TPM2_NV_INVENTORY=COMPLETE"] or lines.count("AWAI_EFI_TPM2=RESPONDED") != 1:
        raise ValueError("expected one complete TPM NV inventory")
    handles = []
    for line in lines:
        if not line.startswith("AWAI_EFI_TPM2_NV_INDEX="):
            continue
        _, value = line.split("=", 1)
        if not re.fullmatch(r"01[0-9a-f]{6}", value):
            raise ValueError("invalid TPM NV handle in inventory")
        handles.append(int(value, 16))
    if handles != sorted(set(handles)):
        raise ValueError("duplicate or unordered TPM NV handle observations")
    return set(handles)


def nv_assignment(value):
    match = re.fullmatch(r"(\d+)=(?:0x)?(01[0-9a-fA-F]{6})", value)
    if not match:
        raise argparse.ArgumentTypeError("expected LOCATION=0x01NNNNNN")
    return int(match[1]), int(match[2], 16)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", required=True)
    parser.add_argument("--inventory", required=True, type=Path)
    parser.add_argument("--vbmeta-info", required=True, type=Path)
    parser.add_argument("--assign", required=True, action="append", type=nv_assignment)
    args = parser.parse_args()
    try:
        if not args.device.strip():
            raise ValueError("device identity is required")
        vbmeta_info = args.vbmeta_info.read_bytes()
        inventory = args.inventory.read_bytes()
        required = rollback_locations(vbmeta_info.decode())
        occupied = occupied_nv_indexes(inventory.decode())
        assignments = dict(args.assign)
        if (len(assignments) != len(args.assign) or set(assignments) != required
                or len(set(assignments.values())) != len(assignments)):
            raise ValueError("need one distinct TPM NV index for each AVB rollback location")
        conflicts = sorted(occupied.intersection(assignments.values()))
        if conflicts:
            raise ValueError("proposed TPM indexes already allocated: " +
                             ", ".join(f"0x{index:08x}" for index in conflicts))
    except (OSError, ValueError) as error:
        parser.exit(1, f"TPM NV preflight rejected: {error}\n")
    print(json.dumps({
        "device": args.device,
        "inventorySha256": hashlib.sha256(inventory).hexdigest(),
        "vbmetaInfoSha256": hashlib.sha256(vbmeta_info).hexdigest(),
        "proposedNvIndexes": {location: f"0x{handle:08x}" for location, handle in assignments.items()},
        "result": "no-inventory-collision",
    }, sort_keys=True))


if __name__ == "__main__":
    main()
