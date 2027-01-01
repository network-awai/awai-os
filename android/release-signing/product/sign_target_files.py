#!/usr/bin/env python3
"""Sign a whole target-files archive for one product, on the build host and without a key there (AWAI-4885).

  sign_target_files.py CONFIG.json

CONFIG names: target, input, inputSha256, output, rollbackIndex (null: the one of the archive; never a lower one), source (the pinned AOSP checkout; its public certificates
and its JDK are read), tools (host output of a build), work (a new directory), socket, threads. The other files of this
directory and prepare-target-files.py and check-seinfo-certs.py are next to this program.

AOSP's own sign_target_files_apks does the signing. Each private-key operation goes to signing_agent.py on the owner's Mac
over the socket: APKs and APEX containers through AwaiRemote.java, APEX payloads and vbmeta through avbtool's signing helper.
releasetools gets public files only: a certificate per role, and a public key where avbtool wants --key. Before it starts, the
agent has to hold the same public keys as roles.json. Afterwards every signer is read back and checked against the table, the
SELinux policies against the APKs, the images against vbmeta, and no file under META/ may name a path of the build host.
OUTPUT appears only when all of that is right.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import read_signers  # noqa: E402
import remote_signer  # noqa: E402
import signer_check  # noqa: E402

JDK = "prebuilts/jdk/jdk21/linux-x86/bin"
HERE_IN_ARCHIVE = "product-signing"  # releasetools writes the paths of the AVB key and of its helper into META/misc_info.txt, so it gets them relative to its working directory
SEINFO_APKS = {"bluetooth": r"com\.android\.bt\w*\.apex!app/Bluetooth", "nfc": r"com\.android\.nfcservices\.apex!priv-app/Nfc", "sdk_sandbox": r"com\.android\.adservices\.apex!app/SdkSandbox"}


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 22), b""):
            digest.update(block)
    return digest.hexdigest()


def build_host_paths(archive, paths):
    """The files under META/ that name a home folder or one of `paths`, each with the first one found."""
    wanted = re.compile("|".join([r"/(?:home|Users)/", *(re.escape(str(p)) for p in paths)]).encode())
    found = {n: wanted.search(archive.read(n)) for n in archive.namelist() if n.startswith("META/") and not n.endswith("/")}
    return {n: hit[0].decode() for n, hit in found.items() if hit}


def pem(der, kind):
    return f"-----BEGIN {kind}-----\n{base64.encodebytes(der).decode()}-----END {kind}-----\n"


def run(args, **options):
    done = subprocess.run([str(a) for a in args], capture_output=True, text=True, **options)
    if done.returncode:
        raise SystemExit(f"{Path(str(args[0])).name} failed: {(done.stdout + done.stderr)[-3000:]}")
    return done.stdout


class Signing:
    def __init__(self, config):
        self.c, self.work = config, Path(config["work"])
        self.table = json.loads((HERE / "roles.json").read_text())
        self.roles = signer_check.Roles(self.table, config["target"])
        self.source, self.tools = Path(config["source"]), Path(config["tools"])
        self.keys, self.cwd, self.bin = self.work / "public", self.work / "tree", self.work / "bin"
        self.times, self.started = {}, time.time()

    def step(self, name):
        now = time.time()
        self.times[name], self.started = round(now - self.started, 1), now
        print(f"{name}: {self.times[name]} s", flush=True)

    def public_files(self):
        """One file per role; its name is the role that a signing request names."""
        self.keys.mkdir()
        for name, role in self.roles.roles.items():
            if role["scope"] == "db":
                continue
            der = base64.b64decode(role["public"])
            if role["kind"] == "certificate":
                (self.keys / f"{name}.x509.pem").write_text(pem(der, "CERTIFICATE"))
            else:
                (self.keys / f"{name}.pem").write_text(pem(der, "PUBLIC KEY"))

    def source_certificates(self, misc):
        """releasetools finds the certificates to replace in the SELinux policies by their source path, and skips a missing one without an error."""
        extra = [k for name in ("extra_ota_keys", "extra_recovery_keys", "default_system_dev_certificate") for k in misc.get(name, "").split()]
        for path in sorted({*self.table["certificates"], *extra}):
            target = self.cwd / f"{path}.x509.pem"
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(self.source / f"{path}.x509.pem", target)

    def agent(self):
        """The signing session must hold this target's keys, and the same ones as the table."""
        answer = remote_signer.request(op="roles")
        if answer["target"] != self.c["target"]:
            raise SystemExit(f"The signing session is for {answer['target']}.")
        for name, role in self.roles.roles.items():
            if role["scope"] in ("os", "avb") and answer["roles"].get(name) != hashlib.sha256(base64.b64decode(role["public"])).hexdigest():
                raise SystemExit(f"The signing session does not hold the key of {name}.")
        if other := signer_check.of_other_products(self.table, self.c["target"], answer["roles"].values()):
            raise SystemExit(f"The signing session for {self.c['target']} holds {', '.join(other)}.")

    def arguments(self, archive):
        """The options of sign_target_files_apks that map every module to its role."""
        role = lambda name: str(self.keys / name)
        args = ["-o", "--key_mapping", f"awai-ota-release={role('ota')}"]
        for path, name in self.table["certificates"].items():
            args += ["--key_mapping", f"{path}={role(name)}"]
        names = {n.rsplit("/", 1)[1] for n in archive.namelist() if n.endswith((".apk", ".apex", ".capex"))}
        for module, name in self.roles.target["modules"].items():
            if module in names:
                args += ["-e", f"{module}={role(name)}"]
        for base, rows in read_signers.rows(archive.read("META/apexkeys.txt").decode()).items():
            if base in self.table["presignedApexes"] or not {base, base.replace(".apex", ".capex")} & names:
                continue
            container = self.table["apexContainers"].get(read_signers.strip(rows[0]["container_certificate"]))
            payload = self.table["apexPayloads"].get(read_signers.strip(rows[0]["private_key"]))
            if not container or not payload:
                raise SystemExit(f"roles.json has no role for {base}.")
            args += ["-e", f"{base}={role(container)}", "--extra_apex_payload_key", f"{base}={role(payload)}.pem"]
        helper, inside = f"--signing_helper={self.bin / 'awai-sign-avb'}", Path(HERE_IN_ARCHIVE)
        return [*args, "--avb_vbmeta_key", str(inside / "public/avb.pem"), "--avb_vbmeta_algorithm", "SHA256_RSA4096", "--avb_vbmeta_extra_args", f"--signing_helper={inside / 'bin/awai-sign-avb'} --rollback_index {self.rollback}",
                "--avb_apex_extra_args", helper, "--threads", str(self.c["threads"])]

    def rollback_index(self, misc):
        """The build sets the index. A device that has seen it refuses an image with a lower one."""
        built = re.findall(r"--rollback_index[ =](\d+)", misc.get("avb_vbmeta_args", ""))
        built, stated = int(built[-1]) if built else None, self.c.get("rollbackIndex")
        if built is None and stated is None:
            raise SystemExit("The archive has no rollback index; state one.")
        if None not in (built, stated) and stated < built:
            raise SystemExit(f"The archive has rollback index {built}; {stated} is lower.")
        return built if stated is None else stated

    def publishers(self, archive):
        """An app keeps the signature of its publisher, so a wrong one is found before the first request, not after it."""
        certificates, reader, wrong = read_signers.rows(archive.read("META/apkcerts.txt").decode()), read_signers.Reader(), []
        for member in archive.namelist():
            name = member.rsplit("/", 1)[-1]
            if not name.endswith(".apk") or name in self.roles.target["modules"] or not any(r["certificate"] == "PRESIGNED" for r in certificates.get(name, [])):
                continue
            data = archive.read(member)
            if signer_check.is_placeholder(data) and not self.table["source"].startswith("REHEARSAL"):
                wrong.append(f"{name} is a placeholder")
            expected, found = self.roles.target["presigned"].get(name), reader.package(data)["cert"]
            if found != expected:
                wrong.append(f"{name} has {self.roles.name(found)}, the table names {expected[:8] if expected else 'no signer'}")
        if wrong:
            raise SystemExit("Nothing was signed. " + "; ".join(wrong) + ".")

    def environment(self):
        java = self.source / JDK
        return {"PATH": f"{self.tools / 'bin'}:{java}:/usr/bin:/bin", "HOME": str(self.work), "TMPDIR": str(self.work / "tmp"), "LD_LIBRARY_PATH": str(self.tools / "lib64"), "LANG": "C.UTF-8",
                "AWAI_JAVA": str(java / "java"), "AWAI_SIGN_PROVIDER": str(self.work / "provider"), "AWAI_SIGN_SOCKET": self.c["socket"]}

    def prepare(self):
        self.work.mkdir()
        for name in ("tmp", "bin", "tree", "provider"):
            (self.work / name).mkdir()
        (self.cwd / HERE_IN_ARCHIVE).symlink_to(self.work)
        prepared = self.work / "prepared.zip"
        run([sys.executable, "-I", HERE / "prepare-target-files.py", self.c["input"], prepared, "--source-sha256", self.c["inputSha256"], "--dedicated-ota-key", "--require-protected-pc"])
        for name in ("java", "avb", "payload"):
            (self.bin / f"awai-sign-{name}").symlink_to(HERE / "remote_signer.py")
        run([self.source / JDK / "javac", "-d", self.work / "provider", HERE / "AwaiRemote.java"])
        with zipfile.ZipFile(prepared) as archive:
            misc = dict(line.split("=", 1) for line in archive.read("META/misc_info.txt").decode().splitlines() if "=" in line)
            product = re.search(r"^ro\.product\.system\.name=(.*)$", archive.read("SYSTEM/build.prop").decode(), re.M)[1]
            if product != self.roles.target["product"]:
                raise SystemExit(f"The archive is {product}, not {self.roles.target['product']}.")
            self.rollback = self.rollback_index(misc)
            self.publishers(archive)
            self.public_files()
            self.source_certificates(misc)
            return prepared, self.arguments(archive)

    def sign(self, prepared, arguments):
        signed = self.work / "signed.zip"
        with open(self.work / "releasetools.log", "w") as log:
            done = subprocess.run([str(self.tools / "bin/sign_target_files_apks"), "-v", "-p", str(self.tools), "--java_path", str(self.bin / "awai-sign-java"), *arguments, str(prepared), str(signed)],
                                  cwd=self.cwd, env=self.environment(), stdout=log, stderr=subprocess.STDOUT)
        if done.returncode:
            raise SystemExit(f"sign_target_files_apks failed: {(self.work / 'releasetools.log').read_text(errors='replace')[-3000:]}")
        return signed

    def verify(self, signed):
        with zipfile.ZipFile(signed) as archive:
            if named := build_host_paths(archive, [self.work, self.source, self.tools, Path(self.c["input"]).parent, Path(self.c["output"]).parent]):
                raise SystemExit("The signed archive names a path of the build host: " + "; ".join(f"{n} ({p})" for n, p in named.items()) + ".")
        os.environ["PATH"] = self.environment()["PATH"]
        reading = read_signers.read(signed, self.tools, self.work / "tmp")
        (self.work / "signers.json").write_text(json.dumps(reading, indent=1, sort_keys=True))
        result = signer_check.check(reading, self.table, self.c["target"])
        (self.work / "signer-check.json").write_text(json.dumps(result, indent=1, ensure_ascii=False))
        if not result["ok"]:
            raise SystemExit(f"{len(result['problems'])} signers are wrong: " + "; ".join(result["problems"][:8]))
        if result["avb"]["rollbackIndex"] != self.rollback:
            raise SystemExit("vbmeta has another rollback index.")
        with zipfile.ZipFile(signed) as archive, tempfile.TemporaryDirectory(dir=self.work / "tmp") as directory:
            directory = Path(directory)
            wanted = {"SYSTEM/framework/framework-res.apk", "SYSTEM/priv-app/NetworkStack/NetworkStack.apk", "SYSTEM/priv-app/DownloadProvider/DownloadProvider.apk"}
            archive.extractall(directory, [n for n in archive.namelist() if n in wanted or n.endswith("_mac_permissions.xml") or re.fullmatch(r"IMAGES/(boot|vendor_boot|init_boot|system|vendor|\w+_dlkm|product|system_ext|vbmeta\w*)\.img", n)])
            seinfo = []
            for role, pattern in SEINFO_APKS.items():
                name, = [n for n in reading["nested"] if re.match(pattern, n)]
                apex, inside = name.split("!")
                member = next(n for n in archive.namelist() if n.rsplit("/", 1)[-1] in (apex, apex.replace(".apex", ".capex")))
                outer = Path(archive.extract(member, directory))
                with zipfile.ZipFile(outer) as z:
                    if "original_apex" in z.namelist():
                        outer = Path(z.extract("original_apex", directory / role))
                run(["deapexer", "--debugfs_path", self.tools / "bin/debugfs_static", "--fsckerofs_path", self.tools / "bin/fsck.erofs", "extract", outer, directory / f"{role}.d"])
                seinfo += ["--apk", f"{role}={directory / f'{role}.d' / inside}", "--require", role]
            policy = json.loads(run([sys.executable, "-I", HERE / "check-seinfo-certs.py", directory, *seinfo]))
            verified = run([self.tools / "bin/avbtool", "verify_image", "--image", directory / "IMAGES/vbmeta.img", "--key", self.keys / "avb.pem"])
        return result, policy, [line for line in verified.splitlines() if "uccessfully verified" in line]

    def all(self):
        if Path(self.c["output"]).exists():
            raise SystemExit("The output exists.")
        os.environ["AWAI_SIGN_SOCKET"] = self.c["socket"]
        self.agent()
        prepared, arguments = self.prepare()
        self.step("prepare")
        signed = self.sign(prepared, arguments)
        prepared.unlink()
        self.step("sign")
        result, policy, verified = self.verify(signed)
        self.step("verify")
        os.link(signed, self.c["output"])
        receipt = {"schema": "awai.product-signing.v1", "target": self.c["target"], "inputSha256": self.c["inputSha256"], "outputSha256": sha256_file(self.c["output"]),
                   "rolesSha256": sha256_file(HERE / "roles.json"), "releasetoolsSha256": sha256_file(self.tools / "bin/sign_target_files_apks"), "rollbackIndex": self.rollback,
                   "signedBy": result["signedBy"], "avb": result["avb"], "seinfo": policy["roles"], "avbVerified": verified, "seconds": self.times}
        (self.work / "receipt.json").write_text(json.dumps(receipt, indent=1))
        signed.unlink()
        shutil.rmtree(self.work / "tmp")
        print(json.dumps(receipt))


if __name__ == "__main__":
    Signing(json.loads(Path(sys.argv[1]).read_text())).all()
