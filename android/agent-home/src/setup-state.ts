// Awai setup state machine, localized copy, and bridge contracts (AWAI-4358).
//
// Ports android/client/setup.js (with SetupPlatform.java) to a pure state controller
// plus the Agent access consent step (AWAI-4341).
//
// Invariant: Awai setup steps NEVER write Settings.Secure.user_setup_complete or
// Settings.Global.device_provisioned — org.lineageos.setupwizard owns those flags.
// Declining Agent access calls nothing that opens a port.

export const SETUP_STAGE_NAMES = [
  "welcome",
  "language",
  "network",
  "datetime",
  "account",
  "privacy",
  "lock",
  "done",
] as const;

export type PlatformStageName = (typeof SETUP_STAGE_NAMES)[number];
export type SetupStepId = PlatformStageName | "agent-access";

export const MOBILE_STEP_ORDER: readonly SetupStepId[] = [
  "welcome",
  "account",
  "privacy",
  "agent-access",
  "done",
];

// AWAI-4683 Option B: LineageSetupWizard owns OS steps (welcome, language, network,
// datetime, privacy, lock, and Agent access) on PC. AwaiHome PC setup keeps only the
// unique Awai steps: account linking and Ready.
export const PC_STEP_ORDER: readonly SetupStepId[] = [
  "account",
  "done",
];

export type SetupLang = "ja" | "en";

export type SetupSettingsKind =
  | "language"
  | "accessibility"
  | "wallpaper"
  | "ethernet"
  | "wifi"
  | "tether"
  | "network"
  | "datetime"
  | "lock";

export interface SetupSnapshot {
  stage: number;
  complete: boolean;
  connected: boolean;
  validated: boolean;
  captive: boolean;
  metered?: boolean;
  secure: boolean;
  account: string;
  locale: string;
  timeZone: string;
  isPC?: boolean;
  hasEthernet?: boolean;
  hasWifi?: boolean;
  hasTethering?: boolean;
  identityEnrollment?: boolean;
  osProvisioning?: boolean;
  profileTransferUnavailable?: boolean;
  profileTransferNote?: string;
  agentAccessEnabled?: boolean;
  /** PC only: this PC has an open browser that can approve the link. */
  browserApproval?: boolean;
}

export interface IdentityState {
  status: string;
  url?: string;
  code?: string;
  qr?: string;
  browserFailed?: boolean;
}

export interface SetupIdentityAdapter {
  readonly state: IdentityState;
  readonly account: unknown;
  begin(): void;
  continueHere(): void;
  cancel(): void;
}

/**
 * Bounded native host bridge methods that Awai setup is allowed to invoke.
 * Deliberately excludes any OS provisioning flag writer (user_setup_complete / device_provisioned).
 */
export interface SetupBridge {
  setupSnapshot?(): string | null;
  pcSetupSnapshot?(): string | null;
  setupTransition?(action: string, expectedStage: number): boolean;
  pcSetupTransition?(action: string, expectedStage: number): boolean;
  setupSettings?(kind: SetupSettingsKind): void;
  setAwaiWallpaper?(target: "both" | "home" | "lock"): void;
  openScreensaverSettings?(): void;
  openAgentAccess?(): boolean | void;
  snapshot?(): string;
}

export interface SetupDomainAdapter {
  setupStage?(stage: number): string;
  setupNext?(snapshotJson: string): string;
}

export type AgentAccessDecision = "pending" | "declined" | "requested" | "unavailable";

export interface SetupUiState {
  detail: boolean;
  accountLink: boolean;
  useQr: boolean;
  agentAccessStep: boolean;
  agentAccessDecision: AgentAccessDecision;
}

export function createInitialUiState(): SetupUiState {
  return {
    detail: false,
    accountLink: false,
    useQr: false,
    agentAccessStep: false,
    agentAccessDecision: "pending",
  };
}

export interface SetupMountOptions {
  host: SetupBridge | null;
  domain?: SetupDomainAdapter;
  identity?: SetupIdentityAdapter | null;
  notify: (message: string) => void;
  requestRender: () => void;
  motionReduced?: boolean;
  assetBase?: string;
  uiState?: SetupUiState;
}

export type SetupViewState =
  | { show: false }
  | { show: true; kind: "loading-account"; lang: SetupLang }
  | { show: true; kind: "relink-error"; lang: SetupLang }
  | { show: true; kind: "missing-snapshot"; isPC: boolean; lang: SetupLang }
  | {
      show: true;
      kind: "wizard";
      isPC: boolean;
      snapshot: SetupSnapshot;
      stage: number;
      step: SetupStepId;
      lang: SetupLang;
      accountLink: boolean;
    };

export function preAgentAccessStage(isPC: boolean): number {
  return isPC ? -1 : 5;
}

export function setupStageName(stage: number, domain?: SetupDomainAdapter): PlatformStageName {
  const fromDomain = domain?.setupStage?.(stage);
  if (fromDomain && (SETUP_STAGE_NAMES as readonly string[]).includes(fromDomain)) {
    return fromDomain as PlatformStageName;
  }
  return SETUP_STAGE_NAMES[stage] ?? "welcome";
}

export function defaultSetupNext(s: Pick<SetupSnapshot, "stage" | "secure" | "account">): string {
  if (s.stage === 4) return "account-required";
  if (s.stage === 7) {
    return s.secure && (s.account === "deferred" || s.account === "linked") ? "finish" : "refused";
  }
  return "next";
}

export function resolveVisibleStep(
  snapshot: SetupSnapshot,
  ui: SetupUiState,
  isPC: boolean,
  domain?: SetupDomainAdapter,
): SetupStepId {
  if (ui.accountLink) return "account";
  if (ui.agentAccessStep && snapshot.stage === preAgentAccessStage(isPC)) {
    return "agent-access";
  }
  return setupStageName(snapshot.stage, domain);
}

export function stepOrder(isPC: boolean): readonly SetupStepId[] {
  return isPC ? PC_STEP_ORDER : MOBILE_STEP_ORDER;
}

// AWAI-4358 D33: the datetime step showed the zone id in both rows ("日時 GMT", "タイムゾーン GMT"), so the clock it
// asks the person to check was never shown and a GMT default on a Japanese PC was easy to miss. Show the local date and
// time in the device zone, and the zone with its UTC offset.
export function dateTimeSummary(timeZone: string, locale: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone, month: "short", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit",
    }).format(now);
  } catch {
    return timeZone;
  }
}

export function timeZoneSummary(timeZone: string, now: Date = new Date()): string {
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
      .formatToParts(now).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
    const offset = name === "GMT" ? "+00:00" : name.replace(/^GMT/, "");
    return `${timeZone} · UTC${offset}`;
  } catch {
    return timeZone;
  }
}

// AWAI-4358 D22: Japanese only for a Japanese locale; any other locale (ar, fr, ...) gets English, like the host's
// default resources (android/*/res/values) and client.js resolveStoreLocale. A missing locale still means Japanese.
export function setupLang(locale: string | undefined): SetupLang {
  return String(locale ?? "ja").toLowerCase().startsWith("ja") ? "ja" : "en";
}

// AWAI-4358 D101: what setup says when a step fails or cannot be read. These were Japanese in every language.
const SETUP_TEXT = {
  ja: {
    incompletePC: "設定を完了できません。接続と画面ロック、言語と日時を確認してください。",
    incomplete: "設定を完了できません。接続と画面ロックを確認してください。",
    loadingAccount: "アカウントを確認しています…",
    relinkError: "アカウント状態を確認できません。保存領域を確認して再起動してください。",
    missingPC: "PC の初期設定を読み取れません。ホームを開く前に再起動して確認してください。",
    missing: "Android の初期設定を読み取れません。ホームを開く前に再起動して確認してください。",
  },
  en: {
    incompletePC: "Setup can't finish yet. Check the connection, screen lock, language, and date and time.",
    incomplete: "Setup can't finish yet. Check the connection and screen lock.",
    loadingAccount: "Checking your account…",
    relinkError: "Can't check your account. Check the storage, then restart.",
    missingPC: "Can't read this PC's setup. Restart it, then open Home again.",
    missing: "Can't read this device's setup. Restart it, then open Home again.",
  },
} as const;

export function setupText(lang: SetupLang): (typeof SETUP_TEXT)[SetupLang] {
  return SETUP_TEXT[lang];
}

// Without a snapshot there is no device locale to go by: use the page language, which client.js sets.
function snapshotLang(s: SetupSnapshot | null): SetupLang {
  if (s) return setupLang(s.locale);
  return setupLang(
    (typeof document !== "undefined" && document.documentElement.lang) ||
      (typeof navigator !== "undefined" && navigator.language) ||
      undefined,
  );
}

export function parseSnapshotJson(raw: string | null | undefined): SetupSnapshot | null {
  if (!raw || raw === "null") return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as SetupSnapshot) : null;
  } catch {
    return null;
  }
}

export interface SetupCopy {
  brand: string;
  welcomeHeading: string;
  setupHeading: string;
  titles: Record<SetupStepId, string>;
  subtitles: Record<SetupStepId, string>;
  networkValidated: string;
  networkCaptive: string;
  networkUnverified: string;
  networkOffline: string;
  honestTransferFallback: string;
  mobileHandoverNote: string;
  rowLanguage: string;
  rowLanguageRegion: string;
  rowAccessibility: string;
  rowAccessibilityDesc: string;
  rowAccessibilityShort: string;
  rowWallpaper: string;
  rowWallpaperDesc: string;
  rowEthernet: string;
  rowEthernetDesc: string;
  rowWifi: string;
  rowWifiDesc: string;
  rowTethering: string;
  rowTetheringDesc: string;
  rowNetwork: string;
  networkStatusNote: string;
  rowDateTime: string;
  rowTimeZone: string;
  continueOnDevice: string;
  accountVerified: string;
  accountWaiting: string;
  accountAsking: string;
  accountFailed: string;
  accountStartPrompt: string;
  approveInBrowser: string;
  browserFailed: string;
  useQrOtherDevice: string;
  qrAlt: string;
  compareCodePrefix: string;
  continueWithAccount: string;
  startLinking: string;
  checkNetwork: string;
  rowLocation: string;
  rowLocationDesc: string;
  rowDiagnostics: string;
  rowDiagnosticsDesc: string;
  rowAccount: string;
  accountVerifiedSyncNote: string;
  accountNotLinkedNote: string;
  accountVerifiedShort: string;
  accountSetLater: string;
  rowScreenLock: string;
  screenLockSet: string;
  screenLockNotSet: string;
  setWallpaperScreensaverBtn: string;
  btnAccessibility: string;
  btnBack: string;
  btnMore: string;
  btnGetStarted: string;
  btnSetUpLater: string;
  btnOpenAwai: string;
  btnNext: string;
  lockRequiredNote: string;
  setScreenLockBtn: string;
  // AWAI-4341: Agent access consent copy (verbatim from agent-access strings.xml)
  agentAccessBody: string;
  agentAccessTurnOn: string;
  agentAccessShowCode: string;
  agentAccessNotNow: string;
  agentAccessStatusOff: string;
  agentAccessStatusOn: string;
  agentAccessStatusRequested: string;
  agentAccessStatusUnavailable: string;
  agentAccessSummaryOff: string;
  agentAccessSummaryOn: string;
  agentAccessSummaryRequested: string;
  rowAgentAccess: string;
  stepProgress: (current: number, total: number) => string;
}

export function getSetupCopy(lang: SetupLang, isPC: boolean): SetupCopy {
  if (lang === "en") {
    return {
      brand: "Awai OS Meiji",
      welcomeHeading: "Welcome",
      setupHeading: "Setup",
      titles: {
        welcome: "Your place,\nfrom here.",
        language: "Choose your language",
        network: "Connect to a network",
        datetime: "Check date and time",
        account: isPC ? "Bring your Awai\nto this PC." : "Bring your Awai\nto this device.",
        privacy: "Your data,\nyour choice.",
        lock: isPC ? "Protect this PC" : "Protect this device",
        "agent-access": "Agent access",
        done: "You’re ready.",
      },
      subtitles: {
        welcome: isPC ? "Welcome to Awai OS Meiji for PC." : "Welcome to Awai OS Meiji.",
        language: "Choose your system language and region.",
        network: "Wi-Fi, Ethernet or phone tethering.",
        datetime: "Use automatic time when connected.",
        account: isPC
          ? "Link your Awai account using a phone QR code or another passkey device, or choose Set up later."
          : "Link your Awai account or set it up later.",
        privacy: "Permissions are requested when needed.",
        lock: "Set an Android screen lock.",
        "agent-access": isPC
          ? "Let an AI agent operate this computer over the network"
          : "Let an AI agent operate this device over the network",
        done: "Start your Awai.",
      },
      networkValidated: "Connected · Internet available",
      networkCaptive: "Network sign-in required",
      networkUnverified: "Connected · Internet not verified",
      networkOffline: "Not connected",
      honestTransferFallback:
        "Profile transfer is not available yet. Continue on this device or set it up later.",
      mobileHandoverNote:
        "QR / Passkey approval alone does not copy a profile or credentials. Selected-profile transfer uses a short-lived challenge and a separate encrypted envelope. Unimplemented scopes report unavailable and can be deferred.",
      rowLanguage: "Language",
      rowLanguageRegion: "Language and region",
      rowAccessibility: "Accessibility",
      rowAccessibilityDesc: "Display, reading and input",
      rowAccessibilityShort: "Display and speech",
      rowWallpaper: "Wallpaper & screensaver",
      rowWallpaperDesc: "Awai on desktop and lock",
      rowEthernet: "Ethernet",
      rowEthernetDesc: "Plug in and confirm in Settings",
      rowWifi: "Wi-Fi",
      rowWifiDesc: "Choose from nearby networks",
      rowTethering: "Phone tethering",
      rowTetheringDesc: "Open Settings to connect",
      rowNetwork: "Network",
      networkStatusNote: "Android validates connectivity.",
      rowDateTime: "Date and time",
      rowTimeZone: "Time zone",
      continueOnDevice: "Continue on this device",
      accountVerified: "Signature verified. Link this device to your account.",
      accountWaiting: isPC
        ? "Approve on your phone (QR code) or another passkey device via awai.network/link/, then return to Awai Home."
        : "Approve in your browser, then return to Awai Home.",
      accountAsking: "Waiting for connection approval.",
      accountFailed: "Linking did not complete. Check your connection and retry.",
      accountStartPrompt: isPC
        ? "awai.network/link/ uses a passkey on your phone or another device (QR code). You can skip now with Set up later and link anytime from Home."
        : "Link your account on this device.",
      approveInBrowser: "Approve in this device’s browser",
      browserFailed: "The browser did not open. Check operation approval.",
      useQrOtherDevice: "Use a QR code on another device",
      qrAlt: "QR code for phone approval",
      compareCodePrefix: "Compare the code on both devices: ",
      continueWithAccount: "Continue with this account",
      startLinking: "Start linking",
      checkNetwork: "Check network",
      rowLocation: "Location",
      rowLocationDesc: "Ask when needed",
      rowDiagnostics: "Diagnostics",
      rowDiagnosticsDesc: "Not sent",
      rowAccount: "Account",
      accountVerifiedSyncNote: "Signature verified · configure sync separately",
      accountNotLinkedNote: "Not linked · set up later",
      accountVerifiedShort: "Signature verified",
      accountSetLater: "Set up later",
      rowScreenLock: "Screen lock",
      screenLockSet: "Set",
      screenLockNotSet: "Not set",
      setWallpaperScreensaverBtn: "Set wallpaper and screensaver",
      btnAccessibility: "Accessibility",
      btnBack: "Back",
      btnMore: "More",
      btnGetStarted: "Get started",
      btnSetUpLater: "Set up later",
      btnOpenAwai: "Open Awai",
      btnNext: "Next",
      lockRequiredNote: "To open Awai, set a PIN, pattern or password screen lock.",
      setScreenLockBtn: "Set screen lock",
      agentAccessBody:
        "Turning this on lets an AI agent on this network control this computer completely: it can install apps, read files and change settings. It uses paired wireless debugging: the agent must enter the code shown here. Turn it off before you hand the computer to someone else. You can change this later in Settings > System > Agent access.",
      agentAccessTurnOn: "Turn on",
      agentAccessShowCode: "Show pairing code",
      agentAccessNotNow: "Not now",
      agentAccessStatusOff: "Off. No agent can connect.",
      agentAccessStatusOn: "On. The pairing code is on the Agent access screen.",
      agentAccessStatusRequested:
        "Opened the system consent screen. Confirm the pairing code there.",
      agentAccessStatusUnavailable:
        "Cannot turn on directly from here. You can change this later in Settings > System > Agent access.",
      agentAccessSummaryOff: "Off · No agent can connect",
      agentAccessSummaryOn: "On",
      agentAccessSummaryRequested: "Review in Settings > System > Agent access",
      rowAgentAccess: "Agent access",
      stepProgress: (current, total) => `Step ${current} of ${total}`,
    };
  }

  return {
    brand: "Awai OS Meiji",
    welcomeHeading: "ようこそ",
    setupHeading: "設定",
    titles: {
      welcome: "あなたの場所を、\nここから。",
      language: "言語を選択",
      network: "ネットワークに接続",
      datetime: "日時を確認",
      account: isPC ? "いつもの Awai を、\nこの PC に。" : "いつもの Awai を、\nこの端末に。",
      privacy: "あなたが決める、\nデータの使い方。",
      lock: isPC ? "この PC を保護" : "この端末を保護",
      "agent-access": "エージェントのアクセス",
      done: "準備ができました。",
    },
    subtitles: {
      welcome: isPC ? "Awai OS Meiji (PC) へようこそ。" : "Awai OS Meiji へようこそ。",
      language: "表示言語と地域を設定します。",
      network: "Wi-Fi、有線 LAN、スマートフォンから。",
      datetime: "接続できるときは自動で合わせます。",
      account: isPC
        ? "スマートフォン等のパスキー対応端末（QR コード）で連携するか、「あとで設定」でスキップできます。"
        : "いつものアカウントを連携するか、あとで設定できます。",
      privacy: "必要な権限は、機能を使うときに確認します。",
      lock: "画面ロックを設定して、安全にはじめましょう。",
      "agent-access": isPC
        ? "同じネットワークの AI エージェントにこのコンピュータを操作させる"
        : "同じネットワークの AI エージェントにこの端末を操作させる",
      done: "あなたの Awai を、はじめましょう。",
    },
    networkValidated: "接続済み · インターネット利用可能",
    networkCaptive: "ネットワークのログインが必要",
    networkUnverified: "接続済み · インターネット未確認",
    networkOffline: "未接続",
    honestTransferFallback:
      "プロフィールの転送はまだ利用できません。この端末で続けるか、あとで設定してください。",
    mobileHandoverNote:
      "QR・パスキー承認だけではプロフィールや認証情報はコピーされません。選択したプロフィールの引き継ぎは短命チャレンジと暗号化転送で別に行われます。未実装の範囲は「利用できません」となり、あとで設定できます。",
    rowLanguage: "言語",
    rowLanguageRegion: "言語・地域",
    rowAccessibility: "ユーザー補助",
    rowAccessibilityDesc: "文字・読み上げ・操作をサポート",
    rowAccessibilityShort: "文字・読み上げ",
    rowWallpaper: "壁紙とスクリーンセーバー",
    rowWallpaperDesc: "デスクトップとロック画面を Awai に",
    rowEthernet: "有線 LAN (Ethernet)",
    rowEthernetDesc: "プラグを挿して設定で確認",
    rowWifi: "Wi-Fi",
    rowWifiDesc: "近くのネットワークから選択",
    rowTethering: "スマートフォンから (テザリング)",
    rowTetheringDesc: "必要なら設定で接続",
    rowNetwork: "ネットワーク",
    networkStatusNote: "接続状態は Android が判定します。",
    rowDateTime: "日時",
    rowTimeZone: "タイムゾーン",
    continueOnDevice: "この端末で続ける",
    accountVerified: "署名を確認しました。この端末にアカウントを連携できます。",
    accountWaiting: isPC
      ? "スマートフォン（QR コード）または別端末のパスキーで awai.network/link/ を承認し、Awai Home に戻ってください。"
      : "ブラウザで承認し、Awai Home に戻ってください。",
    accountAsking: "中継への接続を確認しています。",
    accountFailed: "連携を完了できませんでした。接続を確認して、もう一度お試しください。",
    accountStartPrompt: isPC
      ? "awai.network/link/ はスマートフォンなど別端末のパスキー（QR コード）で連携します。この PC では「あとで設定」で進み、あとからホームで連携できます。"
      : "この端末でアカウント連携を始めます。",
    approveInBrowser: "この端末のブラウザで承認",
    browserFailed: "ブラウザを開けませんでした。操作の承認を確認してください。",
    useQrOtherDevice: "別端末で QR を使う",
    qrAlt: "スマートフォン連携用 QR コード",
    compareCodePrefix: "端末間で確認コードを照合：",
    continueWithAccount: "このアカウントで続ける",
    startLinking: "連携を開始",
    checkNetwork: "ネットワークを確認",
    rowLocation: "位置情報",
    rowLocationDesc: "必要なときに確認",
    rowDiagnostics: "診断データの送信",
    rowDiagnosticsDesc: "送信しない",
    rowAccount: "アカウント",
    accountVerifiedSyncNote: "署名を確認済み · データ同期は別に設定",
    accountNotLinkedNote: "未連携 · あとで設定",
    accountVerifiedShort: "署名を確認済み",
    accountSetLater: "あとで設定",
    rowScreenLock: "画面ロック",
    screenLockSet: "設定済み",
    screenLockNotSet: "未設定",
    setWallpaperScreensaverBtn: "壁紙とスクリーンセーバーを設定",
    btnAccessibility: "ユーザー補助",
    btnBack: "戻る",
    btnMore: "続きを見る",
    btnGetStarted: "はじめる",
    btnSetUpLater: "あとで設定",
    btnOpenAwai: "Awai をひらく",
    btnNext: "次へ",
    lockRequiredNote:
      "Awai をひらくには、PIN・パターン・パスワードのいずれかの画面ロックが必要です。",
    setScreenLockBtn: "画面ロックを設定",
    agentAccessBody:
      "オンにすると、このネットワーク上の AI エージェントがこのコンピュータを完全に操作できます。アプリのインストール、ファイルの読み取り、設定の変更もできます。ペア設定した無線デバッグを使うので、エージェントはここに出るコードを入力する必要があります。他の人に渡す前にオフにしてください。あとで 設定 > システム > エージェントのアクセス で変更できます。",
    agentAccessTurnOn: "オンにする",
    agentAccessShowCode: "ペア設定コードを表示",
    agentAccessNotNow: "今はしない",
    agentAccessStatusOff: "オフ。どのエージェントも接続できません。",
    agentAccessStatusOn: "オン。ペア設定コードは エージェントのアクセス 画面に表示されます。",
    agentAccessStatusRequested:
      "システムの確認画面を開きました。ペア設定コードはその画面で確認できます。",
    agentAccessStatusUnavailable:
      "この画面からは直接オンにできません。あとで 設定 > システム > エージェントのアクセス で変更できます。",
    agentAccessSummaryOff: "オフ · 接続不可",
    agentAccessSummaryOn: "オン",
    agentAccessSummaryRequested: "設定 > システム > エージェントのアクセス で確認",
    rowAgentAccess: "エージェントのアクセス",
    stepProgress: (current, total) => `ステップ ${current} / ${total}`,
  };
}

export function networkSummary(s: SetupSnapshot, copy: SetupCopy): string {
  if (s.validated) return copy.networkValidated;
  if (s.captive) return copy.networkCaptive;
  if (s.connected) return copy.networkUnverified;
  return copy.networkOffline;
}

export interface SetupController {
  readonly ui: SetupUiState;
  isPC(): boolean;
  readSnapshot(): { isPC: boolean; snapshot: SetupSnapshot | null };
  evaluateView(): SetupViewState;
  canLinkAccount(): boolean;
  openAccountLink(): void;
  closeAccountLink(): void;
  next(): boolean;
  declineAgentAccess(): boolean;
  requestAgentAccess(): void;
  confirmLinkedAccount(): boolean;
  back(): boolean;
  openSettings(kind: SetupSettingsKind): void;
  applyWallpaper(): void;
  openScreensaver(): void;
  showAccountDetail(): void;
  toggleQr(): void;
}

export function createSetupController(options: SetupMountOptions): SetupController {
  const { host, domain, identity, notify, requestRender } = options;
  const ui: SetupUiState = options.uiState ?? createInitialUiState();

  const readMobile = (): SetupSnapshot | null => parseSnapshotJson(host?.setupSnapshot?.());
  const readPC = (): SetupSnapshot | null => parseSnapshotJson(host?.pcSetupSnapshot?.());
  const isPC = (): boolean => {
    const p = readPC();
    return Boolean(p && p.isPC);
  };
  const readSnapshot = (): { isPC: boolean; snapshot: SetupSnapshot | null } => {
    const pc = isPC();
    return { isPC: pc, snapshot: pc ? readPC() : readMobile() };
  };

  const resetDetailAndLink = (): void => {
    identity?.cancel();
    ui.accountLink = false;
    ui.detail = false;
    ui.useQr = false;
  };

  const closeAccountLink = (): void => {
    resetDetailAndLink();
    requestRender();
  };

  const move = (action: string, pc: boolean): boolean => {
    const s = pc ? readPC() : readMobile();
    if (action === "linked" && !identity?.account) return false;
    const transition = ui.accountLink && action === "linked" ? "link-after-setup" : action;
    if (pc) {
      if (!s || !host?.pcSetupTransition?.(transition, s.stage)) {
        notify(setupText(snapshotLang(s)).incompletePC);
        return false;
      }
      resetDetailAndLink();
      requestRender();
      return true;
    }
    if (!s || !host?.setupTransition?.(transition, s.stage)) {
      notify(setupText(snapshotLang(s)).incomplete);
      return false;
    }
    resetDetailAndLink();
    requestRender();
    return true;
  };

  const evaluateView = (): SetupViewState => {
    const pc = isPC();
    let s = pc ? readPC() : readMobile();
    if (s?.account === "linked" && !identity?.account) {
      if (identity?.state.status === "loading") {
        return { show: true, kind: "loading-account", lang: setupLang(s.locale) };
      }
      const relinkOk = pc
        ? Boolean(host?.pcSetupTransition?.("relink", s.stage))
        : Boolean(host?.setupTransition?.("relink", s.stage));
      if (!relinkOk) {
        return { show: true, kind: "relink-error", lang: setupLang(s.locale) };
      }
      s = pc ? readPC() : readMobile();
    }
    if (s?.complete && !ui.accountLink) {
      return { show: false };
    }
    if (!s) {
      return { show: true, kind: "missing-snapshot", isPC: pc, lang: snapshotLang(null) };
    }
    if (s.stage !== preAgentAccessStage(pc)) {
      ui.agentAccessStep = false;
    }
    const stage = ui.accountLink ? 4 : s.stage;
    const step = resolveVisibleStep(s, ui, pc, domain);
    return {
      show: true,
      kind: "wizard",
      isPC: pc,
      snapshot: s,
      stage,
      step,
      lang: setupLang(s.locale),
      accountLink: ui.accountLink,
    };
  };

  const canLinkAccount = (): boolean => {
    const { snapshot: s } = readSnapshot();
    return Boolean(s?.complete && s.account === "deferred");
  };

  const openAccountLink = (): void => {
    if (!canLinkAccount()) return;
    ui.accountLink = true;
    ui.detail = true;
    ui.agentAccessStep = false;
    requestRender();
  };

  const next = (): boolean => {
    const { isPC: pc, snapshot: s } = readSnapshot();
    if (!s) {
      notify(
        pc
          ? setupText(snapshotLang(s)).incompletePC
          : setupText(snapshotLang(s)).incomplete,
      );
      return false;
    }
    if (ui.accountLink) return false;
    const preStage = preAgentAccessStage(pc);
    if (ui.agentAccessStep && s.stage === preStage) {
      ui.agentAccessStep = false;
      return move("next", pc);
    }
    if (s.stage === preStage) {
      ui.agentAccessStep = true;
      requestRender();
      return true;
    }
    if (s.stage === 4) {
      return move("defer", pc);
    }
    if (s.stage === 7) {
      const action = pc
        ? s.secure && (s.account === "deferred" || s.account === "linked")
          ? "finish"
          : "refused"
        : domain?.setupNext
          ? domain.setupNext(JSON.stringify(s))
          : defaultSetupNext(s);
      return move(action, pc);
    }
    const action = pc
      ? "next"
      : domain?.setupNext
        ? domain.setupNext(JSON.stringify(s))
        : defaultSetupNext(s);
    return move(action, pc);
  };

  const declineAgentAccess = (): boolean => {
    // Declining Agent access records local refusal and advances to Done WITHOUT calling
    // openAgentAccess, setupSettings, or any method that opens a port.
    const { isPC: pc, snapshot: s } = readSnapshot();
    ui.agentAccessDecision = "declined";
    ui.agentAccessStep = false;
    if (!s) {
      requestRender();
      return false;
    }
    if (s.stage === preAgentAccessStage(pc)) {
      return move("next", pc);
    }
    requestRender();
    return true;
  };

  const requestAgentAccess = (): void => {
    // Only invoked by explicit user click on "Turn on" / "オンにする".
    if (typeof host?.openAgentAccess === "function") {
      const opened = host.openAgentAccess();
      ui.agentAccessDecision = opened === false ? "unavailable" : "requested";
    } else {
      ui.agentAccessDecision = "unavailable";
    }
    requestRender();
  };

  const confirmLinkedAccount = (): boolean => {
    const { isPC: pc } = readSnapshot();
    return move("linked", pc);
  };

  const back = (): boolean => {
    if (ui.accountLink) {
      closeAccountLink();
      return true;
    }
    const { isPC: pc, snapshot: s } = readSnapshot();
    if (!s || s.complete) return false;
    if (ui.agentAccessStep) {
      ui.agentAccessStep = false;
      requestRender();
      return true;
    }
    if (ui.detail) {
      ui.detail = false;
      ui.useQr = false;
      identity?.cancel();
      requestRender();
      return true;
    }
    if (s.stage === 7) {
      const ok = move("back", pc);
      if (ok && !pc) {
        ui.agentAccessStep = true;
        requestRender();
      }
      return true;
    }
    if (s.stage > 0) {
      move("back", pc);
    }
    return true;
  };

  const openSettings = (kind: SetupSettingsKind): void => {
    host?.setupSettings?.(kind);
  };

  const applyWallpaper = (): void => {
    if (host?.setAwaiWallpaper) {
      host.setAwaiWallpaper("both");
    } else {
      host?.setupSettings?.("wallpaper");
    }
  };

  const openScreensaver = (): void => {
    host?.openScreensaverSettings?.();
  };

  const showAccountDetail = (): void => {
    ui.detail = true;
    requestRender();
  };

  const toggleQr = (): void => {
    ui.useQr = !ui.useQr;
    requestRender();
  };

  return {
    ui,
    isPC,
    readSnapshot,
    evaluateView,
    canLinkAccount,
    openAccountLink,
    closeAccountLink,
    next,
    declineAgentAccess,
    requestAgentAccess,
    confirmLinkedAccount,
    back,
    openSettings,
    applyWallpaper,
    openScreensaver,
    showAccountDetail,
    toggleQr,
  };
}
