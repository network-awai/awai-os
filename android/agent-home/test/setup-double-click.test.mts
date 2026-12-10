// AWAI-4358 D92: a double click on one setup step must not press the next one. AgentSetup.tsx is JSX, so this checks the
// source contract; the behavior is checked on the emulator (workspaces/claude/awai-home-ui-loop, tick-124).
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const src = fs.readFileSync(new URL("../src/AgentSetup.tsx", import.meta.url), "utf8");

test("a press in a view's first half second is dropped, for every step and detail view", () => {
  assert.match(src, /useLayoutEffect\(\(\) => \{\s+shownAt\.current = performance\.now\(\);\s+\}, \[currentStep, detailOpen\]\);/);
  assert.match(src, /onClickCapture=\{\(e\) => \{\s+if \(e\.timeStamp - shownAt\.current < 500\)/);
});
