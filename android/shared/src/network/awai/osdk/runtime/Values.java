// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.Map;

/** Typed reads from ontology JSON for the generated {@code fromMap}; a value of the wrong type is refused. */
public final class Values {
    private Values() {}

    private static OsdkException wrong(String key, Object v, String kind) {
        return new OsdkException("INVALID_ARGUMENT", key + ": expected " + kind + ", got " + v.getClass().getSimpleName());
    }

    public static String string(Map<String, ?> m, String key) {
        Object v = m.get(key);
        if (v == null || v instanceof String) return (String) v;
        throw wrong(key, v, "string");
    }

    public static Integer integer(Map<String, ?> m, String key) {
        Object v = m.get(key);
        if (v == null) return null;
        if (v instanceof Integer) return (Integer) v;
        if (v instanceof Long && ((Long) v) >= Integer.MIN_VALUE && ((Long) v) <= Integer.MAX_VALUE) return ((Long) v).intValue();
        throw wrong(key, v, "integer");
    }

    public static Long long_(Map<String, ?> m, String key) {
        Object v = m.get(key);
        if (v == null) return null;
        if (v instanceof Long || v instanceof Integer) return ((Number) v).longValue();
        throw wrong(key, v, "long");
    }

    public static Double double_(Map<String, ?> m, String key) {
        Object v = m.get(key);
        if (v == null) return null;
        if (v instanceof Number) return ((Number) v).doubleValue();
        throw wrong(key, v, "double");
    }

    public static Boolean boolean_(Map<String, ?> m, String key) {
        Object v = m.get(key);
        if (v == null || v instanceof Boolean) return (Boolean) v;
        throw wrong(key, v, "boolean");
    }
}
