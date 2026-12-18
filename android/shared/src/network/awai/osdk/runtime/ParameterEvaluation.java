// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.Collections;
import java.util.List;

public final class ParameterEvaluation {
    public final ValidationResult result;
    public final boolean required;
    public final List<String> evaluatedConstraints;

    public ParameterEvaluation(ValidationResult result, boolean required, List<String> evaluatedConstraints) {
        this.result = result;
        this.required = required;
        this.evaluatedConstraints = Collections.unmodifiableList(evaluatedConstraints);
    }
}
