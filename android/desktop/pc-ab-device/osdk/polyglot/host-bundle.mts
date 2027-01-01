// polyglot/host-bundle.mts: ship the generated awai_osdk Python package with a host program (codex:awaios-polyglot-osdk).
//
// Host programs reach gad as `python3 -I -c PROGRAM` with JSON on stdin (fleet-ops, disk-control), or as a step
// file that HOSTED_PROGRAM writes next to its input.json (`python3 -I step.py input.json result.json`). Nothing is
// installed on gad: the package travels in the program's own input as `awaiOsdk` (module name -> source), and a
// short prelude at the top of the program checks it against the SHA-256 pinned in the program text, loads it
// into sys.modules and removes it from the input before the program reads it. A missing or altered bundle stops
// the program with {"ok": false, "error": "AWAI_OSDK_BUNDLE_REFUSED"}; it never runs without the types.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { PYTHON_DIR, REPO } from "./generate.mts";

export const BUNDLE_KEY = "awaiOsdk";
const MARKER = /^# awai-osdk-bundle: ([a-z_,]+) sha256=([0-9a-f]{64})$/m;

export type OsdkBundle = { sha256: string; modules: Record<string, string> };

/** awai_osdk, awai_osdk._query, awai_osdk._links, awai_osdk._runtime and the named ontology modules (plus *_links). */
export function osdkBundle(ontologies: readonly string[]): OsdkBundle {
  if (!ontologies.length || ontologies.some((o) => !/^[a-z_]+$/.test(o))) throw new Error(`bad ontology list ${ontologies.join(",")}`);
  const read = (file: string) => readFileSync(path.join(REPO, PYTHON_DIR, file), "utf8");
  const modules: Record<string, string> = {
    "awai_osdk._query": read("_query.py"),
    "awai_osdk._links": read("_links.py"),
    "awai_osdk._runtime": read("_runtime.py"),
    awai_osdk: read("__init__.py"),
  };
  for (const o of [...ontologies].sort()) {
    const linksFile = `${o}_links.py`;
    if (existsSync(path.join(REPO, PYTHON_DIR, linksFile))) modules[`awai_osdk.${o}_links`] = read(linksFile);
    modules[`awai_osdk.${o}`] = read(`${o}.py`);
  }
  return { sha256: bundleDigest(modules), modules };
}

/** SHA-256 over "name\0source\0" for each module in name order; the prelude recomputes the same. */
export function bundleDigest(modules: Record<string, string>): string {
  const h = createHash("sha256");
  for (const name of Object.keys(modules).sort()) h.update(`${name}\0${modules[name]}\0`, "utf8");
  return h.digest("hex");
}

/**
 * The program with the prelude in front. `stdin`: the program reads its JSON from stdin (the prelude hands it the
 * input without the bundle). `file`: a hosted step reading sys.argv[1] (the prelude rewrites that file without it).
 */
export function withOsdk(program: string, ontologies: readonly string[], mode: "stdin" | "file"): string {
  const bundle = osdkBundle(ontologies);
  const take = mode === "stdin"
    ? `_given = _j.load(_s.stdin)`
    : `_given = _j.load(open(_s.argv[1]))`;
  const refuse = mode === "stdin"
    ? `print(_j.dumps(_out)); _s.exit(0)`
    : `_j.dump(_out, open(_s.argv[2], "w")); _s.exit(0)`;
  const give = mode === "stdin"
    ? `_s.stdin = _io.StringIO(_j.dumps(_given))`
    : `_j.dump(_given, open(_s.argv[1], "w"))`;
  const prelude = String.raw`# awai-osdk-bundle: ${[...ontologies].sort().join(",")} sha256=${bundle.sha256}
import hashlib as _h, io as _io, json as _j, sys as _s, types as _t
${take}
def _awai_osdk(given, expect):
    b = given.pop("${BUNDLE_KEY}", None) if isinstance(given, dict) else None
    m = b.get("modules") if isinstance(b, dict) else None
    if not isinstance(m, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in m.items()):
        return False
    d = _h.sha256()
    for k in sorted(m): d.update((k + "\0" + m[k] + "\0").encode("utf-8"))
    if d.hexdigest() != expect or b.get("sha256") != expect:
        return False
    pkg = _t.ModuleType("awai_osdk"); pkg.__path__ = []; pkg.__package__ = "awai_osdk"; _s.modules["awai_osdk"] = pkg
    for k in ["awai_osdk._query", "awai_osdk._links", "awai_osdk._runtime", "awai_osdk"] + sorted(x for x in m if x.endswith("_links")) + sorted(x for x in m if x not in ("awai_osdk", "awai_osdk._query", "awai_osdk._links", "awai_osdk._runtime") and not x.endswith("_links")):
        mod = pkg if k == "awai_osdk" else _t.ModuleType(k)
        mod.__package__ = "awai_osdk"; _s.modules[k] = mod
        exec(compile(m[k], "<" + k + ">", "exec"), mod.__dict__)
        if k != "awai_osdk": setattr(pkg, k.split(".", 1)[1], mod)
    return True
if not _awai_osdk(_given, "${bundle.sha256}"):
    _out = {"ok": False, "error": "AWAI_OSDK_BUNDLE_REFUSED"}
    ${refuse}
${give}
del _given
`;
  return prelude + program;
}

/** The ontologies and digest a program's prelude pins, or undefined for a program without one. */
export function pinnedBundle(program: string): { ontologies: string[]; sha256: string } | undefined {
  const m = MARKER.exec(program);
  return m ? { ontologies: m[1].split(","), sha256: m[2] } : undefined;
}

function bundleFor(program: string): OsdkBundle | undefined {
  const pin = pinnedBundle(program);
  if (!pin) return undefined;
  const bundle = osdkBundle(pin.ontologies);
  if (bundle.sha256 !== pin.sha256) throw new Error(`AWAI_OSDK_BUNDLE_STALE: the program pins ${pin.sha256}, the tree has ${bundle.sha256}`);
  return bundle;
}

/**
 * The input a runner sends: the bundle next to a program that pins one, and inside the step input when the
 * program is HOSTED_PROGRAM carrying a step that pins one. Other programs get their input unchanged.
 */
export function attachOsdkBundle(program: string, input: Record<string, unknown>): Record<string, unknown> {
  const own = bundleFor(program);
  let out = own ? { ...input, [BUNDLE_KEY]: own } : input;
  const step = input.program;
  const stepInput = input.input;
  if (typeof step === "string" && stepInput && typeof stepInput === "object" && !Array.isArray(stepInput)) {
    const forStep = bundleFor(step);
    if (forStep) out = { ...out, input: { ...(stepInput as Record<string, unknown>), [BUNDLE_KEY]: forStep } };
  }
  return out;
}
