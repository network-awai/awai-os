#!/usr/bin/env -S node --experimental-strip-types
// Deterministic 和柄紋 (Wagara Mon) default app icon generator for Awai OS (AWAI-3595 / item:1424).
//
// Canonical design SSOT: docs/otehon/itonami-brand-mon-h-20261208.md
// Usage:
//   node scripts/design/generate-wagara-icons.mts --write
//   node scripts/design/generate-wagara-icons.mts --check
//   node scripts/design/generate-wagara-icons.mts --contact-sheet <output-html-path>
//
// Zero external dependencies; Node built-ins only. Never overwrites approved reused existing SVGs.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, "../..");
export const APP_ICONS_DIR = path.join(REPO_ROOT, "android/client/assets/app-icons");
export const OVERLAYS_ROOT = path.join(REPO_ROOT, "android/desktop/pc-ab-device/wagara-icon-overlays");
export const MANIFEST_PATH = path.join(APP_ICONS_DIR, "manifest.json");
export const RRO_INDEX_PATH = path.join(OVERLAYS_ROOT, "wagara-icon-overlays.json");
export const RRO_MK_PATH = path.join(OVERLAYS_ROOT, "wagara-icon-overlays.mk");

export const PALETTE = {
  washi: "#F7F7F7",
  indigo: "#1E50A2",
  crimson: "#BC002D",
  sumi: "#0F172A",
  accentIndigo: "#6366F1",
  accentSky: "#0284C7",
} as const;

export const ALLOWED_NEW_SVG_HEX = new Set<string>([
  PALETTE.washi,
  PALETTE.indigo,
  PALETTE.crimson,
  PALETTE.sumi,
  PALETTE.accentIndigo,
  PALETTE.accentSky,
]);

export const REUSED_GROUND_HEX = new Set<string>(["#F7F7F7", "#FCF4F6", "#F4F4F3", "#F6F8FB"]);

export type WagaraPattern =
  | "seigaiha"
  | "asanoha"
  | "shippo"
  | "ichimatsu"
  | "kikkou"
  | "hishi"
  | "yagasuri"
  | "koushi";

export type AppFamily = "core" | "system" | "comms" | "media" | "files" | "calendar";

export interface VectorPath {
  d: string;
  stroke?: string;
  strokeWidth?: number;
  strokeOpacity?: number;
  fill?: string;
  fillOpacity?: number;
  lineCap?: "round" | "square" | "butt";
  lineJoin?: "round" | "miter" | "bevel";
  mono?: boolean; // Include in <=24px simplified monochrome glyph (default: true)
  monoFill?: boolean; // Force fill in monochrome when original has fill
}

export type RroMode = "adaptive-layers" | "mipmap-vector" | "drawable-vector";

export interface RroSpec {
  moduleName: string;
  targetPackage: string;
  overlayPackage: string;
  mode?: RroMode;
  hasMonochrome?: boolean;
  hasRoundIcon?: boolean;
  drawableName?: string;
  targetName?: string;
}

export interface AppIconSpec {
  appId: string;
  packageName: string;
  aliasPackages: string[];
  displayNameJa: string;
  displayNameEn: string;
  family: AppFamily;
  wagaraPattern: WagaraPattern;
  wagaraLabelJa: string;
  monSymbol: string;
  svgFile: string;
  monoSvgFile: string;
  baseBgHex: string;
  reusedExisting: boolean;
  shippedInRc145: boolean;
  consumerKind: "rro-overlay" | "awai-app-asset" | "independent-repo" | "system-priv-app";
  consumerNote: string;
  rroOverlay: RroSpec | null;
  extraRroOverlays?: RroSpec[];
  dot: { cx: number; cy: number; r: number } | null;
  glyphPaths: VectorPath[];
}

export function allRrosForSpec(spec: AppIconSpec): RroSpec[] {
  return [...(spec.rroOverlay ? [spec.rroOverlay] : []), ...(spec.extraRroOverlays ?? [])];
}

// Exact outer ring path from docs/otehon/itonami-brand-mon-h-20261208.md & itonami.svg:151
export const OUTER_RING_PATH =
  "M60 105C84.8528 105 105 84.8528 105 60C105 35.1472 84.8528 15 60 15C35.1472 15 15 35.1472 15 60C15 84.8528 35.1472 105 60 105Z";

function f(n: number): string {
  const r = Math.round(n * 100) / 100;
  return Number.isInteger(r) ? String(r) : String(r);
}

/** Pure cubic Bezier circle path (no <circle> primitive needed, 100% VectorDrawable safe). */
function circlePath(cx: number, cy: number, r: number): string {
  const k = 0.55228475 * r;
  return (
    `M${f(cx)} ${f(cy - r)}` +
    `C${f(cx + k)} ${f(cy - r)} ${f(cx + r)} ${f(cy - k)} ${f(cx + r)} ${f(cy)}` +
    `C${f(cx + r)} ${f(cy + k)} ${f(cx + k)} ${f(cy + r)} ${f(cx)} ${f(cy + r)}` +
    `C${f(cx - k)} ${f(cy + r)} ${f(cx - r)} ${f(cy + k)} ${f(cx - r)} ${f(cy)}` +
    `C${f(cx - r)} ${f(cy - k)} ${f(cx - k)} ${f(cy - r)} ${f(cx)} ${f(cy - r)}Z`
  );
}

/** Pure cubic Bezier upper semicircle arch (for Seigaiha waves). */
function semiArcPath(cx: number, cy: number, r: number): string {
  const k = 0.55228475 * r;
  return (
    `M${f(cx - r)} ${f(cy)}` +
    `C${f(cx - r)} ${f(cy - k)} ${f(cx - k)} ${f(cy - r)} ${f(cx)} ${f(cy - r)}` +
    `C${f(cx + k)} ${f(cy - r)} ${f(cx + r)} ${f(cy - k)} ${f(cx + r)} ${f(cy)}`
  );
}

/** Regular polygon closed path (angleDeg=0 starts at 12 o'clock). */
function polygonPath(cx: number, cy: number, r: number, sides: number, angleDeg = 0): string {
  const pts: string[] = [];
  for (let i = 0; i < sides; i++) {
    const a = ((angleDeg + (360 / sides) * i - 90) * Math.PI) / 180;
    pts.push(`${i === 0 ? "M" : "L"}${f(cx + r * Math.cos(a))} ${f(cy + r * Math.sin(a))}`);
  }
  return pts.join("") + "Z";
}

/** Rounded rectangle pure <path>. */
function roundRectPath(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.min(r, w / 2, h / 2);
  const k = 0.55228475 * rr;
  return (
    `M${f(x + rr)} ${f(y)}H${f(x + w - rr)}` +
    `C${f(x + w - rr + k)} ${f(y)} ${f(x + w)} ${f(y + rr - k)} ${f(x + w)} ${f(y + rr)}` +
    `V${f(y + h - rr)}` +
    `C${f(x + w)} ${f(y + h - rr + k)} ${f(x + w - rr + k)} ${f(y + h)} ${f(x + w - rr)} ${f(y + h)}` +
    `H${f(x + rr)}` +
    `C${f(x + rr - k)} ${f(y + h)} ${f(x)} ${f(y + h - rr + k)} ${f(x)} ${f(y + h - rr)}` +
    `V${f(y + rr)}` +
    `C${f(x)} ${f(y + rr - k)} ${f(x + rr - k)} ${f(y)} ${f(x + rr)} ${f(y)}Z`
  );
}

/** Build subtle traditional Japanese wagara ground pattern paths (#1E50A2, opacity 0.08–0.11). */
export function buildWagaraGround(pattern: WagaraPattern): VectorPath[] {
  const paths: VectorPath[] = [];
  switch (pattern) {
    case "seigaiha": {
      const outer: string[] = [];
      const inner: string[] = [];
      for (let row = 0; row <= 8; row++) {
        const y = row * 16;
        const offset = row % 2 === 1 ? -12 : 0;
        for (let col = -1; col <= 6; col++) {
          const cx = col * 24 + offset;
          outer.push(semiArcPath(cx, y, 12));
          inner.push(semiArcPath(cx, y, 8));
        }
      }
      paths.push({ d: outer.join(""), stroke: PALETTE.indigo, strokeWidth: 1.35, strokeOpacity: 0.11 });
      paths.push({ d: inner.join(""), stroke: PALETTE.indigo, strokeWidth: 1.15, strokeOpacity: 0.08 });
      break;
    }
    case "asanoha": {
      const d: string[] = [];
      const stepX = 24;
      const stepY = 20.78;
      for (let row = -1; row <= 6; row++) {
        for (let col = -1; col <= 5; col++) {
          const cx = col * stepX + (row % 2 === 0 ? 0 : stepX / 2);
          const cy = row * stepY;
          const r = 12;
          const verts: [number, number][] = [];
          for (let i = 0; i < 6; i++) {
            const a = ((60 * i - 90) * Math.PI) / 180;
            verts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
          }
          d.push(
            verts.map(([vx, vy], i) => `${i === 0 ? "M" : "L"}${f(vx)} ${f(vy)}`).join("") + "Z",
          );
          for (const [vx, vy] of verts) {
            d.push(`M${f(cx)} ${f(cy)}L${f(vx)} ${f(vy)}`);
          }
        }
      }
      paths.push({
        d: d.join(""),
        stroke: PALETTE.indigo,
        strokeWidth: 1.0,
        strokeOpacity: 0.095,
        lineCap: "round",
        lineJoin: "round",
      });
      break;
    }
    case "shippo": {
      const d: string[] = [];
      const r = 14;
      for (let row = -1; row <= 8; row++) {
        for (let col = -1; col <= 8; col++) {
          const cx = col * 20 + (row % 2 === 0 ? 0 : 10);
          const cy = row * 16;
          d.push(circlePath(cx, cy, r));
        }
      }
      paths.push({
        d: d.join(""),
        stroke: PALETTE.indigo,
        strokeWidth: 1.15,
        strokeOpacity: 0.09,
        lineCap: "round",
      });
      break;
    }
    case "ichimatsu": {
      const d: string[] = [];
      const s = 16;
      for (let row = 0; row < 8; row++) {
        for (let col = 0; col < 8; col++) {
          if ((row + col) % 2 === 0) {
            const x = col * s;
            const y = row * s;
            d.push(`M${x} ${y}H${x + s}V${y + s}H${x}Z`);
          }
        }
      }
      paths.push({ d: d.join(""), fill: PALETTE.indigo, fillOpacity: 0.08 });
      break;
    }
    case "kikkou": {
      const d: string[] = [];
      const r = 12;
      const dx = r * Math.sqrt(3);
      const dy = r * 1.5;
      for (let row = -1; row <= 7; row++) {
        for (let col = -1; col <= 6; col++) {
          const cx = col * dx + (row % 2 === 0 ? 0 : dx / 2);
          const cy = row * dy;
          d.push(polygonPath(cx, cy, r, 6, 0));
        }
      }
      paths.push({
        d: d.join(""),
        stroke: PALETTE.indigo,
        strokeWidth: 1.15,
        strokeOpacity: 0.095,
        lineJoin: "round",
      });
      break;
    }
    case "hishi": {
      const d: string[] = [];
      for (let row = -1; row <= 6; row++) {
        for (let col = -1; col <= 6; col++) {
          const cx = col * 24 + (row % 2 === 0 ? 12 : 0);
          const cy = row * 20;
          d.push(`M${cx} ${cy - 9}L${cx + 10} ${cy}L${cx} ${cy + 9}L${cx - 10} ${cy}Z`);
        }
      }
      paths.push({
        d: d.join(""),
        stroke: PALETTE.indigo,
        strokeWidth: 1.2,
        strokeOpacity: 0.09,
        lineJoin: "round",
      });
      break;
    }
    case "yagasuri": {
      const d: string[] = [];
      for (let col = 0; col <= 6; col++) {
        const x = col * 20;
        for (let row = -1; row <= 7; row++) {
          const y = row * 18;
          d.push(`M${x - 10} ${y + 9}L${x} ${y}L${x + 10} ${y + 9}`);
        }
        d.push(`M${x} -4V124`);
      }
      paths.push({
        d: d.join(""),
        stroke: PALETTE.indigo,
        strokeWidth: 1.2,
        strokeOpacity: 0.09,
        lineCap: "round",
        lineJoin: "round",
      });
      break;
    }
    case "koushi": {
      const d: string[] = [];
      for (let i = 15; i < 120; i += 15) {
        d.push(`M${i} 0V120M0 ${i}H120`);
      }
      paths.push({
        d: d.join(""),
        stroke: PALETTE.indigo,
        strokeWidth: 1.4,
        strokeOpacity: 0.09,
        lineCap: "round",
      });
      break;
    }
  }
  return paths;
}

/** Build an 8-tooth crest gear path centered at (cx, cy). */
function gearPath(cx: number, cy: number, rOuter: number, rInner: number, teeth = 8): string {
  const pts: string[] = [];
  const step = (2 * Math.PI) / teeth;
  for (let i = 0; i < teeth; i++) {
    const a0 = i * step - Math.PI / 2 - step * 0.22;
    const a1 = i * step - Math.PI / 2 - step * 0.14;
    const a2 = i * step - Math.PI / 2 + step * 0.14;
    const a3 = i * step - Math.PI / 2 + step * 0.22;
    const a4 = i * step - Math.PI / 2 + step * 0.5;
    pts.push(`${i === 0 ? "M" : "L"}${f(cx + rInner * Math.cos(a0))} ${f(cy + rInner * Math.sin(a0))}`);
    pts.push(`L${f(cx + rOuter * Math.cos(a1))} ${f(cy + rOuter * Math.sin(a1))}`);
    pts.push(`L${f(cx + rOuter * Math.cos(a2))} ${f(cy + rOuter * Math.sin(a2))}`);
    pts.push(`L${f(cx + rInner * Math.cos(a3))} ${f(cy + rInner * Math.sin(a3))}`);
    pts.push(`L${f(cx + rInner * Math.cos(a4))} ${f(cy + rInner * Math.sin(a4))}`);
  }
  return pts.join("") + "Z";
}

// Complete 33-app canonical Awai OS default / initial / standard app inventory.
export const APP_INVENTORY: AppIconSpec[] = [
  // ---------- CORE (8) ----------
  {
    appId: "itonami",
    packageName: "network.itonami.app",
    aliasPackages: ["network.itonami.client.preview"],
    displayNameJa: "Itonami",
    displayNameEn: "Itonami",
    family: "core",
    wagaraPattern: "seigaiha",
    wagaraLabelJa: "青海波",
    monSymbol: "二重波（Candidate H 公式紋）",
    svgFile: "itonami.svg",
    monoSvgFile: "itonami.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: true,
    shippedInRc145: true,
    consumerKind: "independent-repo",
    consumerNote: "cloud-itonami/itonami（公式承認済 Candidate H 原画を無変更で再利用）",
    rroOverlay: null,
    dot: { cx: 60, cy: 30, r: 2.9 },
    glyphPaths: [
      {
        d: "M31 53C40.5 38 50.5 38 60 53C69.5 68 79.5 68 89 53",
        stroke: PALETTE.accentIndigo,
        strokeWidth: 8.4,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M31 73C40.5 58 50.5 58 60 73C69.5 88 79.5 88 89 73",
        stroke: PALETTE.accentSky,
        strokeWidth: 8.4,
        lineCap: "round",
        lineJoin: "round",
      },
    ],
  },
  {
    appId: "home",
    packageName: "network.awai.home",
    aliasPackages: [],
    displayNameJa: "Awai Home",
    displayNameEn: "Awai Home",
    family: "core",
    wagaraPattern: "asanoha",
    wagaraLabelJa: "麻の葉",
    monSymbol: "合掌屋根と囲炉裏",
    svgFile: "network.awai.home.svg",
    monoSvgFile: "network.awai.home.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "awai-app-asset",
    consumerNote: "android/home（既存 launcher-icons.py 互換維持のため RRO 非適用、次期更新で VectorDrawable 採用）",
    rroOverlay: null,
    dot: { cx: 60, cy: 27, r: 2.9 },
    glyphPaths: [
      {
        d: "M31 59L60 36L89 59",
        stroke: PALETTE.indigo,
        strokeWidth: 5.2,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M39 55V83H81V55",
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M53 83V66H67V83",
        stroke: PALETTE.sumi,
        strokeWidth: 3.8,
        lineCap: "round",
        lineJoin: "round",
      },
      { d: "M57 55H63V61H57Z", fill: PALETTE.crimson, monoFill: true },
    ],
  },
  {
    appId: "store",
    packageName: "network.awai.store",
    aliasPackages: [],
    displayNameJa: "Itonami Store",
    displayNameEn: "Itonami Store",
    family: "core",
    wagaraPattern: "shippo",
    wagaraLabelJa: "七宝",
    monSymbol: "暖簾手提げ紋",
    svgFile: "network.awai.store.svg",
    monoSvgFile: "network.awai.store.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "awai-app-asset",
    consumerNote: "android/store（vc=18 は @android:drawable/ic_menu_today を参照するため RRO 非適用、Awai Home タイルは agent-home.css で直接描画）",
    rroOverlay: null,
    dot: { cx: 60, cy: 26, r: 2.9 },
    glyphPaths: [
      {
        d: "M48 48V42C48 35.37 53.37 30 60 30C66.63 30 72 35.37 72 42V48",
        stroke: PALETTE.indigo,
        strokeWidth: 4.6,
        lineCap: "round",
      },
      {
        d: "M36 48H84L80 84H40Z",
        stroke: PALETTE.indigo,
        strokeWidth: 4.6,
        lineJoin: "round",
      },
      {
        d: "M48 48V56M72 48V56",
        stroke: PALETTE.sumi,
        strokeWidth: 3.6,
        lineCap: "round",
      },
      {
        d: "M60 56L69 65L60 74L51 65Z",
        fill: PALETTE.crimson,
        monoFill: true,
      },
    ],
  },
  {
    appId: "murakumo",
    packageName: "network.awai.murakumo",
    aliasPackages: [],
    displayNameJa: "Murakumo",
    displayNameEn: "Murakumo",
    family: "core",
    wagaraPattern: "seigaiha",
    wagaraLabelJa: "青海波",
    monSymbol: "瑞雲推論節点紋",
    svgFile: "network.awai.murakumo.svg",
    monoSvgFile: "network.awai.murakumo.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayMurakumo（mipmap-anydpi-v26/ic_launcher.xml 単一 VectorDrawable、apps/murakumo 既存 res は launcher-icons.py 互換で無変更）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayMurakumo",
      targetPackage: "network.awai.murakumo",
      overlayPackage: "network.awai.overlay.wagara.murakumo",
      mode: "mipmap-vector",
      hasRoundIcon: false,
    },
    dot: { cx: 60, cy: 28, r: 2.9 },
    glyphPaths: [
      {
        d: "M33 65H84C88.2 65 91.5 61.7 91.5 57.5C91.5 53.6 88.6 50.4 84.8 50C83.3 42.9 76.9 37.5 69.3 37.5C63.6 37.5 58.6 40.5 55.8 45C54.3 44.3 52.6 43.9 50.8 43.9C44.7 43.9 39.7 48.5 39 54.4C34.5 55.2 31 59 31 63.4C31 64.3 32 65 33 65Z",
        stroke: PALETTE.indigo,
        strokeWidth: 4.5,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M60 65V73M44 77H76",
        stroke: PALETTE.sumi,
        strokeWidth: 3.6,
        lineCap: "round",
      },
      {
        d: circlePath(44, 77, 3.8),
        fill: PALETTE.indigo,
        monoFill: true,
      },
      {
        d: circlePath(60, 77, 4.4),
        fill: PALETTE.crimson,
        monoFill: true,
      },
      {
        d: circlePath(76, 77, 3.8),
        fill: PALETTE.indigo,
        monoFill: true,
      },
    ],
  },
  {
    appId: "murakumo-net",
    packageName: "network.awai.murakumo.net",
    aliasPackages: [],
    displayNameJa: "Murakumo Net",
    displayNameEn: "Murakumo Net",
    family: "core",
    wagaraPattern: "yagasuri",
    wagaraLabelJa: "矢絣",
    monSymbol: "瑞雲配信矢紋",
    svgFile: "network.awai.murakumo.net.svg",
    monoSvgFile: "network.awai.murakumo.net.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayMurakumoNet（mipmap-anydpi-v26/ic_launcher.xml 単一 VectorDrawable、apps/murakumo-net 向け）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayMurakumoNet",
      targetPackage: "network.awai.murakumo.net",
      overlayPackage: "network.awai.overlay.wagara.murakumo_net",
      mode: "mipmap-vector",
      hasRoundIcon: false,
    },
    dot: { cx: 60, cy: 26, r: 2.9 },
    glyphPaths: [
      {
        d: "M34 57C31.2 57 29 54.8 29 52C29 49.4 31 47.2 33.6 47C34.6 41.2 39.6 37 45.6 37C48.4 37 51 37.9 53.1 39.5C55.9 35.8 60.4 33.5 65.5 33.5C73.8 33.5 80.5 39.8 81.2 47.8C85.6 48.3 89 51.9 89 56.4C89 56.7 88.9 57 88.7 57",
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M60 52V75M50 66L60 76L70 66",
        stroke: PALETTE.sumi,
        strokeWidth: 4.6,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M42 84H78",
        stroke: PALETTE.crimson,
        strokeWidth: 4.4,
        lineCap: "round",
      },
    ],
  },
  {
    appId: "kaisha",
    packageName: "network.itonami.kaisha",
    aliasPackages: [],
    displayNameJa: "Kaisha",
    displayNameEn: "Kaisha",
    family: "core",
    wagaraPattern: "koushi",
    wagaraLabelJa: "格子",
    monSymbol: "四菱組織紋",
    svgFile: "network.itonami.kaisha.svg",
    monoSvgFile: "network.itonami.kaisha.mono.svg",
    baseBgHex: "#F4F4F3",
    reusedExisting: true,
    shippedInRc145: false,
    consumerKind: "rro-overlay",
    consumerNote: "既存承認済 kaisha SVG を無変更で再利用 + RRO AwaiWagaraIconOverlayKaisha（mipmap-anydpi-v26/ic_launcher.xml）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayKaisha",
      targetPackage: "network.itonami.kaisha",
      overlayPackage: "network.awai.overlay.wagara.kaisha",
      mode: "mipmap-vector",
      hasRoundIcon: false,
    },
    dot: null,
    glyphPaths: [
      { d: "M60 27L72 39L60 51L48 39L60 27Z", fill: PALETTE.indigo, monoFill: true },
      { d: "M81 48L93 60L81 72L69 60L81 48Z", fill: PALETTE.indigo, monoFill: true },
      { d: "M39 48L51 60L39 72L27 60L39 48Z", fill: PALETTE.indigo, monoFill: true },
      { d: "M60 69L72 81L60 93L48 81L60 69Z", fill: PALETTE.crimson, monoFill: true },
      {
        d: "M60 31L68 39L60 47L52 39L60 31ZM81 52L89 60L81 68L73 60L81 52ZM39 52L47 60L39 68L31 60L39 52ZM60 73L68 81L60 89L52 81L60 73Z",
        fill: "#F4F4F3",
        mono: false,
      },
    ],
  },
  {
    appId: "reuse",
    packageName: "network.itonami.reuse",
    aliasPackages: [],
    displayNameJa: "Reuse",
    displayNameEn: "Reuse",
    family: "core",
    wagaraPattern: "asanoha",
    wagaraLabelJa: "麻の葉",
    monSymbol: "三弧循環紋",
    svgFile: "network.itonami.reuse.svg",
    monoSvgFile: "network.itonami.reuse.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayReuse（mipmap-anydpi-v26/ic_launcher{,_round}.xml 単一 VectorDrawable）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayReuse",
      targetPackage: "network.itonami.reuse",
      overlayPackage: "network.awai.overlay.wagara.reuse",
      mode: "mipmap-vector",
      hasRoundIcon: true,
    },
    dot: { cx: 60, cy: 26, r: 2.9 },
    glyphPaths: [
      {
        d: "M49 41C58 36.5 70 39.5 76.5 48.5L78 52M70 50L78 52L79 44",
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M80 65C78 75 68.5 82.5 57.5 82.5L53 82M58 76L53 82L59 87",
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M42 74C36 65.5 36.5 53.5 43.5 45.5L46 43M38 45L46 43L46 51",
        stroke: PALETTE.sumi,
        strokeWidth: 4.4,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M60 52L67 61L60 70L53 61Z",
        fill: PALETTE.crimson,
        monoFill: true,
      },
    ],
  },
  {
    appId: "agent-access",
    packageName: "network.awai.agentaccess",
    aliasPackages: [],
    displayNameJa: "エージェント接続",
    displayNameEn: "Agent Access",
    family: "core",
    wagaraPattern: "kikkou",
    wagaraLabelJa: "亀甲",
    monSymbol: "双環同意鍵紋",
    svgFile: "network.awai.agentaccess.svg",
    monoSvgFile: "network.awai.agentaccess.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "system-priv-app",
    consumerNote: "android/desktop/pc-ab-device/agent-access（system_ext priv-app、次期 RC で VectorDrawable 組み込み）",
    rroOverlay: null,
    dot: { cx: 60, cy: 28, r: 2.9 },
    glyphPaths: [
      {
        d: circlePath(44, 62, 13),
        stroke: PALETTE.indigo,
        strokeWidth: 4.6,
      },
      {
        d: circlePath(76, 62, 13),
        stroke: PALETTE.sumi,
        strokeWidth: 4.6,
      },
      {
        d: "M53 62H67",
        stroke: PALETTE.indigo,
        strokeWidth: 4.6,
        lineCap: "round",
      },
      { d: circlePath(60, 62, 4.2), fill: PALETTE.crimson, monoFill: true },
    ],
  },

  // ---------- SYSTEM (7) ----------
  {
    appId: "appearance",
    packageName: "com.android.wallpaper",
    aliasPackages: ["org.lineageos.customization"],
    displayNameJa: "外観",
    displayNameEn: "Appearance",
    family: "system",
    wagaraPattern: "hishi",
    wagaraLabelJa: "菱",
    monSymbol: "重色見本紋",
    svgFile: "com.android.wallpaper.svg",
    monoSvgFile: "com.android.wallpaper.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayThemePicker（ThemePicker mipmap-anydpi-v21/ic_launcher.xml bg/fg）+ Awai Home 外観タイル",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayThemePicker",
      targetPackage: "com.android.wallpaper",
      overlayPackage: "network.awai.overlay.wagara.appearance",
      mode: "adaptive-layers",
      hasMonochrome: false,
    },
    dot: { cx: 60, cy: 26, r: 2.9 },
    glyphPaths: [
      {
        d: roundRectPath(37, 36, 24, 48, 5),
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
      },
      {
        d: "M61 45L79 49C81.6 49.6 83.2 52.2 82.6 54.8L76.6 80.2C76 82.8 73.4 84.4 70.8 83.8L54 80",
        stroke: PALETTE.sumi,
        strokeWidth: 4.2,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M39 50H59M39 62H59",
        stroke: PALETTE.indigo,
        strokeWidth: 3.0,
        mono: false,
      },
      {
        d: circlePath(49, 73, 4.4),
        fill: PALETTE.crimson,
        monoFill: true,
      },
    ],
  },
  {
    appId: "settings",
    packageName: "com.android.settings",
    aliasPackages: [],
    displayNameJa: "設定",
    displayNameEn: "Settings",
    family: "system",
    wagaraPattern: "kikkou",
    wagaraLabelJa: "亀甲",
    monSymbol: "八葉歯車紋",
    svgFile: "com.android.settings.svg",
    monoSvgFile: "com.android.settings.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlaySettings（drawable/ic_launcher_settings.xml が bg/fg/mono を参照）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlaySettings",
      targetPackage: "com.android.settings",
      overlayPackage: "network.awai.overlay.wagara.settings",
      hasMonochrome: true,
    },
    dot: { cx: 60, cy: 26, r: 2.9 },
    glyphPaths: [
      {
        d: gearPath(60, 61, 25, 18.5, 8),
        stroke: PALETTE.indigo,
        strokeWidth: 4.2,
        lineJoin: "round",
      },
      {
        d: circlePath(60, 61, 9.2),
        stroke: PALETTE.sumi,
        strokeWidth: 3.8,
      },
      {
        d: circlePath(60, 61, 4.0),
        fill: PALETTE.crimson,
        monoFill: true,
      },
    ],
  },
  {
    appId: "updater",
    packageName: "org.lineageos.updater",
    aliasPackages: [],
    displayNameJa: "アップデート",
    displayNameEn: "Updater",
    family: "system",
    wagaraPattern: "yagasuri",
    wagaraLabelJa: "矢絣",
    monSymbol: "循環上昇矢紋",
    svgFile: "org.lineageos.updater.svg",
    monoSvgFile: "org.lineageos.updater.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayUpdater（upstream ic_launcher.xml は bg/fg のみ参照）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayUpdater",
      targetPackage: "org.lineageos.updater",
      overlayPackage: "network.awai.overlay.wagara.updater",
      hasMonochrome: false,
    },
    dot: { cx: 60, cy: 27, r: 2.9 },
    glyphPaths: [
      {
        d: "M38 56C40.5 46 49.4 39 60 39C72.7 39 83 49.3 83 62C83 74.7 72.7 85 60 85C50.4 85 42.2 79.1 38.7 70.7",
        stroke: PALETTE.indigo,
        strokeWidth: 4.5,
        lineCap: "round",
      },
      {
        d: "M60 73V51M51 59L60 50L69 59",
        stroke: PALETTE.sumi,
        strokeWidth: 4.6,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: circlePath(60, 74, 3.3),
        fill: PALETTE.crimson,
        monoFill: true,
      },
    ],
  },
  {
    appId: "clock",
    packageName: "com.android.deskclock",
    aliasPackages: [],
    displayNameJa: "時計",
    displayNameEn: "Clock",
    family: "system",
    wagaraPattern: "shippo",
    wagaraLabelJa: "七宝",
    monSymbol: "子午卯酉文字盤",
    svgFile: "com.android.deskclock.svg",
    monoSvgFile: "com.android.deskclock.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayDeskClock（mipmap-anydpi/ic_launcher.xml bg/fg/mono）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayDeskClock",
      targetPackage: "com.android.deskclock",
      overlayPackage: "network.awai.overlay.wagara.clock",
      hasMonochrome: true,
    },
    dot: { cx: 60, cy: 26, r: 2.9 },
    glyphPaths: [
      {
        d: circlePath(60, 61, 24),
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
      },
      {
        d: "M60 41V45M60 77V81M40 61H44M76 61H80",
        stroke: PALETTE.indigo,
        strokeWidth: 3.2,
        lineCap: "round",
        mono: false,
      },
      {
        d: "M60 46V61L71 67",
        stroke: PALETTE.sumi,
        strokeWidth: 4.6,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: circlePath(60, 61, 3.6),
        fill: PALETTE.crimson,
        monoFill: true,
      },
    ],
  },
  {
    appId: "calculator",
    packageName: "com.android.calculator2",
    aliasPackages: [],
    displayNameJa: "電卓",
    displayNameEn: "Calculator",
    family: "system",
    wagaraPattern: "ichimatsu",
    wagaraLabelJa: "市松",
    monSymbol: "四象限算術紋",
    svgFile: "com.android.calculator2.svg",
    monoSvgFile: "com.android.calculator2.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayExactCalculator（mipmap-anydpi/ic_launcher.xml bg/fg/mono）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayExactCalculator",
      targetPackage: "com.android.calculator2",
      overlayPackage: "network.awai.overlay.wagara.calculator",
      hasMonochrome: true,
    },
    dot: { cx: 60, cy: 26, r: 2.9 },
    glyphPaths: [
      {
        d: roundRectPath(35, 37, 50, 48, 8),
        stroke: PALETTE.indigo,
        strokeWidth: 4.2,
      },
      {
        d: "M60 39V83M37 61H83",
        stroke: PALETTE.indigo,
        strokeWidth: 2.8,
      },
      {
        d: "M48 44V54M43 49H53M67 49H76M44 68L52 76M52 68L44 76",
        stroke: PALETTE.sumi,
        strokeWidth: 3.4,
        lineCap: "round",
      },
      {
        d: "M67 69H76M67 75H76",
        stroke: PALETTE.crimson,
        strokeWidth: 3.6,
        lineCap: "round",
      },
    ],
  },
  {
    appId: "terminal",
    packageName: "com.android.terminal",
    aliasPackages: [],
    displayNameJa: "端末",
    displayNameEn: "Terminal",
    family: "system",
    wagaraPattern: "koushi",
    wagaraLabelJa: "格子",
    monSymbol: "山括弧命令紋",
    svgFile: "com.android.terminal.svg",
    monoSvgFile: "com.android.terminal.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "awai-app-asset",
    consumerNote: "RC 145 未同梱（同梱時に RRO 追加可能な VectorDrawable 一式を先行生成）",
    rroOverlay: null,
    dot: { cx: 60, cy: 27, r: 2.9 },
    glyphPaths: [
      {
        d: roundRectPath(32, 39, 56, 44, 7),
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
      },
      {
        d: "M43 53L54 61L43 69",
        stroke: PALETTE.sumi,
        strokeWidth: 5.0,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M60 69H76",
        stroke: PALETTE.crimson,
        strokeWidth: 5.0,
        lineCap: "round",
      },
    ],
  },
  {
    appId: "kekkai",
    packageName: "network.awai.kekkai",
    aliasPackages: [],
    displayNameJa: "結界",
    displayNameEn: "Kekkai",
    family: "system",
    wagaraPattern: "kikkou",
    wagaraLabelJa: "亀甲",
    monSymbol: "八角結界印",
    svgFile: "network.awai.kekkai.svg",
    monoSvgFile: "network.awai.kekkai.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "awai-app-asset",
    consumerNote: "RC 145 未同梱（将来アプリ向け SVG/VectorDrawable 先行生成）",
    rroOverlay: null,
    dot: { cx: 60, cy: 26, r: 2.9 },
    glyphPaths: [
      {
        d: polygonPath(60, 61, 25, 8, 22.5),
        stroke: PALETTE.indigo,
        strokeWidth: 4.6,
        lineJoin: "round",
      },
      {
        d: polygonPath(60, 61, 14, 4, 0),
        stroke: PALETTE.sumi,
        strokeWidth: 3.6,
        lineJoin: "round",
      },
      {
        d: circlePath(60, 61, 4.4),
        fill: PALETTE.crimson,
        monoFill: true,
      },
    ],
  },

  // ---------- COMMS / WEB (6) ----------
  {
    appId: "browser",
    packageName: "org.lineageos.jelly",
    aliasPackages: ["network.awai.burauza", "com.android.browser"],
    displayNameJa: "ブラウザ",
    displayNameEn: "Browser",
    family: "comms",
    wagaraPattern: "seigaiha",
    wagaraLabelJa: "青海波",
    monSymbol: "羅針盤紋（紅北針）",
    svgFile: "org.lineageos.jelly.svg",
    monoSvgFile: "org.lineageos.jelly.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayJelly（mipmap-anydpi/ic_launcher.xml bg/fg/mono、apps/burauza 共通）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayJelly",
      targetPackage: "org.lineageos.jelly",
      overlayPackage: "network.awai.overlay.wagara.browser",
      hasMonochrome: true,
    },
    dot: { cx: 60, cy: 26, r: 2.9 },
    glyphPaths: [
      {
        d: circlePath(60, 61, 24),
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
      },
      {
        d: "M60 41L67 61H53Z",
        fill: PALETTE.crimson,
        monoFill: true,
      },
      {
        d: "M60 81L53 61H67Z",
        stroke: PALETTE.indigo,
        strokeWidth: 3.4,
        lineJoin: "round",
      },
      {
        d: circlePath(60, 61, 2.8),
        fill: PALETTE.washi,
        mono: false,
      },
    ],
  },
  {
    appId: "search",
    packageName: "network.awai.kensaku",
    aliasPackages: [],
    displayNameJa: "検索",
    displayNameEn: "Search",
    family: "comms",
    wagaraPattern: "asanoha",
    wagaraLabelJa: "麻の葉",
    monSymbol: "虫眼鏡紋",
    svgFile: "network.awai.kensaku.svg",
    monoSvgFile: "network.awai.kensaku.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "awai-app-asset",
    consumerNote: "apps/kensaku（標準13アプリ、assets/app-icons 連携済み）",
    rroOverlay: null,
    dot: { cx: 60, cy: 27, r: 2.9 },
    glyphPaths: [
      {
        d: circlePath(54, 56, 17),
        stroke: PALETTE.indigo,
        strokeWidth: 5.0,
      },
      {
        d: "M66.5 68.5L83 84",
        stroke: PALETTE.sumi,
        strokeWidth: 6.2,
        lineCap: "round",
      },
      {
        d: "M47 49C49.5 46.5 53 45.5 56 46",
        stroke: PALETTE.crimson,
        strokeWidth: 3.6,
        lineCap: "round",
      },
    ],
  },
  {
    appId: "mailer",
    packageName: "network.awai.otegami",
    aliasPackages: [],
    displayNameJa: "おてがみ",
    displayNameEn: "Mail",
    family: "comms",
    wagaraPattern: "yagasuri",
    wagaraLabelJa: "矢絣",
    monSymbol: "封書と紅封蝋",
    svgFile: "network.awai.otegami.svg",
    monoSvgFile: "network.awai.otegami.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "awai-app-asset",
    consumerNote: "apps/otegami（標準13アプリ、assets/app-icons 連携済み）",
    rroOverlay: null,
    dot: { cx: 60, cy: 29, r: 2.9 },
    glyphPaths: [
      {
        d: roundRectPath(31, 42, 58, 40, 5),
        stroke: PALETTE.indigo,
        strokeWidth: 4.5,
      },
      {
        d: "M33 45L60 66L87 45",
        stroke: PALETTE.indigo,
        strokeWidth: 4.2,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: circlePath(60, 66, 5.2),
        fill: PALETTE.crimson,
        monoFill: true,
      },
    ],
  },
  {
    appId: "chat",
    packageName: "network.awai.yoro",
    aliasPackages: ["com.android.messaging"],
    displayNameJa: "よろ",
    displayNameEn: "Messaging",
    family: "comms",
    wagaraPattern: "shippo",
    wagaraLabelJa: "七宝",
    monSymbol: "双吹出対話紋",
    svgFile: "network.awai.yoro.svg",
    monoSvgFile: "network.awai.yoro.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayMessaging → com.android.messaging（apps/yoro 共通）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayMessaging",
      targetPackage: "com.android.messaging",
      overlayPackage: "network.awai.overlay.wagara.chat",
      hasMonochrome: true,
    },
    dot: { cx: 60, cy: 27, r: 2.9 },
    glyphPaths: [
      {
        d: "M36 42H80C83.3 42 86 44.7 86 48V68C86 71.3 83.3 74 80 74H52L39 85V74H36C32.7 74 30 71.3 30 68V48C30 44.7 32.7 42 36 42Z",
        stroke: PALETTE.indigo,
        strokeWidth: 4.5,
        lineJoin: "round",
      },
      { d: circlePath(47, 58, 3.2), fill: PALETTE.indigo, monoFill: true },
      { d: circlePath(58, 58, 3.5), fill: PALETTE.crimson, monoFill: true },
      { d: circlePath(69, 58, 3.2), fill: PALETTE.indigo, monoFill: true },
    ],
  },
  {
    appId: "contacts",
    packageName: "com.android.contacts",
    aliasPackages: ["network.awai.renrakusaki"],
    displayNameJa: "連絡先",
    displayNameEn: "Contacts",
    family: "comms",
    wagaraPattern: "shippo",
    wagaraLabelJa: "七宝",
    monSymbol: "人縁紋と紅見出",
    svgFile: "com.android.contacts.svg",
    monoSvgFile: "com.android.contacts.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayContacts（mipmap-anydpi/ic_launcher.xml bg/fg/mono、apps/renrakusaki 共通）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayContacts",
      targetPackage: "com.android.contacts",
      overlayPackage: "network.awai.overlay.wagara.contacts",
      hasMonochrome: true,
    },
    dot: { cx: 60, cy: 26, r: 2.9 },
    glyphPaths: [
      {
        d: circlePath(58, 50, 10.5),
        stroke: PALETTE.indigo,
        strokeWidth: 4.6,
      },
      {
        d: "M37 81C37 69.5 46.4 63 58 63C69.6 63 79 69.5 79 81",
        stroke: PALETTE.indigo,
        strokeWidth: 4.6,
        lineCap: "round",
      },
      {
        d: "M82 47V57M82 63V70",
        stroke: PALETTE.crimson,
        strokeWidth: 4.2,
        lineCap: "round",
      },
    ],
  },
  {
    appId: "phone",
    packageName: "com.android.dialer",
    aliasPackages: [],
    displayNameJa: "電話",
    displayNameEn: "Phone",
    family: "comms",
    wagaraPattern: "seigaiha",
    wagaraLabelJa: "青海波",
    monSymbol: "受話器紋と響波",
    svgFile: "com.android.dialer.svg",
    monoSvgFile: "com.android.dialer.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayDialer（Dialer app/res/mipmap-anydpi/ic_launcher.xml bg/fg/mono）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayDialer",
      targetPackage: "com.android.dialer",
      overlayPackage: "network.awai.overlay.wagara.phone",
      hasMonochrome: true,
    },
    dot: { cx: 60, cy: 27, r: 2.9 },
    glyphPaths: [
      {
        d: "M42 39L50 47L44 55C48 63 55 70 63 74L71 68L79 76C78 82 72 86 66 85C49 82 36 69 33 52C32 46 36 40 42 39Z",
        stroke: PALETTE.indigo,
        strokeWidth: 4.5,
        lineJoin: "round",
      },
      {
        d: "M63 45C70 45 75 50 75 57",
        stroke: PALETTE.crimson,
        strokeWidth: 3.8,
        lineCap: "round",
      },
      {
        d: "M64 36C76 36 84 44 84 56",
        stroke: PALETTE.accentSky,
        strokeWidth: 3.4,
        lineCap: "round",
        mono: false,
      },
    ],
  },

  // ---------- MEDIA (6) ----------
  {
    appId: "music",
    packageName: "org.lineageos.twelve",
    aliasPackages: ["network.awai.ongaku", "com.android.music"],
    displayNameJa: "音楽",
    displayNameEn: "Music",
    family: "media",
    wagaraPattern: "seigaiha",
    wagaraLabelJa: "青海波",
    monSymbol: "連桁音符紋",
    svgFile: "org.lineageos.twelve.svg",
    monoSvgFile: "org.lineageos.twelve.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayTwelve（Twelve mipmap/ic_launcher.xml bg/fg/mono、apps/ongaku 共通）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayTwelve",
      targetPackage: "org.lineageos.twelve",
      overlayPackage: "network.awai.overlay.wagara.music",
      hasMonochrome: true,
    },
    dot: { cx: 60, cy: 26, r: 2.9 },
    glyphPaths: [
      {
        d: "M50 74V43L79 37V69",
        stroke: PALETTE.indigo,
        strokeWidth: 4.8,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M50 53L79 47",
        stroke: PALETTE.indigo,
        strokeWidth: 3.8,
        lineCap: "round",
        mono: false,
      },
      {
        d: circlePath(42, 74, 8),
        fill: PALETTE.indigo,
        monoFill: true,
      },
      {
        d: circlePath(71, 69, 8),
        fill: PALETTE.crimson,
        monoFill: true,
      },
    ],
  },
  {
    appId: "camera",
    packageName: "org.lineageos.aperture",
    aliasPackages: ["com.android.camera2"],
    displayNameJa: "カメラ",
    displayNameEn: "Camera",
    family: "media",
    wagaraPattern: "asanoha",
    wagaraLabelJa: "麻の葉",
    monSymbol: "六枚絞り紋",
    svgFile: "org.lineageos.aperture.svg",
    monoSvgFile: "org.lineageos.aperture.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayAperture（mipmap-anydpi/ic_launcher.xml bg/fg/mono）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayAperture",
      targetPackage: "org.lineageos.aperture",
      overlayPackage: "network.awai.overlay.wagara.camera",
      hasMonochrome: true,
    },
    dot: { cx: 60, cy: 27, r: 2.9 },
    glyphPaths: [
      {
        d: "M31 49H43L48 41H72L77 49H89V81H31Z",
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
        lineJoin: "round",
      },
      {
        d: circlePath(60, 64, 12.5),
        stroke: PALETTE.sumi,
        strokeWidth: 4.2,
      },
      {
        d: polygonPath(60, 64, 6.2, 6, 30),
        stroke: PALETTE.indigo,
        strokeWidth: 2.2,
        mono: false,
      },
      {
        d: circlePath(80, 56, 3.2),
        fill: PALETTE.crimson,
        monoFill: true,
      },
    ],
  },
  {
    appId: "photos",
    packageName: "org.lineageos.glimpse",
    aliasPackages: ["network.awai.shashin", "com.android.gallery3d"],
    displayNameJa: "写真",
    displayNameEn: "Photos",
    family: "media",
    wagaraPattern: "hishi",
    wagaraLabelJa: "菱",
    monSymbol: "額縁富士と日輪",
    svgFile: "org.lineageos.glimpse.svg",
    monoSvgFile: "org.lineageos.glimpse.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayGlimpse（mipmap-anydpi/ic_launcher.xml bg/fg/mono、apps/shashin 共通）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayGlimpse",
      targetPackage: "org.lineageos.glimpse",
      overlayPackage: "network.awai.overlay.wagara.photos",
      hasMonochrome: true,
    },
    dot: { cx: 60, cy: 27, r: 2.9 },
    glyphPaths: [
      {
        d: roundRectPath(32, 40, 56, 44, 6),
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
      },
      {
        d: "M35 76L51 56L62 69L70 60L85 76",
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: circlePath(71, 51, 5.2),
        fill: PALETTE.crimson,
        monoFill: true,
      },
    ],
  },
  {
    appId: "recorder",
    packageName: "org.lineageos.recorder",
    aliasPackages: [],
    displayNameJa: "録音",
    displayNameEn: "Recorder",
    family: "media",
    wagaraPattern: "seigaiha",
    wagaraLabelJa: "青海波",
    monSymbol: "収音筒と紅録音点",
    svgFile: "org.lineageos.recorder.svg",
    monoSvgFile: "org.lineageos.recorder.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayRecorder（mipmap-anydpi/ic_launcher.xml bg/fg/mono）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayRecorder",
      targetPackage: "org.lineageos.recorder",
      overlayPackage: "network.awai.overlay.wagara.recorder",
      hasMonochrome: true,
    },
    dot: { cx: 60, cy: 26, r: 2.9 },
    glyphPaths: [
      {
        d: roundRectPath(51, 36, 18, 30, 9),
        stroke: PALETTE.indigo,
        strokeWidth: 4.5,
      },
      {
        d: "M41 58C41 68.5 49.5 75 60 75C70.5 75 79 68.5 79 58",
        stroke: PALETTE.sumi,
        strokeWidth: 4.4,
        lineCap: "round",
      },
      {
        d: "M60 75V85M49 85H71",
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
        lineCap: "round",
      },
      {
        d: circlePath(60, 51, 3.6),
        fill: PALETTE.crimson,
        monoFill: true,
      },
    ],
  },
  {
    appId: "gaka",
    packageName: "network.awai.gaka",
    aliasPackages: [],
    displayNameJa: "Gaka",
    displayNameEn: "Gaka",
    family: "media",
    wagaraPattern: "hishi",
    wagaraLabelJa: "菱",
    monSymbol: "画筆と朱穂先紋",
    svgFile: "network.awai.gaka.svg",
    monoSvgFile: "network.awai.gaka.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayGaka（res/drawable/gaka_icon.xml 単一 VectorDrawable、AwaiStandardGaka.apk 対応）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayGaka",
      targetPackage: "network.awai.gaka",
      overlayPackage: "network.awai.overlay.wagara.gaka",
      mode: "drawable-vector",
      drawableName: "gaka_icon",
    },
    dot: { cx: 60, cy: 27, r: 2.9 },
    glyphPaths: [
      {
        d: "M53 69L79 39C81.2 36.5 85 36.5 87 39C89 41.2 88.8 45 86.2 47L59 74",
        stroke: PALETTE.indigo,
        strokeWidth: 4.5,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M54 68C46 66 40 72 39 81C48 82 56 79 59 73",
        fill: PALETTE.crimson,
        monoFill: true,
      },
      {
        d: "M35 55C35 45 43 38 53 38",
        stroke: PALETTE.accentIndigo,
        strokeWidth: 3.8,
        lineCap: "round",
        mono: false,
      },
    ],
  },
  {
    appId: "dougaka",
    packageName: "network.itonami.dougaka",
    aliasPackages: ["network.itonami.dougaka.preview"],
    displayNameJa: "Dougaka / dougaka Studio",
    displayNameEn: "Dougaka",
    family: "media",
    wagaraPattern: "ichimatsu",
    wagaraLabelJa: "市松",
    monSymbol: "カチンコと紅再生三角",
    svgFile: "network.itonami.dougaka.preview.svg",
    monoSvgFile: "network.itonami.dougaka.preview.mono.svg",
    baseBgHex: "#F4F4F3",
    reusedExisting: true,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "既存承認済 SVG を再利用 + RRO AwaiWagaraIconOverlayDougaka / DougakaPreview（mipmap-anydpi-v26/ic_launcher.xml）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayDougaka",
      targetPackage: "network.itonami.dougaka",
      overlayPackage: "network.awai.overlay.wagara.dougaka",
      mode: "mipmap-vector",
      hasRoundIcon: false,
    },
    extraRroOverlays: [
      {
        moduleName: "AwaiWagaraIconOverlayDougakaPreview",
        targetPackage: "network.itonami.dougaka.preview",
        overlayPackage: "network.awai.overlay.wagara.dougaka_preview",
        mode: "mipmap-vector",
        hasRoundIcon: false,
      },
    ],
    dot: null,
    glyphPaths: [
      {
        d: "M31 54H90M41 46V54M54 46V54M67 46V54M80 46V54M31 46H82L90 55V80H31V46Z",
        stroke: PALETTE.indigo,
        strokeWidth: 3.7,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M53 61L66 68L53 75V61Z",
        fill: PALETTE.crimson,
        monoFill: true,
      },
      {
        d: "M43 35H73",
        stroke: PALETTE.indigo,
        strokeWidth: 2.9,
        lineCap: "round",
        mono: false,
      },
    ],
  },

  // ---------- FILES / DOCS (4) ----------
  {
    appId: "files",
    packageName: "com.android.documentsui",
    aliasPackages: ["network.awai.fairu"],
    displayNameJa: "ファイル",
    displayNameEn: "Files",
    family: "files",
    wagaraPattern: "koushi",
    wagaraLabelJa: "格子",
    monSymbol: "紙挟み紋と紅見出",
    svgFile: "com.android.documentsui.svg",
    monoSvgFile: "com.android.documentsui.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RRO AwaiWagaraIconOverlayDocumentsUI（targetName=DocumentsUICustomization + overlayable.xml パッチで STATE_NO_IDMAP 解消）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayDocumentsUI",
      targetPackage: "com.android.documentsui",
      overlayPackage: "network.awai.overlay.wagara.files",
      hasMonochrome: true,
      targetName: "DocumentsUICustomization",
    },
    dot: { cx: 60, cy: 27, r: 2.9 },
    glyphPaths: [
      {
        d: "M31 46C31 43.2 33.2 41 36 41H53L59 48H84C86.8 48 89 50.2 89 53V77C89 79.8 86.8 82 84 82H36C33.2 82 31 79.8 31 77Z",
        stroke: PALETTE.indigo,
        strokeWidth: 4.5,
        lineJoin: "round",
      },
      {
        d: "M33 56H87",
        stroke: PALETTE.indigo,
        strokeWidth: 3.4,
      },
      {
        d: "M39 48H52",
        stroke: PALETTE.crimson,
        strokeWidth: 4.2,
        lineCap: "round",
      },
    ],
  },
  {
    appId: "drive",
    packageName: "network.awai.drive",
    aliasPackages: ["network.awai.hozon"],
    displayNameJa: "保存",
    displayNameEn: "Drive",
    family: "files",
    wagaraPattern: "koushi",
    wagaraLabelJa: "格子",
    monSymbol: "三連蔵紋",
    svgFile: "network.awai.drive.svg",
    monoSvgFile: "network.awai.drive.mono.svg",
    baseBgHex: "#FCF4F6",
    reusedExisting: true,
    shippedInRc145: true,
    consumerKind: "independent-repo",
    consumerNote: "network-awai/app-hozon（既存承認済 SVG を無変更で再利用）",
    rroOverlay: null,
    dot: null,
    glyphPaths: [
      {
        d: "M26 53L39 44L52 53L65 44L78 53L91 44L98 49",
        stroke: PALETTE.indigo,
        strokeWidth: 3.4,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M29 59H91M34 59V82H85V59M51 60V82M68 60V82",
        stroke: PALETTE.indigo,
        strokeWidth: 4.0,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M40 70H45M57 70H62M73 70H78",
        stroke: PALETTE.crimson,
        strokeWidth: 3.5,
        lineCap: "round",
      },
      {
        d: "M48 35H72",
        stroke: PALETTE.indigo,
        strokeWidth: 3.0,
        lineCap: "round",
        mono: false,
      },
    ],
  },
  {
    appId: "notes",
    packageName: "network.awai.memo",
    aliasPackages: [],
    displayNameJa: "メモ",
    displayNameEn: "Notes",
    family: "files",
    wagaraPattern: "koushi",
    wagaraLabelJa: "格子",
    monSymbol: "手帖と紅栞",
    svgFile: "network.awai.memo.svg",
    monoSvgFile: "network.awai.memo.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "awai-app-asset",
    consumerNote: "apps/memo（標準13アプリ、assets/app-icons 連携済み）",
    rroOverlay: null,
    dot: { cx: 60, cy: 26, r: 2.9 },
    glyphPaths: [
      {
        d: "M39 36H81V72L69 84H39Z",
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
        lineJoin: "round",
      },
      {
        d: "M69 84V72H81",
        stroke: PALETTE.indigo,
        strokeWidth: 3.8,
        lineJoin: "round",
      },
      {
        d: "M48 50H72M48 60H72M48 70H61",
        stroke: PALETTE.sumi,
        strokeWidth: 3.8,
        lineCap: "round",
      },
      {
        d: "M46 36V44",
        stroke: PALETTE.crimson,
        strokeWidth: 5.0,
        lineCap: "round",
      },
    ],
  },
  {
    appId: "bunsho",
    packageName: "network.awai.bunsho",
    aliasPackages: [],
    displayNameJa: "文書",
    displayNameEn: "Documents",
    family: "files",
    wagaraPattern: "yagasuri",
    wagaraLabelJa: "矢絣",
    monSymbol: "巻物文書と紅落款",
    svgFile: "network.awai.bunsho.svg",
    monoSvgFile: "network.awai.bunsho.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "awai-app-asset",
    consumerNote: "apps/bunsho（標準13アプリ、assets/app-icons 連携済み）",
    rroOverlay: null,
    dot: { cx: 60, cy: 26, r: 2.9 },
    glyphPaths: [
      {
        d: roundRectPath(37, 36, 46, 49, 4),
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
      },
      {
        d: "M46 49H74M46 59H74M46 69H60",
        stroke: PALETTE.sumi,
        strokeWidth: 3.6,
        lineCap: "round",
      },
      {
        d: "M65 66H75V76H65Z",
        fill: PALETTE.crimson,
        monoFill: true,
      },
    ],
  },

  // ---------- CALENDAR / SCHEDULE (2) ----------
  {
    appId: "calendar",
    packageName: "network.itonami.yotei",
    aliasPackages: ["network.awai.yotei", "org.lineageos.etar"],
    displayNameJa: "予定",
    displayNameEn: "Calendar",
    family: "calendar",
    wagaraPattern: "ichimatsu",
    wagaraLabelJa: "市松",
    monSymbol: "暦紋と紅三日月",
    svgFile: "network.itonami.yotei.svg",
    monoSvgFile: "network.itonami.yotei.mono.svg",
    baseBgHex: "#FCF4F6",
    reusedExisting: true,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "既存承認済 yotei SVG を無変更で再利用 + RRO AwaiWagaraIconOverlayEtar（upstream Etar は bg/fg のみ）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayEtar",
      targetPackage: "org.lineageos.etar",
      overlayPackage: "network.awai.overlay.wagara.calendar",
      hasMonochrome: false,
    },
    dot: null,
    glyphPaths: [
      {
        d: "M33 54H87M46 38V47M74 38V47M42 64H48M42 72H48M56 64H62M56 72H62M36 43H84C86.6667 43 88 44.3333 88 47V77C88 80.3333 86.3333 82 83 82H37C33.6667 82 32 80.3333 32 77V47C32 44.3333 33.3333 43 36 43Z",
        stroke: PALETTE.indigo,
        strokeWidth: 3.6,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M77.0004 60C72.0004 62 70.0004 69 73.0004 73C76.0004 77 82.0004 77 85.0004 73C78.0004 74 75.0004 68 77.0004 60Z",
        fill: PALETTE.crimson,
        monoFill: true,
      },
    ],
  },
  {
    appId: "chosei",
    packageName: "network.awai.chosei",
    aliasPackages: [],
    displayNameJa: "調整",
    displayNameEn: "Schedule Poll",
    family: "calendar",
    wagaraPattern: "hishi",
    wagaraLabelJa: "菱",
    monSymbol: "三段日程棒と紅菱印",
    svgFile: "network.awai.chosei.svg",
    monoSvgFile: "network.awai.chosei.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "awai-app-asset",
    consumerNote: "apps/chosei（標準13アプリ、assets/app-icons 連携済み）",
    rroOverlay: null,
    dot: { cx: 60, cy: 28, r: 2.9 },
    glyphPaths: [
      {
        d: "M34 46H82M34 61H66M34 76H76",
        stroke: PALETTE.indigo,
        strokeWidth: 5.2,
        lineCap: "round",
      },
      {
        d: "M76 54L84 61L76 68L68 61Z",
        fill: PALETTE.crimson,
        monoFill: true,
      },
    ],
  },
];

function escapeXml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function sha256(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

function svgPathAttrs(p: VectorPath): string {
  const attrs: string[] = [`d="${p.d}"`];
  if (p.fill) {
    attrs.push(`fill="${p.fill}"`);
    if (p.fillOpacity !== undefined) attrs.push(`fill-opacity="${p.fillOpacity}"`);
  }
  if (p.stroke) {
    attrs.push(`stroke="${p.stroke}"`);
    if (p.strokeWidth !== undefined) attrs.push(`stroke-width="${p.strokeWidth}"`);
    if (p.strokeOpacity !== undefined) attrs.push(`stroke-opacity="${p.strokeOpacity}"`);
    if (p.lineCap) attrs.push(`stroke-linecap="${p.lineCap}"`);
    if (p.lineJoin) attrs.push(`stroke-linejoin="${p.lineJoin}"`);
  }
  return attrs.join(" ");
}

function vdPathAttrs(p: VectorPath): string {
  const attrs: string[] = [`android:pathData="${p.d}"`];
  if (p.fill) {
    attrs.push(`android:fillColor="${p.fill}"`);
    if (p.fillOpacity !== undefined) attrs.push(`android:fillAlpha="${p.fillOpacity}"`);
  }
  if (p.stroke) {
    attrs.push(`android:strokeColor="${p.stroke}"`);
    if (p.strokeWidth !== undefined) attrs.push(`android:strokeWidth="${p.strokeWidth}"`);
    if (p.strokeOpacity !== undefined) attrs.push(`android:strokeAlpha="${p.strokeOpacity}"`);
    if (p.lineCap) attrs.push(`android:strokeLineCap="${p.lineCap}"`);
    if (p.lineJoin) attrs.push(`android:strokeLineJoin="${p.lineJoin}"`);
  }
  return attrs.join("\n        ");
}

/** 120×120 full-bleed SVG (only called for newly generated icons). */
export function renderFullSvg(spec: AppIconSpec): string {
  const clip0 = `clip0_${spec.appId.replace(/[^a-z0-9]/g, "_")}`;
  const clip1 = `clip1_${spec.appId.replace(/[^a-z0-9]/g, "_")}`;
  const ground = buildWagaraGround(spec.wagaraPattern);
  const groundLines = ground.map((p) => `      <path ${svgPathAttrs(p)}/>`).join("\n");
  const glyphLines = spec.glyphPaths.map((p) => `    <path ${svgPathAttrs(p)}/>`).join("\n");
  const dotLine = spec.dot
    ? `    <path d="${circlePath(spec.dot.cx, spec.dot.cy, spec.dot.r)}" fill="${PALETTE.crimson}"/>\n`
    : "";
  return (
    `<svg width="120" height="120" viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg">\n` +
    `  <title>${escapeXml(`${spec.displayNameEn} (${spec.packageName}) — ${spec.wagaraLabelJa} × ${spec.monSymbol}`)}</title>\n` +
    `  <g clip-path="url(#${clip0})">\n` +
    `    <rect width="120" height="120" fill="${spec.baseBgHex}"/>\n` +
    `    <g clip-path="url(#${clip1})">\n` +
    `${groundLines}\n` +
    `    </g>\n` +
    `    <path d="${OUTER_RING_PATH}" stroke="${PALETTE.indigo}" stroke-width="3.1"/>\n` +
    dotLine +
    `${glyphLines}\n` +
    `  </g>\n` +
    `  <defs>\n` +
    `    <clipPath id="${clip0}">\n` +
    `      <rect width="120" height="120" fill="white"/>\n` +
    `    </clipPath>\n` +
    `    <clipPath id="${clip1}">\n` +
    `      <rect width="120" height="120" fill="white"/>\n` +
    `    </clipPath>\n` +
    `  </defs>\n` +
    `</svg>\n`
  );
}

/** <=24px simplified monochrome SVG omitting ground pattern & outer ring. */
export function renderMonoSvg(spec: AppIconSpec, inkColor: string = PALETTE.sumi): string {
  const glyph = spec.glyphPaths
    .filter((p) => p.mono !== false)
    .map((p) => {
      const mp: VectorPath = {
        d: p.d,
        lineCap: p.lineCap ?? "round",
        lineJoin: p.lineJoin ?? "round",
      };
      if (p.monoFill || (p.fill && !p.stroke)) {
        mp.fill = inkColor;
      } else {
        mp.stroke = inkColor;
        mp.strokeWidth = Math.max(4.4, (p.strokeWidth ?? 4.2) * 1.15);
      }
      return `    <path ${svgPathAttrs(mp)}/>`;
    })
    .join("\n");
  // Map central [24..96] box cleanly into [0..24] (scale 1/3, translate -24).
  return (
    `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">\n` +
    `  <title>${escapeXml(`${spec.displayNameEn} mono (<=24px)`)}</title>\n` +
    `  <g transform="scale(0.3125) translate(-21.6 -22.6)">\n` +
    `${glyph}\n` +
    `  </g>\n` +
    `</svg>\n`
  );
}

/** Android Adaptive Icon background VectorDrawable (108dp × 108dp, pure <path>). */
export function renderVectorBackground(spec: AppIconSpec): string {
  const ground = buildWagaraGround(spec.wagaraPattern);
  const bgColor = spec.reusedExisting ? spec.baseBgHex : PALETTE.washi;
  const groundXml = ground
    .map((p) => `        <path\n        ${vdPathAttrs(p)} />`)
    .join("\n");
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<!-- Generated by scripts/design/generate-wagara-icons.mts (AWAI-3595). Do not hand-edit. -->\n` +
    `<vector xmlns:android="http://schemas.android.com/apk/res/android"\n` +
    `    android:width="108dp"\n` +
    `    android:height="108dp"\n` +
    `    android:viewportWidth="120"\n` +
    `    android:viewportHeight="120">\n` +
    `    <path\n` +
    `        android:fillColor="${bgColor}"\n` +
    `        android:pathData="M0,0H120V120H0Z" />\n` +
    `    <group android:name="wagara_${spec.wagaraPattern}">\n` +
    `        <clip-path android:pathData="M0,0H120V120H0Z" />\n` +
    `${groundXml}\n` +
    `    </group>\n` +
    `</vector>\n`
  );
}

/** Android Adaptive Icon foreground VectorDrawable (108dp × 108dp, safe-zone scaled). */
export function renderVectorForeground(spec: AppIconSpec): string {
  const dotXml = spec.dot
    ? `        <path\n            android:fillColor="${PALETTE.crimson}"\n            android:pathData="${circlePath(spec.dot.cx, spec.dot.cy, spec.dot.r)}" />\n`
    : "";
  const glyphXml = spec.glyphPaths
    .map((p) => `        <path\n        ${vdPathAttrs(p)} />`)
    .join("\n");
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<!-- Generated by scripts/design/generate-wagara-icons.mts (AWAI-3595). Do not hand-edit. -->\n` +
    `<vector xmlns:android="http://schemas.android.com/apk/res/android"\n` +
    `    android:width="108dp"\n` +
    `    android:height="108dp"\n` +
    `    android:viewportWidth="108"\n` +
    `    android:viewportHeight="108">\n` +
    `    <group\n` +
    `        android:name="mon_${spec.appId.replace(/[^a-z0-9]/g, "_")}"\n` +
    `        android:translateX="15.6"\n` +
    `        android:translateY="15.6"\n` +
    `        android:scaleX="0.64"\n` +
    `        android:scaleY="0.64">\n` +
    `        <path\n` +
    `            android:pathData="${OUTER_RING_PATH}"\n` +
    `            android:strokeColor="${PALETTE.indigo}"\n` +
    `            android:strokeWidth="3.1" />\n` +
    dotXml +
    `${glyphXml}\n` +
    `    </group>\n` +
    `</vector>\n`
  );
}

/** Android Adaptive Icon monochrome VectorDrawable (108dp × 108dp, simplified glyph only). */
export function renderVectorMonochrome(spec: AppIconSpec): string {
  const glyphXml = spec.glyphPaths
    .filter((p) => p.mono !== false)
    .map((p) => {
      const mp: VectorPath = {
        d: p.d,
        lineCap: p.lineCap ?? "round",
        lineJoin: p.lineJoin ?? "round",
      };
      if (p.monoFill || (p.fill && !p.stroke)) {
        mp.fill = PALETTE.sumi;
      } else {
        mp.stroke = PALETTE.sumi;
        mp.strokeWidth = Math.max(4.4, (p.strokeWidth ?? 4.2) * 1.15);
      }
      return `        <path\n        ${vdPathAttrs(mp)} />`;
    })
    .join("\n");
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<!-- Generated by scripts/design/generate-wagara-icons.mts (AWAI-3595). Do not hand-edit. -->\n` +
    `<vector xmlns:android="http://schemas.android.com/apk/res/android"\n` +
    `    android:width="108dp"\n` +
    `    android:height="108dp"\n` +
    `    android:viewportWidth="108"\n` +
    `    android:viewportHeight="108">\n` +
    `    <group\n` +
    `        android:name="mono_${spec.appId.replace(/[^a-z0-9]/g, "_")}"\n` +
    `        android:translateX="18"\n` +
    `        android:translateY="18"\n` +
    `        android:scaleX="0.6"\n` +
    `        android:scaleY="0.6">\n` +
    `${glyphXml}\n` +
    `    </group>\n` +
    `</vector>\n`
  );
}

/** Self-contained 108dp × 108dp Android VectorDrawable (bg + wagara + ring + glyph, zero @drawable refs). */
export function renderVectorComposite(spec: AppIconSpec): string {
  const ground = buildWagaraGround(spec.wagaraPattern);
  const bgColor = spec.reusedExisting ? spec.baseBgHex : PALETTE.washi;
  const groundXml = ground
    .map((p) => `        <path\n        ${vdPathAttrs(p)} />`)
    .join("\n");
  const dotXml = spec.dot
    ? `        <path\n            android:fillColor="${PALETTE.crimson}"\n            android:pathData="${circlePath(spec.dot.cx, spec.dot.cy, spec.dot.r)}" />\n`
    : "";
  const glyphXml = spec.glyphPaths
    .map((p) => `        <path\n        ${vdPathAttrs(p)} />`)
    .join("\n");
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<!-- Generated by scripts/design/generate-wagara-icons.mts (AWAI-3595). Do not hand-edit. -->\n` +
    `<vector xmlns:android="http://schemas.android.com/apk/res/android"\n` +
    `    android:width="108dp"\n` +
    `    android:height="108dp"\n` +
    `    android:viewportWidth="120"\n` +
    `    android:viewportHeight="120">\n` +
    `    <path\n` +
    `        android:fillColor="${bgColor}"\n` +
    `        android:pathData="M0,0H120V120H0Z" />\n` +
    `    <group android:name="wagara_${spec.wagaraPattern}">\n` +
    `        <clip-path android:pathData="M0,0H120V120H0Z" />\n` +
    `${groundXml}\n` +
    `    </group>\n` +
    `    <group android:name="mon_${spec.appId.replace(/[^a-z0-9]/g, "_")}">\n` +
    `        <path\n` +
    `            android:pathData="${OUTER_RING_PATH}"\n` +
    `            android:strokeColor="${PALETTE.indigo}"\n` +
    `            android:strokeWidth="3.1" />\n` +
    dotXml +
    `${glyphXml}\n` +
    `    </group>\n` +
    `</vector>\n`
  );
}

export function renderAdaptiveIconXml(): string {
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<!-- Generated by scripts/design/generate-wagara-icons.mts (AWAI-3595). Do not hand-edit. -->\n` +
    `<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n` +
    `    <background android:drawable="@drawable/ic_launcher_background" />\n` +
    `    <foreground android:drawable="@drawable/ic_launcher_foreground" />\n` +
    `    <monochrome android:drawable="@drawable/ic_launcher_monochrome" />\n` +
    `</adaptive-icon>\n`
  );
}

function renderRroAndroidBp(rro: RroSpec): string {
  return (
    `// Generated by scripts/design/generate-wagara-icons.mts (AWAI-3595). Do not hand-edit.\n` +
    `// SPDX-License-Identifier: Apache-2.0\n\n` +
    `runtime_resource_overlay {\n` +
    `    name: "${rro.moduleName}",\n` +
    `    product_specific: true,\n` +
    `}\n`
  );
}

function renderRroManifest(rro: RroSpec): string {
  const targetNameAttr = rro.targetName ? `\n        android:targetName="${rro.targetName}"` : "";
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<!-- Generated by scripts/design/generate-wagara-icons.mts (AWAI-3595). Do not hand-edit. -->\n` +
    `<manifest xmlns:android="http://schemas.android.com/apk/res/android"\n` +
    `    package="${rro.overlayPackage}">\n` +
    `    <application android:hasCode="false" />\n` +
    `    <overlay\n` +
    `        android:isStatic="true"\n` +
    `        android:priority="500"\n` +
    `        android:targetPackage="${rro.targetPackage}"${targetNameAttr} />\n` +
    `</manifest>\n`
  );
}

function gitBlobShortSha(content: string): string {
  const buf = Buffer.from(content, "utf8");
  return createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex").slice(0, 7);
}

function renderNewFilePatchBlock(relPath: string, content: string): string {
  const lines = content.replace(/\n$/, "").split("\n");
  return (
    `diff --git a/${relPath} b/${relPath}\n` +
    `new file mode 100644\n` +
    `index 0000000..${gitBlobShortSha(content)}\n` +
    `--- /dev/null\n` +
    `+++ b/${relPath}\n` +
    `@@ -0,0 +1,${lines.length} @@\n` +
    lines.map((l) => `+${l}`).join("\n") +
    `\n`
  );
}

function renderVirtioCommonPatch(mkContent: string, rroFiles: Map<string, string>): string {
  const blocks: string[] = [
    renderNewFilePatchBlock("wagara-icon-overlays/wagara-icon-overlays.mk", mkContent),
  ];
  for (const rel of [...rroFiles.keys()].sort()) {
    blocks.push(renderNewFilePatchBlock(rel, rroFiles.get(rel)!));
  }
  blocks.push(
    `diff --git a/device-common.mk b/device-common.mk\n` +
    `index f268ca5..0000000 100644\n` +
    `--- a/device-common.mk\n` +
    `+++ b/device-common.mk\n` +
    `@@ -63,5 +63,8 @@ PRODUCT_PACKAGES += \\\n` +
    `     fstab.virtio.gsi.sda.vendor_ramdisk \\\n` +
    `     fstab.virtio.gsi.vdc.vendor_ramdisk\n` +
    ` \n` +
    `+# AWAI-3595: Awai OS RC 146+ wagara mon launcher icon RRO overlays\n` +
    `+include $(COMMON_PATH)/wagara-icon-overlays/wagara-icon-overlays.mk\n` +
    `+\n` +
    ` # VINTF\n` +
    ` TARGET_FOLLOWS_LATEST_VINTF_TARGET_LEVEL := true\n`,
  );
  return blocks.join("");
}

export const VIRTIO_OVERLAY_PATCH_PATH = path.join(
  REPO_ROOT,
  "android/desktop/pc-ab-device/patches/virtio-common-awai-wagara-icon-overlays.patch",
);

export function buildOutputs(): { files: Map<string, string>; manifest: Record<string, unknown>; rroIndex: Record<string, unknown> } {
  const files = new Map<string, string>();
  const rroPatchFiles = new Map<string, string>();
  const rroEntries: Record<string, unknown>[] = [];
  const rroModules: string[] = [];

  const manifestApps = APP_INVENTORY.map((spec) => {
    const svgRel = `android/client/assets/app-icons/${spec.svgFile}`;
    const svgAbs = path.join(REPO_ROOT, svgRel);
    let svgContent: string;
    if (spec.reusedExisting) {
      if (!existsSync(svgAbs)) {
        throw new Error(`Reused existing approved SVG is missing: ${svgRel}`);
      }
      svgContent = readFileSync(svgAbs, "utf8");
    } else {
      svgContent = renderFullSvg(spec);
      files.set(svgRel, svgContent);
    }

    const monoRel = `android/client/assets/app-icons/${spec.monoSvgFile}`;
    const monoContent = renderMonoSvg(spec);
    files.set(monoRel, monoContent);

    const vecBase = `android/desktop/pc-ab-device/wagara-icon-overlays/vectors/${spec.appId}`;
    const bgRel = `${vecBase}/drawable/ic_launcher_background.xml`;
    const fgRel = `${vecBase}/drawable/ic_launcher_foreground.xml`;
    const mcRel = `${vecBase}/drawable/ic_launcher_monochrome.xml`;
    const aiRel = `${vecBase}/mipmap-anydpi-v26/ic_launcher.xml`;
    const airRel = `${vecBase}/mipmap-anydpi-v26/ic_launcher_round.xml`;

    const bgXml = renderVectorBackground(spec);
    const fgXml = renderVectorForeground(spec);
    const mcXml = renderVectorMonochrome(spec);
    const compositeXml = renderVectorComposite(spec);
    const aiXml = renderAdaptiveIconXml();

    files.set(bgRel, bgXml);
    files.set(fgRel, fgXml);
    files.set(mcRel, mcXml);
    files.set(aiRel, aiXml);
    files.set(airRel, aiXml);

    let rroSummary: Record<string, unknown> | null = null;
    for (const rro of allRrosForSpec(spec)) {
      const mode: RroMode = rro.mode ?? "adaptive-layers";
      rroModules.push(rro.moduleName);
      const rroBase = `android/desktop/pc-ab-device/wagara-icon-overlays/rro/${rro.moduleName}`;
      const patchPrefix = `wagara-icon-overlays/rro/${rro.moduleName}`;
      const bpContent = renderRroAndroidBp(rro);
      const manifestContent = renderRroManifest(rro);
      files.set(`${rroBase}/Android.bp`, bpContent);
      files.set(`${rroBase}/AndroidManifest.xml`, manifestContent);
      rroPatchFiles.set(`${patchPrefix}/Android.bp`, bpContent);
      rroPatchFiles.set(`${patchPrefix}/AndroidManifest.xml`, manifestContent);

      const overlaidResources: string[] = [];
      const digests: Record<string, string> = {};
      if (mode === "adaptive-layers") {
        const hasMono = Boolean(rro.hasMonochrome);
        files.set(`${rroBase}/res/drawable/ic_launcher_background.xml`, bgXml);
        files.set(`${rroBase}/res/drawable/ic_launcher_foreground.xml`, fgXml);
        rroPatchFiles.set(`${patchPrefix}/res/drawable/ic_launcher_background.xml`, bgXml);
        rroPatchFiles.set(`${patchPrefix}/res/drawable/ic_launcher_foreground.xml`, fgXml);
        overlaidResources.push("drawable/ic_launcher_background.xml", "drawable/ic_launcher_foreground.xml");
        digests.backgroundXml = sha256(bgXml);
        digests.foregroundXml = sha256(fgXml);
        if (hasMono) {
          files.set(`${rroBase}/res/drawable/ic_launcher_monochrome.xml`, mcXml);
          rroPatchFiles.set(`${patchPrefix}/res/drawable/ic_launcher_monochrome.xml`, mcXml);
          overlaidResources.push("drawable/ic_launcher_monochrome.xml");
          digests.monochromeXml = sha256(mcXml);
        }
      } else if (mode === "mipmap-vector") {
        files.set(`${rroBase}/res/mipmap-anydpi-v26/ic_launcher.xml`, compositeXml);
        rroPatchFiles.set(`${patchPrefix}/res/mipmap-anydpi-v26/ic_launcher.xml`, compositeXml);
        overlaidResources.push("mipmap-anydpi-v26/ic_launcher.xml");
        digests.compositeXml = sha256(compositeXml);
        if (rro.hasRoundIcon) {
          files.set(`${rroBase}/res/mipmap-anydpi-v26/ic_launcher_round.xml`, compositeXml);
          rroPatchFiles.set(`${patchPrefix}/res/mipmap-anydpi-v26/ic_launcher_round.xml`, compositeXml);
          overlaidResources.push("mipmap-anydpi-v26/ic_launcher_round.xml");
        }
      } else if (mode === "drawable-vector") {
        if (!rro.drawableName) throw new Error(`${rro.moduleName}: drawable-vector mode requires drawableName`);
        const rel = `res/drawable/${rro.drawableName}.xml`;
        files.set(`${rroBase}/${rel}`, compositeXml);
        rroPatchFiles.set(`${patchPrefix}/${rel}`, compositeXml);
        overlaidResources.push(`drawable/${rro.drawableName}.xml`);
        digests.compositeXml = sha256(compositeXml);
      }

      const entry: Record<string, unknown> = {
        appId: spec.appId,
        displayNameJa: spec.displayNameJa,
        moduleName: rro.moduleName,
        overlayPackage: rro.overlayPackage,
        targetPackage: rro.targetPackage,
        mode,
        priority: 500,
        isStatic: true,
        productSpecific: true,
        hasMonochrome: mode === "adaptive-layers" ? Boolean(rro.hasMonochrome) : false,
        ...(mode === "mipmap-vector" ? { hasRoundIcon: Boolean(rro.hasRoundIcon) } : {}),
        ...(mode === "drawable-vector" ? { drawableName: rro.drawableName } : {}),
        ...(rro.targetName ? { targetName: rro.targetName } : {}),
        moduleDir: rroBase,
        overlaidResources,
        sha256: digests,
      };
      rroEntries.push(entry);
      if (rro === spec.rroOverlay) {
        rroSummary = {
          moduleName: rro.moduleName,
          targetPackage: rro.targetPackage,
          overlayPackage: rro.overlayPackage,
          mode,
          hasMonochrome: mode === "adaptive-layers" ? Boolean(rro.hasMonochrome) : false,
          ...(mode === "mipmap-vector" ? { hasRoundIcon: Boolean(rro.hasRoundIcon) } : {}),
          ...(mode === "drawable-vector" ? { drawableName: rro.drawableName } : {}),
          ...(rro.targetName ? { targetName: rro.targetName } : {}),
          moduleDir: rroBase,
        };
      }
    }

    return {
      appId: spec.appId,
      packageName: spec.packageName,
      aliasPackages: spec.aliasPackages,
      displayNameJa: spec.displayNameJa,
      displayNameEn: spec.displayNameEn,
      family: spec.family,
      wagaraPattern: spec.wagaraPattern,
      wagaraLabelJa: spec.wagaraLabelJa,
      monSymbol: spec.monSymbol,
      palette: {
        base: spec.baseBgHex,
        indigo: PALETTE.indigo,
        crimson: PALETTE.crimson,
        sumi: PALETTE.sumi,
        ...(spec.appId === "itonami"
          ? { accentIndigo: PALETTE.accentIndigo, accentSky: PALETTE.accentSky }
          : {}),
      },
      svgPath: svgRel,
      monoSvgPath: monoRel,
      vectorDrawablePaths: {
        background: bgRel,
        foreground: fgRel,
        monochrome: mcRel,
        adaptiveIcon: aiRel,
        adaptiveIconRound: airRel,
      },
      reusedExisting: spec.reusedExisting,
      shippedInRc145: spec.shippedInRc145,
      consumerKind: spec.consumerKind,
      consumerNote: spec.consumerNote,
      rroOverlay: rroSummary,
      sha256: {
        svg: sha256(svgContent),
        monoSvg: sha256(monoContent),
        vectorBackground: sha256(bgXml),
        vectorForeground: sha256(fgXml),
        vectorMonochrome: sha256(mcXml),
      },
    };
  });

  const reusedCount = APP_INVENTORY.filter((s) => s.reusedExisting).length;
  const manifest = {
    schema: "awai.wagara-app-icons.v1",
    issueKey: "AWAI-3595",
    itemRef: "item:1424",
    designSsot: "docs/otehon/itonami-brand-mon-h-20261208.md",
    generator: "scripts/design/generate-wagara-icons.mts",
    canvas: { width: 120, height: 120, outerRingRadius: 45, outerRingStrokeWidth: 3.1, monoViewBox: "0 0 24 24" },
    palette: PALETTE,
    counts: {
      total: APP_INVENTORY.length,
      reusedExisting: reusedCount,
      newlyGenerated: APP_INVENTORY.length - reusedCount,
      monoGenerated: APP_INVENTORY.length,
      vectorDrawableSets: APP_INVENTORY.length,
      rroOverlayCount: rroEntries.length,
    },
    apps: manifestApps,
  };

  const rroIndex = {
    schema: "awai.wagara-icon-rro-overlays.v1",
    issueKey: "AWAI-3595",
    targetBuild: "RC 147+",
    makefilePath: "android/desktop/pc-ab-device/wagara-icon-overlays/wagara-icon-overlays.mk",
    count: rroEntries.length,
    overlays: rroEntries,
  };

  const sortedModules = [...rroModules].sort();
  const mkContent =
    `# Generated by scripts/design/generate-wagara-icons.mts (AWAI-3595). Do not hand-edit.\n` +
    `# Include from device-common.mk for Awai OS RC 147+ to apply wagara mon launcher icon RROs.\n\n` +
    `PRODUCT_PACKAGES += \\\n` +
    sortedModules.map((m, i) => `    ${m}${i < sortedModules.length - 1 ? " \\" : ""}`).join("\n") +
    `\n`;

  files.set("android/client/assets/app-icons/manifest.json", JSON.stringify(manifest, null, 2) + "\n");
  files.set("android/desktop/pc-ab-device/wagara-icon-overlays/wagara-icon-overlays.json", JSON.stringify(rroIndex, null, 2) + "\n");
  files.set("android/desktop/pc-ab-device/wagara-icon-overlays/wagara-icon-overlays.mk", mkContent);
  files.set(
    "android/desktop/pc-ab-device/patches/virtio-common-awai-wagara-icon-overlays.patch",
    renderVirtioCommonPatch(mkContent, rroPatchFiles),
  );

  return { files, manifest, rroIndex };
}

function inlineSvg(svg: string, cls: string, size: number): string {
  return svg.replace(
    /<svg\b([^>]*)>/,
    (_, attrs: string) =>
      `<svg class="${cls}" width="${size}" height="${size}"${attrs.replace(/\s(width|height)="[^"]*"/g, "")}>`,
  );
}

/** Generate standalone zero-CDN HTML contact sheet for owner visual review. */
export function renderContactSheetHtml(): string {
  const reusedCount = APP_INVENTORY.filter((s) => s.reusedExisting).length;
  const rroCount = APP_INVENTORY.filter((s) => s.rroOverlay !== null).length;
  const newCount = APP_INVENTORY.length - reusedCount;

  const cards = APP_INVENTORY.map((spec) => {
    const svgPath = path.join(APP_ICONS_DIR, spec.svgFile);
    const rawSvg = spec.reusedExisting ? readFileSync(svgPath, "utf8") : renderFullSvg(spec);
    const monoDark = renderMonoSvg(spec, PALETTE.sumi);
    const monoLight = renderMonoSvg(spec, PALETTE.washi);
    // Namespace clipPath IDs per preview slot so inline SVGs never collide in one HTML DOM.
    const slotSvg = (slot: string, cls: string, size: number) =>
      inlineSvg(
        rawSvg
          .replaceAll(/id="(clip[^"]+)"/g, `id="$1_${spec.appId}_${slot}"`)
          .replaceAll(/url\(#(clip[^)]+)\)/g, `url(#$1_${spec.appId}_${slot})`),
        cls,
        size,
      );
    const badges: string[] = [];
    badges.push(
      spec.reusedExisting
        ? `<span class="badge reused">再利用 / Approved</span>`
        : `<span class="badge new">新規生成</span>`,
    );
    if (spec.rroOverlay) {
      badges.push(`<span class="badge rro">RRO: ${escapeXml(spec.rroOverlay.moduleName)}</span>`);
    } else if (!spec.shippedInRc145) {
      badges.push(`<span class="badge future">未同梱（先行生成）</span>`);
    }
    const aliasText = spec.aliasPackages.length ? spec.aliasPackages.join(", ") : "—";
    return (
      `      <article class="card" data-family="${spec.family}" data-status="${spec.reusedExisting ? "reused" : "new"}" data-rro="${spec.rroOverlay ? "yes" : "no"}">\n` +
      `        <header class="card-head">\n` +
      `          <div>\n` +
      `            <h2 class="name">${escapeXml(spec.displayNameJa)} <span class="en">${escapeXml(spec.displayNameEn)}</span></h2>\n` +
      `            <p class="pkg">${escapeXml(spec.packageName)}</p>\n` +
      `          </div>\n` +
      `          <div class="badges">${badges.join("")}</div>\n` +
      `        </header>\n` +
      `        <div class="previews">\n` +
      `          <div class="cell"><div class="frame light lg">${slotSvg("120", "ic", 120)}</div><span>120px</span></div>\n` +
      `          <div class="cell"><div class="frame light md">${slotSvg("48", "ic", 48)}</div><span>48px</span></div>\n` +
      `          <div class="cell"><div class="frame circle">${slotSvg("cir", "ic", 56)}</div><span>Circle</span></div>\n` +
      `          <div class="cell"><div class="frame squircle">${slotSvg("sqr", "ic", 56)}</div><span>Squircle</span></div>\n` +
      `          <div class="cell"><div class="frame dark">${slotSvg("dk", "ic", 48)}${inlineSvg(monoLight, "mono", 24)}</div><span>Dark + 24</span></div>\n` +
      `          <div class="cell"><div class="frame mono-box">${inlineSvg(monoDark, "mono", 24)}</div><span>24px Mono</span></div>\n` +
      `        </div>\n` +
      `        <dl class="meta">\n` +
      `          <div><dt>和柄</dt><dd>${escapeXml(spec.wagaraLabelJa)} (<code>${spec.wagaraPattern}</code>)</dd></div>\n` +
      `          <div><dt>紋意匠</dt><dd>${escapeXml(spec.monSymbol)}</dd></div>\n` +
      `          <div><dt>別名</dt><dd class="mono-text">${escapeXml(aliasText)}</dd></div>\n` +
      `          <div><dt>統合先</dt><dd>${escapeXml(spec.consumerNote)}</dd></div>\n` +
      `        </dl>\n` +
      `      </article>`
    );
  }).join("\n");

  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Awai OS 初期アプリ 和柄紋ロゴ コンタクトシート（AWAI-3595）</title>
<style>
  :root {
    --washi: #F7F7F7;
    --paper: #FFFFFF;
    --indigo: #1E50A2;
    --crimson: #BC002D;
    --sumi: #0F172A;
    --muted: #475569;
    --border: rgba(30, 80, 162, 0.16);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 28px 24px 56px;
    background: var(--washi);
    color: var(--sumi);
    font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Noto Sans JP", sans-serif;
    line-height: 1.45;
  }
  .wrap { max-width: 1380px; margin: 0 auto; }
  .hero {
    display: flex; flex-wrap: wrap; justify-content: space-between; gap: 16px;
    padding-bottom: 18px; margin-bottom: 20px; border-bottom: 2px solid var(--indigo);
  }
  .hero h1 { margin: 0 0 4px; font-size: 24px; letter-spacing: 0.02em; color: var(--sumi); }
  .hero p { margin: 0; color: var(--muted); font-size: 13px; }
  .stats { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  .stat {
    background: var(--paper); border: 1px solid var(--border); border-radius: 10px;
    padding: 8px 12px; font-size: 12px; color: var(--muted);
  }
  .stat strong { display: block; font-size: 18px; color: var(--indigo); }
  .stat.crimson strong { color: var(--crimson); }
  .swatches { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 16px; }
  .swatch {
    display: inline-flex; align-items: center; gap: 6px; font-size: 12px;
    background: var(--paper); border: 1px solid var(--border); border-radius: 999px; padding: 4px 10px;
  }
  .swatch i { width: 12px; height: 12px; border-radius: 50%; border: 1px solid rgba(0,0,0,0.12); display: inline-block; }
  .filters { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 20px; }
  .filters button {
    border: 1px solid var(--border); background: var(--paper); color: var(--sumi);
    padding: 6px 12px; border-radius: 999px; font-size: 12px; cursor: pointer;
  }
  .filters button.active { background: var(--indigo); color: #fff; border-color: var(--indigo); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(410px, 1fr)); gap: 16px; }
  .card {
    background: var(--paper); border: 1px solid var(--border); border-radius: 14px;
    padding: 14px; display: flex; flex-direction: column; gap: 12px;
  }
  .card[hidden] { display: none; }
  .card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
  .name { margin: 0; font-size: 16px; }
  .name .en { font-size: 12px; font-weight: 500; color: var(--muted); }
  .pkg { margin: 2px 0 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--indigo); }
  .badges { display: flex; flex-wrap: wrap; gap: 4px; justify-content: flex-end; }
  .badge { font-size: 10px; padding: 2px 7px; border-radius: 999px; border: 1px solid var(--border); white-space: nowrap; }
  .badge.reused { background: #E8EEF9; color: var(--indigo); border-color: var(--indigo); font-weight: 600; }
  .badge.new { background: #FCE8EC; color: var(--crimson); border-color: rgba(188,0,45,0.35); font-weight: 600; }
  .badge.rro { background: #0F172A; color: #fff; border-color: #0F172A; }
  .badge.future { background: #F1F5F9; color: var(--muted); }
  .previews { display: grid; grid-template-columns: 126px repeat(5, 1fr); gap: 8px; align-items: end; }
  .cell { display: flex; flex-direction: column; align-items: center; gap: 4px; font-size: 10px; color: var(--muted); }
  .frame { display: flex; align-items: center; justify-content: center; gap: 6px; border: 1px solid var(--border); border-radius: 8px; }
  .frame.light.lg { width: 124px; height: 124px; padding: 2px; background: #fff; }
  .frame.light.md { width: 56px; height: 56px; background: #fff; }
  .frame.circle { width: 56px; height: 56px; border-radius: 50%; overflow: hidden; background: var(--washi); }
  .frame.squircle { width: 56px; height: 56px; border-radius: 26%; overflow: hidden; background: var(--washi); }
  .frame.dark { width: 82px; height: 56px; background: var(--sumi); border-color: var(--sumi); padding: 4px; }
  .frame.dark .ic { border-radius: 10px; }
  .frame.mono-box { width: 46px; height: 56px; background: #fff; }
  .meta { display: grid; grid-template-columns: 1fr; gap: 3px; margin: 0; font-size: 11px; border-top: 1px dashed var(--border); padding-top: 8px; }
  .meta div { display: grid; grid-template-columns: 52px 1fr; gap: 8px; }
  .meta dt { color: var(--muted); font-weight: 600; }
  .meta dd { margin: 0; color: var(--sumi); word-break: break-word; }
  .mono-text, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; }
  @media (max-width: 720px) {
    .grid { grid-template-columns: 1fr; }
    .previews { grid-template-columns: repeat(3, 1fr); }
    .frame.light.lg { grid-column: span 1; width: 100%; height: auto; }
  }
</style>
</head>
<body>
<div class="wrap">
  <header class="hero">
    <div>
      <h1>Awai OS 初期アプリ 和柄紋ロゴ コンタクトシート</h1>
      <p>AWAI-3595 / item:1424 ・ 正本仕様: <code>docs/otehon/itonami-brand-mon-h-20261208.md</code> ・ 外部CDNなし・純ベクターSVG</p>
    </div>
    <div class="stats">
      <div class="stat"><strong>${APP_INVENTORY.length}</strong>合計アプリ</div>
      <div class="stat"><strong>${reusedCount}</strong>既存承認再利用</div>
      <div class="stat crimson"><strong>${newCount}</strong>新規生成</div>
      <div class="stat"><strong>${rroCount}</strong>RC 146+ RRO</div>
    </div>
  </header>
  <div class="swatches">
    <span class="swatch"><i style="background:#F7F7F7"></i>和紙白 #F7F7F7</span>
    <span class="swatch"><i style="background:#1E50A2"></i>藍色 #1E50A2</span>
    <span class="swatch"><i style="background:#BC002D"></i>紅点 #BC002D</span>
    <span class="swatch"><i style="background:#0F172A"></i>墨黒 #0F172A</span>
    <span class="swatch"><i style="background:#6366F1"></i>indigo #6366F1</span>
    <span class="swatch"><i style="background:#0284C7"></i>sky #0284C7</span>
  </div>
  <nav class="filters" aria-label="Filter icons">
    <button type="button" class="active" data-filter="all">すべて (${APP_INVENTORY.length})</button>
    <button type="button" data-filter="new">新規生成 (${newCount})</button>
    <button type="button" data-filter="reused">既存承認再利用 (${reusedCount})</button>
    <button type="button" data-filter="rro">RRO対象 (${rroCount})</button>
    <button type="button" data-filter="core">Core</button>
    <button type="button" data-filter="system">System</button>
    <button type="button" data-filter="comms">Comms/Web</button>
    <button type="button" data-filter="media">Media</button>
    <button type="button" data-filter="files">Files/Docs</button>
    <button type="button" data-filter="calendar">Calendar</button>
  </nav>
  <main class="grid" id="grid">
${cards}
  </main>
</div>
<script>
  const buttons = document.querySelectorAll('.filters button');
  const cards = document.querySelectorAll('.card');
  buttons.forEach(btn => {
    btn.addEventListener('click', () => {
      buttons.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const f = btn.dataset.filter;
      cards.forEach(c => {
        const show =
          f === 'all' ||
          (f === 'new' && c.dataset.status === 'new') ||
          (f === 'reused' && c.dataset.status === 'reused') ||
          (f === 'rro' && c.dataset.rro === 'yes') ||
          c.dataset.family === f;
        c.hidden = !show;
      });
    });
  });
</script>
</body>
</html>
`;
}

export const COMPACT_FEATURED_APP_IDS = [
  "itonami",
  "dougaka",
  "gaka",
  "murakumo",
  "murakumo-net",
  "kaisha",
  "reuse",
  "store",
  "drive",
  "appearance",
  "files",
] as const;

function svgInnerContent(svg: string): string {
  return svg
    .replace(/^\s*<\?xml[^?]*\?>\s*/, "")
    .replace(/^\s*<svg\b[^>]*>/, "")
    .replace(/<\/svg>\s*$/, "");
}

/** Compact (< 512 KB) standalone HTML contact sheet using <defs><symbol> + <use href> and Orca theme vars. */
export function renderCompactContactSheetHtml(): string {
  const byId = new Map(APP_INVENTORY.map((s) => [s.appId, s]));
  const featured = COMPACT_FEATURED_APP_IDS.map((id) => {
    const spec = byId.get(id);
    if (!spec) throw new Error(`Missing featured appId in APP_INVENTORY: ${id}`);
    return spec;
  });

  const symbols: string[] = [];
  const cards: string[] = [];
  for (const spec of featured) {
    const symSafe = spec.appId.replace(/[^a-z0-9-]/g, "_");
    const svgPath = path.join(APP_ICONS_DIR, spec.svgFile);
    const rawSvg = spec.reusedExisting ? readFileSync(svgPath, "utf8") : renderFullSvg(spec);
    const namespacedInner = svgInnerContent(rawSvg)
      .replaceAll(/id="(clip[^"]+)"/g, `id="$1_${symSafe}"`)
      .replaceAll(/url\(#(clip[^)]+)\)/g, `url(#$1_${symSafe})`);
    const monoInner = svgInnerContent(renderMonoSvg(spec, "currentColor"));
    symbols.push(
      `    <symbol id="ic-${symSafe}" viewBox="0 0 120 120">${namespacedInner}</symbol>\n` +
      `    <symbol id="mono-${symSafe}" viewBox="0 0 24 24">${monoInner}</symbol>`,
    );

    const badges: string[] = [];
    if (spec.appId === "itonami") {
      badges.push(`<span class="badge exclusive">Candidate H 専用</span>`);
    } else if (spec.reusedExisting) {
      badges.push(`<span class="badge reused">再利用 / Approved</span>`);
    } else {
      badges.push(`<span class="badge new">固有新規紋</span>`);
    }
    if (spec.rroOverlay) {
      const extraCount = spec.extraRroOverlays?.length ?? 0;
      const label = spec.rroOverlay.targetName
        ? `RRO: overlayable fix`
        : extraCount > 0
          ? `RRO ×${1 + extraCount} (studio + preview)`
          : `RRO: ${spec.rroOverlay.mode ?? "adaptive-layers"}`;
      badges.push(`<span class="badge rro">${escapeXml(label)}</span>`);
    } else if (spec.appId === "store") {
      badges.push(`<span class="badge home">Home tile CSS</span>`);
    }
    const rros = allRrosForSpec(spec);
    const rroText = rros.length
      ? rros.map((r) => `${r.moduleName} → ${r.targetPackage}${r.targetName ? ` (${r.targetName})` : ""}`).join(" / ")
      : spec.appId === "store"
        ? "Awai Home tile (agent-home.css); Store vc=18 は @android:drawable/ic_menu_today"
        : "所有リポジトリ原画そのまま";

    cards.push(
      `      <article class="card" data-app="${symSafe}">\n` +
      `        <header class="card-head">\n` +
      `          <div>\n` +
      `            <h2 class="name">${escapeXml(spec.displayNameJa)}</h2>\n` +
      `            <p class="pkg">${escapeXml(spec.packageName)}</p>\n` +
      `          </div>\n` +
      `          <div class="badges">${badges.join("")}</div>\n` +
      `        </header>\n` +
      `        <div class="previews">\n` +
      `          <div class="cell"><div class="frame light lg"><svg width="96" height="96"><use href="#ic-${symSafe}"/></svg></div><span>96px</span></div>\n` +
      `          <div class="cell"><div class="frame light sm"><svg width="48" height="48"><use href="#ic-${symSafe}"/></svg></div><span>48px</span></div>\n` +
      `          <div class="cell"><div class="frame circle"><svg width="48" height="48"><use href="#ic-${symSafe}"/></svg></div><span>Circle</span></div>\n` +
      `          <div class="cell"><div class="frame squircle"><svg width="48" height="48"><use href="#ic-${symSafe}"/></svg></div><span>Squircle</span></div>\n` +
      `          <div class="cell"><div class="frame dark"><svg width="40" height="40"><use href="#ic-${symSafe}"/></svg><svg class="mono-inv" width="20" height="20"><use href="#mono-${symSafe}"/></svg></div><span>Dark</span></div>\n` +
      `          <div class="cell"><div class="frame mono-box"><svg class="mono-ink" width="24" height="24"><use href="#mono-${symSafe}"/></svg></div><span>24px</span></div>\n` +
      `        </div>\n` +
      `        <dl class="meta">\n` +
      `          <div><dt>和柄 / 紋</dt><dd>${escapeXml(spec.wagaraLabelJa)} (<code>${spec.wagaraPattern}</code>) ・ ${escapeXml(spec.monSymbol)}</dd></div>\n` +
      `          <div><dt>適用経路</dt><dd class="mono-text">${escapeXml(rroText)}</dd></div>\n` +
      `        </dl>\n` +
      `      </article>`,
    );
  }

  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Awai OS RC 147+ アプリ別固有 和柄紋ロゴ 確認シート（AWAI-3595）</title>
<style>
  :root {
    --bg: var(--orca-bg, #F7F7F7);
    --surface: var(--orca-surface, #FFFFFF);
    --text: var(--orca-text, #0F172A);
    --muted: var(--orca-muted, #475569);
    --border: var(--orca-border, rgba(30, 80, 162, 0.16));
    --accent: var(--orca-accent, #1E50A2);
    --crimson: #BC002D;
    --dark-chip: #0F172A;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: var(--orca-bg, #0B1220);
      --surface: var(--orca-surface, #131D30);
      --text: var(--orca-text, #F1F5F9);
      --muted: var(--orca-muted, #94A3B8);
      --border: var(--orca-border, rgba(148, 163, 184, 0.24));
      --accent: var(--orca-accent, #7AA2F7);
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 20px 18px 40px;
    background: var(--bg); color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Noto Sans JP", sans-serif;
    line-height: 1.4;
  }
  .wrap { max-width: 1280px; margin: 0 auto; }
  .hero {
    display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 12px;
    padding-bottom: 14px; margin-bottom: 16px; border-bottom: 2px solid var(--accent);
  }
  .hero h1 { margin: 0 0 4px; font-size: 20px; }
  .hero p { margin: 0; font-size: 12.5px; color: var(--muted); }
  .pills { display: flex; flex-wrap: wrap; gap: 6px; }
  .pill {
    font-size: 11px; padding: 4px 10px; border-radius: 999px;
    border: 1px solid var(--border); background: var(--surface); color: var(--text);
  }
  .pill.removed { border-color: rgba(188, 0, 45, 0.4); color: var(--crimson); font-weight: 600; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 12px; }
  .card {
    background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
    padding: 12px; display: flex; flex-direction: column; gap: 10px;
  }
  .card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
  .name { margin: 0; font-size: 15px; }
  .pkg { margin: 2px 0 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; color: var(--accent); }
  .badges { display: flex; flex-wrap: wrap; gap: 4px; justify-content: flex-end; }
  .badge { font-size: 9.5px; padding: 2px 6px; border-radius: 999px; border: 1px solid var(--border); white-space: nowrap; }
  .badge.exclusive { background: #E0E7FF; color: #312E81; border-color: #6366F1; font-weight: 600; }
  .badge.reused { background: #E8EEF9; color: #1E50A2; border-color: #1E50A2; font-weight: 600; }
  .badge.new { background: #FCE8EC; color: var(--crimson); border-color: rgba(188, 0, 45, 0.4); font-weight: 600; }
  .badge.rro { background: var(--dark-chip); color: #F7F7F7; border-color: var(--dark-chip); }
  .badge.home { background: #E2E8F0; color: #0F172A; }
  .previews { display: grid; grid-template-columns: 100px repeat(5, 1fr); gap: 6px; align-items: end; }
  .cell { display: flex; flex-direction: column; align-items: center; gap: 3px; font-size: 10px; color: var(--muted); }
  .frame { display: flex; align-items: center; justify-content: center; gap: 4px; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; background: #FFFFFF; }
  .frame.light.lg { width: 100px; height: 100px; padding: 2px; }
  .frame.light.sm { width: 52px; height: 52px; }
  .frame.circle { width: 52px; height: 52px; border-radius: 50%; }
  .frame.squircle { width: 52px; height: 52px; border-radius: 26%; }
  .frame.dark { width: 70px; height: 52px; background: var(--dark-chip); border-color: var(--dark-chip); }
  .frame.mono-box { width: 42px; height: 52px; }
  .mono-ink { color: #0F172A; }
  .mono-inv { color: #F7F7F7; }
  .meta { display: grid; gap: 2px; margin: 0; font-size: 10.5px; border-top: 1px dashed var(--border); padding-top: 6px; }
  .meta div { display: grid; grid-template-columns: 58px 1fr; gap: 6px; }
  .meta dt { color: var(--muted); font-weight: 600; }
  .meta dd { margin: 0; word-break: break-word; }
  .mono-text, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10px; }
</style>
</head>
<body>
<svg width="0" height="0" style="position:absolute;overflow:hidden" aria-hidden="true">
  <defs>
${symbols.join("\n")}
  </defs>
</svg>
<div class="wrap">
  <header class="hero">
    <div>
      <h1>Awai OS RC 147+ アプリ別固有 和柄紋ロゴ 確認シート（AWAI-3595）</h1>
      <p>Candidate H 二重波（≈）は <code>network.itonami.app</code> 専用・全 ${APP_INVENTORY.length} アプリ一意 SVG / VectorDrawable・RRO ${APP_INVENTORY.reduce((n, s) => n + allRrosForSpec(s).length, 0)} モジュール</p>
    </div>
    <div class="pills">
      <span class="pill removed">AudioFX (org.lineageos.audiofx) 除去済</span>
      <span class="pill">DocumentsUI STATE_NO_IDMAP 解消</span>
      <span class="pill">外部CDNゼロ / &lt;defs&gt;&lt;symbol&gt; + &lt;use&gt;</span>
    </div>
  </header>
  <main class="grid">
${cards.join("\n")}
  </main>
</div>
</body>
</html>
`;
}

function main(argv: string[]): number {
  const mode = argv[0];
  if (mode === "--write") {
    const { files, manifest } = buildOutputs();
    for (const [rel, content] of files) {
      const abs = path.join(REPO_ROOT, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, content, "utf8");
    }
    console.log(JSON.stringify({ mode: "write", filesWritten: files.size, counts: manifest.counts }));
    return 0;
  }
  if (mode === "--check") {
    const { files, manifest } = buildOutputs();
    const mismatches: string[] = [];
    for (const [rel, expected] of files) {
      const abs = path.join(REPO_ROOT, rel);
      if (!existsSync(abs)) {
        mismatches.push(`MISSING: ${rel}`);
        continue;
      }
      const actual = readFileSync(abs, "utf8");
      if (sha256(actual) !== sha256(expected)) {
        mismatches.push(`DRIFT: ${rel}`);
      }
    }
    if (mismatches.length > 0) {
      console.error(`wagara-icons --check FAILED (${mismatches.length} mismatches):`);
      for (const m of mismatches) console.error(`  ${m}`);
      return 1;
    }
    console.log(JSON.stringify({ mode: "check", ok: true, filesVerified: files.size, counts: manifest.counts }));
    return 0;
  }
  if (mode === "--contact-sheet") {
    const outPath = argv[1];
    if (!outPath) {
      console.error("usage: generate-wagara-icons.mts --contact-sheet <output-html-path>");
      return 2;
    }
    const html = renderContactSheetHtml();
    mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    writeFileSync(outPath, html, "utf8");
    console.log(JSON.stringify({ mode: "contact-sheet", outPath, bytes: Buffer.byteLength(html), apps: APP_INVENTORY.length }));
    return 0;
  }
  if (mode === "--compact-contact-sheet") {
    const outPath = argv[1];
    if (!outPath) {
      console.error("usage: generate-wagara-icons.mts --compact-contact-sheet <output-html-path>");
      return 2;
    }
    const html = renderCompactContactSheetHtml();
    mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    writeFileSync(outPath, html, "utf8");
    console.log(JSON.stringify({ mode: "compact-contact-sheet", outPath, bytes: Buffer.byteLength(html), featured: COMPACT_FEATURED_APP_IDS.length }));
    return 0;
  }
  console.error("usage: generate-wagara-icons.mts --write | --check | --contact-sheet <path> | --compact-contact-sheet <path>");
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("generate-wagara-icons.mts")) {
  process.exit(main(process.argv.slice(2)));
}
