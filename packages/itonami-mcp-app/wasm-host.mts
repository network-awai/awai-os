// Node host helper for loading and verifying kotoba.mcp-app.wasm-module.v1
// manifests declared in packages/itonami-mcp-app/apps.json (AWAI-4686).
// Kept separate from wasm-loader.mts so the verification/instantiation core
// stays 100% browser-compatible with zero Node-only imports.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import {
  McpAppWasmError,
  loadWasmModule,
  summarizeWasmHandle,
  validateWasmManifest,
  type LoadedWasmModule,
  type McpAppRegistryEntry,
  type McpAppWasmErrorCode,
  type WasmModuleManifest,
  type WasmRuntimeMeta,
} from "./wasm-loader.mts";

export {
  McpAppWasmError,
  summarizeWasmHandle,
  type LoadedWasmModule,
  type McpAppRegistryEntry,
  type McpAppWasmErrorCode,
  type WasmModuleManifest,
  type WasmRuntimeMeta,
};

export type VerifyAppWasmResult =
  | { readonly declared: false; readonly status: "none"; readonly appId: string }
  | {
    readonly declared: true;
    readonly status: "verified";
    readonly appId: string;
    readonly meta: WasmRuntimeMeta;
    readonly handle: LoadedWasmModule;
  }
  | {
    readonly declared: true;
    readonly status: "failed";
    readonly appId: string;
    readonly errorCode: McpAppWasmErrorCode | "unknown-error";
    readonly errorMessage: string;
  };

function isSafeRelativeWasmPath(artifactPath: string): boolean {
  if (!artifactPath || artifactPath.startsWith("/") || artifactPath.includes("\\") || artifactPath.includes("\0")) {
    return false;
  }
  if (!artifactPath.endsWith(".wasm")) return false;
  return artifactPath.split("/").every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

function isWithinRoot(rootPath: string, targetPath: string): boolean {
  const rel = relative(rootPath, targetPath);
  return rel !== "" && rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\") && !isAbsolute(rel);
}

export function resolveWasmArtifactPath(
  manifestFilePath: string,
  artifactPath: string,
  baseDir?: string,
): string {
  if (typeof artifactPath !== "string" || !isSafeRelativeWasmPath(artifactPath)) {
    throw new McpAppWasmError(
      "artifact-path-unsafe",
      `WASM artifactPath must be a safe relative .wasm path: ${String(artifactPath)}`,
    );
  }
  const manifestDir = dirname(resolve(manifestFilePath));
  const appRoot = baseDir
    ? resolve(baseDir)
    : basename(manifestDir) === "operations"
      ? dirname(manifestDir)
      : manifestDir;

  let containingRoot = appRoot;
  let chosen = resolve(appRoot, artifactPath);
  if (!isWithinRoot(containingRoot, chosen)) {
    throw new McpAppWasmError(
      "artifact-path-unsafe",
      `WASM artifactPath escapes root directory: ${artifactPath}`,
    );
  }

  if (!baseDir && appRoot !== manifestDir && !existsSync(chosen)) {
    const localCandidate = resolve(manifestDir, artifactPath);
    if (!isWithinRoot(manifestDir, localCandidate)) {
      throw new McpAppWasmError(
        "artifact-path-unsafe",
        `WASM artifactPath escapes manifest directory: ${artifactPath}`,
      );
    }
    if (existsSync(localCandidate)) {
      containingRoot = manifestDir;
      chosen = localCandidate;
    }
  }

  if (existsSync(chosen)) {
    const realRoot = realpathSync(containingRoot);
    const realTarget = realpathSync(chosen);
    if (!isWithinRoot(realRoot, realTarget)) {
      throw new McpAppWasmError(
        "artifact-path-unsafe",
        `WASM artifact symlink escapes root directory: ${artifactPath}`,
      );
    }
  }
  return chosen;
}

export async function loadAppWasmFromEntry(
  entry: McpAppRegistryEntry,
  registryDir: string,
  options: { readonly imports?: WebAssembly.Imports } = {},
): Promise<LoadedWasmModule | null> {
  if (entry.wasmManifest === undefined) return null;
  if (typeof entry.wasmManifest !== "string" || !entry.wasmManifest.trim()) {
    throw new McpAppWasmError("manifest-load-failed", `invalid wasmManifest path for ${entry.appId}`);
  }
  const manifestPath = resolve(registryDir, entry.wasmManifest);
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw new McpAppWasmError(
      "manifest-load-failed",
      `failed to read WASM manifest ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  const manifest = validateWasmManifest(rawManifest);
  const artifactPath = resolveWasmArtifactPath(manifestPath, manifest.artifactPath);
  let bytes: Buffer;
  try {
    bytes = readFileSync(artifactPath);
  } catch (error) {
    throw new McpAppWasmError(
      "artifact-read-failed",
      `failed to read WASM artifact ${artifactPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  return loadWasmModule(bytes, manifest, {
    expectedApp: {
      appId: entry.appId,
      ...(entry.legacyAppIds !== undefined ? { legacyAppIds: entry.legacyAppIds } : {}),
    },
    ...(options.imports !== undefined ? { imports: options.imports } : {}),
  });
}

export async function verifyAppWasm(
  entry: McpAppRegistryEntry,
  registryDir: string,
  options: { readonly imports?: WebAssembly.Imports } = {},
): Promise<VerifyAppWasmResult> {
  if (entry.wasmManifest === undefined) {
    return { declared: false, status: "none", appId: entry.appId };
  }
  try {
    const handle = await loadAppWasmFromEntry(entry, registryDir, options);
    if (!handle) {
      return { declared: false, status: "none", appId: entry.appId };
    }
    return {
      declared: true,
      status: "verified",
      appId: entry.appId,
      meta: summarizeWasmHandle(handle),
      handle,
    };
  } catch (error) {
    return {
      declared: true,
      status: "failed",
      appId: entry.appId,
      errorCode: error instanceof McpAppWasmError ? error.code : "unknown-error",
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}
