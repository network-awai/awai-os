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

Backends: `ValidateOnlyBackend` (Python: parameter checks only, for host programs that hold no objects),
`MemoryBackend` (in process; actions change objects only through their add/modify rules),
`JournalBackend` (Python: the same, persisted as `actions.jsonl` lines `{seq, at, action, params, mirror}` in the
OSDK parameter form), `LoopbackBackend` (Foundry v2 REST to 127.0.0.1 / localhost / ::1 only, bearer token
from the argument or `YATAVERSE_OSDK_TOKEN`, never logged). Interface edits (`modifyInterfaceRule`) are refused
by the local backends (`UNSUPPORTED_RULE`).

## Host programs (polyglot/host-bundle.mts)

The fleet-ops host programs (PXE, events, network check, the gbl-build and vm-sign steps) and the disk-control
measurement run on gad as `python3 -I -c PROGRAM` (or as a hosted step file) with JSON on stdin. Nothing is
installed there: `withOsdk(program, ontologies, mode)` puts a prelude in front that pins the SHA-256 of
`awai_osdk`, `awai_osdk._runtime` and the named ontology modules, and the runner (`attachOsdkBundle`) sends those
sources in the program's input as `awaiOsdk`. The prelude checks the digest, loads the modules and removes them
from the input before the program reads it; a missing or altered bundle stops the program with
`{"ok": false, "error": "AWAI_OSDK_BUNDLE_REFUSED"}`, and a program whose pin no longer matches the tree is refused
before it is sent (`AWAI_OSDK_BUNDLE_STALE`).

The programs build their results as generated objects (`FleetUnit`, `FleetInstallStep`, `EfiArtifact`,
`HostVolume`) and check the action parameters with `ValidateOnlyBackend` (types, required flags and rule shapes;
existence is judged by fleet-ops' journal, which owns the objects). An invalid result comes back as
`AWAI_OSDK_INVALID` with the failed constraints, and the TypeScript side records only typed rows that carry the
values it asked for.

Not typed yet: the fleet-builders steps and the other VM checks (wipe approval, vm-boot-test, UEFI keys, live ISO,
misc/recovery, installer) have no ontology objects for their results (compose-rc-factory's digests would be a
FactoryImage, but the image id is only chosen when record-image runs).

## Home host (Java)

`HomeObjects` builds the Home objects for the AwaiHost bridge: `HostActivity.launchable()` (HomeApp),
`HostActivity.snapshot()` (HomeDevice fields through `deviceWire`, the Yotei agenda through `agendaWire`),
`SetupPlatform.pcSnapshot` (locale and PC capabilities through `deviceWire`) and `persistEvents` (each event must
make a HomeAgendaEvent). The polyglot test checks that engine.ts reads the host's wire snapshot back as the same rows
that `HomeObjects.fromSnapshot` and engine.ts make from the raw values. HomeAgent stays the fixed `KNOWN_AGENTS`.
