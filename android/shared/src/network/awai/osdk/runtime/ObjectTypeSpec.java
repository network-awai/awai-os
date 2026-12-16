// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;

/** An object type of the compiled ontology: api name, primary key, title and property types. */
public final class ObjectTypeSpec {
    public final String apiName;
    public final String primaryKey;
    public final String title;
    public final List<PropertySpec> properties;

    public ObjectTypeSpec(String apiName, String primaryKey, String title, PropertySpec... properties) {
        this.apiName = apiName;
        this.primaryKey = primaryKey;
        this.title = title;
        this.properties = Collections.unmodifiableList(Arrays.asList(properties));
    }

    public PropertySpec property(String name) {
        for (PropertySpec p : properties) if (p.apiName.equals(name)) return p;
        throw new OsdkException("UNKNOWN_PROPERTY", apiName + "." + name);
    }

    /** Refuses a missing or empty primary key, an unknown property and a value of the wrong type. */
    public void validate(Map<String, ?> row) {
        Object pk = row.get(primaryKey);
        if (pk == null || "".equals(pk)) throw new OsdkException("INVALID_PRIMARY_KEY", apiName + "." + primaryKey + " is required");
        for (Map.Entry<String, ?> e : row.entrySet()) {
            if (e.getValue() == null) continue;
            String failed = property(e.getKey()).type.check(e.getValue());
            if (failed != null) throw new OsdkException("INVALID_ARGUMENT", apiName + "." + e.getKey() + ": " + failed);
        }
    }
}
