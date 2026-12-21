"""AWAI-4316: the fleet installer and its LAN server register units and hand out plain data only."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import hashlib
import json
import shutil
import subprocess
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

HERE = Path(__file__).resolve().parent
FLEET_FILE = HERE / "devices" / "fleets" / "7735hs-fleet-1.json"


def load_module(name, file):
    spec = spec_from_file_location(name, HERE / file)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


server_mod = load_module("fleet_server", "lab/fleet-server.py")
autorun = load_module("gen_installer_autorun", "gen-installer-autorun.py")
units = load_module("test_gen_device_json", "test_gen_device_json.py")


class FleetInstallerTest(unittest.TestCase):
    def test_golden(self):
        fleet = json.loads(FLEET_FILE.read_text())
        golden = HERE / "devices" / "fleets" / "golden" / "7735hs-fleet-1.autorun.sh"
        self.assertEqual(autorun.render_fleet(fleet), golden.read_text())
        for shell in ("bash", "dash"):
            if shutil.which(shell):
                subprocess.run([shell, "-n", str(golden)], check=True)

    def test_script_runs_no_server_text(self):
        script = autorun.render_fleet(json.loads(FLEET_FILE.read_text()))
        self.assertNotIn(". /run/plan", script)
        self.assertNotIn("sh /run/plan", script)
        self.assertIn("case \"$address\" in 10.10.10.*/24) ;;", script)
        self.assertIn("EXISTING_DATA_NOT_WRITTEN", script)
        self.assertNotIn("sgdisk -U", script)  # the image carries the fleet disk GUID
        # A wipe is only of the exact GUID the server sent; without one, a foreign disk is still refused.
        self.assertIn('elif test -n "$wipe" && sgdisk -p "$disk" | grep -Fxq "Disk identifier (GUID): $wipe"; then', script)
        self.assertIn("[0-9A-F]\\{8\\}-", script)
        self.assertTrue(script.endswith("report done\necho AWAI_FACTORY_WRITTEN\nreport rebooting\nsleep 5\nreboot -f\n"))

    def test_relocate_userdata_golden_writes_no_image_and_copies_before_the_gpt_changes(self):
        """AWAI-4332: the one-time step for installed units keeps /data and writes no image."""
        fleet = json.loads(FLEET_FILE.read_text())
        golden = HERE / "devices" / "fleets" / "golden" / "7735hs-fleet-1.relocate-userdata.autorun.golden"
        script = autorun.render_fleet(fleet, mode="relocate-userdata")
        self.assertEqual(script, golden.read_text())
        for shell in ("bash", "dash"):
            if shutil.which(shell):
                subprocess.run([shell, "-n", str(golden)], check=True)
        for absent in ("wget -T 35", "zstd -dc", "bs=4M", "approved-wipe", "mke2fs", "drop_caches", "/proc/sys"):
            self.assertNotIn(absent, script)
        self.assertIn('grep -Fxq "Disk identifier (GUID): $device_guid" || { report not-a-fleet-disk;', script)
        copy = script.index("dd if=\"$disk\" of=\"$disk\" bs=1M skip=13124 seek=29509 count=16384 conv=notrunc,fsync")
        verify = script.index('test "${a%% *}" = "${b%% *}"')
        # The initrd mounts /proc read-only: read-backs bypass the page cache instead of dropping it.
        self.assertEqual(script.count("iflag=direct 2>/dev/null | sha256sum)"), 3)
        move = script.index('sgdisk -d 13 -n "13:60434432:$end"')
        self.assertLess(copy, verify)
        self.assertLess(verify, move)
        self.assertIn("report userdata-already-relocated; return 0", script)
        self.assertTrue(script.endswith('report done\necho "AWAI_USERDATA_${userdata_mode:-relocate}_DONE"\nreport rebooting\nsleep 5\nreboot -f\n'))
        # The same installer rolls back only on the fleet server's answer, after hashing the old range.
        choose = script.index('if [ "$userdata_mode" = rollback ]; then rollback_userdata; else relocate_userdata; fi')
        self.assertLess(script.index("userdata_mode=$(sed -n 's/^userdata=\\(rollback\\)$/\\1/p' /run/plan)"), choose)
        check = script.index('test "${a%% *}" = "$userdata_sha" || { report userdata-rollback-old-range-changed;')
        self.assertLess(check, script.index('sgdisk -d 13 -n "13:26877952:60432383"'))

    def test_install_can_relocate_userdata_after_the_readback(self):
        fleet = json.loads(FLEET_FILE.read_text())
        self.assertNotIn("relocate_userdata", autorun.render_fleet(fleet))
        fleet["image"]["relocateUserdata"] = "copy"
        script = autorun.render_fleet(fleet)
        self.assertLess(script.index("report readback-verified"), script.index("\nrelocate_userdata\n"))
        self.assertLess(script.index("\nrelocate_userdata\n"), script.index('sgdisk -v "$disk"'))
        fleet["image"]["relocateUserdata"] = "format"
        with self.assertRaises(SystemExit):
            autorun.render_fleet(fleet)
        with self.assertRaises(SystemExit):
            autorun.render_fleet(json.loads(FLEET_FILE.read_text()), mode="wipe")

    def test_overlapping_pools_are_refused(self):
        fleet = json.loads(FLEET_FILE.read_text())
        fleet["lanPool"]["last"] = 210
        with self.assertRaises(SystemExit):
            autorun.render_fleet(fleet)


class FleetServerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        config = json.loads(FLEET_FILE.read_text())
        self.image = b"\x28\xb5\x2f\xfd" + b"fleet image" * 100
        (root / "images").mkdir()
        (root / "images" / config["image"]["url"].rsplit("/", 1)[1]).write_bytes(self.image)
        self.fleet = server_mod.Fleet(config, root / "state", root / "images")
        self.server = server_mod.serve(self.fleet, "127.0.0.1", 0)
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def post(self, raw):
        request = urllib.request.Request(f"{self.base}/probe", data=raw, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(request) as response:
                return response.status, response.read().decode()
        except urllib.error.HTTPError as error:
            return error.code, error.read().decode()

    def get(self, path):
        try:
            with urllib.request.urlopen(f"{self.base}{path}") as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()

    def test_register_report_and_serve(self):
        raw, _ = units.probe()
        self.assertEqual(self.post(raw), (200, "id=7735hs-610001\naddress=10.10.10.31/24\n"))
        self.assertEqual(self.post(raw), (200, "id=7735hs-610001\naddress=10.10.10.31/24\n"))  # same unit again
        _, other = units.probe()
        other["smbiosUuid"] = "11111111-2222-3333-4444-555555555555"
        other["nics"][0]["mac"] = "0c:47:aa:61:00:01"  # same last 3 bytes as the first unit
        self.assertEqual(self.post(json.dumps(other).encode()), (200, "id=7735hs-610001-2\naddress=10.10.10.32/24\n"))
        device = json.loads((Path(self.tmp.name) / "state/units/7735hs-610001/device.json").read_text())
        self.assertEqual(device["gpt"]["diskGuid"], "DE8E770F-775E-4D96-8ACD-E3AF4ED8DF1D")
        self.assertEqual(device["uefiKeys"], "undecided")

        # 127.0.0.1 is no unit's address, so this report has no unit; the event is still kept.
        self.assertEqual(self.get("/report/fetching")[0], 200)
        self.fleet.report("10.10.10.31", "writing")
        self.assertEqual(self.get("/report/fetching?unit=7735hs-610001-2")[0], 200)
        self.assertEqual(self.get("/report/blank-disk?unit=not-registered")[0], 200)
        status = json.loads(self.get("/status")[1])
        self.assertEqual([(u["id"], u.get("lastStep")) for u in status["units"]],
                         [("7735hs-610001", "writing"), ("7735hs-610001-2", "fetching")])
        events = [json.loads(e) for e in (Path(self.tmp.name) / "state/events.jsonl").read_text().splitlines()]
        self.assertEqual(events[-1]["unit"], None)  # an unknown claimed id is not recorded as a unit

        name = self.fleet.image_name
        self.assertEqual(self.get(f"/{name}"), (200, self.image))
        self.assertEqual(self.get("/../units.json")[0], 404)
        self.assertEqual(self.get("/units.json")[0], 404)
        self.assertEqual(self.get("/report/a;reboot")[0], 400)

    def test_install_steps_are_fleet_ontology_objects(self):
        """codex:awaios-polyglot-osdk: the generated fleet client types the steps, with fleet-ops' stepId and time."""
        # Values from fleet-ops.mts sync-install-steps for the same event (sha256 slice, Date.toISOString()).
        step = self.fleet.install_step("7735hs-610001", "writing", "10.10.10.31", "2026-12-16T10:20:30+0900")
        self.assertIsInstance(step, server_mod.osdk.FleetInstallStep)
        self.assertEqual(step.to_dict(), {"stepId": "7735hs-610001.a0fc7c5b4b7b1e30", "unitId": "7735hs-610001",
                                          "step": "writing", "sender": "10.10.10.31", "at": "2026-12-16T01:20:30.000Z"})
        self.fleet.check_install_step(step)
        # An event without a sender: fleet-ops hashes JSON null ("null") and leaves sender out.
        stamp = "2026-12-16T10:20:30+0900"
        nulled = self.fleet.install_step("7735hs-610001", "writing", None, stamp)
        digest = hashlib.sha256(f"{stamp}|writing|null".encode()).hexdigest()[:16]
        self.assertEqual(nulled.to_dict(), {"stepId": f"7735hs-610001.{digest}", "unitId": "7735hs-610001",
                                            "step": "writing", "at": "2026-12-16T01:20:30.000Z"})
        raw, _ = units.probe()
        self.post(raw)
        self.assertEqual(self.get("/report/writing?unit=7735hs-610001")[0], 200)
        self.assertEqual(self.get("/report/fetching")[0], 200)  # no unit: an event, not a FleetInstallStep
        code, body = self.get("/install-steps?unit=7735hs-610001")
        self.assertEqual(code, 200)
        listed = json.loads(body)["data"]
        self.assertEqual([s["step"] for s in listed], ["probe-registered", "writing"])
        self.assertTrue(all(s["stepId"].startswith("7735hs-610001.") and s["at"].endswith("Z") for s in listed))
        self.assertEqual(self.get("/install-steps")[0], 400)
        with self.assertRaises(server_mod.osdk.OsdkError):
            server_mod.osdk.FleetInstallStep(step_id="", unit_id="u")

    def test_wipe_needs_an_approval_for_this_unit_and_disk(self):
        _, probe = units.probe()
        guid = "1111AAAA-2222-4333-8444-555566667777"
        probe["disk"]["diskGuid"] = guid
        raw = json.dumps(probe).encode()
        self.assertEqual(self.post(raw), (200, "id=7735hs-610001\naddress=10.10.10.31/24\n"))
        approvals = Path(self.tmp.name) / "state" / "wipe-approvals.json"
        # A probe that read no GUID is never approved, even with an approval naming an empty GUID.
        _, blank = units.probe()
        approvals.write_text(json.dumps([{"unit": "7735hs-610001", "diskGuid": "", "decision": "x"}]))
        self.assertEqual(self.post(json.dumps(blank).encode())[1], "id=7735hs-610001\naddress=10.10.10.31/24\n")
        for wrong in ([{"unit": "7735hs-999999", "diskGuid": guid, "decision": "x"}],     # another unit
                      [{"unit": "7735hs-610001", "diskGuid": "C6138627-326F-473F-988A-11488443072D", "decision": "x"}],  # another disk
                      [{"unit": "7735hs-610001", "diskGuid": guid}]):                      # no decision named
            approvals.write_text(json.dumps(wrong))
            self.assertEqual(self.post(raw), (200, "id=7735hs-610001\naddress=10.10.10.31/24\n"))
        approvals.write_text(json.dumps([{"unit": "7735hs-610001", "diskGuid": guid.lower(), "decision": "owner, chat, 2026-12-07"}]))
        self.assertEqual(self.post(raw), (200, f"id=7735hs-610001\naddress=10.10.10.31/24\nwipe={guid.upper()}\n"))
        approvals.unlink()
        self.assertEqual(self.post(raw)[1], "id=7735hs-610001\naddress=10.10.10.31/24\n")

    def test_userdata_rollback_needs_an_approval_and_the_reported_copy(self):
        # AWAI-4332: the relocate installer rolls back only on this answer, and checks the old range against the hash.
        _, probe = units.probe()
        fleet_guid = json.loads(FLEET_FILE.read_text())["image"]["diskGuid"]
        probe["disk"]["diskGuid"] = fleet_guid
        raw = json.dumps(probe).encode()
        plain = "id=7735hs-610001\naddress=10.10.10.31/24\n"
        self.assertEqual(self.post(raw), (200, plain))
        rollbacks = Path(self.tmp.name) / "state" / "userdata-rollbacks.json"
        approval = {"unit": "7735hs-610001", "diskGuid": fleet_guid, "decision": "owner, item 1329, 2026-12-19"}
        rollbacks.write_text(json.dumps([approval]))
        self.assertEqual(self.post(raw)[1], plain)  # no userdata-copied step reported yet
        sha = "ab" * 32
        self.get(f"/report/userdata-copied-{sha}?unit=7735hs-610001")
        self.assertEqual(self.post(raw)[1], plain + f"userdata=rollback\nuserdata_sha256={sha}\n")
        for wrong in ({**approval, "unit": "7735hs-999999"}, {**approval, "diskGuid": "1111AAAA-2222-4333-8444-555566667777"},
                      {k: v for k, v in approval.items() if k != "decision"}):
            rollbacks.write_text(json.dumps([wrong]))
            self.assertEqual(self.post(raw)[1], plain)
        rollbacks.write_text(json.dumps([approval]))
        other = dict(probe, disk=dict(probe["disk"], diskGuid="1111AAAA-2222-4333-8444-555566667777"))
        self.assertEqual(self.post(json.dumps(other).encode())[1], plain)  # not the fleet disk
        rollbacks.unlink()
        self.assertEqual(self.post(raw)[1], plain)

    def test_pxe_hosts_ignore_a_unit_once_it_is_done(self):
        root = Path(self.tmp.name)
        hosts, pid = root / "pxe.hosts", root / "dnsmasq.pid"
        (root / "state" / "pxe-hosts.json").write_text(json.dumps([
            {"mac": "0C:47:A9:61:00:01", "address": "10.10.10.99"}, {"mac": "0c:47:a9:61:00:02", "address": "10.10.10.98"}]))
        fleet = server_mod.Fleet(json.loads(FLEET_FILE.read_text()), root / "state", root / "images", hosts, pid)
        self.assertEqual(hosts.read_text(), "0c:47:a9:61:00:01,10.10.10.99\n0c:47:a9:61:00:02,10.10.10.98\n")
        raw, _ = units.probe()
        unit_id, _, _ = fleet.register(raw, "10.10.10.102")
        fleet.report("10.10.10.31", "writing", unit_id)
        self.assertIn("0c:47:a9:61:00:01,10.10.10.99", hosts.read_text())
        pid.write_text("999999999\n")  # no such process: recorded, not fatal
        fleet.report("10.10.10.31", "done", unit_id)
        self.assertEqual(hosts.read_text(), "0c:47:a9:61:00:01,ignore\n0c:47:a9:61:00:02,10.10.10.98\n")
        events = (root / "state" / "events.jsonl").read_text()
        self.assertIn("pxe-reload-failed", events)
        (root / "state" / "pxe-hosts.json").write_text(json.dumps([{"mac": "0c:47:a9:61:00:01;", "address": "x"}]))
        with self.assertRaises(ValueError):
            fleet.write_pxe_hosts()

    def test_refusals(self):
        _, probe = units.probe(cpu="AMD Ryzen 5 6600H with Radeon Graphics")
        code, body = self.post(json.dumps(probe).encode())
        self.assertEqual(code, 409)
        self.assertIn("not the reference", body)
        self.assertEqual(self.post(b"not json")[0], 409)
        self.assertEqual(json.loads(self.get("/status")[1])["units"], [])
        events = (Path(self.tmp.name) / "state/events.jsonl").read_text().splitlines()
        self.assertTrue(all(json.loads(e)["step"] == "probe-refused" for e in events))

    def test_pool_runs_out(self):
        self.fleet.config["lanPool"]["last"] = 31
        raw, _ = units.probe()
        self.assertEqual(self.post(raw)[0], 200)
        _, other = units.probe()
        other["smbiosUuid"] = "11111111-2222-3333-4444-555555555555"
        code, body = self.post(json.dumps(other).encode())
        self.assertEqual((code, body), (409, "REFUSED the LAN pool is used up\n"))


if __name__ == "__main__":
    unittest.main()
