// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

/** Typed link descriptor emitted on generated {@code <Type>Links} classes for {@code ObjectSet.pivotTo(...)}. */
public final class LinkDescriptor<S extends OntologyObject, T extends OntologyObject> {
    public final String apiName;
    public final String sourceType;
    public final String targetType;
    public final LinkCardinality cardinality;
    public final String linkId;
    public final ObjectTypeSpec targetSpec;
    public final ObjectFactory<T> targetFactory;

    public LinkDescriptor(String apiName, String sourceType, String targetType, LinkCardinality cardinality,
                          String linkId, ObjectTypeSpec targetSpec, ObjectFactory<T> targetFactory) {
        this.apiName = apiName;
        this.sourceType = sourceType;
        this.targetType = targetType;
        this.cardinality = cardinality;
        this.linkId = linkId;
        this.targetSpec = targetSpec;
        this.targetFactory = targetFactory;
    }
}
