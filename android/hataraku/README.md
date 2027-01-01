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
| Encrypted way for other computers (`core/Tls`) and the program on their side (`connect/`) | new; TLS itself is that of Android and of Node.js |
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
- The own door listens on 127.0.0.1:18900 and refuses web pages.
- **Other computers of the same network** come in only after the owner opened the door for them, with the screen lock (`core/Lan`, `Place`). Then the app also listens on the one address it has on the cable or on Wi-Fi, never on all addresses, a VPN or mobile data. A network counts when it gives the computer a private IPv4 address (RFC 1918). It takes callers of the same subnet only, and each request needs the key: 160 random bits. The app's open storage has only the key's SHA-256; the key itself lies in the storage that opens with the lock. Another key, one press on "Close" or "Stop everything" cuts off whoever is inside, also while the app is reading a model.
- **That way in is encrypted** (TLS 1.3, or 1.2 for older programs; `core/Tls`, AWAI-5011). The machine makes its certificate itself, with a key that never leaves the key store of Android. Nobody can know that certificate beforehand, so the machine proves it: the caller sends 32 random bytes, and the machine answers with an HMAC over them and the public key of this very connection, made with the digest of the network key. A machine that only took the address cannot do that, and one that passes everything on to the real machine gets a proof for a certificate it does not have.
- On the caller's computer [`connect/connect.mts`](connect/connect.mts) does this check. The apps there talk to it at `http://127.0.0.1:18900/v1` with the key from the screen. It sends neither the key nor a word of the question before the proof is right, keeps nothing on the disk and has no switch that leaves the check out. Nobody compares a fingerprint: the key they type in anyway is the check. `--certificate` writes the proven certificate to a file, for a program that can check it by itself. Decision with scores: `AWAI_5011_DECISION`.
- **Whoever has the key can pose as the machine**, because the key is the proof. In the same network such a person can read what others ask, if they also lead the traffic to themselves. `connect.mts` keeps to the public key it met first until it is started again, so this works only against a program that starts while that person is already in between. The key goes only to people who may read each other's questions; one key per person would end this and does not exist yet. Listening alone is not enough, also with the key and also later.
- **An old key goes on proving things to a computer that still uses it.** After "Make a new key" the machine itself refuses the old one, but somebody who knows it can pose as the machine to a computer where nobody has typed the new one. So `connect.mts` is stopped on every computer first.
- A program that sends the key to `https://…` without checking the certificate is as badly off as without encryption. The door cannot see that. The guide names only the way through `connect.mts`.
- On the caller's computer every program can reach `connect.mts`, but only with the key. When it is not running, another program of that computer can take its place and gets the key from the app. The guide says so. A key that is not 32 letters of the machine's own kind is refused before anything is asked, because many apps carry a placeholder like "EMPTY" that anybody can guess.
- The way that is not encrypted is still there, closed from the start. Opening it needs its own page with the warning and the screen lock. A door speaks one of the two, never both, and when the certificate cannot be made it stays closed. The keys are the same for both, so the plain way can go without new ones.
- A stranger in the network can make the machine do handshakes and proofs, each with a signature in the key store. One address gets 20 of them in ten seconds without showing a key, all together 60. Whoever shows the key is not counted. With several addresses somebody can still keep others out.
- The certificate stays the same as long as the address does, so a program can keep it in a file. It carries the name Hataraku and the same public key in every network: whoever meets the machine twice can tell that it is the same one.
- The app's open storage has the digest of the key. That is enough to pose as the machine, but not to ask it anything.
- A router that forwards a port from the internet and writes its own address on the packets looks like a computer of the network. Then only the key keeps people out.
- Other computers have four places of their own, and one of their questions is at the engine at a time, for 2048 tokens and three minutes at most. A program of the computer itself waits for one such answer at most. When the caller gives up, the engine works on until then.
- The engine says how much of a question it still knew from the last one. A question of another computer therefore reuses nothing, and is forgotten after its answer; until then own questions reuse nothing either. Only when both arrive in the same moment can an own program see that number. Programs of the computer itself can see from that number how far their question begins like the last one of another program there.
- `tools` and `response_format` are refused for other computers, because the engine makes a grammar of them and nobody has checked how long a bad one keeps it.
- Questions of other computers count as the owner's. Somebody with the key who asks at least every 30 seconds keeps the jobs from outside standing.
- Somebody in the network without the key gets the certificate, a proof when they ask for one, and otherwise only refusals. None of it says anything about the model or the owner. They have five seconds to show a key. Until then they hold none of the places: 16 may stand in the door, four of one address. With four addresses somebody can still keep others out, and one computer can take several addresses; own programs go on.
- The door also opens in the next network the computer is connected to. Whoever moves it closes the door first.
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

The engine has two CPU libraries: a fast one for a CPU with AVX2, FMA, F16C and BMI2, and a plain one for every other x86_64 CPU that
Android runs on. It asks the CPU at each start, and takes the plain one too when the fast one does not load. The log says which one it took.
When the CPU can run neither, the screen says so in one sentence. `check/cpu.mts` tries all of this on a virtual device, also on one
without AVX2 (`check/device.mts start --old-cpu`).

The APK carries the SDK's debug signature. Without `--network` it knows no desk and cannot lend. It carries no model: it looks for
a file of `apps/murakumo/catalog.json` in its own folder `files/models` and in `/product/etc/hataraku/models`.

## In an image

No image of ours has this app, and none gets it before the owner agrees. It was tried with a virtual device only. An app that comes with
the image differs from one that is installed later in two ways:

- Android keeps it "stopped" until somebody opens it, and a stopped app does not hear that the power came on. The machine would then
  do nothing. [`image/network.awai.hataraku.xml`](image/network.awai.hataraku.xml) belongs into `/product/etc/sysconfig/` and changes that for this app.
- Its engine is not marked as a program, so the app starts it through the loader of Android.

The app goes to `/product/app/Hataraku/` with its libraries beside it in `lib/<abi>/`, the model to `/product/etc/hataraku/models/`.
`check/image.mts` makes such an image from an existing Cuttlefish build and looks whether the machine answers after its first power-on
without anybody pressing anything. It lends nothing until the owner agrees. The image it makes is
a test image with its verification switched off, and never belongs on a real machine.

Before a real image gets the app, these are open, and the owner has to know them:

- The APK here carries the SDK's debug signature. An image needs a release key of its own and a build without `--debug`.
- Nobody is told that a model runs. The app of an image may not show a notice until somebody allows it, while the model holds memory and keeps the machine awake from the first power-on.
- Every app on the machine that may use the network can ask the model.
- With more than one user on the machine the app may start once for each, and only one gets the port 18900. Only the first user was checked.

## Checks

```
node android/desktop/pc-ab-device/osdk/gates.mts ci hataraku    # the ontology's records, HPKE, the door, the encrypted way with somebody in between, the decisions
```

What `connect/connect.mts` protects is checked at 127.0.0.1 by `test/connect-alone.test.mts`, in the official check too. The door of the app
needs an address of a private network, and the container of the official check has none, so `test/connect.test.mts` is skipped there and says so.
Run the same command on a computer with a private address before a change of `connect/`, `core/Face`, `core/Tls` or `core/Lan` is merged.

`test/loop.mts` (its head says how to start it) plays the whole loop and everything that can go wrong in it with the real mailbox, the desk
(`ontology/lib/agent-server-desk.mts`) and Anvil. It needs `anvil`, `forge` and a JDK, and it is not in CI. It replaces Android, the
key store and the model; `check/app.mts` checks those on a virtual device, with a hard power cut, a full disk, a key store that hangs and a wrong model file.

How fast a model is on a machine is measured without the app: [`measure-model.mts`](../desktop/pc-ab-device/osdk/measure-model.mts) puts the engine and a model into one folder, measures up to three programs in one visit, and takes everything away again. The measuring ends after 30 minutes at the latest, and the cleaning comes after that. By itself it works on a virtual device only, and those numbers show that the measuring works and say nothing about a machine that is sold. A real machine is measured only through the Action `measure-model` of the device procedures, when a person has named the machine and the time (AWAI-4962).

For the person who stands beside a real machine in such a visit:

- Before it, press "Stop everything" in the AI app. After it, start the app again. The program stops nothing itself, and reminds of this at the end.
- A loud fan and a hot case are normal. Keep the openings free. If it smells of burning or switches itself off, pull the plug and write that down. The machine cannot clean itself then, and the folder with the model stays on it. Say so, because somebody has to take it away later.
- From 90 degrees on the result says how long it was that warm. At 95 degrees the processor slows itself down (AMD's limit for the Ryzen 7 7735HS), the visit goes on, and the number gets the note "slowed down by heat". The note comes from the temperature; the clock of the processor is not measured.
- It ends by itself at 98 degrees in three looks in a row (one in five seconds), or earlier when Android says that the machine is too hot. The phases that were finished keep their numbers, and the one that was cut keeps its temperature.
- Leave it switched on until the program says that everything is taken away. If the connection is lost, that takes up to 32 minutes.
