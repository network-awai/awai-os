import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scriptSrc, styleSrc, imageSrc, staticReportConnectSrc } from "../src/csp.js";

test("only the HTTP shell permits the static same-origin report", () => {
  const declared = "connect-src https://relay.awai.network";
  assert.equal(staticReportConnectSrc(declared, "http", true), `${declared} 'self'`);
  assert.equal(staticReportConnectSrc(declared, "file", true), declared);
  assert.equal(staticReportConnectSrc(declared, "http", false), declared);
});

test("the file kiosk keeps the exact script/style sources", () => {
  assert.equal(scriptSrc("file"), "script-src file:");
  assert.equal(styleSrc("file"), "style-src file:");
  assert.equal(scriptSrc(undefined), "script-src file:");
  assert.equal(styleSrc("anything-else"), "style-src file:");
  assert.equal(imageSrc("file"), "img-src file:");
  assert.equal(imageSrc(undefined), "img-src file:");
});

test("the http preview allows its own origin like the link page", () => {
  assert.equal(scriptSrc("http"), "script-src 'self'");
  assert.equal(styleSrc("http"), "style-src 'self'");
  assert.equal(imageSrc("http"), "img-src 'self'");
});

test("the shell template carries the build placeholders", async () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const template = await readFile(path.join(root, "index.html"), "utf8");
  for (const token of ["__SCRIPT_SRC__", "__STYLE_SRC__", "__IMAGE_SRC__", "__DAPPS_JSON__", "__AGENT_ORIGIN__", "__RELAY_ORIGIN__", "__SUPPORT_DESK_ORIGIN__", "__COMPUTE_DESK_ORIGIN__", "__COMPUTE_PROVIDER_DID__"]) {
    assert.ok(template.includes(token), token);
  }
  // What build.mjs writes by default must equal the pre-change template.
  const catalog = JSON.stringify(JSON.parse(await readFile(path.join(root, "src/dapps.json"), "utf8")));
  const built = template
    .replace("__CONNECT_SRC__", "connect-src https://example.invalid")
    .replace("__SCRIPT_SRC__", scriptSrc("file"))
    .replace("__STYLE_SRC__", styleSrc("file"))
    .replace("__IMAGE_SRC__", imageSrc("file"))
    .replace("__DAPPS_JSON__", catalog)
    .replace("__AGENT_ORIGIN__", "https://agent.invalid:8443")
    .replace("__RELAY_ORIGIN__", "https://relay.awai.network")
    .replace("__SUPPORT_DESK_ORIGIN__", "")
    .replace("__COMPUTE_DESK_ORIGIN__", "")
    .replace("__COMPUTE_PROVIDER_DID__", "");
  assert.ok(!built.includes("__"));
  assert.ok(built.includes('data-support-desk-origin=""'));
  assert.ok(built.includes('data-compute-desk-origin=""'));
  assert.ok(built.includes('data-compute-provider-did=""'));
  assert.ok(built.includes("script-src file:; style-src file:;"));
  assert.ok(built.includes('"id":"soshiki"'));
  assert.ok(built.includes('data-relay-origin="https://relay.awai.network"'));
  const http = template.replace("__SCRIPT_SRC__", scriptSrc("http")).replace("__STYLE_SRC__", styleSrc("http"));
  assert.ok(http.includes("script-src 'self'; style-src 'self';"));
});
