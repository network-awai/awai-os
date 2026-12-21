# Verify an Awai OS PC image

The PC download bundle comprises an image, its release manifest and the
detached signature for that manifest. The manifest pins the image filename,
byte count, SHA-256 digest and source revision. The expected public key should
come from a trusted copy of this repository, independently of the download.

Install Node.js and place the downloaded image in the specified directory.

```sh
node android/desktop/pc-ab-device/osdk/sign-publish.mts function script --spec manifest.verify-pc -- \
  ./download/manifest.json ./download/manifest.sig \
  android/release-signing/keys/release-2026-11.pub ./download
```

Successful verification reports `signatureVerified: true`, `filesVerified: true`
and one image. If the command exits with an error, reacquire and verify the
bundle before installing it.

For release preparation, record the qualified image and full source revision:

```sh
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec manifest.make-pc -- \
  ./candidate/awai-os-pc.iso "$source_revision" ./candidate/manifest.json
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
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
node android/desktop/pc-ab-device/osdk/gates.mts plan verify-selinux-policy -- \
  "$prepared_target_files" "$signed_target_files" \
  --source-certs "$releasetools_workdir" --release-certs "$release_public_cert_dir" \
  --key-plan "$apk_key_plan" --key-plan "$nested_apk_key_plan"
# then: node android/desktop/pc-ab-device/osdk/gates.mts run verify-selinux-policy --receipt <receiptDigest from plan> -- <the same arguments>
```

Each key plan maps AOSP certificate paths without the `.x509.pem` suffix to
release certificate roles under `apkMapping`. The verifier uses public
certificates and emits their SHA-256 fingerprints. Archive the receipt with the
other signing checks, then qualify the signed candidate by booting it.

A signed tree can also be checked on its own, without the original certificates.
Extract the signed target-files and compare the policies with the certificates
that sign its APKs:

```sh
node android/desktop/pc-ab-device/osdk/gates.mts plan check-seinfo-certs -- "$signed_target_files_dir" \
  --apk bluetooth="$bt_apex/app/Bluetooth@BUILD/Bluetooth.apk" \
  --apk nfc="$nfc_apex/priv-app/NfcNciApex@BUILD/NfcNciApex.apk" \
  --apk sdk_sandbox="$adservices_apex/app/SdkSandbox@BUILD/SdkSandbox.apk" \
  --require bluetooth --require nfc --require sdk_sandbox
# then: node android/desktop/pc-ab-device/osdk/gates.mts run check-seinfo-certs --receipt <receiptDigest from plan> -- <the same arguments>
```

The three `--apk` paths come from `deapexer extract` of `com.android.bt`,
`com.android.nfcservices` and `com.android.adservices`. The command exits with an
error when a policy names another certificate for `platform`, `network_stack`,
`media` or a role passed with `--apk`. Run it before assembling media and again
after any repack of the signed tree. A mismatch gives the affected system apps
seinfo `default`; their zygote children abort and the device reboots with
`reboot,RescueParty` before Welcome. The 7735HS release 1796440390 failed this
way on the device ([AWAI-3612](https://linear.app/kotobalabs/issue/AWAI-3612)).

The `make` and `verify` commands remain available for the
[derived development image](../desktop/derived-image/README.md).

## Stage the unsigned archive before local signing

Run the keyless preparation on the build host and use the unsigned SHA-256 from
the build record. The host needs Python 3 and Info-ZIP `zip`.

```sh
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec prepare-target-files -- \
    "$UNSIGNED_TARGET_FILES" "$PREPARED_TARGET_FILES" \
    --source-sha256 "$UNSIGNED_TARGET_FILES_SHA256"
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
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

For a protected (v3) Generic NVMe A/B archive, add `--require-protected-pc`.
Preparation then checks the two packaged fstab copies, the raw `/misc` entry,
the OTA block labels and the hardware detector, and refuses archives that
contain the isolated QA ADB service. Other archives are prepared without these
checks. `prepare-target-files.py --inspect-protected-pc TARGET_FILES` inspects
the layout without writing a prepared archive.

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

## Choose the 7735HS release signing route

Use local block storage for Android releasetools scratch. Exclude direct
VirtioFS mounts and SSH/NBD from new signing scratch. Direct VirtioFS failed
while extracting a product APEX. The SSH/NBD fixture took 113.390 seconds
for 256 MiB of direct writes plus `fdatasync`.

Keep the existing Lima and loop-ext4 route available for the active batch
and as an explicitly selected fallback. Qualify native x86_64 Linux with
local block storage for the next Android signing and verification run.
Use the same pinned inputs and verify the resulting signatures, payload
contents, and signing-key custody before switching.

Use macOS arm64 as the next candidate for EFI Authenticode signing. A
fixture signed with `osslsigncode` passed independent `sbverify` and
booted under OVMF with Secure Boot enabled. Validate the exact
product-signed EFI independently before switching product signing from
the existing `sbsign` route. This route covers PE/COFF EFI files.

For wired OTA payload generation, verify that the command actually submits
a request to GAD. AOSP resolves host tools beside the real executable
before consulting `PATH`. A symlink to the original
`ota_from_target_files` therefore keeps selecting the original
`delta_generator` even when `--path` points elsewhere. Test a pinned copy
of the executable beside the intended wrapper in private scratch. Read back
the input digests and the payload receipt before reporting the run as wired.
The release signer keeps the Android OTA signing key and verifies the
completed package.

The [OSDK route decisions](https://github.com/network-awai/app-itonami-yataverse/pull/159)
and [release timing record](https://linear.app/kotobalabs/issue/AWAI-4259)
hold the measurements and qualification status.

### Verify the wired payload path before the next signing run

Stage the pinned `ota_from_target_files` copy and the intended
`delta_generator` wrapper as executable files in the same private directory.
Obtain their hashes from the trusted tool and wrapper records. The check applies
the adjacent-file rule of the
[AOSP host tool resolver](https://android.googlesource.com/platform/build/+/refs/heads/main/tools/releasetools/common.py#253).
Qualify the pinned releasetools revision against that rule.

```sh
node android/desktop/pc-ab-device/osdk/gates.mts plan verify-wired-payload -- select \
  --runner "$WIRED_TOOL_DIR/ota_from_target_files" \
  --runner-sha256 "$OTA_FROM_TARGET_FILES_SHA256" \
  --wrapper "$WIRED_TOOL_DIR/delta_generator" \
  --wrapper-sha256 "$WIRED_WRAPPER_SHA256"
# then: node android/desktop/pc-ab-device/osdk/gates.mts run verify-wired-payload --receipt <receiptDigest from plan> -- <the same arguments>
```

`selection-verified` confirms the pinned adjacent executable. For a separate
keyless qualification, use an empty working directory and submit an approved
test request with the preflighted tools. Retain its raw request SHA-256 at
dispatch. Get that run's receipt SHA-256 from the authenticated worker connection
before copying the returned files, and record when the worker returned it.
Derive the expected partition count from the approved input manifest. Verify
the received bytes locally.

```sh
node android/desktop/pc-ab-device/osdk/gates.mts plan verify-wired-payload -- verify-dispatch \
  --request "$RAW_DISPATCH_REQUEST" --request-sha256 "$DISPATCH_REQUEST_SHA256" \
  --receipt "$WORKER_RECEIPT" --receipt-sha256 "$WORKER_RECEIPT_SHA256" \
  --payload "$RETURNED_PAYLOAD" --partitions "$EXPECTED_PARTITION_COUNT"
# then: node android/desktop/pc-ab-device/osdk/gates.mts run verify-wired-payload --receipt <receiptDigest from plan> -- <the same arguments>
```

`dispatch-receipt-verified` confirms that the receipt binds the raw request to
the expected partition count and the returned payload bytes. The expected
receipt digest relies on the authenticated worker connection. This local
check precedes the normal OTA signature verification. Keep both JSON results
with the worker timestamp and qualification evidence.

Adopt the wired route only after both checks pass for the same keyless run
and the authenticated GAD worker returns that run's receipt. Local fixtures
qualify the verification commands. A missing authenticated receipt or either
failed check keeps the route unqualified. Use an approved fallback for the
new run and carry out the normal OTA signature verification. Existing batches
continue on their selected route.
