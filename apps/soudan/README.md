# Soudan

相談前のメモを端末内で整理し、公的な相談窓口を案内する無料ツール。

Soudan organizes user-entered facts, dates, questions, and evidence into a consultation memo. It keeps a fixed legal disclaimer in every memo. Recipient information is entered manually. Soudan charges no fees and carries no advertising, referral arrangements, lawyer directory, or links to paid plans.

- App scope `network.itonami.soudan`
- Ontology RID `ri.ontology.yataverse.ontology.soudan`
- Tracking [AWAI-4003](https://linear.app/kotobalabs/issue/AWAI-4003), [AWAI-3232](https://linear.app/kotobalabs/issue/AWAI-3232), Soudan item 223

## Build and verify

Use Node 24 and pnpm 10.17.1.

```sh
pnpm --dir ../../packages/awai-ui install --no-lockfile
pnpm --dir ../../packages/awai-ui build
pnpm install --frozen-lockfile
pnpm test
pnpm build
pnpm build:tauri
```

Maker compiles `ontology.mts` to IR. `generate-sdk.mts` checks the supported IR, converts it and generates the pinned SDK and ontology binding. The distribution copies the canonical `app-descriptor.json` to `descriptor.json` and includes `ontology-binding.json`. Shell consumers must authorize the app scope and match the RID and digest to their trust configuration.

`pnpm check:public --release` remains blocked pending the verified domestic contact and applicable Legal/O10 approvals. The operator block stays at its pending text until Legal item #224 is settled.

## Data flow

| Input or operation | Handling |
| --- | --- |
| Memo, evidence metadata, manual recipient, audit | The standalone Web and Tauri frontends save to the app's localStorage entry on the device (`awai.shell.host.v1:network.itonami.soudan`) and load what is already saved there. |
| Evidence image | Hash locally and retain filename, size, capture time, and SHA-256 in the draft. Discard the image bytes after hashing. |
| Ontology queries and actions | The generated client uses an injected Fetch-compatible function at the fixed virtual origin. The allowlist covers bounded object sets, draft links and single actions. No subscription, OAuth, retry transport or remote endpoint is exposed by the adapter. |
| Text organization | Local checklist derived from the current draft. The distributed descriptor declares no external operations. Candidate cloud enablement requires approved processing-location and retention disclosures, an anonymization notice and fresh canonical broker consent. |
| Memo handoff | Web can download a plain-text memo in response to a human click. The default descriptor does not authorize X1 share or cloud inference. Synthetic tests exercise the prior each-operation broker controls separately. |
| Host-local storage | The host-only storage component requires an independent authorization and generation anchor, a qualified nonextractable key provider, durable nonce reservation and a single writer. It stages AEAD records and an authenticated commit manifest by ciphertext CID, reads back all blocks, then atomically updates the generation anchor. Missing keys, invalid CIDs and interrupted migration preserve the existing head. |
| MCP Apps and Agent Plugin | The MCP Apps embed and local Agent Plugin handler use the common SDK-backed store. Agent calls cannot authorize X1 or finalize draft deletion. |

The restricted guest rejects persistence until its host explicitly authorizes a qualified storage bridge. Android persistent storage is blocked on [KOTOBA-972](https://linear.app/kotobalabs/issue/KOTOBA-972), including a real-device conformance report bound to the vendored runtime digest. Device transfer requires a separately authorized encrypted flow.

`test/screen.test.mts` runs the page itself in jsdom, in Japanese and in English: a post record with a screenshot, the list for the lawyer, the six public contact points, and what stays on the device after a record is removed. Repository CI runs `pnpm test` as the gate `soudan`.

The test suite exercises the generated SDK, origin/RID/method rejection, ambient Fetch/WebSocket negative controls, host storage corruption and migration failure, restricted mount behavior and broker consent fixtures. Passing these checks does not qualify a browser worker/service-worker, Android WebView/native host, Awai OS guest/delegate, or a deployed Agent Plugin host. Those surfaces need independent transport and storage observations against the same artifact.
