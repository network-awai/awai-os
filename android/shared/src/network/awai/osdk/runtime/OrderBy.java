// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/** Foundry v2 SearchOrderByV2 clause: {@code {"fields": [{"field": ..., "direction": "asc"|"desc"}]}}. */
public final class OrderBy {
    private final List<Field> fields;

    private OrderBy(List<Field> fields) {
        if (fields == null || fields.isEmpty())
            throw new OsdkException("INVALID_ARGUMENT", "orderBy requires at least one field");
        List<Field> copy = new ArrayList<>(fields.size());
        for (Field f : fields) {
            if (f == null) throw new OsdkException("INVALID_ARGUMENT", "orderBy field must not be null");
            copy.add(f);
        }
        this.fields = Collections.unmodifiableList(copy);
    }

    public static Field field(String field, OrderDirection direction) { return new Field(field, direction); }

    public static Field field(String field, String direction) { return new Field(field, OrderDirection.fromWire(direction)); }

    public static OrderBy asc(String field) { return of(new Field(field, OrderDirection.ASC)); }

    public static OrderBy desc(String field) { return of(new Field(field, OrderDirection.DESC)); }

    public static OrderBy of(Field... fields) {
        if (fields == null || fields.length == 0)
            throw new OsdkException("INVALID_ARGUMENT", "orderBy requires at least one field");
        return new OrderBy(Arrays.asList(fields));
    }

    public static OrderBy of(List<Field> fields) { return new OrderBy(fields); }

    public List<Field> fields() { return fields; }

    public OrderBy thenBy(Field... more) {
        if (more == null || more.length == 0)
            throw new OsdkException("INVALID_ARGUMENT", "thenBy requires at least one field");
        List<Field> combined = new ArrayList<>(fields.size() + more.length);
        combined.addAll(fields);
        combined.addAll(Arrays.asList(more));
        return new OrderBy(combined);
    }

    public OrderBy thenBy(OrderBy other) {
        if (other == null) throw new OsdkException("INVALID_ARGUMENT", "orderBy must not be null");
        List<Field> combined = new ArrayList<>(fields.size() + other.fields.size());
        combined.addAll(fields);
        combined.addAll(other.fields);
        return new OrderBy(combined);
    }

    public Map<String, Object> toWire() {
        List<Object> list = new ArrayList<>(fields.size());
        for (Field f : fields) list.add(f.toWire());
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("fields", list);
        return m;
    }

    @Override public boolean equals(Object other) { return other instanceof OrderBy && fields.equals(((OrderBy) other).fields); }

    @Override public int hashCode() { return fields.hashCode(); }

    @Override public String toString() { return "OrderBy" + fields; }

    /** One sort key in {@code orderBy.fields}. */
    public static final class Field {
        public final String field;
        public final OrderDirection direction;

        public Field(String field, OrderDirection direction) {
            if (field == null || field.isEmpty())
                throw new OsdkException("INVALID_ARGUMENT", "orderBy field name must not be empty");
            if (direction == null)
                throw new OsdkException("INVALID_ARGUMENT", "orderBy direction must not be null");
            this.field = field;
            this.direction = direction;
        }

        public Map<String, Object> toWire() {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("field", field);
            m.put("direction", direction.wireValue());
            return m;
        }

        @Override public boolean equals(Object other) {
            if (!(other instanceof Field)) return false;
            Field f = (Field) other;
            return field.equals(f.field) && direction == f.direction;
        }

        @Override public int hashCode() { return Objects.hash(field, direction); }

        @Override public String toString() { return field + " " + direction.wireValue(); }
    }
}
