import io
import json
import os
from pathlib import Path
import pty
import select
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from contextlib import redirect_stdout

import fakes
import agent
import core
import diagnostics
import text_installer


class AgentTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def test_usb_review_checks_target_and_pins_without_starting_install(self):
        world = fakes.World()
        self.addCleanup(world.cleanup)
        support = agent.Installer(world.work, world.media, host=world.host)
        initial = support.targets()["targets"]
        self.assertTrue(any(target["device"] == "nvme0n1" and target["eligible"] for target in initial))
        self.assertEqual(support.review("nvme0n1")["imageSha256"], world.raw_sha)
        with self.assertRaises(ValueError):
            support.review("../../dev/nvme0n1")
        self.assertFalse((world.work / "request.json").exists())
        self.assertFalse((world.work / "write-started").exists())

    def test_usb_targets_are_eligible_exactly_when_review_accepts_them(self):
        for setting in (False, True):
            for children in ([], [{}], [{"mount": "/data"}]):
                with self.subTest(setting=setting, children=children):
                    world = fakes.World()
                    self.addCleanup(world.cleanup)
                    if setting:
                        world.allow_overwrite()
                    world.edit_disk("nvme0n1", children=children)
                    support = agent.Installer(world.work, world.media, host=world.host)
                    target = next(t for t in support.targets()["targets"] if t["device"] == "nvme0n1")
                    try:
                        support.review("nvme0n1")
                        accepted = True
                    except core.Refusal:
                        accepted = False
                    self.assertEqual(target["eligible"], accepted)
                    self.assertEqual(accepted, children == [])

    def test_usb_keeps_only_structured_details_in_export(self):
        support = self.root / "support"
        support.mkdir()
        with mock.patch.dict(os.environ, AWAI_DIAGNOSTICS_DIR=str(support)):
            diagnostics.emit(self.root, "done", written="started", partitions=11)
        path = self.root / diagnostics.EVENT_FILE
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(path.read_bytes(), (support / path.name).read_bytes())
        report = agent.Installer(self.root, self.root).report()
        self.assertEqual(report["events"][0]["partitions"], 11)
        self.assertNotIn(str(self.root), json.dumps(report))

    def test_usb_serial_mirror_uses_a_separate_port(self):
        master, slave = pty.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        with mock.patch.object(diagnostics.os, "open", side_effect=lambda *a: os.dup(slave)):
            diagnostics.serial_write(b'{"stage":"done"}\n')
        readable, _, _ = select.select([master], [], [], 1)
        self.assertEqual(readable, [master])
        self.assertEqual(os.read(master, 1024), b'AWAI_INSTALL_EVENT {"stage":"done"}\r\n')

    def test_raw_text_fallback_detail_stays_private(self):
        user_output = io.StringIO()
        with redirect_stdout(user_output):
            code = text_installer.report({"state": "failed", "written": "started",
                                          "error": {"code": "readback", "step": 3, "detail": "internal command xyz"}})
        self.assertEqual(code, 1)
        self.assertIn("SSD may be partly written", user_output.getvalue())
        self.assertNotIn("internal command xyz", user_output.getvalue())

    def test_pxe_capture_filters_noise_and_marks_readiness_as_recorded(self):
        capture, expected = self.pxe_capture()
        support = agent.Installer(self.root, self.root, capture)
        self.assertEqual(support.status()["latest"]["targetDevice"], "nvme1n1")
        self.assertFalse(support.status()["live"])
        self.assertEqual(support.review("nvme1n1")["imageSha256"], expected)
        with self.assertRaises(ValueError):
            support.review("nvme0n1")
        report = support.report()
        self.assertEqual(len(report["events"]), 1)
        self.assertNotIn("raw diagnostic", json.dumps(report))

    def pxe_capture(self):
        expected = "a" * 64
        event = {"schema": diagnostics.SCHEMA, "medium": "pxe", "at": 1795934500, "stage": "awaiting-confirmation",
                 "targetDevice": "nvme1n1", "targetBytes": 68719476736, "imageSha256": expected,
                 "detail": "raw diagnostic unfit for agent input"}
        capture = self.root / "pxe.log"
        capture.write_text("noise\n6,1,200,-;AWAI_INSTALL_EVENT " + json.dumps(event) + "\n")
        return capture, expected

    def test_mcp_stdio_wire_supports_review_and_no_write_method(self):
        capture, expected = self.pxe_capture()
        server = Path(agent.__file__)
        requests = [
            {"id": 1, "method": "initialize", "params": {"protocolVersion": "2025-11-25", "capabilities": {},
                                                         "clientInfo": {"name": "test", "version": "1"}}},
            {"method": "notifications/initialized"},
            {"id": 2, "method": "tools/list"},
            {"id": 3, "method": "tools/call", "params": {"name": "installer_review",
                                                         "arguments": {"device": "nvme1n1"}}},
            {"id": 4, "method": "tools/call", "params": {"name": "installer_apply", "arguments": {}}},
            {"id": 5, "method": "tools/call", "params": {"name": "installer_review",
                                                         "arguments": {"device": "nvme1n1", "confirmed": True}}},
        ]
        result = subprocess.run([sys.executable, str(server), "--capture", str(capture), "mcp"],
                                input="".join(json.dumps({"jsonrpc": "2.0", **req}) + "\n" for req in requests),
                                text=True, capture_output=True, check=True, timeout=10)
        self.assertEqual(result.stderr, "")
        rows = {row["id"]: row for row in map(json.loads, result.stdout.splitlines())}
        self.assertEqual(set(rows), {1, 2, 3, 4, 5})
        self.assertEqual(rows[1]["result"]["protocolVersion"], "2025-11-25")
        self.assertEqual(len(rows[2]["result"]["tools"]), 4)
        self.assertEqual(rows[3]["result"]["structuredContent"]["imageSha256"], expected)
        self.assertEqual(rows[4]["error"]["code"], -32602)
        self.assertEqual(rows[5]["error"]["code"], -32602)
