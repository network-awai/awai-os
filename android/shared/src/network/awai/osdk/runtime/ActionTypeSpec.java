// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** An action type of the compiled ontology: parameters (types, required flags) and logic rules. */
public final class ActionTypeSpec {
    public final String apiName;
    public final List<ParameterSpec> parameters;
    public final List<RuleSpec> rules;

    public ActionTypeSpec(String apiName, ParameterSpec[] parameters, RuleSpec[] rules) {
        this.apiName = apiName;
        this.parameters = Collections.unmodifiableList(Arrays.asList(parameters));
        this.rules = Collections.unmodifiableList(Arrays.asList(rules));
    }

    /** The generated builders' check: every required parameter is set. */
    public void requireRequired(Map<String, ?> params) {
        for (ParameterSpec p : parameters)
            if (p.required && params.get(p.apiName) == null)
                throw new OsdkException("MISSING_REQUIRED_PARAMETER", apiName + "." + p.apiName);
    }

    /**
     * Parameter types and required flags, then the rules' checks: an added object needs its primary key and, with a
     * local store, must not exist yet; a modified object must exist. The same checks as the Python runtime.
     *
     * @param store type -> primary key -> properties, or null when the server judges existence
     */
    public ValidateActionResponse validate(Map<String, ?> params, Map<String, ? extends Map<Object, ?>> store) {
        List<String> criteria = new ArrayList<>();
        for (String key : params.keySet()) {
            boolean known = false;
            for (ParameterSpec p : parameters) known |= p.apiName.equals(key);
            if (!known) criteria.add("unknown parameter " + key);
        }
        Map<String, ParameterEvaluation> results = new LinkedHashMap<>();
        boolean ok = true;
        for (ParameterSpec p : parameters) {
            Object v = params.get(p.apiName);
            List<String> failed = new ArrayList<>();
            if (v == null) {
                if (p.required) failed.add("required");
            } else {
                String reason = p.type.check(v);
                if (reason != null) failed.add(reason);
            }
            ok &= failed.isEmpty();
            results.put(p.apiName, new ParameterEvaluation(failed.isEmpty() ? ValidationResult.VALID : ValidationResult.INVALID, p.required, failed));
        }
        for (RuleSpec rule : rules) {
            if (rule.kind == RuleSpec.Kind.ADD_OBJECT) {
                String param = rule.values.get(rule.primaryKey);
                Object pk = param == null ? null : params.get(param);
                if (pk == null || "".equals(pk)) criteria.add(rule.objectType + " primary key missing");
                else if (store != null && store.containsKey(rule.objectType) && store.get(rule.objectType).containsKey(pk))
                    criteria.add("ALREADY_EXISTS " + rule.objectType + " " + pk);
            } else if (rule.kind == RuleSpec.Kind.MODIFY_OBJECT) {
                Object pk = params.get(rule.objectParameter);
                if (pk == null || "".equals(pk)) criteria.add(rule.objectType + " to modify missing");
                else if (store != null && !(store.containsKey(rule.objectType) && store.get(rule.objectType).containsKey(pk)))
                    criteria.add("NOT_FOUND " + rule.objectType + " " + pk);
            }
        }
        ok &= criteria.isEmpty();
        return new ValidateActionResponse(ok ? ValidationResult.VALID : ValidationResult.INVALID, criteria, results);
    }
}
