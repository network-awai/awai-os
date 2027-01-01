#!/usr/bin/env node
/**
 * Which CPU library the model engine takes on a virtual device, and whether it answers (AWAI-5104). Start it once on a device
 * with AVX2 and once on one that was started with `device.mts start --old-cpu`.
 *
 *   node android/hataraku/check/cpu.mts --engine <out of engine/build-engine.mts> --model <Qwen3-0.6B-Q8_0.gguf> --adb "<command that runs adb>" --sdk <Android SDK> --java <JDK> --key <debug keystore> [--pictures folder] [--only text]
 *
 * It builds the app five times: as it is, without the fast library, with a broken one, with another library in its place, and
 * with the fast one in both places, so that nothing fits a CPU without AVX2. It removes the app and its data at the end.
 * Root for adb has to be switched on in the developer options once.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";

const { values: a } = parseArgs({ options: { engine: { type: "string" }, model: { type: "string" }, adb: { type: "string" }, sdk: { type: "string" }, java: { type: "string" }, key: { type: "string" }, pictures: { type: "string" }, only: { type: "string" } } });
for (const k of ["engine", "model", "adb", "sdk", "java", "key"] as const) if (!a[k]) throw new Error(`--${k} is needed`);
const here = import.meta.dirname, APP = "network.awai.hataraku", DATA = `/data/user_de/0/${APP}/files`, FILE = "Qwen3-0.6B-Q8_0.gguf", FAST = "libggml-cpu-fast.so", PLAIN = "libggml-cpu.so", [program, ...first] = a.adb!.split(" ");
const adb = (...w: string[]): string => execFileSync(program!, [...first, ...w], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 26, timeout: 120_000 }), sh = (c: string): string => adb("shell", `${c}; true`).trim();
const text = (dir: string, name: string): string => new RegExp(`name="${name}">([^<]*)<`).exec(readFileSync(join(here, `../res/${dir}/strings.xml`), "utf8"))![1]!;
const report = (): any => { const l = sh(`dumpsys activity service ${APP}/.ServerService`).split("\n").map((x) => x.trim()).find((x) => x.startsWith("{")); return l ? JSON.parse(l) : null; };

if (sh("getprop ro.hardware") !== "cutf_cvm") throw new Error("this check is for a virtual device (Cuttlefish) only");
if (sh("id -u") !== "0") { adb("root"); await wait(3000); adb("wait-for-device"); }
if (sh("id -u") !== "0") throw new Error("root for adb is switched off in the developer options");
const avx2 = sh("grep -m1 ^flags /proc/cpuinfo").split(/\s+/).includes("avx2"), stage = mkdtempSync(join(tmpdir(), "hataraku-cpu-"));
type Case = readonly [name: string, spoil: (lib: string) => void, log: string | null];
const NOT_LOADED = avx2 ? "plain CPU library: the fast one did not load" : "plain CPU library: this CPU has no AVX2";
const cases: readonly Case[] = [
  ["as it is", () => undefined, avx2 ? "fast CPU library (AVX2)" : NOT_LOADED],
  ["no fast library", (d) => rmSync(join(d, FAST)), NOT_LOADED],
  ["a broken fast library", (d) => writeFileSync(join(d, FAST), readFileSync(join(d, FAST)).subarray(0, 5000)), NOT_LOADED],
  ["another library in its place", (d) => copyFileSync(join(d, "libc++_shared.so"), join(d, FAST)), NOT_LOADED],
  ["the fast one in both places", (d) => copyFileSync(join(d, FAST), join(d, PLAIN)), avx2 ? "fast CPU library (AVX2)" : null],
];
let failed = 0;
try {
  for (const [name, spoil, expected] of cases) {
    if (a.only && !name.includes(a.only)) continue;
    const dir = join(stage, "engine"), apk = join(stage, "app.apk"); rmSync(dir, { recursive: true, force: true }); cpSync(a.engine!, dir, { recursive: true }); spoil(dir);
    const e = JSON.parse(readFileSync(join(dir, "engine.json"), "utf8")) as { libraries: Record<string, string> };
    for (const f of Object.keys(e.libraries)) try { e.libraries[f] = createHash("sha256").update(readFileSync(join(dir, f))).digest("hex"); } catch { delete e.libraries[f]; }
    writeFileSync(join(dir, "engine.json"), JSON.stringify(e));
    const built = spawnSync(process.execPath, ["--no-warnings", "--experimental-strip-types", join(here, "../build.mts"), "--engine", dir, "--out", apk, "--debug", "--sdk", a.sdk!, "--java", a.java!, "--key", a.key!], { encoding: "utf8" }); if (built.status) throw new Error(built.stderr.slice(-800));
    adb("install", "-r", apk); sh(`am force-stop ${APP}; logcat -c`);
    if (sh(`ls ${DATA}/models/${FILE} 2>/dev/null`) === "") { adb("push", a.model!, `/data/local/tmp/${FILE}`); sh(`mkdir -p ${DATA}/models; mv /data/local/tmp/${FILE} ${DATA}/models/; chown -R $(stat -c %u:%g /data/user_de/0/${APP}) ${DATA}; chmod 600 ${DATA}/models/${FILE}; restorecon -R ${DATA}`); }
    const from = Date.now(); let r: any = null;
    while (Date.now() - from < 90_000) { sh(`am start-foreground-service -n ${APP}/.ServerService`); await wait(1000); r = report(); if (r && !r.own.on) sh(`dumpsys activity service ${APP}/.ServerService own on`); if (r?.own.engine?.ready || r?.own.engine?.wrongCpu && r.own.engine.failed > 0) break; }
    const log = sh("logcat -d -v raw -s hataraku").split("\n").filter((l) => l.includes("CPU library")), engine = r?.own.engine;
    try {
      if (expected === null) {
        assert.ok(engine?.wrongCpu && !engine.ready, JSON.stringify(engine));
        for (const [dir, tag] of [["values-ja", "ja"], ["values", "en"]] as const) {
          sh(`input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard; cmd locale set-app-locales ${APP} --user 0 --locales ${tag}`); const words = text(dir, "p_cpu"); let seen = "";
          for (let i = 0; i < 10 && !seen.includes(words); i++) { /* The launcher sometimes stays in front. */ if (!seen.includes(`package="${APP}"`)) sh(`am start -n ${APP}/.MainActivity`); await wait(2000); seen = sh("uiautomator dump /data/local/tmp/ui.xml >/dev/null; cat /data/local/tmp/ui.xml; rm -f /data/local/tmp/ui.xml"); }
          if (a.pictures) { mkdirSync(a.pictures, { recursive: true }); writeFileSync(join(a.pictures, `wrong-cpu-${tag}.png`), execFileSync(program!, [...first, "exec-out", "screencap", "-p"], { maxBuffer: 1 << 26 })); }
          assert.ok(seen.includes(words), `the screen says it in ${tag}`); assert.ok(!seen.includes(text(dir, "p_engine")), "and only that"); sh("input keyevent KEYCODE_HOME");
        }
      } else {
        assert.ok(engine?.ready, JSON.stringify(engine)); assert.ok(log.length && log.every((l) => l.endsWith(expected)), log.join(" | "));
        const answer = sh(`curl -s -m 60 http://127.0.0.1:${r.own.door}/v1/chat/completions -d '{"messages":[{"role":"user","content":"What is the capital of Japan? One word."}],"max_tokens":16,"temperature":0,"chat_template_kwargs":{"enable_thinking":false}}'`); assert.match(answer, /Tokyo/);
      }
      console.log("ok  ", name, `${Math.round((Date.now() - from) / 1000)}s`, log[0] ?? "the screen says it");
    } catch (x) { failed++; console.log("FAIL", name, (x as Error).message.slice(0, 600), sh("logcat -d -v raw -s hataraku | tail -5")); }
  }
} finally { rmSync(stage, { recursive: true, force: true }); try { adb("uninstall", APP); } catch { /* not there */ } }
console.log(JSON.stringify({ avx2, only: a.only ?? null, failed })); process.exitCode = failed ? 1 : 0;
