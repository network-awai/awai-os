// Compile src/tanaoroshi/*.cljc to src/*.js with the squint and esbuild that packages/awai-ui pins.
// --check compares without writing.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const app = resolve(import.meta.dirname, ".."), bin = resolve(app, "../../packages/awai-ui/node_modules");
if (!existsSync(join(bin, ".bin/squint"))) { console.error("install packages/awai-ui first"); process.exit(3); }
const out = mkdtempSync(join(tmpdir(), "tanaoroshi-"));
for (const name of ["domain", "control"]) {
execFileSync(join(bin, ".bin/squint"), ["compile", `src/tanaoroshi/${name}.cljc`, "--output-dir", out], { cwd: app, stdio: "pipe" });
const js = [`tanaoroshi/${name}.mjs`, `src/tanaoroshi/${name}.mjs`, `${name}.mjs`].map((x) => join(out, x)).find(existsSync)!;
const text = `// Generated from tanaoroshi/${name}.cljc by scripts/domain.mts. Do not edit.\n` +
  execFileSync(join(bin, ".bin/esbuild"), [js, "--bundle", "--format=esm", "--target=es2022"], { encoding: "utf8", env: { ...process.env, NODE_PATH: bin } })
    .replace(/^\/\/ .*(tmp|var|node_modules).*\n/gm, "");
const target = join(app, `src/${name}.js`);
if (process.argv.includes("--check")) { if (readFileSync(target, "utf8") !== text) { console.error(`src/${name}.js is out of date`); process.exit(1); } }
else writeFileSync(target, text);
}
