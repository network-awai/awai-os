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
   Murakumo, Itonami, Gaka, Dougaka, Drive, Itonami Store and Aozora.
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
   verifier requires all seven apps by default. To compare the repository with
   the signed Generic product image, also pass `--target-files "$SIGNED_TARGET_FILES"`,
   `--target-files-sha256 "$SIGNED_TARGET_FILES_SHA256"`, and
   `--installer-signer-sha256 "$INSTALLER_CERT_SHA256"`.
   This compares the seven APKs in the image and repository, verifies the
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

[F-Droid repository setup](https://f-droid.org/en/docs/Setup_an_F-Droid_App_Repo/)
and [signed index protocol](https://f-droid.org/docs/All_our_APIs/).

## Store and install service boundary

Itonami Store keeps discovery, download, per-operation approval and ordinary
Android `PackageInstaller` confirmation. Read the [installer service contract](installer-service.md)
before adding an optional privileged update path.

### Enable the native Awai Store foreground route

Build the online `network.awai.store` APK with
`--fdroid-update-config PATH`. The JSON file contains the public values
`repository` (an HTTPS directory URL ending in `/`),
`repositorySha256` (the F-Droid JAR signer), `installerSha256`
(the built product service's APK signer) and the inclusive repository
`earliestTimestampMs` / `latestTimestampMs` window. Confirm the two certificates
from their independent release inputs. The Store's signed online Awai catalog
must list the same package, APK bytes, version, digest and APK signer.

For the seven standard apps delivered by the configured Store, the Store discloses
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
