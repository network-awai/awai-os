"""One unattended OTA cycle on a lab device over wireless adb.

  python3 ota_cycle.py --zip SIGNED_OTA.zip --expect-build 1796450121 [--serial HOST:PORT] [--log DIR]

Steps: find the device (adb mdns), push the ZIP to /sdcard/Download, drive the LineageOS Updater
("Install local update") with uiautomator + input tap, wait for "pending reboot", reboot, reconnect
on the new port, check build / slot / verified boot / boot-success mark, delete the pushed ZIP.

It makes no signature and reads no key. The ZIP must already be signed. It does not unlock a
credential lock screen and does not press consent or permission dialogs other than the Updater's own
Install confirmation. Exit code 0 only when every check passed; each step is written to cycle.jsonl.
"""
import argparse
import hashlib
import json
import re
import subprocess
import sys
import time
from pathlib import Path

ADB = "/opt/homebrew/bin/adb"
UPDATER = "org.lineageos.updater/.UpdatesActivity"
REMOTE_DIR = "/sdcard/Download"


class Cycle:
    def __init__(self, args):
        self.args = args
        self.serial = args.serial
        self.log_dir = Path(args.log)
        self.log_dir.mkdir(parents=True, exist_ok=True)
        self.log_file = (self.log_dir / "cycle.jsonl").open("a")

    def note(self, step, **data):
        line = {"t": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "step": step, **data}
        self.log_file.write(json.dumps(line, ensure_ascii=False) + "\n")
        self.log_file.flush()
        print(line["t"], step, json.dumps(data, ensure_ascii=False))

    def adb(self, *cmd, timeout=60, check=True):
        full = [ADB] + (["-s", self.serial] if self.serial else []) + list(cmd)
        out = subprocess.run(full, capture_output=True, text=True, timeout=timeout)
        if check and out.returncode != 0:
            raise RuntimeError(f"adb {' '.join(cmd)}: {out.stderr.strip() or out.stdout.strip()}")
        return out.stdout

    def shell(self, command, timeout=60, check=True):
        return self.adb("shell", command, timeout=timeout, check=check)

    # --- connection -------------------------------------------------------------------------
    def find_device(self, wait=300):
        deadline = time.time() + wait
        while time.time() < deadline:
            listing = subprocess.run([ADB, "mdns", "services"], capture_output=True, text=True, timeout=30).stdout
            for line in listing.splitlines():
                match = re.search(r"_adb-tls-connect\._tcp\S*\s+(\d+\.\d+\.\d+\.\d+:\d+)", line)
                if not match:
                    continue
                endpoint = match.group(1)
                subprocess.run([ADB, "connect", endpoint], capture_output=True, text=True, timeout=30)
                state = subprocess.run([ADB, "-s", endpoint, "get-state"], capture_output=True, text=True, timeout=30)
                if state.stdout.strip() == "device":
                    self.serial = endpoint
                    return endpoint
            time.sleep(5)
        raise RuntimeError("No wireless adb device answered. After a /data wipe the device needs pairing again.")

    def props(self):
        names = ["ro.build.date.utc", "ro.boot.slot_suffix", "ro.boot.verifiedbootstate", "sys.boot_completed"]
        return {name: self.shell(f"getprop {name}").strip() for name in names}

    # --- screen -----------------------------------------------------------------------------
    def nodes(self):
        self.shell("uiautomator dump /data/local/tmp/ota-cycle-ui.xml >/dev/null 2>&1", check=False)
        xml = self.shell("cat /data/local/tmp/ota-cycle-ui.xml", check=False)
        found = []
        for tag in re.findall(r"<node [^>]*>", xml):
            attr = dict(re.findall(r'([\w-]+)="([^"]*)"', tag))
            box = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", attr.get("bounds", ""))
            if not box:
                continue
            x1, y1, x2, y2 = map(int, box.groups())
            found.append({"text": attr.get("text", ""), "desc": attr.get("content-desc", ""),
                          "id": attr.get("resource-id", "").split("/")[-1], "x": (x1 + x2) // 2, "y": (y1 + y2) // 2})
        return found

    @staticmethod
    def pick(found, pattern, field="text"):
        for node in found:
            if re.fullmatch(pattern, node[field]):
                return node
        return None

    def tap(self, node, why):
        self.note("tap", target=node["text"] or node["desc"], why=why)
        self.shell(f"input tap {node['x']} {node['y']}")
        time.sleep(2)

    def wake(self):
        self.shell("input keyevent KEYCODE_WAKEUP; input keyevent 82", check=False)
        locked = "isKeyguardShowing=true" in self.shell("dumpsys window | grep isKeyguardShowing", check=False)
        if locked:
            self.shell("input swipe 960 900 960 300 200", check=False)
            time.sleep(2)
            if "isKeyguardShowing=true" in self.shell("dumpsys window | grep isKeyguardShowing", check=False):
                raise RuntimeError("The lock screen needs a credential. This script does not enter one.")

    # --- the cycle --------------------------------------------------------------------------
    def push(self):
        source = Path(self.args.zip)
        digest = hashlib.sha256()
        with source.open("rb") as f:
            for block in iter(lambda: f.read(1 << 20), b""):
                digest.update(block)
        local = digest.hexdigest()
        remote = f"{REMOTE_DIR}/{source.name}"
        started = time.time()
        present = self.shell(f"sha256sum {remote} 2>/dev/null", timeout=300, check=False).split()
        if not present or present[0] != local:
            self.adb("push", str(source), remote, timeout=1800)
        device = self.shell(f"sha256sum {remote}", timeout=300).split()[0]
        self.note("push", file=source.name, sha256=local, device_match=(device == local), seconds=round(time.time() - started))
        if device != local:
            raise RuntimeError("The pushed file does not match.")
        return source.name, remote

    def install(self, name):
        self.wake()
        self.shell(f"am start -S -n {UPDATER} >/dev/null")
        time.sleep(4)
        phase, deadline = "open-picker", time.time() + 1800
        last, changed = "", time.time()
        while time.time() < deadline:
            found = self.nodes()
            texts = [node["text"] for node in found if node["text"]]
            reboot = self.pick(found, r"(?i)reboot")
            if reboot and phase in ("installing", "confirm", "press-install"):
                self.note("installed", screen=[t for t in texts if "reboot" in t.lower() or "pending" in t.lower()])
                return
            if phase == "open-picker":
                target = self.pick(found, r"Install local update")
                if target:
                    self.tap(target, "open the file picker")
                    phase = "pick-file"
                    continue
            elif phase == "pick-file":
                target = self.pick(found, re.escape(name))
                if target:
                    self.tap(target, "choose the pushed package")
                    phase = "press-install"
                    time.sleep(3)
                    continue
                downloads = self.pick(found, r"Downloads?")
                if downloads:
                    self.tap(downloads, "go to Downloads")
                    continue
                roots = self.pick(found, r"Show roots", "desc")
                if roots:
                    self.tap(roots, "open the picker's side list")
                    continue
            elif phase == "press-install":
                target = self.pick(found, r"(?i)install")
                if target:
                    self.tap(target, "start the install")
                    phase = "confirm"
                    continue
                notice = self.pick(found, r"(?i)ok")
                if notice:
                    self.tap(notice, "close the 'Update imported' notice")
                    continue
                entry = self.pick(found, r".*Local update.*")
                if entry:
                    self.tap(entry, "open the imported update's actions")
                    continue
            elif phase == "confirm":
                target = self.pick(found, r"(?i)ok|install")
                if target:
                    self.tap(target, "confirm the Updater's install dialog")
                    phase = "installing"
                    continue
            status = " | ".join(t for t in texts if re.search(r"(?i)import|install|verif|final|%|pending", t))
            if status != last:
                self.note("screen", phase=phase, status=status)
                last = status
                changed = time.time()
            if phase != "installing" and time.time() - changed > 180:
                raise RuntimeError(f"The Updater screen did not change for 3 minutes (phase {phase}): {status}")
            time.sleep(10 if phase == "installing" else 3)
        raise RuntimeError(f"The Updater did not reach 'pending reboot' (phase {phase}).")

    def reboot_and_check(self, before):
        self.adb("reboot", check=False)
        self.note("reboot")
        time.sleep(25)
        endpoint = self.find_device(wait=600)
        deadline = time.time() + 300
        while time.time() < deadline and self.shell("getprop sys.boot_completed", check=False).strip() != "1":
            time.sleep(5)
        after = self.props()
        mark = ""
        for _ in range(24):
            mark = self.shell("logcat -d | grep -m1 'Marked slot as booted successfully'", check=False).strip()
            if mark:
                break
            time.sleep(5)
        checks = {
            "build": after["ro.build.date.utc"] == self.args.expect_build,
            "slot_changed": after["ro.boot.slot_suffix"] != before["ro.boot.slot_suffix"],
            "verified_boot_green": after["ro.boot.verifiedbootstate"] == "green",
            "boot_success_mark": bool(mark),
        }
        self.note("after-reboot", endpoint=endpoint, props=after, checks=checks)
        return checks

    def run(self):
        if not self.serial:
            self.find_device()
        before = self.props()
        self.note("start", endpoint=self.serial, props=before, zip=Path(self.args.zip).name)
        name, remote = self.push()
        self.install(name)
        checks = self.reboot_and_check(before)
        self.shell(f"rm -f {remote}", check=False)
        ok = all(checks.values())
        self.note("result", ok=ok)
        return 0 if ok else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--zip", required=True)
    parser.add_argument("--expect-build", required=True)
    parser.add_argument("--serial", default="")
    parser.add_argument("--log", default="run")
    try:
        sys.exit(Cycle(parser.parse_args()).run())
    except (RuntimeError, subprocess.TimeoutExpired) as error:
        print("FAILED:", error)
        sys.exit(2)
