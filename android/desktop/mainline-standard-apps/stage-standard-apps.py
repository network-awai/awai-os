#!/usr/bin/env python3
"""Stage verified APK bytes as non-privileged Mainline Generic product apps."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
import zipfile


SCHEMA = "awai.desktop.standard-apps.v1"
STAGE = Path("device/mainline/generic/awai-standard-apps")
HOME_ID = "home"
HOME_APP = ("network.awai.home", "AwaiHome")
APPS = {
    "itonami-store": ("network.awai.store", "AwaiStandardItonamiStore"),
    "itonami": ("network.itonami.app", "AwaiStandardItonami"),
    "murakumo": ("network.awai.murakumo", "AwaiStandardMurakumo"),
    "murakumo-net": ("network.awai.murakumo.net", "AwaiStandardMurakumoNet"),
    "gaka": ("network.awai.gaka", "AwaiStandardGaka"),
    "dougaka": ("network.itonami.dougaka", "AwaiStandardDougaka"),
    # codex:awai-app-android-pkg-wamei: Hozon ships as network.awai.hozon. "drive" stays only for the
    # final network.awai.drive handover build (app-hozon AWAI_PACKAGE_ROLE=legacy) while an updated
    # image still has data under the retired ID; drop it once no image ships network.awai.drive.
    "hozon": ("network.awai.hozon", "AwaiStandardHozon"),
    "drive": ("network.awai.drive", "AwaiStandardDrive"),
    # AWAI-4593 / AWAI-4683: Kagitaba CredentialProviderService + Burauza GMS-free WebAuthn browser.
    "kagitaba": ("network.awai.kagitaba", "AwaiStandardKagitaba"),
    "burauza": ("network.awai.burauza", "AwaiStandardBurauza"),
    # AWAI-168: the Japanese keyboard, from network-awai/app-nyuryoku. Android turns it on by itself only when it is
    # preinstalled and the system language is Japanese.
    "nyuryoku": ("network.awai.nyuryoku", "AwaiStandardNyuryoku"),
    # AWAI-168: the offline speech engine and the screen reader (TalkBack), from network-awai/app-yomiage. Two packages,
    # so that one can be replaced without the other. TalkBack finds the engine by itself.
    "yomiage": ("network.awai.yomiage", "AwaiStandardYomiage"),
    "talkback": ("com.android.talkback", "AwaiStandardTalkback"),
}
# Services without an icon. Each must declare the service it is there for instead of a launcher activity.
SERVICE_ONLY = {
    "network.awai.yomiage": "android.intent.action.TTS_SERVICE",
    "com.android.talkback": "android.accessibilityservice.AccessibilityService",
}
LAUNCHER3_MANIFESTS = (
    Path("packages/apps/Launcher3/AndroidManifest.xml"),
    Path("packages/apps/Launcher3/quickstep/AndroidManifest-launcher.xml"),
)
ANDROID_NS = "http://schemas.android.com/apk/res/android"
HEX256 = re.compile(r"[0-9a-f]{64}")
FIELDS = {"id", "package", "versionCode", "sha256", "signerSha256", "path"}
TOP_LEVEL_FIELDS = {"schema", "apps", "home"}
KNOWN_DEBUG_SIGNER = "2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29"
PRIORITY_ATTR = re.compile(
    r"^A:\s+(?:http://schemas\.android\.com/apk/res/android:|android:)priority(?:\([^)]*\))?=(.+)$"
)
NAME_ATTR = re.compile(
    r'^A:\s+(?:http://schemas\.android\.com/apk/res/android:|android:)name(?:\([^)]*\))?="([^"]+)"'
)


def checked_output(tool, *arguments):
    result = subprocess.run(
        [str(tool), *(str(arg) for arg in arguments)],
        capture_output=True,
        text=True,
    )
    if result.returncode:
        details = result.stderr.strip() or result.stdout.strip() or f"exit {result.returncode}"
        raise ValueError(f"{tool.name}: {details}")
    return result.stdout


def _read_lock_document(lock):
    data = json.loads(lock.read_text(encoding="utf-8"))
    if (
        not isinstance(data, dict)
        or not set(data.keys()).issubset(TOP_LEVEL_FIELDS)
        or data.get("schema") != SCHEMA
        or not isinstance(data.get("apps"), list)
        or not data["apps"]
    ):
        raise ValueError("lock requires the standard-app schema and at least one app")
    return data


def _validate_pin(pin, expected_id, expected_package):
    if not isinstance(pin, dict) or pin.keys() != FIELDS:
        raise ValueError(f"each app requires exactly {', '.join(sorted(FIELDS))}")
    app_id = pin["id"]
    if app_id != expected_id:
        raise ValueError(f"expected app id '{expected_id}', got '{app_id}'")
    if pin["package"] != expected_package:
        raise ValueError(f"{app_id}: unexpected package (expected {expected_package}, got {pin['package']})")
    if type(pin["versionCode"]) is not int or pin["versionCode"] < 1:
        raise ValueError(f"{app_id}: invalid versionCode")
    for key in ("sha256", "signerSha256"):
        if not isinstance(pin[key], str) or not HEX256.fullmatch(pin[key]):
            raise ValueError(f"{app_id}: invalid {key}")
    if not isinstance(pin["path"], str) or not pin["path"] or Path(pin["path"]).is_absolute():
        raise ValueError(f"{app_id}: APK path must be relative to the lock file")
    return pin


def load_lock(lock):
    data = _read_lock_document(lock)
    if "home" in data:
        _validate_pin(data["home"], HOME_ID, HOME_APP[0])
    ids = set()
    for pin in data["apps"]:
        if not isinstance(pin, dict) or pin.keys() != FIELDS:
            raise ValueError(f"each app requires exactly {', '.join(sorted(FIELDS))}")
        app_id = pin["id"]
        if not isinstance(app_id, str) or app_id not in APPS or app_id in ids:
            raise ValueError(f"unknown or duplicate app: {app_id}")
        _validate_pin(pin, app_id, APPS[app_id][0])
        ids.add(app_id)
    return data["apps"]


def load_home(lock):
    data = _read_lock_document(lock)
    if "home" not in data or data["home"] is None:
        raise ValueError("lock requires a 'home' entry for network.awai.home (AwaiHome)")
    return _validate_pin(data["home"], HOME_ID, HOME_APP[0])


def _parse_aapt2_int(raw_value):
    value = raw_value.strip()
    if value.startswith("(type "):
        _, _, value = value.partition(")")
        value = value.strip()
    value = value.split()[0]
    parsed = int(value, 0)
    if parsed >= 0x80000000:
        parsed -= 0x100000000
    return parsed


def verify_home_intent(apk, tools):
    xmltree = checked_output(tools / "aapt2", "dump", "xmltree", "--file", "AndroidManifest.xml", apk)
    stack = []
    current_filter = None
    home_filters = []

    def finish_filter():
        nonlocal current_filter
        if current_filter is not None:
            if (
                "android.intent.action.MAIN" in current_filter["actions"]
                and "android.intent.category.HOME" in current_filter["categories"]
                and "android.intent.category.DEFAULT" in current_filter["categories"]
            ):
                home_filters.append(current_filter)
            current_filter = None

    for raw_line in xmltree.splitlines():
        stripped = raw_line.lstrip(" ")
        if not stripped:
            continue
        indent = len(raw_line) - len(stripped)
        if stripped.startswith("E: "):
            while stack and stack[-1][0] >= indent:
                popped_indent, popped_tag = stack.pop()
                if current_filter is not None and popped_indent == current_filter["indent"]:
                    finish_filter()
            tag = stripped[3:].split(" ", 1)[0]
            stack.append((indent, tag))
            if tag == "intent-filter" and any(parent_tag == "activity" for _, parent_tag in stack[:-1]):
                current_filter = {"indent": indent, "priority": None, "actions": set(), "categories": set()}
        elif stripped.startswith("A: ") and current_filter is not None:
            while stack and stack[-1][0] >= indent:
                popped_indent, _ = stack.pop()
                if popped_indent == current_filter["indent"]:
                    finish_filter()
                    break
            if current_filter is None or not stack:
                continue
            parent_indent, parent_tag = stack[-1]
            if parent_tag == "intent-filter" and parent_indent == current_filter["indent"]:
                match = PRIORITY_ATTR.match(stripped)
                if match:
                    current_filter["priority"] = _parse_aapt2_int(match.group(1))
            elif parent_tag in ("action", "category"):
                match = NAME_ATTR.match(stripped)
                if match:
                    target = "actions" if parent_tag == "action" else "categories"
                    current_filter[target].add(match.group(1))
    finish_filter()

    if not home_filters:
        raise ValueError(f"{apk.name}: missing MAIN/HOME/DEFAULT intent filter")
    for entry in home_filters:
        if entry["priority"] not in (None, 0):
            raise ValueError(
                f"{apk.name}: HOME intent filter must not declare non-zero android:priority "
                f"(got {entry['priority']}; see AWAI-4094)"
            )


def verify_apk(apk, pin, tools):
    with apk.open("rb") as source:
        sha256 = hashlib.file_digest(source, "sha256").hexdigest()
    if sha256 != pin["sha256"]:
        raise ValueError(f"{apk.name}: SHA-256 differs from lock")

    badging = checked_output(tools / "aapt2", "dump", "badging", apk)
    package = re.search(r"^package: name='([^']+)' versionCode='([0-9]+)'", badging, re.M)
    if not package or package.groups() != (pin["package"], str(pin["versionCode"])):
        raise ValueError(f"{apk.name}: package or versionCode differs from lock")
    if re.search(r"^package: .*\bsplit='", badging, re.M):
        raise ValueError(f"{apk.name}: expected a standalone APK, got a split")
    service = SERVICE_ONLY.get(pin["package"])
    if service:
        manifest = checked_output(tools / "aapt2", "dump", "xmltree", "--file", "AndroidManifest.xml", apk)
        if f'="{service}"' not in manifest:
            raise ValueError(f"{apk.name}: does not declare {service}")
    elif not re.search(r"^launchable-activity:", badging, re.M):
        raise ValueError(f"{apk.name}: no MAIN/LAUNCHER activity")
    with zipfile.ZipFile(apk) as package_zip:
        native = [
            entry for entry in package_zip.infolist()
            if re.fullmatch(r"lib/[^/]+/[^/]+\.so", entry.filename)
        ]
    if native and not any(entry.filename.startswith("lib/x86_64/") for entry in native):
        raise ValueError(f"{apk.name}: native libraries do not support x86_64")
    if "application-debuggable" in badging or pin["signerSha256"] == KNOWN_DEBUG_SIGNER:
        raise ValueError(f"{apk.name}: debug build or known debug signer")
    if any(entry.compress_type != zipfile.ZIP_STORED for entry in native):
        raise ValueError(f"{apk.name}: compressed JNI must be rebuilt and signed for Soong")
    checked_output(tools / "zipalign", "-c", "-P", 16, 4, apk)
    certs = checked_output(tools / "apksigner", "verify", "--print-certs", apk)
    signers = re.findall(r"^Signer #\d+ certificate SHA-256 digest: ([0-9a-fA-F]+)$", certs, re.M)
    if signers != [pin["signerSha256"]]:
        raise ValueError(f"{apk.name}: expected exactly the pinned signing certificate")


def verify_home_apk(apk, pin, tools):
    verify_apk(apk, pin, tools)
    verify_home_intent(apk, tools)


def verify_launcher3_manifest(manifest_path):
    if not manifest_path.is_file():
        raise ValueError(
            f"missing Launcher3 manifest: {manifest_path}; "
            "apply android/desktop/pc-ab-device/patches/launcher3-home-priority-fallback.patch"
        )
    try:
        root = ET.parse(manifest_path).getroot()
    except ET.ParseError as error:
        raise ValueError(f"{manifest_path}: invalid XML: {error}") from error
    name_key = f"{{{ANDROID_NS}}}name"
    priority_key = f"{{{ANDROID_NS}}}priority"
    home_filters = [
        flt
        for flt in root.iter("intent-filter")
        if any(cat.get(name_key) == "android.intent.category.HOME" for cat in flt.findall("category"))
    ]
    if not home_filters:
        raise ValueError(f"{manifest_path}: no HOME intent-filter found")
    for flt in home_filters:
        if flt.get(priority_key) != "-1":
            raise ValueError(
                f'{manifest_path}: Launcher3 HOME intent-filter must declare android:priority="-1" '
                "(apply android/desktop/pc-ab-device/patches/launcher3-home-priority-fallback.patch per AWAI-4094)"
            )


def verify_launcher3_fallback(source_root):
    for rel in LAUNCHER3_MANIFESTS:
        verify_launcher3_manifest(source_root / rel)


def _check_home_fallback_source():
    return "\n".join([
        "#!/usr/bin/env python3",
        '"""AWAI-4357 / AWAI-4094: fail-closed check that Launcher3 keeps android:priority="-1" on HOME."""',
        "",
        "from pathlib import Path",
        "import sys",
        "import xml.etree.ElementTree as ET",
        "",
        'ANDROID_NS = "http://schemas.android.com/apk/res/android"',
        "MANIFESTS = (",
        '    Path("packages/apps/Launcher3/AndroidManifest.xml"),',
        '    Path("packages/apps/Launcher3/quickstep/AndroidManifest-launcher.xml"),',
        ")",
        "",
        "",
        "def fail(message):",
        '    print(f"AWAI_HOME_FALLBACK_FAIL: {message}")',
        "    sys.exit(1)",
        "",
        "",
        "def main():",
        '    root_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(".")',
        '    name_key = f"{{{ANDROID_NS}}}name"',
        '    priority_key = f"{{{ANDROID_NS}}}priority"',
        "    for rel in MANIFESTS:",
        "        path = root_dir / rel",
        "        if not path.is_file():",
        '            fail(f"missing {rel}; apply launcher3-home-priority-fallback.patch")',
        "        try:",
        "            tree = ET.parse(path).getroot()",
        "        except ET.ParseError as error:",
        '            fail(f"{rel}: invalid XML: {error}")',
        "        home_filters = [",
        '            flt for flt in tree.iter("intent-filter")',
        '            if any(cat.get(name_key) == "android.intent.category.HOME" for cat in flt.findall("category"))',
        "        ]",
        "        if not home_filters:",
        '            fail(f"{rel}: no HOME intent-filter found")',
        "        for flt in home_filters:",
        '            if flt.get(priority_key) != "-1":',
        '                fail(f\'{rel}: HOME intent-filter must set android:priority="-1" (apply launcher3-home-priority-fallback.patch)\')',
        '    print("AWAI_HOME_FALLBACK_OK: Launcher3 HOME priority is -1 in both manifests")',
        "",
        "",
        'if __name__ == "__main__":',
        "    main()",
        "",
    ])


def _copy_locked_apk(lock, pin, staged, module):
    source_apk = lock.parent / pin["path"]
    if not source_apk.is_file():
        raise ValueError(f"{pin['id']}: missing APK file: {source_apk}")
    apk = staged / f"{module}.apk"
    shutil.copyfile(source_apk, apk)
    return apk


def stage_apps(source_root, tools, lock):
    home_pin = load_home(lock)
    pins = load_lock(lock)
    destination = source_root / STAGE
    if not (destination.parent / "Generic_x86_64/lineage_Generic_x86_64.mk").is_file():
        raise ValueError("source root does not contain the Mainline Generic x86_64 product")
    if destination.exists():
        raise ValueError(f"stage already exists: {destination}; use a fresh source worktree")
    verify_launcher3_fallback(source_root)

    modules = []
    checksums = []
    receipt = []
    with tempfile.TemporaryDirectory(prefix=".awai-standard-apps-", dir=destination.parent) as temporary:
        staged = Path(temporary) / "stage"
        staged.mkdir()

        home_module = HOME_APP[1]
        home_apk = _copy_locked_apk(lock, home_pin, staged, home_module)
        verify_home_apk(home_apk, home_pin, tools)
        modules.append(home_module)
        checksums.append(f"{home_pin['sha256']}  {home_apk.name}\n")
        home_receipt = dict(home_pin, path=str(STAGE / home_apk.name))

        for pin in pins:
            _, module = APPS[pin["id"]]
            apk = _copy_locked_apk(lock, pin, staged, module)
            verify_apk(apk, pin, tools)
            modules.append(module)
            checksums.append(f"{pin['sha256']}  {apk.name}\n")
            receipt.append(dict(pin, path=str(STAGE / apk.name)))

        (staged / "Android.bp").write_text(
            "".join(
                f'android_app_import {{\n    name: "{module}",\n'
                f'    apk: "{module}.apk",\n'
                '    preprocessed: true,\n    product_specific: true,\n'
                '    dex_preopt: { enabled: false },\n}\n\n'
                for module in modules
            ),
            encoding="utf-8",
        )
        (staged / "SHA256SUMS").write_text("".join(checksums), encoding="utf-8")
        checker = staged / "check-home-fallback.py"
        checker.write_text(_check_home_fallback_source(), encoding="utf-8")
        checker.chmod(0o755)
        (staged / "product.mk").write_text(
            f"awai_standard_apps_verified := $(shell cd {STAGE} "
            "&& sha256sum -c --status SHA256SUMS && echo verified)\n"
            "ifneq ($(awai_standard_apps_verified),verified)\n"
            "  $(error AWAI-4094: staged standard apps failed the APK digest check)\n"
            "endif\n"
            "# AWAI-4357 / AWAI-4094: AwaiHome is a non-privileged product app (priority 0);\n"
            "# Launcher3 stays installed as fallback with android:priority=\"-1\" in both manifests.\n"
            f"awai_home_fallback_verified := $(shell python3 {STAGE}/check-home-fallback.py 2>&1)\n"
            "ifeq ($(filter AWAI_HOME_FALLBACK_OK:%,$(awai_home_fallback_verified)),)\n"
            "  $(error AWAI-4357: default-home fallback check failed: $(awai_home_fallback_verified))\n"
            "endif\n"
            f"PRODUCT_PACKAGES += {' '.join(modules)}\n",
            encoding="utf-8",
        )
        (staged / "receipt.json").write_text(
            json.dumps({"schema": SCHEMA, "home": home_receipt, "apps": receipt}, indent=2) + "\n",
            encoding="utf-8",
        )
        staged.rename(destination)
    return destination / "receipt.json"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-root", type=Path, required=True)
    parser.add_argument("--build-tools", type=Path, required=True)
    parser.add_argument("--lock", type=Path, required=True)
    args = parser.parse_args()
    try:
        print(stage_apps(args.source_root.resolve(), args.build_tools.resolve(), args.lock.resolve()))
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        parser.exit(1, f"{error}\n")


def run_guard():
    """Run only inside the build-ops stage-standard-apps Action (item 1336): run-guard.mts checks the executing run's
    receipt, this file's SHA-256 and these arguments, and the program exits 64 otherwise."""
    import os
    import sys
    guard = Path(__file__).resolve().parents[3] / "android/desktop/pc-ab-device/osdk/run-guard.mts"
    try:
        code = subprocess.run([os.environ.get("AWAI_OSDK_NODE", "node"), str(guard), "check", "--program", "android/desktop/mainline-standard-apps/stage-standard-apps.py", "--file", __file__, "--", *sys.argv[1:]]).returncode
    except OSError:
        code = 64
    if code != 0:
        sys.exit(64)


if __name__ == "__main__":
    run_guard()
    main()
