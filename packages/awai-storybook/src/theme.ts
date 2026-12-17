import type { OsdkThemeMode } from "@osdk/react-components/experimental/theme";

/** Storybook global that selects the theme. */
export const AWAI_THEME_GLOBAL = "awaiTheme";

/** Awai theme choices. `hiru` is a light variant; `system` follows the OS. */
export const awaiThemeChoices = ["system", "light", "dark", "hiru"] as const;
export type AwaiThemeChoice = (typeof awaiThemeChoices)[number];
export type ResolvedAwaiTheme = "light" | "dark" | "hiru";

export function isAwaiThemeChoice(value: unknown): value is AwaiThemeChoice {
  return typeof value === "string" && (awaiThemeChoices as readonly string[]).includes(value);
}

/** The OSDK theme mode that matches an Awai choice. Hiru renders OSDK components in light. */
export function toOsdkThemeMode(choice: AwaiThemeChoice): OsdkThemeMode {
  return choice === "hiru" ? "light" : choice;
}

/** Resolve the Awai theme attribute once the OSDK provider knows the OS scheme. */
export function resolveAwaiTheme(choice: AwaiThemeChoice, osdkResolved: "light" | "dark"): ResolvedAwaiTheme {
  return choice === "hiru" ? "hiru" : osdkResolved;
}
