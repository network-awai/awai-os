export const THEME_KEY = "otehon.theme.v1";
export const THEMES = ["Asa", "Hiru", "Yoru"];

export function systemTheme(matchMediaFn) {
  try {
    const mm = matchMediaFn ?? globalThis.matchMedia;
    if (typeof mm === "function" && mm("(prefers-color-scheme: dark)")?.matches === true) {
      return "Yoru";
    }
  } catch {
    // Fall back to Asa when media query is unavailable.
  }
  return "Asa";
}

export function readSavedTheme(storage) {
  try {
    const saved = (storage ?? globalThis.localStorage).getItem(THEME_KEY);
    return THEMES.includes(saved) ? saved : null;
  } catch {
    return null;
  }
}

export function readTheme(storage, matchMediaFn) {
  return readSavedTheme(storage) ?? systemTheme(matchMediaFn);
}

export function saveTheme(storage, theme) {
  if (!THEMES.includes(theme)) return false;
  try {
    (storage ?? globalThis.localStorage).setItem(THEME_KEY, theme);
    return true;
  } catch {
    return false;
  }
}
