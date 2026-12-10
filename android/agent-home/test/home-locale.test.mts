// AWAI-4358: before HomeDevice loads, Home must take its language from the page, not assume Japanese.
// AgentHome.tsx is JSX and is not loadable by node --test, so this checks the source contract;
// the rendered loading state is checked on the emulator (workspaces/claude/awai-home-ui-loop).
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const src = fs.readFileSync(new URL("../src/AgentHome.tsx", import.meta.url), "utf8");

test("AgentHome falls back to the page locale while HomeDevice is loading", () => {
  assert.doesNotMatch(src, /d\?\.locale \?\? "ja"/, "must not default the UI language to Japanese before the device loads");
  assert.match(src, /d\?\.locale \?\? pageLocale\(\)/);
  assert.match(src, /document\.documentElement\.lang/);
  assert.match(src, /navigator\.language/);
});

test("both locales define the loading text", () => {
  assert.match(src, /loading: "読み込み中…"/);
  assert.match(src, /loading: "Loading…"/);
});
