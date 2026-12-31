// feed-pr and merge-feed-pr of the awai-sign-publish ontology: the pull request of a pilot index change and its merge.
//
// GitHub requires both checks on `main` since 2026-12-31 (AWAI-5033), after PR #1575 (AWAI-5007) merged before CI.
// feed-pr still only opens the pull request, and merge-feed-pr still checks both statuses itself and merges only
// the commit it read them for, because an administrator's account could otherwise merge without them. CI takes
// minutes to an hour, so the two are separate runs and nothing waits in between.
import { join } from "node:path";
import {
  PILOT, RE, SignPublishError, changedIndexKeys, dirtyPaths, fileSha256, gitOut, indexSha256s, isPilotKey, pilotKeysBetween,
  publishRehearsalReasons, type Ctx, type Spec,
} from "./sign-publish.mts";

/** Both must be green on the head commit of the pull request. A job that a change does not need reports success. */
export const PR_CHECKS = ["awai-vm/osdk-cicscd-toc", "awai-vm/apk"] as const;

/** Why the commit may not be merged yet; empty only when GitHub reports success for every check in PR_CHECKS. */
export function prCheckReasons(ctx: Ctx, head: string): string[] {
  const r = ctx.sys.run("gh", ["api", `repos/${PILOT.repo}/commits/${head}/status?per_page=100`], { cwd: ctx.repo });
  let status: { sha?: string; statuses?: { context: string; state: string }[] };
  try { status = r.status === 0 ? JSON.parse(r.stdout) : {}; } catch { status = {}; }
  if (status.sha !== head || !Array.isArray(status.statuses)) return ["checks-unreadable"];
  return PR_CHECKS.flatMap((name) => {
    const found = status.statuses!.filter((s) => s.context === name);
    if (!found.length) return [`check-missing:${name}`];
    return found.every((s) => s.state === "success") ? [] : [`check-${found.find((s) => s.state !== "success")!.state}:${name}`];
  });
}

export function feedPrAction(): Spec {
  return {
    requiresOwner: false,
    required: ["build", "incr", "branch", "title", "issue"],
    gather(ctx, p) {
      const reasons: string[] = [];
      if (!RE.branch.test(p.branch)) reasons.push("branch");
      if (!RE.text.test(p.title)) reasons.push("title");
      ctx.sys.run("git", ["fetch", "-q", "origin", "main"], { cwd: ctx.repo });
      const head = gitOut(ctx.sys, ctx.repo, "rev-parse", "HEAD"), main = gitOut(ctx.sys, ctx.repo, "rev-parse", "origin/main");
      if (head !== main) reasons.push("head-not-origin-main");
      const changed = dirtyPaths(ctx.sys, ctx.repo);
      if (!changed.length) reasons.push("no-index-change");
      const outside = changed.filter((f) => !(PILOT.files as readonly string[]).includes(f));
      if (outside.length) reasons.push(`changes-outside-pilot-index:${outside.slice(0, 5).join(",")}`);
      const keys = changedIndexKeys(ctx.sys, ctx.repo);
      const off = keys.filter((k) => !isPilotKey(k));
      if (off.length) reasons.push(`index-keys-not-pilot:${off.join(",")}`);
      reasons.push(...publishRehearsalReasons(ctx, { builds: [p.build, p.incr], indexKeys: keys, sha256s: indexSha256s(join(ctx.repo, PILOT.files[0]), keys) }));
      if (gitOut(ctx.sys, ctx.repo, "ls-remote", "--heads", "origin", p.branch)) reasons.push("branch-exists-on-origin");
      return { build: p.build, reasons, bound: { head, changed, keys, indexSha256: fileSha256(join(ctx.repo, PILOT.files[0])) }, live: {} };
    },
    execute(ctx, p, g) {
      const step = (cmd: string, args: string[]) => { const r = ctx.sys.run(cmd, args, { cwd: ctx.repo }); if (r.status !== 0) throw new SignPublishError("FEED_PR", `${cmd} ${args[0]}: ${(r.stderr || r.stdout).trim().slice(0, 200)}`); return r.stdout.trim(); };
      const body = `Pilot feed index for build ${p.build} (incr ${p.incr}), ${p.issue}. Changed keys: ${(g.bound.keys as string[]).join(", ")}. Pilot feed only.\n\nMade by sign-publish.mts feed-pr (codex:osdk-sign-publish).\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)`;
      step("git", ["switch", "-c", p.branch]);
      step("git", ["add", "--", ...PILOT.files]);
      step("git", ["commit", "-q", "-m", `${p.title}\n\n${p.issue}. Pilot feed only.\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`]);
      step("git", ["push", "-q", "-u", "origin", p.branch]);
      const url = step("gh", ["pr", "create", "--repo", PILOT.repo, "--base", "main", "--head", p.branch, "--title", p.title, "--body", body]);
      return { ok: true, summary: `PR ${url} is open; merge it with merge-feed-pr when ${PR_CHECKS.join(" and ")} have passed`, result: { url } };
    },
  };
}

type Pr = { state: string; isDraft: boolean; isCrossRepository: boolean; baseRefName: string; headRefOid: string; mergeable: string; url: string; files: { path: string }[] };

export function mergeFeedPrAction(): Spec {
  const view = (ctx: Ctx, pr: string, fields: string) => {
    const r = ctx.sys.run("gh", ["pr", "view", pr, "--repo", PILOT.repo, "--json", fields], { cwd: ctx.repo });
    if (r.status !== 0) throw new SignPublishError("FEED_PR", `gh pr view: ${(r.stderr || r.stdout).trim().slice(0, 200)}`);
    return JSON.parse(r.stdout);
  };
  return {
    requiresOwner: false,
    required: ["build", "pr"],
    gather(ctx, p) {
      if (!/^[1-9]\d{0,6}$/.test(p.pr)) return { build: p.build, reasons: ["pr"], bound: {}, live: {} };
      const pr = view(ctx, p.pr, "state,isDraft,isCrossRepository,baseRefName,headRefOid,mergeable,url,files") as Pr;
      const head = pr.headRefOid, reasons: string[] = [];
      if (pr.state !== "OPEN") reasons.push(`pr-${pr.state.toLowerCase()}`);
      if (pr.isDraft) reasons.push("pr-draft");
      if (pr.isCrossRepository || pr.baseRefName !== "main") reasons.push("pr-not-a-branch-to-main-of-this-repository");
      if (pr.mergeable !== "MERGEABLE") reasons.push(`pr-mergeable-${pr.mergeable.toLowerCase()}`);
      const outside = pr.files.map((f) => f.path).filter((f) => !(PILOT.files as readonly string[]).includes(f));
      if (outside.length) reasons.push(`changes-outside-pilot-index:${outside.slice(0, 5).join(",")}`);
      ctx.sys.run("git", ["fetch", "-q", "origin", "main", `refs/pull/${p.pr}/head`], { cwd: ctx.repo });
      const keys = pilotKeysBetween(ctx.sys, ctx.repo, gitOut(ctx.sys, ctx.repo, "merge-base", "origin/main", head), head);
      if (!keys.length) reasons.push("no-index-change");
      const off = keys.filter((k) => !isPilotKey(k));
      if (off.length) reasons.push(`index-keys-not-pilot:${off.join(",")}`);
      reasons.push(...publishRehearsalReasons(ctx, { builds: [p.build], indexKeys: keys }), ...prCheckReasons(ctx, head));
      return { build: p.build, reasons, bound: { pr: p.pr, url: pr.url, head, keys }, live: {} };
    },
    execute(ctx, p, g) {
      const head = String(g.bound.head);
      // GitHub refuses the merge when the branch has moved on from the commit whose checks were read.
      const m = ctx.sys.run("gh", ["pr", "merge", p.pr, "--repo", PILOT.repo, "--squash", "--delete-branch", "--match-head-commit", head], { cwd: ctx.repo });
      const now = view(ctx, p.pr, "state,mergeCommit") as { state: string; mergeCommit: { oid: string } | null };
      const merged = now.state === "MERGED";
      return { ok: merged, summary: merged ? `PR ${g.bound.url} merged as ${now.mergeCommit?.oid}` : `PR ${g.bound.url} is not merged: ${m.stderr.trim().slice(0, 200)}`, result: { url: g.bound.url, head, mergeCommit: now.mergeCommit?.oid ?? "" } };
    },
  };
}
