// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

public final class ParameterSpec {
    public final String apiName;
    public final PropertyType type;
    public final boolean required;
    /** objectReference target type, or the interface for interfaceReference; null otherwise. */
    public final String objectType;

    public ParameterSpec(String apiName, PropertyType type, boolean required, String objectType) {
        this.apiName = apiName;
        this.type = type;
        this.required = required;
        this.objectType = objectType;
    }
}
