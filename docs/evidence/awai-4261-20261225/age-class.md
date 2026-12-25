# The age class in the signed catalog (AWAI-4261, AWAI-181)

25 December 2026, Cuttlefish (Android 17, `CP4A.261205.010`) on `gad`. **Test keys only. Nothing was published and no PC was started.**

**An approved app now installs and updates without a new Home. An app whose class the owner has not approved is refused before any download, and the
Store says why. No class is approved yet, so the product still refuses every app.**

## How it works

- The signed catalog entry of an app states its class: `"minimumAge": "under-13" | "13-17" | "18-plus"`. The entry already names version, digest and
  publisher, so the class cannot be moved to another file.
- `android/home/reviewed-age-classes.json` holds what the owner approved: package, publisher certificate, lowest age, link to the approval. One row
  covers all versions. A row with `approval: null` is a proposal and counts as nothing.
- The Store hands Home the signed catalog. Home checks the signature with its own root, then the version and digest, then that the class is not lower
  than the approved one, then the age of the person.

## Device check: 25 of 25 cases

The Home and the Store are built from this branch with throwaway trust. A throwaway wallet is linked, and the device has a screen lock.

| Case | Result | The person reads |
| --- | --- | --- |
| No age group set | refused | 年齢層を確認できません。画面ロックを設定し、… |
| Person too young | refused | このアプリは、設定されている年齢層では使えません。 |
| Class only proposed | refused | このアプリの対象年齢は、まだ承認されていません。… |
| No class in the catalog, an unknown one, or one lower than approved | refused | the same |
| Class changed after signing | the catalog is refused, `catalog-signature` | the catalog could not be updated |
| Higher class than this person's age | refused | このアプリは、設定されている年齢層では使えません。 |
| **Approved app** | **version 1 → 2, and a new install** | installed |
| The 12 cases for repository and catalog of the first check | as before | |

Every refusal for age came before any download. The installed version never changed. [All values](age-class-result.json).

A second test calls Home's check directly, without the Store: 18 of 18. It adds another version, another file, another signing key, an expired catalog,
no key list and another publisher.

## Found on the way

- Home can name the account only on a device with a screen lock. Without a lock, or without a linked account, the Store used to say that the catalog
  could not be verified. It now says what to do.

## Decision

`DesignDecision` `awai-4261.age-class-travels-with-app`, criteria set `design-default@2026-12-18.2`, inputs digest `eb7617f7…eabb7`:

| Option | Score |
| --- | --- |
| **Class in the signed catalog, approval table in Home** | **143** |
| Class as a field of the F-Droid index | 111 |
| Class in the APK's manifest | 107 |
| Compiled into Home per version (before) | 95 |

## Not covered

- The approval itself. The table is empty; the owner decides each class (AWAI-181).
- A release Home must be built with the production `--key-list`. Without it, Home refuses every app; the build prints a note.
- The privileged installer of the OS, the real apps, the real keys, the real host, and a PC.

Run again: `store-fdroid-fixture.mts <out> <sdk>`, then `ADB_SERIAL=… store-fdroid-vm.e2e.mts <out>` against a disposable device.
