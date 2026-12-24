// No private key is tracked in this repository, not even one for tests (AWAI-4195).
// Tests make their keys when they run. Reads the Git index, so a staged key is found before it is committed.
// usage: node private-key-scan.mts [repository]   (exit 1 and name the files, never their content)
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const KEY_FILE = /\.(?:key|p12|pfx|jks|keystore|pk8)$/i;

// `find` narrows the files down with git grep; `key` then needs real key material,
// so code and tests may still name a header or a prefix.
const KEY_CONTENT: ReadonlyArray<{ kind: string; find: string; key: RegExp }> = [
  { kind: "PEM private key", find: "PRIVATE KEY", key: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?:\s|\\r|\\n|["'+,])*(?:[A-Za-z-]+: [^\n]*\s+)*[A-Za-z0-9+/=]{40}/ },
  { kind: "age identity", find: "AGE-SECRET-KEY-", key: /AGE-SECRET-KEY-(?:PQ-)?1[0-9A-Z]{50}/ },
  { kind: "minisign secret key", find: "secret key", key: /untrusted comment:[^\n]*secret key[^\n]*\s+[A-Za-z0-9+/=]{100}/ },
];

export interface KeyFinding { readonly path: string; readonly kind: string }

function git(repo: string, args: readonly string[], okStatus: readonly number[] = [0]): string {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 29 });
  if (r.error || !okStatus.includes(r.status ?? -1)) throw new Error(`git ${args[0]} failed: ${r.error?.message ?? r.stderr}`);
  return r.stdout;
}

export function privateKeyFindings(repo: string): KeyFinding[] {
  const tracked = git(repo, ["ls-files", "-z"]).split("\0").filter(Boolean);
  if (tracked.length === 0) throw new Error("no tracked files: nothing was checked");
  const findings: KeyFinding[] = tracked.filter((path) => KEY_FILE.test(path)).map((path) => ({ path, kind: "key file" }));
  for (const { kind, find, key } of KEY_CONTENT) {
    // git grep answers 1 when nothing matches
    const candidates = git(repo, ["grep", "--cached", "-lzaF", "-e", find], [0, 1]).split("\0").filter(Boolean);
    for (const path of candidates) if (key.test(git(repo, ["show", `:${path}`]))) findings.push({ path, kind });
  }
  return findings;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repo = git(resolve(process.argv[2] ?? import.meta.dirname), ["rev-parse", "--show-toplevel"]).trim();
  const findings = privateKeyFindings(repo);
  for (const f of findings) console.error(`${f.path}: ${f.kind}`);
  if (findings.length) process.exit(1);
  console.log("no private key is tracked");
}
