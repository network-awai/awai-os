#!/usr/bin/env node
/**
 * One Cuttlefish device of this task on gad: start it, stop it, talk to it (AWAI-4961). Virtual devices only.
 *
 *   node device.mts start --instance 4 --images <dir> --host <dir> [--memory 6144] [--cpus 4]
 *   node device.mts stop  --instance 4            stops this device and removes its files
 *   node device.mts adb   --instance 4 -- shell getprop ro.product.name
 *
 * Runs as `gad` with the cvd groups. It never touches a device it did not start: the instance must be free (no adb port, no
 * carrier on its tap), and the files live in a folder of their own under /dev/shm. It keeps 35 GB of the disk and 12 GiB of
 * memory free.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values: a, positionals } = parseArgs({ allowPositionals: true, options: { instance: { type: "string" }, images: { type: "string" }, host: { type: "string" }, memory: { type: "string", default: "6144" }, cpus: { type: "string", default: "4" } } });
const [verb, ...rest] = positionals, n = Number(a.instance);
if (!Number.isInteger(n) || n < 2 || n > 10) throw new Error("--instance is 2 to 10; 1 belongs to somebody else");
const run = `/dev/shm/awai-4961-cf-${n}`, note = join(run, "device.json"), port = 6519 + n, tap = `/sys/class/net/cvd-mtap-${String(n).padStart(2, "0")}/carrier`;
const noted = (): { host: string } => JSON.parse(readFileSync(note, "utf8")) as { host: string };
const env = (host: string, images?: string): NodeJS.ProcessEnv => ({ PATH: "/usr/bin:/bin", HOME: run, TMPDIR: join(run, "tmp"), ANDROID_HOST_OUT: host, ANDROID_ADB_SERVER_PORT: String(15000 + n), ...(images ? { ANDROID_PRODUCT_OUT: images } : {}) });
const listens = (): Promise<boolean> => new Promise((ok) => { const s = connect(port, "127.0.0.1"); s.once("connect", () => { s.destroy(); ok(true); }); s.once("error", () => ok(false)); });
const freeGB = (): number => { const f = statfsSync("/"); return (f.bavail * f.bsize) / 1e9; };
const memGiB = (): number => Number(/MemAvailable:\s+(\d+)/.exec(readFileSync("/proc/meminfo", "utf8"))![1]) / 2 ** 20;

if (verb === "start") {
  if (!a.images || !a.host) throw new Error("--images and --host are needed");
  let carrier = "0"; try { carrier = readFileSync(tap, "utf8").trim(); } catch { /* a tap that is down cannot be read */ }
  if (existsSync(run) || carrier === "1" || await listens()) throw new Error(`instance ${n} is in use`);
  if (freeGB() < 35.5 || memGiB() < Number(a.memory) / 1024 + 12) throw new Error(`not enough room: ${freeGB().toFixed(1)} GB of disk, ${memGiB().toFixed(1)} GiB of memory`);
  mkdirSync(join(run, "tmp"), { recursive: true });
  writeFileSync(note, JSON.stringify({ host: a.host, images: a.images, startedAt: new Date().toISOString() }));
  const from = Date.now();
  const r = spawnSync(join(a.host, "bin/launch_cvd"), ["--daemon", "--report_anonymous_usage_stats=n", "--vm_manager=crosvm", "--enable_sandbox=false", "--gpu_mode=gfxstream_guest_angle", "--x_res=1920", "--y_res=1080", "--dpi=160", `--cpus=${a.cpus}`, `--memory_mb=${a.memory}`, `--base_instance_num=${n}`, `--system_image_dir=${a.images}`], { cwd: run, env: env(a.host, a.images), encoding: "utf8", timeout: 240_000 });
  writeFileSync(join(run, "launch.log"), `${r.stdout}\n${r.stderr}`);
  console.log(JSON.stringify({ rc: r.status, seconds: Math.round((Date.now() - from) / 100) / 10, tail: r.status ? r.stderr.slice(-800) : "" }));
} else if (verb === "stop") {
  if (existsSync(note)) spawnSync(join(noted().host, "bin/stop_cvd"), [], { env: env(noted().host), encoding: "utf8", timeout: 120_000 });
  rmSync(run, { recursive: true, force: true });
  console.log(JSON.stringify({ stopped: n, removed: !existsSync(run) }));
} else if (verb === "adb") {
  const { host } = noted();
  if (!existsSync(join(run, "connected"))) { execFileSync(join(host, "bin/adb"), ["connect", `127.0.0.1:${port}`], { env: env(host), stdio: "ignore" }); }
  const r = spawnSync(join(host, "bin/adb"), ["-s", `127.0.0.1:${port}`, ...rest], { env: env(host), stdio: "inherit", timeout: 600_000 });
  process.exitCode = r.status ?? 1;
} else throw new Error("start, stop or adb");
