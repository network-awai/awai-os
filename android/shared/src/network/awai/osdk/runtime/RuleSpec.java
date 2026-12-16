// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/** One logic rule of an action: which object it adds or modifies and which parameter feeds each property. */
public final class RuleSpec {
    public enum Kind { ADD_OBJECT, MODIFY_OBJECT, MODIFY_INTERFACE }

    public final Kind kind;
    /** The object type, or the interface for MODIFY_INTERFACE. */
    public final String objectType;
    /** MODIFY_*: the parameter holding the object's primary key. */
    public final String objectParameter;
    /** The object type's primary key property; null for MODIFY_INTERFACE. */
    public final String primaryKey;
    /** property api name -> parameter api name */
    public final Map<String, String> values;

    private RuleSpec(Kind kind, String objectType, String objectParameter, String primaryKey, String[] pairs) {
        if (pairs.length % 2 != 0) throw new IllegalArgumentException("property/parameter pairs");
        Map<String, String> m = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) m.put(pairs[i], pairs[i + 1]);
        this.kind = kind;
        this.objectType = objectType;
        this.objectParameter = objectParameter;
        this.primaryKey = primaryKey;
        this.values = Collections.unmodifiableMap(m);
    }

    public static RuleSpec addObject(String objectType, String primaryKey, String... pairs) {
        return new RuleSpec(Kind.ADD_OBJECT, objectType, null, primaryKey, pairs);
    }

    public static RuleSpec modifyObject(String objectType, String objectParameter, String primaryKey, String... pairs) {
        return new RuleSpec(Kind.MODIFY_OBJECT, objectType, objectParameter, primaryKey, pairs);
    }

    public static RuleSpec modifyInterface(String interfaceType, String objectParameter, String... pairs) {
        return new RuleSpec(Kind.MODIFY_INTERFACE, interfaceType, objectParameter, null, pairs);
    }
}
