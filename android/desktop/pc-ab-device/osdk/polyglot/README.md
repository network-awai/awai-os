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
runtimes are `python/awai_osdk/_query.py` + `python/awai_osdk/_links.py` + `python/awai_osdk/_runtime.py` (stdlib only)
and `android/shared/src/network/awai/osdk/runtime/` (plain Java 8, no dependency beyond the JDK / Android framework,
so it builds in `android/build.py` and in Soong). Per-ontology Python link definitions live in
`python/awai_osdk/<ontology>_links.py` for the 8 ontologies that declare links (keeping `pipeline.py` and `dapp_package.py`
below line-count ratchets).

## API shape: Palantir OSDK as the reference model

```python
client = fleet.FoundryClient(fleet.JournalBackend(state_dir))
client.ontology.objects.FleetUnit.get("unit-1")
client.ontology.objects.FleetUnit.where(fleet.FleetUnit.object_type.fleet_id == "f1").order_by(fleet.FleetUnit.object_type.unit_id.desc()).take(10)
client.ontology.objects.BootObservation.sum(fleet.BootObservation.object_type.boot_index).compute()
client.ontology.objects.BootObservation.aggregate(fleet.Aggregation.min(fleet.BootObservation.object_type.boot_index), fleet.Aggregation.exact_distinct(fleet.BootObservation.object_type.avb_color)).compute()
client.ontology.links.FleetUnit("unit-1").operations().where(fleet.FleetOperation.object_type.state == "done").iterate()
client.ontology.links.FleetOperation("op-1").unit()  # Optional[FleetUnit]
client.ontology.objects.FleetUnit.pivot_to(fleet.FleetUnit.link_types.operations).pivot_to("transitions").iterate()
client.ontology.actions.register_fleet_unit(unit_id="unit-1", action_config=fleet.ActionConfig(mode=fleet.ActionMode.VALIDATE_ONLY))
```

```java
FoundryClient client = FoundryClient.builder().backend(new MemoryBackend()).build();
client.ontology().objects().FleetUnit().fetch("unit-1");                       // Optional<FleetUnit>
client.ontology().objects().FleetUnit().where(FleetUnitFilter.fleetId().eq("f1")).orderBy(FleetUnitFilter.unitId().desc()).fetchStream();
client.ontology().objects().BootObservation().sum(BootObservationFilter.bootIndex());
client.ontology().objects().BootObservation().aggregate(Aggregation.min(BootObservationFilter.bootIndex()), Aggregation.exactDistinct(BootObservationFilter.avbColor()));
client.ontology().links().FleetUnit("unit-1").operations().where(FleetOperationFilter.state().eq("done")).fetchList();
unit.$link(client).operations().fetchStream();
client.ontology().links().FleetOperation("op-1").unit();                       // Optional<FleetUnit>
client.ontology().objects().FleetUnit().pivotTo(FleetUnitLinks.OPERATIONS).pivotTo(FleetOperationLinks.TRANSITIONS).fetchList();
client.ontology().actions().registerFleetUnit().validate(RegisterFleetUnitActionRequest.builder().unitId("unit-1").build());
client.ontology().actions().registerFleetUnit().apply(request, ReturnEditsMode.ALL);
```

Mirrored: `FoundryClient` entry; `ontology.objects.<Type>` with `get`/`fetch`, `where`, `order_by`/`orderBy`
(Foundry v2 `SearchJsonQueryV2` `{"fields": [{"field": ..., "direction": "asc"|"desc"}]}`, multi-key,
deterministic nulls-last in both directions, stable primary-key tie-breaking, mixed-timezone ISO-8601 instant ordering,
fail-closed validation on unknown fields or invalid directions), `iterate`/`fetchStream`, `take`, `page`, `count`,
non-`count` aggregations `min`, `max`, `sum`, `avg`, `exact_distinct`/`exactDistinct` plus multi-metric `aggregate`
(Foundry v2 `AggregationV2` / `AggregateObjectsResponseV2`, nulls ignored, empty sets return `None`/`Optional.empty()`
for `min`/`max`/`sum`/`avg` and `0` for `exactDistinct`/`count`, non-numeric `sum`/`avg` and boolean `min`/`max` fail
closed), and all **52 `oneToMany` `linkTypes`** across the 8 linked ontologies (forward `oneToMany` returning typed
`ObjectSet`s with `where`/`orderBy`/`aggregate`/`count`/`page`/`iterate` chaining and reverse `manyToOne` single-object
or `pivotTo` deduplicated multi-hop traversal; stable ascending primary-key ordering when unordered; Memory/Journal FK
lookup and Loopback Foundry v2 `GET /api/v2/ontologies/{ontology}/objects/{objectType}/{primaryKey}/links/{linkType}`
with pagination token handling; fail-closed on `UNKNOWN_LINK`, `LINK_TYPE_MISMATCH`, `INVALID_PRIMARY_KEY`, invalid
pagination args, and `INVALID_LINK_RESPONSE` when a `MANY_TO_ONE` endpoint returns >1 row); Python
`<Type>.object_type.<prop>` comparisons (`==`, `!=`, `<`, `<=`, `>`, `>=`, `is_null()`, `&`, `|`, `~`, `.asc()`, `.desc()`)
and Java `<Type>Filter.<prop>().eq/ne/lt/gt/lte/gte/isNull/isNotNull/asc/desc`, both as Foundry v2 `SearchJsonQueryV2`;
`ontology.actions.<action>` with `ActionConfig(mode=VALIDATE_ONLY | VALIDATE_AND_EXECUTE, return_edits=NONE | ALL)` in
Python and `validate` / `apply` / `applyBatch` with builder-style `<Action>ActionRequest` in Java; `ActionResponse` /
`ValidateActionResponse` (result, submission criteria, per-parameter results) and edits; snake_case Python names and
camelCase Java names; `$apiName()`, `$primaryKey()`, and Java `$link(client)` as in `@osdk/client`. An apply whose
validation is INVALID raises `ActionValidationError` / `ActionValidationException`, like `@osdk/client`.

Not mirrored yet: auth/hostname (`UserTokenAuth`, `ConfidentialClientAuth`); there is no Foundry tenant, so the
backend is pluggable instead. Also not mirrored: queries/functions, attachments, media, geo and struct types (the
generator refuses them), interface object sets, and Python `ActionConfig` options beyond `mode` and `return_edits`.
Java timestamps are ISO-8601 `String`s, not `OffsetDateTime` (Wave 1 parses them internally via
`OffsetDateTime.parse(...).toInstant()` for ordering and aggregation without breaking existing getters/builders).
Enums are not generated: the compiled JSON carries no concrete allowed values for strings.

Backends: `ValidateOnlyBackend` (Python: parameter checks only, for host programs that hold no objects),
`MemoryBackend` (in process; actions change objects only through their add/modify rules),
`JournalBackend` (Python and Java: the same, persisted as `actions.jsonl` lines `{action, at, mirror, params, seq}`
in the OSDK parameter form), `LoopbackBackend` (Foundry v2 REST to 127.0.0.1 / localhost / ::1 only, bearer token
from the argument or `YATAVERSE_OSDK_TOKEN`, never logged; local `orderBy`, aggregation, and link validation fail closed
before issuing HTTP requests). Interface edits (`modifyInterfaceRule`) are refused by the local backends
(`UNSUPPORTED_RULE`).

## Wave 2 Status & Remaining Wave 2B Gap Inventory (11 target JSONs)

Audit totals across the 11 targets: **84 object types, 890 properties (65 `timestamp`, 124 numeric), 81 actions, 52 `oneToMany` link types (implemented in Wave 2A / AWAI-5141), 3 interfaces, 0 `queryTypes`, 0 concrete enum value lists**.

Implemented in Wave 2A (`AWAI-5141`):
- **52 `oneToMany` `linkTypes` traversal** across the 8 linked ontologies (`ontology.json`: 8, `decision-ontology.json`: 7, `disk-ontology.json`: 2, `maturity-ontology.json`: 2, `ownership-ontology.json`: 6, `pipeline-ontology.json`: 11, `agent-os-ontology.json`: 5, `dapp-package-ontology.json`: 11; 0 in `device-inventory`, `emulator`, `home`).
- **Source metadata note (follow-up):** 5 source `.mts` ontologies (`disk-ontology.mts`, `maturity-ontology.mts`, `ownership-ontology.mts`, `pipeline-ontology.mts`, `dapp-package-ontology.mts`) pass parent/child names backwards to `@osdk/maker` `defineLink` (`one.metadata` -> `oneToManyLinkMetadata`, `toMany.metadata` -> `manyToOneLinkMetadata`). `generate.mts` explicitly marks those 5 targets `swappedLinkMetadata: true` so all 52 links generate collision-free with correct forward/reverse API names without touching out-of-scope ontology definitions; fixing those 5 `.mts` files in a follow-up will remove the flag.

Remaining Wave 2B gaps:
1. **Enum allowed values — ABSENT:** 0 concrete `oneOf` / value-list constraints appear across all 84 object types (890 properties) and 81 actions. Every `allowedValues` node in `parameterValidations` is only a type wrapper (`text`, `datetime`, `range`, `boolean`, `objectQuery`, `interfaceObjectQuery`).
2. **Java `OffsetDateTime` impact:** 65 `timestamp` properties span all 11 ontologies (`pipeline`: 15, `ontology.json`: 10, `maturity`: 10, `agent-os`: 7, `decision`: 6, `ownership`: 6, `emulator`: 4, `disk`: 3, `dapp-package`: 2, `device-inventory`: 1, `home`: 1 — `HomeAgendaEvent.at`). Changing getters/builders from `String` to `OffsetDateTime` is source-breaking for `HomeObjects.java` and downstream callers; Wave 1 keeps `String` on the public API and parses instants internally for chronological sorting, `min`/`max`, and `exactDistinct`.
3. **Python `ActionConfig` remaining options:** `mode` (`VALIDATE_ONLY`, `VALIDATE_AND_EXECUTE`) and `return_edits` (`NONE`, `ALL`) are implemented. Not mirrored: `EXECUTE_WITHOUT_VALIDATION` (intentionally omitted to keep validation fail-closed), `ReturnEditsMode.ALL_V2_WITH_MULTIPLE_REFERENCES`, Python `apply_batch` / `BatchActionConfig`, scenario/branch targeting, and artifact/package metadata.
4. **Interfaces, queries/functions, and extra compiled ontologies:** `pipeline-ontology.json` declares 3 `interfaceTypes` (`PipelineExecutionStage`, `SecurityAttestedArtifact`, `TocGovernedNode`) and 1 `modifyInterfaceRule` (`modify-pipeline-execution-stage`, still fail-closed `UNSUPPORTED_RULE`). All 11 JSONs contain 0 `queryTypes`. Compiled ontology JSONs outside the 11 polyglot targets: `osdk/sign-publish-ontology.json`, `osdk/build-ops-ontology.json`, `osdk/awai-services-ontology.json`, `agent-home/session-ontology.json`, `agent-home/design/experience-ontology.json`, and app ontologies under `android/` (`home`: `osdk/ontology.json`; `store`: `osdk/ontology.json`).
5. **Host-program untyped results:** 6 host programs are currently typed via `withOsdk` (`PXE_PROGRAM`, `EVENTS_PROGRAM`, `NET_PROGRAM`, `GBL_BUILD_STEP`, `VM_SIGN_STEP`, `MEASURE_PROGRAM`). Remaining untyped programs:
   - `fleet-ops.mts`: `WIPE_PROGRAM` (wipe approval), `VM_STEP` (`vm-boot-test`), `VM_UEFI_STEP` (UEFI keys), `VM_LIVE_ISO_STEP` (live ISO), `VM_MISC_RECOVERY_STEP` (misc/recovery), `VM_INSTALLER_STEP` (installer).
   - `fleet-builders.mts`: 14 steps (`BUILD_DERIVED_IMAGES_STEP`, `COMPOSE_RC_FACTORY_STEP`, `COMPOSE_FLEET_FACTORY_STEP`, `MAKE_TF_DISK_STEP`, `BUILD_UEFI_KEYS_UKI_STEP`, `BUILD_MISC_RECOVERY_STEP`, `STAGE_BRAVE_APK_STEP`, `STAGE_SETUPWIZARD_STEP`, `AB_PACKAGING_CHECK_STEP`, `OTA_REFERENCE_BUILD_STEP`, `CREATE_PERSISTENCE_IMAGES_STEP`, `COLLECT_OTA_READBACK_STEP`, `APPLY_SOURCE_PATCHES_STEP`, `RELOCATE_USERDATA_STEP`).
   - Other host programs: `device-ops.mts` (`LEASE_PROGRAM`), `device-ops-jump-probe.mts` (`GAD_REACHABILITY_PROBE_PROGRAM`), and 21 steps in `build-ops.mts` (`SOURCE_BUILD_STEP`, `STAGE_TARGET_FILES_STEP`, `CUTTLEFISH_*_STEP`, `REBUILD_UKI_STEP`, `INSTALLER_USB_STEP`, `STAGE_BUILD_CANDIDATE_STEP`, etc.).

## Host programs (polyglot/host-bundle.mts)

The fleet-ops host programs (PXE, events, network check, the gbl-build and vm-sign steps) and the disk-control
measurement run on gad as `python3 -I -c PROGRAM` (or as a hosted step file) with JSON on stdin. Nothing is
installed there: `withOsdk(program, ontologies, mode)` puts a prelude in front that pins the SHA-256 of
`awai_osdk`, `awai_osdk._query`, `awai_osdk._links`, `awai_osdk._runtime`, the named ontology modules, and any
corresponding `<ontology>_links` modules, and the runner (`attachOsdkBundle`) sends those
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
