`indexes.json` is the audit copy of the Worker index. Each key is
`{device}/{installed-build}` and maps to an Updater offer array. An empty array
withdraws the offer. Generate both copies with [the publish command](../README.md#publish-an-offer).

`vm-arm64-builds.json` is the audit copy of the ARM64 Awai VM builds catalog
served at `/v1/vm/arm64/builds.json` (`awai-vm-arm64-builds/v1`). Update and
validate both copies with [the VM catalog workflow](../README.md#arm64-vm-builds-catalog).
