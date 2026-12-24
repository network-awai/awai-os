// AWAI-4686 Track 2: fail-closed kotoba.mcp-app.wasm-module.v1 loader tests.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import {
  BOUNDED_EVENT_LIMIT,
  deleteJudgment,
  eventValid,
  hasNextPage,
  idClass,
  nextSequence,
  overlaps,
  pageDefault,
  patchAdmissible,
  rangeJudgment,
  resolveJudgment,
  slugFormOk,
  updateJudgment,
} from "../../../apps/yotei/osdk/calendar-rules.mts";
import { MAX_EVENT_MINUTES } from "../../../apps/yotei/osdk/domain-rules.mts";
import {
  MCP_APP_WASM_SCHEMA,
  McpAppWasmError,
  RESTRICTED_WASM_PROFILE,
  loadWasmModule,
  sha256Hex,
  summarizeWasmHandle,
  validateWasmManifest,
  verifyAppIdAlignment,
  type McpAppRegistryEntry,
  type WasmModuleManifest,
} from "../wasm-loader.mts";
import {
  loadAppWasmFromEntry,
  resolveWasmArtifactPath,
  verifyAppWasm,
} from "../wasm-host.mts";

const pkgRoot = resolve(import.meta.dirname, "..");
const repoRoot = resolve(pkgRoot, "../..");
const yoteiManifestPath = resolve(repoRoot, "apps/yotei/operations/wasm-manifest.json");
const yoteiArtifactPath = resolve(repoRoot, "apps/yotei/wasm/yotei-rules.wasm");
const yoteiManifest = JSON.parse(readFileSync(yoteiManifestPath, "utf8")) as WasmModuleManifest;
const yoteiBytes = readFileSync(yoteiArtifactPath);
const EXPECTED_YOTEI_SHA256 = "02974f2ce11497ff390df8ae1e8c1976c058f7f79e2bcbf993eef3aecba4d1da";
const EXPECTED_YOTEI_BYTES = 733;

const encodeU32 = (value: number): number[] => {
  const out: number[] = [];
  let n = value >>> 0;
  do {
    let byte = n & 0x7f;
    n >>>= 7;
    if (n !== 0) byte |= 0x80;
    out.push(byte);
  } while (n !== 0);
  return out;
};
const encodeStr = (text: string): number[] => {
  const bytes = [...new TextEncoder().encode(text)];
  return [...encodeU32(bytes.length), ...bytes];
};
const section = (id: number, body: number[]): number[] => [id, ...encodeU32(body.length), ...body];
const wasmBinary = (...sections: number[][]): Uint8Array =>
  new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...sections.flat()]);

async function manifestForBytes(
  bytes: Uint8Array,
  overrides: Partial<WasmModuleManifest> = {},
): Promise<WasmModuleManifest> {
  return {
    ...yoteiManifest,
    byteLength: bytes.byteLength,
    sha256: await sha256Hex(bytes),
    ...overrides,
  };
}

function assertWasmError(code: string) {
  return (error: unknown) => {
    assert.ok(error instanceof McpAppWasmError, `expected McpAppWasmError(${code}), got ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  };
}

test("wasm-loader.mts has zero node: imports (browser-compatible core)", () => {
  const source = readFileSync(resolve(pkgRoot, "wasm-loader.mts"), "utf8");
  assert.doesNotMatch(source, /from\s+["']node:/);
  assert.doesNotMatch(source, /import\s*\(\s*["']node:/);
  assert.doesNotMatch(source, /require\s*\(\s*["']node:/);
});

test("loads real Yotei rules WASM (733 bytes, 0 imports, 15 exports) and matches TS parity", async () => {
  assert.equal(yoteiBytes.byteLength, EXPECTED_YOTEI_BYTES);
  assert.equal(await sha256Hex(yoteiBytes), EXPECTED_YOTEI_SHA256);

  const handle = await loadWasmModule(yoteiBytes, yoteiManifest, {
    expectedApp: { appId: "network.awai.yotei", legacyAppIds: ["network.itonami.yotei"] },
  });

  assert.equal(handle.manifest.schema, MCP_APP_WASM_SCHEMA);
  assert.equal(handle.manifest.profile, RESTRICTED_WASM_PROFILE);
  assert.equal(handle.manifest.appId, "network.awai.yotei");
  assert.deepEqual(handle.manifest.legacyAppIds, ["network.itonami.yotei"]);
  assert.equal(handle.manifest.uiResourceUri, "ui://network.awai.yotei/app");
  assert.equal(handle.appIdAlignment, "exact");
  assert.equal(WebAssembly.Module.imports(handle.module).length, 0);
  assert.equal(Object.keys(handle.exports).length, 15);
  assert.deepEqual(Object.keys(handle.exports).sort(), [...yoteiManifest.exports].sort());
  assert.equal(handle.memoryPages, 1);

  const meta = summarizeWasmHandle(handle);
  assert.equal(meta.status, "verified");
  assert.equal(meta.importCount, 0);
  assert.equal(meta.exportCount, 15);
  assert.equal(meta.sha256, EXPECTED_YOTEI_SHA256);
  assert.equal(meta.byteLength, EXPECTED_YOTEI_BYTES);
  assert.equal(meta.memoryPages, 1);

  // event_valid (including i64 timestamps beyond Number.MAX_SAFE_INTEGER)
  for (const [s, e] of [[0, 1], [5, 5], [10, 5], [-20, -10]] as const) {
    assert.equal(handle.call("event_valid", BigInt(s), BigInt(e)) !== 0, eventValid({ id: "e", start: s, end: e }));
  }
  const big = 9_007_199_254_740_993n;
  assert.equal(handle.call("event_valid", big, big + 1n), 1);
  assert.equal(handle.call("event_valid", big + 1n, big), 0);

  // overlaps
  for (const [as_, ae, bs, be] of [
    [0, 10, 10, 20],
    [0, 11, 10, 20],
    [5, 5, 0, 20],
    [0, 20, 30, 10],
    [-20, -10, -15, 0],
  ] as const) {
    assert.equal(
      handle.call("overlaps", BigInt(as_), BigInt(ae), BigInt(bs), BigInt(be)) !== 0,
      overlaps({ id: "a", start: as_, end: ae }, { id: "b", start: bs, end: be }),
    );
  }

  // slug_form_ok
  for (const [n, illegal] of [[5, 0], [6, 0], [16, 0], [32, 0], [33, 0], [16, 1], [16, -1]] as const) {
    assert.equal(handle.call("slug_form_ok", n, illegal) !== 0, slugFormOk(n, illegal));
  }

  // duration_valid
  const tsDurationValid = (minutes: number, allDay: boolean) =>
    minutes >= 1 && minutes <= MAX_EVENT_MINUTES && (!allDay || minutes % 1440 === 0);
  for (const minutes of [0, 1, 60, 1440, 1441, MAX_EVENT_MINUTES, MAX_EVENT_MINUTES + 1, -1440]) {
    for (const allDay of [false, true]) {
      assert.equal(
        handle.call("duration_valid", BigInt(minutes), allDay ? 1 : 0) !== 0,
        tsDurationValid(minutes, allDay),
        `duration_valid(${minutes}, ${allDay})`,
      );
    }
  }

  // update_judgment & delete_judgment
  for (const hasEvent of [false, true]) {
    for (const storedSeq of [0, 3]) {
      for (const ifSeq of [undefined, 2, 3]) {
        const hasIf = ifSeq === undefined ? 0 : 1;
        const seqVal = ifSeq ?? 0;
        assert.equal(
          handle.call("update_judgment", hasEvent ? 1 : 0, storedSeq, hasIf, seqVal),
          updateJudgment(hasEvent, storedSeq, ifSeq),
        );
        assert.equal(
          handle.call("delete_judgment", hasEvent ? 1 : 0, storedSeq, hasIf, seqVal),
          deleteJudgment(hasEvent, storedSeq, ifSeq),
        );
      }
    }
  }

  // next_sequence (saturating at i32::MAX)
  assert.equal(handle.call("next_sequence", 0), nextSequence(0));
  assert.equal(handle.call("next_sequence", -1), nextSequence(-1));
  assert.equal(handle.call("next_sequence", 41), nextSequence(41));
  assert.equal(handle.call("next_sequence", 2147483647), 2147483647);

  // Spot-check remaining declared exports
  assert.equal(handle.call("bounded_calendar_valid_limit"), BOUNDED_EVENT_LIMIT);
  assert.equal(handle.call("id_class", 0, 1, 0, 0), idClass({ isEmpty: false, isEid: true, isDidEvent: false, isValidSlug: false }));
  assert.equal(handle.call("resolve_judgment", 8, 0, 3), resolveJudgment(8, 0, 3));
  assert.equal(handle.call("resolve_judgment", 8, 0, 0), resolveJudgment(8, 0, 0));
  assert.equal(handle.call("page_default_offset"), pageDefault("offset"));
  assert.equal(handle.call("page_default_limit"), pageDefault("limit"));
  assert.equal(handle.call("has_next_page", 0, 50, 100) !== 0, hasNextPage(0, 50, 100));
  assert.equal(handle.call("has_next_page", 50, 50, 100) !== 0, hasNextPage(50, 50, 100));
  assert.equal(handle.call("range_judgment", 10n, 1, 10n, 1, 11n) !== 0, rangeJudgment(10, { startsAfter: 10, startsBefore: 11 }));
  assert.equal(handle.call("range_judgment", 11n, 1, 10n, 1, 11n) !== 0, rangeJudgment(11, { startsAfter: 10, startsBefore: 11 }));
  assert.equal(handle.call("patch_admissible", 1, 1) !== 0, patchAdmissible(true, true));
  assert.equal(handle.call("patch_admissible", 1, 0) !== 0, patchAdmissible(true, false));

  // Reject calling undeclared exports, linker globals, memory, or Object.prototype keys
  for (const name of ["nonexistent", "__heap_base", "__data_end", "memory", "toString", "constructor"]) {
    assert.throws(() => handle.call(name), assertWasmError("undeclared-export"), name);
  }
});

test("fails closed on tampered byte, hash mismatch, size mismatch, and budgets", async () => {
  const tampered = new Uint8Array(yoteiBytes);
  tampered[tampered.length - 1] ^= 0xff;
  await assert.rejects(loadWasmModule(tampered, yoteiManifest), assertWasmError("hash-mismatch"));
  await assert.rejects(
    loadWasmModule(yoteiBytes, { ...yoteiManifest, sha256: "0".repeat(64) }),
    assertWasmError("hash-mismatch"),
  );
  await assert.rejects(
    loadWasmModule(yoteiBytes.subarray(0, yoteiBytes.length - 1), yoteiManifest),
    assertWasmError("size-mismatch"),
  );
  await assert.rejects(
    loadWasmModule(yoteiBytes, { ...yoteiManifest, budgets: { maxBytes: 100, maxMemoryPages: 1 } }),
    assertWasmError("over-budget"),
  );
  await assert.rejects(
    loadWasmModule(yoteiBytes, { ...yoteiManifest, budgets: { maxBytes: 65536, maxMemoryPages: 0 } }),
    assertWasmError("over-budget"),
  );

  // Synthetic 2-page memory module against maxMemoryPages: 1
  const twoPages = wasmBinary(
    section(1, [0x01, 0x60, 0x00, 0x00]),
    section(3, [0x01, 0x00]),
    section(5, [0x01, 0x00, 0x02]),
    section(7, [0x02, ...encodeStr("memory"), 0x02, 0x00, ...encodeStr("noop"), 0x00, 0x00]),
    section(10, [0x01, 0x02, 0x00, 0x0b]),
  );
  const twoPagesManifest = await manifestForBytes(twoPages, {
    exports: ["noop"],
    budgets: { maxBytes: 65536, maxMemoryPages: 1 },
  });
  await assert.rejects(loadWasmModule(twoPages, twoPagesManifest), assertWasmError("over-budget"));

  // Dynamic memory.grow exceeding budget during handle.call()
  const growMod = wasmBinary(
    section(1, [0x01, 0x60, 0x01, 0x7f, 0x01, 0x7f]),
    section(3, [0x01, 0x00]),
    section(5, [0x01, 0x00, 0x01]),
    section(7, [0x02, ...encodeStr("memory"), 0x02, 0x00, ...encodeStr("grow_mem"), 0x00, 0x00]),
    section(10, [0x01, 0x06, 0x00, 0x20, 0x00, 0x40, 0x00, 0x0b]),
  );
  const growManifest = await manifestForBytes(growMod, {
    exports: ["grow_mem"],
    budgets: { maxBytes: 65536, maxMemoryPages: 1 },
  });
  const growHandle = await loadWasmModule(growMod, growManifest);
  assert.throws(() => growHandle.call("grow_mem", 1), assertWasmError("over-budget"));
});

test("fails closed on undeclared imports, ambient WASI, missing imports, missing/non-fn exports", async () => {
  // Synthetic module importing env.seeded: (i64,i64)->i32
  const withImport = wasmBinary(
    section(1, [0x01, 0x60, 0x02, 0x7e, 0x7e, 0x01, 0x7f]),
    section(2, [0x01, ...encodeStr("env"), ...encodeStr("seeded"), 0x00, 0x00]),
    section(3, [0x01, 0x00]),
    section(7, [0x01, ...encodeStr("event_valid"), 0x00, 0x01]),
    section(10, [0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x51, 0x0b]),
  );
  await assert.rejects(
    loadWasmModule(withImport, await manifestForBytes(withImport, { exports: ["event_valid"] })),
    assertWasmError("undeclared-import"),
  );

  // Ambient WASI namespace rejected even if listed in manifest.imports
  const withWasi = wasmBinary(
    section(1, [0x01, 0x60, 0x00, 0x00]),
    section(2, [0x01, ...encodeStr("wasi_snapshot_preview1"), ...encodeStr("fd_write"), 0x00, 0x00]),
    section(3, [0x01, 0x00]),
    section(7, [0x01, ...encodeStr("noop"), 0x00, 0x01]),
    section(10, [0x01, 0x02, 0x00, 0x0b]),
  );
  await assert.rejects(
    loadWasmModule(
      withWasi,
      await manifestForBytes(withWasi, { imports: ["wasi_snapshot_preview1.fd_write:function"], exports: ["noop"] }),
      { imports: { wasi_snapshot_preview1: { fd_write: () => {} } } },
    ),
    assertWasmError("undeclared-import"),
  );

  // Declared import missing from module
  await assert.rejects(
    loadWasmModule(yoteiBytes, { ...yoteiManifest, imports: ["env.seeded:function"] }),
    assertWasmError("missing-import"),
  );

  // Declared non-WASI import receives ONLY filtered host imports
  const withAllowedImport = wasmBinary(
    section(1, [0x01, 0x60, 0x01, 0x7f, 0x01, 0x7f]),
    section(2, [0x01, ...encodeStr("env"), ...encodeStr("inc"), 0x00, 0x00]),
    section(3, [0x01, 0x00]),
    section(7, [0x01, ...encodeStr("run"), 0x00, 0x01]),
    section(10, [0x01, 0x06, 0x00, 0x20, 0x00, 0x10, 0x00, 0x0b]),
  );
  const allowedHandle = await loadWasmModule(
    withAllowedImport,
    await manifestForBytes(withAllowedImport, { imports: ["env.inc:function"], exports: ["run"] }),
    { imports: { env: { inc: (x: number) => x + 1, secret: () => 99 } } },
  );
  assert.equal(allowedHandle.call("run", 41), 42);

  // Missing export on empty module
  const empty = wasmBinary();
  await assert.rejects(
    loadWasmModule(empty, await manifestForBytes(empty)),
    assertWasmError("missing-export"),
  );

  // Non-function declared exports (memory, global)
  await assert.rejects(
    loadWasmModule(yoteiBytes, { ...yoteiManifest, exports: ["memory"] }),
    assertWasmError("export-not-function"),
  );
  await assert.rejects(
    loadWasmModule(yoteiBytes, { ...yoteiManifest, exports: ["__heap_base"] }),
    assertWasmError("export-not-function"),
  );

  // Unsupported schema / profile / malformed manifest
  assert.throws(
    () => validateWasmManifest({ ...yoteiManifest, schema: "kotoba.mcp-app.wasm-module.v99" }),
    assertWasmError("unsupported-schema"),
  );
  assert.throws(
    () => validateWasmManifest({ ...yoteiManifest, profile: "unrestricted-wasi" }),
    assertWasmError("unsupported-profile"),
  );
  assert.throws(
    () => validateWasmManifest({ ...yoteiManifest, artifactPath: "../escape.wasm" }),
    assertWasmError("invalid-manifest"),
  );
});

test("enforces appId and legacyAppIds alignment fail-closed", async () => {
  // Exact match against unified canonical manifest
  assert.equal(verifyAppIdAlignment(yoteiManifest, { appId: "network.awai.yotei" }), "exact");
  // Manifest legacyAppIds alias acceptance (real yoteiManifest lists network.itonami.yotei)
  assert.equal(verifyAppIdAlignment(yoteiManifest, { appId: "network.itonami.yotei" }), "manifest-legacy-alias");
  // Entry legacyAppIds alias acceptance (legacy manifest fixture without legacyAppIds)
  const legacyManifest = validateWasmManifest({
    ...yoteiManifest,
    appId: "network.itonami.yotei",
    legacyAppIds: undefined,
  });
  assert.equal(
    verifyAppIdAlignment(legacyManifest, { appId: "network.awai.yotei", legacyAppIds: ["network.itonami.yotei"] }),
    "entry-legacy-alias",
  );
  // Mismatch without legacyAppIds fails closed
  await assert.rejects(
    loadWasmModule(yoteiBytes, legacyManifest, { expectedApp: { appId: "network.awai.yotei" } }),
    assertWasmError("app-id-mismatch"),
  );
  await assert.rejects(
    loadWasmModule(yoteiBytes, yoteiManifest, { expectedApp: { appId: "network.awai.other" } }),
    assertWasmError("app-id-mismatch"),
  );
  // Unrelated appId even when legacyAppIds contains something else
  assert.throws(
    () => verifyAppIdAlignment(yoteiManifest, { appId: "network.awai.memo", legacyAppIds: ["network.itonami.memo"] }),
    assertWasmError("app-id-mismatch"),
  );
  // Conflicting manifest.canonicalAppId
  const conflictingCanonical = validateWasmManifest({
    ...yoteiManifest,
    canonicalAppId: "network.awai.other",
  });
  assert.throws(
    () => verifyAppIdAlignment(conflictingCanonical, { appId: "network.awai.yotei", legacyAppIds: ["network.itonami.yotei"] }),
    assertWasmError("app-id-mismatch"),
  );
});

test("wasm-host verifies all real apps.json entries and blocks unsafe paths and tampering", async () => {
  const reg = JSON.parse(readFileSync(resolve(pkgRoot, "apps.json"), "utf8")) as { apps: McpAppRegistryEntry[] };
  assert.equal(reg.apps.length, 15);

  let declaredCount = 0;
  for (const entry of reg.apps) {
    const result = await verifyAppWasm(entry, pkgRoot);
    if (entry.appId === "network.awai.yotei") {
      declaredCount += 1;
      assert.equal(result.declared, true);
      assert.equal(result.status, "verified");
      if (result.status === "verified") {
        assert.equal(result.meta.appIdAlignment, "exact");
        assert.equal(result.meta.manifestAppId, "network.awai.yotei");
        assert.equal(result.meta.byteLength, EXPECTED_YOTEI_BYTES);
        assert.equal(result.meta.sha256, EXPECTED_YOTEI_SHA256);
        assert.equal(result.handle.call("bounded_calendar_valid_limit"), BOUNDED_EVENT_LIMIT);
      }
    } else {
      assert.equal(result.declared, false, entry.appId);
      assert.equal(result.status, "none", entry.appId);
    }
  }
  assert.equal(declaredCount, 1);

  // Unsafe artifact paths fail closed
  assert.throws(() => resolveWasmArtifactPath(yoteiManifestPath, "../outside.wasm"), assertWasmError("artifact-path-unsafe"));
  assert.throws(() => resolveWasmArtifactPath(yoteiManifestPath, "/abs/path.wasm"), assertWasmError("artifact-path-unsafe"));

  // Tampered temp copy and symlink escape via verifyAppWasm
  const dir = mkdtempSync(join(tmpdir(), "itonami-wasm-host-"));
  const outside = mkdtempSync(join(tmpdir(), "itonami-wasm-outside-"));
  try {
    const manifestCopy = join(dir, "wasm-manifest.json");
    const tamperedPath = join(dir, "tampered.wasm");
    const tamperedBytes = new Uint8Array(yoteiBytes);
    tamperedBytes[0] ^= 0xff;
    writeFileSync(tamperedPath, tamperedBytes);
    writeFileSync(manifestCopy, JSON.stringify({ ...yoteiManifest, artifactPath: "tampered.wasm" }));
    const failed = await verifyAppWasm(
      { appId: "network.awai.yotei", prefix: "yotei", operations: "x", wasmManifest: manifestCopy, legacyAppIds: ["network.itonami.yotei"] },
      dir,
    );
    assert.equal(failed.declared, true);
    assert.equal(failed.status, "failed");
    if (failed.status === "failed") {
      assert.equal(failed.errorCode, "hash-mismatch");
    }

    const outsideWasm = join(outside, "escape.wasm");
    writeFileSync(outsideWasm, yoteiBytes);
    const linkPath = join(dir, "escape.wasm");
    symlinkSync(outsideWasm, linkPath);
    assert.throws(() => resolveWasmArtifactPath(manifestCopy, "escape.wasm"), assertWasmError("artifact-path-unsafe"));

    const nonWasmResult = await loadAppWasmFromEntry(
      { appId: "network.awai.memo", prefix: "memo", operations: "../../apps/memo/operations/memo.mts" },
      pkgRoot,
    );
    assert.equal(nonWasmResult, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
