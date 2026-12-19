#!/usr/bin/env python3
"""AWAI-4316: the factory LAN server for a fleet of identical PCs.

  fleet-server.py devices/fleets/FLEET.json --state DIR --images DIR [--listen 10.10.10.22:8777]

It answers the fleet installer (gen-installer-autorun.py --fleet):

  POST /probe          awai.pc.probe.v1 from probe-unit.sh. Registers the unit with gen-device-json.py
                       against the fleet's reference device and answers plain data, never a script:
                       "id=<id>\\naddress=<cidr>\\n". A unit seen before gets the same id and address.
                       When wipe-approvals.json in --state approves this unit's id together with the disk
                       GUID the probe read, the answer adds "wipe=<GUID>": the installer may then overwrite
                       a disk carrying exactly that GUID. Nothing else widens what the installer writes.
                       A unit gen-device-json.py refuses (another CPU, a small disk, ...) gets 409.
                       When userdata-rollbacks.json approves the unit and its fleet disk GUID, and the unit
                       reported userdata-copied-<sha256>, the answer adds "userdata=rollback" and
                       "userdata_sha256=<sha256>" for the userdata relocate installer (AWAI-4332).
  GET  /report/<step>[?unit=<id>]  progress, recorded with the unit the installer names, or else the
                       unit holding the sender's address.
  GET  /status         every unit with its last step, as JSON (for the OSDK and remote checks).
  GET  /install-steps?unit=<id>  the unit's progress as FleetInstallStep objects of the fleet ontology
                       ({"data": [...]}, the same stepId and time fleet-ops sync-install-steps records).
  GET  /<image>        the fleet image named in image.url, from --images. Nothing else is served.

PXE (--pxe-hosts FILE [--pxe-pid FILE]): the server writes a dnsmasq dhcp-hostsfile from
state/pxe-hosts.json, a list a person writes: [{"mac": "<wired MAC>", "address": "<IPv4>"}]. A listed
unit gets "<mac>,<address>" until it reports done, then "<mac>,ignore", so its next boot passes PXE by
and starts from its disk. After each rewrite dnsmasq (pid in --pxe-pid) is sent SIGHUP to re-read it.
Only listed MACs are ever answered.

State (--state): units.json (registrations), units/<id>/{probe,device}.json, events.jsonl, and the
optional wipe-approvals.json, written by a person for an owner decision:
  [{"unit": "<id>", "diskGuid": "<GUID the probe read>", "decision": "<who decided, when, where>"}]
The device
files can be reviewed and committed to devices/ later. It writes to no disk but its own state
directory, signs nothing and reads no key. It is a lab tool, not part of a build or a gate.
"""
import argparse
import importlib
import os
import signal
import hashlib
import json
import re
import shutil
import sys
import threading
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from urllib.parse import parse_qs

HERE = Path(__file__).resolve().parent
DEVICES = HERE.parent / "devices"
STEP = re.compile(r"[A-Za-z0-9._=-]{1,200}")
MAX_PROBE = 64 * 1024
MAC = re.compile(r"[0-9a-f]{2}(:[0-9a-f]{2}){5}")
IPV4 = re.compile(r"(\d{1,3}\.){3}\d{1,3}")
GUID = re.compile(r"[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}")

_spec = spec_from_file_location("gen_device_json", HERE.parent / "gen-device-json.py")
gen = module_from_spec(_spec)
_spec.loader.exec_module(gen)


def _load_fleet_osdk():
    """The fleet ontology's generated Python client (osdk/polyglot, codex:awaios-polyglot-osdk), loaded by path
    because python3 -I keeps the script's directory off sys.path."""
    root = HERE.parent / "osdk" / "polyglot" / "python" / "awai_osdk"
    if "awai_osdk" not in sys.modules:
        spec = spec_from_file_location("awai_osdk", root / "__init__.py", submodule_search_locations=[str(root)])
        package = module_from_spec(spec)
        sys.modules["awai_osdk"] = package
        spec.loader.exec_module(package)
    return importlib.import_module("awai_osdk.fleet")


osdk = _load_fleet_osdk()
TIME_FORMAT = "%Y-%m-%dT%H:%M:%S%z"


class Fleet:
    def __init__(self, config, state, images, pxe_hosts=None, pxe_pid=None):
        if config.get("schema") != "awai.pc.fleet.v1":
            raise ValueError("not an awai.pc.fleet.v1 file")
        self.config = config
        self.reference = json.loads((DEVICES / f"{config['reference']}.json").read_text())
        self.state = Path(state)
        self.image_name = config["image"]["url"].rsplit("/", 1)[1]
        self.image_path = Path(images) / self.image_name
        self.lock = threading.Lock()
        (self.state / "units").mkdir(parents=True, exist_ok=True)
        self.units_file = self.state / "units.json"
        self.units = json.loads(self.units_file.read_text()) if self.units_file.exists() else {}
        self.pxe_hosts, self.pxe_pid = (Path(pxe_hosts) if pxe_hosts else None), (Path(pxe_pid) if pxe_pid else None)
        # Only validates: the journal stays fleet-ops' (sync-install-steps); this server keeps its events.jsonl.
        self.osdk = osdk.FoundryClient(osdk.MemoryBackend())
        self.write_pxe_hosts()

    def _mac_of(self, record):
        """The unit's wired MAC: kept since this version, else read from its stored probe."""
        if record.get("mac"):
            return record["mac"]
        probe = self.state / "units" / record["id"] / "probe.json"
        try:
            return gen.wired_mac(json.loads(probe.read_text())).lower()
        except (OSError, ValueError, gen.Refused):
            return None

    def write_pxe_hosts(self):
        """Rewrite the dnsmasq hostsfile: listed MACs, with done units ignored. Returns the lines."""
        if not self.pxe_hosts:
            return None
        allow_file = self.state / "pxe-hosts.json"
        allow = json.loads(allow_file.read_text()) if allow_file.exists() else []
        with self.lock:
            done = {self._mac_of(u) for u in self.units.values() if u.get("lastStep") == "done"}
        lines = []
        for entry in allow:
            mac, address = str(entry.get("mac", "")).lower(), str(entry.get("address", ""))
            if not MAC.fullmatch(mac) or not IPV4.fullmatch(address):
                raise ValueError(f"bad pxe-hosts.json entry: {entry!r}")
            lines.append(f"{mac},ignore" if mac in done else f"{mac},{address}")
        tmp = self.pxe_hosts.with_suffix(".tmp")
        tmp.write_text("".join(line + "\n" for line in lines))
        tmp.replace(self.pxe_hosts)
        if self.pxe_pid and self.pxe_pid.exists():
            try:
                os.kill(int(self.pxe_pid.read_text().strip()), signal.SIGHUP)
            except (ValueError, ProcessLookupError, PermissionError) as error:
                self.event(step="pxe-reload-failed", reason=str(error))
        return lines

    def _save(self):
        tmp = self.units_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.units, indent=2, sort_keys=True) + "\n")
        tmp.replace(self.units_file)

    def event(self, **fields):
        fields.setdefault("time", time.strftime(TIME_FORMAT))
        with (self.state / "events.jsonl").open("a") as log:
            log.write(json.dumps(fields, sort_keys=True) + "\n")

    def _free_address(self):
        pool = self.config["lanPool"]
        taken = {u["address"] for u in self.units.values()}
        for host in range(int(pool["first"]), int(pool["last"]) + 1):
            address = f"{pool['network']}{host}/{pool['prefix']}"
            if address not in taken:
                return address
        raise gen.Refused("the LAN pool is used up")

    def _new_id(self, mac):
        base = f"{self.config['idPrefix']}-{mac.replace(':', '')[-6:]}"
        ids = {u["id"] for u in self.units.values()}
        candidate, n = base, 2
        while candidate in ids:
            candidate, n = f"{base}-{n}", n + 1
        return candidate

    def approved_wipe(self, unit_id, probe):
        """The disk GUID an owner decision lets this unit's installer overwrite, or None.

        Read on every registration, so an approval can be added or removed without a restart. It applies
        only when the probe reads the same GUID: another disk in the same unit is not covered."""
        path = self.state / "wipe-approvals.json"
        if not path.exists():
            return None
        disk_guid = str((probe.get("disk") or {}).get("diskGuid", "")).upper()
        for approval in json.loads(path.read_text()):
            guid = str(approval.get("diskGuid", "")).upper()
            if approval.get("unit") == unit_id and GUID.fullmatch(guid) and guid == disk_guid and approval.get("decision"):
                if guid == self.config["image"]["diskGuid"].upper():
                    return None  # the fleet GUID is rewritten anyway; an approval adds nothing
                return guid
        return None

    def userdata_rollback(self, unit_id, raw):
        """The SHA-256 the userdata relocate installer must find in the old p13 range before it points p13 back
        there (AWAI-4332), or None.

        It answers only when userdata-rollbacks.json in --state lists this unit with the fleet disk GUID the probe
        read and a decision, and this server recorded the unit's userdata-copied-<sha256> step (the hash of the 16 GiB
        the installer copied). Without both, the answer has no rollback line and the installer moves userdata."""
        path = self.state / "userdata-rollbacks.json"
        log = self.state / "events.jsonl"
        if not path.exists() or not log.exists():
            return None
        disk_guid = str((json.loads(raw).get("disk") or {}).get("diskGuid", "")).upper()
        if disk_guid != self.config["image"]["diskGuid"].upper():
            return None
        if not any(r.get("unit") == unit_id and str(r.get("diskGuid", "")).upper() == disk_guid and r.get("decision")
                   for r in json.loads(path.read_text())):
            return None
        copied = None
        for line in log.read_text().splitlines():
            try:
                e = json.loads(line)
            except ValueError:
                continue
            m = re.fullmatch(r"userdata-copied-([0-9a-f]{64})", str(e.get("step", "")))
            if e.get("unit") == unit_id and m:
                copied = m.group(1)
        return copied

    def register(self, raw, sender):
        """Return (id, address, wipe GUID or None) for a probe, or raise gen.Refused."""
        try:
            probe = json.loads(raw)
        except ValueError as error:
            raise gen.Refused(f"the probe is not JSON: {error}")
        with self.lock:
            key = gen.flat(str(probe.get("smbiosUuid", "")))
            known = self.units.get(key)
            if known:
                unit_id, address = known["id"], known["address"]
            else:
                unit_id, address = self._new_id(gen.wired_mac(probe)), self._free_address()
            device = gen.build(probe, raw, unit_id, self.reference)
            unit_dir = self.state / "units" / unit_id
            unit_dir.mkdir(exist_ok=True)
            (unit_dir / "probe.json").write_bytes(raw)
            (unit_dir / "device.json").write_text(json.dumps(device, indent=2) + "\n")
            self.units[key] = {**(known or {}), "id": unit_id, "address": address, "mac": gen.wired_mac(probe).lower(),
                               "probeSha256": hashlib.sha256(raw).hexdigest()}
            self._save()
        wipe = self.approved_wipe(unit_id, probe)
        self.event(unit=unit_id, step="probe-registered", sender=sender, address=address, wipe=wipe)
        return unit_id, address, wipe

    def unit_at(self, ip):
        with self.lock:
            for unit in self.units.values():
                if unit["address"].split("/")[0] == ip:
                    return unit["id"]
        return None

    @staticmethod
    def install_step(unit, step, sender, stamp):
        """The FleetInstallStep fleet-ops sync-install-steps records for one event: the same stepId
        (<unit>.<sha256(time|step|sender)[:16]>) and the same UTC time. A value that is not a string goes into the
        digest as JSON, as fleet-ops does (a missing sender is "null", not "None"), and a sender that is not a
        string is left out."""
        js = lambda v: v if isinstance(v, str) else json.dumps(v)
        digest = hashlib.sha256(f"{js(stamp)}|{js(step)}|{js(sender)}".encode()).hexdigest()[:16]
        return osdk.FleetInstallStep(step_id=f"{unit}.{digest}", unit_id=unit, step=js(step)[:200],
                                     sender=sender if isinstance(sender, str) else None,
                                     at=datetime.strptime(stamp, TIME_FORMAT))

    def check_install_step(self, record):
        """Refuses a step the fleet ontology's record-fleet-install-step would refuse (validation only)."""
        response = self.osdk.ontology.actions.record_fleet_install_step(
            step_id=record.step_id, unit_id=record.unit_id, step=record.step, sender=record.sender, at=record.at,
            action_config=osdk.ActionConfig(mode=osdk.ActionMode.VALIDATE_ONLY))
        if response.validation.result is not osdk.ValidationResult.VALID:
            raise ValueError(f"record-fleet-install-step refuses {record.step_id}")

    def install_steps(self, unit):
        """The unit's events as FleetInstallStep objects, oldest first."""
        out = []
        log = self.state / "events.jsonl"
        if not log.exists():
            return out
        for line in log.read_text().splitlines():
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get("unit") == unit and e.get("step") and e.get("time"):
                out.append(self.install_step(unit, e["step"], e.get("sender"), e["time"]))
        return out

    def report(self, sender, step, claimed=None):
        with self.lock:
            known = {u["id"] for u in self.units.values()}
        # A registered id sent by the unit wins; otherwise the unit holding the sender's address.
        unit = claimed if claimed in known else self.unit_at(sender)
        stamp = time.strftime(TIME_FORMAT)
        if unit is not None:
            self.check_install_step(self.install_step(unit, step, sender, stamp))
        with self.lock:
            for record in self.units.values():
                if record["id"] == unit:
                    record["lastStep"], record["lastStepTime"] = step, stamp
                    self._save()
        self.event(unit=unit, step=step, sender=sender, time=stamp)
        if step == "done":
            self.write_pxe_hosts()

    def status(self):
        with self.lock:
            return {"fleet": self.config["fleetId"], "units": sorted(self.units.values(), key=lambda u: u["id"])}


def handler_for(fleet):
    class Handler(BaseHTTPRequestHandler):
        server_version = "awai-fleet/1"

        def log_message(self, fmt, *args):
            sys.stderr.write(f"{self.client_address[0]} {fmt % args}\n")

        def _send(self, code, body, kind="text/plain; charset=utf-8"):
            data = body.encode() if isinstance(body, str) else body
            self.send_response(code)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            if self.path != "/probe":
                return self._send(404, "not found\n")
            length = int(self.headers.get("Content-Length") or 0)
            if not 0 < length <= MAX_PROBE:
                return self._send(413, "probe must be 1 byte to 64 KiB\n")
            raw = self.rfile.read(length)
            try:
                unit_id, address, wipe = fleet.register(raw, self.client_address[0])
            except gen.Refused as error:
                fleet.event(step="probe-refused", sender=self.client_address[0], reason=str(error))
                return self._send(409, f"REFUSED {error}\n")
            rollback = fleet.userdata_rollback(unit_id, raw)
            if rollback:
                fleet.event(unit=unit_id, step="userdata-rollback-offered", sender=self.client_address[0])
            self._send(200, f"id={unit_id}\naddress={address}\n" + (f"wipe={wipe}\n" if wipe else "")
                       + (f"userdata=rollback\nuserdata_sha256={rollback}\n" if rollback else ""))

        def do_GET(self):
            path, _, query = self.path.partition("?")
            if path.startswith("/report/"):
                step = path[len("/report/"):]
                if not STEP.fullmatch(step):
                    return self._send(400, "bad step\n")
                claimed = parse_qs(query).get("unit", [None])[0]
                fleet.report(self.client_address[0], step, claimed)
                return self._send(200, "ok\n")
            if path == "/install-steps":
                unit = parse_qs(query).get("unit", [None])[0]
                if not unit:
                    return self._send(400, "unit is required\n")
                steps = [s.to_dict() for s in fleet.install_steps(unit)]
                return self._send(200, json.dumps({"data": steps}, indent=2) + "\n", "application/json")
            if self.path == "/status":
                return self._send(200, json.dumps(fleet.status(), indent=2) + "\n", "application/json")
            if self.path == f"/{fleet.image_name}" and fleet.image_path.is_file():
                size = fleet.image_path.stat().st_size
                self.send_response(200)
                self.send_header("Content-Type", "application/zstd")
                self.send_header("Content-Length", str(size))
                self.end_headers()
                with fleet.image_path.open("rb") as image:
                    shutil.copyfileobj(image, self.wfile, 1 << 20)
                fleet.event(unit=fleet.unit_at(self.client_address[0]), step="image-served",
                            sender=self.client_address[0])
                return None
            return self._send(404, "not found\n")

    return Handler


def serve(fleet, host, port):
    server = ThreadingHTTPServer((host, port), handler_for(fleet))
    server.daemon_threads = True
    return server


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("fleet", type=Path)
    parser.add_argument("--state", required=True, type=Path)
    parser.add_argument("--images", required=True, type=Path)
    parser.add_argument("--listen", default="10.10.10.22:8777")
    parser.add_argument("--pxe-hosts", type=Path, help="dnsmasq dhcp-hostsfile to write from state/pxe-hosts.json")
    parser.add_argument("--pxe-pid", type=Path, help="dnsmasq pid file; the process gets SIGHUP after each rewrite")
    args = parser.parse_args(argv)
    host, _, port = args.listen.rpartition(":")
    fleet = Fleet(json.loads(args.fleet.read_text()), args.state, args.images, args.pxe_hosts, args.pxe_pid)
    if not fleet.image_path.is_file():
        print(f"warning: {fleet.image_path} is missing; installs will fail at fetching", file=sys.stderr)
    server = serve(fleet, host, int(port))
    print(f"fleet {fleet.config['fleetId']} on http://{args.listen}", file=sys.stderr)
    server.serve_forever()


if __name__ == "__main__":
    main()
