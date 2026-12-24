#!/usr/bin/env node
// Copies the kept files of a CI job from gad to the private B2 bucket and links them from the commit status (AWAI-3834).
//
//   node awai-repo-ci-b2.mts plan    --repo <org/repo> --sha <sha> --job <id>
//   node awai-repo-ci-b2.mts publish --repo <org/repo> --sha <sha> --job <id>
//
// It runs on 21mbp: rclone holds the B2 key there, and gad gets none. A file goes to `<org>/<repo>/<commit>/<job>/<sha256>/`
// beside a manifest, is never overwritten, and is downloaded again to compare its SHA-256. The link needs a B2 login; no
// download token is written anywhere.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { evaluateRepoScope, gad, GAD_HOST, q, sh } from "./awai-pr-ci.mts";
import { REPO_CI_LEDGER, repoCiStatusDescription, type RepoCiReceipt } from "./awai-repo-ci.mts";

export const B2_REMOTE = "b2-master";
export const B2_BUCKET = "tatara-apk-artifacts";
export const B2_MANIFEST_SCHEMA = "awai-repo-ci-b2.v1";

export interface PublishPlan {
  receiptDigest: string;
  files: Array<{ name: string; bytes: number; sha256: string; stored: string; key: string }>;
  manifestKey: string;
}

/** The newest successful receipt of the job that kept files, as a plan; every path in it is checked again. */
export function publishPlan(ledger: string, repo: string, sha: string, job: string): { plan: PublishPlan; receipt: RepoCiReceipt } {
  const receipts = ledger.split("\n").flatMap((l) => {
    try {
      return l ? [JSON.parse(l) as RepoCiReceipt] : [];
    } catch {
      return [];
    }
  });
  const receipt = receipts.filter((r) => r.repo === repo && r.sha === sha && r.context === `awai-vm/${job}` && r.state === "success" && r.artifacts?.length).at(-1);
  if (!receipt) throw new Error(`no successful run of ${job} on ${repo}@${sha.slice(0, 12)} kept a file`);
  const base = `${repo}/${sha}/${job}`;
  const files = receipt.artifacts!.map((a) => {
    const name = a.stored.split("/").pop()!;
    if (!/^[0-9a-f]{64}$/.test(a.sha256) || a.sha256 !== a.readbackSha256 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || !a.stored.endsWith(`/${a.sha256}/${name}`)) throw new Error(`receipt ${receipt.receiptDigest.slice(0, 16)}: ${a.path} is not a kept file`);
    return { name, bytes: a.bytes, sha256: a.sha256, stored: a.stored, key: `${base}/${a.sha256}/${name}` };
  });
  return { plan: { receiptDigest: receipt.receiptDigest, files, manifestKey: `${base}/${receipt.receiptDigest}.json` }, receipt };
}

export function manifestOf(repo: string, sha: string, job: string, plan: PublishPlan): string {
  return `${JSON.stringify({ schema: B2_MANIFEST_SCHEMA, repo, sha, job, receiptDigest: plan.receiptDigest, files: plan.files.map(({ name, bytes, sha256, key }) => ({ name, bytes, sha256, key })) }, null, 2)}\n`;
}

/** The host of the bucket's files, from a link that B2 made; its token is dropped. */
export function b2FileUrl(link: string, key: string): string {
  const u = new URL(link);
  if (u.protocol !== "https:" || !/^f\d{3}\.backblazeb2\.com$/.test(u.hostname)) throw new Error("not a B2 file host");
  return `https://${u.hostname}/file/${B2_BUCKET}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const at = (key: string) => `${B2_REMOTE}:${B2_BUCKET}/${key}`;

function rclone(args: string[]): Buffer {
  const r = sh("rclone", args, { timeoutMs: 600_000 });
  if (r.status !== 0) throw new Error(`rclone ${args[0]} failed: ${r.stderr.trim().slice(-300)}`);
  return r.stdout;
}

function put(file: string, key: string, want: string): void {
  rclone(["copyto", "--immutable", file, at(key)]);
  const got = digest(rclone(["cat", at(key)]));
  if (got !== want) throw new Error(`${key} reads back from B2 as ${got}, not ${want}`);
}

function publish(repo: string, sha: string, job: string, plan: PublishPlan, receipt: RepoCiReceipt): Record<string, unknown> {
  const dir = mkdtempSync(join(tmpdir(), "awai-ci-b2-"));
  try {
    for (const f of plan.files) {
      const local = join(dir, f.name);
      const got = spawnSync("scp", ["-q", "-o", "BatchMode=yes", `${GAD_HOST.ssh}:${f.stored}`, local], { timeout: 900_000 });
      if (got.status !== 0) throw new Error(`gad did not give ${f.stored}`);
      const have = digest(readFileSync(local));
      if (have !== f.sha256) throw new Error(`${f.stored} arrives as ${have}`);
      put(local, f.key, f.sha256);
    }
    const manifest = manifestOf(repo, sha, job, plan);
    writeFileSync(join(dir, "manifest.json"), manifest);
    put(join(dir, "manifest.json"), plan.manifestKey, digest(Buffer.from(manifest)));
    const url = b2FileUrl(rclone(["link", "--expire", "1m", at(plan.files[0]!.key)]).toString("utf8").trim(), plan.files[0]!.key);
    const status = sh("gh", ["api", "-X", "POST", `repos/${repo}/statuses/${sha}`, "-f", "state=success", "-f", `context=awai-vm/${job}`, "-f", `target_url=${url}`, "-f", `description=${repoCiStatusDescription(receipt)}`], { timeoutMs: 30_000 });
    if (status.status !== 0) throw new Error(`the copy is in B2, but the status was not written: ${status.stderr.trim().slice(-200)}`);
    return { ok: true, url, manifest: at(plan.manifestKey), files: plan.files.map((f) => ({ name: f.name, bytes: f.bytes, sha256: f.sha256, b2ReadbackSha256: f.sha256 })) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, ...args] = process.argv.slice(2);
  const flag = (n: string) => args[args.indexOf(n) + 1 || args.length] ?? "";
  const repo = flag("--repo"), sha = flag("--sha"), job = flag("--job");
  const [org = "", name = ""] = repo.split("/");
  const scope = evaluateRepoScope({ org, repo: name, slug: repo, number: 0 });
  if ((cmd !== "plan" && cmd !== "publish") || !scope.ok || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || !/^[0-9a-f]{40}$/.test(sha) || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(job)) {
    console.error(`usage: awai-repo-ci-b2.mts plan|publish --repo <owned org/repo> --sha <40 hex> --job <id>${scope.ok ? "" : ` (${scope.reason})`}`);
    process.exit(2);
  }
  const lines = gad(`grep -F ${q(sha)} ${q(REPO_CI_LEDGER)}`, undefined, 60_000);
  const { plan, receipt } = publishPlan(lines.stdout.toString("utf8"), repo, sha, job);
  console.log(JSON.stringify(cmd === "plan" ? { phase: "VALIDATE_ONLY", bucket: B2_BUCKET, ...plan } : { phase: "VALIDATE_AND_EXECUTE", ...publish(repo, sha, job, plan, receipt) }, null, 2));
}
