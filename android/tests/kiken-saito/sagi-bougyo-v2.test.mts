// AWAI-4453 Phase 2B: Awai OS 6-Domain Sagi-Bougyo v2 Guard contract, SSRF, zero-PII,
// license governance, JSON schema & Android API 37 compile parity test suite.
// Zero-.sh / Zero-.mjs — Node 24+ native TypeScript (`node --test`).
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
const CONTRACT_V2_PATH = path.join(
  REPO_ROOT,
  "docs/contracts/awai-os-sagi-bougyo-v2-contract.json",
);
const GOLDEN_SNAPSHOT_PATH = path.join(HERE, "golden-snapshot-v1.json");
const PLATFORM_DIR = path.join(REPO_ROOT, "android/shared/src/network/awai/platform");
const OSDK_DIR = path.join(REPO_ROOT, "android/shared/src/network/awai/osdk");

const PURE_JAVA_V1_SOURCES = [
  "KikenSaitoJson.java",
  "KikenSaitoSnapshot.java",
  "KikenSaitoHantei.java",
  "KikenSaitoKeikokuPage.java",
  "KikenSaitoWebViewGuard.java",
  // AWAI-4497 kiken-saito-delta/v1 (referenced by KikenSaitoWebViewGuard / HostActivity)
  "KikenSaitoDeltaApplier.java",
  "KikenSaitoDeltaStore.java",
  "KikenSaitoDeltaPuller.java",
  "KikenSaitoHttpsFetcher.java",
  "KikenSaitoRpzPolicy.java",
  "ExcludedHosts.java",
  "PrivateHosts.java",
].map((name) => path.join(PLATFORM_DIR, name));

const PURE_JAVA_V2_GUARD_SOURCES = [
  "AwaiCallScreeningGuard.java",
  "AwaiSmsGuard.java",
  "AwaiApkGuard.java",
  "AwaiAdRegulatorGuard.java",
  "AwaiSocialAccountVerifier.java",
  "AwaiMailGuard.java",
].map((name) => path.join(PLATFORM_DIR, name));

const PURE_JAVA_V2_ALL_SOURCES = [
  ...PURE_JAVA_V1_SOURCES,
  path.join(PLATFORM_DIR, "SagiBougyoGaibuShokai.java"),
  ...PURE_JAVA_V2_GUARD_SOURCES,
];

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function stripJavaComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
}

test("1. Pinned Phase 2A contract (awai-os-sagi-bougyo/v2) satisfies all governance invariants", () => {
  const contract = JSON.parse(readFileSync(CONTRACT_V2_PATH, "utf8")) as {
    contractVersion: string;
    schemaVersion: string;
    extendsContract: string;
    targetRepo: string;
    executionPlane: string;
    egressGovernance: {
      defaultEgressMode: string;
      localOnlyZeroOutboundGuaranteed: boolean;
      ssrfFailClosedRules: { httpsOnly: boolean; blockedPorts: number[]; blockedDomains: string[] };
      zeroPiiInvariants: { fullTextBytesHeld: number; piiExcluded: boolean; adr0093ZeroSecrets: boolean };
      reviewedEndpoints: Array<{ endpointId: string; endpointUrl: string }>;
    };
    licenseGovernance: {
      deploymentMode: string;
      rejectedInCommercialMode: string[];
      scrapingProhibitedAlwaysRejected: string[];
      disabledPaidOptInSlots: string[];
      caaFsaNoNaiveCompanyNameBlock: boolean;
    };
    uiRequirements: {
      nonDefamatoryJapaneseWording: boolean;
      primaryRecommendedActionJa: string;
      mustExposeEgressModeToggle: boolean;
      mustExposeGaibuShokaiReceiptDrawer: boolean;
    };
  };

  assert.equal(contract.contractVersion, "awai-os-sagi-bougyo/v2");
  assert.equal(contract.schemaVersion, "sagi-bougyo-hantei/v2");
  assert.equal(contract.extendsContract, "awai-os-webview157-kiken-saito/v1");
  assert.equal(contract.targetRepo, "network-awai/awai-os");
  assert.equal(contract.executionPlane, "awai-vm-android");
  assert.equal(contract.egressGovernance.defaultEgressMode, "reviewed-hybrid");
  assert.equal(contract.egressGovernance.localOnlyZeroOutboundGuaranteed, true);
  assert.equal(contract.egressGovernance.ssrfFailClosedRules.httpsOnly, true);
  assert.ok(contract.egressGovernance.ssrfFailClosedRules.blockedPorts.includes(8788));
  assert.ok(contract.egressGovernance.ssrfFailClosedRules.blockedDomains.includes("*.gftd.*"));
  assert.equal(contract.egressGovernance.zeroPiiInvariants.fullTextBytesHeld, 0);
  assert.equal(contract.egressGovernance.zeroPiiInvariants.piiExcluded, true);
  assert.equal(contract.egressGovernance.zeroPiiInvariants.adr0093ZeroSecrets, true);
  assert.equal(contract.egressGovernance.reviewedEndpoints.length, 8);
  assert.equal(contract.licenseGovernance.deploymentMode, "commercial");
  assert.equal(contract.licenseGovernance.rejectedInCommercialMode.length, 11);
  assert.equal(contract.licenseGovernance.scrapingProhibitedAlwaysRejected.length, 3);
  assert.equal(contract.licenseGovernance.disabledPaidOptInSlots.length, 3);
  assert.equal(contract.licenseGovernance.caaFsaNoNaiveCompanyNameBlock, true);
  assert.equal(contract.uiRequirements.nonDefamatoryJapaneseWording, true);
  assert.equal(contract.uiRequirements.primaryRecommendedActionJa, "安全な画面に戻る");
  assert.equal(contract.uiRequirements.mustExposeEgressModeToggle, true);
  assert.equal(contract.uiRequirements.mustExposeGaibuShokaiReceiptDrawer, true);
});

test("2. Negative static egress audit: 6 domain guards must route ALL external calls exclusively through SagiBougyoGaibuShokai", () => {
  const prohibitedDirectNetApis: Array<{ label: string; regex: RegExp }> = [
    { label: "HttpURLConnection", regex: /\bHttpURLConnection\b/ },
    { label: "HttpsURLConnection", regex: /\bHttpsURLConnection\b/ },
    { label: "OkHttpClient", regex: /\bOkHttpClient\b/ },
    { label: "InetAddress", regex: /\bInetAddress\b/ },
    { label: "java.net.Socket", regex: /\bjava\.net\.Socket\b/ },
    { label: "java.net.URL", regex: /\bjava\.net\.URL\b/ },
    { label: "openConnection", regex: /\bopenConnection\s*\(/ },
  ];

  for (const filePath of PURE_JAVA_V2_GUARD_SOURCES) {
    const code = stripJavaComments(readFileSync(filePath, "utf8"));
    for (const { label, regex } of prohibitedDirectNetApis) {
      assert.ok(
        !regex.test(code),
        `Direct network API '${label}' prohibited in ${path.relative(REPO_ROOT, filePath)} (must go through SagiBougyoGaibuShokai)`,
      );
    }
  }
});

test("3. Compile Java 8 6-domain stack, run SagiBougyoV2GuardTest, and verify Phase 2A hash/schema parity", () => {
  const outDir = mkdtempSync(path.join(os.tmpdir(), "sagi-bougyo-v2-jvm-"));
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
        ...PURE_JAVA_V2_ALL_SOURCES,
        path.join(HERE, "SagiBougyoV2GuardTest.java"),
      ],
      { stdio: "inherit" },
    );

    // Run full JVM 6-domain + SSRF + zero-PII + license + timeout fallback suite
    execFileSync(
      "java",
      ["-cp", outDir, "network.awai.platform.SagiBougyoV2GuardTest", GOLDEN_SNAPSHOT_PATH],
      { stdio: "inherit" },
    );

    // Cross-verify Java k-anonymity prefixes, indicator digests & hanteiV2 / gaibuShokaiReceiptV2 JSON schemas
    const parityRaw = execFileSync(
      "java",
      [
        "-cp",
        outDir,
        "network.awai.platform.SagiBougyoV2GuardTest",
        GOLDEN_SNAPSHOT_PATH,
        "--dump-parity-json",
      ],
      { encoding: "utf8" },
    );
    const parity = JSON.parse(parityRaw) as {
      kAnonPrefixPolice: string;
      kAnonPrefix050: string;
      serializedSha256Digest: string;
      sampleHanteiResults: Array<Record<string, unknown>>;
    };

    assert.equal(parity.kAnonPrefixPolice, sha256Hex("+18005550110").slice(0, 8));
    assert.equal(parity.kAnonPrefix050, sha256Hex("+815099990001").slice(0, 8));
    const expectedShaCanonical = JSON.stringify({
      kind: "sha256-hash",
      sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    assert.equal(parity.serializedSha256Digest, `sha256:${sha256Hex(expectedShaCanonical)}`);

    const contract = JSON.parse(readFileSync(CONTRACT_V2_PATH, "utf8")) as {
      jsonSchemas: {
        hanteiV2: { required: string[]; properties: { domain: { enum: string[] }; hanteiCid: { pattern: string } } };
        gaibuShokaiReceiptV2: {
          required: string[];
          properties: { indicatorDigest: { pattern: string }; receiptCid: { pattern: string }; kekkaJotai: { enum: string[] } };
        };
      };
    };

    const hanteiRequired = contract.jsonSchemas.hanteiV2.required;
    const validDomains = new Set(contract.jsonSchemas.hanteiV2.properties.domain.enum);
    const cidRegex = new RegExp(contract.jsonSchemas.hanteiV2.properties.hanteiCid.pattern);
    const receiptRequired = contract.jsonSchemas.gaibuShokaiReceiptV2.required;
    const indDigestRegex = new RegExp(contract.jsonSchemas.gaibuShokaiReceiptV2.properties.indicatorDigest.pattern);
    const receiptCidRegex = new RegExp(contract.jsonSchemas.gaibuShokaiReceiptV2.properties.receiptCid.pattern);
    const validStatuses = new Set(contract.jsonSchemas.gaibuShokaiReceiptV2.properties.kekkaJotai.enum);

    assert.equal(parity.sampleHanteiResults.length, 6, "Must validate all 6 domains");
    const seenDomains = new Set<string>();
    for (const sample of parity.sampleHanteiResults) {
      for (const reqField of hanteiRequired) {
        assert.ok(reqField in sample, `Missing required hanteiV2 field '${reqField}'`);
      }
      assert.ok(validDomains.has(String(sample.domain)), `Invalid domain '${String(sample.domain)}'`);
      seenDomains.add(String(sample.domain));
      assert.equal(sample.fullTextBytesHeld, 0);
      assert.equal(sample.piiExcluded, true);
      assert.match(String(sample.hanteiCid), cidRegex);

      const receipts = sample.externalReceipts as Array<Record<string, unknown>>;
      assert.ok(Array.isArray(receipts));
      for (const rec of receipts) {
        for (const reqField of receiptRequired) {
          assert.ok(reqField in rec, `Missing required gaibuShokaiReceiptV2 field '${reqField}'`);
        }
        assert.equal(rec.fullTextBytesHeld, 0);
        assert.equal(rec.piiExcluded, true);
        assert.equal(rec.proposalOnly, true);
        assert.match(String(rec.indicatorDigest), indDigestRegex);
        assert.match(String(rec.receiptCid), receiptCidRegex);
        assert.ok(validStatuses.has(String(rec.kekkaJotai)), `Invalid kekkaJotai '${String(rec.kekkaJotai)}'`);
      }
    }
    assert.equal(seenDomains.size, 6, "All 6 distinct sagi-bougyo domains must be covered");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("4. Android API 37 Java 8 compile check for CallScreeningService, ApkPreInstallHook, WebViewKanshi & HostActivity", (t) => {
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

  const outDir = mkdtempSync(path.join(os.tmpdir(), "sagi-bougyo-v2-android-"));
  try {
    const androidSources = [
      ...PURE_JAVA_V2_ALL_SOURCES,
      path.join(PLATFORM_DIR, "KikenSaitoWebViewKanshi.java"),
      path.join(PLATFORM_DIR, "AwaiCallScreeningService.java"),
      path.join(PLATFORM_DIR, "AwaiApkPreInstallHook.java"),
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
        ...androidSources,
      ],
      { stdio: "inherit" },
    );
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
