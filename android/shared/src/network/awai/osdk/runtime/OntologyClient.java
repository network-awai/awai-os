// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Base of each generated FoundryClient: the backend, the ontology apiName and the ontology's specs. */
public abstract class OntologyClient {
    private final Backend backend;
    private final String ontologyApiName;
    private final Map<String, ObjectTypeSpec> objectTypes = new LinkedHashMap<>();
    private final Map<String, ActionTypeSpec> actionTypes = new LinkedHashMap<>();

    protected OntologyClient(Backend backend, String ontologyApiName, List<ObjectTypeSpec> objectTypes, List<ActionTypeSpec> actionTypes) {
        this.backend = backend != null ? backend : new MemoryBackend();
        if (ontologyApiName == null || ontologyApiName.isEmpty()) throw new OsdkException("INVALID_ARGUMENT", "ontologyApiName");
        this.ontologyApiName = ontologyApiName;
        for (ObjectTypeSpec t : objectTypes) this.objectTypes.put(t.apiName, t);
        for (ActionTypeSpec a : actionTypes) this.actionTypes.put(a.apiName, a);
    }

    public Backend backend() { return backend; }

    public String ontologyApiName() { return ontologyApiName; }

    public Map<String, ObjectTypeSpec> objectTypes() { return Collections.unmodifiableMap(objectTypes); }

    public Map<String, ActionTypeSpec> actionTypes() { return Collections.unmodifiableMap(actionTypes); }
}
