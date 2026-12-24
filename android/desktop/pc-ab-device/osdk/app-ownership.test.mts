// docs/app-ownership.md names one owner for every directory in apps/ (AWAI-3559).
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const ROOT = new URL("../../../../", import.meta.url);
const section = readFileSync(new URL("docs/app-ownership.md", ROOT), "utf8").split("## Every directory in `apps/`")[1].split("\n## ")[0];
/** The directories in the first column, by group heading. */
const groups = Object.fromEntries(section.split(/^\*\*/m).slice(1).map((g) => [g.split(".**")[0],
  g.split("\n").filter((l) => l.startsWith("| `apps/")).flatMap((l) => [...l.split("|")[1].matchAll(/`apps\/([\w-]+)`/g)].map((m) => m[1]))]));
const android = (app: string) => existsSync(new URL(`apps/${app}/src-tauri/gen/android/app/build.gradle.kts`, ROOT));

test("every app directory has exactly one owner entry", () => {
  const listed = Object.values(groups).flat().sort();
  const present = readdirSync(new URL("apps/", ROOT), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  assert.deepEqual(listed, present);
});

test("a shared copy builds no APK, and a second build is really here", () => {
  assert.deepEqual(groups["Shared copy"].filter(android), []);
  assert.deepEqual(groups["Two Android builds with one package ID"].filter((a) => !android(a)), []);
});
