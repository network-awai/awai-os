// Build dist/: TypeScript declarations and ESM, plus the theme stylesheet.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
rmSync(dist, { recursive: true, force: true });
execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", join(root, "tsconfig.build.json")], { stdio: "inherit", cwd: root });
mkdirSync(dist, { recursive: true });
copyFileSync(join(root, "src/theme.css"), join(dist, "theme.css"));
console.log("built", dist);
