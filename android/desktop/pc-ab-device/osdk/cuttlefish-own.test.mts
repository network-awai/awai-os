// The runs of all sessions share gad's /tmp, so one run holds the number of its device (AWAI-5076). The device itself is a stand-in here.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { fakeTaps } from "./build-ops-test-kit.mts";
import { CUTTLEFISH_BOOT_STEP } from "./build-ops.mts";
import { HOSTED_PROGRAM } from "./fleet-ops.mts";

const dir = mkdtempSync(path.join(tmpdir(), "cvd-own-")), host = path.join(dir, "host"), shm = path.join(dir, "shm"), locks = path.join(dir, "locks");
for (const d of [path.join(host, "bin"), shm]) mkdirSync(d, { recursive: true });
writeFileSync(path.join(host, "bin/launch_cvd"), `#!/usr/bin/env python3
import json, os, sys, time
open(${JSON.stringify(path.join(dir, "env.json"))}, "w").write(json.dumps(dict(os.environ)))
time.sleep(1.5)
if "--fail" in sys.argv: sys.exit(3)
d = os.path.join(os.environ["HOME"], "cuttlefish/instances/cvd-7/logs"); os.makedirs(d)
open(os.path.join(d, "launcher.log"), "w").write("VIRTUAL_DEVICE_BOOT_COMPLETED")
`);
writeFileSync(path.join(host, "bin/stop_cvd"), "#!/usr/bin/env python3\n");
for (const b of ["launch_cvd", "stop_cvd"]) chmodSync(path.join(host, "bin", b), 0o755);
const net = fakeTaps(path.join(dir, "net"), 7);

async function run(tag: string, flags: string[] = []): Promise<Record<string, any>> {
  const work = path.join(dir, tag), result = path.join(work, "result.json");
  mkdirSync(work);
  writeFileSync(path.join(work, "step.py"), CUTTLEFISH_BOOT_STEP);
  writeFileSync(path.join(work, "input.json"), JSON.stringify({ testMode: true, workdir: work, hostPackage: host, images: dir, runTag: tag, timeoutSec: 30, shmRoot: shm, lockRoot: locks, baseInstanceNum: "7", flags, netRoot: net }));
  await promisify(execFile)("python3", ["-I", path.join(work, "step.py"), path.join(work, "input.json"), result], { env: { ...process.env, CUTTLEFISH_CONFIG_FILE: "/another/device.json", CUTTLEFISH_INSTANCE: "1" } });
  return JSON.parse(readFileSync(result, "utf8"));
}

test("of two runs that start at the same moment one gets the device, and the number is free again afterwards", async () => {
  const both = await Promise.all([run("a"), run("b")]);
  assert.equal(both.filter((r) => r.ok).length, 1, JSON.stringify(both));
  assert.match(both.find((r) => !r.ok)!.error, /instance 7 is in use \(another run has its lock\)/);
  assert.equal((await run("c")).ok, true);
});

test("a run names only its own device, and a start that fails early leaves nothing", async () => {
  const failed = await run("d", ["--fail"]);
  assert.equal(failed.ok, false);
  assert.equal(failed.runtimeRemoved, true);
  assert.equal(failed.device.processesLeft, 0);
  assert.equal(existsSync(path.join(shm, "awai-build-d")), false);
  const env = JSON.parse(readFileSync(path.join(dir, "env.json"), "utf8")), home = path.join(shm, "awai-build-d");
  assert.deepEqual([env.HOME, env.TMPDIR, env.XDG_RUNTIME_DIR, env.CUTTLEFISH_CONFIG_FILE, env.CUTTLEFISH_INSTANCE], [home, `${home}/tmp`, `${home}/xdg`, undefined, undefined]);
  assert.equal((await run("e")).ok, true);
});

test("as gad the hosted program asks for no mounts of its own", () => {
  const asGad = HOSTED_PROGRAM.slice(HOSTED_PROGRAM.indexOf('elif a["user"] == "gad-cvd"'), HOSTED_PROGRAM.indexOf("done = subprocess.run(cmd"));
  assert.match(asGad, /LimitNOFILE/);
  assert.doesNotMatch(asGad, /PrivateTmp|BindPaths/);
});
