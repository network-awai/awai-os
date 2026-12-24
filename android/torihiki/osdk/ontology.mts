// Torihiki devnet client (itonami-torihiki-devnet), AWAI-4687.
//
// A client of one public devnet node. The balances are test values with nothing behind them. The page is
// android/client/torihiki.js; the native host lets only the declared requests out.
import { appOntology, kikenSaitoPull } from "../../desktop/pc-ab-device/osdk/app-ontology-kit.mts";

const PAGE = "android/client/torihiki.js";
const HOST = "android/shared/src/network/awai/platform/HostActivity.java";
const GATE = "android/shared/src/network/awai/platform/AccountGate.java";

export const app = appOntology({
  name: "itonami-torihiki-devnet", directory: "android/torihiki", packageId: "network.itonami.torihiki",
  manifest: { buildKind: "torihiki" }, owner: "network-awai/awai-os",
});

const key = app.object("TorihikiSessionKey", "Session key",
  "The Ed25519 key that signs devnet transactions. Its private half cannot be exported; it stays in this app's IndexedDB.",
  { account: "string", publicKey: "string" });
const head = app.object("TorihikiChainHead", "Chain head", "The node's latest block.",
  { stateRoot: "string", height: "long", chainId: "string", codeVersion: "string", consensus: "string" });
const market = app.object("TorihikiMarket", "Market", "The one market this app shows (id 1). Prices are integer levels; rates are integers scaled by 1e9.", {
  marketId: "string", mark: "long", oracle: "long", last: "long", openInterest: "long", fundingRate: "long", maxLeverage: "integer",
  oracleStale: "boolean", initialMarginRate: "long", takerFeeRate: "long", makerFeeRate: "long",
});
const level = app.object("TorihikiBookLevel", "Book level", "One price level of the order book, 15 a side at most.",
  { levelId: "string", marketId: "string", side: "string", level: "long", qty: "long" });
const trade = app.object("TorihikiTrade", "Trade", "One recent trade.",
  { tradeId: "string", marketId: "string", height: "long", side: "string", level: "long", qty: "long" });
const candle = app.object("TorihikiCandle", "Candle", "Prices over a span of 1, 10 or 50 blocks.", {
  candleId: "string", marketId: "string", height: "long", open: "long", high: "long", low: "long", close: "long",
  volume: "long", buyVolume: "long", sellVolume: "long",
});
const account = app.object("TorihikiAccount", "Devnet account", "The node's view of the account derived from the session key.", {
  account: "string", nextNonce: "long", boundKey: "string", collateral: "long", equity: "long", freeCollateral: "long", liquidatable: "boolean",
});
const position = app.object("TorihikiPosition", "Position", "An open position of the account.",
  { positionId: "string", account: "string", marketId: "string", size: "long", entry: "long", unrealized: "long" });
const tx = app.object("TorihikiTransaction", "Signed transaction",
  "One signed envelope sent to the node, and its answer. A refusal after authentication still uses up the nonce.", {
    transactionId: "string", account: "string",
    /** deposit | order | cancel-all */
    kind: "string",
    nonce: "long", side: "string", level: "long", qty: "long", accepted: "boolean", nonceSpent: "boolean", reason: "string",
  });

app.link("market-book-levels", market, "bookLevels", level, "market", "marketId");
app.link("market-trades", market, "trades", trade, "market", "marketId");
app.link("market-candles", market, "candles", candle, "market", "marketId");
app.link("market-positions", market, "positions", position, "market", "marketId");
app.link("account-positions", account, "positions", position, "holder", "account");
app.link("account-transactions", account, "transactions", tx, "signer", "account");

app.action("create", key, {
  name: "create-session-key", approval: "user-gesture", source: `${PAGE}#createKey`,
  description: "Make a non-extractable Ed25519 key and store it.",
});
app.action("delete", key, {
  name: "delete-session-key", approval: "dialog-each-time", source: `${PAGE}#deleteKey`,
  description: "Delete the stored key. The devnet account cannot be signed for afterwards.",
});
const unsent = ["side", "level", "qty"];
const sent = ["account", "kind", "nonce", "accepted", "nonceSpent", "reason"];
const submit = { source: `${PAGE}#submit`, approval: "each-operation" } as const;
app.action("create", tx, { ...submit, name: "request-devnet-funds", literal: "'request-devnet-funds': 'deposit'", sets: sent, description: "Sign and send a deposit of test funds." });
app.action("create", tx, { ...submit, name: "submit-order", literal: "'submit-order': 'order'", sets: [...sent, ...unsent], description: "Sign and send one order." });
app.action("create", tx, {
  ...submit, name: "cancel-all-orders", literal: "'cancel-all': 'cancel-all'", sets: sent,
  description: "Sign and send a cancellation of all orders. Offered only when the node's code version supports it; version 12 does not.",
});

const reads = [
  ["read-head", "headView", "TorihikiChainHead", "/head", ["request-ip"]],
  ["read-market", "marketView", "TorihikiMarket", "/market", ["request-ip", "market-id"]],
  ["read-book", "bookView", "TorihikiBookLevel", "/book", ["request-ip", "market-id"]],
  ["read-trades", "tradesView", "TorihikiTrade", "/trades", ["request-ip", "market-id"]],
  ["read-account", "accountView", "TorihikiAccount", "/account", ["request-ip", "account-id"]],
] as const;
const ORIGIN = "https://torihiki-node.04-feasts-minded.workers.dev";
const node = { service: "torihiki-devnet", origin: ORIGIN, consent: "each-operation" } as const;
for (const [name, view, returns, path, data] of reads) {
  app.read({ name, returns, approval: "each-operation", source: `${PAGE}#${view}`, description: `Read ${path} from the node and refuse an answer of another shape.` });
  app.calls({ ...node, capability: "torihiki-read", operation: name, method: "GET", path, data, source: `${PAGE}#torihikiRuntime` });
}
app.read({
  name: "read-candles", returns: "TorihikiCandle", approval: "each-operation", source: `${PAGE}#candlesView`,
  description: "Read /candles from the node for spans of 1, 10 or 50 blocks and refuse an answer of another shape.",
});
for (const span of [1, 10, 50]) {
  app.calls({
    ...node, capability: "torihiki-read", operation: `read-candles-${span}`, method: "GET", path: "/candles", data: ["request-ip", "market-id"],
    source: `${PAGE}#torihikiRuntime`, declares: ["read-candles-", ORIGIN],
  });
}
app.read({
  name: "derive-account", returns: "TorihikiSessionKey", approval: "none", source: `${PAGE}#deriveAccount`,
  description: "Work out the account id from the public key, on the device.",
});
const envelope = ["request-ip", "account-id", "public-key", "signed-transaction"];
for (const [operation, extra] of [["request-devnet-funds", []], ["submit-order", ["order"]], ["cancel-all", ["market-id"]]] as const) {
  app.calls({ ...node, capability: "torihiki-devnet-trade", operation, method: "POST", path: "/tx", data: [...envelope, ...extra], source: `${PAGE}#torihikiRuntime` });
}
app.calls(kikenSaitoPull);

app.fact("Nothing is signed unless the node says it is a devnet.", PAGE, "isDevnet(");
app.fact("The host refuses every node request while Home does not report the account as eligible.", HOST, "return AccountGate.useTorihiki(HostActivity.this) ? null : denied();");
app.fact("Eligibility comes from Home's provider and nowhere else.", GATE, 'AUTHORITY = "network.awai.home.eligibility"');
app.refersTo("Account eligibility", "awai-home-host", "android/home/osdk/ontology.mts");
