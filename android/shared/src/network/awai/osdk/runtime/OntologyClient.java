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
    private final List<LinkTypeSpec> linkTypes;
    private final Map<String, ObjectFactory<? extends OntologyObject>> objectFactories = new LinkedHashMap<>();

    protected OntologyClient(Backend backend, String ontologyApiName, List<ObjectTypeSpec> objectTypes, List<ActionTypeSpec> actionTypes) {
        this(backend, ontologyApiName, objectTypes, actionTypes, Collections.<LinkTypeSpec>emptyList(),
                Collections.<String, ObjectFactory<? extends OntologyObject>>emptyMap());
    }

    protected OntologyClient(Backend backend, String ontologyApiName, List<ObjectTypeSpec> objectTypes,
                             List<ActionTypeSpec> actionTypes, List<LinkTypeSpec> linkTypes,
                             Map<String, ObjectFactory<? extends OntologyObject>> objectFactories) {
        this.backend = backend != null ? backend : new MemoryBackend();
        if (ontologyApiName == null || ontologyApiName.isEmpty()) throw new OsdkException("INVALID_ARGUMENT", "ontologyApiName");
        this.ontologyApiName = ontologyApiName;
        for (ObjectTypeSpec t : objectTypes) this.objectTypes.put(t.apiName, t);
        for (ActionTypeSpec a : actionTypes) this.actionTypes.put(a.apiName, a);
        this.linkTypes = Collections.unmodifiableList(linkTypes == null ? Collections.<LinkTypeSpec>emptyList() : linkTypes);
        if (objectFactories != null) this.objectFactories.putAll(objectFactories);
    }

    public Backend backend() { return backend; }

    public String ontologyApiName() { return ontologyApiName; }

    public Map<String, ObjectTypeSpec> objectTypes() { return Collections.unmodifiableMap(objectTypes); }

    public Map<String, ActionTypeSpec> actionTypes() { return Collections.unmodifiableMap(actionTypes); }

    public List<LinkTypeSpec> linkTypes() { return linkTypes; }

    public LinkTypeSpec.Directed resolveLink(String sourceType, String linkApiName, String expectedTargetType) {
        return LinkOps.resolveLink(linkTypes, objectTypes, sourceType, linkApiName, expectedTargetType);
    }

    public ObjectTypeSpec objectType(String apiName) {
        ObjectTypeSpec spec = objectTypes.get(apiName);
        if (spec == null) throw new OsdkException("UNKNOWN_OBJECT_TYPE", apiName);
        return spec;
    }

    public ObjectFactory<? extends OntologyObject> objectFactory(String apiName) {
        ObjectFactory<? extends OntologyObject> f = objectFactories.get(apiName);
        if (f == null) throw new OsdkException("UNKNOWN_OBJECT_TYPE", apiName);
        return f;
    }
}
