// Store re-key check on an Awai OS (Android 17) VM (codex:awai-pkg-wamei, key list sequence 3).
//
// Runs next to adb on the VM host (gad Cuttlefish). It creates a throwaway Android user and installs a
// freshly built Store there. Then, in the Store itself, it checks four things:
// - the trusted list is sequence 3 under root 90e7742d…;
// - "Check online catalog" fetches the published r115 catalog over the network and admits it;
// - the native catalog check refuses the r114 catalog (signed by the sequence-2 catalog key) and a tampered r115;
// - the Store's pointer keys accept pointer sequence 6 and refuse sequence 5 (signed by the sequence-2 pointer key).
// The throwaway user is removed at the end, and nothing runs on user 0. No account, key or personal data is used.
//
//   node store-rekey-vm.e2e.mts <case.json>
//
// case.json: { "serial", "storeApk", "r115": "<catalog-envelope.json>", "r114": "<catalog-envelope.json>",
//              "pointer": "<seq 6 pointer-envelope.json>", "oldPointer": "<seq 5 pointer-envelope.json>", "out" }
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

type Case = { serial: string; storeApk: string; r115: string; r114: string; pointer: string; oldPointer: string; out: string };
const spec = JSON.parse(readFileSync(process.argv[2], "utf8")) as Case;
const STORE = "network.awai.store";
const NEW_ROOT = "90e7742dee3d656ce4dbbd479089d5e2332c08894c65c8707e586dcf03803e29";
const steps: { step: string; ok: boolean; detail?: unknown }[] = [];
const adb = (...args: string[]) => execFileSync("adb", ["-s", spec.serial, ...args], { encoding: "utf8", timeout: 180_000 }).trim();
const sh = (cmd: string) => adb("shell", cmd);
const record = (step: string, ok: boolean, detail?: unknown) => {
  steps.push({ step, ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${step}${detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (!ok) throw new Error(step);
};
let user = -1;
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

function pidOf(pkg: string): string {
  const rows = sh(`ps -A -o USER,PID,NAME`).split("\n").filter((r) => r.trim().endsWith(" " + pkg));
  return (rows.find((r) => r.startsWith(`u${user}_`)) ?? "").trim().split(/\s+/)[1] ?? "";
}
async function launch(pkg: string) {
  let component = "";
  for (let i = 0; i < 20 && !component.includes("/"); i++) {
    component = sh(`cmd package resolve-activity --user ${user} --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER ${pkg} | tail -1`);
    if (!component.includes("/")) await sleep(1500);
  }
  sh(`am start --user ${user} -n ${component}`);
  await sleep(8000);
}
/** Sends DevTools calls to the app's page in order and returns their results. */
async function cdp(pkg: string, calls: { method: string; params: object }[]): Promise<any[]> {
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
    const out: any[] = [];
    for (const [n, call] of calls.entries()) {
      out.push(await new Promise<any>((ok) => {
        ws.onmessage = (m) => { const v = JSON.parse(String(m.data)); if (v.id === n + 1) ok(v.result); };
        ws.send(JSON.stringify({ id: n + 1, ...call }));
      }));
    }
    ws.close();
    return out;
  } finally {
    adb("forward", "--remove", `tcp:${port}`);
  }
}
async function evaluate(pkg: string, expression: string): Promise<unknown> {
  const [r] = await cdp(pkg, [{ method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }]);
  if (r?.exceptionDetails) throw new Error("page: " + JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
  return r?.result?.value;
}
/** A trusted press (pointer events from DevTools input, as from a finger) on the centre of a page rectangle. */
async function press(pkg: string, rect: { x: number; y: number }) {
  const at = { x: rect.x, y: rect.y, button: "left", clickCount: 1 };
  await cdp(pkg, [
    { method: "Input.dispatchMouseEvent", params: { type: "mouseMoved", x: at.x, y: at.y } },
    { method: "Input.dispatchMouseEvent", params: { type: "mousePressed", ...at } },
    { method: "Input.dispatchMouseEvent", params: { type: "mouseReleased", ...at } },
  ]);
}
const runAs = (cmd: string) => sh(`run-as ${STORE} --user ${user} sh -c '${cmd.replace(/'/g, "'\\''")}' 2>&1`);

// Verifies pointer envelopes against the pointer keys of the list the Store itself trusts (AwaiHost.keyList()).
const POINTER_CHECK = `async (envelopes) => {
  const list = JSON.parse(AwaiHost.keyList());
  const bin = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const lines = new TextDecoder().decode(bin(list.raw)).trimEnd().split("\\n");
  const keys = [];
  for (const l of lines.filter((x) => x.startsWith("key pointer ")))
    keys.push(await crypto.subtle.importKey("spki", bin(l.split(" ")[2]), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
  const out = [];
  for (const e of envelopes) {
    let ok = false;
    for (const k of keys) ok = ok || await crypto.subtle.verify("RSASSA-PKCS1-v1_5", k, bin(e.signature), new TextEncoder().encode(e.raw));
    out.push(ok);
  }
  return JSON.stringify(out);
}`;

async function main() {
  record("vm", sh("getprop ro.build.version.release") === "17", { sdk: sh("getprop ro.build.version.sdk"), product: sh("getprop ro.product.name") });
  record("Store not installed for user 0 (nothing to restore)", !sh("pm list packages --user 0 " + STORE).includes(STORE));
  const created = sh(`pm create-user store-rekey-${Date.now() % 100000}`);
  user = Number(/created user id (\d+)/.exec(created)?.[1] ?? -1);
  record("throwaway user", user > 0, { user });
  sh(`am start-user -w ${user}`);
  sh(`am switch-user ${user}`);
  for (let i = 0; i < 30 && sh("am get-current-user") !== String(user); i++) await sleep(1000);
  await sleep(8000);
  record("throwaway user in foreground", sh("am get-current-user") === String(user));
  try {
    adb("install", "--user", String(user), spec.storeApk);
    record("fresh Store installed", sh(`pm list packages --user ${user} ${STORE}`).includes(STORE), { apkSha256: sha(readFileSync(spec.storeApk)).slice(0, 16) });
    sh("logcat -c");
    await launch(STORE);

    const trust = JSON.parse(await evaluate(STORE, `(async () => {
      const k = JSON.parse(AwaiHost.keyList());
      const bin = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const hex = async (b) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b))).map((x) => x.toString(16).padStart(2, "0")).join("");
      const raw = new TextDecoder().decode(bin(k.raw)).split("\\n");
      return JSON.stringify({ root: await hex(bin(k.root)), sequence: raw[1] });
    })()`) as string);
    record("Store trusts key list sequence 3 under the keychain root", trust.root === NEW_ROOT && trust.sequence === "sequence 3", trust);

    // The person's action: "Check online catalog", then Allow in the Store's consent dialog (each download asks).
    // The page then fetches the pinned r115 envelope over HTTPS, verifies it with the Store's key list, and the host
    // admits it natively (HostActivity.admitOnlineCatalog).
    const button = JSON.parse(await evaluate(STORE, `(() => {
      const labels = ["オンラインカタログを確認", "Check online catalog"];
      const b = [...document.querySelectorAll("button")].find((x) => labels.includes(x.textContent.trim()));
      if (!b) return "null";
      b.scrollIntoView({ block: "center" });
      const r = b.getBoundingClientRect();
      return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
    })()`) as string);
    if (button) await press(STORE, button);
    const clicked = !!button;
    record("online check requested", clicked === true);
    // The Store's consent dialog (kotoba-client-consent): Allow counts only a trusted press after it is armed.
    let allowed = false;
    for (let i = 0; i < 20 && !allowed; i++) {
      await sleep(1500);
      const at = JSON.parse(await evaluate(STORE, `(() => {
        const d = document.querySelector("dialog.kotoba-client-consent[open]");
        const allow = d && [...d.querySelectorAll(".kotoba-client-consent-actions button")].pop();
        if (!allow || allow.disabled) return "null";
        const r = allow.getBoundingClientRect();
        return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2, label: allow.textContent });
      })()`) as string);
      if (at) { await press(STORE, at); allowed = true; }
    }
    const dialogState = allowed ? undefined : await evaluate(STORE, `JSON.stringify({ dialogs: [...document.querySelectorAll("dialog")].map((d) => ({ cls: d.className, open: d.open, buttons: [...d.querySelectorAll("button")].map((b) => b.textContent + (b.disabled ? "(disabled)" : "")) })), tail: document.body.innerText.slice(-300) })`);
    record("Allow pressed in the Store's consent dialog", allowed, dialogState);
    const online = JSON.parse(await evaluate(STORE, `(async () => {
      for (let i = 0; i < 90 && localStorage.getItem("itonami.catalog.highest.v1") !== "115"; i++) await new Promise((r) => setTimeout(r, 1000));
      const body = document.body.innerText;
      return JSON.stringify({ highest: localStorage.getItem("itonami.catalog.highest.v1"), verifiedNotice: body.includes("署名済みオンラインカタログを確認しました") || body.includes("Verified the signed online catalog") });
    })()`) as string);
    if (online.highest !== "115") online.log = sh("logcat -d -s AwaiStore | tail -20");
    record("fresh Store accepts the published r115 catalog (online check)", online.highest === "115", online);
    const saved = runAs("cat shared_prefs/online.xml");
    record("host saved r115 as the highest online revision", /name="highest" value="115"/.test(saved));
    const ids = JSON.parse(await evaluate(STORE, `JSON.stringify(JSON.parse(AwaiHost.catalog()).apps.map((a) => a.id))`) as string) as string[];
    record("trusted catalog lists the new IDs", ["network.awai.yotei", "network.awai.hozon", "network.itonami.yotei", "network.awai.drive"].every((i) => ids.includes(i)), { apps: ids.length });

    const r114 = JSON.parse(readFileSync(spec.r114, "utf8"));
    const r115 = JSON.parse(readFileSync(spec.r115, "utf8"));
    const tampered = r115.raw.replace('"revision":115', '"revision":116');
    const refusals = JSON.parse(await evaluate(STORE, `JSON.stringify([
      AwaiHost.admitOnlineCatalog(${JSON.stringify(r114.raw)}, ${JSON.stringify(r114.signature)}),
      AwaiHost.admitOnlineCatalog(${JSON.stringify(tampered)}, ${JSON.stringify(r115.signature)})])`) as string);
    record("catalog signed with the old (sequence-2) key is refused", refusals[0] === "refused:catalog-signature", { r114: refusals[0] });
    record("tampered r115 is refused", refusals[1] === "refused:catalog-signature", { tampered: refusals[1] });

    const pointers = [JSON.parse(readFileSync(spec.pointer, "utf8")), JSON.parse(readFileSync(spec.oldPointer, "utf8"))];
    const pv = JSON.parse(await evaluate(STORE, `(${POINTER_CHECK})(${JSON.stringify(pointers)})`) as string);
    record("Store's pointer key accepts pointer sequence 6", pv[0] === true);
    record("pointer sequence 5 (old pointer key) is refused", pv[1] === false);

    const log = sh("logcat -d -s AwaiStore").split("\n").filter((l) => /refused|rejected/.test(l)).map((l) => l.replace(/^.*AwaiStore\s*:\s*/, ""));
    record("host logged exactly the two deliberate refusals", log.length === 2 && log.every((l) => l === "online catalog refused: catalog-signature"), { log });
  } finally {
    sh("am switch-user 0");
    for (let i = 0; i < 30 && sh("am get-current-user") !== "0"; i++) await sleep(1000);
    for (let i = 0; i < 20; i++) {
      try { sh(`pm remove-user ${user}`); } catch { /* the user may still be stopping */ }
      if (!sh("pm list users").includes(`UserInfo{${user}:`)) break;
      await sleep(5000);
    }
    const left = sh("pm list users");
    steps.push({ step: "throwaway user removed", ok: !left.includes(`UserInfo{${user}:`) });
    writeFileSync(spec.out, JSON.stringify({ schema: "awai.store-rekey-vm.v1", observedAt: new Date().toISOString(), steps }, null, 2) + "\n");
  }
}

main().catch((e) => { console.error("store re-key check failed:", e.message); process.exitCode = 1; });
