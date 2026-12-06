# Awai link services

What a phone needs to link a device (`archive/nixos/docs/otehon/login-0.6.0.md`), in the Cloudflare account that holds
the `awai.network` zone.

| Part | URL | What it is |
| --- | --- | --- |
| `relay/` | `relay.awai.network` | Carries ciphertext. `relay.mts` runs on an Awai node behind a Tunnel ([topic-node](../topic-node/README.md), AWAI-4280). The live Worker and its Durable Object (`worker.js`) retire at the cutover |
| `site/` | `awai.network/link/` | The phone page, as static files with no Worker code |

The relay speaks the two ntfy routes that `awai.link.v1` uses, so the Otehon test image can keep using ntfy.
A message lasts 10 minutes, up to 4 KiB and 8 messages per topic. Nothing is logged.

```bash
ln -s ../otehon/shell/node_modules node_modules
node check-relay.mjs https://relay.awai.network
```

```bash
node --test test/relay.test.mts
```

`deploy.sh` publishes the phone page only. The relay is installed on a node as `awai-topic@relay`; see
[topic-node](../topic-node/README.md).
