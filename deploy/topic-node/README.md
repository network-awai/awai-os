# Topic services on an Awai node

`relay.awai.network` (link answers) and `mailbox.awai.network` (compute orders, ADR 0051 D2) keep
ciphertext under a random topic for a short time and pass it to open streams. Until 2026-12-05 both ran as
Cloudflare Workers with one Durable Object per topic. ADR 0031 decision 1 (owner 2026-11-07, `:32`, `:41`,
`:426`) rules Durable Objects out: a relay is a stateless Worker or runs on the user's node. A
store-and-forward relay keeps state, so both now run as one Node process each on an Awai node
([AWAI-4280](https://linear.app/kotobalabs/issue/AWAI-4280)). This is the same shape as the inference
gateway in ADR 0037: loopback service, public name through a Cloudflare Tunnel or a tailnet, no Durable
Objects or R2.

| File | What it is |
| --- | --- |
| `http.mts` | Serves a fetch-style handler on a loopback port; caps the body it reads |
| `../awai-link/relay/relay.mts`, `serve.mts` | The relay: routes, limits and CORS as before |
| `../awai-mailbox/mailbox.mts`, `serve.mts` | The mailbox: routes, limits and ciphertext-only rule as before |
| `run-relay.mts`, `run-mailbox.mts`, `*.env` | Entries and settings for `awai-topic@.service` |
| `awai-topic@.service` | systemd unit: `DynamicUser`, loopback only, output to `null` |
| `cloudflared.example.yml` | Tunnel ingress for both names; IDs not created |

## What stays the same, and what changes

- Same: the routes (`POST /<topic>`, `GET /<topic>/json`, and `/v1/` on the relay), topic form, body
  limits, message counts, lifetimes, CORS (relay only), and that nothing is logged or kept besides the
  ciphertext and its expiry.
- New: a cap for the whole process (`*_MAX_STORED_BYTES`, `*_MAX_STREAMS`); past it the service answers
  503 and stores nothing. A Durable Object isolated each topic; one process needs this bound instead.
- New: a client that disconnects ends its stream at once; a client that stops reading is dropped after 64
  queued events.
- Changed: a restart of the process loses the live messages. A Durable Object kept them until expiry
  (at most 10 minutes on the relay, 1 hour on the mailbox). Senders already handle expiry the same way.

## Tests

```bash
node --test deploy/awai-mailbox/test/mailbox.test.mts   # 14
node --test deploy/awai-link/test/relay.test.mts        # 12
node --test deploy/topic-node/test/http.test.mts        # 2, real sockets
```

Evidence (2026-12-05, Apple M1 Max, macOS, Node 26.0.0): 14, 12 and 2 pass. Each mutation below makes
the named test fail (negative controls, run with `MAILBOX_MODULE` or `RELAY_MODULE` pointing at a changed
copy):

| Service | Mutation | Failing test |
| --- | --- | --- |
| mailbox | take any body | only base64url ciphertext is stored |
| mailbox | no one-hour clamp | the sender's expiry is kept, clamped to one hour |
| mailbox | deliver expired messages | an expired message is not delivered |
| mailbox | send a CORS header | no CORS header is sent |
| mailbox | hold 17 messages | a topic holds at most 16 live messages |
| mailbox | drop the process cap | the whole process is bounded |
| mailbox | keep the sender's address | the store holds the ciphertext and its expiry, and nothing else |
| mailbox | sweep timer does nothing | the sweep timer itself removes each message |
| relay | count characters, not UTF-8 bytes | a body over 4 KiB is refused in UTF-8 bytes |
| relay | hold 9 messages | a topic holds at most 8 messages |
| relay | never expire | a topic expires 10 minutes after its last message |
| relay | no CORS | answers carry the CORS headers; OPTIONS answers the preflight |
| relay | drop the process cap | the whole process is bounded |
| relay | accept an empty body | an empty body is refused |
| relay | keep the first expiry timer | the expiry timer drops the topic 10 minutes after the last message |
| relay | stream on a `TransformStream` (the Worker shape; observed before the fix) | over HTTP, a closed stream is released |

Run against the old mailbox `worker.js`, all 14 tests fail: it has no `createMailbox`, and the source check finds the Durable Object.

## Cutover (not done; each step needs the owner's approval)

1. Choose the Awai node that runs both services, and install the unit at a merged main commit.
2. Create the Tunnel and its ingress (`cloudflared.example.yml`), with request logging off.
3. Check the node through the Tunnel on a test name: `deploy/awai-link/check-relay.mjs` for the relay,
   the live checks in `deploy/awai-mailbox/README.md` for the mailbox.
4. Move `relay.awai.network` and `mailbox.awai.network` from the Worker custom domains to the Tunnel.
5. Delete the Workers `network-awai-relay` and `network-awai-mailbox` and their Durable Object class
   `Topic`, then remove `worker.js` and `wrangler.jsonc` from `deploy/awai-link/relay` and
   `deploy/awai-mailbox`. Live messages at that moment are lost, as on a restart.

Until step 5 the live Workers still use Durable Objects. ADR 0031 is met only after the cutover.
