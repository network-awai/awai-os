# Fleet and bootloader operations as OSDK actions

`ontology.mts` defines the `awai-7735hs-fleet` ontology with `@osdk/maker`: fleet units, EFI artifacts and their signing ledger, factory images, fleet operations with guarded state transitions, install steps and boot observations. `fleet-ops.mts` is its executor. Every change it makes goes through one of the ontology's actions.

```bash
pnpm install
pnpm compile                      # ontology.mts -> ontology.json
ONTOLOGY_OSDK_MODE=off pnpm test
```

## How a change is made

1. `fleet-ops.mts` checks the action locally: primary keys, argument patterns, the operation state machine (`planned → admitted → running → done|failed`, `refused`), sequence numbers.
2. It appends the action to the local journal (`--history DIR` or `AWAI_FLEET_HISTORY`). The journal is authoritative, as in the bot-execution gate.
3. When `YATAVERSE_OSDK_URL` is set, it applies the same action to the Yataverse loopback OSDK server with the official `@osdk/client` (`osdk-client.mts`, a copy of the shared bot-execution client: loopback only, token from the environment or the Keychain). The server applies the same validation rules. A rejection makes the exit code 4 and is never written back into the journal.

`run` executes a planned operation:

- It asks the bot-execution gate for an admission (`--gate PATH/gate.mts` or `AWAI_FLEET_GATE`). The actor is the worker `fleet-ops`, the authority basis is the `--approval` reference, and the target is the local journal, because the gate judges local folders.
- It moves the operation to `admitted` with the gate admission and the approval reference, then to `running`.
- It runs a fixed Python program on the factory host over ssh (`AWAI_FLEET_HOST`, default `gad`), with arguments validated on both sides.
- It finishes in `done` or `failed`, with the SHA-256 of the evidence and the gate receipt.
- A gate refusal moves the operation to `refused` before anything touches the host.

| kind | what runs on the factory host |
| --- | --- |
| `arm-pxe-install` | rewrites the unit's existing PXE hosts line to `<mac>,set:installrc,<address>`, keeps a `.bak-*` copy, sends SIGHUP to the fleet dnsmasq (found by its exact command line) |
| `disarm-pxe` | the same line becomes `<mac>,ignore` |
| `approve-wipe` | adds a wipe approval only when the fleet server's own probe of the unit read exactly the given disk GUID |
| `sync-install-steps` | read only: copies the unit's fleet-server events as `FleetInstallStep` rows, once each |
| `vm-boot-test` | runs `../vm-gbl-bootorder.sh` in a transient systemd unit and records one `BootObservation` per boot |

## Signing stays outside

Signing is not an operation. `sign-efi.py` signs under the owner's 1Password approval, as before. `record-signing` then records the signed hash, the key and an approval reference. It refuses `op://` paths, so vault paths never enter the ledger.

## Why actions record and do not trigger

The resident Yataverse server has one bearer token and no users. Its acceptance rule (AWAI-4003) allows only shared data and previews without side effects there. So the OSDK actions record what was decided and observed, and the executor runs the operation locally under the gate. Running operations from the server itself needs a server with per-user authorization, which is an owner decision.
