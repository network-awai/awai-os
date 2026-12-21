# Store and privileged update installer

The Store remains an ordinary APK under its current package ID and signing key.
It reads the signed F-Droid repository, shows the available versions and uses
Android's PackageInstaller confirmation for first installs and changes that need
fresh approval. The F-Droid client can use the same repository independently.

An optional platform-installed service follows the process separation in the
[F-Droid Privileged Extension](https://gitlab.com/fdroid/privileged-extension)
and performs only already-approved updates. The proposed AIDL lives in
[aidl/](aidl/). The interface alone does not install or activate a service.
The service must have no network permission; the Store supplies bounded
read-only file descriptors, never file paths or URLs. Its own package and
privileged permission allowlist belong to the OS source product.

The [Android F-Droid verifier](installer/src/network/awai/installer/FdroidUpdateProof.java)
checks the signed repository entry, index and exact APK bytes. The installer
supplies its own repository certificate pin, allowed timestamp window and APK
identity from the Awai catalog and Android package metadata.

`FdroidUpdateProof.verifyWithCatalog` binds both proofs to a single staged
APK. Its caller supplies package, version and signer from Android, the APK
digest checked against the staged bytes, and service-owned trust inputs.
The signed installer catalog can carry the Store's own update as
`network.awai.store` at `packages/itonami-store.apk`. That entry is accepted
through the installer verifier. Admission of a proof still requires the
separate OS approval and the Android installation checks below.

## Authorize and verify before creating a session

1. Resolve the Binder UID on every call. Admit only the Store package, its
   pinned release signing certificate and the caller's own Android user.
   Reject shared UIDs, isolated callers and cross-user requests. A package
   string supplied by the caller cannot identify the caller. Keep the Store
   signing key separate from the OS platform key. `StoreInstallerBinder`
   enforces the caller check before dispatch and closes the received
   descriptors when the transaction returns. Its implementation must stage
   the files before handing a request to a worker.
2. Use `InstallerInputs.stage` to copy bounded inputs into a service-private
   directory. It accepts read-only descriptors for regular files and uses
   positioned reads so the caller cannot redirect the copy with a shared
   file offset. Use that staged APK for verification and installation.
   Close the staged inputs to remove the files on completion. Verify the repository signer and signed
   `entry.jar`, the `index-v2.json` hash, the repository timestamp and the
   package/version/size/APK digest. Verify the APK signer using Android package
   metadata and compare against the current installed package as well as the
   release pin. Require a newer version and an eligible standard package.
3. The operating system holds the user-approved update settings and verified
   baseline. Reuse the existing `UpdatePolicy` rules. Check current approval,
   fixed origin, installer ownership, expiry, permitted network and byte
   budget. Verify the Awai catalog and its detached signature using the
   installer's pinned Awai catalog trust. Reuse `Catalog.verifyMetadata` and
   check the admitted Awai catalog revision floor. Require the catalog's
   Android artifact to match the APK package, version, size, digest and signer
   verified against the F-Droid index in step 2. Use the permissions from the
   verified APK and the operations, endpoint origins and data categories from
   that catalog entry to compare against the installed baseline. Reject
   invalid signatures and mismatched artifact identities. Route missing
   ownership or an unknown baseline to Android confirmation.
4. Create an Android `PackageInstaller` session for the same Android user and
   package, write the verified service-owned APK and commit. If Android
   returns `STATUS_PENDING_USER_ACTION`, report `REQUIRES_USER_ACTION`; the
   Store can offer the ordinary foreground flow. Record the result and the
   verified baseline only after PackageInstaller returns success.
   `ApprovedUpdateSession` checks the installed version and signer, hashes
   the bytes again as they enter the session, and requires a fresh approval
   check before committing. It abandons sessions that need confirmation and
   reports the status without forwarding an activity intent.

The service serializes approval changes with the final check and commit, and
supports a single in-flight request per user and package. It emits a result
without launching an activity or accepting a caller-supplied intent. Failures
or process restarts abandon owned incomplete sessions and preserve the
installed APK. Reinstalling the Store must not grant new background install
authority.

`InstallerCoordinator` connects the authenticated Binder, staged input
files, Android's archive metadata, both signed proofs and the install
session. Keep one coordinator per service user so its in-flight guard
applies to every request. Its OS-owned `Authority` supplies package and
repository pins and evaluates current approval and the installed baseline.
The success callback receives verified metadata after Android reports
success. It must not access the already consumed APK file.

`OsUpdateAuthority` implements this boundary using the existing
`UpdateApprovalRecord` and `UpdatePolicy`. It keeps approval, byte usage,
admitted revision floors and installed baselines in service-private
per-user storage. A baseline must match the current installed version,
certificate and last update time. Keep the same authority instance for
native approval writes and installer commits so revocation and commit use
the same lock. The product supplies its trusted app pins. After an ordinary Store install,
the Store can submit its retained signed metadata with
`recordInstalledBaseline`. Android identifies the installed APK and its
installing package. The OS reads and hashes the exact installed base APK,
verifies both signatures and rechecks its identity and Store ownership
before recording the baseline. This call cannot start an install or grant
standing approval. The Store retains signed metadata locally until the
baseline is recorded or the catalog expires. Store self-update continues
through Android confirmation.

## Acceptance

### Mainline Generic A/B product

Stage the six APKs with the standard-app lock before staging the installer.
Use the product repository certificate fingerprint and its allowed timestamp
window, catalog revision floor and signed Store trust assets. Only public
certificate material and signed metadata belong in the asset directory.

```sh
python3 deploy/fdroid/stage-installer.py \
  --source-root "$LINEAGE_SRC" --build-tools "$ANDROID_BUILD_TOOLS" \
  --store-trust "$STORE_TRUST_ASSETS" --repository-sha256 "$FDROID_CERT_SHA256" \
  --repository-url "$FDROID_REPO_URL" \
  --repository-earliest-ms "$REPOSITORY_EARLIEST_MS" \
  --repository-latest-ms "$REPOSITORY_LATEST_MS" \
  --catalog-revision-floor "$CATALOG_REVISION_FLOOR"
python3 android/desktop/mainline-generic/ab/stage-build-candidate.py \
  stage "$LINEAGE_SRC" "$BOARD_CONFIG" --ota-layout --standard-apps --update-installer \
  --updater-feed "$AWAI_OTA_FEED"
```

The installer and its `INSTALL_PACKAGES` allowlist are placed on the product
partition. The APK declares network state access and no Internet permission.
Open **Awai アプリ更新** from the launcher to grant or revoke standing
approval in the OS installer process. The repository URL must match the
Store configuration and the address in the signed F-Droid index. Approval
is off by default, stays off when the URL is missing, and expires after 90
days. Changing the URL or certificate invalidates the stored approval.
Updates still require a verified installation baseline. An ordinary
PackageInstaller install from the Store establishes the first one once
the OS has verified the installed bytes and both signed metadata sources.

### Runtime checks

- Run the foreground Android PackageInstaller flow from the signed repository
  using a known APK and a matching update on the same platform.
- Test that an ordinary app and a same-name Store with a different signing key
  have no install authority. Verify that missing approval, expired/replayed
  index, altered APK, wrong signer, another user and added permissions or
  operations all leave the installed app unchanged. A valid F-Droid signature
  paired with an invalid, replayed or unrelated Awai catalog must also leave
  the installed app unchanged.
- Test an approved same-signer update, followed by the Android reboot and
  persistence of app data. Keep this result independent of the 7735HS OS OTA
  and A/B rollback checks.

[Android PackageInstaller session parameters](https://developer.android.com/reference/android/content/pm/PackageInstaller.SessionParams).
