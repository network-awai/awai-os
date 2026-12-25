# `store.itonami.app` DNS Cutover & Auto-Sync Activation Runbook (Zero Secrets)

> **Read this first (since 2026-12-25).** `store.itonami.app` is served by the Worker `store-site` on the route
> `store.itonami.app/*`, not from the DNS record below. **While that route exists, changing `_dnslink.store.itonami.app` does
> not change the page**, and neither do `store-site-cutover activate` and its timer.
>
> - **A new release (r118 and later):** upload the page (`store/site/sync-from-pointer.mts --publish`), put its root in `SITE_ROOT` of
>   `worker/store-site/wrangler.jsonc` in `network-awai/app-itonami-yataverse`, merge, and deploy that Worker from main.
>   No DNS token is needed. Nothing updates the page by itself.
> - **To go back one release:** deploy the Worker with the previous `SITE_ROOT`.
> - **To go over to the DNS record (sections 2 to 4):** set the record to the current root first, then delete the route
>   `store.itonami.app/*`. Today the record still names r109, so deleting the route alone brings r109 back.

Status of the DNS way: **staged and dry-run verified on `gad`, not active** (`AWAI-4412` / `AWAI-3758`). Never store API tokens, OAuth tokens, or private keys in Git, logs, or receipts (`ADR-0093`).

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
| Pre-uploaded r118 Target | `dnslink=/ipfs/bafybeia5x5bu4jqgsrm2h3zqxleyfran7rtnmgouybu2xds6tsitpcv3au` (HTTP `200` on `https://yataverse.com/ipfs/...`, receipt `bafyreihbwm5balb24wb362v7b6m7dcx3zt62oqlja6lwsee73hbvudne2q`, generated at `evaluatedAt=1798165785`) |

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

The page changes only after the route `store.itonami.app/*` is deleted (see the top of this page). Run this once from your Mac TTY. It asks for the token without echo and sends it over ssh stdin; the token is never in argv, shell history, or output ([`gad-cutover.mts`](../../store/site/gad-cutover.mts)). It writes `/home/gad/.config/awai-store-site-sync.env` (`0600`), brings the checkout on `gad` to `main`, triggers the immediate r118 cutover using the already-uploaded CID, and enables `awai-store-site-sync.timer` (every 30 min):

```sh
node android/desktop/pc-ab-device/osdk/host-ops.mts plan store-site-cutover -- activate
node android/desktop/pc-ab-device/osdk/host-ops.mts run store-site-cutover --receipt <receiptDigest> -- activate
```

Then read `https://store.itonami.app/site-manifest.json`.

Expected live verification:
- `pointerSequence >= 9`, `catalogRevision >= 118`, `apps.length == 20`, `validity.expiresAtIso == "2027-01-24T02:29:44Z"`.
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

## 5. Future `r119+` Autonomous Snapshot Uploads on `gad`

`sync-from-pointer.mts` checks `GET https://yataverse.com/ipfs/<rootCid>` before calling `car-put`, so the r118 cutover above succeeds immediately without Yataverse write credentials on `gad`. For **future** `r119+` pointer updates to upload new CAR blocks autonomously from `gad`, also provision a dedicated `gad` writer identity for `yataverse.com` (either a dedicated Ed25519 `did:key` added to `CACAO_WRITER_DIDS` in `app-itonami-yataverse/worker/wrangler.jsonc` with its private key stored `0600` on `gad` / Kagitaba, or a scoped Yataverse SA write token in `/home/gad/.config/yataverse/`). Until then, `sync-from-pointer.mts` fails closed with `requiresOwner: true` and records `reason: "yataverse-write-auth-unavailable"` in `last-receipt.json`.
