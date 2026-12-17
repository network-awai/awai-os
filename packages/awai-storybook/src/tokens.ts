/**
 * Awai semantic tokens mirrored for React Storybook consumers.
 *
 * Source of truth: `packages/awai-ui/tokens/figma-android-v2.json` (Figma file
 * `umqCqP5KSjLWh9fhCI1HaN`, collection `VariableCollectionId:192:4`) and
 * `packages/awai-ui/tokens/figma-hiru.json`. The market pair comes from
 * `docs/design/awai-design-system.md` (collection `VariableCollectionId:311:1995`).
 * `test/tokens.test.ts` fails when these values drift from the JSON sources.
 * Values are copied here so the package works outside the awai-os checkout.
 */

export const awaiColorRoles = [
  "background",
  "surface",
  "text",
  "muted",
  "primary",
  "onPrimary",
  "container",
  "onContainer",
  "border",
  "error",
  "errorContainer",
] as const;

export type AwaiColorRole = (typeof awaiColorRoles)[number];
export type AwaiColorScheme = "light" | "dark";

export const awaiColors: Readonly<Record<AwaiColorScheme, Readonly<Record<AwaiColorRole, string>>>> = {
  light: {
    background: "#ffffff",
    surface: "#f5f6f8",
    text: "#182332",
    muted: "#485c74",
    primary: "#1e50a2",
    onPrimary: "#ffffff",
    container: "#e1eaff",
    onContainer: "#182332",
    border: "#d9dee7",
    error: "#bc002d",
    errorContainer: "#ffe3e1",
  },
  dark: {
    background: "#14110f",
    surface: "#272422",
    text: "#ffffff",
    muted: "#b8b8b7",
    primary: "#b5cfff",
    onPrimary: "#182332",
    container: "#26354e",
    onContainer: "#ffffff",
    border: "#4f4d4b",
    error: "#ffd1cb",
    errorContainer: "#502a2c",
  },
};

/** Hiru is the light scheme with these five Figma overrides (`figma-hiru.json`). */
export const awaiHiruOverrides: Readonly<Partial<Record<AwaiColorRole, string>>> = {
  background: "#eaf7ff",
  surface: "#dceffc",
  text: "#102b43",
  muted: "#355b76",
  border: "#7a9db7",
};

/** Market direction colors. Always pair with an arrow and a word (rule 5). */
export const awaiMarketColors: Readonly<Record<AwaiColorScheme, Readonly<{ up: string; down: string }>>> = {
  light: { up: "#0f7a55", down: "#bc002d" },
  dark: { up: "#5fd3a4", down: "#ff8fa6" },
};

/** Spacing scale in CSS px (rule 10) plus the Figma `space-compact` variable. */
export const awaiSpace = { xs: 4, sm: 8, compact: 12, md: 16, lg: 24, xl: 32, "2xl": 48 } as const;

/**
 * Radius in CSS px. Rule 10 lists 8/12/16/28/999. The Figma Android v2
 * variable `shape-medium` is 20 and @awai/ui cards use it, so it is kept and
 * marked as such. See the design document, "Radius".
 */
export const awaiRadius = { sm: 8, md: 12, lg: 16, shapeMedium: 20, shapeLarge: 28, full: 999 } as const;

/** Minimum interactive target in CSS px / dp (Figma `target-min`). */
export const awaiTargetMin = 48;

/** Type ramp in CSS px with line heights (rule 9 and @awai/ui). */
export const awaiType = {
  family: '"Noto Sans JP", "Noto Sans CJK JP", system-ui, sans-serif',
  title: { size: 22, lineHeight: 1.5, weight: 500 },
  heading: { size: 20, lineHeight: 1.5, weight: 500 },
  body: { size: 16, lineHeight: 1.5, weight: 400 },
  label: { size: 14, lineHeight: 1.6, weight: 500 },
  caption: { size: 12, lineHeight: 1.5, weight: 400 },
} as const;

/** Keyboard focus indicator (@awai/ui): 3px outline in `primary`, offset 3px. */
export const awaiFocus = { width: 3, offset: 3, color: "primary" } as const;

/** WCAG 2.x relative luminance contrast ratio between two #rrggbb colors. */
export function contrastRatio(foreground: string, background: string): number {
  const luminance = (hex: string) => {
    const match = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!match?.[1]) throw new Error(`Expected #rrggbb, received ${hex}`);
    const value = Number.parseInt(match[1], 16);
    const channel = (shift: number) => {
      const c = ((value >> shift) & 0xff) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
  };
  const [a, b] = [luminance(foreground), luminance(background)].sort((x, y) => y - x) as [number, number];
  return (a + 0.05) / (b + 0.05);
}
