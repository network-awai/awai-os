// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

/** A refusal with a stable code (INVALID_ARGUMENT, INVALID_PRIMARY_KEY, NOT_FOUND, NON_LOOPBACK_REFUSED, ...). */
public class OsdkException extends RuntimeException {
    private static final long serialVersionUID = 1L;
    private final String code;

    public OsdkException(String code, String message) {
        super(code + ": " + message);
        this.code = code;
    }

    public String code() { return code; }
}
