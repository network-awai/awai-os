// AWAI-4412 / AWAI-3758 / codex:app-store-sync tests for published catalog rebuild, expiry UI,
// Ontology SQL correspondence cross-links, drift detection, live readback, DNS gate,
// and gad auto-sync blueprint.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildSite, renderHtml, repositoryInput, verifyStore } from "./build.mjs";
import {
  AWAI_APP_STORE_SYNC_SCHEMA,
  ITONAMI_CLOUD_SITES_URL,
  evaluatePointerValidity,
  fetchAppStoreSync,
  parseAppStoreSyncPayload,
} from "./correspondence.mts";
import { renderGadStoreSyncBlueprint } from "./gad-auto-sync-blueprint.mts";
import {
  buildDnsCutoverGateAssessment,
  detectStoreDrift,
  extractCarFilePaths,
  runSyncPipeline,
  updateCloudflareTxtRecord,
  verifyLiveSiteReadback,
} from "./sync-from-pointer.mts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

function publishedInput(nowOverride?: number) {
  const base = repositoryInput(root, 0);
  const pointer = JSON.parse(JSON.parse(base.pointerBytes.toString("utf8")).raw);
  return {
    ...base,
    pointer,
    now: nowOverride ?? pointer.issuedAt + 60,
  };
}

test("r118 / pointer seq 9 / key list seq 3 builds 20 verified apps with cross-links and no allowlist-only leaks", async () => {
  const input = publishedInput();
  const { store, files } = await buildSite(input);
  assert.equal(store.sequence, 9);
  assert.equal(store.revision, 118);
  assert.equal(store.apps.length, 20);
  assert.equal(store.trust.mode, "key-list");
  assert.equal(store.trust.sequence, 3);
  assert(store.trust.rootSha256.startsWith("90e7742d"));
  assert(store.trust.catalogKeys[0].startsWith("ff4460bb"));
  assert(store.trust.pointerKeys[0].startsWith("14c0686c"));
  assert.equal(store.pointerExpiresAt, 1800757784);
  assert.equal(store.validity.expiresAtIso, "2027-01-24T02:29:44Z");

  const html = files["index.html"].toString("utf8");
  const manifestText = files["site-manifest.json"].toString("utf8");
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.pointerSequence, 9);
  assert.equal(manifest.catalogRevision, 118);
  assert.equal(manifest.apps.length, 20);
  assert.equal(manifest.pointerExpiresAt, 1800757784);
  assert.equal(manifest.correspondenceSource.schema, AWAI_APP_STORE_SYNC_SCHEMA);
  assert.equal(manifest.correspondenceSource.mode, "deterministic-fallback");
  assert.equal(manifest.correspondenceSource.mappedCount, 3);

  // Header & footer cross-links to itonami.cloud/sites/.
  assert.equal(html.split(`href="${ITONAMI_CLOUD_SITES_URL}"`).length - 1, 2);
  // Verified deterministic cross-links.
  assert(html.includes('href="https://itonami.cloud/app/shirohan/"'));
  assert(html.includes('href="https://itonami.cloud/app/dougaka/"'));
  assert(html.includes("exact-match"));
  assert(html.includes('href="https://itonami.cloud/cloud-itonami/cloud-itonami-isic-7810/"'));
  assert(html.includes("classification-only"));
  const dougaka = manifest.apps.find((a: { id: string }) => a.id === "network.itonami.dougaka");
  assert.deepEqual(dougaka?.itonamiCloud, {
    url: "https://itonami.cloud/app/dougaka/",
    relationType: "exact-match",
  });

  // Unmapped apps carry no itonami.cloud link.
  const yotei = manifest.apps.find((a: { id: string }) => a.id === "network.awai.yotei");
  const deai = manifest.apps.find((a: { id: string }) => a.id === "network.itonami.deai");
  assert.equal(yotei.itonamiCloud, undefined);
  assert.equal(deai.itonamiCloud, undefined);

  // Allowlist-only apps (PR #529) must never be rendered as published apps.
  assert(!html.includes("network.itonami.soudan"));
  assert(!html.includes("network.itonami.bengoshi"));
  assert(!manifestText.includes("network.itonami.soudan"));
  assert(!manifestText.includes("network.itonami.bengoshi"));
});

test("AWAI-4412 expiry states render valid, expiring-soon warning, and fail-closed expired banner", async () => {
  const input = publishedInput();
  const validStore = await verifyStore(input);
  assert.equal(validStore.validity.status, "valid");
  const validHtml = renderHtml(validStore);
  assert(validHtml.includes("署名の有効状態（有効）"));
  assert(validHtml.includes("2027-01-24T02:29:44Z"));
  assert(validHtml.includes("復旧手順（AWAI-4412）"));

  const soonNow = input.pointer.expiresAt - 3 * 86_400;
  const soonStore = await verifyStore({ ...input, now: soonNow });
  assert.equal(soonStore.validity.status, "expiring-soon");
  assert.equal(soonStore.validity.remainingDays, 3);
  const soonHtml = renderHtml(soonStore);
  assert(soonHtml.includes('class="card notice warning"'));
  assert(soonHtml.includes("署名の有効期限が近づいています（残り 3 日）"));

  // verifyStore itself fails closed when expired.
  await assert.rejects(
    verifyStore({ ...input, now: input.pointer.expiresAt }),
    { message: "pointer-expired" },
  );

  // Rendering an already-built snapshot past expiry displays stale fail-closed warning.
  const expiredValidity = evaluatePointerValidity({
    issuedAt: validStore.pointerIssuedAt,
    expiresAt: validStore.pointerExpiresAt,
    catalogExpiresAt: validStore.catalogExpiresAt,
    now: validStore.pointerExpiresAt + 60,
  });
  assert.equal(expiredValidity.status, "expired");
  const expiredHtml = renderHtml({ ...validStore, validity: expiredValidity });
  assert(expiredHtml.includes('class="card notice stale"'));
  assert(expiredHtml.includes("有効期限切れ（fail-closed・再公開が必要です）"));
});

test("drift detection catches stale r109 / seq 3 / 8 apps vs repo r118 / seq 9 / 20 apps", async () => {
  const input = publishedInput();
  const store = await verifyStore(input);
  const repo = {
    pointerSequence: store.sequence,
    pointerIssuedAt: store.pointerIssuedAt,
    pointerExpiresAt: store.pointerExpiresAt,
    catalogRevision: store.revision,
    catalogExpiresAt: store.catalogExpiresAt,
    sourceRevision: store.sourceRevision,
    appsCount: store.apps.length,
    development: store.development,
    trust: store.trust,
  };

  const stale = detectStoreDrift({
    repo,
    live: {
      schema: "awai.store-site.v1",
      pointerSequence: 3,
      catalogRevision: 109,
      sourceRevision: "5095b5c2b3cbe20f46315dd5f03780b8088844c9",
      apps: Array.from({ length: 8 }, (_, i) => ({ id: `app-${i}` })),
    },
    now: input.now,
  });
  assert.equal(stale.needsRepublish, true);
  assert.deepEqual(stale.reasons, [
    "pointer-behind",
    "catalog-behind",
    "app-count-drift",
    "source-revision-drift",
    "trust-mode-drift",
    "live-pointer-expired",
  ]);

  const aligned = detectStoreDrift({
    repo,
    live: {
      schema: "awai.store-site.v1",
      pointerSequence: 9,
      pointerExpiresAt: repo.pointerExpiresAt,
      catalogRevision: 118,
      sourceRevision: repo.sourceRevision,
      apps: store.apps.map((a: { id: string }) => ({ id: a.id })),
      trust: { mode: store.trust.mode, sequence: store.trust.sequence },
    },
    now: input.now,
  });
  assert.equal(aligned.needsRepublish, false);
  assert.deepEqual(aligned.reasons, []);

  const unreachable = detectStoreDrift({ repo, live: null, now: input.now });
  assert.equal(unreachable.needsRepublish, true);
  assert.deepEqual(unreachable.reasons, ["live-manifest-unreachable"]);

  const expiring = detectStoreDrift({
    repo,
    live: {
      schema: "awai.store-site.v1",
      pointerSequence: 9,
      pointerExpiresAt: repo.pointerExpiresAt,
      catalogRevision: 118,
      sourceRevision: repo.sourceRevision,
      apps: store.apps.map((a: { id: string }) => ({ id: a.id })),
      trust: { mode: store.trust.mode, sequence: store.trust.sequence },
    },
    now: repo.pointerExpiresAt - 2 * 86_400,
    warnDays: 7,
  });
  assert.deepEqual(expiring.warningReasons, ["repo-pointer-expiring-soon"]);
});

test("Ontology SQL awai.app-store-sync.v1 parser accepts verified links, skips allowlist-only/bad URLs, and falls back fail-closed", async () => {
  const parsed = parseAppStoreSyncPayload(
    {
      schema: AWAI_APP_STORE_SYNC_SCHEMA,
      entries: [
        {
          app_id: "network.itonami.shirohan",
          itonami_cloud_url: "https://itonami.cloud/app/shirohan/",
          relation_type: "exact-match",
        },
        {
          app_id: "network.itonami.dougaka",
          itonami_cloud_url: "https://itonami.cloud/app/dougaka/",
          relation_type: "exact-match",
        },
        {
          app_id: "network.itonami.hiring",
          itonami_cloud_url: "https://itonami.cloud/cloud-itonami/cloud-itonami-isic-7810/",
          relation_type: "classification-only",
        },
        {
          app_id: "network.itonami.soudan",
          itonami_cloud_url: "https://itonami.cloud/app/soudan/",
          relation_type: "exact-match",
          status: "allowlist-only",
        },
        {
          app_id: "network.itonami.bengoshi",
          itonami_cloud_url: "https://itonami.cloud/app/bengoshi/",
          relation_type: "exact-match",
        },
        {
          app_id: "network.itonami.deai",
          itonami_cloud_url: "https://evil.example/app/deai/?x=1",
          relation_type: "exact-match",
        },
        {
          app_id: "network.awai.yotei",
          itonami_cloud_url: "https://itonami.cloud/app/yotei/?ref=bad",
          relation_type: "exact-match",
        },
      ],
    },
    "https://yataverse.example/app-store-sync.json",
  );
  assert.equal(parsed.mode, "upstream");
  assert.equal(parsed.status, "verified");
  assert.equal(parsed.entries.size, 3);
  assert.equal(parsed.skippedCount, 4);
  assert.deepEqual(parsed.entries.get("network.itonami.dougaka"), {
    appId: "network.itonami.dougaka",
    url: "https://itonami.cloud/app/dougaka/",
    relationType: "exact-match",
    source: "upstream",
  });

  // Unreachable / 500 / malformed / SSRF URLs fall back cleanly without failing Store builds.
  const http500 = await fetchAppStoreSync({
    url: "https://sync.itonami.cloud/app-store-sync.json",
    fetchImpl: async () => new Response("error", { status: 500 }),
  });
  assert.equal(http500.mode, "deterministic-fallback");
  assert.equal(http500.status, "unmeasured");
  assert.equal(http500.fallbackReason, "http-500");

  const badJson = await fetchAppStoreSync({
    url: "https://sync.itonami.cloud/app-store-sync.json",
    fetchImpl: async () => new Response("{not-json", { status: 200 }),
  });
  assert.equal(badJson.mode, "deterministic-fallback");
  assert.equal(badJson.status, "unmeasured");
  assert.equal(badJson.fallbackReason, "invalid-json");

  const ssrf = await fetchAppStoreSync({
    url: "http://169.254.169.254/latest/meta-data/",
    fetchImpl: async () => assert.fail("must not fetch SSRF address"),
  });
  assert.equal(ssrf.mode, "deterministic-fallback");
  assert.equal(ssrf.fallbackReason, "disallowed-url");

  // Core build still succeeds using fallback resolution.
  const { store } = await buildSite({ ...publishedInput(), correspondence: http500 });
  assert.equal(store.apps.length, 20);
  assert.equal(store.correspondenceSource.status, "unmeasured");
});

test("live readback verifies exact r118 bytes, no-transform header, expiry date, and itonami.cloud link", async () => {
  const input = publishedInput();
  const { files } = await buildSite(input);
  const manifest = JSON.parse(files["site-manifest.json"].toString("utf8"));
  const routes: Record<string, [Buffer, string]> = {
    "/": [files["index.html"], "text/html; charset=utf-8"],
    "/index.html": [files["index.html"], "text/html; charset=utf-8"],
    "/style.css": [files["style.css"], "text/css; charset=utf-8"],
    "/logo.png": [files["logo.png"], "image/png"],
    "/site-manifest.json": [files["site-manifest.json"], "application/json; charset=utf-8"],
  };

  const good = await verifyLiveSiteReadback({
    siteUrl: "https://store.itonami.app",
    expectedFiles: files as Record<string, Buffer>,
    expectedManifest: manifest,
    fetchImpl: async (url) => {
      const pathname = new URL(String(url)).pathname;
      const [body, type] = routes[pathname];
      return new Response(new Uint8Array(body), {
        status: 200,
        headers: {
          "content-type": type,
          "cache-control": "public, max-age=300, no-transform",
        },
      });
    },
  });
  assert.equal(good.ok, true);
  assert.equal(good.manifestVerified, true);
  assert.equal(good.expiryDateVisible, true);
  assert.equal(good.itonamiCloudLinkVisible, true);

  const missingNoTransform = await verifyLiveSiteReadback({
    siteUrl: "https://store.itonami.app",
    expectedFiles: files as Record<string, Buffer>,
    expectedManifest: manifest,
    fetchImpl: async (url) => {
      const pathname = new URL(String(url)).pathname;
      const [body, type] = routes[pathname];
      return new Response(new Uint8Array(body), {
        status: 200,
        headers: {
          "content-type": type,
          "cache-control": "public, max-age=300",
        },
      });
    },
  });
  assert.equal(missingNoTransform.ok, false);
  assert(missingNoTransform.checks.every((c) => c.reason === "cache-control-no-transform"));
});

test("DNS cutover gate isolates missing token as requiresOwner and rejects forbidden zones or TTL > 300", () => {
  const validNext = "dnslink=/ipfs/bafybeig2il3xsh5otravyl7pwsy6qy2cxo73gteij6hercxsepxsv4glpy";
  const old = "dnslink=/ipfs/bafybeieevppwzv7b3ifwkvovqlcauibsd5aphnu6koxj37uirs7bce76ai";
  const inv = sha256("inventory");

  const ownerGate = buildDnsCutoverGateAssessment({
    zone: "itonami.app",
    recordName: "_dnslink.store.itonami.app",
    currentDnslink: old,
    nextDnslink: validNext,
    ttlSeconds: 300,
    hasCloudflareToken: false,
    zoneInventorySha256: inv,
    now: 1797438945,
  });
  assert.equal(ownerGate.decision, "requires-owner-gate");
  assert.equal(ownerGate.requiresOwner, true);
  assert.equal(ownerGate.rollbackDnslink, old);
  assert(ownerGate.ownerSingleStep?.includes(validNext));

  const autonomous = buildDnsCutoverGateAssessment({
    zone: "itonami.app",
    recordName: "_dnslink.store.itonami.app",
    currentDnslink: old,
    nextDnslink: validNext,
    ttlSeconds: 300,
    hasCloudflareToken: true,
    zoneInventorySha256: inv,
    now: 1797438945,
  });
  assert.equal(autonomous.decision, "agent-autonomous-execute");
  assert.equal(autonomous.requiresOwner, false);

  const gftd = buildDnsCutoverGateAssessment({
    zone: "example.gftd.ai",
    recordName: "_dnslink.store.example.gftd.ai",
    currentDnslink: old,
    nextDnslink: validNext,
    ttlSeconds: 300,
    hasCloudflareToken: true,
    zoneInventorySha256: inv,
    now: 1797438945,
  });
  assert.equal(gftd.decision, "fail-closed-block");
  assert.equal(gftd.reason, "gftd-zone-forbidden");

  const highTtl = buildDnsCutoverGateAssessment({
    zone: "itonami.app",
    recordName: "_dnslink.store.itonami.app",
    currentDnslink: old,
    nextDnslink: validNext,
    ttlSeconds: 600,
    hasCloudflareToken: true,
    zoneInventorySha256: inv,
    now: 1797438945,
  });
  assert.equal(highTtl.decision, "fail-closed-block");
  assert.equal(highTtl.reason, "ttl-exceeds-300s");
});

test("gad auto-sync blueprint uses Node v22+ .mts entrypoint, cleans /dev/shm, and defines Awai VM CI step", () => {
  const bp = renderGadStoreSyncBlueprint();
  assert.equal(bp.schema, "awai.store-site.auto-sync-blueprint.v1");
  assert(bp.serviceUnitContent.includes("WorkingDirectory=/home/gad/workspaces/awai-os"));
  assert(bp.serviceUnitContent.includes("EnvironmentFile=-%h/.config/awai-store-site-sync.env"));
  assert(bp.serviceUnitContent.includes("ExecStartPre=/usr/bin/git -C /home/gad/workspaces/awai-os fetch --depth 1 origin main"));
  assert(bp.serviceUnitContent.includes("/home/gad/.local/bin/node store/site/sync-from-pointer.mts"));
  assert(!/\.sh\b|\.mjs\b/.test(bp.serviceUnitContent));
  assert(bp.serviceUnitContent.includes("ExecStopPost=/bin/rm -rf /dev/shm/awai-store-site-sync"));
  assert(bp.timerUnitContent.includes("OnCalendar="));
  assert.equal(bp.awaiVmCiStep.id, "store-site");
  assert(bp.awaiVmCiStep.run.includes("sync-from-pointer.test.mts"));
});

test("updateCloudflareTxtRecord supports direct CLOUDFLARE_ZONE_ID without GET /zones", async () => {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const zoneId = "ec18ec8afbbb85f0c0aabaaceeba5890";
  const nextDnslink = "dnslink=/ipfs/bafybeibtxl6vpgazan7qqrxzsmtsgiivmql4ipy2okysqwfk2iqygjmhma";
  const result = await updateCloudflareTxtRecord({
    token: "stub-token-never-logged",
    zone: "itonami.app",
    zoneId,
    recordName: "_dnslink.store.itonami.app",
    nextDnslink,
    ttlSeconds: 300,
    fetchImpl: async (url, init) => {
      calls.push({
        url: String(url),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if ((init?.method ?? "GET") === "GET") {
        return new Response(
          JSON.stringify({
            success: true,
            result: [{ id: "rec-1", name: "_dnslink.store.itonami.app", type: "TXT", content: "dnslink=/ipfs/old", ttl: 300 }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ success: true, result: { id: "rec-1" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.zoneId, zoneId);
  assert.equal(result.recordId, "rec-1");
  assert.equal(calls.length, 2);
  assert(calls[0].url.includes(`/zones/${zoneId}/dns_records?type=TXT&name=_dnslink.store.itonami.app`));
  assert(!calls.some((c) => c.url.includes("/zones?name=")));
  const putBody = JSON.parse(calls[1].body ?? "{}");
  assert.equal(putBody.content, nextDnslink);
  assert.equal(putBody.ttl, 300);
  assert.equal(putBody.proxied, false);
});

test("runSyncPipeline skips publish cleanly when live manifest has no drift", async () => {
  const dir = mkdtempSync(join(tmpdir(), "awai-store-sync-nodrift-"));
  try {
    const input = publishedInput();
    const { files } = await buildSite(input);
    const liveManifest = files["site-manifest.json"].toString("utf8");
    const receipt = await runSyncPipeline({
      root,
      outDir: dir,
      now: input.now,
      publish: true,
      dryRun: false,
      fetchImpl: async () =>
        new Response(liveManifest, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    }) as {
      drift: { needsRepublish: boolean };
      publish: { executed: boolean; skipped?: boolean; reason?: string };
    };
    assert.equal(receipt.drift.needsRepublish, false);
    assert.equal(receipt.publish.executed, false);
    assert.equal(receipt.publish.skipped, true);
    assert.equal(receipt.publish.reason, "no-drift");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("extractCarFilePaths handles yataverse site-pack object entries and rejects malformed entries", () => {
  assert.deepEqual(
    extractCarFilePaths([{ file: "/tmp/site-001.car", roots: ["bafy"], blocks: 5, bytes: 67435 }]),
    ["/tmp/site-001.car"],
  );
  assert.deepEqual(extractCarFilePaths(["/tmp/site-001.car"]), ["/tmp/site-001.car"]);
  assert.throws(() => extractCarFilePaths([{}]), { message: "site-pack-invalid-car-entry" });
});

test("runSyncPipeline dry-run builds r118 output and emits a verified receipt JSON", async () => {
  const dir = mkdtempSync(join(tmpdir(), "awai-store-sync-test-"));
  try {
    const input = publishedInput();
    const receipt = await runSyncPipeline({
      root,
      outDir: dir,
      now: input.now,
      dryRun: true,
      skipLiveCheck: true,
    }) as {
      schema: string;
      dryRun: boolean;
      receiptSha256: string;
      build: { ok: boolean; apps: number; catalogRevision: number; pointerSequence: number };
      verification: { built: { ok: boolean } };
    };
    assert.equal(receipt.schema, "awai.store-sync-receipt.v1");
    assert.equal(receipt.dryRun, true);
    assert(/^[0-9a-f]{64}$/.test(receipt.receiptSha256));
    assert.equal(receipt.build.ok, true);
    assert.equal(receipt.build.pointerSequence, 9);
    assert.equal(receipt.build.catalogRevision, 118);
    assert.equal(receipt.build.apps, 20);
    assert.equal(receipt.verification.built.ok, true);
    assert(readFileSync(join(dir, "index.html"), "utf8").includes("2027-01-24"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
