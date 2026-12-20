# Standard 13 app protocol compatibility matrix

Generated from `packages/itonami-mcp-app/protocol-evidence.json` by `packages/itonami-mcp-app/protocol-bridge.mts`.
This matrix records source evidence and bridge implementation status. It does not claim live device or host qualification.

- Total apps: 13
- MCP App: connected 1, pilot 0, adapter-ready 12, missing 0
- AG-UI: connected 0, pilot 0, adapter-ready 13, missing 0
- A2UI: connected 0, pilot 0, adapter-ready 13, missing 0
- Agent plugin: connected 1, pilot 0, adapter-ready 0, missing 12
- Overall: connected 1, pilot 0, adapter-ready 12, missing 0

| App | Package | Revision | MCP App | AG-UI | A2UI | Agent plugin | Overall | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| shashin | network.awai.shashin | 3f9c43be01a9 | adapter-ready | adapter-ready | adapter-ready | missing | adapter-ready | osdk/ontology.json@3f9c43be01a9; src-tauri/tauri.conf.json@3f9c43be01a9 |
| renrakusaki | network.awai.renrakusaki | 3404e3a56230 | adapter-ready | adapter-ready | adapter-ready | missing | adapter-ready | osdk/ontology.json@3404e3a56230; src-tauri/tauri.conf.json@3404e3a56230 |
| burauza | network.awai.burauza | 8df0d55c9b72 | adapter-ready | adapter-ready | adapter-ready | missing | adapter-ready | osdk/ontology.json@8df0d55c9b72; src-tauri/tauri.conf.json@8df0d55c9b72 |
| memo | network.awai.memo | 7a6025a67271 | adapter-ready | adapter-ready | adapter-ready | missing | adapter-ready | osdk/ontology.json@7a6025a67271; ui/src-tauri/tauri.conf.json@7a6025a67271 |
| ongaku | network.awai.ongaku | 5f448dd091ed | adapter-ready | adapter-ready | adapter-ready | missing | adapter-ready | osdk/ontology.json@5f448dd091ed; ui/src-tauri/tauri.conf.json@5f448dd091ed |
| yotei | network.itonami.yotei | 9948ec26752c | connected | adapter-ready | adapter-ready | connected | connected | osdk/ontology.json@9948ec26752c; src-tauri/tauri.conf.json@9948ec26752c; apps/yotei/operations/yotei.mts; apps/yotei/operations/screen.mts; packages/itonami-mcp-app/apps.json; packages/itonami-mcp-app/server.mts |
| chosei | network.awai.chosei | 77e68f88a088 | adapter-ready | adapter-ready | adapter-ready | missing | adapter-ready | osdk/ontology.json@77e68f88a088; ui/src-tauri/tauri.conf.json@77e68f88a088 |
| bunsho | network.awai.bunsho | 356d25ea0e64 | adapter-ready | adapter-ready | adapter-ready | missing | adapter-ready | osdk/ontology.json@356d25ea0e64; ui/src-tauri/tauri.conf.json@356d25ea0e64 |
| otegami | network.awai.otegami | 663ff37ae315 | adapter-ready | adapter-ready | adapter-ready | missing | adapter-ready | osdk/ontology.json@663ff37ae315; src-tauri/tauri.conf.json@663ff37ae315 |
| hozon | network.awai.drive | 42dba4804ebd | adapter-ready | adapter-ready | adapter-ready | missing | adapter-ready | osdk/ontology.json@42dba4804ebd; tauri/src-tauri/tauri.conf.json@42dba4804ebd |
| yoro | network.awai.yoro | 9c7b8528ce7e | adapter-ready | adapter-ready | adapter-ready | missing | adapter-ready | osdk/ontology.json@9c7b8528ce7e; ui/src-tauri/tauri.conf.json@9c7b8528ce7e |
| fairu | network.awai.fairu | 0bf873c2bcaf | adapter-ready | adapter-ready | adapter-ready | missing | adapter-ready | osdk/ontology.json@0bf873c2bcaf; src-tauri/tauri.conf.json@0bf873c2bcaf |
| kensaku | network.awai.kensaku | 921b0cca3b94 | adapter-ready | adapter-ready | adapter-ready | missing | adapter-ready | osdk/ontology.json@921b0cca3b94; src-tauri/tauri.conf.json@921b0cca3b94 |
