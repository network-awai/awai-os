import assert from "node:assert/strict";
import { test } from "node:test";

import { compareArgs, COMPARE_FILE_LIMIT, notNeededText, parseChanged, pathMatches, pathsErrors, splitByPaths } from "./awai-repo-ci-paths.mts";
import { validateRepoCiSpec } from "./awai-repo-ci.mts";

const jobs = [{ id: "all" }, { id: "car", paths: ["src/", "otehon/owner-store/"] }, { id: "aviation", paths: ["ontology/lib/kansei-*", "specs/x.json"] }];
const needed = (changed: string[] | null) => splitByPaths(jobs, changed).needed.map((j) => j.id);

test("a job runs when a changed file is under its paths; a job without paths always runs", () => {
  assert.deepEqual(needed(["docs/a.md"]), ["all"]);
  assert.deepEqual(needed(["src/a/b.cljc"]), ["all", "car"]);
  assert.deepEqual(needed(["ontology/lib/kansei-core.mts"]), ["all", "aviation"]);
  assert.deepEqual(needed(["docs/a.md", "specs/x.json"]), ["all", "aviation"]);
  assert.deepEqual(splitByPaths(jobs, ["docs/a.md"]).notNeeded.map((j) => j.id), ["car", "aviation"]);
});

test("an unknown change, the CI file, a lock file or a root build file runs every job", () => {
  for (const changed of [null, [], [".awai/ci.json"], ["docs/x/pnpm-lock.yaml"], ["a/Cargo.lock"], ["package.json"], ["tsconfig.studio.json"], ["docs/a.md", "gradle/libs.versions.toml"]]) {
    assert.deepEqual(needed(changed), ["all", "car", "aviation"], String(changed));
  }
  // a package file inside a folder belongs to the jobs that name the folder
  assert.deepEqual(needed(["apps/x/package.json"]), ["all"]);
});

test("patterns: a folder, a file, or names in one folder; nothing else", () => {
  assert.ok(pathMatches("src/", "src/a/b"));
  assert.ok(!pathMatches("src/", "srcx/a"));
  assert.ok(!pathMatches("a.json", "aXjson"));
  assert.ok(!pathMatches("lib/k-*", "lib/k-a/b.mts"));
  assert.deepEqual(pathsErrors(["src/", ".github/x.yml", "ontology/lib/k-*.mts"]), []);
  for (const bad of [[], "src/", ["/src"], ["../x"], ["a/../b"], ["a*/b"], ["*"], ["a b"], ["a//b"], [""], [1], Array(61).fill("a/")]) assert.ok(pathsErrors(bad).length > 0, JSON.stringify(bad));
  const spec = (paths: unknown) => validateRepoCiSpec({ schema: "awai-repo-ci.v1", image: "awai-ci-node24:20261216", jobs: [{ id: "a", paths, steps: [{ id: "s", run: "true" }] }] }).ok;
  assert.deepEqual([spec(["src/"]), spec(["/"]), spec(undefined)], [true, false, true]);
});

test("a renamed file counts under both names; a list that may be cut is no list", () => {
  assert.deepEqual(parseChanged("modified\ta\t\nrenamed\tdocs/b\tsrc/b\n"), ["a", "docs/b", "src/b"]);
  assert.equal(parseChanged("renamed\tdocs/b\t\n"), null);
  assert.equal(parseChanged(""), null);
  assert.equal(parseChanged("{\"message\":\"x\"}"), null);
  const many = (n: number) => Array.from({ length: n }, (_, i) => `added\tf${i}\t`).join("\n");
  assert.equal(parseChanged(many(COMPARE_FILE_LIMIT - 1))!.length, COMPARE_FILE_LIMIT - 1);
  assert.equal(parseChanged(many(COMPARE_FILE_LIMIT)), null);
  assert.equal(compareArgs("o/r", "main", "abc")[1], "repos/o/r/compare/main...abc?per_page=1");
});

test("the check names the paths, within 140 characters", () => {
  assert.equal(notNeededText(["src/", "a.json"]), "not needed: no changed file under src/, a.json");
  const long = notNeededText(Array.from({ length: 30 }, (_, i) => `folder-number-${i}/`));
  assert.ok(long.length <= 140);
  assert.match(long, /folder-number-0\/.* and \d+ more$/);
  assert.ok(notNeededText(["x".repeat(200)]).length <= 140);
});
