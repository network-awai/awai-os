// AWAI-4361 item 10: in the native host (dark), --tonal becomes --awai-container, so the
// "Comfortable" badge text must follow the same foreground as tonal buttons (--awai-primary),
// not a fixed navy that falls to about 1.07:1 on the dark container.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../client/app.css', import.meta.url), 'utf8');
const rule = (sel: string) => {
  const m = css.match(new RegExp(sel.replace(/\./g, '\\.') + '\\{([^}]*)\\}'));
  assert.ok(m, `${sel} rule exists`);
  return m[1];
};
const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

test('Comfortable badge text follows the native primary on the tonal container', () => {
  const body = rule('.badge.comfortable');
  assert.match(body, /background:var\(--tonal\)/);
  assert.match(body, /color:var\(--awai-primary,#1b2f57\)/);
});

test('fallback (no native host) keeps WCAG AA contrast on the light tonal', () => {
  const tonal = css.match(/--tonal:(#[0-9a-f]{6})/i)?.[1];
  assert.ok(tonal);
  assert.ok(ratio(tonal!, '#1b2f57') >= 4.5);
});

test("model-row wraps cleanly at 200% font scale and surfaces visible model-status errors", () => {
  const css = readFileSync(new URL("../client/app.css", import.meta.url), "utf8");
  const html = readFileSync(new URL("../client/index.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../client/app.js", import.meta.url), "utf8");
  assert.match(css, /\.model-row \.info\{[^}]*min-width:0[^}]*overflow-wrap:anywhere/);
  assert.match(css, /\.badge\{[^}]*white-space:normal/);
  assert.match(html, /id="model-status"[^>]*data-role="murakumo"/);
  assert.match(js, /hasBrokerLoaded=Array\.isArray\(status\?\.broker\?\.loadedModels\)/);
  assert.match(js, /action:'release',route:'broker'/);
});
