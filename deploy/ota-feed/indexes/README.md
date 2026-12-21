`indexes.json` is the audit copy of the Worker pilot index. Each key is
`{device}/{installed-build}` and maps to an Updater offer array. An empty array
withdraws the offer. Generate both copies with [the publish command](../README.md#publish-an-offer).

`customer-indexes.json` is the isolated audit copy of the customer OTA feed
index served at `/v1/pc/{device}/{incr}/builds.json`. Its Worker module is
`src/customer-indexes.js`. Unknown devices, unpromoted builds, query strings, and
`iso.json` return HTTP 404. Only `8/8` `ship`, non-`UNSHIPPABLE`, non-rehearsal,
`release-2026-12` signed offers may be promoted, with explicit owner approval
(see [Customer OTA feed](../README.md#customer-ota-feed)).

`vm-arm64-builds.json` is the audit copy of the ARM64 Awai VM builds catalog
served at `/v1/vm/arm64/builds.json` (`awai-vm-arm64-builds/v1`). Update and
validate both copies with [the VM catalog workflow](../README.md#arm64-vm-builds-catalog).
