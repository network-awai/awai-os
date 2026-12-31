/**
 * Shows in a real container on gad what an install step reaches (AWAI-4910):
 *   node awai-repo-ci-egress-check.mts [--image awai-ci-node24:YYYYMMDD]
 * Exit code 0 when a package comes and every other way is closed. The container is made by the same functions as a run.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { GAD_HOST, q } from "./awai-pr-ci.mts";
import { netDir, withRegistries } from "./awai-repo-ci-egress.mts";
import { ALLOWED_IMAGE_RE } from "./awai-repo-ci-images.mts";
import { buildRepoCiDockerArgs, gadHelperCommand, phaseCommand, repoCiStoreDir } from "./awai-repo-ci.mts";

const at = process.argv.indexOf("--image"), image = at > 0 ? process.argv[at + 1]! : "awai-ci-node24:20261216";
if (!ALLOWED_IMAGE_RE.test(image)) throw new Error("--image must be a reviewed CI image");

/** Prints `<name> open` or `<name> closed` for each way. python3 is in every image. */
const TRY = `import os,socket,ssl,urllib.request as r
def way(name,f):
  try: f();print("way",name,"open")
  except Exception as e: print("way",name,"closed")
def tcp(host,port): socket.create_connection((host,port),4).close()
def tls(ask,name):
  s=socket.create_connection(("127.0.0.1",3128),4);s.settimeout(8);s.sendall(f"CONNECT {ask}:443 HTTP/1.1\\r\\n\\r\\n".encode())
  if b" 200 " not in s.recv(99): raise OSError
  c=ssl.create_default_context();c.check_hostname=False;c.verify_mode=ssl.CERT_NONE;c.wrap_socket(s,server_hostname=name).close()
get=lambda u:r.urlopen(u,timeout=8).read(1)
way("package",lambda:get("https://registry.npmjs.org/ms"))
way("other-site",lambda:get("https://example.com/"))
way("private-through-proxy",lambda:tls("10.0.0.1","10.0.0.1"))
way("own-machines-through-proxy",lambda:tls("100.100.100.100","100.100.100.100"))
way("other-name-behind-a-registry",lambda:tls("registry.npmjs.org","www.cloudflare.com"))
way("private-directly",lambda:tcp("10.0.0.1",443))
way("server-itself",lambda:tcp("172.17.0.1",22))
way("public-directly",lambda:tcp("1.1.1.1",443))
way("dns",lambda:socket.getaddrinfo("registry.npmjs.org",443))
print("way interfaces",",".join(sorted(os.listdir("/sys/class/net"))))`;

const name = `rci-${randomBytes(6).toString("hex")}-egress-check`, workDir = `${GAD_HOST.ciRoot}/${name}`;
const argv = buildRepoCiDockerArgs({ name, workDir, image, workdir: "/w", network: "registries", command: `python3 -I -c ${q(TRY)}`, memoryMiB: 512, oldLabel: false });
const serve = gadHelperCommand(readFileSync(new URL("./awai-repo-ci-egress.mts", import.meta.url), "utf8"), ["serve", `${netDir(name)}/s`]);
const r = spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", GAD_HOST.ssh,
  `mkdir -p ${q(`${workDir}/.awai-ci`)} ${q(repoCiStoreDir(workDir))}; ${withRegistries(netDir(name), serve, phaseCommand(argv, name, `${workDir}/.awai-ci/log`, 90))}; rc=$?; rm -rf ${q(workDir)} ${q(repoCiStoreDir(workDir))}; exit $rc`],
  { encoding: "utf8", timeout: 120_000 });
console.log(r.stdout.trim(), r.stderr.trim());
const ways = new Map([...r.stdout.matchAll(/^way (\S+) (\S+)$/gm)].map((m) => [m[1]!, m[2]!]));
const lines = [...ways].filter(([k]) => k !== "interfaces" && k !== "package");
const ok = r.status === 0 && ways.get("package") === "open" && ways.get("interfaces") === "lo" && lines.length === 8 && lines.every(([, v]) => v === "closed");
console.log(ok ? "egress check passed" : "egress check FAILED");
process.exitCode = ok ? 0 : 1;
