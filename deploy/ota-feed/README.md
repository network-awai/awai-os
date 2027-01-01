# Awai PC pilot OTA feed

`ota.awai.network/v1/pc/pilot/{device}/{incr}/builds.json` serves the mutable
index as `application/json` with `Cache-Control: no-store`. An unknown device
or installed build receives `[]`, the same response as a withdrawn offer.

GitHub release assets serve the ZIP bytes directly. The index holds the public
download URL, SHA-256, size, and A/B streaming ranges. GitHub redirects that
URL to an HTTPS CDN URL with a short-lived signed query. Keep the stable release
URL in the feed. Release tags and assets can change. Pin the bytes with the
signed manifest's SHA-256 and size. The publisher and Updater's full-download
verification compute SHA-256 from the received bytes. The GitHub ETag differs
from the actual SHA-256. During streaming, UpdateEngine verifies the A/B
payload signature and hashes from the signed payload metadata. It reads the
required ranges of the ZIP, so it cannot verify the hash of the entire ZIP.

Yataverse is suitable for blocks up to 16 MiB, including index snapshots. The
Yataverse OTA payload route is impossible for larger ZIPs. A 32 MiB raw PUT
returned HTTP 413 and a GET for a file path in an imported CAR returned 404.
[Transport measurements](../../docs/evidence/ota-payload-release-assets-20261124.md)

| ZIP size | Transport |
| --- | --- |
| Up to 100 MiB | GitHub release asset, or a commit-pinned raw URL in `network-awai/awai-os` |
| Above 100 MiB and below 2 GiB | GitHub release asset |
| 2 GiB or larger | Split installer archives into release assets under 2 GiB. For A/B OTA, use a qualifying smaller signed package, such as a delta. Updater requires one range-addressable ZIP per offer. |

GitHub warns on regular Git files over 50 MiB and rejects those over 100 MiB.
Release assets must be under 2 GiB.
[Git file limits](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github)
[Release limits](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)

Itonami Store APK updates use a separate client. Its `AutoUpdater` expects
HTTP 200 and reads the full APK into memory, so keep dapp APKs small. The
system Updater and AOSP UpdateEngine stream A/B OS updates and require HTTP 206
for range requests.

## Publish an offer

Every step runs as an Ontology SDK Action of
[`sign-publish.mts`](../../android/desktop/pc-ab-device/osdk/sign-publish.mts)
(codex:osdk-sign-publish): `validate` (VALIDATE_ONLY) prints a receipt, and
`execute --run RUN_ID --receipt DIGEST` (VALIDATE_AND_EXECUTE) runs the step only
with that receipt, within 30 minutes and on unchanged facts. Each run is
recorded in the hash-chained audit (`~/github/workspaces/claude/awai-sign-publish-audit/runs.jsonl`).
`publish-index.py`, `manifest.mts make-ota`, `gh release` and `wrangler deploy`
are the implementation of these Actions; do not run them directly. The Actions
publish to the pilot feed only: a device other than `Generic_x86_64`, a URL
outside a `network-awai/awai-os` prerelease asset, or a change to any file other
than `indexes/indexes.json` and `src/indexes.js` is refused.

For current 7735HS releases, use `Generic_x86_64` and the incremental ID of the
installed A/B build. The feed key must match the device and build ID read from
that installation.

1. In the [PC OTA release workflow](../../android/desktop/pc-ab-device/README.md#updater-feed-in-the-release-build-awai-3064),
   verify the signed ZIP and take its SHA-256 from the verification record.
   Stage the exact bytes as `$STAGING_DIR/$SIGNED_OTA_SHA256.zip`, then make and
   sign the release manifest. `make-ota-manifest` requires the digest-qualified
   name and a source revision on `origin/main`; `sign-ota-manifest` signs with
   `release-2026-12` from the 21mbp Keychain (owner decision 2026-12-19) and
   refuses a key that does not match `keys/release-2026-12.pub`.

   ```sh
   node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action make-ota-manifest --build "$BUILD" --asset "$ASSET" \
     --revision "$SOURCE_REVISION" --out "$STAGING_DIR/ota-manifest.json" [--policy policy.json]
   node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
   node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action sign-ota-manifest --build "$BUILD" --manifest "$STAGING_DIR/ota-manifest.json"
   node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
   node android/desktop/pc-ab-device/osdk/sign-publish.mts function manifest-verify --manifest "$STAGING_DIR/ota-manifest.json"
   ```

   To set an update policy (AWAI-4294), pass a JSON file as `--policy`. All
   fields are optional, but the file may not be empty:
   `minimumBuild` (installed builds below this incremental must update),
   `deadline` (UTC time like `2027-01-31T00:00:00Z` after which the restart is not
   deferred), `mandatory` (`true` or `false`) and `deferHours` (AWAI-4295: how many
   hours, 1 to 720, the restart may wait once the update is ready). Every OTA
   manifest signs `deferHours`: when the policy file leaves it out, `make-ota` takes
   it from `android/release-signing/ota-restart-window.json` (168 hours for a normal
   update, 72 for a `mandatory` one; decided 2026-12-19, AWAI-4295). The policy is
   signed with the manifest. The publisher copies the exact signed manifest and its
   signature into the offer as `awai_manifest` and `awai_manifest_signature` (base64).
   A device reads the policy only from a manifest whose signature it verified with
   the pinned release key, never from other offer fields. `minimumBuild` and
   `deadline` remain owner decisions per release; leave them out until they are made.

2. Attach the staged ZIP to a public Awai OS prerelease. A new release needs a
   target commit on `origin/main`, a title and a notes file. Keep published
   payload names and bytes stable and publish a new asset for any new digest:
   an existing name with other bytes is refused, and the Action reads the asset
   back (size, digest, prerelease) after the upload.

   ```sh
   node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action upload-release-asset --build "$BUILD" --tag "$RELEASE_TAG" --asset "$ASSET" \
     [--target "$COMMIT" --title "$TITLE" --notes-file notes.md]
   node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
   export OTA_URL="https://github.com/network-awai/awai-os/releases/download/$RELEASE_TAG/$(basename "$ASSET")"
   ```

3. Generate the index with Python 3.11+, Node.js and the pinned AOSP release
   tools (`--tools-dir` puts their `bin` and `lib64` on the path). The publisher
   checks the Awai manifest signature and requires Android package and payload
   signatures over the same OTA, using the Android OTA certificate and both
   signed target-files from the release record. The installed archive must match
   the feed's build. The target must be newer and its root AVB rollback index
   must meet or exceed the installed archive's. It verifies the public byte
   ranges at the OTA payload metadata, payload tail, and properties offsets, as
   well as the full download, before writing the index. The Action runs it in a
   clean checkout and keeps the result only if the two pilot index files alone
   changed, and only the requested `Generic_x86_64` key.

   ```sh
   node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action publish-index --build "$BUILD" --asset "$ASSET" \
     --artifact-url "$OTA_URL" --sha256 "$SIGNED_OTA_SHA256" \
     --manifest "$STAGING_DIR/ota-manifest.json" --manifest-signature "$STAGING_DIR/ota-manifest.json.sig" \
     --ota-certificate "$ANDROID_OTA_CERT" --ota-certificate-sha256 "$ANDROID_OTA_CERT_SHA256" \
     --target-files "$SIGNED_TARGET_FILES" --target-sha256 "$SIGNED_TARGET_FILES_SHA256" \
     --source-target-files "$INSTALLED_TARGET_FILES" --source-sha256 "$INSTALLED_TARGET_FILES_SHA256" \
     --checker "$AOSP_OTA_CHECKER" --tools-dir "$AOSP_TOOLS" \
     --device Generic_x86_64 --incr "$INSTALLED_BUILD" \
     --release-type "$RELEASE_TYPE" --version "$RELEASE_VERSION"
   node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
   ```

   For a delta, add `--source-build "$INSTALLED_BUILD"`. To withdraw the offer,
   validate with `--withdraw --device Generic_x86_64 --incr "$INSTALLED_BUILD"` in
   place of the publication arguments.

4. Land the index through a squash-merged PR, then deploy the Worker from the
   merged `main` and read the offer back. `feed-pr` requires a checkout at
   `origin/main` whose only changes are the pilot index files, and only opens the
   PR. `merge-feed-pr` merges it, and refuses until `awai-vm/osdk-cicscd-toc` and
   `awai-vm/apk` are both green on its head commit (AWAI-5007). `deploy-feed-worker`
   requires a clean checkout at `origin/main`, passing Worker checks, the owned
   account, and that every change to `deploy/ota-feed` since the last deploy is a
   pilot index change; it records the version to roll back to, deploys, and
   compares each changed key live with the merged index (HTTP 200, `no-store`).

   ```sh
   node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action feed-pr --build "$BUILD" --incr "$INSTALLED_BUILD" \
     --branch "awai-4296-offer-$BUILD" --title "ota-feed: offer $BUILD to $INSTALLED_BUILD" --issue AWAI-4296
   node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
   # when both checks are green (validate says so):
   node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action merge-feed-pr --build "$BUILD" --pr "$PR_NUMBER" --issue AWAI-4296
   node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
   # after the PR merged, in a clean checkout of origin/main:
   node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action deploy-feed-worker --build "$BUILD" [--since "$LAST_DEPLOYED_COMMIT"]
   node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
   node android/desktop/pc-ab-device/osdk/sign-publish.mts function feed-readback --device Generic_x86_64 --incr "$INSTALLED_BUILD"
   ```

   `--since` is needed only before the first recorded deploy; later runs take
   the commit of the last `deploy-feed-worker` run from the audit.

## Publish a PC installer ISO

The installer feed is `https://ota.awai.network/v1/pc/pilot/{device}/iso.json`.
It returns `[]` when no installer is offered. An offer contains the stable release
asset URL, the base64-encoded exact manifest bytes, and the base64-encoded
detached Ed25519 signature. Installed PCs still use `builds.json` for A/B updates.

1. After release acceptance, stage the verified ISO as `<sha256>.iso` and use
   `node android/release-signing/manifest.mts make-iso "$ISO" "$DEVICE" "$SOURCE_REVISION" "$MANIFEST"`.
   Sign the manifest with the existing Awai release key and attach the ISO to
   the Awai OS prerelease with the `upload-release-asset` Action (under 2 GiB).
2. Generate the index through the `publish-index` Action with `--iso`. The
   publisher checks the signed device, local ISO bytes, public download digest
   and public byte ranges before writing the same audit and Worker index files
   used for OS OTA publication (key `iso:<device>`).

   ```sh
   node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action publish-index --iso --build "$BUILD" --device "$DEVICE" \
     --asset "$ISO" --artifact-url "$ISO_URL" --sha256 "$ISO_SHA256" \
     --manifest "$MANIFEST" --manifest-signature "$SIGNATURE"
   node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
   ```

3. Land and deploy with `feed-pr`, `merge-feed-pr` and `deploy-feed-worker` as above, and read
   back the device's `iso.json` (`node android/desktop/pc-ab-device/osdk/sign-publish.mts function feed-readback --device "$DEVICE" --incr iso`).
   Before using or mounting an ISO, decode `manifest` to the original JSON bytes
   and save `signature` in base64. Run `node android/release-signing/manifest.mts verify-iso "$MANIFEST" "$SIGNATURE" "$RELEASE_PUBLIC_KEY" "$ISO_DIRECTORY"`
   and compare the returned `device` with the intended PC target.

To withdraw the ISO without changing available OS updates, validate
`publish-index` with `--iso --withdraw --device "$DEVICE"` and redeploy the index.

## Customer OTA feed

`https://ota.awai.network/v1/pc/{device}/{incr}/builds.json` serves the
isolated customer OTA index (`deploy/ota-feed/indexes/customer-indexes.json` and
`deploy/ota-feed/src/customer-indexes.js`) as `application/json` with
`Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. It supports
`GET` and `HEAD` (other methods return HTTP 405 with `Allow: GET, HEAD`). Unlike
the pilot feed, unknown devices, unpromoted `<incr>` values, query strings, and
`/v1/pc/{device}/iso.json` fail closed with HTTP 404 (`{"error":"not-found"}`).

Every customer offer is strictly separate from `indexes.json` / `src/indexes.js`
so unpromoted pilot builds never leak to customers. Both the Worker test suite
and `sign-publish.mts` `deploy-feed-worker --customer-change true` verify that
every promoted target build is `8/8` `ship` in `ship-os-7735hs.json`, not in
`UNSHIPPABLE` (`1796450140`–`1796450142`, `1796450144`, `1796450148`, `1796450149`), not in the rehearsal
range (`1796450900`–`1796450999`), and carries a valid `release-2026-12`
Ed25519-signed `awai_manifest`. Deploying a customer feed change requires
`--customer-change true` and an explicit owner approval reference
(`--approval`).

### Promoted build: `1796450147` (`orca:item:1473#e25388`)

- Approved on `orca:item:1473#e25388` (`2026-12-21T19:26 JST`) for `1796450147`
  only (`ship-os` `8/8` `ship`, PR `#1374` `ddbd6085`, ZIP SHA-256
  `3b0845d4283182ce06ce764f151131577d6b284b2aeea292b4dd38e3cc8fa014`, size
  `1319000479`, `ota-manifest.json` `4152e98d...`, signature `0abd244b...`,
  `deferHours: 168`, `rehearsal: false`, `release-2026-12`).
- Source mappings:
  - `Generic_x86_64/1796450146` -> `1796450147` (live-verified on
    `7735hs-609cbf` `slot a -> slot b`).
  - `Generic_x86_64/1796450147` -> `[]` (HTTP 200 up-to-date response).
  - `Generic_x86_64/1796450143` -> `1796450145` and
    `Generic_x86_64/1796450145` -> `1796450146` preserved (safe verified
    chain `143 -> 145 -> 146 -> 147`).
  - `140`–`142`, `144` (`UNSHIPPABLE`), pre-`143`, rehearsal builds, unknown
    devices, query strings, and customer `iso.json` are excluded (HTTP 404).
- The GitHub release `awai-meiji-7735hs-1796450147-os-ota` remains
  `isPrerelease: true` so existing pilot `upload-release-asset` invariants and
  asset URLs stay intact; the ZIP asset supports anonymous HTTP 302 -> 206 Range
  downloads without authentication.

### Promoted build: `1796450146` (`orca:item:1447#e24992`)

- Approved on `orca:item:1447#e24992` (`2026-12-21T16:41 JST`) for `1796450146`
  only (`ship-os` `8/8` `ship`, PR `#1361` `2f07814a`, ZIP SHA-256
  `f75eade90991b1797dd5e711b575cc6acb8403304e928d9f6eb5346c0ca7b6f7`, size
  `1318959594`, `ota-manifest.json` `c41011a7...`, signature `0f545a04...`).
- Source mappings:
  - `Generic_x86_64/1796450145` -> `1796450146` (live-verified on
    `7735hs-609cbf` `slot b -> slot a`).
  - `Generic_x86_64/1796450146` -> `[]` (HTTP 200 up-to-date response).
  - `Generic_x86_64/1796450143` -> `1796450145` preserved (safe verified
    two-hop `143 -> 145 -> 146`; zero unverified `143 -> 146` jumps).
  - `140`–`142`, `144` (`UNSHIPPABLE`), pre-`143`, rehearsal builds, unknown
    devices, query strings, and customer `iso.json` are excluded (HTTP 404).
- The GitHub release `awai-meiji-7735hs-1796450146-os-ota` remains
  `isPrerelease: true` so existing pilot `upload-release-asset` invariants and
  asset URLs stay intact; the ZIP asset supports anonymous HTTP 302 -> 206 Range
  downloads without authentication.

### Promoted build: `1796450145` (`orca:item:1422#e24673`)

- Approved on `orca:item:1422#e24673` (`2026-12-21T13:16 JST`) for `1796450145`
  only (`ship-os` `8/8` `ship`, PR `#1342` `85aa32c7`, ZIP SHA-256
  `c369078cd9f7d64b589daf3aae2c5657cbf26a1ee5291ac81b024e5e77523b5f`, size
  `1318897820`, `ota-manifest.json` `3741393d...`, signature `9bc5eb83...`).
- Source mappings:
  - `Generic_x86_64/1796450143` -> `1796450145` (both root AVB rollback index
    `5`, location `0`; verified via `updater-feed.py verify_ota` in PR `#1336`).
  - `Generic_x86_64/1796450145` -> `[]` (HTTP 200 up-to-date response).
  - `1796450144` (`UNSHIPPABLE`), `132`/`134`/`137`/`138` (unverified direct
    jumps), and customer `iso.json` are excluded (HTTP 404).
- The GitHub release `awai-meiji-7735hs-1796450145-os-ota` remains
  `isPrerelease: true` so existing pilot `upload-release-asset` invariants and
  asset URLs stay intact; the ZIP asset supports anonymous HTTP 302 -> 206 Range
  downloads without authentication.

## ARM64 VM builds catalog

`https://ota.awai.network/v1/vm/arm64/builds.json` serves the version-selectable
ARM64 Awai VM system-image catalog as `application/json` with
`Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. It supports
`GET` and `HEAD`, rejects query strings with HTTP 404, and rejects other HTTP
methods with HTTP 405 (`Allow: GET, HEAD`).

The audit copy lives in `deploy/ota-feed/indexes/vm-arm64-builds.json` and the
Worker bundle module is `deploy/ota-feed/src/vm-arm64-builds.js`.

### Schema (`awai-vm-arm64-builds/v1`)

```json
{
  "schema": "awai-vm-arm64-builds/v1",
  "device": "lineage_sdk_awai_arm64",
  "abi": "arm64-v8a",
  "builds": []
}
```

Each entry in `builds` is sorted by `datetime` descending (newest first) and
contains:

- `id`: unique build identifier (e.g. `awai-meiji-arm64-avd-1796540000`)
- `version`: release version string (e.g. `24.0`)
- `buildId`: build identifier (e.g. `1796540000`)
- `datetime`: positive integer unix timestamp
- `apiLevel`: string in `N` or `N.M` format (e.g. `37.0`)
- `tagId`: must be `"awai"`
- `channel`: `"pilot"`, `"stable"`, or `"dev"`
- `url`: `https://...` URL pointing to a `.zip` archive (no query or fragment)
- `sha256`: 64 lowercase hexadecimal characters
- `size`: positive integer byte count
- `notes`: optional non-empty string

When no signed ARM64 AVD release asset has been approved for publication yet,
`"builds"` stays `[]`.

### Publish, withdraw, and validate VM builds

Use `deploy/ota-feed/scripts/publish-vm-builds.py` to update both
`indexes/vm-arm64-builds.json` and `src/vm-arm64-builds.js` deterministically.

1. Add or update (idempotent upsert by `--id`) an approved build entry:

   ```sh
   python3.11 deploy/ota-feed/scripts/publish-vm-builds.py --add \
     --id "$BUILD_ENTRY_ID" \
     --version "$RELEASE_VERSION" \
     --build-id "$BUILD_ID" \
     --datetime "$BUILD_UNIX_TIMESTAMP" \
     --api-level "$API_LEVEL" \
     --tag-id awai \
     --channel pilot \
     --url "$ASSET_HTTPS_URL" \
     --sha256 "$ASSET_SHA256" \
     --size "$ASSET_BYTES" \
     --notes "Optional release note"
   ```

   You can also pass `--entry path/to/entry.json` (or `--entry -` for stdin)
   instead of individual field flags, and `--dry-run` to preview the rendered
   catalog without writing files.

2. Withdraw a published version by ID:

   ```sh
   python3.11 deploy/ota-feed/scripts/publish-vm-builds.py --withdraw --id "$BUILD_ENTRY_ID"
   ```

3. Validate schema compliance and JSON-vs-JS synchronization:

   ```sh
   python3.11 deploy/ota-feed/scripts/publish-vm-builds.py --validate
   ```

4. Deploy to production (`wrangler deploy -c deploy/ota-feed/wrangler.jsonc`)
   **only after explicit owner approval**. This is not the pilot OTA path: the
   `deploy-feed-worker` Action refuses a deploy that changes anything but the
   pilot index files, so a VM catalog change is deployed under its own approval:

   ```sh
   wrangler deploy -c deploy/ota-feed/wrangler.jsonc
   curl -fsS -D- "https://ota.awai.network/v1/vm/arm64/builds.json"
   ```

## Boot reports

`POST /v1/report` (AWAI-4332) stores the boot report that the Awai PC Updater
sends once per boot (`updater-boot-report.patch`). Only units listed in
`src/report.js` (SHA-256 of `ro.serialno` mapped to the unit id) are stored, in
the `BOOT_REPORTS` KV namespace as `boot/<unit>/<receivedAt>`. Each report
expires after 90 days. The Worker keeps no IP address and no headers, and it
does not store the serial hash. An unknown unit gets 404, and a malformed or
larger-than-512-byte body is refused. Reports are not authenticated: treat one
as the unit's unverified claim. Cross-check it with a readback before it counts
as acceptance evidence. There is no public read path; the owner reads reports
with `wrangler kv key list --binding BOOT_REPORTS --remote --prefix boot/<unit>/`.

## Deploy record and rollback

Production deploy of 2026-11-24 (measured). Worker `awai-ota-feed` in
account `cloud-kotoba` (`4da88288dc30d9ee257f319d3c33ecf0`), zone
`awai.network` (`2a66cffc76aec17a25057816481c8ee2`). Worker Version ID
`263618ff-32a3-4e1d-9f4e-c1cfc587b9b2`, deployed 2026-11-24T00:05:24Z
from merge commit `f5b363beab1365ba94f531bc4116ae25e9a74113` (pull
request #484, head `1b5287cf`), wrangler 4.167.0. This was the first
deploy: the Worker did not exist before it, so there is no previous
version. The config has no `account_id`, so `CLOUDFLARE_ACCOUNT_ID`
must be set when more than one account is available.

Before the deploy, `ota.awai.network` was an R2 custom domain on bucket
`awai-os-ota` (SSL active). A custom domain cannot be attached while
the hostname already has records, so that R2 custom domain was detached
only; the R2 objects were not deleted (7 objects, 961,584,407 bytes).

Verification after the deploy:

```sh
curl -sS -D- https://ota.awai.network/v1/pc/pilot/virtio_x86_64/awai-pilot-ota-target-202611210724/builds.json
```

gave HTTP 200, `content-type: application/json`, `content-length: 2`,
`cache-control: no-store`, `x-content-type-options: nosniff`, body
`[]`. An unknown device/build path answered 200 with `[]`; `/` gave 404
`{"error":"not-found"}`; POST gave 405. The former R2 payload path
`.../v1/pc/pilot/packages/.../full.zip` gave 404 (closed). TLS from
`openssl s_client -connect ota.awai.network:443` showed `CN=awai.network`
issued by Google Trust Services WE1. `INDEXES = {}` at this revision, so
every index answers `[]`; payload bytes come from GitHub release
assets.

Rollback. A `deploy-feed-worker` run records the version it replaced
(`rollbackVersion` in its result; `node android/desktop/pc-ab-device/osdk/sign-publish.mts show --run RUN_ID`).
For any later deploy (a previous version exists):

```sh
wrangler rollback --name awai-ota-feed
```

or `wrangler versions list --name awai-ota-feed` then
`wrangler rollback --name awai-ota-feed <VERSION_ID>`. Re-run the
verification commands above afterwards.

For this first deploy (no previous version), delete the Worker to free
the hostname and re-attach the R2 custom domain:

```sh
wrangler delete --name awai-ota-feed
```

```
POST /accounts/<account>/r2/buckets/awai-os-ota/domains/custom
{"domain":"ota.awai.network","zoneId":"2a66cffc76aec17a25057816481c8ee2","enabled":true,"minTLS":"1.2"}
```

Confirm the restore: the former payload path answers 200 with
961,474,941 bytes and the index path answers `[]` from R2. A hostname
belongs to either R2 or the Worker, never both; always detach before
attaching, and never delete R2 objects while switching.

## Local tests

```sh
node --test deploy/ota-feed/test/*.test.js android/release-signing/manifest.test.mts
PYTHONDONTWRITEBYTECODE=1 python3.11 -m unittest discover -s deploy/ota-feed/test
python3.11 deploy/ota-feed/scripts/publish-vm-builds.py --validate
sh deploy/ota-feed/test/test-updater-policy.sh
node deploy/ota-feed/serve.mjs
```
