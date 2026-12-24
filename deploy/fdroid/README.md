# Awai standard app repository for Android

Awai PC publishes existing, release-signed APKs as a static F-Droid binary
repository. Product repositories retain control of their APK identities and
Android signing keys. The F-Droid index has its own offline signing key; clients
pin that repository certificate as well as the eligible APK signers.

## Prepare a repository snapshot

Use fdroidserver 2.4.6, Java 21 and Android build tools. Initialize the repository
in a release work directory outside this source checkout, with the production
repository signing key controlled by the release operator. Keep config with
secrets and the keystore out of the deployed `repo/` directory.

1. Assemble the [standard app lock](../../android/desktop/mainline-standard-apps/README.md)
   using the same released APKs as the 7735HS image. The desired apps are
   Murakumo, Itonami, Gaka, Dougaka, Drive and Itonami Store.
2. Verify and stage the APKs in an isolated repository snapshot.

   ```sh
   mkdir -p "$FDROID_ROOT/metadata"
   python3 /path/to/awai-os/deploy/fdroid/stage-standard-apps.py \
     --lock "$APK_LOCK" --build-tools "$ANDROID_BUILD_TOOLS" \
     --repo "$FDROID_ROOT/repo" --metadata-dir "$FDROID_ROOT/metadata"
   ```

   Matching APKs can be staged again. A conflicting package/version fails and
   requires operator review. Never reuse an already published version code for
   changed bytes. The lock may contain a subset for local verification. For a
   shipment, compare the signed index with the full target list before publishing.
3. Add product display metadata alongside each app's staged
   `AllowedAPKSigningKeys`. The staging command requires existing pins to
   match the lock and rolls back newly staged files on a conflict. Run
   `fdroid update --nosign` and use `fdroid signindex` in the release signing
   environment. No APK is re-signed during this process.
4. On an independent host with fdroidserver 2.4.6, verify the same repository
   files using a separately obtained repository certificate fingerprint and
   the same APK lock as the OS build.

   ```sh
   python3 /path/to/awai-os/deploy/fdroid/verify-standard-apps.py \
     --repo "$REPO_READBACK" --lock "$APK_LOCK" \
     --build-tools "$ANDROID_BUILD_TOOLS" --fingerprint "$FDROID_REPO_FINGERPRINT"
   ```

   This verifies the signed entry, the v2 index and the actual APKs. The
   verifier requires all six apps by default. To compare the repository with
   the signed Generic product image, also pass `--target-files "$SIGNED_TARGET_FILES"`,
   `--target-files-sha256 "$SIGNED_TARGET_FILES_SHA256"`, and
   `--installer-signer-sha256 "$INSTALLER_CERT_SHA256"`.
   This compares the six APKs in the image and repository, verifies the
   privileged installer signer, and checks the embedded repository and trust
   configuration. After publishing the matching files as one HTTPS snapshot,
   verify the public URL directly:

   ```sh
   python3 /path/to/awai-os/deploy/fdroid/verify-standard-apps.py \
     --repo-url "$PUBLISHED_REPO_URL" --lock "$APK_LOCK" \
     --build-tools "$ANDROID_BUILD_TOOLS" --fingerprint "$FDROID_REPO_FINGERPRINT"
   ```

   Redirects must stay on the same HTTPS host and port. Attach the JSON receipt
   and fingerprint to the release record and use that fingerprint in the
   Store's repository trust list.

## Try the update path before the real keys sign anything

`android/tests/store-fdroid-fixture.mts` builds a Store with throwaway trust and one repository per case, with fdroidserver as above.
`android/tests/store-fdroid-vm.e2e.mts` then runs that Store on a disposable virtual device, presses the two confirmations
a person presses, and checks what is refused and that the good repository updates the app. No product key is used and nothing is published.

```sh
node android/tests/store-fdroid-fixture.mts "$WORK" "$ANDROID_SDK"           # Linux, Java 21, fdroidserver 2.4.6
ADB_SERIAL=<serial> node android/tests/store-fdroid-vm.e2e.mts "$WORK"       # writes $WORK/result.json
```

[The first run and what it found](../../docs/evidence/awai-4261-20261225/README.md).

[F-Droid repository setup](https://f-droid.org/en/docs/Setup_an_F-Droid_App_Repo/)
and [signed index protocol](https://f-droid.org/docs/All_our_APIs/).

## Store and install service boundary

Itonami Store keeps discovery, download, per-operation approval and ordinary
Android `PackageInstaller` confirmation. Read the [installer service contract](installer-service.md)
before adding an optional privileged update path.

### Enable the native Awai Store foreground route

Build the `network.awai.store` APK with
`--fdroid-update-config PATH`. The JSON file contains the public values
`repository` (an HTTPS directory URL ending in `/`),
`repositorySha256` (the F-Droid JAR signer), `installerSha256`
(the built product service's APK signer) and the inclusive repository
`earliestTimestampMs` / `latestTimestampMs` window. Confirm the two certificates
from their independent release inputs. The Store's signed online Awai catalog
must list the same package, APK bytes, version, digest and APK signer. The
Store obtains it from `catalog-envelope.json` in that directory after showing
the exact HTTPS URL and receiving approval.

For the six standard apps delivered by the configured Store, the Store discloses
the three F-Droid URLs and waits for confirmation before downloading. The
native path checks both signed metadata sources, verifies the APK and uses
PackageInstaller for a new install. For an existing app it can send the five
read-only file descriptors to the authenticated OS service, with Android
confirmation when the service requires it. A configured Store prompts for
these packages instead of silently using its older scheduled APK transport.
For a self update the Store checks its installed package, signer and lower
version, then uses the normal Android confirmation for the verified APK.
The legacy signed catalog and its GitHub APK downloader do not admit a Store
self update. Verify self-update data retention on the target.

### Publish the Store's F-Droid v2 snapshot

The 7735HS production repository directory is
`https://ota.awai.network/v1/pc/standard-apps/fdroid/repo/`. Configure this
exact URL in the signed Store and OS installer. Confirm the approved
production repository certificate before generating the index.

Prepare one locked APK version per package in the active index. The publisher
first verifies the signed F-Droid snapshot and then verifies those six APKs,
the repository URL, installer certificate and trust pins against the final
product target-files. Place the Awai catalog envelope in the same directory
as the F-Droid index before preparing the release. Sign its raw
`itonami.store.bundled.v1` catalog using `android/sign-catalog-envelope.py`
with the product Store key list and catalog-role key. Set a revision above the
bundled catalog and every previously published product catalog. The publisher
checks its signature against the Store APK's key list and verifies its package,
version, artifact and signer fields against the signed F-Droid index.

```sh
python3 deploy/fdroid/prepare-release-assets.py \
  --repo "$FDROID_ROOT/repo" --lock "$APK_LOCK" --build-tools "$ANDROID_BUILD_TOOLS" \
  --fingerprint "$FDROID_REPO_FINGERPRINT" --target-files "$SIGNED_TARGET_FILES" \
  --target-files-sha256 "$SIGNED_TARGET_FILES_SHA256" \
  --installer-signer-sha256 "$INSTALLER_CERT_SHA256" \
  --release-tag "$RELEASE_TAG" --output "$RELEASE_STAGING"
```

Upload only `$RELEASE_STAGING/assets/` to the designated Awai OS GitHub
release. Use digest-qualified asset names as generated. Verify the uploaded
bytes before committing `$RELEASE_STAGING/fdroid-release.js` into
`deploy/ota-feed/src/fdroid-release.js`. Deploy the Worker with the reviewed
snapshot and run the HTTPS readback with the same pins and target-files.
Pass `--verify-store-catalog` to the readback command to check the catalog
served at the public URL against the same Store and signed index.
Keep `verification.json` with the release record. The Worker streams the two
v2 index files, the Awai catalog envelope and the six APKs through the same HTTPS
host. It follows at most
one upstream redirect to GitHub's release asset CDN.

A client that reads index files during a deployment can see a digest mismatch
and must retry with a fresh signed entry before using the index. Restoring
`FDROID_RELEASE = null` and redeploying withdraws the repository. Existing
OS and ISO offers are independent of the repository snapshot.
