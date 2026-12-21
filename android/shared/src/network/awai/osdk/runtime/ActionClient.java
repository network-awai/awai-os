// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.ArrayList;
import java.util.List;

/** {@code client.ontology().actions().<action>()}: validate(request) (VALIDATE_ONLY), apply(request), applyBatch(requests). */
public final class ActionClient<R extends ActionRequest> {
    private final OntologyClient client;
    private final ActionTypeSpec spec;

    public ActionClient(OntologyClient client, ActionTypeSpec spec) {
        this.client = client;
        this.spec = spec;
    }

    private ActionResponse run(R request, ActionMode mode, ReturnEditsMode edits) {
        if (request.spec() != spec) throw new OsdkException("INVALID_ARGUMENT", "a " + request.spec().apiName + " request for " + spec.apiName);
        return client.backend().applyAction(client, spec, request.toParameters(), mode, edits);
    }

    /** Validation only: nothing changes. */
    public ValidateActionResponse validate(R request) { return run(request, ActionMode.VALIDATE_ONLY, ReturnEditsMode.NONE).validation(); }

    public ActionResponse apply(R request) { return apply(request, ReturnEditsMode.NONE); }

    /** Validates and executes; an INVALID validation throws {@link ActionValidationException} and changes nothing. */
    public ActionResponse apply(R request, ReturnEditsMode edits) {
        ActionResponse response = run(request, ActionMode.VALIDATE_AND_EXECUTE, edits);
        if (!response.validation().isValid()) throw new ActionValidationException(response);
        return response;
    }

    /** Validates every request first, then applies them in order; one invalid request applies none. */
    public List<ActionResponse> applyBatch(List<R> requests) {
        for (R r : requests) {
            ValidateActionResponse v = validate(r);
            if (!v.isValid()) throw new ActionValidationException(new ActionResponse(v, null));
        }
        List<ActionResponse> out = new ArrayList<>();
        for (R r : requests) out.add(apply(r));
        return out;
    }
}
