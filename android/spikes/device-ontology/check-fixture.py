"""Offline replay of the pinned synthetic v0.1 cases."""
import base64
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import sys


@dataclass(frozen=True)
class DeviceId:
    value: str


@dataclass(frozen=True)
class ScopeId:
    value: str


@dataclass(frozen=True)
class Basis:
    root: str
    snapshot: str
    source: str


def raw_cid(data):
    digest = hashlib.sha256(data).digest()
    return "b" + base64.b32encode(bytes.fromhex("01551220") + digest).decode().lower().rstrip("=")


VERSIONS = {
    key + "Version": "device-app-ontology/" + key + "/v0.1"
    for key in ("schema", "mapping", "vocabulary")
}


def error(code):
    return {"error": code}


def query(device, scope, basis, snapshot_bytes, source_bytes):
    if type(device) is not DeviceId or type(scope) is not ScopeId or type(basis) is not Basis:
        raise TypeError("expected DeviceId, ScopeId and Basis")
    root = raw_cid(snapshot_bytes)
    if root != basis.root:
        return error("basis-mismatch")
    snapshot = json.loads(snapshot_bytes)
    if any(snapshot.get(key) != value for key, value in VERSIONS.items()):
        return error("unknown-version")
    source_cid = raw_cid(source_bytes)
    if source_cid != basis.source or source_cid != snapshot["sourceBlockCid"]:
        return error("provenance-mismatch")

    inventories = [inv for inv in snapshot["inventories"]
                   if (inv["device"], inv["scope"]) == (device.value, scope.value)]
    if not inventories:
        return error("unobserved")
    if len(inventories) != 1:
        return error("invalid-inventory")
    inventory, = inventories
    index = inventory["assertionIndex"]
    assertions = json.loads(source_bytes)["assertions"]
    if not 0 <= index < len(assertions):
        return error("provenance-mismatch")
    assertion = assertions[index]
    issuer = snapshot["devices"][device.value]["issuer"]
    if (assertion["device"], assertion["scope"], assertion["issuer"]) != (device.value, scope.value, issuer):
        return error("provenance-mismatch")
    if assertion["complete"] is not True:
        return error("incomplete")

    provenance = {
        "sourceBlockCid": source_cid, "path": f"/assertions/{index}", "issuer": issuer,
        "device": device.value, "scope": scope.value, "dataRootCid": root,
    }
    rows = []
    seen_apps = set()
    lock = {}
    for entry in inventory["installations"]:
        app, release, installation = (entry[k] for k in ("appId", "releaseCid", "id"))
        if (app in seen_apps or app not in snapshot["apps"]
                or snapshot["appReleases"].get(release, {}).get("appId") != app
                or installation != "/".join((device.value, scope.value, app))):
            return error("invalid-relation")
        seen_apps.add(app)
        lock[installation] = release
        rows.append({"appId": app, "releaseCid": release, "installationId": installation,
                     "provenance": provenance})
    if assertion["installLock"] != lock:
        return error("provenance-mismatch")
    return {"ok": sorted(rows, key=lambda row: (row["appId"], row["releaseCid"]))}


def check(actual, expected):
    if actual != expected:
        raise AssertionError(f"expected {expected!r}, got {actual!r}")


def main(root):
    pins = Path(__file__).with_name("fixture-sha256.txt")
    for line in pins.read_text().splitlines():
        sha, path = line.split()
        check(hashlib.sha256((root / path).read_bytes()).hexdigest(), sha)
    print("fixture SHA-256 pins verified")

    schema = json.loads((root / "schema-v0.1.json").read_bytes())
    manifest = json.loads((root / "fixture/manifest-v0.1.json").read_bytes())
    for data in (schema, manifest):
        check({key: data[key] for key in VERSIONS}, VERSIONS)
    check(manifest["fixtureVersion"], "device-app-ontology/fixture/v0.1")
    snapshots = manifest["snapshots"]
    for spec in snapshots.values():
        check(raw_cid((root / "fixture" / spec["snapshot"]).read_bytes()), spec["dataRootCid"])
        check(raw_cid((root / "fixture" / spec["source"]).read_bytes()), spec["sourceBlockCid"])
    for case in manifest["cases"]:
        spec = snapshots[case["snapshot"]]
        pinned_basis = snapshots[case.get("basisFrom", case["snapshot"])]
        source = snapshots[case.get("sourceFrom", case["snapshot"])]["source"]
        snapshot_bytes = (root / "fixture" / spec["snapshot"]).read_bytes()
        source_bytes = (root / "fixture" / source).read_bytes()
        basis = Basis(pinned_basis["dataRootCid"], spec["snapshot"], pinned_basis["sourceBlockCid"])
        actual = query(DeviceId(case["device"]), ScopeId(case["scope"]), basis, snapshot_bytes, source_bytes)
        check(actual, case["expected"])
        print(case["id"], json.dumps(actual, separators=(",", ":")))

    spec = snapshots["initial"]
    snapshot_bytes = (root / "fixture" / spec["snapshot"]).read_bytes()
    source_bytes = (root / "fixture" / spec["source"]).read_bytes()
    basis = Basis(spec["dataRootCid"], spec["snapshot"], spec["sourceBlockCid"])
    device = DeviceId("example.invalid:device-001")
    scope = ScopeId("personal")
    release_id = next(iter(json.loads(snapshot_bytes)["appReleases"]))
    try:
        query(release_id, scope, basis, snapshot_bytes, source_bytes)
    except TypeError:
        print("wrong-type TypeError")
    else:
        raise AssertionError("release ID string accepted in the DeviceId position")

    for key in VERSIONS:
        changed = json.loads(snapshot_bytes)
        changed[key] = "unsupported"
        changed_bytes = json.dumps(changed).encode()
        changed_basis = Basis(raw_cid(changed_bytes), basis.snapshot, basis.source)
        check(query(device, scope, changed_basis, changed_bytes, source_bytes), error("unknown-version"))
        print(key, "unknown-version")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
