// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.LinkedHashMap;
import java.util.Map;

/** One Foundry v2 AggregationV2 metric specification. */
public final class Aggregation {
    public enum Type {
        COUNT("count"),
        MIN("min"),
        MAX("max"),
        SUM("sum"),
        AVG("avg"),
        EXACT_DISTINCT("exactDistinct");

        private final String wire;

        Type(String wire) { this.wire = wire; }

        public String wireValue() { return wire; }
    }

    public final Type type;
    public final String field;
    public final String name;

    private Aggregation(Type type, String field, String name) {
        if (type == null) throw new OsdkException("INVALID_ARGUMENT", "aggregation type must not be null");
        if (type == Type.COUNT) {
            if (field != null) throw new OsdkException("INVALID_ARGUMENT", "count aggregation does not take a field");
            this.field = null;
            this.name = name == null ? "count" : name;
        } else {
            if (field == null || field.isEmpty())
                throw new OsdkException("INVALID_ARGUMENT", type.wireValue() + " aggregation requires a field");
            this.field = field;
            this.name = name == null ? type.wireValue() + "_" + field : name;
        }
        if (this.name.isEmpty()) throw new OsdkException("INVALID_ARGUMENT", "aggregation name must not be empty");
        this.type = type;
    }

    private static String fieldOf(PropertyFilter<?> property) {
        if (property == null) throw new OsdkException("INVALID_ARGUMENT", "aggregation property must not be null");
        return property.apiName();
    }

    public static Aggregation count() { return new Aggregation(Type.COUNT, null, null); }

    public static Aggregation count(String name) { return new Aggregation(Type.COUNT, null, name); }

    public static Aggregation min(PropertyFilter<?> property) { return min(fieldOf(property)); }

    public static Aggregation min(PropertyFilter<?> property, String name) { return min(fieldOf(property), name); }

    public static Aggregation min(String field) { return new Aggregation(Type.MIN, field, null); }

    public static Aggregation min(String field, String name) { return new Aggregation(Type.MIN, field, name); }

    public static Aggregation max(PropertyFilter<?> property) { return max(fieldOf(property)); }

    public static Aggregation max(PropertyFilter<?> property, String name) { return max(fieldOf(property), name); }

    public static Aggregation max(String field) { return new Aggregation(Type.MAX, field, null); }

    public static Aggregation max(String field, String name) { return new Aggregation(Type.MAX, field, name); }

    public static Aggregation sum(PropertyFilter<?> property) { return sum(fieldOf(property)); }

    public static Aggregation sum(PropertyFilter<?> property, String name) { return sum(fieldOf(property), name); }

    public static Aggregation sum(String field) { return new Aggregation(Type.SUM, field, null); }

    public static Aggregation sum(String field, String name) { return new Aggregation(Type.SUM, field, name); }

    public static Aggregation avg(PropertyFilter<?> property) { return avg(fieldOf(property)); }

    public static Aggregation avg(PropertyFilter<?> property, String name) { return avg(fieldOf(property), name); }

    public static Aggregation avg(String field) { return new Aggregation(Type.AVG, field, null); }

    public static Aggregation avg(String field, String name) { return new Aggregation(Type.AVG, field, name); }

    public static Aggregation exactDistinct(PropertyFilter<?> property) { return exactDistinct(fieldOf(property)); }

    public static Aggregation exactDistinct(PropertyFilter<?> property, String name) { return exactDistinct(fieldOf(property), name); }

    public static Aggregation exactDistinct(String field) { return new Aggregation(Type.EXACT_DISTINCT, field, null); }

    public static Aggregation exactDistinct(String field, String name) { return new Aggregation(Type.EXACT_DISTINCT, field, name); }

    public Map<String, Object> toWire() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("type", type.wireValue());
        if (field != null) m.put("field", field);
        m.put("name", name);
        return m;
    }

    @Override public String toString() { return toWire().toString(); }
}
