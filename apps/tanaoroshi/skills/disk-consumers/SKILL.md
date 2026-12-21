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

`node supervisor/supervisor.mts decide` prints the decision rule's verdict on each consumer (`consumers.mts` `decide`). Add `--apply` to carry out the removals it allows. It is closed on missing data, so whatever is not shown removable stays. Build output (`out`, `target`, `node_modules`, ...) goes after 72 hours idle, or after 14 days when it is 10 GiB or more and its volume is under 300 GiB free. One application's `~/Library/Caches` folder goes after 24 hours. Each removal is checked again on its host first. The folder must still exist, and nothing in it may have been written within the idle window. No filesystem may be mounted on or under it. No file of 1 MiB or more may have another hard link. No process may have a file or working directory in it. If the host cannot list its mounts or open files (no mount table, no `lsof`), the folder stays. `du` counts a hard-linked file once in every folder that holds it, so `bytes` is not what a removal frees. On gad, removing an AOSP `out/` that `du` put at 40 GiB freed about 2.6 GiB. Each outcome in `decisions.jsonl` therefore records `freedBytes`, the volume's free space after the removal minus before (from `df`). It also records `linkedBytes`, the smaller hard-linked files that stay with their other names. Report `freedBytes`, not `bytes`, as space gained. Worktrees, stashes and branches are only named; `collect` removes them.

## Remove by hand (safe: true only), in this order

1. Worktrees, stashes and branches: `node supervisor/supervisor.mts collect --apply`, then the worktree-finish skill. Use `cleanupPlan` to see which finished worktrees `finish-worktree` may consider; the supervisor refreshes facts before each removal. Never prune metadata of a worktree on a volume that is not mounted.
2. Regenerable caches and build output: `pnpm store prune`, `brew cleanup`, `npm cache clean --force`, `nix-collect-garbage` (without `-d`), `docker builder prune -f`, Xcode DerivedData, and `~/Library/Caches` of apps that are not running.
3. `~/.gitlibs/libs/<lib>/<sha>`: first check that every commit is in its mirror (`git -C <gitdir without /worktrees/...> cat-file -e <sha>^{commit}`), that no process has it open, and that `git status` is clean. Then remove it, run `git worktree prune` in each mirror, and delete the `.cpcache` folders that name it.

Look at a directory before you delete it. If the rule and what you see disagree, leave it and say so.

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

Unpushed commits, uncommitted or untracked work, key material, evidence (`.agent-output/`), VM images and disks (Lima, Cuttlefish, AVD), model weights, Yataverse CAS blocks and archive catalogs, sessions and agent settings, databases, credentials, user documents, the only copy of anything, a worktree or folder with a running process, the worker slots in gad's `/dev/shm`, Murakumo, Splash or DFlash2 inference and their models, port 8788, or `/Volumes/261201` on jacob (TCC). Never force-push, never `git worktree remove --force`, and never drop a stash another session made unless `safe` shows its tree is in a pushed commit.
