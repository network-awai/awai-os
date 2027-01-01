// AWAI-4497 Track 2B: Awai OS WebView 157 kiken-saito-delta/v1, DoH/DNS RPZ guard and
// fail-closed physical SIM inventory test suite.
// Zero-.sh / Zero-.mjs — Node 24 native TypeScript (`node --test`).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evaluatePhysicalSimInventory } from "../../../scripts/ci/kiken-saito-sim-inventory.mts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const CONTRACT_PATH = path.join(REPO_ROOT, "docs/contracts/awai-os-kiken-saito-delta-v1-contract.json");
const GOLDEN_DELTA_PATH = path.join(HERE, "golden-kiken-saito-delta-v1.json");
const GOLDEN_SNAPSHOT_PATH = path.join(HERE, "golden-snapshot-v1.json");
const PLATFORM_DIR = path.join(REPO_ROOT, "android/shared/src/network/awai/platform");
const OSDK_DIR = path.join(REPO_ROOT, "android/shared/src/network/awai/osdk");

// Pinned from cloud-itonami/itonami main @ 74161d1 (AWAI-4497, ADR-0024). Re-pin deliberately.
const PINNED_CONTRACT_SHA256 = "0404fe853099a4810bc345e3b6bb70fcb6d6530cd7b09c5eb25bfeb249c9dc9e";
const PINNED_GOLDEN_SHA256 = "e0f8545697d6ca34c4589d142b6a0c71e4963b5f5e59417842ed36311df2fa3f";

const DELTA_JAVA_SOURCES = [
  "KikenSaitoDeltaApplier.java",
  "KikenSaitoDeltaStore.java",
  "KikenSaitoDeltaPuller.java",
  "KikenSaitoRpzPolicy.java",
  "ExcludedHosts.java",
].map((name) => path.join(PLATFORM_DIR, name));

// The single class allowed to open a connection for the pull path (AWAI-4497, kiken-saito-latest/v1).
const HTTPS_FETCHER_SOURCE = path.join(PLATFORM_DIR, "KikenSaitoHttpsFetcher.java");

const PURE_JAVA_SOURCES = [
  "KikenSaitoJson.java",
  "KikenSaitoSnapshot.java",
  "KikenSaitoHantei.java",
  "KikenSaitoKeikokuPage.java",
  "KikenSaitoWebViewGuard.java",
  "SagiBougyoGaibuShokai.java",
  "PrivateHosts.java",
  "AwaiCallScreeningGuard.java",
  "AwaiSmsGuard.java",
  "AwaiApkGuard.java",
  "AwaiAdRegulatorGuard.java",
  "AwaiSocialAccountVerifier.java",
  "AwaiMailGuard.java",
].map((name) => path.join(PLATFORM_DIR, name)).concat(DELTA_JAVA_SOURCES, [HTTPS_FETCHER_SOURCE]);

const REJECTED_COMMERCIAL_FEEDS = [
  "google-safe-browsing",
  "jpnumber-scrape",
  "koodous-commercial",
  "openphish-community",
  "opensanctions-cc-by-nc",
  "spamhaus-dbl",
  "spamhaus-zen",
  "surbl",
  "telnavi-scrape",
  "uribl",
  "virustotal-free-commercial",
  "whoscall-scrape",
];

function sha256Hex(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

function withoutKey<T extends Record<string, unknown>>(obj: T, key: string): Record<string, unknown> {
  const { [key]: _omit, ...rest } = obj;
  return rest;
}

function stripJavaComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

type Golden = {
  validBaseSnapshot: Record<string, unknown> & { snapshotSha256: string };
  validDelta: Record<string, unknown> & { deltaSha256: string; baseSnapshotSha256: string };
  expectedTargetSnapshotSha256: string;
  tamperedDeltaVector: Record<string, unknown> & { deltaSha256: string };
  mismatchedBaseDeltaVector: Record<string, unknown> & { deltaSha256: string; baseSnapshotSha256: string };
  tamperedTargetSha256DeltaVector: Record<string, unknown> & { deltaSha256: string };
  forbiddenFeedDeltaVectors: Record<string, Record<string, unknown> & { deltaSha256: string }>;
  dohRpzGoldenSample: {
    policy: Record<string, unknown> & { policySha256: string; rules: Array<{ host: string }> };
    rpzZoneText: string;
    zoneSha256: string;
  };
};

const golden = JSON.parse(readFileSync(GOLDEN_DELTA_PATH, "utf8")) as Golden;

test("1. Pinned contract and golden vector are byte-identical to cloud-itonami/itonami main", () => {
  assert.equal(sha256Hex(readFileSync(CONTRACT_PATH)), PINNED_CONTRACT_SHA256);
  assert.equal(sha256Hex(readFileSync(GOLDEN_DELTA_PATH)), PINNED_GOLDEN_SHA256);
  const contract = JSON.parse(readFileSync(CONTRACT_PATH, "utf8")) as {
    contractVersion: string;
    deltaSchemaVersion: string;
    rpzPolicySchemaVersion: string;
    extendsContract: string;
    storageInvariant: { allowedPullOrigin: string; r2Used: boolean; b2BackedOnly: boolean };
    failClosedVerificationSteps: string[];
    rejectedCommercialFeeds: string[];
    historicalCorpusNoDirectBlock: string[];
    sharedHostingExcludedFromDnsRpzCount: number;
  };
  assert.equal(contract.contractVersion, "awai-os-kiken-saito-delta/v1");
  assert.equal(contract.deltaSchemaVersion, "kiken-saito-delta/v1");
  assert.equal(contract.rpzPolicySchemaVersion, "doh-rpz-policy/v1");
  assert.equal(contract.extendsContract, "awai-os-webview157-kiken-saito/v1");
  assert.equal(contract.storageInvariant.allowedPullOrigin, "https://yataverse.com");
  assert.equal(contract.storageInvariant.r2Used, false);
  assert.equal(contract.storageInvariant.b2BackedOnly, true);
  assert.equal(contract.failClosedVerificationSteps.length, 5);
  assert.deepEqual([...contract.rejectedCommercialFeeds].sort(), REJECTED_COMMERCIAL_FEEDS);
  assert.deepEqual(contract.historicalCorpusNoDirectBlock, ["jpcert-phishurl-list"]);
  assert.equal(contract.sharedHostingExcludedFromDnsRpzCount, 33);

  // Java constants mirror the contract
  const snapshotJava = readFileSync(path.join(PLATFORM_DIR, "KikenSaitoSnapshot.java"), "utf8");
  for (const feed of REJECTED_COMMERCIAL_FEEDS) {
    assert.ok(snapshotJava.includes(`"${feed}"`), `KikenSaitoSnapshot.java must list ${feed}`);
  }
  const storeJava = readFileSync(path.join(PLATFORM_DIR, "KikenSaitoDeltaStore.java"), "utf8");
  assert.ok(storeJava.includes('ALLOWED_PULL_ORIGIN = "https://yataverse.com"'));
});

test("2. Golden vectors self-verify in Node (snapshot, delta and RPZ SHA-256)", () => {
  const base = golden.validBaseSnapshot;
  assert.equal(sha256Hex(JSON.stringify(withoutKey(base, "snapshotSha256"))), base.snapshotSha256);
  const d = golden.validDelta;
  assert.equal(sha256Hex(JSON.stringify(withoutKey(d, "deltaSha256"))), d.deltaSha256);
  assert.equal(d.baseSnapshotSha256, base.snapshotSha256);
  assert.notEqual(
    sha256Hex(JSON.stringify(withoutKey(golden.tamperedDeltaVector, "deltaSha256"))),
    golden.tamperedDeltaVector.deltaSha256,
  );
  assert.notEqual(golden.mismatchedBaseDeltaVector.baseSnapshotSha256, base.snapshotSha256);
  for (const [feed, vec] of Object.entries(golden.forbiddenFeedDeltaVectors)) {
    assert.equal(sha256Hex(JSON.stringify(withoutKey(vec, "deltaSha256"))), vec.deltaSha256, feed);
  }
  const rpz = golden.dohRpzGoldenSample;
  assert.equal(sha256Hex(JSON.stringify(withoutKey(rpz.policy, "policySha256"))), rpz.policy.policySha256);
  assert.equal(sha256Hex(rpz.rpzZoneText), rpz.zoneSha256);
});

test("3. Zero-egress static audit on kiken-saito-delta/v1 Java sources", () => {
  const prohibited: Array<{ label: string; regex: RegExp }> = [
    { label: "HttpURLConnection", regex: /\bHttpURLConnection\b/ },
    { label: "HttpsURLConnection", regex: /\bHttpsURLConnection\b/ },
    { label: "OkHttpClient", regex: /\bOkHttpClient\b/ },
    { label: "InetAddress", regex: /\bInetAddress\b/ },
    { label: "Socket", regex: /\bSocket\b/ },
    { label: "java.net.URL", regex: /\bjava\.net\.URL\b/ },
    { label: "new URL(", regex: /\bnew\s+URL\s*\(/ },
    { label: "openConnection", regex: /\bopenConnection\s*\(/ },
    { label: "openStream", regex: /\bopenStream\s*\(/ },
    { label: "DnsResolver", regex: /\bDnsResolver\b/ },
  ];
  for (const file of DELTA_JAVA_SOURCES) {
    const code = stripJavaComments(readFileSync(file, "utf8"));
    for (const { label, regex } of prohibited) {
      assert.ok(!regex.test(code), `Zero-egress violation: '${label}' in ${path.relative(REPO_ROOT, file)}`);
    }
    assert.ok(!/gftd/i.test(code), "excluded names are kept as hashes only");
    assert.ok(!/\b8788\b/.test(code), "port 8788 must not be referenced");
  }
});

test("4. Compile Java 8 and run KikenSaitoDeltaGuardTest + KikenSaitoGuardTest + SagiBougyoV2GuardTest with TS<->Java parity", () => {
  const outDir = mkdtempSync(path.join(os.tmpdir(), "kiken-saito-delta-jvm-"));
  try {
    execFileSync(
      "javac",
      [
        "--release", "8", "-Xlint:-options", "-encoding", "UTF-8", "-d", outDir,
        ...PURE_JAVA_SOURCES,
        path.join(HERE, "KikenSaitoDeltaGuardTest.java"),
        path.join(HERE, "KikenSaitoGuardTest.java"),
        path.join(HERE, "SagiBougyoV2GuardTest.java"),
      ],
      { stdio: "inherit" },
    );

    const deltaOut = execFileSync(
      "java",
      ["-cp", outDir, "network.awai.platform.KikenSaitoDeltaGuardTest", GOLDEN_DELTA_PATH],
      { encoding: "utf8" },
    );
    process.stdout.write(deltaOut);
    const summary = /KikenSaitoDeltaGuardTest: (\d+) passed, (\d+) failed/.exec(deltaOut);
    assert.ok(summary, "Java delta suite must print a summary");
    assert.equal(Number(summary[2]), 0, "Java delta suite must have zero failures");
    assert.ok(Number(summary[1]) >= 100, "Java delta suite must run at least 100 checks");
    const required = [
      "PASS golden delta: base -> delta -> target SHA-256 parity",
      "PASS step 1: tampered base snapshot",
      "PASS step 2: mismatchedBaseDeltaVector",
      "PASS step 3: tamperedDeltaVector",
      "PASS step 4: golden forbidden vector opensanctions-cc-by-nc",
      "PASS step 4: golden forbidden vector jpcert-phishurl-list",
      "PASS step 4: re-hashed activeFeeds injection of opensanctions-cc-by-nc",
      "PASS step 5: tamperedTargetSha256DeltaVector",
      "PASS origin guard refuses 'https://yataverse.com.evil.example/delta-v1.json' and leaves snapshot untouched",
      "PASS origin guard refuses 'http://yataverse.com/kiken-saito/delta-v1.json' and leaves snapshot untouched",
      "PASS RPZ: zoneSha256 parity with golden",
      "PASS RPZ: 66 shared-hosting candidates compile to zero rules",
      "PASS RPZ evaluate: shared-hosting apex and subdomains never blocked: github.io",
      "PASS RPZ evaluate: shared-hosting apex and subdomains never blocked: bit.ly",
    ];
    for (const r of REJECTED_COMMERCIAL_FEEDS) {
      required.push(`PASS step 4: re-hashed activeFeeds injection of ${r}`);
    }
    for (const line of required) {
      assert.ok(deltaOut.includes(line), `missing Java check: ${line}`);
    }

    execFileSync("java", ["-cp", outDir, "network.awai.platform.KikenSaitoGuardTest", GOLDEN_SNAPSHOT_PATH], {
      stdio: "inherit",
    });
    execFileSync("java", ["-cp", outDir, "network.awai.platform.SagiBougyoV2GuardTest", GOLDEN_SNAPSHOT_PATH], {
      stdio: "inherit",
    });

    const parity = JSON.parse(
      execFileSync(
        "java",
        ["-cp", outDir, "network.awai.platform.KikenSaitoDeltaGuardTest", GOLDEN_DELTA_PATH, "--dump-parity-json"],
        { encoding: "utf8" },
      ),
    ) as {
      baseSnapshotSha256: string;
      deltaSha256: string;
      targetSnapshotSha256: string;
      targetSnapshotJson: string;
      rpzPolicySha256: string;
      rpzZoneSha256: string;
      rpzZoneText: string;
    };
    assert.equal(parity.baseSnapshotSha256, golden.validBaseSnapshot.snapshotSha256);
    assert.equal(parity.deltaSha256, golden.validDelta.deltaSha256);
    assert.equal(parity.targetSnapshotSha256, golden.expectedTargetSnapshotSha256);
    const target = JSON.parse(parity.targetSnapshotJson) as Record<string, unknown> & { snapshotSha256: string };
    assert.equal(sha256Hex(JSON.stringify(withoutKey(target, "snapshotSha256"))), golden.expectedTargetSnapshotSha256);
    assert.equal(target.snapshotSha256, golden.expectedTargetSnapshotSha256);
    assert.equal(parity.rpzPolicySha256, golden.dohRpzGoldenSample.policy.policySha256);
    assert.equal(parity.rpzZoneSha256, golden.dohRpzGoldenSample.zoneSha256);
    assert.equal(parity.rpzZoneText, golden.dohRpzGoldenSample.rpzZoneText);
    const apexes = (golden.validBaseSnapshot.sharedHostingApexes as string[]) ?? [];
    for (const rule of golden.dohRpzGoldenSample.policy.rules) {
      assert.ok(!apexes.some((a) => rule.host === a || rule.host.endsWith(`.${a}`)), `shared host in RPZ: ${rule.host}`);
    }
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

// Observed read-only on gad (2026-12-16, `adb devices -l`); the TLS-paired serial is redacted.
const OBSERVED_GAD_ADB_DEVICES = [
  "List of devices attached",
  "127.0.0.1:6520         device product:aosp_cf_x86_64_only_phone model:Cuttlefish_x86_64_phone_64_bit_only device:vsoc_x86_64_only transport_id:18",
  "adb-REDACTED._adb-tls-connect._tcp device product:lineage_Generic_x86_64_awai_ab model:MQ device:Generic_x86_64 transport_id:17",
  "",
].join("\n");

test("5. Physical SIM handset inventory evaluation fails closed on the observed gad fleet", () => {
  const observed = evaluatePhysicalSimInventory({
    adbDevicesOutput: OBSERVED_GAD_ADB_DEVICES,
    props: {
      "127.0.0.1:6520": { hardware: "cutf_cvm", simState: "LOADED", abi: "x86_64" },
      "adb-REDACTED._adb-tls-connect._tcp": { hardware: "generic", simState: "", abi: "x86_64" },
    },
    inventory: [],
  });
  assert.equal(observed.devicesSeen, 2);
  assert.equal(observed.accepted, false);
  assert.equal(observed.requiresOwner, true);
  assert.equal(observed.physicalSimHandsetsAccepted, 0);
  const cf = observed.verdicts.find((v) => v.serial === "127.0.0.1:6520")!;
  assert.equal(cf.virtual, true, "Cuttlefish's emulated SIM is not a physical SIM");

  assert.equal(evaluatePhysicalSimInventory({ adbDevicesOutput: "" }).requiresOwner, true);
  assert.equal(evaluatePhysicalSimInventory({ adbDevicesOutput: "garbage" }).accepted, false);

  // A real handset with a SIM but missing from the inventory still fails closed.
  const handset = "List of devices attached\nR5CT000TEST device product:handset model:Phone device:phone transport_id:3\n";
  const props = { R5CT000TEST: { hardware: "qcom", simState: "LOADED", abi: "arm64-v8a", imageSha256: "a".repeat(64) } };
  assert.equal(evaluatePhysicalSimInventory({ adbDevicesOutput: handset, props }).accepted, false);
  // Inventory mismatch (image hash) fails closed.
  assert.equal(
    evaluatePhysicalSimInventory({
      adbDevicesOutput: handset,
      props,
      inventory: [{ serial: "R5CT000TEST", abi: "arm64-v8a", imageSha256: "b".repeat(64), physicalSim: true }],
    }).accepted,
    false,
  );
  // Only a fully inventoried physical handset is accepted (synthetic positive control).
  const ok = evaluatePhysicalSimInventory({
    adbDevicesOutput: handset,
    props,
    inventory: [{ serial: "R5CT000TEST", abi: "arm64-v8a", imageSha256: "a".repeat(64), physicalSim: true }],
  });
  assert.equal(ok.accepted, true);
  assert.equal(ok.requiresOwner, false);
});

test("6. Android API 37 Java 8 compile check with kiken-saito-delta/v1 wired into HostActivity", (t) => {
  const sdkRoot =
    process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? path.join(os.homedir(), "Library/Android/sdk");
  const androidJar = [
    path.join(sdkRoot, "platforms/android-37.0/android.jar"),
    path.join(sdkRoot, "platforms/android-36/android.jar"),
    path.join(sdkRoot, "platforms/android-35/android.jar"),
  ].find((p) => existsSync(p));
  if (!androidJar) {
    t.skip("Android SDK android.jar not installed in this runner; pure JVM suite already verified.");
    return;
  }
  const hostActivity = readFileSync(path.join(PLATFORM_DIR, "HostActivity.java"), "utf8");
  assert.ok(hostActivity.includes("applyPendingLocalDelta()"), "HostActivity must apply pending deltas fail-closed");

  const outDir = mkdtempSync(path.join(os.tmpdir(), "kiken-saito-delta-android-"));
  try {
    const sources = [
      ...PURE_JAVA_SOURCES,
      ...[
        "KikenSaitoWebViewKanshi.java",
        "AwaiCallScreeningService.java",
        "AwaiApkPreInstallHook.java",
        "HostActivity.java",
        "HomeObjects.java",
        "Integrity.java",
        "KeyList.java",
        "LatestPointer.java",
        "OnlinePins.java",
        "StorageProfile.java",
        "StoreTrust.java",
        "Strings.java",
        "UpdateApprovalRecord.java",
        "UpdateHttpTransport.java",
        "UpdatePolicy.java",
        "AndroidUpdateFacts.java",
        "AutoInstall.java",
        "AutoUpdateJob.java",
        "AutoUpdateRun.java",
        "AutoUpdater.java",
        "Catalog.java",
        "InstallReceiver.java",
        "AccountGate.java",
        "AgeClasses.java",
        "LaunchRule.java",
        "StoreEntitlementVerifier.java",
        "ScreenProvider.java",
        "ScreenVisibility.java",
        "SessionLaunch.java",
        "SessionPublishers.java",
        "StorePagesProvider.java",
        "StoreScrollReview.java",
        "StoreSequence.java",
      ].map((name) => path.join(PLATFORM_DIR, name)),
      path.join(REPO_ROOT, "packages/awai-system-bars/android/network/awai/systembars/SystemBars.java"),
      path.join(REPO_ROOT, "packages/awai-system-bars/android/network/awai/systembars/SystemBarAppearance.java"),
      path.join(REPO_ROOT, "packages/awai-webview-privacy/android/network/awai/webview/FormServiceOff.java"),
      ...(readdirSync(OSDK_DIR, { recursive: true }) as string[])
        .filter((name) => name.endsWith(".java"))
        .sort()
        .map((name) => path.join(OSDK_DIR, name)),
    ];
    execFileSync(
      "javac",
      // what the listed files use is found by itself, so a new class in this package does not break this check
      ["--release", "8", "-Xlint:-options", "-encoding", "UTF-8", "-cp", `${androidJar}${path.delimiter}${path.join(REPO_ROOT, "android/store/http-libs/webkit-1.14.0-classes.jar")}`, "-sourcepath", path.resolve(PLATFORM_DIR, "../../.."), "-d", outDir, ...sources],
      { stdio: "inherit" },
    );
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("7. kiken-saito-latest/v1 pull: pointer -> /ipfs/<deltaCid> -> five-step verified apply, fail-closed", () => {
  // The fetcher is the only egress, and only to https://yataverse.com with the guard before connecting.
  const fetcher = stripJavaComments(readFileSync(HTTPS_FETCHER_SOURCE, "utf8"));
  const guard = fetcher.indexOf("KikenSaitoDeltaStore.requireAllowedPullOrigin(url)");
  const connect = fetcher.indexOf("openConnection(");
  assert.ok(guard >= 0 && connect > guard, "origin guard must run before openConnection");
  assert.ok(fetcher.includes("setInstanceFollowRedirects(false)"), "redirects must not be followed");
  assert.ok(fetcher.includes("setUseCaches(false)"));
  assert.ok(/status != 200/.test(fetcher), "only HTTP 200 is accepted");
  assert.ok(!/https?:\/\/(?!yataverse\.com)[a-z]/i.test(fetcher), "no other host in the fetcher");
  assert.ok(!/setRequestProperty\("(authorization|cookie)"/i.test(fetcher), "no credentials sent");
  assert.ok(!/\b8788\b/.test(fetcher) && !/gftd\./.test(fetcher));

  const puller = readFileSync(path.join(PLATFORM_DIR, "KikenSaitoDeltaPuller.java"), "utf8");
  assert.ok(puller.includes('LATEST_PATH = "/ontology/v2/kiken-saito/latest"'));
  assert.ok(puller.includes("store.applyPulledDelta(url, deltaJson)"), "pull must reuse the store's verified apply");
  // Bootstrap: the base snapshot is verified (CID, canonical hash, commercial license, pointer base)
  // before the store's atomic admit writes it.
  const verifyAt = puller.indexOf("KikenSaitoSnapshot.parseAndVerify(json)");
  const admitAt = puller.indexOf("store.admitPulledSnapshot(url, json)");
  assert.ok(verifyAt >= 0 && admitAt > verifyAt, "base snapshot must be verified before it is admitted");
  assert.ok(puller.indexOf("BASE_SNAPSHOT_CID_MISMATCH") < admitAt, "CID check precedes the admit");
  assert.ok(puller.indexOf("BASE_SNAPSHOT_POINTER_MISMATCH") < admitAt, "pointer base check precedes the admit");
  assert.ok(puller.includes("fetcher.get(url, KikenSaitoSnapshot.MAX_SNAPSHOT_BYTES)"), "base snapshot read is bounded");

  const hostActivity = readFileSync(path.join(PLATFORM_DIR, "HostActivity.java"), "utf8");
  assert.ok(hostActivity.includes("applyPendingLocalDelta()"), "the local pending path stays");
  assert.ok(hostActivity.includes("KikenSaitoDeltaPuller.pull(new KikenSaitoDeltaStore(filesDir), new KikenSaitoHttpsFetcher())"));
  assert.ok(hostActivity.includes("android.Manifest.permission.INTERNET"), "pull only in apps that hold INTERNET");
  assert.ok(hostActivity.includes("HogoEgressMode.LOCAL_ONLY) return;"), "no pull in local-only egress mode");
  // AWAI-4687: nobody was asked before the request went out. Off is the default, and it is read before a schedule
  // exists and again before each request.
  assert.ok(hostActivity.includes("getBoolean(THREAT_LIST_UPDATES_PREF, false)"), "updates are off until the person turns them on");
  assert.ok(hostActivity.includes("if (kikenSaitoPuller != null || !threatListUpdates()) return;"), "no schedule while updates are off");
  const run = hostActivity.slice(hostActivity.indexOf("kikenSaitoPuller.scheduleWithFixedDelay"));
  assert.ok(run.indexOf("if (!threatListUpdates()) return;") > 0 && run.indexOf("if (!threatListUpdates()) return;") < run.indexOf("KikenSaitoDeltaPuller.pull("), "no request while updates are off");

  const outDir = mkdtempSync(path.join(os.tmpdir(), "kiken-saito-pull-jvm-"));
  try {
    execFileSync(
      "javac",
      [
        "--release", "8", "-Xlint:-options", "-encoding", "UTF-8", "-d", outDir,
        ...PURE_JAVA_SOURCES,
        path.join(HERE, "KikenSaitoDeltaPullTest.java"),
      ],
      { stdio: "inherit" },
    );
    const out = execFileSync(
      "java",
      ["-cp", outDir, "network.awai.platform.KikenSaitoDeltaPullTest", GOLDEN_DELTA_PATH],
      { encoding: "utf8" },
    );
    process.stdout.write(out);
    const summary = /KikenSaitoDeltaPullTest: (\d+) passed, (\d+) failed/.exec(out);
    assert.ok(summary, "Java pull suite must print a summary");
    assert.equal(Number(summary[2]), 0, "Java pull suite must have zero failures");
    assert.ok(Number(summary[1]) >= 30, "Java pull suite must run at least 30 checks");
    for (const line of [
      "PASS pull applies the pointer's delta",
      "PASS second pull is UP_TO_DATE and fetches only the pointer",
      "PASS bootstrap: a device without a snapshot ends APPLIED and bootstrapped",
      "PASS bootstrap: base bytes not matching the CID are BASE_SNAPSHOT_CID_MISMATCH",
      "PASS bootstrap: a non-commercial snapshot is refused",
      "PASS bootstrap: a snapshot with a commercially rejected feed is refused",
      "PASS corrupt active file + failed bootstrap: file kept as it was",
      "PASS pointer from another base is BASE_MISMATCH without fetching the delta",
      "PASS offline pointer fetch is FETCH_FAILED",
      "PASS pointer refused: POINTER_R2_USED (r2Used)",
      "PASS pointer refused: POINTER_NOT_B2 (storageBackend)",
      "PASS delta bytes not matching the CID are DELTA_CID_MISMATCH",
      "PASS tampered delta (consistent pointer and CID) is rejected by step 3",
      "PASS forbidden-feed delta (consistent pointer and CID) is rejected by step 4",
      "PASS HTTPS fetcher refuses 'https://yataverse.com.evil.example/ontology/v2/kiken-saito/latest' before connecting",
    ]) {
      assert.ok(out.includes(line), `missing Java check: ${line}`);
    }
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
