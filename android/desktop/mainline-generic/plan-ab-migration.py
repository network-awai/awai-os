#!/usr/bin/env python3
"""Plan the GPT tail needed by a 7735HS A/B image while preserving its current disk layout."""

import argparse
import json
from pathlib import Path
import re
import runpy
import subprocess
import sys
from uuid import UUID


PC_INSTALLER = runpy.run_path(
    str(Path(__file__).resolve().parents[1] / "pc-ab-device" / "awai-pc-install.py")
)
SECTOR = PC_INSTALLER["SECTOR"]
ALIGN = PC_INSTALLER["ALIGN"]
PRESERVED_LAYOUT = ("efi", "awai_generic", "metadata", "userdata")
NEW_NAMES = {"metadata": "awai_ab_metadata", "userdata": "awai_ab_userdata"}
LEGACY_USERDATA = "awai_legacy_userdata"
STAGED_USERDATA = NEW_NAMES["userdata"]


def aligned(sector):
    return (sector + ALIGN - 1) // ALIGN * ALIGN


def partition_guids(disk, partitions):
    for partition in partitions:
        output = PC_INSTALLER["sgdisk"]("-i", str(partition["number"]), str(disk))
        guid = re.search(r"^Partition unique GUID: ([0-9A-F-]+)$", output, re.MULTILINE)
        if guid is None:
            raise ValueError(f"could not read GUID for partition {partition['number']}")
        yield {**partition, "guid": guid[1]}


def make_plan(existing, last_sector, source):
    if tuple(part["name"].lower() for part in existing) != PRESERVED_LAYOUT:
        raise ValueError("expected the four Mainline Generic GPT partitions in their original order")

    source_partitions = {}
    for part in source:
        name = part["name"].lower()
        if name in source_partitions:
            raise ValueError(f"source has duplicate name: {name}")
        source_partitions[name] = part

    if not {"vbmeta_a", "vbmeta_b"} <= source_partitions.keys():
        raise ValueError("source must include both AVB root partitions")
    vbmeta = PC_INSTALLER["vbmeta_layout"](source)
    boot_state = PC_INSTALLER["boot_state_layout"](source)
    base_layout = PC_INSTALLER["LAYOUT"]
    layout = base_layout[:-1] + vbmeta + boot_state + base_layout[-1:]
    preserved = {part["name"].lower(): part for part in existing}
    reserved_guids = {part["guid"].upper() for part in existing}
    tail_start = aligned(max(part["end"] for part in existing) + 1)
    cursor = tail_start
    additions = []
    for number, (name, source_name, guid, code) in enumerate(layout, max(p["number"] for p in existing) + 1):
        if guid:
            if guid.upper() in reserved_guids:
                raise ValueError(f"fixed A/B partition GUID for {name} is already in use: {guid}")
            reserved_guids.add(guid.upper())
        donor = source_partitions.get((source_name or name).lower())
        if source_name and donor is None:
            raise ValueError(f"A/B source has no {source_name} partition")
        sectors = donor["end"] - donor["start"] + 1 if donor else 0
        if name in preserved:
            current = preserved[name]
            sectors = max(sectors, current["end"] - current["start"] + 1)
        if name == "userdata":
            sectors = max(sectors, PC_INSTALLER["USERDATA_MIN_SECTORS"])
        else:
            sectors = max(sectors, PC_INSTALLER["EMPTY_SECTORS"].get(name, 0))
        additions.append({
            "number": number,
            "name": NEW_NAMES.get(name, name),
            "sourceName": donor["name"] if source_name else None,
            "start": cursor,
            "end": cursor + sectors - 1,
            "type": code,
            "fixedGuid": guid,
        })
        cursor = aligned(cursor + sectors)

    if additions[-1]["end"] > last_sector:
        raise ValueError(
            f"insufficient trailing space: need {additions[-1]['end'] - tail_start + 1} "
            f"sectors but have {max(0, last_sector - tail_start + 1)}"
        )
    return {
        "schema": "awai.pc.mainline-ab-tail-plan.v1",
        "sectorBytes": SECTOR,
        "preserve": existing,
        "additions": additions,
        "trailingFreeSectors": last_sector - additions[-1]["end"],
    }


def make_userdata_label_transition(partitions, legacy_guid, ab_guid):
    legacy_guid, ab_guid = UUID(legacy_guid), UUID(ab_guid)
    if not legacy_guid.int or not ab_guid.int or legacy_guid == ab_guid:
        raise ValueError("userdata requires two distinct, nonzero PARTUUIDs")

    indexed = {part["name"].casefold(): part for part in partitions}
    guids = {UUID(part["guid"]): part for part in partitions}
    if len(indexed) != len(partitions) or len(guids) != len(partitions):
        raise ValueError("disk has duplicate GPT labels or partition GUIDs")
    required = {
        "efi", "awai_generic", "metadata", "awai_esp", "super", "persist", "misc",
        "awai_ab_metadata", "firmware", "vbmeta_a", "vbmeta_b",
    }
    if not required <= indexed.keys():
        raise ValueError("expected a staged Mainline Generic A/B layout")
    for name, _, guid, _ in PC_INSTALLER["LAYOUT"]:
        if guid and (name not in indexed or UUID(indexed[name]["guid"]) != UUID(guid)):
            raise ValueError(f"incorrect A/B slot binding for {name}")

    legacy, ab = guids.get(legacy_guid), guids.get(ab_guid)
    if not legacy or not ab:
        raise ValueError("userdata PARTUUIDs do not match this GPT")
    if not legacy["end"] < indexed["awai_esp"]["start"] <= indexed["awai_ab_metadata"]["end"] < ab["start"]:
        raise ValueError("legacy and A/B userdata are outside their respective regions")
    labels = legacy["name"], ab["name"]
    if labels == ("userdata", STAGED_USERDATA) and LEGACY_USERDATA not in indexed:
        state = "staged"
        after = LEGACY_USERDATA, "userdata"
    elif labels == (LEGACY_USERDATA, "userdata") and STAGED_USERDATA not in indexed:
        state = "active"
        after = "userdata", STAGED_USERDATA
    else:
        raise ValueError("userdata GPT labels match neither a staged nor an active layout")
    return {
        "schema": "awai.pc.mainline-ab-userdata-label-transition.v1",
        "state": state,
        "nextState": "active" if state == "staged" else "staged",
        "labelChanges": [
            {**part, "newName": label} for part, label in zip((legacy, ab), after)
        ],
    }


def read_table(disk):
    if "No problems found." not in PC_INSTALLER["sgdisk"]("-v", str(disk)):
        raise ValueError(f"failed GPT verification: {disk}")
    return PC_INSTALLER["table"](str(disk))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path, help="current Mainline Generic disk or cloned disk image")
    parser.add_argument("source", nargs="?", type=Path, help="candidate A/B disk image used for partition geometry")
    parser.add_argument("--userdata-label-transition", nargs=2, metavar=("LEGACY_GUID", "AB_GUID"),
                        help="read a staged GPT and plan the userdata label switch or reversal")
    args = parser.parse_args()
    if bool(args.source) == bool(args.userdata_label_transition):
        parser.error("provide a source image or --userdata-label-transition")
    try:
        if args.source and args.target.samefile(args.source):
            raise ValueError("source and target refer to the same disk")
        existing, _, last_sector = read_table(args.target)
        existing = list(partition_guids(args.target, existing))
        if args.userdata_label_transition:
            plan = make_userdata_label_transition(existing, *args.userdata_label_transition)
        else:
            source, _, _ = read_table(args.source)
            plan = make_plan(existing, last_sector, source)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(plan, indent=2))


if __name__ == "__main__":
    main()
