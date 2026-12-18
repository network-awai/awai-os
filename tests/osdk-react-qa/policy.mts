import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const blocked = /jp[-_]go[-_]dds|jpGoDigitalDesignSystem|dds\.css|dds\.lock|dads-|dds-ext-/i;
const source = /\.(?:css|html|json|[cm]?tsx?|[cm]?jsx?|yaml|yml)$/i;

export async function noJpGoDds(root: string): Promise<string[]> {
  const matches: string[] = [];
  async function walk(folder: string) {
    for (const entry of await readdir(join(root, folder), { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory() && ![".git", ".agent-output", "node_modules", "target"].includes(entry.name)) {
        await walk(path);
      }
      if (entry.isFile() && (blocked.test(path) || (source.test(path) && blocked.test(await readFile(join(root, path), "utf8"))))) {
        matches.push(path);
      }
    }
  }
  await walk("");
  return matches.sort();
}
