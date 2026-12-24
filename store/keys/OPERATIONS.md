# Operating the Store key list

AWAI-3776. The design is `docs/otehon/itonami-store-key-list-design-20261122.md`; which keys exist now is in
[README.md](README.md). This page is what to do, by whom, and how nobody forgets.

## Who signs what, where

| Key | Signs | Where | Who |
|---|---|---|---|
| root (development) | the key list, and nothing else | 21mbp login keychain, not extractable | the owner approves each signature (Action `key-list.sign`, `requiresOwner`); the agent on 21mbp prepares and runs it |
| catalogue, pointer (development) | catalogues / the pointer | the same keychain | the agent on 21mbp |
| production root and role keys | the production list, catalogue and pointer | none exist | the owner decides where they live and approves each step |

The other steps are the Actions `key-list.export`, `key-list.prepare`, `key-list.verify`, `store.catalog-envelope` and
`store.latest-pointer` in `android/desktop/pc-ab-device/osdk/script-actions.mts`; README.md has their arguments.

The root is used at most a few times a year. Nothing scheduled may use it, and no other host may hold it.

## Issue or replace

1. Export the public keys and `prepare` the list with the next sequence. Read the text: the sequence, the two dates,
   each key ID. After the owner approves that text, `sign` it with `--expected-sha256` from `prepare` and `--expected-root`.
2. `android/key-list.py verify --dir OUT`, then commit `store/latest/keys-envelope.json` through a pull request.
3. **Replacing a key takes two lists.** The first names the old and the new key. Sign the next catalogue and pointer
   with the new key. When both are published and the supported Stores have fetched them (30 days, one pointer
   lifetime), publish the second list without the old key.

## Withdraw a key

Publish a list without it, sequence +1, the same day. There is no list of withdrawn keys: a key that is not named does
not count. If the key was exposed there is no overlap; sign the current catalogue and pointer again with the
remaining key in the same pull request. A Store that is offline keeps trusting the old list until that list ends.

## Before it expires

- A list lasts 180 days (the Store refuses more than 190). Sign the next one **45 days before the end**.
- A pointer lasts 30 days. Sign the next one **10 days before the end**.
- `node store/latest/expiry.mts` prints both and exits 1 when one is due.
- It is noticed without anyone remembering: a pointer has to be signed at least every 30 days, and
  `android/publish-latest-pointer.py` prints a warning when the list has fewer than 45 days left. So the warning
  appears at least 15 days before the list ends, or the pointer has already stopped and updates with it.
- After the end the Store accepts no new catalogue or pointer. Installed apps keep working. Publishing a new list ends
  the stop; nothing has to be reinstalled.

## The root is lost or exposed

A list cannot repair this, because the root is built into each Store. Make a new root, build and sign a new Store with
it, publish the list and the pointer under it with the next sequence numbers (do not restart at 1), and reinstall the
Store on every device. For a production Store the new root and the release are owner steps. If the root was exposed,
first remove `keys-envelope.json`, the pointer and their addresses from what we publish, and tell people to stop
updating from the old Store: whoever holds the root can sign a list the old Store believes. This was done twice with
development keys: sequence 2 (root lost) and sequence 3 (moved into the keychain).

## Record

Keep: the sequence, both dates, the SHA-256 of the list text, the key IDs, the pull request, and who asked for it.
Add a line to the table in README.md. Never keep: a private key, a password, a keychain export, or a command line
that contains one.

## Runs

| Date | Run | Result |
|---|---|---|
| 2026-11-22 | sequence 1 issued with development keys | published |
| 2026-11-23 | sequence 2, new root and role keys | published; old root refused (`android/tests/key-list-reroot.test.mjs`) |
| 2026-12-17 | sequence 3, keys in the keychain | published; old keys refused (`android/tests/r115-keychain-rekey.test.mts`) |
| 2026-12-25 | issue, replace with an overlap, withdraw, old list refused, expiry, all under one root, with keys made for the run | `store/latest/key-operations.test.mts` 2/2, in CI. Sequences 1 to 3 always changed the root too, so replacing under one root had not been run before. |
| 2026-12-25 | `expiry.mts` on the published files | list 171 days, pointer 21 days, nothing due |
