// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

/** One compiled ontology {@code oneToMany} link definition and its reverse {@code manyToOne} API name. */
public final class LinkTypeSpec {
    public final String id;
    public final String oneSide;
    public final String manySide;
    public final String onePrimaryKey;
    public final String manyForeignKey;
    public final String forwardApiName;
    public final String reverseApiName;
    public final boolean metadataSwapped;

    public LinkTypeSpec(String id, String oneSide, String manySide, String onePrimaryKey, String manyForeignKey,
                        String forwardApiName, String reverseApiName, boolean metadataSwapped) {
        this.id = id;
        this.oneSide = oneSide;
        this.manySide = manySide;
        this.onePrimaryKey = onePrimaryKey;
        this.manyForeignKey = manyForeignKey;
        this.forwardApiName = forwardApiName;
        this.reverseApiName = reverseApiName;
        this.metadataSwapped = metadataSwapped;
    }

    /** A resolved directional link traversal starting from {@code sourceType} over {@code apiName}. */
    public static final class Directed {
        public final LinkTypeSpec spec;
        public final LinkCardinality direction;
        public final String sourceType;
        public final String targetType;
        public final String sourceKey;
        public final String targetKey;
        public final String apiName;
        public final String reverseApiName;

        Directed(LinkTypeSpec spec, LinkCardinality direction, String sourceType, String targetType,
                 String sourceKey, String targetKey, String apiName, String reverseApiName) {
            this.spec = spec;
            this.direction = direction;
            this.sourceType = sourceType;
            this.targetType = targetType;
            this.sourceKey = sourceKey;
            this.targetKey = targetKey;
            this.apiName = apiName;
            this.reverseApiName = reverseApiName;
        }

        public Filter targetFilter(Object sourceValue) {
            return Filter.leaf("eq", targetKey, sourceValue);
        }
    }
}
