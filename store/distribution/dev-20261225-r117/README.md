# Itonami Store development catalog r117 (AWAI-4687)

r117 replaces two apps that had code only for 64-bit ARM and therefore did not start on an x86-64 device.

| ID | Name | Version | File | Bytes | SHA-256 |
|---|---|---|---|---|---|
| `network.itonami.torihiki.bot` | Torihiki Bot | 0.2.1 (2001) | `torihiki-bot.apk` | 19027296 | `9e13b84b46651f9a379f2723516059c09994ead294256e8f017a7ac9e8f7d6ef` |
| `network.itonami.deai` | Deai | 0.2.0 (2000) | `deai.apk` | 15743928 | `5233e16bcbfde5130dab2fb4ba9e48a0f58748c5091f9186680c635699b2d289` |

Both are one release APK for arm64-v8a and x86_64, built by the Awai VM CI and signed by the development identity
`2507930b…`: Torihiki Bot from cloud-itonami/app-itonami-torihiki#51, Deai from cloud-itonami/app-itonami-deai#19.
Torihiki Bot also no longer asks Google's form service when it starts.

The other eighteen entries are carried forward unchanged from r116. Hozon and Drive 0.2.1 are held back: an update to them
hides folders saved in the published version (AWAI-4697). Nine more apps have x86-64 builds, but their signing keys are
not on the release host (AWAI-4696).

`catalog-envelope.json` is signed by catalog key `ff4460bb…` (`awai-store-catalog-20261217` in the 21mbp keychain), which
key list sequence 3 names. The key list does not change. The catalog is valid until 2027-01-24.

Nothing in this directory is read by a device until `store/latest/` names it. That publication is a separate change.
