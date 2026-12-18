#!/usr/bin/env python3
"""Deterministic standalone receipt-verifier contract tests.

usage (from dapps/sanka): PYTHONPATH=src python3 test/verify_receipt_test.py
Uses only generated fixture keys and writes only temporary files.
"""
import base64
import hashlib
import hmac
import json
import os
import shutil
import subprocess
import sys
import tempfile

try:
    from cryptography.hazmat.primitives import hashes, serialization
except ModuleNotFoundError:
    basilisp = shutil.which("basilisp")
    interpreter = None
    if basilisp:
        with open(basilisp, encoding="utf-8") as f:
            first = f.readline().strip()
        if first.startswith("#!"):
            interpreter = first[2:].strip()
    if interpreter and os.path.exists(interpreter):
        os.execv(interpreter, [interpreter, __file__, *sys.argv[1:]])
    raise

from cryptography.hazmat.primitives.asymmetric import ec, ed25519
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
ED25519_PREFIX = bytes([0xED, 0x01])
P256_PREFIX = bytes([0x80, 0x24])
UNKNOWN_PREFIX = bytes([0xE7, 0x01])
REQUEST = b"deterministic prompt\n"
INPUT_KEY = b"deterministic key"


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def cid_of(data):
    digest = hashlib.sha256(data).digest()
    encoded = base64.b32encode(bytes([0x01, 0xA9, 0x02, 0x12, 0x20]) + digest).decode("ascii")
    return "b" + encoded.rstrip("=").lower()


def b64u(data):
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def base58_encode(data):
    zeros = len(data) - len(data.lstrip(b"\0"))
    n = int.from_bytes(data, "big")
    out = ""
    while n:
        n, rem = divmod(n, 58)
        out = BASE58[rem] + out
    return "1" * zeros + out


def did_of(prefix, raw):
    return "did:key:z" + base58_encode(prefix + raw)


def ed_key(seed):
    raw = bytes((seed + i) % 256 for i in range(32))
    private = ed25519.Ed25519PrivateKey.from_private_bytes(raw)
    public = private.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return private, did_of(ED25519_PREFIX, public)


def raw_key_for(seed):
    return bytes((seed + i) % 256 for i in range(32))


def p256_key(scalar):
    private = ec.derive_private_key(scalar, ec.SECP256R1())
    public = private.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.CompressedPoint)
    return private, public, did_of(P256_PREFIX, public)


def signature_bytes(key_type, private, message):
    if key_type == "ed25519":
        return private.sign(message)
    der = private.sign(message, ec.ECDSA(hashes.SHA256()))
    r, s = decode_dss_signature(der)
    return r.to_bytes(32, "big") + s.to_bytes(32, "big")


BUYER = ed_key(10)[1]
PROVIDER = ed_key(20)[1]
ED_PRIVATE, ED_NODE = ed_key(30)
P256_PRIVATE, P256_RAW, P256_NODE = p256_key(1)
P256_OTHER_PRIVATE, _, P256_OTHER = p256_key(2)
RESPONSE = {"choices": [{"message": {"role": "assistant", "content": "deterministic test output"}}]}


def order(node):
    return {
        "kind": "awai.order/1",
        "work-kind": "compute",
        "buyer": BUYER,
        "provider": PROVIDER,
        "node": node,
        "asset": "native/engi/EN",
        "amount": "1",
        "value-class": "devnet",
        "model": {"revision": "rev-test", "digest": "sha256:" + "a" * 64},
        "max-tokens": 64,
        "expires-at": 1800000000,
        "data-categories": ["prompt"],
        "policy": "sha256:" + "b" * 64,
        "demand": "owner-internal",
        "nonce": "verify-receipt-test",
    }


def receipt(order_value):
    return {
        "kind": "awai.work-receipt/1",
        "work-kind": "compute",
        "order": cid_of(canonical(order_value)),
        "provider": order_value["provider"],
        "node": order_value["node"],
        "input": "hmac-sha256:" + hmac.new(INPUT_KEY, REQUEST, hashlib.sha256).hexdigest(),
        "output": cid_of(canonical(RESPONSE["choices"][0]["message"])),
        "engine": {"name": "llama.cpp", "version": "test", "digest": "sha256:" + "c" * 64},
        "model": order_value["model"],
        "measured": {"prompt-tokens": 0, "completion-tokens": 3, "started-at": 1700000000, "finished-at": 1700000001},
        "ledger-head": "b" + "d" * 58,
        "demand": order_value["demand"],
        "nonce": order_value["nonce"],
    }


def sign_receipt(document, signer, key_type, private):
    with_signer = dict(document, signer=signer)
    signature = signature_bytes(key_type, private, canonical(with_signer))
    return dict(with_signer, signature=b64u(signature))


def fixture(node, key_type, private):
    order_value = order(node)
    return order_value, sign_receipt(receipt(order_value), node, key_type, private)


def verify(order_value, receipt_value, *, pretty=False):
    with tempfile.TemporaryDirectory() as directory:
        paths = {name: os.path.join(directory, name) for name in ("order.json", "receipt.json", "request.bin", "response.json", "key.txt")}
        with open(paths["order.json"], "w", encoding="utf-8") as f:
            json.dump(order_value, f)
        with open(paths["receipt.json"], "w", encoding="utf-8") as f:
            if pretty:
                json.dump(dict(reversed(list(receipt_value.items()))), f, indent=2, sort_keys=False)
            else:
                json.dump(receipt_value, f)
        with open(paths["request.bin"], "wb") as f:
            f.write(REQUEST)
        with open(paths["response.json"], "w", encoding="utf-8") as f:
            json.dump(RESPONSE, f)
        with open(paths["key.txt"], "wb") as f:
            f.write(INPUT_KEY)
        env = dict(os.environ, PYTHONPATH="src", PYTHONDONTWRITEBYTECODE="1")
        result = subprocess.run(
            ["basilisp", "run", "tools/verify_receipt.lpy", paths["order.json"], paths["receipt.json"],
             paths["request.bin"], paths["response.json"], paths["key.txt"]],
            capture_output=True, text=True, env=env, check=False,
        )
        output = json.loads(result.stdout)
        return result.returncode, output["ok"], output["errors"]


def main():
    checks = []

    def check(name, want, got):
        checks.append((name, want == got, want, got))

    ed_order, ed_receipt = fixture(ED_NODE, "ed25519", ED_PRIVATE)
    p_order, p_receipt = fixture(P256_NODE, "p256", P256_PRIVATE)
    check("Ed25519 accepted", (0, True, []), verify(ed_order, ed_receipt))
    check("P-256 accepted", (0, True, []), verify(p_order, p_receipt))
    check("P-256 accepted with different JSON key order", (0, True, []), verify(p_order, p_receipt, pretty=True))

    raw = bytearray(base64.urlsafe_b64decode(p_receipt["signature"] + "==="))
    raw[0] ^= 1
    check("P-256 tampered signature rejected", (1, False, ["verify/signature"]),
          verify(p_order, dict(p_receipt, signature=b64u(bytes(raw)))))

    wrong_order, wrong_signer_receipt = fixture(P256_OTHER, "p256", P256_PRIVATE)
    check("P-256 wrong signer rejected", (1, False, ["verify/signature"]), verify(wrong_order, wrong_signer_receipt))

    wrong_type_did = did_of(ED25519_PREFIX, raw_key_for(1))
    wrong_type_order = order(wrong_type_did)
    wrong_type_receipt = sign_receipt(receipt(wrong_type_order), wrong_type_did, "p256", P256_PRIVATE)
    check("P-256 signature under wrong key type rejected", (1, False, ["verify/signature"]),
          verify(wrong_type_order, wrong_type_receipt))

    unknown_did = did_of(UNKNOWN_PREFIX, P256_RAW)
    unknown_order = order(unknown_did)
    unknown_receipt = sign_receipt(receipt(unknown_order), unknown_did, "p256", P256_PRIVATE)
    check("unknown multicodec rejected", (1, False, ["verify/signature"]), verify(unknown_order, unknown_receipt))

    wrong_curve_did = did_of(P256_PREFIX, bytes([0x04]) + P256_RAW[1:] + b"\0" * 32)
    wrong_curve_order = order(wrong_curve_did)
    wrong_curve_receipt = sign_receipt(receipt(wrong_curve_order), wrong_curve_did, "p256", P256_PRIVATE)
    check("non-compressed P-256 did:key rejected", (1, False, ["verify/signature"]),
          verify(wrong_curve_order, wrong_curve_receipt))

    malformed_order = order("did:key:z0")
    malformed_receipt = sign_receipt(receipt(malformed_order), "did:key:z0", "p256", P256_PRIVATE)
    check("malformed did:key rejected", (1, False, ["verify/signature"]), verify(malformed_order, malformed_receipt))

    changed = json.loads(json.dumps(p_receipt))
    changed["measured"]["completion-tokens"] = 4
    check("changed canonical document rejected", (1, False, ["verify/signature"]), verify(p_order, changed))

    wrong_input = receipt(p_order)
    wrong_input["input"] = "hmac-sha256:" + "0" * 64
    check("wrong input hash rejected", (1, False, ["verify/input"]),
          verify(p_order, sign_receipt(wrong_input, P256_NODE, "p256", P256_PRIVATE)))

    wrong_output = receipt(p_order)
    wrong_output["output"] = cid_of(canonical({"role": "assistant", "content": "other output"}))
    check("wrong output CID rejected", (1, False, ["verify/output"]),
          verify(p_order, sign_receipt(wrong_output, P256_NODE, "p256", P256_PRIVATE)))

    check("padded base64url rejected", (1, False, ["verify/signature"]),
          verify(p_order, dict(p_receipt, signature=p_receipt["signature"] + "=")))
    check("non-base64url rejected", (1, False, ["verify/signature"]),
          verify(p_order, dict(p_receipt, signature="not+a-signature")))

    raw_ed = bytearray(base64.urlsafe_b64decode(ed_receipt["signature"] + "==="))
    raw_ed[0] ^= 1
    check("Ed25519 tampered signature rejected", (1, False, ["verify/signature"]),
          verify(ed_order, dict(ed_receipt, signature=b64u(bytes(raw_ed)))))

    for name, passed, want, got in checks:
        if not passed:
            print(f"FAIL {name}: want {want!r} got {got!r}")
    failures = sum(not passed for _, passed, _, _ in checks)
    print(f"verify receipt checks {len(checks)} failures {failures}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
