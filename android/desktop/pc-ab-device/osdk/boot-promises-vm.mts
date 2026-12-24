// The boot promises of the PC image, tried in a VM on gad (AWAI-3612, 4296, 3065, 4308, 4316).
//
// Every case starts from the factory image as it is shipped, in QEMU with OVMF Secure Boot and a TPM of its own. The
// product's own keys are never used: a case changes bytes, or signs with a key made for this run and thrown away.
//
//   node host-ops.mts plan boot-promises-vm -- --work <new folder> --image <factory.raw.zst> --sha256 <digest of the raw>
//   node host-ops.mts run  boot-promises-vm --receipt <digest> -- <the same> [--only case,case] [--seconds n]
//
// Runs on gad as root: two VMs at most, no network, everything in --work. `result.json` holds what each case showed.
// A pass here is a pass in a VM. It says nothing about the TPM, the firmware or the disk of a real PC.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const SECTOR = 512;
/** First sectors of the factory layout (composition-summary.json of the image). */
export const AT = { esp: 2048, super: 264192, misc: 25430016, metadata: 25563136, bootA: 26349568, bootB: 26611712, vbmetaA: 26873856, vbmetaB: 26875904, userdata: 26877952 } as const;
const MIB = 1 << 20, VBMETA_BYTES = 65536;

export interface Seen {
  /** What the serial line said, without the kernel's own lines. */
  serial: string;
  /** Seconds until the loader handed over to the kernel; null when it never did. */
  kernelAt: number | null;
  /** Seconds until the first setup screen; null when it never came. */
  pictureAt: number | null;
}

/** What the loader decided, read from the serial line. */
export function verdict(s: Seen): "android" | "kernel-only" | "refused-by-loader" | "refused-by-firmware" | "silent" {
  if (s.kernelAt !== null) return s.pictureAt !== null ? "android" : "kernel-only";
  if (/AWAI_EFI_/.test(s.serial)) return "refused-by-loader";
  return /Access Denied|Security Violation/.test(s.serial) ? "refused-by-firmware" : "silent";
}

/** The first block of a logical partition inside super, in bytes from the start of super (liblp metadata v10). */
export function logicalStart(sup: Buffer, name: string): number | null {
  const h = 12288; // geometry 4096 + its copy 4096, after the reserved 4096
  if (sup.readUInt32LE(h) !== 0x414c5030) throw new Error("no logical partition metadata");
  const tables = h + sup.readUInt32LE(h + 8);
  const table = (n: number) => ({ off: tables + sup.readUInt32LE(h + 80 + 12 * n), count: sup.readUInt32LE(h + 84 + 12 * n), size: sup.readUInt32LE(h + 88 + 12 * n) });
  const parts = table(0), extents = table(1);
  for (let i = 0; i < parts.count; i++) {
    const p = parts.off + i * parts.size;
    if (sup.toString("latin1", p, p + 36).replace(/\0.*$/s, "") !== name) continue;
    if (sup.readUInt32LE(p + 44) === 0) return null;
    const e = extents.off + sup.readUInt32LE(p + 40) * extents.size;
    return Number(sup.readBigUInt64LE(e + 12)) * SECTOR;
  }
  return null;
}

/** Where the TPM's saved state holds an NV index of eight bytes with this value: its length, then the value, high byte first. */
export function counterPlaces(state: Buffer, value: number): number[] {
  const want = Buffer.alloc(12), out: number[] = [];
  want.writeUInt32BE(8); want.writeBigUInt64BE(BigInt(value), 4);
  for (let at = state.indexOf(want); at >= 0; at = state.indexOf(want, at + 1)) out.push(at + 4);
  return out;
}

/** The bootloader message that asks for a reset, as Android's Settings writes it. */
export function resetRequest(): Buffer {
  const b = Buffer.alloc(2048);
  b.write("boot-recovery", 0, "latin1");
  b.write("recovery\n--wipe_data\n--reason=MasterClearConfirm\n", 64, "latin1");
  return b;
}

/** f2fs and ext4 name themselves near the start; an encrypted volume has neither. */
export function plainFilesystem(head: Buffer): "f2fs" | "ext4" | null {
  if (head.readUInt32LE(1024) === 0xf2f52010) return "f2fs";
  return head.readUInt16LE(1024 + 56) === 0xef53 ? "ext4" : null;
}

// ---- on gad ----------------------------------------------------------------------------------------------------------

const AGENT = "/home/gad/github/workspaces/codex/awai-3064-mainline-real-build/.agent-output";
const SWTPM = `${AGENT}/awai-3612-gbl-normal-backend.owgjkj2A/swtpm-deps/tools`;
const VARS_TOOL = `${AGENT}/awai-3612-boot-console.fcHG9kae/same-profile-vm/tooling/tool`;
const AVBTOOL = "/home/gad/awai-desktop-e0b6e768/src/external/avb/avbtool.py";
const CERTS = "/home/gad/github/workspaces/claude/awai-4316-uefi-enroll/dbv2/keys/certs";
const ENV = { ...process.env, PATH: `${SWTPM}/usr/bin:${process.env.PATH ?? ""}`, LD_LIBRARY_PATH: `${SWTPM}/usr/lib/x86_64-linux-gnu:${SWTPM}/usr/lib/x86_64-linux-gnu/swtpm` };

function must(argv: string[], env: NodeJS.ProcessEnv = process.env): string {
  const r = spawnSync(argv[0]!, argv.slice(1), { env, maxBuffer: 64 * MIB });
  if (r.status !== 0) throw new Error(`${argv.slice(0, 3).join(" ")}: ${r.stderr?.toString().slice(-400)}`);
  return r.stdout.toString("utf8");
}
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** Reads and writes the VM's disk while it is off, through the overlay. */
const readDisk = (disk: string, sector: number, bytes: number, tmp = `${disk}.part`): Buffer => {
  const skip = (sector * SECTOR) / 65536;
  must(["qemu-img", "dd", "-U", "-f", "qcow2", "-O", "raw", `if=${disk}`, `of=${tmp}`, "bs=65536", `skip=${skip}`, `count=${skip + Math.ceil(bytes / 65536)}`]);
  const b = readFileSync(tmp); rmSync(tmp);
  // its count starts at the beginning of the disk, and the skipped part is not in the file
  if (b.length < bytes) throw new Error(`${b.length} of ${bytes} bytes read from ${disk}`);
  return b.subarray(0, bytes);
};
const writeDisk = (disk: string, byte: number, data: Buffer) => {
  const tmp = `${disk}.part`; writeFileSync(tmp, data);
  must(["qemu-io", "-f", "qcow2", "-c", `write -q -s ${tmp} ${byte} ${data.length}`, disk]); rmSync(tmp);
};

async function qmp(socket: string, commands: object[]): Promise<void> {
  await new Promise<void>((done) => {
    const c = connect(socket), queue = [{ execute: "qmp_capabilities" }, ...commands];
    const end = () => { c.destroy(); done(); };
    c.setTimeout(10_000, end); c.on("error", end); c.on("close", () => done());
    let text = "";
    c.on("data", (d) => {
      text += d;
      for (let nl = text.indexOf("\n"); nl >= 0; nl = text.indexOf("\n")) {
        const line = JSON.parse(text.slice(0, nl)); text = text.slice(nl + 1);
        if (!("QMP" in line) && !("return" in line) && !("error" in line)) continue;
        const next = queue.shift();
        if (!next) return end();
        c.write(JSON.stringify(next) + "\n");
      }
    });
  });
}

// The vendor policy knows the graphics card only at the 7735HS's own PCI path 08.1/05:00.0; elsewhere SurfaceFlinger dies
// (AWAI-4332, VM_STEP in fleet-ops.mts). Four root ports give the second one bus number 5.
const GPU = [["rp1", "0x2.0x0,multifunction=on"], ["rp2", "0x2.0x1"], ["rp3", "0x2.0x2"], ["rp4", "0x8.0x0,multifunction=on"], ["rp5", "0x8.0x1"]]
  .flatMap(([id, addr], i) => ["-device", `pcie-root-port,id=${id},bus=pcie.0,addr=${addr},chassis=${i + 1}`])
  .concat(["-device", "virtio-vga-gl,bus=rp5,addr=0x0", "-display", "egl-headless,rendernode=/dev/dri/renderD128"]);

interface Screen { width: number; height: number; rgb: Buffer }

/** One picture over VNC (RFB 3.8, raw pixels). QEMU's own screendump has no surface once Android draws through the GPU. */
function screen(socket: string): Promise<Screen | null> {
  return new Promise((done) => {
    const c = connect(socket); let have = Buffer.alloc(0), want = 12, step = 0, size = { width: 0, height: 0 }, rects = 0, out = Buffer.alloc(0), rect = { x: 0, y: 0, w: 0, h: 0 };
    const end = (r: Screen | null) => { c.destroy(); done(r); };
    c.setTimeout(8_000, () => end(null)); c.on("error", () => end(null)); c.on("close", () => done(null));
    c.on("data", (d) => {
      have = Buffer.concat([have, d]);
      while (have.length >= want) {
        const b = have.subarray(0, want); have = have.subarray(want);
        if (step === 0) { c.write("RFB 003.008\n"); [step, want] = [1, 1]; }
        else if (step === 1) [step, want] = [2, b[0]!];
        else if (step === 2) { c.write(Buffer.from([1])); [step, want] = [3, 4]; }
        else if (step === 3) { c.write(Buffer.from([1])); [step, want] = [4, 24]; }
        else if (step === 4) { size = { width: b.readUInt16BE(0), height: b.readUInt16BE(2) }; out = Buffer.alloc(size.width * size.height * 3); [step, want] = [5, b.readUInt32BE(20)]; if (want === 0) return end(null); }
        else if (step === 5) {
          const ask = Buffer.alloc(10); ask[0] = 3; ask.writeUInt16BE(size.width, 6); ask.writeUInt16BE(size.height, 8);
          // 32 bits a pixel, blue first; raw encoding only; then the whole screen
          c.write(Buffer.concat([Buffer.from([0, 0, 0, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0]), Buffer.from([2, 0, 0, 1, 0, 0, 0, 0]), ask])); [step, want] = [6, 4];
        } else if (step === 6) { if (b[0] !== 0) return end(null); rects = b.readUInt16BE(2); [step, want] = [7, 12]; }
        else if (step === 7) { rect = { x: b.readUInt16BE(0), y: b.readUInt16BE(2), w: b.readUInt16BE(4), h: b.readUInt16BE(6) }; [step, want] = [8, rect.w * rect.h * 4]; }
        else {
          for (let y = 0; y < rect.h; y++) for (let x = 0; x < rect.w; x++) { const i = (y * rect.w + x) * 4, o = ((rect.y + y) * size.width + rect.x + x) * 3; out[o] = b[i + 2]!; out[o + 1] = b[i + 1]!; out[o + 2] = b[i]!; }
          if (--rects === 0) return end({ ...size, rgb: out });
          [step, want] = [7, 12];
        }
      }
    });
  });
}

function png({ width, height, rgb }: Screen): Buffer {
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type, "latin1"), data]), len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  const rows = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) rgb.copy(rows, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

interface Machine { dir: string; disk: string; vars: string; tpm: string }

/** One start of the VM. Ends at `seconds`, or when the guest resets (-no-reboot). */
async function boot(m: Machine, name: string, seconds: number, pictures: boolean): Promise<Seen & { ended: "time" | "reset"; seconds: number; screens: Array<{ at: number; file: string; colours: number }> }> {
  const at = (f: string) => join(m.dir, f), serial = at(`${name}.serial.log`);
  for (const f of ["tpm.sock", "qmp.sock", "vnc.sock"]) rmSync(at(f), { force: true });
  must(["swtpm", "socket", "--tpm2", "--tpmstate", `dir=${m.tpm}`, "--ctrl", `type=unixio,path=${at("tpm.sock")}`, "--pid", `file=${at("tpm.pid")}`, "--daemon"], ENV);
  const q: ChildProcess = spawn("qemu-system-x86_64", ["-nodefaults", "-machine", "q35,accel=kvm,smm=on", "-cpu", "host", "-smp", "4", "-m", "6144",
    "-global", "driver=cfi.pflash01,property=secure,value=on",
    "-drive", "if=pflash,format=raw,unit=0,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.secboot.fd", "-drive", `if=pflash,format=raw,unit=1,file=${m.vars}`,
    "-drive", `if=none,id=disk,format=qcow2,file=${m.disk}`, "-device", "nvme,id=awai,serial=LAB-PRODUCT,addr=0x6,bootindex=1", "-device", "nvme-ns,drive=disk,bus=awai,nsid=1,eui64=0x9c84c9aa4d619cbf",
    "-object", "rng-random,id=rnd,filename=/dev/urandom", "-device", "virtio-rng-pci,rng=rnd", ...GPU, "-smbios", "type=1,uuid=E17C4588-8669-66FC-1CAF-0C47A9609CBF",
    "-chardev", `socket,id=ctpm,path=${at("tpm.sock")}`, "-tpmdev", "emulator,id=tpm0,chardev=ctpm", "-device", "tpm-tis,tpmdev=tpm0",
    "-vnc", `unix:${at("vnc.sock")}`, "-no-reboot", "-serial", `file:${serial}`, "-qmp", `unix:${at("qmp.sock")},server=on,wait=off`],
  { env: ENV, stdio: ["ignore", "ignore", openSync(at(`${name}.qemu.log`), "w")] });
  const t0 = Date.now(), s = () => (Date.now() - t0) / 1000, screens: Array<{ at: number; file: string; colours: number }> = [];
  let kernelAt: number | null = null, ended: "time" | "reset" = "time", next = 0;
  const text = () => (existsSync(serial) ? readFileSync(serial, "utf8").replace(/\r/g, "") : "");
  while (s() < seconds) {
    if (q.exitCode !== null) { ended = "reset"; break; }
    if (kernelAt === null && /Booting kernel/.test(text())) kernelAt = Math.round(s() * 10) / 10;
    if (pictures && kernelAt !== null && s() >= next) {
      const when = Math.round(s()), file = at(`${name}.${String(when).padStart(3, "0")}.png`), seen = await screen(at("vnc.sock"));
      if (seen) { writeFileSync(file, png(seen)); screens.push({ at: when, file, colours: colours(seen.rgb) }); }
      next = s() + 3;
    }
    await sleep(250);
  }
  const took = Math.round(s() * 10) / 10;
  // the power is cut, as when somebody pulls the plug; ACPI would let Android write first
  if (q.exitCode === null) { await qmp(at("qmp.sock"), [{ execute: "quit" }]); await sleep(1500); if (q.exitCode === null) q.kill("SIGKILL"); }
  spawnSync("swtpm_ioctl", ["--unix", at("tpm.sock"), "-s"], { env: ENV });
  await sleep(500);
  return { serial: text(), kernelAt, pictureAt: firstPicture(screens), ended, seconds: took, screens };
}

/** How many colours a screen has. The console has a handful, the start animation about 180, the first setup screen 3,384 (RC 147). */
export function colours(rgb: Buffer): number {
  const seen = new Set<number>();
  for (let i = 0; i + 2 < rgb.length; i += 3) seen.add(rgb.readUIntBE(i, 3));
  return seen.size;
}
export const firstPicture = (screens: Array<{ at: number; colours: number }>, enough = 1000): number | null => screens.find((x) => x.colours >= enough)?.at ?? null;

const lines = (serial: string) => serial.split("\n").filter((l) => /AWAI_EFI_(REFUSED|SECURE_BOOT|TPM2_NV|BOOT_PROVIDERS)|AVB |Boot mode|Booting kernel|Fatal|panicked|Err\(|Error|Denied|Violation|BdsDxe/.test(l)).map((l) => l.slice(0, 200)).slice(0, 14);

/** The keys Android made for the encrypted volume, read from the metadata partition while the VM is off. */
function dataFacts(m: Machine) {
  const head = readDisk(m.disk, AT.userdata, 65536), meta = join(m.dir, "metadata.img");
  writeFileSync(meta, readDisk(m.disk, AT.metadata, 64 * MIB));
  const kind = plainFilesystem(readFileSync(meta).subarray(0, 65536));
  const key = kind === "ext4" ? spawnSync("debugfs", ["-R", "cat /vold/metadata_encryption/key/encrypted_key", meta]).stdout : Buffer.alloc(0);
  rmSync(meta);
  return { userdataNamesItself: plainFilesystem(head), userdataHead: sha(head), metadataFilesystem: kind, keyBytes: key.length, keySha256: key.length ? sha(key) : null };
}

async function main(argv: string[]): Promise<number> {
  const flag = (n: string) => { const i = argv.indexOf(n); return i < 0 ? undefined : argv[i + 1]; };
  const work = flag("--work") ?? "", image = flag("--image") ?? "", want = flag("--sha256") ?? "", only = flag("--only")?.split(","), seconds = Number(flag("--seconds") ?? 150);
  if (!/^\/home\/gad\/github\/workspaces\/claude\/[\w.-]+$/.test(work) || !/^[0-9a-f]{64}$/.test(want) || !(seconds >= 30 && seconds <= 600)) throw new Error("usage: --work /home/gad/github/workspaces/claude/<new folder> --image <raw.zst> --sha256 <64 hex> [--only a,b] [--seconds 30..600]");
  const at = (f: string) => join(work, f);
  const free = Number(must(["df", "-B1", "--output=avail", "/home/gad"]).split("\n")[1]) / 2 ** 30;
  if (free < 40) throw new Error(`${free.toFixed(0)} GiB free on gad; this needs 40 before it starts`);
  mkdirSync(work, { recursive: true });
  if (!existsSync(at("base.raw"))) {
    must(["zstd", "-dq", "--sparse", image, "-o", at("base.raw.new")]);
    const got = must(["sha256sum", at("base.raw.new")]).slice(0, 64);
    if (got !== want) throw new Error(`the image is ${got}`);
    must(["mv", at("base.raw.new"), at("base.raw")]);
  }
  if (!existsSync(at("vars.fd"))) {
    const g = "1cb716c7-5bd2-4c57-893e-90c1432038ec";
    must([`${VARS_TOOL}/usr/bin/virt-fw-vars`, "--input", "/usr/share/OVMF/OVMF_VARS_4M.fd", "--output", at("vars.fd"), "--set-pk", g, `${CERTS}/7735hs-PK-v1.pem`, "--add-kek", g, `${CERTS}/7735hs-KEK-v1.pem`,
      ...readdirSync(CERTS).filter((f) => /-db-v\d\.pem$/.test(f)).flatMap((f) => ["--add-db", g, `${CERTS}/${f}`]), "--secure-boot"], { ...process.env, PYTHONPATH: `${VARS_TOOL}/usr/lib/python3/dist-packages` });
  }
  const machine = (name: string, from?: Machine): Machine => {
    const dir = at(name); rmSync(dir, { recursive: true, force: true }); mkdirSync(join(dir, "tpm"), { recursive: true });
    const m = { dir, disk: join(dir, "disk.qcow2"), vars: join(dir, "vars.fd"), tpm: join(dir, "tpm") };
    must(["qemu-img", "create", "-q", "-f", "qcow2", "-F", from ? "qcow2" : "raw", "-b", from?.disk ?? at("base.raw"), m.disk]);
    copyFileSync(from?.vars ?? at("vars.fd"), m.vars);
    if (from) cpSync(from.tpm, m.tpm, { recursive: true });
    return m;
  };
  const results: Record<string, unknown> = existsSync(at("result.json")) ? JSON.parse(readFileSync(at("result.json"), "utf8")) : {};
  const keep = (name: string, r: unknown) => { results[name] = r; writeFileSync(at("result.json"), JSON.stringify(results, null, 1)); console.log(JSON.stringify({ [name]: r })); };
  const told = (s: Awaited<ReturnType<typeof boot>>) => ({ verdict: verdict(s), kernelAt: s.kernelAt, pictureAt: s.pictureAt, ended: s.ended, seconds: s.seconds, lines: lines(s.serial), screens: s.screens.map((x) => [x.at, x.colours]) });

  // The unit as it leaves the factory: empty TPM, first start, then a second start after the power was cut.
  const unit: Machine = existsSync(at("unit/done")) ? { dir: at("unit"), disk: at("unit/disk.qcow2"), vars: at("unit/vars.fd"), tpm: at("unit/tpm") } : machine("unit");
  if (!existsSync(at("unit/done"))) {
    const before = dataFacts(unit), first = await boot(unit, "first", seconds, true), afterFirst = dataFacts(unit);
    keep("first-start", { ...told(first), dataBefore: before, dataAfter: afterFirst });
    if (first.kernelAt === null) return 1;
    writeFileSync(at("unit/done"), "");
  }

  const vbmeta = readDisk(unit.disk, AT.vbmetaA, VBMETA_BYTES), flip = (b: Buffer, i: number) => { const c = Buffer.from(b); c[i]! ^= 0xff; return c; };
  const both = (m: Machine, a: number, b: number, data: Buffer) => { for (const s of [a, b]) writeDisk(m.disk, s * SECTOR, data); };
  const bootHead = readDisk(unit.disk, AT.bootA, 4 * MIB), superHead = readDisk(unit.disk, AT.super, MIB);
  const esp = readDisk(unit.disk, AT.esp, 128 * MIB);
  /** Changes one byte in the code of every loader on the ESP. */
  const changeLoader = (m: Machine, by: number) => {
    let n = 0;
    for (let i = esp.indexOf("MZ"); i >= 0; i = esp.indexOf("MZ", i + 4096)) {
      if (i % 512 || esp.toString("latin1", i + esp.readUInt32LE(i + 60), i + esp.readUInt32LE(i + 60) + 4) !== "PE\0\0") continue;
      const p = Math.floor((i + 0x20000) / 512) * 512, block = Buffer.from(esp.subarray(p, p + 512)); block[17]! ^= by;
      writeDisk(m.disk, AT.esp * SECTOR + p, block); n++;
    }
    if (n === 0) throw new Error("no loader found on the ESP");
  };
  const counter = (m: Machine, from: number, to: number) => {
    const file = join(m.tpm, "tpm2-00.permall"), state = readFileSync(file), places = counterPlaces(state, from);
    if (places.length !== 1) throw new Error(`the TPM holds ${places.length} counters with ${from}`);
    for (const p of places) state.writeBigUInt64BE(BigInt(to), p);
    writeFileSync(file, state); return places.length;
  };
  const cases: Record<string, { how: string; prepare: (m: Machine) => unknown; seconds?: number }> = {
    "second-start": { how: "nothing changed; power cut after the first start", prepare: () => dataFacts(unit), seconds },
    "same-bytes": { how: "control: every place the other cases change is written again with its own bytes", prepare: (m) => { both(m, AT.vbmetaA, AT.vbmetaB, vbmeta); both(m, AT.bootA, AT.bootB, bootHead); changeLoader(m, 0); return { counters: counter(m, 5, 5) }; } },
    "wrong-key": { how: "both vbmeta signed with a key made for this run, same contents", prepare: (m) => {
      const orig = join(m.dir, "vbmeta.orig"), key = join(m.dir, "throwaway.pem"), out = join(m.dir, "vbmeta.new");
      writeFileSync(orig, vbmeta); must(["openssl", "genrsa", "-out", key, "4096"]);
      must(["python3", AVBTOOL, "make_vbmeta_image", "--output", out, "--algorithm", "SHA256_RSA4096", "--key", key, "--rollback_index", "5", "--include_descriptors_from_image", orig, "--padding_size", "4096"]);
      const b = Buffer.alloc(VBMETA_BYTES); readFileSync(out).copy(b); both(m, AT.vbmetaA, AT.vbmetaB, b); rmSync(key);
      return { info: must(["python3", AVBTOOL, "info_image", "--image", out]).split("\n").filter((l) => /Public key|Rollback Index:|Algorithm/.test(l)) };
    } },
    "changed-vbmeta": { how: "one byte of both vbmeta changed", prepare: (m) => both(m, AT.vbmetaA, AT.vbmetaB, flip(vbmeta, 4096)) },
    "changed-kernel": { how: "one byte of the kernel changed in both slots", prepare: (m) => both(m, AT.bootA, AT.bootB, flip(bootHead, 2 * MIB)) },
    "changed-system": { how: "the first 32 MiB of system_a overwritten, more than the image's error correction can repair", prepare: (m) => {
      const p = logicalStart(superHead, "system_a"); if (p === null) throw new Error("no system_a in super");
      for (let i = 0; i < 8; i++) writeDisk(m.disk, AT.super * SECTOR + p + i * 4 * MIB, randomBytes(4 * MIB));
    }, seconds },
    "system-one-byte": { how: "one byte of system_a and vendor_a changed; dm-verity may repair it from the parity in the image", prepare: (m) => {
      const places = ["system_a", "vendor_a"].map((n) => logicalStart(superHead, n)).filter((x): x is number => x !== null);
      if (places.length === 0) throw new Error("no system_a in super");
      for (const p of places) writeDisk(m.disk, AT.super * SECTOR + p, flip(readDisk(m.disk, AT.super + p / SECTOR, 65536), 1024 + 5));
      return { places };
    }, seconds },
    "older-image": { how: "the TPM already accepted rollback index 6; the image has 5", prepare: (m) => ({ counters: counter(m, 5, 6) }) },
    "counter-below-floor": { how: "the TPM holds index 4, below the floor of 5 the loader was built with", prepare: (m) => ({ counters: counter(m, 5, 4) }) },
    "changed-loader": { how: "one byte of the loader changed on the ESP, Secure Boot on", prepare: (m) => changeLoader(m, 0xff) },
    "reset-request": { how: "misc asks for recovery with --wipe_data, as Settings writes it", prepare: (m) => writeDisk(m.disk, AT.misc * SECTOR, resetRequest()) },
  };
  const names = Object.keys(cases).filter((n) => !only || only.includes(n));
  const run = async (name: string) => {
    const c = cases[name]!, m = machine(name, unit);
    try {
      const prepared = c.prepare(m), s = await boot(m, "boot", c.seconds ?? 75, true);
      const r: Record<string, unknown> = { how: c.how, prepared, ...told(s) };
      if (name === "second-start") r.dataAfter = dataFacts(m);
      if (name === "reset-request") {
        const again = await boot(m, "again", 60, false); r.again = told(again);
        writeDisk(m.disk, AT.misc * SECTOR, Buffer.alloc(2048)); r.afterClearing = told(await boot(m, "cleared", 60, false));
      }
      keep(name, r);
    } catch (e) { keep(name, { how: c.how, error: (e as Error).message }); }
    finally { rmSync(m.disk, { force: true }); }
  };
  // two at a time
  const queue = [...names];
  await Promise.all([0, 1].map(async () => { for (let n = queue.shift(); n; n = queue.shift()) await run(n); }));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
