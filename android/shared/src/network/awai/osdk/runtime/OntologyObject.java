// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

/** A generated object type instance. The names mirror @osdk/client ($apiName, $primaryKey). */
public interface OntologyObject {
    String $apiName();

    Object $primaryKey();

    /** Property api names to values; unset properties are omitted. */
    java.util.Map<String, Object> toMap();
}
