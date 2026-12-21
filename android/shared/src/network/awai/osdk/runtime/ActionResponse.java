// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.Collections;
import java.util.List;

public final class ActionResponse {
    private final ValidateActionResponse validation;
    private final List<ObjectEdit> edits;

    public ActionResponse(ValidateActionResponse validation, List<ObjectEdit> edits) {
        this.validation = validation;
        this.edits = edits == null ? null : Collections.unmodifiableList(edits);
    }

    public ValidateActionResponse validation() { return validation; }

    /** The edits when the request asked for ReturnEditsMode.ALL and the action ran; null otherwise. */
    public List<ObjectEdit> edits() { return edits; }
}
