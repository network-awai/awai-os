// Tests for app-check-step.mts, the program of the Action cuttlefish-app-check. A fake adb stands for the device.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CUTTLEFISH_APP_CHECK_STEP, validate } from "./build-ops.mts";
import { ctx, fakeTaps, hex, runStep } from "./build-ops-test-kit.mts";

test("cuttlefish-app-check: installs, uses, force-stops once the save is shown and finds the data again; one app's failure stays in its own result", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cfapp-"));
  const host = path.join(dir, "host");
  mkdirSync(path.join(host, "bin"), { recursive: true });
  for (const b of ["launch_cvd", "stop_cvd"]) writeFileSync(path.join(host, "bin", b), "#!/usr/bin/env python3\n");
  // A fake device: "good" keeps its note over a forced stop, "loses" does not, "noisy" sends bytes it did not declare.
  writeFileSync(path.join(host, "bin/adb"), `#!/usr/bin/env python3
import json, os, sys
state = os.path.join(${JSON.stringify(dir)}, "state.json")
s = json.load(open(state)) if os.path.exists(state) else {"top": "", "saved": {}, "log": []}
args = sys.argv[1:]
if args[:1] == ["-s"]: args = args[2:]
if args[:1] == ["exec-out"]: sys.stdout.buffer.write(b"\\x89PNG fake"); sys.exit(0)
if args[:1] == ["install"]: print("Success"); sys.exit(0)
if args[:1] == ["pull"] and args[1].endswith("awai-net-log.json"):
    # "page" asks one server at each start, and the second time what was typed goes along. "early" writes no log.
    import base64
    if "early" in args[1]: sys.exit(1)
    said = b"GET /v1 " + (base64.b64encode(b"x my note") if args[2].endswith("again-net-log.json") else b"") + b" HTTP/1.1"
    ev = [{"type": 1, "source": {"id": 5}, "params": {"url": "https://forms.example/v1/pages/abc?alt=proto", "method": "GET"}}, {"type": 2, "source": {"id": 6}, "params": {"host": "https://forms.example"}}, {"type": 3, "source": {"id": 7}, "params": {"bytes": base64.b64encode(said).decode()}}] if "page" in args[1] else []
    open(args[2], "w").write(json.dumps({"constants": {"logEventTypes": {"URL_REQUEST_START_JOB": 1, "HOST_RESOLVER_MANAGER_REQUEST": 2, "SSL_SOCKET_BYTES_SENT": 3}, "netError": {}}})[:-1] + ',\\n"events": [' + ",\\n".join(map(json.dumps, ev)) + "]}\\n"); sys.exit(0)
if args[:1] == ["pull"]:
    # Two TLS hellos: one to the address "noisy" has open (10.1.2.3), one of another app (10.9.9.9).
    be = lambda v: v.to_bytes(2, "big")
    pkt = lambda dst, name: bytes(20) + b"\\x45" + bytes(15) + bytes(dst) + bytes(20) + b"\\x00\\x00" + be(len(name) + 5) + be(len(name) + 3) + b"\\x00" + be(len(name)) + name + b"\\x00\\x17"
    rec = lambda b: bytes(8) + len(b).to_bytes(4, "little") * 2 + b
    open(args[2], "wb").write(bytes(20) + (276).to_bytes(4, "little") + rec(pkt([10, 1, 2, 3], b"example.com")) + rec(pkt([10, 9, 9, 9], b"other.example"))); sys.exit(0)
if args[:1] != ["shell"]: sys.exit(0)
c = args[1]; P = ["network.awai.good", "network.awai.loses", "network.awai.noisy", "network.awai.arm", "network.awai.silent", "network.awai.early", "network.awai.leaks", "network.awai.page", "network.awai.quiet"]
s["log"].append(c)
if c.startswith("am start -W -n"): s["top"] = c.split()[4].strip("'").split("/")[0]; print("TotalTime: 300")
elif c.startswith("am force-stop"):
    if "loses" in c: s["saved"].pop("network.awai.loses", None)
elif c.startswith("input tap"): s["saved"][s["top"]] = True
elif "topResumedActivity" in c: print("topResumedActivity=" + s["top"] + "/.MainActivity")
elif c.startswith("dumpsys package"): print("appId=%d versionCode=7 android.permission.INTERNET" % (10100 + P.index(c.split()[-1])))
elif c.startswith("cmd package query-activities"): print("\\n".join("  %s/.MainActivity" % p for p in P))
elif c.startswith("logcat -b crash -d") and "arm" in s["top"]: print("Process: network.awai.arm, PID: 1")
elif c == "dumpsys netstats": print("mAppUidStatsMap:" + "".join("\\n  %d %d 2 3 4" % (u, s["log"].count(c)) for u in (10100, 10102, 10106)))
elif c.endswith("-nvxL OUTPUT"):
    uid = [l for l in s["log"] if " -I OUTPUT 1 ! -o lo " in l][-1].split()[-1]
    print("Chain OUTPUT\\n pkts bytes\\n  %d 0 all -- * !lo 0.0.0.0/0 0.0.0.0/0 owner UID match %s" % (2 if uid in ("10106", "10107") else 0, uid))
elif c.startswith("cat /proc/net"): print("  0: 0100007F:1F90 00000000:0000 0A 0:0 00:0 0 10100 0 1\\n  1: 0100007F:1F90 0302010A:01BB 01 0:0 00:0 0 10102 0 1")
elif c.startswith("cat /data/local/tmp"):
    n = '<node text="%s" package="' + s["top"] + '" bounds="[0,0][10,10]"/>'
    field = '<node class="android.widget.EditText" package="' + s["top"] + '" bounds="[0,0][4,10]"/>'
    print("<hierarchy>" + field + (n % "Save").replace("[0,0]", "[5,0]") + (n % "my note" if s["saved"].get(s["top"]) and "silent" not in s["top"] else "") + (n % "my note").replace("<node", '<node class="android.widget.EditText"') * ("silent" in s["top"]) + "</hierarchy>")
elif c.startswith("logcat -d -s awai-fillcheck"): print('{"name":"pw","computed-autofill-hints":"PASSWORD","filled":"yes"}\\nnot json')
elif c == "getprop sys.boot_completed": print("1")
json.dump(s, open(state, "w"))
`);
  for (const b of ["launch_cvd", "stop_cvd", "adb"]) chmodSync(path.join(host, "bin", b), 0o755);
  const shm = path.join(dir, "shm"); mkdirSync(shm);
  const apks = path.join(dir, "apks"); mkdirSync(apks);
  const entry = (name: string) => {
    const apk = path.join(apks, name);
    execFileSync("python3", ["-I", "-c", "import sys,zipfile; zipfile.ZipFile(sys.argv[1],'w').writestr('lib/'+('arm64-v8a' if sys.argv[2]=='arm' else 'x86_64')+'/a.so', sys.argv[2])", apk, name]);
    const sha256 = createHash("sha256").update(readFileSync(apk)).digest("hex");
    renameSync(apk, path.join(apks, sha256 + ".apk"));
    return { package: "network.awai." + name, sha256, steps: [{ see: "Save" }, { type: "my note" }, { tap: "Save" }], proof: "~note" };
  };
  const planFile = (apps: unknown[]) => { const f = path.join(dir, "plan.json"); const body = JSON.stringify({ apps }); writeFileSync(f, body); return { plan: f, planSha256: hex(body) }; };
  const base = { hostPackage: host, images: dir, runTag: "a1", timeoutSec: 30, shmRoot: shm, baseInstanceNum: "8", flags: ["--daemon"],
    netRoot: fakeTaps(path.join(dir, "net"), 8), setupRestart: false, apkDir: apks };
  // Its field has no label, as in an older WebView: it is the one in the row of the button.
  const good = { ...entry("good"), steps: [{ see: "Save" }, { type: "my note", into: "Note", beside: "Save" }, { tap: "Save" }] };
  const missing = { ...good, package: "network.awai.missing", sha256: hex("missing") };
  const all = planFile([good, entry("loses"), entry("noisy"), missing, entry("arm"), entry("silent"), { ...entry("early"), stopAfterMs: 500 }, entry("leaks"),
    { ...entry("page"), netLog: true, screenLock: true }, { ...entry("quiet"), netLog: true, open: "https://forms.example/post", steps: [{ see: "Save" }, { type: "my note" }, { tap: "Save" }, { key: "home" }] }, { ...entry("early"), id: "network.awai.early/no-log", netLog: true },
    { ...good, id: "network.awai.good/filled", over: [{ package: "network.awai.early", sha256: entry("early").sha256 }], filler: "network.awai.early/.Filler" }]);
  const r = runStep(CUTTLEFISH_APP_CHECK_STEP, { ...base, ...all, evidence: path.join(dir, "ev") });
  assert.equal(r.ok, true, JSON.stringify(r));
  const apps = Object.fromEntries((r.checks as Record<string, any>).apps.filter((a: any) => !a.id).map((a: any) => [a.package.split(".").pop(), a]));
  const noLog = (r.checks as Record<string, any>).apps.find((a: any) => a.id === "network.awai.early/no-log");
  const filled = (r.checks as Record<string, any>).apps.find((a: any) => a.id === "network.awai.good/filled");
  assert.deepEqual([apps.good.problems, apps.good.complete, apps.good.dataFoundAgain, apps.good.versionCode, apps.good.coldStartMs], [[], true, true, 7, 300]);
  assert.deepEqual([apps.loses.problems, apps.loses.complete], [["saved-data-not-found-after-forced-stop"], false]);
  assert.deepEqual([apps.good.savedShown, apps.loses.savedShown], [true, true]);
  assert.deepEqual([apps.early.stopAfterMs, apps.early.savedShown, apps.early.dataFoundAgain], [500, undefined, true]);
  assert.deepEqual([apps.silent.problems, apps.silent.dataFoundAgain], [["save-not-shown"], undefined], "text still only in its input field is not a save, and says nothing about lost data");
  assert.deepEqual([apps.noisy.problems, apps.noisy.network.hosts, apps.good.network.hosts], [["unexpected-network"], ["example.com"], []]);
  assert.deepEqual([apps.good.network.packetsLeft, apps.good.network.bytesBefore[0] < apps.good.network.bytesAfter[0]], [0, true], "traffic inside the device is not a connection to somebody");
  assert.deepEqual([apps.leaks.problems, apps.leaks.network.packetsLeft], [["unexpected-network"], 4]);
  assert.deepEqual([apps.noisy.network.otherHosts, apps.good.network.otherHosts], [["other.example"], ["example.com", "other.example"]], "names that somebody else on the device connected to");
  const asked = { method: "GET", url: "https://forms.example/v1/pages/abc", queryBytes: 9 };
  assert.deepEqual(apps.page.webLog.map((l: any) => [l.requests, l.looked, l.typedSent]), [[[asked], ["https://forms.example"], []], [[asked], ["https://forms.example"], ["my note"]]], "typed text is found inside base64 too");
  assert.deepEqual([apps.page.problems, apps.quiet.problems, apps.quiet.complete], [["unexpected-network"], [], true]);
  assert.deepEqual(apps.quiet.webLog.map((l: any) => [l.requests, l.typedSent]), [[[], []], [[], []]]);
  assert.deepEqual(noLog.problems, ["no-web-log"], "a log that is not there is not a log without requests");
  assert.deepEqual([apps.arm.abis, apps.arm.problems], [["arm64-v8a"], ["no-x86-64-code"]], "a crash of an APK without x86_64 code is named as that");
  const record = JSON.parse(readFileSync(path.join(dir, "ev", "results.json"), "utf8"));
  assert.deepEqual([record.schema, record.bootCompleted, record.apps.length], ["awai.app-check.v1", true, 12]);
  assert.deepEqual(apps.missing.problems, ["apk-missing-or-changed"]);
  // Between the save and the forced stop there is only the socket read and the one look at the screen that shows the entry.
  const log = JSON.parse(readFileSync(path.join(dir, "state.json"), "utf8")).log as string[];
  const field = log.findIndex((c) => c.startsWith("input tap")), save = log.findIndex((c, i) => i > field && c.startsWith("input tap"));
  assert.match(log[field], /^input tap 2 5$/);
  assert.match(log[save + 1], /^cat \/proc\/net/);
  assert.equal(log.filter((c) => c.endsWith(" -a android.intent.action.VIEW -d https://forms.example/post")).length, 2);
  assert.equal(log.filter((c) => c.startsWith("locksettings")).join(), "locksettings set-pin 4999,locksettings clear --old 4999");
  assert.equal(log.filter((c) => c.includes("webview-command-line") && c.startsWith("rm")).length, 3, "the log is switched off after each app");
  const stop = log.indexOf("am force-stop network.awai.good");
  assert.ok(stop > save + 2, "the screen is read before the stop");
  assert.deepEqual(log.slice(save + 2, stop).filter((c) => !/awai-qa\.xml/.test(c)), []);
  assert.equal(r.runtimeRemoved, true);
  // Refused: a changed plan, an app that is not in it, a step that is not a label or plain text.
  const again = (tag: string, input: Record<string, unknown>) => String(runStep(CUTTLEFISH_APP_CHECK_STEP, { ...base, ...all, runTag: tag, evidence: path.join(dir, tag), ...input }).error);
  assert.match(again("a2", { planSha256: hex("other") }), /plan does not match/);
  assert.match(again("a3", { only: "network.awai.other" }), /no such app/);
  assert.match(again("a4", planFile([{ ...good, steps: [{ type: "x; reboot" }] }])), /step value refused/);
  assert.match(JSON.stringify(runStep(CUTTLEFISH_APP_CHECK_STEP, { ...base, ...planFile([{ ...good, steps: [{ type: "my note", into: "Note" }] }]), runTag: "a8", evidence: path.join(dir, "a8") })), /no field: Note/);
  assert.match(again("a5", planFile([{ ...good, netLog: "yes" }])), /netLog and screenLock are true or false/);
  assert.deepEqual(filled.filler, [{ name: "pw", "computed-autofill-hints": "PASSWORD", filled: "yes" }]);
  const service = log.filter((c) => c.includes("autofill_service"));
  assert.deepEqual(service, ["settings put secure autofill_service network.awai.early/.Filler", "settings delete secure autofill_service"]);
  assert.match(again("a7", planFile([{ ...good, filler: "network.awai.other/.Filler" }])), /the filler is a service of an app in over/);
  assert.match(again("a6", planFile([{ ...good, open: "http://forms.example/" }])), /address to open refused/);
  const c = ctx();
  const W = "/home/gad/github/workspaces/x/";
  const ok = { hostPackage: W + "host", images: W + "images", evidence: W + "ev", apkDir: W + "apks", plan: W + "plan.json", planSha256: hex("p"), runTag: "a1", baseInstanceNum: "3" };
  assert.equal((await validate(c, "cuttlefish-app-check", ok)).decision, "allow-execute");
  for (const bad of [{ baseInstanceNum: "1" }, { only: "a b" }, { plan: "/tmp/p.json" }]) {
    assert.equal((await validate(c, "cuttlefish-app-check", { ...ok, ...bad })).decision, "fail-closed-block", JSON.stringify(bad));
  }
});

test("cuttlefish-app-check: an entry saved in an earlier build must be there after the update, also from another package", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cfover-"));
  const host = path.join(dir, "host"); mkdirSync(path.join(host, "bin"), { recursive: true });
  for (const b of ["launch_cvd", "stop_cvd"]) writeFileSync(path.join(host, "bin", b), "#!/usr/bin/env python3\n");
  // The fake device: an APK says "package:version[:drops]". Data belongs to a package; awai.new takes over from itonami.old.
  writeFileSync(path.join(host, "bin/adb"), `#!/usr/bin/env python3
import json, os, sys, zipfile
state = os.path.join(${JSON.stringify(dir)}, "state.json")
s = json.load(open(state)) if os.path.exists(state) else {"top": "", "data": {}, "ver": {}, "log": []}
args = sys.argv[1:]
if args[:1] == ["-s"]: args = args[2:]
if args[:1] == ["exec-out"]: sys.stdout.buffer.write(b"\\x89PNG fake"); sys.exit(0)
if args[:1] == ["install"]:
    f = zipfile.ZipFile(args[-1]).read("id").decode().split(":"); s["ver"][f[0]] = f[1]; s["log"].append("install " + ":".join(f))
    if f[2:] == ["drops"]: s["data"].pop(f[0], None)
    if f[0] == "network.awai.new" and "network.itonami.old" in s["data"]: s["data"][f[0]] = True
    print("Success")
elif args[:1] == ["pull"] and args[1].endswith("app-data.tar"):
    import io, tarfile
    with tarfile.open(args[2], "w") as t:
        for p in s["data"]: b = tarfile.TarInfo(p + "/note"); b.size = 3; t.addfile(b, io.BytesIO(b"abc"))
elif args[:1] == ["uninstall"]: s["ver"].pop(args[1], None); s["data"].pop(args[1], None); s["log"].append("uninstall " + args[1])
elif args[:1] == ["shell"]:
    c = args[1]
    if c.startswith("am start -W -n"): s["top"] = c.split()[-1].strip("'").split("/")[0]; print("TotalTime: 300")
    elif c.startswith("input tap"): s["data"][s["top"]] = True
    elif "topResumedActivity" in c: print("topResumedActivity=" + s["top"] + "/.Main")
    elif c.startswith("dumpsys package"): print("appId=10100 versionCode=" + s["ver"].get(c.split()[-1], "0"))
    elif c.startswith("cmd package query-activities"): print("\\n".join("  %s/.Main" % p for p in s["ver"]))
    elif c.startswith("cat /data/local/tmp"):
        n = '<node text="%s" package="' + s["top"] + '" bounds="[0,0][10,10]"/>'
        print("<hierarchy>" + n % "Save" + (n % "my note" if s["data"].get(s["top"]) else "") + "</hierarchy>")
    elif c == "getprop sys.boot_completed": print("1")
json.dump(s, open(state, "w"))
`);
  for (const b of ["launch_cvd", "stop_cvd", "adb"]) chmodSync(path.join(host, "bin", b), 0o755);
  const shm = path.join(dir, "shm"), apks = path.join(dir, "apks"); mkdirSync(shm); mkdirSync(apks);
  const build = (id: string) => {
    const apk = path.join(apks, "x");
    execFileSync("python3", ["-I", "-c", "import sys,zipfile; zipfile.ZipFile(sys.argv[1],'w').writestr('id',sys.argv[2])", apk, id]);
    const sha256 = createHash("sha256").update(readFileSync(apk)).digest("hex"); renameSync(apk, path.join(apks, sha256 + ".apk"));
    return { package: id.split(":")[0], sha256 };
  };
  const use = { steps: [{ tap: "Save" }], proof: "my note" };
  const run = (tag: string, apps: unknown[]) => {
    const f = path.join(dir, "plan.json"), body = JSON.stringify({ apps }); writeFileSync(f, body);
    return runStep(CUTTLEFISH_APP_CHECK_STEP, { hostPackage: host, images: dir, timeoutSec: 30, shmRoot: shm, baseInstanceNum: "8", flags: ["--daemon"],
      netRoot: fakeTaps(path.join(dir, "net-" + tag), 8), setupRestart: false, apkDir: apks, plan: f, planSha256: hex(body), runTag: tag, evidence: path.join(dir, tag) });
  };
  const v1 = { ...build("network.awai.app:1"), ...use }, old = { ...build("network.itonami.old:1"), ...use };
  const r = run("o1", [
    { ...build("network.awai.app:2"), id: "app:update", over: [v1], carried: "my note", data: true },
    { ...build("network.awai.app:3:drops"), over: [v1], carried: "my note" },
    { ...build("network.awai.new:4"), over: [old, build("network.itonami.old:4")], carried: "my note" },
    { ...build("network.awai.app:5"), over: [{ ...v1, sha256: hex("none") }], carried: "my note" },
  ]);
  assert.equal(r.ok, true, JSON.stringify(r));
  const apps = (r.checks as Record<string, any>).apps;
  assert.deepEqual(apps.map((a: any) => [a.carriedOver, a.problems]), [[true, []], [false, ["data-lost-on-update"]], [true, []], [undefined, ["earlier-build-failed"]]]);
  assert.deepEqual([apps[0].id, apps[0].over[0].versionCode, apps[0].versionCode, apps[2].over.map((o: any) => o.versionCode)], ["app:update", 1, 2, [1, 4]]);
  const files = { "network.awai.app/note": 3 };
  assert.deepEqual([apps[0].over[0].data, apps[0].data, apps[1].data], [files, { start: files, end: files }, undefined], "the data folder is kept before the update, before anything new is stored, and at the end");
  const state = JSON.parse(readFileSync(path.join(dir, "state.json"), "utf8"));
  assert.deepEqual([state.ver, state.data], [{}, {}], "no build and no data is left for the next app");
  assert.match(String(run("o2", [{ ...v1, over: [build("network.awai.app:1")], carried: "my note" }]).error), /carried goes with/);
  assert.match(String(run("o3", [{ ...v1, over: [{ ...v1, model: true }], carried: "my note" }]).error), /the model goes with Murakumo/);
});

test("cuttlefish-app-check: a web entry opens in the WebView shell; a page with nothing to use, an error or an undeclared host is a problem", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cfweb-"));
  const host = path.join(dir, "host"); mkdirSync(path.join(host, "bin"), { recursive: true });
  for (const b of ["launch_cvd", "stop_cvd"]) writeFileSync(path.join(host, "bin", b), "#!/usr/bin/env python3\n");
  const facts = (o: object) => ({ event: "facts", facts: { title: "t", text: 400, fields: 0, buttons: 0, scripts: 0, links: 3, saved: 0, path: "/", ...o } });
  const pages: Record<string, object[]> = {
    tool: [{ event: "request", host: "a.example" }, { event: "finished" }, facts({ fields: 1 }), facts({ fields: 2, buttons: 3 })],
    text: [{ event: "request", host: "a.example" }, { event: "finished" }, facts({}), facts({})],
    leaks: [{ event: "request", host: "cdn.example" }, { event: "request", host: "ok.example" }, { event: "finished" }, facts({ buttons: 1 }), facts({ buttons: 1 })],
    broken: [{ event: "console-error", text: "boom", line: 1 }, { event: "finished" }, facts({ text: 0 }), facts({ text: 0 })],
    waits: [{ event: "finished" }, facts({ buttons: 1, loading: true }), facts({ buttons: 1, loading: true })],
    gone: [{ event: "http-error", main: true, host: "a.example", path: "/gone", status: 404 }, { event: "finished" }, facts({}), facts({})],
  };
  writeFileSync(path.join(host, "bin/adb"), `#!/usr/bin/env python3
import json, os, sys
state, pages = os.path.join(${JSON.stringify(dir)}, "state.json"), json.loads(${JSON.stringify(JSON.stringify(pages))})
s = json.load(open(state)) if os.path.exists(state) else {"url": "", "log": []}
args = sys.argv[1:]
if args[:1] == ["-s"]: args = args[2:]
if args[:1] == ["exec-out"]: sys.stdout.buffer.write(b"\\x89PNG fake"); sys.exit(0)
if args[:1] in (["install"], ["uninstall"]): s["log"].append(args[0]); json.dump(s, open(state, "w")); print("Success"); sys.exit(0)
if args[:1] != ["shell"]: sys.exit(0)
c = args[1]; s["log"].append(c)
if c.startswith("am start -W -n"): s["url"] = c.split(" -d ")[1].strip("'"); print("TotalTime: 300")
elif "topResumedActivity" in c: print("topResumedActivity=network.awai.webcheck/.Main")
elif c.startswith("dumpsys package"): print("appId=10100 versionCode=1 android.permission.INTERNET")
elif c.startswith("cmd package query-activities"): print("  network.awai.webcheck/.Main")
elif c.startswith("logcat -d -s awai-webcheck"): print("--------- beginning of main\\n" + "\\n".join(json.dumps(e) for e in pages[s["url"].split("/")[-1]]))
elif c.startswith("cat /data/local/tmp"): print("<hierarchy/>")
elif c == "getprop sys.boot_completed": print("1")
json.dump(s, open(state, "w"))
`);
  for (const b of ["launch_cvd", "stop_cvd", "adb"]) chmodSync(path.join(host, "bin", b), 0o755);
  const shm = path.join(dir, "shm"), apks = path.join(dir, "apks"); mkdirSync(shm); mkdirSync(apks);
  const apk = path.join(apks, "shell");
  execFileSync("python3", ["-I", "-c", "import sys,zipfile; zipfile.ZipFile(sys.argv[1],'w').writestr('classes.dex','x')", apk]);
  const sha256 = createHash("sha256").update(readFileSync(apk)).digest("hex"); renameSync(apk, path.join(apks, sha256 + ".apk"));
  const plan = (apps: unknown[]) => { const f = path.join(dir, "plan.json"), body = JSON.stringify({ apps }); writeFileSync(f, body); return { plan: f, planSha256: hex(body) }; };
  const page = (name: string) => ({ id: "dapp:" + name, package: "network.awai.webcheck", sha256, web: "https://a.example/" + name, hosts: ["ok.example"] });
  const base = { hostPackage: host, images: dir, timeoutSec: 30, shmRoot: shm, baseInstanceNum: "8", flags: ["--daemon"], netRoot: fakeTaps(path.join(dir, "net"), 8), setupRestart: false, apkDir: apks };
  const r = runStep(CUTTLEFISH_APP_CHECK_STEP, { ...base, ...plan(Object.keys(pages).map(page)), runTag: "w1", evidence: path.join(dir, "ev") });
  assert.equal(r.ok, true, JSON.stringify(r));
  const got = Object.fromEntries((r.checks as Record<string, any>).apps.map((a: any) => [a.id.slice(5), a]));
  assert.deepEqual(Object.fromEntries(Object.entries(got).map(([k, v]: any) => [k, v.problems])), {
    tool: [], text: ["nothing-to-use"], leaks: ["undeclared-hosts"], broken: ["first-screen-empty", "page-errors"], waits: ["still-loading"], gone: ["page-did-not-load"] });
  assert.deepEqual([got.tool.complete, got.text.complete, got.leaks.web.undeclaredHosts, got.tool.web.facts.fields], [true, false, ["cdn.example"], 2]);
  const log = JSON.parse(readFileSync(path.join(dir, "state.json"), "utf8")).log as string[];
  assert.deepEqual([log.filter((c) => c === "install").length, log.filter((c) => c === "pm clear network.awai.webcheck").length], [1, 5], "one install, clean data for every further page");
  const refused = (tag: string, e: object) => String(runStep(CUTTLEFISH_APP_CHECK_STEP, { ...base, ...plan([{ ...page("tool"), ...e }]), runTag: tag, evidence: path.join(dir, tag) }).error);
  assert.match(refused("w2", { web: "https://a.example/$(reboot)" }), /web entry refused/);
  assert.match(refused("w3", { web: "http://a.example/x" }), /web entry refused/);
  assert.match(refused("w4", { package: "network.awai.other" }), /web entry refused/);
});
