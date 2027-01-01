// Host-side image, UKI, staging and OTA builders for fleet-ops.mts (AWAI-4377, Batch 3 of AWAI-4374).
//
// Replaces 17 host-side .sh scripts under android/desktop with gated OSDK fleet-ops operations.
// Every step runs as a fixed Python program via HOSTED_PROGRAM (transient systemd unit on gad, no shell),
// validates all arguments on both TypeScript and Python sides, and records SHA-256 digests of all outputs.
// Product signing stays outside: no operation here signs with any product key or touches a real device disk.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(HERE, "..", "..");
const ANDROID = path.resolve(DESKTOP, "..");

export const BUILDER_OPERATION_KINDS = [
  "build-derived-images",
  "compose-rc-factory",
  "compose-fleet-factory",
  "make-tf-disk",
  "build-uefi-keys-uki",
  "build-misc-recovery",
  "stage-brave-apk",
  "stage-setupwizard-apk",
  "ab-packaging-check",
  "ota-reference-build",
  "create-persistence-images",
  "collect-ota-readback",
  "apply-source-patches",
  "relocate-userdata",
] as const;

export type BuilderKind = (typeof BUILDER_OPERATION_KINDS)[number];

export const COMPOSE_RC_DEFAULTS = {
  v4: "/home/gad/github/workspaces/codex/awai-3064-mainline-real-build/.agent-output/factory-full-v4-1796368467",
  rec: "/home/gad/github/workspaces/claude/awai-3612-v2-transition.1F6zGgHW/recovery",
};

export const UEFI_KEYS_UKI_BASE_DEFAULT = "/home/gad/github/workspaces/claude/awai-4312-6600h";

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** Pack a fixed list of repo files into a base64 + SHA-256 map (either from a git rev or the working tree). */
export function loadRepoFiles(relPaths: readonly string[], rev?: string): { files: Record<string, string>; filesSha256: Record<string, string> } {
  const files: Record<string, string> = {};
  const filesSha256: Record<string, string> = {};
  const top = rev ? execFileSync("git", ["-C", HERE, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim() : "";
  for (const rel of relPaths) {
    const data = rev
      ? execFileSync("git", ["-C", top, "show", `${rev}:${rel}`], { maxBuffer: 64 * 1024 * 1024 })
      : readFileSync(path.join(ANDROID, "..", rel));
    files[rel] = data.toString("base64");
    filesSha256[rel] = sha256(data);
  }
  return { files, filesSha256 };
}

/** Shared Python helper: decode base64 file map, verify SHA-256 of every file, and write under dest. */
const UNPACK_FILES_PY = String.raw`
def unpack_files(dest, files_b64, files_sha):
    for rel, b64 in files_b64.items():
        if rel.startswith("/") or ".." in rel.split("/"):
            raise ValueError("unsafe relative path: " + rel)
        raw = base64.b64decode(b64)
        if hashlib.sha256(raw).hexdigest() != files_sha[rel]:
            raise ValueError("digest mismatch for " + rel)
        target = os.path.join(dest, rel)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "wb") as f:
            f.write(raw)
`;

const SHA256_FILE_PY = String.raw`
def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        while True:
            c = f.read(8 << 20)
            if not c:
                return h.hexdigest()
            h.update(c)
`;

const VALIDATE_HOST_PATH_PY = String.raw`
def check_host_path(p, name, allow_any=False):
    if not isinstance(p, str) or not p.startswith("/") or ".." in p.split("/"):
        raise ValueError("invalid path for " + name)
    if not allow_any and not re.fullmatch(r"/home/gad/github/workspaces/[A-Za-z0-9._/-]+", p):
        raise ValueError("path outside workspaces for " + name)
    return p
`;

// ----------------------------------------------------------------------------- 1. build-derived-images

/**
 * build-derived-images step (as root): replaces android/desktop/derived-image/build-images.sh (AWAI-3067).
 * Mounts pinned erofs base system.img and vendor.img read-only, adds AwaiHome and AwaiStore under
 * /system/product/app with security.selinux xattrs, appends vendor.hwc.drm.primary_display=DP-1,
 * rebuilds erofs images with base UUIDs and fixed timestamp, diffs the mounted trees, and records SHA-256s.
 */
export const BUILD_DERIVED_IMAGES_STEP = String.raw`
import hashlib, json, os, re, shutil, stat, subprocess, sys
a = json.load(open(sys.argv[1])); result = sys.argv[2]
w = a["workdir"]
` + SHA256_FILE_PY + VALIDATE_HOST_PATH_PY + String.raw`
SYSTEM_PIN = "4c95555125385e1091183d4d8a8b4bdbd8c2a83b34ab56c4a180d9142588ae56"
VENDOR_PIN = "de90b3edef88f547e2eab90821764a9eee8c1f528da622284220544d6235b2ca"
APPS = [("AwaiHome", "home-v15.apk"), ("AwaiStore", "store-v15.apk")]
COPY_FILES = ["kernel", "ramdisk-all-combined.img", "system_dlkm.img", "vendor_dlkm.img", "firmware.img"]
LABEL = "u:object_r:system_file:s0"

def tree_entry(root, rel):
    p = os.path.join(root, rel) if rel else root
    st = os.lstat(p)
    xattrs = {}
    if hasattr(os, "listxattr"):
        for name in sorted(os.listxattr(p, follow_symlinks=False)):
            xattrs[name] = os.getxattr(p, name, follow_symlinks=False).hex()
    item = {"mode": oct(st.st_mode), "uid": st.st_uid, "gid": st.st_gid, "xattrs": xattrs}
    if stat.S_ISLNK(st.st_mode):
        item["link"] = os.readlink(p)
    elif stat.S_ISREG(st.st_mode):
        item["sha256"] = sha256_file(p)
    elif stat.S_ISCHR(st.st_mode) or stat.S_ISBLK(st.st_mode):
        item["rdev"] = st.st_rdev
    return item

def compare_trees(old_root, new_root):
    def walk(root):
        items = {"": tree_entry(root, "")}
        for dp, dns, fns in os.walk(root):
            for n in dns + fns:
                rel = os.path.relpath(os.path.join(dp, n), root)
                items[rel] = tree_entry(root, rel)
        return items
    old, new = walk(old_root), walk(new_root)
    changed = sorted(p for p in set(old) & set(new) if old[p] != new[p])
    return {
        "entriesBase": len(old), "entriesDerived": len(new),
        "added": sorted(set(new) - set(old)), "removed": sorted(set(old) - set(new)),
        "changed": changed,
        "changedDetail": {p: {k: [old[p].get(k), new[p].get(k)] for k in set(old[p]) | set(new[p]) if old[p].get(k) != new[p].get(k)} for p in changed},
    }

def run(argv):
    return subprocess.run(argv, check=True, capture_output=True, text=True).stdout

allow_any = bool(a.get("testMode"))
mounted = []
work = os.path.join(w, "derived-work")
out = a.get("out") or os.path.join(w, "out")
ok, error, sums, diffs = False, None, {}, {}
try:
    base = check_host_path(a["base"], "base", allow_any)
    apks = check_host_path(a["apks"], "apks", allow_any)
    out = check_host_path(out, "out", allow_any)
    if not allow_any and os.geteuid() != 0:
        raise RuntimeError("run as root (ownership and security.* xattrs)")
    if os.path.exists(out) or os.path.islink(out):
        raise RuntimeError("output exists: " + out)
    for tool in ("mkfs.erofs", "dump.erofs", "setfattr", "getfattr"):
        if not shutil.which(tool):
            raise RuntimeError("missing tool: " + tool)
    sys_pin = a.get("systemPin", SYSTEM_PIN) if allow_any else SYSTEM_PIN
    ven_pin = a.get("vendorPin", VENDOR_PIN) if allow_any else VENDOR_PIN
    if sha256_file(os.path.join(base, "system.img")) != sys_pin:
        raise RuntimeError("pin mismatch: system.img")
    if sha256_file(os.path.join(base, "vendor.img")) != ven_pin:
        raise RuntimeError("pin mismatch: vendor.img")
    for _, apk_name in APPS:
        if not os.path.isfile(os.path.join(apks, apk_name)):
            raise RuntimeError("missing APK " + apk_name)
    os.mkdir(out, 0o700)
    shutil.rmtree(work, ignore_errors=True)
    os.makedirs(os.path.join(work, "m-system"))
    os.makedirs(os.path.join(work, "m-vendor"))
    for name in ("system", "vendor"):
        mp = os.path.join(work, "m-" + name)
        run(["mount", "-t", "erofs", "-o", "loop,ro", os.path.join(base, name + ".img"), mp])
        mounted.append(mp)
    run(["cp", "-a", "--preserve=all", os.path.join(work, "m-system"), os.path.join(work, "system")])
    run(["cp", "-a", "--preserve=all", os.path.join(work, "m-vendor"), os.path.join(work, "vendor")])
    app_root = os.path.join(work, "system", "system", "product", "app")
    got_label = run(["getfattr", "--only-values", "-n", "security.selinux", app_root]).strip()
    if got_label != LABEL:
        raise RuntimeError("unexpected selinux label on product/app: " + got_label)
    for name, apk_name in APPS:
        app_dir = os.path.join(app_root, name)
        if os.path.exists(app_dir):
            raise RuntimeError("app directory already exists in base: " + name)
        run(["install", "-d", "-m", "0755", "-o", "0", "-g", "0", app_dir])
        app_apk = os.path.join(app_dir, name + ".apk")
        run(["install", "-m", "0644", "-o", "0", "-g", "0", os.path.join(apks, apk_name), app_apk])
        run(["setfattr", "-n", "security.selinux", "-v", LABEL, app_dir, app_apk])
    prop = os.path.join(work, "vendor", "build.prop")
    prop_text = open(prop, "r", encoding="utf-8").read()
    if re.search(r"^vendor\.hwc\.drm\.primary_display=", prop_text, re.M):
        raise RuntimeError("property already set in base")
    with open(prop, "a", encoding="utf-8") as f:
        f.write("\n# Awai derived development image (AWAI-3067)\nvendor.hwc.drm.primary_display=DP-1\n")
    for name in ("system", "vendor"):
        dump = run(["dump.erofs", "-s", os.path.join(base, name + ".img")])
        m = re.search(r"UUID[:\s]+([0-9a-fA-F-]+)", dump)
        if not m:
            raise RuntimeError("no UUID in dump.erofs for " + name)
        run(["mkfs.erofs", "-b4096", "-zlz4hc", "-T", "1792512299", "-U", m.group(1),
             "--mount-point=/", os.path.join(out, name + ".img"), os.path.join(work, name)])
    for fn in COPY_FILES:
        run(["cp", "--preserve=mode", os.path.join(base, fn), os.path.join(out, fn)])
    for name in ("system", "vendor"):
        nmp = os.path.join(work, "n-" + name)
        os.makedirs(nmp)
        run(["mount", "-t", "erofs", "-o", "loop,ro", os.path.join(out, name + ".img"), nmp])
        mounted.append(nmp)
        diff = compare_trees(os.path.join(work, "m-" + name), nmp)
        diff_path = os.path.join(out, name + "-diff.json")
        open(diff_path, "w").write(json.dumps(diff, indent=2, sort_keys=True) + "\n")
        diffs[name] = sha256_file(diff_path)
    sum_lines = []
    for fn in sorted(COPY_FILES + ["system.img", "vendor.img"]):
        d = sha256_file(os.path.join(out, fn))
        sums[fn] = d
        sum_lines.append("%s  %s" % (d, fn))
    open(os.path.join(out, "SHA256SUMS"), "w").write("\n".join(sum_lines) + "\n")
    ok = True
except (subprocess.CalledProcessError, OSError, RuntimeError, ValueError, KeyError) as exc:
    error = (str(exc) + " " + str(getattr(exc, "stderr", "") or ""))[-2000:]
finally:
    for mp in reversed(mounted):
        subprocess.run(["umount", mp], capture_output=True)
    shutil.rmtree(work, ignore_errors=True)
json.dump({"ok": ok, "error": error, "out": out, "sha256": sums, "diffSha256": diffs,
           "marker": "AWAI_DERIVED_IMAGES_READY" if ok else None}, open(result, "w"))
`;

// ----------------------------------------------------------------------------- 2. compose-rc-factory

/**
 * compose-rc-factory step (as root): replaces android/desktop/pc-ab-device/compose-rc-factory.sh (AWAI-4316).
 * Composes Awai-7735HS-1796450117-Factory-RC.raw and .raw.zst from the pinned V4 raw + recovery assets
 * and an independently signed GBL EFI (verified against gblSha256), reads back every partition SHA-256,
 * verifies the GPT disk GUID, and writes SHA-256 files.
 */
export const COMPOSE_RC_FACTORY_STEP = String.raw`
import hashlib, json, os, re, shutil, subprocess, sys
a = json.load(open(sys.argv[1])); result = sys.argv[2]
w = a["workdir"]
` + SHA256_FILE_PY + VALIDATE_HOST_PATH_PY + String.raw`
RAW_PIN = "51c577fd6a26decc1d0fd126052dba4ca719215d80438fe229a735d9111cba22"
ESP_PIN = "b3696fbcecbfe16835c5d107a5063cfbcf137072dfc5993c73972ccf2af626d8"
MANIFEST_PIN = "820d425eafab2aa26f4a7f880a0e6dd60dcf13200926e53689631d4a0dad9dd2"
EXPECTED_GUID = "Disk identifier (GUID): DE8E770F-775E-4D96-8ACD-E3AF4ED8DF1D"
SECTOR = 512

def check_pin(expected, path, label):
    got = sha256_file(path)
    if got != expected:
        raise RuntimeError("pin mismatch for %s: got %s expected %s" % (label, got, expected))

def parse_manifest(path):
    kv = {}
    for raw_line in open(path, "r", encoding="utf-8"):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        k, sep, v = line.partition("=")
        if sep:
            kv[k.strip()] = v.strip().strip('"').strip("'")
    return kv

def write_stream_at(target_path, sector, src_stream):
    # Write every byte including zero blocks (never skip zeroes over V4 data).
    with open(target_path, "r+b") as dst:
        dst.seek(sector * SECTOR)
        while True:
            chunk = src_stream.read(4 << 20)
            if not chunk:
                break
            dst.write(chunk)
        dst.flush()
        os.fsync(dst.fileno())

def write_file_at(target_path, sector, src_path):
    with open(src_path, "rb") as s:
        write_stream_at(target_path, sector, s)

def write_zst_at(target_path, sector, zst_path):
    p = subprocess.Popen(["zstd", "-q", "-dc", zst_path], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        write_stream_at(target_path, sector, p.stdout)
    finally:
        _, err = p.communicate()
    if p.returncode != 0:
        raise RuntimeError("zstd decompress failed on %s: %s" % (zst_path, err.decode("utf-8", "replace")))

def readback_sha(target_path, sector, count):
    h = hashlib.sha256()
    left = count * SECTOR
    with open(target_path, "rb") as f:
        f.seek(sector * SECTOR)
        while left:
            chunk = f.read(min(left, 8 << 20))
            if not chunk:
                raise RuntimeError("short readback at sector %d" % sector)
            h.update(chunk)
            left -= len(chunk)
    return h.hexdigest()

allow_any = bool(a.get("testMode"))
out = a.get("out") or os.path.join(w, "out")
esp_dir = None
esp_mounted = False
ok, error, info = False, None, {}
try:
    gbl = check_host_path(a["gbl"], "gbl", allow_any)
    gbl_sha = a["gblSha256"]
    if not re.fullmatch(r"[0-9a-f]{64}", gbl_sha):
        raise ValueError("invalid gblSha256")
    v4 = check_host_path(a["v4"], "v4", allow_any)
    rec = check_host_path(a["rec"], "rec", allow_any)
    out = check_host_path(out, "out", allow_any)
    min_free_gb = int(a.get("minFreeGb", 40))
    os.makedirs(out, exist_ok=True)
    st = os.statvfs(out)
    if (st.f_bavail * st.f_frsize) < (min_free_gb << 30):
        raise RuntimeError("insufficient free space in %s: need >= %d GiB" % (out, min_free_gb))
    build = "1796450117"
    raw_in = os.path.join(v4, "Awai-7735HS-1796368467-Factory-V4.raw")
    esp_in = os.path.join(v4, "product-esp.img")
    assets = os.path.join(rec, "assets-" + build)
    ram = os.path.join(rec, "ram-v12")
    name = "Awai-7735HS-%s-Factory-RC" % build
    raw_out = os.path.join(out, name + ".raw")
    part_out = raw_out + ".part"
    if os.path.exists(raw_out) or os.path.islink(raw_out):
        raise RuntimeError("output already exists: " + raw_out)
    check_pin(a.get("rawPin", RAW_PIN) if allow_any else RAW_PIN, raw_in, "raw_in")
    check_pin(a.get("espPin", ESP_PIN) if allow_any else ESP_PIN, esp_in, "esp_in")
    man_path = os.path.join(ram, "recovery-manifest")
    check_pin(a.get("manifestPin", MANIFEST_PIN) if allow_any else MANIFEST_PIN, man_path, "recovery-manifest")
    m = parse_manifest(man_path)
    if m.get("build") != build:
        raise RuntimeError("unexpected manifest build: " + str(m.get("build")))
    check_pin(m["seed_hash"], os.path.join(ram, "bootstate.seed"), "bootstate.seed")
    check_pin(m["vbmeta_hash"], os.path.join(ram, "product-vbmeta.img"), "product-vbmeta.img")
    check_pin(m["vendor_boot_hash"], os.path.join(assets, "vendor_boot-" + build + ".img"), "vendor_boot")
    check_pin(m["super_zst_hash"], os.path.join(assets, "super-" + build + ".raw.zst"), "super.raw.zst")
    check_pin(m["metadata_zst_hash"], os.path.join(assets, "metadata-factory.raw.zst"), "metadata.raw.zst")
    check_pin(m["userdata_zst_hash"], os.path.join(assets, "userdata-factory.raw.zst"), "userdata.raw.zst")
    check_pin(gbl_sha, gbl, "gbl")
    subprocess.run(["cp", "--sparse=always", raw_in, part_out], check=True, capture_output=True)
    sectors = a.get("sectors") if allow_any else None
    s_super = sectors["super"] if sectors else (264192, 25165824)
    s_vboot = sectors["vendor_boot"] if sectors else ([25825280, 26087424], 262144)
    s_vbmeta = sectors["vbmeta"] if sectors else ([26873856, 26875904], 16)
    s_misc = sectors["misc"] if sectors else (25430016, 1048576)
    s_meta = sectors["metadata"] if sectors else (25563136, 131072)
    s_user = sectors["userdata"] if sectors else (26877952, 33554432)
    s_seed = sectors["seed"] if sectors else (60432384, 2048)
    s_esp = sectors["esp"] if sectors else 2048
    write_zst_at(part_out, s_super[0], os.path.join(assets, "super-" + build + ".raw.zst"))
    for sec in s_vboot[0]:
        write_file_at(part_out, sec, os.path.join(assets, "vendor_boot-" + build + ".img"))
    for sec in s_vbmeta[0]:
        write_file_at(part_out, sec, os.path.join(ram, "product-vbmeta.img"))
    with open(part_out, "r+b") as f:
        f.seek(s_misc[0] * SECTOR)
        f.write(bytes(s_misc[1]))
        f.flush(); os.fsync(f.fileno())
    write_zst_at(part_out, s_meta[0], os.path.join(assets, "metadata-factory.raw.zst"))
    write_zst_at(part_out, s_user[0], os.path.join(assets, "userdata-factory.raw.zst"))
    write_file_at(part_out, s_seed[0], os.path.join(ram, "bootstate.seed"))
    esp_dir = os.path.join(w, "esp-work")
    shutil.rmtree(esp_dir, ignore_errors=True); os.makedirs(os.path.join(esp_dir, "m"))
    esp_copy = os.path.join(esp_dir, "esp.img")
    subprocess.run(["cp", "--sparse=always", esp_in, esp_copy], check=True, capture_output=True)
    subprocess.run(["mount", "-o", "loop", esp_copy, os.path.join(esp_dir, "m")], check=True, capture_output=True)
    esp_mounted = True
    for ef in ("BOOTX64.EFI", "AWAI-NVME-V4.EFI"):
        dst = os.path.join(esp_dir, "m", "EFI", "BOOT", ef)
        if not os.path.isfile(dst):
            raise RuntimeError("missing %s in product-esp.img" % ef)
        shutil.copyfile(gbl, dst)
    os.sync()
    for ef in ("BOOTX64.EFI", "AWAI-NVME-V4.EFI"):
        check_pin(gbl_sha, os.path.join(esp_dir, "m", "EFI", "BOOT", ef), "esp/" + ef)
    subprocess.run(["umount", os.path.join(esp_dir, "m")], check=True, capture_output=True)
    esp_mounted = False
    write_file_at(part_out, s_esp, esp_copy)
    if readback_sha(part_out, s_super[0], s_super[1]) != m["super_raw_hash"]:
        raise RuntimeError("super readback mismatch")
    for sec in s_vboot[0]:
        if readback_sha(part_out, sec, s_vboot[1]) != m["vendor_boot_hash"]:
            raise RuntimeError("vendor_boot readback mismatch at %d" % sec)
    for sec in s_vbmeta[0]:
        if readback_sha(part_out, sec, s_vbmeta[1]) != m["vbmeta_hash"]:
            raise RuntimeError("vbmeta readback mismatch at %d" % sec)
    if readback_sha(part_out, s_meta[0], s_meta[1]) != m["metadata_raw_hash"]:
        raise RuntimeError("metadata readback mismatch")
    if readback_sha(part_out, s_user[0], s_user[1]) != m["userdata_raw_hash"]:
        raise RuntimeError("userdata readback mismatch")
    if readback_sha(part_out, s_seed[0], s_seed[1]) != m["seed_hash"]:
        raise RuntimeError("seed readback mismatch")
    gpt = subprocess.run(["sgdisk", "-p", part_out], check=True, capture_output=True, text=True).stdout
    if EXPECTED_GUID not in gpt.splitlines():
        raise RuntimeError("unexpected GPT disk GUID")
    os.replace(part_out, raw_out)
    raw_sha = sha256_file(raw_out)
    open(raw_out + ".sha256", "w").write("%s  %s.raw\n" % (raw_sha, name))
    zst_out = raw_out + ".zst"
    subprocess.run(["zstd", "-q", "-T0", "-12", "-o", zst_out, raw_out], check=True, capture_output=True)
    subprocess.run(["zstd", "-q", "-t", zst_out], check=True, capture_output=True)
    zst_sha = sha256_file(zst_out)
    open(zst_out + ".sha256", "w").write("%s  %s.raw.zst\n" % (zst_sha, name))
    info = {
        "raw": raw_out, "rawSha256": raw_sha, "rawBytes": os.path.getsize(raw_out),
        "zst": zst_out, "zstSha256": zst_sha, "zstBytes": os.path.getsize(zst_out),
        "gblSha256": gbl_sha, "marker": "RC_FACTORY_COMPOSED",
    }
    ok = True
except (subprocess.CalledProcessError, OSError, RuntimeError, ValueError, KeyError) as exc:
    error = (str(exc) + " " + str(getattr(exc, "stderr", "") or ""))[-2000:]
finally:
    if esp_mounted and esp_dir:
        subprocess.run(["umount", os.path.join(esp_dir, "m")], capture_output=True)
    if esp_dir:
        shutil.rmtree(esp_dir, ignore_errors=True)
json.dump({"ok": ok, "error": error, **info}, open(result, "w"))
`;

export const COMPOSE_FLEET_FACTORY_STEP = String.raw`
import hashlib, json, os, re, shutil, subprocess, sys, time, zipfile
a = json.load(open(sys.argv[1])); result = sys.argv[2]
w = a["workdir"]
` + SHA256_FILE_PY + VALIDATE_HOST_PATH_PY + String.raw`
RAW_PIN = "51c577fd6a26decc1d0fd126052dba4ca719215d80438fe229a735d9111cba22"
ESP_PIN = "b3696fbcecbfe16835c5d107a5063cfbcf137072dfc5993c73972ccf2af626d8"
FRESH_GBL_PIN = "fa58f262cea4f52829cc1ccda1929aec2b774bcbe22fe00d963b130b90982645"
FORBIDDEN_609D34_GBL = "224dec9bb5040191cdf4c110ef1c9688da135d32e26cbcf80774d0c9e3065b34"
EXPECTED_GUID = "DE8E770F-775E-4D96-8ACD-E3AF4ED8DF1D"
OTA_TOOLS_DEFAULT = "/home/gad/github/workspaces/codex/awai-3064-mainline-real-build/.agent-output/dev-ota-native-1796280975.Kq895owe/tools"
SECTOR = 512

def check_pin(expected, path, label):
    got = sha256_file(path)
    if got != expected:
        raise RuntimeError("pin mismatch for %s: got %s expected %s" % (label, got, expected))

def write_stream_at(target_path, sector, src_stream):
    with open(target_path, "r+b") as dst:
        dst.seek(sector * SECTOR)
        while True:
            chunk = src_stream.read(4 << 20)
            if not chunk:
                break
            dst.write(chunk)
        dst.flush()
        os.fsync(dst.fileno())

def write_file_at(target_path, sector, src_path):
    with open(src_path, "rb") as s:
        write_stream_at(target_path, sector, s)

def write_zst_at(target_path, sector, zst_path):
    p = subprocess.Popen(["zstd", "-q", "-dc", zst_path], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        write_stream_at(target_path, sector, p.stdout)
    finally:
        _, err = p.communicate()
    if p.returncode != 0:
        raise RuntimeError("zstd decompress failed on %s: %s" % (zst_path, err.decode("utf-8", "replace")))

def readback_sha(target_path, sector, count):
    h = hashlib.sha256()
    left = count * SECTOR
    with open(target_path, "rb") as f:
        f.seek(sector * SECTOR)
        while left:
            chunk = f.read(min(left, 8 << 20))
            if not chunk:
                raise RuntimeError("short readback at sector %d" % sector)
            h.update(chunk)
            left -= len(chunk)
    return h.hexdigest()

def readback_bytes_sha(target_path, sector, byte_len):
    h = hashlib.sha256()
    left = byte_len
    with open(target_path, "rb") as f:
        f.seek(sector * SECTOR)
        while left:
            chunk = f.read(min(left, 8 << 20))
            if not chunk:
                raise RuntimeError("short readback at sector %d" % sector)
            h.update(chunk)
            left -= len(chunk)
    return h.hexdigest()

allow_any = bool(a.get("testMode"))
t0 = time.time()
out = a.get("out") or os.path.join(w, "out")
esp_dir = None
esp_loop = None
esp_mounted = False
ok, error, info = False, None, {}
try:
    build = a["build"]
    if not re.fullmatch(r"\d{8,14}", build):
        raise ValueError("invalid build")
    tf = check_host_path(a["targetFiles"], "targetFiles", allow_any)
    tf_sha = a["targetFilesSha256"]
    vbmeta = check_host_path(a["vbmeta"], "vbmeta", allow_any)
    vbmeta_sha = a["vbmetaSha256"]
    gbl = check_host_path(a["gbl"], "gbl", allow_any)
    gbl_sha = a["gblSha256"]
    if gbl_sha == FORBIDDEN_609D34_GBL:
        raise RuntimeError("forbidden 609d34 migration GBL refused")
    if not allow_any and gbl_sha != FRESH_GBL_PIN:
        raise RuntimeError("gblSha256 must be fresh-TPM db-v2 GBL")
    v4 = check_host_path(a["v4"], "v4", allow_any)
    rec = check_host_path(a["rec"], "rec", allow_any)
    out = check_host_path(out, "out", allow_any)
    otatools = check_host_path(a.get("otatools") or OTA_TOOLS_DEFAULT, "otatools", allow_any)
    min_free_gb = int(a.get("minFreeGb", 35))
    os.makedirs(out, exist_ok=True)
    if (os.statvfs(out).f_bavail * os.statvfs(out).f_frsize) < (min_free_gb << 30):
        raise RuntimeError("insufficient free space in %s: need >= %d GiB" % (out, min_free_gb))
    name = "Awai-7735HS-%s-Factory-RC" % build
    raw_out = os.path.join(out, name + ".raw")
    part_out = raw_out + ".part"
    if os.path.exists(raw_out) or os.path.islink(raw_out):
        raise RuntimeError("output already exists: " + raw_out)
    raw_in = os.path.join(v4, "Awai-7735HS-1796368467-Factory-V4.raw")
    esp_in = os.path.join(v4, "product-esp.img")
    meta_zst = os.path.join(rec, "assets-1796450117", "metadata-factory.raw.zst")
    user_zst = os.path.join(rec, "assets-1796450117", "userdata-factory.raw.zst")
    seed_img = os.path.join(rec, "ram-v12", "bootstate.seed")
    check_pin(a.get("rawPin", RAW_PIN) if allow_any else RAW_PIN, raw_in, "raw_in")
    check_pin(a.get("espPin", ESP_PIN) if allow_any else ESP_PIN, esp_in, "esp_in")
    check_pin(tf_sha, tf, "targetFiles")
    check_pin(vbmeta_sha, vbmeta, "vbmeta")
    check_pin(gbl_sha, gbl, "gbl")
    for p in (meta_zst, user_zst, seed_img):
        if not os.path.isfile(p):
            raise RuntimeError("missing recovery input: " + p)
    tmp_work = os.path.join(out, ".compose-tmp-" + build)
    shutil.rmtree(tmp_work, ignore_errors=True)
    os.makedirs(tmp_work)
    try:
        super_raw = os.path.join(tmp_work, "super-" + build + ".raw")
        super_zst = os.path.join(out, "super-" + build + ".raw.zst")
        boot_img = os.path.join(tmp_work, "boot.img")
        vboot_img = os.path.join(tmp_work, "vendor_boot.img")
        with zipfile.ZipFile(tf) as z:
            for nm, dst in (("boot", boot_img), ("vendor_boot", vboot_img)):
                with z.open("IMAGES/%s.img" % nm) as src, open(dst, "wb") as f:
                    shutil.copyfileobj(src, f, 4 << 20)
        env = dict(os.environ, PATH=otatools + "/bin:" + os.environ.get("PATH", "/usr/bin:/bin"), LD_LIBRARY_PATH=otatools + "/lib64", TMPDIR=tmp_work)
        subprocess.run(["build_super_image", tf, super_raw], env=env, check=True, capture_output=True)
        super_raw_sha = sha256_file(super_raw)
        subprocess.run(["zstd", "-q", "-T0", "-12", "-f", "-o", super_zst, super_raw], check=True, capture_output=True)
        super_zst_sha = sha256_file(super_zst)
        boot_sha = sha256_file(boot_img)
        vboot_sha = sha256_file(vboot_img)
        def zst_raw_sha256(zp):
            h = hashlib.sha256()
            p = subprocess.Popen(["zstd", "-q", "-dc", zp], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            try:
                while True:
                    chunk = p.stdout.read(4 << 20)
                    if not chunk:
                        break
                    h.update(chunk)
            finally:
                _, err = p.communicate()
            if p.returncode != 0:
                raise RuntimeError("zstd decompress failed on %s: %s" % (zp, err.decode("utf-8", "replace")))
            return h.hexdigest()
        meta_raw_sha = zst_raw_sha256(meta_zst)
        user_raw_sha = zst_raw_sha256(user_zst)
        meta_zst_sha = sha256_file(meta_zst)
        user_zst_sha = sha256_file(user_zst)
        seed_sha = sha256_file(seed_img)
        subprocess.run(["cp", "--sparse=always", raw_in, part_out], check=True, capture_output=True)
        write_file_at(part_out, 264192, super_raw)
        for sec in (25825280, 26087424):
            write_file_at(part_out, sec, vboot_img)
        for sec in (26349568, 26611712):
            write_file_at(part_out, sec, boot_img)
        vbmeta_len = os.path.getsize(vbmeta)
        for sec in (26873856, 26875904):
            write_file_at(part_out, sec, vbmeta)
        with open(part_out, "r+b") as f:
            f.seek(25430016 * SECTOR)
            f.write(bytes(1048576))
            f.flush(); os.fsync(f.fileno())
        write_zst_at(part_out, 25563136, meta_zst)
        write_zst_at(part_out, 26877952, user_zst)
        write_file_at(part_out, 60432384, seed_img)
        esp_dir = os.path.join(tmp_work, "esp-work")
        os.makedirs(os.path.join(esp_dir, "m"))
        esp_copy = os.path.join(esp_dir, "esp.img")
        subprocess.run(["cp", "--sparse=always", esp_in, esp_copy], check=True, capture_output=True)
        esp_loop = subprocess.run(["losetup", "--show", "-f", esp_copy], check=True, capture_output=True, text=True).stdout.strip()
        subprocess.run(["mount", esp_loop, os.path.join(esp_dir, "m")], check=True, capture_output=True)
        esp_mounted = True
        for ef in ("BOOTX64.EFI", "AWAI-NVME-V4.EFI"):
            dst = os.path.join(esp_dir, "m", "EFI", "BOOT", ef)
            if not os.path.isfile(dst):
                raise RuntimeError("missing %s in product-esp.img" % ef)
            shutil.copyfile(gbl, dst)
        os.sync()
        for ef in ("BOOTX64.EFI", "AWAI-NVME-V4.EFI"):
            check_pin(gbl_sha, os.path.join(esp_dir, "m", "EFI", "BOOT", ef), "esp/" + ef)
        subprocess.run(["umount", os.path.join(esp_dir, "m")], check=True, capture_output=True)
        esp_mounted = False
        subprocess.run(["losetup", "-d", esp_loop], check=True, capture_output=True)
        esp_loop = None
        esp_sha = sha256_file(esp_copy)
        write_file_at(part_out, 2048, esp_copy)
        super_len = os.path.getsize(super_raw)
        if readback_bytes_sha(part_out, 264192, super_len) != super_raw_sha:
            raise RuntimeError("super readback mismatch")
        if readback_sha(part_out, 2048, 262144) != esp_sha:
            raise RuntimeError("esp readback mismatch")
        for sec in (25825280, 26087424):
            if readback_bytes_sha(part_out, sec, os.path.getsize(vboot_img)) != vboot_sha:
                raise RuntimeError("vendor_boot readback mismatch at %d" % sec)
        for sec in (26349568, 26611712):
            if readback_bytes_sha(part_out, sec, os.path.getsize(boot_img)) != boot_sha:
                raise RuntimeError("boot readback mismatch at %d" % sec)
        for sec in (26873856, 26875904):
            if readback_bytes_sha(part_out, sec, vbmeta_len) != vbmeta_sha:
                raise RuntimeError("vbmeta readback mismatch at %d" % sec)
        misc_zero_sha = readback_sha(part_out, 25430016, 2048)
        if misc_zero_sha != "30e14955ebf1352266dc2ff8067e68104607e750abb9d3b36582b8af909fcb58":
            raise RuntimeError("misc zero readback mismatch")
        if readback_sha(part_out, 25563136, 131072) != meta_raw_sha:
            raise RuntimeError("metadata readback mismatch")
        if readback_sha(part_out, 26877952, 33554432) != user_raw_sha:
            raise RuntimeError("userdata readback mismatch")
        if readback_sha(part_out, 60432384, 2048) != seed_sha:
            raise RuntimeError("seed readback mismatch")
        gpt = subprocess.run(["sgdisk", "-p", part_out], check=True, capture_output=True, text=True).stdout
        if ("Disk identifier (GUID): " + EXPECTED_GUID) not in gpt.splitlines():
            raise RuntimeError("unexpected GPT disk GUID")
        os.replace(part_out, raw_out)
        raw_bytes = os.path.getsize(raw_out)
        raw_sha = sha256_file(raw_out)
        open(raw_out + ".sha256", "w").write("%s  %s.raw\n" % (raw_sha, name))
        zst_out = raw_out + ".zst"
        subprocess.run(["zstd", "-q", "-T0", "-12", "-o", zst_out, raw_out], check=True, capture_output=True)
        subprocess.run(["zstd", "-q", "-t", zst_out], check=True, capture_output=True)
        zst_bytes = os.path.getsize(zst_out)
        zst_sha = sha256_file(zst_out)
        open(zst_out + ".sha256", "w").write("%s  %s.raw.zst\n" % (zst_sha, name))
        if not a.get("keepRaw", False):
            os.remove(raw_out)
        summary = {
            "build": build,
            "imageName": name + ".raw.zst",
            "diskGuid": EXPECTED_GUID,
            "rawBytes": raw_bytes,
            "rawSha256": raw_sha,
            "zstBytes": zst_bytes,
            "zstSha256": zst_sha,
            "baseV4RawSha256": RAW_PIN,
            "baseV4EspSha256": ESP_PIN,
            "espSha256": esp_sha,
            "gblSha256": gbl_sha,
            "superZstSha256": super_zst_sha,
            "superRawSha256": super_raw_sha,
            "miscZeroSha256": misc_zero_sha,
            "metadataZstSha256": meta_zst_sha,
            "metadataRawSha256": meta_raw_sha,
            "vendorBootSha256": vboot_sha,
            "vendorBootBytes": os.path.getsize(vboot_img),
            "bootSha256": boot_sha,
            "bootBytes": os.path.getsize(boot_img),
            "vbmetaSha256": vbmeta_sha,
            "vbmetaBytes": vbmeta_len,
            "userdataZstSha256": user_zst_sha,
            "userdataRawSha256": user_raw_sha,
            "seedSha256": seed_sha,
            "seedBytes": os.path.getsize(seed_img),
            "elapsedSeconds": round(time.time() - t0, 1),
        }
        open(os.path.join(out, "composition-summary.json"), "w").write(json.dumps(summary, indent=2) + "\n")
        info = {"raw": raw_out if a.get("keepRaw", False) else None, "zst": zst_out, "superZst": super_zst, "composition": summary, "marker": "FLEET_FACTORY_COMPOSED"}
        ok = True
    finally:
        if esp_mounted and esp_dir:
            subprocess.run(["umount", os.path.join(esp_dir, "m")], capture_output=True)
        if esp_loop:
            subprocess.run(["losetup", "-d", esp_loop], capture_output=True)
        shutil.rmtree(tmp_work, ignore_errors=True)
except (subprocess.CalledProcessError, OSError, RuntimeError, ValueError, KeyError, zipfile.BadZipFile) as exc:
    error = (str(exc) + " " + str(getattr(exc, "stderr", "") or ""))[-2000:]
json.dump({"ok": ok, "error": error, **info}, open(result, "w"))
`;

// ----------------------------------------------------------------------------- 3. make-tf-disk

/**
 * make-tf-disk step (as gad): replaces android/desktop/pc-ab-device/make-tf-disk.sh.
 * Unpacks make-tf-disk.py (plus install-product-efi.py and prepare-target-files.py) verified by SHA-256,
 * runs make-tf-disk.py --json directly with python3 -I, and records partition and output SHA-256 digests.
 */
export const MAKE_TF_DISK_STEP = String.raw`
import base64, hashlib, json, os, re, shutil, subprocess, sys
a = json.load(open(sys.argv[1])); result = sys.argv[2]
w = a["workdir"]
` + UNPACK_FILES_PY + VALIDATE_HOST_PATH_PY + String.raw`
allow_any = bool(a.get("testMode"))
ok, error, out_data = False, None, {}
try:
    tf = check_host_path(a["targetFiles"], "targetFiles", allow_any)
    stock = check_host_path(a["stockDisk"], "stockDisk", allow_any)
    output = check_host_path(a.get("output") or os.path.join(w, "disk.img"), "output", allow_any)
    tools_root = os.path.join(w, "repo")
    shutil.rmtree(tools_root, ignore_errors=True)
    unpack_files(tools_root, a["files"], a["filesSha256"])
    script = os.path.join(tools_root, "android/desktop/pc-ab-device/make-tf-disk.py")
    env = dict(os.environ)
    for k, v in (a.get("env") or {}).items():
        if not re.fullmatch(r"AWAI_[A-Z0-9_]+", k):
            raise ValueError("disallowed env key: " + k)
        env[k] = str(v)
    p = subprocess.run([sys.executable, "-I", script, tf, stock, output, "--json"],
                       env=env, capture_output=True, text=True)
    lines = [l for l in p.stdout.splitlines() if l.strip()]
    if p.returncode != 0:
        raise RuntimeError((p.stdout + "\n" + p.stderr).strip()[-2000:])
    out_data = json.loads(lines[-1])
    ok = bool(out_data.get("ok"))
except (subprocess.CalledProcessError, OSError, RuntimeError, ValueError, KeyError, json.JSONDecodeError) as exc:
    error = str(exc)[-2000:]
json.dump({"ok": ok, "error": error, **out_data}, open(result, "w"))
`;

// ----------------------------------------------------------------------------- 4. build-uefi-keys-uki

/**
 * build-uefi-keys-uki step (as root): replaces uefi-keys/build-append-uki.sh and build-enroll-uki.sh (AWAI-4316).
 * Compiles efivar-write.c statically, populates the initrd with autorun + auth/der/esl inputs + SHA256SUMS,
 * optionally updates .cmdline for serial output, and attaches .initrd to uki-noinitrd.efi via objcopy.
 * Produces an UNSIGNED UKI only; never signs with any key.
 */
export const BUILD_UEFI_KEYS_UKI_STEP = String.raw`
import base64, gzip, hashlib, json, os, re, shutil, subprocess, sys
a = json.load(open(sys.argv[1])); result = sys.argv[2]
w = a["workdir"]
` + SHA256_FILE_PY + VALIDATE_HOST_PATH_PY + String.raw`
allow_any = bool(a.get("testMode"))
work = os.path.join(w, "uki-work")
ok, error, info = False, None, {}
try:
    mode = a["mode"]
    if mode not in ("append", "enroll"):
        raise ValueError("mode must be append or enroll")
    base = check_host_path(a["base"], "base", allow_any)
    out = check_host_path(a.get("out") or os.path.join(w, "uefi-keys-%s-unsigned.efi" % mode), "out", allow_any)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    shutil.rmtree(work, ignore_errors=True); os.makedirs(work)
    efivar_c_bytes = base64.b64decode(a["efivarWriteC"])
    if hashlib.sha256(efivar_c_bytes).hexdigest() != a["efivarWriteCSha256"]:
        raise ValueError("efivar-write.c digest mismatch")
    autorun_bytes = base64.b64decode(a["autorun"])
    if hashlib.sha256(autorun_bytes).hexdigest() != a["autorunSha256"]:
        raise ValueError("autorun digest mismatch")
    autorun_name = a["autorunName"]
    if not re.fullmatch(r"[a-z0-9._-]+", autorun_name):
        raise ValueError("invalid autorunName")
    efivar_c = os.path.join(work, "efivar-write.c")
    efivar_bin = os.path.join(work, "efivar-write")
    open(efivar_c, "wb").write(efivar_c_bytes)
    subprocess.run(["gcc", "-static", "-Os", "-Wall", "-o", efivar_bin, efivar_c], check=True, capture_output=True, text=True)
    root = os.path.join(work, "root")
    subprocess.run(["cp", "-a", os.path.join(base, "initrd-probe"), root], check=True, capture_output=True)
    autorun_dst = os.path.join(root, autorun_name)
    open(autorun_dst, "wb").write(autorun_bytes); os.chmod(autorun_dst, 0o755)
    os.makedirs(os.path.join(root, "bin"), exist_ok=True)
    bin_dst = os.path.join(root, "bin", "efivar-write")
    shutil.copyfile(efivar_bin, bin_dst); os.chmod(bin_dst, 0o755)
    uefi_dir = os.path.join(root, "uefi")
    os.makedirs(uefi_dir, exist_ok=True)
    names = []
    if mode == "enroll":
        keys_dir = check_host_path(a["keysDir"], "keysDir", allow_any)
        for name in ("PK.auth", "KEK.auth", "db.auth", "PK.esl", "KEK.esl", "db.esl"):
            src = os.path.join(keys_dir, name)
            if not os.path.isfile(src):
                raise RuntimeError("missing %s in %s" % (name, keys_dir))
            dst = os.path.join(uefi_dir, name)
            shutil.copyfile(src, dst); os.chmod(dst, 0o444)
            names.append(name)
    else:
        specs = a.get("specs") or []
        if not specs:
            raise ValueError("append mode requires at least one db or dbx spec")
        for spec in specs:
            var = spec["var"]
            if var not in ("db", "dbx"):
                raise ValueError("unknown VAR " + str(var))
            needle = check_host_path(spec["needle"], var + "Needle", allow_any)
            auth = check_host_path(spec["auth"], var + "Auth", allow_any)
            der_dst = os.path.join(uefi_dir, var + "-append.der")
            if needle.endswith(".bin"):
                shutil.copyfile(needle, der_dst)
            else:
                der = subprocess.run(["openssl", "x509", "-in", needle, "-outform", "DER"], check=True, capture_output=True).stdout
                open(der_dst, "wb").write(der)
            os.chmod(der_dst, 0o444)
            auth_dst = os.path.join(uefi_dir, var + "-append.auth")
            shutil.copyfile(auth, auth_dst); os.chmod(auth_dst, 0o444)
            names.extend([var + "-append.auth", var + "-append.der"])
    uefi_sums = {n: sha256_file(os.path.join(uefi_dir, n)) for n in names}
    sums_text = "".join("%s  %s\n" % (uefi_sums[n], n) for n in names)
    open(os.path.join(uefi_dir, "SHA256SUMS"), "w").write(sums_text)
    find_p = subprocess.Popen(["find", ".", "-print0"], cwd=root, stdout=subprocess.PIPE)
    cpio_p = subprocess.Popen(["cpio", "--null", "-o", "-H", "newc", "--quiet"], cwd=root, stdin=find_p.stdout, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    find_p.stdout.close()
    cpio_bytes, cpio_err = cpio_p.communicate()
    find_rc = find_p.wait()
    if find_rc != 0 or cpio_p.returncode != 0:
        raise RuntimeError("initrd archive failed: " + cpio_err.decode("utf-8", "replace"))
    initrd_gz = os.path.join(work, "initrd.cpio.gz")
    with gzip.open(initrd_gz, "wb", compresslevel=9) as gz:
        gz.write(cpio_bytes)
    uki = os.path.join(base, "uki-noinitrd.efi")
    if a.get("serial"):
        cmdline = os.path.join(work, "cmdline")
        open(cmdline, "wb").write(b"console=tty0 console=ttyS0,115200 rdinit=/init ro nomodeset loglevel=6\0")
        uki_tmp = os.path.join(work, "uki.efi")
        subprocess.run(["objcopy", "--update-section", ".cmdline=" + cmdline, uki, uki_tmp], check=True, capture_output=True, text=True)
        uki = uki_tmp
    subprocess.run(["objcopy", "--add-section", ".initrd=" + initrd_gz,
                    "--change-section-vma", ".initrd=0x14f000000",
                    "--set-section-flags", ".initrd=data,readonly", uki, out], check=True, capture_output=True, text=True)
    info = {
        "mode": mode, "serial": bool(a.get("serial")), "out": out,
        "unsignedSha256": sha256_file(out), "unsignedBytes": os.path.getsize(out),
        "initrdSha256": sha256_file(initrd_gz), "uefiSha256": uefi_sums,
    }
    ok = True
except (subprocess.CalledProcessError, OSError, RuntimeError, ValueError, KeyError) as exc:
    error = (str(exc) + " " + str(getattr(exc, "stderr", "") or ""))[-2000:]
finally:
    shutil.rmtree(work, ignore_errors=True)
json.dump({"ok": ok, "error": error, **info}, open(result, "w"))
`;

// ----------------------------------------------------------------------------- 5. build-misc-recovery

/**
 * build-misc-recovery step (as root): replaces android/desktop/pc-ab-device/lab/misc-recovery/build.sh (AWAI-4308).
 * Builds the unsigned misc-only Recovery UKI and UEFI El Torito ISO from the Recovery v12 ram tree,
 * unsigned UKI, and ESP template. Signs nothing.
 */
export const BUILD_MISC_RECOVERY_STEP = String.raw`
import base64, gzip, hashlib, json, os, re, shutil, subprocess, sys
a = json.load(open(sys.argv[1])); result = sys.argv[2]
w = a["workdir"]
` + SHA256_FILE_PY + VALIDATE_HOST_PATH_PY + String.raw`
allow_any = bool(a.get("testMode"))
out = a.get("out") or os.path.join(w, "out")
ok, error, info = False, None, {}
try:
    ram_base = check_host_path(a["ramBase"], "ramBase", allow_any)
    base_efi = check_host_path(a["baseEfi"], "baseEfi", allow_any)
    esp_template = check_host_path(a["espTemplate"], "espTemplate", allow_any)
    out = check_host_path(out, "out", allow_any)
    os.makedirs(out, exist_ok=True)
    ram = os.path.join(out, "ram")
    if os.path.exists(ram):
        raise RuntimeError("ram already exists in " + out)
    subprocess.run(["cp", "-a", ram_base, ram], check=True, capture_output=True)
    for name, b64 in a["scripts"].items():
        if not re.fullmatch(r"[a-z0-9._-]+", name):
            raise ValueError("invalid script name: " + name)
        raw = base64.b64decode(b64)
        if hashlib.sha256(raw).hexdigest() != a["scriptsSha256"][name]:
            raise ValueError("digest mismatch for " + name)
        dst = os.path.join(ram, name)
        open(dst, "wb").write(raw); os.chmod(dst, 0o755)
    for drop in a["removeFiles"]:
        if not re.fullmatch(r"[a-z0-9._-]+", drop):
            raise ValueError("invalid remove file: " + drop)
        p = os.path.join(ram, drop)
        if os.path.lexists(p):
            os.remove(p)
    init_path = os.path.join(ram, "init")
    init_text = open(init_path, "r", encoding="utf-8").read()
    updated = init_text.replace("AWAI OS MEIJI SIGNED RECOVERY STARTED", "AWAI OS MEIJI MISC RECOVERY STARTED")
    if "MISC RECOVERY STARTED" not in updated:
        raise RuntimeError("MISC RECOVERY STARTED marker missing in ram/init")
    open(init_path, "w", encoding="utf-8").write(updated)
    entries = []
    for dp, dns, fns in os.walk(ram):
        rel_dp = "." if dp == ram else "./" + os.path.relpath(dp, ram)
        entries.append(rel_dp)
        for n in dns + fns:
            p = os.path.join(dp, n)
            if os.path.isdir(p) and not os.path.islink(p):
                continue
            entries.append("./" + os.path.relpath(p, ram))
    entries = sorted(set(entries), key=lambda s: s.encode("utf-8"))
    cpio_p = subprocess.run(["cpio", "-o", "-H", "newc", "-R", "0:0", "--quiet"], cwd=ram,
                            input=("\n".join(entries) + "\n").encode("utf-8"), check=True, capture_output=True)
    initrd_gz = os.path.join(out, "initrd-misc.gz")
    with open(initrd_gz, "wb") as raw_f:
        with gzip.GzipFile(filename="", mode="wb", compresslevel=9, mtime=0, fileobj=raw_f) as gz:
            gz.write(cpio_p.stdout)
    rebuild_raw = base64.b64decode(a["rebuildUkiPy"])
    if hashlib.sha256(rebuild_raw).hexdigest() != a["rebuildUkiPySha256"]:
        raise ValueError("rebuild-uki.py digest mismatch")
    rebuild_py = os.path.join(w, "rebuild-uki.py")
    open(rebuild_py, "wb").write(rebuild_raw)
    efi_out = os.path.join(out, "Awai-7735HS-Misc-Recovery-unsigned.efi")
    subprocess.run([sys.executable, "-I", rebuild_py, base_efi, initrd_gz, efi_out], check=True, capture_output=True, text=True)
    tree = os.path.join(out, "tree"); os.makedirs(tree, exist_ok=True)
    esp_img = os.path.join(tree, "esp.img")
    shutil.copyfile(esp_template, esp_img)
    subprocess.run(["mcopy", "-o", "-i", esp_img, efi_out, "::/EFI/BOOT/BOOTX64.EFI"], check=True, capture_output=True, text=True)
    iso_out = os.path.join(out, "Awai-7735HS-Misc-Recovery.iso")
    subprocess.run(["xorriso", "-as", "mkisofs", "-quiet", "-V", "AWAI_MISC_RECOVERY", "-e", "esp.img",
                    "-no-emul-boot", "-o", iso_out, tree], check=True, capture_output=True, text=True)
    info = {
        "out": out,
        "initrdSha256": sha256_file(initrd_gz),
        "efiPath": efi_out, "efiSha256": sha256_file(efi_out), "efiBytes": os.path.getsize(efi_out),
        "isoPath": iso_out, "isoSha256": sha256_file(iso_out), "isoBytes": os.path.getsize(iso_out),
    }
    ok = True
except (subprocess.CalledProcessError, OSError, RuntimeError, ValueError, KeyError) as exc:
    error = (str(exc) + " " + str(getattr(exc, "stderr", "") or ""))[-2000:]
json.dump({"ok": ok, "error": error, **info}, open(result, "w"))
`;

// ----------------------------------------------------------------------------- 6. stage-brave-apk

/**
 * stage-brave-apk step (as gad): replaces android/desktop/mainline-generic/brave/stage.sh (AWAI-4094).
 * Verifies the pinned LineageOS Mainline Generic revision, verifies the signed Brave x86_64 APK
 * (SHA-256, apksigner certificate digest, aapt2 badging, zipalign), stages Android.bp/product.mk/Brave.apk
 * atomically into vendor/awai/brave-dev, and applies product.patch idempotently.
 */
export const STAGE_BRAVE_APK_STEP = String.raw`
import base64, hashlib, json, os, re, shutil, subprocess, sys, tempfile
a = json.load(open(sys.argv[1])); result = sys.argv[2]
w = a["workdir"]
` + SHA256_FILE_PY + UNPACK_FILES_PY + VALIDATE_HOST_PATH_PY + String.raw`
EXPECTED_REV = "3d402dc58aa2086a960abd076204836259387a79"
EXPECTED_SIGNER = "9c2db70513515fdbfbbc585b3edf3d7123d4dc67c94ffd306361c1d79bbf18ac"
allow_any = bool(a.get("testMode"))
ok, error, info = False, None, {}
try:
    src = check_host_path(a["lineageRoot"], "lineageRoot", allow_any)
    apk = check_host_path(a["apk"], "apk", allow_any)
    tools = check_host_path(a["buildTools"], "buildTools", allow_any)
    repo = os.path.join(w, "repo")
    shutil.rmtree(repo, ignore_errors=True)
    unpack_files(repo, a["files"], a["filesSha256"])
    here = os.path.join(repo, "android/desktop/mainline-generic/brave")
    product_mk = open(os.path.join(here, "product.mk"), "r", encoding="utf-8").read()
    m = re.search(r"^awai_brave_sha256 := ([0-9a-f]{64})$", product_mk, re.M)
    if not m:
        raise RuntimeError("missing awai_brave_sha256 in product.mk")
    expected_sha = a.get("expectedSha256", m.group(1)) if allow_any else m.group(1)
    expected_rev = a.get("expectedRev", EXPECTED_REV) if allow_any else EXPECTED_REV
    device = os.path.join(src, "device/mainline/generic")
    target = os.path.join(src, "vendor/awai/brave-dev")
    head = subprocess.run(["git", "-C", device, "rev-parse", "HEAD"], check=True, capture_output=True, text=True).stdout.strip()
    if head != expected_rev:
        raise RuntimeError("Expected the pinned LineageOS Mainline Generic revision")
    if not os.path.isfile(apk):
        raise RuntimeError("Missing Brave APK: " + apk)

    def verify(verified_apk):
        if sha256_file(verified_apk) != expected_sha:
            raise RuntimeError("Unexpected Brave APK SHA-256")
        certs = subprocess.run([os.path.join(tools, "apksigner"), "verify", "--print-certs", verified_apk],
                               check=True, capture_output=True, text=True).stdout
        signers = re.findall(r"^Signer #[0-9]+ certificate SHA-256 digest: ([0-9a-fA-F]{64})$", certs, re.M)
        if signers != [EXPECTED_SIGNER]:
            raise RuntimeError("Unexpected Brave APK signing certificate")
        badging = subprocess.run([os.path.join(tools, "aapt2"), "dump", "badging", verified_apk],
                                 check=True, capture_output=True, text=True).stdout
        if "package: name='com.brave.browser' versionCode='430005908' versionName='1.100.59'" not in badging:
            raise RuntimeError("Unexpected Brave package or version")
        if "native-code: 'x86_64'" not in badging.splitlines():
            raise RuntimeError("Expected the Brave x86_64 APK")
        subprocess.run([os.path.join(tools, "zipalign"), "-c", "-P", "16", "4", verified_apk], check=True, capture_output=True)

    patch = os.path.join(here, "product.patch")
    rev_check = subprocess.run(["git", "-C", device, "apply", "--reverse", "--check", patch], capture_output=True)
    if rev_check.returncode == 0:
        apply_product = False
    else:
        subprocess.run(["git", "-C", device, "apply", "--check", patch], check=True, capture_output=True, text=True)
        apply_product = True

    if os.path.exists(target):
        for fn in ("Android.bp", "product.mk"):
            if open(os.path.join(here, fn), "rb").read() != open(os.path.join(target, fn), "rb").read():
                raise RuntimeError("Existing Brave staging directory has different build definitions: " + target)
        verify(os.path.join(target, "Brave.apk"))
        if open(apk, "rb").read() != open(os.path.join(target, "Brave.apk"), "rb").read():
            raise RuntimeError("Provided APK differs from the staged APK")
    else:
        os.makedirs(os.path.dirname(target), exist_ok=True)
        stage = tempfile.mkdtemp(prefix="brave-dev.", dir=os.path.dirname(target))
        try:
            for fn in ("Android.bp", "product.mk"):
                shutil.copyfile(os.path.join(here, fn), os.path.join(stage, fn))
            shutil.copyfile(apk, os.path.join(stage, "Brave.apk"))
            verify(os.path.join(stage, "Brave.apk"))
            os.chmod(stage, 0o755)
            for fn in ("Android.bp", "product.mk", "Brave.apk"):
                os.chmod(os.path.join(stage, fn), 0o644)
            os.rename(stage, target)
        except Exception:
            shutil.rmtree(stage, ignore_errors=True)
            raise

    if apply_product:
        ap = subprocess.run(["git", "-C", device, "apply", patch], capture_output=True, text=True)
        if ap.returncode != 0:
            subprocess.run(["git", "-C", device, "apply", "--reverse", "--check", patch], check=True, capture_output=True)

    info = {
        "target": target, "appliedPatch": apply_product,
        "apkSha256": sha256_file(os.path.join(target, "Brave.apk")),
        "androidBpSha256": sha256_file(os.path.join(target, "Android.bp")),
        "productMkSha256": sha256_file(os.path.join(target, "product.mk")),
    }
    ok = True
except (subprocess.CalledProcessError, OSError, RuntimeError, ValueError, KeyError) as exc:
    error = (str(exc) + " " + str(getattr(exc, "stderr", "") or ""))[-2000:]
json.dump({"ok": ok, "error": error, **info}, open(result, "w"))
`;

// ----------------------------------------------------------------------------- 7. stage-setupwizard-apk

/**
 * stage-setupwizard-apk step (as gad): replaces android/desktop/mainline-generic/stage-setupwizard.sh (AWAI-4308).
 * Verifies the signed LineageSetupWizard APK (SHA-256, platform key cert, package name, FactoryResetReceiver),
 * replaces the directory without writing through hard links, updates META/apkcerts.txt atomically to PRESIGNED,
 * and returns SHA-256 digests of the installed APK and apkcerts.txt.
 */
export const STAGE_SETUPWIZARD_STEP = String.raw`
import hashlib, json, os, re, shutil, subprocess, sys
a = json.load(open(sys.argv[1])); result = sys.argv[2]
` + SHA256_FILE_PY + VALIDATE_HOST_PATH_PY + String.raw`
PLATFORM = "f4387023c0e9c3bac91e0d74ae8b9ee72f9b84a6173011030bfe2aea634ac819"
allow_any = bool(a.get("testMode"))
ok, error, info = False, None, {}
try:
    work = check_host_path(a["targetFilesDir"], "targetFilesDir", allow_any)
    apk = check_host_path(a["apk"], "apk", allow_any)
    sha = a["apkSha256"]
    if not re.fullmatch(r"[0-9a-f]{64}", sha):
        raise ValueError("REFUSED invalid apkSha256")
    tools_bin = check_host_path(a["toolsBin"], "toolsBin", allow_any)
    app = os.path.join(work, "SYSTEM/system_ext/priv-app/LineageSetupWizard")
    certs = os.path.join(work, "META/apkcerts.txt")
    if sha256_file(apk) != sha:
        raise RuntimeError("REFUSED the APK is not the one named")
    sig_out = subprocess.run([os.path.join(tools_bin, "apksigner"), "verify", "--print-certs", apk],
                             check=True, capture_output=True, text=True).stdout
    if ("certificate SHA-256 digest: " + PLATFORM) not in sig_out:
        raise RuntimeError("REFUSED the APK is not signed with the platform key")
    badging = subprocess.run([os.path.join(tools_bin, "aapt2"), "dump", "badging", apk],
                             check=True, capture_output=True, text=True).stdout
    if not re.search(r"^package: name='org\.lineageos\.setupwizard'", badging, re.M):
        raise RuntimeError("REFUSED the APK is not Setup Wizard")
    xmltree = subprocess.run([os.path.join(tools_bin, "aapt2"), "dump", "xmltree", "--file", "AndroidManifest.xml", apk],
                             check=True, capture_output=True, text=True).stdout
    if 'receiver.FactoryResetReceiver"' not in xmltree:
        raise RuntimeError("REFUSED this Setup Wizard leaves the factory reset open (AWAI-4308)")
    if not os.path.isfile(os.path.join(app, "LineageSetupWizard.apk")) or os.path.lexists(app + ".old"):
        raise RuntimeError("REFUSED unexpected target files")
    certs_lines = open(certs, "r", encoding="utf-8").read().splitlines(keepends=True)
    matches = [i for i, l in enumerate(certs_lines) if l.startswith('name="LineageSetupWizard.apk" ')]
    if len(matches) != 1:
        raise RuntimeError("REFUSED unexpected apkcerts.txt")
    idx = matches[0]
    replaced = re.sub(r'certificate="[^"]*" private_key="[^"]*"', 'certificate="PRESIGNED" private_key=""', certs_lines[idx], count=1)
    if not replaced.startswith('name="LineageSetupWizard.apk" certificate="PRESIGNED" private_key=""'):
        raise RuntimeError("REFUSED unexpected apkcerts.txt")
    new_lines = list(certs_lines); new_lines[idx] = replaced
    certs_new = certs + ".new"
    open(certs_new, "w", encoding="utf-8").writelines(new_lines)
    # Replace directory without writing through hard links; old oat/ is removed too.
    os.rename(app, app + ".old")
    os.mkdir(app, 0o755)
    dst_apk = os.path.join(app, "LineageSetupWizard.apk")
    shutil.copyfile(apk, dst_apk); os.chmod(dst_apk, 0o644)
    shutil.rmtree(app + ".old")
    os.replace(certs_new, certs)
    installed_sha = sha256_file(dst_apk)
    if installed_sha != sha:
        raise RuntimeError("REFUSED installed APK readback mismatch")
    info = {
        "apkSha256": installed_sha,
        "apkcertsSha256": sha256_file(certs),
        "marker": "SETUPWIZARD_REPLACED",
    }
    ok = True
except (subprocess.CalledProcessError, OSError, RuntimeError, ValueError, KeyError) as exc:
    error = (str(exc) + " " + str(getattr(exc, "stderr", "") or ""))[-2000:]
json.dump({"ok": ok, "error": error, **info}, open(result, "w"))
`;

// ----------------------------------------------------------------------------- 8. ab-packaging-check

/**
 * ab-packaging-check step (as gad): replaces the 5 scripts under android/desktop/mainline-generic/ab/:
 *   profile=standard,     check=boot-packaging      (ab/check-boot-packaging.sh)
 *   profile=protected-v3, check=boot-packaging      (ab/protected-v3/check-boot-packaging.sh)
 *   profile=standard|protected-v3, check=first-stage-fstab (ab/check-first-stage-fstab.sh)
 *   profile=standard,     check=stage-first-stage   (ab/stage-first-stage-candidate.sh)
 *   profile=protected-v3, check=stage-boot-state-hal (ab/protected-v3/stage-boot-state-hal.sh)
 */
export const AB_PACKAGING_CHECK_STEP = String.raw`
import base64, gzip, hashlib, json, os, re, shutil, subprocess, sys, tempfile
a = json.load(open(sys.argv[1])); result = sys.argv[2]
w = a["workdir"]
` + SHA256_FILE_PY + UNPACK_FILES_PY + VALIDATE_HOST_PATH_PY + String.raw`
MKBOOTIMG_REV = "4a27dd13adf9846e12d585d6fe99a375ebb58396"
VENDOR_MAINLINE_REV = "a3baa61e40ab74294ca0063b81155f259c855e6b"
HARDWARE_MAINLINE_REV = "2856c8d4c52007add6f79480dba29987ec68c6b0"
SHARED_PERSIST_SHA = "67cabbb7b31d8b7c84f4dcf088fb882f464893b084775f5cb000105166162fc8"
allow_any = bool(a.get("testMode"))
ok, error, info = False, None, {}

def fixture_mk_text(v3):
    sys_ext = "TARGET_COPY_OUT_SYSTEM_EXT := system/system_ext\n" if v3 else ""
    board_inc = "include $(PACKAGING)/../boot-image-board.mk\n" if v3 else "include $(PACKAGING)/boot-image-board.mk\n"
    copy_checks = (
        "\t@test '$(filter-out %/init_dev_config_override.rc,$(PRODUCT_COPY_FILES))' = "
        "'device/mainline/generic/awai-ab/fstab.generic_awai_ab:vendor_ramdisk/system/etc/fstab.generic_awai_ab "
        "device/mainline/generic/awai-ab/fstab.generic_awai_ab:vendor/etc/fstab.generic_awai_ab "
        "device/mainline/generic/awai-ab/init.awai_ab_persist.rc:system/system_ext/etc/init/init.awai_ab_persist.rc'\n"
        "\t@test '$(filter %/init_dev_config_override.rc,$(PRODUCT_COPY_FILES))' = "
        "'device/mainline/generic/awai-ab/init_dev_config_override.rc:system/system_ext/etc/init/init_dev_config_override.rc'\n"
    ) if v3 else (
        "\t@test '$(PRODUCT_COPY_FILES)' = "
        "'device/mainline/generic/awai-ab/fstab.generic_awai_ab:vendor_ramdisk/system/etc/fstab.generic_awai_ab "
        "device/mainline/generic/awai-ab/fstab.generic_awai_ab:vendor/etc/fstab.generic_awai_ab "
        "device/mainline/generic/awai-ab/init.awai_ab_persist.rc:vendor/etc/init/init.awai_ab_persist.rc'\n"
    )
    return (
        "TARGET_DEVICE := Generic_x86_64\n"
        "TARGET_COPY_OUT_VENDOR_RAMDISK := vendor_ramdisk\n"
        "TARGET_COPY_OUT_VENDOR := vendor\n" + sys_ext +
        "BOARD_BOOTIMAGE_PARTITION_SIZE := 1048576\n"
        "BOARD_VENDOR_BOOTIMAGE_PARTITION_SIZE := 1048576\n"
        "BOARD_VENDOR_RAMDISK_KERNEL_MODULES_LOAD := erofs.ko ext4.ko\n"
        "BOARD_KERNEL_CMDLINE := androidboot.verifiedbootstate=orange androidboot.selinux=permissive rdinit=/system/bin/generic_init androidboot.slot_suffix=_b firmware_class.path=/mnt/vendor/firmware/\n"
        "BOARD_BOOTCONFIG := androidboot.fstab_suffix=legacy androidboot.awai_ab_handoff=stale androidboot.boot_part_uuid=stale androidboot.awai_ab_persist_part_uuid=stale androidboot.vbmeta.digest=stale\n"
        "TARGET_PRODUCT_PROP := vendor/other/product.prop device/mainline/generic/configs/properties/product.prop\n"
        "ifeq ($(CHECK_RELEASE_ADB),true)\n"
        "BOARD_KERNEL_CMDLINE += androidboot.insecure_adb=true\n"
        "BOARD_BOOTCONFIG += androidboot.first_stage_console=3\n"
        "endif\n"
        "ifneq ($(PRODUCT_ONLY),true)\n" + board_inc + "endif\n"
        "include $(PACKAGING)/boot-image-product.mk\n"
        ".PHONY: check\ncheck:\n"
        "\t@test '$(BOARD_BOOT_HEADER_VERSION):$(BOARD_KERNEL_PAGESIZE):$(BOARD_AVB_ENABLE)' = '4:4096:true'\n"
        "\t@test '$(PRODUCT_BUILD_BOOT_IMAGE):$(PRODUCT_BUILD_VENDOR_BOOT_IMAGE):$(PRODUCT_BUILD_INIT_BOOT_IMAGE)' = 'true:true:false'\n"
        "\t@test '$(BOARD_KERNEL_CMDLINE)' = 'rdinit=/system/bin/generic_init firmware_class.path=/vendor/firmware'\n"
        "\t@test '$(strip $(BOARD_BOOTCONFIG))' = 'androidboot.fstab_suffix=generic_awai_ab'\n"
        "\t@test '$(BOARD_AVB_KEY_PATH)' = 'key.pem'\n"
        "\t@test '$(BOARD_VENDOR_RAMDISK_KERNEL_MODULES_LOAD)' = 'erofs.ko ext4.ko nvme.ko'\n" + copy_checks +
        "\t@test '$(BOARD_VENDOR_SEPOLICY_DIRS)' = 'device/mainline/generic/awai-ab/sepolicy'\n"
        ".PHONY: check-release-adb\ncheck-release-adb:\n"
        "\t@test '$(TARGET_PRODUCT_PROP)' = 'vendor/other/product.prop'\n"
        "\t@test '$(BOARD_KERNEL_CMDLINE)' = 'rdinit=/system/bin/generic_init firmware_class.path=/vendor/firmware'\n"
        "\t@test '$(strip $(BOARD_BOOTCONFIG))' = 'androidboot.fstab_suffix=generic_awai_ab'\n"
        ".PHONY: check-development-adb\ncheck-development-adb:\n"
        "\t@test '$(TARGET_PRODUCT_PROP)' = 'vendor/other/product.prop device/mainline/generic/configs/properties/product.prop'\n"
        "\t@test '$(BOARD_KERNEL_CMDLINE)' = 'rdinit=/system/bin/generic_init androidboot.insecure_adb=true firmware_class.path=/vendor/firmware'\n"
        "\t@test '$(strip $(BOARD_BOOTCONFIG))' = 'androidboot.first_stage_console=3 androidboot.fstab_suffix=generic_awai_ab'\n"
    )

def cpio_extract(gz_path, member):
    raw = gzip.decompress(open(gz_path, "rb").read())
    pos = 0
    while pos + 110 <= len(raw):
        magic = raw[pos:pos + 6]
        if magic not in (b"070701", b"070702"):
            raise RuntimeError("unexpected cpio magic: %r" % magic)
        fsize = int(raw[pos + 54:pos + 62], 16)
        nsize = int(raw[pos + 94:pos + 102], 16)
        name_start = pos + 110
        name = raw[name_start:name_start + nsize].rstrip(b"\0").decode("utf-8", "replace")
        data_start = (name_start + nsize + 3) & ~3
        data_end = data_start + fsize
        if name == "TRAILER!!!":
            break
        if name.lstrip("./") == member.lstrip("./"):
            return raw[data_start:data_end]
        pos = (data_end + 3) & ~3
    raise RuntimeError("member not found in cpio: " + member)

try:
    profile = a["profile"]; check = a["check"]
    if profile not in ("standard", "protected-v3"):
        raise ValueError("invalid profile")
    if check not in ("boot-packaging", "first-stage-fstab", "stage-first-stage", "stage-boot-state-hal"):
        raise ValueError("invalid check")
    repo = os.path.join(w, "repo")
    shutil.rmtree(repo, ignore_errors=True)
    unpack_files(repo, a["files"], a["filesSha256"])
    ab_dir = os.path.join(repo, "android/desktop/mainline-generic/ab")
    here = os.path.join(ab_dir, "protected-v3") if profile == "protected-v3" else ab_dir

    if check == "boot-packaging":
        src = check_host_path(a["lineageRoot"], "lineageRoot", allow_any)
        out = check_host_path(a.get("out") or os.path.join(w, "out"), "out", allow_any)
        expected_mk = a.get("expectedMkbootimgRev", MKBOOTIMG_REV) if allow_any else MKBOOTIMG_REV
        got_mk = subprocess.run(["git", "-C", os.path.join(src, "system/tools/mkbootimg"), "rev-parse", "HEAD"],
                                check=True, capture_output=True, text=True).stdout.strip()
        if got_mk != expected_mk:
            raise RuntimeError("Use the pinned mkbootimg source checkout.")
        os.makedirs(out, exist_ok=True)
        fixture = tempfile.mkdtemp(prefix="generic-boot.", dir=out)
        open(os.path.join(fixture, "fixture.mk"), "w").write(fixture_mk_text(profile == "protected-v3"))

        def mk(extra, expect_fail=None):
            p = subprocess.run(["make", "--no-print-directory", "-f", "fixture.mk", "PACKAGING=" + here, *extra],
                               cwd=fixture, capture_output=True, text=True)
            comb = p.stdout + p.stderr
            if expect_fail is not None:
                if p.returncode == 0 or expect_fail not in comb:
                    raise RuntimeError("expected make failure containing %r, rc=%d: %s" % (expect_fail, p.returncode, comb[-500:]))
            elif p.returncode != 0:
                raise RuntimeError("make failed: " + comb[-1000:])

        mk(["check"], "Set AWAI_GENERIC_AB_BOOT_PACKAGING=true")
        mk(["PRODUCT_ONLY=true", "check"], "Set AWAI_GENERIC_AB_BOOT_PACKAGING=true")
        mk(["AWAI_GENERIC_AB_BOOT_PACKAGING=true", "BOARD_AVB_KEY_PATH=inherited-test-key.pem",
            "BOARD_AVB_ALGORITHM=SHA256_RSA2048", "BOARD_AVB_ROLLBACK_INDEX=7", "check"], "Supply the root AVB signing key")
        mk(["AWAI_GENERIC_AB_BOOT_PACKAGING=true", "AWAI_GENERIC_AB_AVB_KEY_PATH=key.pem",
            "BOARD_AVB_KEY_PATH=inherited-test-key.pem", "BOARD_AVB_ALGORITHM=SHA256_RSA2048",
            "BOARD_AVB_ROLLBACK_INDEX=7", "check"], "Existing BOARD_AVB_KEY_PATH conflicts")
        mk(["AWAI_GENERIC_AB_BOOT_PACKAGING=true", "AWAI_GENERIC_AB_AVB_KEY_PATH=external/avb/test/data/testkey_rsa4096.pem",
            "BOARD_AVB_ALGORITHM=SHA256_RSA4096", "BOARD_AVB_ROLLBACK_INDEX=7", "check"], "Stock AVB test-key paths are unavailable")
        for outside in ("/outside/key.pem", "../outside/key.pem"):
            mk(["AWAI_GENERIC_AB_BOOT_PACKAGING=true", "AWAI_GENERIC_AB_AVB_KEY_PATH=" + outside,
                "BOARD_AVB_ALGORITHM=SHA256_RSA2048", "BOARD_AVB_ROLLBACK_INDEX=7", "check"],
               "Point AWAI_GENERIC_AB_AVB_KEY_PATH at a path inside")
        mk(["AWAI_GENERIC_AB_BOOT_PACKAGING=true", "AWAI_GENERIC_AB_AVB_KEY_PATH=key.pem",
            "BOARD_AVB_ALGORITHM=NONE", "BOARD_AVB_ROLLBACK_INDEX=7", "check"], "Supply a SHA256 RSA root AVB signing algorithm")
        mk(["AWAI_GENERIC_AB_BOOT_PACKAGING=true", "AWAI_GENERIC_AB_AVB_KEY_PATH=key.pem",
            "BOARD_AVB_ALGORITHM=SHA256_RSA2048", "BOARD_AVB_ROLLBACK_INDEX=7", "check"])
        for variant, goal in (("user", "check-release-adb"), ("userdebug", "check-development-adb")):
            mk(["AWAI_GENERIC_AB_BOOT_PACKAGING=true", "AWAI_GENERIC_AB_AVB_KEY_PATH=key.pem",
                "BOARD_AVB_ALGORITHM=SHA256_RSA2048", "BOARD_AVB_ROLLBACK_INDEX=7",
                "TARGET_BUILD_VARIANT=" + variant, "CHECK_RELEASE_ADB=true", goal])

        verifier = os.path.join(src, "out/host/linux-x86/bin/host_init_verifier")
        subprocess.run([verifier, os.path.join(here, "init.awai_ab_persist.rc")], check=True, capture_output=True, text=True)
        if profile == "protected-v3":
            for sub in ("system", "system_ext", "vendor"):
                os.makedirs(os.path.join(fixture, "init-layout", sub, "etc/init"), exist_ok=True)
            init_rc = open(os.path.join(src, "system/core/rootdir/init.rc"), "r", encoding="utf-8").read().splitlines()
            block, inside = [], False
            for line in init_rc:
                if line.startswith("service init_dev_config "):
                    inside = True
                if inside:
                    block.append(line)
                    if line == "":
                        break
            if not block:
                raise RuntimeError("service init_dev_config not found in init.rc")
            open(os.path.join(fixture, "init-layout/system/etc/init/platform-service.rc"), "w").write("\n".join(block) + "\n")
            shutil.copyfile(os.path.join(here, "init_dev_config_override.rc"),
                            os.path.join(fixture, "init-layout/vendor/etc/init/init_dev_config_override.rc"))
            neg = subprocess.run([verifier, "--out_system", os.path.join(fixture, "init-layout/system"),
                                  "--out_vendor", os.path.join(fixture, "init-layout/vendor")], capture_output=True, text=True)
            if neg.returncode == 0 or "across the treble boundary" not in (neg.stdout + neg.stderr):
                raise RuntimeError("cross-Treble negative control failed")
            os.rename(os.path.join(fixture, "init-layout/vendor/etc/init/init_dev_config_override.rc"),
                      os.path.join(fixture, "init-layout/system_ext/etc/init/init_dev_config_override.rc"))
            subprocess.run([verifier, "--out_system", os.path.join(fixture, "init-layout/system"),
                            "--out_system_ext", os.path.join(fixture, "init-layout/system_ext")], check=True, capture_output=True, text=True)

        mkbootimg = os.path.join(src, "system/tools/mkbootimg/mkbootimg.py")
        unpack_bootimg = os.path.join(src, "system/tools/mkbootimg/unpack_bootimg.py")
        mkbootfs = os.path.join(src, "out/host/linux-x86/bin/mkbootfs")
        avbtool = os.path.join(src, "out/host/linux-x86/bin/avbtool")
        os.makedirs(os.path.join(fixture, "generic/system/bin"))
        os.makedirs(os.path.join(fixture, "vendor/system/etc"))
        open(os.path.join(fixture, "kernel"), "wb").write(b"kernel fixture\n")
        gi = os.path.join(fixture, "generic/system/bin/generic_init")
        open(gi, "wb").write(b"generic_init fixture\n"); os.chmod(gi, 0o755)
        shutil.copyfile(os.path.join(here, "fstab.generic_awai_ab"), os.path.join(fixture, "vendor/system/etc/fstab.generic_awai_ab"))
        for tree_name, gz_name in (("generic", "generic_ramdisk.gz"), ("vendor", "vendor_ramdisk.gz")):
            raw = subprocess.run([mkbootfs, os.path.join(fixture, tree_name)], check=True, capture_output=True).stdout
            with open(os.path.join(fixture, gz_name), "wb") as raw_f:
                with gzip.GzipFile(filename="", mode="wb", mtime=0, fileobj=raw_f) as gz:
                    gz.write(raw)
        open(os.path.join(fixture, "vendor_bootconfig.txt"), "wb").write(b'androidboot.fstab_suffix = "generic_awai_ab"\n')
        subprocess.run([sys.executable, mkbootimg, "--header_version", "4", "--kernel", "kernel",
                        "--ramdisk", "generic_ramdisk.gz", "--output", "boot.img"], cwd=fixture, check=True, capture_output=True)
        subprocess.run([sys.executable, mkbootimg, "--header_version", "4", "--pagesize", "4096",
                        "--vendor_boot", "vendor_boot.img", "--vendor_cmdline", "rdinit=/system/bin/generic_init",
                        "--vendor_bootconfig", "vendor_bootconfig.txt", "--vendor_ramdisk", "vendor_ramdisk.gz"],
                       cwd=fixture, check=True, capture_output=True)
        subprocess.run([sys.executable, unpack_bootimg, "--boot_img", "boot.img", "--out", "unpacked/boot"], cwd=fixture, check=True, capture_output=True)
        subprocess.run([sys.executable, unpack_bootimg, "--boot_img", "vendor_boot.img", "--out", "unpacked/vendor"], cwd=fixture, check=True, capture_output=True)
        for p1, p2 in (("kernel", "unpacked/boot/kernel"), ("generic_ramdisk.gz", "unpacked/boot/ramdisk"),
                       ("vendor_ramdisk.gz", "unpacked/vendor/vendor_ramdisk00"), ("vendor_bootconfig.txt", "unpacked/vendor/bootconfig")):
            if open(os.path.join(fixture, p1), "rb").read() != open(os.path.join(fixture, p2), "rb").read():
                raise RuntimeError("unpacked mismatch: " + p1)
        if cpio_extract(os.path.join(fixture, "unpacked/vendor/vendor_ramdisk00"), "system/etc/fstab.generic_awai_ab") != open(os.path.join(here, "fstab.generic_awai_ab"), "rb").read():
            raise RuntimeError("extracted fstab mismatch")
        if cpio_extract(os.path.join(fixture, "unpacked/boot/ramdisk"), "system/bin/generic_init") != open(gi, "rb").read():
            raise RuntimeError("extracted generic_init mismatch")
        for key_name in ("key.pem", "wrong-key.pem"):
            subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out", key_name],
                           cwd=fixture, check=True, capture_output=True)
            os.chmod(os.path.join(fixture, key_name), 0o600)
        subprocess.run([avbtool, "add_hash_footer", "--image", "boot.img", "--partition_name", "boot", "--partition_size", "1048576"], cwd=fixture, check=True, capture_output=True)
        subprocess.run([avbtool, "add_hash_footer", "--image", "vendor_boot.img", "--partition_name", "vendor_boot", "--partition_size", "1048576"], cwd=fixture, check=True, capture_output=True)
        subprocess.run([avbtool, "make_vbmeta_image", "--output", "vbmeta.img", "--key", "key.pem", "--algorithm", "SHA256_RSA2048",
                        "--rollback_index", "7", "--include_descriptors_from_image", "boot.img", "--include_descriptors_from_image", "vendor_boot.img"],
                       cwd=fixture, check=True, capture_output=True)
        subprocess.run([avbtool, "verify_image", "--image", "vbmeta.img", "--key", "key.pem"], cwd=fixture, check=True, capture_output=True)
        info_txt = subprocess.run([avbtool, "info_image", "--image", "vbmeta.img"], cwd=fixture, check=True, capture_output=True, text=True).stdout
        if not re.search(r"^Rollback Index:\s+7$", info_txt, re.M):
            raise RuntimeError("rollback index 7 not in vbmeta info")
        vb_dig = subprocess.run([avbtool, "calculate_vbmeta_digest", "--image", "vbmeta.img", "--hash_algorithm", "sha256"],
                                cwd=fixture, check=True, capture_output=True, text=True).stdout.strip()
        wk = subprocess.run([avbtool, "verify_image", "--image", "vbmeta.img", "--key", "wrong-key.pem"], cwd=fixture, capture_output=True, text=True)
        if wk.returncode == 0 or "does not match given key" not in (wk.stdout + wk.stderr):
            raise RuntimeError("wrong root key was accepted")
        for part in ("boot", "vendor_boot"):
            img_p = os.path.join(fixture, part + ".img")
            bak_p = os.path.join(fixture, part + ".valid.img")
            shutil.copyfile(img_p, bak_p)
            try:
                with open(img_p, "r+b") as f:
                    f.seek(4096); f.write(b"X")
                tp = subprocess.run([avbtool, "verify_image", "--image", "vbmeta.img", "--key", "key.pem"], cwd=fixture, capture_output=True, text=True)
                if tp.returncode == 0 or not re.search(r"digest of .* does not match", tp.stdout + tp.stderr):
                    raise RuntimeError("tampered %s image was accepted" % part)
            finally:
                os.replace(bak_p, img_p)
        subprocess.run([avbtool, "verify_image", "--image", "vbmeta.img", "--key", "key.pem"], cwd=fixture, check=True, capture_output=True)
        info = {
            "profile": profile, "check": check, "fixture": fixture,
            "vbmetaDigest": vb_dig,
            "sha256": {n: sha256_file(os.path.join(fixture, n)) for n in ("boot.img", "vendor_boot.img", "vbmeta.img")},
        }

    elif check == "first-stage-fstab":
        src = check_host_path(a["lineageRoot"], "lineageRoot", allow_any)
        out = check_host_path(a.get("out") or os.path.join(w, "out"), "out", allow_any)
        os.makedirs(out, exist_ok=True)
        toolchain = os.path.join(src, "prebuilts/clang/host/linux-x86/clang-r596125")
        host_lib = os.path.join(src, "out/host/linux-x86/lib64")
        fstab_lib = os.path.join(src, "out/soong/.intermediates/system/fs/fs_mgr/libfstab/libfstab/linux_glibc_x86_64_static/libfstab.a")
        sym = "_Z22fs_mgr_get_boot_configRKNSt3__112basic_stringIcNS_11char_traitsIcEENS_9allocatorIcEEEEPS5_"
        binary = os.path.join(out, "check-first-stage-fstab")
        subprocess.run([os.path.join(toolchain, "bin/clang++"), "-std=c++20", "-stdlib=libc++",
                        "-fsanitize=undefined", "-fsanitize-minimal-runtime",
                        "-I", os.path.join(toolchain, "include/c++/v1"),
                        "-I", os.path.join(src, "system/fs/fs_mgr/libfstab/include"),
                        "-I", os.path.join(src, "vendor/mainline/services/generic_init"),
                        os.path.join(here, "check-first-stage-fstab.cpp"), fstab_lib,
                        "-L", host_lib, "-Wl,-rpath," + host_lib, "-Wl,--wrap=" + sym,
                        "-lbase", "-llog", "-o", binary], cwd=src, check=True, capture_output=True, text=True)
        run_out = subprocess.run([binary, os.path.join(here, "fstab.generic_awai_ab")], check=True, capture_output=True, text=True).stdout
        info = {
            "profile": profile, "check": check, "binary": binary,
            "binarySha256": sha256_file(binary),
            "fstabSha256": sha256_file(os.path.join(here, "fstab.generic_awai_ab")),
            "output": run_out[-2000:],
        }

    elif check == "stage-first-stage":
        src = check_host_path(a["lineageRoot"], "lineageRoot", allow_any)
        vendor = os.path.join(src, "vendor/mainline")
        init_dir = "services/generic_init"
        hdr = init_dir + "/first_stage_awai_ab.h"
        phdr = init_dir + "/first_stage_awai_ab_persist.h"
        expected_rev = a.get("expectedVendorRev", VENDOR_MAINLINE_REV) if allow_any else VENDOR_MAINLINE_REV
        head = subprocess.run(["git", "-C", vendor, "rev-parse", "HEAD"], check=True, capture_output=True, text=True).stdout.strip()
        dirty = subprocess.run(["git", "-C", vendor, "status", "--porcelain", "--", init_dir + "/first_stage_init.cpp", hdr, phdr],
                               check=True, capture_output=True, text=True).stdout.strip()
        if head != expected_rev or dirty or os.path.lexists(os.path.join(vendor, hdr)) or os.path.lexists(os.path.join(vendor, phdr)):
            raise RuntimeError("Use a clean Generic init checkout at " + expected_rev)
        patch = os.path.join(here, "generic-init-first-stage.patch")
        subprocess.run(["git", "-C", vendor, "apply", "--check", patch], check=True, capture_output=True, text=True)
        subprocess.run(["git", "-C", vendor, "apply", patch], check=True, capture_output=True, text=True)
        for src_name, dst_rel in (("first_stage_awai_ab.h", hdr), ("first_stage_awai_ab_persist.h", phdr)):
            dst = os.path.join(vendor, dst_rel)
            shutil.copyfile(os.path.join(here, src_name), dst); os.chmod(dst, 0o644)
        info = {
            "profile": profile, "check": check, "vendor": vendor,
            "sha256": {
                "first_stage_init.cpp": sha256_file(os.path.join(vendor, init_dir, "first_stage_init.cpp")),
                "first_stage_awai_ab.h": sha256_file(os.path.join(vendor, hdr)),
                "first_stage_awai_ab_persist.h": sha256_file(os.path.join(vendor, phdr)),
            },
        }

    elif check == "stage-boot-state-hal":
        if profile != "protected-v3":
            raise ValueError("stage-boot-state-hal requires profile=protected-v3")
        hw = os.path.realpath(check_host_path(a["hardwareRoot"], "hardwareRoot", allow_any))
        header = check_host_path(a["sharedPersistHeader"], "sharedPersistHeader", allow_any)
        module = "grub/libgrub_boot_control"
        service = "interfaces/boot/grub/android.hardware.boot-service.grub.rc"
        expected_hw = a.get("expectedHardwareRev", HARDWARE_MAINLINE_REV) if allow_any else HARDWARE_MAINLINE_REV
        expected_hdr = a.get("expectedHeaderSha256", SHARED_PERSIST_SHA) if allow_any else SHARED_PERSIST_SHA
        if subprocess.run(["git", "-C", hw, "rev-parse", "HEAD"], check=True, capture_output=True, text=True).stdout.strip() != expected_hw:
            raise RuntimeError("unexpected hardware/mainline/common HEAD")
        if sha256_file(header) != expected_hdr:
            raise RuntimeError("shared-persist.h SHA-256 mismatch")
        if subprocess.run(["git", "-C", hw, "status", "--porcelain", "--", module, service], check=True, capture_output=True, text=True).stdout.strip():
            raise RuntimeError("hardware/mainline/common is dirty")
        mod_path = os.path.join(hw, module)
        if os.path.realpath(mod_path) != mod_path:
            raise RuntimeError("module directory must not traverse symlinks")
        staged_names = ("AwaiBootState.cpp", "AwaiBootState.h", "shared-persist.h",
                        "boot-state-record.c", "boot-state-record.h", "boot-state-android.c", "boot-state-android.h")
        for fn in staged_names:
            if os.path.lexists(os.path.join(mod_path, fn)):
                raise RuntimeError("file already exists: " + fn)
        for p_name in ("mainline-grub-boot-state.patch", "mainline-boot-control-kmsg.patch"):
            subprocess.run(["git", "-C", hw, "apply", "--check", os.path.join(here, p_name)], check=True, capture_output=True, text=True)
        for p_name in ("mainline-grub-boot-state.patch", "mainline-boot-control-kmsg.patch"):
            subprocess.run(["git", "-C", hw, "apply", os.path.join(here, p_name)], check=True, capture_output=True, text=True)
        efi_dir = os.path.join(repo, "android/desktop/mainline-generic/efi")
        for fn in ("AwaiBootState.cpp", "AwaiBootState.h"):
            dst = os.path.join(mod_path, fn); shutil.copyfile(os.path.join(here, fn), dst); os.chmod(dst, 0o644)
        for fn in ("boot-state-record.c", "boot-state-record.h", "boot-state-android.c", "boot-state-android.h"):
            dst = os.path.join(mod_path, fn); shutil.copyfile(os.path.join(efi_dir, fn), dst); os.chmod(dst, 0o644)
        dst_hdr = os.path.join(mod_path, "shared-persist.h")
        shutil.copyfile(header, dst_hdr); os.chmod(dst_hdr, 0o644)
        info = {
            "profile": profile, "check": check, "hardwareRoot": hw,
            "sha256": {fn: sha256_file(os.path.join(mod_path, fn)) for fn in staged_names},
        }
    ok = True
except (subprocess.CalledProcessError, OSError, RuntimeError, ValueError, KeyError) as exc:
    error = (str(exc) + " " + str(getattr(exc, "stderr", "") or ""))[-2000:]
json.dump({"ok": ok, "error": error, **info}, open(result, "w"))
`;

// ----------------------------------------------------------------------------- 9. ota-reference-build

/**
 * ota-reference-build step (as gad): replaces android/desktop/ota-reference-check/{ab-build,ab-ota}.sh (AWAI-3064).
 * Runs Android Soong directly (build/soong/soong_ui.bash --make-mode, no shell) for the upstream
 * lineage_virtio_x86_64 reference target (v1 build in ab-build mode; v2 + testkey/wrongkey OTA packages
 * in ab-ota mode). Uses ONLY the AOSP testkey and throwaway wrong key, never any product key.
 */
export const OTA_REFERENCE_BUILD_STEP = String.raw`
import glob, hashlib, json, os, re, shutil, subprocess, sys, time, zipfile
a = json.load(open(sys.argv[1])); result = sys.argv[2]
w = a["workdir"]
` + SHA256_FILE_PY + VALIDATE_HOST_PATH_PY + String.raw`
allow_any = bool(a.get("testMode"))
ok, error, info = False, None, {}

def read_build_props(zip_path):
    out = {}
    with zipfile.ZipFile(zip_path) as zf:
        for line in zf.read("SYSTEM/build.prop").decode("utf-8", "replace").splitlines():
            for k in ("ro.build.date.utc", "ro.build.version.incremental"):
                if line.startswith(k + "="):
                    out[k] = line.split("=", 1)[1]
    return out

try:
    mode = a["mode"]
    if mode not in ("ab-build", "ab-ota"):
        raise ValueError("mode must be ab-build or ab-ota")
    root = check_host_path(a["buildRoot"], "buildRoot", allow_any)
    src = os.path.join(root, "src")
    jobs = int(a.get("jobs", 16))
    if not (1 <= jobs <= 64):
        raise ValueError("jobs out of range")
    variant = a.get("variant", "userdebug")
    if variant not in ("userdebug", "user"):
        raise ValueError("invalid variant")
    soong = os.path.join(src, "build/soong/soong_ui.bash")
    if not os.path.isfile(soong):
        raise RuntimeError("missing Soong entrypoint: " + soong)
    env = dict(os.environ,
               PATH=os.path.join(root, "bin") + ":" + os.path.join(os.path.expanduser("~"), ".cargo/bin") + ":" + os.environ.get("PATH", "/usr/bin:/bin"),
               USE_CCACHE="1", CCACHE_EXEC="/usr/bin/ccache", CCACHE_DIR=os.path.join(root, "ccache"),
               ROOMSERVICE_DRYRUN="true", TARGET_PRODUCT="lineage_virtio_x86_64", TARGET_BUILD_VARIANT=variant)
    if a.get("targetRelease"):
        env["TARGET_RELEASE"] = a["targetRelease"]
    prod_out = os.path.join(src, "out/target/product/virtio_x86_64")
    tf_zip = os.path.join(prod_out, "obj/PACKAGING/target_files_intermediates/lineage_virtio_x86_64-target_files.zip")

    if mode == "ab-build":
        p = subprocess.run([soong, "--make-mode", "-j%d" % jobs, "target-files-package", "otatools", "diskimage-vda"],
                           cwd=src, env=env, capture_output=True, text=True)
        if p.returncode != 0:
            raise RuntimeError("AB_FAILED: " + (p.stdout + p.stderr)[-2000:])
        artifacts = {}
        if os.path.isfile(tf_zip):
            artifacts["target_files.zip"] = {"bytes": os.path.getsize(tf_zip), "sha256": sha256_file(tf_zip)}
        for img in sorted(glob.glob(os.path.join(prod_out, "*.img"))):
            artifacts[os.path.basename(img)] = {"bytes": os.path.getsize(img), "sha256": sha256_file(img)}
        info = {"mode": mode, "marker": "AB_OK", "artifacts": artifacts}

    else:
        ab_dir = os.path.join(root, "ab"); os.makedirs(ab_dir, exist_ok=True)
        if not os.path.isfile(tf_zip):
            raise RuntimeError("missing v1 target-files: " + tf_zip)
        v1_tf = os.path.join(ab_dir, "v1-target_files.zip")
        shutil.copyfile(tf_zip, v1_tf)
        v1_disks = {}
        for pat in ("disk-vda.img", "lineage-*-vda.img", "*vda*.img"):
            for f in sorted(glob.glob(os.path.join(prod_out, pat))):
                if os.path.isfile(f):
                    dst = os.path.join(ab_dir, "v1-" + os.path.basename(f))
                    subprocess.run(["cp", "--sparse=always", "-f", f, dst], check=True, capture_output=True)
                    v1_disks[os.path.basename(dst)] = {"bytes": os.path.getsize(dst), "sha256": sha256_file(dst)}
        v1_info = {"sha256": sha256_file(v1_tf), "bytes": os.path.getsize(v1_tf), "props": read_build_props(v1_tf), "disks": v1_disks}
        build_num = a.get("buildNumber", "awai-ota-test-v2")
        if not re.fullmatch(r"[a-z0-9-]{1,32}", build_num):
            raise ValueError("invalid buildNumber")
        v2_env = dict(env, BUILD_NUMBER=build_num, BUILD_DATETIME=str(int(time.time())))
        p = subprocess.run([soong, "--make-mode", "-j%d" % jobs, "target-files-package"],
                           cwd=src, env=v2_env, capture_output=True, text=True)
        if p.returncode != 0:
            raise RuntimeError("v2 build failed: " + (p.stdout + p.stderr)[-2000:])
        v2_tf = os.path.join(ab_dir, "v2-target_files.zip")
        shutil.copyfile(tf_zip, v2_tf)
        v2_info = {"sha256": sha256_file(v2_tf), "bytes": os.path.getsize(v2_tf), "props": read_build_props(v2_tf)}
        ota_env = dict(env, PATH=os.path.join(src, "out/host/linux-x86/bin") + ":" + os.path.join(src, "prebuilts/jdk/jdk21/linux-x86/bin") + ":" + env["PATH"])
        tk = os.path.join(src, "build/make/target/product/security/testkey")
        wrong_key = check_host_path(a["wrongKey"], "wrongKey", allow_any) if a.get("wrongKey") else os.path.join(root, "awai-test-keys/otakey")
        ota_jobs = [
            ("v2_full", ["-k", tk, v2_tf, os.path.join(ab_dir, "ota-v2-full.zip")]),
            ("v2_incremental", ["-k", tk, "-i", v1_tf, v2_tf, os.path.join(ab_dir, "ota-v1-to-v2-incremental.zip")]),
            ("v1_full", ["-k", tk, v1_tf, os.path.join(ab_dir, "ota-v1-full-older.zip")]),
        ]
        if os.path.isfile(wrong_key + ".pk8") or os.path.isfile(wrong_key):
            ota_jobs.append(("v2_wrongkey", ["-k", wrong_key, v2_tf, os.path.join(ab_dir, "ota-v2-full-WRONGKEY.zip")]))
        otas = {}
        for name, args in ota_jobs:
            op_p = subprocess.run(["ota_from_target_files", *args], cwd=src, env=ota_env, capture_output=True, text=True)
            if op_p.returncode != 0:
                raise RuntimeError("ota %s failed: %s" % (name, (op_p.stdout + op_p.stderr)[-1000:]))
            out_zip = args[-1]
            otas[name] = {"path": out_zip, "bytes": os.path.getsize(out_zip), "sha256": sha256_file(out_zip)}
        upd_dev = os.path.join(src, "system/update_engine/scripts/update_device.py")
        if os.path.isfile(upd_dev):
            shutil.copyfile(upd_dev, os.path.join(ab_dir, "update_device.py"))
        upd_pay = os.path.join(src, "system/update_engine/scripts/update_payload")
        if os.path.isdir(upd_pay):
            shutil.copytree(upd_pay, os.path.join(ab_dir, "update_payload"), dirs_exist_ok=True)
        info = {"mode": mode, "v1": v1_info, "v2": v2_info, "otas": otas}
    ok = True
except (subprocess.CalledProcessError, OSError, RuntimeError, ValueError, KeyError, zipfile.BadZipFile) as exc:
    error = (str(exc) + " " + str(getattr(exc, "stderr", "") or ""))[-2000:]
json.dump({"ok": ok, "error": error, **info}, open(result, "w"))
`;

// ----------------------------------------------------------------------------- 10. create-persistence-images

/**
 * create-persistence-images step (as gad): replaces android/desktop/persistence/create-images.sh.
 * Copies and verifies regular system/vendor/firmware images and creates/formats NEW ext4 regular image
 * files (userdata.img, metadata.img, cache.img) — never a block device or symlink.
 */
export const CREATE_PERSISTENCE_IMAGES_STEP = String.raw`
import hashlib, json, os, re, shutil, stat, subprocess, sys
a = json.load(open(sys.argv[1])); result = sys.argv[2]
w = a["workdir"]
` + SHA256_FILE_PY + VALIDATE_HOST_PATH_PY + String.raw`
COPY_NAMES = ("system", "system_dlkm", "vendor", "vendor_dlkm", "firmware")
allow_any = bool(a.get("testMode"))
ok, error, info = False, None, {}
try:
    src_dir = check_host_path(a["sourceDir"], "sourceDir", allow_any)
    out_dir = check_host_path(a.get("outDir") or os.path.join(w, "awai-android-2992"), "outDir", allow_any)
    if os.path.lexists(out_dir):
        raise RuntimeError("output directory already exists: " + out_dir)
    min_free_kb = int(a.get("minFreeKb", 11534336))
    parent = os.path.dirname(out_dir)
    os.makedirs(parent, exist_ok=True)
    st = os.statvfs(parent)
    avail_kb = (st.f_bavail * st.f_frsize) // 1024
    if avail_kb < min_free_kb:
        raise RuntimeError("insufficient free space: %d KiB < %d KiB" % (avail_kb, min_free_kb))
    sizes = [
        ("userdata", int(a.get("userdataBytes", 6442450944))),
        ("metadata", int(a.get("metadataBytes", 67108864))),
        ("cache", int(a.get("cacheBytes", 134217728))),
    ]
    for name, sz in sizes:
        if sz < (16 << 20) or sz % 4096 != 0:
            raise ValueError("invalid size for %s: %d" % (name, sz))
    for name in COPY_NAMES:
        inp = os.path.join(src_dir, name + ".img")
        lst = os.lstat(inp)
        if not stat.S_ISREG(lst.st_mode):
            raise RuntimeError("source is not a regular file: " + inp)
    os.mkdir(out_dir, 0o700)
    copied = {}
    for name in COPY_NAMES:
        inp = os.path.join(src_dir, name + ".img")
        dst = os.path.join(out_dir, name + ".img")
        before = sha256_file(inp)
        shutil.copy2(inp, dst)
        after = sha256_file(dst)
        if before != after:
            raise RuntimeError("copy digest mismatch for " + name)
        copied[name] = {"bytes": os.path.getsize(dst), "sha256": after}
    formatted = {}
    fallocate = shutil.which("fallocate")
    mke2fs = shutil.which("mke2fs") or ("/sbin/mke2fs" if os.path.exists("/sbin/mke2fs") else "/usr/sbin/mke2fs")
    blkid = shutil.which("blkid") or ("/sbin/blkid" if os.path.exists("/sbin/blkid") else "/usr/sbin/blkid")
    for name, sz in sizes:
        img = os.path.join(out_dir, name + ".img")
        if os.path.lexists(img):
            raise RuntimeError("image already exists: " + img)
        fd = os.open(img, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        os.close(fd)
        if fallocate:
            subprocess.run([fallocate, "-l", str(sz), img], check=True, capture_output=True, text=True)
        else:
            os.truncate(img, sz)
        lst = os.lstat(img)
        if not stat.S_ISREG(lst.st_mode) or stat.S_ISBLK(lst.st_mode) or stat.S_ISLNK(lst.st_mode):
            raise RuntimeError("refused non-regular target: " + img)
        subprocess.run([mke2fs, "-t", "ext4", "-F", "-b", "4096", "-I", "256",
                        "-E", "nodiscard,lazy_itable_init=0,lazy_journal_init=0",
                        "-L", "awai-" + name, img], check=True, capture_output=True, text=True)
        if os.path.getsize(img) != sz:
            raise RuntimeError("size changed after mke2fs for " + name)
        blk = subprocess.run([blkid, img], check=True, capture_output=True, text=True).stdout.strip()
        formatted[name] = {"bytes": sz, "sha256": sha256_file(img), "blkid": blk}
    os.sync()
    info = {"outDir": out_dir, "copied": copied, "formatted": formatted, "marker": "AWAI_NEW_IMAGE_FILES_READY"}
    ok = True
except (subprocess.CalledProcessError, OSError, RuntimeError, ValueError, KeyError) as exc:
    error = (str(exc) + " " + str(getattr(exc, "stderr", "") or ""))[-2000:]
json.dump({"ok": ok, "error": error, **info}, open(result, "w"))
`;

// ----------------------------------------------------------------------------- 11. collect-ota-readback

/**
 * collect-ota-readback step (as gad): replaces android/desktop/pc-ab-device/collect-ota-readback.sh.
 * Read-only ADB readback after an A/B OTA: checks device target, incremental build, slot switch,
 * verified boot green, HOME role/resolver, setup state, resumed activities, window focus, boot mark,
 * and optional retained test marker SHA-256.
 */
export const COLLECT_OTA_READBACK_STEP = String.raw`
import hashlib, json, os, re, subprocess, sys, time
a = json.load(open(sys.argv[1])); result = sys.argv[2]
w = a["workdir"]
ok, error, info = False, None, {}
try:
    serial = a["serial"]
    expected_inc = a["expectedIncremental"]
    prev_slot = a.get("previousSlot") or ""
    retained_file = a.get("retainedFile") or ""
    retained_sha = a.get("retainedSha256") or ""
    if (not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.:_-]*", serial)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", expected_inc)
            or (prev_slot and prev_slot not in ("_a", "_b"))):
        raise ValueError("Invalid ADB serial, incremental build, or A/B slot.")
    if bool(retained_file) != bool(retained_sha):
        raise ValueError("retainedFile and retainedSha256 must be provided together.")
    if retained_file and (not re.fullmatch(r"/sdcard/Documents/awai-ota-[A-Za-z0-9_.-]+\.txt", retained_file)
                          or not re.fullmatch(r"[0-9A-Fa-f]{64}", retained_sha)):
        raise ValueError("Expected an Awai OTA test marker in Documents and its SHA-256.")

    def adb(args, timeout=30, check=False):
        p = subprocess.run(["adb", "-s", serial, *args], capture_output=True, text=True, timeout=timeout)
        if check and p.returncode != 0:
            raise RuntimeError("adb %s failed: %s" % (" ".join(args), p.stderr.strip()))
        return p.returncode, p.stdout.replace("\r", "")

    rc, state = adb(["get-state"])
    if rc != 0 or state.strip() != "device":
        raise RuntimeError("The selected ADB transport is unavailable or unauthorized.")

    def getprop(name):
        _, out = adb(["shell", "getprop", name])
        return out.strip()

    product = getprop("ro.product.device")
    incremental = getprop("ro.build.version.incremental")
    slot = getprop("ro.boot.slot_suffix")
    boot_completed = getprop("sys.boot_completed")
    verified_boot = getprop("ro.boot.verifiedbootstate")
    if product != "Generic_x86_64":
        raise RuntimeError("The selected device is not the Awai PC build target.")

    def opt_cmd(args):
        rc, out = adb(args)
        return out.strip() if rc == 0 else "unavailable"

    captured_at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    boot_id = opt_cmd(["shell", "cat", "/proc/sys/kernel/random/boot_id"])
    home_role = opt_cmd(["shell", "cmd", "role", "get-role-holders", "--user", "0", "android.app.role.HOME"])
    home_res = opt_cmd(["shell", "cmd", "package", "resolve-activity", "--brief", "--user", "0",
                        "-a", "android.intent.action.MAIN", "-c", "android.intent.category.HOME"])
    dev_prov = opt_cmd(["shell", "settings", "get", "global", "device_provisioned"])
    user_setup = opt_cmd(["shell", "settings", "--user", "0", "get", "secure", "user_setup_complete"])
    rc_act, act_out = adb(["shell", "dumpsys", "-t", "10", "activity", "activities"])
    resumed = "\n".join(l for l in act_out.splitlines() if re.search(r"(topResumedActivity|mResumedActivity)[=:]", l)) if rc_act == 0 else ""
    resumed = resumed or "unavailable"
    rc_win, win_out = adb(["shell", "dumpsys", "-t", "10", "window", "windows"])
    focus = "\n".join(l for l in win_out.splitlines() if re.search(r"(mCurrentFocus|mFocusedApp)=", l)) if rc_win == 0 else ""
    focus = focus or "unavailable"
    rc_log, log_out = adb(["logcat", "-d"])
    marks = [l for l in log_out.splitlines() if "Marked slot as booted successfully" in l] if rc_log == 0 else []
    boot_mark = marks[-1] if marks else "unavailable"

    lines = [
        "captured_at_utc=" + captured_at,
        "product=" + product,
        "incremental=" + incremental,
        "slot=" + slot,
        "boot_completed=" + boot_completed,
        "verified_boot=" + verified_boot,
        "boot_id=" + boot_id,
        "", "HOME role", home_role,
        "", "HOME resolver", home_res,
        "", "Setup state",
        "device_provisioned=" + dev_prov,
        "user_setup_complete=" + user_setup,
        "", "Resumed activities", resumed,
        "", "Window focus", focus,
        "", "Boot success mark", boot_mark,
    ]

    if boot_completed != "1" or incremental != expected_inc or verified_boot != "green" or slot not in ("_a", "_b"):
        raise RuntimeError("The PC did not boot the expected build, verified, in a valid A/B slot.")
    if prev_slot and slot == prev_slot:
        raise RuntimeError("The active slot still matches the pre-update slot.")
    actual_retained = None
    if retained_file:
        rc_sha, sha_out = adb(["shell", "sha256sum", retained_file])
        if rc_sha != 0 or not sha_out.strip():
            raise RuntimeError("The OTA test marker could not be read.")
        actual_retained = sha_out.strip().split()[0].lower()
        if actual_retained != retained_sha.lower():
            raise RuntimeError("The OTA test marker SHA-256 changed.")
        lines.append("retained_marker_sha256=" + actual_retained)

    report = "\n".join(lines) + "\n"
    report_path = os.path.join(w, "ota-readback.txt")
    open(report_path, "w", encoding="utf-8").write(report)
    info = {
        "capturedAtUtc": captured_at, "product": product, "incremental": incremental,
        "slot": slot, "bootCompleted": boot_completed, "verifiedBoot": verified_boot,
        "bootId": boot_id, "bootMark": boot_mark, "retainedMarkerSha256": actual_retained,
        "reportPath": report_path, "reportSha256": hashlib.sha256(report.encode("utf-8")).hexdigest(),
        "output": report,
    }
    ok = True
except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError, RuntimeError, ValueError, KeyError) as exc:
    error = str(exc)[-2000:]
json.dump({"ok": ok, "error": error, **info}, open(result, "w"))
`;

// ----------------------------------------------------------------------------- 12. apply-source-patches (AWAI-4378)

export const SOURCE_PATCH_PROFILES: Record<string, { script: string; files: readonly string[]; target?: string }> = {
  "cf-dev-product": {
    script: "android/desktop/mainline-generic/apply-cf-dev-product.py",
    files: [
      "android/desktop/mainline-generic/apply-cf-dev-product.py",
      "android/desktop/mainline-generic/patches/lineage-cf-phone-dev-product.patch",
    ],
  },
  "gralloc-keep-stdio": {
    script: "android/desktop/mainline-generic/apply-gralloc-keep-stdio.py",
    files: [
      "android/desktop/mainline-generic/apply-gralloc-keep-stdio.py",
      "android/desktop/mainline-generic/patches/mainline-hardware-gralloc-keep-stdio.patch",
    ],
  },
  "graphics-mapper-labels": {
    script: "android/desktop/mainline-generic/apply-graphics-mapper-labels.py",
    files: [
      "android/desktop/mainline-generic/apply-graphics-mapper-labels.py",
      "android/desktop/mainline-generic/patches/mainline-common-graphics-mapper-labels.patch",
    ],
  },
  "itonami-launcher": {
    script: "android/desktop/mainline-generic/apply-itonami-launcher.py",
    files: [
      "android/desktop/mainline-generic/apply-itonami-launcher.py",
      "android/desktop/mainline-generic/patches/launcher3-itonami-taskbar.patch",
      "android/desktop/mainline-generic/patches/setupwizard-itonami-taskbar-navigation.patch",
      "android/desktop/mainline-generic/itonami-launcher/AwaiLaunchRule.java",
      "android/desktop/mainline-generic/itonami-launcher/ItonamiTaskbar.java",
      "android/desktop/mainline-generic/itonami-launcher/strings.xml",
      "android/desktop/mainline-generic/itonami-launcher/strings-ja.xml",
    ],
  },
  "setupwizard-welcome": {
    script: "android/desktop/mainline-generic/apply-setupwizard-welcome.py",
    files: [
      "android/desktop/mainline-generic/apply-setupwizard-welcome.py",
      "android/desktop/mainline-generic/patches/setupwizard-awai-desktop-welcome.patch",
      "android/desktop/mainline-generic/patches/setupwizard-close-factory-reset.patch",
      "android/desktop/mainline-generic/patches/setupwizard-awai-minimal-branding.patch",
      "android/desktop/mainline-generic/patches/setupwizard-region-time-zone.patch",
      "android/client/assets/awai-startup-mark.png",
    ],
  },
  "swcodec-seccomp": {
    script: "android/desktop/mainline-generic/apply-swcodec-seccomp.py",
    files: [
      "android/desktop/mainline-generic/apply-swcodec-seccomp.py",
      "android/desktop/mainline-generic/patches/mainline-common-swcodec-seccomp.patch",
    ],
  },
  "taskbar-default": {
    script: "android/desktop/mainline-generic/apply-taskbar-default.py",
    files: [
      "android/desktop/mainline-generic/apply-taskbar-default.py",
      "android/desktop/mainline-generic/patches/launcher3-pin-taskbar-by-default.patch",
      "android/desktop/mainline-generic/patches/launcher3-show-pinned-taskbar-on-home.patch",
    ],
  },
  "wifi-sta-overlay": {
    script: "android/desktop/mainline-generic/apply-wifi-sta-overlay.py",
    files: [
      "android/desktop/mainline-generic/apply-wifi-sta-overlay.py",
      "android/desktop/mainline-generic/patches/mainline-common-wifi-sta-p2p-disabled.patch",
    ],
  },
  "bootanimation": {
    script: "android/desktop/mainline-bootanimation/apply-bootanimation.py",
    files: [
      "android/desktop/mainline-bootanimation/apply-bootanimation.py",
      "android/desktop/mainline-bootanimation/mainline-awai-bootanimation.patch",
      "android/desktop/mainline-bootanimation/product.mk",
      "android/desktop/mainline-bootanimation/bootanimation.zip",
    ],
  },
  "agent-access": {
    script: "android/desktop/pc-ab-device/apply-agent-access.py",
    files: [
      "android/desktop/pc-ab-device/apply-agent-access.py",
      "android/desktop/pc-ab-device/patches/frameworks-base-adb-ethernet.patch",
      "android/desktop/pc-ab-device/patches/frameworks-base-agent-access-overlay.patch",
      "android/desktop/pc-ab-device/agent-access/Android.bp",
      "android/desktop/pc-ab-device/agent-access/AndroidManifest.xml",
      "android/desktop/pc-ab-device/agent-access/README.md",
      "android/desktop/pc-ab-device/agent-access/default-permissions_network.awai.agentaccess.xml",
      "android/desktop/pc-ab-device/agent-access/hiddenapi_allowlist_network.awai.agentaccess.xml",
      "android/desktop/pc-ab-device/agent-access/privapp_allowlist_network.awai.agentaccess.xml",
      "android/desktop/pc-ab-device/agent-access/res/values/strings.xml",
      "android/desktop/pc-ab-device/agent-access/res/values-ja/strings.xml",
      "android/desktop/pc-ab-device/agent-access/src/network/awai/agentaccess/AgentAccessActivity.java",
      "android/desktop/pc-ab-device/agent-access/src/network/awai/agentaccess/AgentLease.java",
      "android/desktop/pc-ab-device/agent-access/src/network/awai/agentaccess/EnrolledControllerPolicy.java",
      "android/desktop/pc-ab-device/agent-access/src/network/awai/agentaccess/EscDoubleTapDetector.java",
      "android/desktop/pc-ab-device/agent-access/src/network/awai/agentaccess/EscStopPolicy.java",
      "android/desktop/pc-ab-device/agent-access/src/network/awai/agentaccess/EscStopReceiver.java",
      "android/desktop/pc-ab-device/agent-access/src/network/awai/agentaccess/LeaseAuditLedger.java",
      "android/desktop/pc-ab-device/agent-access/src/network/awai/agentaccess/LeaseOverlayService.java",
      "android/desktop/pc-ab-device/agent-access/src/network/awai/agentaccess/LeaseReceiver.java",
      "android/desktop/pc-ab-device/agent-access/src/network/awai/agentaccess/PairingSessionState.java",
    ],
  },
  "pc-avb-build": {
    script: "android/desktop/pc-ab-device/apply-pc-avb-build.py",
    files: [
      "android/desktop/pc-ab-device/apply-pc-avb-build.py",
      "android/desktop/pc-ab-device/patches/virtio-x86-64-awai-avb-build.patch",
    ],
  },
  "pc-avb-disk": {
    script: "android/desktop/pc-ab-device/apply-pc-avb-disk.py",
    files: [
      "android/desktop/pc-ab-device/apply-pc-avb-disk.py",
      "android/desktop/pc-ab-device/patches/virt-common-awai-vbmeta-stock.patch",
    ],
  },
  "pc-graphics": {
    script: "android/desktop/pc-ab-device/apply-pc-graphics.py",
    files: ["android/desktop/pc-ab-device/apply-pc-graphics.py", ...["libdrm-2.4.133-radeon", "mesa-26.2.3-radeon", "minigbm-upstream-radeon", "virtio-x86-64-awai-radeon-minigbm"]
      .map((name) => `android/desktop/pc-ab-device/patches/${name}.patch`)],
  },
  "shipping-debug-lockdown": {
    script: "android/desktop/pc-ab-device/apply-shipping-debug-lockdown.py",
    files: [
      "android/desktop/pc-ab-device/apply-shipping-debug-lockdown.py",
      "android/desktop/pc-ab-device/patches/virt-common-user-no-adb-tcp.patch",
      "android/desktop/pc-ab-device/patches/mainline-common-user-no-insecure-debugging.patch",
      "android/desktop/pc-ab-device/patches/build-no-trade-in-mode-trigger.patch",
    ],
  },
  // Without a target: the older virtio PC build. A target of products.json has a profile of its own, below.
  "pc-ab-device": {
    script: "android/desktop/pc-ab-device/apply.py",
    files: [
      "android/desktop/pc-ab-device/apply.py", "android/desktop/products.json",
      "android/desktop/pc-ab-device/patches/virtio-userdata.patch",
      "android/desktop/pc-ab-device/patches/virtio-userdata-block-checkpoint.patch",
      "android/desktop/pc-ab-device/patches/virtio-userdata-ext4-checkpoint.patch",
      "android/desktop/pc-ab-device/patches/virtio-userdata-ext4-checkpoint-wait.patch",
      "android/desktop/pc-ab-device/patches/virtio-common-awai-partition-labels.patch",
      "android/desktop/pc-ab-device/patches/virtio-common-awai-pc.patch",
      "android/desktop/pc-ab-device/patches/virtio-common-rtw89-8851be.patch",
      "android/desktop/pc-ab-device/patches/virtio-common-aw-mesa-sphal.patch",
      "android/desktop/pc-ab-device/patches/virtio-common-aw-mesa-drm-labels.patch",
      "android/desktop/pc-ab-device/patches/virtio-common-awai-pc-gpu-sysfs.patch",
      "android/desktop/pc-ab-device/patches/virtio-common-awai-apps.patch",
      "android/desktop/pc-ab-device/patches/virtio-common-awai-userdata-grow.patch",
      "android/desktop/pc-ab-device/patches/virtio-common-awai-wagara-icon-overlays.patch",
      "android/desktop/pc-ab-device/patches/launcher3-home-priority-fallback.patch",
      "android/desktop/pc-ab-device/patches/launcher3-taskbar-single-app-without-recents.patch",
      "android/desktop/pc-ab-device/patches/settings-internet-skip-keyboard.patch",
      "android/desktop/pc-ab-device/patches/settings-screen-reader-in-setup.patch",
      "android/desktop/pc-ab-device/patches/documentsui-overlayable-launcher-icons.patch",
      "android/desktop/pc-ab-device/patches/virt-common-awai-pc.patch",
      "android/desktop/pc-ab-device/patches/virt-common-awai-boot-name.patch",
      "android/desktop/pc-ab-device/patches/vendor-lineage-no-ota-downgrade.patch",
      "android/desktop/pc-ab-device/patches/vendor-lineage-kernel-output-prefix.patch",
      "android/desktop/pc-ab-device/patches/vendor-lineage-stats-default-off.patch",
      "android/desktop/pc-ab-device/patches/vendor-lineage-exclude-audiofx.patch",
      "android/desktop/pc-ab-device/patches/vendor-lineage-no-upstream-legal-link.patch",
      "android/desktop/pc-ab-device/patches/lineage-sdk-no-trust-welcome.patch", "android/desktop/pc-ab-device/patches/build-exclude-musicfx.patch",
    ],
  },
  "target-files": {
    script: "android/desktop/target-files/apply.py",
    files: ["android/desktop/target-files/apply.py", "android/desktop/target-files/mkbootimg-header-version.patch"],
  },
  "vm-arm64": { script: "android/desktop/vm-arm64/stage-vm-arm64.py", files: ["android/desktop/vm-arm64/stage-vm-arm64.py", ...["minigbm-upstream-2d-real-format", "drm-hwcomposer-upstream-2d-send-frames"].map((p) => `android/desktop/vm-arm64/patches/${p}.patch`)] },
};
for (const target of ["7735hs", "vm-arm64"]) SOURCE_PATCH_PROFILES[`pc-ab-device-${target}`] = { ...SOURCE_PATCH_PROFILES["pc-ab-device"], target };

/**
 * apply-source-patches step (as gad): replaces the 14 host-side source patch applier .sh scripts
 * under android/desktop (AWAI-4378). Unpacks the pinned Python applier and its patch/asset inputs
 * after verifying every SHA-256, runs the applier with python3 -I (no shell), and records stdout,
 * stderr, exit code and input digests.
 */
export const APPLY_SOURCE_PATCHES_STEP = String.raw`
import base64, hashlib, json, os, re, subprocess, sys

data = json.load(open(sys.argv[1]))
result = sys.argv[2]
wd = data["workdir"]
test_mode = bool(data.get("testMode"))
` + UNPACK_FILES_PY + VALIDATE_HOST_PATH_PY + String.raw`
ok, error, info = False, "", {}
try:
    src_root = check_host_path(data["srcRoot"], "srcRoot", allow_any=test_mode)
    profile = data["profile"]
    script_rel = data["scriptRel"]
    check_only = bool(data.get("checkOnly", False))
    if not isinstance(profile, str) or not re.fullmatch(r"[a-z0-9-]{1,40}", profile):
        raise ValueError("invalid profile")
    if not isinstance(script_rel, str) or not script_rel.endswith(".py") or script_rel not in data["files"]:
        raise ValueError("invalid scriptRel")
    if not os.path.isdir(src_root):
        raise RuntimeError(f"source root does not exist: {src_root}")
    stage = os.path.join(wd, "stage")
    os.makedirs(stage, exist_ok=True)
    unpack_files(stage, data["files"], data["filesSha256"])
    script_path = os.path.join(stage, script_rel)
    cmd = [sys.executable, "-I", script_path]
    if check_only:
        cmd.append("--check")
    cmd += [*(["--target", data["target"]] if data.get("target") else []), src_root]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    info = {
        "profile": profile,
        "checkOnly": check_only,
        "returncode": proc.returncode,
        "stdout": proc.stdout,
        "stderr": proc.stderr,
        "filesSha256": data["filesSha256"],
    }
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or proc.stdout or f"exit {proc.returncode}").strip())
    ok = True
except Exception as exc:
    error = str(exc)

json.dump({"ok": ok, "error": error, **info}, open(result, "w"))
`;

// ----------------------------------------------------------------------------- 13. relocate-userdata (AWAI-4332)

/**
 * relocate-userdata step (as gad): runs android/desktop/pc-ab-device/relocate_userdata.py (AWAI-4332, 4332-relocate)
 * against a target disk image under /home/gad/github/workspaces/... (never a raw block device), verifying
 * Disk GUID, p1..p12 and p14 (awai_boot_state) SHA-256 invariance, moving p13 userdata to LBA 60434432..end,
 * and returning the structured JSON receipt.
 */
export const RELOCATE_USERDATA_STEP = String.raw`
import base64, hashlib, json, os, shutil, subprocess, sys
a = json.load(open(sys.argv[1])); result = sys.argv[2]
w = a["workdir"]
` + UNPACK_FILES_PY + VALIDATE_HOST_PATH_PY + String.raw`
allow_any = bool(a.get("testMode"))
ok, error, out_data = False, None, {}
try:
    target = check_host_path(a["target"], "target", allow_any)
    if not os.path.isfile(target):
        raise ValueError("relocate-userdata target must be an existing regular disk image file")
    repo_dir = os.path.join(w, "repo")
    shutil.rmtree(repo_dir, ignore_errors=True); os.makedirs(repo_dir)
    unpack_files(repo_dir, a["files"], a["filesSha256"])
    script = os.path.join(repo_dir, "android/desktop/pc-ab-device/relocate_userdata.py")
    cmd = [sys.executable, "-I", script, target, "--json"]
    if bool(a.get("allowAnyGuid")):
        cmd.append("--allow-any-guid")
    if bool(a.get("noFormat")):
        cmd.append("--no-format")
    p = subprocess.run(cmd, capture_output=True, text=True)
    lines = [l for l in p.stdout.splitlines() if l.strip()]
    if lines:
        try:
            out_data = json.loads(lines[-1])
        except json.JSONDecodeError:
            out_data = {}
    if p.returncode != 0:
        raise RuntimeError(out_data.get("error") or (p.stdout + "\n" + p.stderr).strip()[-2000:])
    ok = bool(out_data.get("ok"))
except (subprocess.CalledProcessError, OSError, RuntimeError, ValueError, KeyError, json.JSONDecodeError) as exc:
    error = str(exc)[-2000:]
json.dump({"ok": ok, "error": error, **out_data}, open(result, "w"))
`;

export const BUILDER_HOST_PROGRAMS = {
  BUILD_DERIVED_IMAGES_STEP,
  COMPOSE_RC_FACTORY_STEP,
  COMPOSE_FLEET_FACTORY_STEP,
  MAKE_TF_DISK_STEP,
  BUILD_UEFI_KEYS_UKI_STEP,
  BUILD_MISC_RECOVERY_STEP,
  STAGE_BRAVE_APK_STEP,
  STAGE_SETUPWIZARD_STEP,
  AB_PACKAGING_CHECK_STEP,
  OTA_REFERENCE_BUILD_STEP,
  CREATE_PERSISTENCE_IMAGES_STEP,
  COLLECT_OTA_READBACK_STEP,
  APPLY_SOURCE_PATCHES_STEP,
  RELOCATE_USERDATA_STEP,
};

// ----------------------------------------------------------------------------- TS dispatch & validation

const RE_HOST_PATH = /^\/home\/gad\/github\/workspaces\/[A-Za-z0-9._/-]+$/;
const RE_SHA256 = /^[0-9a-f]{64}$/;
const RE_SHA256_ANY_CASE = /^[0-9a-fA-F]{64}$/;
const RE_REV = /^[0-9a-f]{40}$/;
const RE_LABEL = /^[a-z0-9-]{1,32}$/;
const RE_ADB_SERIAL = /^[A-Za-z0-9][A-Za-z0-9.:_-]{0,79}$/;
const RE_INCREMENTAL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const RE_RETAINED_FILE = /^\/sdcard\/Documents\/awai-ota-[A-Za-z0-9_.-]+\.txt$/;

export type BuilderHelpers = {
  need: (value: string | undefined, re: RegExp, name: string) => string;
  opt: (value: string | undefined, re: RegExp, name: string) => string | undefined;
  fail: (code: string, message: string) => never;
  runHosted: (
    operationId: string,
    program: string,
    user: "root" | "gad",
    input: Record<string, unknown>,
    timeoutMs: number,
  ) => Record<string, unknown>;
  loadFiles?: (relPaths: readonly string[], rev?: string) => { files: Record<string, string>; filesSha256: Record<string, string> };
};

function needSafeHostPath(h: BuilderHelpers, value: string | undefined, name: string): string {
  const checked = h.need(value, RE_HOST_PATH, name);
  if (checked.split("/").includes("..")) h.fail("INVALID_ARGUMENT", `${name} must not contain '..'`);
  return checked;
}

function optSafeHostPath(h: BuilderHelpers, value: string | undefined, name: string): string | undefined {
  return value === undefined ? undefined : needSafeHostPath(h, value, name);
}

const AB_STANDARD_FILES = [
  "android/desktop/mainline-generic/ab/boot-image-board.mk",
  "android/desktop/mainline-generic/ab/boot-image-product.mk",
  "android/desktop/mainline-generic/ab/init.awai_ab_persist.rc",
  "android/desktop/mainline-generic/ab/fstab.generic_awai_ab",
  "android/desktop/mainline-generic/ab/check-first-stage-fstab.cpp",
  "android/desktop/mainline-generic/ab/generic-init-first-stage.patch",
  "android/desktop/mainline-generic/ab/first_stage_awai_ab.h",
  "android/desktop/mainline-generic/ab/first_stage_awai_ab_persist.h",
  // AWAI-4332: stage-build-candidate.py stages these into both profiles.
  "android/desktop/pc-ab-device/userdata-grow/Android.bp",
  "android/desktop/pc-ab-device/userdata-grow/awai_userdata_grow.c",
  "android/desktop/pc-ab-device/userdata-grow/awai_userdata_grow.rc",
  "android/desktop/pc-ab-device/userdata-grow/sepolicy/awai_userdata_grow.te",
  "android/desktop/pc-ab-device/userdata-grow/sepolicy/file_contexts",
  "android/desktop/pc-ab-device/userdata-grow/sepolicy/property_contexts",
] as const;

const AB_V3_FILES = [
  "android/desktop/mainline-generic/ab/boot-image-board.mk",
  "android/desktop/mainline-generic/ab/protected-v3/boot-image-product.mk",
  "android/desktop/mainline-generic/ab/protected-v3/init.awai_ab_persist.rc",
  "android/desktop/mainline-generic/ab/protected-v3/init_dev_config_override.rc",
  "android/desktop/mainline-generic/ab/protected-v3/fstab.generic_awai_ab",
  "android/desktop/mainline-generic/ab/protected-v3/check-first-stage-fstab.cpp",
  "android/desktop/mainline-generic/ab/protected-v3/mainline-grub-boot-state.patch",
  "android/desktop/mainline-generic/ab/protected-v3/mainline-boot-control-kmsg.patch",
  "android/desktop/mainline-generic/ab/protected-v3/AwaiBootState.cpp",
  "android/desktop/mainline-generic/ab/protected-v3/AwaiBootState.h",
  "android/desktop/mainline-generic/efi/boot-state-record.c",
  "android/desktop/mainline-generic/efi/boot-state-record.h",
  "android/desktop/mainline-generic/efi/boot-state-android.c",
  "android/desktop/mainline-generic/efi/boot-state-android.h",
  // AWAI-4332: stage-build-candidate.py stages these into both profiles.
  "android/desktop/pc-ab-device/userdata-grow/Android.bp",
  "android/desktop/pc-ab-device/userdata-grow/awai_userdata_grow.c",
  "android/desktop/pc-ab-device/userdata-grow/awai_userdata_grow.rc",
  "android/desktop/pc-ab-device/userdata-grow/sepolicy/awai_userdata_grow.te",
  "android/desktop/pc-ab-device/userdata-grow/sepolicy/file_contexts",
  "android/desktop/pc-ab-device/userdata-grow/sepolicy/property_contexts",
] as const;

const MAKE_TF_DISK_FILES = [
  "android/desktop/pc-ab-device/make-tf-disk.py",
  "android/desktop/pc-ab-device/install-product-efi.py",
  "android/release-signing/prepare-target-files.py",
] as const;

const BRAVE_FILES = [
  "android/desktop/mainline-generic/brave/Android.bp",
  "android/desktop/mainline-generic/brave/product.mk",
  "android/desktop/mainline-generic/brave/product.patch",
] as const;

export function executeBuilder(
  kind: BuilderKind,
  operationId: string,
  params: Record<string, string>,
  h: BuilderHelpers,
): { summary: string; evidence: string; ok: boolean } {
  const load = h.loadFiles ?? loadRepoFiles;
  const rev = h.opt(params.repoRev, RE_REV, "param repoRev");

  switch (kind) {
    case "build-derived-images": {
      const base = needSafeHostPath(h, params.base, "param base");
      const apks = needSafeHostPath(h, params.apks, "param apks");
      const out = optSafeHostPath(h, params.out, "param out");
      const res = h.runHosted(operationId, BUILD_DERIVED_IMAGES_STEP, "root", { base, apks, ...(out ? { out } : {}) }, 3600_000);
      const sums = (res.sha256 ?? {}) as Record<string, string>;
      return {
        ok: Boolean(res.ok),
        summary: res.ok
          ? `derived images ready: system=${String(sums["system.img"] ?? "").slice(0, 12)}, vendor=${String(sums["vendor.img"] ?? "").slice(0, 12)}`
          : `build-derived-images failed: ${res.error}`,
        evidence: JSON.stringify(res),
      };
    }

    case "compose-rc-factory": {
      const gbl = needSafeHostPath(h, params.gbl, "param gbl");
      const gblSha256 = h.need(params.gblSha256, RE_SHA256, "param gblSha256");
      const v4 = needSafeHostPath(h, params.v4 ?? COMPOSE_RC_DEFAULTS.v4, "param v4");
      const rec = needSafeHostPath(h, params.rec ?? COMPOSE_RC_DEFAULTS.rec, "param rec");
      const out = optSafeHostPath(h, params.out, "param out");
      const minFreeGb = Number(h.need(params.minFreeGb ?? "40", /^\d{1,3}$/, "param minFreeGb"));
      const res = h.runHosted(operationId, COMPOSE_RC_FACTORY_STEP, "root",
        { gbl, gblSha256, v4, rec, minFreeGb, ...(out ? { out } : {}) }, 4 * 3600_000);
      return {
        ok: Boolean(res.ok),
        summary: res.ok
          ? `RC factory composed: raw=${String(res.rawSha256 ?? "").slice(0, 12)}, zst=${String(res.zstSha256 ?? "").slice(0, 12)}`
          : `compose-rc-factory failed: ${res.error}`,
        evidence: JSON.stringify(res),
      };
    }

    case "compose-fleet-factory": {
      const build = h.need(params.build, /^\d{8,14}$/, "param build");
      const targetFiles = needSafeHostPath(h, params.targetFiles, "param targetFiles");
      const targetFilesSha256 = h.need(params.targetFilesSha256, RE_SHA256, "param targetFilesSha256");
      const vbmeta = needSafeHostPath(h, params.vbmeta, "param vbmeta");
      const vbmetaSha256 = h.need(params.vbmetaSha256, RE_SHA256, "param vbmetaSha256");
      const gbl = needSafeHostPath(h, params.gbl, "param gbl");
      const gblSha256 = h.need(params.gblSha256, RE_SHA256, "param gblSha256");
      const v4 = needSafeHostPath(h, params.v4 ?? COMPOSE_RC_DEFAULTS.v4, "param v4");
      const rec = needSafeHostPath(h, params.rec ?? COMPOSE_RC_DEFAULTS.rec, "param rec");
      const out = optSafeHostPath(h, params.out, "param out");
      const otatools = optSafeHostPath(h, params.otatools, "param otatools");
      const minFreeGb = Number(h.need(params.minFreeGb ?? "35", /^\d{1,3}$/, "param minFreeGb"));
      const keepRaw = h.need(params.keepRaw ?? "false", /^(true|false)$/, "param keepRaw") === "true";
      const res = h.runHosted(operationId, COMPOSE_FLEET_FACTORY_STEP, "root",
        { build, targetFiles, targetFilesSha256, vbmeta, vbmetaSha256, gbl, gblSha256, v4, rec, minFreeGb, keepRaw, ...(out ? { out } : {}), ...(otatools ? { otatools } : {}) }, 4 * 3600_000);
      const comp = (res.composition ?? {}) as { rawSha256?: string; zstSha256?: string };
      return {
        ok: Boolean(res.ok),
        summary: res.ok
          ? `fleet factory ${build} composed: raw=${String(comp.rawSha256 ?? "").slice(0, 12)}, zst=${String(comp.zstSha256 ?? "").slice(0, 12)}`
          : `compose-fleet-factory failed: ${res.error}`,
        evidence: JSON.stringify(res),
      };
    }

    case "make-tf-disk": {
      const targetFiles = needSafeHostPath(h, params.targetFiles, "param targetFiles");
      const stockDisk = needSafeHostPath(h, params.stockDisk, "param stockDisk");
      const output = optSafeHostPath(h, params.output, "param output");
      const env: Record<string, string> = {};
      if (params.androidRoot !== undefined) env.AWAI_ANDROID_ROOT = needSafeHostPath(h, params.androidRoot, "param androidRoot");
      if (params.androidHostOut !== undefined) env.AWAI_ANDROID_HOST_OUT = needSafeHostPath(h, params.androidHostOut, "param androidHostOut");
      if (params.targetFilesSha256 !== undefined) env.AWAI_TARGET_FILES_SHA256 = h.need(params.targetFilesSha256, RE_SHA256, "param targetFilesSha256");
      if (params.stockDiskSha256 !== undefined) env.AWAI_STOCK_DISK_SHA256 = h.need(params.stockDiskSha256, RE_SHA256, "param stockDiskSha256");
      const protectedPc = h.need(params.protectedPc ?? "no", /^(yes|no)$/, "param protectedPc") === "yes";
      if (protectedPc) {
        env.AWAI_PROTECTED_PC = "1";
        env.AWAI_TARGET_FILES_SHA256 = h.need(params.targetFilesSha256, RE_SHA256, "param targetFilesSha256 (required for protectedPc=yes)");
        env.AWAI_STOCK_DISK_SHA256 = h.need(params.stockDiskSha256, RE_SHA256, "param stockDiskSha256 (required for protectedPc=yes)");
        env.AWAI_PRODUCT_EFI = needSafeHostPath(h, params.productEfi, "param productEfi");
        env.AWAI_PRODUCT_EFI_SHA256 = h.need(params.productEfiSha256, RE_SHA256, "param productEfiSha256");
        env.AWAI_PRODUCT_EFI_CERT = needSafeHostPath(h, params.productEfiCert, "param productEfiCert");
        env.AWAI_PRODUCT_EFI_CERT_SHA256 = h.need(params.productEfiCertSha256, RE_SHA256, "param productEfiCertSha256");
        env.AWAI_BOOT_STATE_SEED = needSafeHostPath(h, params.bootStateSeed, "param bootStateSeed");
        env.AWAI_BOOT_STATE_SEED_SHA256 = h.need(params.bootStateSeedSha256, RE_SHA256, "param bootStateSeedSha256");
      }
      const { files, filesSha256 } = load(MAKE_TF_DISK_FILES, rev);
      const res = h.runHosted(operationId, MAKE_TF_DISK_STEP, "gad",
        { targetFiles, stockDisk, ...(output ? { output } : {}), env, files, filesSha256 }, 2 * 3600_000);
      return {
        ok: Boolean(res.ok),
        summary: res.ok
          ? `disk assembled (${res.layout ?? "legacy"}): sha256=${String(res.outputSha256 ?? "").slice(0, 12)}`
          : `make-tf-disk failed: ${res.error}`,
        evidence: JSON.stringify(res),
      };
    }

    case "build-uefi-keys-uki": {
      const mode = h.need(params.mode, /^(append|enroll)$/, "param mode (append or enroll)");
      const base = needSafeHostPath(h, params.base ?? UEFI_KEYS_UKI_BASE_DEFAULT, "param base");
      const out = optSafeHostPath(h, params.out, "param out");
      const serial = h.need(params.serial ?? "no", /^(yes|no)$/, "param serial") === "yes";
      const autorunRel = mode === "enroll"
        ? "android/desktop/pc-ab-device/uefi-keys/enroll-autorun.sh"
        : "android/desktop/pc-ab-device/uefi-keys/append-autorun.sh";
      const efivarRel = "android/desktop/pc-ab-device/uefi-keys/efivar-write.c";
      const loaded = load([efivarRel, autorunRel], rev);
      const payload: Record<string, unknown> = {
        mode, base, serial, ...(out ? { out } : {}),
        efivarWriteC: loaded.files[efivarRel], efivarWriteCSha256: loaded.filesSha256[efivarRel],
        autorun: loaded.files[autorunRel], autorunSha256: loaded.filesSha256[autorunRel],
        autorunName: "autorun.sh",
      };
      if (mode === "enroll") {
        payload.keysDir = needSafeHostPath(h, params.keysDir, "param keysDir");
      } else {
        const specs: Array<{ var: string; needle: string; auth: string }> = [];
        if (params.dbNeedle !== undefined || params.dbAuth !== undefined) {
          specs.push({ var: "db", needle: needSafeHostPath(h, params.dbNeedle, "param dbNeedle"), auth: needSafeHostPath(h, params.dbAuth, "param dbAuth") });
        }
        if (params.dbxNeedle !== undefined || params.dbxAuth !== undefined) {
          specs.push({ var: "dbx", needle: needSafeHostPath(h, params.dbxNeedle, "param dbxNeedle"), auth: needSafeHostPath(h, params.dbxAuth, "param dbxAuth") });
        }
        if (!specs.length) h.fail("INVALID_ARGUMENT", "mode=append requires dbNeedle+dbAuth and/or dbxNeedle+dbxAuth");
        payload.specs = specs;
      }
      const res = h.runHosted(operationId, BUILD_UEFI_KEYS_UKI_STEP, "root", payload, 1800_000);
      return {
        ok: Boolean(res.ok),
        summary: res.ok
          ? `${mode} UKI unsigned=${String(res.unsignedSha256 ?? "").slice(0, 12)} (${res.unsignedBytes} B)`
          : `build-uefi-keys-uki (${mode}) failed: ${res.error}`,
        evidence: JSON.stringify(res),
      };
    }

    case "build-misc-recovery": {
      const ramBase = needSafeHostPath(h, params.ramBase, "param ramBase");
      const baseEfi = needSafeHostPath(h, params.baseEfi, "param baseEfi");
      const espTemplate = needSafeHostPath(h, params.espTemplate, "param espTemplate");
      const out = optSafeHostPath(h, params.out, "param out");
      const relAutorun = "android/desktop/pc-ab-device/lab/misc-recovery/autorun.sh";
      const relClear = "android/desktop/pc-ab-device/lab/misc-recovery/clear-misc.sh";
      const relRebuild = "android/desktop/pc-ab-device/lab/misc-recovery/rebuild-uki.py";
      const loaded = load([relAutorun, relClear, relRebuild], rev);
      const res = h.runHosted(operationId, BUILD_MISC_RECOVERY_STEP, "root", {
        ramBase, baseEfi, espTemplate, ...(out ? { out } : {}),
        scripts: { "autorun.sh": loaded.files[relAutorun], "clear-misc.sh": loaded.files[relClear] },
        scriptsSha256: { "autorun.sh": loaded.filesSha256[relAutorun], "clear-misc.sh": loaded.filesSha256[relClear] },
        removeFiles: ["root-install-nvme.sh", "product-vbmeta.img", "bootstate.seed", "recovery-manifest"],
        rebuildUkiPy: loaded.files[relRebuild], rebuildUkiPySha256: loaded.filesSha256[relRebuild],
      }, 1800_000);
      return {
        ok: Boolean(res.ok),
        summary: res.ok
          ? `misc-recovery unsigned efi=${String(res.efiSha256 ?? "").slice(0, 12)}, iso=${String(res.isoSha256 ?? "").slice(0, 12)}`
          : `build-misc-recovery failed: ${res.error}`,
        evidence: JSON.stringify(res),
      };
    }

    case "stage-brave-apk": {
      const lineageRoot = needSafeHostPath(h, params.lineageRoot, "param lineageRoot");
      const apk = needSafeHostPath(h, params.apk, "param apk");
      const buildTools = needSafeHostPath(h, params.buildTools, "param buildTools");
      const { files, filesSha256 } = load(BRAVE_FILES, rev);
      const res = h.runHosted(operationId, STAGE_BRAVE_APK_STEP, "gad",
        { lineageRoot, apk, buildTools, files, filesSha256 }, 600_000);
      return {
        ok: Boolean(res.ok),
        summary: res.ok
          ? `staged verified Brave APK sha256=${String(res.apkSha256 ?? "").slice(0, 12)}`
          : `stage-brave-apk failed: ${res.error}`,
        evidence: JSON.stringify(res),
      };
    }

    case "stage-setupwizard-apk": {
      const targetFilesDir = needSafeHostPath(h, params.targetFilesDir, "param targetFilesDir");
      const apk = needSafeHostPath(h, params.apk, "param apk");
      const apkSha256 = h.need(params.apkSha256, RE_SHA256, "param apkSha256");
      const toolsBin = needSafeHostPath(h, params.toolsBin, "param toolsBin");
      const res = h.runHosted(operationId, STAGE_SETUPWIZARD_STEP, "gad",
        { targetFilesDir, apk, apkSha256, toolsBin }, 600_000);
      return {
        ok: Boolean(res.ok),
        summary: res.ok
          ? `SetupWizard replaced: apk=${String(res.apkSha256 ?? "").slice(0, 12)}, apkcerts=${String(res.apkcertsSha256 ?? "").slice(0, 12)}`
          : `stage-setupwizard-apk failed: ${res.error}`,
        evidence: JSON.stringify(res),
      };
    }

    case "ab-packaging-check": {
      const profile = h.need(params.profile, /^(standard|protected-v3)$/, "param profile (standard or protected-v3)");
      const check = h.need(params.check, /^(boot-packaging|first-stage-fstab|stage-first-stage|stage-boot-state-hal)$/,
        "param check (boot-packaging, first-stage-fstab, stage-first-stage, or stage-boot-state-hal)");
      if (check === "stage-boot-state-hal" && profile !== "protected-v3") {
        h.fail("INVALID_ARGUMENT", "stage-boot-state-hal requires profile=protected-v3");
      }
      if (check === "stage-first-stage" && profile !== "standard") {
        h.fail("INVALID_ARGUMENT", "stage-first-stage requires profile=standard");
      }
      const payload: Record<string, unknown> = { profile, check };
      if (check === "stage-boot-state-hal") {
        payload.hardwareRoot = needSafeHostPath(h, params.hardwareRoot, "param hardwareRoot");
        payload.sharedPersistHeader = needSafeHostPath(h, params.sharedPersistHeader, "param sharedPersistHeader");
      } else {
        payload.lineageRoot = needSafeHostPath(h, params.lineageRoot, "param lineageRoot");
        const out = optSafeHostPath(h, params.out, "param out");
        if (out) payload.out = out;
      }
      const fileList = profile === "protected-v3" ? AB_V3_FILES : AB_STANDARD_FILES;
      const { files, filesSha256 } = load(fileList, rev);
      payload.files = files; payload.filesSha256 = filesSha256;
      const res = h.runHosted(operationId, AB_PACKAGING_CHECK_STEP, "gad", payload, 1800_000);
      return {
        ok: Boolean(res.ok),
        summary: res.ok
          ? `${profile}/${check} passed`
          : `${profile}/${check} failed: ${res.error}`,
        evidence: JSON.stringify(res),
      };
    }

    case "ota-reference-build": {
      const mode = h.need(params.mode, /^(ab-build|ab-ota)$/, "param mode (ab-build or ab-ota)");
      const buildRoot = needSafeHostPath(h, params.buildRoot, "param buildRoot");
      const jobs = Number(h.need(params.jobs ?? "16", /^\d{1,2}$/, "param jobs"));
      if (jobs < 1 || jobs > 64) h.fail("INVALID_ARGUMENT", "param jobs must be 1..64");
      const variant = h.need(params.variant ?? "userdebug", /^(userdebug|user)$/, "param variant");
      const buildNumber = h.opt(params.buildNumber, RE_LABEL, "param buildNumber");
      const wrongKey = optSafeHostPath(h, params.wrongKey, "param wrongKey");
      const targetRelease = h.opt(params.targetRelease, /^[a-z0-9_]{1,24}$/, "param targetRelease");
      const res = h.runHosted(operationId, OTA_REFERENCE_BUILD_STEP, "gad", {
        mode, buildRoot, jobs, variant,
        ...(buildNumber ? { buildNumber } : {}),
        ...(wrongKey ? { wrongKey } : {}),
        ...(targetRelease ? { targetRelease } : {}),
      }, 6 * 3600_000);
      return {
        ok: Boolean(res.ok),
        summary: res.ok
          ? `ota-reference-build ${mode} succeeded`
          : `ota-reference-build ${mode} failed: ${res.error}`,
        evidence: JSON.stringify(res),
      };
    }

    case "create-persistence-images": {
      const sourceDir = needSafeHostPath(h, params.sourceDir, "param sourceDir");
      const outDir = optSafeHostPath(h, params.outDir, "param outDir");
      const userdataBytes = Number(h.need(params.userdataBytes ?? "6442450944", /^\d{8,12}$/, "param userdataBytes"));
      const metadataBytes = Number(h.need(params.metadataBytes ?? "67108864", /^\d{8,12}$/, "param metadataBytes"));
      const cacheBytes = Number(h.need(params.cacheBytes ?? "134217728", /^\d{8,12}$/, "param cacheBytes"));
      const minFreeKb = Number(h.need(params.minFreeKb ?? "11534336", /^\d{1,12}$/, "param minFreeKb"));
      for (const [label, sz] of [["userdataBytes", userdataBytes], ["metadataBytes", metadataBytes], ["cacheBytes", cacheBytes]] as const) {
        if (sz < 16 * 1024 * 1024 || sz % 4096 !== 0) h.fail("INVALID_ARGUMENT", `param ${label} must be >= 16 MiB and 4096-aligned`);
      }
      const res = h.runHosted(operationId, CREATE_PERSISTENCE_IMAGES_STEP, "gad",
        { sourceDir, ...(outDir ? { outDir } : {}), userdataBytes, metadataBytes, cacheBytes, minFreeKb }, 1800_000);
      return {
        ok: Boolean(res.ok),
        summary: res.ok
          ? `persistence images ready in ${res.outDir}`
          : `create-persistence-images failed: ${res.error}`,
        evidence: JSON.stringify(res),
      };
    }

    case "collect-ota-readback": {
      const serial = h.need(params.serial, RE_ADB_SERIAL, "param serial");
      const expectedIncremental = h.need(params.expectedIncremental, RE_INCREMENTAL, "param expectedIncremental");
      const previousSlot = h.opt(params.previousSlot, /^(_a|_b)$/, "param previousSlot (_a or _b)");
      const retainedFile = h.opt(params.retainedFile, RE_RETAINED_FILE, "param retainedFile");
      const retainedSha256 = h.opt(params.retainedSha256, RE_SHA256_ANY_CASE, "param retainedSha256")?.toLowerCase();
      if (Boolean(retainedFile) !== Boolean(retainedSha256)) {
        h.fail("INVALID_ARGUMENT", "param retainedFile and param retainedSha256 must be supplied together");
      }
      const res = h.runHosted(operationId, COLLECT_OTA_READBACK_STEP, "gad", {
        serial, expectedIncremental,
        ...(previousSlot ? { previousSlot } : {}),
        ...(retainedFile ? { retainedFile, retainedSha256 } : {}),
      }, 300_000);
      return {
        ok: Boolean(res.ok),
        summary: res.ok
          ? `OTA readback ok: ${res.product} ${res.incremental} slot=${res.slot} vb=${res.verifiedBoot}`
          : `collect-ota-readback failed: ${res.error}`,
        evidence: String(res.output ?? JSON.stringify(res)),
      };
    }

    case "apply-source-patches": {
      // One profile, or an ordered comma-separated list: the first failure stops the rest.
      const profiles = h.need(params.profile, /^[a-z0-9-]{1,40}(,[a-z0-9-]{1,40}){0,15}$/, "param profile").split(",");
      const unknown = profiles.find((name) => !SOURCE_PATCH_PROFILES[name]);
      if (unknown) h.fail("INVALID_ARGUMENT", `unknown param profile ${unknown} (expected one of: ${Object.keys(SOURCE_PATCH_PROFILES).join(", ")})`);
      const srcRoot = needSafeHostPath(h, params.srcRoot, "param srcRoot");
      const checkOnly = h.need(params.checkOnly ?? "no", /^(yes|no)$/, "param checkOnly (yes or no)") === "yes";
      const results: Array<Record<string, unknown>> = [];
      for (const profile of profiles) {
        const spec = SOURCE_PATCH_PROFILES[profile], { files, filesSha256 } = load(spec.files, rev);
        const res = h.runHosted(operationId, APPLY_SOURCE_PATCHES_STEP, "gad", {
          profile, scriptRel: spec.script, srcRoot, checkOnly, ...(spec.target ? { target: spec.target } : {}), files, filesSha256,
        }, 600_000);
        results.push(res);
        if (!res.ok) return { ok: false, summary: `apply-source-patches ${profile} failed: ${res.error}`, evidence: JSON.stringify(results) };
      }
      return { ok: true, summary: `apply-source-patches ${params.profile}${checkOnly ? " (check)" : ""} ok`, evidence: JSON.stringify(profiles.length === 1 ? results[0] : results) };
    }

    case "relocate-userdata": {
      const target = needSafeHostPath(h, params.target, "param target");
      const allowAnyGuid = h.need(params.allowAnyGuid ?? "no", /^(yes|no)$/, "param allowAnyGuid (yes or no)") === "yes";
      const noFormat = h.need(params.noFormat ?? "no", /^(yes|no)$/, "param noFormat (yes or no)") === "yes";
      const { files, filesSha256 } = load(["android/desktop/pc-ab-device/relocate_userdata.py"], rev);
      const res = h.runHosted(operationId, RELOCATE_USERDATA_STEP, "gad", {
        target,
        allowAnyGuid,
        noFormat,
        files,
        filesSha256,
      }, 600_000);
      const nu = (res.newUserdata ?? {}) as { start?: number; end?: number; bytes?: number };
      const gib = typeof nu.bytes === "number" ? (nu.bytes / (1024 ** 3)).toFixed(2) : "?";
      const fmt = res.formattedExt4 === false ? "zero-only" : "ext4";
      return {
        ok: Boolean(res.ok),
        summary: res.ok
          ? `p13 userdata relocated to ${nu.start}..${nu.end} (${gib} GiB, ${fmt}), p14 sha256=${String(res.p14Sha256After ?? "").slice(0, 12)} unchanged`
          : `relocate-userdata failed: ${res.error}`,
        evidence: JSON.stringify(res),
      };
    }
  }
}
