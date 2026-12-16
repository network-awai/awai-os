# Itonami Store development catalog r115 (codex:awai-pkg-wamei, key list sequence 3)

r115 is the first catalog signed by the Store keys in the 21mbp host keychain. It carries the new
Android package IDs of the standard apps (owner decision 2026-12-16) and the final builds under the
retired IDs, which hand local data over to the new IDs.

| ID | Name | Version | File | Bytes | SHA-256 |
|---|---|---|---|---|---|
| `network.awai.yotei` | Yotei | 0.3.0 (3000) | `awai-yotei.apk` | 40179418 | `2127f38f613ea96cf3002cfc561a1791ea33e429fc396085619767ec1e6f5b8d` |
| `network.itonami.yotei` | Yotei（引き継ぎ） | 0.3.0 (3000) | `yotei.apk` | 40179406 | `bdd8d01dba52af852372b8cb3424419efd772cf9e00fd700887e3fe464df71cd` |
| `network.awai.hozon` | Hozon | 0.2.0 (2000) | `awai-hozon.apk` | 37811764 | `bb5dd5cb9de713e0eb4b3ef82a4806d70d3bf2f4be1cf22586dd9ee9130ef2d6` |
| `network.awai.drive` | Hozon（引き継ぎ） | 0.2.0 (2000) | `awai-drive.apk` | 37811764 | `4f41f56a95ee73cc7d7dc1b51ce5c655f065c91016005510742fea19f0b8322c` |

The other sixteen entries of r114 are carried forward unchanged (same IDs, versions and APK digests). Their
APKs stay in the revision that introduced them.

The APKs are universal (arm64-v8a and x86_64) development builds. They are signed by the development
identity `2507930b…` and built from network-awai/app-yotei `80f4868` (successor and
`AWAI_PACKAGE_ROLE=legacy`) and network-awai/app-hozon `7276fe2`.

Signing:

- `keys-envelope.json` is key list sequence 3. The new root `90e7742d…` (`store-root.der`, a copy of the
  public key) signed it. It lists catalog key `ff4460bb…` and pointer key `14c0686c…`.
- `catalog-envelope.json` is signed by catalog key `ff4460bb…`.
- All three keys are non-extractable RSA 3072 keys in the 21mbp login keychain
  (`android/store-keychain/`). This directory holds only public keys and signatures.
- `android/tests/r115-keychain-rekey.test.mts` checks four things: the list verifies under the new root;
  the sequence-2 root refuses it; r115 authenticates; a catalog signed by the sequence-2 catalog key
  (r114) is refused.

Nothing in this directory is read by a device until `store/latest/` names it. That publication is a separate
change.
