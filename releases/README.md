# Release records

One Awai OS release can cover several targets. It has one tag, `awai-<codename>-<build>`
(for example `awai-meiji-1796450147`, where the build is the newest one it contains), and one
record here with the same name. The targets are listed in
[`android/desktop/products.json`](../android/desktop/products.json).

A record holds, for each target, its build, its artifacts with size and SHA-256, and the result of
every ship criterion. The results come from the target's ship profile
(`android/desktop/pc-ab-device/osdk/ship-os-<target>.json`).

**A release is publishable only when every required criterion of every target in it is `pass`.**
`unknown` counts as not passed. So does a build or a criterion that nobody measured.

```bash
cd android/desktop/pc-ab-device/osdk
node release-record.mts refresh --in ../../../../releases/<tag>.json   # copy the results from the ship profiles
node release-record.mts dry-run --in ../../../../releases/<tag>.json   # may it be published, and as what
node release-record.mts check                                          # what CI runs on every pull request
```

These commands never create a tag or a release. A program that publishes one must call
`requirePublishable` first. `state` is `draft`, `published` or `withdrawn`. A draft may wait for
results; a published record must keep passing, or be withdrawn.

The per-model tags (`awai-meiji-7735hs-<build>-os-ota`) stay. Installed units update from those assets,
and a record names the one each artifact comes from (`from`).

`awai-meiji-1796450147.json` is a dry-run record. No tag or release with that name exists.
