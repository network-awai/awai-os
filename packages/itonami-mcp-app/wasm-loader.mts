// Generic fail-closed loader for kotoba.mcp-app.wasm-module.v1 artifacts
// (AWAI-4686, Track 2). Browser- and Node 22+-compatible: relies strictly on
// WebAssembly, globalThis.crypto.subtle, Uint8Array and ArrayBuffer with zero
// platform-specific imports so it can run in MCP App WebViews and Node hosts.

export const MCP_APP_WASM_SCHEMA = "kotoba.mcp-app.wasm-module.v1" as const;
export const RESTRICTED_WASM_PROFILE = "restricted-wasm-v1" as const;
export const WASM_PAGE_BYTES = 65536;

export type McpAppWasmErrorCode =
  | "invalid-manifest"
  | "unsupported-schema"
  | "unsupported-profile"
  | "app-id-mismatch"
  | "over-budget"
  | "size-mismatch"
  | "hash-mismatch"
  | "no-crypto"
  | "compile-failed"
  | "undeclared-import"
  | "missing-import"
  | "missing-export"
  | "export-not-function"
  | "instantiate-failed"
  | "undeclared-export"
  | "manifest-load-failed"
  | "artifact-path-unsafe"
  | "artifact-read-failed";

export interface WasmModuleBudgets {
  readonly maxBytes: number;
  readonly maxMemoryPages: number;
}

export interface WasmModuleManifest {
  readonly schema: typeof MCP_APP_WASM_SCHEMA;
  readonly appId: string;
  readonly legacyAppIds?: readonly string[];
  readonly canonicalAppId?: string;
  readonly appVersion: string;
  readonly profile: typeof RESTRICTED_WASM_PROFILE;
  readonly target: string;
  readonly artifactPath: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly imports: readonly string[];
  readonly exports: readonly string[];
  readonly budgets: WasmModuleBudgets;
  readonly uiResourceUri?: string;
  readonly paritySource?: string;
}

export interface WasmAppIdentity {
  readonly appId: string;
  readonly legacyAppIds?: readonly string[];
}

export type AppIdAlignment = "exact" | "entry-legacy-alias" | "manifest-legacy-alias" | "unchecked";

export interface McpAppRegistryEntry {
  readonly appId: string;
  readonly prefix: string;
  readonly operations: string;
  readonly wasmManifest?: string;
  readonly legacyAppIds?: readonly string[];
}

export type WasmValue = number | bigint;
export type WasmReturn = number | bigint | void;
export type WasmExportFunction = (...args: WasmValue[]) => WasmReturn;

export interface LoadWasmModuleOptions {
  readonly expectedApp?: WasmAppIdentity;
  readonly imports?: WebAssembly.Imports;
}

export interface LoadedWasmModule {
  readonly manifest: WasmModuleManifest;
  readonly appIdAlignment: AppIdAlignment;
  readonly module: WebAssembly.Module;
  readonly instance: WebAssembly.Instance;
  readonly exports: Readonly<Record<string, WasmExportFunction>>;
  readonly memoryPages: number;
  call<R extends WasmReturn = WasmReturn>(name: string, ...args: WasmValue[]): R;
}

export interface WasmRuntimeMeta {
  readonly status: "verified";
  readonly schema: typeof MCP_APP_WASM_SCHEMA;
  readonly profile: typeof RESTRICTED_WASM_PROFILE;
  readonly manifestAppId: string;
  readonly appIdAlignment: AppIdAlignment;
  readonly sha256: string;
  readonly byteLength: number;
  readonly memoryPages: number;
  readonly importCount: number;
  readonly exportCount: number;
  readonly exports: readonly string[];
}

export class McpAppWasmError extends Error {
  readonly code: McpAppWasmErrorCode;

  constructor(code: McpAppWasmErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "McpAppWasmError";
    this.code = code;
  }
}

const SHA256_HEX = /^[0-9a-f]{64}$/;
const WASM_TARGET = /^wasm32-[a-z0-9-]+$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTrimmedNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

function assertUniqueStringArray(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) {
    throw new McpAppWasmError("invalid-manifest", `manifest.${field} must be an array of strings`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (!isTrimmedNonEmptyString(item)) {
      throw new McpAppWasmError("invalid-manifest", `manifest.${field} entries must be non-empty trimmed strings`);
    }
    if (seen.has(item)) {
      throw new McpAppWasmError("invalid-manifest", `manifest.${field} contains duplicate entry: ${item}`);
    }
    seen.add(item);
    out.push(item);
  }
  return Object.freeze(out);
}

function isSafeRelativeWasmPath(artifactPath: string): boolean {
  if (!artifactPath || artifactPath.startsWith("/") || artifactPath.includes("\\") || artifactPath.includes("\0")) {
    return false;
  }
  if (!artifactPath.endsWith(".wasm")) return false;
  return artifactPath.split("/").every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

function isWasiNamespace(moduleName: string): boolean {
  return moduleName === "wasi_snapshot_preview1" || moduleName.startsWith("wasi:") || moduleName.startsWith("wasi_");
}

function snapshotBytes(bytes: Uint8Array | ArrayBuffer): Uint8Array<ArrayBuffer> {
  const view = bytes instanceof Uint8Array
    ? bytes
    : new Uint8Array(bytes);
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy;
}

export function validateWasmManifest(raw: unknown): WasmModuleManifest {
  if (!isPlainObject(raw)) {
    throw new McpAppWasmError("invalid-manifest", "WASM manifest must be a JSON object");
  }
  if (raw.schema !== MCP_APP_WASM_SCHEMA) {
    throw new McpAppWasmError(
      "unsupported-schema",
      `unsupported WASM manifest schema: ${String(raw.schema)} (expected ${MCP_APP_WASM_SCHEMA})`,
    );
  }
  if (raw.profile !== RESTRICTED_WASM_PROFILE) {
    throw new McpAppWasmError(
      "unsupported-profile",
      `unsupported WASM profile: ${String(raw.profile)} (expected ${RESTRICTED_WASM_PROFILE})`,
    );
  }
  if (!isTrimmedNonEmptyString(raw.appId)) {
    throw new McpAppWasmError("invalid-manifest", "manifest.appId must be a non-empty trimmed string");
  }
  if (!isTrimmedNonEmptyString(raw.appVersion)) {
    throw new McpAppWasmError("invalid-manifest", "manifest.appVersion must be a non-empty trimmed string");
  }
  const legacyAppIds = raw.legacyAppIds === undefined
    ? undefined
    : assertUniqueStringArray(raw.legacyAppIds, "legacyAppIds");
  if (raw.canonicalAppId !== undefined && !isTrimmedNonEmptyString(raw.canonicalAppId)) {
    throw new McpAppWasmError("invalid-manifest", "manifest.canonicalAppId must be a non-empty trimmed string");
  }
  if (typeof raw.target !== "string" || !WASM_TARGET.test(raw.target)) {
    throw new McpAppWasmError("invalid-manifest", `manifest.target must match ${WASM_TARGET.source}`);
  }
  if (typeof raw.artifactPath !== "string" || !isSafeRelativeWasmPath(raw.artifactPath)) {
    throw new McpAppWasmError("invalid-manifest", `manifest.artifactPath must be a safe relative .wasm path: ${String(raw.artifactPath)}`);
  }
  if (typeof raw.sha256 !== "string" || !SHA256_HEX.test(raw.sha256)) {
    throw new McpAppWasmError("invalid-manifest", "manifest.sha256 must be 64 lowercase hex characters");
  }
  if (typeof raw.byteLength !== "number" || !Number.isSafeInteger(raw.byteLength) || raw.byteLength <= 0) {
    throw new McpAppWasmError("invalid-manifest", "manifest.byteLength must be a positive safe integer");
  }
  if (!isPlainObject(raw.budgets)) {
    throw new McpAppWasmError("invalid-manifest", "manifest.budgets must be an object");
  }
  const maxBytes = raw.budgets.maxBytes;
  const maxMemoryPages = raw.budgets.maxMemoryPages;
  if (typeof maxBytes !== "number" || !Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new McpAppWasmError("invalid-manifest", "manifest.budgets.maxBytes must be a positive safe integer");
  }
  if (typeof maxMemoryPages !== "number" || !Number.isSafeInteger(maxMemoryPages) || maxMemoryPages < 0) {
    throw new McpAppWasmError("invalid-manifest", "manifest.budgets.maxMemoryPages must be a non-negative safe integer");
  }
  const imports = assertUniqueStringArray(raw.imports, "imports");
  const exports = assertUniqueStringArray(raw.exports, "exports");
  if (raw.uiResourceUri !== undefined && (!isTrimmedNonEmptyString(raw.uiResourceUri) || !raw.uiResourceUri.startsWith("ui://"))) {
    throw new McpAppWasmError("invalid-manifest", "manifest.uiResourceUri must be a ui:// URI");
  }
  if (raw.paritySource !== undefined && !isTrimmedNonEmptyString(raw.paritySource)) {
    throw new McpAppWasmError("invalid-manifest", "manifest.paritySource must be a non-empty trimmed string");
  }

  return Object.freeze({
    schema: MCP_APP_WASM_SCHEMA,
    appId: raw.appId,
    ...(legacyAppIds !== undefined ? { legacyAppIds } : {}),
    ...(raw.canonicalAppId !== undefined ? { canonicalAppId: raw.canonicalAppId } : {}),
    appVersion: raw.appVersion,
    profile: RESTRICTED_WASM_PROFILE,
    target: raw.target,
    artifactPath: raw.artifactPath,
    sha256: raw.sha256,
    byteLength: raw.byteLength,
    imports,
    exports,
    budgets: Object.freeze({ maxBytes, maxMemoryPages }),
    ...(raw.uiResourceUri !== undefined ? { uiResourceUri: raw.uiResourceUri } : {}),
    ...(raw.paritySource !== undefined ? { paritySource: raw.paritySource } : {}),
  });
}

export function verifyAppIdAlignment(manifest: WasmModuleManifest, entry: WasmAppIdentity): AppIdAlignment {
  if (!isPlainObject(entry) || !isTrimmedNonEmptyString(entry.appId)) {
    throw new McpAppWasmError("app-id-mismatch", "registered entry appId must be a non-empty trimmed string");
  }
  const entryLegacy = Array.isArray(entry.legacyAppIds)
    ? entry.legacyAppIds.filter((id): id is string => isTrimmedNonEmptyString(id))
    : [];
  const manifestLegacy = manifest.legacyAppIds ?? [];

  if (
    manifest.canonicalAppId !== undefined &&
    manifest.canonicalAppId !== entry.appId &&
    !entryLegacy.includes(manifest.canonicalAppId)
  ) {
    throw new McpAppWasmError(
      "app-id-mismatch",
      `manifest.canonicalAppId (${manifest.canonicalAppId}) does not match entry.appId (${entry.appId}) or entry.legacyAppIds`,
    );
  }
  if (manifest.appId === entry.appId) return "exact";
  if (entryLegacy.includes(manifest.appId)) return "entry-legacy-alias";
  if (manifestLegacy.includes(entry.appId)) return "manifest-legacy-alias";
  throw new McpAppWasmError(
    "app-id-mismatch",
    `manifest.appId (${manifest.appId}) does not match entry.appId (${entry.appId}) or declared legacyAppIds`,
  );
}

export async function sha256Hex(bytes: Uint8Array | ArrayBuffer): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new McpAppWasmError("no-crypto", "globalThis.crypto.subtle is required to verify WASM artifacts");
  }
  const copy = snapshotBytes(bytes);
  const digest = await subtle.digest("SHA-256", copy);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function buildFilteredImports(
  actualImports: readonly WebAssembly.ModuleImportDescriptor[],
  declaredImports: readonly string[],
  provided: WebAssembly.Imports | undefined,
): WebAssembly.Imports {
  if (declaredImports.length === 0) return {};
  const result: Record<string, Record<string, WebAssembly.ImportValue>> = Object.create(null);
  for (const imp of actualImports) {
    const modObj = provided && Object.hasOwn(provided, imp.module) ? provided[imp.module] : undefined;
    if (!modObj || !Object.hasOwn(modObj, imp.name)) {
      throw new McpAppWasmError(
        "instantiate-failed",
        `missing host import implementation for declared import ${imp.module}.${imp.name}:${imp.kind}`,
      );
    }
    if (!result[imp.module]) result[imp.module] = Object.create(null);
    result[imp.module][imp.name] = modObj[imp.name];
  }
  return result;
}

export async function loadWasmModule(
  bytes: Uint8Array | ArrayBuffer,
  rawManifest: unknown,
  options: LoadWasmModuleOptions = {},
): Promise<LoadedWasmModule> {
  const manifest = validateWasmManifest(rawManifest);
  const appIdAlignment: AppIdAlignment = options.expectedApp
    ? verifyAppIdAlignment(manifest, options.expectedApp)
    : "unchecked";

  // Snapshot into a fresh buffer to avoid TOCTOU mutations across async digest.
  const snapshot = snapshotBytes(bytes);
  if (snapshot.byteLength > manifest.budgets.maxBytes || manifest.byteLength > manifest.budgets.maxBytes) {
    throw new McpAppWasmError(
      "over-budget",
      `artifact ${snapshot.byteLength} bytes (manifest ${manifest.byteLength}) exceeds budget ${manifest.budgets.maxBytes}`,
    );
  }
  if (snapshot.byteLength !== manifest.byteLength) {
    throw new McpAppWasmError(
      "size-mismatch",
      `artifact byteLength ${snapshot.byteLength} !== manifest byteLength ${manifest.byteLength}`,
    );
  }
  const digest = await sha256Hex(snapshot);
  if (digest !== manifest.sha256) {
    throw new McpAppWasmError(
      "hash-mismatch",
      `artifact sha256 ${digest} !== manifest sha256 ${manifest.sha256}`,
    );
  }

  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(snapshot);
  } catch (error) {
    throw new McpAppWasmError(
      "compile-failed",
      `WebAssembly.Module compilation failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  const actualImports = WebAssembly.Module.imports(mod);
  const declaredKeys = new Set<string>();
  for (const imp of actualImports) {
    const key = `${imp.module}.${imp.name}:${imp.kind}`;
    const shortKey = `${imp.module}.${imp.name}`;
    if (isWasiNamespace(imp.module)) {
      throw new McpAppWasmError(
        "undeclared-import",
        `module imports ambient WASI symbol ${key}, which is forbidden under ${RESTRICTED_WASM_PROFILE}`,
      );
    }
    declaredKeys.add(key);
    const allowed = manifest.imports.some((entry) => entry === key || entry === shortKey);
    if (!allowed) {
      const reason = manifest.imports.length === 0
        ? `module imports ${key} but manifest declares no imports (${RESTRICTED_WASM_PROFILE})`
        : `module imports ${key} which is not declared in manifest.imports`;
      throw new McpAppWasmError("undeclared-import", reason);
    }
  }
  for (const entry of manifest.imports) {
    const base = entry.replace(/:(function|memory|global|table)$/, "");
    if (![...declaredKeys].some((key) => key === entry || key.startsWith(`${base}:`))) {
      throw new McpAppWasmError("missing-import", `manifest declares import ${entry} but the module does not import it`);
    }
  }

  const actualExports = new Map<string, WebAssembly.ImportExportKind>();
  for (const exp of WebAssembly.Module.exports(mod)) {
    actualExports.set(exp.name, exp.kind);
  }
  for (const name of manifest.exports) {
    const kind = actualExports.get(name);
    if (kind === undefined) {
      throw new McpAppWasmError("missing-export", `module is missing declared export ${name}`);
    }
    if (kind !== "function") {
      throw new McpAppWasmError("export-not-function", `declared export ${name} has kind ${kind} (expected function)`);
    }
  }

  const importObject = buildFilteredImports(actualImports, manifest.imports, options.imports);
  let instance: WebAssembly.Instance;
  try {
    instance = new WebAssembly.Instance(mod, importObject);
  } catch (error) {
    throw new McpAppWasmError(
      "instantiate-failed",
      `WebAssembly.Instance instantiation failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  const memories = Object.values(instance.exports).filter(
    (value): value is WebAssembly.Memory => value instanceof WebAssembly.Memory,
  );
  const measureMemoryPages = () =>
    memories.reduce((sum, memory) => sum + memory.buffer.byteLength / WASM_PAGE_BYTES, 0);

  const initialMemoryPages = measureMemoryPages();
  if (initialMemoryPages > manifest.budgets.maxMemoryPages) {
    throw new McpAppWasmError(
      "over-budget",
      `memory ${initialMemoryPages} pages exceeds budget ${manifest.budgets.maxMemoryPages}`,
    );
  }

  const allowedExports = new Set(manifest.exports);
  const declaredExports: Record<string, WasmExportFunction> = {};
  for (const name of manifest.exports) {
    const fn = instance.exports[name];
    if (typeof fn !== "function") {
      throw new McpAppWasmError("export-not-function", `declared export ${name} is not a function`);
    }
    declaredExports[name] = fn as WasmExportFunction;
  }
  const frozenExports = Object.freeze(declaredExports);

  function call<R extends WasmReturn = WasmReturn>(name: string, ...args: WasmValue[]): R {
    if (!allowedExports.has(name) || !Object.hasOwn(frozenExports, name)) {
      throw new McpAppWasmError("undeclared-export", `cannot call undeclared WASM export: ${name}`);
    }
    const result = frozenExports[name](...args);
    const pagesAfter = measureMemoryPages();
    if (pagesAfter > manifest.budgets.maxMemoryPages) {
      throw new McpAppWasmError(
        "over-budget",
        `memory grew to ${pagesAfter} pages, exceeding budget ${manifest.budgets.maxMemoryPages}`,
      );
    }
    return result as R;
  }

  return Object.freeze({
    manifest,
    appIdAlignment,
    module: mod,
    instance,
    exports: frozenExports,
    memoryPages: initialMemoryPages,
    call,
  });
}

export function summarizeWasmHandle(loaded: LoadedWasmModule): WasmRuntimeMeta {
  return Object.freeze({
    status: "verified" as const,
    schema: loaded.manifest.schema,
    profile: loaded.manifest.profile,
    manifestAppId: loaded.manifest.appId,
    appIdAlignment: loaded.appIdAlignment,
    sha256: loaded.manifest.sha256,
    byteLength: loaded.manifest.byteLength,
    memoryPages: loaded.memoryPages,
    importCount: loaded.manifest.imports.length,
    exportCount: loaded.manifest.exports.length,
    exports: loaded.manifest.exports,
  });
}
