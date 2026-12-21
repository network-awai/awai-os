import type { AwaiStateKind } from "../components/StateNotice.js";

export interface OsdkLoadResult {
  readonly isLoading: boolean;
  readonly error?: Error | undefined;
  readonly data?: readonly unknown[] | undefined;
}

/**
 * Map an OSDK list hook result to an Awai state. 401/403 are `denied`,
 * 404/503 and transport failures are `unavailable`, other errors are `error`.
 * `undefined` data that is not loading is `unknown`, never `empty`.
 */
export function osdkLoadState(result: OsdkLoadResult): AwaiStateKind | "ready" {
  if (result.error) {
    const status = (result.error as { statusCode?: unknown }).statusCode;
    if (status === 401 || status === 403) return "denied";
    if (status === 404 || status === 503 || status === undefined || status === 0) return "unavailable";
    return "error";
  }
  if (result.isLoading && result.data === undefined) return "loading";
  if (result.data === undefined) return "unknown";
  return result.data.length === 0 ? "empty" : "ready";
}
