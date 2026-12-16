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
        out.put("HomeDevice", Collections.<OntologyObject>singletonList(HomeDevice.builder()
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
                .build()));
        List<Object> agenda = s.get("agenda") instanceof List ? (List<Object>) s.get("agenda") : Collections.emptyList();
        List<OntologyObject> events = new ArrayList<>();
        for (int i = 0; i < agenda.size(); i++) {
            if (!(agenda.get(i) instanceof Map)) continue;
            Map<String, Object> e = (Map<String, Object>) agenda.get(i);
            String at = isoInstant(e.get("at"));
            if (at == null) continue;
            Object id = e.get("id");
            Object title = e.get("title");
            events.add(HomeAgendaEvent.builder().eventId(id == null ? Integer.toString(i) : String.valueOf(id))
                    .title(title == null ? "" : String.valueOf(title)).at(at).build());
        }
        out.put("HomeAgendaEvent", events);
        return out;
    }
}
