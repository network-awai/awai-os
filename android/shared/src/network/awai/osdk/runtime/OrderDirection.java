// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

/** Sort direction in a Foundry v2 SearchJsonQueryV2 {@code orderBy.fields} entry. */
public enum OrderDirection {
    ASC("asc"),
    DESC("desc");

    private final String wire;

    OrderDirection(String wire) { this.wire = wire; }

    public String wireValue() { return wire; }

    /** Strict parser for wire values ({@code "asc"} or {@code "desc"}); anything else fails closed. */
    public static OrderDirection fromWire(String value) {
        if ("asc".equals(value)) return ASC;
        if ("desc".equals(value)) return DESC;
        throw new OsdkException("INVALID_ARGUMENT", "orderBy direction must be 'asc' or 'desc', got " + value);
    }
}
