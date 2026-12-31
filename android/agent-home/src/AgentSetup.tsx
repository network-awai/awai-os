// Awai setup steps in React (AWAI-4358), hosted inside android/agent-home.
//
// Renders the Awai first-run wizard (mobile + PC) and the Agent access consent
// step (AWAI-4341) using the shared agent-home tokens and styles.
// Never writes user_setup_complete or device_provisioned.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  getSetupCopy,
  setupText,
  networkSummary,
  stepOrder,
  type SetupController,
  type SetupIdentityAdapter,
  type SetupStepId,
  dateTimeSummary,
  timeZoneSummary,
} from "./setup-state.ts";

const STATIC_ICONS: Record<string, string> = {
  language: "setup-language.svg",
  accessibility: "setup-accessibility.svg",
  wallpaper: "setup-wallpaper.svg",
  lock: "setup-lock.svg",
  wifi: "android-v2-icon-wifi.svg",
  settings: "android-v2-icon-settings.svg",
  phone: "android-v2-icon-phone.svg",
  calendar: "android-v2-icon-calendar.svg",
};

interface SetupRowItem {
  key: string;
  title: string;
  summary: string;
  onClick?: () => void;
  icon: keyof typeof STATIC_ICONS | "agent-access";
}

function RowIcon({ name, assetBase }: { name: SetupRowItem["icon"]; assetBase: string }) {
  if (name === "agent-access") {
    return (
      <svg
        className="ah-setup-row-icon"
        width={24}
        height={24}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M12 3L5 6v6c0 4.4 3 8.4 7 9.5 4-1.1 7-5.1 7-9.5V6l-7-3z"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinejoin="round"
        />
        <path
          d="M9.5 12.2l1.8 1.8 3.5-3.8"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  const file = STATIC_ICONS[name] ?? STATIC_ICONS.settings;
  return (
    <img
      className="ah-setup-row-icon"
      src={`${assetBase}${file}`}
      width={24}
      height={24}
      alt=""
    />
  );
}

function SetupRows({ items, assetBase }: { items: SetupRowItem[]; assetBase: string }) {
  return (
    <div className="ah-setup-rows">
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          className="ah-setup-row"
          disabled={!item.onClick}
          onClick={item.onClick}
        >
          <RowIcon name={item.icon} assetBase={assetBase} />
          <span className="ah-setup-row-copy">
            <span className="ah-setup-row-title">{item.title}</span>
            <small className="ah-muted ah-small">{item.summary}</small>
          </span>
        </button>
      ))}
    </div>
  );
}

export interface AgentSetupProps {
  controller: SetupController;
  identity?: SetupIdentityAdapter | null;
  motionReduced?: boolean;
  assetBase?: string;
  /** Monotonic render revision so external refreshes re-read the host snapshot. */
  revision?: number;
}

/** AWAI-4358 D27: true when the window is under 28 root ems tall. WebView text zoom (font scale) enlarges rem in layout,
 * but media and container queries still measure the unzoomed rem, so CSS alone cannot tell that large text left too
 * little height for the setup panel. */
export function isShortForText(innerHeight: number, rootFontPx: number): boolean {
  return rootFontPx > 0 && innerHeight / rootFontPx < 28;
}

function useShortForText(): boolean {
  const read = () => typeof window === "undefined" ? false
    : isShortForText(window.innerHeight, parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
  const [short, setShort] = useState(read);
  useEffect(() => {
    const update = () => setShort(read());
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return short;
}

// AWAI-4358 D89: on a short window or with large text the panel scrolls, and its end could fall exactly on a card's edge:
// the buttons were out of view with no sign of it (WebView draws no scrollbar). Says which container has more below.
function useMoreBelow(
  panelRef: { current: HTMLElement | null },
  bodyRef: { current: HTMLElement | null },
  key: string,
): "panel" | "body" | "none" {
  const [more, setMore] = useState<"panel" | "body" | "none">("none");
  useEffect(() => {
    const panel = panelRef.current;
    const body = bodyRef.current;
    if (!panel || !body) return;
    const left = (e: HTMLElement) =>
      getComputedStyle(e).overflowY === "auto" && e.scrollHeight - e.clientHeight - e.scrollTop > 8;
    const check = () => setMore(left(panel) ? "panel" : left(body) ? "body" : "none");
    const sizes = new ResizeObserver(check);
    for (const e of [panel, body, ...body.children]) sizes.observe(e);
    panel.addEventListener("scroll", check, { passive: true });
    body.addEventListener("scroll", check, { passive: true });
    check();
    return () => {
      sizes.disconnect();
      panel.removeEventListener("scroll", check);
      body.removeEventListener("scroll", check);
    };
  }, [panelRef, bodyRef, key]);
  return more;
}

export function AgentSetup({
  controller,
  identity = null,
  motionReduced = false,
  assetBase = "assets/",
  revision = 0,
}: AgentSetupProps) {
  void revision;
  const view = controller.evaluateView();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const shortForText = useShortForText();
  const qrToggleRef = useRef<HTMLButtonElement | null>(null);
  const currentStep: SetupStepId | null = view.show && view.kind === "wizard" ? view.step : null;
  const currentLang = view.show && view.kind === "wizard" ? view.lang : null;

  useEffect(() => {
    if (currentLang && typeof document !== "undefined") {
      document.documentElement.lang = currentLang;
    }
  }, [currentLang]);

  // AWAI-4358 D29: a step's detail view (for example "Continue on this device" on the account step) removes the button
  // that had focus, so focus fell to <body>. Move it to the heading when the detail view opens or closes as well.
  const detailOpen = Boolean(currentStep && controller.ui.detail);
  useEffect(() => {
    if (currentStep) {
      headingRef.current?.focus();
    }
  }, [currentStep, detailOpen]);

  // AWAI-4358 D92: the second click of a double click landed on the next step's button, which had just been drawn in the
  // same place: the account step was answered "Set up later" without being seen. A press in a view's first half second
  // was not meant for it. The press is judged by its own time, so one that waited for a busy page is dropped as well.
  const shownAt = useRef(-Infinity);
  useLayoutEffect(() => {
    shownAt.current = performance.now();
  }, [currentStep, detailOpen]);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const more = useMoreBelow(panelRef, bodyRef, `${currentStep}/${detailOpen}/${shortForText}`);
  // The panel element is the same in every step: without this a step opened scrolled to where the last one was left.
  useEffect(() => {
    panelRef.current?.scrollTo({ top: 0 });
    bodyRef.current?.scrollTo({ top: 0 });
  }, [currentStep, detailOpen]);

  if (!view.show) return null;

  if (view.kind === "loading-account") {
    return (
      <section className="ah-setup-message" role="status">
        <p>{setupText(view.lang).loadingAccount}</p>
      </section>
    );
  }

  if (view.kind === "relink-error") {
    return (
      <section className="ah-setup-message" role="alert">
        <p className="ah-error">
          {setupText(view.lang).relinkError}
        </p>
      </section>
    );
  }

  if (view.kind === "missing-snapshot") {
    return (
      <section className="ah-setup-message" role="alert">
        <p className="ah-error">
          {view.isPC
            ? setupText(view.lang).missingPC
            : setupText(view.lang).missing}
        </p>
      </section>
    );
  }

  const { isPC, snapshot: s, stage, step, lang, accountLink } = view;
  const ui = controller.ui;
  const copy = getSetupCopy(lang, isPC);
  const network = networkSummary(s, copy);
  const order = stepOrder(isPC);
  const stepIndex = Math.max(0, order.indexOf(step));
  const idState = identity?.state ?? { status: "ready" };
  const hasLinkedAccount = Boolean(identity?.account);
  // A PC whose own browser is still closed offers the QR code only, and shows it at once (AWAI-181).
  const browserApproval = !isPC || s.browserApproval === true;
  const showQr = ui.useQr || !browserApproval;

  const accountMessage = hasLinkedAccount
    ? copy.accountVerified
    : idState.status === "waiting"
      ? copy.accountWaiting
      : idState.status === "asking"
        ? copy.accountAsking
        : ["expired", "unavailable", "denied-or-unavailable", "storage-error"].includes(
              idState.status,
            )
          ? copy.accountFailed
          : copy.accountStartPrompt;

  const agentAccessStatus = s.agentAccessEnabled
    ? copy.agentAccessStatusOn
    : ui.agentAccessDecision === "requested"
      ? copy.agentAccessStatusRequested
      : ui.agentAccessDecision === "unavailable"
        ? copy.agentAccessStatusUnavailable
        : copy.agentAccessStatusOff;

  const agentAccessSummary = s.agentAccessEnabled
    ? copy.agentAccessSummaryOn
    : ui.agentAccessDecision === "requested"
      ? copy.agentAccessSummaryRequested
      : copy.agentAccessSummaryOff;

  const renderStepContent = () => {
    if (step === "welcome") {
      const items: SetupRowItem[] = [
        {
          key: "language",
          title: copy.rowLanguage,
          summary: s.locale,
          onClick: () => controller.openSettings("language"),
          icon: "language",
        },
        {
          key: "accessibility",
          title: copy.rowAccessibility,
          summary: copy.rowAccessibilityDesc,
          onClick: () => controller.openSettings("accessibility"),
          icon: "accessibility",
        },
      ];
      if (isPC) {
        items.push({
          key: "wallpaper",
          title: copy.rowWallpaper,
          summary: copy.rowWallpaperDesc,
          onClick: () => controller.applyWallpaper(),
          icon: "wallpaper",
        });
      }
      return <SetupRows items={items} assetBase={assetBase} />;
    }

    if (step === "language") {
      return (
        <SetupRows
          assetBase={assetBase}
          items={[
            {
              key: "language-region",
              title: copy.rowLanguageRegion,
              summary: `${s.locale} · ${s.timeZone}`,
              onClick: () => controller.openSettings("language"),
              icon: "language",
            },
            {
              key: "accessibility",
              title: copy.rowAccessibility,
              summary: copy.rowAccessibilityShort,
              onClick: () => controller.openSettings("accessibility"),
              icon: "accessibility",
            },
          ]}
        />
      );
    }

    if (step === "network") {
      const transports: SetupRowItem[] = [];
      if (s.hasEthernet) {
        transports.push({
          key: "ethernet",
          title: copy.rowEthernet,
          summary: copy.rowEthernetDesc,
          onClick: () => controller.openSettings("ethernet"),
          icon: "settings",
        });
      }
      if (s.hasWifi) {
        transports.push({
          key: "wifi",
          title: copy.rowWifi,
          summary: copy.rowWifiDesc,
          onClick: () => controller.openSettings("wifi"),
          icon: "wifi",
        });
      }
      if (s.hasTethering || s.hasWifi) {
        transports.push({
          key: "tether",
          title: copy.rowTethering,
          summary: copy.rowTetheringDesc,
          onClick: () => controller.openSettings("tether"),
          icon: "phone",
        });
      }
      if (!transports.length) {
        transports.push({
          key: "network",
          title: copy.rowNetwork,
          summary: s.connected ? network : copy.networkOffline,
          onClick: () => controller.openSettings("network"),
          icon: "wifi",
        });
      }
      return (
        <>
          <SetupRows items={transports} assetBase={assetBase} />
          <p className="ah-muted ah-small" role="status">
            {copy.networkStatusNote}
          </p>
        </>
      );
    }

    if (step === "datetime") {
      return (
        <SetupRows
          assetBase={assetBase}
          items={[
            {
              key: "datetime",
              title: copy.rowDateTime,
              summary: dateTimeSummary(s.timeZone, s.locale),
              onClick: () => controller.openSettings("datetime"),
              icon: "calendar",
            },
            {
              key: "timezone",
              title: copy.rowTimeZone,
              summary: timeZoneSummary(s.timeZone),
              onClick: () => controller.openSettings("datetime"),
              icon: "language",
            },
          ]}
        />
      );
    }

    if (step === "account") {
      const honestNote = s.profileTransferNote || copy.honestTransferFallback;
      if (!ui.detail) {
        return isPC ? (
          <div className="ah-setup-stack">
            <p className="ah-setup-copy">{honestNote}</p>
          </div>
        ) : null;
      }
      return (
        <div className="ah-setup-stack">
          {isPC && <p className="ah-setup-copy">{honestNote}</p>}
          <p className="ah-setup-copy" role="status">
            {accountMessage}
          </p>
          {!isPC && hasLinkedAccount && (
            <p className="ah-muted ah-small">{copy.mobileHandoverNote}</p>
          )}
          {idState.status === "waiting" && (
            <>
              {idState.browserFailed && (
                <p className="ah-muted ah-small">{copy.browserFailed}</p>
              )}
              {browserApproval && <button
                ref={qrToggleRef}
                id="account-qr-toggle"
                type="button"
                className="ah-button ah-text ah-setup-full"
                aria-expanded={ui.useQr}
                onClick={() => {
                  controller.toggleQr();
                  queueMicrotask(() => qrToggleRef.current?.focus());
                }}
              >
                {copy.useQrOtherDevice}
              </button>}
              {showQr && idState.qr && (
                <div className="ah-setup-qr-box">
                  <img
                    className="ah-setup-qr"
                    src={idState.qr}
                    alt={copy.qrAlt}
                    width={224}
                    height={224}
                  />
                  <p className="ah-setup-copy">
                    {copy.compareCodePrefix}
                    {idState.code ?? ""}
                  </p>
                </div>
              )}
            </>
          )}
          <button
            type="button"
            className="ah-button ah-text ah-setup-full"
            onClick={() => controller.openSettings("network")}
          >
            {copy.checkNetwork}
          </button>
        </div>
      );
    }

    if (step === "privacy") {
      return (
        <SetupRows
          assetBase={assetBase}
          items={[
            {
              key: "location",
              title: copy.rowLocation,
              summary: copy.rowLocationDesc,
              icon: "settings",
            },
            {
              key: "diagnostics",
              title: copy.rowDiagnostics,
              summary: copy.rowDiagnosticsDesc,
              icon: "settings",
            },
            {
              key: "account",
              title: copy.rowAccount,
              summary: hasLinkedAccount
                ? copy.accountVerifiedSyncNote
                : copy.accountNotLinkedNote,
              icon: "settings",
            },
          ]}
        />
      );
    }

    if (step === "lock") {
      return (
        <SetupRows
          assetBase={assetBase}
          items={[
            {
              key: "lock",
              title: copy.rowScreenLock,
              summary: s.secure ? copy.screenLockSet : copy.screenLockNotSet,
              onClick: () => controller.openSettings("lock"),
              icon: "lock",
            },
          ]}
        />
      );
    }

    if (step === "agent-access") {
      return (
        <div className="ah-setup-consent">
          <p className="ah-setup-copy">{copy.agentAccessBody}</p>
          <p className="ah-chip ah-setup-status-chip" role="status">
            {agentAccessStatus}
          </p>
        </div>
      );
    }

    // step === "done"
    return (
      <div className="ah-setup-stack">
        <SetupRows
          assetBase={assetBase}
          items={[
            {
              key: "language",
              title: copy.rowLanguageRegion,
              summary: `${s.locale} · ${s.timeZone}`,
              icon: "language",
            },
            {
              key: "network",
              title: copy.rowNetwork,
              summary: network,
              icon: "wifi",
            },
            {
              key: "lock",
              title: copy.rowScreenLock,
              summary: s.secure ? copy.screenLockSet : copy.screenLockNotSet,
              icon: "lock",
            },
            {
              key: "account",
              title: copy.rowAccount,
              summary: hasLinkedAccount ? copy.accountVerifiedShort : copy.accountSetLater,
              icon: "settings",
            },
            {
              key: "agent-access",
              title: copy.rowAgentAccess,
              summary: agentAccessSummary,
              // AWAI-4349 item 1328: opens the Agent access screen (code, addresses, turn off).
              onClick: () => controller.requestAgentAccess(),
              icon: "agent-access",
            },
          ]}
        />
        {isPC && (
          <button
            type="button"
            className="ah-button ah-tonal ah-setup-full"
            onClick={() => controller.openScreensaver()}
          >
            {copy.setWallpaperScreensaverBtn}
          </button>
        )}
      </div>
    );
  };

  const isFirstUnopenedStep = stepIndex === 0 && !accountLink && !ui.detail;
  const leftButtonLabel = isFirstUnopenedStep ? copy.btnAccessibility : copy.btnBack;
  const handleLeftClick = () => {
    if (accountLink) {
      controller.closeAccountLink();
    } else if (isFirstUnopenedStep) {
      controller.openSettings("accessibility");
    } else {
      controller.back();
    }
  };

  const agentAccessContinueMode =
    step === "agent-access" &&
    (Boolean(s.agentAccessEnabled) || ui.agentAccessDecision === "requested");

  const nextButtonLabel =
    step === "welcome"
      ? copy.btnGetStarted
      : step === "account"
        ? copy.btnSetUpLater
        : step === "agent-access"
          ? agentAccessContinueMode
            ? copy.btnNext
            : copy.agentAccessNotNow
          : step === "done"
            ? copy.btnOpenAwai
            : copy.btnNext;

  const nextDisabled = step === "done" && !s.secure;

  const handleRightClick = () => {
    if (step === "agent-access" && !agentAccessContinueMode) {
      controller.declineAgentAccess();
    } else {
      controller.next();
    }
  };

  const renderStepPrimaryAction = () => {
    if (step === "account") {
      if (!ui.detail) {
        return (
          <button
            type="button"
            className="ah-button ah-primary ah-setup-full"
            onClick={() => controller.showAccountDetail()}
          >
            {copy.continueOnDevice}
          </button>
        );
      }
      return (
        <>
          {idState.status === "waiting" && browserApproval && (
            <button
              type="button"
              className="ah-button ah-primary ah-setup-full"
              onClick={() => identity?.continueHere()}
            >
              {copy.approveInBrowser}
            </button>
          )}
          {hasLinkedAccount ? (
            <button
              type="button"
              className="ah-button ah-primary ah-setup-full"
              onClick={() => controller.confirmLinkedAccount()}
            >
              {copy.continueWithAccount}
            </button>
          ) : (
            !["asking", "waiting", "loading"].includes(idState.status) && (
              <button
                type="button"
                className="ah-button ah-primary ah-setup-full"
                onClick={() => identity?.begin()}
              >
                {copy.startLinking}
              </button>
            )
          )}
        </>
      );
    }
    if (step === "agent-access") {
      return (
        <button
          type="button"
          className="ah-button ah-tonal ah-setup-full"
          onClick={() => controller.requestAgentAccess()}
        >
          {s.agentAccessEnabled ? copy.agentAccessShowCode : copy.agentAccessTurnOn}
        </button>
      );
    }
    return null;
  };

  return (
    <section
      className={`ah-setup${isPC ? " ah-setup-pc" : ""}`}
      data-stage={step}
      onClickCapture={(e) => {
        if (e.timeStamp - shownAt.current < 500) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      data-pc={String(isPC)}
      data-motion-reduced={String(motionReduced)}
      data-short-for-text={String(shortForText)}
    >
      {/* AWAI-4358: display-size WebP copies of the shared wallpaper (1.5 MB PNG) and logo (1.0 MB PNG); the originals
          stay for the native and boot-animation users. The large PNGs painted late on the first setup frame. */}
      <div className="ah-setup-backdrop" aria-hidden="true">
        <img
          className="ah-setup-bg"
          src={`${assetBase}setup-wallpaper-bg.webp`}
          alt=""
          aria-hidden="true"
        />
      </div>
      <div className="ah-setup-shell">
        <header className={`ah-setup-hero${stage === 0 ? " ah-setup-welcome" : ""}`}>
          <div className="ah-setup-hero-top">
            <img
              className="ah-setup-mark"
              src={`${assetBase}setup-logo-384.webp`}
              width={stage === 0 ? 120 : 72}
              height={stage === 0 ? 120 : 72}
              alt=""
            />
            <div className="ah-setup-hero-meta">
              <p className="ah-muted ah-small">{copy.brand}</p>
              {!accountLink && (
                <div
                  className="ah-setup-progress"
                  aria-label={copy.stepProgress(stepIndex + 1, order.length)}
                >
                  <span className="ah-muted ah-small">
                    {copy.stepProgress(stepIndex + 1, order.length)}
                  </span>
                  <span className="ah-setup-dots" aria-hidden="true">
                    {order.map((id, i) => (
                      <span
                        key={id}
                        className={`ah-setup-dot${i === stepIndex ? " ah-active" : i < stepIndex ? " ah-done" : ""}`}
                      />
                    ))}
                  </span>
                </div>
              )}
            </div>
          </div>
          <h1 ref={headingRef} className="ah-setup-title" tabIndex={-1}>
            {copy.titles[step]}
          </h1>
          <p className="ah-setup-subtitle ah-muted">{copy.subtitles[step]}</p>
        </header>

        <div className="ah-setup-panel" ref={panelRef} data-more={more}>
          <h2 className="ah-setup-panel-title">
            {step === "welcome" ? copy.welcomeHeading : copy.setupHeading}
          </h2>
          <div className="ah-setup-body" ref={bodyRef}>{renderStepContent()}</div>
          <div className="ah-setup-footer">
            {renderStepPrimaryAction()}
            <div className="ah-setup-actions">
              <button
                type="button"
                className="ah-button ah-text"
                onClick={handleLeftClick}
              >
                {leftButtonLabel}
              </button>
              {!accountLink && (
                <button
                  type="button"
                  className="ah-button ah-primary"
                  disabled={nextDisabled}
                  aria-describedby={nextDisabled ? "setup-lock-note" : undefined}
                  onClick={handleRightClick}
                >
                  {nextButtonLabel}
                </button>
              )}
            </div>
            {nextDisabled && (
              <div className="ah-setup-lock-gate">
                <p id="setup-lock-note" className="ah-setup-lock-note ah-muted ah-small">
                  {copy.lockRequiredNote}
                </p>
                <button
                  type="button"
                  className="ah-button ah-primary ah-setup-full"
                  onClick={() => controller.openSettings("lock")}
                >
                  {copy.setScreenLockBtn}
                </button>
              </div>
            )}
          </div>
          {/* AWAI-4358 D89: pointer help only; keyboard and TalkBack users reach the buttons below in order. */}
          {more === "panel" && (
            <button
              type="button"
              className="ah-setup-more"
              tabIndex={-1}
              aria-hidden="true"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const p = panelRef.current;
                p?.scrollBy({ top: p.clientHeight * 0.8, behavior: motionReduced ? "auto" : "smooth" });
              }}
            >
              {copy.btnMore} ↓
            </button>
          )}
        </div>
      </div>

      <p className="ah-setup-status ah-muted ah-small" role="status">
        {network} · {copy.brand}
      </p>
    </section>
  );
}
