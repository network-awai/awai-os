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
  allRrosForSpec,
  buildOutputs,
  renderCompactContactSheetHtml,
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

const REUSED_2_SVGS = new Set([
  "itonami.svg",
  "network.awai.drive.svg",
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

test("manifest covers all 33 inventoried apps with valid counts and digests", () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  assert.equal(manifest.schema, "awai.wagara-app-icons.v1");
  assert.equal(manifest.issueKey, "AWAI-3595");
  assert.equal(manifest.counts.total, 33);
  assert.equal(manifest.counts.reusedExisting, 2);
  assert.equal(manifest.counts.newlyGenerated, 31);
  assert.equal(manifest.counts.monoGenerated, 33);
  assert.equal(manifest.counts.vectorDrawableSets, 33);
  assert.equal(manifest.counts.rroOverlayCount, 22);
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

test("all 14 pre-existing app icons remain present and reused 2 (itonami, drive) are preserved", () => {
  for (const file of EXISTING_14_SVGS) {
    const p = path.join(APP_ICONS_DIR, file);
    assert.ok(existsSync(p), `missing pre-existing SVG: ${file}`);
  }
  const reused = APP_INVENTORY.filter((s) => s.reusedExisting).map((s) => s.svgFile);
  assert.deepEqual(new Set(reused), REUSED_2_SVGS);
  const { files } = buildOutputs();
  for (const file of REUSED_2_SVGS) {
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

test("no two distinct appIds share SVG, mono SVG, foreground VectorDrawable, or central symbol paths, and Candidate H double-wave is exclusive to itonami", () => {
  const seenSvg = new Map<string, string>();
  const seenMono = new Map<string, string>();
  const seenFg = new Map<string, string>();
  const seenGlyph = new Map<string, string>();
  const waveMarkers = ["M31 53C40.5 38", "M31 73C40.5 58"];

  for (const spec of APP_INVENTORY) {
    const svgText = readFileSync(path.join(APP_ICONS_DIR, spec.svgFile), "utf8");
    const svgHash = sha256(svgText);
    assert.ok(!seenSvg.has(svgHash), `duplicate full SVG between ${seenSvg.get(svgHash)} and ${spec.appId}`);
    seenSvg.set(svgHash, spec.appId);

    const monoText = readFileSync(path.join(APP_ICONS_DIR, spec.monoSvgFile), "utf8");
    const monoHash = sha256(monoText);
    assert.ok(!seenMono.has(monoHash), `duplicate mono SVG between ${seenMono.get(monoHash)} and ${spec.appId}`);
    seenMono.set(monoHash, spec.appId);

    const fgText = readFileSync(
      path.join(OVERLAYS_ROOT, "vectors", spec.appId, "drawable/ic_launcher_foreground.xml"),
      "utf8",
    );
    const fgHash = sha256(fgText);
    assert.ok(!seenFg.has(fgHash), `duplicate vectorForeground between ${seenFg.get(fgHash)} and ${spec.appId}`);
    seenFg.set(fgHash, spec.appId);

    const glyphSig = spec.glyphPaths.map((p) => p.d.replace(/\s+/g, " ").trim()).sort().join("|");
    assert.ok(glyphSig.length > 0, `${spec.appId}: empty glyph signature`);
    assert.ok(!seenGlyph.has(glyphSig), `duplicate glyphPaths between ${seenGlyph.get(glyphSig)} and ${spec.appId}`);
    seenGlyph.set(glyphSig, spec.appId);

    for (const marker of waveMarkers) {
      if (spec.appId === "itonami") {
        assert.ok(svgText.includes(marker) && fgText.includes(marker), `itonami must keep Candidate H wave marker ${marker}`);
      } else {
        assert.ok(!svgText.includes(marker) && !fgText.includes(marker), `${spec.appId} must not reuse Itonami double-wave marker ${marker}`);
      }
    }
  }
  assert.equal(seenSvg.size, 33);
  assert.equal(seenMono.size, 33);
  assert.equal(seenFg.size, 33);
  assert.equal(seenGlyph.size, 33);
});

test("all 33 Android Adaptive Icon VectorDrawable XML sets obey VectorDrawable constraints", () => {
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

test("all generated kamon glyphPaths and VectorDrawables use pure cubic Beziers (zero SVG A/a arc commands)", () => {
  for (const spec of APP_INVENTORY) {
    for (const gp of spec.glyphPaths) {
      assert.ok(!/[Aa]/.test(gp.d), `${spec.appId}: glyphPaths contains disallowed arc command in ${gp.d}`);
    }
    const base = path.join(OVERLAYS_ROOT, "vectors", spec.appId, "drawable");
    for (const layer of ["ic_launcher_background.xml", "ic_launcher_foreground.xml", "ic_launcher_monochrome.xml"]) {
      const xml = readFileSync(path.join(base, layer), "utf8");
      for (const m of xml.matchAll(/android:pathData="([^"]+)"/g)) {
        assert.ok(!/[Aa]/.test(m[1]), `${spec.appId}/${layer}: pathData contains disallowed arc command`);
      }
    }
    if (!spec.reusedExisting) {
      const svg = readFileSync(path.join(APP_ICONS_DIR, spec.svgFile), "utf8");
      for (const m of svg.matchAll(/\bd="([^"]+)"/g)) {
        assert.ok(!/[Aa]/.test(m[1]), `${spec.svgFile}: SVG path contains disallowed arc command`);
      }
    }
  }
});

test("all 22 Soong RRO overlay modules match wagara-icon-overlays.json, .mk, and build-ops.mts", () => {
  const index = JSON.parse(readFileSync(RRO_INDEX_PATH, "utf8"));
  const mk = readFileSync(RRO_MK_PATH, "utf8");
  assert.equal(index.count, 22);
  assert.equal(index.overlays.length, 22);
  assert.equal(index.targetBuild, "RC 148+");

  const disallowedShapes = /<(circle|rect|line|polyline|polygon|ellipse|filter|text|script|image)\b/i;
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
    if (ov.targetPackage === "com.android.documentsui") {
      assert.ok(manifest.includes('android:targetName="DocumentsUICustomization"'));
    }

    const mode = ov.mode ?? "adaptive-layers";
    if (mode === "adaptive-layers") {
      assert.ok(existsSync(path.join(dir, "res/drawable/ic_launcher_background.xml")));
      assert.ok(existsSync(path.join(dir, "res/drawable/ic_launcher_foreground.xml")));
      assert.equal(
        existsSync(path.join(dir, "res/drawable/ic_launcher_monochrome.xml")),
        ov.hasMonochrome,
        `${ov.moduleName}: monochrome presence mismatch`,
      );
    } else if (mode === "mipmap-vector") {
      const iconXml = readFileSync(path.join(dir, "res/mipmap-anydpi-v26/ic_launcher.xml"), "utf8");
      assertWellFormedXml(iconXml, `${ov.moduleName}/res/mipmap-anydpi-v26/ic_launcher.xml`);
      assert.ok(iconXml.includes("<vector") && !disallowedShapes.test(iconXml));
      assert.ok(!iconXml.includes("@drawable/"), `${ov.moduleName} composite vector must be self-contained`);
      assert.equal(
        existsSync(path.join(dir, "res/mipmap-anydpi-v26/ic_launcher_round.xml")),
        Boolean(ov.hasRoundIcon),
        `${ov.moduleName}: roundIcon presence mismatch`,
      );
    } else if (mode === "drawable-vector") {
      const rel = `res/drawable/${ov.drawableName}.xml`;
      const iconXml = readFileSync(path.join(dir, rel), "utf8");
      assertWellFormedXml(iconXml, `${ov.moduleName}/${rel}`);
      assert.ok(iconXml.includes("<vector") && !disallowedShapes.test(iconXml));
      assert.ok(!iconXml.includes("@drawable/"), `${ov.moduleName} composite vector must be self-contained`);
    } else {
      assert.fail(`unexpected RRO mode: ${mode}`);
    }
    assert.ok(mk.includes(ov.moduleName), `wagara-icon-overlays.mk missing ${ov.moduleName}`);
  }

  const buildOps = readFileSync(path.join(REPO_ROOT, "android/desktop/pc-ab-device/osdk/build-ops.mts"), "utf8");
  const modBlock = /export const WAGARA_RRO_MODULES = \[([\s\S]*?)\] as const;/.exec(buildOps);
  assert.ok(modBlock, "WAGARA_RRO_MODULES not found in build-ops.mts");
  const buildOpsMods = [...modBlock[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
  const expectedMods = index.overlays.map((o: { moduleName: string }) => o.moduleName).sort();
  assert.deepEqual(buildOpsMods, expectedMods);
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

test("standalone contact sheet HTML renders all 33 apps with zero external CDNs", () => {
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

test("compact contact sheet HTML is < 512 KB, uses <defs><symbol> + <use href>, Orca theme vars, and all 33 kamon apps", () => {
  const html = renderCompactContactSheetHtml();
  const bytes = Buffer.byteLength(html, "utf8");
  assert.ok(bytes < 512 * 1024, `compact contact sheet too large: ${bytes} bytes`);
  assert.ok(html.includes("<defs>"), "missing <defs>");
  assert.ok(html.includes("<symbol "), "missing <symbol>");
  assert.ok(html.includes('<use href="#ic-'), "missing <use href=\"#ic-");
  assert.ok(html.includes("--orca-bg"), "missing Orca theme var --orca-bg");
  assert.ok(html.includes("--orca-surface"), "missing Orca theme var --orca-surface");
  for (const label of ["120px", "Circle", "Squircle", "Dark", "24px"]) {
    assert.ok(html.includes(label), `compact sheet missing preview label ${label}`);
  }
  const externalUrls = [...html.matchAll(/https?:\/\/[^\s"'<>]+/g)].map((m) => m[0]);
  assert.equal(externalUrls.length, 0, `compact sheet must have zero external URLs: ${externalUrls.join(", ")}`);
  for (const spec of APP_INVENTORY) {
    assert.ok(html.includes(spec.appId), `compact sheet missing appId ${spec.appId}`);
    assert.ok(html.includes(spec.packageName), `compact sheet missing ${spec.packageName}`);
    assert.ok(html.includes(spec.monSymbol), `compact sheet missing kamon name ${spec.monSymbol}`);
  }
  assert.equal(APP_INVENTORY.reduce((n, s) => n + allRrosForSpec(s).length, 0), 22);
});

test("virtio-common patch, apply.py, fleet-builders.mts, and stage-build-candidate.py wire all 22 RROs with zero collisions or privapp permissions", () => {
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
  assert.ok(applyPy.includes('"documentsui-overlayable-launcher-icons.patch"'));
  assert.ok(applyPy.includes('"vendor-lineage-exclude-audiofx.patch"'));
  const builders = readFileSync(path.join(REPO_ROOT, "android/desktop/pc-ab-device/osdk/fleet-builders.mts"), "utf8");
  assert.ok(builders.includes('"android/desktop/pc-ab-device/patches/virtio-common-awai-wagara-icon-overlays.patch"'));
  assert.ok(builders.includes('"android/desktop/pc-ab-device/patches/documentsui-overlayable-launcher-icons.patch"'));
  assert.ok(builders.includes('"android/desktop/pc-ab-device/patches/vendor-lineage-exclude-audiofx.patch"'));
  const stagePy = readFileSync(path.join(REPO_ROOT, "android/desktop/mainline-generic/ab/stage-build-candidate.py"), "utf8");
  assert.ok(stagePy.includes("awai-wagara-icon-overlays"));
  assert.ok(stagePy.includes("wagara-icon-overlays.mk"));
  assert.ok(stagePy.includes("TARGET_EXCLUDES_AUDIOFX := true"));
});
