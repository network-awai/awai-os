// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Stream;

/** {@code client.ontology().objects().<Type>()}: fetch(pk), where(filter), fetchStream(), fetchList(), count(). */
public final class ObjectSet<T extends OntologyObject> {
    private final OntologyClient client;
    private final ObjectTypeSpec type;
    private final ObjectFactory<T> factory;
    private final Filter where;

    public ObjectSet(OntologyClient client, ObjectTypeSpec type, ObjectFactory<T> factory) { this(client, type, factory, null); }

    private ObjectSet(OntologyClient client, ObjectTypeSpec type, ObjectFactory<T> factory, Filter where) {
        this.client = client;
        this.type = type;
        this.factory = factory;
        this.where = where;
    }

    public Optional<T> fetch(Object primaryKey) {
        Map<String, Object> row = client.backend().getObject(client, type, primaryKey);
        return row == null ? Optional.<T>empty() : Optional.of(factory.fromMap(row));
    }

    public ObjectSet<T> where(Filter filter) {
        return new ObjectSet<>(client, type, factory, where == null ? filter : Filter.and(where, filter));
    }

    public Backend.Page page(int pageSize, String pageToken) {
        return client.backend().search(client, type, where, pageSize, pageToken);
    }

    public List<T> fetchList() {
        List<T> out = new ArrayList<>();
        String token = null;
        do {
            Backend.Page page = page(1000, token);
            for (Map<String, Object> row : page.data) out.add(factory.fromMap(row));
            token = page.nextPageToken;
        } while (token != null);
        return out;
    }

    public Stream<T> fetchStream() { return fetchList().stream(); }

    public long count() { return fetchList().size(); }
}
