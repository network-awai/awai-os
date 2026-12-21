// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

public final class PropertySpec {
    public final String apiName;
    public final PropertyType type;

    public PropertySpec(String apiName, PropertyType type) {
        this.apiName = apiName;
        this.type = type;
    }
}
