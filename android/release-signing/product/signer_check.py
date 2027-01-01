#!/usr/bin/env python3
"""Check the signers that read_signers.py found against the role table, and two images against each other (AWAI-4885).

  signer_check.py check   READING.json ROLES.json TARGET
  signer_check.py public  READING.json TARGET_FILES_SHA256
  signer_check.py compare READING_A.json ROLES_A.json TARGET_A READING_B.json ROLES_B.json TARGET_B [--same-certificates]

`check` wants every APK, APEX container, APEX payload, SELinux policy entry, OTA certificate, build tag and the AVB key to be
the one of its role. `public` needs no role table: no APK, APEX container or APK inside an APEX may have a certificate that the
AOSP source publishes with its private key (aosp-public-certificates.json, AWAI-4890). The one exception is the CTS shim APEX, which
AOSP ships signed like that. Its `signers` go into the measurement of `user-release-keys` in ship-os-<target>.json. `compare` wants every module that both images have to be signed by the same role, and with
--same-certificates by the same certificate; it lists the modules that only one of them has. A rehearsal has its own table.
Both print JSON and end with status 1 when something does not fit.
"""
import base64
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import zipfile

POLICY_ROLES = {"platform": "platform", "sdk_sandbox": "sdk_sandbox", "bluetooth": "bluetooth", "media": "media", "network_stack": "networkstack", "nfc": "nfc"}
PLACEHOLDER = "assets/awai-placeholder"
CTS_SHIM = "com.android.apex.cts.shim.apex"
AOSP_TEST_KEY = "a40da80a59d170caa950cf15c18c454d47a39b26989d8b640ecd745ba71bf5dc"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def modulus(public_der):
    """The modulus of an RSA SubjectPublicKeyInfo."""
    def element(data, at):
        length, start = data[at + 1], at + 2
        if length & 0x80:
            size = length & 0x7F
            length, start = int.from_bytes(data[start:start + size], "big"), start + size
        return data[start:start + length], start + length
    outer, _ = element(public_der, 0)
    _, after_algorithm = element(outer, 0)
    bits, _ = element(outer, after_algorithm)
    key, _ = element(bits, 1)
    return int.from_bytes(element(key, 0)[0], "big")


def avb_public_key(public_der):
    """The AvbRSAPublicKeyHeader form of an RSA public key, as avbtool extract_public_key writes it."""
    n = modulus(public_der)
    bits = n.bit_length()
    return b"".join(v.to_bytes(size, "big") for v, size in ((bits, 4), (2**32 - pow(n, -1, 2**32), 4), (n, bits // 8), (pow(2, 2 * bits, n), bits // 8)))


def is_placeholder(apk):
    """mainline-standard-apps/README.md, "Placeholder": an app without code that stands in a trial image for one that is still to come."""
    if not zipfile.is_zipfile(io.BytesIO(apk)):
        return False
    with zipfile.ZipFile(io.BytesIO(apk)) as archive:
        return PLACEHOLDER in archive.namelist()


def product_keys(table):
    """{SHA-256: (target, role)} of every key that belongs to one product alone. A key that two products name is refused: then
    no later check could tell an image of the one from an image of the other."""
    found = {}
    for target, entry in table["targets"].items():
        for name, role in entry["roles"].items():
            if not role["public"]:
                continue
            der = base64.b64decode(role["public"])
            digests = {sha(der), *([sha(avb_public_key(der))] if role["kind"] == "public-key" else [])}
            for digest in digests:
                if found.get(digest, (target,))[0] != target:
                    raise SystemExit(f"roles.json gives {target} and {found[digest][0]} the same key ({name}).")
                found[digest] = (target, name)
    return found


def of_other_products(table, target, digests):
    """The keys of other products among these digests, as text."""
    keys = product_keys(table)
    return sorted({f"the {keys[d][1]} key of {keys[d][0]}" for d in digests if d in keys and keys[d][0] != target})


class Roles:
    def __init__(self, table, target):
        product_keys(table)
        self.table, self.target = table, table["targets"][target]
        self.roles = {**table["os"], **self.target["roles"]}
        self.certificate = {n: r["sha256"] for n, r in self.roles.items() if r["kind"] == "certificate"}
        self.key = {n: sha(avb_public_key(base64.b64decode(r["public"]))) for n, r in self.roles.items() if r["kind"] == "public-key" and r["public"]}
        self.by_certificate = {d: n for n, d in self.certificate.items() if d}
        self.by_key = {d: n for n, d in self.key.items()}

    def name(self, digest):
        """The role of a certificate, for a report."""
        if digest in self.by_certificate:
            return self.by_certificate[digest]
        if digest in self.target["presigned"].values():
            return f"publisher {digest[:8]}"
        return "AOSP test key" if digest == AOSP_TEST_KEY else f"unknown {digest[:8]}"

    def package(self, name, entry):
        """(role, certificate) an APK must have; (None, None) when the table does not say."""
        base = name.rsplit("/", 1)[1]
        role = self.target["modules"].get(base) or (self.table["certificates"].get(entry["aospKey"][0]) if len(entry["aospKey"]) == 1 else None)
        if role:
            return role, self.certificate[role]
        if base in self.target["presigned"]:
            return "publisher", self.target["presigned"][base]
        return None, None

    def apex(self, name, entry):
        base = name.rsplit("/", 1)[1].replace(".capex", ".apex")
        if base in self.table["presignedApexes"]:
            return "presigned", self.table["presignedApexes"][base], None, None
        container, payload = self.table["apexContainers"].get(entry["containerKey"]), self.table["apexPayloads"].get(entry["payloadKey"])
        return container, self.certificate.get(container), payload, self.key.get(payload)


def check(reading, table, target):
    roles, problems, counts = Roles(table, target), [], {}

    def want(what, role, expected, found, name=roles.name):
        if not role or not expected:
            problems.append(f"{what}: the table names no signer (it has {name(found)})")
        elif expected != found:
            problems.append(f"{what}: must be signed by {role} {expected[:8]}, has {name(found)} {str(found)[:8]}")
        else:
            counts[role] = counts.get(role, 0) + 1

    for section in ("apk", "nested"):
        for name, entry in sorted(reading[section].items()):
            shim = name.split("!")[0] in table["presignedApexes"]
            role, expected = ("presigned", table["presignedApexes"][name.split("!")[0]]) if shim else roles.package(name, entry)
            want(name, role, expected, entry["cert"])
            if "certs" in entry:
                problems.append(f"{name}: its signature schemes name different signers")
    for name, entry in sorted(reading["apex"].items()):
        container, certificate, payload, key = roles.apex(name, entry)
        want(name, container, certificate, entry["cert"])
        if container != "presigned":
            want(f"{name} payload", payload, key, entry["payload"], lambda d: roles.by_key.get(d, f"unknown {d[:8]}"))
    seen = set()
    for policy, signers in reading["policy"].items():
        for seinfo, digest in signers.items():
            if seinfo in POLICY_ROLES:
                seen.add(seinfo)
                want(f"{policy} {seinfo}", POLICY_ROLES[seinfo], roles.certificate[POLICY_ROLES[seinfo]], digest)
            elif digest == AOSP_TEST_KEY:
                problems.append(f"{policy} {seinfo}: names the AOSP test key")
    if missing := sorted(set(POLICY_ROLES) - seen):
        problems.append(f"No SELinux policy names: {', '.join(missing)}")
    if not reading["otacerts"]:
        problems.append("The image has no otacerts.zip")
    for name, digests in reading["otacerts"].items():
        if digests != [roles.certificate["ota"]]:
            problems.append(f"{name}: must hold the OTA certificate {str(roles.certificate['ota'])[:8]} only, has {', '.join(d[:8] for d in digests)}")
    tags = {f"{f}:{k}": v for f, props in reading["props"].items() for k, v in props.items() if k.endswith(".tags") or k.endswith(".fingerprint")}
    for key, value in tags.items():
        if not value.endswith("release-keys"):
            problems.append(f"{key} is {value}")
    vbmeta = reading["avb"].get("vbmeta", {})
    want("vbmeta", "avb", roles.key.get("avb"), vbmeta.get("key"), lambda d: roles.by_key.get(d, f"unknown {str(d)[:8]}"))
    if vbmeta.get("flags") != 0:
        problems.append("vbmeta disables verification")
    held = [d for section in ("apk", "nested", "apex") for e in reading[section].values() for d in (e["cert"], e.get("payload"), *e.get("certs", {}).values())]
    held += [d for digests in (*reading["otacerts"].values(), *(s.values() for s in reading["policy"].values())) for d in digests] + [vbmeta.get("key")]
    problems += [f"The image holds {found}" for found in of_other_products(table, target, held)]
    return {"target": target, "ok": not problems, "signedBy": dict(sorted(counts.items())), "avb": vbmeta, "problems": problems}


def public(reading, certificates, archive):
    """Every package with a public AOSP certificate in any of its signature schemes, and every package without a readable signer."""
    if not re.fullmatch(r"[0-9a-f]{64}", archive):
        raise SystemExit("TARGET_FILES_SHA256 is not a SHA-256")
    packages = {n: e for section in ("apk", "apex", "nested") for n, e in reading[section].items()}
    found = {n: sorted({e["cert"], *e.get("certs", {}).values()} & set(certificates)) for n, e in packages.items() if e["cert"]}
    exempt = lambda n: n.split("!")[0].rsplit("/", 1)[-1].replace(".capex", ".apex") == CTS_SHIM
    bad = {n: d for n, d in sorted(found.items()) if d and not exempt(n)}
    unread = sorted(n for n, e in packages.items() if not e["cert"])
    if not reading["apk"] or not reading["apex"]:
        raise SystemExit("The reading has no APK or no APEX; it is not one of a whole image")
    return {"ok": not bad and not unread, "signers": {"targetFilesSha256": archive, "packages": len(packages), "publicAosp": list(bad), "unread": unread},
            "exempt": sorted(n for n, d in found.items() if d and exempt(n)), "certificates": {d: certificates[d] for d in sorted({d for ds in bad.values() for d in ds})}}


def compare(reading_a, roles_a, reading_b, roles_b, same_certificates):
    def signers(reading, roles):
        """{module: (role, digest)}; the build ID and the product name in a path are left out."""
        out, plain = {}, lambda name: re.sub(r"@[^/]+", "", re.sub(r"lineage_Generic_\w+?_awai_ab", "PRODUCT", name))
        for section in ("apk", "nested"):
            for name, entry in reading[section].items():
                out[plain(name)] = (roles.name(entry["cert"]), entry["cert"])
        for name, entry in reading["apex"].items():
            out[name.replace(".capex", ".apex")] = (roles.name(entry["cert"]), entry["cert"])
            out[name.replace(".capex", ".apex") + " payload"] = (roles.by_key.get(entry["payload"], f"unknown {entry['payload'][:8]}"), entry["payload"])
        return out
    a, b = signers(reading_a, roles_a), signers(reading_b, roles_b)
    common = sorted(set(a) & set(b))
    different = {n: [f"{r} {d[:8]}" for r, d in (a[n], b[n])] for n in common if a[n][0] != b[n][0] or (same_certificates and a[n][1] != b[n][1])}
    return {"ok": not different, "common": len(common), "sameCertificate": sum(a[n][1] == b[n][1] for n in common), "different": different,
            "onlyA": {n: a[n][0] for n in sorted(set(a) - set(b))}, "onlyB": {n: b[n][0] for n in sorted(set(b) - set(a))}}


def main(argv):
    load = lambda path: json.loads(Path(path).read_text())
    if argv[:1] == ["check"] and len(argv) == 4:
        result = check(load(argv[1]), load(argv[2]), argv[3])
    elif argv[:1] == ["public"] and len(argv) == 3:
        result = public(load(argv[1]), load(Path(__file__).parent / "aosp-public-certificates.json")["certificates"], argv[2])
    elif argv[:1] == ["compare"] and len(argv) in (7, 8) and argv[7:] in ([], ["--same-certificates"]):
        result = compare(load(argv[1]), Roles(load(argv[2]), argv[3]), load(argv[4]), Roles(load(argv[5]), argv[6]), len(argv) == 8)
    else:
        raise SystemExit(__doc__)
    print(json.dumps(result, indent=1, ensure_ascii=False))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
