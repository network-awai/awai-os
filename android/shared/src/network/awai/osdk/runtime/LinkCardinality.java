// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

/** Cardinality of a directed ontology link traversal. */
public enum LinkCardinality {
    ONE_TO_MANY,
    MANY_TO_ONE
}
