#!/usr/bin/env python3
"""Awai OS installer inspection and diagnostics over CLI or MCP stdio."""
import argparse
import json
import os
from pathlib import Path
import re
import stat
import sys

import core
import diagnostics


MAX_CAPTURE = 2 << 20
MAX_LINES = 256
MAX_REQUEST = 64 << 10
VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26")
STAGES = {
    "started", "checking-image", "image-verified", "preparing-write",
    "lan-diagnostics-ready", "image-verify-fetch", "awaiting-confirmation",
    "install-write", "install-readback", "done", "failed",
}
NVME = re.compile(r"nvme[0-9]+n[0-9]+")


def events(path, capture=False):
    """Read only fixed schema fields. Captured console/kernel text stays out of tools."""
    rows = []
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    try:
        with os.fdopen(os.open(path, flags), "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode):
                raise ValueError("a regular diagnostics file is required")
            if info.st_size > MAX_CAPTURE:
                stream.seek(-MAX_CAPTURE, os.SEEK_END)
                stream.readline(MAX_CAPTURE)
            data = stream.read(MAX_CAPTURE).splitlines()
    except FileNotFoundError:
        return {"events": [], "dropped": False, "available": False}
    for line in data:
        if capture and not line.startswith(b"{"):
            _, marker, line = line.partition(diagnostics.EVENT_PREFIX)
            if not marker:
                continue
        if len(line) > 1024:
            continue
        try:
            event = json.loads(line)
        except (UnicodeError, ValueError):
            continue
        if (not isinstance(event, dict) or event.get("schema") != diagnostics.SCHEMA
                or not isinstance(event.get("stage"), str) or event["stage"] not in STAGES
                or event.get("medium") not in ("usb", "pxe")
                or type(event.get("at")) is not int or event["at"] < 0):
            continue
        row = {key: event[key] for key in ("schema", "medium", "at", "stage")}
        if event.get("written") in ("started", "none"):
            row["written"] = event["written"]
        if isinstance(event.get("code"), str) and re.fullmatch(r"[a-z0-9-]{1,64}", event["code"]):
            row["code"] = event["code"]
        if isinstance(event.get("imageSha256"), str) and re.fullmatch(r"[0-9a-f]{64}", event["imageSha256"]):
            row["imageSha256"] = event["imageSha256"]
        if type(event.get("partitions")) is int and 1 <= event["partitions"] <= 128:
            row["partitions"] = event["partitions"]
        if isinstance(event.get("targetDevice"), str) and NVME.fullmatch(event["targetDevice"]):
            row["targetDevice"] = event["targetDevice"]
        if type(event.get("targetBytes")) is int and 0 < event["targetBytes"] <= 1 << 60:
            row["targetBytes"] = event["targetBytes"]
        rows.append(row)
    return {"events": rows[-MAX_LINES:], "dropped": info.st_size > MAX_CAPTURE or len(rows) > MAX_LINES,
            "available": True}


def disk_summary(disk):
    return {"device": disk["name"], "size": disk["size"],
            "model": "".join(c for c in disk.get("model", "") if c.isprintable())[:100],
            "serialTail": (disk.get("serial") or "").strip()[-4:]}


class Installer:
    def __init__(self, work, media, capture=None, host=None):
        self.work, self.media, self.capture = work, media, capture
        self.host = host or core.Host()

    def read_events(self):
        return events(self.capture or Path(self.work) / diagnostics.EVENT_FILE, capture=self.capture is not None)

    def status(self):
        history = self.read_events()
        if self.capture is not None:
            return {"source": "operator-capture", "latest": history["events"][-1] if history["events"] else None,
                    "available": history["available"], "live": False}
        installer = core.status(self.work)
        fields = ("state", "step", "fraction", "written", "partitions", "updatedAt")
        state = {key: installer[key] for key in fields if key in installer}
        if installer.get("error"):
            state["code"] = installer["error"].get("code", "internal")
        return {"source": "local-installer", "state": state, "diagnosticsAvailable": history["available"]}

    def targets(self):
        if self.capture is not None:
            latest = self.status()["latest"] or {}
            target = latest.get("targetDevice")
            if latest.get("medium") != "pxe" or not target or latest.get("stage") != "awaiting-confirmation":
                return {"source": "operator-capture", "live": False, "targets": []}
            return {"source": "operator-capture", "live": False,
                    "targets": [{"device": target, "size": latest.get("targetBytes")}]}
        # review() never takes a used SSD, even where the screen installer may erase one, so do not call it eligible here.
        return {"targets": [dict(disk_summary(disk), eligible=not disk["problems"], problems=disk["problems"])
                            for disk in core.list_disks(self.host, self.media)]}

    def review(self, device):
        if not isinstance(device, str) or not NVME.fullmatch(device):
            raise ValueError("choose a whole NVMe device name")
        if self.capture is not None:
            latest = self.status()["latest"] or {}
            if (latest.get("medium"), latest.get("stage"), latest.get("targetDevice")) != (
                "pxe", "awaiting-confirmation", device
            ) or "imageSha256" not in latest:
                raise ValueError("the capture has no pending confirmation for this device")
            return {"target": {"device": device, "size": latest.get("targetBytes")},
                    "imageSha256": latest["imageSha256"], "pinSource": "operator-capture", "live": False,
                    "next": "verify-live-session-and-confirm-on-installer"}
        identity = core.confirm_target(self.host, self.media, device)
        archive, image = core.load_pins(self.media)
        return {"target": disk_summary(identity), "imageSha256": image, "archiveSha256": archive,
                "pinSource": "media", "next": "confirm-on-installer"}

    def report(self):
        return {"schema": "awai.installer.diagnostics.v1", "status": self.status(), **self.read_events()}


TOOLS = [
    ("installer_status", "Read the current USB installer state or the last event in a configured capture.", {}),
    ("installer_events", "Read structured diagnostics from the configured USB or PXE capture.", {}),
    ("installer_targets", "List eligible disks on USB or show the target in the latest PXE confirmation event.", {}),
    ("installer_review", "Prepare review of a USB target or a recorded PXE confirmation and its image pin.",
     {"device": {"type": "string", "pattern": r"^nvme[0-9]+n[0-9]+$"}}),
]


def tool_call(installer, params):
    name = params.get("name")
    args = params.get("arguments", {})
    info = next((item for item in TOOLS if item[0] == name), None)
    if not info or not isinstance(args, dict) or set(args) != set(info[2]):
        raise ValueError("unknown tool or invalid arguments")
    methods = {"installer_status": installer.status, "installer_events": installer.read_events,
               "installer_targets": installer.targets, "installer_review": installer.review}
    try:
        result = methods[name](**args)
    except core.Refusal as exc:
        return {"content": [{"type": "text", "text": exc.code}], "isError": True}
    except (OSError, ValueError):
        return {"content": [{"type": "text", "text": "Installer input or diagnostics unavailable."}], "isError": True}
    return {"content": [{"type": "text", "text": json.dumps(result, ensure_ascii=True)}],
            "structuredContent": result}


def mcp(installer):
    """MCP JSON-RPC over stdio. Only the four declared tools cross this boundary."""
    initialized = False
    while data := sys.stdin.buffer.readline(MAX_REQUEST + 1):
        if len(data) > MAX_REQUEST:
            return 1
        ident = None
        try:
            message = json.loads(data)
        except (UnicodeError, ValueError):
            error = {"code": -32700, "message": "Parse error"}
        else:
            error = {"code": -32600, "message": "Invalid request"}
            if (isinstance(message, dict) and message.get("jsonrpc") == "2.0"
                    and isinstance(message.get("method"), str)):
                method = message["method"]
                if "id" not in message:
                    continue
                if type(message["id"]) in (str, int):
                    ident = message["id"]
                    params = message.get("params", {})
                    if isinstance(params, dict):
                        error = None
                        if method == "initialize" and not initialized:
                            version = params.get("protocolVersion")
                            version = version if version in VERSIONS else VERSIONS[0]
                            result = {"protocolVersion": version, "capabilities": {"tools": {}},
                                      "serverInfo": {"name": "awai-installer", "version": "1.0.0"}}
                            initialized = True
                        elif method == "ping":
                            result = {}
                        elif method == "tools/list" and initialized:
                            result = {"tools": [{"name": name, "description": description,
                                                 "inputSchema": {"type": "object", "properties": props,
                                                                 "required": list(props),
                                                                 "additionalProperties": False},
                                                 "annotations": {"readOnlyHint": True}}
                                                for name, description, props in TOOLS]}
                        elif method == "tools/call" and initialized:
                            try:
                                result = tool_call(installer, params)
                            except (TypeError, ValueError):
                                error = {"code": -32602, "message": "Invalid tool arguments"}
                        else:
                            error = {"code": -32601, "message": "Method not found"}
        response = {"jsonrpc": "2.0", "id": ident}
        response.update({"error": error} if error is not None else {"result": result})
        print(json.dumps(response, ensure_ascii=True), flush=True)
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work-dir", default=core.DEFAULT_WORK)
    parser.add_argument("--media-dir", default=core.DEFAULT_MEDIA)
    parser.add_argument("--capture", type=Path, help="operator-owned serial or PXE kernel log")
    commands = parser.add_subparsers(dest="command", required=True)
    for command in ("status", "events", "targets", "export", "mcp"):
        commands.add_parser(command)
    review = commands.add_parser("review")
    review.add_argument("device")
    args = parser.parse_args()
    installer = Installer(args.work_dir, args.media_dir, args.capture)
    if args.command == "mcp":
        return mcp(installer)
    try:
        actions = {"status": installer.status, "events": installer.read_events,
                   "targets": installer.targets, "export": installer.report}
        result = installer.review(args.device) if args.command == "review" else actions[args.command]()
    except (core.Refusal, OSError, ValueError) as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
