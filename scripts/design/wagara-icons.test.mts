import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  ALLOWED_NEW_SVG_HEX,
  APP_ICONS_DIR,
  APP_INVENTORY,
  MANIFEST_PATH,
  OVERLAYS_ROOT,
  REPO_ROOT,
  REUSED_GROUND_HEX,
  RRO_INDEX_PATH,
  RRO_MK_PATH,
  buildOutputs,
  renderContactSheetHtml,
} from "./generate-wagara-icons.mts";

const EXISTING_14_SVGS = [
  "app.aozora.awai.preview.svg",
  "itonami.svg",
  "network.awai.deai.dev.debug.svg",
  "network.awai.drive.svg",
  "network.awai.physai.svg",
  "network.awai.suji.svg",
  "network.itonami.dougaka.preview.svg",
  "network.itonami.hiring.svg",
  "network.itonami.kaisha.svg",
  "network.itonami.ongakuka.preview.svg",
  "network.itonami.registry.assoc.svg",
  "network.itonami.shakai.svg",
  "network.itonami.yataverse.preview.svg",
  "network.itonami.yotei.svg",
] as const;

const REUSED_4_SVGS = new Set([
  "itonami.svg",
  "network.itonami.yotei.svg",
  "network.awai.drive.svg",
  "network.itonami.dougaka.preview.svg",
]);

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Minimal strict XML tag-balance & forbidden-construct checker (no external deps). */
function assertWellFormedXml(xml: string, label: string): void {
  const stripped = xml
    .replace(/<\?xml[^?]*\?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  assert.ok(!/<!DOCTYPE|<!ENTITY/i.test(stripped), `${label}: DOCTYPE/ENTITY forbidden`);
  const stack: string[] = [];
  const tokenRe = /<\/?([A-Za-z_][\w:.-]*)(\s[^<>]*?)?(\/?)>/g;
  let lastEnd = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(stripped)) !== null) {
    const between = stripped.slice(lastEnd, m.index);
    assert.ok(!between.includes("<") && !between.includes(">"), `${label}: stray angle bracket near ${m[0]}`);
    lastEnd = tokenRe.lastIndex;
    const isClose = m[0].startsWith("</");
    const isSelfClose = m[3] === "/";
    const tag = m[1];
    if (isClose) {
      assert.equal(stack.pop(), tag, `${label}: mismatched closing tag </${tag}>`);
    } else if (!isSelfClose) {
      stack.push(tag);
    }
  }
  const tail = stripped.slice(lastEnd);
  assert.ok(!tail.includes("<") && !tail.includes(">"), `${label}: trailing stray angle bracket`);
  assert.equal(stack.length, 0, `${label}: unclosed tags ${stack.join(", ")}`);
}

test("manifest covers all 29 inventoried apps with valid counts and digests", () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  assert.equal(manifest.schema, "awai.wagara-app-icons.v1");
  assert.equal(manifest.issueKey, "AWAI-3595");
  assert.equal(manifest.counts.total, 29);
  assert.equal(manifest.counts.reusedExisting, 4);
  assert.equal(manifest.counts.newlyGenerated, 25);
  assert.equal(manifest.counts.monoGenerated, 29);
  assert.equal(manifest.counts.vectorDrawableSets, 29);
  assert.equal(manifest.counts.rroOverlayCount, 14);
  assert.equal(manifest.apps.length, APP_INVENTORY.length);

  const ids = new Set<string>();
  const pkgs = new Set<string>();
  for (const app of manifest.apps) {
    assert.ok(!ids.has(app.appId), `duplicate appId ${app.appId}`);
    ids.add(app.appId);
    assert.ok(!pkgs.has(app.packageName), `duplicate packageName ${app.packageName}`);
    pkgs.add(app.packageName);
    assert.ok(app.displayNameJa.length > 0, `${app.appId}: missing displayNameJa`);
    assert.ok(app.wagaraPattern.length > 0, `${app.appId}: missing wagaraPattern`);
    assert.ok(app.monSymbol.length > 0, `${app.appId}: missing monSymbol`);
    assert.match(app.sha256.svg, /^[0-9a-f]{64}$/);
    assert.match(app.sha256.monoSvg, /^[0-9a-f]{64}$/);
    assert.match(app.sha256.vectorBackground, /^[0-9a-f]{64}$/);
    assert.match(app.sha256.vectorForeground, /^[0-9a-f]{64}$/);
    assert.match(app.sha256.vectorMonochrome, /^[0-9a-f]{64}$/);
    const svgActual = readFileSync(path.join(REPO_ROOT, app.svgPath), "utf8");
    assert.equal(sha256(svgActual), app.sha256.svg, `${app.appId}: svg sha256 mismatch`);
  }
});

test("all 14 pre-existing app icons remain present and reused 4 are preserved", () => {
  for (const file of EXISTING_14_SVGS) {
    const p = path.join(APP_ICONS_DIR, file);
    assert.ok(existsSync(p), `missing pre-existing SVG: ${file}`);
  }
  const reused = APP_INVENTORY.filter((s) => s.reusedExisting).map((s) => s.svgFile);
  assert.deepEqual(new Set(reused), REUSED_4_SVGS);
  const { files } = buildOutputs();
  for (const file of REUSED_4_SVGS) {
    assert.ok(
      !files.has(`android/client/assets/app-icons/${file}`),
      `generator must never overwrite reused approved SVG ${file}`,
    );
  }
});

test("all full and mono SVGs are well-formed, raster/script-free, and palette-compliant", () => {
  const forbidden = /<(image|filter|text|tspan|script|foreignObject|iframe|style)\b|data:image|xlink:href|https?:\/\/(?!www\.w3\.org\/2000\/svg)/i;
  for (const spec of APP_INVENTORY) {
    const fullPath = path.join(APP_ICONS_DIR, spec.svgFile);
    const fullSvg = readFileSync(fullPath, "utf8");
    assertWellFormedXml(fullSvg, spec.svgFile);
    assert.match(fullSvg, /viewBox="0 0 120 120"/, `${spec.svgFile}: expected 120x120 viewBox`);
    assert.ok(!forbidden.test(fullSvg), `${spec.svgFile}: contains forbidden tag/URI`);
    const hexes = [...fullSvg.matchAll(/#[0-9A-Fa-f]{6}\b/g)].map((m) => m[0].toUpperCase());
    assert.ok(hexes.length > 0, `${spec.svgFile}: no hex colors found`);
    for (const hex of hexes) {
      const ok = ALLOWED_NEW_SVG_HEX.has(hex) || (spec.reusedExisting && REUSED_GROUND_HEX.has(hex));
      assert.ok(ok, `${spec.svgFile}: disallowed hex color ${hex}`);
    }

    const monoPath = path.join(APP_ICONS_DIR, spec.monoSvgFile);
    const monoSvg = readFileSync(monoPath, "utf8");
    assertWellFormedXml(monoSvg, spec.monoSvgFile);
    assert.match(monoSvg, /viewBox="0 0 24 24"/, `${spec.monoSvgFile}: expected 24x24 viewBox`);
    assert.ok(!forbidden.test(monoSvg), `${spec.monoSvgFile}: contains forbidden tag/URI`);
    const monoHexes = [...monoSvg.matchAll(/#[0-9A-Fa-f]{6}\b/g)].map((m) => m[0].toUpperCase());
    assert.ok(monoHexes.every((h) => h === "#0F172A"), `${spec.monoSvgFile}: mono SVG must use #0F172A only`);
  }
});

test("all 29 Android Adaptive Icon VectorDrawable XML sets obey VectorDrawable constraints", () => {
  const disallowedShapes = /<(circle|rect|line|polyline|polygon|ellipse|filter|text|script|image)\b/i;
  for (const spec of APP_INVENTORY) {
    const base = path.join(OVERLAYS_ROOT, "vectors", spec.appId);
    for (const layer of ["ic_launcher_background.xml", "ic_launcher_foreground.xml", "ic_launcher_monochrome.xml"]) {
      const p = path.join(base, "drawable", layer);
      assert.ok(existsSync(p), `missing ${spec.appId}/${layer}`);
      const xml = readFileSync(p, "utf8");
      assertWellFormedXml(xml, `${spec.appId}/${layer}`);
      assert.ok(xml.includes('xmlns:android="http://schemas.android.com/apk/res/android"'));
      assert.ok(xml.includes('android:width="108dp"'));
      assert.ok(xml.includes('android:height="108dp"'));
      assert.ok(!disallowedShapes.test(xml), `${spec.appId}/${layer}: contains SVG-only or forbidden tag`);
      assert.ok(/<path\b[^>]*android:pathData="M[^"]+"/s.test(xml), `${spec.appId}/${layer}: missing valid pathData`);
    }
    for (const ai of ["ic_launcher.xml", "ic_launcher_round.xml"]) {
      const p = path.join(base, "mipmap-anydpi-v26", ai);
      assert.ok(existsSync(p), `missing ${spec.appId}/${ai}`);
      const xml = readFileSync(p, "utf8");
      assertWellFormedXml(xml, `${spec.appId}/${ai}`);
      assert.ok(xml.includes("<adaptive-icon"));
      assert.ok(xml.includes('android:drawable="@drawable/ic_launcher_background"'));
      assert.ok(xml.includes('android:drawable="@drawable/ic_launcher_foreground"'));
      assert.ok(xml.includes('android:drawable="@drawable/ic_launcher_monochrome"'));
    }
  }
});

test("all 14 Soong RRO overlay modules match wagara-icon-overlays.json and .mk", () => {
  const index = JSON.parse(readFileSync(RRO_INDEX_PATH, "utf8"));
  const mk = readFileSync(RRO_MK_PATH, "utf8");
  assert.equal(index.count, 14);
  assert.equal(index.overlays.length, 14);

  const seenOverlayPkgs = new Set<string>();
  const seenTargets = new Set<string>();
  for (const ov of index.overlays) {
    assert.ok(!seenOverlayPkgs.has(ov.overlayPackage), `duplicate overlayPackage ${ov.overlayPackage}`);
    seenOverlayPkgs.add(ov.overlayPackage);
    assert.ok(!seenTargets.has(ov.targetPackage), `duplicate targetPackage ${ov.targetPackage}`);
    seenTargets.add(ov.targetPackage);

    const dir = path.join(REPO_ROOT, ov.moduleDir);
    const bp = readFileSync(path.join(dir, "Android.bp"), "utf8");
    assert.ok(bp.includes(`name: "${ov.moduleName}"`));
    assert.ok(bp.includes("product_specific: true"));

    const manifest = readFileSync(path.join(dir, "AndroidManifest.xml"), "utf8");
    assertWellFormedXml(manifest, `${ov.moduleName}/AndroidManifest.xml`);
    assert.ok(manifest.includes(`package="${ov.overlayPackage}"`));
    assert.ok(manifest.includes(`android:targetPackage="${ov.targetPackage}"`));
    assert.ok(manifest.includes('android:isStatic="true"'));
    assert.ok(manifest.includes('android:priority="500"'));
    assert.ok(manifest.includes('android:hasCode="false"'));

    assert.ok(existsSync(path.join(dir, "res/drawable/ic_launcher_background.xml")));
    assert.ok(existsSync(path.join(dir, "res/drawable/ic_launcher_foreground.xml")));
    assert.equal(
      existsSync(path.join(dir, "res/drawable/ic_launcher_monochrome.xml")),
      ov.hasMonochrome,
      `${ov.moduleName}: monochrome presence mismatch`,
    );
    assert.ok(mk.includes(ov.moduleName), `wagara-icon-overlays.mk missing ${ov.moduleName}`);
  }
});

test("deterministic rebuild matches all committed outputs byte-for-byte", () => {
  const { files } = buildOutputs();
  for (const [rel, expected] of files) {
    const abs = path.join(REPO_ROOT, rel);
    assert.ok(existsSync(abs), `missing output ${rel}`);
    const actual = readFileSync(abs, "utf8");
    assert.equal(sha256(actual), sha256(expected), `non-deterministic drift in ${rel}`);
  }
});

test("client.js appCrests only references existing SVG files", () => {
  const clientJs = readFileSync(path.join(REPO_ROOT, "android/client/client.js"), "utf8");
  const m = clientJs.match(/const appCrests = new Map\(\[([\s\S]*?)\]\);/);
  assert.ok(m, "appCrests map not found in client.js");
  const entries = [...m[1].matchAll(/\['([^']+)',\s*'([^']+)'\]/g)];
  assert.ok(entries.length >= 40, `expected >=40 appCrests entries, got ${entries.length}`);
  for (const [, pkg, file] of entries) {
    assert.ok(existsSync(path.join(APP_ICONS_DIR, file)), `appCrests[${pkg}] references missing ${file}`);
  }
});

test("standalone contact sheet HTML renders all 29 apps with zero external CDNs", () => {
  const html = renderContactSheetHtml();
  assert.ok(html.includes("Awai OS 初期アプリ 和柄紋ロゴ コンタクトシート"));
  const externalUrls = [...html.matchAll(/https?:\/\/[^\s"'<>]+/g)].map((m) => m[0]);
  assert.ok(
    externalUrls.every((u) => u === "http://www.w3.org/2000/svg"),
    `contact sheet must have zero external URLs, found: ${externalUrls.filter((u) => u !== "http://www.w3.org/2000/svg").join(", ")}`,
  );
  for (const spec of APP_INVENTORY) {
    assert.ok(html.includes(spec.packageName), `contact sheet missing ${spec.packageName}`);
  }
  assert.ok(html.includes("120px"));
  assert.ok(html.includes("48px"));
  assert.ok(html.includes("24px Mono"));
  assert.ok(html.includes("Circle"));
  assert.ok(html.includes("Squircle"));
  assert.ok(html.includes("Dark + 24"));
});

test("virtio-common patch, apply.py, fleet-builders.mts, and stage-build-candidate.py wire all 14 RROs with zero collisions or privapp permissions", () => {
  const index = JSON.parse(readFileSync(RRO_INDEX_PATH, "utf8"));
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  const appPackages = new Set<string>(manifest.apps.map((a: { packageName: string }) => a.packageName));
  for (const ov of index.overlays) {
    assert.ok(!appPackages.has(ov.overlayPackage), `overlayPackage collides with app: ${ov.overlayPackage}`);
    assert.ok(ov.overlayPackage.startsWith("network.awai.overlay.wagara."), `unexpected prefix: ${ov.overlayPackage}`);
    const manifestXml = readFileSync(path.join(REPO_ROOT, ov.moduleDir, "AndroidManifest.xml"), "utf8");
    assert.ok(!/<uses-permission\b/i.test(manifestXml), `${ov.moduleName} must request zero permissions`);
    assert.ok(manifestXml.includes('android:hasCode="false"'), `${ov.moduleName} must set hasCode=false`);
  }

  const patchPath = path.join(REPO_ROOT, "android/desktop/pc-ab-device/patches/virtio-common-awai-wagara-icon-overlays.patch");
  const patchText = readFileSync(patchPath, "utf8");
  const addedFiles = new Map<string, string>();
  for (const block of patchText.split(/^diff --git /m).slice(1)) {
    if (!block.includes("\nnew file mode")) continue;
    const m = /^\+\+\+ b\/(.+)$/m.exec(block);
    assert.ok(m, "missing +++ b/ header");
    const body = block.split("\n@@", 2)[1].split("\n", 2)[1] ?? "";
    const content = block.slice(block.indexOf("\n@@") + 1).split("\n").slice(1).filter((l) => l.startsWith("+")).map((l) => l.slice(1)).join("\n") + "\n";
    assert.ok(body !== undefined);
    addedFiles.set(m[1], content);
  }
  const expectedFiles = new Map<string, string>();
  expectedFiles.set("wagara-icon-overlays/wagara-icon-overlays.mk", readFileSync(RRO_MK_PATH, "utf8"));
  for (const entry of readdirSync(path.join(OVERLAYS_ROOT, "rro"), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath ?? entry.path, entry.name);
    const rel = path.relative(OVERLAYS_ROOT, full).replaceAll(path.sep, "/");
    expectedFiles.set(`wagara-icon-overlays/${rel}`, readFileSync(full, "utf8"));
  }
  assert.deepEqual([...addedFiles.keys()].sort(), [...expectedFiles.keys()].sort());
  for (const [k, expected] of expectedFiles) {
    assert.equal(addedFiles.get(k), expected, `patch content drift for ${k}`);
  }
  assert.ok(patchText.includes("diff --git a/device-common.mk b/device-common.mk"));
  assert.ok(patchText.includes("+include $(COMMON_PATH)/wagara-icon-overlays/wagara-icon-overlays.mk\n"));

  const applyPy = readFileSync(path.join(REPO_ROOT, "android/desktop/pc-ab-device/apply.py"), "utf8");
  assert.ok(applyPy.includes('"virtio-common-awai-wagara-icon-overlays.patch"'));
  const builders = readFileSync(path.join(REPO_ROOT, "android/desktop/pc-ab-device/osdk/fleet-builders.mts"), "utf8");
  assert.ok(builders.includes('"android/desktop/pc-ab-device/patches/virtio-common-awai-wagara-icon-overlays.patch"'));
  const stagePy = readFileSync(path.join(REPO_ROOT, "android/desktop/mainline-generic/ab/stage-build-candidate.py"), "utf8");
  assert.ok(stagePy.includes("awai-wagara-icon-overlays"));
  assert.ok(stagePy.includes("wagara-icon-overlays.mk"));
});
