// AWAI-4447 Phase 1B: Awai OS WebView 157 Kiken-Saito Guard contract, zero-egress & parity test suite
// Zero-.sh / Zero-.mjs — Node 24 native TypeScript (`node --test`).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const CONTRACT_PATH = path.join(
  REPO_ROOT,
  "docs/contracts/awai-os-webview157-kiken-saito-contract.json",
);
const GOLDEN_SNAPSHOT_PATH = path.join(HERE, "golden-snapshot-v1.json");
const PLATFORM_DIR = path.join(REPO_ROOT, "android/shared/src/network/awai/platform");
const OSDK_DIR = path.join(REPO_ROOT, "android/shared/src/network/awai/osdk");

const PURE_JAVA_SOURCES = [
  "KikenSaitoJson.java",
  "KikenSaitoSnapshot.java",
  "KikenSaitoHantei.java",
  "KikenSaitoKeikokuPage.java",
  "KikenSaitoWebViewGuard.java",
  // AWAI-4497 kiken-saito-delta/v1 (referenced by KikenSaitoWebViewGuard / HostActivity)
  "KikenSaitoDeltaApplier.java",
  "KikenSaitoDeltaStore.java",
  "KikenSaitoDeltaPuller.java",
  "KikenSaitoRpzPolicy.java",
  "ExcludedHosts.java",
].map((name) => path.join(PLATFORM_DIR, name));

const ALL_KIKEN_JAVA_SOURCES = [
  ...PURE_JAVA_SOURCES,
  path.join(PLATFORM_DIR, "KikenSaitoWebViewKanshi.java"),
];

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function stripJavaComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
}

function canonicalizeUrlInNode(rawInput: string): {
  canonicalUrl: string;
  asciiHost: string;
  canonicalUrlHashPrefix: string;
  hostHashPrefix: string;
} {
  const parsed = new URL(rawInput.trim());
  const protocol = parsed.protocol.toLowerCase();
  const asciiHost = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  const isDefaultPort =
    (protocol === "http:" && parsed.port === "80") ||
    (protocol === "https:" && parsed.port === "443") ||
    parsed.port === "";
  const portPart = isDefaultPort ? "" : `:${parsed.port}`;

  let pathname = parsed.pathname.replace(/\/{2,}/g, "/");
  if (pathname.length > 1 && pathname.endsWith("/")) {
    pathname = pathname.slice(0, -1);
  }
  if (!pathname) pathname = "/";

  const searchParams = Array.from(parsed.searchParams.entries()).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const queryStr =
    searchParams.length > 0
      ? `?${searchParams
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
          .join("&")}`
      : "";

  const canonicalUrl = `${protocol}//${asciiHost}${portPart}${pathname}${queryStr}`;
  return {
    canonicalUrl,
    asciiHost,
    canonicalUrlHashPrefix: sha256Hex(canonicalUrl).slice(0, 16),
    hostHashPrefix: sha256Hex(asciiHost).slice(0, 16),
  };
}

test("1. Pinned Phase 1A WebView 157 contract and golden snapshot satisfy all invariants", () => {
  const contract = JSON.parse(readFileSync(CONTRACT_PATH, "utf8")) as Record<string, unknown>;
  assert.equal(contract.contractVersion, "awai-os-webview157-kiken-saito/v1");
  assert.equal(contract.snapshotSchemaVersion, "kiken-saito-snapshot/v1");
  assert.equal(contract.targetRepo, "network-awai/awai-os");
  assert.equal(contract.executionPlane, "awai-vm-android");

  const snapshot = JSON.parse(readFileSync(GOLDEN_SNAPSHOT_PATH, "utf8")) as Record<string, unknown>;
  assert.equal(snapshot.schemaVersion, "kiken-saito-snapshot/v1");
  assert.equal(snapshot.deploymentMode, "commercial");
  assert.equal(snapshot.hashPrefixBits, 64);

  const { snapshotSha256, ...rest } = snapshot;
  const computed = sha256Hex(JSON.stringify(rest));
  assert.equal(computed, snapshotSha256, "Golden snapshot SHA-256 must match canonical JSON");

  const activeFeeds = snapshot.activeFeeds as string[];
  for (const forbidden of ["google-safe-browsing", "openphish-community", "spamhaus-dbl"]) {
    assert.ok(!activeFeeds.includes(forbidden), `Non-commercial feed ${forbidden} must be absent`);
  }
  for (const listKey of ["urlHashPrefixes", "hostHashPrefixes", "web3HostHashPrefixes"] as const) {
    const entries = snapshot[listKey] as Array<{ feeds: string[] }>;
    for (const entry of entries) {
      assert.ok(
        !entry.feeds.includes("jpcert-phishurl-list"),
        `jpcert-phishurl-list must never appear in direct block list ${listKey}`,
      );
    }
  }
});

test("2. Zero-egress negative static audit on all Awai OS Kiken-Saito Java sources", () => {
  const prohibitedPatterns: Array<{ label: string; regex: RegExp }> = [
    { label: "HttpURLConnection", regex: /\bHttpURLConnection\b/ },
    { label: "OkHttpClient", regex: /\bOkHttpClient\b/ },
    { label: "InetAddress", regex: /\bInetAddress\b/ },
    { label: "java.net.Socket", regex: /\bjava\.net\.Socket\b/ },
    { label: "java.net.URL", regex: /\bjava\.net\.URL\b/ },
    { label: "openConnection", regex: /\bopenConnection\s*\(/ },
    { label: "fetch(", regex: /\bfetch\s*\(/ },
    { label: "XMLHttpRequest", regex: /\bXMLHttpRequest\b/ },
  ];

  for (const filePath of ALL_KIKEN_JAVA_SOURCES) {
    const code = stripJavaComments(readFileSync(filePath, "utf8"));
    for (const { label, regex } of prohibitedPatterns) {
      assert.ok(
        !regex.test(code),
        `Zero-egress violation: prohibited API '${label}' found in ${path.relative(REPO_ROOT, filePath)}`,
      );
    }
  }
});

test("3. Compile Java 8 Kiken-Saito core, run KikenSaitoGuardTest, and verify 100% TS<->Java canonicalization & hash-prefix parity", () => {
  const outDir = mkdtempSync(path.join(os.tmpdir(), "kiken-saito-jvm-"));
  try {
    execFileSync(
      "javac",
      [
        "--release",
        "8",
        "-Xlint:-options",
        "-encoding",
        "UTF-8",
        "-d",
        outDir,
        ...PURE_JAVA_SOURCES,
        path.join(HERE, "KikenSaitoGuardTest.java"),
      ],
      { stdio: "inherit" },
    );

    // Run full JVM unit + negative test suite
    execFileSync(
      "java",
      ["-cp", outDir, "network.awai.platform.KikenSaitoGuardTest", GOLDEN_SNAPSHOT_PATH],
      { stdio: "inherit" },
    );

    // Cross-verify Java canonicalization and 64-bit SHA-256 prefixes against Node 24 / Phase 1A
    const parityRaw = execFileSync(
      "java",
      [
        "-cp",
        outDir,
        "network.awai.platform.KikenSaitoGuardTest",
        GOLDEN_SNAPSHOT_PATH,
        "--dump-parity-json",
      ],
      { encoding: "utf8" },
    );
    const parity = JSON.parse(parityRaw) as {
      snapshotSha256: string;
      vectors: Array<{
        rawUrl: string;
        canonicalUrl: string;
        asciiHost: string;
        canonicalUrlHashPrefix: string;
        hostHashPrefix: string;
      }>;
    };

    const golden = JSON.parse(readFileSync(GOLDEN_SNAPSHOT_PATH, "utf8")) as {
      snapshotSha256: string;
    };
    assert.equal(parity.snapshotSha256, golden.snapshotSha256);

    for (const vec of parity.vectors) {
      const expected = canonicalizeUrlInNode(vec.rawUrl);
      assert.equal(
        vec.canonicalUrl,
        expected.canonicalUrl,
        `canonicalUrl parity mismatch for ${vec.rawUrl}`,
      );
      assert.equal(
        vec.asciiHost,
        expected.asciiHost,
        `asciiHost parity mismatch for ${vec.rawUrl}`,
      );
      assert.equal(
        vec.canonicalUrlHashPrefix,
        expected.canonicalUrlHashPrefix,
        `canonicalUrlHashPrefix parity mismatch for ${vec.rawUrl}`,
      );
      assert.equal(
        vec.hostHashPrefix,
        expected.hostHashPrefix,
        `hostHashPrefix parity mismatch for ${vec.rawUrl}`,
      );
    }
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("4. Android SDK compile check for KikenSaitoWebViewKanshi.java and HostActivity.java (when android.jar available)", (t) => {
  const sdkRoot =
    process.env.ANDROID_HOME ??
    process.env.ANDROID_SDK_ROOT ??
    path.join(os.homedir(), "Library/Android/sdk");
  const candidateJars = [
    path.join(sdkRoot, "platforms/android-37.0/android.jar"),
    path.join(sdkRoot, "platforms/android-36/android.jar"),
    path.join(sdkRoot, "platforms/android-35/android.jar"),
  ];
  const androidJar = candidateJars.find((p) => existsSync(p));
  if (!androidJar) {
    t.skip("Android SDK android.jar not installed in this runner; pure JVM suite already verified.");
    return;
  }

  const outDir = mkdtempSync(path.join(os.tmpdir(), "kiken-saito-android-"));
  try {
    const sharedSources = [
      ...ALL_KIKEN_JAVA_SOURCES,
      // The one kiken-saito class allowed to open a connection (https://yataverse.com only); it is outside the
      // zero-egress audit above and has its own audit in kiken-saito-delta.test.mts test 7 (AWAI-4497).
      path.join(PLATFORM_DIR, "KikenSaitoHttpsFetcher.java"),
      path.join(PLATFORM_DIR, "SagiBougyoGaibuShokai.java"),
      path.join(PLATFORM_DIR, "PrivateHosts.java"),
      path.join(PLATFORM_DIR, "AwaiCallScreeningGuard.java"),
      path.join(PLATFORM_DIR, "AwaiCallScreeningService.java"),
      path.join(PLATFORM_DIR, "AwaiSmsGuard.java"),
      path.join(PLATFORM_DIR, "AwaiApkGuard.java"),
      path.join(PLATFORM_DIR, "AwaiApkPreInstallHook.java"),
      path.join(PLATFORM_DIR, "AwaiAdRegulatorGuard.java"),
      path.join(PLATFORM_DIR, "AwaiSocialAccountVerifier.java"),
      path.join(PLATFORM_DIR, "AwaiMailGuard.java"),
      path.join(PLATFORM_DIR, "HostActivity.java"),
      path.join(PLATFORM_DIR, "HomeObjects.java"),
      path.join(PLATFORM_DIR, "Integrity.java"),
      path.join(PLATFORM_DIR, "KeyList.java"),
      path.join(PLATFORM_DIR, "LatestPointer.java"),
      path.join(PLATFORM_DIR, "OnlinePins.java"),
      path.join(PLATFORM_DIR, "StorageProfile.java"),
      path.join(PLATFORM_DIR, "StoreTrust.java"),
      path.join(PLATFORM_DIR, "Strings.java"),
      path.join(PLATFORM_DIR, "UpdateApprovalRecord.java"),
      path.join(PLATFORM_DIR, "UpdateHttpTransport.java"),
      path.join(PLATFORM_DIR, "UpdatePolicy.java"),
      path.join(PLATFORM_DIR, "AndroidUpdateFacts.java"),
      path.join(PLATFORM_DIR, "AutoInstall.java"),
      path.join(PLATFORM_DIR, "AutoUpdateJob.java"),
      path.join(PLATFORM_DIR, "AutoUpdateRun.java"),
      path.join(PLATFORM_DIR, "AutoUpdater.java"),
      path.join(PLATFORM_DIR, "Catalog.java"),
      path.join(PLATFORM_DIR, "InstallReceiver.java"),
      path.join(PLATFORM_DIR, "AccountGate.java"),
      path.join(PLATFORM_DIR, "AgeClasses.java"),
      path.join(PLATFORM_DIR, "LaunchRule.java"),
      path.join(PLATFORM_DIR, "StoreEntitlementVerifier.java"),
      path.join(PLATFORM_DIR, "ScreenProvider.java"),
      path.join(PLATFORM_DIR, "ScreenVisibility.java"),
      path.join(PLATFORM_DIR, "SessionLaunch.java"),
      path.join(PLATFORM_DIR, "SessionPublishers.java"),
      path.join(PLATFORM_DIR, "StorePagesProvider.java"),
      path.join(PLATFORM_DIR, "StoreScrollReview.java"),
      path.join(PLATFORM_DIR, "StoreSequence.java"),
      path.join(REPO_ROOT, "packages/awai-system-bars/android/network/awai/systembars/SystemBars.java"),
      path.join(REPO_ROOT, "packages/awai-system-bars/android/network/awai/systembars/SystemBarAppearance.java"),
      path.join(REPO_ROOT, "packages/awai-webview-privacy/android/network/awai/webview/FormServiceOff.java"),
      // Generated awai_osdk types + runtime used by HostActivity (codex:awaios-polyglot-osdk, #1201)
      ...(readdirSync(OSDK_DIR, { recursive: true }) as string[])
        .filter((name) => name.endsWith(".java"))
        .sort()
        .map((name) => path.join(OSDK_DIR, name)),
    ];
    execFileSync(
      "javac",
      [
        "--release",
        "8",
        "-Xlint:-options",
        "-encoding",
        "UTF-8",
        "-cp",
        `${androidJar}${path.delimiter}${path.join(REPO_ROOT, "android/store/http-libs/webkit-1.14.0-classes.jar")}`,
        "-sourcepath", // what the listed files use is found by itself, so a new class in this package does not break this check
        path.resolve(PLATFORM_DIR, "../../.."),
        "-d",
        outDir,
        ...sharedSources,
      ],
      { stdio: "inherit" },
    );
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
