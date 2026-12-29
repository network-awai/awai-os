# Build record of RC 148 (AWAI-3061)

`build-record-1796450148.json` was written on 2026-12-24 by the read-only Function `build-record`
(`build-ops.mts`) from the finished target-files and the earlier target-files it was derived from.
Everything in it is read from those archives and from this repository.

| Tied to target-files `2b17d79b…3821c8c` | Result |
| --- | --- |
| Source manifest embedded in the image | 1,261 projects, none without a fixed revision |
| Kernel | `7.3.0-gaef13bd66e42`, configuration SHA-256 `6d1c8a7f…e42cef50` |
| Apps | 170, each with package, version and digest |
| Derivation | 16 target-files, 1796280975 to 1796450148, with the members each step changed |
| Patches | 20 found as they are, 3 found but changed again later, 45 not found |

**Not proven: the 45 patches.** "Not found" means that the source layers still on the build host do not
contain the patch. It does not say that the image lacks it. The source layer of the December 3 and 4
builds, the base of the shipping line, was not kept whole. The next full source build must keep its tree
until this Function has run on it.

## Receipt: record, repository and image together

`receipt-1796450148.json` (added 2026-12-29) is written by `build-record-verify.mts`. It checks the record against
the patches, `pinned-manifest.xml` and `ab/kernel-manifest.xml` of commit `0cb19783`, and joins the target-files to the
factory image through the [RC 148 release evidence](../awai-4683-rc148-qa-20261224/runs.json) and the fleet manifest.
Its status is `partial`: the 45 patches above stay unmeasured. That the image came from those target-files rests on the
release evidence; the image itself was not opened again.

```
node android/desktop/pc-ab-device/osdk/build-record-verify.mts \
  --record docs/evidence/awai-3061-20261224/build-record-1796450148.json \
  --runs docs/evidence/awai-4683-rc148-qa-20261224/runs.json \
  --fleet android/desktop/pc-ab-device/devices/fleets/7735hs-fleet-rc148.json \
  --check docs/evidence/awai-3061-20261224/receipt-1796450148.json
```
