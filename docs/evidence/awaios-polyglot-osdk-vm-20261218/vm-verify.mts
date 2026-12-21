// Installs one Home/Yotei build on the AWAI-4413 Cuttlefish guest on gad, drives the AwaiHost bridge over WebView
// DevTools and records snapshot(), pcSetupSnapshot(), persistEvents read-backs, a Home screenshot and logcat.
// usage: node vm-verify.mts <variant> <home.apk> <yotei.apk>
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const [variant, homeApk, yoteiApk] = process.argv.slice(2);
const HERE = path.dirname(new URL(import.meta.url).pathname);
const OUT = path.join(HERE, variant);
mkdirSync(OUT, { recursive: true });
const REMOTE = "workspaces/claude/awaios-vm-verify";
const SERIAL = "127.0.0.1:6520";
const PORT = "19333"; // never 8788
const sh = (cmd: string, input?: string) => execFileSync("ssh", ["-o", "BatchMode=yes", "gad", cmd], { encoding: "utf8", input, maxBuffer: 64 << 20 });
const adb = (args: string) => sh(`adb -s ${SERIAL} ${args}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");
const record: Record<string, unknown> = { variant, at: new Date().toISOString(), homeApkSha256: sha(homeApk), yoteiApkSha256: sha(yoteiApk) };

execFileSync("scp", ["-q", homeApk, `gad:${REMOTE}/${variant}-home.apk`]);
execFileSync("scp", ["-q", yoteiApk, `gad:${REMOTE}/${variant}-yotei.apk`]);
record.installHome = adb(`install -r ~/${REMOTE}/${variant}-home.apk`).trim();
record.installYotei = adb(`install -r ~/${REMOTE}/${variant}-yotei.apk`).trim();
adb("shell \"am force-stop network.awai.home; am force-stop network.itonami.yotei\"");
adb("logcat -c");

const tunnel = spawn("ssh", ["-o", "BatchMode=yes", "-N", "-L", `${PORT}:127.0.0.1:${PORT}`, "gad"], { stdio: "ignore" });
async function attach(pkg: string, component: string): Promise<void> {
  adb(`shell am start -W -n ${component}`);
  await sleep(6000);
  const pid = adb(`shell pidof ${pkg}`).trim();
  sh(`adb -s ${SERIAL} forward --remove tcp:${PORT} 2>/dev/null; adb -s ${SERIAL} forward tcp:${PORT} localabstract:webview_devtools_remote_${pid}`);
  for (let i = 0; i < 20; i++) { try { if (evaluate("typeof AwaiHost") === "object") return; } catch {} await sleep(1000); }
  throw new Error(`no AwaiHost in ${pkg}`);
}
function evaluate(expression: string): string {
  return execFileSync("node", [path.join(HERE, "cdp-probe.mts"), PORT, expression], { encoding: "utf8" }).trim();
}
const readBack = () => adb("shell content query --uri content://network.itonami.yotei.agenda/events").trim().replace(/^Row: 0 events=/, "");

try {
  await sleep(1500);
  // persistEvents: accepted, empty-id, non-positive time, then the accepted set again.
  await attach("network.itonami.yotei", "network.itonami.yotei/.YoteiActivity");
  const t = 1797555600000; // 2026-12-18T00:20:00Z
  const valid = [{ id: "e1", title: "Standup", at: t }, { id: "e2", title: "会議", at: t + 3600000 }];
  const cases: Record<string, unknown[]> = {
    valid,
    emptyId: [{ id: "e3", title: "Kept?", at: t }, { id: "", title: "Empty id", at: t }],
    zeroTime: [{ id: "e4", title: "Zero", at: 0 }],
    restoreValid: valid,
  };
  const persist: Record<string, unknown> = {};
  for (const [name, events] of Object.entries(cases)) {
    evaluate(`AwaiHost.persistEvents(${JSON.stringify(JSON.stringify(events))}), "ok"`);
    await sleep(800);
    persist[name] = { sent: events, readBack: JSON.parse(readBack()) };
  }
  record.persistEvents = persist;

  // Agenda as Home reads it: the clean set persistEvents wrote, then raw entries persistEvents would not write
  // (written to Yotei's prefs directly).
  const prefs = "/data/data/network.itonami.yotei/shared_prefs/agenda.xml";
  const writeAgenda = (events: unknown[]) => {
    adb("shell am force-stop network.itonami.yotei");
    const esc = JSON.stringify(events).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    const xml = `<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n    <string name="events">${esc}</string>\n</map>\n`;
    sh(`adb -s ${SERIAL} shell 'cat > ${prefs}.new && O=$(stat -c %u:%g /data/data/network.itonami.yotei) && chown $O ${prefs}.new && chmod 660 ${prefs}.new && mv ${prefs}.new ${prefs} && restorecon ${prefs}'`, xml);
  };
  const raw = [{ id: "e1", title: "Standup", at: t }, { id: "", title: "Empty id", at: t }, { id: "bad", title: "Bad time", at: "not-a-time" },
    { title: "No id", at: t + 7200000 }, { id: 3, title: "Numeric id", at: "2026-12-17T00:00:00Z" }];
  const home: Record<string, unknown> = {};
  for (const [phase, events] of [["clean", valid], ["edge", raw]] as const) {
    writeAgenda(events as unknown[]);
    const provider = JSON.parse(readBack());
    adb("shell am force-stop network.awai.home");
    await attach("network.awai.home", "network.awai.home/.HomeActivity");
    await sleep(3000);
    home[phase] = {
      agendaProvider: provider,
      snapshot: JSON.parse(evaluate("AwaiHost.snapshot()")),
      pcSetupSnapshot: JSON.parse(evaluate("AwaiHost.pcSetupSnapshot()")),
      homeText: evaluate("document.body.innerText.slice(0, 1500)"),
      topActivity: adb("shell dumpsys activity activities").split("\n").find((l) => /ResumedActivity/.test(l))?.trim(),
    };
    // adb screencap is black under gfxstream; Cuttlefish's own display screenshot reads the composed frame.
    sh(`B=/dev/shm/awai4413; D=$B/run/awai-vm-os; mkdir -p /tmp/awaivv && chmod 777 /tmp/awaivv && rm -f /tmp/awaivv/s.png && timeout 20 setpriv --reuid=gad --regid=gad --groups=994,993,114,44 env -i PATH=/usr/bin:/bin HOME=$D CUTTLEFISH_CONFIG_FILE=$D/assembly/cuttlefish_config.json $B/host/bin/cvd_internal_display screenshot --screenshot_path=/tmp/awaivv/s.png >/dev/null 2>&1`);
    execFileSync("scp", ["-q", "gad:/tmp/awaivv/s.png", path.join(OUT, `display-${phase}.png`)]);
    (home[phase] as Record<string, unknown>).keyguard = adb("shell dumpsys trust").split("\n").find((l) => /deviceLocked=/.test(l))?.match(/deviceLocked=\d/)?.[0];
  }
  record.home = home;
  writeAgenda([]);

  const log = adb("logcat -d -v threadtime");
  writeFileSync(path.join(OUT, "logcat.txt"), log);
  const bad = log.split("\n").filter((l) => /FATAL EXCEPTION|ClassNotFoundException|NoClassDefFoundError|VerifyError|Rejecting re-init| E AndroidRuntime|java\.lang\.\w+Error|network\.awai\.osdk/.test(l));
  record.logcatProblemLines = bad;
  record.logcatLines = log.split("\n").length;
} finally {
  sh(`adb -s ${SERIAL} forward --remove tcp:${PORT} 2>/dev/null; true`);
  tunnel.kill();
}
writeFileSync(path.join(OUT, "record.json"), JSON.stringify(record, null, 2) + "\n");
console.log(JSON.stringify({ variant, out: OUT, problems: (record.logcatProblemLines as string[]).length }));
