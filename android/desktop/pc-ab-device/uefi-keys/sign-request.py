#!/usr/bin/env python3
"""Sign UEFI authenticated-variable requests with a 7735HS product key held in 1Password (AWAI-4316).

  sign-request.py ROLE REQUEST.tosign SHA256 OUT.p7 [REQUEST.tosign SHA256 OUT.p7 ...]

ROLE is PK (signs the PK and KEK requests) or KEK (signs the db request). The key is read once with
`op document get`, which asks the owner to approve in 1Password, kept in this process, piped to
openssl, and never written to disk or printed. Each request must match its stated SHA-256. The
signature is a detached PKCS#7 over SHA-256 without signed attributes, checked before it is kept.
"""
from hashlib import sha256
from pathlib import Path
import re
import resource
import subprocess
import sys

resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
HERE = Path(__file__).resolve().parent
KEYS = {
    "PK": ("Awai OS 7735HS UEFI Secure Boot PK v1", HERE / "certs/7735hs-PK-v1.pem",
           "0ef3e8bfc865b3b1032ba481b824288a52fec187acfcfbed103a12ab3285221c"),
    "KEK": ("Awai OS 7735HS UEFI Secure Boot KEK v1", HERE / "certs/7735hs-KEK-v1.pem",
            "2af00756556a29a0cc9fc73cfbcfdcf5900b6161a19f8a8c51c7d6dcd505c195"),
}
SECRET_BLOCK = re.compile(rb"-----BEGIN (?:RSA |EC )?PRIVATE KEY-----.+?-----END (?:RSA |EC )?PRIVATE KEY-----\n?", re.S)


def main(argv):
    if len(argv) < 5 or (len(argv) - 2) % 3 or argv[1] not in KEYS:
        raise SystemExit(__doc__)
    title, cert, leaf = KEYS[argv[1]]
    jobs = [(Path(argv[i]), argv[i + 1], Path(argv[i + 2])) for i in range(2, len(argv), 3)]
    for request, expected, output in jobs:
        if output.exists() or output.with_suffix(".part").exists():
            raise SystemExit(f"{output} exists.")
        if sha256(request.read_bytes()).hexdigest() != expected:
            raise SystemExit(f"{request} does not match the stated SHA-256.")
    der = subprocess.run(["openssl", "x509", "-in", cert, "-outform", "DER"], capture_output=True, check=True).stdout
    if sha256(der).hexdigest() != leaf:
        raise SystemExit("The pinned certificate file differs from the enrolled one.")
    cert_public = subprocess.run(["openssl", "x509", "-in", cert, "-noout", "-pubkey"],
                                 capture_output=True, check=True).stdout
    document = subprocess.run(["op", "document", "get", title, "--vault", "Private", "--force"],
                              capture_output=True, timeout=300)
    if document.returncode:
        raise SystemExit(f"1Password did not return the {argv[1]} document.")
    blocks = SECRET_BLOCK.findall(document.stdout)
    del document
    if len(blocks) != 1:
        raise SystemExit(f"Expected one private key block in the document, found {len(blocks)}.")
    key = blocks.pop()
    key_public = subprocess.run(["openssl", "pkey", "-pubout"], input=key, capture_output=True)
    if key_public.returncode or key_public.stdout != cert_public:
        del key
        raise SystemExit(f"The key in 1Password does not match the {argv[1]} certificate.")
    try:
        for request, _, output in jobs:
            part = output.with_suffix(".part")
            signed = subprocess.run(["openssl", "cms", "-sign", "-binary", "-noattr", "-nosmimecap", "-md", "sha256",
                                     "-in", request, "-signer", cert, "-inkey", "/dev/stdin", "-outform", "DER",
                                     "-out", part], input=key, capture_output=True)
            if signed.returncode:
                part.unlink(missing_ok=True)
                raise SystemExit("openssl failed to sign.")
            subprocess.run(["openssl", "cms", "-verify", "-binary", "-inform", "DER", "-in", part, "-content", request,
                            "-nointern", "-certfile", cert, "-CAfile", cert, "-purpose", "any", "-out", "/dev/null"],
                           capture_output=True, check=True)
            part.rename(output)
            print(f"{output.name} {sha256(output.read_bytes()).hexdigest()}", flush=True)
    finally:
        del key


if __name__ == "__main__":
    main(sys.argv)
