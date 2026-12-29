# Pins of released Murakumo APKs

`<APK SHA-256>.json` is `native-pins.json` as it was in the commit that the released APK was built from.
`native-pins.json` follows the source, so after an engine change it no longer describes an APK that already ships.
`android/agent-home/design/session-apk.mts` uses the file here only for the APK with exactly that SHA-256.

| APK | versionCode | Pins from |
| --- | --- | --- |
| `69cde32b…` | 1001 (in the 7735HS builds RC 148 and 149) | `1ada25d2` |
