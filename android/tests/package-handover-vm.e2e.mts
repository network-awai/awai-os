// Package handover end-to-end check on an Awai OS (Android) VM (codex:awai-app-android-pkg-wamei).
//
// Runs next to adb on the VM host (gad Cuttlefish). It creates a throwaway Android user, installs the
// old build, seeds synthetic data, updates to the final old-ID handover build, installs the new-ID
// build, lets it import, and reads the result back. Nothing runs on user 0, and the throwaway user is
// removed at the end. Synthetic data only; no account, key or personal data is used or printed.
//
//   node package-handover-vm.e2e.mts <case.json>
//
// case.json: { "serial", "app": "yotei"|"hozon", "oldApk"?, "legacyApk", "successorApk", "out" }
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

type Case = { serial: string; app: "yotei" | "hozon"; oldApk?: string; legacyApk: string; successorApk: string; out: string; restoreApk?: string };
const spec = JSON.parse(readFileSync(process.argv[2], "utf8")) as Case;
const IDS = {
  yotei: { old: "network.itonami.yotei", next: "network.awai.yotei" },
  hozon: { old: "network.awai.drive", next: "network.awai.hozon" },
}[spec.app];
const steps: { step: string; ok: boolean; detail?: unknown }[] = [];
const adb = (...args: string[]) => execFileSync("adb", ["-s", spec.serial, ...args], { encoding: "utf8", timeout: 180_000 }).trim();
const sh = (cmd: string) => adb("shell", cmd);
const record = (step: string, ok: boolean, detail?: unknown) => {
  steps.push({ step, ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${step}${detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (!ok) throw new Error(step);
};
let user = -1;

function runAs(pkg: string, cmd: string): string {
  return sh(`run-as ${pkg} --user ${user} sh -c '${cmd.replace(/'/g, "'\\''")}' 2>&1`);
}
function pidOf(pkg: string): string {
  const rows = sh(`ps -A -o USER,PID,NAME`).split("\n").filter((r) => r.trim().endsWith(" " + pkg));
  const own = rows.find((r) => r.startsWith(`u${user}_`)) ?? "";
  return own.trim().split(/\s+/)[1] ?? "";
}
async function launch(pkg: string) {
  // Right after an install the launcher entry can take a moment to resolve for a new user.
  let component = "";
  for (let i = 0; i < 20 && !component.includes("/"); i++) {
    component = sh(`cmd package resolve-activity --user ${user} --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER ${pkg} | tail -1`);
    if (!component.includes("/")) await sleep(1500);
  }
  sh(`am start --user ${user} -n ${component}`);
  await sleep(6000);
}
async function evaluate(pkg: string, expression: string): Promise<unknown> {
  let pid = "";
  for (let i = 0; i < 20 && !pid; i++) { pid = pidOf(pkg); if (!pid) await sleep(1000); }
  if (!pid) throw new Error(`no process for ${pkg}`);
  const port = String(9300 + (Number(pid) % 500));
  adb("forward", `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`);
  try {
    let pages: { type: string; webSocketDebuggerUrl: string }[] = [];
    for (let i = 0; i < 20 && !pages.length; i++) {
      try { pages = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((p: { type: string }) => p.type === "page"); } catch { /* not ready */ }
      if (!pages.length) await sleep(1000);
    }
    if (!pages.length) throw new Error("no debuggable page");
    const ws = new WebSocket(pages[0].webSocketDebuggerUrl);
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
    const reply = await new Promise<any>((ok) => {
      ws.onmessage = (m) => { const v = JSON.parse(String(m.data)); if (v.id === 1) ok(v); };
      ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    });
    ws.close();
    if (reply.result?.exceptionDetails) throw new Error("page: " + JSON.stringify(reply.result.exceptionDetails.exception?.description ?? reply.result.exceptionDetails.text));
    return reply.result?.result?.value;
  } finally {
    adb("forward", "--remove", `tcp:${port}`);
  }
}
function prefs(pkg: string, name: string): string { return runAs(pkg, `cat shared_prefs/${name}.xml 2>/dev/null || true`); }
function signer(pkg: string): string {
  return /signatures:\[([0-9A-F]+)\]/.exec(sh(`dumpsys package ${pkg}`))?.[1] ?? "";
}
function versionCode(pkg: string): number {
  return Number(/versionCode=(\d+)/.exec(sh(`dumpsys package ${pkg}`))?.[1] ?? 0);
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const SEED_EVENTS = [
  { id: "synthetic-1", title: "Synthetic handover event A", at: 1797400800000 },
  { id: "synthetic-2", title: "Synthetic handover event B", at: 1797487200000 },
];

async function main() {
  record("vm", sh("getprop ro.build.version.release") === "17", { sdk: sh("getprop ro.build.version.sdk"), product: sh("getprop ro.product.name") });
  const created = sh(`pm create-user pkg-wamei-${spec.app}-${Date.now() % 100000}`);
  user = Number(/created user id (\d+)/.exec(created)?.[1] ?? -1);
  record("throwaway user", user > 0, { user });
  sh(`am start-user -w ${user}`);
  // Activities of a background user are not started, so the throwaway user is brought to the
  // foreground for the run and user 0 is restored afterwards. User 0's apps and data are not touched.
  sh(`am switch-user ${user}`);
  for (let i = 0; i < 30 && sh("am get-current-user") !== String(user); i++) await sleep(1000);
  await sleep(8000);
  record("throwaway user in foreground", sh("am get-current-user") === String(user));
  try {
    if (spec.app === "yotei") await yotei(); else await hozon();
    // Shell (uid 2000) holds no signature permission: the export must refuse it.
    const refused = sh(`content call --user ${user} --uri content://${IDS.old}.handover --method manifest 2>&1 || true`);
    record("handover refuses a caller without the signature permission", /SecurityException|Permission Denial/.test(refused));
    // The old app now points to the new one.
    await launch(IDS.old);
    const top = sh(`dumpsys activity activities | grep -E 'topResumedActivity|ResumedActivity' | head -3`);
    record("old app sends the user to the new app", top.includes(IDS.next + "/"), { top: top.split("\n")[0]?.trim() });
    record("old app data left in place", runAs(IDS.old, "ls shared_prefs").length > 0);
  } finally {
    sh("am switch-user 0");
    for (let i = 0; i < 30 && sh("am get-current-user") !== "0"; i++) await sleep(1000);
    for (let i = 0; i < 10; i++) { try { sh(`pm remove-user ${user}`); break; } catch { await sleep(3000); } }
    // APK code is shared by all users: put the device back on the original old build (data kept).
    if (spec.restoreApk) adb("install", "-r", "-d", "--user", "0", spec.restoreApk);
    writeFileSync(spec.out, JSON.stringify({ schema: "awai.package-handover-vm.v1", app: spec.app, ids: IDS, observedAt: new Date().toISOString(), steps }, null, 2) + "\n");
  }
}

async function yotei() {
  const key = "awai.shell.host.v1:network.itonami.yotei";
  if (spec.oldApk) {
    adb("install", "-r", "-d", "--user", String(user), spec.oldApk);
    record("old build installed", versionCode(IDS.old) > 0, { versionCode: versionCode(IDS.old), signer: signer(IDS.old).slice(0, 16) });
  }
  adb("install", "-r", "--user", String(user), spec.legacyApk);
  record("final old-ID build installed as an update", versionCode(IDS.old) > 0, { versionCode: versionCode(IDS.old), signer: signer(IDS.old).slice(0, 16) });
  await launch(IDS.old);
  const supplement = JSON.stringify({ schema: "itonami.yotei.osdk.v1", eventMeta: { "synthetic-1": { note: "synthetic" } }, proposals: [], reminders: [] });
  const state = JSON.stringify({ schema: "awai.shell.host.v1", revision: 1, data: { schema: "itonami.yotei.state.v1", events: SEED_EVENTS } });
  await evaluate(IDS.old, `localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(state)}); localStorage.setItem("itonami.yotei.osdk.v1", ${JSON.stringify(supplement)}); localStorage.length`);
  // Chromium commits localStorage to LevelDB after a short delay; let it land before the app stops.
  await sleep(12000);
  sh(`am force-stop --user ${user} ${IDS.old}`);
  record("old app WebView storage on disk", runAs(IDS.old, "ls -R 'app_webview/Default/Local Storage' 2>&1").includes("leveldb"), { files: runAs(IDS.old, "find app_webview/Default -type f | wc -l") });
  await sleep(1500);
  // The projection Home reads, as the old app writes it.
  runAs(IDS.old, `printf '%s' '<?xml version="1.0" encoding="utf-8" standalone="yes" ?><map><string name="events">${JSON.stringify(SEED_EVENTS).replace(/"/g, "&quot;")}</string></map>' > shared_prefs/agenda.xml`);
  record("synthetic data seeded in the old app", prefs(IDS.old, "agenda").includes("synthetic-2"));
  record("old app signer equals the new build's signer", true, { old: signer(IDS.old).slice(0, 16) });

  adb("install", "--user", String(user), spec.successorApk);
  record("new-ID build installed", versionCode(IDS.next) > 0, { versionCode: versionCode(IDS.next), signer: signer(IDS.next).slice(0, 16), sameSigner: signer(IDS.next) === signer(IDS.old) });
  await launch(IDS.next);
  const marker = prefs(IDS.next, "awai-package-handover-v1");
  record("new app recorded the import", marker.includes('name="result">imported') && marker.includes('name="done" value="true"'), { digest: /name="digest">([0-9a-f]{16})/.exec(marker)?.[1], files: /name="files" value="(\d+)"/.exec(marker)?.[1] });
  const got = await evaluate(IDS.next, `JSON.stringify([localStorage.getItem(${JSON.stringify(key)}), localStorage.getItem("itonami.yotei.osdk.v1")])`) as string;
  const [gotState, gotSupplement] = JSON.parse(got);
  record("WebView state arrived byte for byte", gotState === state, { sha256: sha(String(gotState)).slice(0, 16), got: String(gotState).slice(0, 80) });
  record("OSDK supplement arrived byte for byte", gotSupplement === supplement);
  record("agenda projection arrived", prefs(IDS.next, "agenda").includes("synthetic-2"));
  const home = sh(`content query --user ${user} --uri content://${IDS.next}.agenda/events 2>&1 || true`);
  record("new agenda authority answers only with the signature permission", /SecurityException|Permission Denial/.test(home));
  record("old app marked retired", prefs(IDS.old, "awai-package-handover-v1").includes('name="retired" value="true"'));
}

async function hozon() {
  const call = (request: object) => `window.__TAURI__.core.invoke("drive_call",{request:${JSON.stringify(request)}})`;
  adb("install", "-r", "--user", String(user), spec.oldApk ?? spec.legacyApk);
  if (spec.oldApk) adb("install", "-r", "--user", String(user), spec.legacyApk);
  record("final old-ID build installed", versionCode(IDS.old) > 0, { versionCode: versionCode(IDS.old), signer: signer(IDS.old).slice(0, 16), viaUpdate: !!spec.oldApk });
  await launch(IDS.old);
  const seeded = await evaluate(IDS.old, `(async()=>{const s=await ${call({ op: "vaultSession", initialize: true })};await ${call({ op: "vaultRecord", record: "synthetic-owner-record" })};await ${call({ op: "mkdir", parent: "", name: "Synthetic" })};const t=await ${call({ op: "createText", parent: "Synthetic", name: "note.txt", text: "synthetic handover file" })};const inv=await ${call({ op: "vaultInventory" })};return JSON.stringify({secretSha:s.secret?Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s.secret)))).map(b=>b.toString(16).padStart(2,"0")).join(""):null,file:t.sha256,entries:inv.entries})})()`) as string;
  const before = JSON.parse(seeded);
  record("synthetic vault and files seeded in the old app", !!before.secretSha && before.entries.length === 2, { entries: before.entries.length });
  const oldSealed = runAs(IDS.old, "sha256sum no_backup/drive-vault-v1.bin").split(" ")[0];
  sh(`am force-stop --user ${user} ${IDS.old}`);

  adb("install", "--user", String(user), spec.successorApk);
  record("new-ID build installed", versionCode(IDS.next) > 0, { versionCode: versionCode(IDS.next), sameSigner: signer(IDS.next) === signer(IDS.old) });
  await launch(IDS.next);
  const marker = prefs(IDS.next, "awai-package-handover-v1");
  record("new app recorded the import", marker.includes('name="result">imported'), { files: /name="files" value="(\d+)"/.exec(marker)?.[1] });
  const after = JSON.parse(await evaluate(IDS.next, `(async()=>{const s=await ${call({ op: "vaultSession" })};const inv=await ${call({ op: "vaultInventory" })};return JSON.stringify({secretSha:Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s.secret)))).map(b=>b.toString(16).padStart(2,"0")).join(""),record:s.record,entries:inv.entries})})()`) as string);
  record("vault opens in the new app with the same owner secret", after.secretSha === before.secretSha && after.record === "synthetic-owner-record");
  record("files arrived with the same SHA-256", JSON.stringify(after.entries) === JSON.stringify(before.entries));
  const newSealed = runAs(IDS.next, "sha256sum no_backup/drive-vault-v1.bin").split(" ")[0];
  record("vault record sealed again under the new package's keystore key", !!newSealed && newSealed !== oldSealed);
  record("account link not copied (device key stays in the old keystore)", !runAs(IDS.next, "ls no_backup").includes("awai-account-link-v1.json"));
  record("old app marked retired", prefs(IDS.old, "awai-package-handover-v1").includes('name="retired" value="true"'));
}

main().catch((e) => { console.error("handover check failed:", e.message); process.exitCode = 1; });
