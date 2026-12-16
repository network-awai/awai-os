package network.awai.inference.broker;

/**
 * Fixed operation allowlist exposed by the Awai in-VM Binder inference broker.
 */
public enum InferenceOperation {
    MODELS_LIST("inference.models.list"),
    LOADED_MODELS_LIST("inference.models.loaded"),
    MODEL_UNLOAD("inference.model.unload"),
    GENERATE("inference.generate");

    private final String wireName;

    InferenceOperation(String wireName) {
        this.wireName = wireName;
    }

    public String getWireName() {
        return wireName;
    }

    public static InferenceOperation fromWireName(String value) {
        if (value == null) {
            return null;
        }
        for (InferenceOperation op : values()) {
            if (op.wireName.equals(value)) {
                return op;
            }
        }
        return null;
    }
}
