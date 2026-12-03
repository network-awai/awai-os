# Verify an Awai OS PC image

The PC download bundle comprises an image, its release manifest and the
detached signature for that manifest. The manifest pins the image filename,
byte count, SHA-256 digest and source revision. The expected public key should
come from a trusted copy of this repository, independently of the download.

Install Node.js and place the downloaded image in the specified directory.

```sh
node android/release-signing/manifest.mjs verify-pc \
  ./download/manifest.json ./download/manifest.sig \
  android/release-signing/keys/release-2026-11.pub ./download
```

Successful verification reports `signatureVerified: true`, `filesVerified: true`
and one image. If the command exits with an error, reacquire and verify the
bundle before installing it.

For release preparation, record the qualified image and full source revision:

```sh
node android/release-signing/manifest.mjs make-pc \
  ./candidate/awai-os-pc.iso "$source_revision" ./candidate/manifest.json
```

Sign the manifest bytes using the existing Ed25519 release-signing workflow.
Run `verify-pc` against the exact bytes destined for distribution. The image
qualification, Android platform/AVB/OTA signatures and public download
readback each have their own acceptance criteria. Release tracking is in
[AWAI-3062](https://linear.app/kotobalabs/issue/AWAI-3062).

When re-signing Awai PC target-files, supply the fixed build's original X.509
public certificates at their relative source paths under the AOSP releasetools
working directory. Releasetools uses those files to rewrite the certificates in
the SELinux app policies. Check the replacement before assembling media:

```sh
python3 android/release-signing/verify-selinux-policy.py \
  "$prepared_target_files" "$signed_target_files" \
  --source-certs "$releasetools_workdir" --release-certs "$release_public_cert_dir" \
  --key-plan "$apk_key_plan" --key-plan "$nested_apk_key_plan"
```

Each key plan maps AOSP certificate paths without the `.x509.pem` suffix to
release certificate roles under `apkMapping`. The verifier uses public
certificates and emits their SHA-256 fingerprints. Archive the receipt with the
other signing checks, then qualify the signed candidate by booting it.

The `make` and `verify` commands remain available for the
[derived development image](../desktop/derived-image/README.md).

## Stage the unsigned archive before local signing

Run the keyless preparation on the build host and use the unsigned SHA-256 from
the build record. The host needs Python 3 and Info-ZIP `zip`.

```sh
python3 android/release-signing/prepare-target-files.py \
    "$UNSIGNED_TARGET_FILES" "$PREPARED_TARGET_FILES" \
    --source-sha256 "$UNSIGNED_TARGET_FILES_SHA256"
```

The script adds the `avbtool` selector if it is absent so that releasetools can
sign APEX payloads. It checks the non-metadata ZIP member inventory after the
update. The selector leaves the product's AVB policy unchanged. Record both
hashes and verify the prepared hash after transfer to the Mac. Transfer only
the prepared archive for this step, then use the existing local Keychain
signing and certificate verification flow.

For the 7735HS signer with a separate Android OTA identity, add
`--dedicated-ota-key` during preparation. In the local signing environment,
pass `-o --key_mapping "awai-ota-release=$OTA_KEY_BASENAME"` to
`sign_target_files_apks` alongside the existing APK and AVB mappings.
`OTA_KEY_BASENAME` is the basename of the same key and certificate pair
used to generate the Android OTA. Record the prepared digest and verify
the signed system trust archive against the approved OTA certificate.

## Reuse verified ramdisk compression

For the legacy LZ4 ramdisk invocation, an isolated releasetools profile may use
`reuse-lz4-ramdisk.py` as its `lz4` entry point. Keep the existing pinned
compressor executable at `AWAI_LZ4_REAL` using its absolute path. Set these
variables from the exact release inputs:

- `AWAI_LZ4_COMPRESSED` is the path to the verified compressed ramdisk.
- `AWAI_LZ4_COMPRESSED_SHA256` is the verified digest of that raw LZ4 stream.
- `AWAI_LZ4_CPIO_SHA256` is the digest of the decompressed CPIO. Verify it
  independently against the expected ramdisk before enabling reuse.

The launcher checks the compressed bytes and the CPIO from the current
invocation before sending the cached bytes to releasetools. It gives the
original input to the pinned compressor for other ramdisks and arguments.
Keep the usual checks on the resulting signed boot image and OTA. The
launcher only needs the ramdisk and the compressor.
