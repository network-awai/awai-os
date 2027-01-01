package network.awai.hataraku.core;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * What the screen says for a state of the machine (`Machine.report`). It names texts of `res/values/strings.xml` and has none
 * of its own, so it can be checked without Android. A state it does not know shows as "needs attention", never as running.
 */
public final class Show {
    private Show() {}
    /** `act` is what the part can be told: stop, again, look or start; null for nothing. `body` may be null. */
    public record Part(String tone, String chip, String body, String act) {}
    /** `act`: model (choose a file), agree (read and sign again) or null. `body` may be null. */
    public record Banner(String tone, String title, String body, String act) {}
    public record Page(Part own, Part lend, List<Banner> banners) {}

    public static final long SOON_SEC = 7 * 86_400;
    private static final Set<String> STARTING = Set.of("engine-not-ready", "model-not-checked");

    public static Page of(Map<String, Object> r, long now) {
        List<Banner> top = new ArrayList<>();
        if (!Boolean.TRUE.equals(r.get("server"))) return new Page(null, null, List.of(new Banner("warn", "p_not_server", "p_not_server_body", null)));
        Map<String, Object> own = Json.map(r.get("own")), lend = Json.map(r.get("lending"));
        if (Boolean.TRUE.equals(r.get("unsaved"))) top.add(new Banner("warn", "p_unsaved", "p_unsaved_body", null));
        String model = Json.str(Json.map(r.get("model")), "problem"), run = Json.str(lend, "run");
        boolean ownOn = Boolean.TRUE.equals(own.get("on")), lends = "on".equals(run);
        if ("model-not-checked".equals(model)) model = null;
        if (model != null && (ownOn || lends)) top.add(new Banner("bad", model.equals("no-model-file") ? "p_no_model" : "p_wrong_model", "p_model_body", "model"));
        else if (ownOn && fails(own) || lends && fails(lend)) top.add(wrongCpu(own) || wrongCpu(lend) ? new Banner("bad", "p_cpu", null, null) : new Banner("bad", "p_engine", "p_engine_body", null));
        Part a = !ownOn ? new Part("off", "c_paused", "b_own_off", "start")
            : own.get("problem") != null ? new Part("bad", "c_attention", "b_door", "stop")
            : model != null || fails(own) ? new Part("bad", "c_attention", null, "stop")
            : ready(own) ? new Part("good", "c_on", Json.str(Json.map(r.get("network")), "at") == null ? "b_own" : "b_own_net", "stop") : new Part("info", "c_starting", "b_starting", "stop");
        Part b = lend.get("problem") != null ? new Part("off", "c_not_lending", "no-desk".equals(lend.get("problem")) ? "b_no_desk" : "b_wait", null) : lending(lend, run, model, now, top);
        if (lend.get("signAgain") != null) top.add(new Banner("warn", Boolean.TRUE.equals(lend.get("signLate")) ? "p_sign_again" : "p_not_taken", "p_sign_again_body", null));
        return new Page(a, b, List.copyOf(top));
    }
    /** The door to the other computers of the network, or null while it is closed. */
    public static Part network(Map<String, Object> r) {
        Map<String, Object> n = Json.map(r.get("network"));
        if (n == null || !Boolean.TRUE.equals(n.get("on"))) return null;
        String no = Json.str(n, "problem");
        if (no != null) return new Part("bad", "c_attention", no.equals("no-network") ? "b_net_none" : no.equals("not-allowed") ? "b_net_not_allowed" : no.equals("no-certificate") ? "b_net_no_certificate" : "b_net_taken", null);
        // They get an answer only when this computer's own programs get one.
        String model = Json.str(Json.map(r.get("model")), "problem");
        if (model != null && !model.equals("model-not-checked") || fails(Json.map(r.get("own")))) return new Part("bad", "c_attention", "b_net_wait", null);
        return Json.str(n, "at") == null || !ready(Json.map(r.get("own"))) ? new Part("info", "c_starting", "b_net_wait", null) : new Part("good", "c_open", "b_net", null);
    }
    private static boolean ready(Map<String, Object> part) { Map<String, Object> e = Json.map(part.get("engine")); return e != null && Boolean.TRUE.equals(e.get("ready")); }
    private static boolean fails(Map<String, Object> part) { return !ready(part) && Json.num(Json.map(part.get("engine")), "failed", 0) > 0; }
    private static boolean wrongCpu(Map<String, Object> part) { Map<String, Object> e = Json.map(part.get("engine")); return e != null && Boolean.TRUE.equals(e.get("wrongCpu")); }

    private static Part lending(Map<String, Object> l, String run, String model, long now, List<Banner> top) {
        if ("paused".equals(run)) return new Part("off", "c_paused", "b_paused", "again");
        // After a withdrawal the person may want to delete the app, and has to see when everything was sent.
        if ("stopped".equals(run)) return new Part("off", "c_not_lending", Boolean.FALSE.equals(l.get("open")) ? "b_all_sent" : "b_sending", "look");
        if (!"on".equals(run)) return new Part("off", "c_not_lending", "b_not_lending", "look");
        List<?> no = l.get("against") instanceof List<?> x ? x : List.of("unknown");
        if (no.contains("consent-ended")) { top.add(new Banner("warn", "p_ended", "p_soon_body", "agree")); return new Part("off", "c_not_lending", "b_wait", "look"); }
        if (Json.num(l, "until", 0) - now < SOON_SEC) top.add(new Banner("warn", "p_soon", "p_soon_body", "agree"));
        Banner stops = no.contains("clock-goes-back") ? new Banner("warn", "p_clock", "p_clock_body", null)
            : no.stream().anyMatch(s -> String.valueOf(s).startsWith("ledger-says-")) ? new Banner("bad", "p_refused", "p_refused_body", null)
            : no.contains("disk-full") ? new Banner("bad", "p_disk", "p_disk_body", null)
            : no.contains("not-allowed-to-run") ? new Banner("warn", "p_other_model", "p_other_model_body", null)
            : no.contains("power-not-measured") || no.contains("over-the-power-limit") ? new Banner("warn", "p_power", "t_power_unknown", null)
            : no.contains("heat-not-measured") ? new Banner("warn", "p_heat", "p_heat_body", null) : null;
        if (stops != null) { top.add(stops); return new Part("bad", "c_attention", "b_wait", "stop"); }
        if (model != null || fails(l)) return new Part("bad", "c_attention", "b_wait", "stop");
        if (no.contains("over-the-heat-limit")) return new Part("info", "c_rest", "b_heat", "stop");
        if (no.contains("outside-the-hours")) return new Part("info", "c_rest", "b_night", "stop");
        if (Json.num(l, "working", 0) > 0) return new Part("good", no.contains("user-is-active") ? "c_rest" : "c_working", no.contains("user-is-active") ? "b_in_use" : "b_ready", "stop");
        if (no.stream().anyMatch(STARTING::contains)) return new Part("info", "c_starting", "b_starting", "stop");
        if (!Boolean.TRUE.equals(l.get("line"))) { top.add(new Banner("warn", "p_offline", "p_offline_body", null)); return new Part("warn", "c_offline", "b_wait", "stop"); }
        if (no.contains("user-is-active")) return new Part("info", "c_rest", "b_in_use", "stop");
        if (no.isEmpty()) return new Part("good", "c_waiting", "b_ready", "stop");
        return no.equals(List.of("no-open-offer")) ? new Part("info", "c_starting", "b_wait", "stop") : new Part("bad", "c_attention", "b_wait", "stop");
    }

    /** The text for the state of one job (`jobs` of the report). */
    public static String job(Map<String, Object> j) {
        String status = Json.str(j, "status"), ledger = String.valueOf(j.get("ledger"));
        return ledger.equals("settled") ? "r_done" : ledger.equals("refunded") ? "r_back" : "abandoned".equals(status) || "late".equals(status) ? "r_back_wait" : "taken".equals(status) ? "r_working" : "r_waiting";
    }
}
