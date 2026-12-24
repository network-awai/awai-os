# Back-fill of the 7735HS fleet ledger (AWAI-4331)

`backfill.jsonl` holds the seven records of 2026-12-07 that the fleet ledger still lacks: three owner signings with
their EFI artifacts, and the factory image of RC 1796450117. Each line was written by `fleet-ops.mts` (`record-artifact`,
`record-signing`, `record-image`) into an empty history, so the ontology's rules accepted it.

| Value in the issue | Full SHA-256 | Taken from |
| --- | --- | --- |
| `fa58f262` | `fa58f262cea4f52829cc1ccda1929aec2b774bcbe22fe00d963b130b90982645` | the signed GBL on `gad` |
| `fc5651ce` | `fc5651cec13336e9a910677864a8f1bd25e7583b686564327efaf3ae5a34f331` | the first signed installer on `gad` |
| `fcaed594` | `fcaed5948e6b7a290098fd99bad274267c1a73e54a450e8ca38f99e63a275d24` | the second signed installer on `gad` |
| `912fcca0` | `912fcca0d1be07738e9d46d65f0c41f74520b7178b97f4b37492abfb7fdde221` | `7735hs-fleet-1.json` and the `.sha256` file on `gad` |
| `da85ce32` | `da85ce32e7e07093dfc92be9e916a8a3b73f1020fb329804a1c0894fac0bc158` | the same two |

- Every signed and unsigned hash matches both ends of its row in `uefi-keys/README.md`.
- The unsigned GBL file is gone. Its hash `adf5094b…288a` was computed from the signed file with the signature and the
  checksum removed.
- `signedAt` is the modification time of the signed file, not a time from 1Password.
- **Not loaded yet:** the live ledger is `~/github/workspaces/claude/awai-fleet-ops/history`. Load the records by running
  the same commands with `AWAI_FLEET_HISTORY` set to it, not by appending the lines.

The live ledger already held both units, 17 boot observations of virtual machines and 25 finished operations on
2026-12-24.
