# Rehearsal build 1796450902 outputs removed from gad (item 1341, 2026-12-19)

This adds to [rehearsal-signing-1341.md](rehearsal-signing-1341.md). Test builds are deleted once their tests are
done. The rehearsal tree and target-files zip were removed from gad's scratch disk with the build-ops
`remove-build-output` Action (PR #1284). Each removal ran VALIDATE_ONLY first, then VALIDATE_AND_EXECUTE with its
receipt. The approval reference is `orca:task_88093e4818d0`. Journal lines are in
`build-ops-actions-rehearsal-cleanup-1341.jsonl` (build-ops history, unchanged).

| run | removed | produced by | check | bytes freed | receipt |
| --- | --- | --- | --- | --- | --- |
| osdk-1341-rm-zip-902 | `scratch/osdk-1336/target-files-1796450902-rehearsal.zip` | osdk-1341-pack-902 | SHA-256 `eb09f316ab0496d0ab2c40e86322a02864d631a906b4653beae4ed9be0b74f89` matched before removal | 3468887992 | `881d1bc2…` |
| osdk-1341-rm-tree-902 | `scratch/osdk-1336/tree-rehearsal-902` | osdk-1341-stage-tf-902 | target-files tree, no mount at or under it | 5472879837 | `5cb1d2f1…` |

What remains is the record: the receipts and digests in rehearsal-signing-1341.md, the signed vbmeta SHA-256
`f1e495e4…`, and signing ledger line 96. No ledger line was changed.
