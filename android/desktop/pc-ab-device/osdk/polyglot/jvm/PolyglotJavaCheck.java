// codex:awaios-polyglot-osdk: JVM checks of the generated Java ontology clients, run by polyglot-osdk.test.mts.
//
//   java PolyglotJavaCheck                      the checks below; prints "ok <n>"
//   java PolyglotJavaCheck --home-rows FILE     HomeObjects.fromSnapshot of the snapshot JSON in FILE, as JSON
//   java PolyglotJavaCheck --home-wire FILE     what AwaiHost.snapshot() sends for those values (HomeObjects.deviceWire,
//                                               agendaWire), as JSON
import com.sun.net.httpserver.HttpServer;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import network.awai.osdk.fleet.BootObservation;
import network.awai.osdk.fleet.BootObservationFilter;
import network.awai.osdk.fleet.EfiArtifact;
import network.awai.osdk.fleet.EfiArtifactFilter;
import network.awai.osdk.fleet.FleetOperation;
import network.awai.osdk.fleet.FleetOperationFilter;
import network.awai.osdk.fleet.FleetOperationLinks;
import network.awai.osdk.fleet.FleetOperationTransition;
import network.awai.osdk.fleet.FleetUnit;
import network.awai.osdk.fleet.FleetUnitFilter;
import network.awai.osdk.fleet.FleetUnitLinks;
import network.awai.osdk.fleet.FoundryClient;
import network.awai.osdk.fleet.ApplyFleetOperationTransitionActionRequest;
import network.awai.osdk.fleet.PlanFleetOperationActionRequest;
import network.awai.osdk.fleet.RecordBootObservationActionRequest;
import network.awai.osdk.fleet.RecordEfiArtifactActionRequest;
import network.awai.osdk.fleet.RegisterFleetUnitActionRequest;
import network.awai.osdk.fleet.UpdateFleetUnitActionRequest;
import network.awai.osdk.home.HomeApp;
import network.awai.osdk.runtime.ActionResponse;
import network.awai.osdk.runtime.ActionValidationException;
import network.awai.osdk.runtime.AggregateResponse;
import network.awai.osdk.runtime.Aggregation;
import network.awai.osdk.runtime.JournalBackend;
import network.awai.osdk.runtime.Json;
import network.awai.osdk.runtime.LoopbackBackend;
import network.awai.osdk.runtime.MemoryBackend;
import network.awai.osdk.runtime.ObjectEdit;
import network.awai.osdk.runtime.ObjectSet;
import network.awai.osdk.runtime.OntologyObject;
import network.awai.osdk.runtime.OrderBy;
import network.awai.osdk.runtime.OsdkException;
import network.awai.osdk.runtime.ReturnEditsMode;
import network.awai.osdk.runtime.ValidateActionResponse;
import network.awai.platform.HomeObjects;

public final class PolyglotJavaCheck {
    private static int checks;

    private static void check(boolean ok, String what) {
        checks++;
        if (!ok) throw new AssertionError(what);
    }

    private interface Body { void run(); }

    private static String refusal(Body body) {
        try {
            body.run();
        } catch (OsdkException e) {
            return e.code();
        }
        return null;
    }

    @SuppressWarnings("unchecked")
    public static void main(String[] args) throws Exception {
        if (args.length == 2 && args[0].equals("--home-rows")) {
            Map<String, Object> snapshot = (Map<String, Object>) Json.parse(new String(Files.readAllBytes(Paths.get(args[1])), StandardCharsets.UTF_8));
            Map<String, Object> out = new LinkedHashMap<>();
            for (Map.Entry<String, List<OntologyObject>> e : HomeObjects.fromSnapshot(snapshot).entrySet())
                out.put(e.getKey(), e.getValue().stream().map(OntologyObject::toMap).collect(Collectors.toList()));
            System.out.println(Json.write(out));
            return;
        }
        if (args.length == 2 && args[0].equals("--home-wire")) {
            Map<String, Object> snapshot = (Map<String, Object>) Json.parse(new String(Files.readAllBytes(Paths.get(args[1])), StandardCharsets.UTF_8));
            Map<String, Object> out = new LinkedHashMap<>(HomeObjects.deviceWire(HomeObjects.device(snapshot)));
            if (snapshot.containsKey("apps")) out.put("apps", snapshot.get("apps"));
            out.put("agenda", HomeObjects.agendaWire(snapshot.get("agenda") instanceof List ? (List<?>) snapshot.get("agenda") : new ArrayList<Object>()));
            System.out.println(Json.write(out));
            return;
        }
        objects();
        actions();
        orderByAndAggregations();
        links();
        journal();
        home();
        loopback();
        loopbackLinks();
        System.out.println("ok " + checks);
    }

    private static void objects() {
        FleetUnit unit = FleetUnit.builder().unitId("u1").wiredMac("aa:bb:cc:dd:ee:ff").build();
        check(unit.unitId().equals("u1") && unit.wiredMac().get().equals("aa:bb:cc:dd:ee:ff") && !unit.notes().isPresent(), "getters");
        check(unit.toMap().toString().equals("{unitId=u1, wiredMac=aa:bb:cc:dd:ee:ff}"), "toMap omits unset properties");
        Map<String, Object> row = new LinkedHashMap<>(unit.toMap());
        row.put("extra", 1L);
        check(FleetUnit.fromMap(row).equals(unit), "fromMap ignores unknown keys");
        check("INVALID_PRIMARY_KEY".equals(refusal(() -> FleetUnit.builder().unitId("").build())), "empty primary key");
        check("INVALID_PRIMARY_KEY".equals(refusal(() -> FleetUnit.builder().build())), "missing primary key");
        check("INVALID_ARGUMENT".equals(refusal(() -> FleetUnit.builder().unitId("u").updatedAt("yesterday").build())), "timestamp format");
        Map<String, Object> wrong = new LinkedHashMap<>();
        wrong.put("unitId", 3L);
        check("INVALID_ARGUMENT".equals(refusal(() -> FleetUnit.fromMap(wrong))), "fromMap type");
    }

    private static void actions() {
        FoundryClient client = FoundryClient.builder().backend(new MemoryBackend()).build();
        ValidateActionResponse ok = client.ontology().actions().registerFleetUnit().validate(RegisterFleetUnitActionRequest.builder().unitId("u1").build());
        check(ok.isValid() && client.ontology().objects().FleetUnit().count() == 0, "validate changes nothing");
        ValidateActionResponse bad = client.ontology().actions().registerFleetUnit().validate(RegisterFleetUnitActionRequest.builder().unitId("u1").updatedAt("x").build());
        check(!bad.isValid() && bad.parameters().get("updatedAt").evaluatedConstraints.size() == 1, "invalid timestamp parameter");
        ActionResponse added = client.ontology().actions().registerFleetUnit().apply(
                RegisterFleetUnitActionRequest.builder().unitId("u1").fleetId("f1").build(), ReturnEditsMode.ALL);
        ObjectEdit edit = added.edits().get(0);
        check(edit.type.equals("addObject") && edit.objectType.equals("FleetUnit") && edit.primaryKey.equals("u1"), "edits");
        client.ontology().actions().registerFleetUnit().apply(RegisterFleetUnitActionRequest.builder().unitId("u2").fleetId("f2").build());
        try {
            client.ontology().actions().registerFleetUnit().apply(RegisterFleetUnitActionRequest.builder().unitId("u1").build());
            check(false, "a second add of u1 is refused");
        } catch (ActionValidationException expected) {
            check(expected.response().validation().submissionCriteria().contains("ALREADY_EXISTS FleetUnit u1"), "ALREADY_EXISTS");
        }
        FleetUnit u1 = client.ontology().objects().FleetUnit().fetch("u1").get();
        client.ontology().actions().updateFleetUnit().apply(UpdateFleetUnitActionRequest.builder().objectToModifyParameter(u1).notes("racked").build());
        FleetUnit updated = client.ontology().objects().FleetUnit().fetch("u1").get();
        check(updated.notes().get().equals("racked") && updated.fleetId().get().equals("f1"), "modify keeps other properties");
        check("MISSING_REQUIRED_PARAMETER".equals(refusal(() -> UpdateFleetUnitActionRequest.builder().notes("x").build())), "required parameter");
        check(!client.ontology().actions().updateFleetUnit().validate(UpdateFleetUnitActionRequest.builder().objectToModifyParameter("nope").build()).isValid(), "modify NOT_FOUND");
        check(!client.ontology().objects().FleetUnit().fetch("nope").isPresent(), "fetch absent");
        List<String> f2 = client.ontology().objects().FleetUnit().where(FleetUnitFilter.fleetId().eq("f2")).fetchStream()
                .map(FleetUnit::unitId).collect(Collectors.toList());
        check(f2.equals(Arrays.asList("u2")), "where eq");
        List<String> noNotes = new ArrayList<>();
        for (FleetUnit u : client.ontology().objects().FleetUnit().where(FleetUnitFilter.notes().isNull()).fetchList()) noNotes.add(u.unitId());
        check(noNotes.equals(Arrays.asList("u2")), "where isNull");
        check(client.ontology().objects().FleetUnit().where(FleetUnitFilter.fleetId().ne("f2")).count() == 1, "where ne");
        check("UNSUPPORTED_RULE".equals(refusal(() -> network.awai.osdk.pipeline.FoundryClient.builder().build().ontology().actions()
                .modifyPipelineExecutionStage().validate(network.awai.osdk.pipeline.ModifyPipelineExecutionStageActionRequest.builder()
                        .interfaceObjectToModifyParameter("x").pipelineStageId("s").pipelineRunId("r").pipelinePhase("ci").pipelineStageStatus("done")
                        .pipelineExecutionPlane("gad").pipelineCommitSha("c").pipelineTouchTimeSeconds(1.0).pipelineWaitTimeSeconds(1.0)
                        .pipelineEvidenceSha256("e").pipelineRecordedAt("2026-12-16T00:00:00Z").build()))), "interface edits fail closed");
    }

    private static void seedObservations(FoundryClient client) {
        client.ontology().actions().recordBootObservation().apply(RecordBootObservationActionRequest.builder()
                .observationId("o1").unitId("u1").bootIndex(2).avbColor("green").bootCompleted(true)
                .observedAt("2026-12-16T09:00:00+09:00").build());
        client.ontology().actions().recordBootObservation().apply(RecordBootObservationActionRequest.builder()
                .observationId("o2").unitId("u1").bootIndex(1).avbColor("yellow").bootCompleted(false)
                .observedAt("2026-12-16T00:00:00Z").build());
        client.ontology().actions().recordBootObservation().apply(RecordBootObservationActionRequest.builder()
                .observationId("o3").unitId("u1").bootIndex(2).avbColor("green").bootCompleted(true)
                .observedAt("2026-12-16T00:00:00.500Z").build());
        client.ontology().actions().recordBootObservation().apply(RecordBootObservationActionRequest.builder()
                .observationId("o4").unitId("u1").observedAt("2026-12-16T01:00:00Z").build());
        client.ontology().actions().recordBootObservation().apply(RecordBootObservationActionRequest.builder()
                .observationId("o5").unitId("u2").bootIndex(5).avbColor("orange").build());
        client.ontology().actions().recordEfiArtifact().apply(RecordEfiArtifactActionRequest.builder()
                .artifactId("a1").unsignedBytes(10.5).build());
        client.ontology().actions().recordEfiArtifact().apply(RecordEfiArtifactActionRequest.builder()
                .artifactId("a2").unsignedBytes(20.0).build());
        client.ontology().actions().recordEfiArtifact().apply(RecordEfiArtifactActionRequest.builder()
                .artifactId("a3").unsignedBytes(-0.0).build());
        client.ontology().actions().recordEfiArtifact().apply(RecordEfiArtifactActionRequest.builder()
                .artifactId("a4").unsignedBytes(0.0).build());
    }

    private static void verifyOrderByAndAggs(FoundryClient client, String label) {
        ObjectSet<BootObservation> u1 = client.ontology().objects().BootObservation().where(BootObservationFilter.unitId().eq("u1"));
        List<String> asc = u1.orderBy(BootObservationFilter.bootIndex().asc()).fetchStream()
                .map(BootObservation::observationId).collect(Collectors.toList());
        List<String> desc = u1.orderBy(BootObservationFilter.bootIndex().desc()).fetchStream()
                .map(BootObservation::observationId).collect(Collectors.toList());
        check(asc.equals(Arrays.asList("o2", "o1", "o3", "o4")), label + " orderBy asc nulls last + PK tie-break: " + asc);
        check(desc.equals(Arrays.asList("o1", "o3", "o2", "o4")), label + " orderBy desc nulls last + PK tie-break: " + desc);
        List<String> multi = u1.orderBy(BootObservationFilter.bootIndex().desc()).orderBy(BootObservationFilter.observationId().desc())
                .fetchStream().map(BootObservation::observationId).collect(Collectors.toList());
        check(multi.equals(Arrays.asList("o3", "o1", "o2", "o4")), label + " orderBy multi-key: " + multi);
        List<String> tsAsc = u1.orderBy(BootObservationFilter.observedAt().asc()).fetchStream()
                .map(BootObservation::observationId).collect(Collectors.toList());
        List<String> tsDesc = u1.orderBy(BootObservationFilter.observedAt().desc()).fetchStream()
                .map(BootObservation::observationId).collect(Collectors.toList());
        check(tsAsc.equals(Arrays.asList("o1", "o2", "o3", "o4")), label + " timestamp asc: " + tsAsc);
        check(tsDesc.equals(Arrays.asList("o4", "o3", "o1", "o2")), label + " timestamp desc: " + tsDesc);
        network.awai.osdk.runtime.Backend.Page p1 = u1.orderBy(BootObservationFilter.bootIndex().desc(), BootObservationFilter.observationId().desc()).page(2, null);
        network.awai.osdk.runtime.Backend.Page p2 = u1.orderBy(BootObservationFilter.bootIndex().desc(), BootObservationFilter.observationId().desc()).page(2, p1.nextPageToken);
        check(p1.data.size() == 2 && "o3".equals(p1.data.get(0).get("observationId")) && p2.nextPageToken == null, label + " orderBy paging");
        check(u1.orderBy(BootObservationFilter.bootIndex().desc()).take(2).size() == 2, label + " take");
        check(u1.min(BootObservationFilter.bootIndex()).get().equals(Integer.valueOf(1)), label + " min int");
        check(u1.max(BootObservationFilter.bootIndex()).get().equals(Integer.valueOf(2)), label + " max int");
        check(Math.abs(u1.sum(BootObservationFilter.bootIndex()).get() - 5.0) < 1e-9, label + " sum int");
        check(Math.abs(u1.avg(BootObservationFilter.bootIndex()).get() - (5.0 / 3.0)) < 1e-9, label + " avg int");
        check(u1.exactDistinct(BootObservationFilter.avbColor()) == 2L, label + " exactDistinct string");
        check(u1.exactDistinct(BootObservationFilter.observedAt()) == 3L, label + " exactDistinct timestamp");
        check(u1.min(BootObservationFilter.observedAt()).get().equals("2026-12-16T09:00:00+09:00"), label + " min timestamp");
        check(u1.max(BootObservationFilter.observedAt()).get().equals("2026-12-16T01:00:00Z"), label + " max timestamp");
        check(u1.min(BootObservationFilter.avbColor()).get().equals("green"), label + " min string");
        check(u1.max(BootObservationFilter.avbColor()).get().equals("yellow"), label + " max string");
        ObjectSet<EfiArtifact> efi = client.ontology().objects().EfiArtifact();
        check(Math.abs(efi.sum(EfiArtifactFilter.unsignedBytes()).get() - 30.5) < 1e-9, label + " sum double");
        check(efi.exactDistinct(EfiArtifactFilter.unsignedBytes()) == 3L, label + " exactDistinct -0.0 == 0.0");
        AggregateResponse multiAgg = u1.aggregate(Aggregation.min(BootObservationFilter.bootIndex()),
                Aggregation.sum(BootObservationFilter.bootIndex()), Aggregation.count());
        check(Integer.valueOf(1).equals(multiAgg.metric("min_bootIndex"))
                && Long.valueOf(5L).equals(multiAgg.metric("sum_bootIndex"))
                && Long.valueOf(4L).equals(multiAgg.metric("count")), label + " multi aggregate");
        ObjectSet<BootObservation> empty = client.ontology().objects().BootObservation().where(BootObservationFilter.unitId().eq("none"));
        check(!empty.min(BootObservationFilter.bootIndex()).isPresent()
                && !empty.max(BootObservationFilter.bootIndex()).isPresent()
                && !empty.sum(BootObservationFilter.bootIndex()).isPresent()
                && !empty.avg(BootObservationFilter.bootIndex()).isPresent()
                && empty.exactDistinct(BootObservationFilter.avbColor()) == 0L, label + " empty aggs");
        check("UNKNOWN_PROPERTY".equals(refusal(() -> u1.orderBy(OrderBy.asc("missing")))), label + " unknown orderBy");
        check("INVALID_ARGUMENT".equals(refusal(() -> OrderBy.field("bootIndex", "ASC"))), label + " bad direction");
        check("INVALID_ARGUMENT".equals(refusal(() -> OrderBy.of())), label + " empty orderBy");
        check("INVALID_ARGUMENT".equals(refusal(() -> u1.sum("avbColor"))), label + " sum non-numeric");
        check("INVALID_ARGUMENT".equals(refusal(() -> u1.avg("observedAt"))), label + " avg non-numeric");
        check("INVALID_ARGUMENT".equals(refusal(() -> u1.min("bootCompleted"))), label + " min boolean");
        check("UNKNOWN_PROPERTY".equals(refusal(() -> u1.min("missing"))), label + " unknown agg prop");
        check("INVALID_ARGUMENT".equals(refusal(() -> u1.aggregate(Aggregation.min("bootIndex", "x"), Aggregation.max("bootIndex", "x")))),
                label + " duplicate metric name");
    }

    private static void orderByAndAggregations() {
        FoundryClient client = FoundryClient.builder().backend(new MemoryBackend()).build();
        seedObservations(client);
        verifyOrderByAndAggs(client, "memory");
    }

    private static void journal() throws Exception {
        Path dir = Files.createTempDirectory("polyglot-java-journal-");
        try {
            FoundryClient first = FoundryClient.builder().backend(new JournalBackend(dir.toFile())).build();
            seedObservations(first);
            first.ontology().actions().registerFleetUnit().validate(RegisterFleetUnitActionRequest.builder().unitId("unwritten").build());
            FoundryClient reopened = FoundryClient.builder().backend(new JournalBackend(dir.toFile())).build();
            check(!reopened.ontology().objects().FleetUnit().fetch("unwritten").isPresent(), "journal skips VALIDATE_ONLY");
            verifyOrderByAndAggs(reopened, "journal");
            List<String> lines = Files.readAllLines(new File(dir.toFile(), "actions.jsonl").toPath(), StandardCharsets.UTF_8);
            check(lines.size() == 9, "journal line count: " + lines.size());
        } finally {
            File[] files = dir.toFile().listFiles();
            if (files != null) for (File f : files) f.delete();
            dir.toFile().delete();
        }
    }

    private static void home() {
        HomeApp app = HomeObjects.app("network.itonami.app", "Itonami", "https://awai-home.invalid/awai/app-icon/x/1", false);
        check(app.role().get().equals("agent") && app.paused().get().equals("false"), "HomeApp from the host");
        check(HomeObjects.hostEntry(app).toString().equals("{id=network.itonami.app, label=Itonami, icon=https://awai-home.invalid/awai/app-icon/x/1, paused=false}"),
                "bridge entry is unchanged");
        check(HomeObjects.hostEntry(HomeObjects.app("a.b", "B", null, true)).get("paused").equals(Boolean.TRUE), "paused round trip");
        check("INVALID_PRIMARY_KEY".equals(refusal(() -> HomeObjects.app("", "x", "", false))), "empty package id");
        check(HomeObjects.persistedEvent("e1", "Standup", 1797555600000L).at().get().equals("2026-12-18T01:00:00.000Z"), "persisted event at");
        check(HomeObjects.persistedEvent("e1", "Standup", 0) == null, "persistEvents refuses at <= 0");
        check(HomeObjects.persistedEvent("", "Standup", 1) == null, "persistEvents refuses an event without an id");
        check(HomeObjects.persistedEvent(new String(new char[81]).replace('\0', 'x'), "t", 1) == null, "persistEvents refuses a long id");
        check(HomeObjects.persistedEvent("e", new String(new char[161]).replace('\0', 'x'), 1) == null, "persistEvents refuses a long title");
        Map<String, Object> pc = new LinkedHashMap<>();
        pc.put("locale", "ja-JP");
        pc.put("isPC", true);
        pc.put("hasEthernet", false);
        check(HomeObjects.deviceWire(HomeObjects.device(pc)).toString().equals("{platform=unknown, locale=ja-JP, isPC=true, hasEthernet=false, storageKind=unknown}"),
                "device wire: known booleans as booleans, unknown left out");
    }

    private static void loopback() throws Exception {
        for (String url : new String[] {"http://10.10.10.22:8080", "https://example.com", "http://user:pw@127.0.0.1:1", "file:///etc/passwd", ""}) {
            final String u = url;
            check("NON_LOOPBACK_REFUSED".equals(refusal(() -> new LoopbackBackend(u, "t"))), "refused " + url);
        }
        check("NO_TOKEN".equals(refusal(() -> new LoopbackBackend("http://127.0.0.1:1", ""))), "no token");
        final List<String> seen = new ArrayList<>();
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            String path = exchange.getRequestURI().getRawPath();
            String body;
            try (InputStream in = exchange.getRequestBody()) {
                java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
                byte[] chunk = new byte[4096];
                for (int n; (n = in.read(chunk)) > 0; ) buf.write(chunk, 0, n);
                body = new String(buf.toByteArray(), StandardCharsets.UTF_8);
            }
            synchronized (seen) { seen.add(exchange.getRequestMethod() + " " + path + " " + exchange.getRequestHeaders().getFirst("Authorization") + " " + body); }
            String reply;
            if (path.equals("/api/v2/ontologies")) reply = "{\"data\":[{\"apiName\":\"awai-7735hs-fleet\",\"rid\":\"ri.fleet\"}]}";
            else if (path.equals("/api/v2/ontologies/ri.fleet/objects/FleetUnit/u1")) reply = "{\"unitId\":\"u1\",\"fleetId\":\"f1\"}";
            else if (path.endsWith("/objects/BootObservation/search")) reply = "{\"data\":[{\"observationId\":\"o2\",\"bootIndex\":2}],\"nextPageToken\":null}";
            else if (path.endsWith("/objects/BootObservation/aggregate")) {
                reply = body.contains("\"empty\"")
                        ? "{\"data\":[],\"excludedItems\":0,\"accuracy\":\"ACCURATE\"}"
                        : "{\"excludedItems\":0,\"accuracy\":\"ACCURATE\",\"data\":[{\"group\":{},\"metrics\":["
                            + "{\"name\":\"min_bootIndex\",\"value\":1},"
                            + "{\"name\":\"max_bootIndex\",\"value\":5},"
                            + "{\"name\":\"sum_bootIndex\",\"value\":9},"
                            + "{\"name\":\"avg_bootIndex\",\"value\":3.0},"
                            + "{\"name\":\"exactDistinct_avbColor\",\"value\":2}]}]}";
            }
            else if (path.endsWith("/search")) reply = "{\"data\":[{\"unitId\":\"u1\"}],\"nextPageToken\":null}";
            else if (path.endsWith("/apply")) reply = "{\"validation\":{\"result\":\"VALID\",\"submissionCriteria\":[],\"parameters\":{}}}";
            else reply = null;
            byte[] data = (reply == null ? "{}" : reply).getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(reply == null ? 404 : 200, data.length);
            try (OutputStream out = exchange.getResponseBody()) { out.write(data); }
        });
        server.start();
        try {
            LoopbackBackend backend = new LoopbackBackend("http://127.0.0.1:" + server.getAddress().getPort(), "secret");
            FoundryClient client = FoundryClient.builder().backend(backend).build();
            check(client.ontology().objects().FleetUnit().fetch("u1").get().fleetId().get().equals("f1"), "loopback fetch");
            check(client.ontology().objects().FleetUnit().where(FleetUnitFilter.fleetId().eq("f1")).count() == 1, "loopback search");
            check(client.ontology().actions().registerFleetUnit().validate(RegisterFleetUnitActionRequest.builder().unitId("u9").build()).isValid(), "loopback validate");
            check(!client.ontology().actions().registerFleetUnit().validate(RegisterFleetUnitActionRequest.builder().unitId("u9").updatedAt("x").build()).isValid(), "local refusal first");
            ObjectSet<BootObservation> obs = client.ontology().objects().BootObservation().where(BootObservationFilter.unitId().eq("u1"));
            List<BootObservation> ordered = obs.orderBy(BootObservationFilter.bootIndex().desc(), BootObservationFilter.observationId().asc()).page(5, null).data.stream()
                    .map(BootObservation::fromMap).collect(Collectors.toList());
            check(ordered.size() == 1 && ordered.get(0).observationId().equals("o2"), "loopback orderBy search");
            AggregateResponse agg = obs.aggregate(Aggregation.min(BootObservationFilter.bootIndex()),
                    Aggregation.max(BootObservationFilter.bootIndex()), Aggregation.sum(BootObservationFilter.bootIndex()),
                    Aggregation.avg(BootObservationFilter.bootIndex()), Aggregation.exactDistinct(BootObservationFilter.avbColor()));
            check(Integer.valueOf(1).equals(agg.metric("min_bootIndex"))
                    && Integer.valueOf(5).equals(agg.metric("max_bootIndex"))
                    && Long.valueOf(9L).equals(agg.metric("sum_bootIndex"))
                    && Double.valueOf(3.0).equals(agg.metric("avg_bootIndex"))
                    && Long.valueOf(2L).equals(agg.metric("exactDistinct_avbColor")), "loopback aggregate");
            AggregateResponse emptyAgg = client.ontology().objects().BootObservation().where(BootObservationFilter.unitId().eq("empty"))
                    .aggregate(Aggregation.min(BootObservationFilter.bootIndex()), Aggregation.exactDistinct(BootObservationFilter.avbColor()));
            check(emptyAgg.metric("min_bootIndex") == null && Long.valueOf(0L).equals(emptyAgg.metric("exactDistinct_avbColor")),
                    "loopback empty aggregate");
            int beforeRefuse = seen.size();
            check("UNKNOWN_PROPERTY".equals(refusal(() -> obs.orderBy(OrderBy.asc("missing")))), "loopback invalid orderBy before HTTP");
            check("INVALID_ARGUMENT".equals(refusal(() -> obs.sum("avbColor"))), "loopback non-numeric sum before HTTP");
            check(seen.size() == beforeRefuse, "no HTTP call on invalid orderBy/aggregate");
            check(!backend.toString().contains("secret"), "token is not printed");
        } finally {
            server.stop(0);
        }
        check(seen.size() == 7, "no request for locally refused calls: " + seen);
        check(seen.get(0).equals("GET /api/v2/ontologies Bearer secret "), seen.get(0));
        check(seen.get(2).endsWith("{\"pageSize\":1000,\"where\":{\"type\":\"eq\",\"field\":\"fleetId\",\"value\":\"f1\"}}"), seen.get(2));
        check(seen.get(3).equals("POST /api/v2/ontologies/ri.fleet/actions/register-fleet-unit/apply Bearer secret "
                + "{\"parameters\":{\"unitId\":\"u9\"},\"options\":{\"mode\":\"VALIDATE_ONLY\",\"returnEdits\":\"NONE\"}}"), seen.get(3));
        check(seen.get(4).endsWith("/objects/BootObservation/search Bearer secret "
                + "{\"pageSize\":5,\"where\":{\"type\":\"eq\",\"field\":\"unitId\",\"value\":\"u1\"},"
                + "\"orderBy\":{\"fields\":[{\"field\":\"bootIndex\",\"direction\":\"desc\"},{\"field\":\"observationId\",\"direction\":\"asc\"}]}}"), seen.get(4));
        check(seen.get(5).endsWith("/objects/BootObservation/aggregate Bearer secret "
                + "{\"aggregation\":[{\"type\":\"min\",\"field\":\"bootIndex\",\"name\":\"min_bootIndex\"},"
                + "{\"type\":\"max\",\"field\":\"bootIndex\",\"name\":\"max_bootIndex\"},"
                + "{\"type\":\"sum\",\"field\":\"bootIndex\",\"name\":\"sum_bootIndex\"},"
                + "{\"type\":\"avg\",\"field\":\"bootIndex\",\"name\":\"avg_bootIndex\"},"
                + "{\"type\":\"exactDistinct\",\"field\":\"avbColor\",\"name\":\"exactDistinct_avbColor\"}],"
                + "\"where\":{\"type\":\"eq\",\"field\":\"unitId\",\"value\":\"u1\"}}"), seen.get(5));
    }

    private static void seedFleetLinks(FoundryClient client) {
        client.ontology().actions().registerFleetUnit().apply(RegisterFleetUnitActionRequest.builder().unitId("u1").fleetId("f1").build());
        client.ontology().actions().registerFleetUnit().apply(RegisterFleetUnitActionRequest.builder().unitId("u2").fleetId("f2").build());
        client.ontology().actions().planFleetOperation().apply(PlanFleetOperationActionRequest.builder().operationId("op2").unitId("u1").state("done").build());
        client.ontology().actions().planFleetOperation().apply(PlanFleetOperationActionRequest.builder().operationId("op1").unitId("u1").state("planned").build());
        client.ontology().actions().planFleetOperation().apply(PlanFleetOperationActionRequest.builder().operationId("op3").unitId("u1").state("done").build());
        client.ontology().actions().applyFleetOperationTransition().apply(ApplyFleetOperationTransitionActionRequest.builder().operation("op2").transitionId("tr2").operationId("op2").toState("done").build());
        client.ontology().actions().applyFleetOperationTransition().apply(ApplyFleetOperationTransitionActionRequest.builder().operation("op1").transitionId("tr1").operationId("op1").toState("planned").build());
        client.ontology().actions().recordBootObservation().apply(RecordBootObservationActionRequest.builder().observationId("o2").unitId("u1").operationId("op1").bootIndex(3).avbColor("green").build());
        client.ontology().actions().recordBootObservation().apply(RecordBootObservationActionRequest.builder().observationId("o1").unitId("u1").operationId("op2").bootIndex(1).avbColor("yellow").build());
        client.ontology().actions().recordBootObservation().apply(RecordBootObservationActionRequest.builder().observationId("o3").unitId("u1").operationId("op1").bootIndex(2).avbColor("green").build());
        client.ontology().actions().recordBootObservation().apply(RecordBootObservationActionRequest.builder().observationId("o4").bootIndex(9).avbColor("red").build());
    }

    private static void verifyFleetLinks(FoundryClient client, String label) {
        FleetUnit u1 = client.ontology().objects().FleetUnit().fetch("u1").get();
        FleetUnit u2 = client.ontology().objects().FleetUnit().fetch("u2").get();
        ObjectSet<FleetOperation> ops = u1.$link(client).operations();
        check(ops.fetchStream().map(FleetOperation::operationId).collect(Collectors.toList()).equals(Arrays.asList("op1", "op2", "op3")), label + " forward pk asc");
        check(client.ontology().links().FleetUnit("u1").operations().take(2).size() == 2, label + " links().operations().take");
        network.awai.osdk.runtime.Backend.Page p1 = ops.page(2, null);
        network.awai.osdk.runtime.Backend.Page p2 = ops.page(2, p1.nextPageToken);
        check(p1.data.size() == 2 && p2.data.size() == 1 && p2.nextPageToken == null, label + " link paging");
        check(u2.$link(client).operations().fetchList().isEmpty() && u2.$link(client).operations().count() == 0, label + " empty link set");
        check("u1".equals(client.ontology().links().FleetOperation("op1").unit().get().unitId()), label + " reverse manyToOne");
        check(!client.ontology().links().BootObservation("o4").unit().isPresent(), label + " null fk reverse");
        check(ops.fetch("op2").isPresent() && !u2.$link(client).operations().fetch("op2").isPresent(), label + " linked fetch membership");
        check(ops.where(FleetOperationFilter.state().eq("done")).orderBy(FleetOperationFilter.operationId().desc())
                .fetchStream().map(FleetOperation::operationId).collect(Collectors.toList()).equals(Arrays.asList("op3", "op2")), label + " linked where+orderBy");
        ObjectSet<BootObservation> obs = u1.$link(client).bootObservations();
        check(obs.count() == 3 && Math.abs(obs.sum(BootObservationFilter.bootIndex()).get() - 6.0) < 1e-9
                && Integer.valueOf(1).equals(obs.min(BootObservationFilter.bootIndex()).get())
                && Integer.valueOf(3).equals(obs.max(BootObservationFilter.bootIndex()).get())
                && obs.exactDistinct(BootObservationFilter.avbColor()) == 2L, label + " linked aggregates");
        List<String> trIds = client.ontology().objects().FleetUnit().where(FleetUnitFilter.unitId().eq("u1"))
                .pivotTo(FleetUnitLinks.OPERATIONS).pivotTo(FleetOperationLinks.TRANSITIONS)
                .fetchStream().map(FleetOperationTransition::transitionId).collect(Collectors.toList());
        check(trIds.equals(Arrays.asList("tr1", "tr2")), label + " multi-hop pivotTo");
        List<String> backIds = ops.pivotTo("unit").fetchStream().map(o -> ((FleetUnit) o).unitId()).collect(Collectors.toList());
        check(backIds.equals(Arrays.asList("u1")), label + " reverse pivotTo dedup");
        check(client.ontology().objects().FleetUnit().where(FleetUnitFilter.unitId().eq("none")).pivotTo("operations").fetchList().isEmpty(), label + " empty pivotTo");
        check("UNKNOWN_LINK".equals(refusal(() -> client.ontology().objects().FleetUnit().pivotTo("missing"))), label + " unknown link");
        check("UNKNOWN_LINK".equals(refusal(() -> client.ontology().objects().FleetUnit().pivotTo("unit"))), label + " wrong direction");
        check("INVALID_PRIMARY_KEY".equals(refusal(() -> client.ontology().objects().FleetUnit().listLinked("", "operations", 10, null))), label + " empty pk");
        check("INVALID_PRIMARY_KEY".equals(refusal(() -> client.ontology().objects().FleetUnit().listLinked(null, "operations", 10, null))), label + " null pk");
        check("INVALID_PRIMARY_KEY".equals(refusal(() -> client.ontology().objects().FleetUnit().listLinked(Boolean.TRUE, "operations", 10, null))), label + " bool pk");
        check("INVALID_ARGUMENT".equals(refusal(() -> client.ontology().objects().FleetUnit().listLinked("u1", "operations", 0, null))), label + " pageSize 0");
        check("INVALID_ARGUMENT".equals(refusal(() -> client.ontology().objects().FleetUnit().listLinked("u1", "operations", 5, ""))), label + " empty token");
        check("INVALID_ARGUMENT".equals(refusal(() -> client.ontology().objects().FleetUnit().listLinked("u1", "operations", 5, "-1"))), label + " negative token");
        check("INVALID_ARGUMENT".equals(refusal(() -> client.ontology().objects().FleetUnit().listLinked("u1", "operations", 5, "abc"))), label + " non-digit token");
        check("LINK_TYPE_MISMATCH".equals(refusal(() -> client.ontology().objects().FleetUnit().pivotTo(
                new network.awai.osdk.runtime.LinkDescriptor<>("unit", "FleetOperation", "FleetUnit",
                        network.awai.osdk.runtime.LinkCardinality.MANY_TO_ONE, "fleet-unit-operations",
                        FleetUnit.SPEC, FleetUnit::fromMap)))), label + " source mismatch");
    }

    private static void links() throws Exception {
        int total = FoundryClient.LINK_TYPES.size()
                + network.awai.osdk.decision.FoundryClient.LINK_TYPES.size()
                + network.awai.osdk.disk.FoundryClient.LINK_TYPES.size()
                + network.awai.osdk.maturity.FoundryClient.LINK_TYPES.size()
                + network.awai.osdk.ownership.FoundryClient.LINK_TYPES.size()
                + network.awai.osdk.pipeline.FoundryClient.LINK_TYPES.size()
                + network.awai.osdk.agentos.FoundryClient.LINK_TYPES.size()
                + network.awai.osdk.dapppackage.FoundryClient.LINK_TYPES.size();
        check(FoundryClient.LINK_TYPES.size() == 8 && network.awai.osdk.decision.FoundryClient.LINK_TYPES.size() == 7
                && network.awai.osdk.disk.FoundryClient.LINK_TYPES.size() == 2 && network.awai.osdk.maturity.FoundryClient.LINK_TYPES.size() == 2
                && network.awai.osdk.ownership.FoundryClient.LINK_TYPES.size() == 6 && network.awai.osdk.pipeline.FoundryClient.LINK_TYPES.size() == 11
                && network.awai.osdk.agentos.FoundryClient.LINK_TYPES.size() == 5 && network.awai.osdk.dapppackage.FoundryClient.LINK_TYPES.size() == 11
                && total == 52, "52 linkTypes across 8 ontologies: " + total);
        FoundryClient mem = FoundryClient.builder().backend(new MemoryBackend()).build();
        seedFleetLinks(mem);
        verifyFleetLinks(mem, "memory");
        Path dir = Files.createTempDirectory("polyglot-java-links-");
        try {
            FoundryClient first = FoundryClient.builder().backend(new JournalBackend(dir.toFile())).build();
            seedFleetLinks(first);
            FoundryClient reopened = FoundryClient.builder().backend(new JournalBackend(dir.toFile())).build();
            verifyFleetLinks(reopened, "journal");
        } finally {
            File[] files = dir.toFile().listFiles();
            if (files != null) for (File f : files) f.delete();
            dir.toFile().delete();
        }
        network.awai.osdk.disk.FoundryClient disk = network.awai.osdk.disk.FoundryClient.builder().build();
        disk.ontology().actions().recordHostVolume().apply(network.awai.osdk.disk.RecordHostVolumeActionRequest.builder().volumeId("v1").build());
        disk.ontology().actions().recordDiskConsumer().apply(network.awai.osdk.disk.RecordDiskConsumerActionRequest.builder().consumerId("c1").volumeId("v1").build());
        disk.ontology().actions().recordDiskAdmission().apply(network.awai.osdk.disk.RecordDiskAdmissionActionRequest.builder().admissionId("a1").volumeId("v1").build());
        check(disk.ontology().links().HostVolume("v1").consumers().count() == 1 && disk.ontology().links().HostVolume("v1").admissions().count() == 1, "disk swapped links");
        MemoryBackend dpMem = new MemoryBackend().put(network.awai.osdk.dapppackage.DappPackage.builder().packageId("p1").build());
        network.awai.osdk.dapppackage.FoundryClient dp = network.awai.osdk.dapppackage.FoundryClient.builder().backend(dpMem).build();
        dp.ontology().actions().generateArtifact().apply(network.awai.osdk.dapppackage.GenerateArtifactActionRequest.builder().artifactId("art1").packageId("p1").build());
        check("p1".equals(dp.ontology().links().PackageArtifact("art1").package_().get().packageId()), "dapp_package reserved keyword package_");
        check("UNKNOWN_LINK".equals(refusal(() -> network.awai.osdk.home.FoundryClient.builder().build().ontology().objects().HomeApp().pivotTo("nope"))), "home no links");
    }

    private static void loopbackLinks() throws Exception {
        final List<String> seen = new ArrayList<>();
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            String path = exchange.getRequestURI().getRawPath();
            String query = exchange.getRequestURI().getRawQuery();
            String full = path + (query == null ? "" : "?" + query);
            String body;
            try (InputStream in = exchange.getRequestBody()) {
                java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
                byte[] chunk = new byte[4096];
                for (int n; (n = in.read(chunk)) > 0; ) buf.write(chunk, 0, n);
                body = new String(buf.toByteArray(), StandardCharsets.UTF_8);
            }
            synchronized (seen) { seen.add(exchange.getRequestMethod() + " " + full + " " + exchange.getRequestHeaders().getFirst("Authorization") + " " + body); }
            String reply;
            if (path.equals("/api/v2/ontologies")) reply = "{\"data\":[{\"apiName\":\"awai-7735hs-fleet\",\"rid\":\"ri.fleet\"}]}";
            else if (full.equals("/api/v2/ontologies/ri.fleet/objects/FleetUnit/u1/links/operations?pageSize=1"))
                reply = "{\"data\":[{\"operationId\":\"op1\",\"unitId\":\"u1\"}],\"nextPageToken\":\"tok2\"}";
            else if (full.equals("/api/v2/ontologies/ri.fleet/objects/FleetUnit/u1/links/operations?pageSize=1&pageToken=tok2"))
                reply = "{\"data\":[{\"operationId\":\"op2\",\"unitId\":\"u1\"}],\"nextPageToken\":null}";
            else if (path.equals("/api/v2/ontologies/ri.fleet/objects/FleetOperation/op1/links/unit"))
                reply = "{\"data\":[{\"unitId\":\"u1\"}],\"nextPageToken\":null}";
            else if (path.equals("/api/v2/ontologies/ri.fleet/objects/FleetOperation/bad/links/unit"))
                reply = "{\"data\":[{\"unitId\":\"u1\"},{\"unitId\":\"u2\"}],\"nextPageToken\":null}";
            else if (path.equals("/api/v2/ontologies/ri.fleet/objects/BootObservation/search"))
                reply = "{\"data\":[{\"observationId\":\"o1\",\"unitId\":\"u1\",\"bootIndex\":2}],\"nextPageToken\":null}";
            else if (path.equals("/api/v2/ontologies/ri.fleet/objects/BootObservation/aggregate"))
                reply = "{\"excludedItems\":0,\"accuracy\":\"ACCURATE\",\"data\":[{\"group\":{},\"metrics\":[{\"name\":\"sum_bootIndex\",\"value\":2}]}]}";
            else if (path.equals("/api/v2/ontologies/ri.fleet/objects/FleetUnit/search"))
                reply = body.contains("\"empty\"") ? "{\"data\":[],\"nextPageToken\":null}" : "{\"data\":[{\"unitId\":\"u1\"}],\"nextPageToken\":null}";
            else if (path.equals("/api/v2/ontologies/ri.fleet/objects/FleetUnit/u1/links/operations"))
                reply = "{\"data\":[{\"operationId\":\"op1\",\"unitId\":\"u1\"}],\"nextPageToken\":null}";
            else reply = null;
            byte[] data = (reply == null ? "{}" : reply).getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(reply == null ? 404 : 200, data.length);
            try (OutputStream out = exchange.getResponseBody()) { out.write(data); }
        });
        server.start();
        try {
            FoundryClient client = FoundryClient.builder().backend(new LoopbackBackend("http://127.0.0.1:" + server.getAddress().getPort(), "secret")).build();
            network.awai.osdk.runtime.Backend.Page p1 = client.ontology().links().FleetUnit("u1").operations().page(1, null);
            network.awai.osdk.runtime.Backend.Page p2 = client.ontology().links().FleetUnit("u1").operations().page(1, p1.nextPageToken);
            check(p1.data.size() == 1 && "tok2".equals(p1.nextPageToken) && p2.data.size() == 1 && p2.nextPageToken == null, "loopback link pagination");
            check(client.ontology().links().FleetUnit("missing").operations().page(5, null).data.isEmpty(), "loopback link 404 empty");
            check("u1".equals(client.ontology().links().FleetOperation("op1").unit().get().unitId()), "loopback reverse link");
            check("INVALID_LINK_RESPONSE".equals(refusal(() -> client.ontology().links().FleetOperation("bad").unit())), "loopback manyToOne >1 refused");
            ObjectSet<BootObservation> obs = client.ontology().links().FleetUnit("u1").bootObservations()
                    .where(BootObservationFilter.avbColor().eq("green")).orderBy(BootObservationFilter.bootIndex().desc());
            check(obs.fetchList().size() == 1 && Math.abs(obs.sum(BootObservationFilter.bootIndex()).get() - 2.0) < 1e-9, "loopback linked where+orderBy+sum");
            check(client.ontology().objects().FleetUnit().where(FleetUnitFilter.unitId().eq("empty")).pivotTo("operations").fetchList().isEmpty(), "loopback empty pivotTo");
            check(client.ontology().objects().FleetUnit().where(FleetUnitFilter.unitId().eq("u1")).pivotTo("operations").fetchList().size() == 1, "loopback pivotTo");
            int before = seen.size();
            check("UNKNOWN_LINK".equals(refusal(() -> client.ontology().objects().FleetUnit().listLinked("u1", "nope", 5, null))), "loopback unknown link before HTTP");
            check("INVALID_PRIMARY_KEY".equals(refusal(() -> client.ontology().objects().FleetUnit().listLinked("", "operations", 5, null))), "loopback empty pk before HTTP");
            check("INVALID_ARGUMENT".equals(refusal(() -> client.ontology().objects().FleetUnit().listLinked("u1", "operations", 0, null))), "loopback pageSize 0 before HTTP");
            check("INVALID_ARGUMENT".equals(refusal(() -> client.ontology().objects().FleetUnit().listLinked("u1", "operations", 5, ""))), "loopback empty token before HTTP");
            check(seen.size() == before, "loopback link validation made no HTTP calls");
        } finally {
            server.stop(0);
        }
        check(seen.get(1).equals("GET /api/v2/ontologies/ri.fleet/objects/FleetUnit/u1/links/operations?pageSize=1 Bearer secret "), seen.get(1));
        check(seen.get(2).equals("GET /api/v2/ontologies/ri.fleet/objects/FleetUnit/u1/links/operations?pageSize=1&pageToken=tok2 Bearer secret "), seen.get(2));
    }
}
