// AWAI-4358 (D5): while HomeDevice loads, Home paints its own layout (date, clock, section frames, dock),
// not a bare text line on a white page. AgentHome.tsx is JSX and not loadable by node --test, so this
// checks the source contract; the rendered first frame is checked on the emulator (workspaces/claude/awai-home-ui-loop).
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { tables } from "../src/messages.ts";

const src = fs.readFileSync(new URL("../src/AgentHome.tsx", import.meta.url), "utf8");
const entry = fs.readFileSync(new URL("../src/entry.tsx", import.meta.url), "utf8");
const session = fs.readFileSync(new URL("../src/SessionHome.tsx", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../agent-home.css", import.meta.url), "utf8");

const loading = src.slice(src.indexOf("function HomeLoading("), src.indexOf("function useNow("));

test("AWAI-4534: the phone overlay stays out of the way of the sequence stop control",()=>{
  assert.match(session,/!running && \(log \|\| \(asset && !folded && !reviewing\)\) && \(\s*<article>/);
  assert.match(session,/ref=\{stopButton\}[\s\S]*?>\{msg\("composer\.stop"\)\}<\/button>/);
  assert.equal(tables.ja["composer.stop"],"停止");
  const helper=session.slice(session.indexOf("{example && tab && app &&"),session.indexOf("{folded && source && !citation"));
  assert.match(helper,/<button type="button"/);
  assert.match(helper,/setDraft\(s\.draft\)/);
  assert.doesNotMatch(helper,/submitMessage\(|native\(|launchOnce\(|runSequence\(/);
});

test("the loading branch renders the Home layout, not a bare muted line", () => {
  assert.match(src, /if \(!d \|\| waiting\) return <HomeLoading /);
  // D86: every query must have returned; D85: the placeholder's clock follows the 12/24-hour setting.
  for (const q of ["agents", "apps", "events"]) assert.ok(src.includes(`(${q}Data === undefined && ${q}.isLoading)`), q);
  assert.match(entry, /<SessionHome actions=\{actions\} snapshot=\{snapshot\}/);
  assert.match(session, /is24HourHint=\{snapshot\.is24Hour===undefined \? undefined : String\(snapshot\.is24Hour\)\}/);
  assert.doesNotMatch(src, /aria-busy="true"><p className="ah-muted">\{t\.loading\}/);
});

test("the loading layout keeps clock, dock, a status for screen readers and busy state", () => {
  assert.ok(loading.length > 0, "HomeLoading must be defined");
  assert.match(loading, /aria-busy="true"/);
  assert.match(loading, /<Clock t=\{t\} now=\{now\} is24Hour=\{is24Hour\} \/>/);
  assert.match(loading, /<Dock t=\{t\} actions=\{actions\} \/>/);
  assert.match(loading, /<p className="ah-sr" role="status">\{t\.loading\}<\/p>/);
  assert.match(loading, /ah-skel/);
});

test("the host's PC hint picks the layout before the device loads", () => {
  assert.match(session, /pcHint=\{Boolean\(snapshot\.isPC\)\}/);
  assert.match(loading, /isPC \? " ah-pc" : ""/);
});

test("the styles define the visually hidden status and the placeholders", () => {
  for (const cls of [".ah-sr", ".ah-skel", ".ah-skel-agent", ".ah-skel-agenda"]) assert.ok(css.includes(cls), cls);
});

test("AWAI-168: every checkbox says its name to a screen reader", () => {
  const boxes = [...session.matchAll(/<input\s[^]*?\/>/g)].map(m => m[0]).filter(tag => tag.includes('type="checkbox"'));
  assert.ok(boxes.length > 0);
  for (const box of boxes) assert.match(box, /aria-label=/);
});
