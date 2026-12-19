import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { areaOf, baselineOf, checkCoverage, commandWord, EXCLUSIONS_FILE, docCommands, fsTree, isOperationScript, memTree, osdkCoverage, REPO_ROOT, workflowCommands, type CoverageBaseline } from "./osdk-coverage.mts";

const OSDK = "android/desktop/pc-ab-device/osdk";
const PY_MAIN = 'import sys\nif __name__ == "__main__":\n    sys.exit(0)\n';

function tree(extra: Record<string, string> = {}) {
  return memTree({
    [`${OSDK}/package.json`]: JSON.stringify({ scripts: { fleet: "node fleet-ops.mts" } }),
    [`${OSDK}/fleet-ops.mts`]: 'import { x } from "./fleet-builders.mts";\nconst MODES = ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"];\n',
    [`${OSDK}/fleet-builders.mts`]: 'const script = "android/desktop/a/apply-wrapped.py";\n',
    "android/desktop/a/apply-wrapped.py": PY_MAIN,
    "android/desktop/a/helper-lib.py": "def f():\n    return 1\n",
    "android/desktop/a/build-raw.py": PY_MAIN,
    "android/desktop/a/sign-thing.sh": "#!/bin/sh\n",
    "android/desktop/a/inner.sh": "#!/bin/sh\n",
    "android/tests/check-x.py": PY_MAIN,
    "android/desktop/a/README.md": [
      "# A", "```sh", "cd android/desktop/a", "python3 android/desktop/a/build-raw.py --out x \\", "  --more y",
      "node android/desktop/pc-ab-device/osdk/fleet-ops.mts plan --kind x", "# a comment", "pnpm install", "```",
      "```text", "python3 not-a-command.py", "```",
    ].join("\n"),
    ...extra,
  });
}

test("operation scripts: .sh, .py with __main__, .mjs reading argv; tests and libraries are not", () => {
  assert.equal(isOperationScript("android/a/x.sh", ""), true);
  assert.equal(isOperationScript("android/a/x.py", PY_MAIN), true);
  assert.equal(isOperationScript("android/a/x.py", "def f(): pass\n"), false);
  assert.equal(isOperationScript("android/a/x.mjs", "console.log(process.argv)"), true);
  assert.equal(isOperationScript("android/a/x.mjs", "export const a = 1"), false);
  assert.equal(isOperationScript("android/tests/x.py", PY_MAIN), false);
  assert.equal(isOperationScript("android/a/x.test.mjs", "process.argv"), false);
  assert.equal(isOperationScript("scripts/x.sh", ""), false, "only android/");
});

test("command words skip prompts, env, sudo, comments and dependency installs", () => {
  assert.equal(commandWord("$ FOO=1 sudo python3 x.py"), "python3");
  assert.equal(commandWord("# comment"), undefined);
  assert.equal(commandWord("CONFIG_X=m   # note"), undefined);
  assert.equal(commandWord("pnpm install"), undefined);
  assert.equal(commandWord("pnpm --dir a/osdk install --frozen-lockfile"), undefined);
  assert.equal(commandWord("pnpm run fleet"), "pnpm");
  assert.equal(commandWord('ndk="$ANDROID_HOME/ndk/$V"'), undefined, "an assignment alone runs nothing");
});

test("doc steps: shell fences only, continuations joined, trivial words dropped", () => {
  const cmds = docCommands("android/desktop/a/README.md", tree().read("android/desktop/a/README.md"));
  assert.deepEqual(cmds.map(c => c.line), [4, 6]);
  assert.match(cmds[0].text, /--more y$/);
});

test("workflow run steps, single line and block", () => {
  const yml = "jobs:\n  a:\n    steps:\n      - run: python3 android/x.py\n      - working-directory: android/desktop/pc-ab-device/osdk\n        run: |\n          pnpm test\n          echo done\n";
  const c = workflowCommands(".github/workflows/w.yml", yml);
  assert.deepEqual(c.map(x => [x.line, x.text, x.workdir]), [[4, "python3 android/x.py", undefined], [7, "pnpm test", OSDK]]);
  const cont = workflowCommands("w.yml", "      - run: |\n          echo a \\\n            | sudo tee /x\n          make\n");
  assert.deepEqual(cont.map(x => x.text), ["make"], "the continuation of a trivial line is not a separate command");
});

test("areas: gate names first, then signing, OTA, device, build; pc-ab-device is not a device op", () => {
  assert.equal(areaOf("script", "android/release-signing/verify-x.py"), "decisions-gates");
  assert.equal(areaOf("script", "android/desktop/a/sign-thing.sh"), "signing");
  assert.equal(areaOf("doc-step", "python3 android/publish-latest-pointer.py"), "ota-publish");
  assert.equal(areaOf("doc-step", "adb -s X shell getprop"), "device-ops");
  assert.equal(areaOf("script", "android/desktop/pc-ab-device/installer/build-overlay.py"), "build-rc");
  assert.equal(areaOf("ci-step", "anything"), "decisions-gates");
  assert.equal(areaOf("script", "android/release-signing/delegated/delegated-sign.py"), "signing", "delegated is not a gate word");
  assert.equal(areaOf("script", "android/desktop/mainline-generic/efi/check_host.py"), "decisions-gates");
});

test("a script is covered only when an Action module names it and no direct path remains", () => {
  const r = osdkCoverage(tree());
  const by = (p: string) => r.items.find(i => i.path === p && i.kind === "script")!;
  assert.equal(by("android/desktop/a/apply-wrapped.py").covered, true, "named by fleet-builders, imported by a VALIDATE_ONLY module");
  assert.equal(by("android/desktop/a/build-raw.py").covered, false);
  assert.match(by("android/desktop/a/build-raw.py").reason, /README\.md:4/);
  assert.equal(r.items.some(i => i.path === "android/desktop/a/helper-lib.py"), false, "library");
  assert.equal(r.items.some(i => i.path === "android/tests/check-x.py"), false, "test");
  const docs = r.items.filter(i => i.kind === "doc-step");
  assert.deepEqual(docs.map(d => d.covered), [false, true]);
  const sw = r.areas.find(a => a.area === "script-wrapping")!;
  assert.deepEqual([sw.covered, sw.denominator], [1, 4]);
});

test("a direct invocation keeps a named script uncovered; a call from a covered script does not", () => {
  const t = tree({
    "android/desktop/a/apply-wrapped.py": PY_MAIN + "# runs inner.sh\n",
    "android/desktop/a/other.md": "```sh\nbash android/desktop/a/apply-wrapped.py\n```\n",
  });
  const r = osdkCoverage(t);
  const w = r.items.find(i => i.path === "android/desktop/a/apply-wrapped.py")!;
  assert.equal(w.covered, false);
  assert.match(w.reason, /other\.md:2/);
  assert.equal(r.items.find(i => i.path === "android/desktop/a/inner.sh")!.covered, false, "its only caller is not covered");
  const t2 = tree({ "android/desktop/a/apply-wrapped.py": PY_MAIN + "# runs inner.sh\n" });
  const inner = osdkCoverage(t2).items.find(i => i.path === "android/desktop/a/inner.sh")!;
  assert.equal(inner.covered, true);
  assert.match(inner.reason, /called only by covered scripts/);
});

test("the same tree gives the same report", () => {
  assert.deepEqual(osdkCoverage(tree()), osdkCoverage(tree()));
});

test("check: a drop fails; the target binds once enforced or reached", () => {
  const r = osdkCoverage(tree());
  const b = baselineOf(r);
  assert.deepEqual(checkCoverage(r, b), []);
  const worse = osdkCoverage(tree({ "android/desktop/a/new-op.sh": "#!/bin/sh\n" }));
  assert.ok(checkCoverage(worse, b).some(f => f.startsWith("script-wrapping:") && f.includes("dropped")));
  assert.ok(checkCoverage(r, { ...b, enforceTarget: true }).some(f => f.includes("below the target")));
  const reached: CoverageBaseline = { ...b, areas: { ...b.areas, "script-wrapping": { covered: 19, denominator: 20, ratio: "0.95" } } };
  assert.ok(checkCoverage(r, reached).some(f => f.startsWith("script-wrapping:") && f.includes("target")));
});

test("the repository holds its committed baseline", () => {
  const b = JSON.parse(readFileSync(new URL("./osdk-coverage-baseline.json", import.meta.url), "utf8")) as CoverageBaseline;
  assert.deepEqual(checkCoverage(osdkCoverage(fsTree(REPO_ROOT)), b), []);
});

test("exclusions: only listed files leave the measure, each checked against its rule", () => {
  const rec = "android/desktop/a/run-20261125.md";
  const golden = "android/desktop/a/golden/u.autorun.sh";
  const extra = {
    [rec]: "```sh\npython3 android/desktop/a/build-raw.py\n```\n",
    [golden]: "#!/bin/sh\n# Generated by gen.py from u.json.\n",
    "android/desktop/a/notes.md": "```sh\npython3 android/desktop/a/build-raw.py\n```\n",
  };
  const unlisted = osdkCoverage(tree(extra));
  assert.ok(unlisted.items.some(i => i.path === rec), "a dated record counts until it is listed");
  const manifest = (entries: { path: string; rule: string }[]) => ({ [EXCLUSIONS_FILE]: JSON.stringify({ exclusions: entries }) });
  const listed = osdkCoverage(tree({ ...extra, ...manifest([{ path: rec, rule: "dated-record" }, { path: golden, rule: "generated-golden" }]) }));
  assert.deepEqual(listed.exclusionErrors, []);
  assert.ok(!listed.items.some(i => i.path === rec || i.path === golden));
  assert.ok(listed.items.some(i => i.path === "android/desktop/a/notes.md"), "an undated doc stays in");
  // A wrong rule, a file that does not match, a missing file: each is an error and the file stays measured.
  const bad = osdkCoverage(tree({ ...extra, ...manifest([
    { path: "android/desktop/a/notes.md", rule: "dated-record" }, { path: rec, rule: "anything" }, { path: "android/x-20260101.md", rule: "dated-record" },
  ]) }));
  assert.equal(bad.exclusionErrors.length, 3);
  assert.ok(bad.items.some(i => i.path === "android/desktop/a/notes.md"));
  assert.ok(checkCoverage(bad, baselineOf(bad)).some(f => f.startsWith("exclusion ")));
});

test("the committed exclusions manifest matches its rules", () => {
  const r = osdkCoverage(fsTree(REPO_ROOT));
  assert.deepEqual(r.exclusionErrors, []);
  assert.ok(r.exclusions.length > 0);
});

test("a program outside android/ is an Action-only caller only when it carries the run-guard check", () => {
  const kit = "scripts/operator/kit/make-kit.sh";
  const mod = { [`${OSDK}/fleet-builders.mts`]: `const script = "android/desktop/a/apply-wrapped.py";\nconst kit = "${kit}";\nconst child = "android/desktop/a/inner-op.py";\n` };
  const child = { "android/desktop/a/inner-op.py": PY_MAIN };
  const plain = osdkCoverage(tree({ ...mod, ...child, [kit]: "#!/bin/sh\npython3 android/desktop/a/inner-op.py\n" }));
  assert.equal(plain.items.find(i => i.path === "android/desktop/a/inner-op.py")!.covered, false, "an unguarded outside caller stays a direct path");
  const guarded = osdkCoverage(tree({ ...mod, ...child, [kit]: '#!/bin/sh\n"${AWAI_OSDK_NODE:-node}" android/desktop/pc-ab-device/osdk/run-guard.mts check --program ' + kit + ' --file "$0" -- "$@" || exit 64\npython3 android/desktop/a/inner-op.py\n' }));
  assert.equal(guarded.items.find(i => i.path === "android/desktop/a/inner-op.py")!.covered, true);
});

test("line exclusions: a listed comment or module load no longer counts as a call; a line that runs it is refused", () => {
  const caller = "android/desktop/a/tool.py";
  const lines = (entries: { path: string; line: number; rule: string; names: string }[]) => ({ [EXCLUSIONS_FILE]: JSON.stringify({ exclusions: [], lines: entries }) });
  const raw = "android/desktop/a/build-raw.py";
  const loader = [
    "from importlib.util import spec_from_file_location, module_from_spec",
    "import pathlib",
    `stager_path = pathlib.Path("${raw}")`,
    "spec = spec_from_file_location('s', stager_path)",
    "m = module_from_spec(spec); spec.loader.exec_module(m)",
    "# see android/desktop/a/build-raw.py",
    "",
  ].join("\n");
  const doc = { "android/desktop/a/README.md": "# A\n" };
  const base = { ...doc, [caller]: loader };
  const before = osdkCoverage(tree(base)).items.find(i => i.path === raw)!;
  assert.equal(before.covered, false);
  const ok = osdkCoverage(tree({ ...base, ...lines([{ path: caller, line: 3, rule: "module-import", names: raw }, { path: caller, line: 6, rule: "comment-mention", names: raw }]) }));
  assert.deepEqual(ok.exclusionErrors, []);
  assert.equal(ok.lineExclusions.length, 2);
  // A loader that also starts the path as a process does not match module-import; a code line is not a comment.
  const runs = loader + "import subprocess\nsubprocess.run(['python3', stager_path])\n";
  const bad = osdkCoverage(tree({ ...doc, [caller]: runs, ...lines([{ path: caller, line: 3, rule: "module-import", names: raw }, { path: caller, line: 4, rule: "comment-mention", names: raw }]) }));
  assert.equal(bad.exclusionErrors.length, 2);
  assert.equal(bad.items.find(i => i.path === raw)!.covered, false);
});

test("a script called only by a device initrd payload (#!/awai/...) is recorded as unable to run on a host", () => {
  const mod = { [`${OSDK}/fleet-builders.mts`]: 'const script = "android/desktop/a/apply-wrapped.py";\nconst payload = "android/desktop/a/inner.sh";\n' };
  const inner = (shebang: string) => osdkCoverage(tree({ ...mod, "android/desktop/a/init-x.sh": `${shebang}\nsh /android/desktop/a/inner.sh\n` })).items.find(i => i.path === "android/desktop/a/inner.sh")!;
  assert.equal(inner("#!/bin/sh").covered, false, "a host shell caller is a direct path");
  const r = inner("#!/awai/bin/sh");
  assert.equal(r.covered, true);
  assert.match(r.reason, /inside the device initrd by .*init-x\.sh \(cannot run on a host\)/);
});
