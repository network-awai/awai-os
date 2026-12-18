package network.awai.platform;

import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import network.awai.osdk.home.HomeAgendaEvent;
import network.awai.osdk.home.HomeAgent;
import network.awai.osdk.home.HomeApp;
import network.awai.osdk.home.HomeDevice;
import network.awai.osdk.runtime.OntologyObject;

/**
 * The Awai Home objects (android/agent-home/home-ontology.json) built from the AwaiHost bridge snapshot with the
 * generated ontology types (codex:awaios-polyglot-osdk), so the Java host and the page's @osdk/client engine
 * (android/agent-home/src/engine.ts rowsFromSnapshot) share one schema. The polyglot test checks that both map the
 * same snapshot to the same rows. Pure Java: no Android or org.json types, so it also runs on the JVM.
 */
public final class HomeObjects {
    private HomeObjects() {}

    static final String HOME_PACKAGE = "network.awai.home";

    /** Agents Home knows how to reach (engine.ts KNOWN_AGENTS). */
    static final List<HomeAgent> KNOWN_AGENTS = Collections.singletonList(
            HomeAgent.builder().agentId("manimani").displayName("Manimani").appId("network.itonami.app").provider("Itonami").build());

    private static final DateTimeFormatter ISO_MILLIS = DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC);

    /** "true" | "false" | "unknown", as engine.ts tri(). */
    static String tri(Object v) {
        return Boolean.TRUE.equals(v) ? "true" : Boolean.FALSE.equals(v) ? "false" : "unknown";
    }

    static boolean isAgentApp(String appId) {
        for (HomeAgent a : KNOWN_AGENTS) if (appId.equals(a.appId().orElse(null))) return true;
        return false;
    }

    /** One launchable app as a HomeApp; the builder refuses an empty package id. */
    public static HomeApp app(String id, String label, String icon, boolean paused) {
        return HomeApp.builder().appId(id).label(label).icon(icon == null ? "" : icon)
                .role(isAgentApp(id) ? "agent" : "app").paused(tri(paused)).build();
    }

    /** The bridge's wire entry for an app (AwaiHost.snapshot().apps[i]): id, label, icon, paused. Unchanged format. */
    public static Map<String, Object> hostEntry(HomeApp app) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", app.appId());
        m.put("label", app.label().orElse(""));
        m.put("icon", app.icon().orElse(""));
        m.put("paused", "true".equals(app.paused().orElse("unknown")));
        return m;
    }

    private static String stringOr(Object v, String fallback) {
        return v instanceof String ? (String) v : fallback;
    }

    /** engine.ts new Date(at).toISOString() for the values the host sends: epoch milliseconds or ISO-8601. */
    static String isoInstant(Object at) {
        Instant t = null;
        if (at instanceof Number) {
            double ms = ((Number) at).doubleValue();
            if (!Double.isNaN(ms) && Math.abs(ms) <= 8.64e15) t = Instant.ofEpochMilli((long) ms);
        } else if (at instanceof String) {
            String s = (String) at;
            try {
                t = OffsetDateTime.parse(s).toInstant();
            } catch (DateTimeParseException notOffset) {
                try {
                    t = LocalDate.parse(s).atStartOfDay(ZoneOffset.UTC).toInstant();
                } catch (DateTimeParseException notDate) {
                    t = null;
                }
            }
        }
        return t == null ? null : ISO_MILLIS.format(t);
    }

    /** engine.ts rowsFromSnapshot: type api name -> objects, from a parsed AwaiHost.snapshot(). */
    @SuppressWarnings("unchecked")
    public static Map<String, List<OntologyObject>> fromSnapshot(Map<String, ?> s) {
        List<Object> apps = s.get("apps") instanceof List ? (List<Object>) s.get("apps") : Collections.emptyList();
        Set<String> installed = new HashSet<>();
        for (Object a : apps) if (a instanceof Map) {
            Object id = ((Map<String, Object>) a).get("id");
            if (id instanceof String) installed.add((String) id);
        }
        Map<String, List<OntologyObject>> out = new LinkedHashMap<>();
        List<OntologyObject> agents = new ArrayList<>();
        for (HomeAgent a : KNOWN_AGENTS)
            agents.add(a.toBuilder().availability(installed.contains(a.appId().orElse("")) ? "ready" : "not-installed").activity("unknown").build());
        out.put("HomeAgent", agents);
        List<OntologyObject> appRows = new ArrayList<>();
        for (Object a : apps) {
            if (!(a instanceof Map)) continue;
            Map<String, Object> m = (Map<String, Object>) a;
            if (!(m.get("id") instanceof String) || !(m.get("label") instanceof String) || HOME_PACKAGE.equals(m.get("id"))) continue;
            String id = (String) m.get("id");
            appRows.add(HomeApp.builder().appId(id).label((String) m.get("label")).icon(stringOr(m.get("icon"), ""))
                    .role(isAgentApp(id) ? "agent" : "app").paused(tri(m.get("paused"))).build());
        }
        out.put("HomeApp", appRows);
        out.put("HomeDevice", Collections.<OntologyObject>singletonList(device(s)));
        List<Object> agenda = s.get("agenda") instanceof List ? (List<Object>) s.get("agenda") : Collections.emptyList();
        List<OntologyObject> events = new ArrayList<>();
        for (int i = 0; i < agenda.size(); i++) {
            if (!(agenda.get(i) instanceof Map)) continue;
            HomeAgendaEvent e = agendaEvent((Map<String, ?>) agenda.get(i), i);
            if (e != null) events.add(e);
        }
        out.put("HomeAgendaEvent", events);
        return out;
    }

    /** The snapshot fields that make the HomeDevice (engine.ts HOME_SNAPSHOT_FIELDS without apps and agenda). */
    public static final List<String> DEVICE_FIELDS = Collections.unmodifiableList(java.util.Arrays.asList(
            "platform", "locale", "isPC", "isDefaultHome", "hasEthernet", "hasWifi", "storageKind", "motionReduced", "is24Hour"));

    /** This device from the host's raw values (a missing or mistyped value becomes "unknown"), as engine.ts. */
    public static HomeDevice device(Map<String, ?> s) {
        return HomeDevice.builder()
                .deviceId("this-device")
                .platform(stringOr(s.get("platform"), "unknown"))
                .locale(stringOr(s.get("locale"), "unknown"))
                .isPC(tri(s.get("isPC")))
                .isDefaultHome(tri(s.get("isDefaultHome")))
                .hasEthernet(tri(s.get("hasEthernet")))
                .hasWifi(tri(s.get("hasWifi")))
                .storageKind(stringOr(s.get("storageKind"), "unknown"))
                .motionReduced(tri(s.get("motionReduced")))
                .is24Hour(tri(s.get("is24Hour")))
                .build();
    }

    /**
     * The bridge's wire fields for a HomeDevice (AwaiHost.snapshot()): strings as they are, "true" / "false" as JSON
     * booleans, "unknown" left out, so engine.ts reads back the same HomeDevice.
     */
    public static Map<String, Object> deviceWire(HomeDevice d) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("platform", d.platform().orElse("unknown"));
        m.put("locale", d.locale().orElse("unknown"));
        putTri(m, "isPC", d.isPC().orElse("unknown"));
        putTri(m, "isDefaultHome", d.isDefaultHome().orElse("unknown"));
        putTri(m, "hasEthernet", d.hasEthernet().orElse("unknown"));
        putTri(m, "hasWifi", d.hasWifi().orElse("unknown"));
        m.put("storageKind", d.storageKind().orElse("unknown"));
        putTri(m, "motionReduced", d.motionReduced().orElse("unknown"));
        putTri(m, "is24Hour", d.is24Hour().orElse("unknown"));
        return m;
    }

    private static void putTri(Map<String, Object> m, String key, String v) {
        if ("true".equals(v)) m.put(key, Boolean.TRUE);
        else if ("false".equals(v)) m.put(key, Boolean.FALSE);
    }

    /**
     * One agenda entry as engine.ts maps it: eventId the entry's id (or its index), title, at in UTC. Null when there
     * is no valid time, or when the id is empty (an object needs a primary key; engine.ts would keep "").
     */
    public static HomeAgendaEvent agendaEvent(Map<String, ?> e, int index) {
        String at = isoInstant(e.get("at"));
        if (at == null) return null;
        Object id = e.get("id");
        Object title = e.get("title");
        String eventId = id == null ? Integer.toString(index) : String.valueOf(id);
        if (eventId.isEmpty()) return null;
        return HomeAgendaEvent.builder().eventId(eventId).title(title == null ? "" : String.valueOf(title)).at(at).build();
    }

    /** The bridge's wire entry for an agenda event (AwaiHost.snapshot().agenda[i]): id, title, at (ISO-8601 UTC). */
    public static Map<String, Object> agendaWire(HomeAgendaEvent e) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", e.eventId());
        m.put("title", e.title().orElse(""));
        m.put("at", e.at().orElse(""));
        return m;
    }

    /** agendaWire for each entry of the agenda as the host read it (a non-object entry keeps its index and is left out). */
    public static List<Map<String, Object>> agendaWire(List<?> raw) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (int i = 0; i < raw.size(); i++) {
            if (!(raw.get(i) instanceof Map)) continue;
            @SuppressWarnings("unchecked") HomeAgendaEvent e = agendaEvent((Map<String, ?>) raw.get(i), i);
            if (e != null) out.add(agendaWire(e));
        }
        return out;
    }

    /** An event Yotei persists (persistEvents): the host's limits, then the HomeAgendaEvent it becomes; null refuses. */
    public static HomeAgendaEvent persistedEvent(String id, String title, long atMillis) {
        if (id == null || title == null || title.length() > 160 || id.length() > 80 || atMillis <= 0) return null;
        Map<String, Object> e = new LinkedHashMap<>();
        e.put("id", id);
        e.put("title", title);
        e.put("at", atMillis);
        try {
            return agendaEvent(e, 0);
        } catch (RuntimeException invalid) {
            return null;
        }
    }
}
