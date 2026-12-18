// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.regex.Pattern;

/** The ontology value types the generated clients carry, with the same checks as the Python runtime. */
public enum PropertyType {
    STRING, INTEGER, LONG, DOUBLE, BOOLEAN, TIMESTAMP, OBJECT_REFERENCE, INTERFACE_REFERENCE;

    private static final Pattern TIMESTAMP_FORMAT =
            Pattern.compile("\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,9})?(Z|[+-]\\d{2}:\\d{2})");

    /** Null when {@code value} (non-null) is valid for this type, else the failed constraint. */
    public String check(Object value) {
        switch (this) {
            case STRING:
            case OBJECT_REFERENCE:
            case INTERFACE_REFERENCE:
                return value instanceof String ? null : "expected string, got " + value.getClass().getSimpleName();
            case INTEGER:
                if (!(value instanceof Integer || value instanceof Long || value instanceof Short || value instanceof Byte))
                    return "expected integer, got " + value.getClass().getSimpleName();
                long i = ((Number) value).longValue();
                return i >= Integer.MIN_VALUE && i <= Integer.MAX_VALUE ? null : "integer out of range";
            case LONG:
                return value instanceof Long || value instanceof Integer || value instanceof Short || value instanceof Byte
                        ? null : "expected long, got " + value.getClass().getSimpleName();
            case DOUBLE:
                if (!(value instanceof Number)) return "expected double, got " + value.getClass().getSimpleName();
                double d = ((Number) value).doubleValue();
                return Double.isNaN(d) || Double.isInfinite(d) ? "double must be finite" : null;
            case BOOLEAN:
                return value instanceof Boolean ? null : "expected boolean, got " + value.getClass().getSimpleName();
            case TIMESTAMP:
                return value instanceof String && TIMESTAMP_FORMAT.matcher((String) value).matches()
                        ? null : "expected an ISO-8601 timestamp with a zone";
            default:
                return "unsupported type " + this;
        }
    }
}
