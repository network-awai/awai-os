import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const designDoc = resolve(root, "../../docs/design/awai-storybook-design.md");
const skip = new Set(["node_modules", "dist", "storybook-static", ".agent-output"]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (skip.has(name)) return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

// Markers for the Japanese government design system are built from code points
// so this file does not itself contain them.
const ja = String.fromCodePoint(0x30c7, 0x30b8, 0x30bf, 0x30eb, 0x5e81);
const forbidden = new RegExp([
  `\\b${"D"}A${"D"}S\\b`,
  ja,
  `digital\\s+agency`,
  `jp[-_]go[-_]dds`,
  `design\\.digital\\.go\\.jp`,
  `digital\\.go\\.jp`,
].join("|"), "i");

const own = files(root).filter((f) => !f.endsWith("pnpm-lock.yaml"));

it("contains no references to the Japanese government design system", () => {
  const hits = [...own, designDoc].filter((f) => forbidden.test(readFileSync(f, "utf8"))).map((f) => relative(root, f));
  expect(hits).toEqual([]);
});

it("adds no shell or .mjs files", () => {
  expect(own.filter((f) => /\.(sh|mjs)$/.test(f)).map((f) => relative(root, f))).toEqual([]);
});

it("ships no external service URL in runtime source", () => {
  const runtime = own.filter((f) => f.includes(`${join(root, "src")}/`));
  const urls = runtime.flatMap((f) => [...readFileSync(f, "utf8").matchAll(/https?:\/\/[^\s"'`)]+/g)].map((m) => m[0]));
  expect(urls.every((u) => new URL(u.replace(/<name>/, "x")).hostname.endsWith(".invalid"))).toBe(true);
});
