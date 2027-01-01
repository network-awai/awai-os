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

    def test_orderby_and_aggregate_wire_and_fail_closed(self):
        seen = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format, *args):  # noqa: A002
                pass

            def _reply(self, code, body):
                data = json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                if self.path == "/api/v2/ontologies":
                    return self._reply(200, {"data": [{"apiName": "awai-7735hs-fleet", "rid": "ri.fleet"}]})
                return self._reply(404, {})

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                seen.append((self.path, body))
                if self.path.endswith("/search"):
                    return self._reply(200, {"data": [{"observationId": "o2", "bootIndex": 2}], "nextPageToken": None})
                if self.path.endswith("/aggregate"):
                    if body.get("where", {}).get("value") == "empty":
                        return self._reply(200, {"data": [], "excludedItems": 0, "accuracy": "ACCURATE"})
                    return self._reply(200, {
                        "excludedItems": 0,
                        "accuracy": "ACCURATE",
                        "data": [{"group": {}, "metrics": [
                            {"name": "min_bootIndex", "value": 1},
                            {"name": "max_bootIndex", "value": 5},
                            {"name": "sum_bootIndex", "value": 9},
                            {"name": "avg_bootIndex", "value": 3.0},
                            {"name": "exactDistinct_avbColor", "value": 2},
                        ]}],
                    })
                return self._reply(404, {})

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            client = fleet.FoundryClient(fleet.LoopbackBackend(f"http://127.0.0.1:{server.server_address[1]}", token="secret"))
            B = fleet.BootObservation.object_type
            ordered = client.ontology.objects.BootObservation.where(B.unit_id == "u1").order_by(B.boot_index.desc(), B.observation_id.asc()).page(5)
            self.assertEqual([o.observation_id for o in ordered[0]], ["o2"])
            agg = client.ontology.objects.BootObservation.where(B.unit_id == "u1").aggregate(
                fleet.Aggregation.min(B.boot_index),
                fleet.Aggregation.max(B.boot_index),
                fleet.Aggregation.sum(B.boot_index),
                fleet.Aggregation.avg(B.boot_index),
                fleet.Aggregation.exact_distinct(B.avb_color),
            ).compute()
            self.assertEqual(agg.metrics_dict(), {
                "min_bootIndex": 1, "max_bootIndex": 5, "sum_bootIndex": 9, "avg_bootIndex": 3.0, "exactDistinct_avbColor": 2,
            })
            empty_agg = client.ontology.objects.BootObservation.where(B.unit_id == "empty").aggregate(
                fleet.Aggregation.min(B.boot_index),
                fleet.Aggregation.sum(B.boot_index),
                fleet.Aggregation.exact_distinct(B.avb_color),
            ).compute()
            self.assertEqual(empty_agg.metrics_dict(), {"min_bootIndex": None, "sum_bootIndex": None, "exactDistinct_avbColor": 0})
            # Fail-closed validation happens before any HTTP call.
            count_before = len(seen)
            with self.assertRaises(fleet.OsdkError) as unk:
                client.ontology.objects.BootObservation.order_by(("nope", "asc"))
            self.assertEqual(unk.exception.code, "UNKNOWN_PROPERTY")
            with self.assertRaises(fleet.OsdkError) as bad_dir:
                client.ontology.objects.BootObservation.order_by(("bootIndex", "ASC"))
            self.assertEqual(bad_dir.exception.code, "INVALID_ARGUMENT")
            with self.assertRaises(fleet.OsdkError) as non_num:
                client.ontology.objects.BootObservation.sum(B.avb_color)
            self.assertEqual(non_num.exception.code, "INVALID_ARGUMENT")
            self.assertEqual(len(seen), count_before)
        finally:
            server.shutdown()
            server.server_close()
        self.assertEqual(seen[0], (
            "/api/v2/ontologies/ri.fleet/objects/BootObservation/search",
            {
                "pageSize": 5,
                "where": {"type": "eq", "field": "unitId", "value": "u1"},
                "orderBy": {"fields": [{"field": "bootIndex", "direction": "desc"}, {"field": "observationId", "direction": "asc"}]},
            },
        ))
        self.assertEqual(seen[1], (
            "/api/v2/ontologies/ri.fleet/objects/BootObservation/aggregate",
            {
                "where": {"type": "eq", "field": "unitId", "value": "u1"},
                "aggregation": [
                    {"type": "min", "name": "min_bootIndex", "field": "bootIndex"},
                    {"type": "max", "name": "max_bootIndex", "field": "bootIndex"},
                    {"type": "sum", "name": "sum_bootIndex", "field": "bootIndex"},
                    {"type": "avg", "name": "avg_bootIndex", "field": "bootIndex"},
                    {"type": "exactDistinct", "name": "exactDistinct_avbColor", "field": "avbColor"},
                ],
            },
        ))


class OrderByAndAggregations(unittest.TestCase):
    def _seed(self, client):
        a = client.ontology.actions
        a.record_boot_observation(observation_id="o1", unit_id="u1", boot_index=2, avb_color="green",
                                  boot_completed=True, observed_at="2026-12-16T09:00:00+09:00")
        a.record_boot_observation(observation_id="o2", unit_id="u1", boot_index=1, avb_color="yellow",
                                  boot_completed=False, observed_at="2026-12-16T00:00:00Z")
        a.record_boot_observation(observation_id="o3", unit_id="u1", boot_index=2, avb_color="green",
                                  boot_completed=True, observed_at="2026-12-16T00:00:00.500Z")
        a.record_boot_observation(observation_id="o4", unit_id="u1", boot_index=None, avb_color=None,
                                  observed_at="2026-12-16T01:00:00Z")
        a.record_boot_observation(observation_id="o5", unit_id="u2", boot_index=5, avb_color="orange")
        a.record_efi_artifact(artifact_id="a1", unsigned_bytes=10.5)
        a.record_efi_artifact(artifact_id="a2", unsigned_bytes=20.0)
        a.record_efi_artifact(artifact_id="a3", unsigned_bytes=-0.0)
        a.record_efi_artifact(artifact_id="a4", unsigned_bytes=0.0)

    def _check_all(self, client):
        objs = client.ontology.objects
        B = fleet.BootObservation.object_type
        E = fleet.EfiArtifact.object_type
        u1 = objs.BootObservation.where(B.unit_id == "u1")
        # Asc & desc place nulls last; ties preserve primary-key ascending order.
        self.assertEqual([o.observation_id for o in u1.order_by(B.boot_index.asc()).iterate()], ["o2", "o1", "o3", "o4"])
        self.assertEqual([o.observation_id for o in u1.order_by(B.boot_index.desc()).iterate()], ["o1", "o3", "o2", "o4"])
        # Multi-key chaining across order_by calls.
        self.assertEqual(
            [o.observation_id for o in u1.order_by(B.boot_index.desc()).order_by(B.observation_id.desc()).iterate()],
            ["o3", "o1", "o2", "o4"],
        )
        # Mixed-timezone chronological timestamp ordering (o1 and o2 share 00:00:00Z; PK keeps o1 before o2).
        self.assertEqual([o.observation_id for o in u1.order_by(B.observed_at.asc()).iterate()], ["o1", "o2", "o3", "o4"])
        self.assertEqual([o.observation_id for o in u1.order_by(B.observed_at.desc()).iterate()], ["o4", "o3", "o1", "o2"])
        # Ordering applies before paging.
        p1, tok = u1.order_by(B.boot_index.desc(), B.observation_id.desc()).page(2)
        p2, tok2 = u1.order_by(B.boot_index.desc(), B.observation_id.desc()).page(2, tok)
        self.assertEqual([o.observation_id for o in p1], ["o3", "o1"])
        self.assertEqual([o.observation_id for o in p2], ["o2", "o4"])
        self.assertIsNone(tok2)
        # Non-count aggregations (integer, double, timestamp, string, distinct).
        self.assertEqual(u1.min(B.boot_index).compute(), 1)
        self.assertEqual(u1.max(B.boot_index).compute(), 2)
        self.assertEqual(u1.sum(B.boot_index).compute(), 5)
        self.assertIs(type(u1.sum(B.boot_index).compute()), int)
        self.assertAlmostEqual(u1.avg(B.boot_index).compute(), 5 / 3)
        self.assertEqual(u1.exact_distinct(B.avb_color).compute(), 2)
        self.assertEqual(u1.exact_distinct(B.observed_at).compute(), 3)  # o1 == o2 instant
        self.assertEqual(u1.min(B.observed_at).compute(), "2026-12-16T09:00:00+09:00")
        self.assertEqual(u1.max(B.observed_at).compute(), "2026-12-16T01:00:00Z")
        self.assertEqual(u1.min(B.avb_color).compute(), "green")
        self.assertEqual(u1.max(B.avb_color).compute(), "yellow")
        self.assertAlmostEqual(objs.EfiArtifact.sum(E.unsigned_bytes).compute(), 30.5)
        self.assertEqual(objs.EfiArtifact.exact_distinct(E.unsigned_bytes).compute(), 3)  # -0.0 == 0.0
        # Empty / all-null sets.
        empty = objs.BootObservation.where(B.unit_id == "none")
        self.assertIsNone(empty.min(B.boot_index).compute())
        self.assertIsNone(empty.max(B.boot_index).compute())
        self.assertIsNone(empty.sum(B.boot_index).compute())
        self.assertIsNone(empty.avg(B.boot_index).compute())
        self.assertEqual(empty.exact_distinct(B.avb_color).compute(), 0)
        self.assertEqual(empty.aggregate(fleet.Aggregation.count()).compute().metric("count"), 0)
        # Fail-closed validation.
        for bad_call in (
            lambda: objs.BootObservation.order_by(),
            lambda: objs.BootObservation.order_by(("unknownField", "asc")),
            lambda: objs.BootObservation.order_by(("bootIndex", "up")),
            lambda: objs.BootObservation.sum(B.avb_color),
            lambda: objs.BootObservation.avg(B.observed_at),
            lambda: objs.BootObservation.min(B.boot_completed),
            lambda: objs.BootObservation.max(B.boot_completed),
            lambda: objs.BootObservation.aggregate(),
            lambda: objs.BootObservation.aggregate(fleet.Aggregation.min(B.boot_index, "x"), fleet.Aggregation.max(B.boot_index, "x")),
            lambda: objs.BootObservation.min("missing"),
        ):
            with self.assertRaises(fleet.OsdkError):
                bad_call()

    def test_memory_and_journal_backends(self):
        mem = fleet.FoundryClient(fleet.MemoryBackend())
        self._seed(mem)
        self._check_all(mem)
        with tempfile.TemporaryDirectory() as tmp:
            first = fleet.FoundryClient(fleet.JournalBackend(tmp))
            self._seed(first)
            reopened = fleet.FoundryClient(fleet.JournalBackend(tmp))
            self._check_all(reopened)

    def test_validate_only_refuses_aggregate(self):
        client = fleet.FoundryClient(fleet.ValidateOnlyBackend())
        with self.assertRaises(fleet.OsdkError) as refused:
            client.ontology.objects.BootObservation.min(fleet.BootObservation.object_type.boot_index).compute()
        self.assertEqual(refused.exception.code, "NO_STORE")


if __name__ == "__main__":
    unittest.main()
