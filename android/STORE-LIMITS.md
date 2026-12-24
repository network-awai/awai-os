# Store limits and download states

AWAI-4156. Applies to `online-pins.json` (what a Store build may download), the signed catalogue, and the messages the
Store shows when a download does not happen.

## One source for the limits (STORE-PIN-01, 02)

`store-limits.json` holds the numbers. `build.py` and `online-csp.mts` read it. Java and the browser module keep the
same numbers as constants, because they run without that file; `tests/store-limits.test.mts` fails when one differs.
No other file writes a limit by hand.

| Limit | Value |
|---|---|
| Pinned apps | 64 |
| `online-pins.json` | 32,768 bytes |
| Signed catalogue | 131,072 bytes |
| Catalogue signature (base64) | 8,192 characters |
| One APK | 64 MiB |

The build validates the pins with the rules of the device (`validate_online_pins_bytes`) and stops before it makes an
APK that the device would refuse. To change a limit, change the file and the two sets of constants in one commit. A
Store already installed keeps its old limit, so publish the new Store before a catalogue that needs it.

## Three states, not one (STORE-PIN-04, HOST-ERR-01, 02)

| `onlineState()` | Meaning | What the Store shows |
|---|---|---|
| `ready` | The pins passed every check. | The download button. |
| `offline` | This build has no pins: `{"state":"offline"}`. Older builds wrote `null`; it reads the same. | No download button. |
| `invalid` | There are pins and they were refused. Nothing can be downloaded. | A notice in place of the button. |

The host logs why pins were refused (`AwaiStore: online pins rejected: SecurityException: pins-apps-count`). The log and
the state never contain a URL or the text of an unknown exception.

WebView reports a request the host refused and a network that is down with the same `Failed to fetch`. The Store
therefore decides the reason from the host's state first:

| Code | When |
|---|---|
| `pins-invalid` | the host's state is `invalid` |
| `offline-build` | the host's state is `offline` |
| `refused` | the person cancelled |
| `network` | the state is `ready` and the request failed |
| `content` | the bytes arrived and a check failed: signature, size, digest, expiry, older revision. The error keeps its own words, and a refusal by the host keeps its code (`refused:catalog-rollback`). |

## Checks (HOST-ERR-03)

- Limits, offline state and reasons: `node --test android/tests/store-limits.test.mts` (in CI).
- 0, 64 and 65 apps, 32,768 and 32,769 bytes, malformed documents, and the three states: `bash android/tests/online-pins.sh`.
- The build refuses what the device refuses: `python3 -I android/tests/online-pins-build.py`.
- Before a Store with more apps is published: open it on an API 35 emulator or a device with the real pins, load the
  catalogue, turn the network off, restart. The 17-app run of 2026-11-27 is recorded in AWAI-3729.

## Beyond 64 apps (STORE-PIN-03, phase B; not built)

At today's size per entry the first limit reached is the 64 pinned apps, then 32 KiB of pins, then 128 KiB of
catalogue. Raising the numbers does not reach 1,000 apps: every start would read and verify the whole list. The
replacement is an index with parts:

1. **Index.** One signed file: revision, expiry, and for each part its number, SHA-256, byte size and first app id.
   Apps are sorted by id, so a part is found without reading the others. It has the catalogue's signature role and its
   rollback floor.
2. **Part.** At most 64 apps and 131,072 bytes: the entries the catalogue has today, unchanged. It is accepted only when
   its digest is the one in the index, so it needs no signature of its own.
3. **Pins.** A build pins the index by key and rollback floor, not by commit. The APK digest comes from the verified
   part. That removes the per-app pins, and with them the 64-app limit in the APK.
4. **Reading.** The Store loads the index and the part it shows. A part that fails its check hides only its own apps,
   with the reason `content`; the others stay usable.
5. **Moving over.** The first Store that reads the index still reads the single catalogue. Both are published until no
   supported Store needs the single one. A Store never falls back from a refused index to the single catalogue.

Start this when the signed catalogue passes 48 apps or 96 KiB, whichever comes first (three quarters of a limit).
