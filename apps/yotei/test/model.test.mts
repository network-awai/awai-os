import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const context: { window: { ItonamiDomain?: unknown }; console: Console } = {
  window: {},
  console,
};
vm.runInNewContext(
  readFileSync(new URL("../../../android/client/generated/domain.js", import.meta.url), "utf8"),
  context,
);
(globalThis as { ItonamiDomain?: unknown }).ItonamiDomain = context.window.ItonamiDomain;

const { decode, saveEvent, importEvents } = await import("../src/model.js");
const event = { id: "one", title: "<script>日本語</script>", at: 1900000000000 };

test("actual compiled cljc event model and legacy array migration preserve text and identity", () => {
  const s = saveEvent(decode(null), event);
  assert.equal(s.events[0].title, event.title);
  assert.deepEqual(importEvents(JSON.stringify([event])), s.events);
  assert.equal(decode(s).events[0].id, "one");
});

test("invalid dates, duplicate ids, damaged backups and unknown schema cannot replace state", () => {
  for (const raw of [
    "broken",
    '{"schema":"future","events":[]}',
    JSON.stringify([event, event]),
    JSON.stringify([{ ...event, at: 9e15 }]),
    JSON.stringify([{ ...event, title: "" }]),
  ]) {
    assert.throws(() => importEvents(raw));
  }
});

test("AwaiShellPlugin.kt uses JSONObject.NULL and dynamic packageName authority", () => {
  const kt = readFileSync(
    new URL("../src-tauri/gen/android/app/src/main/java/network/awai/shell/AwaiShellPlugin.kt", import.meta.url),
    "utf8",
  );
  assert.match(kt, /import org\.json\.JSONObject/);
  assert.match(kt, /put\("events",\s*if\s*\(raw\s*==\s*null\)\s*JSONObject\.NULL\s+else\s+validate\(raw\)\)/);
  assert.doesNotMatch(kt, /put\("events",\s*if\s*\(raw\s*==\s*null\)\s*null\b/);
  assert.match(kt, /content:\/\/\$\{owner\.packageName\}\.agenda\/events/);
  assert.doesNotMatch(kt, /content:\/\/network\.itonami\.yotei\.agenda\/events/);
});
