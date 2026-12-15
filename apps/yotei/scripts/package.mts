/** Prepare reviewable development artifacts. Never publishes, installs, or reads signing keys. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface ReleaseManifest {
  id: string;
  version: string;
  tauri: string;
  files: Record<string, string>;
}

interface DeliveryArtifact {
  kind: "static-web" | "apk";
  sha256: string;
  signerSha256?: string;
}

const app = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);

function arg(name: string): string | null {
  const i = args.indexOf(name);
  return i < 0 ? null : (args[i + 1] ?? null);
}

const out = resolve(arg("--out") || resolve(app, "../../.agent-output/yotei-delivery"));
await mkdir(out, { recursive: true });

const dist = resolve(app, "dist");
const manifest = JSON.parse(await readFile(resolve(dist, "release.json"), "utf8")) as ReleaseManifest;
const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

const actual = await readdir(dist);
if (actual.some((n) => n !== "release.json" && !Object.hasOwn(manifest.files, n))) {
  throw new Error("undeclared static artifact");
}
for (const [name, hash] of Object.entries(manifest.files)) {
  if (!/^[a-zA-Z0-9.-]+$/.test(name)) {
    throw new Error("unsafe static path");
  }
  if (sha(await readFile(resolve(dist, name))) !== hash) {
    throw new Error("static digest drift: " + name);
  }
}

const web = "yotei-0.2.0-web.tar.gz";
execFileSync("tar", ["-czf", resolve(out, web), ...actual.sort()], { cwd: dist });
const artifacts: Record<string, DeliveryArtifact> = {
  [web]: { kind: "static-web", sha256: sha(await readFile(resolve(out, web))) },
};

const apk = arg("--apk");
if (apk) {
  const sdk = process.env.ANDROID_HOME;
  if (!sdk) throw new Error("ANDROID_HOME required to verify APK");
  const details = execFileSync(
    resolve(sdk, "build-tools/36.1.0/aapt2"),
    ["dump", "badging", resolve(apk)],
    { encoding: "utf8" },
  );
  if (!details.includes("name='network.itonami.yotei'") || !details.includes("versionName='0.2.0'")) {
    throw new Error("wrong package identity/version");
  }
  const signer = execFileSync(
    resolve(sdk, "build-tools/36.1.0/apksigner"),
    ["verify", "--print-certs", resolve(apk)],
    { encoding: "utf8" },
  ).match(/Signer #1 certificate SHA-256 digest: ([a-f0-9]+)/)?.[1];
  if (!signer) throw new Error("unverified APK");
  const name = "yotei-0.2.0-android-arm64.apk";
  await copyFile(resolve(apk), resolve(out, name));
  artifacts[name] = {
    kind: "apk",
    sha256: sha(await readFile(resolve(out, name))),
    signerSha256: signer,
  };
}

const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: app, encoding: "utf8" }).trim();
const dirty = execFileSync(
  "git",
  ["diff", "--name-only", "HEAD", "--", "apps/yotei", "packages/awai-shell"],
  { cwd: resolve(app, "../.."), encoding: "utf8" },
).trim();

const delivery = {
  schema: "awai.app.delivery.v1",
  id: manifest.id,
  version: manifest.version,
  sourceRevision: revision,
  sourceDirty: Boolean(dirty),
  channel: "development-review",
  tauri: manifest.tauri,
  productionPublisherSignature: null,
  nixos: { source: "apps/yotei/package.nix", qualification: "deferred-by-owner" },
  artifacts,
};

await writeFile(resolve(out, "delivery.json"), JSON.stringify(delivery, null, 2) + "\n");
await writeFile(
  resolve(out, "SHA256SUMS"),
  Object.entries(artifacts)
    .map(([name, a]) => `${a.sha256}  ${name}`)
    .join("\n") + "\n",
);
console.log(JSON.stringify(delivery, null, 2));
