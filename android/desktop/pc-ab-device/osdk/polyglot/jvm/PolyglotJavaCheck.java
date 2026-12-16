// codex:awaios-polyglot-osdk: JVM checks of the generated Java ontology clients, run by polyglot-osdk.test.mts.
//
//   java PolyglotJavaCheck                      the checks below; prints "ok <n>"
//   java PolyglotJavaCheck --home-rows FILE     HomeObjects.fromSnapshot of the snapshot JSON in FILE, as JSON
//   java PolyglotJavaCheck --home-wire FILE     what AwaiHost.snapshot() sends for those values (HomeObjects.deviceWire,
//                                               agendaWire), as JSON
import com.sun.net.httpserver.HttpServer;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import network.awai.osdk.fleet.FleetUnit;
import network.awai.osdk.fleet.FleetUnitFilter;
import network.awai.osdk.fleet.FoundryClient;
import network.awai.osdk.fleet.RegisterFleetUnitActionRequest;
import network.awai.osdk.fleet.UpdateFleetUnitActionRequest;
import network.awai.osdk.home.HomeApp;
import network.awai.osdk.runtime.ActionResponse;
import network.awai.osdk.runtime.ActionValidationException;
import network.awai.osdk.runtime.Json;
import network.awai.osdk.runtime.LoopbackBackend;
import network.awai.osdk.runtime.MemoryBackend;
import network.awai.osdk.runtime.ObjectEdit;
import network.awai.osdk.runtime.OntologyObject;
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
        home();
        loopback();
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
            check(!backend.toString().contains("secret"), "token is not printed");
        } finally {
            server.stop(0);
        }
        check(seen.size() == 4, "no request for a locally refused action: " + seen);
        check(seen.get(0).equals("GET /api/v2/ontologies Bearer secret "), seen.get(0));
        check(seen.get(2).endsWith("{\"pageSize\":1000,\"where\":{\"type\":\"eq\",\"field\":\"fleetId\",\"value\":\"f1\"}}"), seen.get(2));
        check(seen.get(3).equals("POST /api/v2/ontologies/ri.fleet/actions/register-fleet-unit/apply Bearer secret "
                + "{\"parameters\":{\"unitId\":\"u9\"},\"options\":{\"mode\":\"VALIDATE_ONLY\",\"returnEdits\":\"NONE\"}}"), seen.get(3));
    }
}
