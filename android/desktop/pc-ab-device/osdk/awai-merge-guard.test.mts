import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { EXCEPTION_MS, except, hook, judge, look, refusal, settingsLine, type Exception, type World } from "./awai-merge-guard.mts";
import { merges } from "./awai-merge-guard-words.mts";

type Case = { name: string; pages?: string[][][]; statusesOf?: string; ci?: object | null; ciOfHead?: object; fails?: string; merge: boolean; names?: string[]; says?: string };
/** Made-up answers of GitHub and made-up commands. */
const all = JSON.parse(readFileSync(new URL("./awai-merge-guard-cases.json", import.meta.url), "utf8")) as { ci: object; cases: Case[]; commands: Record<string, string[]> };
const REPO = "cloud-itonami/itonami", SHA = "a".repeat(40), NOW = Date.parse("2027-01-01T00:00:00Z");
const spec = (ci: any) => JSON.stringify({ schema: "awai-repo-ci.v1", image: "awai-ci-node24:20261224", jobs: ci.jobs.map((j: object) => ({ ...j, steps: [{ id: "unit", run: "true" }] })) });

function world(c: Partial<Case> = {}, more: Partial<World> & { base?: string } = {}) {
  const log = { asked: [] as string[], noted: [] as Exception[], origins: 0, now: NOW };
  const w: World = {
    now: () => log.now,
    gh: (args) => {
      const path = args[0]!;
      log.asked.push(path === "--view" ? `view ${args[1]}` : path);
      if (c.fails) return { ok: c.fails === "not-json", text: c.fails === "not-json" ? "<html>" : "" };
      if (path === "--view") return { ok: true, text: '{"number":7}' };
      if (path === "graphql") return { ok: true, text: JSON.stringify({ data: { node: { number: 7, repository: { nameWithOwner: REPO } } } }) };
      if (path.includes("/pulls/")) return { ok: true, text: JSON.stringify({ number: 7, state: "open", head: { sha: SHA }, base: { ref: more.base ?? "main", repo: { full_name: REPO, default_branch: "main" } } }) };
      if (path.includes("ci.json")) {
        const ci = path.endsWith(SHA) ? c.ciOfHead ?? c.ci ?? all.ci : c.ci === undefined ? all.ci : c.ci;
        return ci === null ? { ok: false, text: "" } : { ok: true, text: spec(ci) };
      }
      assert.equal(path, `repos/${REPO}/commits/${SHA}/statuses?per_page=100`); // never those of another commit
      let minute = 59; // newest first, as GitHub gives them
      return { ok: true, text: JSON.stringify(c.statusesOf === "older" ? [[]] : (c.pages ?? [[]]).map((p) => p.map(([id, state, description]) => ({ context: `awai-vm/${id}`, state, description, created_at: `2026-12-31T23:${String(minute--).padStart(2, "0")}:00Z` })))) };
    },
    origin: () => (log.origins++, `git${"@"}github.com:${REPO}.git\n`),
    exceptions: () => log.noted.map((e) => JSON.stringify(e)).join("\n"),
    note: (e) => void log.noted.push(e),
    machine: () => true,
    program: (name) => `/runner/${name}`,
    ...more,
  };
  return { w, log };
}

for (const c of all.cases) {
  test(`${c.merge ? "merged" : "refused"}: ${c.name}`, () => {
    const why = refusal(world(c).w, REPO, 7);
    if (c.merge) return assert.equal(why, null);
    assert.ok(why && why.startsWith(`Not merged: ${REPO}#7`) && !why.includes("\n"));
    if (c.says) assert.ok(why.includes(c.says), why);
    if (c.names) assert.deepEqual([...why.split("Start them")[0]!.split("They run")[0]!.matchAll(/([\w-]+) \((?:missing|running|red)\)/g)].map((m) => m[1]), c.names);
  });
}

test("the line says how the checks are started, or that they run already", () => {
  const run = `Start them: node --no-warnings /runner/awai-repo-ci.mts run --pr ${REPO}#7 --execute --publish --wait-min 60 .`;
  assert.ok(refusal(world().w, REPO, 7)!.includes(run));
  const running = refusal(world({ pages: [[["web", "pending"], ["web-tests", "success"], ["oac-drift", "success"], ["core-rust", "success"]]] }).w, REPO, 7)!;
  assert.match(running, /They run already: wait for them/);
  assert.ok(!running.includes("Start them"));
});

test("every way to write a merge is seen, also in the folder of the repository", () => {
  for (const command of all.commands["looked at"]!) assert.match(judge(world().w, command, "/w") ?? `not seen: ${command}`, new RegExp(`^Not merged: ${REPO}#[78] `), command);
});

test("other commands and other repositories go on without a request to GitHub", () => {
  for (const command of all.commands["left alone, without a call of GitHub"]!) {
    const { w, log } = world({ fails: "timeout" });
    assert.equal(judge(w, command, "/w"), null, command);
    assert.deepEqual(log.asked, [], command);
  }
  const other = world({ fails: "timeout" }, { origin: () => "https://github.com/network-awai/awai-os\n" });
  assert.equal(judge(other.w, "gh pr merge 7", "/w"), null);
  assert.deepEqual(other.log.asked, []);
});

test("each merge of a loop is looked at, and the first that lacks a check stops the command", () => {
  const { w, log } = world({ pages: [[["web", "success"], ["web-tests", "success"], ["oac-drift", "success"], ["core-rust", "success"]]] });
  assert.equal(judge(w, `for n in 7 8 7; do gh pr merge $n -R ${REPO}; done`, "/w"), null);
  assert.deepEqual(log.asked.filter((a) => a.includes("/pulls/")), [`repos/${REPO}/pulls/7`, `repos/${REPO}/pulls/8`]);
});

test("a number that cannot be read is asked for, only in the guarded repository", () => {
  assert.match(judge(world().w, `gh pr merge $(cat n) -R ${REPO}`, "/w")!, /does not say which pull request/);
  assert.equal(judge(world().w, "gh pr merge $(cat n) -R network-awai/awai-os", "/w"), null);
  assert.equal(judge(world().w, 'gh pr merge 7 -R "$SOMETHING"', "/w"), null); // not known to be ours
});

test("a pull request to another branch than the default one is not held", () => {
  assert.equal(look(world({}, { base: "next" }).w, REPO, 7), "free");
});

test("the answers for Claude Code, Codex and Antigravity", () => {
  const command = `gh pr merge 7 -R ${REPO}`;
  const claude = JSON.parse(hook(world().w, JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: "/w", tool_input: { command } })));
  assert.equal(claude.hookSpecificOutput.permissionDecision, "deny");
  assert.match(claude.hookSpecificOutput.permissionDecisionReason, /^Not merged/);
  const anti = JSON.parse(hook(world().w, JSON.stringify({ cwd: "/w", toolCall: { name: "run_command", args: { CommandLine: command } } })));
  assert.equal(anti.decision, "deny");
  for (const input of ["", "{", "{}", '{"tool_input":{"file_path":"/x"}}', JSON.stringify({ tool_input: { command: "ls" } })]) assert.equal(hook(world().w, input), "");
});

test("an exception: only without an answer of the machine, with a reason, for one commit and two hours, and never for a red check", () => {
  const down = { machine: () => false }, reason = "gad has no power since 01:00";
  assert.match(except(world().w, REPO, 7, reason).text, /the check machine answers/);
  assert.match(except(world({}, down).w, REPO, 7, " x ").text, /write the reason/);
  assert.match(except(world({ pages: [[["web", "failure"]]] }, down).w, REPO, 7, reason).text, /a check is red/);
  assert.equal(except(world({ fails: "timeout" }, down).w, REPO, 7, reason).ok, false);
  const { w, log } = world({ pages: [[["web", "success"]]] }, down);
  assert.equal(except(w, REPO, 7, reason).ok, true);
  assert.deepEqual(log.noted, [{ repo: REPO, pr: 7, sha: SHA, reason, at: "2027-01-01T00:00:00.000Z" }]);
  assert.equal(refusal(w, REPO, 7), null);
  assert.notEqual(refusal(w, REPO, 8), null);
  log.now += EXCEPTION_MS;
  assert.notEqual(refusal(w, REPO, 7), null);
  log.now = NOW;
  log.noted[0]!.sha = "b".repeat(40); // a newer commit
  assert.notEqual(refusal(w, REPO, 7), null);
});

test("a long or broken command does not hold the agent up", () => {
  const started = Date.now();
  for (const c of [`gh merge ${"$(".repeat(20_000)}`, `gh merge '${"x".repeat(500_000)}`, `gh merge ${"a <<X\n".repeat(20_000)}`, `gh merge ${"${a}".repeat(5_000)}`]) assert.ok(Array.isArray(merges(c, "/w")));
  assert.ok(Date.now() - started < 3_000, `${Date.now() - started} ms`);
});

test("a command with so many merges that the agent program would stop waiting is refused, not let through", () => {
  let now = NOW; // every request takes 8 seconds and all checks are green
  const green = world({ pages: [[...all.ci && (all.ci as { jobs: { id: string }[] }).jobs.map((j) => [j.id, "success"])]] });
  const w: World = { ...green.w, now: () => now, gh: (args) => ((now += 8_000), green.w.gh(args)) };
  assert.equal(judge(w, `gh pr merge 7 -R ${REPO}`, "/w"), null);
  assert.match(judge(w, `for n in 1 2 3 4 5 6 7 8; do gh pr merge $n -R ${REPO}; done`, "/w")!, /takes too long. Merge them one at a time/);
  assert.ok(now - NOW < 32_000 + 120_000);
});

const GREEN = [["web", "success"], ["web-tests", "success"], ["oac-drift", "success"], ["core-rust", "success"]];

test("an exception does not cover a check that became red after it was written", () => {
  const c = { pages: [[["web", "success"]]] }, { w } = world(c, { machine: () => false });
  assert.equal(except(w, REPO, 7, "gad has no power since 01:00").ok, true);
  assert.equal(refusal(w, REPO, 7), null);
  c.pages = [[["core-rust", "failure"], ["web", "success"]]];
  assert.match(refusal(w, REPO, 7)!, /core-rust \(red\)/);
});

test("a merge in a command that also pushes is refused, unless it insists on the commit whose checks were seen", () => {
  const green = world({ pages: [GREEN] }).w, merge = `gh pr merge 7 -R ${REPO}`;
  assert.equal(judge(green, merge, "/w"), null);
  for (const c of [`git push && ${merge}`, `git -C /x push -u origin HEAD; ${merge}`, `gh pr update-branch 7 -R ${REPO} && ${merge}`, `timeout 60 git push && ${merge}`, `caffeinate -i git push && ${merge}`,
    `bash -c "git push" && ${merge}`, `out=$(git push 2>&1); ${merge}`, `git push && ${merge} --match-head-commit $(git rev-parse HEAD)`, `git push && ${merge} --match-head-commit ${"b".repeat(40)}`,
    `${merge} --match-head-commit ${SHA}; git push; ${merge}`]) assert.match(judge(green, c, "/w") ?? `not refused: ${c}`, /Push first, wait for the checks, then merge\.$/, c);
  for (const c of [`git push && ${merge} --match-head-commit ${SHA}`, `git commit -m "git push" && ${merge}`, `echo git push; ${merge}`, `git stash push; ${merge}`]) assert.equal(judge(green, c, "/w"), null, c);
  assert.match(judge(world().w, `git push && ${merge} --match-head-commit ${SHA}`, "/w")!, /no green result/);
});

test("xargs gives the number itself, so the merge is refused and no other pull request is looked at", () => {
  for (const c of [`echo 7 | xargs gh pr merge -R ${REPO}`, `cat n | xargs -n 1 gh pr merge -s -R ${REPO}`]) {
    const { w, log } = world({ pages: [GREEN] });
    assert.match(judge(w, c, "/w")!, /does not say which pull request/, c);
    assert.deepEqual(log.asked, []);
  }
});

test("the hook never ends with the number that means refuse, and a fault of the guard stops no command", () => {
  const here = fileURLToPath(new URL(".", import.meta.url)), alone = mkdtempSync(join(tmpdir(), "guard-"));
  const run = (dir: string, input: string, file = "awai-merge-guard-hook.mts", args: string[] = []) => spawnSync(process.execPath, ["--no-warnings", join(dir, file), ...args], { input, encoding: "utf8" });
  const of = (command: string) => JSON.stringify({ cwd: "/", tool_input: { command } });
  try {
    copyFileSync(join(here, "awai-merge-guard-hook.mts"), join(alone, "awai-merge-guard-hook.mts")); // the guard is missing here
    for (const input of ["", "{", of("ls"), of("git merge x")]) {
      const r = run(alone, input);
      assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""], input);
    }
    const broken = run(alone, of("gh pr merge 7"));
    assert.deepEqual([broken.status, broken.stdout], [0, ""]);
    assert.match(broken.stderr, /could not run/);
    // no request is needed to refuse this one
    const refused = run(here, of(`true\ngh pr merge $(cat n) -R ${REPO}`), undefined, ["hok"]);
    assert.equal(refused.status, 0);
    assert.equal(JSON.parse(refused.stdout).hookSpecificOutput.permissionDecision, "deny");
    assert.equal(run(here, "", "awai-merge-guard.mts", ["hok"]).status, 64);
  } finally {
    rmSync(alone, { recursive: true, force: true });
  }
});

test("the line of the settings lets every command go on when something of ours is broken", () => {
  const here = fileURLToPath(new URL(".", import.meta.url)).replace(/\/$/, ""), dir = mkdtempSync(join(tmpdir(), "guard line-"));
  const run = (line: string, command: string) => spawnSync("sh", ["-c", line], { input: JSON.stringify({ cwd: "/", tool_input: { command } }), encoding: "utf8" });
  const others = ["ls", "git merge x", "gh pr view 7", "git commit -m 'gh and merge \\\\ %s'"], merge = `gh pr merge $(cat n) -R ${REPO}`;
  const folder = (name: string, text?: string): string => {
    mkdirSync(join(dir, name));
    copyFileSync(join(here, "awai-merge-guard-hook.mts"), join(dir, name, "awai-merge-guard-hook.mts"));
    if (text !== undefined) writeFileSync(join(dir, name, "awai-merge-guard.mts"), text);
    return join(dir, name);
  };
  const removed = folder("removed"), typing = settingsLine(here, process.execPath);
  rmSync(removed, { recursive: true });
  const faults: Record<string, string> = {
    "a wrong path": settingsLine("/nowhere", process.execPath),
    "no node": settingsLine(here, "/nowhere/node"),
    "an old folder that was removed": settingsLine(removed, process.execPath),
    "a typing error in the name of the file": typing.replace("guard-hook", "gaurd-hook"),
    "a typing error in an option": typing.replace("--no-warnings", "--no-warnigns"),
    "a missing file of the guard": settingsLine(folder("missing"), process.execPath),
    "a file of the guard that node cannot read": settingsLine(folder("unreadable", "export const = ;"), process.execPath),
    "a guard that ends with 2 by itself": settingsLine(folder("two", "process.exit(2);"), process.execPath),
    "a guard that throws": settingsLine(folder("throws", 'export const answer = () => { throw new Error("x"); };'), process.execPath),
  };
  try {
    for (const [fault, line] of Object.entries(faults)) {
      for (const command of [...others, merge]) {
        const r = run(line, command);
        assert.deepEqual([r.status, r.stdout], [0, ""], `${fault}: ${command}`);
      }
    }
    for (const command of others) assert.deepEqual([run(typing, command).status, run(typing, command).stdout], [0, ""], command);
    const refused = run(typing, merge); // and without a fault it refuses
    assert.equal(refused.status, 0);
    assert.equal(JSON.parse(refused.stdout).hookSpecificOutput.permissionDecision, "deny");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
