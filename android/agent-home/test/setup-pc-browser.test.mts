import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createSetupController, type SetupBridge } from "../src/setup-state.ts";

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".tsx")) return nextLoad(url, context);
    const { code } = transformSync(fs.readFileSync(fileURLToPath(url), "utf8"), { loader: "tsx", format: "esm", jsx: "automatic", sourcefile: url });
    return { format: "module", shortCircuit: true, source: code };
  },
});
const { AgentSetup } = await import("../src/AgentSetup.tsx");

/** The account step while the link waits for its approval (AWAI-181). */
const page = (isPC: boolean, browserApproval?: boolean): string => {
  const snapshot = () => JSON.stringify({ stage: 4, complete: false, connected: true, validated: true, captive: false, secure: true, account: "unlinked",
    locale: "ja-JP", timeZone: "Asia/Tokyo", isPC, hasEthernet: isPC, hasWifi: true, hasTethering: true, identityEnrollment: true, osProvisioning: false,
    profileTransferUnavailable: true, browserApproval });
  const host = { isPC: () => isPC, setupSnapshot: snapshot, pcSetupSnapshot: snapshot } as unknown as SetupBridge;
  const identity = { account: null, begin() {}, continueHere() {}, cancel() {},
    state: { status: "waiting", url: "https://awai.network/link/", code: "ABC-123", qr: "data:image/svg+xml;base64,AA==" } };
  const controller = createSetupController({ host, identity, notify: () => {}, requestRender: () => {} });
  controller.showAccountDetail();
  return renderToStaticMarkup(createElement(AgentSetup, { controller, identity }));
};

test("a PC offers its own browser for the approval only when that browser is open; otherwise the QR code is there at once", () => {
  for (const closed of [page(true), page(true, false)]) {
    assert.doesNotMatch(closed, /この端末のブラウザで承認|account-qr-toggle/);
    assert.match(closed, /class="ah-setup-qr"/);
    assert.match(closed, /ABC-123/);
  }
  for (const open of [page(true, true), page(false)]) {
    assert.match(open, /この端末のブラウザで承認/);
    assert.match(open, /account-qr-toggle/);
    assert.doesNotMatch(open, /class="ah-setup-qr"/);
  }
});
