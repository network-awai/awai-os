// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

public final class ObjectEdit {
    /** addObject or modifyObject */
    public final String type;
    public final String objectType;
    public final Object primaryKey;

    public ObjectEdit(String type, String objectType, Object primaryKey) {
        this.type = type;
        this.objectType = objectType;
        this.primaryKey = primaryKey;
    }

    @Override public String toString() { return type + " " + objectType + " " + primaryKey; }
}
