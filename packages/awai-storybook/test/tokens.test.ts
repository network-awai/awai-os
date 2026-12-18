import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { awaiColorRoles, awaiColors, awaiHiruOverrides, awaiMarketColors, awaiRadius, awaiSpace, awaiTargetMin, contrastRatio } from "../src/tokens.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const awaiUiTokens = join(root, "../awai-ui/tokens");
const inRepo = existsSync(join(awaiUiTokens, "figma-android-v2.json"));
const css = readFileSync(join(root, "src/theme.css"), "utf8");

describe.skipIf(!inRepo)("mirror of @awai/ui Figma tokens", () => {
  const v2 = JSON.parse(readFileSync(join(awaiUiTokens, "figma-android-v2.json"), "utf8")) as {
    colors: Record<string, Record<"light" | "dark", { hex: string }>>;
    dimensions: Record<string, number>;
  };
  const hiru = JSON.parse(readFileSync(join(awaiUiTokens, "figma-hiru.json"), "utf8")) as { colors: Record<string, { hex: string }> };

  it("matches every Android v2 light and dark color", () => {
    expect(Object.keys(v2.colors).sort()).toEqual([...awaiColorRoles].sort());
    for (const role of awaiColorRoles) {
      expect(awaiColors.light[role], role).toBe(v2.colors[role]!.light.hex);
      expect(awaiColors.dark[role], role).toBe(v2.colors[role]!.dark.hex);
    }
  });

  it("matches the Hiru overrides and the Figma dimensions", () => {
    expect(awaiHiruOverrides).toEqual(Object.fromEntries(Object.entries(hiru.colors).map(([k, v]) => [k, v.hex])));
    expect(awaiRadius.shapeLarge).toBe(v2.dimensions["shape-large"]);
    expect(awaiRadius.shapeMedium).toBe(v2.dimensions["shape-medium"]);
    expect(awaiSpace.compact).toBe(v2.dimensions["space-compact"]);
    expect(awaiTargetMin).toBe(v2.dimensions["target-min"]);
  });
});

function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("}", start));
}

it("writes the same values into theme.css", () => {
  const light = block('[data-awai-theme="hiru"]'.replace("hiru", "light") + ",\n  [data-awai-theme=\"hiru\"]");
  const dark = block('[data-awai-theme="dark"]');
  const hiruBlock = css.slice(css.lastIndexOf('[data-awai-theme="hiru"] {'));
  for (const role of awaiColorRoles) {
    expect(light).toContain(`--awai-${role}: ${awaiColors.light[role]};`);
    expect(dark).toContain(`--awai-${role}: ${awaiColors.dark[role]};`);
  }
  for (const [role, hex] of Object.entries(awaiHiruOverrides)) expect(hiruBlock).toContain(`--awai-${role}: ${hex};`);
  expect(light).toContain(`--awai-market-up: ${awaiMarketColors.light.up};`);
  expect(dark).toContain(`--awai-market-down: ${awaiMarketColors.dark.down};`);
});

it.each(["light", "dark"] as const)("keeps %s text roles at 4.5:1 or more", (scheme) => {
  const c = awaiColors[scheme];
  const pairs: Array<[string, string, string]> = [
    ["text/background", c.text, c.background],
    ["text/surface", c.text, c.surface],
    ["muted/background", c.muted, c.background],
    ["muted/surface", c.muted, c.surface],
    ["primary/background", c.primary, c.background],
    ["onPrimary/primary", c.onPrimary, c.primary],
    ["onContainer/container", c.onContainer, c.container],
    ["primary/container", c.primary, c.container],
    ["error/background", c.error, c.background],
    ["text/errorContainer", c.text, c.errorContainer],
  ];
  for (const [name, fg, bg] of pairs) expect(contrastRatio(fg, bg), name).toBeGreaterThanOrEqual(4.5);
});

it("computes known contrast ratios", () => {
  expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
  expect(contrastRatio("#ffffff", "#ffffff")).toBe(1);
  expect(() => contrastRatio("red", "#fff")).toThrow();
});

it("keeps Hiru text roles at 4.5:1 or more on its own grounds", () => {
  const h = { ...awaiColors.light, ...awaiHiruOverrides };
  for (const fg of ["text", "muted", "primary", "error"] as const) {
    for (const bg of ["background", "surface"] as const) expect(contrastRatio(h[fg], h[bg]), `${fg}/${bg}`).toBeGreaterThanOrEqual(4.5);
  }
});

it("keeps market direction colors at 4.5:1 on the background", () => {
  for (const scheme of ["light", "dark"] as const) {
    expect(contrastRatio(awaiMarketColors[scheme].up, awaiColors[scheme].background)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(awaiMarketColors[scheme].down, awaiColors[scheme].background)).toBeGreaterThanOrEqual(4.5);
  }
});

it("documents that the border role is a divider, not a control boundary (below 3:1)", () => {
  // Controls take their boundary from `muted` (as @awai/ui inputs do), which clears 3:1.
  for (const scheme of ["light", "dark"] as const) {
    expect(contrastRatio(awaiColors[scheme].border, awaiColors[scheme].background)).toBeLessThan(3);
    expect(contrastRatio(awaiColors[scheme].muted, awaiColors[scheme].background)).toBeGreaterThanOrEqual(3);
  }
});
