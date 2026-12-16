import { strict as assert } from "node:assert";
import { test } from "node:test";
import { readSavedTheme, readTheme, saveTheme, systemTheme, THEME_KEY } from "../src/theme.js";

test("each selected theme survives a new read, invalid values are ignored", () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) };
  assert.equal(readTheme(storage), "Asa");
  for (const name of ["Asa", "Hiru", "Yoru"]) {
    assert.equal(saveTheme(storage, name), true);
    assert.equal(readTheme(storage), name);
  }
  assert.equal(saveTheme(storage, "invalid"), false);
  assert.equal(values.get(THEME_KEY), "Yoru");
  values.set(THEME_KEY, "invalid");
  assert.equal(readTheme(storage), "Asa");
});

test("storage denial leaves the interface usable", () => {
  const denied = { getItem() { throw Error("denied"); }, setItem() { throw Error("denied"); } };
  assert.equal(readTheme(denied), "Asa");
  assert.equal(saveTheme(denied, "Asa"), false);
});

test("unsaved theme follows prefers-color-scheme dark to Yoru while explicit choice overrides it", () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) };
  const darkMedia = (q) => ({ matches: q === "(prefers-color-scheme: dark)" });
  const lightMedia = () => ({ matches: false });

  assert.equal(readSavedTheme(storage), null);
  assert.equal(systemTheme(darkMedia), "Yoru");
  assert.equal(systemTheme(lightMedia), "Asa");
  assert.equal(readTheme(storage, darkMedia), "Yoru");
  assert.equal(readTheme(storage, lightMedia), "Asa");

  assert.equal(saveTheme(storage, "Asa"), true);
  assert.equal(readSavedTheme(storage), "Asa");
  assert.equal(readTheme(storage, darkMedia), "Asa");
});
