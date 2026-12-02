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
   python3 /path/to/awai-os/deploy/fdroid/stage-standard-apps.py \
     --lock "$APK_LOCK" --build-tools "$ANDROID_BUILD_TOOLS" --repo "$FDROID_ROOT/repo"
   ```

   Matching APKs can be staged again. A conflicting package/version fails and
   requires operator review. Never reuse an already published version code for
   changed bytes. The lock may contain a subset for local verification. For a
   shipment, compare the signed index with the full target list before publishing.
3. Apply product metadata, including each app's `AllowedAPKSigningKeys`. Run
   `fdroid update --nosign` and use `fdroid signindex` in the release signing
   environment. No APK is re-signed during this process.
4. On an independent host, verify the signed `entry.jar` against the pinned
   repository fingerprint, the v2 index against its entry digest, then the
   package, version, length, digest and signer for every APK. Publish the signed
   index and its matching assets together as one HTTPS snapshot. Attach the
   public fingerprint to the release record and the Store's repository trust list.

[F-Droid repository setup](https://f-droid.org/en/docs/Setup_an_F-Droid_App_Repo/)
and [signed index protocol](https://f-droid.org/docs/All_our_APIs/).

## Store and install service boundary

Itonami Store keeps discovery, download, per-operation approval and ordinary
Android `PackageInstaller` confirmation. Read the [installer service contract](installer-service.md)
before adding an optional privileged update path.
