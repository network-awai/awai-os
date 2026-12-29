import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { BUILD_ACTIONS, BUILD_HOST_PROGRAMS, CUTTLEFISH_RC149_QA_STEP, CUTTLEFISH_STORE_YOTEI_QA_STEP } from "./build-ops.mts";

test("cuttlefish-rc149-qa and cuttlefish-store-yotei-qa are valid Python and registered read-only", () => {
  assert.equal(typeof CUTTLEFISH_STORE_YOTEI_QA_STEP, "string");
  assert.equal(typeof CUTTLEFISH_RC149_QA_STEP, "string");
  assert.equal(BUILD_HOST_PROGRAMS.CUTTLEFISH_STORE_YOTEI_QA_STEP, CUTTLEFISH_STORE_YOTEI_QA_STEP);
  assert.equal(BUILD_HOST_PROGRAMS.CUTTLEFISH_RC149_QA_STEP, CUTTLEFISH_RC149_QA_STEP);
  assert.equal(BUILD_ACTIONS["cuttlefish-rc149-qa"].effect, "read-only");
  assert.equal(BUILD_ACTIONS["cuttlefish-rc149-qa"].stage, "boot-check");
  assert.equal(BUILD_ACTIONS["cuttlefish-rc149-qa"].params.baseInstanceNum.re.test("1"), false);
  assert.equal(BUILD_ACTIONS["cuttlefish-rc149-qa"].params.baseInstanceNum.re.test("9"), true);
  for (const step of [CUTTLEFISH_STORE_YOTEI_QA_STEP, CUTTLEFISH_RC149_QA_STEP]) {
    execFileSync("python3", ["-I", "-c", "import ast, sys; ast.parse(sys.stdin.read())"], { input: step });
  }
  assert.match(CUTTLEFISH_RC149_QA_STEP, /trust_interface_hinted/);
  assert.match(CUTTLEFISH_RC149_QA_STEP, /424f814de7f56a3302f38dcb5a72ed14c2eb7692816a435145dfbc4493f849d5/);
  assert.match(CUTTLEFISH_RC149_QA_STEP, /020100002027\.00/);
  assert.match(CUTTLEFISH_RC149_QA_STEP, /16-launcher3-launch-gallery/);
  assert.match(CUTTLEFISH_RC149_QA_STEP, /17-launcher3-launch-files/);
  assert.match(CUTTLEFISH_RC149_QA_STEP, /18-launcher3-launch-settings/);
  assert.match(CUTTLEFISH_RC149_QA_STEP, /restore_clock\(\)/);
});
