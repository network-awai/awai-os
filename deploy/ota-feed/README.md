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

1. In the [PC OTA release workflow](../../android/desktop/pc-ab-device/README.md#updater-feed-in-the-release-build-awai-3064),
   verify the signed ZIP and take its SHA-256 from the verification record.
   Stage the exact bytes under the digest-qualified name for the release asset.

   ```sh
   ASSET="$STAGING_DIR/$SIGNED_OTA_SHA256.zip"
   cp "$VERIFIED_OTA_ZIP" "$ASSET"
   node android/release-signing/manifest.mjs make-ota \
     "$ASSET" "$SOURCE_REVISION" "$STAGING_DIR/ota-manifest.json"
   ```

   Have the release operator sign the manifest using the existing Awai Ed25519
   release-signing workflow. Keep the manifest and detached signature with the
   release record.

2. Attach the staged ZIP to a public Awai OS release. For a new release, upload
   to a draft before it is published. Keep published payload names and bytes
   stable and publish a new asset for any new digest.

   ```sh
   gh release upload "$RELEASE_TAG" "$ASSET" --repo network-awai/awai-os
   OTA_URL="https://github.com/network-awai/awai-os/releases/download/$RELEASE_TAG/$(basename "$ASSET")"
   ```

   For the optional raw route, commit the verified ZIP with a normal Git blob
   on a branch, land the artifact PR, and retrieve the **landed** commit SHA.
   Use `https://raw.githubusercontent.com/network-awai/awai-os/<40-hex>/<path-to-zip>`
   as `OTA_URL`. The local filename must match the URL.

3. Generate the index with Python 3.11+ and Node.js. The command uses the Awai
   release public key to verify the manifest and compares its signed source
   revision with the approved source commit from the signing record. It uses
   `updater-feed.py make-index` logic for ZIP integrity and metadata. The ZIP
   must declare a target incremental build that differs from `--incr`, the
   installed build in the feed path. Before writing the index, it compares
   the public ZIP header, the signed payload metadata, the payload properties
   and the payload tail with the same byte ranges in the local ZIP. Both the
   ranged and full responses must use the identity representation and declare
   consistent bounds. The full response must also match the ZIP's length and
   SHA-256.

   ```sh
   python3.11 deploy/ota-feed/scripts/publish-index.py "$ASSET" \
     --artifact-url "$OTA_URL" --sha256 "$SIGNED_OTA_SHA256" \
     --manifest "$STAGING_DIR/ota-manifest.json" --manifest-signature "$OTA_MANIFEST_SIGNATURE" \
     --source-revision "$SOURCE_REVISION" \
     --device virtio_x86_64 --incr "$INSTALLED_BUILD" \
     --release-type "$RELEASE_TYPE" --version "$RELEASE_VERSION"
   ```

   For a delta, add `--source-build "$INSTALLED_BUILD"`. Review and commit the
   generated JSON audit and Worker index together. To withdraw the offer,
   rerun with `--withdraw --device virtio_x86_64 --incr "$INSTALLED_BUILD"` in
   place of the publication arguments.

4. Deploy the index Worker, then check the exact device/build path against the
   audit index from the deployed revision. Run the same check after a withdrawal.

   ```sh
   wrangler deploy -c deploy/ota-feed/wrangler.jsonc
   python3.11 deploy/ota-feed/scripts/publish-index.py --verify-deployed \
     --device virtio_x86_64 --incr "$INSTALLED_BUILD"
   ```

   The readback checks the local Worker index against the audit, then requires
   HTTP 200, JSON, `Cache-Control: no-store`, and an exact match for the
   audited offers. It reports the response digest and does not write an index.
   An explicit empty entry can confirm that the endpoint offers no update.
   The result does not identify a deployed Worker version.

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

Rollback. For any later deploy (a previous version exists):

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
node --test deploy/ota-feed/test/*.test.js android/release-signing/manifest.test.mjs
PYTHONDONTWRITEBYTECODE=1 python3.11 -m unittest discover -s deploy/ota-feed/test
sh deploy/ota-feed/test/test-updater-policy.sh
node deploy/ota-feed/serve.mjs
```

## First-unit OTA integration boundary

`src/worker.js` dispatches first-unit requests only on the HTTPS origin in
`FIRST_UNIT_ORIGIN`. The public pilot host keeps its current routes and
data. The private index points back to the gated ZIP route. The Worker
accepts these inputs from its environment:

- `FIRST_UNIT_ARTIFACT` is JSON with `device`, `installedBuild`, `sha256`,
  `bytes`, R2 `key` and upload `version`. Prepare this pin from the signed
  release record and the exact verified upload.
- `FIRST_UNIT_BUCKET` is a private R2 binding. The Worker checks the
  configured upload version and size on HEAD and GET and serves ranged
  reads directly from the binding. Replacement versions fail closed.
  A resumed range can bind to the ZIP digest ETag with `If-Range`. A
  mismatched validator gets no package bytes.
- `FIRST_UNIT_AUTHORITY` is an internal service binding. It maps the
  fingerprint from verified, non-revoked Cloudflare `request.cf.tlsClientAuth`
  metadata to an app-scoped identity. The POST takes the fingerprint, private
  origin, model, installed build and digest, and returns `{identity, grant}`
  from the current enrollment and authoritative allowlist. The service must
  enforce the designated issuer and credential scope. Client headers and
  query parameters supply no identity. The same authority is checked
  again after storage access and before the Worker returns the response.

The Worker entry point tests use a synthetic R2 binding and test-only
connection metadata to exercise this path in Node. Release provisioning
must tie the signed pin to the checked upload version before serving.
[R2 binding API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)
[Cloudflare client certificate variables](https://developers.cloudflare.com/ssl/client-certificates/client-certificate-variables/)

The authority Worker in `src/first-unit-authority.js` is a service binding
target only. Its deployment requires `workers_dev = false`, disabled preview
URLs and no routes or custom domains. Restrict the service binding to the
trusted delivery Worker. The authority's internal URL alone does not authenticate
the caller. Bind its policy database as `FIRST_UNIT_POLICY`. Every decision
opens a fresh `first-primary` session for a single lookup.
[D1 sessions](https://developers.cloudflare.com/d1/worker-api/d1-database/#withsession)

The authority endpoint only reads. The designated stop operator uses the
separate `operators/stop-first-unit.sql` statement through an approved write
path. Bind the exact origin, device, installed build, digest, fingerprint,
subject and generation. One returned row confirms the exact active grant was
stopped. Zero rows means no matching active grant was changed. The operator
identity and restricted write permissions remain deployment prerequisites.
After a stop commits, new requests and requests awaiting their final authority
check are denied. A response already authorized and streaming can finish.

The host authenticates each request and supplies its verified app-scoped
device subject and enrollment generation separately from the request. The
apply host supplies the same kind of authenticated identity from its trusted
session. The grant reader resolves current eligibility for the fixed
model/build/digest and returns the eligible subject, generation, state and
expiry in epoch milliseconds. An unavailable decision denies access. The
same gate checks again after package verification and immediately before
handing off to A/B. A denied apply returns only a status and a fixed reason,
such as `{"status":"denied","reason":"stopped"}`. The A/B adapter still owns
durable acceptance receipts and interrupted-update recovery.

The manifest verifier must validate the release signature and approved source
revision and return the verified ZIP pin. The apply gate copies the downloaded
bytes into an immutable Blob, checks the signed size and SHA-256, and passes the
same input object to the Android package-signature and A/B adapters. The
fixture exercises an Ed25519 manifest signature, with substitutes for the
Android signature verifier and A/B installer.

### Android Updater

`configure-release` also applies the first-unit Android patch.
`UpdaterApplication.onCreate` selects the build's mode before update checks
start. The packaged `awai_first_unit_private` resource defaults to false. The PC
build accepts `AWAI_FIRST_UNIT_OTA_MODE=private` for the explicit first-unit
variant. The normal build selects `public`, including on a reused source
checkout. Private build artifacts use the separate
`awai-virtio-g2-first-unit-private/` prefix.
Verify the packaged mode on the fixed target-files with
`updater-feed.py verify-target-files --first-unit-mode private` before enrollment.
The receipt records the packaged Updater APK's SHA-256 and length.
A private build reads its explicit enrollment from app-private,
device-protected preferences. Mode selection survives removal of the enrollment
record, so a missing or invalid enrollment leaves the private feed empty.

The trusted in-process enrollment caller must obtain explicit approval for
the private HTTPS origin, release digest, target build, timestamp and SDK,
and the device subject, current generation, expiry, Android Keystore alias
and leaf certificate fingerprint. The app commits pending before consulting
that approval port and activates only after checking the approved key entry.
Cancel and clear remove the grant while retaining the local generation floor.
After activation, Updater reads the registration on the next app startup.
Offer and apply checks reopen the approved alias and compare its leaf
fingerprint. The private key remains in Android Keystore.

In private mode the existing Updates refresh uses the authenticated private index. The
existing Download and Resume actions stage and verify the ZIP. The existing
Install confirmation calls UpdaterService and applies only a staged package.
The default application mode continues to use the public pilot. A configured
private mode with unavailable credentials shows no remote offer. Private ZIPs
stay in app-private staging and cannot be exported from the update screen.

The dedicated transport rejects redirects and resumes only on the exact digest
validator, length and range.
The descriptor pins the input for the size and SHA-256 checks,
`RecoverySystem.verifyPackage`, signed OTA metadata checks and A/B handoff
via the existing UpdateEngine. The signed target must have a newer timestamp
and a different incremental build. The signed metadata also binds the device
and, for incremental OTAs, the source build.

The installer persists a pending intent before a fresh authorized HEAD.
A denial makes zero Binder calls. A returning A/B call writes an acceptance
receipt with the existing installing marker. After a crash or restart, the
installer reconciles against the installed incremental build and timestamp
and reconnects to a known active installation. An ambiguous intent remains
held for reconciliation and is never submitted again. The private path performs
no automatic reboot. Public pilot, normal UI and Recovery keep their existing
entry points. The current first-unit transaction is single-use.

The host regression covers discovery, Download, Install, staging, transport
validation and the handoff sequence with substitute signature, durable store
and A/B ports. The Android adapter calls the real platform APIs. APK, rendered
UI, descriptor-backed Binder handoff, persistence across Android restarts and
device verification remain open.
[Android UpdateEngine API](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android16-release/core/java/android/os/UpdateEngine.java)

For standalone APK qualification, start with a clean Updater checkout at
`1445c6104ffb33123d4e449a60e3c054ed5a9ee0`, apply
`configure-release` with the existing pilot feed, and use JDK 21, Android SDK
36 and the pinned Gradle 9.2.0 wrapper. Run the Updater's
`pull-system-libs.sh <matching Soong out>` before `./gradlew :app:assembleDebug`.
The debug package is `org.lineageos.updater.dev`. The matching platform build
must supply `framework.jar`, `SettingsLib.jar` and `SpaLib.jar`. An Android
SDK installation by itself cannot supply those inputs or the privileges needed
for device execution.

Production integration still needs the trusted registration caller and
approval authority, an enrolled app-accessible Keystore key and an approved
private release resource overlay. The local generation floor persists across
normal restarts and logical clear. Full app-data removal requires fresh
authority approval against the current generation. Edge mTLS, authoritative
revocation and audit handling, private routing and R2 still need deployment
and qualification. A HEAD and a local
Binder call are separate operations. Qualify that boundary against stop and
revocation before rollout. The checked-in Worker configuration has no
private route or bindings.
