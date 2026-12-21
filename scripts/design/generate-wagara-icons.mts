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

/** Convert polar coordinates (angleDeg=0 at 12 o'clock, clockwise) to Cartesian. */
function polar(cx: number, cy: number, r: number, angleDeg: number): [number, number] {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

/** Rotate local offset (lx, ly) clockwise by angleDeg around (cx, cy). */
function rotPt(cx: number, cy: number, lx: number, ly: number, angleDeg: number): [number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [cx + lx * c - ly * s, cy + lx * s + ly * c];
}

/** Exact pure cubic Bezier circular arc (zero SVG A commands; splits into <=90 deg segments). */
function arcPath(
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  endDeg: number,
  move = true,
): string {
  const total = endDeg - startDeg;
  const steps = Math.max(1, Math.ceil(Math.abs(total) / 90));
  const stepDeg = total / steps;
  const stepRad = (stepDeg * Math.PI) / 180;
  const k = (4 / 3) * Math.tan(stepRad / 4);
  const parts: string[] = [];
  for (let i = 0; i < steps; i++) {
    const d0 = startDeg + i * stepDeg;
    const d1 = startDeg + (i + 1) * stepDeg;
    const a0 = ((d0 - 90) * Math.PI) / 180;
    const a1 = ((d1 - 90) * Math.PI) / 180;
    const x0 = cx + r * Math.cos(a0);
    const y0 = cy + r * Math.sin(a0);
    const x1 = cx + r * Math.cos(a1);
    const y1 = cy + r * Math.sin(a1);
    if (i === 0 && move) {
      parts.push(`M${f(x0)} ${f(y0)}`);
    }
    const c1x = x0 - k * r * Math.sin(a0);
    const c1y = y0 + k * r * Math.cos(a0);
    const c2x = x1 + k * r * Math.sin(a1);
    const c2y = y1 - k * r * Math.cos(a1);
    parts.push(`C${f(c1x)} ${f(c1y)} ${f(c2x)} ${f(c2y)} ${f(x1)} ${f(y1)}`);
  }
  return parts.join("");
}

/** Evenly spaced radial spokes from r1 to r2 around (cx, cy). */
function radialLines(
  cx: number,
  cy: number,
  r1: number,
  r2: number,
  count: number,
  offsetDeg = 0,
): string {
  const parts: string[] = [];
  for (let i = 0; i < count; i++) {
    const deg = offsetDeg + (360 / count) * i;
    const [x1, y1] = polar(cx, cy, r1, deg);
    const [x2, y2] = polar(cx, cy, r2, deg);
    parts.push(`M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}`);
  }
  return parts.join("");
}

/** Symmetric closed cubic Bezier petal radiating along angleDeg. */
function petalPath(
  cx: number,
  cy: number,
  rBase: number,
  rTip: number,
  halfSpanDeg: number,
  angleDeg: number,
  tipSpread = 0.55,
): string {
  const [bLx, bLy] = polar(cx, cy, rBase, angleDeg - halfSpanDeg * 0.45);
  const [bRx, bRy] = polar(cx, cy, rBase, angleDeg + halfSpanDeg * 0.45);
  const [tx, ty] = polar(cx, cy, rTip, angleDeg);
  const rMid = rBase + (rTip - rBase) * 0.55;
  const [l1x, l1y] = polar(cx, cy, rMid, angleDeg - halfSpanDeg);
  const [l2x, l2y] = polar(cx, cy, rTip * 0.96, angleDeg - halfSpanDeg * tipSpread);
  const [r1x, r1y] = polar(cx, cy, rTip * 0.96, angleDeg + halfSpanDeg * tipSpread);
  const [r2x, r2y] = polar(cx, cy, rMid, angleDeg + halfSpanDeg);
  return (
    `M${f(bLx)} ${f(bLy)}` +
    `C${f(l1x)} ${f(l1y)} ${f(l2x)} ${f(l2y)} ${f(tx)} ${f(ty)}` +
    `C${f(r1x)} ${f(r1y)} ${f(r2x)} ${f(r2y)} ${f(bRx)} ${f(bRy)}Z`
  );
}

/** Fringed nadeshiko (fringed pink) blossom petal with 3-lobe scalloped outer rim. */
function nadeshikoPetalPath(
  cx: number,
  cy: number,
  rBase: number,
  rOuter: number,
  angleDeg: number,
): string {
  const [bLx, bLy] = polar(cx, cy, rBase, angleDeg - 13);
  const [bRx, bRy] = polar(cx, cy, rBase, angleDeg + 13);
  const [oLx, oLy] = polar(cx, cy, rOuter * 0.94, angleDeg - 26);
  const [n1x, n1y] = polar(cx, cy, rOuter * 0.80, angleDeg - 11);
  const [pMx, pMy] = polar(cx, cy, rOuter, angleDeg);
  const [n2x, n2y] = polar(cx, cy, rOuter * 0.80, angleDeg + 11);
  const [oRx, oRy] = polar(cx, cy, rOuter * 0.94, angleDeg + 26);
  const [lMx, lMy] = polar(cx, cy, rOuter * 0.99, angleDeg - 20);
  const [rMx, rMy] = polar(cx, cy, rOuter * 0.99, angleDeg + 20);
  const [cLx, cLy] = polar(cx, cy, rOuter * 0.62, angleDeg - 26);
  const [cRx, cRy] = polar(cx, cy, rOuter * 0.62, angleDeg + 26);
  return (
    `M${f(bLx)} ${f(bLy)}` +
    `C${f(cLx)} ${f(cLy)} ${f(oLx)} ${f(oLy)} ${f(lMx)} ${f(lMy)}` +
    `L${f(n1x)} ${f(n1y)}L${f(pMx)} ${f(pMy)}L${f(n2x)} ${f(n2y)}` +
    `L${f(rMx)} ${f(rMy)}` +
    `C${f(oRx)} ${f(oRy)} ${f(cRx)} ${f(cRy)} ${f(bRx)} ${f(bRy)}Z`
  );
}

/** Closed mathematically symmetric single tomoe comma (rotated 0/120/240 for 三つ巴). */
function tomoeCommaPath(cx: number, cy: number, rOuter: number, angleDeg: number): string {
  const [sx, sy] = polar(cx, cy, rOuter, angleDeg - 2);
  const [cp1x, cp1y] = polar(cx, cy, rOuter * 0.91, angleDeg + 68);
  const [cp2x, cp2y] = polar(cx, cy, rOuter * 0.56, angleDeg + 38);
  const [ix, iy] = polar(cx, cy, rOuter * 0.27, angleDeg + 12);
  const [cp3x, cp3y] = polar(cx, cy, rOuter * 0.32, angleDeg - 44);
  const [cp4x, cp4y] = polar(cx, cy, rOuter * 0.78, angleDeg - 34);
  return (
    `M${f(sx)} ${f(sy)}` +
    arcPath(cx, cy, rOuter, angleDeg - 2, angleDeg + 94, false) +
    `C${f(cp1x)} ${f(cp1y)} ${f(cp2x)} ${f(cp2y)} ${f(ix)} ${f(iy)}` +
    `C${f(cp3x)} ${f(cp3y)} ${f(cp4x)} ${f(cp4y)} ${f(sx)} ${f(sy)}Z`
  );
}

/** Single folded Japanese kazaguruma pinwheel blade starting at rInner (zero knockout needed). */
function pinwheelBladePath(
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  angleDeg: number,
): string {
  const [p0x, p0y] = polar(cx, cy, rInner, angleDeg);
  const [p1x, p1y] = polar(cx, cy, rOuter, angleDeg + 6);
  const [p2x, p2y] = polar(cx, cy, rOuter * 0.90, angleDeg + 56);
  const [p3x, p3y] = polar(cx, cy, rInner, angleDeg + 74);
  const [c1x, c1y] = polar(cx, cy, rOuter * 0.54, angleDeg + 68);
  const [c2x, c2y] = polar(cx, cy, rInner * 1.42, angleDeg + 74);
  return (
    `M${f(p0x)} ${f(p0y)}` +
    `L${f(p1x)} ${f(p1y)}` +
    `L${f(p2x)} ${f(p2y)}` +
    `C${f(c1x)} ${f(c1y)} ${f(c2x)} ${f(c2y)} ${f(p3x)} ${f(p3y)}` +
    arcPath(cx, cy, rInner, angleDeg + 74, angleDeg, false) +
    `Z`
  );
}

/** Exact closed cubic Bezier crescent formed by outer circle minus inner offset circle. */
function crescentMoonPath(
  cx: number,
  cy: number,
  rOuter: number,
  rInner: number,
  innerOffsetX: number,
  innerOffsetY: number,
): string {
  const d = Math.hypot(innerOffsetX, innerOffsetY);
  const a = (rOuter * rOuter - rInner * rInner + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, rOuter * rOuter - a * a));
  const ux = innerOffsetX / d;
  const uy = innerOffsetY / d;
  const px = cx + a * ux;
  const py = cy + a * uy;
  const x1 = px - h * uy;
  const y1 = py + h * ux;
  const x2 = px + h * uy;
  const y2 = py - h * ux;
  const degAt = (ox: number, oy: number, x: number, y: number) =>
    (Math.atan2(x - ox, -(y - oy)) * 180) / Math.PI;
  const normPos = (deg: number) => ((deg % 360) + 360) % 360;
  const oDeg1 = normPos(degAt(cx, cy, x1, y1));
  const oDeg2 = normPos(degAt(cx, cy, x2, y2));
  const biteDeg = normPos(degAt(cx, cy, cx + innerOffsetX, cy + innerOffsetY));
  // Pick outer arc that stays away from biteDeg (the thicker crescent body, sweep > 180 deg).
  const cw12 = normPos(oDeg2 - oDeg1);
  const mid12 = normPos(oDeg1 + cw12 / 2);
  const distToBite = Math.min(normPos(mid12 - biteDeg), normPos(biteDeg - mid12));
  const [oStart, oEnd] = distToBite > 90 ? [oDeg1, oDeg1 + cw12] : [oDeg2, oDeg2 + (360 - cw12)];
  const [endX, endY] = polar(cx, cy, rOuter, oEnd);
  const [startX, startY] = polar(cx, cy, rOuter, oStart);
  const icx = cx + innerOffsetX;
  const icy = cy + innerOffsetY;
  const iStart = normPos(degAt(icx, icy, endX, endY));
  const iEnd = normPos(degAt(icx, icy, startX, startY));
  const ccwSweep = normPos(iStart - iEnd);
  const cwSweep = 360 - ccwSweep;
  // Take shorter inner concave arc between the two horns.
  const iTarget = ccwSweep <= cwSweep ? iStart - ccwSweep : iStart + cwSweep;
  return arcPath(cx, cy, rOuter, oStart, oEnd, true) + arcPath(icx, icy, rInner, iStart, iTarget, false) + "Z";
}

/** Stylized classical hawk feather (鷹の羽) with paired V-notches, rotated around (cx, cy). */
function crossedFeatherPath(
  cx: number,
  cy: number,
  len: number,
  width: number,
  angleDeg: number,
): string {
  const hw = width / 2;
  const pt = (lx: number, ly: number) => {
    const [x, y] = rotPt(cx, cy, lx, ly, angleDeg);
    return `${f(x)} ${f(y)}`;
  };
  return (
    `M${pt(0, -len * 0.50)}` +
    `C${pt(-hw * 0.65, -len * 0.44)} ${pt(-hw, -len * 0.30)} ${pt(-hw, -len * 0.16)}` +
    `L${pt(-hw * 0.34, -len * 0.08)}` +
    `L${pt(-hw * 0.96, 0.0)}` +
    `C${pt(-hw * 0.88, len * 0.18)} ${pt(-hw * 0.52, len * 0.34)} ${pt(0, len * 0.46)}` +
    `C${pt(hw * 0.52, len * 0.34)} ${pt(hw * 0.88, len * 0.18)} ${pt(hw * 0.96, 0.0)}` +
    `L${pt(hw * 0.34, -len * 0.08)}` +
    `L${pt(hw, -len * 0.16)}` +
    `C${pt(hw, -len * 0.30)} ${pt(hw * 0.65, -len * 0.44)} ${pt(0, -len * 0.50)}Z`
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

// Complete 33-app canonical Awai OS default / initial / standard app inventory.
// Owner-approved classical 家紋 (kamon) & 和柄 mapping (2026-12-21T17:27 JST, RC 148+).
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
    monSymbol: "青海波二重波（Candidate H 公式紋・独占）",
    svgFile: "itonami.svg",
    monoSvgFile: "itonami.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: true,
    shippedInRc145: true,
    consumerKind: "independent-repo",
    consumerNote: "cloud-itonami/itonami（公式承認済 Candidate H 原画を無変更で継続）",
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
    monSymbol: "丸に庵（いおり）",
    svgFile: "network.awai.home.svg",
    monoSvgFile: "network.awai.home.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "awai-app-asset",
    consumerNote: "android/home（既存 launcher-icons.py 互換維持のため RRO 非適用、次期更新で VectorDrawable 採用）",
    rroOverlay: null,
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: "M32 62C44 55 53 46 60 38C67 46 76 55 88 62",
        stroke: PALETTE.indigo,
        strokeWidth: 5.0,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M36 62H84",
        stroke: PALETTE.indigo,
        strokeWidth: 4.2,
        lineCap: "round",
      },
      {
        d: "M43 62V83M77 62V83",
        stroke: PALETTE.sumi,
        strokeWidth: 4.4,
        lineCap: "round",
      },
      { d: "M60 66L67 74L60 82L53 74Z", fill: PALETTE.crimson, monoFill: true },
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
    monSymbol: "分銅・暖簾",
    svgFile: "network.awai.store.svg",
    monoSvgFile: "network.awai.store.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "awai-app-asset",
    consumerNote: "android/store（vc=18 は @android:drawable/ic_menu_today を参照するため RRO 非適用、Awai Home タイルは agent-home.css で直接描画）",
    rroOverlay: null,
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: "M35 38H85",
        stroke: PALETTE.sumi,
        strokeWidth: 3.6,
        lineCap: "round",
        mono: false,
      },
      {
        d: "M43 44H77C71 54 71 70 77 82H43C49 70 49 54 43 44Z",
        stroke: PALETTE.indigo,
        strokeWidth: 4.6,
        lineJoin: "round",
      },
      {
        d: "M49 51H71M49 75H71",
        stroke: PALETTE.indigo,
        strokeWidth: 2.6,
        lineCap: "round",
        mono: false,
      },
      {
        d: "M60 55L67 63L60 71L53 63Z",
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
    monSymbol: "瑞雲・叢雲（継続）",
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
    monSymbol: "矢絣・瑞雲（継続）",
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
    monSymbol: "角井桁",
    svgFile: "network.itonami.kaisha.svg",
    monoSvgFile: "network.itonami.kaisha.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "rro-overlay",
    consumerNote: "RC 148+ で旧 四菱 SVG から角井桁へ更新 + RRO AwaiWagaraIconOverlayKaisha（mipmap-anydpi-v26/ic_launcher.xml）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayKaisha",
      targetPackage: "network.itonami.kaisha",
      overlayPackage: "network.awai.overlay.wagara.kaisha",
      mode: "mipmap-vector",
      hasRoundIcon: false,
    },
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: "M47 36V86M73 36V86",
        stroke: PALETTE.indigo,
        strokeWidth: 5.4,
        lineCap: "butt",
      },
      {
        d: "M35 48H85M35 74H85",
        stroke: PALETTE.indigo,
        strokeWidth: 5.4,
        lineCap: "butt",
      },
      {
        d: "M55 56H65V66H55Z",
        fill: PALETTE.crimson,
        monoFill: true,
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
    monSymbol: "三つ巴",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      { d: tomoeCommaPath(60, 61, 25.5, 0), fill: PALETTE.indigo, monoFill: true },
      { d: tomoeCommaPath(60, 61, 25.5, 120), fill: PALETTE.indigo, monoFill: true },
      { d: tomoeCommaPath(60, 61, 25.5, 240), fill: PALETTE.indigo, monoFill: true },
      { d: circlePath(60, 61, 3.0), fill: PALETTE.crimson, mono: false },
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
    monSymbol: "鍵紋",
    svgFile: "network.awai.agentaccess.svg",
    monoSvgFile: "network.awai.agentaccess.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "system-priv-app",
    consumerNote: "android/desktop/pc-ab-device/agent-access（system_ext priv-app、次期 RC で VectorDrawable 組み込み）",
    rroOverlay: null,
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: circlePath(45, 61, 11.5),
        stroke: PALETTE.indigo,
        strokeWidth: 4.8,
      },
      {
        d: circlePath(45, 61, 4.0),
        fill: PALETTE.crimson,
        monoFill: true,
      },
      {
        d: "M56.5 61H85",
        stroke: PALETTE.indigo,
        strokeWidth: 4.8,
        lineCap: "round",
      },
      {
        d: "M73 61V73M83 61V76H77",
        stroke: PALETTE.sumi,
        strokeWidth: 4.4,
        lineCap: "round",
        lineJoin: "round",
      },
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
    monSymbol: "撫子・紅葉",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: [0, 72, 144, 216, 288].map((deg) => nadeshikoPetalPath(60, 62, 8.8, 26.5, deg)).join(""),
        stroke: PALETTE.indigo,
        strokeWidth: 3.4,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: circlePath(60, 62, 8.2),
        stroke: PALETTE.sumi,
        strokeWidth: 3.0,
        mono: false,
      },
      {
        d: circlePath(60, 62, 4.5),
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
    monSymbol: "源氏車（御所車）",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: circlePath(60, 61, 26),
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
      },
      {
        d: radialLines(60, 61, 9.5, 26, 8, 0),
        stroke: PALETTE.indigo,
        strokeWidth: 3.4,
        lineCap: "round",
      },
      {
        d: radialLines(60, 61, 26, 29.5, 8, 22.5),
        stroke: PALETTE.sumi,
        strokeWidth: 2.4,
        lineCap: "round",
        mono: false,
      },
      {
        d: circlePath(60, 61, 9.5),
        stroke: PALETTE.sumi,
        strokeWidth: 3.8,
      },
      {
        d: circlePath(60, 61, 4.2),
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
    monSymbol: "回り矢車",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: [0, 120, 240]
          .map((deg) => {
            const end = deg + 78;
            const [tipX, tipY] = polar(60, 61, 23, end);
            const [outX, outY] = polar(60, 61, 29, end - 14);
            const [inX, inY] = polar(60, 61, 17, end - 14);
            return (
              arcPath(60, 61, 23, deg, end, true) +
              `M${f(outX)} ${f(outY)}L${f(tipX)} ${f(tipY)}L${f(inX)} ${f(inY)}`
            );
          })
          .join(""),
        stroke: PALETTE.indigo,
        strokeWidth: 4.2,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: circlePath(60, 61, 4.6),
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
    monSymbol: "矢車時計環",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: circlePath(60, 61, 23.5),
        stroke: PALETTE.indigo,
        strokeWidth: 4.2,
      },
      {
        d: [0, 90, 180, 270]
          .map((deg) => {
            const [bx, by] = polar(60, 61, 23.5, deg);
            const [tx, ty] = polar(60, 61, 29.5, deg);
            const [lx, ly] = polar(60, 61, 27.5, deg - 8);
            const [rx, ry] = polar(60, 61, 27.5, deg + 8);
            return `M${f(bx)} ${f(by)}L${f(tx)} ${f(ty)}M${f(lx)} ${f(ly)}L${f(tx)} ${f(ty)}L${f(rx)} ${f(ry)}`;
          })
          .join(""),
        stroke: PALETTE.indigo,
        strokeWidth: 3.2,
        lineCap: "round",
        lineJoin: "round",
        mono: false,
      },
      {
        d: "M60 45V61L72 67",
        stroke: PALETTE.sumi,
        strokeWidth: 4.6,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: circlePath(60, 61, 4.0),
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
    monSymbol: "算木紋",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: "M37 44H83M37 61H53M67 61H83M37 78H83",
        stroke: PALETTE.indigo,
        strokeWidth: 5.6,
        lineCap: "round",
      },
      {
        d: "M46 50V55M74 67V72",
        stroke: PALETTE.sumi,
        strokeWidth: 3.8,
        lineCap: "round",
        mono: false,
      },
      {
        d: "M60 51V71",
        stroke: PALETTE.crimson,
        strokeWidth: 5.6,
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
    monSymbol: "折れ松葉",
    svgFile: "com.android.terminal.svg",
    monoSvgFile: "com.android.terminal.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "awai-app-asset",
    consumerNote: "RC 145 未同梱（同梱時に RRO 追加可能な VectorDrawable 一式を先行生成）",
    rroOverlay: null,
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: "M36 45L58 61L36 77",
        stroke: PALETTE.indigo,
        strokeWidth: 4.8,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M44 49L60 61L44 73",
        stroke: PALETTE.sumi,
        strokeWidth: 3.6,
        lineCap: "round",
        lineJoin: "round",
        mono: false,
      },
      {
        d: "M62 74H84",
        stroke: PALETTE.crimson,
        strokeWidth: 5.2,
        lineCap: "round",
      },
      {
        d: circlePath(66, 51, 3.6),
        fill: PALETTE.crimson,
        monoFill: true,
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
    monSymbol: "亀甲",
    svgFile: "network.awai.kekkai.svg",
    monoSvgFile: "network.awai.kekkai.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "awai-app-asset",
    consumerNote: "RC 145 未同梱（将来アプリ向け SVG/VectorDrawable 先行生成）",
    rroOverlay: null,
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: polygonPath(60, 61, 27, 6, 0),
        stroke: PALETTE.indigo,
        strokeWidth: 4.8,
        lineJoin: "miter",
      },
      {
        d: polygonPath(60, 61, 18, 6, 0),
        stroke: PALETTE.sumi,
        strokeWidth: 3.6,
        lineJoin: "miter",
      },
      {
        d: "M60 51.5L68 61L60 70.5L52 61Z",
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
    monSymbol: "波丸・七宝",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: circlePath(60, 61, 24.5),
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
      },
      {
        d:
          "M60 36.5C60 50.03 70.97 61 84.5 61C70.97 61 60 71.97 60 85.5" +
          "C60 71.97 49.03 61 35.5 61C49.03 61 60 50.03 60 36.5Z",
        stroke: PALETTE.indigo,
        strokeWidth: 3.8,
        lineJoin: "round",
      },
      {
        d: "M36.5 61H83.5M60 37.5V84.5",
        stroke: PALETTE.sumi,
        strokeWidth: 2.2,
        strokeOpacity: 0.45,
        mono: false,
      },
      {
        d: circlePath(60, 61, 4.6),
        fill: PALETTE.crimson,
        monoFill: true,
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
    monSymbol: "鷹の羽",
    svgFile: "network.awai.kensaku.svg",
    monoSvgFile: "network.awai.kensaku.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "awai-app-asset",
    consumerNote: "apps/kensaku（標準13アプリ、assets/app-icons 連携済み）",
    rroOverlay: null,
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: crossedFeatherPath(60, 62, 50, 15, -38),
        stroke: PALETTE.indigo,
        strokeWidth: 3.8,
        lineJoin: "round",
      },
      {
        d: crossedFeatherPath(60, 62, 50, 15, 38),
        stroke: PALETTE.sumi,
        strokeWidth: 3.8,
        lineJoin: "round",
      },
      {
        d: "M46 44L74 80M74 44L46 80",
        stroke: PALETTE.indigo,
        strokeWidth: 2.2,
        lineCap: "round",
        mono: false,
      },
      {
        d: circlePath(60, 62, 4.2),
        fill: PALETTE.crimson,
        monoFill: true,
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
    monSymbol: "結び文",
    svgFile: "network.awai.otegami.svg",
    monoSvgFile: "network.awai.otegami.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "awai-app-asset",
    consumerNote: "apps/otegami（標準13アプリ、assets/app-icons 連携済み）",
    rroOverlay: null,
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: "M35 47L45 37L62 54L52 64L38 56L41 51Z",
        stroke: PALETTE.indigo,
        strokeWidth: 4.0,
        lineJoin: "round",
      },
      {
        d: "M58 58L68 48L85 65L75 75L79 70L65 65Z",
        stroke: PALETTE.indigo,
        strokeWidth: 4.0,
        lineJoin: "round",
      },
      {
        d: "M42 75L78 41",
        stroke: PALETTE.sumi,
        strokeWidth: 4.0,
        lineCap: "round",
      },
      {
        d: circlePath(60, 58, 4.4),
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
    monSymbol: "合わせ貝",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: "M42 79C33 74 30 59 37 49C43 41 53 43 56 54C58 63 54 74 42 79Z",
        stroke: PALETTE.indigo,
        strokeWidth: 4.2,
        lineJoin: "round",
      },
      {
        d: "M78 79C87 74 90 59 83 49C77 41 67 43 64 54C62 63 66 74 78 79Z",
        stroke: PALETTE.sumi,
        strokeWidth: 4.2,
        lineJoin: "round",
      },
      {
        d: "M42 76L38 56M42 76L48 53M78 76L82 56M78 76L72 53",
        stroke: PALETTE.indigo,
        strokeWidth: 2.2,
        lineCap: "round",
        mono: false,
      },
      {
        d: circlePath(60, 65, 4.4),
        fill: PALETTE.crimson,
        monoFill: true,
      },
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
    monSymbol: "結び雁金",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: "M60 56C52 40 34 40 34 55C34 68 46 75 58 72",
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M60 56C68 40 86 40 86 55C86 68 74 75 62 72",
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M49 74C54 85 66 85 71 74M60 56C60 47 63.5 41.5 69.5 41.5",
        stroke: PALETTE.sumi,
        strokeWidth: 4.0,
        lineCap: "round",
      },
      {
        d: circlePath(60, 63, 4.0),
        fill: PALETTE.crimson,
        monoFill: true,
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
    monSymbol: "法螺貝・対丸",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: "M78 44C66 44 49 52 40 65C36 71 39 80 47 82C56 84 68 74 73 61C76 54 78 49 78 44Z",
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
        lineJoin: "round",
      },
      {
        d: "M67 48C68 55 64 62 58 67M58 51C59 58 54 67 47 72M49 57C49 63 46 69 41 73",
        stroke: PALETTE.sumi,
        strokeWidth: 3.4,
        lineCap: "round",
      },
      {
        d: arcPath(77, 45, 9.5, -15, 78),
        stroke: PALETTE.crimson,
        strokeWidth: 3.8,
        lineCap: "round",
      },
      {
        d: arcPath(77, 45, 15.5, -20, 82),
        stroke: PALETTE.crimson,
        strokeWidth: 2.8,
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
    monSymbol: "鼓（つづみ）・鈴",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: roundRectPath(41, 38, 38, 6.5, 3.2),
        stroke: PALETTE.indigo,
        strokeWidth: 3.8,
      },
      {
        d: roundRectPath(41, 78.5, 38, 6.5, 3.2),
        stroke: PALETTE.indigo,
        strokeWidth: 3.8,
      },
      {
        d: "M45 45C53 55 53 68 45 78M75 45C67 55 67 68 75 78",
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
        lineCap: "round",
      },
      {
        d: "M49 45V78M71 45V78",
        stroke: PALETTE.sumi,
        strokeWidth: 2.8,
        lineCap: "round",
        mono: false,
      },
      {
        d: "M47 61.5H73",
        stroke: PALETTE.crimson,
        strokeWidth: 3.8,
        lineCap: "round",
      },
      {
        d: circlePath(60, 61.5, 4.6),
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
    monSymbol: "八重菊（絞り菊）",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: Array.from({ length: 8 }, (_, i) => petalPath(60, 61, 10.5, 27, 14, i * 45)).join(""),
        stroke: PALETTE.indigo,
        strokeWidth: 3.5,
        lineJoin: "round",
      },
      {
        d: Array.from({ length: 8 }, (_, i) => petalPath(60, 61, 11.5, 24.5, 11, i * 45 + 22.5)).join(""),
        stroke: PALETTE.indigo,
        strokeWidth: 2.2,
        lineJoin: "round",
        mono: false,
      },
      {
        d: polygonPath(60, 61, 10.5, 6, 30),
        stroke: PALETTE.sumi,
        strokeWidth: 3.2,
        lineJoin: "round",
        mono: false,
      },
      {
        d: circlePath(60, 61, 4.8),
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
    monSymbol: "菱花・月見富士",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: "M60 35C69 47 77 54 89 61C77 68 69 75 60 87C51 75 43 68 31 61C43 54 51 47 60 35Z",
        stroke: PALETTE.indigo,
        strokeWidth: 4.2,
        lineJoin: "round",
      },
      {
        d: "M40 71C49 67 54 57 56.5 52H63.5C66 57 71 67 80 71",
        stroke: PALETTE.sumi,
        strokeWidth: 4.2,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M54 58L57.5 60L60 57.5L62.5 60L66 58",
        stroke: PALETTE.indigo,
        strokeWidth: 2.6,
        lineCap: "round",
        lineJoin: "round",
        mono: false,
      },
      {
        d: circlePath(60, 44.5, 4.2),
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
    monSymbol: "鳴子",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: "M43 39H77L82 69H38Z",
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
        lineJoin: "round",
      },
      {
        d: "M55.5 69V86H64.5V69",
        stroke: PALETTE.indigo,
        strokeWidth: 4.2,
        lineCap: "round",
        lineJoin: "round",
      },
      {
        d: "M49 46V63M60 46V63M71 46V63",
        stroke: PALETTE.sumi,
        strokeWidth: 3.8,
        lineCap: "round",
      },
      {
        d: circlePath(60, 49, 3.8),
        fill: PALETTE.crimson,
        monoFill: true,
      },
      {
        d: arcPath(60, 56, 28, -112, -68) + arcPath(60, 56, 28, 68, 112),
        stroke: PALETTE.crimson,
        strokeWidth: 2.8,
        lineCap: "round",
        mono: false,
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
    monSymbol: "梅鉢・彩筆",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: [0, 72, 144, 216, 288]
          .map((deg) => {
            const [px, py] = polar(60, 60, 16.5, deg);
            return circlePath(px, py, 7.4);
          })
          .join(""),
        stroke: PALETTE.indigo,
        strokeWidth: 3.6,
      },
      {
        d: radialLines(60, 60, 5.5, 11, 5, 36),
        stroke: PALETTE.sumi,
        strokeWidth: 2.4,
        lineCap: "round",
        mono: false,
      },
      {
        d: "M42 84C54 89 67 89 79 82",
        stroke: PALETTE.sumi,
        strokeWidth: 4.0,
        lineCap: "round",
      },
      {
        d: circlePath(60, 60, 5.0),
        fill: PALETTE.crimson,
        monoFill: true,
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
    monSymbol: "風車紋",
    svgFile: "network.itonami.dougaka.preview.svg",
    monoSvgFile: "network.itonami.dougaka.preview.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RC 148+ で旧カチンコ SVG から風車紋へ更新 + RRO AwaiWagaraIconOverlayDougaka / DougakaPreview（mipmap-anydpi-v26/ic_launcher.xml）",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      { d: pinwheelBladePath(60, 61, 8.2, 26.5, 0), fill: PALETTE.indigo, monoFill: true },
      { d: pinwheelBladePath(60, 61, 8.2, 26.5, 90), fill: PALETTE.indigo, monoFill: true },
      { d: pinwheelBladePath(60, 61, 8.2, 26.5, 180), fill: PALETTE.indigo, monoFill: true },
      { d: pinwheelBladePath(60, 61, 8.2, 26.5, 270), fill: PALETTE.indigo, monoFill: true },
      { d: circlePath(60, 61, 4.8), fill: PALETTE.crimson, monoFill: true },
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
    monSymbol: "三つ入れ枡",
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
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: "M36 37H84V85H36Z",
        stroke: PALETTE.indigo,
        strokeWidth: 4.6,
        lineJoin: "miter",
      },
      {
        d: "M44 45H76V77H44Z",
        stroke: PALETTE.indigo,
        strokeWidth: 3.8,
        lineJoin: "miter",
      },
      {
        d: "M53 54H67V68H53Z",
        fill: PALETTE.crimson,
        monoFill: true,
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
    monSymbol: "三連蔵紋（継続）",
    svgFile: "network.awai.drive.svg",
    monoSvgFile: "network.awai.drive.mono.svg",
    baseBgHex: "#FCF4F6",
    reusedExisting: true,
    shippedInRc145: true,
    consumerKind: "independent-repo",
    consumerNote: "network-awai/app-hozon（既存承認済 SVG を無変更で継続）",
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
    monSymbol: "短冊",
    svgFile: "network.awai.memo.svg",
    monoSvgFile: "network.awai.memo.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "awai-app-asset",
    consumerNote: "apps/memo（標準13アプリ、assets/app-icons 連携済み）",
    rroOverlay: null,
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: roundRectPath(46, 36, 28, 50, 2.5),
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
      },
      {
        d: "M74 42H80V82H74",
        stroke: PALETTE.indigo,
        strokeWidth: 2.8,
        lineJoin: "round",
        mono: false,
      },
      {
        d: "M48 47H72M48 75H72",
        stroke: PALETTE.sumi,
        strokeWidth: 2.8,
        lineCap: "round",
        mono: false,
      },
      {
        d: "M56 53V69M64 51V66",
        stroke: PALETTE.sumi,
        strokeWidth: 3.8,
        lineCap: "round",
      },
      {
        d: circlePath(60, 41.5, 3.4),
        fill: PALETTE.crimson,
        monoFill: true,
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
    monSymbol: "扇",
    svgFile: "network.awai.bunsho.svg",
    monoSvgFile: "network.awai.bunsho.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "awai-app-asset",
    consumerNote: "apps/bunsho（標準13アプリ、assets/app-icons 連携済み）",
    rroOverlay: null,
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: (() => {
          const [lx, ly] = polar(60, 84, 46, -56);
          return `M60 84L${f(lx)} ${f(ly)}` + arcPath(60, 84, 46, -56, 56, false) + "L60 84Z";
        })(),
        stroke: PALETTE.indigo,
        strokeWidth: 4.4,
        lineJoin: "round",
      },
      {
        d: arcPath(60, 84, 21, -54, 54),
        stroke: PALETTE.indigo,
        strokeWidth: 3.0,
        mono: false,
      },
      {
        d: [-28, 0, 28]
          .map((deg) => {
            const [tx, ty] = polar(60, 84, 44, deg);
            return `M60 84L${f(tx)} ${f(ty)}`;
          })
          .join(""),
        stroke: PALETTE.sumi,
        strokeWidth: 3.0,
        lineCap: "round",
      },
      {
        d: circlePath(60, 54, 5.8),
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
    monSymbol: "三日月・朔望",
    svgFile: "network.itonami.yotei.svg",
    monoSvgFile: "network.itonami.yotei.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: true,
    consumerKind: "rro-overlay",
    consumerNote: "RC 148+ で旧暦紋 SVG から三日月・朔望へ更新 + RRO AwaiWagaraIconOverlayEtar（upstream Etar は bg/fg のみ）",
    rroOverlay: {
      moduleName: "AwaiWagaraIconOverlayEtar",
      targetPackage: "org.lineageos.etar",
      overlayPackage: "network.awai.overlay.wagara.calendar",
      hasMonochrome: false,
    },
    dot: null,
    glyphPaths: [
      {
        d: crescentMoonPath(60, 61, 25.5, 19.5, 7.5, -7.5),
        fill: PALETTE.indigo,
        monoFill: true,
      },
      {
        d: arcPath(60, 61, 28.5, -45, 130),
        stroke: PALETTE.indigo,
        strokeWidth: 2.2,
        strokeOpacity: 0.55,
        lineCap: "round",
        mono: false,
      },
      {
        d: circlePath(73, 71, 3.0),
        stroke: PALETTE.sumi,
        strokeWidth: 2.6,
        mono: false,
      },
      {
        d: circlePath(68.5, 52.5, 6.2),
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
    monSymbol: "輪違い",
    svgFile: "network.awai.chosei.svg",
    monoSvgFile: "network.awai.chosei.mono.svg",
    baseBgHex: PALETTE.washi,
    reusedExisting: false,
    shippedInRc145: false,
    consumerKind: "awai-app-asset",
    consumerNote: "apps/chosei（標準13アプリ、assets/app-icons 連携済み）",
    rroOverlay: null,
    dot: { cx: 60, cy: 25, r: 2.7 },
    glyphPaths: [
      {
        d: circlePath(49, 61, 17.5),
        stroke: PALETTE.indigo,
        strokeWidth: 4.8,
      },
      {
        d: circlePath(71, 61, 17.5),
        stroke: PALETTE.sumi,
        strokeWidth: 4.8,
      },
      {
        d: "M60 50.5C64.8 55.5 64.8 66.5 60 71.5C55.2 66.5 55.2 55.5 60 50.5Z",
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
    `+# AWAI-3595: Awai OS RC 148+ wagara mon launcher icon RRO overlays\n` +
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
    targetBuild: "RC 148+",
    makefilePath: "android/desktop/pc-ab-device/wagara-icon-overlays/wagara-icon-overlays.mk",
    count: rroEntries.length,
    overlays: rroEntries,
  };

  const sortedModules = [...rroModules].sort();
  const mkContent =
    `# Generated by scripts/design/generate-wagara-icons.mts (AWAI-3595). Do not hand-edit.\n` +
    `# Include from device-common.mk for Awai OS RC 148+ to apply wagara mon launcher icon RROs.\n\n` +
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

/** Compact (< 512 KB) standalone HTML contact sheet showing all 33 classical kamon icons. */
export function renderCompactContactSheetHtml(): string {
  const reusedCount = APP_INVENTORY.filter((s) => s.reusedExisting).length;
  const newCount = APP_INVENTORY.length - reusedCount;
  const rroCount = APP_INVENTORY.reduce((n, s) => n + allRrosForSpec(s).length, 0);

  // Share the 8 wagara ground patterns once inside <defs> so all 33 cards stay well under 512 KB.
  const usedPatterns = new Set<WagaraPattern>(
    APP_INVENTORY.filter((s) => !s.reusedExisting).map((s) => s.wagaraPattern),
  );
  const groundDefs = [...usedPatterns].sort().map((pat) => {
    const paths = buildWagaraGround(pat).map((p) => `<path ${svgPathAttrs(p)}/>`).join("");
    return `    <g id="wg-${pat}">${paths}</g>`;
  });

  const symbols: string[] = [];
  const cards: string[] = [];
  for (const spec of APP_INVENTORY) {
    const symSafe = spec.appId.replace(/[^a-z0-9-]/g, "_");
    if (spec.reusedExisting) {
      const rawSvg = readFileSync(path.join(APP_ICONS_DIR, spec.svgFile), "utf8");
      const namespacedInner = svgInnerContent(rawSvg)
        .replaceAll(/id="(clip[^"]+)"/g, `id="$1_${symSafe}"`)
        .replaceAll(/url\(#(clip[^)]+)\)/g, `url(#$1_${symSafe})`)
        .replaceAll(/\n\s+/g, "");
      symbols.push(`    <symbol id="ic-${symSafe}" viewBox="0 0 120 120">${namespacedInner}</symbol>`);
    } else {
      const dotXml = spec.dot
        ? `<path d="${circlePath(spec.dot.cx, spec.dot.cy, spec.dot.r)}" fill="${PALETTE.crimson}"/>`
        : "";
      const glyphXml = spec.glyphPaths.map((p) => `<path ${svgPathAttrs(p)}/>`).join("");
      symbols.push(
        `    <symbol id="ic-${symSafe}" viewBox="0 0 120 120">` +
        `<rect width="120" height="120" fill="${spec.baseBgHex}"/>` +
        `<use href="#wg-${spec.wagaraPattern}"/>` +
        `<path d="${OUTER_RING_PATH}" stroke="${PALETTE.indigo}" stroke-width="3.1"/>` +
        dotXml + glyphXml +
        `</symbol>`,
      );
    }
    const monoInner = svgInnerContent(renderMonoSvg(spec, "currentColor")).replaceAll(/\n\s+/g, "");
    symbols.push(`    <symbol id="mono-${symSafe}" viewBox="0 0 24 24">${monoInner}</symbol>`);

    const badges: string[] = [];
    if (spec.appId === "itonami") {
      badges.push(`<span class="badge exclusive">Candidate H</span>`);
    } else if (spec.reusedExisting) {
      badges.push(`<span class="badge reused">継続</span>`);
    } else {
      badges.push(`<span class="badge new">家紋紋</span>`);
    }
    const rros = allRrosForSpec(spec);
    if (rros.length > 0) {
      badges.push(`<span class="badge rro">RRO${rros.length > 1 ? ` ×${rros.length}` : ""}</span>`);
    } else if (spec.appId === "store") {
      badges.push(`<span class="badge home">Home CSS</span>`);
    }

    cards.push(
      `      <article class="card" data-family="${spec.family}" data-rro="${rros.length > 0 ? "yes" : "no"}">` +
      `<header class="card-head"><div>` +
      `<h2 class="name">${escapeXml(spec.displayNameJa)} <code class="aid">${escapeXml(spec.appId)}</code></h2>` +
      `<p class="pkg">${escapeXml(spec.packageName)}</p>` +
      `</div><div class="badges">${badges.join("")}</div></header>` +
      `<div class="previews">` +
      `<div class="cell"><div class="frame light lg"><svg width="120" height="120"><use href="#ic-${symSafe}"/></svg></div><span>120px</span></div>` +
      `<div class="cell"><div class="frame circle"><svg width="46" height="46"><use href="#ic-${symSafe}"/></svg></div><span>Circle</span></div>` +
      `<div class="cell"><div class="frame squircle"><svg width="46" height="46"><use href="#ic-${symSafe}"/></svg></div><span>Squircle</span></div>` +
      `<div class="cell"><div class="frame dark"><svg width="36" height="36"><use href="#ic-${symSafe}"/></svg><svg class="mono-inv" width="18" height="18"><use href="#mono-${symSafe}"/></svg></div><span>Dark</span></div>` +
      `<div class="cell"><div class="frame mono-box"><svg class="mono-ink" width="24" height="24"><use href="#mono-${symSafe}"/></svg></div><span>24px</span></div>` +
      `</div>` +
      `<dl class="meta">` +
      `<div><dt>家紋名</dt><dd><strong>${escapeXml(spec.monSymbol)}</strong></dd></div>` +
      `<div><dt>和柄地</dt><dd>${escapeXml(spec.wagaraLabelJa)} (<code>${spec.wagaraPattern}</code>)</dd></div>` +
      `</dl></article>`,
    );
  }

  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Awai OS RC 148+ 全33アプリ 古典家紋・和柄アイコン確認シート（AWAI-3595）</title>
<style>
  :root{--bg:var(--orca-bg,#F7F7F7);--surface:var(--orca-surface,#FFFFFF);--text:var(--orca-text,#0F172A);--muted:var(--orca-muted,#475569);--border:var(--orca-border,rgba(30,80,162,0.16));--accent:var(--orca-accent,#1E50A2);--crimson:#BC002D;--dark-chip:#0F172A;}
  @media (prefers-color-scheme:dark){:root{--bg:var(--orca-bg,#0B1220);--surface:var(--orca-surface,#131D30);--text:var(--orca-text,#F1F5F9);--muted:var(--orca-muted,#94A3B8);--border:var(--orca-border,rgba(148,163,184,0.24));--accent:var(--orca-accent,#7AA2F7);}}
  *{box-sizing:border-box;}
  body{margin:0;padding:20px 18px 40px;background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif;line-height:1.4;}
  .wrap{max-width:1380px;margin:0 auto;}
  .hero{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:12px;padding-bottom:14px;margin-bottom:14px;border-bottom:2px solid var(--accent);}
  .hero h1{margin:0 0 4px;font-size:20px;}
  .hero p{margin:0;font-size:12.5px;color:var(--muted);}
  .pills{display:flex;flex-wrap:wrap;gap:6px;}
  .pill{font-size:11px;padding:4px 10px;border-radius:999px;border:1px solid var(--border);background:var(--surface);color:var(--text);}
  .pill.ok{border-color:rgba(188,0,45,0.4);color:var(--crimson);font-weight:600;}
  .filters{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px;}
  .filters button{border:1px solid var(--border);background:var(--surface);color:var(--text);padding:5px 11px;border-radius:999px;font-size:11.5px;cursor:pointer;}
  .filters button.active{background:var(--accent);color:#fff;border-color:var(--accent);}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(390px,1fr));gap:12px;}
  .card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:9px;}
  .card[hidden]{display:none;}
  .card-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px;}
  .name{margin:0;font-size:14.5px;display:flex;flex-wrap:wrap;align-items:baseline;gap:6px;}
  .aid{font-size:10.5px;color:var(--muted);font-weight:500;}
  .pkg{margin:2px 0 0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;color:var(--accent);}
  .badges{display:flex;flex-wrap:wrap;gap:4px;justify-content:flex-end;}
  .badge{font-size:9.5px;padding:2px 6px;border-radius:999px;border:1px solid var(--border);white-space:nowrap;}
  .badge.exclusive{background:#E0E7FF;color:#312E81;border-color:#6366F1;font-weight:600;}
  .badge.reused{background:#E8EEF9;color:#1E50A2;border-color:#1E50A2;font-weight:600;}
  .badge.new{background:#FCE8EC;color:var(--crimson);border-color:rgba(188,0,45,0.4);font-weight:600;}
  .badge.rro{background:var(--dark-chip);color:#F7F7F7;border-color:var(--dark-chip);}
  .badge.home{background:#E2E8F0;color:#0F172A;}
  .previews{display:grid;grid-template-columns:124px repeat(4,1fr);gap:6px;align-items:end;}
  .cell{display:flex;flex-direction:column;align-items:center;gap:3px;font-size:10px;color:var(--muted);}
  .frame{display:flex;align-items:center;justify-content:center;gap:4px;border:1px solid var(--border);border-radius:8px;overflow:hidden;background:#FFFFFF;}
  .frame.light.lg{width:124px;height:124px;padding:2px;}
  .frame.circle{width:50px;height:50px;border-radius:50%;}
  .frame.squircle{width:50px;height:50px;border-radius:26%;}
  .frame.dark{width:64px;height:50px;background:var(--dark-chip);border-color:var(--dark-chip);}
  .frame.mono-box{width:40px;height:50px;}
  .mono-ink{color:#0F172A;}
  .mono-inv{color:#F7F7F7;}
  .meta{display:grid;gap:2px;margin:0;font-size:11px;border-top:1px dashed var(--border);padding-top:6px;}
  .meta div{display:grid;grid-template-columns:50px 1fr;gap:6px;}
  .meta dt{color:var(--muted);font-weight:600;}
  .meta dd{margin:0;word-break:break-word;}
  code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;}
</style>
</head>
<body>
<svg width="0" height="0" style="position:absolute;overflow:hidden" aria-hidden="true">
  <defs>
${groundDefs.join("\n")}
${symbols.join("\n")}
  </defs>
</svg>
<div class="wrap">
  <header class="hero">
    <div>
      <h1>Awai OS RC 148+ 全 ${APP_INVENTORY.length} アプリ 古典家紋・和柄アイコン確認シート（AWAI-3595）</h1>
      <p>オーナー承認済（2026-12-21T17:27 JST）・継続 ${reusedCount}（Itonami / Drive）・家紋新規生成 ${newCount}・RRO ${rroCount} モジュール・純三次ベジェ &lt;path&gt;</p>
    </div>
    <div class="pills">
      <span class="pill ok">Candidate H 独占: network.itonami.app</span>
      <span class="pill">厳格一意性 33/33</span>
      <span class="pill">外部CDNゼロ / &lt;defs&gt;&lt;symbol&gt;</span>
    </div>
  </header>
  <nav class="filters" aria-label="Filter icons">
    <button type="button" class="active" data-filter="all">すべて (${APP_INVENTORY.length})</button>
    <button type="button" data-filter="core">Core</button>
    <button type="button" data-filter="system">System</button>
    <button type="button" data-filter="comms">Comms</button>
    <button type="button" data-filter="media">Media</button>
    <button type="button" data-filter="files">Files</button>
    <button type="button" data-filter="calendar">Calendar</button>
    <button type="button" data-filter="rro">RRO (${rroCount})</button>
  </nav>
  <main class="grid">
${cards.join("\n")}
  </main>
</div>
<script>
  const btns=document.querySelectorAll('.filters button'),cards=document.querySelectorAll('.card');
  btns.forEach(b=>b.addEventListener('click',()=>{btns.forEach(x=>x.classList.remove('active'));b.classList.add('active');const f=b.dataset.filter;cards.forEach(c=>{c.hidden=!(f==='all'||(f==='rro'&&c.dataset.rro==='yes')||c.dataset.family===f);});}));
</script>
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
    console.log(JSON.stringify({ mode: "compact-contact-sheet", outPath, bytes: Buffer.byteLength(html), apps: APP_INVENTORY.length }));
    return 0;
  }
  console.error("usage: generate-wagara-icons.mts --write | --check | --contact-sheet <path> | --compact-contact-sheet <path>");
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("generate-wagara-icons.mts")) {
  process.exit(main(process.argv.slice(2)));
}
