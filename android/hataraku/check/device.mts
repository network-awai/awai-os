#!/usr/bin/env node
/**
 * One Cuttlefish device of this task on gad: start it, stop it, talk to it (AWAI-4961). Virtual devices only.
 *
 *   node device.mts start --instance 4 --images <dir> --host <dir> [--memory 6144] [--cpus 4] [--old-cpu]
 *   node device.mts cut   --instance 4            takes its power away in the middle of whatever it does, and starts it again
 *   node device.mts stop  --instance 4            stops this device and removes its files
 *   node device.mts adb   --instance 4 -- shell getprop ro.product.name
 *
 * Runs as `gad` with the cvd groups. It never touches a device it did not start: the instance must be free (no adb port, no
 * carrier on its tap), and the files live in a folder of their own under /dev/shm. It keeps 35 GB of the disk and 12 GiB of
 * memory free.
 *
 * `--old-cpu` gives the device the CPU of this computer without AVX and everything that came later. Only QEMU can do that. It gets
 * 4096 MB then: with more, the place for the kernel's crash notes lies in the middle of its memory, and programs die at random.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values: a, positionals } = parseArgs({ allowPositionals: true, options: { instance: { type: "string" }, images: { type: "string" }, host: { type: "string" }, memory: { type: "string", default: "6144" }, cpus: { type: "string", default: "4" }, "old-cpu": { type: "boolean", default: false } } });
const [verb, ...rest] = positionals, n = Number(a.instance);
if (!Number.isInteger(n) || n < 2 || n > 10) throw new Error("--instance is 2 to 10; 1 belongs to somebody else");
const run = `/dev/shm/awai-4961-cf-${n}`, note = join(run, "device.json"), port = 6519 + n, tap = `/sys/class/net/cvd-mtap-${String(n).padStart(2, "0")}/carrier`;
interface Note { host: string; images: string; memory?: string; cpus?: string; oldCpu?: boolean }
const LATER = "adx,avx,avx-vnni,avx2,avx512-bf16,avx512-vp2intersect,avx512-vpopcntdq,avx512bitalg,avx512bw,avx512cd,avx512dq,avx512f,avx512ifma,avx512vbmi,avx512vbmi2,avx512vl,avx512vnni,bmi1,bmi2,f16c,fma,fma4,gfni,pku,vaes,vpclmulqdq,xop,xsaves".split(","), qemu = join(run, "qemu");
const noted = (): Note => JSON.parse(readFileSync(note, "utf8")) as Note;
const env = (host: string, images?: string): NodeJS.ProcessEnv => ({ PATH: "/usr/bin:/bin", HOME: run, TMPDIR: join(run, "tmp"), ANDROID_HOST_OUT: host, ANDROID_ADB_SERVER_PORT: String(15000 + n), ...(images ? { ANDROID_PRODUCT_OUT: images } : {}) });
const listens = (): Promise<boolean> => new Promise((ok) => { const s = connect(port, "127.0.0.1"); s.once("connect", () => { s.destroy(); ok(true); }); s.once("error", () => ok(false)); });
const freeGB = (): number => { const f = statfsSync("/"); return (f.bavail * f.bsize) / 1e9; };
const memGiB = (): number => Number(/MemAvailable:\s+(\d+)/.exec(readFileSync("/proc/meminfo", "utf8"))![1]) / 2 ** 20;

/** With the disk of the last time when there is one. */
const launch = (d: Note, stay = true): void => {
  // Into a file: what stays running keeps the lines of its parent open, and a pipe would be waited for.
  const from = Date.now(), log = openSync(join(run, "launch.log"), "w");
  const how = ["--daemon", "--report_anonymous_usage_stats=n", ...(d.oldCpu ? ["--vm_manager=qemu_cli", `--qemu_binary_dir=${qemu}`, "--gpu_mode=guest_swiftshader"] : ["--vm_manager=crosvm", "--gpu_mode=gfxstream_guest_angle"]), "--enable_sandbox=false", "--x_res=1920", "--y_res=1080", "--dpi=160", `--cpus=${d.cpus ?? a.cpus}`, `--memory_mb=${d.memory ?? a.memory}`, `--base_instance_num=${n}`, `--system_image_dir=${d.images}`];
  if (!stay) { spawn(join(d.host, "bin/launch_cvd"), how, { cwd: run, env: env(d.host, d.images), stdio: ["ignore", log, log], detached: true }).unref(); return; }
  const r = spawnSync(join(d.host, "bin/launch_cvd"), how, { cwd: run, env: env(d.host, d.images), stdio: ["ignore", log, log], timeout: 240_000 });
  console.log(JSON.stringify({ rc: r.status, seconds: Math.round((Date.now() - from) / 100) / 10, tail: r.status ? readFileSync(join(run, "launch.log"), "utf8").slice(-800) : "" }));
};
/** The process that is this device: its control socket lies in this task's own folder. */
const machines = (): number[] => readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((p) => { try { const c = readFileSync(`/proc/${p}/cmdline`, "utf8"); return /\/crosvm\0/.test(c.slice(0, 400)) && c.includes("\0run\0") && c.includes(`--socket=${run}/`) && c.includes(`/cvd-${n}/`); } catch { return false; } }).map(Number);

if (verb === "start") {
  if (!a.images || !a.host) throw new Error("--images and --host are needed");
  let carrier = "0"; try { carrier = readFileSync(tap, "utf8").trim(); } catch { /* a tap that is down cannot be read */ }
  if (existsSync(run) || carrier === "1" || await listens()) throw new Error(`instance ${n} is in use`);
  if (freeGB() < 35.5 || memGiB() < Number(a.memory) / 1024 + 12) throw new Error(`not enough room: ${freeGB().toFixed(1)} GB of disk, ${memGiB().toFixed(1)} GiB of memory`);
  mkdirSync(join(run, "tmp"), { recursive: true });
  const d = { host: a.host, images: a.images, memory: a["old-cpu"] ? "4096" : a.memory!, cpus: a.cpus!, oldCpu: a["old-cpu"]! };
  if (d.oldCpu) { mkdirSync(qemu); writeFileSync(join(qemu, "qemu-system-x86_64"), `#!${process.execPath}\nconst a = process.argv.slice(2), i = a.indexOf("-cpu"), q = "/usr/bin/qemu-system-x86_64"; if (i >= 0) a[i + 1] = ${JSON.stringify(["host", ...LATER.map((f) => `-${f}`)].join())}; process.execve(q, [q, ...a], process.env);\n`, { mode: 0o755 }); }
  writeFileSync(note, JSON.stringify({ ...d, startedAt: new Date().toISOString() }));
  launch(d);
} else if (verb === "cut") {
  if (noted().oldCpu) throw new Error("only a device with the CPU of this computer can be cut off");
  const d = noted(), all = machines();
  if (all.length) for (const p of all) process.kill(p, "SIGKILL");
  spawnSync(join(d.host, "bin/stop_cvd"), [], { env: env(d.host), stdio: "ignore", timeout: 60_000 });
  launch(d, false);
} else if (verb === "stop") {
  if (existsSync(note)) spawnSync(join(noted().host, "bin/stop_cvd"), [], { env: env(noted().host), encoding: "utf8", timeout: 120_000 });
  rmSync(run, { recursive: true, force: true });
  console.log(JSON.stringify({ stopped: n, removed: !existsSync(run) }));
} else if (verb === "adb") {
  const { host } = noted();
  if (!existsSync(join(run, "connected"))) { execFileSync(join(host, "bin/adb"), ["connect", `127.0.0.1:${port}`], { env: env(host), stdio: "ignore" }); }
  const r = spawnSync(join(host, "bin/adb"), ["-s", `127.0.0.1:${port}`, ...rest], { env: env(host), stdio: "inherit", timeout: 600_000 });
  process.exitCode = r.status ?? 1;
} else throw new Error("start, cut, stop or adb");
