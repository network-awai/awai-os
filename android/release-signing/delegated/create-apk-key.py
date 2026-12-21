"""Create the AwaiAgentAccess APK signing key straight into 1Password (AWAI-4349).

Owner decision 2026-12-08: the key is kept in 1Password and delegated. This script:
  1. generates an RSA 4096 key in memory (it is never written to disk or printed);
  2. writes only the public self-signed certificate to --cert-out;
  3. stores the private key as a PEM document in each --vault through `op document create -`
     (stdin), using the signed-in owner account, so 1Password asks the owner to approve;
  4. prints the certificate SHA-256 to pin in delegated-sign.py.

It refuses when the certificate file or an item with the same title already exists, so a second run
cannot replace a key that devices already trust.

  python3 create-apk-key.py --cert-out agent-access-apk.x509.pem \\
      --vault Private --vault "Awai Release Signing (delegated)"
"""
from hashlib import sha256
from pathlib import Path
import argparse
import json
import resource
import subprocess
import sys

TITLE = "Awai OS AwaiAgentAccess APK signing key"
SUBJECT = "/CN=AwaiAgentAccess/O=Awai OS"
DAYS = 10950  # 30 years: an app signing key cannot be rotated without the v3 rotation lineage


def run(args, data=None):
    return subprocess.run(args, input=data, capture_output=True, timeout=300)


def main(argv):
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    parser = argparse.ArgumentParser(description="Create the AwaiAgentAccess APK signing key into 1Password.")
    parser.add_argument("--cert-out", required=True)
    parser.add_argument("--vault", action="append", required=True)
    parser.add_argument("--title", default=TITLE)
    args = parser.parse_args(argv)
    cert_out = Path(args.cert_out)
    if cert_out.exists():
        raise SystemExit(f"REFUSED: {cert_out} exists; a key may already be in use.")
    # Every vault must be reachable before anything is generated: a failed sign-in must not look
    # like "no such item".
    for vault in args.vault:
        if run(["op", "vault", "get", vault, "--format", "json"]).returncode:
            raise SystemExit(f"REFUSED: 1Password is not signed in, or vault '{vault}' is not reachable. Nothing was created.")
        listed = run(["op", "item", "list", "--vault", vault, "--format", "json"])
        if listed.returncode:
            raise SystemExit(f"REFUSED: could not list vault '{vault}'. Nothing was created.")
        if any(item.get("title") == args.title for item in json.loads(listed.stdout or b"[]")):
            raise SystemExit(f"REFUSED: '{args.title}' already exists in vault '{vault}'.")

    key = run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:4096"])
    if key.returncode or b"PRIVATE KEY" not in key.stdout:
        raise SystemExit("Key generation failed.")
    private_key = key.stdout
    cert = run(["openssl", "req", "-new", "-x509", "-sha256", "-key", "/dev/stdin", "-days", str(DAYS),
                "-subj", SUBJECT], data=private_key)
    if cert.returncode or b"BEGIN CERTIFICATE" not in cert.stdout:
        raise SystemExit("Certificate creation failed.")

    # The public certificate is written first, so a partial store still leaves the matching certificate.
    cert_out.write_bytes(cert.stdout)
    stored = []
    for vault in args.vault:
        created = run(["op", "document", "create", "-", "--vault", vault, "--title", args.title,
                       "--file-name", "agent-access-apk.pem"], data=private_key)
        if created.returncode:
            # Report which vaults hold the key; never print op's output, which could echo input.
            raise SystemExit(f"1Password did not store the key in '{vault}'. Stored so far: {stored or 'none'}. "
                             f"The private key was not written to disk; the certificate is at {cert_out}.")
        stored.append(vault)
    del private_key

    der = run(["openssl", "x509", "-in", str(cert_out), "-outform", "DER"]).stdout
    print(f"stored in: {', '.join(stored)}")
    print(f"certificate: {cert_out}")
    print(f"certificate_sha256: {sha256(der).hexdigest()}")


if __name__ == "__main__":
    main(sys.argv[1:])
