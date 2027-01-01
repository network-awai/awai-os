// publish-common-release and common-release-agreement of the awai-sign-publish ontology (AWAI-4808).
//
// Publishes one common release, awai-<codename>-<build>, from its record in releases/. The per-model pilot
// prereleases keep upload-release-asset: a pilot comes before the criteria that need a real unit.
//
// - The record, products.json, release.json and the ship profiles are read from the merged main commit that GitHub
//   reports, never from the checkout. requirePublishable runs at validate, at execute and again just before the
//   release becomes visible.
// - The assets go to a GitHub draft, which only repository members see. The draft becomes a release after GitHub
//   reports every asset with the size and SHA-256 of the record, and no other asset. An interrupted run leaves a
//   draft; the next run continues it.
// - If the visible release then differs from the record, the run turns it back into a draft and removes the tag.
// - Last, a pull request sets the record to "published". Until it is merged, common-release-agreement reports the
//   difference, and a new run opens the pull request if it is missing.
//
// Publishing to customers is an owner approval in this repository (android/release-signing/delegated/README.md,
// deploy/ota-feed/README.md), so execute needs --approval. It takes any number of targets; none is named here.
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitHistory, readBuildSource } from "./build-source.mts";
import { contextFrom, releaseTitle, requirePublishable, type ReleaseArtifact, type ReleaseRecord } from "./release-record.mts";
import {
  ASSET_MAX_BYTES, PILOT, fileSha256, ghRelease, manifestVerify, publishRehearsalReasons, sha256, unshippableReasons,
  type Ctx, type Spec,
} from "./sign-publish.mts";

const HERE = dirname(fileURLToPath(import.meta.url));
const OSDK = "android/desktop/pc-ab-device/osdk";
/** The programs that decide and publish; each must be the merged one. */
export const EXECUTOR_FILES = ["publish-common-release.mts", "release-record.mts", "build-source.mts", "derived-source.mts", "recompile-parts.mts", "build-guard.mts", "pc-source-compare.mts", "sign-publish.mts", "ship-os.mts", "products.mts"] as const;
export const COMMON_TAG = /^awai-[a-z][a-z0-9]*-\d{10}$/;
/** A function, not a constant: sign-publish.mts imports this file, so PILOT is not set yet while it loads. */
const api = (path: string) => `repos/${PILOT.repo}/${path}`;

type Asset = { name: string; size: number; digest: string | null; state: string };
export type CommonRelease = { id: number; tag: string; draft: boolean; prerelease: boolean; assets: Asset[] };

function run(ctx: Ctx, cmd: string, args: string[], opts: { input?: string; env?: Record<string, string> } = {}): string {
  const r = ctx.sys.run(cmd, args, { cwd: ctx.repo, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 2).join(" ")}: ${(r.stderr || r.stdout).trim().slice(0, 160)}`);
  return r.stdout;
}

/** The merged main commit, as GitHub reports it and as fetched; they must be the same commit. */
function mergedMain(ctx: Ctx): string {
  run(ctx, "git", ["fetch", "-q", "origin", "main"]);
  const main = run(ctx, "git", ["rev-parse", "origin/main"]).trim(), github = run(ctx, "gh", ["api", api("commits/main"), "--jq", ".sha"]).trim();
  if (!/^[0-9a-f]{40}$/.test(main) || main !== github) throw new Error("origin/main is not the main commit GitHub reports");
  return main;
}

/** The record on merged main and its verdict there. Throws unless the record is on main and publishable. */
function gate(ctx: Ctx, tag: string) {
  const main = mergedMain(ctx), read = (path: string) => run(ctx, "git", ["show", `${main}:${path}`]);
  for (const f of EXECUTOR_FILES) if (read(`${OSDK}/${f}`) !== readFileSync(join(HERE, f), "utf8")) throw new Error(`${f} differs from merged main`);
  const path = `releases/${tag}.json`;
  if (!run(ctx, "git", ["ls-tree", "--name-only", main, "--", path]).trim()) throw new Error(`${path} is not on merged main`);
  const text = read(path), record = JSON.parse(text) as ReleaseRecord;
  if (record.tag !== tag) throw new Error(`${path} records the tag ${record.tag}`);
  if (record.state !== "draft") throw new Error(`the record is ${record.state}, not draft`);
  const verdict = requirePublishable(record, contextFrom(read,
    readBuildSource(read, (p) => run(ctx, "git", ["ls-tree", "--name-only", main, "--", p]).trim() !== ""), gitHistory((args) => run(ctx, "git", args))));
  // The tag names the commit that brought the record to main, so later merges do not move it.
  const target = run(ctx, "git", ["log", "-1", "--format=%H", main, "--", path]).trim();
  return { main, path, text, record, verdict, target };
}

const artifactsOf = (r: ReleaseRecord): ReleaseArtifact[] => r.targets.flatMap((t) => t.artifacts);

/** Every common release GitHub has, drafts included. An unreadable list throws; it never counts as "no release". */
export function commonReleases(ctx: Ctx): CommonRelease[] {
  const jq = ".[] | {id, tag: .tag_name, draft, prerelease, assets: [.assets[] | {name, size, digest, state}]} | tojson";
  return run(ctx, "gh", ["api", "--paginate", api("releases?per_page=100"), "--jq", jq]).split("\n").filter(Boolean)
    .map((l) => JSON.parse(l) as CommonRelease).filter((r) => COMMON_TAG.test(r.tag));
}
function releaseOf(ctx: Ctx, tag: string): CommonRelease | undefined {
  const found = commonReleases(ctx).filter((r) => r.tag === tag);
  if (found.length > 1) throw new Error(`GitHub has ${found.length} releases or drafts for ${tag}`);
  return found[0];
}
/** The commit of an existing tag, or "" when there is none. */
function tagCommit(ctx: Ctx, tag: string): string {
  const refs = JSON.parse(run(ctx, "gh", ["api", api(`git/matching-refs/tags/${tag}`)])) as { ref: string; object: { sha: string } }[];
  return refs.find((r) => r.ref === `refs/tags/${tag}`)?.object.sha ?? "";
}

/** Read until GitHub shows the change (its lists lag behind a write by some seconds), at most five times. */
function settle<T>(ctx: Ctx, read: () => T, done: (v: T) => boolean): T {
  let v = read();
  for (let i = 0; i < 4 && !done(v); i++) { ctx.sys.run("sleep", ["3"]); v = read(); }
  return v;
}

const matches = (a: Asset, x: ReleaseArtifact) => a.state === "uploaded" && a.size === x.bytes && a.digest === `sha256:${x.sha256}`;
/** How the assets on GitHub differ from the record. A missing digest is a difference. */
export function assetReasons(assets: Asset[], record: ReleaseRecord): string[] {
  const want = artifactsOf(record), out: string[] = [];
  for (const x of want) {
    const a = assets.find((v) => v.name === x.name);
    if (!a) out.push(`asset-missing-on-github:${x.name}`);
    else if (!matches(a, x)) out.push(`asset-differs-on-github:${x.name}`);
  }
  for (const a of assets) if (!want.some((x) => x.name === a.name)) out.push(`asset-not-in-record:${a.name}`);
  return out;
}

/** An archive of target-files names the paths of key files (META/apkcerts.txt). The names are in the directory at the end of the ZIP. */
export function isTargetFiles(file: string): boolean {
  const size = statSync(file).size, tail = Buffer.alloc(Math.min(size, 16 << 20)), fd = openSync(file, "r");
  try { readSync(fd, tail, 0, tail.length, size - tail.length); } finally { closeSync(fd); }
  return ["META/apkcerts.txt", "META/apexkeys.txt", "META/misc_info.txt"].some((n) => tail.includes(n));
}

function localReasons(ctx: Ctx, dir: string, record: ReleaseRecord): string[] {
  const out: string[] = [];
  for (const t of record.targets) {
    out.push(...unshippableReasons(t.build));
    const path = (role: string) => join(dir, t.artifacts.find((a) => a.role === role)!.name);
    out.push(...publishRehearsalReasons(ctx, { builds: [t.build], sha256s: t.artifacts.map((a) => a.sha256), manifests: [path("ota-manifest")] }));
    let whole = true;
    for (const a of t.artifacts) {
      const file = join(dir, a.name), before = out.length;
      if (a.bytes > ASSET_MAX_BYTES) out.push(`asset-over-2GiB:${a.name}`);
      if (!existsSync(file)) out.push(`file-missing:${a.name}`);
      else if (statSync(file).size !== a.bytes) out.push(`file-size-differs-from-record:${a.name}`);
      else if (fileSha256(file) !== a.sha256) out.push(`file-sha256-differs-from-record:${a.name}`);
      else if (isTargetFiles(file)) out.push(`target-files-are-never-published:${a.name}`);
      whole &&= out.length === before;
    }
    if (!whole) continue;
    const m = manifestVerify(ctx.sys, path("ota-manifest"), path("ota-manifest-signature"));
    if (!m.ok || m.rehearsal) out.push(`${t.id}: ota-manifest-not-verified`);
    else if (!t.artifacts.some((a) => a.role === "ota-full" && m.detail.includes(`${a.sha256}.zip`))) out.push(`${t.id}: ota-manifest-names-another-ota`);
  }
  return out;
}

const notesOf = (r: ReleaseRecord) => [
  `Release record: releases/${r.tag}.json (${r.issueKey}).`,
  ...r.targets.map((t) => `\n**${t.id}**, build ${t.build}\n\n${t.artifacts.map((a) => `- \`${a.name}\` (${a.role}), ${a.bytes} bytes, SHA-256 \`${a.sha256}\``).join("\n")}`),
].join("\n");

/** Turn a release this run made visible back into a draft; remove the tag if this run made it. */
function takeBack(ctx: Ctx, tag: string, tagExisted: boolean): string {
  const r = ghRelease(ctx.sys, "edit", tag, "--draft=true");
  if (r.status !== 0) return "COULD NOT TAKE IT BACK: the release is still visible";
  if (tagExisted) return "taken back to a draft";
  const d = ctx.sys.run("gh", ["api", "-X", "DELETE", api(`git/refs/tags/${tag}`)]);
  return d.status === 0 ? "taken back to a draft, tag removed" : "taken back to a draft, the tag is still there";
}

/** The pull request that sets the record to "published". Built from merged main without touching the checkout. */
function recordPr(ctx: Ctx, g: ReturnType<typeof gate>): string {
  const branch = `release-record/${g.record.tag}`, title = `chore(release): record ${g.record.tag} as published (${g.record.issueKey})`;
  const { note: _dropped, ...rest } = g.record;
  const text = `${JSON.stringify({ ...rest, state: "published" }, null, 2)}\n`;
  if (run(ctx, "git", ["ls-remote", "--heads", "origin", branch]).trim()) {
    run(ctx, "git", ["fetch", "-q", "origin", `refs/heads/${branch}`]);
    if (run(ctx, "git", ["show", `FETCH_HEAD:${g.path}`]) !== text) throw new Error(`branch ${branch} has another record`);
  } else {
    const tmp = mkdtempSync(join(tmpdir(), "release-record-"));
    try {
      const env = { GIT_INDEX_FILE: join(tmp, "index") };
      const blob = run(ctx, "git", ["hash-object", "-w", "--stdin"], { input: text }).trim();
      run(ctx, "git", ["read-tree", g.main], { env });
      run(ctx, "git", ["update-index", "--cacheinfo", `100644,${blob},${g.path}`], { env });
      const tree = run(ctx, "git", ["write-tree"], { env }).trim();
      const commit = run(ctx, "git", ["commit-tree", tree, "-p", g.main, "-m", title]).trim();
      run(ctx, "git", ["push", "-q", "origin", `${commit}:refs/heads/${branch}`]);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  }
  const open = run(ctx, "gh", ["pr", "list", "--repo", PILOT.repo, "--head", branch, "--state", "open", "--json", "url", "--jq", ".[].url"]).trim();
  if (open) return open.split("\n")[0];
  const body = `The release ${g.record.tag} is public and GitHub reports every asset with the size and SHA-256 of its record. This sets the record to \`published\` (${g.record.issueKey}).\n\nMade by sign-publish.mts publish-common-release.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)`;
  return run(ctx, "gh", ["pr", "create", "--repo", PILOT.repo, "--base", "main", "--head", branch, "--title", title, "--body", body]).trim();
}

export function commonReleaseAction(): Spec {
  return {
    requiresOwner: true,
    required: ["tag", "dir"],
    gather(ctx, p) {
      const reasons: string[] = [], build = p.tag.split("-").at(-1) ?? "";
      if (!COMMON_TAG.test(p.tag)) return { build, reasons: ["tag-not-a-common-release"], bound: {}, live: {} };
      try {
        const g = gate(ctx, p.tag);
        reasons.push(...localReasons(ctx, p.dir, g.record));
        const release = releaseOf(ctx, p.tag), tag = tagCommit(ctx, p.tag);
        const stage = !release ? "new" : release.draft ? "draft" : "public";
        if (stage === "public") {
          // An earlier run was stopped after the release became visible: only the record is left to do.
          reasons.push(...assetReasons(release!.assets, g.record));
          if (release!.prerelease) reasons.push("release-is-a-prerelease");
          if (!tag || ctx.sys.run("git", ["merge-base", "--is-ancestor", tag, g.main], { cwd: ctx.repo }).status !== 0) reasons.push("tag-not-on-main");
        } else {
          if (tag && tag !== g.target) reasons.push("tag-exists-on-another-commit");
          for (const r of assetReasons(release?.assets ?? [], g.record)) if (r.startsWith("asset-not-in-record")) reasons.push(r);
        }
        return {
          build, reasons, live: { main: g.main },
          bound: { recordSha256: sha256(g.text), target: g.target, stage, targets: g.verdict.targets, assets: artifactsOf(g.record).map(({ name, bytes, sha256: digest }) => ({ name, bytes, sha256: digest })) },
        };
      } catch (e) { return { build, reasons: [...reasons, `common-release: ${(e as Error).message.slice(0, 600)}`], bound: {}, live: {} }; }
    },
    execute(ctx, p, g) {
      const tag = p.tag, target = String(g.bound.target);
      const url = `https://github.com/${PILOT.repo}/releases/tag/${tag}`;
      const recheck = () => {
        const now = gate(ctx, tag);
        if (sha256(now.text) !== g.bound.recordSha256 || now.target !== target) throw new Error("the record on main changed during this run");
        return now;
      };
      const stop = (summary: string, more: Record<string, unknown> = {}) => ({ ok: false, summary, result: { tag, ...more } });
      let now = recheck();
      if (g.bound.stage !== "public") {
        if (g.bound.stage === "new") {
          const c = ghRelease(ctx.sys, "create", tag, "--draft", "--target", target, "--title", releaseTitle(now.record), "--notes", notesOf(now.record));
          if (c.status !== 0) return stop(`no draft was made: ${c.stderr.trim().slice(0, 200)}`);
        }
        const draft = settle(ctx, () => releaseOf(ctx, tag), (v) => v !== undefined);
        if (!draft?.draft) return stop("GitHub does not show the draft; nothing was published");
        for (const x of artifactsOf(now.record)) {
          if (draft.assets.some((a) => a.name === x.name && matches(a, x))) continue;
          const u = ghRelease(ctx.sys, "upload", tag, join(p.dir, x.name), "--clobber");
          if (u.status !== 0) return stop(`upload of ${x.name} failed; the draft stays hidden: ${u.stderr.trim().slice(0, 200)}`);
        }
        const differs = (v?: CommonRelease) => (v?.draft ? assetReasons(v.assets, now.record) : ["not-a-draft"]);
        const wrong = differs(settle(ctx, () => releaseOf(ctx, tag), (v) => !differs(v).length));
        if (wrong.length) return stop(`the draft differs from the record and stays hidden: ${wrong.join(", ")}`, { wrong });
        // The upload can take an hour. Ask merged main again right before anything becomes visible.
        now = recheck();
        const tagExisted = tagCommit(ctx, tag) !== "";
        const e = ghRelease(ctx.sys, "edit", tag, "--draft=false", "--prerelease=false", "--target", target);
        // The answer of the edit can be lost, so what GitHub shows decides.
        const seen = settle(ctx, () => releaseOf(ctx, tag), (v) => v?.draft === false);
        if (!seen || seen.draft) return stop(`GitHub did not publish the draft: ${e.stderr.trim().slice(0, 200)}`);
        const commit = settle(ctx, () => tagCommit(ctx, tag), (v) => v !== "");
        const bad = [...assetReasons(seen.assets, now.record), ...(seen.prerelease ? ["prerelease"] : []), ...(commit === target ? [] : ["tag-commit"])];
        if (bad.length) return stop(`the release differs from the record (${bad.join(", ")}): ${takeBack(ctx, tag, tagExisted)}`, { bad });
      }
      const pr = recordPr(ctx, now);
      return { ok: true, summary: `${tag} is public and matches its record; merge ${pr} so that the record says published`, result: { tag, url, target, assets: g.bound.assets, recordPr: pr } };
    },
  };
}

/** Function common-release-agreement: whether every record on merged main says what GitHub shows, and the reverse. */
export function commonReleaseAgreement(ctx: Ctx) {
  const main = mergedMain(ctx), releases = commonReleases(ctx);
  const files = run(ctx, "git", ["ls-tree", "--name-only", main, "--", "releases/"]).split("\n").filter((f) => f.endsWith(".json"));
  const records = files.map((f) => JSON.parse(run(ctx, "git", ["show", `${main}:${f}`])) as ReleaseRecord);
  const rows = records.map((r) => {
    const shown = releases.filter((x) => x.tag === r.tag && !x.draft), reasons: string[] = [];
    if (r.state === "published") {
      if (shown.length !== 1) reasons.push("published-record-without-release");
      else reasons.push(...assetReasons(shown[0].assets, r));
    } else if (shown.length) reasons.push(`release-is-public-but-record-is-${r.state}`);
    return { tag: r.tag, state: r.state as string, reasons };
  });
  for (const x of releases) if (!x.draft && !records.some((r) => r.tag === x.tag)) rows.push({ tag: x.tag, state: "none", reasons: ["release-without-record"] });
  return { main, agrees: rows.every((r) => !r.reasons.length), releases: rows };
}
