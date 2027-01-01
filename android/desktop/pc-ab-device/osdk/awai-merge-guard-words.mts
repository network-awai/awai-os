/**
 * Finds the merges of pull requests in a shell command, for awai-merge-guard.mts (AWAI-5054). It reads the command as text and
 * runs nothing. It knows what agents write every day: quotes, `cd`, variables, `for` loops, `bash -c` and `$(…)`. It is a net
 * against forgetting, not a lock: a script that calls gh from inside is not seen, and awai-unchecked-merges.mts finds it later.
 */
import { basename, resolve } from "node:path";

/** A merge the command asks for. `repo` or `pr` is null when the command does not say it in a way that can be read. */
export interface Ask { repo: string | null; pr: number | null; /** a branch, or a node id of GitHub */ name?: string; id?: string; /** --match-head-commit */ head?: string; cwd: string }
/** What else the command does: `push` when it also changes a branch on GitHub. */
export interface Found { push: boolean }

type Word = { text: string; /** what stood in `$(…)` or backticks */ inner: string[] };
const BREAK = Symbol("break");
type Token = Word | typeof BREAK;

/** The end of `$(`, seen from the first character inside. */
function closing(s: string, from: number): number {
  let depth = 1, quote = "";
  for (let i = from; i < s.length; i++) {
    const c = s[i]!;
    if (c === "\\" && quote !== "'") { i++; continue; }
    if (quote) { if (c === quote) quote = ""; continue; }
    if (c === "'" || c === '"') quote = c;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return s.length;
}

export function tokens(s: string): Token[] {
  const out: Token[] = [];
  let word: Word | null = null, quote = "";
  const w = (): Word => (word ??= { text: "", inner: [] });
  let skip = false;
  const end = (): void => { if (word && !skip) out.push(word); if (word) skip = false; word = null; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote === "'") { if (c === "'") quote = ""; else w().text += c; continue; }
    if (c === "\\") { if (s[i + 1] !== "\n") w().text += s[i + 1] ?? ""; i++; continue; }
    if ((c === "$" && s[i + 1] === "(") || c === "`") {
      const from = c === "`" ? i + 1 : i + 2, to = c === "`" ? (s.indexOf("`", from) < 0 ? s.length : s.indexOf("`", from)) : closing(s, from);
      w().inner.push(s.slice(from, to));
      w().text += "\0"; // a value nobody knows here
      i = to;
      continue;
    }
    if (quote) { if (c === quote) quote = ""; else w().text += c; continue; }
    if (c === "'" || c === '"') { quote = c; w(); continue; }
    if (c === "#" && !word) { while (i + 1 < s.length && s[i + 1] !== "\n") i++; continue; }
    if (/[;&|\n(){}<>]/.test(c) && !(/[{}]/.test(c) && (word || !/[\s;]/.test(s[i + 1] ?? " ")))) {
      // `2>&1` and `> file` are no arguments, and neither is the number before them or the file after them
      if (c === "<" || c === ">") {
        if (word && /^\d$/.test((word as Word).text)) word = null;
        end();
        while (/[<>]/.test(s[i + 1] ?? "")) i++;
        if (s[i + 1] === "&") { i++; while (/[\d-]/.test(s[i + 1] ?? "")) i++; }
        else skip = true;
        continue;
      }
      end();
      skip = false;
      out.push(BREAK);
      continue;
    }
    if (/\s/.test(c)) end();
    else w().text += c;
  }
  end();
  return out;
}

/** Text that a command gets with `<<EOF` is no command, except for a shell. */
function withoutTexts(s: string): string {
  if (!s.includes("<<")) return s;
  const out: string[] = [];
  let until: string | null = null, keep = false;
  for (const line of s.split("\n")) {
    if (until !== null) {
      if (line.trim() === until) until = null;
      else if (keep) out.push(line);
      continue;
    }
    const m = /(?<!<)<<-?\s*(['"]?)(\w+)\1/.exec(line);
    if (m) { until = m[2]!; keep = /(^|[\s;&|/])(ba|z|da)?sh(\s|$)/.test(line.slice(0, m.index)); }
    out.push(m ? line.slice(0, m.index) + line.slice(m.index + m[0].length) : line);
  }
  return out.join("\n");
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
/** Words that stand before a command and change nothing about it. The number says how many arguments of their own follow. */
const BEFORE = new Map([["do", 0], ["then", 0], ["else", 0], ["if", 0], ["while", 0], ["until", 0], ["!", 0], ["time", 0], ["exec", 0], ["command", 0], ["nohup", 0], ["env", 0], ["sudo", 0], ["eval", 0], ["timeout", 1], ["nice", 0]]);
const WITH_VALUE = new Set(["-R", "--repo", "-b", "--body", "-F", "--body-file", "-t", "--subject", "-A", "--author-email", "--match-head-commit", "--hostname"]);
const API_VALUE = new Set(["-X", "--method", "-f", "--raw-field", "-F", "--field", "-H", "--header", "-q", "--jq", "-t", "--template", "--input", "--cache", "--hostname", "-p", "--preview"]);
const MAX_ASKS = 20;

type Vars = Map<string, string[]>;
/** Every value a word can have with the variables that are known. An unknown one becomes "\0". */
function values(text: string, vars: Vars): string[] {
  let all = [""], last = 0;
  for (const m of text.matchAll(/\$(?:\{(\w+)\}|(\w+))/g)) {
    const some = vars.get(m[1] ?? m[2]!) ?? ["\0"];
    all = all.flatMap((a) => some.map((v) => a + text.slice(last, m.index) + v)).slice(0, MAX_ASKS);
    last = m.index + m[0].length;
  }
  return all.map((a) => a + text.slice(last));
}

const repoOf = (s: string | undefined): string | null => {
  const m = /^(?:https?:\/\/)?(?:github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(s ?? "");
  return m ? m[1]!.toLowerCase() : null;
};

/** The options of gh and the words that are none. `-Rorg/repo` and `--repo=org/repo` count as well. */
function options(args: string[], withValue: Set<string>): { flags: Array<[string, string]>; rest: string[] } {
  const flags: Array<[string, string]> = [], rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const eq = /^(--[\w-]+)=([\s\S]*)$/.exec(a);
    if (eq) flags.push([eq[1]!, eq[2]!]);
    else if (withValue.has(a)) flags.push([a, args[++i] ?? ""]);
    else if (/^-[A-Za-z]./.test(a) && withValue.has(a.slice(0, 2))) flags.push([a.slice(0, 2), a.slice(2).replace(/^=/, "")]);
    else if (a.startsWith("-") && a.length > 1) flags.push([a, ""]);
    else rest.push(a);
  }
  return { flags, rest };
}

function ofGh(args: string[], cwd: string, repoEnv: string | null | undefined, found: Found): Ask[] {
  const all = options(args, new Set(["-R", "--repo"]));
  const here = (repo: string | undefined): string | null | undefined => (repo === undefined ? repoEnv : repo.includes("\0") ? null : repoOf(repo));
  if (all.rest[0] === "pr" && all.rest[1] === "update-branch") found.push = true;
  if (all.rest[0] === "pr" && all.rest[1] === "merge") {
    const { flags, rest } = options(args, WITH_VALUE);
    if (flags.some(([f]) => f === "--disable-auto" || f === "--help" || f === "-h")) return [];
    const said = here(flags.find(([f]) => f === "-R" || f === "--repo")?.[1]);
    const pin = flags.find(([f]) => f === "--match-head-commit")?.[1], head = pin ? { head: pin } : {};
    const target = rest[2], url = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(target ?? "");
    if (url) return [{ repo: url[1]!.toLowerCase(), pr: Number(url[2]), ...head, cwd }];
    // "" says: the repository of the folder
    const repo = said === undefined ? "" : said;
    if (target === undefined) return [{ repo, pr: null, name: "", ...head, cwd }];
    return [/^#?\d+$/.test(target) ? { repo, pr: Number(target.replace("#", "")), ...head, cwd } : { repo, pr: null, ...(target.includes("\0") ? {} : { name: target }), ...head, cwd }];
  }
  if (all.rest[0] !== "api") return [];
  const { flags, rest } = options(args, API_VALUE), path = (rest[1] ?? "").replace(/^https:\/\/api\.github\.com/, "").replace(/^\//, "");
  if (path === "graphql") {
    const text = flags.map(([, v]) => v).join("\n");
    if (!/\b(mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest)\b/.test(text)) return [];
    const id = /pullRequestId\s*:\s*\\?"([\w=+/-]+)/.exec(text)?.[1] ?? /^\w*(?:id|pr)\w*=(PR_[\w-]+)$/im.exec(text)?.[1];
    return [{ repo: null, pr: null, ...(id ? { id } : {}), cwd }];
  }
  const method = flags.find(([f]) => f === "-X" || f === "--method")?.[1]?.toUpperCase();
  const m = /^repos\/([^/]+\/[^/]+)\/pulls\/([^/]+)\/merge$/.exec(path);
  if (!m || method !== "PUT") return [];
  const repo = /^[{:]owner\}?\/[{:]repo\}?$/.test(m[1]!) ? (repoEnv === undefined ? "" : repoEnv) : repoOf(m[1]);
  return [{ repo, pr: /^\d+$/.test(m[2]!) ? Number(m[2]) : null, cwd }];
}

/** Where `gh pr merge` stands behind words like xargs, sudo or caffeinate; -1 when it does not. */
const behind = (words: string[]): number => (/^(echo|printf)$/.test(words[0]!) ? -1 : words.findIndex((x, n) => basename(x) === "gh" && words[n + 1] === "pr" && words[n + 2] === "merge"));

/** Every merge in a command. `cwd` is the folder it starts in; `found` tells what else it does. */
export function merges(command: string, cwd: string, found: Found = { push: false }, vars: Vars = new Map(), depth = 0): Ask[] {
  if (depth > 4) return [];
  const asks: Ask[] = [];
  let line: Word[] = [], dir = cwd;
  const run = (): void => {
    const words = line;
    line = [];
    for (const w of words) for (const inner of w.inner) asks.push(...merges(inner, dir, found, vars, depth + 1));
    let i = 0;
    const own: Vars = new Map(vars);
    if (words[0]?.text === "for" && words[2]?.text === "in") return void vars.set(words[1]!.text, words.slice(3).flatMap((w) => values(w.text, vars)).flatMap((v) => v.split(/\s+/).filter(Boolean)));
    if (words[0]?.text === "export") i = 1;
    for (; i < words.length; i++) {
      const text = words[i]!.text, set = /^(\w+)=([\s\S]*)$/.exec(text);
      if (set) own.set(set[1]!, values(set[2]!, own));
      else if (BEFORE.has(text)) {
        i += BEFORE.get(text)!;
        while (words[i + 1]?.text.startsWith("-")) i++;
      } else break;
    }
    if (i >= words.length) { for (const [k, v] of own) vars.set(k, v); return; } // only assignments: they stay
    let name = basename(words[i]!.text), rest = words.slice(i + 1).map((w) => w.text), piped = false;
    if (name === "cd" || name === "pushd") {
      const to = values(rest.find((r) => !r.startsWith("-")) ?? "", vars)[0]!.replace(/^~(?=\/|$)/, process.env.HOME ?? "~");
      if (to && !to.includes("\0")) dir = resolve(dir, to);
      return;
    }
    if (SHELLS.has(name)) {
      const c = rest.findIndex((r) => /^-[a-z]*c$/.test(r));
      if (c >= 0) for (const v of values(rest[c + 1] ?? "", vars)) asks.push(...merges(v, dir, found, new Map(own), depth + 1));
      return;
    }
    // `eval "gh pr merge 7"` is one word
    if (rest.length === 0 && /\s/.test(words[i]!.text) && words[i - 1]?.text === "eval") return void asks.push(...merges(words[i]!.text, dir, found, own, depth + 1));
    if (name === "git" && options(rest, new Set(["-C", "-c", "--git-dir", "--work-tree"])).rest[0] === "push") found.push = true;
    if (name !== "gh") {
      const all = [name, ...rest];
      if (!/^(echo|printf)$/.test(name) && all.some((x, n) => basename(x) === "git" && all[n + 1] === "push")) found.push = true;
      const at = behind(all);
      if (at < 0) return;
      piped = all.slice(0, at).some((x) => basename(x) === "xargs");
      name = "gh";
      rest = all.slice(at + 1);
    }
    // one command for each value of its variables
    let sets: string[][] = [[]];
    for (const r of rest) {
      const some = values(r, vars);
      sets = sets.flatMap((s) => some.map((v) => [...s, v])).slice(0, MAX_ASKS);
    }
    const env = own.get("GH_REPO")?.[0];
    for (const s of sets) {
      const of = ofGh(s, dir, env === undefined ? undefined : repoOf(env), found);
      // xargs adds the number itself, so nobody knows it here
      asks.push(...(piped ? of.map(({ name: n, ...a }) => (n ? { ...a, name: n } : a)) : of));
    }
  };
  for (const t of tokens(withoutTexts(command))) t === BREAK ? run() : line.push(t);
  run();
  return asks.slice(0, MAX_ASKS);
}
