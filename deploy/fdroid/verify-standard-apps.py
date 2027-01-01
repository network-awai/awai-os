#!/usr/bin/env python3
"""Check the signed F-Droid v2 snapshot against the Mainline Generic APK lock."""

import argparse
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import json
import re
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, build_opener
import zipfile

from fdroidserver import common, index
from fdroidserver.exception import FDroidException


MAX_ENTRY_BYTES = 4 * 1024 * 1024
MAX_INSTALLER_BYTES = 16 * 1024 * 1024
TRUST_ASSET_LIMITS = {"store-root.der": 4096, "keys.txt": 16384, "keys.sig": 4096}
CATALOG_NAME = "catalog-envelope.json"
CATALOG_LIMIT = 256 * 1024
# Asset paths accepted by Android Catalog.assetFor for this product set.
CATALOG_ASSETS = {
    "network.awai.drive": "awai-drive",
    "network.awai.hozon": "awai-hozon",
    "network.awai.gaka": "gaka",
    "network.awai.murakumo": "awai-murakumo",
    "network.awai.store": "itonami-store",
    "network.itonami.app": "itonami",
    "network.itonami.dougaka": "dougaka",
}

stager_path = (
    Path(__file__).resolve().parents[2]
    / "android/desktop/mainline-standard-apps/stage-standard-apps.py"
)
spec = spec_from_file_location("standard_app_stager", stager_path)
stager = module_from_spec(spec)
spec.loader.exec_module(stager)
import sys
if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
from product_apps import FDROID_APP_IDS, validate_release_pins
FDROID_APPS = {app_id: stager.APPS[app_id] for app_id in sorted(FDROID_APP_IDS)}
FDROID_BY_PACKAGE = {
    package: (app_id, module) for app_id, (package, module) in FDROID_APPS.items()
}


def repo_file(repo, name):
    path = repo / name
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"{name}: expected a regular repository file")
    return path


def verify_entry(path, fingerprint):
    # fdroidserver verifies the JAR signature, then reopens it to read the JSON.
    with TemporaryDirectory(prefix=".awai-fdroid-entry-") as temporary:
        entry = Path(temporary) / path.name
        shutil.copyfile(path, entry)
        with zipfile.ZipFile(entry) as jar:
            members = jar.infolist()
            if sum(member.file_size for member in members) > MAX_ENTRY_BYTES:
                raise ValueError("entry.jar exceeds the maximum uncompressed size")
            if [member.filename for member in members
                    if not member.filename.startswith("META-INF/")] != ["entry.json"]:
                raise ValueError("entry.jar must contain one entry.json payload")
        return index.get_index_from_jar(entry, fingerprint)


def verify_repo_apk(path, size, pin, build_tools):
    # The hash, package metadata and signing certificate must describe the same bytes.
    with TemporaryDirectory(prefix=".awai-fdroid-apk-") as temporary:
        apk = Path(temporary) / path.name
        shutil.copyfile(path, apk)
        if size != apk.stat().st_size:
            raise ValueError(f"{pin['package']}: indexed file length differs")
        stager.verify_apk(apk, pin, build_tools)


def https_repo_url(url):
    if not isinstance(url, str):
        raise ValueError("missing HTTPS repository URL")
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
            or parsed.password is not None or "?" in url or "#" in url):
        raise ValueError("use an HTTPS repository URL without credentials, query or fragment")
    https_origin(parsed)
    return url.rstrip("/")


def https_origin(parsed):
    port = parsed.port
    return parsed.hostname, 443 if port is None else port


class HTTPSRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        https_repo_url(newurl)
        if https_origin(urlsplit(req.full_url)) != https_origin(urlsplit(newurl)):
            raise ValueError("repository redirects must stay on the same HTTPS origin")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def readback_snapshot(base_url, repo, lock, build_tools, fingerprint, *, allow_subset=False, verify_catalog=False):
    base_url = https_repo_url(base_url)
    opener = build_opener(HTTPSRedirect())

    def download(name, maximum):
        if type(maximum) is not int or maximum < 1:
            raise ValueError(f"{name}: invalid repository file size")
        with opener.open(f"{base_url}/{name}", timeout=30) as response, (repo / name).open("wb") as output:
            while chunk := response.read(min(1024 * 1024, maximum + 1)):
                maximum -= len(chunk)
                if maximum < 0:
                    raise ValueError(f"{name}: response exceeds the expected maximum size")
                output.write(chunk)

    receipt = verify_snapshot(repo, lock, build_tools, fingerprint, allow_subset=allow_subset, download=download)
    if verify_catalog:
        download(CATALOG_NAME, CATALOG_LIMIT)
    return {"repositoryUrl": base_url, **receipt}


def verify_snapshot(repo, lock, build_tools, fingerprint, *, allow_subset=False, download=None):
    if not stager.HEX256.fullmatch(fingerprint):
        raise ValueError("repository fingerprint must be 64 lowercase hex digits")
    pins = stager.load_lock(lock)
    validate_release_pins(pins, allow_subset=allow_subset)
    if any(pin["signerSha256"] == fingerprint for pin in pins):
        raise ValueError("repository and APKs must use separate signing certificates")

    def get_file(name, maximum):
        if download is not None:
            download(name, maximum)
        return repo_file(repo, name)

    common.config = {"apksigner": str(build_tools / "apksigner")}
    common.fill_config_defaults(common.config)
    entry, _, certificate = verify_entry(get_file("entry.jar", MAX_ENTRY_BYTES), fingerprint)
    advertised = entry["index"]
    if advertised["name"] != "/index-v2.json":
        raise ValueError("signed entry must point to /index-v2.json")
    index_path = get_file("index-v2.json", advertised["size"])
    raw = index_path.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    if advertised["size"] != len(raw) or advertised["sha256"] != digest:
        raise ValueError("index-v2.json length or digest differs from the signed entry")

    snapshot = json.loads(raw)
    packages = snapshot["packages"]
    if (
        advertised["numPackages"] != len(packages)
        or entry["timestamp"] != snapshot["repo"]["timestamp"]
    ):
        raise ValueError("signed entry and v2 index metadata disagree")
    if set(packages) != {pin["package"] for pin in pins}:
        raise ValueError("packages in the v2 index differ from the APK lock")

    receipt = {}
    for pin in pins:
        package, version, sha256 = pin["package"], pin["versionCode"], pin["sha256"]
        versions = packages[package]["versions"]
        selected = versions.get(sha256)
        if selected is None:
            raise ValueError(f"{package}: no indexed APK with the locked digest")
        if any(
            other["manifest"]["versionCode"] >= version
            for digest_key, other in versions.items()
            if digest_key != sha256
        ):
            raise ValueError(f"{package}: the index offers another APK at or above the locked version")
        manifest = selected["manifest"]
        if (
            manifest["versionCode"] != version
            or manifest["signer"]["sha256"] != [pin["signerSha256"]]
        ):
            raise ValueError(f"{package}: indexed version or APK signer differs from the lock")

        name = f"{package}_{version}.apk"
        metadata = selected["file"]
        if metadata["name"] != f"/{name}" or metadata["sha256"] != sha256:
            raise ValueError(f"{package}: indexed file name or digest differs")
        apk = get_file(name, metadata["size"])
        verify_repo_apk(apk, metadata["size"], pin, build_tools)
        receipt[package] = {
            "versionCode": version,
            "apkBytes": metadata["size"],
            "sha256": sha256,
            "signerSha256": pin["signerSha256"],
        }

    return {
        "repositoryAddress": snapshot["repo"].get("address"),
        "repositoryFingerprint": certificate.lower(),
        "indexSha256": digest,
        "indexTimestamp": entry["timestamp"],
        "apps": receipt,
    }


def only_member(archive, expected_names):
    matches = [member for member in archive.infolist() if member.filename in expected_names]
    if len(matches) != 1 or matches[0].is_dir():
        raise ValueError(f"expected one regular ZIP entry for {expected_names[0]}")
    return matches[0]


def product_apk(archive, directory, module):
    suf = f"{directory}/{module}/{module}.apk"
    return only_member(archive, [f"PRODUCT/{suf}", f"SYSTEM/product/{suf}"])


def asset(archive, name, maximum):
    member = only_member(archive, ["assets/" + name])
    if not 0 < member.file_size <= maximum:
        raise ValueError(f"{name}: invalid embedded asset size")
    return archive.read(member)


def copy_member(archive, member, destination):
    with archive.open(member) as source, destination.open("xb") as output:
        shutil.copyfileobj(source, output, length=1024 * 1024)


def verify_installer_identity(apk, installer_signer, build_tools):
    package = stager.checked_output(build_tools / "aapt2", "dump", "badging", apk)
    if not re.search(r"^package: name='network\.awai\.installer' ", package, re.M):
        raise ValueError("unexpected privileged installer package")
    signers = stager.checked_output(build_tools / "apksigner", "verify", "--print-certs", apk)
    certificates = re.findall(r"^Signer #\d+ certificate SHA-256 digest: ([0-9a-fA-F]+)$", signers, re.M)
    if certificates != [installer_signer]:
        raise ValueError("privileged installer certificate differs from the release pin")


def verify_embedded_settings(store_apk, installer_apk, receipt, installer_signer):
    repository = https_repo_url(receipt["repositoryAddress"]) + "/"
    if receipt.get("repositoryUrl") and repository != receipt["repositoryUrl"] + "/":
        raise ValueError("signed F-Droid address differs from the HTTPS readback URL")
    with zipfile.ZipFile(store_apk) as store, zipfile.ZipFile(installer_apk) as installer:
        settings = json.loads(asset(store, "fdroid-update.json", 4096))
        authority = json.loads(asset(installer, "installer-trust.json", 8192))
        if (settings["repository"] != repository or authority["repositoryUrl"] != repository
                or settings["repositorySha256"] != receipt["repositoryFingerprint"]
                or authority["repositorySha256"] != receipt["repositoryFingerprint"]
                or settings["installerSha256"] != installer_signer):
            raise ValueError("Store, OS installer and signed repository pins disagree")
        first, last = settings["earliestTimestampMs"], settings["latestTimestampMs"]
        if (type(first) is not int or type(last) is not int
                or not 0 < first <= receipt["indexTimestamp"] <= last < 2**63
                or authority["repositoryEarliestMs"] != first or authority["repositoryLatestMs"] != last):
            raise ValueError("published index and embedded timestamp windows disagree")
        publishers = {package: value["signerSha256"] for package, value in receipt["apps"].items()}
        if authority["schema"] != "awai.installer.trust.v1" or authority["publishers"] != publishers:
            raise ValueError("OS installer publisher pins differ from the release lock")
        for name, maximum in TRUST_ASSET_LIMITS.items():
            if asset(store, name, maximum) != asset(installer, name, maximum):
                raise ValueError(f"{name}: Store and OS installer trust material differs")


def verify_store_catalog(envelope, store_apk, receipt, scratch):
    with envelope.open("rb") as source:
        raw = source.read(CATALOG_LIMIT + 1)
    if not 0 < len(raw) <= CATALOG_LIMIT:
        raise ValueError("Awai catalog envelope exceeds its size limit")
    # Authenticate using the existing Store key-list implementation and the exact
    # trust assets from the lock-matched production Store APK.
    with zipfile.ZipFile(store_apk) as store:
        for name, limit in {**TRUST_ASSET_LIMITS, "catalog.json": 131072, "catalog.sig": 4096}.items():
            (scratch / name).write_bytes(asset(store, name, limit))
    module = (Path(__file__).resolve().parents[2] / "android/client/key-list.js").as_uri()
    script = f"import {{ authentic, base64Bytes, verifyKeyList }} from {json.dumps(module)};\n" + """
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const [directory, envelopeFile] = process.argv.slice(1);
const read = name => readFileSync(join(directory, name));
const now = Math.floor(Date.now() / 1000);
const decode = bytes => new TextDecoder('utf-8', {fatal: true}).decode(bytes);
const keys = await verifyKeyList(read('keys.txt'), read('keys.sig'), read('store-root.der'), now, 0);
const bundled = read('catalog.json');
if (!await authentic(keys, 'catalog', bundled, read('catalog.sig'))) throw Error('bundled catalog signature');
const envelope = JSON.parse(decode(readFileSync(envelopeFile)));
if (typeof envelope.raw !== 'string' || typeof envelope.signature !== 'string') throw Error('catalog envelope');
const body = new TextEncoder().encode(envelope.raw);
const sig = base64Bytes(envelope.signature);
if (!body.length || body.length > 131072 || !sig.length || sig.length > 4096
    || !await authentic(keys, 'catalog', body, sig)) throw Error('Awai catalog signature or size');
const catalog = JSON.parse(envelope.raw);
const baseline = JSON.parse(decode(bundled));
if (catalog.schema !== 'itonami.store.bundled.v1' || !Number.isSafeInteger(baseline.revision)
    || !Number.isSafeInteger(catalog.revision) || catalog.revision <= baseline.revision
    || !Number.isSafeInteger(catalog.expiresAt) || catalog.expiresAt <= now
    || !Number.isSafeInteger(baseline.expiresAt) || baseline.expiresAt <= now) {
  throw Error('Awai catalog schema, revision, or expiry');
}
console.log(JSON.stringify(catalog));
"""
    checked = subprocess.run(["node", "--input-type=module", "-e", script, "--", str(scratch), str(envelope)],
                             capture_output=True, text=True)
    if checked.returncode != 0:
        raise ValueError("Awai catalog does not verify with the product Store trust and revision")
    catalog = json.loads(checked.stdout)
    apps = catalog["apps"]
    pins = receipt["apps"]
    if len(apps) != len(pins) or {app["id"] for app in apps} != set(pins):
        raise ValueError("Awai catalog packages differ from the verified F-Droid index")
    for app in apps:
        package = app["id"]
        pin = pins[package]
        expected = {
            "bytes": pin["apkBytes"], "sha256": pin["sha256"], "signerSha256": pin["signerSha256"],
            "platform": "android", "runtime": "android", "kind": "apk",
            "asset": f"packages/{CATALOG_ASSETS[package]}.apk",
        }
        artifacts = app["artifacts"]
        if (type(app["versionCode"]) is not int or app["versionCode"] != pin["versionCode"]
                or len(artifacts) != 1 or type(artifacts[0].get("bytes")) is not int
                or any(artifacts[0].get(key) != value for key, value in expected.items())):
            raise ValueError(f"{package}: Awai catalog artifact differs from the verified F-Droid index")
    return {"revision": catalog["revision"], "expiresAt": catalog["expiresAt"],
            "sha256": hashlib.sha256(raw).hexdigest()}


def verify_target_files(target, expected_sha256, installer_signer, receipt, build_tools, *, catalog=None):
    if not stager.HEX256.fullmatch(expected_sha256) or not stager.HEX256.fullmatch(installer_signer):
        raise ValueError("target-files and installer pins must be lowercase SHA-256 digests")
    with target.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != expected_sha256:
            raise ValueError("target-files digest differs from the release pin")
        source.seek(0)
        with zipfile.ZipFile(source) as archive, TemporaryDirectory(prefix=".awai-product-apks-") as directory:
            scratch = Path(directory)
            store = scratch / "Store.apk"
            installer = scratch / "AwaiUpdateInstaller.apk"
            for package, pin in receipt["apps"].items():
                if package not in FDROID_BY_PACKAGE:
                    raise ValueError(f"unsupported F-Droid package: {package}")
                app_id, module = FDROID_BY_PACKAGE[package]
                entry = product_apk(archive, "app", module)
                if entry.file_size != pin["apkBytes"]:
                    raise ValueError(f"{package}: target-files APK size differs from the signed repository")
                with archive.open(entry) as apk:
                    if hashlib.file_digest(apk, "sha256").hexdigest() != pin["sha256"]:
                        raise ValueError(f"{package}: target-files APK digest differs from the signed repository")
                if app_id == "itonami-store":
                    copy_member(archive, entry, store)
            item = product_apk(archive, "priv-app", "AwaiUpdateInstaller")
            if not 0 < item.file_size <= MAX_INSTALLER_BYTES:
                raise ValueError("privileged installer APK has an invalid size")
            copy_member(archive, item, installer)
            verify_installer_identity(installer, installer_signer, build_tools)
            verify_embedded_settings(store, installer, receipt, installer_signer)
            if catalog is not None:
                receipt["storeCatalog"] = verify_store_catalog(catalog, store, receipt, scratch)
    return {
        "targetFilesSha256": expected_sha256,
        "installerSignerSha256": installer_signer,
        "matchingProductApks": len(receipt["apps"]),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--repo", type=Path, help="local readback of the repo directory")
    source.add_argument("--repo-url", help="published HTTPS repository directory")
    parser.add_argument("--lock", type=Path, required=True)
    parser.add_argument("--build-tools", type=Path, required=True)
    parser.add_argument("--fingerprint", required=True, help="independently obtained repo certificate SHA-256")
    parser.add_argument("--allow-subset", action="store_true", help="allow a reduced set for QA only")
    parser.add_argument("--target-files", type=Path, help="check the signed Generic release image against this repository")
    parser.add_argument("--target-files-sha256", help="independently recorded signed target-files digest")
    parser.add_argument("--installer-signer-sha256", help="approved OS Installer APK signer certificate")
    parser.add_argument("--verify-store-catalog", action="store_true",
                        help="include the signed native Store catalog in the product verification")
    args = parser.parse_args()
    image_args = (args.target_files, args.target_files_sha256, args.installer_signer_sha256)
    if any(image_args) and (not all(image_args) or args.allow_subset):
        parser.error("image verification requires all three image arguments and the full six-app lock")
    if args.verify_store_catalog and not all(image_args):
        parser.error("Store catalog verification requires the product image")
    try:
        if args.repo_url is not None:
            with TemporaryDirectory(prefix=".awai-fdroid-https-") as temporary:
                repo = Path(temporary)
                receipt = readback_snapshot(args.repo_url, repo, args.lock, args.build_tools, args.fingerprint,
                                            allow_subset=args.allow_subset, verify_catalog=args.verify_store_catalog)
                if args.target_files:
                    receipt["image"] = verify_target_files(
                        args.target_files, args.target_files_sha256, args.installer_signer_sha256,
                        receipt, args.build_tools, catalog=repo / CATALOG_NAME if args.verify_store_catalog else None)
        else:
            receipt = verify_snapshot(args.repo, args.lock, args.build_tools,
                                      args.fingerprint, allow_subset=args.allow_subset)
            if args.target_files:
                receipt["image"] = verify_target_files(
                    args.target_files, args.target_files_sha256, args.installer_signer_sha256, receipt,
                    args.build_tools, catalog=repo_file(args.repo, CATALOG_NAME) if args.verify_store_catalog else None)
    except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile, FDroidException) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(receipt, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
