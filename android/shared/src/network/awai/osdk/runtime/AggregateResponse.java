// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Foundry v2 AggregateObjectsResponseV2. */
public final class AggregateResponse {
    private final List<Group> data;
    private final long excludedItems;
    private final String accuracy;

    public AggregateResponse(List<Group> data, long excludedItems, String accuracy) {
        this.data = Collections.unmodifiableList(new ArrayList<>(data));
        this.excludedItems = excludedItems;
        this.accuracy = accuracy == null ? "ACCURATE" : accuracy;
    }

    public List<Group> data() { return data; }

    public long excludedItems() { return excludedItems; }

    public String accuracy() { return accuracy; }

    public Object metric(String name) { return data.isEmpty() ? null : data.get(0).metric(name); }

    public Double doubleMetric(String name) {
        Object v = metric(name);
        return v == null ? null : ((Number) v).doubleValue();
    }

    public Long longMetric(String name) {
        Object v = metric(name);
        return v == null ? null : ((Number) v).longValue();
    }

    public String stringMetric(String name) {
        Object v = metric(name);
        return v == null ? null : String.valueOf(v);
    }

    public Map<String, Object> metricsMap() {
        return data.isEmpty() ? Collections.<String, Object>emptyMap() : data.get(0).metricsMap();
    }

    /** One metric entry inside an aggregation group. */
    public static final class MetricResult {
        public final String name;
        public final Object value;

        public MetricResult(String name, Object value) {
            this.name = name;
            this.value = value;
        }

        @Override public String toString() { return name + "=" + value; }
    }

    /** One bucket in {@code data}. */
    public static final class Group {
        public final Map<String, Object> group;
        public final List<MetricResult> metrics;

        public Group(Map<String, Object> group, List<MetricResult> metrics) {
            this.group = Collections.unmodifiableMap(new LinkedHashMap<>(group));
            this.metrics = Collections.unmodifiableList(new ArrayList<>(metrics));
        }

        public Object metric(String name) {
            for (MetricResult m : metrics) if (m.name.equals(name)) return m.value;
            throw new OsdkException("INVALID_ARGUMENT", "unknown metric " + name);
        }

        public Map<String, Object> metricsMap() {
            Map<String, Object> m = new LinkedHashMap<>();
            for (MetricResult r : metrics) m.put(r.name, r.value);
            return m;
        }
    }
}
