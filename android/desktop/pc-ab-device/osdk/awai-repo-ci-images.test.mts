import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { jobImage, runImages } from "./awai-repo-ci-images.mts";

test("a job runs its own reviewed image, else the spec image (AWAI-4839)", () => {
  const spec = { image: "awai-ci-node24:20261216" };
  assert.equal(jobImage(spec, {}), "awai-ci-node24:20261216");
  assert.equal(jobImage(spec, { image: "awai-ci-rust:20261229" }), "awai-ci-rust:20261229");
});

test("the run collects every job image once, before the first job starts (AWAI-4839)", () => {
  const spec = { image: "awai-ci-node24:20261216" };
  assert.deepEqual(runImages(spec, []), []);
  assert.deepEqual(runImages(spec, [{}, { image: "awai-ci-rust:20261229" }, {}]), ["awai-ci-node24:20261216", "awai-ci-rust:20261229"]);
});

test("every allowlisted image family has a reviewed Containerfile (AWAI-4839)", () => {
  for (const name of ["node24", "clj24", "native", "android", "rust"]) {
    assert.ok(existsSync(new URL(`./ci-images/awai-ci-${name}.Containerfile`, import.meta.url)), name);
  }
});
