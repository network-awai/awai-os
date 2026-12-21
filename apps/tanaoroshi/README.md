# Tanaoroshi (棚卸)

Says where every file and directory on a disk came from, and shows the evidence. AWAI-4392.

| Part | What it does |
| --- | --- |
| `collector/tanaoroshi_scan.py` | Reads one volume and writes a SQLite ledger: every entry, the evidence of its origin, and the changes between two scans |
| `collector/session_traces.py` | Lists which agent session touched which path (path, time and session id only) |
| `collector/scan-gad-ssd.sh` | Mounts gad's 2 TB SSD and the disk images on it read-only, scans each, unmounts all |
| `src/tanaoroshi/domain.cljc` | The grading rule, compiled to `src/domain.js` (`node scripts/domain.mts`) |
| `operations/tanaoroshi.mts` | volumes, list, why, find, gaps, history, record: used by the Itonami MCP app and the local page |
| `src/index.html`, `app.js` | The one screen, the same in MCP Apps and in a browser |

```sh
python3 test/test_scan.py && node --test test/*.test.mts
node scripts/serve.mts                          # http://127.0.0.1:8792/, reads $TANAOROSHI_HOME/ledger/*.db
python3 collector/tanaoroshi_scan.py scan --root / --volume gad:/ --host gad --out gad-root.db
python3 collector/session_traces.py --prefix /home/gad/ > traces.jsonl
python3 collector/tanaoroshi_scan.py traces --db gad-root.db --in traces.jsonl
python3 collector/tanaoroshi_scan.py diff --old last.db --new gad-root.db
```

## How an origin is graded

| Grade | Shown as | Evidence |
| --- | --- | --- |
| 4 | 記録あり | A record names this path: package list, git index, ninja log, model cache, or a session that made it within 6 hours of its birth time |
| 3 | 関連の記録 | A log or a session names this path, which does not prove who made it |
| 2 | 親から判明 | An ancestor directory is graded 3 or 4 |
| 1 | 名前から推定 | Only the naming rule of the directory or the file |
| 0 | 不明 | Nothing found |

An unknown origin stays unknown. A list of files (an inventory, a checksum sweep) is not evidence of origin. A command that touched a
directory says nothing about its contents, unless it made a task directory.

## Supervisor (AWAI-4393)

Keeps worktrees (Mac and gad together) at 20 on average and 30 at most, and each internal disk above 30 GiB free, 50 on average and 300 ideally (owner 2026-12-18).

| Part | What it does |
| --- | --- |
| `src/tanaoroshi/control.cljc` | The rule: reads measurements, names one constraint, orders the work |
| `supervisor/supervisor.mts` | `measure`, `collect --apply`, which removes what the worktree collection rule allows, and `finish <path> [--execute]` (finishWorktree for one worktree) |
| `supervisor/consumers.mts` | `score` and `diff`: every disk consumer on every host (the Mac and its external SSD, gad, the Lab LAN Mac minis), a cleanup score, and the growth since the last score |
| `supervisor/placement.mts` | Where folders belong (`FOLDER_ZONES`), `classify`, `report` (counts per host and zone, migrate candidates; moves nothing) and `create` (createWorktree: VALIDATE_ONLY, `--execute` for VALIDATE_AND_EXECUTE) |
| `supervisor/ontology.mts` | The OSDK types and actions for what they record, and the create-worktree and finish-worktree actions; `node scripts/ontology.mts [--check]` compiles it |
| `skills/worktree-finish/` | The worker: commit, push, PR, merge |
| `bot/` | The supervising bot's profile, and the launch agent that measures and collects every 30 minutes, and waits while the Mac is busy; a second agent, every 2 minutes, reads what the CPU, memory, disk, network and energy go to (`collector/activity.py`, the counters behind Activity Monitor) and moves headless Chrome that draws on the CPU to the low-power cores (undo: `supervisor.mts cpu --release`, after unloading it) |

Placement (Bot item 1334): new task worktrees go only to `~/github/wt/<agent>/<task>` on a Mac (and a Lab LAN Mac mini) and to
`/home/gad/github/workspaces/<agent>/<task>` on gad, through `placement.mts create`. Evidence goes to
`~/github/workspaces/worktree-evidence/<repo>/<task>`. `~/orca/workspaces` and `/home/gad/workspaces` are legacy zones: reported as
migrate candidates, never a target. gad's source trees such as `/home/gad/awai-desktop-e0b6e768` are protected and stay.

`collect` removes a worktree only if it is clean (untracked files count), its code is shipped, nothing has used it for 6 hours, no
process names it, no ignored file would be lost and no key material is left. Shipped means its HEAD is a merged PR's head, is the exact pushed head of a closed PR with no PR open, or is in
the default branch, or, since the owner's decision of 2026-12-18, it is on a branch whose every commit is on origin: a PR need not be
merged, and no second copy (B2) is made. If only evidence is left (`.agent-output/`), that moves to
`~/github/workspaces/worktree-evidence/` with checksums first. Paths in `supervisor/keep.txt` under `TANAOROSHI_HOME` are never removed.

`score` looks at each host over SSH (gad, and the nodes in `~/.config/yataverse/fleet-nodes.json`) with one read-only probe: `df`, `du -x`
to a fixed depth under fixed roots, and the working directory of every process. A consumer is a directory, a stash or a local branch.
Its score (0 to 100) is 0 when a rule protects it (evidence, VM disks, models, CAS blocks, sessions, databases, user files, system),
when a process runs inside it, or when it holds work that is only here; otherwise size, age, shipped state and regenerability add up.
Anything neither regenerable nor known to be clean stays at 30 or less. `safe` is the removal rule: regenerable cache or build output,
or a worktree, stash or branch that is shipped (merged or pushed), clean and idle 48 hours. `diff` names writers: 1 GiB an hour or more, or new and 1 GiB.
The full snapshot is `consumers.json` (the one before, `consumers.prev.json`) and a summary goes into `latest.json` as `consumers`.
`score` removes nothing.

The profile makes Tanaoroshi an Itonami dapp, which also calls for a wallet and a DID. It has neither yet, and grants itself nothing.

## Limits

- The inventory deletes nothing. `record` adds the user's own words to `notes.jsonl`.
- The collector cannot see what happened to a file before the first scan unless some record of it remains.
- Commands, prompts and outputs are never stored; URLs lose their credentials and query.
- The browser page is a pilot for this machine. There is no Tauri package yet.
