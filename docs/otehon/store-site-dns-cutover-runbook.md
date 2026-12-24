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
| Pre-uploaded r115 Target | `dnslink=/ipfs/bafybeibtxl6vpgazan7qqrxzsmtsgiivmql4ipy2okysqwfk2iqygjmhma` (HTTP `200` on `https://yataverse.com/ipfs/...`, receipt `bafyreifhiyaa7an7bqz43t2mvyiudfztubesf3ak4hquwbaouw4b4pizxm`, generated at `evaluatedAt=1798114703`) |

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

Run this once from your Mac TTY (reads the token silently with `read -rs`; never puts the token in argv, shell history, or output). It writes `/home/gad/.config/awai-store-site-sync.env` (`0600`), triggers the immediate r115 cutover using the already-uploaded CID, enables `awai-store-site-sync.timer` (every 30 min), and verifies live `site-manifest.json`:

```sh
(read -rs -p 'Cloudflare DNS token (itonami.app): ' T; echo; printf 'CLOUDFLARE_ZONE_ID=ec18ec8afbbb85f0c0aabaaceeba5890\nYATAVERSE_CLI=/home/gad/workspaces/app-itonami-yataverse/bin/yataverse.mts\nAWAI_STORE_PUBLISH=1\nCLOUDFLARE_API_TOKEN=%s\n' "$T" | ssh gad 'umask 077 && cat > /home/gad/.config/awai-store-site-sync.env && chown gad:gad /home/gad/.config/awai-store-site-sync.env && sudo -u gad XDG_RUNTIME_DIR=/run/user/1000 AWAI_STORE_NOW=1798114703 env -C /home/gad/workspaces/awai-os /bin/sh -c "set -a; . /home/gad/.config/awai-store-site-sync.env; set +a; /home/gad/.local/bin/node store/site/sync-from-pointer.mts --publish --out /dev/shm/awai-store-site-sync --receipt-out /home/gad/.local/state/awai-store-site/last-receipt.json; rm -rf /dev/shm/awai-store-site-sync /dev/shm/awai-store-site-sync-cars" && sudo -u gad XDG_RUNTIME_DIR=/run/user/1000 systemctl --user enable --now awai-store-site-sync.timer' && unset T && sleep 5 && curl -sS https://store.itonami.app/site-manifest.json)
```

Expected live verification:
- `pointerSequence >= 6`, `catalogRevision >= 115`, `apps.length == 20`, `validity.expiresAtIso == "2027-01-15T16:34:45Z"`.
- Note: DNSLink answers are cached for up to 60 s and Worker responses for up to 300 s, so wait a few minutes if an edge cache still serves rev 109.

## 4. Rollback

Restore `_dnslink.store.itonami.app` (TXT, TTL `300`, DNS only) to:

```text
dnslink=/ipfs/bafybeig2il3xsh5otravyl7pwsy6qy2cxo73gteij6hercxsepxsv4glpy
```

And disable the timer on `gad` if needed:

```sh
ssh gad 'sudo -u gad XDG_RUNTIME_DIR=/run/user/1000 systemctl --user disable --now awai-store-site-sync.timer'
```

## 5. Future `r116+` Autonomous Snapshot Uploads on `gad`

`sync-from-pointer.mts` checks `GET https://yataverse.com/ipfs/<rootCid>` before calling `car-put`, so the r115 cutover above succeeds immediately without Yataverse write credentials on `gad`. For **future** `r116+` pointer updates to upload new CAR blocks autonomously from `gad`, also provision a dedicated `gad` writer identity for `yataverse.com` (either a dedicated Ed25519 `did:key` added to `CACAO_WRITER_DIDS` in `app-itonami-yataverse/worker/wrangler.jsonc` with its private key stored `0600` on `gad` / Kagitaba, or a scoped Yataverse SA write token in `/home/gad/.config/yataverse/`). Until then, `sync-from-pointer.mts` fails closed with `requiresOwner: true` and records `reason: "yataverse-write-auth-unavailable"` in `last-receipt.json`.
