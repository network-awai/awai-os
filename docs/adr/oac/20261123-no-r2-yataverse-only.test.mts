// Conformance test for docs/adr/20261123-no-r2-yataverse-only.md (KOTOBA-1123).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ADR_PATH, BASELINE, CLAUSES, FORBIDDEN, evaluate } from "./20261123-no-r2-yataverse-only.mts";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "../../..");

test("every clause id is unique and every forbidden rule names a conformance-test clause", () => {
  assert.ok(existsSync(join(root, ADR_PATH)), "the ADR the clauses restate exists");
  assert.equal(new Set(CLAUSES.map((c) => c.id)).size, CLAUSES.length);
  for (const r of FORBIDDEN) assert.equal(CLAUSES.find((c) => c.id === r.clauseId)?.enforcedBy, "conformance-test");
});

test("evaluator: new matches fail, baseline matches pass, stale baseline fails", () => {
  const r = evaluate([
    { path: "apps/x/wrangler.jsonc", text: '{"r2_buckets": []}' },
    { path: "old/b2.cljc", text: "https://f000.backblazeb2.com" },
    { path: "docs/notes.json", text: "r2_buckets" },
    { path: "apps/y/main.ts", text: "fetch('https://yataverse.com/ipfs/bafy')" },
  ], ["old/b2.cljc", "gone/file.ts"]);
  assert.deepEqual(r.violations, [{ path: "apps/x/wrangler.jsonc", clauseId: "ADR-20261123/2a-no-new-r2-binding" }]);
  assert.deepEqual(r.staleBaseline, ["gone/file.ts"]);
  assert.equal(r.pass, false);
  assert.equal(r.scannedFiles, 3);
});

/** Tracked files; a CI source tree without `.git` is walked instead (installed dependencies are skipped). */
function trackedOrWalked(): string[] {
  try {
    return execFileSync("git", ["-C", root, "ls-files"], { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean);
  } catch {
    return (readdirSync(root, { recursive: true, withFileTypes: true }) as import("node:fs").Dirent[])
      .filter((d) => d.isFile())
      .map((d) => join(d.parentPath, d.name).slice(root.length).replace(/^\/+/, ""))
      .filter((p) => !/(^|\/)(node_modules|\.git|\.pnpm-store)\//.test(p));
  }
}

test("repository conforms: no new R2 / direct-B2 dependency and no stale baseline entry", () => {
  const paths = trackedOrWalked();
  const files = paths.flatMap((p) => {
    const f = join(root, p);
    if (!existsSync(f) || statSync(f).size > 4_000_000) return [];
    return [{ path: p, text: readFileSync(f, "utf8") }];
  });
  const r = evaluate(files);
  assert.deepEqual(r.violations, [], "a new R2 / direct-B2 reference: move it to yataverse.com or record why in the ADR");
  assert.deepEqual(r.staleBaseline, [], "a baseline file no longer matches: remove it from BASELINE");
  assert.ok(r.scannedFiles > 100);
  assert.ok(BASELINE.length > 0);
});
