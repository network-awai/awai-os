import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  MOBILE_STEP_ORDER,
  PC_STEP_ORDER,
  createSetupController,
  getSetupCopy,
  dateTimeSummary,
  timeZoneSummary,
  type SetupBridge,
  type SetupIdentityAdapter,
  type SetupSnapshot,
} from "../src/setup-state.ts";

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".tsx")) {
      const source = fs.readFileSync(fileURLToPath(url), "utf8");
      const { code } = transformSync(source, {
        loader: "tsx",
        format: "esm",
        jsx: "automatic",
        sourcefile: url,
      });
      return { format: "module", shortCircuit: true, source: code };
    }
    return nextLoad(url, context);
  },
});

const { AgentSetup, isShortForText } = await import("../src/AgentSetup.tsx");

interface MockPlatformOptions {
  isPC: boolean;
  locale?: string;
  secure?: boolean;
  stage?: number;
  complete?: boolean;
  account?: string;
  hasEthernet?: boolean;
  hasWifi?: boolean;
  hasTethering?: boolean;
  exposeAgentAccess?: boolean;
  agentAccessEnabled?: boolean;
}

/** In-memory mirror of SetupPlatform.java transitions plus full call log. */
function createMockHost(opts: MockPlatformOptions) {
  const isPC = opts.isPC;
  const retired = (st: number) =>
    isPC
      ? st === 0 || st === 1 || st === 2 || st === 3 || st === 5 || st === 6
      : st === 1 || st === 2 || st === 3 || st === 6;
  const forward = (st: number) => {
    let cur = st;
    while (cur < 7 && retired(cur)) cur += 1;
    return cur;
  };
  const backward = (st: number) => {
    let cur = Math.max(0, st);
    while (cur > 0 && retired(cur)) cur -= 1;
    return retired(cur) ? forward(0) : cur;
  };

  const state: SetupSnapshot = {
    stage: opts.complete ? 7 : forward(opts.stage ?? 0),
    complete: opts.complete ?? false,
    connected: true,
    validated: true,
    captive: false,
    secure: opts.secure ?? true,
    account: opts.account ?? "unlinked",
    locale: opts.locale ?? "ja-JP",
    timeZone: (opts.locale ?? "ja-JP").startsWith("en") ? "America/Los_Angeles" : "Asia/Tokyo",
    isPC,
    hasEthernet: opts.hasEthernet ?? isPC,
    hasWifi: opts.hasWifi ?? true,
    hasTethering: opts.hasTethering ?? true,
    identityEnrollment: true,
    osProvisioning: false,
    profileTransferUnavailable: true,
    ...(opts.agentAccessEnabled === undefined ? {} : { agentAccessEnabled: opts.agentAccessEnabled }),
  };

  const calls: Array<{ method: string; args: unknown[] }> = [];

  const transition = (action: string, expected: number, pcMode: boolean): boolean => {
    if (expected !== state.stage) return false;
    if (action === "relink" && state.account === "linked") {
      if (state.complete) {
        state.account = "deferred";
        return true;
      }
      state.stage = 4;
      state.complete = false;
      state.account = "unlinked";
      return true;
    }
    if (action === "link-after-setup" && state.stage === 7 && state.complete && state.account === "deferred") {
      state.account = "linked";
      return true;
    }
    if (state.complete) return false;
    if (action === "back" && state.stage > forward(0)) {
      state.stage = backward(state.stage - 1);
      return true;
    }
    if (action === "defer" && state.stage === 4) {
      state.account = "deferred";
      state.stage = forward(5);
      return true;
    }
    if (action === "linked" && state.stage === 4) {
      state.account = "linked";
      state.stage = forward(5);
      return true;
    }
    if (action === "next" && state.stage >= 0 && state.stage < 7 && state.stage !== 4) {
      state.stage = forward(state.stage + 1);
      return true;
    }
    if (
      action === "finish" &&
      state.stage === 7 &&
      state.secure &&
      (state.account === "deferred" || state.account === "linked")
    ) {
      state.complete = true;
      return true;
    }
    return false;
  };

  const host: SetupBridge = {
    setupSnapshot: () => JSON.stringify(state),
    pcSetupSnapshot: () => JSON.stringify(state),
    setupTransition: (action, expected) => {
      calls.push({ method: "setupTransition", args: [action, expected] });
      return transition(action, expected, false);
    },
    pcSetupTransition: (action, expected) => {
      calls.push({ method: "pcSetupTransition", args: [action, expected] });
      return transition(action, expected, true);
    },
    setupSettings: (kind) => {
      calls.push({ method: "setupSettings", args: [kind] });
    },
    setAwaiWallpaper: (target) => {
      calls.push({ method: "setAwaiWallpaper", args: [target] });
    },
    openScreensaverSettings: () => {
      calls.push({ method: "openScreensaverSettings", args: [] });
    },
  };
  if (opts.exposeAgentAccess !== false) {
    host.openAgentAccess = () => {
      calls.push({ method: "openAgentAccess", args: [] });
      return true;
    };
  }

  return { host, state, calls };
}

function createMockIdentity(account: unknown = null, status = "ready"): SetupIdentityAdapter {
  return {
    state: { status },
    account,
    begin() {},
    continueHere() {},
    cancel() {},
  };
}

test("mobile setup walks every step in order, declines Agent access cleanly, and reverses via back()", () => {
  const { host, calls } = createMockHost({ isPC: false, secure: true });
  const notifications: string[] = [];
  const controller = createSetupController({
    host,
    identity: createMockIdentity(),
    notify: (m) => notifications.push(m),
    requestRender: () => {},
  });

  const visited: string[] = [];
  const stepOf = () => {
    const view = controller.evaluateView();
    assert.equal(view.show, true);
    assert.equal(view.kind, "wizard");
    return view.step;
  };

  visited.push(stepOf()); // welcome
  assert.equal(controller.next(), true);
  visited.push(stepOf()); // account
  assert.equal(controller.next(), true);
  visited.push(stepOf()); // privacy
  assert.equal(controller.next(), true);
  visited.push(stepOf()); // agent-access

  // Decline Agent access: advances to done and calls nothing that opens a port.
  assert.equal(controller.declineAgentAccess(), true);
  visited.push(stepOf()); // done
  assert.deepEqual(visited, [...MOBILE_STEP_ORDER]);
  assert.equal(controller.ui.agentAccessDecision, "declined");
  assert.equal(
    calls.filter((c) => c.method === "openAgentAccess" || c.method === "setupSettings").length,
    0,
  );

  // Back walks symmetrically through agent-access -> privacy -> account -> welcome.
  const backVisited: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    assert.equal(controller.back(), true);
    backVisited.push(stepOf());
  }
  assert.deepEqual(backVisited, ["agent-access", "privacy", "account", "welcome"]);

  // Walk forward again and finish.
  assert.equal(controller.next(), true); // -> account
  assert.equal(controller.next(), true); // -> privacy
  assert.equal(controller.next(), true); // -> agent-access
  assert.equal(controller.declineAgentAccess(), true); // -> done
  assert.equal(controller.next(), true); // -> finish
  assert.deepEqual(controller.evaluateView(), { show: false });
  assert.equal(notifications.length, 0);
});

test("PC setup Option B walks only unique Awai steps (account, done) and reverses cleanly", () => {
  const { host, calls } = createMockHost({ isPC: true, secure: true, locale: "en-US" });
  const controller = createSetupController({
    host,
    identity: createMockIdentity(),
    notify: () => {},
    requestRender: () => {},
  });

  const visited: string[] = [];
  for (;;) {
    const view = controller.evaluateView();
    if (!view.show) break;
    assert.equal(view.kind, "wizard");
    visited.push(view.step);
    controller.next();
  }

  assert.deepEqual(visited, ["account", "done"]);
  assert.deepEqual(visited, [...PC_STEP_ORDER]);
  assert.ok(calls.every((c) => c.method === "pcSetupTransition"));
  assert.equal(
    calls.some((c) => c.method === "openAgentAccess"),
    false,
  );

  // Back from done on PC returns straight to account (no duplicate agent-access interstitial).
  const backHost = createMockHost({ isPC: true, stage: 7, account: "deferred", secure: true });
  const backCtrl = createSetupController({
    host: backHost.host,
    identity: createMockIdentity(),
    notify: () => {},
    requestRender: () => {},
  });
  assert.equal(backCtrl.back(), true);
  const backView = backCtrl.evaluateView();
  assert.equal(backView.show && backView.kind === "wizard" && backView.step, "account");
  assert.equal(backCtrl.back(), true);
});

test("Agent access consent: declining opens no port, explicit opt-in calls openAgentAccess once, missing bridge reports unavailable", () => {
  const declined = createMockHost({ isPC: false, stage: 5, account: "deferred" });
  const c1 = createSetupController({
    host: declined.host,
    notify: () => {},
    requestRender: () => {},
  });
  c1.next(); // enter agent-access
  const v1 = c1.evaluateView();
  assert.equal(v1.show && v1.kind === "wizard" && v1.step, "agent-access");
  c1.declineAgentAccess();
  assert.equal(c1.ui.agentAccessDecision, "declined");
  assert.equal(
    declined.calls.some((c) => c.method === "openAgentAccess" || c.method === "setupSettings"),
    false,
  );

  // Explicit opt-in with host bridge present:
  const optedIn = createMockHost({ isPC: false, stage: 5, account: "deferred", exposeAgentAccess: true });
  const c2 = createSetupController({
    host: optedIn.host,
    notify: () => {},
    requestRender: () => {},
  });
  c2.next(); // enter agent-access
  assert.equal(optedIn.calls.filter((c) => c.method === "openAgentAccess").length, 0);
  c2.requestAgentAccess();
  assert.equal(c2.ui.agentAccessDecision, "requested");
  assert.equal(optedIn.calls.filter((c) => c.method === "openAgentAccess").length, 1);

  // Explicit opt-in when host omits openAgentAccess: reports unavailable honestly.
  const noBridge = createMockHost({ isPC: false, stage: 5, account: "deferred", exposeAgentAccess: false });
  const c3 = createSetupController({
    host: noBridge.host,
    notify: () => {},
    requestRender: () => {},
  });
  c3.next();
  c3.requestAgentAccess();
  assert.equal(c3.ui.agentAccessDecision, "unavailable");
});

test("done step refuses completion when screen lock is not set and renders lock guidance", () => {
  const { host } = createMockHost({ isPC: false, stage: 7, account: "deferred", secure: false });
  const notices: string[] = [];
  const controller = createSetupController({
    host,
    identity: createMockIdentity(),
    notify: (m) => notices.push(m),
    requestRender: () => {},
  });

  assert.equal(controller.next(), false);
  assert.equal(notices.length, 1);
  assert.equal(controller.evaluateView().show, true);

  const html = renderToStaticMarkup(createElement(AgentSetup, { controller }));
  assert.match(html, /disabled=""/);
  assert.match(html, /aria-describedby="setup-lock-note"/);
  assert.match(html, /PIN・パターン・パスワード/);
});

for (const isPC of [false, true])
test(`account link-after-setup works only when deferred and requires verified identity (${isPC ? "PC" : "phone"})`, () => {
  const { host, calls } = createMockHost({ isPC, stage: 7, complete: true, account: "deferred" });
  const id = createMockIdentity({ did: "did:awai:test" }, "linked");
  const controller = createSetupController({
    host,
    identity: id,
    notify: () => {},
    requestRender: () => {},
  });

  assert.equal(controller.canLinkAccount(), true);
  assert.equal(controller.evaluateView().show, false);

  controller.openAccountLink();
  const v = controller.evaluateView();
  assert.equal(v.show && v.kind === "wizard" && v.step, "account");
  assert.equal(controller.confirmLinkedAccount(), true);
  assert.deepEqual(calls.at(-1), { method: isPC ? "pcSetupTransition" : "setupTransition", args: ["link-after-setup", 7] });
  assert.equal(controller.canLinkAccount(), false);
});

test("a PC offers its own browser for the approval only when that browser is open; otherwise the QR code is there at once", () => {
  const page = (isPC: boolean, browserApproval?: boolean): string => {
    const { host } = createMockHost({ isPC, stage: 4 });
    const read = isPC ? host.pcSetupSnapshot! : host.setupSnapshot!;
    const snapshot = () => JSON.stringify({ ...JSON.parse(read()!), browserApproval });
    if (isPC) host.pcSetupSnapshot = snapshot; else host.setupSnapshot = snapshot;
    const identity = { ...createMockIdentity(null, "waiting"), state: { status: "waiting", url: "https://awai.network/link/", code: "ABC-123", qr: "data:image/svg+xml;base64,AA==" } };
    const controller = createSetupController({ host, identity, notify: () => {}, requestRender: () => {} });
    controller.showAccountDetail();
    return renderToStaticMarkup(createElement(AgentSetup, { controller, identity }));
  };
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

test("settings, wallpaper, and screensaver bridge methods preserve exact SetupPlatform / HostActivity calls", () => {
  const { host, calls } = createMockHost({ isPC: true });
  const controller = createSetupController({
    host,
    notify: () => {},
    requestRender: () => {},
  });

  controller.openSettings("language");
  controller.openSettings("accessibility");
  controller.openSettings("ethernet");
  controller.openSettings("wifi");
  controller.openSettings("tether");
  controller.openSettings("datetime");
  controller.openSettings("lock");
  controller.applyWallpaper();
  controller.openScreensaver();

  assert.deepEqual(calls, [
    { method: "setupSettings", args: ["language"] },
    { method: "setupSettings", args: ["accessibility"] },
    { method: "setupSettings", args: ["ethernet"] },
    { method: "setupSettings", args: ["wifi"] },
    { method: "setupSettings", args: ["tether"] },
    { method: "setupSettings", args: ["datetime"] },
    { method: "setupSettings", args: ["lock"] },
    { method: "setAwaiWallpaper", args: ["both"] },
    { method: "openScreensaverSettings", args: [] },
  ]);
});

test("AgentSetup renders every PC step in both ja and en without error and includes AWAI-4341 consent copy", () => {
  for (const locale of ["ja-JP", "en-US"]) {
    const { host } = createMockHost({ isPC: true, locale, secure: true });
    const controller = createSetupController({
      host,
      identity: createMockIdentity(),
      notify: () => {},
      requestRender: () => {},
    });
    const copy = getSetupCopy(locale.startsWith("en") ? "en" : "ja", true);

    for (const expectedStep of PC_STEP_ORDER) {
      const view = controller.evaluateView();
      assert.equal(view.show && view.kind === "wizard" && view.step, expectedStep);
      const html = renderToStaticMarkup(createElement(AgentSetup, { controller }));
      assert.ok(html.includes(`data-stage="${expectedStep}"`), `missing data-stage=${expectedStep}`);
      if (expectedStep === "agent-access") {
        assert.ok(html.includes(copy.agentAccessTurnOn));
        assert.ok(html.includes(copy.agentAccessNotNow));
        assert.ok(html.includes(copy.agentAccessStatusOff));
        controller.declineAgentAccess();
      } else {
        controller.next();
      }
    }
  }
});

test("Ready step reports Agent access from the host snapshot (AWAI-4358 D41)", () => {
  // 609cbf: Wireless debugging was on and an agent connected, but the Ready row said "オフ · 接続不可" because the
  // snapshot never carried agentAccessEnabled. SetupPlatform now reports it (adb_wifi_enabled == 1).
  for (const [enabled, locale] of [[true, "ja-JP"], [false, "ja-JP"], [true, "en-US"]] as const) {
    const { host } = createMockHost({ isPC: true, locale, secure: true, agentAccessEnabled: enabled });
    const controller = createSetupController({ host, identity: createMockIdentity(), notify: () => {}, requestRender: () => {} });
    const copy = getSetupCopy(locale.startsWith("en") ? "en" : "ja", true);
    let ready = "";
    for (let i = 0; i < 20 && controller.evaluateView().show; i++) {
      const v = controller.evaluateView();
      const html = renderToStaticMarkup(createElement(AgentSetup, { controller }));
      if (v.show && v.kind === "wizard" && v.step === PC_STEP_ORDER[PC_STEP_ORDER.length - 1]) { ready = html; break; }
      if (v.show && v.kind === "wizard" && v.step === "agent-access") {
        assert.ok(html.includes(enabled ? copy.agentAccessStatusOn : copy.agentAccessStatusOff), `agent-access status ${locale} ${enabled}`);
        if (enabled) controller.next(); else controller.declineAgentAccess();
      } else controller.next();
    }
    assert.ok(ready, `reached the Ready step (${locale}, ${enabled})`);
    assert.ok(ready.includes(enabled ? copy.agentAccessSummaryOn : copy.agentAccessSummaryOff), `Ready summary ${locale} ${enabled}`);
    if (enabled) assert.ok(!ready.includes(copy.agentAccessSummaryOff));
  }
});

test("Agent access: setup shows where the pairing code is and the Ready row opens it (AWAI-4349 item 1328)", () => {
  // 7735HS 2026-12-18: step 8 said "On. Agents can pair with the code below." with no code below it, and the Ready row
  // was display-only. The code is shown by network.awai.agentaccess; both places now open that screen.
  for (const locale of ["ja-JP", "en-US"] as const) {
    const { host, calls } = createMockHost({ isPC: true, locale, secure: true, agentAccessEnabled: true });
    const controller = createSetupController({ host, identity: createMockIdentity(), notify: () => {}, requestRender: () => {} });
    const copy = getSetupCopy(locale.startsWith("en") ? "en" : "ja", true);
    assert.ok(!/code below|下のコード/.test(copy.agentAccessStatusOn), "no promise of a code on this page");
    let ready = "";
    for (let i = 0; i < 20 && controller.evaluateView().show; i++) {
      const v = controller.evaluateView();
      const html = renderToStaticMarkup(createElement(AgentSetup, { controller }));
      if (v.show && v.kind === "wizard" && v.step === PC_STEP_ORDER[PC_STEP_ORDER.length - 1]) { ready = html; break; }
      if (v.show && v.kind === "wizard" && v.step === "agent-access") {
        assert.ok(html.includes(copy.agentAccessShowCode), `step 8 offers the code (${locale})`);
        controller.next();
      } else controller.next();
    }
    assert.ok(ready, `reached the Ready step (${locale})`);
    const row = ready.match(/<button[^>]*class="ah-setup-row"[^>]*>(?:(?!<\/button>).)*?<\/button>/gs)
      ?.find((b) => b.includes(copy.rowAgentAccess));
    assert.ok(row, `Ready has an Agent access row (${locale})`);
    assert.ok(!/\sdisabled=""/.test(row.split(">")[0]), `Agent access row is focusable and clickable (${locale})`);
    assert.equal(calls.filter((c) => c.method === "openAgentAccess").length, 0, "rendering opens nothing");
    controller.requestAgentAccess();
    assert.equal(calls.filter((c) => c.method === "openAgentAccess").length, 1);
  }
});

test("Awai setup never writes user_setup_complete or device_provisioned (runtime + source check)", () => {
  // 1. Runtime check: no recorded bridge call mentions provisioning flags.
  const { host, calls } = createMockHost({ isPC: true, secure: true });
  const controller = createSetupController({
    host,
    notify: () => {},
    requestRender: () => {},
  });
  while (controller.evaluateView().show) {
    const v = controller.evaluateView();
    if (v.show && v.kind === "wizard" && v.step === "agent-access") {
      controller.declineAgentAccess();
    } else {
      controller.next();
    }
  }
  const serializedCalls = JSON.stringify(calls);
  assert.doesNotMatch(serializedCalls, /user_setup_complete|device_provisioned|DEVICE_PROVISIONED/i);

  // 2. Source check: no executable write/assignment/API call targets provisioning flags.
  const files = ["../src/setup-state.ts", "../src/AgentSetup.tsx", "../src/entry.tsx"];
  for (const rel of files) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), "utf8");
    const nonComment = src
      .split("\n")
      .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*"))
      .join("\n");
    assert.doesNotMatch(
      nonComment,
      /user_setup_complete|device_provisioned|DEVICE_PROVISIONED|Settings\.(Global|Secure)/,
      `${rel} must never reference or write provisioning flags in code`,
    );
  }
});

test("client.js selects React setup by explicit flag without silent fallback to legacy setup.js", () => {
  const clientSrc = fs.readFileSync(new URL("../../client/client.js", import.meta.url), "utf8");
  assert.match(clientSrc, /dataset\.setupEngine/);
  assert.match(clientSrc, /AwaiAgentHome\?\.mountSetup/);
  assert.match(clientSrc, /throw new Error\(['"]React setup selected/);
});

/** Extracts the inner HTML of the first `<div class="...targetClass...">` using balanced div depth. */
function extractDivInnerHtml(html: string, targetClass: string): string {
  const openRe = new RegExp(`<div\\b[^>]*class="[^"]*\\b${targetClass}\\b[^"]*"[^>]*>`);
  const match = openRe.exec(html);
  assert.ok(match, `expected <div class="${targetClass}"> in rendered HTML`);
  const start = match.index + match[0].length;
  const tagRe = /<\/?div\b[^>]*>/g;
  tagRe.lastIndex = start;
  let depth = 1;
  for (;;) {
    const t = tagRe.exec(html);
    assert.ok(t, `unclosed <div class="${targetClass}">`);
    if (t[0].startsWith("</div")) {
      depth -= 1;
      if (depth === 0) return html.slice(start, t.index);
    } else {
      depth += 1;
    }
  }
}

test("layout regression (AWAI-4358 u2): action row and primary step CTAs sit outside the scrolling body on every step", () => {
  const checkSteps = (isPC: boolean, order: readonly string[]) => {
    const { host } = createMockHost({ isPC, locale: "ja-JP", secure: true });
    const controller = createSetupController({
      host,
      identity: createMockIdentity(),
      notify: () => {},
      requestRender: () => {},
    });
    const copy = getSetupCopy("ja", isPC);

    for (const expectedStep of order) {
      const html = renderToStaticMarkup(createElement(AgentSetup, { controller }));
      const bodyHtml = extractDivInnerHtml(html, "ah-setup-body");
      const footerHtml = extractDivInnerHtml(html, "ah-setup-footer");
      const backdropHtml = extractDivInnerHtml(html, "ah-setup-backdrop");

      // Wallpaper sits inside the fixed full-viewport backdrop.
      assert.match(backdropHtml, /class="ah-setup-bg"/, `${expectedStep}: wallpaper must sit in .ah-setup-backdrop`);

      // The scrolling body never contains the footer or the primary/secondary action row.
      assert.doesNotMatch(bodyHtml, /ah-setup-actions/, `${expectedStep}: action row must be outside .ah-setup-body`);
      assert.doesNotMatch(bodyHtml, /ah-setup-footer/, `${expectedStep}: footer must be outside .ah-setup-body`);
      assert.match(footerHtml, /class="ah-setup-actions"/, `${expectedStep}: action row must live in .ah-setup-footer`);

      if (expectedStep === "agent-access") {
        // Long consent text scrolls in .ah-setup-body; "オンにする" and "今はしない" stay pinned in .ah-setup-footer.
        assert.match(bodyHtml, /class="ah-setup-consent"/, "agent-access consent card should live in .ah-setup-body");
        assert.ok(
          bodyHtml.includes(copy.agentAccessBody.replaceAll(">", "&gt;")),
          "agent-access body text should live in .ah-setup-body",
        );
        assert.doesNotMatch(bodyHtml, /<button\b/, "agent-access Turn on button must be outside .ah-setup-body");
        assert.match(
          footerHtml,
          new RegExp(`<button\\b[^>]*>${copy.agentAccessTurnOn}</button>`),
          "agent-access Turn on button must live in .ah-setup-footer",
        );
        assert.ok(footerHtml.includes(copy.agentAccessNotNow), "agent-access Not now button must live in .ah-setup-footer");
        controller.declineAgentAccess();
      } else {
        if (expectedStep === "account") {
          assert.ok(footerHtml.includes(copy.continueOnDevice), "account primary CTA must live in .ah-setup-footer");
          assert.ok(footerHtml.includes(copy.btnSetUpLater), "account defer action must live in .ah-setup-footer");
        }
        controller.next();
      }
    }
  };

  checkSteps(false, MOBILE_STEP_ORDER);
  checkSteps(true, PC_STEP_ORDER);

  // Unlocked done step keeps the lock gate ("画面ロックを設定") in the pinned footer outside .ah-setup-body.
  const unlocked = createMockHost({ isPC: false, stage: 7, account: "deferred", secure: false });
  const unlockedCtrl = createSetupController({
    host: unlocked.host,
    identity: createMockIdentity(),
    notify: () => {},
    requestRender: () => {},
  });
  const unlockedHtml = renderToStaticMarkup(createElement(AgentSetup, { controller: unlockedCtrl }));
  const unlockedBody = extractDivInnerHtml(unlockedHtml, "ah-setup-body");
  const unlockedFooter = extractDivInnerHtml(unlockedHtml, "ah-setup-footer");
  assert.doesNotMatch(unlockedBody, /ah-setup-lock-gate/);
  assert.match(unlockedFooter, /class="ah-setup-lock-gate"/);
  assert.ok(unlockedFooter.includes(getSetupCopy("ja", false).setScreenLockBtn));
});

test("layout regression (AWAI-4358 u2): CSS enforces viewport-locked scroll containment, full-bleed backdrop, and reduced motion", () => {
  const css = fs.readFileSync(new URL("../agent-home.css", import.meta.url), "utf8");
  // Viewport-locked setup container prevents page scroll and document scrollbar strip.
  assert.match(css, /\.ah-setup\s*\{[^}]*inline-size:100%[^}]*block-size:100dvh[^}]*overflow:hidden/s);
  // Fixed full-viewport backdrop and uncovered-strip-proof wallpaper sizing (scales past 1254px natural width).
  assert.match(css, /\.ah-setup-backdrop\s*\{[^}]*position:fixed;[^}]*inset:0;[^}]*inline-size:100%;[^}]*block-size:100%/s);
  assert.match(css, /\.ah-setup-bg\s*\{[^}]*inline-size:100%;[^}]*block-size:100%;[^}]*max-inline-size:none;[^}]*object-fit:cover/s);
  // Internal scroll region vs non-shrinking action footer.
  assert.match(css, /\.ah-setup-body\s*\{[^}]*min-block-size:0;[^}]*overflow-y:auto/s);
  assert.match(css, /\.ah-setup-footer\s*\{[^}]*flex:0 0 auto/s);
  // AWAI-4358 D27: a window short for its text scrolls the whole panel and does not squeeze the body.
  assert.match(css, /\.ah-setup\[data-short-for-text="true"\] \.ah-setup-panel\s*\{[^}]*overflow-y:auto/);
  assert.match(css, /\.ah-setup\[data-short-for-text="true"\] \.ah-setup-body\s*\{[^}]*flex-shrink:0/);
  // Motion preference respected.
  assert.match(css, /@media \(prefers-reduced-motion:no-preference\)/);
  assert.match(css, /\.ah-setup\[data-motion-reduced="true"\][^{]*\{[^}]*transition:none/s);
});

test("isShortForText: large text on a short window lets the setup panel scroll (AWAI-4358 D27)", () => {
  assert.equal(isShortForText(521, 16), false); // 1280x800 tablet, font scale 1.0: 32.6 rem tall
  assert.equal(isShortForText(521, 20.8), true); // font scale 1.3: 25 rem
  assert.equal(isShortForText(521, 32), true); // font scale 2.0: 16.3 rem
  assert.equal(isShortForText(800, 16), false); // phone portrait
  assert.equal(isShortForText(521, 0), false);
});

test("AgentSetup moves focus to the heading when a step's detail view opens (AWAI-4358 D29)", () => {
  const src = fs.readFileSync(new URL("../src/AgentSetup.tsx", import.meta.url), "utf8");
  assert.match(src, /const detailOpen = Boolean\(currentStep && controller\.ui\.detail\);/);
  assert.match(src, /headingRef\.current\?\.focus\(\);\s*\}\s*\}, \[currentStep, detailOpen\]\);/);
});

test("D32: phone setup copy names the device, not a PC (AWAI-4358)", () => {
  for (const lang of ["en", "ja"] as const) {
    const phone = getSetupCopy(lang, false), pc = getSetupCopy(lang, true);
    for (const t of [phone.titles.account, phone.titles.lock, phone.subtitles["agent-access"]]) {
      assert.doesNotMatch(t, /PC|computer|コンピュータ/, `${lang}: ${t}`);
    }
    assert.match(pc.titles.account, /PC/);
    assert.match(pc.titles.lock, /PC/);
  }
});

test("D33: datetime step shows the clock and the zone offset, not the zone id twice (AWAI-4358)", () => {
  const at = new Date("2026-12-09T04:54:00Z");
  assert.equal(timeZoneSummary("GMT", at), "GMT · UTC+00:00");
  assert.equal(timeZoneSummary("Asia/Tokyo", at), "Asia/Tokyo · UTC+09:00");
  const ja = dateTimeSummary("GMT", "ja-JP", at);
  assert.match(ja, /12月9日/); assert.match(ja, /4:54/);
  assert.match(dateTimeSummary("Asia/Tokyo", "ja-JP", at), /13:54/);
  assert.equal(dateTimeSummary("Not/AZone", "ja-JP", at), "Not/AZone");
});

test("AWAI-4358 D101: what setup says when it fails follows the device language", () => {
  const J = /[\u3040-\u30ff\u4e00-\u9fff]/;
  for (const [locale, japanese] of [["en-US", false], ["fr-FR", false], ["ja-JP", true]] as const) {
    for (const isPC of [true, false]) {
      const snap = JSON.stringify({ isPC, locale, stage: 1, account: "deferred", complete: false });
      const said: string[] = [];
      const host = { pcSetupSnapshot: () => (isPC ? snap : null), setupSnapshot: () => snap, pcSetupTransition: () => false, setupTransition: () => false };
      const c = createSetupController({ host: host as any, identity: createMockIdentity(), notify: (m) => said.push(m), requestRender: () => {} });
      assert.equal(c.next(), false);
      assert.equal(said.length, 1);
      assert.equal(J.test(said[0]), japanese, said[0]);
    }
  }
  const src = fs.readFileSync(new URL("../src/AgentSetup.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src.replace(/^\s*\/\/.*$/gm, ""), J);
});

test("AWAI-4683: HostActivity relay allowlist permits both /v1/<32hex>/json and bare /<32hex>/json", () => {
  const hostSrc = fs.readFileSync(
    new URL("../../shared/src/network/awai/platform/HostActivity.java", import.meta.url),
    "utf8",
  );
  const match = hostSrc.match(/"relay\.awai\.network"[\s\S]*?path\.matches\("([^"]+)"\)/);
  assert.ok(match, "expected relay.awai.network path.matches regex in HostActivity.java");
  const re = new RegExp(`^(?:${match[1]})$`);
  const topic = "a".repeat(32);
  assert.equal(re.test(`/v1/${topic}/json`), true);
  assert.equal(re.test(`/${topic}/json`), true);
  for (const bad of [
    `/v2/${topic}/json`,
    `/v1/${topic}`,
    `/v1/${topic.slice(1)}/json`,
    `/v1/${topic.toUpperCase()}/json`,
    `/v1/${topic}/json/extra`,
    `/${topic}/other`,
  ]) {
    assert.equal(re.test(bad), false, `expected reject for ${bad}`);
  }
});

test("AWAI-4683: SetupPlatform Option B retires duplicated PC stages and migrates upgraded RC 147 installs", () => {
  const javaSrc = fs.readFileSync(
    new URL("../../home/src/network/awai/home/SetupPlatform.java", import.meta.url),
    "utf8",
  );
  assert.match(javaSrc, /static boolean pcRetired\(int stage\)\{return stage==0\|\|stage==1\|\|stage==2\|\|stage==3\|\|stage==5\|\|stage==6;\}/);
  assert.match(javaSrc, /Settings\.Secure\.getInt\(c\.getContentResolver\(\),"user_setup_complete",0\)==1/);
  assert.doesNotMatch(javaSrc, /Settings\.(?:Global|Secure)\.put/);
  assert.match(javaSrc, /migrateLegacyPcSetup\(c,p\)/);
  assert.match(javaSrc, /"v26_migrated"/);
  assert.match(javaSrc, /o\.put\("osProvisioning",false\)/);
});

test("AWAI-4683: PC account step copy explains phone QR / passkey flow on awai.network/link/ and skip option", () => {
  const ja = getSetupCopy("ja", true);
  const en = getSetupCopy("en", true);
  assert.match(ja.accountStartPrompt, /awai\.network\/link\//);
  assert.match(ja.accountStartPrompt, /QR/);
  assert.match(ja.accountStartPrompt, /あとで設定/);
  assert.match(ja.accountWaiting, /QR/);
  assert.match(en.accountStartPrompt, /awai\.network\/link\//);
  assert.match(en.accountStartPrompt, /QR/);
  assert.match(en.accountStartPrompt, /Set up later/);
  assert.match(en.accountWaiting, /QR/);
});

test("AWAI-4593 / AWAI-4683: Home manifest queries Burauza and only pins valid non-debug signer SHA-256", () => {
  const py = [
    "import importlib.util, json, pathlib",
    "spec = importlib.util.spec_from_file_location('build', pathlib.Path('android/build.py'))",
    "m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)",
    "default_xml = m.manifest('network.awai.home', 'network.awai.home.HomeActivity', 26, 'home', debuggable=False)",
    "pin = 'a' * 64",
    "pinned_xml = m.manifest('network.awai.home', 'network.awai.home.HomeActivity', 26, 'home', debuggable=False, burauza_signer_sha256=pin)",
    "rejected = []",
    "for bad in ('', '0' * 64, 'f' * 64, '2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29', 'xyz'):",
    "    try: m.manifest('network.awai.home', 'network.awai.home.HomeActivity', 26, 'home', debuggable=False, burauza_signer_sha256=bad)",
    "    except ValueError: rejected.append(bad)",
    "print(json.dumps({'default_xml': default_xml, 'pinned_xml': pinned_xml, 'rejected_count': len(rejected)}))",
  ].join("\n");
  const out = execFileSync("python3", ["-c", py], {
    cwd: new URL("../../..", import.meta.url),
    encoding: "utf8",
  });
  const parsed = JSON.parse(out) as { default_xml: string; pinned_xml: string; rejected_count: number };
  assert.match(parsed.default_xml, /<package android:name="network\.awai\.burauza"\/>/);
  assert.doesNotMatch(parsed.default_xml, /network\.awai\.burauza\.signer_sha256/);
  assert.match(
    parsed.pinned_xml,
    /<meta-data android:name="network\.awai\.burauza\.signer_sha256" android:value="a{64}"\/>/,
  );
  assert.equal(parsed.rejected_count, 5);
});

test("AWAI-4593 / AWAI-4683: HostActivity openAccountLink pins Burauza routing and validates URL allowlist", () => {
  const hostSrc = fs.readFileSync(
    new URL("../../shared/src/network/awai/platform/HostActivity.java", import.meta.url),
    "utf8",
  );
  assert.match(hostSrc, /static final String BURAUZA_PACKAGE = "network\.awai\.burauza";/);
  assert.match(hostSrc, /static final String BURAUZA_SIGNER_META = "network\.awai\.burauza\.signer_sha256";/);
  assert.match(hostSrc, /boolean burauza=AccountGate\.canLaunch\(HostActivity\.this,BURAUZA_PACKAGE\);[\s\S]*if\(burauza&&isVerifiedBurauzaAvailable\(intent\)\) intent\.setPackage\(BURAUZA_PACKAGE\);/);
  assert.match(hostSrc, /PackageManager\.GET_SIGNING_CERTIFICATES/);
  assert.match(hostSrc, /if \("awai\.network"\.equals\(host\)\)/);
  assert.match(hostSrc, /if \("auth\.awai\.network"\.equals\(host\)\)/);
  const start = hostSrc.indexOf("private static final String KNOWN_DEBUG_SIGNER");
  const end = hostSrc.indexOf("static boolean isAllowedAccountLinkUri(Uri uri)");
  assert.ok(start > 0 && end > start);
  const snippet = hostSrc.slice(start, end);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awai-account-link-"));
  try {
    const srcFile = path.join(dir, "Check.java");
    fs.writeFileSync(
      srcFile,
      [
        "public class Check {",
        snippet,
        "  static void expect(boolean ok, String label) { if (!ok) throw new AssertionError(label); }",
        "  public static void main(String[] args) {",
        "    expect(isValidPublisherPin(\"a\".repeat(64)), \"valid pin\");",
        "    expect(!isValidPublisherPin(null), \"null pin\");",
        "    expect(!isValidPublisherPin(\"0\".repeat(64)), \"zero pin\");",
        "    expect(!isValidPublisherPin(\"f\".repeat(64)), \"f pin\");",
        "    expect(!isValidPublisherPin(KNOWN_DEBUG_SIGNER), \"debug pin\");",
        "    expect(!isValidPublisherPin(\"A\".repeat(64)), \"upper pin\");",
        "    expect(isAllowedAccountLinkParts(\"https\", \"awai.network\", -1, null, \"/link/\", null, \"abc_123-XYZ\"), \"link frag\");",
        "    expect(isAllowedAccountLinkParts(\"https\", \"awai.network\", 443, null, \"/link/\", null, \"token1\"), \"link 443\");",
        "    expect(!isAllowedAccountLinkParts(\"http\", \"awai.network\", -1, null, \"/link/\", null, \"token1\"), \"http link\");",
        "    expect(!isAllowedAccountLinkParts(\"https\", \"awai.network\", -1, null, \"/link/\", \"a=1\", \"token1\"), \"link query\");",
        "    expect(!isAllowedAccountLinkParts(\"https\", \"awai.network\", -1, null, \"/link/\", null, null), \"link no frag\");",
        "    expect(!isAllowedAccountLinkParts(\"https\", \"awai.network\", -1, \"u\", \"/link/\", null, \"token1\"), \"link userinfo\");",
        "    expect(isAllowedAccountLinkParts(\"https\", \"auth.awai.network\", -1, null, \"/register\", null, null), \"auth register\");",
        "    expect(isAllowedAccountLinkParts(\"https\", \"auth.awai.network\", -1, null, \"/login/\", \"next=home\", null), \"auth login\");",
        "    expect(isAllowedAccountLinkParts(\"https\", \"auth.awai.network\", 443, null, \"/link/abc-1\", null, \"f1\"), \"auth link\");",
        "    expect(!isAllowedAccountLinkParts(\"https\", \"auth.awai.network\", -1, null, \"/register/../admin\", null, null), \"auth dotdot\");",
        "    expect(!isAllowedAccountLinkParts(\"https\", \"auth.awai.network\", -1, null, \"/admin\", null, null), \"auth admin\");",
        "    expect(!isAllowedAccountLinkParts(\"https\", \"auth.awai.network\", 8443, null, \"/register\", null, null), \"auth port\");",
        "    expect(!isAllowedAccountLinkParts(\"https\", \"evil.awai.network\", -1, null, \"/register\", null, null), \"evil host\");",
        "    expect(!isAllowedAccountLinkParts(\"https\", \"auth.awai.network.evil.test\", -1, null, \"/register\", null, null), \"spoof host\");",
        "    System.out.println(\"OK\");",
        "  }",
        "}",
      ].join("\n"),
    );
    execFileSync("javac", [srcFile], { encoding: "utf8" });
    const result = execFileSync("java", ["-cp", dir, "Check"], { encoding: "utf8" }).trim();
    assert.equal(result, "OK");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
