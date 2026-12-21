// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/** Objects held in this process; actions change them only through their ontology rules. Thread-safe. */
public final class MemoryBackend implements Backend {
    private final Map<String, TreeMap<Object, Map<String, Object>>> store = new LinkedHashMap<>();

    /** Puts objects as they are (already validated by their builders), for a snapshot the host read itself. */
    public synchronized MemoryBackend put(OntologyObject... objects) {
        for (OntologyObject o : objects) table(o.$apiName()).put(o.$primaryKey(), new LinkedHashMap<>(o.toMap()));
        return this;
    }

    public synchronized MemoryBackend put(List<? extends OntologyObject> objects) {
        for (OntologyObject o : objects) put(o);
        return this;
    }

    private TreeMap<Object, Map<String, Object>> table(String type) {
        TreeMap<Object, Map<String, Object>> t = store.get(type);
        if (t == null) {
            t = new TreeMap<>();
            store.put(type, t);
        }
        return t;
    }

    @Override public synchronized Map<String, Object> getObject(OntologyClient client, ObjectTypeSpec type, Object primaryKey) {
        Map<String, Object> row = table(type.apiName).get(primaryKey);
        return row == null ? null : new LinkedHashMap<>(row);
    }

    @Override public synchronized Page search(OntologyClient client, ObjectTypeSpec type, Filter where, int pageSize, String pageToken) {
        List<Map<String, Object>> rows = new ArrayList<>();
        for (Map<String, Object> row : table(type.apiName).values()) if (where == null || where.matches(row)) rows.add(new LinkedHashMap<>(row));
        int start = pageToken == null ? 0 : Integer.parseInt(pageToken);
        int end = Math.min(rows.size(), start + Math.max(1, pageSize));
        return new Page(new ArrayList<>(rows.subList(Math.min(start, rows.size()), end)), end < rows.size() ? Integer.toString(end) : null);
    }

    @Override public synchronized ActionResponse applyAction(OntologyClient client, ActionTypeSpec action, Map<String, Object> params,
                                                             ActionMode mode, ReturnEditsMode editsMode) {
        for (RuleSpec rule : action.rules) {
            if (rule.kind == RuleSpec.Kind.MODIFY_INTERFACE)
                throw new OsdkException("UNSUPPORTED_RULE", action.apiName + ": interface edits need the loopback server");
            table(rule.objectType);
        }
        ValidateActionResponse validation = action.validate(params, store);
        if (!validation.isValid() || mode == ActionMode.VALIDATE_ONLY) return new ActionResponse(validation, null);
        List<ObjectEdit> edits = new ArrayList<>();
        for (RuleSpec rule : action.rules) {
            Map<String, Object> values = new LinkedHashMap<>();
            for (Map.Entry<String, String> e : rule.values.entrySet()) {
                Object v = params.get(e.getValue());
                if (v != null) values.put(e.getKey(), v);
            }
            TreeMap<Object, Map<String, Object>> t = table(rule.objectType);
            if (rule.kind == RuleSpec.Kind.ADD_OBJECT) {
                Object pk = values.get(rule.primaryKey);
                t.put(pk, values);
                edits.add(new ObjectEdit("addObject", rule.objectType, pk));
            } else {
                Object pk = params.get(rule.objectParameter);
                t.get(pk).putAll(values);
                edits.add(new ObjectEdit("modifyObject", rule.objectType, pk));
            }
        }
        return new ActionResponse(validation, editsMode == ReturnEditsMode.ALL ? edits : null);
    }
}
