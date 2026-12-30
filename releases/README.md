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

**Each target names the awai-os commit its image was built from (`awaiOs`).** The commit comes from
`android/desktop/manifest/builds/<target>-<build>.json`, which has one only when the whole image was built
from an empty output directory and from source staged from that commit. With `null` the target cannot be
published, and the file says what is missing. No build before 1796452002 shows a commit.

Two targets of one release may name different commits. Then nothing that a target is built from may have
changed between its commit and the newest one in the release; the target's
[source record](../android/desktop/manifest/README.md#the-source-of-one-product-awai-4866) lists what that
is. The options and scores are in
[`release-source-decision.mts`](../android/desktop/pc-ab-device/osdk/release-source-decision.mts).

```bash
cd android/desktop/pc-ab-device/osdk
node release-record.mts refresh --in ../../../../releases/<tag>.json   # copy the results and the source commits
node release-record.mts dry-run --in ../../../../releases/<tag>.json   # may it be published, and as what
node release-record.mts check                                          # what CI runs on every pull request
```

These commands never create a tag or a release. `state` is `draft`, `published` or `withdrawn`. A draft
may wait for results; a published record must keep passing, or be withdrawn. When a criterion of a draft was measured as passed and a
later measurement says otherwise, the draft stays as it was written; `check` accepts it, and it cannot be published. `awai-meiji-1796450147`
is such a draft: its image has parts with the public AOSP test key (AWAI-4890).

## Publishing

Only the `publish-common-release` Action of `sign-publish.mts` publishes a release. Put the files in one
directory under the names in the record (for example
`gh release download <from.tag> -p <from.name> -O DIR/<name>`), then:

```bash
node sign-publish.mts validate --action publish-common-release --tag <tag> --dir DIR --issue AWAI-NNNN
node sign-publish.mts execute --run RUN_ID --receipt DIGEST --approval REF   # REF: the owner's approval
node sign-publish.mts function common-release-agreement                      # do records and releases agree?
```

- The record must be on merged `main` as a draft. The Action reads it, the ship profiles and the target
  list from `main`, and checks `requirePublishable` at validate, at execute and once more just before the
  release becomes visible.
- Each file must have the size and SHA-256 of the record, and each OTA manifest must be signed and name
  its target's OTA.
- The files go to a GitHub draft, which the public cannot see. It becomes a release only after GitHub
  reports the same sizes and SHA-256 values and no other file.
- If a run stops early, run validate and execute again: it continues from the draft.
- The run ends with a pull request that sets the record to `published`. Until that is merged,
  `common-release-agreement` reports the difference.

The per-model tags (`awai-meiji-7735hs-<build>-os-ota`) stay. Installed units update from those assets,
and a record names the one each artifact comes from (`from`).

`awai-meiji-1796450147.json` is a dry-run record. Its source commit is not shown, so it cannot be published, and no
tag or release with that name exists.
