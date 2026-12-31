# Hataraku (`network.awai.hataraku`)

The part of Awai OS that offers an agent API to the programs of its own machine after every start, and does paid jobs of
others once the owner has agreed
([AWAI-4961](https://linear.app/kotobalabs/issue/AWAI-4961)). Test units on chain 31337 only; they have no value.

This folder holds the rules (`core`, plain Java), the Android app with its screen, the model engine's build and the checks. For
buyers, in Japanese: [GUIDE.ja.md](GUIDE.ja.md).

| Part | New or reused |
| --- | --- |
| States, records, refusal names, consent | reused: `ontology/otehon/ai-server-*.mts` of network-awai-apex. `test/vectors.json` holds the app to them |
| Mailbox | reused: `deploy/awai-mailbox`, unchanged. The reader is new, because `ProviderMailboxTransport` hands on only the first message of a poll |
| Model engine | reused: llama.cpp at the pin of `apps/murakumo/pins.json`, built for x86_64 by `engine/build-engine.mts` |
| Machine's side of the loop (`Node`), own door (`Face`), sealed letters (`Mail`, `Hpke`) | new |
| Android app: keys (`Keys`), model processes (`Engine`), what runs when (`Machine`), start with the computer (`BootReceiver`) | new |
| Screen (`MainActivity`); which state says what (`core/Show`); its drawing from the same texts and colours (`design/draw.mts`) | new |

Where it runs and why: `android/desktop/pc-ab-device/osdk/agent-server-decision.mts`.

## What holds

- The machine only calls out. A job comes sealed through the mailbox, from an asker on the list, with the desk's signed note that the price lies on the test ledger.
- Every step is on the disk before anything follows from it. A receipt is made once; the same job again gets the same answer.
- The text of a job stays in memory. The disk gets digests, and the answer sealed to the asker for about a day. After a stop, once nothing is open any more, these answers go at once.
- After each job the engine is told to forget it (`Chat.forget`). It then cannot build on that text any more; the memory itself is not overwritten.
- Jobs come only from askers that were on the list when the owner agreed and still are. A newer version with a longer list needs a new agreement for the new ones.
- The key of the machine's own mailbox lies in the state file and does not change. Whoever has the disk and has also kept old letters from the mailbox can read them.
- A stop holds from the press on (`core/Press`), also while the disk is slow or full, while the key store signs, and while the owner types the PIN for something they pressed before. What was pressed before a stop does not count after it. The page says so while a stop is not on the disk. If the power goes before there is room again, the computer comes back as it was before the press.
- Android shows the notification with "Stop everything" only after `POST_NOTIFICATIONS` was granted. The screen asks for it. An image that brings the app along has to grant it, because the app runs before anybody opened the screen.
- The own door listens on 127.0.0.1:18900 and refuses web pages. It is not open to the local network.
- **Every app on the computer that may use the network can use the own door, without a key.** Android 17 asks both sides for `USE_LOOPBACK_INTERFACE`: an app made for Android 17 has to name it in its manifest, and gets it without a question to the owner.
- Own use starts with the first power-on and without a question, but only on a computer without a battery. On a phone, a tablet or a laptop nothing starts and nobody is asked to lend.
- Two model processes, one for the owner and one for jobs, each behind a socket file only this app can open. While the owner asks something, the one for jobs stands still.
- The machine's key signs by itself. The owner's key signs only within 30 seconds after the screen lock was opened; the key store enforces it. The test wallet is a third key and lies in the storage that opens with the lock. Nothing of value may go to its address.
- Every press that agrees, goes on after a stop or changes the wallet asks for the screen lock again.
- "Only at night" is signed with the time zone of that moment. Where the clocks change, it is an hour off until the owner agrees again.
- The GPU is used when it gives a right answer, the CPU otherwise.
- A model file is read in full once, and again when the engine gives no right answer. A file that spoiled is then named as the wrong one.
- A person cannot set these limits yet: the share of the processor and the memory, the amount of data per month, and a temperature. The agreement therefore names none of them. The machine rests when Android gives a heat warning.
- A machine whose processor is not in `machines.json` takes no jobs, because its power is not known.

## Build

`engine/build-engine.mts` makes the model engine on Linux, `build.mts` puts the APK together on any computer with the Android
SDK in a few seconds. The head of each file says how to start it.

The APK carries the SDK's debug signature. Without `--network` it knows no desk and cannot lend. It carries no model: it looks for
a file of `apps/murakumo/catalog.json` in its own folder `files/models` and in `/product/etc/hataraku/models`.

## Checks

```
node android/desktop/pc-ab-device/osdk/gates.mts ci hataraku    # the ontology's records, HPKE, the door, the decisions
```

`test/loop.mts` (its head says how to start it) plays the whole loop and everything that can go wrong in it with the real mailbox, the desk
(`ontology/lib/agent-server-desk.mts`) and Anvil. It needs `anvil`, `forge` and a JDK, and it is not in CI. It replaces Android, the
key store and the model; `check/app.mts` checks those on a virtual device, with a hard power cut, a full disk, a key store that hangs and a wrong model file.
