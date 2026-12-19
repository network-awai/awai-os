// OSDK coverage Function (item 1336, scope codex:osdk-coverage). Read-only, deterministic.
//
// Measures, per area, how much of Awai OS development is reachable solely through an OSDK Action
// (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE, audit receipt) or a read-only Function, from the source tree:
//
//   node maturity.mts osdk-coverage [--root DIR] [--items] [--json]
//   node maturity.mts osdk-coverage --check osdk-coverage-baseline.json      (CI: fails when an area drops)
//   node maturity.mts osdk-coverage --write-baseline osdk-coverage-baseline.json
//
// Items (each has exactly one area; scripts are also counted in `script-wrapping`):
//   script   every .py / .sh / .mjs under android/ that performs an operation: every .sh, a .py with a
//            `__main__` block, a .mjs that reads process.argv. Tests, test fixtures and library modules are
//            not operations.
//   doc-step every command line in a shell code block of a runbook or README: android/**/*.md and
//            docs/**/*runbook*.md (docs/evidence and dated records such as RESULTS-20261117.md are records,
//            and archive/ is not an install path).
//   ci-step  every command line of a CI gate: .awai/ci.json steps and .github/workflows run steps.
//
// Covered:
//   script   an OSDK Action module (an osdk/*.mts that carries VALIDATE_ONLY, or one it imports) names the
//            script, AND no direct invocation path remains: no doc code block, CI step, workflow or other
//            non-test program outside osdk/ names it.
//   doc-step / ci-step   the command enters through an OSDK entry point (an osdk/*.mts program, a package
//            script of the osdk package, or a step whose workdir is the osdk directory).
//
// The tree is walked from the filesystem (CI stages a tarball without .git) in sorted order, so the same
// tree always yields the same numbers. Nothing is executed and nothing is written except --write-baseline.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const OSDK_COVERAGE_SCHEMA = "awai.osdk-coverage.v1" as const;
export const OSDK_COVERAGE_TARGET = 0.95;

export const COVERAGE_AREAS = ["decisions-gates", "build-rc", "signing", "ota-publish", "device-ops", "script-wrapping"] as const;
export type CoverageArea = (typeof COVERAGE_AREAS)[number];

/** The denominator of each area, in words. Published with the numbers. */
export const AREA_BASIS: Record<CoverageArea, string> = {
  "decisions-gates": "every CI gate command (.awai/ci.json steps, .github/workflows run steps) and every operation script whose name is a gate (gate, check, verify, policy, audit, lint, validate)",
  "build-rc": "every operation script and runbook/README command that builds, patches, stages or composes an image or RC and is not in another area",
  signing: "every operation script and runbook/README command that signs or handles keys (sign, key, avb, vbmeta, cert, keystore, apksigner, op read)",
  "ota-publish": "every operation script and runbook/README command that publishes an OTA, feed, pointer, catalog or F-Droid index",
  "device-ops": "every operation script and runbook/README command that acts on a device or VM (adb, fastboot, ssh, qmp, kvm, qemu, cuttlefish, flash, dd)",
  "script-wrapping": "every operation script under android/ (.py with __main__, .sh, .mjs reading argv); covered when an OSDK Action names it and no direct invocation path remains",
};

export type ItemKind = "script" | "doc-step" | "ci-step";
export interface CoverageItem { id: string; kind: ItemKind; area: CoverageArea; path: string; line?: number; text?: string; covered: boolean; reason: string }
export interface AreaResult { area: CoverageArea; covered: number; denominator: number; ratio: string; basis: string }
export interface CoverageReport { schema: typeof OSDK_COVERAGE_SCHEMA; target: number; areas: AreaResult[]; items: CoverageItem[] }

// ---------- tree ----------
const SKIP_DIRS = new Set([".git", "node_modules", "archive", ".agent-output", "out", "dist", "build", ".gradle", ".next", "target", ".pnpm-store"]);
export const OSDK_DIR = "android/desktop/pc-ab-device/osdk";

/** A read-only view of the tree: sorted repo-relative paths and a reader. */
export interface Tree { files: string[]; read(p: string): string }

export function fsTree(root: string): Tree {
  const files: string[] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(path.join(root, rel)).sort()) {
      const r = rel ? `${rel}/${name}` : name;
      let st;
      try { st = statSync(path.join(root, r)); } catch { continue; }
      if (st.isDirectory()) { if (!SKIP_DIRS.has(name) && r !== "docs/evidence") walk(r); }
      else if (st.isFile() && st.size <= 4 * 1024 * 1024) files.push(r);
    }
  };
  walk("");
  return { files, read: p => readFileSync(path.join(root, p), "utf8") };
}

export function memTree(m: Record<string, string>): Tree {
  return { files: Object.keys(m).sort(), read: p => m[p] ?? "" };
}

// ---------- classification ----------
const base = (p: string) => p.split("/").pop()!;
const isTestPath = (p: string) => /(^|\/)(tests?|__tests__|fixtures?|testdata)\//.test(p) || /(^|[._-])test([._-]|s?\.)|_test\.|\.test\./.test(base(p));

export function isOperationScript(p: string, text: string): boolean {
  if (!p.startsWith("android/") || isTestPath(p)) return false;
  if (p.endsWith(".sh")) return true;
  if (p.endsWith(".py")) return /^if\s+__name__\s*==\s*["']__main__["']/m.test(text);
  if (p.endsWith(".mjs")) return /process\.argv/.test(text);
  return false;
}

/** A gate word as its own part of the file name (so "delegated" is not "gate"). */
const GATE_RE = /(^|[-_.])(gate|check|verify|policy|audit|lint|validate)([-_.]|$)/i;
const SIGN_RE = /(sign|\bkeys?\b|[-_]keys?[-_.]|avb|vbmeta|\bcert|keystore|apksigner|\bop read\b)/i;
const OTA_RE = /(\bota\b|ota[-_]|publish|\bfeed\b|pointer|catalog|fdroid|release-run|wrangler|\bb2 )/i;
const DEVICE_RE = /(\badb\b|fastboot|\bssh\b|\bscp\b|qmp|\bkvm\b|qemu|cuttlefish|launch_cvd|\bcvd\b|\bflash|\bdd\b|efibootmgr|virsh|scrcpy|\bdevices?\b|[-_]device[-_.]|\bunit\b)/i;

/** One area per item; order matters: gate names, signing, OTA, device, then build. */
export function areaOf(kind: ItemKind, subjectIn: string): CoverageArea {
  if (kind === "ci-step") return "decisions-gates";
  // The directory name pc-ab-device names the product, not a device operation.
  const subject = subjectIn.replace(/pc-ab-device/g, "pc-ab");
  if (kind === "script" && GATE_RE.test(base(subject))) return "decisions-gates";
  if (SIGN_RE.test(subject)) return "signing";
  if (OTA_RE.test(subject)) return "ota-publish";
  if (DEVICE_RE.test(subject)) return "device-ops";
  return "build-rc";
}

// ---------- commands in docs and CI ----------
const SHELL_LANGS = new Set(["", "sh", "bash", "shell", "zsh", "console", "sh-session", "shellsession"]);
/** First words that only move around or read the tree; they are not operation steps. */
const TRIVIAL = new Set(["umask", "chmod", "touch", "ln", "read", "local", "return", "shasum", "sha256sum", "cd", "export", "echo", "printf", "ls", "cat", "less", "head", "tail", "mkdir", "set", "unset", "source", ".", "true", "false", "sleep", "grep", "rg", "pwd", "git", "gh", "test", "[", "wc", "diff", "cmp", "jq", "find", "tree", "which", "env", "exit", "fi", "then", "else", "done", "do", "esac", "}", "{", ")", "(", "if", "for", "while", "case", "pushd", "popd", "open", "code"]);

/** The command's first word after a prompt, env assignments and sudo. undefined: not a command line. */
export function commandWord(line: string): string | undefined {
  let s = line.trim().replace(/^[$%>]\s+/, "");
  if (!s || s.startsWith("#") || s.startsWith("//")) return undefined;
  for (;;) {
    const m = s.match(/^(?:sudo(?:\s+-\S+)*|[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)|time|nohup)\s+/);
    if (!m) break;
    s = s.slice(m[0].length);
  }
  // A line that only assigns a variable runs nothing.
  if (/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s*(?:#.*)?$/.test(s)) return undefined;
  const w = s.match(/^\S+/)?.[0];
  if (!w || w.startsWith("#")) return undefined;
  // Installing the package's own dependencies is setup, not an operation.
  if (/^(pnpm|npm|yarn)$/.test(w) && /^\S+\s+(?:(?:--dir|-C|--prefix)\s+\S+\s+)?(install|i|ci)\b/.test(s)) return undefined;
  return w;
}

export interface Cmd { path: string; line: number; text: string; workdir?: string; doc?: boolean }

/** Command lines inside shell code fences of a Markdown file. Continuations join onto their first line. */
export function docCommands(p: string, md: string): Cmd[] {
  const out: Cmd[] = [];
  const home = p.startsWith(`${OSDK_DIR}/`) ? OSDK_DIR : undefined;
  let fence: string | undefined, lang = "", cont: Cmd | undefined, workdir = home, skipCont = false;
  md.split("\n").forEach((raw, i) => {
    const f = raw.match(/^\s*(```+|~~~+)\s*([\w-]*)/);
    if (f && (!fence || raw.trim().startsWith(fence))) {
      if (fence) { fence = undefined; cont = undefined; workdir = home; } else { fence = f[1]; lang = f[2].toLowerCase(); }
      return;
    }
    if (!fence || !SHELL_LANGS.has(lang)) return;
    const cd = raw.trim().replace(/^[$%>]\s+/, "").match(/^cd\s+(\S+)/);
    if (cd) workdir = /pc-ab-device\/osdk\/?$/.test(cd[1]) ? OSDK_DIR : undefined;
    if (cont) { cont.text += " " + raw.trim().replace(/\\$/, ""); if (!/\\\s*$/.test(raw)) cont = undefined; return; }
    if (skipCont) { if (!/\\\s*$/.test(raw)) skipCont = false; return; }
    const w = commandWord(raw);
    if (!w || TRIVIAL.has(w)) { if (/\\\s*$/.test(raw)) skipCont = true; return; }
    if (lang === "console" && !/^\s*[$%#]\s/.test(raw)) return; // console output, not a command
    const c: Cmd = { path: p, line: i + 1, text: raw.trim().replace(/\\$/, "").trim(), workdir, doc: true };
    out.push(c);
    if (/\\\s*$/.test(raw)) cont = c;
  });
  return out;
}

/** Each step of .awai/ci.json, joined with its job's workdir. */
export function ciJsonCommands(p: string, text: string): Cmd[] {
  let spec: { jobs?: { id: string; workdir?: string; steps?: { id: string; run: string; workdir?: string }[] }[] };
  try { spec = JSON.parse(text); } catch { return []; }
  const lines = text.split("\n");
  const out: Cmd[] = [];
  for (const j of spec.jobs ?? []) for (const s of j.steps ?? []) {
    const idx = lines.findIndex(l => l.includes(`"id": ${JSON.stringify(s.id)}`));
    out.push({ path: p, line: idx + 1, text: s.run, workdir: s.workdir ?? j.workdir });
  }
  return out;
}

/** Command lines of `run:` steps in a GitHub workflow (single line and block scalars). */
export function workflowCommands(p: string, yml: string): Cmd[] {
  const out: Cmd[] = [];
  const lines = yml.split("\n");
  let workdir: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const wd = lines[i].match(/^\s*(?:-\s+)?working-directory:\s*(\S+)/);
    if (wd) workdir = wd[1].replace(/^["']|["']$/g, "");
    const m = lines[i].match(/^(\s*)(?:-\s+)?run:\s*(.*)$/);
    if (!m) continue;
    const push = (t: string, n: number) => { const w = commandWord(t); if (w && !TRIVIAL.has(w)) out.push({ path: p, line: n + 1, text: t.trim(), workdir }); };
    if (/^[|>][-+]?\s*$/.test(m[2])) {
      const ind = m[1].length;
      let cont: Cmd | undefined, skip = false;
      for (let k = i + 1; k < lines.length; k++) {
        const l = lines[k];
        if (l.trim() && l.search(/\S/) <= ind) break;
        if (cont) { cont.text += " " + l.trim().replace(/\\$/, ""); if (!/\\\s*$/.test(l)) cont = undefined; continue; }
        if (skip) { if (!/\\\s*$/.test(l)) skip = false; continue; }
        const before = out.length;
        push(l.replace(/\\\s*$/, ""), k);
        if (/\\\s*$/.test(l)) { if (out.length > before) cont = out[out.length - 1]; else skip = true; }
      }
    } else push(m[2], i);
    workdir = undefined;
  }
  return out;
}

// ---------- OSDK entry points and Action modules ----------
export interface OsdkIndex { modules: Set<string>; uniqueModules: Set<string>; packageScripts: Set<string>; actionModules: string[] }

export function osdkIndex(t: Tree): OsdkIndex {
  const mts = t.files.filter(f => f.startsWith(`${OSDK_DIR}/`) && f.endsWith(".mts") && !f.slice(OSDK_DIR.length + 1).includes("/") && !/\.test\.mts$/.test(f));
  const modules = new Set(mts.map(base));
  let packageScripts = new Set<string>();
  try { packageScripts = new Set(Object.keys(JSON.parse(t.read(`${OSDK_DIR}/package.json`)).scripts ?? {})); } catch { /* no package */ }
  const direct = mts.filter(f => /VALIDATE_ONLY/.test(t.read(f)) && base(f) !== "osdk-coverage.mts");
  const actionModules = new Set(direct);
  for (const f of direct) for (const m of t.read(f).matchAll(/from\s+["']\.\/([\w.-]+\.mts)["']/g)) if (modules.has(m[1])) actionModules.add(`${OSDK_DIR}/${m[1]}`);
  const elsewhere = new Set(t.files.filter(f => f.endsWith(".mts") && !f.startsWith(`${OSDK_DIR}/`)).map(base));
  const uniqueModules = new Set([...modules].filter(m => !elsewhere.has(m)));
  return { modules, uniqueModules, packageScripts, actionModules: [...actionModules].sort() };
}

/** The command enters through an OSDK Action or Function: an osdk program, an osdk package script, or the osdk workdir. */
export function viaOsdk(c: Cmd, ix: OsdkIndex): boolean {
  const inOsdk = !!c.workdir && c.workdir.replace(/\/$/, "") === OSDK_DIR;
  // A CI gate step that runs in the osdk package is an OSDK gate.
  if (inOsdk && !c.doc) return true;
  // A documented command in the osdk directory must itself call an osdk program or package script.
  if (inOsdk) {
    const w = commandWord(c.text);
    const node = c.text.match(/\bnode\s+(?:--\S+\s+)*(?:\.\/)?([\w.\/-]+\.mts)\b/);
    if (w === "node" && node && (ix.modules.has(node[1]) || node[1].startsWith("polyglot/"))) return true;
    const pn = c.text.match(/^\s*(?:[$%>]\s+)?pnpm\s+(?:run\s+)?([\w:-]+)/);
    if (pn && (ix.packageScripts.has(pn[1]) || pn[1] === "exec")) return true;
    return false;
  }
  if (/pc-ab-device\/osdk\/[\w.\/-]*\.mts\b/.test(c.text)) return true;
  const pn = c.text.match(/\bpnpm\s+(?:--dir|-C)\s+(\S+)\s+(?:run\s+)?([\w:-]+)/);
  if (pn && pn[1].replace(/^\.\//, "").replace(/\/$/, "").endsWith("pc-ab-device/osdk") && (ix.packageScripts.has(pn[2]) || pn[2] === "exec" || pn[2] === "test")) return true;
  // `node fleet-ops.mts ...` names an osdk program when no other .mts in the tree has that name.
  const node = c.text.match(/\bnode\s+(?:--\S+\s+)*(?:\.\/)?([\w.-]+\.mts)\b/);
  if (node && ix.uniqueModules.has(node[1])) return true;
  return false;
}

// ---------- the Function ----------
/** A dated record (RESULTS-20261117.md, *-20261125.md) records what was run; like docs/evidence it is not rewritten. A runbook stays an instruction even when dated. */
export const isDatedRecord = (p: string) => !/runbook/i.test(base(p)) && /(^|[-_])20\d{6}([-_.]|$)/.test(base(p).replace(/\.md$/, ""));

/** A program's text without comment-only lines and module imports, which name a file without running it. */
export function invocationText(text: string): string {
  return text.split("\n").filter(l => {
    const t = l.trim();
    if (/^(#|\/\/|\*|\/\*)/.test(t)) return false;
    if (/^(import|export)\b[^;]*\bfrom\s*["'][^"']+["']/.test(t) || /^import\s*["'][^"']+["']/.test(t)) return false;
    return true;
  }).join("\n");
}

const tokenRe = (name: string) => new RegExp(`(^|[\\s"'\`(/=,:\\[])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.-])`);
const ratio = (n: number, d: number) => (d === 0 ? "unknown" : (Math.round((n / d) * 1000) / 1000).toString());

export function osdkCoverage(t: Tree): CoverageReport {
  const ix = osdkIndex(t);
  const docs = t.files.filter(f => f.endsWith(".md") && !isDatedRecord(f) && (f.startsWith("android/") || (f.startsWith("docs/") && /runbook/i.test(base(f)))));
  const docCmds = docs.flatMap(f => docCommands(f, t.read(f)));
  const ciCmds = [
    ...(t.files.includes(".awai/ci.json") ? ciJsonCommands(".awai/ci.json", t.read(".awai/ci.json")) : []),
    ...t.files.filter(f => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f)).flatMap(f => workflowCommands(f, t.read(f))),
  ];
  const scripts = t.files.filter(f => /\.(py|sh|mjs)$/.test(f) && isOperationScript(f, t.read(f)));
  const names = new Map<string, number>();
  for (const s of scripts) names.set(base(s), (names.get(base(s)) ?? 0) + 1);
  // A unique base name is enough to name a script; a shared one needs its repo path.
  const keyOf = (s: string) => (names.get(base(s)) === 1 ? base(s) : s);
  // Programs that could invoke a script directly: any code outside osdk/ that is not a test.
  const programs = t.files.filter(f => /\.(py|sh|mjs|mts|ts|js|cjs|bash|mk)$|(^|\/)(Makefile|Justfile)$/.test(f) && !f.startsWith(`${OSDK_DIR}/`) && !isTestPath(f));
  // A mention in a comment or a module import is not an invocation of the script's program.
  const programText = new Map(programs.map(f => [f, invocationText(t.read(f))]));
  const actionText = ix.actionModules.map(f => t.read(f)).join("\n");

  const items: CoverageItem[] = [];
  // A script called only by covered scripts is an implementation detail of their Action.
  const facts = scripts.map(s => {
    const key = keyOf(s), re = tokenRe(key);
    const bound = re.test(actionText) || actionText.includes(s);
    const steps: string[] = [], callers: string[] = [];
    for (const c of [...docCmds, ...ciCmds]) if (!viaOsdk(c, ix) && re.test(c.text)) steps.push(`${c.path}:${c.line}`);
    for (const [f, text] of programText) if (f !== s && base(f) !== base(s) && re.test(text)) callers.push(f);
    return { s, bound, steps, callers };
  });
  // A program outside the denominator that an Action module names (a gate's own checker, for example) is
  // reached only through that Action, so its mentions are not direct paths. They do not grant coverage either:
  // a mention cannot be told from an invocation, so the script still needs its own Action or a covered caller.
  const inDenominator = new Set(scripts);
  const boundOutside = (f: string) => !inDenominator.has(f) && actionText.includes(f);
  // Greatest fixpoint: drop a candidate while any caller is outside the set, then keep only the scripts an
  // Action reaches (bound, or called by a kept script), so scripts that only call each other still need an Action.
  const bySrc = new Map(facts.map(f => [f.s, f]));
  const cand = new Set(facts.filter(f => !f.steps.length && (f.bound || f.callers.length)).map(f => f.s));
  for (let changed = true; changed;) {
    changed = false;
    for (const s of [...cand]) if (bySrc.get(s)!.callers.some(c => !cand.has(c) && !boundOutside(c))) { cand.delete(s); changed = true; }
  }
  const coveredSet = new Set([...cand].filter(s => bySrc.get(s)!.bound));
  for (let changed = true; changed;) {
    changed = false;
    for (const s of cand) if (!coveredSet.has(s) && bySrc.get(s)!.callers.some(c => coveredSet.has(c))) { coveredSet.add(s); changed = true; }
  }
  const list = (xs: string[]) => `${xs.slice(0, 3).join(", ")}${xs.length > 3 ? ` (+${xs.length - 3})` : ""}`;
  for (const f of facts) {
    const covered = coveredSet.has(f.s);
    const openCallers = f.callers.filter(c => !coveredSet.has(c) && !boundOutside(c));
    const direct = [...f.steps, ...openCallers];
    const reason = covered ? (f.bound ? "named by an OSDK Action module; no direct invocation path" : `called only by covered scripts: ${list(f.callers)}`)
      : !direct.length ? (f.bound ? "named by an OSDK Action module, but only scripts no Action reaches call it" : "no OSDK Action module names it")
      : !f.bound && !openCallers.length ? `no OSDK Action module names it; direct: ${list(f.steps)}`
      : `direct invocation path remains: ${list(direct)}${f.bound ? "" : "; no OSDK Action module names it"}`;
    items.push({ id: `script:${f.s}`, kind: "script", area: areaOf("script", f.s), path: f.s, covered, reason });
  }
  for (const c of docCmds) {
    const ok = viaOsdk(c, ix);
    items.push({ id: `doc-step:${c.path}:${c.line}`, kind: "doc-step", area: areaOf("doc-step", c.text), path: c.path, line: c.line, text: c.text.slice(0, 200), covered: ok, reason: ok ? "enters through an OSDK entry point" : "runs a command outside OSDK" });
  }
  for (const c of ciCmds) {
    const ok = viaOsdk(c, ix);
    items.push({ id: `ci-step:${c.path}:${c.line}`, kind: "ci-step", area: "decisions-gates", path: c.path, line: c.line, text: c.text.slice(0, 200), covered: ok, reason: ok ? "enters through an OSDK entry point" : "gate runs outside OSDK" });
  }
  // Two commands can share a line (a joined continuation); keep ids unique in a fixed order.
  const seen = new Map<string, number>();
  for (const it of items) { const k = seen.get(it.id) ?? 0; seen.set(it.id, k + 1); if (k) it.id = `${it.id}#${k}`; }

  const areas = COVERAGE_AREAS.map(area => {
    const inArea = items.filter(it => (area === "script-wrapping" ? it.kind === "script" : it.area === area));
    const cov = inArea.filter(it => it.covered).length;
    return { area, covered: cov, denominator: inArea.length, ratio: ratio(cov, inArea.length), basis: AREA_BASIS[area] };
  });
  return { schema: OSDK_COVERAGE_SCHEMA, target: OSDK_COVERAGE_TARGET, areas, items };
}

// ---------- CI check ----------
export interface CoverageBaseline { schema: "awai.osdk-coverage-baseline.v1"; target: number; enforceTarget: boolean; areas: Record<string, { covered: number; denominator: number; ratio: string }> }

/** Failures: an area whose ratio fell below its baseline, or below the target once enforceTarget is set or the baseline reached it. */
export function checkCoverage(r: CoverageReport, b: CoverageBaseline): string[] {
  const out: string[] = [];
  for (const a of r.areas) {
    const was = b.areas[a.area];
    const now = a.ratio === "unknown" ? 0 : Number(a.ratio);
    if (!was) { out.push(`${a.area}: no baseline entry`); continue; }
    const before = was.ratio === "unknown" ? 0 : Number(was.ratio);
    if (now < before) out.push(`${a.area}: ${a.covered}/${a.denominator} = ${a.ratio} dropped below the baseline ${was.covered}/${was.denominator} = ${was.ratio}`);
    if ((b.enforceTarget || before >= b.target) && now < b.target) out.push(`${a.area}: ${a.ratio} is below the target ${b.target}`);
  }
  return out;
}

export function baselineOf(r: CoverageReport, enforceTarget = false): CoverageBaseline {
  return { schema: "awai.osdk-coverage-baseline.v1", target: r.target, enforceTarget, areas: Object.fromEntries(r.areas.map(a => [a.area, { covered: a.covered, denominator: a.denominator, ratio: a.ratio }])) };
}

/** OSDK objects for maturity-ontology (OsdkCoverageArea, OsdkCoverageItem). */
export function coverageObjects(r: CoverageReport, at: string, commit = "unknown"): Record<string, Record<string, unknown>[]> {
  return {
    OsdkCoverageArea: r.areas.map(a => ({ coverageId: `${a.area}:${at}`, area: a.area, covered: a.covered, denominator: a.denominator, ratio: a.ratio, target: r.target, basis: a.basis, commit, measuredAt: at })),
    OsdkCoverageItem: r.items.filter(i => !i.covered).map(i => ({ itemId: i.id, area: i.area, kind: i.kind, path: i.path, line: i.line ?? 0, text: i.text ?? "", covered: i.covered, reason: i.reason, measuredAt: at })),
  };
}

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
