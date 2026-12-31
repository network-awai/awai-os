# Agent server (`network.awai.server`)

The part of Awai OS that offers an agent API and does paid jobs after every start, once the owner has agreed
([AWAI-4961](https://linear.app/kotobalabs/issue/AWAI-4961)). Test units on chain 31337 only; they have no value.

This folder holds the rules (plain Java, no Android), the model engine's build and the checks. The Android app follows.

| Part | New or reused |
| --- | --- |
| States, records, refusal names, consent | reused: `ontology/otehon/ai-server-*.mts` of network-awai-apex. `test/vectors.json` holds the app to them |
| Mailbox | reused: `deploy/awai-mailbox`, unchanged. The reader is new, because `ProviderMailboxTransport` hands on only the first message of a poll |
| Model engine | reused: llama.cpp at the pin of `apps/murakumo/pins.json`, built for x86_64 by `engine/build-engine.mts` |
| Machine's side of the loop (`Node`), own door (`Face`), sealed letters (`Mail`, `Hpke`) | new |

Where it runs and why: `android/desktop/pc-ab-device/osdk/agent-server-decision.mts`.

## What holds

- The machine only calls out. A job comes sealed through the mailbox, from an asker on the list, with the desk's signed note that the price lies on the test ledger.
- Every step is on the disk before anything follows from it. A receipt is made once; the same job again gets the same answer.
- The text of a job stays in memory. The disk gets digests, and the answer sealed to the asker.
- The key of the machine's own mailbox lies in the state file and does not change. Whoever has the disk and has also kept old letters from the mailbox can read them.
- The own door listens on 127.0.0.1 and refuses web pages. It is not open to the local network.

## Checks

```
node --test android/agent-server/test/core.test.mts          # CI: the ontology's records, HPKE, the door
node android/agent-server/test/loop.mts --apex <network-awai-apex> --classes <compiled classes>
```

`loop.mts` plays the whole loop and everything that can go wrong in it with the real mailbox, the desk
(`ontology/lib/agent-server-desk.mts`) and Anvil. It needs `anvil`, `forge` and a JDK, and it is not in CI. It replaces Android, the
key store and the model; those are checked on a virtual device.
