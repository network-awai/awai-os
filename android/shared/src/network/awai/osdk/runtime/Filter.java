// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** A where clause in the Foundry v2 SearchJsonQueryV2 shape, also evaluated locally. */
public final class Filter {
    private final Map<String, Object> wire;

    Filter(Map<String, Object> wire) { this.wire = wire; }

    static Filter leaf(String type, String field, Object value) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("type", type);
        m.put("field", field);
        m.put("value", value);
        return new Filter(m);
    }

    private static Filter group(String type, Object value) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("type", type);
        m.put("value", value);
        return new Filter(m);
    }

    public static Filter and(Filter... filters) { return group("and", wires(filters)); }

    public static Filter or(Filter... filters) { return group("or", wires(filters)); }

    public static Filter not(Filter filter) { return group("not", filter.wire); }

    public Filter and(Filter other) { return and(this, other); }

    private static List<Object> wires(Filter[] filters) {
        List<Object> out = new ArrayList<>();
        for (Filter f : Arrays.asList(filters)) out.add(f.wire);
        return out;
    }

    public Map<String, Object> toWire() { return wire; }

    public boolean matches(Map<String, ?> row) { return matches(wire, row); }

    @SuppressWarnings({"unchecked", "rawtypes"})
    private static boolean matches(Map<String, Object> q, Map<String, ?> row) {
        String type = (String) q.get("type");
        if ("and".equals(type)) {
            for (Object x : (List<Object>) q.get("value")) if (!matches((Map<String, Object>) x, row)) return false;
            return true;
        }
        if ("or".equals(type)) {
            for (Object x : (List<Object>) q.get("value")) if (matches((Map<String, Object>) x, row)) return true;
            return false;
        }
        if ("not".equals(type)) return !matches((Map<String, Object>) q.get("value"), row);
        Object value = row.get((String) q.get("field"));
        Object target = q.get("value");
        if ("isNull".equals(type)) return (value == null) == Boolean.TRUE.equals(target);
        if ("eq".equals(type)) return value != null && numberOrSelf(value).equals(numberOrSelf(target));
        if (value == null || target == null) return false;
        int c;
        if (value instanceof Number && target instanceof Number) c = Double.compare(((Number) value).doubleValue(), ((Number) target).doubleValue());
        else if (value instanceof Comparable && value.getClass() == target.getClass()) c = ((Comparable) value).compareTo(target);
        else return false;
        switch (type) {
            case "lt": return c < 0;
            case "gt": return c > 0;
            case "lte": return c <= 0;
            case "gte": return c >= 0;
            default: throw new OsdkException("UNSUPPORTED_FILTER", type);
        }
    }

    private static Object numberOrSelf(Object v) {
        return v instanceof Integer || v instanceof Long || v instanceof Short || v instanceof Byte ? (Object) ((Number) v).longValue() : v;
    }
}
