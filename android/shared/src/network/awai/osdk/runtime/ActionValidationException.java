// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

/** An apply whose validation was INVALID (the @osdk/client ActionValidationError). */
public final class ActionValidationException extends OsdkException {
    private static final long serialVersionUID = 1L;
    private final transient ActionResponse response;

    public ActionValidationException(ActionResponse response) {
        super("ACTION_VALIDATION_FAILED", response.validation().describe());
        this.response = response;
    }

    public ActionResponse response() { return response; }
}
