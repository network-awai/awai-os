// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.List;
import java.util.Map;

/** Where objects live and actions run: {@link MemoryBackend} in process, {@link LoopbackBackend} on a loopback server. */
public interface Backend {
    /** The object's properties, or null when there is none. */
    Map<String, Object> getObject(OntologyClient client, ObjectTypeSpec type, Object primaryKey);

    /** One page: the rows and the next page token (null on the last page). */
    Page search(OntologyClient client, ObjectTypeSpec type, Filter where, int pageSize, String pageToken);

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
