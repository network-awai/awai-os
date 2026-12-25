# The app update path on a virtual device (AWAI-4261)

> **Later on the same day:** the age class now travels with the app, and the real Home checks it. See
> [The age class in the signed catalog](age-class.md). The rest of this page is the state before that.

25 December 2026, Cuttlefish (Android 17, `CP4A.261205.010`) on `gad`. **Test keys only. Nothing was published and no PC was started.**

**The signature checks work, but publishing the repository would not be enough: Home has no age rule for any of its apps, so the Store refuses every
install and update from it.**

## What stops it

Before an install the Store asks Home whether a reviewed age rule covers this exact app, version and digest. The list of rules in
`AccountEligibility.java` (`REVIEWED_TARGETS`) is empty, so the answer is always "not classified". The Store then stops before it downloads
anything and says "Unable to verify the publisher or catalog" (case `no-reviewed-rule`; Home was not on the device, its answer is read from the code).

Two things follow:
- Somebody has to decide the age rule of the standard apps. This is a safety rule, so it was not changed here.
- A rule names one version and one digest and is compiled into Home. Every app update would need a new Home first.
  A rule in the signed catalog would avoid that. This is a proposal.

## What was tried

A Store built from this branch with a throwaway root, catalog key, repository pin and HTTPS certificate; a repository made with fdroidserver 2.4.6. The
app is a small stand-in named `network.awai.gaka`. From the fifth case on, a stand-in for Home's rule check allowed the test digests.

| Case | Result |
| --- | --- |
| Catalog signed by another key | refused, `catalog-signature` |
| Good catalog | accepted |
| Older catalog | refused, `catalog-rollback` |
| No reviewed age rule | refused before any download |
| Repository signed by another key | refused, `wrong F-Droid repository signer` |
| Index older than the allowed time | refused, `repository timestamp outside allowed window` |
| Index from before this version | refused, `No value for …` (the version is not in it) |
| Index changed after signing | refused, `index digest differs` |
| APK changed by one bit | refused, `APK digest differs` |
| **Good repository** | **version 1 → 2, after Android asked** |
| Catalog that names an APK by another signer | catalog accepted |
| That APK | refused, `fdroid-update-identity`; version 2 stays |

A refusal never changed the installed version. [All values](result.json).

## Also found

- The Store's manifest did not name Home's rule check in `<queries>`: `build.py` made the entry and never used it. Fixed here. Home could still be
  seen, because it is a launcher.
- Android 17 accepts only certificates that are in the public transparency logs. A certificate from a normal public CA is; one from a private CA is not.

## Not covered

- The privileged installer of the OS (`IAwaiUpdateInstaller`). This device does not have it, so Android asked the person.
- The real Home, the real apps, the real keys, the real host, and a PC.
- Holding back updates: an old index inside the allowed time window is refused only because the newer catalog names a version that is not in it.
