// The restricted Saifu guest can request one read; the host chooses the endpoint,
// method and body and delegates consent to the shared broker on every operation.
import { requestWalletBalance } from "./runtime.js";
import { normalizeOperationSelector } from "./operation-aliases.js";

function hasOnlyKeys(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function createSaifuHostBroker(broker) {
  return Object.freeze({
    async invoke(selector, payload, options) {
      const normalized = normalizeOperationSelector(selector);
      if (!hasOnlyKeys(normalized, ["capability", "service", "operation"])
          || normalized.capability !== "awai-wallet" || normalized.service !== "optimism-public-rpc"
          || normalized.operation !== "balance.read" || !hasOnlyKeys(payload, ["address"])) {
        throw new Error("saifu-operation-not-supported");
      }
      return requestWalletBalance(broker, payload.address, options);
    },
  });
}
