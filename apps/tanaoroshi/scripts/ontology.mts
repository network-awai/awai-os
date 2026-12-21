// Compile supervisor/ontology.mts to ontology.json with the repository's pinned OSDK maker (android/desktop/pc-ab-device/osdk).
// The maker resolves @osdk/maker from the definition's folder, so the definition is compiled from a copy placed there.
//   node scripts/ontology.mts           regenerate supervisor/ontology.json
//   node scripts/ontology.mts --check   fail when supervisor/ontology.json is not what the definition compiles to
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const here = resolve(import.meta.dirname, ".."), osdk = resolve(here, "../../android/desktop/pc-ab-device/osdk");
const src = join(here, "supervisor/ontology.mts"), target = join(here, "supervisor/ontology.json");
const copy = join(osdk, `.tanaoroshi-ontology-${process.pid}.mts`), out = join(mkdtempSync(join(tmpdir(), "tanaoroshi-ontology-")), "ontology.json");
try {
  copyFileSync(src, copy);
  execFileSync("pnpm", ["exec", "maker", "-i", copy, "-o", out], { cwd: osdk, stdio: ["ignore", "ignore", "inherit"] });
} finally { rmSync(copy, { force: true }); }
const made = readFileSync(out, "utf8");
if (process.argv.includes("--check")) {
  if (made !== readFileSync(target, "utf8")) { console.error("supervisor/ontology.json differs from supervisor/ontology.mts: run node scripts/ontology.mts"); process.exit(1); }
  console.log("supervisor/ontology.json matches");
} else { writeFileSync(target, made); console.log("wrote supervisor/ontology.json"); }
