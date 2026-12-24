// The Store's update from the signed app repository, on a disposable virtual device with test keys (AWAI-4261).
//
// Takes the output of store-fdroid-fixture.mts. The device gets the Home and the Store of this checkout with test trust, a
// throwaway linked account, and version 1 of one app. The repository is
// served from this process (adb reverse); the test host name is added to a private copy of the device's hosts
// file. The Store is this checkout's Store; only its trust (root, catalog key, repository, HTTPS CA of the .test host) is the test's own. For each case the check presses what a person presses:
// the Store's own download confirmation, then Android's update confirmation. It passes only when a refusal names the
// expected reason and leaves the installed version alone, and when the good repository installs version 2.
// The device must be disposable (userdebug, adb root); nothing is published and no product key is used.
//
//   ADB_SERIAL=<serial> node store-fdroid-vm.e2e.mts <fixture directory>
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { join, normalize, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

type Case = { name: string; step: "catalog" | "install"; refused?: string; refusedBeforeDownload?: string; admitted?: true; updatesTo?: number; person?: string; app?: string; removeFirst?: true };
const dir = resolve(process.argv[2]);
const fixture = JSON.parse(readFileSync(join(dir, "fixture.json"), "utf8")) as { app: string; host: string; storeSha256: string; homeSha256: string; apk: Record<string, string>; cases: Case[] };
const serial = process.env.ADB_SERIAL ?? process.env.ANDROID_SERIAL;
if (!serial) throw new Error("ADB_SERIAL is not set");
const ADB = process.env.ADB ?? "adb";
const STORE = "network.awai.store", HOME = "network.awai.home";
const adb = (...args: string[]) => execFileSync(ADB, ["-s", serial, ...args], { encoding: "utf8", timeout: 120_000 }).trim();
const sh = (cmd: string) => adb("shell", cmd);
const version = () => Number(/versionCode=(\d+)/.exec(sh(`dumpsys package ${fixture.app}`))?.[1] ?? 0);

let served = "";
const requests: string[] = [];
const server = createServer({ key: readFileSync(join(dir, "keys/tls.key")), cert: readFileSync(join(dir, "keys/tls.pem")) }, (req, res) => {
  const file = join(dir, "cases", served, normalize(new URL(req.url!, "https://127.0.0.1").pathname));
  const found = served !== "" && file.startsWith(join(dir, "cases", served, "pc/repo/")) && existsSync(file);
  requests.push(`${found ? 200 : 404} ${req.url}`);
  if (!found) { res.writeHead(404).end(); return; }
  const body = readFileSync(file);
  res.writeHead(200, { "content-length": body.length }).end(body);
});

/** Presses a button of a native dialog; returns false when it does not appear. */
async function press(match: RegExp, seconds: number): Promise<boolean> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(400)) {
    let xml = "";
    try { sh("uiautomator dump /data/local/tmp/ui.xml"); xml = sh("cat /data/local/tmp/ui.xml"); } catch { continue; }
    const node = (xml.match(/<node [^>]*>/g) ?? []).find((n) => match.test(n));
    const at = node && /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node);
    if (!at) continue;
    sh(`input tap ${(Number(at[1]) + Number(at[3])) >> 1} ${(Number(at[2]) + Number(at[4])) >> 1}`);
    return true;
  }
  return false;
}
/** Runs one line in the Store's page: the call its own button makes. */
async function page(expression: string, of = STORE) {
  const pid = sh(`pidof ${of}`).split(" ")[0];
  const port = adb("forward", "tcp:0", `localabstract:webview_devtools_remote_${pid}`);
  try {
    let url = "";
    for (let i = 0; i < 30 && !url; i++) {
      try { url = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((p: { type: string }) => p.type === "page")?.webSocketDebuggerUrl ?? ""; } catch { /* starting */ }
      if (!url) await sleep(500);
    }
    if (!url) throw new Error(`the page of ${of} is not reachable`);
    const ws = new WebSocket(url);
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
    const answer = await new Promise<any>((ok) => { ws.onmessage = (m) => ok(JSON.parse(String(m.data))); ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } })); });
    ws.close();
    if (answer.result?.exceptionDetails) throw new Error(JSON.stringify(answer.result.exceptionDetails).slice(0, 400));
    return answer.result?.result?.value;
  } finally { adb("forward", "--remove", `tcp:${port}`); }
}
const DOWNLOAD = /resource-id="android:id\/button1"[^>]*package="network\.awai\.store"/;
const CONFIRM = /resource-id="android:id\/button1"[^>]*package="[a-z.]*packageinstaller"/;
const log = () => sh("logcat -d -v raw -s AwaiStore:W");
/** What the Store's page tells the person, by the name of its text. */
const TEXTS = ["android/shared/res/values/shared_strings.xml", "android/store/res/values/strings.xml"].flatMap((f) =>
  [...readFileSync(join(import.meta.dirname, "../..", f), "utf8").matchAll(/<string name="(store_[a-z_]+)">([^<%]{20,})<\/string>/g)].map((m) => [m[1], m[2].replaceAll("\\'", "'")]));
const message = async () => { const text = String(await page("document.body.innerText")); return TEXTS.filter(([, t]) => text.includes(t)).map(([name]) => name); };

let account = "", homeCheck = "";
/** Writes the age group a person would choose in Home for this account; the format is AccountProfile's. */
function person(age: string) {
  const at = "no_backup/account-preferences-v1", file = `${at}/${createHash("sha256").update(account).digest("hex")}`;
  const text = JSON.stringify({ schema: 1, ageScheme: "awai.self-declared-age.3.v1", age, country: "JP" });
  sh(`run-as ${HOME} sh -c 'mkdir -p ${at} && printf %s "$1" > ${file}' - '${text}'`);
}

const results: object[] = [];
async function check(c: Case) {
  served = c.name;
  requests.length = 0;
  if (c.person) person(c.person);
  if (c.removeFirst) adb("uninstall", fixture.app);
  const from = version();
  sh("logcat -c");
  const before = await message();
  await page(c.step === "catalog" ? "AwaiHost.refreshProductCatalog()" : `AwaiHost.prepareInstall(${JSON.stringify(c.app ?? fixture.app)})`);
  // This refusal is a short message on the page, so it is read before the slower look for a dialog.
  const early: string[] = [];
  for (let i = 0; c.refusedBeforeDownload && early.length === 0 && i < 10; i++) { await sleep(300); early.push(...(await message()).filter((name) => name === c.refusedBeforeDownload)); }
  const asked = await press(DOWNLOAD, c.refusedBeforeDownload ? 5 : 15);
  let confirmed = false;
  let failure = "";
  if (asked) {
    for (const end = Date.now() + 40_000; Date.now() < end; await sleep(500)) {
      failure = /(?:SecurityException|JSONException|\w+Exception): ([^\n]*)/.exec(log())?.[1] ?? "";
      if (failure) break;
      if (c.step === "catalog" && requests.length && !failure) { await sleep(1500); failure = /Exception: ([^\n]*)/.exec(log())?.[1] ?? ""; break; }
      if (c.step === "install" && await press(CONFIRM, 1)) { confirmed = true; break; }
    }
  }
  if (confirmed) for (let i = 0; i < 40 && version() === from; i++) await sleep(500);
  await sleep(800);
  const to = version();
  const said = [...new Set([...early, ...(await message()).filter((name) => !before.includes(name))])];
  const ok = c.refusedBeforeDownload ? !asked && requests.length === 0 && to === from && said.includes(c.refusedBeforeDownload)
    : asked && requests.length > 0 && (c.refused ? failure.includes(c.refused) && !confirmed && to === from
    : c.admitted ? failure === "" && to === from : confirmed && to === c.updatesTo && from !== to);
  results.push({ case: c.name, ok, versionBefore: from, versionAfter: to, reason: failure || undefined, shownToPerson: said, androidAsked: confirmed, requests: [...requests] });
  console.log(`${ok ? "ok  " : "FAIL"} ${c.name}: ${from} -> ${to}${failure ? `, refused: ${failure}` : ""}; shown: ${said.join(", ")}`);
}

await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
try {
  // adbd restarts as root; just after boot it can refuse the first request
  for (let i = 0; i < 10; i++) {
    try { adb("root"); await sleep(1500); adb("wait-for-device"); if (sh("id -u") === "0") break; } catch { await sleep(1500); }
  }
  adb("reverse", "tcp:443", `tcp:${(server.address() as { port: number }).port}`);
  // The test host name is added to a private copy of the hosts file, mounted over the original. A reboot undoes it.
  if (sh("grep -c awai-4261 /proc/1/mountinfo; true") === "0") {
    const hosts = "/data/local/tmp/awai-4261-hosts";
    sh(`cp /system/etc/hosts ${hosts} && echo '127.0.0.1 ${fixture.host}' >> ${hosts} && chmod 644 ${hosts} && chcon u:object_r:system_file:s0 ${hosts} && nsenter --mount=/proc/1/ns/mnt -- mount --bind ${hosts} /system/etc/hosts`);
  }
  for (const p of [STORE, HOME, fixture.app, "test.awai.eligibility", "test.awai.ageclass"]) try { adb("uninstall", p); } catch { /* absent */ }
  adb("install", join(dir, "home.apk"));
  adb("install", join(dir, "store.apk"));
  adb("install", join(dir, "installed-v1.apk"));
  sh(`appops set ${STORE} REQUEST_INSTALL_PACKAGES allow`);
  sh("input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard");
  // The linked account can be used only on a device with a screen lock, so the test person has one.
  sh("svc power stayon true; locksettings set-pin 4261 || true");
  sh(`am start -W -n ${HOME}/.HomeActivity`);
  await sleep(6000);
  await page(readFileSync(join(dir, "link.js"), "utf8"), HOME);
  account = JSON.parse(await page("awaiTestLink()", HOME)).accountDid;
  if (!/^did:pkh:eip155:1:0x/.test(account)) throw new Error("no account was linked");
  sh(`am start -W $(cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER ${STORE} | tail -1)`);
  await sleep(4000);
  for (const c of fixture.cases) {
    await check(c);
  }
  adb("install", join(dir, "age-test.apk"));
  homeCheck = sh("am instrument -w test.awai.ageclass/network.awai.home.AgeClassInstrumentation");
  console.log(homeCheck);
} finally {
  server.closeAllConnections();
  server.close();
}
const homePassed = /INSTRUMENTATION_CODE: -1/.test(homeCheck) ? /passed=([^\n]*)/.exec(homeCheck)?.[1].trim().split(";") ?? [] : [];
const ok = homePassed.length > 15 && results.length === fixture.cases.length && results.every((r) => (r as { ok: boolean }).ok);
writeFileSync(join(dir, "result.json"), `${JSON.stringify({ ok, device: { release: sh("getprop ro.build.version.release"), product: sh("getprop ro.product.name"), build: sh("getprop ro.build.id") }, storeSha256: fixture.storeSha256, homeSha256: fixture.homeSha256, homeCheck: homePassed, apk: fixture.apk, results }, null, 2)}\n`);
process.exit(ok ? 0 : 1);
