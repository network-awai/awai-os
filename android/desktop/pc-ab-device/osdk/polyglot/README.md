# Polyglot ontology clients (codex:awaios-polyglot-osdk)

Typed Java and Python clients generated from the compiled ontology JSON that awai-os's TypeScript side
already builds with `@osdk/maker` and serves through `@osdk/client`. One schema, three languages.

```sh
pnpm run polyglot        # regenerate (also runs at the end of `pnpm run compile`)
pnpm run polyglot:check  # fail when a generated file differs from the compiled ontologies
node --test polyglot/polyglot-osdk.test.mts
```

## Sources and outputs

| Ontology JSON | apiName | Python (`python/awai_osdk/`) | Java package |
| --- | --- | --- | --- |
| `osdk/ontology.json` | awai-7735hs-fleet | `fleet` | `network.awai.osdk.fleet` |
| `osdk/decision-ontology.json` | awai-7735hs-decisions | `decision` | `network.awai.osdk.decision` |
| `osdk/device-inventory-ontology.json` | awai-device-inventory | `device_inventory` | `network.awai.osdk.deviceinventory` |
| `osdk/disk-ontology.json` | awai-build-host-disk | `disk` | `network.awai.osdk.disk` |
| `osdk/emulator-ontology.json` | awai-test-environments | `emulator` | `network.awai.osdk.emulator` |
| `osdk/maturity-ontology.json` | awai-os-maturity | `maturity` | `network.awai.osdk.maturity` |
| `osdk/ownership-ontology.json` | awai-ownership | `ownership` | `network.awai.osdk.ownership` |
| `osdk/pipeline-ontology.json` | awai-os-cicscd-toc | `pipeline` | `network.awai.osdk.pipeline` |
| `agent-home/home-ontology.json` | awai-home | `home` | `network.awai.osdk.home` (in `android/shared/src`, built into Home and Store) |
| `agent-home/design/agent-os-ontology.json` | awai-agent-os | `agent_os` | `network.awai.osdk.agentos` |
| `agent-home/design/dapp-package-ontology.json` | awai-dapp-package | `dapp_package` | `network.awai.osdk.dapppackage` |

Host-side Java is in `polyglot/java/`; only the Home ontology goes into the APK source set. The hand-written
runtimes are `python/awai_osdk/_runtime.py` (stdlib only) and `android/shared/src/network/awai/osdk/runtime/`
(plain Java 8, no dependency beyond the JDK / Android framework, so it builds in `android/build.py` and in Soong).

## API shape: Palantir OSDK as the reference model

```python
client = fleet.FoundryClient(fleet.JournalBackend(state_dir))
client.ontology.objects.FleetUnit.get("unit-1")
client.ontology.objects.FleetUnit.where(fleet.FleetUnit.object_type.fleet_id == "f1").take(10)
client.ontology.actions.register_fleet_unit(unit_id="unit-1", action_config=fleet.ActionConfig(mode=fleet.ActionMode.VALIDATE_ONLY))
```

```java
FoundryClient client = FoundryClient.builder().backend(new MemoryBackend()).build();
client.ontology().objects().FleetUnit().fetch("unit-1");                       // Optional<FleetUnit>
client.ontology().objects().FleetUnit().where(FleetUnitFilter.fleetId().eq("f1")).fetchStream();
client.ontology().actions().registerFleetUnit().validate(RegisterFleetUnitActionRequest.builder().unitId("unit-1").build());
client.ontology().actions().registerFleetUnit().apply(request, ReturnEditsMode.ALL);
```

Mirrored: `FoundryClient` entry; `ontology.objects.<Type>` with `get`/`fetch`, `where`, `iterate`/`fetchStream`,
`take`, `page`, `count`; Python `<Type>.object_type.<prop>` comparisons (`==`, `!=`, `<`, `<=`, `>`, `>=`,
`is_null()`, `&`, `|`, `~`) and Java `<Type>Filter.<prop>().eq/ne/lt/gt/lte/gte/isNull/isNotNull`, both as Foundry v2
`SearchJsonQueryV2`; `ontology.actions.<action>` with `ActionConfig(mode=VALIDATE_ONLY | VALIDATE_AND_EXECUTE,
return_edits=NONE | ALL)` in Python and `validate` / `apply` / `applyBatch` with builder-style
`<Action>ActionRequest` in Java; `ActionResponse` / `ValidateActionResponse` (result, submission criteria,
per-parameter results) and edits; snake_case Python names and camelCase Java names; `$apiName()` / `$primaryKey()`
as in `@osdk/client`. An apply whose validation is INVALID raises `ActionValidationError` /
`ActionValidationException`, like `@osdk/client`.

Not mirrored yet: auth/hostname (`UserTokenAuth`, `ConfidentialClientAuth`); there is no Foundry tenant, so the
backend is pluggable instead. Also not mirrored: `orderBy`, aggregations other than count, link traversal
(the compiled JSON has no link types), queries/functions, attachments, media, geo and struct types (the generator
refuses them), interface object sets, and Python `ActionConfig` options beyond mode and return_edits. Java
timestamps are ISO-8601 `String`s, not `OffsetDateTime`. Enums are not generated: the compiled JSON carries no
allowed values for strings (the `.mts` files list them only in comments and constants).

Backends: `MemoryBackend` (in process; actions change objects only through their add/modify rules),
`JournalBackend` (Python: the same, persisted as `actions.jsonl` lines `{seq, at, action, params, mirror}` in the
OSDK parameter form), `LoopbackBackend` (Foundry v2 REST to 127.0.0.1 / localhost / ::1 only, bearer token
from the argument or `YATAVERSE_OSDK_TOKEN`, never logged). Interface edits (`modifyInterfaceRule`) are refused
by the local backends (`UNSUPPORTED_RULE`).
