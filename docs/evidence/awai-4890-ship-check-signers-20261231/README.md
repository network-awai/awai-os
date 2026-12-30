# The signers of 1796450147 and 1796450149 (AWAI-4890)

Read on 2026-12-31 from the two target-files archives on gad, without changing them. `user-release-keys` had passed for both
builds on the values of `build.prop` alone. Now it also reads who signed every APK and APEX.

| Build | target-files SHA-256 | APKs, APEXes and APKs inside | Not read | Public AOSP key | `user-release-keys` |
| --- | --- | --- | --- | --- | --- |
| 1796450147 | `aabd8081accd4da601633b5c94e34e9b5c3bbc9d3a0a8d4a608683e64598f624` | 256 | 0 | 22 | fail |
| 1796450149 | `d036a7e3c716f42f24037d4316c3d33327b1ec4d34ddf08d073783b0271527e4` | 260 | 0 | 23 | fail |

All have the same certificate, the AOSP `testkey` (`a40da80a…f5dc`): the `AwaiWagaraIconOverlay*` APKs, and in 1796450149
`AwaiFrameworkDefaultsOverlay` as well. The names are in [`public-1796450147.json`](public-1796450147.json) and
[`public-1796450149.json`](public-1796450149.json). The CTS shim APEX and the two APKs inside it are exempt: AOSP ships them
with a public key on purpose.

## How it was read

1. `read-image-signers` (runs `read-image-signers.20261230232812` and `read-image-signers.20261230232902`) ran
   `read_signers.py` on each archive. SHA-256 of the readings: `652755c9…20de` and `f144f3ae…6d85`.
2. `signer_check.py public READING.json TARGET_FILES_SHA256` compared the certificates with
   [`aosp-public-certificates.json`](../../../android/release-signing/product/aosp-public-certificates.json), 176
   certificates from the AOSP source whose private key is public.

## What follows

- `ship-os-7735hs.json` keeps the first measurements and has the new ones under `later`. The last one counts.
- `releases/awai-meiji-1796450147.json` stays as it was written: a draft that repeats a pass the profile no longer has. The
  check on pull requests accepts it as a draft. It cannot be published.
- 1796450149 cannot pass the publish gate: this criterion fails, and four more were never measured. It needs a build in which
  these 23 parts have a key of the product.
- 1796450148 and every build before 1796450147 are `unknown` for this criterion, because nobody read their signers.
- The customer index still offers 1796450145, 1796450146 and 1796450147, as before. The gate keeps accepting the three for this
  one criterion; otherwise no change to the feed could be deployed. No other build gets this exception.
- That the next PC candidate passes is not shown here. There is no such candidate yet.
