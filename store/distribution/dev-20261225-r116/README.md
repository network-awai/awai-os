# Itonami Store development catalog r116 (AWAI-4687)

r116 replaces the two Yotei builds of r115. The builds in r115 show an error at the first start and cannot save.

| ID | Name | Version | File | Bytes | SHA-256 |
|---|---|---|---|---|---|
| `network.awai.yotei` | Yotei | 0.4.0 (4000) | `awai-yotei.apk` | 18979760 | `8d640131243d9f92c4d7f6782cc25486ab2163101ba38bfd32c1973957eee98d` |
| `network.itonami.yotei` | Yotei（引き継ぎ） | 0.4.0 (4000) | `yotei.apk` | 18963376 | `453aaefb75cc9a6b9f12d5548e272245cf6f935768a4c9e4f46533ba94e5bcb9` |

What is new in 0.4.0:

- The first start shows no error, and entries can be saved.
- An entry is on disk before the app says "saved". It is found again when the app is stopped 0.7 seconds after the tap.
- Entries of an earlier version are offered for import. A notice no longer covers the Save button.

The other eighteen entries are carried forward unchanged from r115. Their APKs stay in the revision that introduced them.

Both APKs are release builds for arm64-v8a and x86_64, built by the Awai VM CI from network-awai/app-yotei
`0b8b3c0602dfcd6bdcbdf17fc413d60697b7eecd` (merged as `a8ba51689fdc9b766950194f758c8de9de8cdab5`) and signed by the
development identity `2507930b…`.

`catalog-envelope.json` is signed by catalog key `ff4460bb…` (`awai-store-catalog-20261217` in the 21mbp keychain), which
key list sequence 3 names. The key list does not change. `android/tests/store-release.test.mts` checks the signature, the
APK digests and that no carried entry changed. The catalog is valid until 2027-01-23.

Nothing in this directory is read by a device until `store/latest/` names it. That publication is a separate change.
