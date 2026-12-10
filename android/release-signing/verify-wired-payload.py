#!/usr/bin/env python3
"""Check the pinned OTA tool selection and the authenticated worker's payload receipt."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys


SHA256 = re.compile(r"[0-9a-f]{64}")
MAX_RECORD_BYTES = 1024 * 1024
RESULT_SCHEMA = "awai.wired-payload-verification.v1"


def require_digest(value, label):
    if not isinstance(value, str) or not SHA256.fullmatch(value):
        raise ValueError(f"{label} is not a lowercase SHA-256 digest")


def file_facts(path):
    if not path.is_file():
        raise ValueError("expected a regular file")
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            size += len(chunk)
            digest.update(chunk)
    return size, digest.hexdigest()


def verify_selection(runner, runner_sha256, wrapper, wrapper_sha256):
    require_digest(runner_sha256, "expected releasetools digest")
    require_digest(wrapper_sha256, "expected wrapper digest")
    if runner.name != "ota_from_target_files" or runner.is_symlink():
        raise ValueError("use a pinned copy of ota_from_target_files, without a symlink")
    if wrapper.name != "delta_generator" or wrapper.is_symlink():
        raise ValueError("use the intended delta_generator wrapper, without a symlink")
    for tool in (runner, wrapper):
        if not tool.is_file() or not os.access(tool, os.X_OK):
            raise ValueError("both pinned tools must be regular executable files")

    # AOSP common.FindHostToolPath checks the directory of realpath(argv[0])
    # before PATH. Require the wrapper to be that exact adjacent file.
    selected = runner.resolve(strict=True).with_name("delta_generator")
    if selected != wrapper.resolve(strict=True):
        raise ValueError("AOSP will not select the intended adjacent delta_generator wrapper")
    if file_facts(runner)[1] != runner_sha256:
        raise ValueError("releasetools SHA-256 differs from the pinned value")
    if file_facts(wrapper)[1] != wrapper_sha256:
        raise ValueError("wrapper SHA-256 differs from the pinned value")
    return {
        "schema": RESULT_SCHEMA,
        "status": "selection-verified",
        "runnerSha256": runner_sha256,
        "wrapperSha256": wrapper_sha256,
    }


def unique_keys(pairs):
    record = {}
    for key, value in pairs:
        if key in record:
            raise ValueError("duplicate key in JSON record")
        record[key] = value
    return record


def read_pinned_record(path, expected_sha256, label):
    require_digest(expected_sha256, f"expected {label} digest")
    if not path.is_file():
        raise ValueError(f"{label} must be a regular file")
    with path.open("rb") as file:
        raw = file.read(MAX_RECORD_BYTES + 1)
    if len(raw) > MAX_RECORD_BYTES:
        raise ValueError(f"{label} exceeds the record byte limit")
    if hashlib.sha256(raw).hexdigest() != expected_sha256:
        raise ValueError(f"{label} SHA-256 differs from the pinned value")
    record = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_keys)
    if not isinstance(record, dict):
        raise ValueError(f"{label} must be a JSON object")
    return record


def verify_dispatch(request, request_sha256, receipt, receipt_sha256, payload, partitions):
    if type(partitions) is not int or partitions < 1:
        raise ValueError("expected partition count must be a positive integer")
    request_record = read_pinned_record(request, request_sha256, "dispatch request")
    inputs = request_record.get("sha256")
    flags = request_record.get("flags")
    if not isinstance(inputs, dict) or not inputs or not isinstance(flags, dict) or not flags:
        raise ValueError("dispatch request needs input digests and flags")
    for name, digest in inputs.items():
        if not name:
            raise ValueError("dispatch input filename must not be empty")
        require_digest(digest, "dispatch input digest")

    worker = read_pinned_record(receipt, receipt_sha256, "worker receipt")
    if worker.get("requestSha256") != request_sha256:
        raise ValueError("worker receipt is for a different raw dispatch request")
    if type(worker.get("partitionsVerified")) is not int or worker["partitionsVerified"] != partitions:
        raise ValueError("worker receipt does not cover the expected partition count")
    require_digest(worker.get("sha256"), "worker payload digest")
    if type(worker.get("bytes")) is not int or worker["bytes"] < 1:
        raise ValueError("worker receipt does not declare a positive payload size")
    size, digest = file_facts(payload)
    if size != worker["bytes"] or digest != worker["sha256"]:
        raise ValueError("received payload does not match the worker's byte count and digest")
    return {
        "schema": RESULT_SCHEMA,
        "status": "dispatch-receipt-verified",
        "requestSha256": request_sha256,
        "workerReceiptSha256": receipt_sha256,
        "payloadSha256": digest,
        "bytes": size,
        "partitionsVerified": partitions,
        "inputCount": len(inputs),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    select = commands.add_parser("select", help="check the pinned tools and selected wrapper")
    select.add_argument("--runner", type=Path, required=True)
    select.add_argument("--runner-sha256", required=True)
    select.add_argument("--wrapper", type=Path, required=True)
    select.add_argument("--wrapper-sha256", required=True)
    verify = commands.add_parser("verify-dispatch", help="check a request and authenticated worker receipt against the returned payload")
    verify.add_argument("--request", type=Path, required=True)
    verify.add_argument("--request-sha256", required=True)
    verify.add_argument("--receipt", type=Path, required=True)
    verify.add_argument("--receipt-sha256", required=True)
    verify.add_argument("--payload", type=Path, required=True)
    verify.add_argument("--partitions", type=int, required=True)
    options = vars(parser.parse_args())
    command = options.pop("command")
    try:
        result = (verify_selection if command == "select" else verify_dispatch)(**options)
    except (OSError, ValueError) as error:
        print(f"wired payload verification failed: {error}", file=sys.stderr)
        return 1
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
