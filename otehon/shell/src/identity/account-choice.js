// Whose account the shell uses (AWAI-4431, owner decision AWAI-4285).
//   "os":  Itonami on Android. The account comes from Awai OS or there is none. A link that an older version
//          saved in this app is neither read nor chosen, and it is left as it is.
//   "web": everywhere else, the account linked in this browser.
// An Android page on the app's own origin without its native bridge is still the app: it gets no account
// from the old link.
import { loadSession } from "./device.js";

export function accountSource(scope = globalThis) {
  if (!/Android/.test(scope.navigator?.userAgent ?? "")) return "web";
  return typeof scope.__TAURI_INTERNALS__?.invoke === "function" || scope.location?.hostname === "tauri.localhost" ? "os" : "web";
}

/** The saved link, or null. In "os" mode the store is not opened at all. */
export async function restoreLinkedAccount(source, did, load = loadSession) {
  return source === "web" && did ? load(did) : null;
}

/** A late or old linked account changes nothing in "os" mode. */
export function chooseAccount(source, linked, host) {
  return (source === "web" ? linked : host) ?? null;
}
