# Itonami Store development catalog r118 (AWAI-4697, AWAI-3882)

r118 replaces Hozon. Files saved in the published 0.2.0, or in the app's old ID, are shown and open after the update, and
new files keep their content.

| ID | Name | Version | File | Bytes | SHA-256 |
|---|---|---|---|---|---|
| `network.awai.hozon` | Hozon | 0.2.1 (2001) | `awai-hozon.apk` | 22915858 | `313e5cdf2192c4697d1e834287cc7b51aee5cea85109163f8cffcac43c7a1006` |

One release APK for arm64-v8a and x86_64, built by the Awai VM CI from network-awai/app-hozon#61 (unsigned
`33600f38…`; the tree is that of main `2595a60c`) and signed by the development identity `2507930b…`, like the published 0.2.0.

`checked.json` is the proof that this very APK was installed over the published Hozon and over the published Drive (the old ID)
and that the files were found again.

Every app now names one publisher, Awai Network LLC. Up to r117 there were three names. Apart from that the other nineteen
entries are those of r117. The build under the old ID, `network.awai.drive`, stays at 0.2.0.

`catalog-envelope.json` is signed by catalog key `ff4460bb…` (`awai-store-catalog-20261217` in the 21mbp keychain), which
key list sequence 3 names. The key list does not change. The catalog is valid until 2027-01-24.

Nothing in this directory is read by a device until `store/latest/` names it. That publication is a separate change.
