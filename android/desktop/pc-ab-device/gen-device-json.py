#!/usr/bin/env python3
"""AWAI-4316: write a new unit's device file from its probe, without hand-editing.

  gen-device-json.py PROBE.json --id DEVICE-ID --reference devices/REF.json \
      [--installer-from devices/OTHER.json:INSTALLER --lan 10.10.10.N/24] > devices/DEVICE-ID.json

PROBE.json is the awai.pc.probe.v1 output of probe-unit.sh run on the unit. The reference is a device
file of the same model. The new unit takes its partition table, including the disk GUID, from the
reference: fleet units share the disk GUID so they share one EFI build and nothing is signed per unit
(owner decision 2026-12-06, Secure Boot stays off). Identity (SMBIOS UUID, NVMe EUI, disk size, LAN MAC)
comes from the probe, so the factory installer refuses any other PC.

With --installer-from, one installer entry is copied from another device file and given this unit's
LAN address and banner; gen-installer-autorun.py then renders its /autorun.sh.

It refuses instead of guessing: another CPU than the reference, a disk too small for the partition
table, a sector size other than 512, no or several wired NICs, the reference's own SMBIOS UUID, or a
LAN address equal to the source installer's. uefiKeys is always "undecided": no unit has keys enrolled
yet, and enrollment stays an owner-approved step. It signs nothing and reads no key.
"""
import argparse
import copy
import hashlib
import json
import re
import sys
from pathlib import Path

DEVICE_ID = re.compile(r"[a-z0-9][a-z0-9-]{1,62}")
EUI = re.compile(r"eui\.[0-9a-f]{16}")
MAC = re.compile(r"[0-9a-f]{2}(:[0-9a-f]{2}){5}")
IPV4 = re.compile(r"(\d{1,3}\.){3}\d{1,3}/\d{1,2}")
SMBIOS = re.compile(r"[0-9A-F]{8}-?[0-9A-F]{4}-?[0-9A-F]{4}-?[0-9A-F]{4}-?[0-9A-F]{12}")
GPT_BACKUP_SECTORS = 33  # backup partition array (32) and header (1) at the end of the disk


class Refused(Exception):
    pass


def refuse(message):
    raise Refused(message)


def flat(uuid):
    return uuid.replace("-", "").upper()


def wired_mac(probe):
    wired = [n for n in probe.get("nics") or [] if n.get("kind") == "wired"]
    if len(wired) != 1:
        names = ", ".join(n.get("name", "?") for n in wired) or "none"
        refuse(f"need exactly one wired NIC, the probe has: {names}")
    mac = (wired[0].get("mac") or "").lower()
    if not MAC.fullmatch(mac):
        refuse(f"wired NIC {wired[0].get('name')} has no valid MAC: {mac!r}")
    return mac


def disk_identity(probe, gpt):
    disk = probe.get("disk") or {}
    if str(disk.get("logicalSectorBytes")) != "512":
        refuse(f"logical sector size is {disk.get('logicalSectorBytes')!r}, the layout needs 512")
    try:
        disk_bytes = int(disk.get("sectors512")) * 512
    except (TypeError, ValueError):
        refuse(f"disk size is unreadable: {disk.get('sectors512')!r}")
    last = max(p["firstLba"] + p["sectors"] for p in gpt["partitions"])
    if disk_bytes < (last + GPT_BACKUP_SECTORS) * 512:
        refuse(f"disk is {disk_bytes} bytes, the partition table needs {(last + GPT_BACKUP_SECTORS) * 512}")
    wwid = (disk.get("wwid") or "").lower()
    return {
        # A disk without an EUI (some NVMe report only nguid/serial) is identified by size alone.
        "nvmeWwids": [wwid] if EUI.fullmatch(wwid) else [],
        "diskBytes": disk_bytes,
        "logicalSectorBytes": 512,
    }, disk.get("model") or "unknown"


def build(probe, probe_bytes, device_id, reference, installer_source=None, lan=None):
    if probe.get("schema") != "awai.pc.probe.v1":
        refuse(f"not an awai.pc.probe.v1 file: {probe.get('schema')!r}")
    if not DEVICE_ID.fullmatch(device_id):
        refuse(f"device id must be lowercase letters, digits and dashes: {device_id!r}")
    if device_id == reference["deviceId"]:
        refuse("the new unit needs its own id, not the reference's")
    cpu = probe.get("cpu") or ""
    # /proc/cpuinfo adds a suffix ("with Radeon Graphics") to the name the device files record.
    if not reference["model"]["cpu"] or not (cpu + " ").startswith(reference["model"]["cpu"] + " "):
        refuse(f"CPU {cpu!r} is not the reference's {reference['model']['cpu']!r}; use a reference of this model")
    smbios = (probe.get("smbiosUuid") or "").upper()
    if not SMBIOS.fullmatch(smbios):
        refuse(f"SMBIOS UUID is missing or malformed: {smbios!r}")
    if flat(smbios) == flat(reference["identity"]["smbiosUuid"]):
        refuse("the probe is of the reference unit itself")

    gpt = copy.deepcopy(reference["gpt"])
    identity, nvme_model = disk_identity(probe, gpt)
    bios = ", ".join(v for v in (probe.get("biosVendor"), probe.get("biosVersion"), probe.get("biosDate")) if v)
    digest = hashlib.sha256(probe_bytes).hexdigest()
    device = {
        "schema": "awai.pc.device.v1",
        "deviceId": device_id,
        "model": {
            "cpu": cpu,
            "bios": bios or "unknown",
            "nvmeModel": nvme_model,
            "lanMac": wired_mac(probe),
        },
        "identity": {"smbiosUuid": smbios, **identity},
        "gpt": gpt,
        "uefiKeys": "undecided",
        "efiProfiles": {},
    }

    if installer_source:
        source_device, name = installer_source
        installers = source_device.get("installers") or {}
        if name not in installers:
            refuse(f"{source_device['deviceId']} has no installer {name!r}")
        if not lan or not IPV4.fullmatch(lan):
            refuse(f"--lan must be an IPv4 CIDR address, got {lan!r}")
        entry = copy.deepcopy(installers[name])
        if entry.get("lan", {}).get("address") == lan:
            refuse(f"{lan} is already the address of {source_device['deviceId']}'s installer")
        entry["comment"] = f"AWAI-4316: copied from {source_device['deviceId']}:{name} for this unit."
        entry["banner"] = f"AWAI {device_id.upper()} FACTORY (AWAI-4316)"
        entry["lan"] = {"address": lan}
        entry.pop("notes", None)
        device["installers"] = {name: entry}
    elif lan:
        refuse("--lan is only used with --installer-from")

    device["status"] = (f"Registered from probe sha256 {digest[:16]}; partition table and EFI from "
                        f"{reference['deviceId']}. Not installed yet.")
    return device


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("probe", type=Path)
    parser.add_argument("--id", required=True)
    parser.add_argument("--reference", required=True, type=Path)
    parser.add_argument("--installer-from", help="DEVICE.json:INSTALLER")
    parser.add_argument("--lan", help="this unit's factory LAN address, e.g. 10.10.10.31/24")
    args = parser.parse_args(argv)
    try:
        probe_bytes = args.probe.read_bytes()
        source = None
        if args.installer_from:
            path, _, name = args.installer_from.rpartition(":")
            source = (json.loads(Path(path).read_text()), name)
        device = build(json.loads(probe_bytes), probe_bytes, args.id,
                       json.loads(args.reference.read_text()), source, args.lan)
    except (Refused, OSError, ValueError) as error:  # JSONDecodeError is a ValueError
        sys.exit(f"REFUSED {error}")
    sys.stdout.write(json.dumps(device, indent=2) + "\n")


if __name__ == "__main__":
    main()
