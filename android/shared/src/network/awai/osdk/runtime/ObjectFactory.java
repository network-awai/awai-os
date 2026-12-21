// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

/** Builds a generated object from ontology JSON (the generated {@code fromMap}). */
public interface ObjectFactory<T extends OntologyObject> {
    T fromMap(java.util.Map<String, ?> row);
}
