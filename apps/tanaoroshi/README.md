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

## Limits

- It deletes nothing. `record` adds the user's own words to `notes.jsonl`.
- The collector cannot see what happened to a file before the first scan unless some record of it remains.
- Commands, prompts and outputs are never stored; URLs lose their credentials and query.
- The browser page is a pilot for this machine. There is no Tauri package yet.
