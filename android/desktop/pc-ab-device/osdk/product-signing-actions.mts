// The build-ops Actions for product signing of a whole target-files archive (AWAI-4885, android/release-signing/product/README.md).
// They hold no key. A signature is asked for over a socket that signing_agent.py on the owner's Mac serves; gad only gets signatures back.
import { readFileSync } from "node:fs";
import type { BuildActionSpec } from "./build-ops.mts";
import { SHARED_SOURCE_RE } from "./pc-source-compare.mts";
import { MOUNT_IMAGE_PY } from "./vm-arm64-actions.mts";

type Param = BuildActionSpec["params"][string];
const SHA256 = /^[0-9a-f]{64}$/;
const SIGNING = "../../../release-signing/";
/** The programs a step runs on the build host, sent as text and part of the implementation digest. */
export const signingFile = (name: string) => readFileSync(new URL(SIGNING + name, import.meta.url), "utf8");

export const SIGNING_DISK_BODY = MOUNT_IMAGE_PY + String.raw`
try:
    root = host_path(a["root"], "root")
    disk, image = os.path.join(root, "disk"), "/mnt/gad-extreme-ro/%s-%dg.qcow2" % (a["disk"], a["sizeGiB"])
    if not os.path.ismount("/mnt/gad-extreme-ro"):
        raise ValueError("the external build disk is not mounted")
    os.makedirs(disk, exist_ok=True)
    mount_image(image, a["sizeGiB"], disk, a["disk"])
    import pwd
    gad = pwd.getpwnam("gad")
    os.chown(disk, gad.pw_uid, gad.pw_gid)
    finish({"ok": True, "disk": disk, "image": image, "freeGiB": shutil.disk_usage(disk).free >> 30})
except subprocess.CalledProcessError as exc:
    finish({"ok": False, "error": (str(exc) + " " + str(exc.stderr))[-2000:]})
except (OSError, ValueError, KeyError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/** read-image-signers (as gad, at low priority): read_signers.py on one archive whose SHA-256 is stated. */
export const READ_SIGNERS_BODY = String.raw`
try:
    archive, out, scratch = host_path(a["targetFiles"], "targetFiles"), host_path(a["out"], "out"), host_path(a["scratch"], "scratch")
    if sha256_file(archive) != a["targetFilesSha256"]:
        raise ValueError("target-files SHA-256 mismatch")
    program = os.path.join(w, "read_signers.py")
    open(program, "w").write(a["program"])
    rc, tail = logged(["nice", "-n19", sys.executable, "-I", program, archive, host_path(a["hostTools"], "hostTools"), scratch, out], os.path.join(w, "read.log"))
    if rc:
        finish({"ok": False, "error": tail})
    finish({"ok": True, "out": out, "outSha256": sha256_file(out), "counts": json.loads(tail)})
except (OSError, ValueError, KeyError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/** Write the programs of a signing step into its work directory. Appended to PRELUDE_PY. */
const PROGRAMS_PY = String.raw`
def programs():
    here = os.path.join(w, "tools")
    os.mkdir(here)
    for name, text in a["files"].items():
        with open(os.path.join(here, name), "w") as f:
            f.write(text)
    os.chmod(os.path.join(here, "remote_signer.py"), 0o700)
    return here
def last_json(path):
    with open(path) as f:
        return json.loads(f.read().strip().splitlines()[-1])
`;

/** sign-target-files (as gad): sign_target_files.py; every private-key operation is answered by signing_agent.py on the owner's Mac. */
export const SIGN_TARGET_FILES_BODY = PROGRAMS_PY + String.raw`
try:
    here, work, out = programs(), host_path(a["work"], "work"), host_path(a["out"], "out")
    if os.path.lexists(work) or os.path.lexists(out):
        raise ValueError("work and out must not exist")
    config = {"target": a["target"], "input": host_path(a["targetFiles"], "targetFiles"), "inputSha256": a["targetFilesSha256"], "output": out, "rollbackIndex": a["rollbackIndex"],
              "source": a["source"], "tools": host_path(a["hostTools"], "hostTools"), "work": work, "socket": os.path.expanduser("~gad/.awai-signing/%s.sock" % a["session"]), "threads": a["threads"]}
    with open(os.path.join(here, "config.json"), "w") as f:
        json.dump(config, f)
    log = os.path.join(w, "sign.log")
    rc, tail = logged([sys.executable, "-I", os.path.join(here, "sign_target_files.py"), os.path.join(here, "config.json")], log)
    if rc:
        finish({"ok": False, "error": tail})
    finish({"ok": True, "out": out, "work": work, "receipt": last_json(log)})
except (OSError, ValueError, KeyError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/** generate-signed-ota (as gad): updater-feed.py generate-ota, with ota_from_target_files signing through the same agent. */
export const SIGNED_OTA_BODY = PROGRAMS_PY + String.raw`
try:
    here, out, tools = programs(), host_path(a["out"], "out"), host_path(a["hostTools"], "hostTools")
    java = os.path.join(a["source"], "prebuilts/jdk/jdk21/linux-x86/bin")
    for d in ("bin", "public", "provider", "tmp"):
        os.mkdir(os.path.join(here, d))
    for name in ("java", "payload", "ota"):
        os.symlink(os.path.join(here, "remote_signer.py"), os.path.join(here, "bin", "awai-sign-" + name))
    with open(os.path.join(here, "public/ota.x509.pem"), "w") as f:
        f.write("-----BEGIN CERTIFICATE-----\n" + a["certificate"] + "\n-----END CERTIFICATE-----\n")
    subprocess.run([os.path.join(java, "javac"), "-d", os.path.join(here, "provider"), os.path.join(here, "AwaiRemote.java")], check=True, capture_output=True, text=True)
    os.environ.update(PATH=":".join((os.path.join(tools, "bin"), java, "/usr/bin:/bin")), LD_LIBRARY_PATH=os.path.join(tools, "lib64"), TMPDIR=os.path.join(here, "tmp") if not a["scratch"] else host_path(a["scratch"], "scratch"),
                      AWAI_JAVA=os.path.join(java, "java"), AWAI_SIGN_PROVIDER=os.path.join(here, "provider"), AWAI_SIGN_SOCKET=os.path.expanduser("~gad/.awai-signing/%s.sock" % a["session"]), AWAI_OTA_TOOLS=tools)
    incremental = ["--source-target-files", host_path(a["sourceTargetFiles"], "sourceTargetFiles"), "--source-sha256", a["sourceSha256"]] if a["sourceTargetFiles"] else []
    log = os.path.join(w, "ota.log")
    rc, tail = logged([sys.executable, "-I", os.path.join(here, "updater-feed.py"), "generate-ota", host_path(a["targetFiles"], "targetFiles"), out, "--key", os.path.join(here, "public/ota"),
                       "--certificate-sha256", a["certificateSha256"], "--target-sha256", a["targetFilesSha256"], "--generator", os.path.join(here, "bin/awai-sign-ota"), *incremental], log)
    if rc:
        finish({"ok": False, "error": tail})
    finish({"ok": True, "out": out, "outSha256": sha256_file(out), "bytes": os.path.getsize(out), "certificateSha256": a["certificateSha256"], "receipt": tail[-1500:]})
except subprocess.CalledProcessError as exc:
    finish({"ok": False, "error": (str(exc) + " " + str(exc.stderr))[-2000:]})
except (OSError, ValueError, KeyError) as exc:
    finish({"ok": False, "error": str(exc)[-2000:]})
`;

/** The role table: the committed one, or the one rehearsal.py made. */
function roleTable(file: string): string {
  const text = file ? readFileSync(file, "utf8") : signingFile("product/roles.json");
  if (file && !String(JSON.parse(text).source).startsWith("REHEARSAL")) throw new Error("rehearsalRoles is no role table of a rehearsal");
  return text;
}
const files = (names: string[], extra: Record<string, string> = {}) => ({ ...Object.fromEntries(names.map((n) => [n.split("/").at(-1)!, signingFile(n)])), ...extra });

export function productSigningActions(prelude: string, host: (doc: string, required?: boolean) => Param): Record<string, BuildActionSpec> {
  const targetFiles = { targetFiles: host("target-files ZIP; only read"), targetFilesSha256: { re: SHA256, required: true, doc: "its SHA-256" } };
  const hostTools = host("host output of a build (bin, framework, lib64)");
  const target: Param = { re: /^(7735hs|vm-arm64)$/, required: true, doc: "product" };
  const source: Param = { re: SHARED_SOURCE_RE, required: true, doc: "shared pinned checkout; its public certificates and JDK are read" };
  const session: Param = { re: /^[a-z0-9-]{4,40}$/, required: true, doc: "signing session that signing_agent.py serves" };
  const rehearsalRoles: Param = { re: /^(\/[A-Za-z0-9._/-]+\/roles\.json)?$/, default: "", doc: "roles.json of a rehearsal, on this machine; without it the committed table" };
  return {
    "sign-target-files": {
      effect: "state-changing", stage: "target-files",
      params: { target, ...targetFiles, rollbackIndex: { re: /^([1-9]\d{0,5})?$/, default: "", doc: "AVB rollback index of vbmeta; without it the one of the archive, and never a lower one" }, source, hostTools, session, rehearsalRoles,
        work: host("new directory on a disk with room for the unpacked archive"), out: host("new signed target-files ZIP, on the same disk"), threads: { re: /^([1-9]|1\d|2[0-4])$/, default: "8" } },
      impl: { kind: "hosted", step: prelude + SIGN_TARGET_FILES_BODY, user: "gad", timeoutMs: 7200_000,
        input: (p) => ({ target: p.target, targetFiles: p.targetFiles, targetFilesSha256: p.targetFilesSha256, rollbackIndex: p.rollbackIndex ? Number(p.rollbackIndex) : null, source: p.source, hostTools: p.hostTools, session: p.session, work: p.work, out: p.out, threads: Number(p.threads),
          files: files(["product/sign_target_files.py", "product/read_signers.py", "product/signer_check.py", "product/remote_signer.py", "product/AwaiRemote.java", "prepare-target-files.py", "check-seinfo-certs.py"], { "roles.json": roleTable(p.rehearsalRoles) }) }) },
      replaces: ["sign_target_files_apks typed in a Linux VM on the Mac with the keys in its memory disk (December 2026)"],
    },
    "generate-signed-ota": {
      effect: "state-changing", stage: "target-files",
      params: { target, ...targetFiles, source, hostTools, session, rehearsalRoles, out: host("new OTA package"), scratch: host("directory for temporary files", false),
        sourceTargetFiles: host("for an incremental OTA: the signed target-files of the installed build", false), sourceSha256: { re: /^([0-9a-f]{64})?$/, default: "" } },
      impl: { kind: "hosted", step: prelude + SIGNED_OTA_BODY, user: "gad", timeoutMs: 7200_000,
        input: (p) => {
          const role = JSON.parse(roleTable(p.rehearsalRoles)).targets[p.target].roles.ota;
          if (!role.public) throw new Error(`the OTA certificate of ${p.target} is not in roles.json`);
          return { targetFiles: p.targetFiles, targetFilesSha256: p.targetFilesSha256, source: p.source, hostTools: p.hostTools, session: p.session, out: p.out, scratch: p.scratch ?? "", sourceTargetFiles: p.sourceTargetFiles ?? "", sourceSha256: p.sourceSha256,
            certificate: role.public, certificateSha256: role.sha256, files: files(["product/remote_signer.py", "product/AwaiRemote.java"], { "updater-feed.py": readFileSync(new URL("../updater-feed.py", import.meta.url), "utf8") }) };
        } },
      replaces: ["ota_from_target_files with a key file, or a rehearsal key and whole-file-sign.py afterwards (AWAI-3612)"],
    },
    "signing-disk": {
      effect: "state-changing", stage: "image",
      params: { root: host("this task's directory; the image is mounted at disk/"), disk: { re: /^awai-\d{4}-[a-z0-9-]{1,30}$/, required: true, doc: "name of the image and its nbd unit" },
        sizeGiB: { re: /^(1\d\d|200)$/, default: "150" } },
      impl: { kind: "hosted", step: prelude + SIGNING_DISK_BODY, user: "root", timeoutMs: 600_000, input: (p) => ({ root: p.root, disk: p.disk, sizeGiB: Number(p.sizeGiB) }) },
      replaces: ["qemu-img, qemu-nbd and mount typed in a shell on gad"],
    },
    "read-image-signers": {
      effect: "read-only", stage: "image",
      params: { ...targetFiles, hostTools, scratch: host("existing directory for the unpacked APEX payloads"), out: host("new record file") },
      impl: { kind: "hosted", step: prelude + READ_SIGNERS_BODY, user: "gad", timeoutMs: 1800_000,
        input: (p) => ({ targetFiles: p.targetFiles, targetFilesSha256: p.targetFilesSha256, hostTools: p.hostTools, scratch: p.scratch, out: p.out, program: signingFile("product/read_signers.py") }) },
      replaces: ["apksigner verify --print-certs and avbtool info_image, one file at a time"],
    },
  };
}
