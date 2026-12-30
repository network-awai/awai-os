# Correction to the SHA-256 of Gaka in standard-apps-lock-rc149.json (AWAI-4878, 2026-12-30)

The Gaka entry has one wrong digit:

| | SHA-256 |
| --- | --- |
| In the file | `c918c5657fe2f4e64a60c5fe83188d68d4b8a5f5b6d55fe8d47f7f80589d23cc` |
| Correct | `c918c5657fe2f4e64a60c5fe23188d68d4b8a5f5b6d55fe8d47f7f80589d23cc` |

The correct value is the hash of the Gaka APK inside `tf-1796450149.zip`, read on 2026-12-30.
