// Disk consumers (AWAI-4393, Bot item 1187): what takes the space on every volume of every host, a deterministic cleanup score
// for each, and the growth since the previous snapshot. Recording only: nothing here removes anything.
//
//   node supervisor/supervisor.mts score [--host mac,extreme,gad,jacob,...]   collect, score, diff against the last snapshot, record
//   node supervisor/supervisor.mts diff                                       the last two snapshots again, without collecting
//
// A consumer is a directory (worktree, cache, build output, VM disk, model, evidence, session, database, ...), a stash or a
// local branch. Its score is 0 whenever anything protects it: a rule below, a running process inside it, or work that is
// only here. Otherwise size, age, shipped state and regenerability add up to at most 100. `safe` is the removal rule itself.
//
// Shipped (owner 2026-12-18, Bot item 1324): the code is on GitHub. Merged work is shipped, and so is a branch whose every
// commit is on origin; a PR need not be merged first. Pushed commits alone do not make a folder releasable: anything not
// committed (untracked files count), a stash, a file outside a repository or a detached HEAD outside the default branch is
// unique work and keeps it. No second copy elsewhere (B2) is needed or made.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { classifyPlacement, isTaskFolder } from "./placement.mts";
import { isHardProtected, hardProtectedReason } from "./evidence-ontology.mts";

export type Kind = "worktree" | "stash" | "branch" | "cache" | "build" | "vm" | "model" | "cas" | "evidence" | "session" | "database" | "user" | "system" | "other";
export type Volume = { id: string; host: string; mount: string; sizeGiB: number; freeGiB: number };
export type Consumer = {
  id: string; host: string; volume: string; path: string; kind: Kind; bytes: number; ageHours: number;
  /** Merged, or every commit is on origin (pushed). null: not known (no Git state was read). */
  shipped: boolean | null; liveAgent: boolean; uniqueWip: boolean | null;
  regenerable: boolean; protectedBy: string | null; basis: string; score: number; safe: boolean;
  /** The decision rule's verdict on this consumer (decide below), recorded with its evidence. */
  decision?: Decision;
  zone?: string;
  /** Build output found inside a task folder by the file its own build tool wrote there (BUILD_MARKERS). */
  marker?: string;
};
/** ship: work that is not on GitHub yet; push it to a branch first, then it can be released (shipped = done). */
export type Decision = { action: "remove" | "keep" | "ship"; rule: string; reason: string; rebuild: "low" | "medium" | "high" | "none"; via: "rm" | "collect" | null };
export type Snapshot = { at: string; hosts: { host: string; reachable: boolean; error?: string }[]; volumes: Volume[]; consumers: Consumer[]; reserves?: (Reserve & { host: string })[]; volumeDecisions?: VolumeDecision[];
  images?: (Image & { host: string; volume: string })[]; uses?: { host: string; use: string }[]; imageDecisions?: ImageDecision[] };

const GiB = 1024 ** 3;

/** The path rules, first match wins. A protected kind always scores 0 and is never safe. */
export const RULES: { re: { test(path: string): boolean }; kind: Kind; regenerable: boolean; protectedBy?: string; basis: string }[] = [
  { re: { test: (p: string) => isHardProtected(p) }, kind: "session", regenerable: false, protectedBy: "hard-protected live directory (2026-12-21): ~/.Trash never emptied; claude signing/fleet ledgers untouched", basis: "hard-protected live directory" },
  { re: /\/\.agent-output(\/|$)/, kind: "evidence", regenerable: false, protectedBy: "AGENTS.md: preserve evidence in .agent-output", basis: "evidence" },
  { re: /(\/\.lima|\/\.orbstack|\/\.android\/avd|\/Library\/Android|\/cuttlefish|\/vm[-._]|\/vm-qa|\/awai-pxe|\/\.awaivol|\/run\/qemu|\.(qcow2|img|raw|vmdk|iso)$)/i, kind: "vm", regenerable: false, protectedBy: "owner: VM images and disks stay", basis: "VM image or disk" },
  { re: /(MurakumoInference|\/\.ollama|\/huggingface|\/models?(\/|$)|\.(gguf|safetensors)$|\/ComfyUI|\/cpt-clj|lora)/i, kind: "model", regenerable: false, protectedBy: "owner: model weights stay", basis: "model weights" },
  { re: /(yataverse-lan|archive-catalog|\/blocks(\/|$))/, kind: "cas", regenerable: false, protectedBy: "Yataverse CAS blocks and archive catalogs (RF>=2)", basis: "content-addressed store" },
  { re: /(\/\.codex|\/\.claude|\/\.gemini|\/\.orca|\/orca(\/|$)|Application Support\/(Claude|orca|Codex|network\.itonami\.tanaoroshi)|\/\.local\/state)/, kind: "session", regenerable: false, protectedBy: "agent sessions and settings", basis: "agent state" },
  { re: /(\.(sqlite|db)$|\/var\/lib\/(docker|containerd|postgresql|mysql)|\/mithril|\/\.juicefs|\/Mobile Documents|\/Group Containers|\/Containers$)/, kind: "database", regenerable: false, protectedBy: "databases and app containers", basis: "database" },
  { re: /\/(Pictures|Music|Movies|Documents|Desktop|Public|Downloads)(\/|$)/, kind: "user", regenerable: false, protectedBy: "user documents", basis: "user files" },
  { re: /\/\.gitlibs\/libs(\/|$)/, kind: "cache", regenerable: true, basis: "tools.deps checkouts; regenerable when each commit is in ~/.gitlibs/_repos (check before removal)" },
  { re: /(\/Library\/pnpm\/store|\/\.local\/share\/pnpm|\/\.npm(\/|$)|\/\.cargo\/registry|\/Library\/Caches(\/|$)|\/\.cache(\/|$)|\/DerivedData|\/nix\/store|\/\.gradle\/caches|\/\.cpcache)/, kind: "cache", regenerable: true, basis: "package-manager or application cache" },
  { re: /\/(target|node_modules|\.next|\.wrangler|out|build-work)$/, kind: "build", regenerable: true, basis: "build output" },
  // The task-folder level of a canonical worktree or workspace zone (placement.mts FOLDER_ZONES).
  { re: { test: isTaskFolder }, kind: "worktree", regenerable: false, basis: "task worktree or workspace" },
  { re: /^\/(opt|usr|Applications|System|private\/var|var\/log|root\/\.(rustup|nvm))/, kind: "system", regenerable: false, protectedBy: "installed software", basis: "system or toolchain" },
];

export function classify(path: string): { kind: Kind; regenerable: boolean; protectedBy: string | null; basis: string } {
  if (isHardProtected(path)) return { kind: "session", regenerable: false, protectedBy: hardProtectedReason(path) ?? "hard-protected live directory", basis: "hard-protected live directory" };
  const r = RULES.find((x) => x.re.test(path));
  return r ? { kind: r.kind, regenerable: r.regenerable, protectedBy: r.protectedBy ?? null, basis: r.basis } : { kind: "other", regenerable: false, protectedBy: null, basis: "no rule" };
}

/** 0 to 100. Size gives up to 40 (1 point a GiB), age up to 30 (2 a day), shipped 20, regenerable 10. Protected, live or unique: 0.
 *  What is neither regenerable nor known to hold no unique work stays at 30 or less: it needs a look, not a removal. */
export function score(c: Pick<Consumer, "bytes" | "ageHours" | "shipped" | "liveAgent" | "uniqueWip" | "regenerable" | "protectedBy">): number {
  if (c.protectedBy || c.liveAgent || c.uniqueWip) return 0;
  const size = Math.min(40, Math.floor(c.bytes / GiB)), age = Math.min(30, Math.floor(c.ageHours / 12));
  const total = size + age + (c.shipped ? 20 : 0) + (c.regenerable ? 10 : 0);
  return !c.regenerable && c.uniqueWip !== false ? Math.min(30, total) : total;
}

/** The removal rule. A worktree, stash or branch must be shipped (merged or pushed) with no unique work, idle 48 hours. */
export function safe(c: Omit<Consumer, "safe" | "score" | "id">): boolean {
  if (c.protectedBy || c.liveAgent || c.uniqueWip !== false && !c.regenerable) return false;
  if (c.kind === "cache" || c.kind === "build") return c.regenerable && c.ageHours >= 1;
  if (c.kind === "worktree" || c.kind === "stash" || c.kind === "branch") return c.shipped === true && c.uniqueWip === false && c.ageHours >= 48;
  return false;
}

/** Free space each volume should keep: the owner's ideal, 300 GiB since 2026-12-18 (AWAI-4393, Bot item 1324; control.cljc
 *  limits). Below it, old regenerable output may go. The 30 GiB floor is control.cljc's urgent level. */
export const TARGET_FREE_GIB = 300;
/** Build output a removal may take, by its own folder name. Anything else of kind build stays. */
const BUILD_LEAF = /\/(out|target|node_modules|\.next|\.wrangler)$/;
/** What a build tool writes into its own output folder. A folder with one of these is build output whatever its name, so the
 *  probe lists it apart from the task folder it lies in (2026-12-25: 43 GiB of a finished AOSP build counted as "worktree"). */
export const BUILD_MARKERS = ["soong", "cargo", "cmake", "node-modules"];
/** Caches a removal may take: one application's folder in ~/Library/Caches, or Xcode DerivedData. Mixed folders such as ~/.cache
 *  (models live there too), package stores (pruned by their own tools) and ~/.gitlibs (needs the mirror check) stay. */
const CACHE_LEAF = /(\/Library\/Caches\/[^/]+|\/DerivedData)$/;
/** Hours since last use that each rebuild cost needs before removal. */
export const MIN_IDLE_HOURS = { low: 24, medium: 72, high: 14 * 24 } as const;

/** The decision rule, deterministic and closed on missing data: whatever is not shown removable stays.
 *  remove: rebuild cost known, idle long enough for that cost, nothing running inside, no unique work, and for costly output the
 *  volume is below its free-space target. Worktrees, stashes and branches go only through collect (git), never rm. */
export function decide(c: Omit<Consumer, "decision" | "id">, volumeFreeGiB: number | null): Decision {
  const keep = (rule: string, reason: string, rebuild: Decision["rebuild"] = "none"): Decision => ({ action: "keep", rule, reason, rebuild, via: null });
  if (c.protectedBy) return keep("protected", c.protectedBy);
  if (c.liveAgent) return keep("live", "a process runs inside it");
  if (c.uniqueWip === true && (c.kind === "worktree" || c.kind === "branch" || c.kind === "stash") && c.shipped === false)
    return { action: "ship", rule: "wip-unshipped", reason: "work not on GitHub: push it first", rebuild: "none", via: null };
  if (c.uniqueWip === true) return keep("unique-wip", "holds work that exists only here");
  if (!Number.isFinite(c.ageHours) || !Number.isFinite(c.bytes) || c.bytes <= 0) return keep("missing-data", "size or age unknown");
  if (c.kind === "worktree" || c.kind === "stash" || c.kind === "branch") {
    // Shipped = done: work whose code is on GitHub (merged, or pushed) is released; anything else is WIP inventory to ship first.
    if (c.safe) return { action: "remove", rule: "shipped", reason: `on GitHub, clean, idle ${c.ageHours} h`, rebuild: "none", via: "collect" };
    if (c.shipped === null) return keep("missing-data", "Git state unknown");
    if (c.shipped === false) return { action: "ship", rule: "wip-unshipped", reason: "not on GitHub: push to a branch first", rebuild: "none", via: null };
    return keep("shipped-recent", `on GitHub, idle ${c.ageHours} h, under 48`);
  }
  const leaf = c.kind === "build" ? BUILD_LEAF.test(c.path) || BUILD_MARKERS.includes(c.marker ?? "") : c.kind === "cache" ? CACHE_LEAF.test(c.path) : false;
  if (!c.regenerable || !leaf || c.path.endsWith("/(files)")) return keep("no-rule", c.kind === "cache" || c.kind === "build" ? "not a folder the rule may take" : `kind ${c.kind}`);
  const rebuild = c.kind === "cache" ? "low" : c.bytes >= 10 * GiB ? "high" : "medium";
  if (c.ageHours < MIN_IDLE_HOURS[rebuild]) return keep("recent", `idle ${c.ageHours} h, ${rebuild} rebuild cost needs ${MIN_IDLE_HOURS[rebuild]}`, rebuild);
  if (rebuild === "high") {
    if (volumeFreeGiB === null) return keep("missing-data", "volume free space unknown", rebuild);
    if (volumeFreeGiB >= TARGET_FREE_GIB) return keep("target-met", `volume has ${volumeFreeGiB} GiB free, target ${TARGET_FREE_GIB}`, rebuild);
  }
  return { action: "remove", rule: `regenerable-${rebuild}`, reason: `${c.kind}, idle ${Math.round(c.ageHours / 24)} d, ${Math.round(c.bytes / GiB)} GiB, rebuild ${rebuild}${rebuild === "high" ? `, volume ${volumeFreeGiB} GiB < ${TARGET_FREE_GIB}` : ""}`, rebuild, via: "rm" };
}
export type VolumeDecision = { volume: string; host: string; action: "set-reserve" | "keep"; rule: string; reason: string; fromPercent: number | null; toPercent: number | null; freesGiB: number; command: string | null; rollback: string | null };
/** Root's reserved blocks on an ext filesystem, a reversible setting: under the free-space target, lower it to 2 percent. */
export const RESERVE_PERCENT = 2;
export function decideReserve(host: string, v: Volume | undefined, r: Reserve | undefined): VolumeDecision {
  const keep = (rule: string, reason: string, from: number | null = null): VolumeDecision => ({ volume: v?.id ?? `${host}:?`, host, action: "keep", rule, reason, fromPercent: from, toPercent: null, freesGiB: 0, command: null, rollback: null });
  if (!v || !r || !(r.blocks > 0) || !(r.blockSize > 0) || !Number.isFinite(r.reserved) || !/^\/dev\/[\w/.-]+$/.test(r.device)) return keep("missing-data", "reserved blocks unknown");
  const from = Math.round((r.reserved / r.blocks) * 1000) / 10;
  if (v.freeGiB >= TARGET_FREE_GIB) return keep("target-met", `${v.freeGiB} GiB free, target ${TARGET_FREE_GIB}`, from);
  if (from <= RESERVE_PERCENT) return keep("already-low", `reserve is ${from} %`, from);
  const frees = Math.round((((from - RESERVE_PERCENT) / 100) * r.blocks * r.blockSize / GiB) * 10) / 10;
  return { volume: v.id, host, action: "set-reserve", rule: "reserve-under-target", reason: `${v.freeGiB} GiB free < ${TARGET_FREE_GIB}; reserve ${from} % to ${RESERVE_PERCENT} %`, fromPercent: from, toPercent: RESERVE_PERCENT, freesGiB: frees,
    command: `tune2fs -m ${RESERVE_PERCENT} ${r.device}`, rollback: `tune2fs -r ${r.reserved} ${r.device}` };
}

/** How long an image must be unmodified before the rule may release it (StalenessPolicy). */
export const IMAGE_IDLE_DAYS = 7;
const SIGNED = /(signed|release|factory|target-files|\bota\b|-ota-|uki|shipment|-rc\d|\brc-|vbmeta|avb)/i;
const SCRATCH = /(headroom|-work\b|-work-|upper-work|\bstage\b|-stage-|scratch|\btmp\b)/i;
/** An image's lineage: its name without hashes, numbers, sizes and suffixes, so a newer build of the same thing can be found. */
export const lineage = (path: string) => path.split("/").pop()!.toLowerCase().replace(/\.(ext4|img|btrfs|raw|qcow2|vmdk|iso|zst|sparseimage|dmg)/g, "").replace(/[0-9a-f]{7,}/g, "").replace(/\d+g\b/g, "").replace(/[0-9]+/g, "").replace(/[._-]+[a-z0-9]{8}$/i, "").replace(/[._-]+/g, "-").replace(/^-|-$/g, "");
export type ImageDecision = { id: string; host: string; volume: string; path: string; bytes: number; apparent: number; ageDays: number; action: "remove" | "keep"; rule: string; reason: string; evidence: string[] };
/** The DiskImage rule, closed on missing data. Remove only when unmodified IMAGE_IDLE_DAYS or more, used by no process, loop
 *  device or mount on any host, not signed or release output and without a receipt, and either scratch (headroom, work,
 *  upper-work, stage) or superseded by a newer image of the same lineage on some host. Evidence folders, VM-disk names and the
 *  rest stay. */
export function decideImage(host: string, volume: string, img: Image, now: number, uses: string[], all: { host: string; img: Image }[]): ImageDecision {
  const age = (now / 1000 - img.mtime) / 86400, base = { id: `${host}:${img.path}`, host, volume, path: img.path, bytes: img.bytes, apparent: img.apparent, ageDays: Math.round(age * 10) / 10 };
  const keep = (rule: string, reason: string, evidence: string[] = []): ImageDecision => ({ ...base, action: "keep", rule, reason, evidence });
  const name = img.path.split("/").pop()!;
  if (!img.mtime || !Number.isFinite(age) || !(img.bytes > 0)) return keep("missing-data", "size or age unknown");
  if (/\/\.agent-output\//.test(img.path)) return keep("protected", "evidence in .agent-output");
  if (RULES.find((r) => r.kind === "vm")!.re.test(img.path.slice(0, img.path.lastIndexOf("/"))) || /^(disk|vm|boot|system|super|userdata|vbmeta|persistent|overlay)/i.test(name)) return keep("protected", "VM or device disk");
  const used = uses.filter((u) => u === img.path || u.endsWith("/" + name) || u === name);
  if (used.length) return keep("attached", "named by a running process, loop device or mount", used.slice(0, 3));
  if (SIGNED.test(name)) return keep("signed-or-release", "signed or release output");
  const receipt = img.siblings.filter((x) => /\.(receipt|sig|asc|sha256|sha512|json)$/i.test(x));
  if (receipt.length) return keep("has-receipt", "release output with a receipt", receipt.map((x) => x.split("/").pop()!));
  if (age < IMAGE_IDLE_DAYS) return keep("recent", `unmodified ${Math.round(age * 10) / 10} d, policy ${IMAGE_IDLE_DAYS}`);
  const ev = [`unmodified ${Math.round(age)} d`, "no process, loop device or mount names it on any host"];
  if (SCRATCH.test(name)) return { ...base, action: "remove", rule: "scratch-idle", reason: "headroom, work or stage image, idle and unattached", evidence: ev };
  const key = lineage(img.path), newer = all.filter((o) => o.img !== img && lineage(o.img.path) === key && /-/.test(key) && key.length >= 6 && o.img.mtime > img.mtime);
  if (newer.length) return { ...base, action: "remove", rule: "superseded", reason: `a newer image of lineage ${key} exists`, evidence: [...ev, ...newer.slice(0, 2).map((o) => `${o.host}:${o.img.path}`)] };
  return keep("missing-data", "no evidence that its result is kept elsewhere (receipt, archive, newer image)");
}

/** Canonical zone ids and inventory decisions: network-awai/network-awai-apex#458 (ontology/domains/handan-work.kotoba). */
export type Zone = "canonical-checkout" | "task-worktree" | "workspace" | "evidence" | "cache" | "build-output" | "vm-build-image" | "archive" | "model" | "personal" | "agent-state" | "app-data" | "system" | "container" | "misplaced";
export function zoneOf(c: { kind: Kind; path: string; host?: string }): Zone {
  const byKind: Partial<Record<Kind, Zone>> = { evidence: "evidence", cache: "cache", build: "build-output", vm: "vm-build-image", model: "model", cas: "archive", session: "agent-state", database: "app-data", user: "personal", system: "system" };
  if (byKind[c.kind]) return byKind[c.kind]!;
  // Where it lies: the placement zones (placement.mts), one source for every caller. Stash and branch ids end in #...
  return classifyPlacement(c.host ?? "", c.path.replace(/#.*$/, "")).zone;
}
/** remove is the apex Inventory decision release. */
export const inventoryDecision = (a: Decision["action"] | "remove" | "keep") => (a === "remove" ? "release" : a);

/** Put the verdict on every consumer of a snapshot, from the snapshot's own volume readings. */
export function decideAll(s: Snapshot): Snapshot {
  const free = new Map(s.volumes.map((v) => [v.id, v.freeGiB]));
  const volumeDecisions = (s.reserves ?? []).map((r) => decideReserve(r.host, s.volumes.find((v) => v.host === r.host && v.mount === r.mount), r));
  // An image is attached if any host names it: an nbd or VM client may run on another host than the file.
  const uses = (s.uses ?? []).map((u) => u.use), all = (s.images ?? []).map((i) => ({ host: i.host, img: i })), at = Date.parse(s.at);
  const imageDecisions = (s.images ?? []).map((i) => decideImage(i.host, i.volume, i, at, uses, all));
  return { ...s, consumers: s.consumers.map((c) => ({ ...c, zone: zoneOf(c), decision: decide(c, free.get(c.volume) ?? null) })), volumeDecisions, imageDecisions };
}

/** Keep the deepest entries: a directory whose descendant is also listed would count the same bytes twice. */
export function leaves<T extends { host: string; path: string }>(xs: T[]): T[] {
  const byHost = new Map<string, string[]>();
  for (const x of xs) byHost.set(x.host, [...(byHost.get(x.host) ?? []), x.path]);
  return xs.filter((x) => !(byHost.get(x.host) ?? []).some((p) => p !== x.path && p.startsWith(x.path + "/")));
}

/** The volume a path lies on: the longest mount that holds it. */
export function volumeOf(vs: Volume[], host: string, path: string): string {
  return vs.filter((v) => v.host === host && (path === v.mount || path.startsWith(v.mount.replace(/\/$/, "") + "/"))).sort((a, b) => b.mount.length - a.mount.length)[0]?.id ?? `${host}:?`;
}

export type Growth = { id: string; host: string; volume: string; path: string; kind: Kind; bytes: number; deltaBytes: number; bytesPerHour: number; isNew: boolean; writer: boolean };
/** A writer: grew 1 GiB an hour or more, or is new and holds 1 GiB or more. */
export function diff(prev: Snapshot | null, next: Snapshot) {
  const hours = prev ? Math.max(1 / 60, (Date.parse(next.at) - Date.parse(prev.at)) / 3.6e6) : null;
  const old = new Map((prev?.consumers ?? []).map((c) => [c.id, c]));
  const growth: Growth[] = next.consumers.map((c) => {
    const o = old.get(c.id), delta = o ? c.bytes - o.bytes : prev ? c.bytes : 0, rate = hours ? delta / hours : 0;
    const isNew = !!prev && !o;
    return { id: c.id, host: c.host, volume: c.volume, path: c.path, kind: c.kind, bytes: c.bytes, deltaBytes: delta, bytesPerHour: Math.round(rate), isNew, writer: !!prev && (rate >= GiB || (isNew && c.bytes >= GiB)) };
  });
  const gone = prev ? prev.consumers.filter((c) => !next.consumers.some((n) => n.id === c.id)).map((c) => ({ id: c.id, bytes: c.bytes })) : [];
  const oldVol = new Map((prev?.volumes ?? []).map((v) => [v.id, v]));
  const volumes = next.volumes.map((v) => ({ id: v.id, freeGiB: v.freeGiB, deltaFreeGiB: oldVol.has(v.id) ? Math.round((v.freeGiB - oldVol.get(v.id)!.freeGiB) * 10) / 10 : null }));
  return { from: prev?.at ?? null, to: next.at, hours: hours && Math.round(hours * 100) / 100, volumes,
    growth: growth.filter((g) => g.deltaBytes !== 0).sort((a, b) => b.deltaBytes - a.deltaBytes), writers: growth.filter((g) => g.writer).sort((a, b) => b.bytesPerHour - a.bytesPerHour), gone };
}

/** Where to look on each kind of host: "depth|glob". Depth 0 is the entry itself. Globs are expanded by the host's shell. */
/** Probe roots are never widened into hard-protected live directories: the depth-2 workspaces walk stops above them by rule, and score/decide never remove them. */
export const PROBES: Record<string, string[]> = {
  mac: ["2|~/github/wt", "2|~/github/workspaces", "0|~/github/workspaces/worktree-evidence/*", "0|~/github/workspaces/workspace-cleanup/archive/*", "0|~/github/*", "0|~/.[!.]*", "0|~/*", "1|~/Library", "1|~/Library/Application Support", "1|~/Library/Caches", "0|~/.gitlibs/libs", "0|~/.gitlibs/_repos", "0|/opt/homebrew"],
  extreme: ["2|/Volumes/Extreme SSD"],
  /** Images on the Mac and its external SSD, by glob only: quick, unlike a walk of the whole SSD. */
  macImages: ["i|/Volumes/Extreme SSD/*", "i|/Volumes/Extreme SSD/*/*", "i|/Volumes/Extreme SSD/*/*/*", "i|/Volumes/Extreme SSD/*/*/*/*", "i|~/*", "i|~/*/*", "i|~/github/workspaces/*/*/*", "i|~/github/wt/*/*/*"],
  gad: ["i|/mnt/gad-extreme-ro/*", "i|/mnt/gad-extreme-ro/*/*", "i|/home/gad/*", "i|/home/gad/*/*", "i|/home/gad/github/workspaces/*/*/*", "i|/home/gad/github/workspaces/*/*/*/*", "g|/home/gad/github/workspaces/*/*", "2|/home/gad/github/workspaces", "0|/home/gad/*", "0|/home/gad/.[!.]*", "1|/home/gad/awai-desktop-e0b6e768/src", "0|/root/.[!.]*", "1|/var/lib", "0|/nix/store", "0|/var/log",
    "1|/root/github/wt/*", "1|/root/github/workspaces/*", "1|/tmp", "b|/home/gad/github/workspaces/*/*", "b|/home/gad/github/workspaces/*/*/btrfs", "b|/home/gad/[!.]*", "b|/root/github/*/*/*"],
  mini: ["2|~/github", "0|~/*", "0|~/.[!.]*", "1|~/Library", "1|~/Library/Application Support", "1|~/Library/Caches", "0|/opt/homebrew"],
};

/** POSIX sh run on the host (darwin or Linux): volumes, then "KiB<TAB>mtime<TAB>path" per entry, then the cwd of every process. */
export const PROBE_SCRIPT = String.raw`
IFS='
'
TAB=$(printf '\t')
deep=''
for spec in "$@"; do d=$(printf %s "$spec" | cut -d'|' -f1); g=$(printf %s "$spec" | cut -d'|' -f2-)
  case "$g" in "~"*) g="$HOME$(printf %s "$g" | cut -c2-)";; esac
  case "$d" in g|i|b) continue;; esac
  [ "$d" -gt 0 ] && for root in $g; do deep="$deep$root
"; done
done
df -Pk 2>/dev/null | awk 'NR>1 && $2>10000000 && $6 !~ /^\/(System\/Volumes\/(VM|Preboot|Update|xarts|iSCPreboot|Hardware)|dev|run|boot|snap)/ {m=$6; for(i=7;i<=NF;i++) m=m" "$i; print "#vol\t"$2"\t"$4"\t"m}'
for spec in "$@"; do
  d=$(printf %s "$spec" | cut -d'|' -f1); g=$(printf %s "$spec" | cut -d'|' -f2-)
  case "$g" in "~"*) g="$HOME$(printf %s "$g" | cut -c2-)";; esac
  case "$d" in g|i|b) continue;; esac
  for root in $g; do
    [ -e "$root" ] || continue
    [ -L "$root" ] && continue
    case "$root" in */.|*/..) continue;; esac
    # an entry that a deeper probe lists (or holds) is not walked twice
    [ "$d" = 0 ] && printf %s "$deep" | awk -v r="$root" '$0==r || index($0, r"/")==1 {f=1} END {exit !f}' && continue
    du -xk -d "$d" "$root" 2>/dev/null | awk -F'\t' -v d="$d" -v r="$root" '{rel=substr($2, length(r)+2); n=(rel=="" ? 0 : split(rel, a, "/")); if (n<=d) print $1"\t"$2}' |
    while IFS="$TAB" read -r k p; do m=$(stat -c %Y "$p" 2>/dev/null || stat -f %m "$p" 2>/dev/null); printf '%s\t%s\t%s\n' "$k" "$m" "$p"; done
  done
done
# Git state of task folders ("g|glob"): repositories at the top or one level down; anything else there counts as other files.
# A failing git command counts as dirty or unpushed, so missing data keeps the folder.
for spec in "$@"; do
  d=$(printf %s "$spec" | cut -d'|' -f1); g=$(printf %s "$spec" | cut -d'|' -f2-)
  [ "$d" = g ] || continue
  case "$g" in "~"*) g="$HOME$(printf %s "$g" | cut -c2-)";; esac
  for w in $g; do
    [ -d "$w" ] && [ ! -L "$w" ] || continue
    repos=0; other=0; dirty=0; unpushed=0; stashes=0; loose=0
    for e in "$w"/* "$w"/.[!.]*; do
      [ -e "$e" ] || [ -L "$e" ] || continue
      if [ -e "$e/.git" ]; then tops="$e"; else
        tops=''; ok=1
        for c in "$e"/* "$e"/.[!.]*; do [ -e "$c" ] || [ -L "$c" ] || continue; if [ -e "$c/.git" ]; then tops="$tops$c
"; else ok=0; fi; done
        if [ $ok = 0 ] || [ -z "$tops" ]; then other=$((other+1)); continue; fi
      fi
      for r in $tops; do
        repos=$((repos+1))
        n=$(git -C "$r" status --porcelain 2>/dev/null | wc -l) && git -C "$r" rev-parse -q --verify HEAD >/dev/null 2>&1 || n=1
        u=$(git -C "$r" rev-list --count HEAD --not --remotes 2>/dev/null) || u=1
        st=$(git -C "$r" stash list 2>/dev/null | wc -l) || st=1
        # a detached HEAD is shipped only inside the default branch; a commit that happens to be on origin is not enough
        git -C "$r" symbolic-ref -q HEAD >/dev/null 2>&1 || git -C "$r" merge-base --is-ancestor HEAD refs/remotes/origin/HEAD >/dev/null 2>&1 || loose=$((loose+1))
        [ -n "$u" ] || u=1; dirty=$((dirty+n)); unpushed=$((unpushed+u)); stashes=$((stashes+st))
      done
    done
    printf '#git\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$w" "$repos" "$other" "$dirty" "$unpushed" "$stashes" "$loose"
  done
done
# Build output inside task folders ("b|glob"): the folder a build tool marked as its own, up to 4 levels down, on the same
# filesystem, outside .git and .agent-output. Its age is the newest entry in its first two levels, as the removal check reads
# it. A folder that is a repository, or a CMake build made in its own source folder, is not output.
for spec in "$@"; do
  d=$(printf %s "$spec" | cut -d'|' -f1); g=$(printf %s "$spec" | cut -d'|' -f2-)
  [ "$d" = b ] || continue
  case "$g" in "~"*) g="$HOME$(printf %s "$g" | cut -c2-)";; esac
  for root in $g; do
    [ -d "$root" ] && [ ! -L "$root" ] || continue
    case "$root" in */github|*/awai-desktop-*) continue;; esac
    find "$root" -xdev -maxdepth 4 \( -name .git -o -name .agent-output \) -prune -o \( -name .module_paths -o -name .rustc_info.json -o -name CMakeCache.txt -o -name .modules.yaml -o -name .package-lock.json \) -print 2>/dev/null |
    while read -r mark; do
      b=$(dirname "$mark"); [ "$b" != "$root" ] && [ ! -e "$b/.git" ] || continue
      case "$(basename "$mark")" in
        .module_paths) [ -d "$b/soong" ] && kind=soong || continue;;
        .rustc_info.json) kind=cargo;;
        CMakeCache.txt) [ ! -e "$b/CMakeLists.txt" ] && kind=cmake || continue;;
        *) [ "$(basename "$b")" = node_modules ] && kind=node-modules || continue;;
      esac
      k=$(du -xsk "$b" 2>/dev/null | cut -f1)
      m=$(find "$b" -maxdepth 2 -exec stat -c %Y {} + 2>/dev/null | sort -n | tail -1); [ -n "$m" ] || m=$(find "$b" -maxdepth 2 -exec stat -f %m {} + 2>/dev/null | sort -n | tail -1)
      [ -n "$k" ] && [ -n "$m" ] && printf '#build\t%s\t%s\t%s\t%s\n' "$k" "$m" "$kind" "$b"
    done
  done
done
# Disk images ("i|glob"): files of 1 GiB or more with an image suffix, and the names of the files next to each (receipts, sums).
for spec in "$@"; do
  d=$(printf %s "$spec" | cut -d'|' -f1); g=$(printf %s "$spec" | cut -d'|' -f2-)
  [ "$d" = i ] || continue
  case "$g" in "~"*) g="$HOME$(printf %s "$g" | cut -c2-)";; esac
  for f in $g; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    case "$f" in *.img|*.ext4|*.ext4.zst|*.btrfs|*.raw|*.qcow2|*.vmdk|*.iso|*.sparseimage|*.dmg|*.img.zst|*.raw.zst) ;; *) continue;; esac
    k=$(du -k "$f" 2>/dev/null | cut -f1); [ -n "$k" ] || k=0; [ "$k" -ge 1048576 ] || continue
    a=$(stat -c %s "$f" 2>/dev/null || stat -f %z "$f" 2>/dev/null)
    m=$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f" 2>/dev/null)
    sib=$(ls -d "$f".* "$f"-* 2>/dev/null | tr '\n' ' ')
    printf '#img\t%s\t%s\t%s\t%s\t%s\n' "$k" "$a" "$m" "$f" "$sib"
  done
done
# What uses images: every process's arguments and open files that name an image, loop devices, and mount sources.
if [ -d /proc/1 ]; then
  for p in /proc/[0-9]*; do tr '\0' ' ' < "$p/cmdline" 2>/dev/null | grep -oE '[^ =,]+\.(img|ext4|btrfs|raw|qcow2|vmdk|iso|zst)' ; ls -l "$p/fd" 2>/dev/null | grep -oE '/[^ ]+\.(img|ext4|btrfs|raw|qcow2|vmdk|iso|zst)'; done | sort -u | sed 's/^/#use\t/'
  losetup -a 2>/dev/null | sed -n 's/.*(\(.*\))$/#use\t\1/p'
else
  ps -axww -o command= 2>/dev/null | grep -oE '[^ =,]+\.(img|ext4|btrfs|raw|qcow2|vmdk|iso|zst)' | sort -u | sed 's/^/#use\t/'
  hdiutil info 2>/dev/null | sed -n 's/^image-path *: */#use\t/p'
fi
# The root filesystem's reserved blocks (ext2/3/4, readable only as root).
if command -v tune2fs >/dev/null; then dev=$(df -P / | awk 'NR==2 {print $1}'); tune2fs -l "$dev" 2>/dev/null | awk -v d="$dev" -F: '/^Block count/ {b=$2+0} /^Reserved block count/ {r=$2+0} /^Block size/ {s=$2+0} END {if (b) printf "#reserve\t/\t%s\t%d\t%d\t%d\n", d, b, r, s}'; fi
if [ -d /proc/1 ]; then for c in /proc/[0-9]*/cwd; do l=$(readlink "$c" 2>/dev/null) && printf '#cwd\t%s\n' "$l"; done | sort -u
else lsof -a -d cwd -Fn 2>/dev/null | sed -n 's/^n/#cwd	/p' | sort -u; fi
`;

/** loose: repositories on a detached HEAD outside origin's default branch. */
export type GitState = { path: string; repos: number; other: number; dirty: number; unpushed: number; stashes: number; loose: number };
export type Reserve = { mount: string; device: string; blocks: number; reserved: number; blockSize: number };
export type Image = { path: string; bytes: number; apparent: number; mtime: number; siblings: string[] };
export type Probe = { volumes: Volume[]; entries: { path: string; bytes: number; mtime: number }[]; cwds: string[]; git?: GitState[]; reserve?: Reserve[]; images?: Image[]; uses?: string[]; builds?: BuildOutput[] };
export type BuildOutput = { path: string; bytes: number; mtime: number; marker: string };
export function parseProbe(host: string, out: string): Probe {
  const vs: Volume[] = [], entries: Probe["entries"] = [], cwds: string[] = [], git: GitState[] = [], reserve: Reserve[] = [], images: Image[] = [], uses: string[] = [], builds: BuildOutput[] = [];
  for (const line of out.split("\n")) {
    const f = line.split("\t");
    if (f[0] === "#vol" && f.length >= 4) vs.push({ id: f[3], host, mount: f[3], sizeGiB: Math.round((Number(f[1]) / 1048576) * 10) / 10, freeGiB: Math.round((Number(f[2]) / 1048576) * 10) / 10 });
    else if (f[0] === "#cwd" && f[1]) cwds.push(f[1]);
    else if (f[0] === "#git" && f.length >= 8) { const [repos, other, dirty, unpushed, stashes, loose] = f.slice(2, 8).map(Number); if ([repos, other, dirty, unpushed, stashes, loose].every(Number.isFinite)) git.push({ path: f[1], repos, other, dirty, unpushed, stashes, loose }); }
    else if (f[0] === "#img" && f.length >= 5 && /^\d+$/.test(f[1])) images.push({ bytes: Number(f[1]) * 1024, apparent: Number(f[2]) || 0, mtime: Number(f[3]) || 0, path: f[4], siblings: (f[5] ?? "").split(" ").filter(Boolean) });
    else if (f[0] === "#build" && f.length >= 5 && /^\d+$/.test(f[1]) && /^\d+$/.test(f[2]) && BUILD_MARKERS.includes(f[3])) { const path = f.slice(4).join("\t"); if (!builds.some((b) => b.path === path)) builds.push({ path, bytes: Number(f[1]) * 1024, mtime: Number(f[2]), marker: f[3] }); }
    else if (f[0] === "#use" && f[1]) uses.push(f[1]);
    else if (f[0] === "#reserve" && f.length >= 6) reserve.push({ mount: f[1], device: f[2], blocks: Number(f[3]), reserved: Number(f[4]), blockSize: Number(f[5]) });
    else if (f.length >= 3 && /^\d+$/.test(f[0])) entries.push({ bytes: Number(f[0]) * 1024, mtime: Number(f[1]) || 0, path: f.slice(2).join("\t") });
  }
  return { volumes: volumes(host, vs), entries, cwds, git, reserve, images, uses, builds };
}

/** Make one host's consumers from a probe. `git` adds what is known of worktrees on that host (only the Mac for now). */
/** What a folder's Git state says: shipped means no commit outside the remotes and no detached HEAD outside the default
 *  branch; unique work is any change (untracked files count), unpushed commit, stash, detached HEAD outside the default
 *  branch, file outside a repository, or a folder with no repository at all. */
export type GitFacts = { shipped: boolean; uniqueWip: boolean; busy: boolean; idleHours?: number };
export function gitKnown(gs: GitState[]): Map<string, GitFacts> {
  return new Map(gs.map((g) => [g.path, { shipped: g.repos > 0 && g.unpushed === 0 && g.loose === 0,
    uniqueWip: g.repos === 0 || g.other > 0 || g.dirty > 0 || g.unpushed > 0 || g.stashes > 0 || g.loose > 0, busy: false }]));
}

export function consumersOf(host: string, p: Probe, now: number, git: Map<string, GitFacts> = gitKnown(p.git ?? [])): Consumer[] {
  const seen = new Set<string>();
  const all = p.entries.filter((e) => !seen.has(e.path) && (seen.add(e.path), true)), at = new Map(all.map((e) => [e.path, e]));
  // A listed directory with listed children keeps, as "(files)", what lies in it outside them, when that is 64 MiB or more.
  const kids = new Map<string, number>();
  for (const e of all) { const parent = e.path.slice(0, e.path.lastIndexOf("/")); if (at.has(parent)) kids.set(parent, (kids.get(parent) ?? 0) + e.bytes); }
  const rest = [...kids].map(([path, sum]) => ({ ...at.get(path)!, path: `${path}/(files)`, bytes: at.get(path)!.bytes - sum })).filter((e) => e.bytes >= 64 << 20);
  // Marked build output is a consumer of its own; the folders that hold it on the same volume count without it.
  const vol = (path: string) => volumeOf(p.volumes, host, path);
  const builds = (p.builds ?? []).filter((b) => !at.has(b.path) && !(p.builds ?? []).some((o) => o !== b && b.path.startsWith(o.path + "/")));
  const raw = [...all, ...rest].map((e) => ({ ...e, bytes: e.bytes - builds.filter((b) => b.path.startsWith(e.path.replace(/\/\(files\)$/, "") + "/") && vol(b.path) === vol(e.path)).reduce((a, b) => a + b.bytes, 0) })).map((e) => ({ ...e, bytes: Math.max(0, e.bytes) }));
  const inTask = (b: BuildOutput): Consumer => {
    const r = classify(b.path);
    // A process anywhere in the task folder keeps its build output: the build may be about to use it.
    const ups: string[] = []; for (let up = b.path.slice(0, b.path.lastIndexOf("/")); up; up = up.slice(0, up.lastIndexOf("/"))) ups.push(up);
    const task = ups.find(isTaskFolder) ?? ups.find((up) => at.has(up)) ?? ups[0];
    const kind = r.protectedBy ? r.kind : "build" as const;
    const base = { host, volume: vol(b.path), path: b.path, kind, bytes: b.bytes, ageHours: Math.max(0, Math.round((now - b.mtime * 1000) / 3.6e6)), shipped: null, uniqueWip: null,
      liveAgent: p.cwds.some((c) => c === task || c.startsWith(task + "/")), regenerable: !r.protectedBy, protectedBy: r.protectedBy, basis: `${b.marker} build output`, marker: b.marker };
    return { id: `${host}:${b.path}`, ...base, score: score(base), safe: safe(base) };
  };
  return [...builds.map(inTask), ...leaves(raw.map((e) => ({ ...e, host }))).map((e) => {
    const r = classify(e.path), live = p.cwds.some((c) => c === e.path || c.startsWith(e.path + "/"));
    const inside = [...git.entries()].filter(([w]) => w === e.path || w.startsWith(e.path + "/")).map(([, v]) => v);
    const known = inside.length > 0;
    const idle = inside.map((v) => v.idleHours).filter((h): h is number => Number.isFinite(h));
    const ageHours = Math.max(0, Math.round(idle.length ? Math.min(...idle) : (now - e.mtime * 1000) / 3.6e6));
    const base = { host, volume: volumeOf(p.volumes, host, e.path), path: e.path, kind: r.kind, bytes: e.bytes, ageHours,
      shipped: known ? inside.every((v) => v.shipped) : null, liveAgent: live || inside.some((v) => v.busy), uniqueWip: known ? inside.some((v) => v.uniqueWip) : null,
      regenerable: r.regenerable, protectedBy: r.protectedBy, basis: r.basis };
    return { id: `${host}:${e.path}`, ...base, score: score(base), safe: safe(base) };
  })];
}

export type Stash = { repo: string; sha: string; at: number; subject: string; inPushed: boolean };
export type Branch = { repo: string; name: string; at: number; merged: boolean; unpushed: boolean };
/** Stashes and local branches: no bytes of their own, but they keep objects alive and are part of the cleanup order. */
export function refConsumers(host: string, volume: string, now: number, stashes: Stash[], branches: Branch[]): Consumer[] {
  const make = (path: string, kind: Kind, at: number, shipped: boolean, uniqueWip: boolean, basis: string): Consumer => {
    const base = { host, volume, path, kind, bytes: 0, ageHours: Math.max(0, Math.round((now - at * 1000) / 3.6e6)), shipped, liveAgent: false, uniqueWip, regenerable: false, protectedBy: null, basis };
    return { id: `${host}:${path}`, ...base, score: score(base), safe: safe(base) };
  };
  return [...stashes.map((s) => make(`${s.repo}#stash:${s.sha}`, "stash", s.at, s.inPushed, !s.inPushed, s.inPushed ? "stash tree equals a pushed commit" : `stash: ${s.subject.slice(0, 80)}`)),
    // A branch is shipped when merged or when every commit is on origin; deleting the local name loses nothing then.
    ...branches.map((b) => make(`${b.repo}#branch:${b.name}`, "branch", b.at, b.merged || !b.unpushed, b.unpushed && !b.merged,
      b.merged ? "branch merged into origin's default" : b.unpushed ? "branch has commits only here" : "branch pushed to origin, not merged"))];
}

/** What the score command looks at: this Mac, its external SSD (a probe of its own, being slow), gad and the Lab LAN Mac minis. */
export function hosts(): { id: string; host: string; ssh: string | null; probes: string[]; minutes: number }[] {
  const out = [{ id: "mac", host: "mac", ssh: null, probes: PROBES.mac, minutes: 30 }, { id: "extreme", host: "mac", ssh: null, probes: PROBES.extreme, minutes: 120 }, { id: "images", host: "mac", ssh: null, probes: PROBES.macImages, minutes: 20 }, { id: "gad", host: "gad", ssh: "gad@gad", probes: PROBES.gad, minutes: 30 }];
  const file = join(homedir(), ".config/yataverse/fleet-nodes.json");
  if (existsSync(file)) for (const n of JSON.parse(readFileSync(file, "utf8")).nodes ?? []) if (n.enabled !== false && n.sshHost) out.push({ id: n.id, host: n.id, ssh: n.sshHost, probes: PROBES.mini, minutes: 30 });
  return out;
}

/** Volume ids: a host's data volume is the host itself, the Mac's external SSD is "extreme", anything else host:mount.
 *  On macOS /System/Volumes/Data holds /Users through firmlinks, so it takes "/" for matching and the sealed "/" goes. */
export function volumes(host: string, vs: Volume[]): Volume[] {
  const data = vs.find((v) => v.mount === "/System/Volumes/Data");
  const named = vs.filter((v) => !(data && v.mount === "/")).map((v) => {
    const id = v.mount === "/System/Volumes/Data" || v.mount === "/" ? host : v.mount === "/Volumes/Extreme SSD" ? "extreme" : `${host}:${v.mount}`;
    return { ...v, id, mount: v.mount === "/System/Volumes/Data" ? "/" : v.mount };
  });
  // A bind mount (or a container's overlay) of a filesystem already listed shows the same size and free space under it.
  const same = (v: Volume) => named.some((o) => o !== v && o.mount.length < v.mount.length && (o.mount === "/" || v.mount.startsWith(o.mount + "/")) && o.sizeGiB === v.sizeGiB && o.freeGiB === v.freeGiB);
  return named.filter((v) => !same(v) && !/^\/var\/lib\/(docker|containerd)\//.test(v.mount));
}

/** What goes into latest.json: per-volume totals and the consumers that matter most. */
export function summary(s: Snapshot, d: ReturnType<typeof diff>, top = 25) {
  const per = (v: Volume) => { const cs = s.consumers.filter((c) => c.volume === v.id); return { ...v, consumers: cs.length, safeBytes: cs.filter((c) => c.safe).reduce((a, c) => a + c.bytes, 0), protectedBytes: cs.filter((c) => c.protectedBy).reduce((a, c) => a + c.bytes, 0) }; };
  return { at: s.at, hosts: s.hosts, volumes: s.volumes.map(per), top: [...s.consumers].filter((c) => c.score > 0).sort((a, b) => b.score - a.score || b.bytes - a.bytes).slice(0, top),
    decisions: s.consumers.filter((c) => c.decision && (c.decision.action === "remove" || c.bytes >= 10 * GiB)).sort((a, b) => b.bytes - a.bytes).slice(0, top * 2)
      .map((c) => ({ id: c.id, bytes: c.bytes, kind: c.kind, zone: c.zone, ageHours: c.ageHours, ...c.decision, inventory: inventoryDecision(c.decision!.action) })),
    zones: Object.entries(s.consumers.reduce((a, c) => { const z = c.zone ?? zoneOf(c); a[`${c.host}|${z}`] = (a[`${c.host}|${z}`] ?? 0) + c.bytes; return a; }, {} as Record<string, number>)).map(([k, bytes]) => ({ host: k.split("|")[0], zone: k.split("|")[1], bytes })).sort((a, b) => b.bytes - a.bytes),
    volumeDecisions: s.volumeDecisions ?? [], imageDecisions: s.imageDecisions ?? [],
    largestProtected: [...s.consumers].filter((c) => c.protectedBy).sort((a, b) => b.bytes - a.bytes).slice(0, top).map((c) => ({ id: c.id, bytes: c.bytes, kind: c.kind, protectedBy: c.protectedBy })),
    diff: { from: d.from, to: d.to, hours: d.hours, volumes: d.volumes, writers: d.writers.slice(0, top), growth: d.growth.slice(0, top) } };
}
