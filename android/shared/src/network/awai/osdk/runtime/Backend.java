// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.List;
import java.util.Map;

/** Where objects live and actions run: {@link MemoryBackend} in process, {@link JournalBackend} on disk, {@link LoopbackBackend} on a loopback server. */
public interface Backend {
    /** The object's properties, or null when there is none. */
    Map<String, Object> getObject(OntologyClient client, ObjectTypeSpec type, Object primaryKey);

    /** One page: the rows and the next page token (null on the last page). */
    default Page search(OntologyClient client, ObjectTypeSpec type, Filter where, int pageSize, String pageToken) {
        return search(client, type, where, null, pageSize, pageToken);
    }

    /** One ordered page: the rows and the next page token (null on the last page). */
    Page search(OntologyClient client, ObjectTypeSpec type, Filter where, OrderBy orderBy, int pageSize, String pageToken);

    /** Compute Foundry v2 aggregations over the matching object set. */
    AggregateResponse aggregate(OntologyClient client, ObjectTypeSpec type, Filter where, List<Aggregation> aggregations);

    /** One page of linked objects for {@code primaryKey} along {@code linkApiName}. */
    default Page listLinkedObjects(OntologyClient client, ObjectTypeSpec sourceType, Object primaryKey,
                                   String linkApiName, int pageSize, String pageToken) {
        return listLinkedObjects(client, sourceType, primaryKey, linkApiName, null, pageSize, pageToken);
    }

    /** One page of linked objects with optional expected target type verification (fail-closed). */
    Page listLinkedObjects(OntologyClient client, ObjectTypeSpec sourceType, Object primaryKey,
                           String linkApiName, String expectedTargetType, int pageSize, String pageToken);

    ActionResponse applyAction(OntologyClient client, ActionTypeSpec action, Map<String, Object> params, ActionMode mode, ReturnEditsMode edits);

    final class Page {
        public final List<Map<String, Object>> data;
        public final String nextPageToken;

        public Page(List<Map<String, Object>> data, String nextPageToken) {
            this.data = data;
            this.nextPageToken = nextPageToken;
        }
    }
}
