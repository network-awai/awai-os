/**
 * What happens when a machine whose image brings the app along is switched on for the first time (AWAI-4961). It has to be tried with
 * an image: an app that is installed later is not "stopped", and its engine may be started like any program.
 *
 *   node android/hataraku/check/image.mts make --images <images of a Cuttlefish build> --host <its host tools> --erofs <folder with mkfs.erofs> --apk <build.mts> --model <file of the catalogue> --out <new folder>
 *   node android/hataraku/check/image.mts look --adb "<command that runs adb>"
 *
 * `make` changes nothing in the build. It needs Linux and about 5 GB, and no root. It makes a TEST IMAGE: nobody
 * signed it, and its verification is switched off. Never put it on a real machine. One with an unlocked bootloader would take it.
 * Start a virtual device with it that has never run, and `look`. Nobody presses anything on it before.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, openSync, closeSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";

const { values: a, positionals: [what] } = parseArgs({ allowPositionals: true, options: { images: { type: "string" }, host: { type: "string" }, erofs: { type: "string" }, apk: { type: "string" }, model: { type: "string" }, out: { type: "string" }, adb: { type: "string" } } });
const APP = "network.awai.hataraku", need = (k: keyof typeof a): string => { if (!a[k]) throw new Error(`--${k} is needed`); return a[k]; };

function make(): void {
  const images = resolve(need("images")), host = join(resolve(need("host")), "bin"), apk = resolve(need("apk")), model = resolve(need("model")), out = resolve(need("out")), erofs = resolve(need("erofs"));
  if (existsSync(out)) throw new Error(`${out} is there already`);
  const work = `${out}.work`, product = join(work, "product"), run = (p: string, ...x: string[]): string => execFileSync(p, x, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 26 });
  mkdirSync(out, { recursive: true }); mkdirSync(work);
  try {
    // The labels of SELinux stand in three partitions, and only the product partition is written again.
    const labels = (partition: string, file: string): string => { const d = join(work, partition); run(join(erofs, "fsck.erofs"), `--extract=${d}`, "--no-preserve", join(images, `${partition}.img`)); const t = readFileSync(join(d, file), "utf8"); if (partition !== "product") rmSync(d, { recursive: true }); return t; };
    writeFileSync(join(work, "labels"), [labels("system", "system/etc/selinux/plat_file_contexts"), labels("system_ext", "etc/selinux/system_ext_file_contexts"), labels("product", "etc/selinux/product_file_contexts")].join("\n"));
    // As a build of Android puts them there: folders 755, files 644, also the engine.
    const put = (from: string | Buffer, to: string): void => { const f = join(product, to); for (const d of [dirname(dirname(f)), dirname(f)]) { mkdirSync(d, { recursive: true }); chmodSync(d, 0o755); } if (typeof from === "string") copyFileSync(from, f, constants.COPYFILE_FICLONE); else writeFileSync(f, from); chmodSync(f, 0o644); };
    put(apk, "app/Hataraku/Hataraku.apk"); put(join(import.meta.dirname, "../image", `${APP}.xml`), `etc/sysconfig/${APP}.xml`); put(model, `etc/hataraku/models/${basename(model)}`);
    for (const f of run("unzip", "-Z1", apk).split("\n").filter((l) => /^lib\/[^/]+\/[^/]+\.so$/.test(l))) put(execFileSync("unzip", ["-p", apk, f], { maxBuffer: 1 << 28 }), `app/Hataraku/${f}`);
    run(join(erofs, "mkfs.erofs"), "-zlz4hc,9", "-T1230768000", "--all-root", "--mount-point=/product", `--file-contexts=${join(work, "labels")}`, join(out, "product.img"), product);
    run("cp", "--sparse=always", join(images, "super.img"), join(out, "super.img"));
    const group = /google_system_dynamic_partitions_a/.test(readFileSync(join(images, "super_empty.img"), "latin1")) ? "google_system_dynamic_partitions_a" : null; if (!group) throw new Error("this image has other partition groups than expected");
    run(join(host, "lpadd"), "--readonly", "--replace", join(out, "super.img"), "product_a", group, join(out, "product.img"));
    copyFileSync(join(images, "vbmeta.img"), join(out, "vbmeta.img"));
    // The product partition is no longer the signed one: "do not verify", as `fastboot --disable-verity --disable-verification` writes it.
    const v = openSync(join(out, "vbmeta.img"), "r+"); writeSync(v, Buffer.from([0, 0, 0, 3]), 0, 4, 120); closeSync(v);
    for (const f of readdirSync(images)) if (!f.endsWith(".lock") && !existsSync(join(out, f))) symlinkSync(join(images, f), join(out, f));
  } finally { rmSync(work, { recursive: true, force: true }); }
  console.log(`TEST IMAGE, its verification is switched off: never put it on a real machine. Start a virtual device with the images in ${out}`);
}

async function look(): Promise<void> {
  const [p, ...first] = need("adb").split(" "), sh = (script: string): string => { const o = spawnSync(p!, [...first, "shell", "sh"], { input: `${script}\n`, encoding: "utf8", timeout: 100_000 }); return o.stdout ?? ""; };
  const until = async <T>(name: string, f: () => T | null | false, sec: number): Promise<T> => { for (const end = Date.now() + sec * 1000; Date.now() < end; await wait(1000)) { const v = f(); if (v) return v; } throw new Error(`waited in vain for: ${name}`); };
  assert.equal(sh("getprop ro.hardware").trim(), "cutf_cvm", "this check is for a virtual device only");
  await until("the device", () => sh("getprop sys.boot_completed").trim() === "1", 180);
  assert.equal(sh(`pm path ${APP}`).trim(), "package:/product/app/Hataraku/Hataraku.apk", "the app has to come with the image, and no newer one may lie over it");
  assert.match(sh(`dumpsys package ${APP}`), /User 0:.* stopped=false /, "Android lets it hear that the power came on");
  const question = `curl -s -m 60 -w ' %{http_code}' http://127.0.0.1:18900/v1/chat/completions -d '{"messages":[{"role":"user","content":"What is the capital of Japan? One word."}],"max_tokens":16,"temperature":0,"chat_template_kwargs":{"enable_thinking":false}}'`;
  const answer = await until("an answer of the AI", () => { const t = sh(question); return / 200$/.test(t) && t; }, 180); assert.match(answer, /Tokyo/);
  const sec = Math.round(Number(sh("cat /proc/uptime").split(" ")[0]));
  const r = JSON.parse(sh(`dumpsys activity service ${APP}/.ServerService`).split("\n").map((l) => l.trim()).find((l) => l.startsWith("{"))!) as { lending: { run: string; line: boolean; unit: string }; network: { on: boolean }; own: { on: boolean; engine: { failed: number } } };
  assert.deepEqual({ own: r.own.on, failed: r.own.engine.failed, lending: r.lending.run, line: r.lending.line, network: r.network.on }, { own: true, failed: 0, lending: "new", line: false, network: false }, "it answers this machine, and lends nothing and opens nothing before the owner agrees");
  console.log(JSON.stringify({ answeredWithinSecondsAfterPowerOn: sec, answer: (JSON.parse(answer.replace(/ 200$/, "")) as { choices: { message: { content: string } }[] }).choices[0]!.message.content, lending: "not before the owner agrees" }));
}

if (what === "make") make(); else if (what === "look") await look(); else throw new Error("make or look");
