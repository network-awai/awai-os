---
name: disk-consumers
description: Find what takes and what is eating disk space on the Mac (internal and Extreme SSD), gad and the Lab LAN Mac minis, with Tanaoroshi's score and diff, and remove only what the removal rule calls safe. Use when a disk is low, when free space keeps falling, or before worktree-finish to choose what to clean first.
---

# disk-consumers

Issue AWAI-4393. Node is `/opt/homebrew/opt/node@24/bin/node`. Run from `apps/tanaoroshi` of an up-to-date awai-os checkout.

## Where things belong

Every consumer carries a `zone` from the placement rules (`supervisor/placement.mts` `FOLDER_ZONES`, the same rules the worktree-finish skill lists). Task worktrees go to `~/github/wt/<agent>/<task>` on a Mac and to `/home/gad/github/workspaces/<agent>/<task>` on gad; VM images and build output belong inside the owning task folder, not at a host root; evidence goes to `~/github/workspaces/worktree-evidence/<repo>/<task>`. `~/orca/workspaces` and `/home/gad/workspaces` are legacy zones and `/home/gad/awai-desktop-*` is protected. `node supervisor/placement.mts classify <host> <path> [kind]` says the zone and verdict of one path, and `node supervisor/placement.mts report` the migrate candidates. The operations `placement`, `shipPlan`, `shipState`, `cleanupPlan`, `classify-consumer` and `decide-consumer` (`operations/tanaoroshi.mts`) give the same answers to the Itonami app; use them, not a script of your own. Create, push, open a PR for and finish worktrees only through `create-worktree`, `push-worktree-branch`, `open-worktree-pr` and `finish-worktree`/`collect`; never run `git push`, `gh pr create` or `gh pr merge` by hand.

## Targets

Each internal disk should have 300 GiB free; that is the ideal (owner decision 2026-12-18, Bot item 1324). 30 GiB free is the hard floor: at 30 GiB or less, cleanup comes before all other work. Under 300 GiB, the rule may remove old, large build output. The levels are in `src/tanaoroshi/control.cljc`.

## Run

- `node supervisor/supervisor.mts score` looks at every host (about 10 minutes, mostly the Mac's `du`). `--host gad,jacob` looks at a few; the rest of the last snapshot stays.
- `node supervisor/supervisor.mts diff` compares the last two snapshots again without looking.
- Run `score` twice, at least 30 minutes apart, before you say who is writing. One snapshot shows sizes but no growth.

Both print JSON. The full snapshot is `~/Library/Application Support/network.itonami.tanaoroshi/supervisor/consumers.json`, and `latest.json` keeps a summary under `consumers`.

## Read

- `volumes`: free GiB per volume, `safeGiB` (what the rule allows) and `protectedGiB` (what a rule keeps). A host with `reachable: false` was not seen. Record it and move on.
- `top`: highest score first. The score runs from 0 to 100 and only orders the list. Remove only what has `safe: true`.
- `writers`: grew 1 GiB an hour or more, or is new with 1 GiB or more. List a writer with its process before you stop anything, and never stop a job without asking.
- `largestProtected`: big things nobody may remove under this skill. Each one names its rule. Report them with their size and leave them.

## Decide

`node supervisor/supervisor.mts decide` prints the decision rule's verdict on each consumer (`consumers.mts` `decide`). Add `--apply` to carry out the removals it allows. It is closed on missing data, so whatever is not shown removable stays. Build output (`out`, `target`, `node_modules`, ...) goes after 72 hours idle, or after 14 days when it is 10 GiB or more and its volume is under 300 GiB free. One application's `~/Library/Caches` folder goes after 24 hours. On gad, build output inside a task folder is judged apart from the folder, with the same idle limits. It is known by the file its build tool wrote there (AOSP `soong/` and `.module_paths`, Cargo, CMake, `node_modules`), and a process anywhere in the task folder keeps it. The task folder's sources, results and logs stay. Each removal is checked again on its host first. The folder must still exist, and nothing in it may have been written within the idle window. No filesystem may be mounted on or under it. No file of 1 MiB or more may have another hard link. No process may have a file or working directory in it. This includes a bind mount of it under another name. For a folder inside an image file (loop device), the freed blocks are given back with `fstrim`, and `freedBytes` is what the volume holding the image gained. If the host cannot list its mounts or open files (no mount table, no `lsof`), the folder stays. `du` counts a hard-linked file once in every folder that holds it, so `bytes` is not what a removal frees. On gad, removing an AOSP `out/` that `du` put at 40 GiB freed about 2.6 GiB. Each outcome in `decisions.jsonl` therefore records `freedBytes`, the volume's free space after the removal minus before (from `df`). It also records `linkedBytes`, the smaller hard-linked files that stay with their other names. Report `freedBytes`, not `bytes`, as space gained. Worktrees, stashes and branches are only named; `collect` removes them.

## Remove by hand (safe: true only), in this order

1. Worktrees, stashes and branches: `node supervisor/supervisor.mts collect --apply`, then the worktree-finish skill. Use `cleanupPlan` to see which finished worktrees `finish-worktree` may consider; the supervisor refreshes facts before each removal. Never prune metadata of a worktree on a volume that is not mounted.
2. Regenerable caches and build output: `pnpm store prune`, `brew cleanup`, `npm cache clean --force`, `nix-collect-garbage` (without `-d`), `docker builder prune -f`, Xcode DerivedData, and `~/Library/Caches` of apps that are not running.
3. `~/.gitlibs/libs/<lib>/<sha>`: first check that every commit is in its mirror (`git -C <gitdir without /worktrees/...> cat-file -e <sha>^{commit}`), that no process has it open, and that `git status` is clean. Then remove it, run `git worktree prune` in each mirror, and delete the `.cpcache` folders that name it.

A folder whose parent a service, timer or cron job names is kept: a oneshot service has no process between two runs. Look at a directory before you delete it. If the rule and what you see disagree, leave it and say so.

## Pushed code is shipped: release the local copy

The owner decided on 2026-12-18 (Bot item 1324) that code pushed to GitHub may be released locally. Its PR does not have to be merged first, and no second copy (B2 or anywhere else) is needed. Do not upload to or read from B2 for this.

A worktree is shipped when its HEAD is in origin's default branch or is a merged PR's head. It is also shipped when it is on a branch and every commit of HEAD is on origin (`git rev-list --count HEAD --not --remotes=origin` is 0). Shipped alone does not release it. `collect` removes it only when all of the following hold:

- Nothing is uncommitted. Untracked files count as uncommitted, except `node_modules`, `__pycache__`, `.wrangler`, `.pytest_cache`, `.DS_Store` and `*.pyc`.
- No ignored file is left.
- No key material is left. This covers keystores, `.p12`, `.key`, `id_*`, `.env*` and `*secret*`.
- No process runs in it, it is not locked, Git's data is readable, and it has been idle for 6 hours. Its state is checked again just before removal.

The local branch name then goes too; the branch and any open PR stay on GitHub. A detached HEAD outside the default branch is not shipped, even when its commit happens to be on origin. Neither is an unreadable Git state.

Evidence (`.agent-output/`) is never deleted. When it is all that is left in a shipped worktree, `collect` moves it to `~/github/workspaces/worktree-evidence/` with SHA-256 sums checked after the move, then removes the worktree. Key material and unreadable files stay where they are.

On the other hosts the probe calls a folder shipped only when every repository in it has no commit outside the remotes and no detached HEAD outside the default branch. It must also have no change (untracked files count), no stash and no file outside a repository. Anything else is unique work: push it through `push-worktree-branch`, or keep it.

## Never

Unpushed commits, uncommitted or untracked work, key material, evidence (`.agent-output/`), VM images and disks (Lima, Cuttlefish, AVD), model weights, Yataverse CAS blocks and archive catalogs, sessions and agent settings, databases, credentials, user documents, the only copy of anything, a worktree or folder with a running process, the worker slots in gad's `/dev/shm`, Murakumo, Splash or DFlash2 inference and their models, port 8788, `~/.Trash` (never empty or clean it), the hard-protected live directories `~/github/workspaces/claude/awai-sign-publish-audit`, `~/github/workspaces/claude/awai-signing-ledger`, `~/github/workspaces/claude/awai-fleet-ops`, `~/.local/state/awai-fleet-ops` (on gad) and `~/github/workspaces/claude/awai-comet-kvm-pilot`, or `/Volumes/261201` on jacob (TCC). Never force-push, never `git worktree remove --force`, and never drop a stash another session made unless `safe` shows its tree is in a pushed commit.

## Batched GitHub GraphQL triage and the simple 2-branch rule (2026-12-21)

Evaluate every workspace in one pass with `node supervisor/supervisor.mts graphql-audit`, not folder by folder. `supervisor/github-graphql.mts` groups candidates by `owner/repo` (owned orgs only: `cloud-itonami`, `network-awai`, `kotoba-lang`, `com-junkawasaki`; `kotoba-lang/hikari-baito-ludo`, GFTD and mithril excluded) and issues aliased `gh api graphql` queries in chunks of at most 40: default branch tip, branch ref tip, the local HEAD object, branch pull requests, and pull requests associated with the HEAD commit (detached or renamed branch). A GraphQL error or partial row is `unknown`, never safe.

- **Merged -> delete.** `MERGED_CLEAN`, `PUSHED_CLEAN` and `MERGED_OR_PUSHED_IGNORED_OR_BUILD_ONLY` worktrees that are idle (no live worker in `orca bot work list`, no `lsof` open handle, not locked) with no key material or `.age` file and no unique unpushed source are removed through `collect`/`finish-worktree`. Remote `jacob` workspaces and `/Volumes/Extreme SSD` are reported separately and never deleted here.
- **Unpushed or unsaved -> commit, push, then delete.** `UNPUSHED_OR_MISSING_ON_GITHUB` and `MERGED_OR_PUSHED_DIRTY_UNIQUE` worktrees that are idle are committed on their feature branch (never the default branch, never force-push) and pushed only through push-worktree-branch (ship.mts push --execute) `node supervisor/ship.mts push <path> --execute --head <head>`, verified on GitHub, and only then released locally. Never commit keys, secrets, `.env*`, `.p12`, `.key`, `id_*`, `.age` files, signed images, build output (`target/`, `node_modules/`, `.rlib`/`.a`/`.o`/`.rmeta`/`.so`), `.agent-output/`, or any file over 10 MiB. A dirty worktree holding any of those, or running in another session, is left untouched and listed as held with the exact reason.
- **Everything else protects.** `KEY_OR_ENCRYPTED_OR_ACTIVE` and `GRAPHQL_UNKNOWN_OR_EXTERNAL` never delete and never commit-push. The same batch lookup applies to `~/github/workspaces/worktree-evidence/*` through `evidence-audit`/`evidence-clean`: regenerable output, exact duplicates and idle superseded fixtures go behind SHA-256 tombstones in `evidence-decisions.jsonl`; small unique audit records stay.

## Evidence ontology (AWAI-4393)

- `node supervisor/supervisor.mts evidence-audit [--root <path> ...]` is `VALIDATE_ONLY`: it walks `~/github/workspaces/worktree-evidence` and `~/github/workspaces/workspace-cleanup/archive` with Node `fs` (`st_blocks * 512` physical bytes, never logical sparse size), classes every entry (`audit-evidence`, `build-output`, `vm-fixture-image`, `package-artifact`, `model-weight`, `encrypted-archive`, `key-material`, `unknown`), hashes only same-size dedup candidates inside a bounded budget, and writes the sanitized catalog to `evidence-ontology-<date>.json` beside `latest.json`.
- `node supervisor/supervisor.mts evidence-clean --apply [--max-gib N]` is `VALIDATE_AND_EXECUTE`: it removes only regenerable build output, exact SHA-256 duplicates (canonical copy kept) and idle superseded fixtures. Before every unlink it writes a tombstone to `evidence-decisions.jsonl` (`path`, `artifactClass`, `sha256`, `physicalBytes`, `logicalBytes`, `canonicalPath`, `reason`, `at`) and re-verifies live: still exists, no mount on or under it, no open handle (`lsof`), no key material or `.age`/`.enc`/`.gpg` in its subtree, not tracked in git. Freed space is the `df` delta per file, never `du` and never sparse logical size.
- `collect` no longer archives regenerable output: `target/`, `node_modules/`, `__pycache__/`, `.pytest_cache/`, `.wrangler/`, `superseded-build-inputs/` and compiler suffixes (`.rlib`, `.a`, `.o`, `.rmeta`, `.so`, `.dylib`) are skipped at move time, and an exact duplicate of held evidence is recorded in `SHA256SUMS` as a reference instead of a second copy. Audit receipts (`SHA256SUMS`, `SOURCE.txt`, `.json`, `.log`, `.md`) always move and are never removed by `evidence-clean`.
- The disposal policy and its weights are the recorded `DesignDecision` `awai-4393-evidence-disposal` (`design-default@2026-12-18.2`, canonical weights, evidence-backed scores, inputs digest) in `supervisor/evidence-ontology.mts`. A tie or a missing score is an owner gate. The score grants no authority: `requiresOwner` comes from `classifyGate`, and `/Volumes/Extreme SSD` deletions stay read-only (Decision #511).
- Run `evidence-audit` first and read the catalog before any `--apply`. The Mac probe also lists `worktree-evidence/*` and `workspace-cleanup/archive/*` at depth 0, so `score` reports their physical bytes as consumers instead of hiding them inside the workspace bucket.
