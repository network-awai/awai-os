#!/usr/bin/env python3
"""Read every signer of a target-files archive: public certificates and keys only (AWAI-4885).

  read_signers.py TARGET_FILES.zip HOST_TOOLS SCRATCH_DIR OUT.json

It lists the certificate of each APK and APEX container (v1, v2, v3), the payload public key of each APEX, the APKs inside
APEX payloads, the certificates in the SELinux app policies, otacerts.zip, the build tags and the AVB key and rollback index
of vbmeta. HOST_TOOLS is the host output (or an unpacked otatools.zip) of a build; its deapexer reads the payloads.
Nothing in the archive is changed. OUT.json is new and also holds the public certificates themselves.
"""
import base64
import concurrent.futures
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile

SCHEMES = {0x7109871A: "v2", 0xF05368C0: "v3", 0x1B93AD61: "v3.1"}
AVB_ALGORITHMS = {1: "SHA256_RSA2048", 2: "SHA256_RSA4096", 3: "SHA256_RSA8192", 4: "SHA512_RSA2048", 5: "SHA512_RSA4096", 6: "SHA512_RSA8192"}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def block_certificates(data):
    """The signer certificate (DER) of each APK signature scheme in the signing block."""
    end = data.rfind(b"PK\x05\x06")
    directory, = struct.unpack_from("<I", data, end + 16)
    if data[directory - 16:directory] != b"APK Sig Block 42":
        return {}
    size, = struct.unpack_from("<Q", data, directory - 24)
    at, stop, out = directory - size, directory - 24, {}
    while at < stop:
        length, kind = struct.unpack_from("<QI", data, at)
        if kind in SCHEMES:
            block, p = data[at + 12:at + 8 + length], 12
            digests, = struct.unpack_from("<I", block, p)
            p += 4 + digests + 4
            count, = struct.unpack_from("<I", block, p)
            out[SCHEMES[kind]] = block[p + 4:p + 4 + count]
        at += 8 + length
    return out


def v1_certificate(archive):
    blocks = [n for n in archive.namelist() if re.fullmatch(r"META-INF/[^/]+\.(RSA|EC|DSA)", n)]
    if not blocks:
        return {}
    pem = subprocess.run(["openssl", "pkcs7", "-inform", "DER", "-print_certs"], input=archive.read(blocks[0]), capture_output=True, check=True)
    return {"v1": subprocess.run(["openssl", "x509", "-outform", "DER"], input=pem.stdout, capture_output=True, check=True).stdout}


class Reader:
    def __init__(self):
        self.certificates, self.keys = {}, {}

    def package(self, data):
        """{"cert": SHA-256} of an APK or APEX; "certs" as well when its schemes do not agree."""
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            found = {**v1_certificate(archive), **block_certificates(data)}
        for der in found.values():
            self.certificates[sha(der)] = base64.b64encode(der).decode()
        digests = {scheme: sha(der) for scheme, der in found.items()}
        best = next((digests[s] for s in ("v3.1", "v3", "v2", "v1") if s in digests), None)
        return {"cert": best, "schemes": sorted(digests), **({"certs": digests} if len(set(digests.values())) > 1 else {})}

    def key(self, data):
        self.keys[sha(data)] = base64.b64encode(data).decode()
        return sha(data)


def rows(text):
    out = {}
    for line in text.splitlines():
        fields = dict(re.findall(r'(\w+)="([^"]*)"', line))
        if fields:
            out.setdefault(fields["name"], []).append(fields)
    return out


def strip(name):
    return re.sub(r"\.x509\.pem$|\.pem$", "", name)


def vbmeta(data):
    magic, _, _, _, _, algorithm = struct.unpack_from(">4sLLQQL", data)
    if magic != b"AVB0":
        raise ValueError("vbmeta.img has no AVB header")
    authentication, = struct.unpack_from(">Q", data, 12)
    key_offset, key_size = struct.unpack_from(">QQ", data, 64)
    rollback, flags = struct.unpack_from(">QL", data, 112)
    key = data[256 + authentication + key_offset:][:key_size]
    return {"algorithm": AVB_ALGORITHMS.get(algorithm, str(algorithm)), "rollbackIndex": rollback, "flags": flags, "key": key}


def read(target_files, tools, scratch, jobs=6):
    reader = Reader()
    env = dict(os.environ, PATH=f"{tools / 'bin'}:{os.environ.get('PATH', '/usr/bin:/bin')}")
    with zipfile.ZipFile(target_files) as z:
        names = z.namelist()
        apk_keys, apex_keys = rows(z.read("META/apkcerts.txt").decode()), rows(z.read("META/apexkeys.txt").decode())
        out = {"apk": {}, "apex": {}, "nested": {}}

        def aosp(name):
            return sorted({strip(k["certificate"]) for k in apk_keys.get(name, [])})

        for name in sorted(n for n in names if n.endswith(".apk")):
            out["apk"][name] = {**reader.package(z.read(name)), "aospKey": aosp(name.rsplit("/", 1)[1])}

        def apex(name):
            with zipfile.ZipFile(target_files) as own:
                data = own.read(name)
            base = re.sub(r"\.capex$", ".apex", name.rsplit("/", 1)[1])
            row = (apex_keys.get(base) or [{}])[0]
            entry = {**reader.package(data), "containerKey": strip(row.get("container_certificate", "")), "payloadKey": strip(row.get("private_key", ""))}
            with zipfile.ZipFile(io.BytesIO(data)) as outer:
                if "original_apex" in outer.namelist():
                    data, entry["compressed"] = outer.read("original_apex"), True
            with zipfile.ZipFile(io.BytesIO(data)) as inner:
                entry["payload"] = reader.key(inner.read("apex_pubkey"))
            nested = {}
            with tempfile.TemporaryDirectory(dir=scratch) as directory:
                path = Path(directory) / "x.apex"
                path.write_bytes(data)
                subprocess.run(["deapexer", "--debugfs_path", tools / "bin/debugfs_static", "--fsckerofs_path", tools / "bin/fsck.erofs", "extract", path, f"{directory}/x"],
                               env=env, check=True, capture_output=True, text=True)
                for apk in sorted(Path(directory, "x").rglob("*.apk")):
                    nested[f"{base}!{apk.relative_to(Path(directory, 'x'))}"] = {**reader.package(apk.read_bytes()), "aospKey": aosp(apk.name)}
            return name, entry, nested

        with concurrent.futures.ThreadPoolExecutor(jobs) as pool:
            for name, entry, nested in pool.map(apex, sorted(n for n in names if n.endswith((".apex", ".capex")))):
                out["apex"][name] = entry
                out["nested"].update(nested)

        out["policy"] = {}
        for name in names:
            if name.endswith("_mac_permissions.xml"):
                for signer in ET.fromstring(z.read(name)).iter("signer"):
                    der = bytes.fromhex(signer.get("signature"))
                    reader.certificates[sha(der)] = base64.b64encode(der).decode()
                    for seinfo in signer.iter("seinfo"):
                        out["policy"].setdefault(name, {})[seinfo.get("value")] = sha(der)
        out["otacerts"] = {}
        for name in (n for n in names if n.endswith("otacerts.zip")):
            with zipfile.ZipFile(io.BytesIO(z.read(name))) as certs:
                for member in certs.namelist():
                    pem = subprocess.run(["openssl", "x509", "-outform", "DER"], input=certs.read(member), capture_output=True, check=True).stdout
                    reader.certificates[sha(pem)] = base64.b64encode(pem).decode()
                    out["otacerts"].setdefault(name, []).append(sha(pem))
        props = {}
        for name in names:
            if name.endswith("build.prop"):
                for line in z.read(name).decode("utf-8", "replace").splitlines():
                    if re.match(r"ro\.(\w+\.)*build\.(tags|type|fingerprint|version\.incremental)=", line):
                        key, value = line.split("=", 1)
                        props.setdefault(name, {})[key] = value
        out["props"] = props
        misc = dict(line.split("=", 1) for line in z.read("META/misc_info.txt").decode().splitlines() if "=" in line)
        out["avb"] = {k: v for k, v in misc.items() if k in ("avb_vbmeta_algorithm", "avb_vbmeta_args")}
        if "IMAGES/vbmeta.img" in names:
            image = vbmeta(z.read("IMAGES/vbmeta.img"))
            image["key"] = reader.key(image["key"])
            out["avb"]["vbmeta"] = image
    out["certificates"], out["keys"] = reader.certificates, reader.keys
    return out


def main(argv):
    if len(argv) != 5:
        raise SystemExit(__doc__)
    target_files, tools, scratch, output = Path(argv[1]), Path(argv[2]), Path(argv[3]), Path(argv[4])
    if output.exists():
        raise SystemExit(f"{output} exists.")
    if not shutil.which("deapexer", path=str(tools / "bin")):
        raise SystemExit(f"{tools} has no bin/deapexer.")
    result = read(target_files, tools, scratch)
    output.write_text(json.dumps(result, indent=1, sort_keys=True))
    print(json.dumps({k: len(result[k]) for k in ("apk", "apex", "nested", "certificates", "keys")}))


if __name__ == "__main__":
    main(sys.argv)
