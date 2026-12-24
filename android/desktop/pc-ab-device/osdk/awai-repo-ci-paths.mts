/**
 * Which jobs of `.awai/ci.json` a pull request needs (AWAI-4687).
 *
 * A job may name in `paths` the files it depends on. When a pull request changes none of them, the job takes no slot on gad
 * and its check says so. A job without `paths` always runs, and so does every job when the change is not known completely or
 * touches a file that all jobs share. The changes are counted from the default branch, not from the base of the pull
 * request, so a pull request on top of another one also answers for the changes below it.
 */

export interface PathJob {
  id: string;
  paths?: string[];
}

export const MAX_PATHS = 60;
/** GitHub's compare answer holds at most this many files and does not say that it left some out. */
export const COMPARE_FILE_LIMIT = 300;

/** A folder with everything below it (`src/`), a file (`package.json`), or names in one folder (`ontology/lib/kansei-*`). */
const PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))(?!.*\/\/)[A-Za-z0-9._@*/-]+$/;

export function pathsErrors(paths: unknown): string[] {
  if (paths === undefined) return [];
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > MAX_PATHS) return [`paths must be 1..${MAX_PATHS} entries`];
  return paths.filter((p) => typeof p !== "string" || !PATTERN.test(p) || /\*[^/]*\//.test(p) || /^\*/.test(p))
    .map((p) => `paths: '${String(p).slice(0, 80)}' is not a folder with a final '/', a file, or names with '*' in one folder`);
}

export function pathMatches(pattern: string, file: string): boolean {
  if (pattern.endsWith("/")) return file.startsWith(pattern);
  return new RegExp(`^${pattern.replace(/[.\\+?^${}()|[\]]/g, "\\$&").replaceAll("*", "[^/]*")}$`).test(file);
}

/** Lock files anywhere. */
const LOCK = /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?|deno\.lock|Cargo\.lock|flake\.lock|MODULE\.bazel\.lock|gradle\.lockfile|gradle-wrapper\.properties|libs\.versions\.toml)$/;
/** Build files of the whole repository: in its root only. */
const ROOT_BUILD = /^(?:package\.json|pnpm-workspace\.yaml|tsconfig[^/]*\.json|(?:vite|vitest)\.config\.[a-z]+|shadow-cljs\.edn|deps\.edn|bb\.edn|nbb\.edn|Cargo\.toml|(?:build|settings)\.gradle(?:\.kts)?|gradle\.properties|MODULE\.bazel|BUILD\.bazel|Makefile|\.(?:npmrc|nvmrc|node-version|bazelversion|gitmodules|gitattributes|tool-versions)|rust-toolchain(?:\.toml)?)$/;

/** Whether a change to this file runs every job. */
export const sharedByAllJobs = (file: string): boolean => file.startsWith(".awai/") || LOCK.test(file) || ROOT_BUILD.test(file);

/** Splits the jobs. `changed` null: the change is not known, so everything runs. */
export function splitByPaths<J extends PathJob>(jobs: J[], changed: readonly string[] | null): { needed: J[]; notNeeded: J[] } {
  const all = changed === null || changed.length === 0 || changed.some(sharedByAllJobs);
  const needs = (j: J) => all || !j.paths || changed.some((f) => j.paths!.some((p) => pathMatches(p, f)));
  return { needed: jobs.filter(needs), notNeeded: jobs.filter((j) => !needs(j)) };
}

/** Reads `<status>\t<file>\t<previous name>` lines. A list that may be incomplete, or that cannot be read, is null. */
export function parseChanged(text: string): string[] | null {
  const lines = text.split("\n").filter(Boolean);
  if (lines.length === 0 || lines.length >= COMPARE_FILE_LIMIT) return null;
  const files = new Set<string>();
  for (const l of lines) {
    const [status, file, before, more] = l.split("\t");
    if (!status || !file || more !== undefined || (status === "renamed" && !before)) return null;
    files.add(file);
    if (before) files.add(before);
  }
  return [...files];
}

/** The arguments of the one `gh` call that asks what a commit changes against the default branch. */
export const compareArgs = (slug: string, defaultBranch: string, sha: string): string[] =>
  ["api", `repos/${slug}/compare/${encodeURIComponent(defaultBranch)}...${sha}?per_page=1`, "-q", '.files[]|[.status,.filename,.previous_filename//""]|join("\\t")'];

/** What the check says, within GitHub's 140 characters. */
export function notNeededText(paths: string[]): string {
  const head = "not needed: no changed file under ";
  let shown = "";
  for (const [i, p] of paths.entries()) {
    const next = shown ? `${shown}, ${p}` : p, rest = paths.length - i - 1;
    if (`${head}${next}${rest ? ` and ${rest} more` : ""}`.length > 140) return shown ? `${head}${shown} and ${paths.length - i} more` : `${head}its ${paths.length} paths`;
    shown = next;
  }
  return head + shown;
}
