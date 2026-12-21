#!/usr/bin/env python3
"""Build UEFI Secure Boot authenticated variables (PK, KEK, db) from public certificates (AWAI-4316).

Reads no private key. Signing happens elsewhere (sign-request.py, owner-approved 1Password read).

  uefi-auth.py request VAR CERT.pem OUT_DIR
      writes VAR.esl and VAR.tosign (the bytes the signer must sign, UEFI 2.11 section 8.2.2)
  uefi-auth.py assemble VAR CERT.pem SIGNATURE.der SIGNER.pem OUT.auth
      checks the detached PKCS#7 signature over VAR.tosign against SIGNER.pem, then writes
      EFI_VARIABLE_AUTHENTICATION_2 || ESL
  uefi-auth.py check VAR CERT.pem SIGNER.pem FILE.auth
      re-derives the ESL and the signed bytes from the certificate and verifies FILE.auth

VAR is PK, KEK or db (full writes, Setup Mode, 2026-12-07T00:00:00Z) or db-append or dbx-append (APPEND_WRITE of
one certificate to db or dbx in User Mode, signed by KEK, 2026-12-07T08:00:00Z).

The timestamp and the signature owner GUID are fixed, so the same certificate always gives the same
ESL and the same bytes to sign.
"""
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import uuid

TIMESTAMP = (2026, 12, 7, 0, 0, 0)  # EFI_TIME of the v1 enrollment; a later re-enrollment needs a later time
OWNER = uuid.UUID("be14fb36-7fbf-4c56-8b75-98bc1e7a0001")  # SignatureOwner in every ESL entry
X509 = uuid.UUID("a5c059a1-94e4-4aa7-87b5-ab155c2bf072")    # EFI_CERT_X509_GUID
PKCS7 = uuid.UUID("4aafd29d-68df-49ee-8aa9-347d375665a7")   # EFI_CERT_TYPE_PKCS7_GUID
GLOBAL = uuid.UUID("8be4df61-93ca-11d2-aa0d-00e098032b8c")  # EFI_GLOBAL_VARIABLE
IMAGE_DB = uuid.UUID("d719b2cb-3d3a-4596-a3bc-dad00e67656f")  # EFI_IMAGE_SECURITY_DATABASE_GUID
ATTRIBUTES = 0x01 | 0x02 | 0x04 | 0x20  # NV, BS, RT, TIME_BASED_AUTHENTICATED_WRITE_ACCESS
APPEND = ATTRIBUTES | 0x40               # + APPEND_WRITE
APPEND_TIMESTAMP = (2026, 12, 7, 8, 0, 0)
# VAR: (UEFI variable name, vendor GUID, attributes, EFI_TIME)
VARIABLES = {"PK": ("PK", GLOBAL, ATTRIBUTES, TIMESTAMP), "KEK": ("KEK", GLOBAL, ATTRIBUTES, TIMESTAMP),
             "db": ("db", IMAGE_DB, ATTRIBUTES, TIMESTAMP),
             "db-append": ("db", IMAGE_DB, APPEND, APPEND_TIMESTAMP), "dbx-append": ("dbx", IMAGE_DB, APPEND, APPEND_TIMESTAMP)}
SIGNER_ROLE = {"PK": "PK", "KEK": "PK", "db": "KEK", "db-append": "KEK", "dbx-append": "KEK"}


def der_of(cert: Path) -> bytes:
    return subprocess.run(["openssl", "x509", "-in", str(cert), "-outform", "DER"],
                          capture_output=True, check=True).stdout


def efi_time(var: str = "PK") -> bytes:
    year, month, day, hour, minute, second = VARIABLES[var][3]
    return struct.pack("<HBBBBBBIhBB", year, month, day, hour, minute, second, 0, 0, 0, 0, 0)


def esl(cert: Path) -> bytes:
    der = der_of(cert)
    size = 16 + len(der)
    return X509.bytes_le + struct.pack("<III", 28 + size, 0, size) + OWNER.bytes_le + der


def tosign(var: str, cert: Path) -> bytes:
    name, guid, attributes, _ = VARIABLES[var]
    return name.encode("utf-16-le") + guid.bytes_le + struct.pack("<I", attributes) + efi_time(var) + esl(cert)


def _length(data: bytes, at: int):
    first = data[at]
    if first < 0x80:
        return first, at + 1
    count = first & 0x7F
    return int.from_bytes(data[at + 1:at + 1 + count], "big"), at + 1 + count


def signed_data(pkcs7: bytes) -> bytes:
    """Return the SignedData SEQUENCE: a ContentInfo wrapper (OID signedData, [0]) is removed."""
    if pkcs7[0] != 0x30:
        raise SystemExit("The signature is not a DER SEQUENCE.")
    _, body = _length(pkcs7, 1)
    if pkcs7[body:body + 11] != bytes.fromhex("06092a864886f70d010702"):
        return pkcs7  # already SignedData
    at = body + 11
    if pkcs7[at] != 0xA0:
        raise SystemExit("The ContentInfo has no [0] content.")
    length, inner = _length(pkcs7, at + 1)
    return pkcs7[inner:inner + length]


def verify(content: bytes, signature: bytes, signer: Path) -> None:
    with tempfile.TemporaryDirectory() as work:
        content_file, signature_file = Path(work, "content"), Path(work, "signature")
        content_file.write_bytes(content)
        # openssl wants a ContentInfo; wrap SignedData back for the check.
        body = signature
        wrapped = bytes.fromhex("06092a864886f70d010702") + b"\xa0" + _der_length(len(body)) + body
        signature_file.write_bytes(b"\x30" + _der_length(len(wrapped)) + wrapped)
        result = subprocess.run(["openssl", "cms", "-verify", "-binary", "-inform", "DER", "-in", str(signature_file),
                                 "-content", str(content_file), "-certfile", str(signer), "-CAfile", str(signer),
                                 "-purpose", "any", "-nointern", "-out", "/dev/null"], capture_output=True)
        if result.returncode:
            raise SystemExit("The signature does not verify against the signer certificate: "
                             + result.stderr.decode(errors="replace").strip())


def _der_length(length: int) -> bytes:
    if length < 0x80:
        return bytes([length])
    raw = length.to_bytes((length.bit_length() + 7) // 8, "big")
    return bytes([0x80 | len(raw)]) + raw


def auth(var: str, cert: Path, signature: bytes) -> bytes:
    certificate = struct.pack("<IHH", 24 + len(signature), 0x0200, 0x0EF1) + PKCS7.bytes_le + signature
    return efi_time(var) + certificate + esl(cert)


def split_auth(data: bytes):
    length, revision, kind = struct.unpack_from("<IHH", data, 16)
    if revision != 0x0200 or kind != 0x0EF1 or data[24:40] != PKCS7.bytes_le:
        raise SystemExit("Not an EFI_VARIABLE_AUTHENTICATION_2 with a PKCS#7 certificate.")
    return data[:16], data[40:16 + length], data[16 + length:]


def main(argv):
    command, var = argv[1], argv[2]
    if var not in VARIABLES:
        raise SystemExit(f"Unknown variable {var}; expected one of {sorted(VARIABLES)}.")
    cert = Path(argv[3])
    if command == "request" and len(argv) == 5:
        out = Path(argv[4])
        (out / f"{var}.esl").write_bytes(esl(cert))
        (out / f"{var}.tosign").write_bytes(tosign(var, cert))
    elif command == "assemble" and len(argv) == 7:
        signature = signed_data(Path(argv[4]).read_bytes())
        verify(tosign(var, cert), signature, Path(argv[5]))
        output = Path(argv[6])
        if output.exists():
            raise SystemExit(f"{output} exists.")
        output.write_bytes(auth(var, cert, signature))
    elif command == "check" and len(argv) == 6:
        timestamp, signature, payload = split_auth(Path(argv[5]).read_bytes())
        if timestamp != efi_time(var) or payload != esl(cert):
            raise SystemExit("The timestamp or the signature list differs from the certificate.")
        verify(tosign(var, cert), signature, Path(argv[4]))
    else:
        raise SystemExit(__doc__)
    print(f"{command} {var} ok")


if __name__ == "__main__":
    main(sys.argv)
