// The peer receives only public archive bytes and verification code, no keys.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { once } from "node:events";
import { readLegacyPart, type LegacyFileMeta } from "./actions-to-awaifs.mts";

interface ColdProofRequest {
  snapshot: string;
  localPacks: Array<{ name: string; bytes: number; sha256: string }>;
  parts: Array<{ name: string; bytes: number; sha256: string }>;
}

interface ColdCatalog {
  files: Record<string, LegacyFileMeta>;
}

const PEER_COLD_PREFIX =
  ["", "Users", "node", "github", "workspaces", "codex", "awai-2987", ".agent-output", "archive-cold"].join("/") + "/";

const root = process.argv[2] ?? "";
if (!root.startsWith(PEER_COLD_PREFIX) || !/^cold-[a-f0-9-]+$/.test(root.slice(PEER_COLD_PREFIX.length))) {
  throw Error("owned remote cold directory required");
}
const hash = (b: Buffer): string => crypto.createHash("sha256").update(b).digest("hex");
const request = JSON.parse(fs.readFileSync(path.join(root, "request.json"), "utf8")) as ColdProofRequest;
const raw = fs.readFileSync(path.join(root, "manifest.json"));
if (raw.length > 256 * 1024 ** 2 || hash(raw) !== request.snapshot) throw Error("remote catalog checksum");
const catalog = JSON.parse(raw.toString("utf8")) as ColdCatalog;
for (const p of request.localPacks) {
  if (!/^pack-\d+\.car$/.test(p.name) || p.bytes > 64 * 1024 ** 2) throw Error("pack bound");
  const b = fs.readFileSync(path.join(root, "packs", p.name));
  if (b.length !== p.bytes || hash(b) !== p.sha256) throw Error("complete remote pack checksum");
}
for (const p of request.parts) {
  const chunks: Buffer[] = [];
  readLegacyPart(root, catalog.files[p.name]!, p, (b) => chunks.push(b));
  const body = Buffer.concat(chunks);
  if (!process.stdout.write(body)) await once(process.stdout, "drain");
}
console.error(
  JSON.stringify({
    verified: true,
    snapshot: request.snapshot,
    files: request.parts.length,
    scope: "empty remote recovery directory; actual B2 Pack bytes; no provider credentials on peer",
  }),
);
