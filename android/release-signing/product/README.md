# Product signing of one target

Signs a whole target-files archive for the 7735HS PC (`7735hs`) or the arm64 VM (`vm-arm64`), and its OTA and loader
([AWAI-4885](https://linear.app/kotobalabs/issue/AWAI-4885)). The build host does the work and never has a key.

| File | What it does |
| --- | --- |
| `roles.json` | One table: which AOSP key path, APEX and module belongs to which role, the public certificate or key of each role, its 1Password title, and per target the OTA, AVB and Secure Boot roles |
| `create_target_keys.py` | Makes the OTA, AVB, PK, KEK and db keys of a target in 1Password; writes public files and pins them in `roles.json` |
| `create_publisher_keys.py` | Makes the publisher key of an app that has none (Nyuryoku, Yomiage, Talkback), only after the owner's decision |
| `signing_agent.py` | The signing session on the owner's Mac: reads the keys once, then signs digests until it is stopped |
| `remote_signer.py`, `AwaiRemote.java` | The build host's side: `avbtool`, `signapk` and `ota_from_target_files` ask the session for each signature |
| `sign_target_files.py` | Runs AOSP's `sign_target_files_apks` with the table, then reads every signer back |
| `read_signers.py`, `signer_check.py` | Read the signers of an archive, check them against the table, compare two images, find public AOSP certificates |
| `aosp-public-certificates.json` | The certificates whose private keys are in the AOSP source, with their paths. `signer_check.py public` uses it for the ship criterion `user-release-keys` |
| `vault.py` | 1Password access. Errors never quote what `op` printed |
| `rehearsal.py` | Throw-away keys and a stand-in for `op` |

## How a signature is made

1. `signing_agent.py serve` reads the keys from 1Password into its memory and checks each one against the public key in
   `roles.json`. gad cannot reach it. `signing_agent.py open` starts a relay on gad over SSH, once there is something to sign. If the
   connection breaks, the session starts the relay again; requests wait.
2. On gad, releasetools gets a certificate or a public key where it expects a private one. The signing calls go to a
   socket: the role and a SHA-256 or SHA-512 digest. The answer is an RSA signature.
3. The session logs time, role and digest of each request. It ends with `stop`, after the time limit, or when its number of
   signatures is used up. The keys are in no file, argument or environment variable.

The session signs what gad asks for, so gad has to be trusted from `open` to `stop`. The log shows afterwards what was signed.
The keys of the app publishers (scope `apps`) do not answer gad: an APK is signed on the Mac, and its package name chooses the key.
The APK is unsigned, or has the public AOSP test key as its only signer; no other signature is replaced.
The Secure Boot key does not answer gad either: a loader is signed on the Mac, with its SHA-256 stated, and only when it contains
the AVB key of the same target.
The key of the F-Droid repository (scope `index`) is alone in its session and does not answer gad: the session makes `entry.jar` itself, for one `index-v2.json` with a stated SHA-256.

**Two products.** A session has the OTA, AVB and Secure Boot keys of one target. The table is refused when two targets name the same key, an archive
when the session belongs to another target, a loader when it holds the AVB key of another target, and an image that holds such a key fails the check after signing.
To sign both products in one sitting, start one session for each; [the runbook](RUNBOOK.md#one-session-for-each-product-never-two-products-in-one) has the order.

**The placeholder.** An archive with [the placeholder for Itonami](../../desktop/mainline-standard-apps/README.md#placeholder) is signed in a rehearsal only.

**Two products.** A session has the OTA, AVB and Secure Boot keys of one target. The table is refused when two targets name the same key, an archive
when the session belongs to another target, a loader when it holds the AVB key of another target, and an image that holds such a key fails the check after signing.
To sign both products in one sitting, start one session for each; [the runbook](RUNBOOK.md#three-sessions-never-two-products-in-one) has the order.

**The placeholder.** An archive with [the placeholder for Itonami](../../desktop/mainline-standard-apps/README.md#placeholder) is signed in a rehearsal only.

**Two products.** A session has the OTA, AVB and Secure Boot keys of one target. The table is refused when two targets name the same key, an archive
when the session belongs to another target, a loader when it holds the AVB key of another target, and an image that holds such a key fails the check after signing.
To sign both products in one sitting, start one session for each; [the runbook](RUNBOOK.md#three-sessions-never-two-products-in-one) has the order.

**The placeholder.** An archive with [the placeholder for Itonami](../../desktop/mainline-standard-apps/README.md#placeholder) is signed in a rehearsal only.

Why it runs this way, with the options and scores: [`product-signing-decision.mts`](../../desktop/pc-ab-device/osdk/product-signing-decision.mts).

## The steps

Each is an Action; validate, then execute.

| Step | Where | Action |
| --- | --- | --- |
| Create the keys of a target | Mac, owner | `sign-publish script --spec product-signing.create-target-keys` |
| Create the publisher keys of apps without one | Mac, owner | `sign-publish script --spec product-signing.create-publisher-keys` |
| Match roles and 1Password titles | Mac, owner | `sign-publish function script --spec product-signing.titles` |
| Open the session | Mac, owner | `sign-publish script --spec product-signing.serve` |
| Connect gad to the session | Mac | `sign-publish script --spec product-signing.open` |
| Sign the archive | gad | `build-ops sign-target-files` |
| Make the OTA | gad | `build-ops generate-signed-ota` |
| Sign an app with its publisher's key, before the build | Mac | `sign-publish script --spec product-signing.apk` |
| Sign the loader | Mac | `sign-publish script --spec product-signing.efi` |
| Sign the entry of the F-Droid repository | Mac | `sign-publish script --spec product-signing.index` |
| Close the session | Mac | `sign-publish script --spec product-signing.stop` |
| Read the signers of an image | gad | `build-ops read-image-signers` |
| Compare two images | Mac | `sign-publish function script --spec product-signing.compare` |
| Find public AOSP certificates in a reading | Mac | `sign-publish function script --spec product-signing.public` |

`sign-target-files` writes its output only if all of this holds: every APK, APEX container and APEX payload has the signer of
its role; the SELinux policies name the certificates of the APKs (`check-seinfo-certs.py`); `otacerts.zip` holds the OTA
certificate of the target and no other; the build tags are `release-keys`; `vbmeta` has the target's key and rollback
index, and `avbtool` verifies the images against it.

The rollback index is the one of the archive; a lower one is refused. An app whose signer is not the one in the table stops the run
before the first signature, and so does one the table does not know.

Any other module that the table does not know stops the run at the end. Add it to `modules`, or to `presigned` when its publisher signs it.

## Rehearsal

`rehearsal.py DIR` makes a directory with throw-away keys, a program that stands in for `op`, and its own `roles.json`.
With `--signers READING.json --target T` the apps keep the signers they have in that image; both can be given once for each product. The keys of `--create T` (default `vm-arm64`) are left for
`create_target_keys.py`, those of the other product are made here. `create_target_keys.py` and `signing_agent.py` then take `--rehearsal DIR`; the Actions on gad take `rehearsalRoles`. A real
session refuses a rehearsal certificate, and a rehearsal session refuses a real one. Delete the directory at the end.
