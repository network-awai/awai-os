# `store.itonami.app` DNS Cutover & Auto-Sync Activation Runbook (Zero Secrets)

Status: **Staged and dry-run verified on `gad`** (`AWAI-4412` / `AWAI-3758`). Never store API tokens, OAuth tokens, or private keys in Git, logs, or receipts (`ADR-0093`).

## 1. Verified Cloudflare Zone & Scope Check (2026-12-24)

Read-only check via `wrangler` OAuth (`zone:read` only, token never printed):

| Field | Value |
| --- | --- |
| Account | `cloud-kotoba` (`4da88288dc30d9ee257f319d3c33ecf0`) |
| Zone | `itonami.app` |
| Zone ID | `ec18ec8afbbb85f0c0aabaaceeba5890` |
| Zone Status | `active` |
| Nameservers | `everton.ns.cloudflare.com`, `vivienne.ns.cloudflare.com` |
| `GET /zones?name=itonami.app` | HTTP `200` (`zone:read` granted) |
| `GET /zones/ec18ec8a.../dns_records?type=TXT&name=_dnslink.store.itonami.app` | HTTP `403` (`code: 10000`) — **`Zone:DNS:Read` is missing** |
| `Zone:DNS:Edit` on `wrangler` OAuth | **Missing** |

Current live DoH TXT record & pre-uploaded target CID:

| Item | Value |
| --- | --- |
| Record | `_dnslink.store.itonami.app` (TXT, DNS only, TTL `300`) |
| Current / Rollback | `dnslink=/ipfs/bafybeig2il3xsh5otravyl7pwsy6qy2cxo73gteij6hercxsepxsv4glpy` (snapshot SHA-256 `31c2dd344d10f584a11a04efbb2486f4d87e86a3f154d44e87fff465489de1fa`) |
| Pre-uploaded r117 Target | `dnslink=/ipfs/bafybeifeqb65behwrfgbbkt5gky7pcp2ehnq4vevdp4drfs6wfatdpiuae` (HTTP `200` on `https://yataverse.com/ipfs/...`, receipt `bafyreidxn6wwwwy2cj67rv6durljf5ry2ryarvizabxclc5szpxakxejci`, generated at `evaluatedAt=1798159496`) |

## 2. Exact Cloudflare API Token Permissions Needed

Create one Custom API Token in Cloudflare Dashboard (`cloud-kotoba` account) and save it in **Kagitaba** (`ADR-0093`):

- **Account**: `cloud-kotoba` (`4da88288dc30d9ee257f319d3c33ecf0`)
- **Permissions**:
  - `Zone` → `DNS` → `Edit`
  - `Zone` → `DNS` → `Read`
  - *(Optional)* `Zone` → `Zone` → `Read` — not required once `CLOUDFLARE_ZONE_ID=ec18ec8afbbb85f0c0aabaaceeba5890` is set
- **Zone Resources**:
  - `Include` → `Specific zone` → `itonami.app` (`ec18ec8afbbb85f0c0aabaaceeba5890`)

## 3. Single-Command Cutover & Auto-Sync Activation

Run this once from your Mac TTY. It asks for the token without echo and sends it over ssh stdin; the token is never in argv, shell history, or output ([`gad-cutover.mts`](../../store/site/gad-cutover.mts)). It writes `/home/gad/.config/awai-store-site-sync.env` (`0600`), brings the checkout on `gad` to `main`, triggers the immediate r117 cutover using the already-uploaded CID, and enables `awai-store-site-sync.timer` (every 30 min):

```sh
node android/desktop/pc-ab-device/osdk/host-ops.mts plan store-site-cutover -- activate
node android/desktop/pc-ab-device/osdk/host-ops.mts run store-site-cutover --receipt <receiptDigest> -- activate
```

Then read `https://store.itonami.app/site-manifest.json`.

Expected live verification:
- `pointerSequence >= 8`, `catalogRevision >= 117`, `apps.length == 20`, `validity.expiresAtIso == "2027-01-24T00:44:46Z"`.
- Note: DNSLink answers are cached for up to 60 s and Worker responses for up to 300 s, so wait a few minutes if an edge cache still serves rev 109.

## 4. Rollback

Restore `_dnslink.store.itonami.app` (TXT, TTL `300`, DNS only) to:

```text
dnslink=/ipfs/bafybeig2il3xsh5otravyl7pwsy6qy2cxo73gteij6hercxsepxsv4glpy
```

And disable the timer on `gad` if needed:

```sh
node android/desktop/pc-ab-device/osdk/host-ops.mts plan store-site-cutover -- stop-timer
node android/desktop/pc-ab-device/osdk/host-ops.mts run store-site-cutover --receipt <receiptDigest> -- stop-timer
```

## 5. Future `r118+` Autonomous Snapshot Uploads on `gad`

`sync-from-pointer.mts` checks `GET https://yataverse.com/ipfs/<rootCid>` before calling `car-put`, so the r117 cutover above succeeds immediately without Yataverse write credentials on `gad`. For **future** `r118+` pointer updates to upload new CAR blocks autonomously from `gad`, also provision a dedicated `gad` writer identity for `yataverse.com` (either a dedicated Ed25519 `did:key` added to `CACAO_WRITER_DIDS` in `app-itonami-yataverse/worker/wrangler.jsonc` with its private key stored `0600` on `gad` / Kagitaba, or a scoped Yataverse SA write token in `/home/gad/.config/yataverse/`). Until then, `sync-from-pointer.mts` fails closed with `requiresOwner: true` and records `reason: "yataverse-write-auth-unavailable"` in `last-receipt.json`.
