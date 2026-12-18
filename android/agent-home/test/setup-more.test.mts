// AWAI-4358 D89: a scrolling setup panel says that it goes on below. AgentSetup.tsx is JSX, so this checks the source
// contract; what is drawn is checked on the emulator (workspaces/claude/awai-home-ui-loop, tick-119).
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const src = fs.readFileSync(new URL("../src/AgentSetup.tsx", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../agent-home.css", import.meta.url), "utf8");

test("the panel reports hidden content and offers a way down", () => {
  assert.match(src, /data-more=\{more\}/);
  assert.match(src, /more === "panel" && \(/);
  assert.match(css, /data-more="body"\] \.ah-setup-body \{[^}]*mask-image/);
});

test("the cue does not change how far the panel scrolls, and is not a focus stop", () => {
  assert.match(css, /\.ah-setup-more \{[^}]*block-size:max\(3rem,48px\);\s*margin-block-start:calc\(0px - max\(3rem,48px\) - var\(--ah-setup-gap\)\)/);
  assert.match(src, /className="ah-setup-more"\s+tabIndex=\{-1\}\s+aria-hidden="true"/);
});

test("a new step starts at the top", () => {
  assert.match(src, /panelRef\.current\?\.scrollTo\(\{ top: 0 \}\);/);
});
