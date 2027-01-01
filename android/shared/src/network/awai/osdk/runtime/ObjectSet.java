// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Stream;

/**
 * {@code client.ontology().objects().<Type>()}: fetch(pk), where(filter), orderBy(...), take(n), fetchStream(),
 * fetchList(), count(), aggregate(...), min/max/sum/avg/exactDistinct.
 */
public final class ObjectSet<T extends OntologyObject> {
    private final OntologyClient client;
    private final ObjectTypeSpec type;
    private final ObjectFactory<T> factory;
    private final Filter where;
    private final OrderBy orderBy;

    public ObjectSet(OntologyClient client, ObjectTypeSpec type, ObjectFactory<T> factory) {
        this(client, type, factory, null, null);
    }

    private ObjectSet(OntologyClient client, ObjectTypeSpec type, ObjectFactory<T> factory, Filter where, OrderBy orderBy) {
        this.client = client;
        this.type = type;
        this.factory = factory;
        this.where = where;
        this.orderBy = orderBy;
    }

    public Optional<T> fetch(Object primaryKey) {
        Map<String, Object> row = client.backend().getObject(client, type, primaryKey);
        return row == null ? Optional.<T>empty() : Optional.of(factory.fromMap(row));
    }

    public ObjectSet<T> where(Filter filter) {
        return new ObjectSet<>(client, type, factory, where == null ? filter : Filter.and(where, filter), orderBy);
    }

    public ObjectSet<T> orderBy(OrderBy.Field... fields) {
        return orderBy(OrderBy.of(fields));
    }

    public ObjectSet<T> orderBy(OrderBy more) {
        if (more == null) throw new OsdkException("INVALID_ARGUMENT", "orderBy must not be null");
        OrderBy combined = orderBy == null ? more : orderBy.thenBy(more);
        QueryOps.validateOrderBy(type, combined);
        return new ObjectSet<>(client, type, factory, where, combined);
    }

    public Backend.Page page(int pageSize, String pageToken) {
        return client.backend().search(client, type, where, orderBy, pageSize, pageToken);
    }

    public List<T> take(int limit) {
        if (limit <= 0) return Collections.emptyList();
        List<T> out = new ArrayList<>();
        String token = null;
        do {
            Backend.Page page = page(Math.min(1000, limit - out.size()), token);
            for (Map<String, Object> row : page.data) {
                if (out.size() >= limit) return out;
                out.add(factory.fromMap(row));
            }
            token = page.nextPageToken;
        } while (token != null && out.size() < limit);
        return out;
    }

    public List<T> fetchList() {
        List<T> out = new ArrayList<>();
        String token = null;
        do {
            Backend.Page page = page(1000, token);
            for (Map<String, Object> row : page.data) out.add(factory.fromMap(row));
            token = page.nextPageToken;
        } while (token != null);
        return out;
    }

    public Stream<T> fetchStream() { return fetchList().stream(); }

    public long count() { return fetchList().size(); }

    public AggregateResponse aggregate(Aggregation... aggregations) {
        if (aggregations == null || aggregations.length == 0)
            throw new OsdkException("INVALID_ARGUMENT", "aggregate requires at least one aggregation");
        return aggregate(Arrays.asList(aggregations));
    }

    public AggregateResponse aggregate(List<Aggregation> aggregations) {
        List<Aggregation> validated = QueryOps.validateAggregations(type, aggregations);
        return client.backend().aggregate(client, type, where, validated);
    }

    @SuppressWarnings("unchecked")
    public <V> Optional<V> min(PropertyFilter<V> property) {
        Aggregation agg = Aggregation.min(property);
        return Optional.ofNullable((V) aggregate(agg).metric(agg.name));
    }

    public Optional<Object> min(String field) {
        Aggregation agg = Aggregation.min(field);
        return Optional.ofNullable(aggregate(agg).metric(agg.name));
    }

    @SuppressWarnings("unchecked")
    public <V> Optional<V> max(PropertyFilter<V> property) {
        Aggregation agg = Aggregation.max(property);
        return Optional.ofNullable((V) aggregate(agg).metric(agg.name));
    }

    public Optional<Object> max(String field) {
        Aggregation agg = Aggregation.max(field);
        return Optional.ofNullable(aggregate(agg).metric(agg.name));
    }

    public Optional<Double> sum(PropertyFilter<? extends Number> property) {
        Aggregation agg = Aggregation.sum(property);
        return Optional.ofNullable(aggregate(agg).doubleMetric(agg.name));
    }

    public Optional<Double> sum(String field) {
        Aggregation agg = Aggregation.sum(field);
        return Optional.ofNullable(aggregate(agg).doubleMetric(agg.name));
    }

    public Optional<Double> avg(PropertyFilter<? extends Number> property) {
        Aggregation agg = Aggregation.avg(property);
        return Optional.ofNullable(aggregate(agg).doubleMetric(agg.name));
    }

    public Optional<Double> avg(String field) {
        Aggregation agg = Aggregation.avg(field);
        return Optional.ofNullable(aggregate(agg).doubleMetric(agg.name));
    }

    public long exactDistinct(PropertyFilter<?> property) {
        Aggregation agg = Aggregation.exactDistinct(property);
        Long v = aggregate(agg).longMetric(agg.name);
        return v == null ? 0L : v.longValue();
    }

    public long exactDistinct(String field) {
        Aggregation agg = Aggregation.exactDistinct(field);
        Long v = aggregate(agg).longMetric(agg.name);
        return v == null ? 0L : v.longValue();
    }
}
