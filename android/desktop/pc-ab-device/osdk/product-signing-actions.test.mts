import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { REPO_CI_ARTIFACT_ROOT } from "./awai-repo-ci.mts";
import { BUILD_ACTIONS } from "./build-ops.mts";
import { signingFile } from "./product-signing-actions.mts";
import { AWAI_5074_CPU_DECISION } from "./engine-cpu-decision.mts";
import { AWAI_4953_HOME_DECISION } from "./image-home-decision.mts";
import { AWAI_4885_SIGNING_DECISION, AWAI_4953_SITTING_DECISION } from "./product-signing-decision.mts";
import { specById } from "./script-actions.mts";
import { computeInputsDigest, computeTotals } from "./shipping-agent-ops-decisions.mts";

const SHA = "a".repeat(64);
const HOME = path.posix.dirname(REPO_CI_ARTIFACT_ROOT); // of the build user on gad
const sign = { target: "7735hs", targetFiles: `${HOME}/t.zip`, targetFilesSha256: SHA, rollbackIndex: "6", source: `${HOME}/src`, hostTools: `${HOME}/host`, session: "sitting-1", work: `${HOME}/w`, out: `${HOME}/o.zip`, threads: "8", rehearsalRoles: "" };
const hosted = (name: string) => BUILD_ACTIONS[name].impl as unknown as { user: string; step: string; input: (p: Record<string, string>) => Record<string, unknown> };

test("the role table names one public key per role, the same OS keys for both targets, and no key of its own", () => {
  const table = JSON.parse(signingFile("product/roles.json"));
  assert.equal(Object.keys(table.os).length, 100);
  assert.ok(Object.values(table.os).every((r) => (r as { public: string }).public && (r as { scope: string }).scope === "os"));
  for (const target of ["7735hs", "vm-arm64"]) {
    assert.deepEqual(Object.keys(table.targets[target].roles).sort(), ["avb", "ota", "uefi-db"]);
    for (const role of Object.values(table.targets[target].modules)) assert.ok(table.os[role as string], String(role));
  }
  for (const map of [table.certificates, table.apexContainers, table.apexPayloads]) for (const role of Object.values(map)) assert.ok(table.os[role as string], String(role));
  assert.ok(!signingFile("product/roles.json").includes("PRIVATE"));
});

test("sign-target-files and generate-signed-ota send programs and public data to gad, never a private key", () => {
  const input = hosted("sign-target-files").input(sign) as { files: Record<string, string>; rollbackIndex: number };
  assert.deepEqual(Object.keys(input.files).sort(), ["AwaiRemote.java", "check-seinfo-certs.py", "prepare-target-files.py", "read_signers.py", "remote_signer.py", "roles.json", "sign_target_files.py", "signer_check.py"]);
  assert.equal(input.rollbackIndex, 6);
  assert.equal(hosted("sign-target-files").input({ ...sign, rollbackIndex: "" }).rollbackIndex, null);
  const ota = hosted("generate-signed-ota").input({ ...sign }) as { certificateSha256: string };
  assert.match(ota.certificateSha256, /^7e0b9ffd/);
  for (const name of ["sign-target-files", "generate-signed-ota"]) {
    assert.equal(hosted(name).user, "gad");
    assert.doesNotMatch(JSON.stringify(hosted(name).input(sign)), /BEGIN [A-Z ]*PRIVATE KEY/);
  }
});

test("every parameter of a signing step takes the paths the build host really has", () => {
  const on = (name: string, param: string, value: string) => BUILD_ACTIONS[name].params[param].re.test(value);
  for (const name of ["sign-target-files", "generate-signed-ota"]) {
    assert.ok(on(name, "source", `${HOME}/awai-desktop-e0b6e768/src`) && !on(name, "source", `${HOME}/github/workspaces/x/src`) && !on(name, "source", `${HOME}/awai-desktop-e0b6e768/src/../x`));
    assert.ok(on(name, "targetFiles", `${HOME}/github/workspaces/claude/x/tf-1.zip`));
  }
});

test("only a rehearsal may bring its own role table", (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "roles-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "roles.json");
  writeFileSync(file, JSON.stringify({ source: "mine" }));
  assert.throws(() => hosted("sign-target-files").input({ ...sign, rehearsalRoles: file }), /no role table of a rehearsal/);
  writeFileSync(file, JSON.stringify({ source: "REHEARSAL: throw-away keys" }));
  assert.equal((hosted("sign-target-files").input({ ...sign, rehearsalRoles: file }) as { files: Record<string, string> }).files["roles.json"], readFileSync(file, "utf8"));
});

test("the Python of the signing steps compiles", () => {
  for (const name of ["sign-target-files", "generate-signed-ota", "signing-disk", "read-image-signers"]) {
    const p = spawnSync("python3", ["-I", "-c", "import ast, sys; ast.parse(sys.stdin.read())"], { input: hosted(name).step, encoding: "utf8" });
    assert.equal(p.status, 0, `${name}: ${p.stderr}`);
  }
});

test("everything that can ask 1Password needs the owner, and a rehearsal cannot go through the owner's Action", () => {
  for (const id of ["create-target-keys", "create-publisher-keys", "titles", "serve"]) assert.equal(specById(`product-signing.${id}`)?.requiresOwner, true, id);
  for (const id of ["create-target-keys", "create-publisher-keys"]) assert.ok(specById(`product-signing.${id}`)?.forbid?.includes("--rehearsal"));
  for (const id of ["titles", "serve"]) assert.ok(![...(specById(`product-signing.${id}`)?.flags ?? [])].join().includes("rehearsal"));
});

test("the key of the F-Droid repository is in a session of its own, and its Action names the index with a hash", () => {
  const scopes = specById("product-signing.serve")?.values?.["--scopes"];
  assert.ok(scopes?.test("index") && scopes.test("os,ota,avb") && scopes.test("apps"));
  for (const mixed of ["index,os", "apps,index", "os,ota,avb,index"]) assert.ok(!scopes?.test(mixed), mixed);
  const index = specById("product-signing.index");
  assert.deepEqual([index?.effect, index?.require, index?.hashes, index?.outputs], ["action", ["--session"], [["#1", "#2"]], ["#3"]]);
});

for (const d of [AWAI_4885_SIGNING_DECISION, AWAI_4953_SITTING_DECISION, AWAI_4953_HOME_DECISION, AWAI_5074_CPU_DECISION]) test(`the decision ${d.input.decisionId} recomputes to its recorded totals, digest and single winner`, () => {
  const totals = computeTotals(d.input);
  assert.equal(computeInputsDigest(d.input), d.expectedInputsDigest);
  assert.deepEqual(totals, d.expectedTotals);
  const [first, second] = Object.entries(totals).sort((a, b) => b[1] - a[1]);
  assert.equal(first[0], d.expectedWinner);
  assert.ok(first[1] > second[1]);
});
