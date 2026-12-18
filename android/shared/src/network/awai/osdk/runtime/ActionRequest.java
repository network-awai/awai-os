// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

/** A generated action parameter set ({@code <Action>ActionRequest}). */
public interface ActionRequest {
    ActionTypeSpec spec();

    /** Parameter api names to values; unset parameters are omitted. */
    java.util.Map<String, Object> toParameters();
}
