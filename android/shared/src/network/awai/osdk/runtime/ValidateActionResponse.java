// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;

public final class ValidateActionResponse {
    private final ValidationResult result;
    private final List<String> submissionCriteria;
    private final Map<String, ParameterEvaluation> parameters;

    public ValidateActionResponse(ValidationResult result, List<String> submissionCriteria, Map<String, ParameterEvaluation> parameters) {
        this.result = result;
        this.submissionCriteria = Collections.unmodifiableList(submissionCriteria);
        this.parameters = Collections.unmodifiableMap(parameters);
    }

    public ValidationResult result() { return result; }

    public List<String> submissionCriteria() { return submissionCriteria; }

    public Map<String, ParameterEvaluation> parameters() { return parameters; }

    public boolean isValid() { return result == ValidationResult.VALID; }

    /** The failed parameters and criteria, for an exception message (names only, never values). */
    public String describe() {
        List<String> failed = new ArrayList<>();
        for (Map.Entry<String, ParameterEvaluation> e : parameters.entrySet())
            if (e.getValue().result == ValidationResult.INVALID) failed.add(e.getKey());
        failed.addAll(submissionCriteria);
        return failed.isEmpty() ? "invalid" : String.join(", ", failed);
    }
}
