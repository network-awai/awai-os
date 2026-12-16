"""codex:awaios-polyglot-osdk: the generated Python ontology clients and their stdlib runtime.

    python3 -I polyglot/python/test_awai_osdk.py
"""
import datetime as dt
import importlib
import json
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

ROOT = Path(__file__).resolve().parent / "awai_osdk"
spec = spec_from_file_location("awai_osdk", ROOT / "__init__.py", submodule_search_locations=[str(ROOT)])
package = module_from_spec(spec)
sys.modules["awai_osdk"] = package
spec.loader.exec_module(package)
fleet = importlib.import_module("awai_osdk.fleet")
home = importlib.import_module("awai_osdk.home")
pipeline = importlib.import_module("awai_osdk.pipeline")
decision = importlib.import_module("awai_osdk.decision")

VALIDATE = fleet.ActionConfig(mode=fleet.ActionMode.VALIDATE_ONLY)


class ObjectTypes(unittest.TestCase):
    def test_primary_key_and_types_are_checked(self):
        unit = fleet.FleetUnit(unit_id="u1", wired_mac="aa:bb:cc:dd:ee:ff")
        self.assertEqual(unit.to_dict(), {"unitId": "u1", "wiredMac": "aa:bb:cc:dd:ee:ff"})
        self.assertEqual(unit.__primary_key__, "u1")
        self.assertEqual(fleet.FleetUnit.from_dict({"unitId": "u1", "wiredMac": "aa:bb:cc:dd:ee:ff", "extra": 1}), unit)
        for bad in (dict(unit_id=""), dict(unit_id=None), dict(unit_id=3), dict(unit_id="u", updated_at="yesterday")):
            with self.assertRaises(fleet.OsdkError):
                fleet.FleetUnit(**bad)
        with self.assertRaises(fleet.OsdkError):
            fleet.BootObservation(observation_id="o", boot_index=True)  # a bool is not an integer
        with self.assertRaises(fleet.OsdkError):
            fleet.BootObservation(observation_id="o", boot_index=2 ** 31)

    def test_datetime_becomes_utc_iso(self):
        at = dt.datetime(2026, 12, 16, 10, 20, 30, tzinfo=dt.timezone(dt.timedelta(hours=9)))
        self.assertEqual(fleet.FleetInstallStep(step_id="s", at=at).at, "2026-12-16T01:20:30.000Z")
        with self.assertRaises(fleet.OsdkError):
            fleet.FleetInstallStep(step_id="s", at=dt.datetime(2026, 12, 16))  # no zone

    def test_home_matches_the_ontology(self):
        self.assertEqual([p.api_name for p in home.HomeDevice.__ontology_object_type__.properties][:3], ["deviceId", "platform", "locale"])
        self.assertEqual(home.ONTOLOGY_API_NAME, "awai-home")
        self.assertEqual(home.HomeApp(app_id="a", paused="unknown").to_dict(), {"appId": "a", "paused": "unknown"})


class Actions(unittest.TestCase):
    def test_validate_only_changes_nothing(self):
        client = fleet.FoundryClient()
        ok = client.ontology.actions.register_fleet_unit(unit_id="u1", action_config=VALIDATE)
        self.assertIs(ok.validation.result, fleet.ValidationResult.VALID)
        self.assertEqual(client.ontology.objects.FleetUnit.take(10), [])
        bad = client.ontology.actions.register_fleet_unit(unit_id="u1", updated_at="not a time", action_config=VALIDATE)
        self.assertIs(bad.validation.result, fleet.ValidationResult.INVALID)
        self.assertIs(bad.validation.parameters["updatedAt"].result, fleet.ValidationResult.INVALID)
        missing = client.ontology.actions.register_fleet_unit(fleet_id="f", action_config=VALIDATE)
        self.assertIn("FleetUnit primary key missing", missing.validation.submission_criteria)

    def test_apply_follows_the_rules(self):
        client = fleet.FoundryClient()
        actions, objects = client.ontology.actions, client.ontology.objects
        edits = actions.register_fleet_unit(unit_id="u1", fleet_id="f1",
                                            action_config=fleet.ActionConfig(return_edits=fleet.ReturnEditsMode.ALL)).edits
        self.assertEqual(edits, (fleet.ObjectEdit("addObject", "FleetUnit", "u1"),))
        actions.register_fleet_unit(unit_id="u2", fleet_id="f2")
        with self.assertRaises(fleet.ActionValidationError) as again:
            actions.register_fleet_unit(unit_id="u1")
        self.assertIn("ALREADY_EXISTS FleetUnit u1", str(again.exception))
        actions.update_fleet_unit(object_to_modify_parameter="u1", notes="racked")
        self.assertEqual(objects.FleetUnit.get("u1").notes, "racked")
        self.assertEqual(objects.FleetUnit.get("u1").fleet_id, "f1")
        with self.assertRaises(fleet.ActionValidationError):
            actions.update_fleet_unit(object_to_modify_parameter="nope", notes="x")
        with self.assertRaises(fleet.OsdkError):
            objects.FleetUnit.get("nope")
        U = fleet.FleetUnit.object_type
        self.assertEqual([u.unit_id for u in objects.FleetUnit.where(U.fleet_id == "f2").iterate()], ["u2"])
        self.assertEqual([u.unit_id for u in objects.FleetUnit.where(U.fleet_id != "f2").iterate()], ["u1"])
        self.assertEqual([u.unit_id for u in objects.FleetUnit.where(U.notes.is_null()).iterate()], ["u2"])
        self.assertEqual(objects.FleetUnit.count().compute(), 2)
        self.assertEqual(len(objects.FleetUnit.take(1)), 1)

    def test_required_parameters(self):
        client = decision.FoundryClient()
        spec = decision.ACTION_TYPES["record-owner-choice"]
        self.assertEqual([p.api_name for p in spec.parameters if p.required], ["objectToModifyParameter"])
        missing = client.ontology.actions._apply("record-owner-choice", {}, VALIDATE)
        self.assertEqual(missing.validation.parameters["objectToModifyParameter"].evaluated_constraints, ("required",))
        with self.assertRaises(TypeError):  # the generated signature makes it a required keyword
            client.ontology.actions.record_owner_choice(action_config=VALIDATE)

    def test_interface_edits_fail_closed_locally(self):
        client = pipeline.FoundryClient()
        with self.assertRaises(pipeline.OsdkError) as refused:
            client.ontology.actions._apply("modify-pipeline-execution-stage", {"interfaceObjectToModifyParameter": "x"}, VALIDATE)
        self.assertEqual(refused.exception.code, "UNSUPPORTED_RULE")

    def test_journal_persists_and_folds(self):
        with tempfile.TemporaryDirectory() as tmp:
            first = fleet.FoundryClient(fleet.JournalBackend(tmp))
            first.ontology.actions.register_fleet_unit(unit_id="u1")
            first.ontology.actions.update_fleet_unit(object_to_modify_parameter="u1", notes="n")
            first.ontology.actions.register_fleet_unit(unit_id="u2", action_config=VALIDATE)  # not journaled
            lines = [json.loads(x) for x in (Path(tmp) / "actions.jsonl").read_text().splitlines()]
            self.assertEqual([(x["seq"], x["action"], x["mirror"]) for x in lines],
                             [(1, "register-fleet-unit", "local:journal"), (2, "update-fleet-unit", "local:journal")])
            again = fleet.FoundryClient(fleet.JournalBackend(tmp))
            self.assertEqual(again.ontology.objects.FleetUnit.get("u1").notes, "n")
            again.ontology.actions.register_fleet_unit(unit_id="u3")
            self.assertEqual(json.loads((Path(tmp) / "actions.jsonl").read_text().splitlines()[-1])["seq"], 3)


class Loopback(unittest.TestCase):
    def test_non_loopback_and_missing_token_are_refused(self):
        for url in ("http://10.10.10.22:8080", "https://example.com", "http://user:pw@127.0.0.1:1", "file:///etc/passwd", ""):
            with self.assertRaises(fleet.OsdkError) as refused:
                fleet.LoopbackBackend(url, token="t")
            self.assertEqual(refused.exception.code, "NON_LOOPBACK_REFUSED")
        with self.assertRaises(fleet.OsdkError):
            fleet.LoopbackBackend("http://127.0.0.1:1", token="")

    def test_foundry_v2_calls(self):
        seen = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format, *args):  # noqa: A002 (BaseHTTPRequestHandler's name)
                pass

            def _reply(self, code, body):
                data = json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                seen.append(("GET", self.path, self.headers.get("Authorization")))
                if self.path == "/api/v2/ontologies":
                    return self._reply(200, {"data": [{"apiName": "awai-7735hs-fleet", "rid": "ri.fleet"}]})
                if self.path == "/api/v2/ontologies/ri.fleet/objects/FleetUnit/u1":
                    return self._reply(200, {"unitId": "u1", "fleetId": "f1"})
                return self._reply(404, {})

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                seen.append(("POST", self.path, body))
                if self.path.endswith("/search"):
                    return self._reply(200, {"data": [{"unitId": "u1"}], "nextPageToken": None})
                return self._reply(200, {"validation": {"result": "VALID", "submissionCriteria": [], "parameters": {}}})

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            client = fleet.FoundryClient(fleet.LoopbackBackend(f"http://127.0.0.1:{server.server_address[1]}", token="secret"))
            self.assertEqual(client.ontology.objects.FleetUnit.get("u1").fleet_id, "f1")
            U = fleet.FleetUnit.object_type
            self.assertEqual([u.unit_id for u in client.ontology.objects.FleetUnit.where(U.fleet_id == "f1").iterate()], ["u1"])
            response = client.ontology.actions.register_fleet_unit(unit_id="u9", action_config=VALIDATE)
            self.assertIs(response.validation.result, fleet.ValidationResult.VALID)
            invalid = client.ontology.actions.register_fleet_unit(unit_id="u9", updated_at="x", action_config=VALIDATE)
            self.assertIs(invalid.validation.result, fleet.ValidationResult.INVALID)  # refused before any request
        finally:
            server.shutdown()
            server.server_close()
        self.assertEqual(seen[0], ("GET", "/api/v2/ontologies", "Bearer secret"))
        self.assertEqual(seen[2][2], {"pageSize": 1000, "where": {"type": "eq", "field": "fleetId", "value": "f1"}})
        self.assertEqual(seen[3][1], "/api/v2/ontologies/ri.fleet/actions/register-fleet-unit/apply")
        self.assertEqual(seen[3][2], {"parameters": {"unitId": "u9"}, "options": {"mode": "VALIDATE_ONLY", "returnEdits": "NONE"}})
        self.assertEqual(len(seen), 4)
        self.assertNotIn("secret", repr(client._backend))


if __name__ == "__main__":
    unittest.main()
