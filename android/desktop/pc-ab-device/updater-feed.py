#!/usr/bin/env python3
"""Set the Awai feed in a release source checkout and verify it in the built Updater APK."""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import ssl
import shutil
import struct
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit
from xml.sax.saxutils import escape, unescape
from zipfile import BadZipFile, ZIP_STORED, ZipFile


STRINGS = Path("app/src/main/res/values/strings.xml")
RESOURCE = re.compile(r'(<string name="updater_server_url" translatable="false">)([^<]*)(</string>)')
APK_DEFAULT = re.compile(r'^\s*resource [^\s]+ string/updater_server_url\n\s*\(\) "([^"]+)"', re.MULTILINE)
PLACEHOLDER = re.compile(r"\{(?:device|type|incr)\}")


def feed_url(value):
    try:
        url = urlsplit(value)
        url.port  # Validate the port when one is present.
    except ValueError as error:
        raise argparse.ArgumentTypeError("invalid HTTPS feed URL") from error
    remainder = PLACEHOLDER.sub("", url.path + url.query)
    host = (url.hostname or "").rstrip(".").lower()
    if (
        url.scheme != "https" or not host or not url.path or url.username is not None
        or url.password is not None or "#" in value or any(not 33 <= ord(char) <= 126 for char in value)
        or any(char in "{}\\<>\"" for char in remainder)
        or any(char in "{}\\<>\"" for char in url.netloc)
        or host == "lineageos.org" or host.endswith(".lineageos.org")
    ):
        raise argparse.ArgumentTypeError("specify an explicit HTTPS release feed outside lineageos.org")
    return value


def configure(checkout, url):
    path = checkout / STRINGS
    content = path.read_text(encoding="utf-8")
    matches = list(RESOURCE.finditer(content))
    if len(matches) != 1:
        raise ValueError(f"{path}: expected exactly one static updater_server_url resource")
    match = matches[0]
    replacement = escape(url)
    if match[2] != replacement:
        path.write_text(content[:match.start(2)] + replacement + content[match.end(2):], encoding="utf-8")


UPDATER_REVISION = "1445c6104ffb33123d4e449a60e3c054ed5a9ee0"
# Every Updater patch a release carries, in the order configure_release applies them on a pristine checkout.
RELEASE_PATCHES = (
    "updater-empty-feed-withdrawal.patch",
    "updater-serialize-ab-preparation.patch",
    "updater-pc-maintenance.patch",
    "updater-generic-auto-maintenance.patch",
    "updater-pc-default-on.patch",
    "updater-current-local-build.patch",
    "updater-ab-auto-resume.patch",
    "updater-signed-release-manifest.patch",
    "updater-restart-deadline.patch",
    "updater-unattended.patch",
    "updater-boot-report.patch",
    "updater-policy-minimum-build.patch",
    "updater-direct-boot-storage.patch",
)
# A configured checkout passes the reverse check of these. The two 144 patches edit lines that
# boot-report, unattended, restart-deadline, default-on, ab-auto-resume and signed-release-manifest
# add, so RELEASE_MARKERS below verifies every patch in RELEASE_PATCHES alongside RELEASE_PROOF.
RELEASE_PROOF = (
    "updater-generic-auto-maintenance.patch",
    "updater-current-local-build.patch",
    "updater-policy-minimum-build.patch",
    "updater-direct-boot-storage.patch",
)


# Content markers checked alongside RELEASE_PROOF so non-leaf patches (empty-feed withdrawal,
# serialized preparation, signed release manifest verification, restart deadline resources,
# unattended sysconfig/privapp allowlist, and DE-only boot report) cannot be silently skipped
# when the stage-build-candidate check runs with --ota-layout (AWAI-4297).
RELEASE_MARKERS = (
    ("updater-empty-feed-withdrawal.patch", "app/src/main/java/org/lineageos/updater/data/UpdatesRepository.kt", ("localDataSource.removeUpdate(it.downloadId)",)),
    ("updater-serialize-ab-preparation.patch", "app/src/main/java/org/lineageos/updater/controller/ABUpdateInstaller.java", ("reservePreparation(String downloadId)",)),
    ("updater-pc-maintenance.patch", "app/src/main/java/org/lineageos/updater/controller/PcMaintenance.kt", ("object PcMaintenance",)),
    ("updater-pc-maintenance.patch", "app/src/main/java/org/lineageos/updater/controller/PcPackagePolicy.java", ("class PcPackagePolicy",)),
    ("updater-pc-default-on.patch", "app/src/main/java/org/lineageos/updater/data/UpdatesRepository.kt", ("localUpdates.isNotEmpty() || PcMaintenance.isSupported",)),
    ("updater-ab-auto-resume.patch", "app/src/main/java/org/lineageos/updater/controller/AbResumePolicy.java", ("class AbResumePolicy",)),
    ("updater-signed-release-manifest.patch", "app/src/main/java/org/lineageos/updater/data/UpdatesRepository.kt", ("filter { it.isSignedRelease() }",)),
    ("updater-signed-release-manifest.patch", "app/src/main/java/org/lineageos/updater/data/source/network/NetworkUpdate.kt", ('@SerialName("awai_manifest")', '@SerialName("awai_manifest_signature")')),
    ("updater-signed-release-manifest.patch", "app/src/main/java/org/lineageos/updater/misc/ReleaseManifestVerifier.java", ('"release-2026-12"', '"release-2026-11"')),
    ("updater-restart-deadline.patch", "app/src/main/java/org/lineageos/updater/misc/ReleaseManifestVerifier.java", ('"deferHours"', "deadlineMillis()")),
    ("updater-restart-deadline.patch", "app/src/main/java/org/lineageos/updater/data/source/network/NetworkUpdate.kt", ("releasePolicy = releasePolicy()",)),
    ("updater-restart-deadline.patch", "app/src/main/java/org/lineageos/updater/controller/RebootSchedule.java", ("class RebootSchedule",)),
    ("updater-restart-deadline.patch", "app/src/main/res/values/awai_restart.xml", ("awai_restart_defer_hours_normal", "awai_restart_defer_hours_important")),
    ("updater-restart-deadline.patch", "app/src/main/res/values-ja/awai_restart.xml", ("awai_restart_ready_title",)),
    ("updater-unattended.patch", "app/sysconfig_awai_updater.xml", ('package="org.lineageos.updater"',)),
    ("updater-unattended.patch", "app/org.lineageos.updater.xml", ("android.permission.SCHEDULE_EXACT_ALARM",)),
    ("updater-boot-report.patch", "app/org.lineageos.updater.xml", ("android.permission.READ_PRIVILEGED_PHONE_STATE",)),
    ("updater-boot-report.patch", "app/src/main/java/org/lineageos/updater/bootreport/BootReport.java", ("createDeviceProtectedStorageContext()",)),
    ("updater-policy-minimum-build.patch", "app/src/main/java/org/lineageos/updater/misc/ReleaseManifestVerifier.java", ("requiresUpdateFor(String installedBuild)", "isRequiredFor(String installedBuild)")),
    ("updater-policy-minimum-build.patch", "app/src/main/java/org/lineageos/updater/controller/PcMaintenance.kt", ("isRequiredFor(DeviceInfoUtils.buildVersionIncremental)", "!(offer.isMandatory || prefs.canRunAutomaticPcMaintenance())")),
    ("updater-direct-boot-storage.patch", "app/src/main/java/org/lineageos/updater/UpdaterApplication.kt", ("Configuration.Provider", "workManagerConfiguration")),
    ("updater-direct-boot-storage.patch", "app/src/main/java/org/lineageos/updater/misc/DirectBootPolicy.java", ("class DirectBootPolicy", "canInitializeWorkManager(")),
    ("updater-direct-boot-storage.patch", "app/src/main/java/org/lineageos/updater/misc/DirectBootStorage.java", ("shouldHandleUnlockedBoot(", "createDeviceProtectedStorageContext()")),
)


def release_missing(checkout):
    """Return what a release Updater checkout still lacks; empty when configure_release has run on it.

    Checks both the reverse-apply proof patches (RELEASE_PROOF) and per-patch content markers
    (RELEASE_MARKERS) covering every patch in RELEASE_PATCHES.
    """
    git = ["git", "-C", str(checkout)]
    head = subprocess.run([*git, "rev-parse", "HEAD"], capture_output=True, text=True)
    if head.returncode != 0 or head.stdout.strip() != UPDATER_REVISION:
        return ["Updater source revision"]
    patch_dir = Path(__file__).resolve().parent / "patches"
    missing = [name for name in RELEASE_PROOF
               if subprocess.run([*git, "apply", "--unidiff-zero", "--reverse", "--check", str(patch_dir / name)],
                                 capture_output=True).returncode != 0]
    for patch_name, rel_path, markers in RELEASE_MARKERS:
        if patch_name in missing:
            continue
        target = checkout / rel_path
        try:
            text = target.read_text(encoding="utf-8")
        except OSError:
            missing.append(patch_name)
            continue
        if any(marker not in text for marker in markers):
            missing.append(patch_name)
    try:
        matches = RESOURCE.findall((checkout / STRINGS).read_text(encoding="utf-8"))
        if len(matches) != 1:
            raise ValueError
        feed_url(unescape(matches[0][1]))
    except (OSError, ValueError, argparse.ArgumentTypeError):
        missing.append("release feed URL")
    return missing



def configure_release_chain(apply, patch_dir, restart_deadline, unattended):
    """The patches a checkout without the restart deadline still needs, in order."""
    generic = str(patch_dir / "updater-generic-auto-maintenance.patch")
    maintenance = str(patch_dir / "updater-pc-maintenance.patch")
    # Applied after the maintenance patch: it edits lines that patch adds, so once it is in,
    # the reverse checks of the earlier patches no longer pass.
    default_on = str(patch_dir / "updater-pc-default-on.patch")
    current_build = str(patch_dir / "updater-current-local-build.patch")
    # AWAI-4295: resume an A/B apply cut off by a reboot.
    auto_resume = str(patch_dir / "updater-ab-auto-resume.patch")
    # AWAI-4294: use only offers whose signed release manifest pins the offered ZIP.
    signed_manifest = str(patch_dir / "updater-signed-release-manifest.patch")
    has_default_on = subprocess.run([*apply, "--reverse", "--check", default_on],
                                    capture_output=True).returncode == 0
    has_current_build = subprocess.run([*apply, "--reverse", "--check", current_build],
                                       capture_output=True).returncode == 0
    has_auto_resume = subprocess.run([*apply, "--reverse", "--check", auto_resume],
                                     capture_output=True).returncode == 0
    has_signed_manifest = subprocess.run([*apply, "--reverse", "--check", signed_manifest],
                                         capture_output=True).returncode == 0
    pending = []
    if not has_default_on:
        pending = [default_on]
        if subprocess.run([*apply, "--reverse", "--check", generic],
                          capture_output=True).returncode != 0:
            pending = [generic, default_on]
            if subprocess.run([*apply, "--reverse", "--check", maintenance],
                              capture_output=True).returncode != 0:
                pending = [
                    str(patch_dir / "updater-empty-feed-withdrawal.patch"),
                    str(patch_dir / "updater-serialize-ab-preparation.patch"),
                    maintenance,
                    generic,
                    default_on,
                ]
    if not has_current_build:
        pending.append(current_build)
    if not has_auto_resume:
        pending.append(auto_resume)
    if not has_signed_manifest:
        pending.append(signed_manifest)
    pending.append(restart_deadline)
    pending.append(unattended)
    return pending


def configure_release(checkout, url):
    revision = UPDATER_REVISION
    git = ["git", "-C", str(checkout)]
    actual = subprocess.check_output([*git, "rev-parse", "HEAD"], text=True).strip()
    if actual != revision:
        raise ValueError("unexpected Updater source revision")
    patch_dir = Path(__file__).resolve().parent / "patches"
    apply = [*git, "apply", "--unidiff-zero"]
    # AWAI-4295: restart notice, defer and deadline; applied after the signed manifest check.
    restart_deadline = str(patch_dir / "updater-restart-deadline.patch")
    # AWAI-4296: unattended updates (power-save allowlist, expedited resume, exact restart timer,
    # no failure notice for an interrupted apply); applied after the restart deadline.
    unattended = str(patch_dir / "updater-unattended.patch")
    # AWAI-4332: one boot report per boot, sent before the first unlock.
    boot_report = str(patch_dir / "updater-boot-report.patch")
    # AWAI-4294/4295: enforce minimumBuild and mandatory resumeInterrupted bypass.
    policy_min_build = str(patch_dir / "updater-policy-minimum-build.patch")
    # AWAI-4296: Direct Boot DE storage for WorkManager/Room/DataStore/prefs; applied last.
    direct_boot = str(patch_dir / "updater-direct-boot-storage.patch")
    if subprocess.run([*apply, "--reverse", "--check", direct_boot],
                      capture_output=True).returncode == 0:
        configure(checkout, url)
        return
    if subprocess.run([*apply, "--reverse", "--check", policy_min_build],
                      capture_output=True).returncode == 0:
        pending = [direct_boot]
    elif subprocess.run([*apply, "--reverse", "--check", boot_report],
                        capture_output=True).returncode == 0:
        pending = [policy_min_build, direct_boot]
    elif subprocess.run([*apply, "--reverse", "--check", unattended],
                        capture_output=True).returncode == 0:
        pending = [boot_report, policy_min_build, direct_boot]
    elif subprocess.run([*apply, "--reverse", "--check", restart_deadline],
                        capture_output=True).returncode == 0:
        pending = [unattended, boot_report, policy_min_build, direct_boot]
    else:
        pending = [*configure_release_chain(apply, patch_dir, restart_deadline, unattended),
                   boot_report, policy_min_build, direct_boot]

    applied = []
    try:
        for patch in pending:
            if subprocess.run([*apply, "--reverse", "--check", patch],
                              capture_output=True).returncode == 0:
                continue
            subprocess.run([*apply, patch], check=True)
            applied.append(patch)
        configure(checkout, url)
    except (subprocess.CalledProcessError, OSError, ValueError):
        for patch in reversed(applied):
            subprocess.run([*apply, "--reverse", patch], check=True)
        raise


def apk_resources(apk, aapt2):
    result = subprocess.run([aapt2, "dump", "resources", str(apk)], capture_output=True, text=True, check=True)
    return result.stdout


def verify_apk(apk, url, aapt2):
    if APK_DEFAULT.findall(apk_resources(apk, aapt2)) != [url]:
        raise ValueError("built Updater default feed does not match the configured release URL")


PRIVILEGED = 0x10
PERMISSION_NAME = re.compile(r':name\(0x01010003\)="([^"]+)"')
PROTECTION_LEVEL = re.compile(r':protectionLevel\(0x01010009\)=(?:\(type 0x[0-9a-f]+\))?0x([0-9a-f]+)')
# Only the platform package ("android", framework-res) has its privileged permissions enforced against the
# allowlist; permissions other packages define (lineageos.permission.*) are not checked by system_server.
FRAMEWORK_RES = re.compile(r"SYSTEM/framework/framework-res\.apk")
PRIV_APP = re.compile(r"(?:SYSTEM|SYSTEM_EXT|PRODUCT)/(?:[^/]+/)*priv-app/[^/]+/[^/]+\.apk")
PERMISSION_FILE = re.compile(r"(?:SYSTEM|SYSTEM_EXT|PRODUCT|VENDOR)/(?:[^/]+/)*etc/permissions/[^/]+\.xml")


def privileged_permissions(apk, aapt2):
    """Names of the permissions an APK defines with the privileged protection flag."""
    tree = subprocess.run([aapt2, "dump", "xmltree", "--file", "AndroidManifest.xml", str(apk)],
                          capture_output=True, text=True, check=True).stdout
    found = set()
    for element in re.split(r"\n\s*E: ", tree):
        if not element.startswith("permission ("):
            continue
        name, level = PERMISSION_NAME.search(element), PROTECTION_LEVEL.search(element)
        if name and level and int(level.group(1), 16) & PRIVILEGED:
            found.add(name.group(1))
    return found


def privapp_decisions(xml_files):
    """Per package, the permissions a privapp-permissions file grants or denies."""
    decided = {}
    for text in xml_files:
        for block in re.finditer(r'<privapp-permissions\s+package="([^"]+)"\s*>(.*?)</privapp-permissions>', text, re.S):
            names = re.findall(r'<(?:deny-)?permission\s+name="([^"]+)"', block.group(2))
            decided.setdefault(block.group(1), set()).update(names)
    return decided


def privapp_violations(names, read, stage, aapt2):
    """Privileged permissions a priv-app requests without an allowlist decision.

    With ro.control_privapp_permissions=enforce, system_server throws IllegalStateException at boot for
    each of these, zygote restarts it and the device never leaves the boot animation (AWAI-4332, build
    1796450140: the Updater requested SCHEDULE_EXACT_ALARM). Platform signing does not exempt the app.
    """
    def extract(name):
        path = Path(stage) / "privapp" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(read(name))
        return path

    framework = sorted(n for n in names if FRAMEWORK_RES.fullmatch(n))
    if not framework:
        raise ValueError("target-files have no SYSTEM/framework/framework-res.apk to read permission levels from")
    privileged = set()
    for name in framework:
        privileged |= privileged_permissions(extract(name), aapt2)
    decided = privapp_decisions(read(n).decode("utf-8") for n in sorted(names) if PERMISSION_FILE.fullmatch(n))
    violations = {}
    for name in sorted(n for n in names if PRIV_APP.fullmatch(n)):
        apk = extract(name)
        listing = subprocess.run([aapt2, "dump", "permissions", str(apk)], capture_output=True, text=True,
                                 check=True).stdout
        package = re.search(r"^package: (\S+)$", listing, re.M)
        if not package:
            raise ValueError(f"cannot read the package name of {name}")
        requested = set(re.findall(r"^uses-permission: name='([^']+)'", listing, re.M))
        missing = sorted((requested & privileged) - decided.get(package.group(1), set()))
        if missing:
            violations[package.group(1)] = missing
    return violations


def check_privapp(names, read, props, aapt2):
    """Raise unless every privileged permission of every priv-app is allowlisted (when enforced)."""
    if {p.get("ro.control_privapp_permissions") for p in props} - {None} != {"enforce"}:
        return False
    with tempfile.TemporaryDirectory() as stage:
        violations = privapp_violations(names, read, stage, aapt2)
    if violations:
        detail = "; ".join(f"{package}: {', '.join(missing)}" for package, missing in sorted(violations.items()))
        raise ValueError(f"privileged permissions not in the privapp allowlist (system_server fails at boot): {detail}")
    return True


def check_privapp_path(target_files, aapt2):
    """check-privapp: the same check on a target-files ZIP or an extracted target-files directory."""
    def run(names, read):
        props = [properties(read(n).decode("utf-8")) for n in names if n.endswith("/build.prop")]
        with tempfile.TemporaryDirectory() as stage:
            violations = privapp_violations(names, read, stage, aapt2)
        enforce = {p.get("ro.control_privapp_permissions") for p in props} - {None}
        return {"enforce": sorted(enforce), "violations": violations}
    if target_files.is_dir():
        names = [p.relative_to(target_files).as_posix() for p in target_files.rglob("*") if p.is_file()]
        return run(names, lambda name: (target_files / name).read_bytes())
    with ZipFile(target_files) as archive:
        return run(archive.namelist(), archive.read)


def verified_sha256(file, expected, label="ZIP"):
    digest = hashlib.sha256()
    for chunk in iter(lambda: file.read(1024 * 1024), b""):
        digest.update(chunk)
    if digest.hexdigest() != expected:
        raise ValueError(f"{label} digest differs from the signing record")


def properties(text):
    return dict(line.split("=", 1) for line in text.splitlines() if "=" in line)


def verify_standard_apks(archive, expected_apks):
    verified = {}
    apk_name = r"[A-Za-z0-9_][A-Za-z0-9_.+-]*"
    for entry, digest in expected_apks:
        if not re.fullmatch(rf"(?:SYSTEM|SYSTEM_EXT|PRODUCT)/(?:app|priv-app)/{apk_name}/{apk_name}\.apk", entry):
            raise ValueError(f"invalid preinstalled APK path: {entry}")
        if entry in verified or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError(f"invalid or duplicate preinstalled APK pin: {entry}")
        members = [member for member in archive.infolist() if member.filename == entry]
        if len(members) != 1:
            raise ValueError(f"expected one preinstalled APK at {entry}")
        with archive.open(members[0]) as content:
            verified_sha256(content, digest, entry)
        verified[entry] = digest
    return verified


# The PC product and the same product built for arm64 (AWAI-4098): one layout, one set of checks.
MAINLINE_GENERIC_DEVICES = ("Generic_x86_64", "Generic_arm64")
MAINLINE_GENERIC_LOGICAL = {"system", "vendor", "system_dlkm", "vendor_dlkm"}
MAINLINE_GENERIC_AVB = MAINLINE_GENERIC_LOGICAL | {"boot", "vendor_boot"}
MAINLINE_GENERIC_PROTECTED = {
    "efi", "bios", "esp", "awai_esp", "awai_generic", "misc", "persist",
    "metadata", "userdata", "awai_ab_metadata", "awai_ab_userdata", "awai_boot_state",
    "super", "firmware",
}


def mainline_generic_device(build):
    """The Mainline Generic device this build is for, or None for any other device."""
    named = {build.get(key) for key in ("ro.product.device", "ro.product.system.device", "ro.lineage.device")}
    devices = [device for device in MAINLINE_GENERIC_DEVICES if device in named]
    if len(devices) > 1:
        raise ValueError("build names more than one Mainline Generic device")
    return devices[0] if devices else None


def is_mainline_generic(build):
    return mainline_generic_device(build) is not None


def verify_mainline_generic_ab(archive, metadata):
    """Check the disk and boot inputs needed by the Mainline Generic migration layout."""
    if metadata.get("avb_enable") != "true":
        raise ValueError("Mainline Generic OTA requires AVB")
    partition_list = archive.read("META/ab_partitions.txt").decode("utf-8").split()
    partitions = set(partition_list)
    if len(partitions) != len(partition_list) or any(not re.fullmatch(r"[a-z][a-z0-9_]*", p) for p in partitions):
        raise ValueError("Mainline Generic OTA partition names must be valid and unique")
    if not (MAINLINE_GENERIC_AVB | {"vbmeta"}) <= partitions:
        raise ValueError("Mainline Generic OTA lacks boot, vendor_boot, vbmeta or a required logical partition")
    physical_names = {p[:-2] if p.endswith(("_a", "_b")) else p for p in partitions}
    if physical_names & MAINLINE_GENERIC_PROTECTED:
        raise ValueError("Mainline Generic OTA includes protected disk partitions")

    dynamic = properties(archive.read("META/dynamic_partitions_info.txt").decode("utf-8"))
    logical = set(dynamic.get("dynamic_partition_list", "").split())
    images = {"boot": b"ANDROID!", "vendor_boot": b"VNDRBOOT"}
    images.update({p: b"AVB0" for p in partitions if p == "vbmeta" or p.startswith("vbmeta_")})
    if (dynamic.get("use_dynamic_partitions") != "true"
        or dynamic.get("dynamic_partition_retrofit") == "true"
        or dynamic.get("super_metadata_device") != "super"
        or not MAINLINE_GENERIC_LOGICAL <= logical
        or not logical <= partitions
        or logical.intersection(images)):
        raise ValueError("Mainline Generic OTA lacks a compatible single-super partition layout")

    boot_hal = "VENDOR/apex/com.android.hardware.boot.grub"
    members = [entry for entry in archive.infolist()
               if entry.filename in {boot_hal + ".apex", boot_hal + ".capex"}]
    if len(members) != 1 or members[0].file_size == 0:
        raise ValueError("Mainline Generic OTA requires the GRUB BootControl APEX")

    for name in sorted(partitions):
        member = f"IMAGES/{name}.img"
        candidates = [entry for entry in archive.infolist() if entry.filename == member]
        if len(candidates) != 1 or candidates[0].file_size == 0:
            raise ValueError(f"Mainline Generic target-files requires one nonempty {member}")
        if name in images:
            header = images[name]
            with archive.open(candidates[0]) as image:
                if image.read(len(header)) != header:
                    raise ValueError(f"Mainline Generic target-files has an invalid {member} header")


def verify_mainline_generic_avb(archive, partitions, directory, public_key, avbtool):
    if public_key is None:
        raise ValueError("Mainline Generic release verification requires --avb-public-key")
    with public_key.open("rb") as pem:
        if pem.readline(128).strip() not in (b"-----BEGIN PUBLIC KEY-----", b"-----BEGIN RSA PUBLIC KEY-----"):
            raise ValueError("Mainline Generic release verification requires a public PEM key")

    for name in sorted(partitions):
        with archive.open(f"IMAGES/{name}.img") as source, (directory / f"{name}.img").open("wb") as target:
            shutil.copyfileobj(source, target)
    root = directory / "vbmeta.img"
    env = {key: value for key, value in os.environ.items()
           if key not in {"PYTHONOPTIMIZE", "ANDROID_SECURE_STORAGE_CMD"}}
    info = subprocess.check_output([avbtool, "info_image", "--image", str(root)], text=True, env=env)
    if not re.search(r"^Flags:[ \t]+0$", info, re.MULTILINE):
        raise ValueError("Mainline Generic root vbmeta must enable verification and hashtrees")
    if not re.search(r"^Algorithm:[ \t]+SHA256_RSA(?:2048|4096|8192)$", info, re.MULTILINE):
        raise ValueError("Mainline Generic root vbmeta requires a SHA256 RSA signature")

    subprocess.run([avbtool, "verify_image", "--image", str(root), "--key", str(public_key)],
                   text=True, stdout=subprocess.PIPE, env=env, check=True)
    digests = json.loads(subprocess.check_output(
        [avbtool, "print_partition_digests", "--image", str(root), "--json"], text=True, env=env,
    ))
    covered = {p["name"] for p in digests["partitions"] if p["digest"]}
    missing = MAINLINE_GENERIC_AVB - covered
    if missing:
        raise ValueError(f"Mainline Generic root vbmeta lacks digests for: {', '.join(sorted(missing))}")


def verify_target_files(package, expected_sha256, url, device, aapt2, expected_apks=(),
                        *, avb_public_key=None, avbtool="avbtool"):
    with package.open("rb") as file:
        verified_sha256(file, expected_sha256)
        with ZipFile(file) as archive, tempfile.TemporaryDirectory() as stage:
            def read_text(name):
                return archive.read(name).decode("utf-8")

            metadata = properties(read_text("META/misc_info.txt"))
            if metadata.get("ab_update") != "true" or "META/ab_partitions.txt" not in archive.namelist():
                raise ValueError("target-files are missing PC A/B metadata")
            partitions = set(read_text("META/ab_partitions.txt").split())
            if not {"boot", "vendor_boot"} <= partitions:
                raise ValueError("target-files lack the PC A/B partition set")
            if {"efi", "bios", "esp", "awai_esp"} & {name.lower() for name in partitions}:
                raise ValueError("target-files include a protected boot partition in A/B updates")

            props = [properties(read_text(name)) for name in archive.namelist()
                     if name.endswith("/build.prop") and name.split("/", 1)[0] in
                     {"SYSTEM", "SYSTEM_EXT", "PRODUCT", "VENDOR", "ODM", "SYSTEM_DLKM", "VENDOR_DLKM", "ODM_DLKM"}]
            def values(key):
                return {p[key] for p in props if p.get(key)}

            if values("ro.lineage.device") != {device} or values("ro.build.ab_update") != {"true"}:
                raise ValueError("built device or A/B identity does not match the release target")
            if values("ro.build.tags") != {"release-keys"}:
                raise ValueError("built properties do not identify release keys")
            if any(values(key) - {"false", "0"} for key in
                   ("ro.ota.allow_downgrade", "lineage.updater.allow_downgrading")):
                raise ValueError("built properties enable OTA downgrade")
            if values("lineage.updater.uri") - {url}:
                raise ValueError("built properties override the selected release feed")

            if device in MAINLINE_GENERIC_DEVICES:
                verify_mainline_generic_ab(archive, metadata)
                verify_mainline_generic_avb(archive, partitions, Path(stage), avb_public_key, avbtool)

            standard_apks = verify_standard_apks(archive, expected_apks)
            apk_paths = {}
            for name in ("Updater", "LineageSetupWizard"):
                members = [entry for entry in archive.infolist() if entry.filename.endswith(f"/{name}.apk")]
                if len(members) != 1:
                    raise ValueError(f"expected one built {name}.apk")
                destination = Path(stage) / f"{name}.apk"
                with archive.open(members[0]) as content, destination.open("wb") as output:
                    shutil.copyfileobj(content, output)
                apk_paths[name] = destination

            verify_apk(apk_paths["Updater"], url, aapt2)
            if not re.search(r"\bresource \S+ layout/awai_welcome_activity\b",
                             apk_resources(apk_paths["LineageSetupWizard"], aapt2)):
                raise ValueError("built SetupWizard does not include Awai Welcome")
            privapp = check_privapp(archive.namelist(), archive.read, props, aapt2)
    result = {"targetFilesSha256": expected_sha256, "device": device,
              "feed": url, "abPartitions": sorted(partitions), "welcome": True, "privappAllowlistChecked": privapp}
    if standard_apks:
        result["standardApkSha256"] = standard_apks
    if device in MAINLINE_GENERIC_DEVICES:
        result["mainlineGenericAbLayoutChecked"] = True
        result["mainlineGenericAvbVerified"] = True
    return result


def zip_data_range(file, entry):
    if entry.compress_type != ZIP_STORED:
        raise ValueError(f"{entry.filename}: streaming ZIP entry is compressed")
    file.seek(entry.header_offset)
    magic, name_length, extra_length = struct.unpack("<4s22xHH", file.read(30))
    if magic != b"PK\x03\x04":
        raise ValueError(f"{entry.filename}: invalid ZIP local header")
    return entry.header_offset + 30 + name_length + extra_length, entry.file_size


def validate_stream_ranges(file, ota, properties, package_size):
    ranges = {}
    for item in properties.split(","):
        match = re.fullmatch(r"([^:\s]+):([0-9]+):([0-9]+)", item.strip())
        if not match or match[1] in ranges:
            raise ValueError("invalid or duplicate OTA streaming range")
        offset, size = int(match[2]), int(match[3])
        if offset >= package_size or offset + size > package_size:
            raise ValueError(f"{match[1]}: streaming range exceeds the OTA ZIP")
        ranges[match[1]] = offset, size

    payload_offset, payload_size = zip_data_range(file, ota.getinfo("payload.bin"))
    properties_range = zip_data_range(file, ota.getinfo("payload_properties.txt"))
    file.seek(payload_offset)
    magic, _, manifest_size, signature_size = struct.unpack(">4sQQI", file.read(24))
    metadata_size = 24 + manifest_size + signature_size
    if magic != b"CrAU" or metadata_size > payload_size or not properties_range[1]:
        raise ValueError("invalid A/B payload metadata")
    expected = {
        "payload.bin": (payload_offset, payload_size),
        "payload_metadata.bin": (payload_offset, metadata_size),
        "payload_properties.txt": properties_range,
    }
    for name, location in expected.items():
        if ranges.get(name) != location:
            raise ValueError(f"{name}: streaming range differs from the OTA ZIP")
    return expected


def make_index(package, url, expected_sha256, device, release_type, version, source_build, *, require_streaming=False):
    if (urlsplit(url).path.rsplit("/", 1)[-1] != package.name
        or PLACEHOLDER.search(url) or package.suffix != ".zip"):
        raise ValueError("package URL must name the exact OTA ZIP and contain no placeholders")
    with package.open("rb") as file:
        verified_sha256(file, expected_sha256)
        file.seek(0, 2)
        size = file.tell()
        with ZipFile(file) as ota:
            metadata_file = ota.getinfo("META-INF/com/android/metadata")
            if metadata_file.file_size > 65536:
                raise ValueError("OTA metadata exceeds 64 KiB")
            raw = ota.read(metadata_file).decode("utf-8")
            ota.getinfo("payload.bin")
            ota.getinfo("payload_properties.txt")
            metadata = properties(raw)
            if require_streaming and not metadata.get("ota-property-files"):
                raise ValueError("missing OTA streaming ranges")
            if metadata.get("ota-property-files"):
                validate_stream_ranges(file, ota, metadata["ota-property-files"], size)
            if require_streaming and ota.getinfo("payload_properties.txt").file_size > 65_536:
                raise ValueError("OTA payload properties exceed the Updater limit")
    if metadata.get("ota-type") != "AB" or device not in metadata.get("pre-device", "").split("|"):
        raise ValueError("OTA is not an A/B payload for the selected device")
    if device in MAINLINE_GENERIC_DEVICES and metadata.get("pre-device") != device:
        raise ValueError(f"expected OTA device identity {device}")
    required_source = metadata.get("pre-build-incremental")
    if required_source != source_build or (source_build is None and metadata.get("pre-build")):
        raise ValueError("OTA source build does not match the selected feed")
    timestamp = int(metadata.get("post-timestamp", "0"))
    if timestamp <= 0:
        raise ValueError("OTA metadata has no valid target timestamp")
    artifact = {"filename": package.name, "sha256": expected_sha256, "size": size, "url": url}
    for metadata_key, key, convert in (
        ("post-security-patch-level", "os_patch_level", str),
        ("post-sdk-level", "os_sdk_level", int),
        ("ota-property-files", "ota_property_files", str),
    ):
        if metadata.get(metadata_key):
            artifact[key] = convert(metadata[metadata_key])
    return [{"datetime": timestamp, "files": [artifact], "type": release_type, "version": version}]


SYSTEM_OTA_CERTIFICATES = "SYSTEM/etc/security/otacerts.zip"
OTA_CERTIFICATE_ZIP_LIMIT = 64 * 1024


def verify_system_ota_certificate(target, expected):
    archives = [entry for entry in target.infolist() if entry.filename == SYSTEM_OTA_CERTIFICATES]
    if len(archives) != 1 or not 0 < archives[0].file_size <= OTA_CERTIFICATE_ZIP_LIMIT:
        raise ValueError("expected one bounded system OTA certificate archive")
    with ZipFile(io.BytesIO(target.read(archives[0]))) as certificates:
        members = [entry for entry in certificates.infolist() if not entry.is_dir()]
        if not members or sum(entry.file_size for entry in members) > OTA_CERTIFICATE_ZIP_LIMIT:
            raise ValueError("invalid size of system OTA certificates")
        pinned = any(
            hashlib.sha256(ssl.PEM_cert_to_DER_cert(certificates.read(entry).decode("ascii"))).hexdigest()
            == expected
            for entry in members
        )
    if not pinned:
        raise ValueError("system OTA certificate archive does not contain the pinned signing certificate")


def read_root_rollback_index(archive):
    with archive.open("IMAGES/vbmeta.img") as image:
        header = image.read(256)
    if len(header) != 256 or header[:4] != b"AVB0":
        raise ValueError("Mainline Generic requires a complete root vbmeta header")
    index, _, location = struct.unpack_from(">QII", header, 112)
    if location != 0:
        raise ValueError("Mainline Generic requires root AVB rollback location 0")
    return index


def read_target_build(package, digest, *, ota_certificate_sha256=None, read_rollback=False):
    with package.open("rb") as file:
        verified_sha256(file, digest)
        with ZipFile(file) as target:
            build = properties(target.read("SYSTEM/build.prop").decode())
            metadata = properties(target.read("META/misc_info.txt").decode())
            if metadata.get("ab_update") != "true":
                raise ValueError("expected A/B target-files")
            if is_mainline_generic(build):
                verify_mainline_generic_ab(target, metadata)
                if ota_certificate_sha256 is not None:
                    verify_system_ota_certificate(target, ota_certificate_sha256)
            rollback = read_root_rollback_index(target) if read_rollback else None
            return build, rollback


def target_build(package, digest, *, ota_certificate_sha256=None):
    build, _ = read_target_build(package, digest, ota_certificate_sha256=ota_certificate_sha256)
    return build


def verify_certificate(cert, cert_digest):
    certificate = ssl.PEM_cert_to_DER_cert(cert.read_text())
    if hashlib.sha256(certificate).hexdigest() != cert_digest:
        raise ValueError("OTA certificate SHA-256 differs from the signing record")


def verify_ota(ota, cert, cert_digest, target, target_digest, source, source_digest, checker, *,
               require_streaming=False, require_mainline_generic=False, installed_build=None, full_ota=False):
    verify_certificate(cert, cert_digest)
    check_rollback = installed_build is not None
    if check_rollback and (source is None or source_digest is None):
        raise ValueError("installed target-files and their SHA-256 are required for publication")
    build, rollback = read_target_build(target, target_digest, ota_certificate_sha256=cert_digest,
                                        read_rollback=check_rollback)
    if require_mainline_generic and not is_mainline_generic(build):
        raise ValueError("expected Mainline Generic target-files")
    with ota.open("rb") as file:
        ota_digest = hashlib.file_digest(file, "sha256").hexdigest()
        with ZipFile(file) as package:
            if package.getinfo("META-INF/com/android/metadata").file_size > 65536:
                raise ValueError("OTA metadata exceeds 64 KiB")
            metadata = properties(package.read("META-INF/com/android/metadata").decode())
            if metadata.get("ota-type") != "AB" or "payload.bin" not in package.namelist():
                raise ValueError("expected an A/B OTA payload")
            device = mainline_generic_device(build)
            if device and metadata.get("pre-device") != device:
                raise ValueError(f"expected OTA device identity {device}")
            if require_streaming:
                stream_ranges = metadata.get("ota-property-files")
                if not stream_ranges:
                    raise ValueError("missing OTA streaming ranges")
                if package.getinfo("payload_properties.txt").file_size > 65_536:
                    raise ValueError("OTA payload properties exceed the Updater limit")
                validate_stream_ranges(file, package, stream_ranges, file.seek(0, 2))

    for field, prop in (
        ("post-build", "ro.build.fingerprint"),
        ("post-build-incremental", "ro.build.version.incremental"),
        ("post-timestamp", "ro.build.date.utc"),
    ):
        if metadata.get(field) != build[prop]:
            raise ValueError(f"{field} does not match the target build")

    if source is None and source_digest is not None:
        raise ValueError("expected a full OTA")
    if (source is None or full_ota) and {"pre-build", "pre-build-incremental"} & metadata.keys():
        raise ValueError("expected a full OTA")
    if source is not None:
        if source_digest is None:
            raise ValueError("source target-files SHA-256 is required for an incremental OTA")
        before, before_rollback = read_target_build(source, source_digest, ota_certificate_sha256=cert_digest,
                                                    read_rollback=check_rollback)
        if mainline_generic_device(before) != mainline_generic_device(build):
            raise ValueError("cannot incrementally update between Mainline Generic and another device")
        if not full_ota and (metadata.get("pre-build") != before["ro.build.fingerprint"] or
                             metadata.get("pre-build-incremental") != before["ro.build.version.incremental"]):
            raise ValueError("OTA does not match the source build")
        if int(build["ro.build.date.utc"]) <= int(before["ro.build.date.utc"]):
            raise ValueError("expected an OTA to a newer build")
        if check_rollback:
            if before["ro.build.version.incremental"] != installed_build:
                raise ValueError("installed target-files do not match the OTA feed build")
            if build["ro.build.version.incremental"] == installed_build:
                raise ValueError("OTA target must use a different build than the installed build")
            if rollback < before_rollback:
                raise ValueError(f"OTA root AVB rollback index {rollback} is below installed index {before_rollback}")

    result = subprocess.run(
        [checker, str(cert), str(ota)], capture_output=True, text=True, check=True,
        env={key: value for key, value in os.environ.items() if key != "PYTHONOPTIMIZE"},
    )
    if any(line not in result.stdout.splitlines() for line in (
        "Whole package signature VERIFIED", "Payload signatures VERIFIED",
    )):
        raise ValueError("AOSP checker did not verify both package and payload signatures")
    with ota.open("rb") as file:
        verified_sha256(file, ota_digest)
    receipt = {"otaSha256": ota_digest, "certificateSha256": cert_digest,
               "targetFilesSha256": target_digest, "sourceTargetFilesSha256": source_digest,
               "incremental": metadata["post-build-incremental"], "payloadVerified": True,
               "streamingVerified": require_streaming}
    if check_rollback:
        receipt.update(installedBuild=installed_build, installedRootAvbRollbackIndex=before_rollback,
                       targetRootAvbRollbackIndex=rollback)
    return receipt


def generate_ota(args):
    output = args.output.parent.resolve() / args.output.name
    if os.path.lexists(output):
        raise FileExistsError(f"output already exists: {output}")
    certificate = args.key.parent / (args.key.name + ".x509.pem")
    verify_certificate(certificate, args.certificate_sha256)
    target = target_build(args.target_files, args.target_sha256, ota_certificate_sha256=args.certificate_sha256)
    command = [args.generator, "-k", str(args.key)]
    if (args.source_target_files is None) != (args.source_sha256 is None):
        raise ValueError("an incremental OTA requires both source target-files and its digest")
    if args.source_target_files is not None:
        source = target_build(args.source_target_files, args.source_sha256,
                              ota_certificate_sha256=args.certificate_sha256)
        if mainline_generic_device(source) != mainline_generic_device(target):
            raise ValueError("cannot incrementally update between Mainline Generic and another device")
        if int(target["ro.build.date.utc"]) <= int(source["ro.build.date.utc"]):
            raise ValueError("the target must be newer than the source")
        command += ["-i", str(args.source_target_files)]

    with tempfile.TemporaryDirectory(prefix=".signed-ota-", dir=output.parent) as directory:
        candidate = Path(directory) / "ota.zip"
        subprocess.run([*command, str(args.target_files), str(candidate)], check=True,
                       stdin=subprocess.DEVNULL, stdout=sys.stderr)
        receipt = verify_ota(
            candidate, certificate, args.certificate_sha256, args.target_files, args.target_sha256,
            args.source_target_files, args.source_sha256, args.checker, require_streaming=True,
        )
        os.link(candidate, output)
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="command", required=True)
    source = subcommands.add_parser("configure")
    source.add_argument("checkout", type=Path)
    source.add_argument("feed", type=feed_url)
    release = subcommands.add_parser("configure-release")
    release.add_argument("checkout", type=Path)
    release.add_argument("feed", type=feed_url)
    apk = subcommands.add_parser("verify-apk")
    apk.add_argument("apk", type=Path)
    apk.add_argument("feed", type=feed_url)
    apk.add_argument("--aapt2", default="aapt2")
    target = subcommands.add_parser("verify-target-files")
    target.add_argument("target_files", type=Path)
    target.add_argument("feed", type=feed_url)
    target.add_argument("--sha256", required=True, help="SHA-256 from the trusted signing record")
    target.add_argument("--device", required=True)
    target.add_argument("--aapt2", default="aapt2")
    target.add_argument("--avb-public-key", type=Path, help="trusted Mainline Generic root AVB RSA public key (PEM)")
    target.add_argument("--avbtool", default="avbtool")
    target.add_argument("--expect-apk", action="append", nargs=2, default=[],
                        metavar=("ZIP_ENTRY", "SHA256"), help="verify one preinstalled APK in the signed target-files")
    ota = subcommands.add_parser("verify-ota")
    ota.add_argument("ota_zip", type=Path)
    ota.add_argument("certificate", type=Path)
    ota.add_argument("target_files", type=Path)
    ota.add_argument("--certificate-sha256", required=True)
    ota.add_argument("--target-sha256", required=True)
    ota.add_argument("--source-target-files", type=Path)
    ota.add_argument("--source-sha256")
    ota.add_argument("--checker", default="check_ota_package_signature")
    ota.add_argument("--require-streaming", action="store_true")
    generate = subcommands.add_parser("generate-ota")
    generate.add_argument("target_files", type=Path)
    generate.add_argument("output", type=Path)
    generate.add_argument("--key", required=True, type=Path,
                          help="signing key basename in the local signing environment")
    generate.add_argument("--certificate-sha256", required=True)
    generate.add_argument("--target-sha256", required=True)
    generate.add_argument("--source-target-files", type=Path)
    generate.add_argument("--source-sha256")
    generate.add_argument("--checker", default="check_ota_package_signature")
    generate.add_argument("--generator", default="ota_from_target_files")
    privapp = subcommands.add_parser("check-privapp", help="check the privapp allowlist of target-files (zip or extracted)")
    privapp.add_argument("target_files", type=Path)
    privapp.add_argument("--aapt2", default="aapt2")
    index = subcommands.add_parser("make-index")
    index.add_argument("ota_zip", type=Path)
    index.add_argument("artifact_url", type=feed_url)
    index.add_argument("--sha256", required=True, help="SHA-256 from the trusted signing record")
    index.add_argument("--device", required=True)
    index.add_argument("--release-type", required=True)
    index.add_argument("--version", required=True)
    index.add_argument("--require-streaming", action="store_true")
    index.add_argument("--source-build", help="OTA source incremental version, omitted for a full OTA")
    args = parser.parse_args()
    try:
        if args.command == "configure":
            configure(args.checkout, args.feed)
        elif args.command == "configure-release":
            configure_release(args.checkout, args.feed)
        elif args.command == "verify-apk":
            verify_apk(args.apk, args.feed, args.aapt2)
        elif args.command == "verify-target-files":
            print(json.dumps(verify_target_files(
                args.target_files, args.sha256, args.feed, args.device, args.aapt2, args.expect_apk,
                avb_public_key=args.avb_public_key, avbtool=args.avbtool,
            ), indent=2))
        elif args.command == "verify-ota":
            print(json.dumps(verify_ota(
                args.ota_zip, args.certificate, args.certificate_sha256,
                args.target_files, args.target_sha256, args.source_target_files,
                args.source_sha256, args.checker, require_streaming=args.require_streaming,
            ), indent=2))
        elif args.command == "check-privapp":
            print(json.dumps(check_privapp_path(args.target_files, args.aapt2), indent=2))
        elif args.command == "generate-ota":
            print(json.dumps(generate_ota(args), indent=2))
        else:
            print(json.dumps(make_index(
                args.ota_zip, args.artifact_url, args.sha256, args.device,
                args.release_type, args.version, args.source_build, require_streaming=args.require_streaming,
            ), indent=2))
    except (OSError, ValueError, KeyError, BadZipFile, struct.error, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
