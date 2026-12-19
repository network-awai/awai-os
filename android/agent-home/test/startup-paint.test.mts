// AWAI-4358 (D6, D7): no white frame between the startup screen and the first React screen, and the startup mark
// paints whole. entry.tsx is JSX and not loadable by node --test, so this checks the source contract; the frames
// are measured on the emulator (workspaces/claude/awai-home-ui-loop, tick-05).
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const entry = fs.readFileSync(new URL("../src/entry.tsx", import.meta.url), "utf8");
const html = fs.readFileSync(new URL("../../client/index.html", import.meta.url), "utf8");

test("the first Setup and Home renders commit synchronously", () => {
  assert.match(entry, /import \{ flushSync \} from "react-dom";/);
  assert.match(entry, /if \(first\) flushSync\(\(\) => setupCurrent!\.root\.render\(tree\)\);/);
  assert.match(entry, /if \(first\) flushSync\(\(\) => root\.render\(tree\)\);/);
});

test("the startup mark is the small WebP, preloaded and decoded before paint", () => {
  assert.match(html, /<img src="assets\/awai-startup-mark-320\.webp"[^>]*decoding="sync"/);
  assert.match(html, /<link rel="preload" as="image" href="assets\/awai-startup-mark-320\.webp"/);
  assert.ok(fs.statSync(new URL("../../client/assets/awai-startup-mark-320.webp", import.meta.url)).size < 16 * 1024);
});

test("the host keeps the splash until the WebView commits visible content, with a bounded, logged hold (D8)", () => {
  const host = fs.readFileSync(new URL("../../shared/src/network/awai/platform/HostActivity.java", import.meta.url), "utf8");
  assert.match(host, /static final long SPLASH_HOLD_MAX_MS = 2000;/);
  assert.match(host, /addOnPreDrawListener\(/);
  assert.match(host, /if \(!pageVisible && held < SPLASH_HOLD_MAX_MS\) return false;/);
  assert.match(host, /removeOnPreDrawListener\(this\)/);
  assert.match(host, /onPageCommitVisible\(WebView view,String url\) \{ pageVisible=true; receiptIfVisible\(\); \}/);
  assert.match(host, /splash hold timed out after /);
});
