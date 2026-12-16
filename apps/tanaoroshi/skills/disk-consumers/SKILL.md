---
name: disk-consumers
description: Find what takes and what is eating disk space on the Mac (internal and Extreme SSD), gad and the Lab LAN Mac minis, with Tanaoroshi's score and diff, and remove only what the removal rule calls safe. Use when a disk is low, when free space keeps falling, or before worktree-finish to choose what to clean first.
---

# disk-consumers

Issue AWAI-4393. Node is `/opt/homebrew/opt/node@24/bin/node`. Run from `apps/tanaoroshi` of an up-to-date awai-os checkout.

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

`node supervisor/supervisor.mts decide` prints the decision rule's verdict on each consumer (`consumers.mts` `decide`). Add `--apply` to carry out the removals it allows. It is closed on missing data, so whatever is not shown removable stays. Build output (`out`, `target`, `node_modules`, ...) goes after 72 hours idle, or after 14 days when it is 10 GiB or more and its volume is under 100 GiB free. One application's `~/Library/Caches` folder goes after 24 hours. Each removal is checked again on its host first: the folder exists, nothing was written in it within the idle window, no file of 1 MiB or more has another hard link, and no process has a file in it. `du` counts a hard-linked file once in every folder that holds it. On gad, removing an AOSP `out/` that `du` put at 40 GiB freed about 2.6 GiB. Verdicts and outcomes go to `decisions.jsonl`. Worktrees, stashes and branches are only named; `collect` removes them.

## Remove by hand (safe: true only), in this order

1. Worktrees, stashes and branches: `node supervisor/supervisor.mts collect --apply`, then the worktree-finish skill. Run `git fetch --prune` and a dry run of `git worktree prune` first. Never prune metadata of a worktree on a volume that is not mounted.
2. Regenerable caches and build output: `pnpm store prune`, `brew cleanup`, `npm cache clean --force`, `nix-collect-garbage` (without `-d`), `docker builder prune -f`, Xcode DerivedData, and `~/Library/Caches` of apps that are not running.
3. `~/.gitlibs/libs/<lib>/<sha>`: first check that every commit is in its mirror (`git -C <gitdir without /worktrees/...> cat-file -e <sha>^{commit}`), that no process has it open, and that `git status` is clean. Then remove it, run `git worktree prune` in each mirror, and delete the `.cpcache` folders that name it.

Look at a directory before you delete it. If the rule and what you see disagree, leave it and say so.

## Evidence of merged work: second copy in B2, then release

Evidence (`.agent-output/`) is never deleted while it is the only copy. When its issue's PR is merged, `node supervisor/offload.mts upload <dir> --label NAME --issue KEY --pr URL` copies every file to the owned Backblaze B2 evidence bucket `workspace-cleanup-evidence` (never R2) as `cas/sha256/<aa>/<sha256>`, reads each object's SHA-1 and SHA-256 back, and uploads a manifest `manifests/NAME.tsv` that it downloads and compares byte for byte. Key material (by name: keystores, `.p12`, `.key`, `id_*`, `.env*`, `*secret*`; or by content: a PEM private-key block) and unreadable files are held: they never leave the host and are never deleted. The result is the `EvidenceSecondCopy` object in `latest.json` under `secondCopies`. `release` then deletes only files whose object verified and that have not changed since (size and mtime), and it refuses to run if any upload or the manifest read-back failed. Unmerged or closed-unmerged work: keep.

## Never

Evidence (`.agent-output/`), VM images and disks (Lima, Cuttlefish, AVD), model weights, Yataverse CAS blocks and archive catalogs, sessions and agent settings, databases, credentials, user documents, the only copy of anything, a worktree or folder with a running process, the worker slots in gad's `/dev/shm`, Murakumo, Splash or DFlash2 inference and their models, port 8788, or `/Volumes/261201` on jacob (TCC). Never force-push, never `git worktree remove --force`, and never drop a stash another session made unless `safe` shows its tree is in a pushed commit.
