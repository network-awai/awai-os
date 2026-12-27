import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  DEFAULT_BASELINE_REL,
  MAX_FILE_LINES,
  RATCHET_IDS,
  RATCHET_SCHEMA,
  evaluateRatchets,
  runAllRatchets,
  updateBaselineMonotonic,
  type RatchetBaseline,
} from "./static-ratchets.mts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function makeTree(t: TestContext, files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "awai-ratchets-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return dir;
}

const fakeToken = () => "ghp" + "_" + "A1b2C3d4E5f6G7h8I9j0K1";
const fakePem = () => `-----BEGIN RSA ${"PRI"}VATE KEY-----\n${"A".repeat(48)}\n-----END RSA ${"PRI"}VATE KEY-----\n`;
const fakeHomePath = () => "/" + "Use" + "rs/" + "alice/project";
const fakeIp = () => ["10", "42", "1", "9"].join(".");
const fakeEmail = () => `dev${"@"}corp.internal`;
const broadCmd = () => "fi" + "nd";

test("all 7 canonical ratchet IDs are exported in exact order", () => {
  assert.deepEqual(
    [...RATCHET_IDS],
    [
      "ratchet-zero-sh-mjs",
      "ratchet-no-broad-find-grep-du",
      "ratchet-adr-0093-secrets-pii",
      "ratchet-sync-io-and-polling",
      "ratchet-max-file-lines",
      "ratchet-unapproved-runtime-dep",
      "ratchet-unmeasured-not-zero",
    ],
  );
});

test("ratchet-zero-sh-mjs promotes at zero and rejects newly added .sh/.mjs", (t) => {
  const dir = makeTree(t, { "scripts/ok.mts": "export const ok = true;\n" });
  const base = updateBaselineMonotonic(runAllRatchets(dir), null, { init: true });
  assert.equal(base.ratchets["ratchet-zero-sh-mjs"].count, 0);
  assert.equal(base.ratchets["ratchet-zero-sh-mjs"].mode, "hard-deny");
  assert.equal(evaluateRatchets(runAllRatchets(dir), base).ok, true);

  writeFileSync(path.join(dir, "scripts/bad.sh"), "#!/bin/sh\n");
  const bad = evaluateRatchets(runAllRatchets(dir), base);
  assert.equal(bad.ok, false);
  assert.match(bad.failures.join("\n"), /ratchet-zero-sh-mjs/);
});

test("ratchet-no-broad-find-grep-du flags TS exec and workflow run lines while ignoring git grep and comments", (t) => {
  const dir = makeTree(t, {
    "scripts/clean.mts": `// ${broadCmd()} / is a comment\nconst x = "git grep foo";\n`,
    ".github/workflows/ci.yml": "jobs:\n  t:\n    steps:\n      - name: Search\n        run: git grep hello\n",
  });
  const base = updateBaselineMonotonic(runAllRatchets(dir), null, { init: true });
  assert.equal(base.ratchets["ratchet-no-broad-find-grep-du"].count, 0);

  writeFileSync(path.join(dir, "scripts/bad.mts"), `spawnSync("${broadCmd()}", ["."]);\n`);
  const bad = evaluateRatchets(runAllRatchets(dir), base);
  assert.equal(bad.ok, false);
  assert.match(bad.failures.join("\n"), /ratchet-no-broad-find-grep-du/);

  rmSync(path.join(dir, "scripts/bad.mts"));
  writeFileSync(path.join(dir, ".github/workflows/ci.yml"), `jobs:\n  t:\n    steps:\n      - run: |\n          ${broadCmd()} . -name x\n`);
  const wfBad = evaluateRatchets(runAllRatchets(dir), base);
  assert.equal(wfBad.ok, false);
  assert.match(wfBad.failures.join("\n"), /ratchet-no-broad-find-grep-du/);
});

test("ratchet-adr-0093-secrets-pii hard-denies secrets and ratchets legacy paths/IPs/emails", (t) => {
  const dir = makeTree(t, {
    "notes.md": `legacy ${fakeHomePath()} ${fakeIp()} ${fakeEmail()}\n`,
  });
  const base = updateBaselineMonotonic(runAllRatchets(dir), null, { init: true });
  assert.equal(base.ratchets["ratchet-adr-0093-secrets-pii"].secretCount, 0);
  assert.equal(base.ratchets["ratchet-adr-0093-secrets-pii"].piiPathIpCount, 3);
  assert.equal(evaluateRatchets(runAllRatchets(dir), base).ok, true);

  writeFileSync(path.join(dir, "notes.md"), `legacy ${fakeHomePath()}\n`);
  const lowered = updateBaselineMonotonic(runAllRatchets(dir), base);
  assert.equal(lowered.ratchets["ratchet-adr-0093-secrets-pii"].piiPathIpCount, 1);

  writeFileSync(path.join(dir, "leak.txt"), `TOKEN=${fakeToken()}\n`);
  assert.throws(() => updateBaselineMonotonic(runAllRatchets(dir), null, { init: true }), /hard-deny secret/);
  assert.equal(evaluateRatchets(runAllRatchets(dir), lowered).ok, false);

  rmSync(path.join(dir, "leak.txt"));
  writeFileSync(path.join(dir, "key.txt"), fakePem());
  assert.equal(evaluateRatchets(runAllRatchets(dir), lowered).findings["ratchet-adr-0093-secrets-pii"].secretCount, 1);
});

test("ratchet-sync-io-and-polling flags runtime sync I/O and ignores scripts/ and tests/", (t) => {
  const dir = makeTree(t, {
    "scripts/cli.mts": "readFileSync('a');\n",
    "apps/demo/test/a.test.mts": "setInterval(() => {}, 10);\n",
    "apps/demo/src/app.ts": "export const ok = 1;\n",
  });
  const base = updateBaselineMonotonic(runAllRatchets(dir), null, { init: true });
  assert.equal(base.ratchets["ratchet-sync-io-and-polling"].count, 0);

  writeFileSync(path.join(dir, "apps/demo/src/app.ts"), "setInterval(() => {}, 1000);\n");
  const bad = evaluateRatchets(runAllRatchets(dir), base);
  assert.equal(bad.ok, false);
  assert.match(bad.failures.join("\n"), /ratchet-sync-io-and-polling/);
});

test("ratchet-max-file-lines pins files above 800 lines and drops pins monotonically", (t) => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join("\n") + "\n";
  const dir = makeTree(t, { "src/big.ts": lines(MAX_FILE_LINES + 5) });
  const base = updateBaselineMonotonic(runAllRatchets(dir), null, { init: true });
  assert.equal(base.ratchets["ratchet-max-file-lines"].pinnedFiles?.["src/big.ts"], MAX_FILE_LINES + 5);

  writeFileSync(path.join(dir, "src/big.ts"), lines(MAX_FILE_LINES + 6));
  assert.equal(evaluateRatchets(runAllRatchets(dir), base).ok, false);

  writeFileSync(path.join(dir, "src/newbig.ts"), lines(MAX_FILE_LINES + 1));
  writeFileSync(path.join(dir, "src/big.ts"), lines(MAX_FILE_LINES + 5));
  assert.equal(evaluateRatchets(runAllRatchets(dir), base).ok, false);

  rmSync(path.join(dir, "src/newbig.ts"));
  writeFileSync(path.join(dir, "src/big.ts"), lines(MAX_FILE_LINES));
  const shrunk = updateBaselineMonotonic(runAllRatchets(dir), base);
  assert.equal(shrunk.ratchets["ratchet-max-file-lines"].count, 0);
  assert.equal(shrunk.ratchets["ratchet-max-file-lines"].mode, "hard-deny");
});

test("generated dist-* dirs and *.gen.* files are skipped by sync-io and line-count ratchets", (t) => {
  const bigPoll = `${Array.from({ length: MAX_FILE_LINES + 10 }, (_, i) => `const x${i} = ${i};`).join("\n")}\nsetInterval(() => {}, 1000);\n`;
  const dir = makeTree(t, {
    "apps/demo/dist-tauri/app.js": bigPoll,
    "otehon/shell/src/vendor-runtime.gen.js": bigPoll,
  });
  const findings = runAllRatchets(dir);
  assert.equal(findings["ratchet-sync-io-and-polling"].count, 0);
  assert.equal(findings["ratchet-max-file-lines"].count, 0);
});

test("ratchet-unapproved-runtime-dep enforces allowlist and hard-denies hermes", (t) => {
  const dir = makeTree(t, {
    "apps/a/package.json": JSON.stringify({ dependencies: { zod: "3.0.0" } }),
    "apps/a/Cargo.toml": '[dependencies]\nserde = "1"\n[dev-dependencies]\ninsta = "1"\n',
    "otehon/deps.edn": '{:deps {org.clojure/clojure {:mvn/version "1.12.0"}}}\n',
    "MODULE.bazel": 'bazel_dep(name = "rules_cc", version = "0.0.10")\n',
  });
  const base = updateBaselineMonotonic(runAllRatchets(dir), null, { init: true });
  assert.deepEqual(base.ratchets["ratchet-unapproved-runtime-dep"].approvedRuntimeDeps, {
    npm: ["zod"],
    cargo: ["serde"],
    clojure: ["org.clojure/clojure"],
    bazel: ["rules_cc"],
  });

  writeFileSync(path.join(dir, "apps/a/package.json"), JSON.stringify({ dependencies: { zod: "3.0.0", lodash: "4.0.0" } }));
  const bad = evaluateRatchets(runAllRatchets(dir), base);
  assert.equal(bad.ok, false);
  assert.match(bad.failures.join("\n"), /npm:lodash/);

  writeFileSync(path.join(dir, "apps/a/package.json"), JSON.stringify({ dependencies: { zod: "3.0.0" }, devDependencies: { "hermes-engine": "0.1.0" } }));
  assert.throws(() => updateBaselineMonotonic(runAllRatchets(dir), null, { init: true }), /hard-deny hermes/);
  assert.match(evaluateRatchets(runAllRatchets(dir), base).failures.join("\n"), /hermes/);
});

test("ratchet-unmeasured-not-zero rejects coercing unmeasured/unknown metrics to 0 or pass", (t) => {
  const dir = makeTree(t, {
    "scripts/metrics.mts": 'export const cfr = "unmeasured" as number | "unmeasured";\n',
  });
  const base = updateBaselineMonotonic(runAllRatchets(dir), null, { init: true });
  assert.equal(base.ratchets["ratchet-unmeasured-not-zero"].count, 0);

  writeFileSync(path.join(dir, "scripts/metrics.mts"), "export const cfr = raw.changeFailureRate ?? 0;\n");
  const bad = evaluateRatchets(runAllRatchets(dir), base);
  assert.equal(bad.ok, false);
  assert.match(bad.failures.join("\n"), /ratchet-unmeasured-not-zero/);
});

test("CLI --check --json passes against committed repository baseline and preserves Data != Authority", () => {
  const baselinePath = path.join(REPO_ROOT, DEFAULT_BASELINE_REL);
  const committed = JSON.parse(readFileSync(baselinePath, "utf8")) as RatchetBaseline;
  assert.equal(committed.schema, RATCHET_SCHEMA);
  assert.equal(committed.proposalOnly, true);
  assert.equal(committed.grantsAuthority, false);
  assert.equal(committed.dataEqualsAuthority, false);

  const r = spawnSync(process.execPath, [path.join(REPO_ROOT, "scripts/static-ratchets.mts"), "--check", "--json"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.schema, RATCHET_SCHEMA);
  assert.equal(out.proposalOnly, true);
  assert.equal(out.grantsAuthority, false);
  assert.equal(out.dataEqualsAuthority, false);
  assert.deepEqual(Object.keys(out.summary).sort(), [...RATCHET_IDS].sort());
});
