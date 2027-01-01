// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

/** {@code <Type>Filter.<property>()}: typed comparisons that build {@link Filter}s. */
public final class PropertyFilter<V> {
    private final String apiName;
    private final PropertyType type;

    public PropertyFilter(String apiName, PropertyType type) {
        this.apiName = apiName;
        this.type = type;
    }

    public String apiName() { return apiName; }

    public PropertyType type() { return type; }

    public OrderBy.Field asc() { return OrderBy.field(apiName, OrderDirection.ASC); }

    public OrderBy.Field desc() { return OrderBy.field(apiName, OrderDirection.DESC); }

    private Filter leaf(String op, V value) {
        if (value == null) throw new OsdkException("INVALID_ARGUMENT", apiName + ": compare with isNull() instead of null");
        String failed = type.check(value);
        if (failed != null) throw new OsdkException("INVALID_ARGUMENT", apiName + ": " + failed);
        return Filter.leaf(op, apiName, value);
    }

    public Filter eq(V value) { return leaf("eq", value); }

    public Filter ne(V value) { return Filter.not(leaf("eq", value)); }

    public Filter lt(V value) { return leaf("lt", value); }

    public Filter gt(V value) { return leaf("gt", value); }

    public Filter lte(V value) { return leaf("lte", value); }

    public Filter gte(V value) { return leaf("gte", value); }

    public Filter isNull() { return Filter.leaf("isNull", apiName, true); }

    public Filter isNotNull() { return Filter.leaf("isNull", apiName, false); }
}
