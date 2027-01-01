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
 * {@code client.ontology().objects().<Type>()}: fetch(pk), where(filter), orderBy(...), pivotTo(...), listLinked(...),
 * take(n), fetchStream(), fetchList(), count(), aggregate(...), min/max/sum/avg/exactDistinct.
 */
public final class ObjectSet<T extends OntologyObject> {
    private static final class LinkBinding {
        final ObjectTypeSpec sourceType;
        final Object sourcePk;
        final LinkTypeSpec.Directed directed;

        LinkBinding(ObjectTypeSpec sourceType, Object sourcePk, LinkTypeSpec.Directed directed) {
            this.sourceType = sourceType;
            this.sourcePk = sourcePk;
            this.directed = directed;
        }
    }

    private static final class PivotSource {
        final ObjectSet<?> sourceSet;
        final LinkTypeSpec.Directed directed;

        PivotSource(ObjectSet<?> sourceSet, LinkTypeSpec.Directed directed) {
            this.sourceSet = sourceSet;
            this.directed = directed;
        }
    }

    private final OntologyClient client;
    private final ObjectTypeSpec type;
    private final ObjectFactory<T> factory;
    private final Filter where;
    private final OrderBy orderBy;
    private final LinkBinding linkBinding;
    private final PivotSource pivotSource;

    public ObjectSet(OntologyClient client, ObjectTypeSpec type, ObjectFactory<T> factory) {
        this(client, type, factory, null, null, null, null);
    }

    private ObjectSet(OntologyClient client, ObjectTypeSpec type, ObjectFactory<T> factory, Filter where,
                      OrderBy orderBy, LinkBinding linkBinding, PivotSource pivotSource) {
        this.client = client;
        this.type = type;
        this.factory = factory;
        this.where = where;
        this.orderBy = orderBy;
        this.linkBinding = linkBinding;
        this.pivotSource = pivotSource;
    }

    public static <T extends OntologyObject> ObjectSet<T> forLink(OntologyClient client, ObjectTypeSpec sourceType,
                                                                  Object sourcePk, LinkTypeSpec.Directed directed,
                                                                  ObjectTypeSpec targetType, ObjectFactory<T> targetFactory) {
        Object pk = LinkOps.validatePrimaryKey(sourceType.apiName, sourcePk);
        if (!targetType.apiName.equals(directed.targetType)) {
            throw new OsdkException("LINK_TYPE_MISMATCH",
                    directed.apiName + " targets " + directed.targetType + ", not " + targetType.apiName);
        }
        return new ObjectSet<>(client, targetType, targetFactory, null, null,
                new LinkBinding(sourceType, pk, directed), null);
    }

    private List<Map<String, Object>> materializeRows() {
        List<Map<String, Object>> out = new ArrayList<>();
        String token = null;
        do {
            Backend.Page page = page(1000, token);
            out.addAll(page.data);
            token = page.nextPageToken;
        } while (token != null);
        return out;
    }

    private List<Map<String, Object>> pivotRows(PivotSource pivot) {
        List<Map<String, Object>> sourceRows = pivot.sourceSet.materializeRows();
        if (client.backend() instanceof MemoryBackend) {
            return ((MemoryBackend) client.backend()).pivotLocal(client, type, pivot.directed, sourceRows);
        }
        return LinkOps.collectLinkedRowsViaBackend(client, pivot.sourceSet.type, type, pivot.directed, sourceRows);
    }

    public Optional<T> fetch(Object primaryKey) {
        if (pivotSource != null) {
            Object pk = LinkOps.validatePrimaryKey(type.apiName, primaryKey);
            for (Map<String, Object> row : pivotRows(pivotSource)) {
                if (LinkOps.keysEqual(row.get(type.primaryKey), pk) && (where == null || where.matches(row))) {
                    return Optional.of(factory.fromMap(row));
                }
            }
            return Optional.empty();
        }
        if (linkBinding != null) {
            Object pk = LinkOps.validatePrimaryKey(type.apiName, primaryKey);
            if (linkBinding.directed.direction == LinkCardinality.ONE_TO_MANY) {
                Map<String, Object> row = client.backend().getObject(client, type, pk);
                if (row == null || !LinkOps.keysEqual(row.get(linkBinding.directed.targetKey), linkBinding.sourcePk))
                    return Optional.empty();
                return where == null || where.matches(row) ? Optional.of(factory.fromMap(row)) : Optional.<T>empty();
            }
            Backend.Page page = client.backend().listLinkedObjects(
                    client, linkBinding.sourceType, linkBinding.sourcePk,
                    linkBinding.directed.apiName, linkBinding.directed.targetType, 1, null);
            if (!page.data.isEmpty() && LinkOps.keysEqual(page.data.get(0).get(type.primaryKey), pk)
                    && (where == null || where.matches(page.data.get(0)))) {
                return Optional.of(factory.fromMap(page.data.get(0)));
            }
            return Optional.empty();
        }
        Map<String, Object> row = client.backend().getObject(client, type, primaryKey);
        return row == null ? Optional.<T>empty() : Optional.of(factory.fromMap(row));
    }

    public ObjectSet<T> where(Filter filter) {
        return new ObjectSet<>(client, type, factory, where == null ? filter : Filter.and(where, filter),
                orderBy, linkBinding, pivotSource);
    }

    public ObjectSet<T> orderBy(OrderBy.Field... fields) {
        return orderBy(OrderBy.of(fields));
    }

    public ObjectSet<T> orderBy(OrderBy more) {
        if (more == null) throw new OsdkException("INVALID_ARGUMENT", "orderBy must not be null");
        OrderBy combined = orderBy == null ? more : orderBy.thenBy(more);
        QueryOps.validateOrderBy(type, combined);
        return new ObjectSet<>(client, type, factory, where, combined, linkBinding, pivotSource);
    }

    public <R extends OntologyObject> ObjectSet<R> pivotTo(LinkDescriptor<T, R> link) {
        if (link == null) throw new OsdkException("INVALID_ARGUMENT", "link descriptor must not be null");
        if (!type.apiName.equals(link.sourceType)) {
            throw new OsdkException("LINK_TYPE_MISMATCH",
                    "link " + link.apiName + " expects source " + link.sourceType + ", got " + type.apiName);
        }
        LinkTypeSpec.Directed directed = client.resolveLink(type.apiName, link.apiName, link.targetType);
        return new ObjectSet<>(client, link.targetSpec, link.targetFactory, null, null, null,
                new PivotSource(this, directed));
    }

    @SuppressWarnings("unchecked")
    public ObjectSet<OntologyObject> pivotTo(String linkApiName) {
        LinkTypeSpec.Directed directed = client.resolveLink(type.apiName, linkApiName, null);
        ObjectTypeSpec targetSpec = client.objectType(directed.targetType);
        ObjectFactory<OntologyObject> targetFactory = (ObjectFactory<OntologyObject>) client.objectFactory(directed.targetType);
        return new ObjectSet<>(client, targetSpec, targetFactory, null, null, null,
                new PivotSource(this, directed));
    }

    public Backend.Page listLinked(Object primaryKey, String linkApiName, int pageSize, String pageToken) {
        LinkTypeSpec.Directed directed = client.resolveLink(type.apiName, linkApiName, null);
        Object pk = LinkOps.validatePrimaryKey(type.apiName, primaryKey);
        return client.backend().listLinkedObjects(client, type, pk, directed.apiName, directed.targetType, pageSize, pageToken);
    }

    public Backend.Page page(int pageSize, String pageToken) {
        if (pivotSource != null) {
            QueryOps.validateOrderBy(type, orderBy);
            LinkOps.validatePageArgs(pageSize, pageToken);
            List<Map<String, Object>> rows = LinkOps.finalizeLocalRows(type, pivotRows(pivotSource), where, orderBy);
            return LinkOps.sliceRows(rows, pageSize, pageToken);
        }
        if (linkBinding != null) {
            QueryOps.validateOrderBy(type, orderBy);
            LinkOps.validatePageArgs(pageSize, pageToken);
            if (where == null && orderBy == null) {
                return client.backend().listLinkedObjects(client, linkBinding.sourceType, linkBinding.sourcePk,
                        linkBinding.directed.apiName, linkBinding.directed.targetType, pageSize, pageToken);
            }
            if (linkBinding.directed.direction == LinkCardinality.ONE_TO_MANY) {
                Filter fk = linkBinding.directed.targetFilter(linkBinding.sourcePk);
                Filter combined = where == null ? fk : Filter.and(fk, where);
                return client.backend().search(client, type, combined, orderBy, pageSize, pageToken);
            }
            Backend.Page one = client.backend().listLinkedObjects(client, linkBinding.sourceType, linkBinding.sourcePk,
                    linkBinding.directed.apiName, linkBinding.directed.targetType, 1, null);
            List<Map<String, Object>> rows = LinkOps.finalizeLocalRows(type, one.data, where, orderBy);
            return LinkOps.sliceRows(rows, pageSize, pageToken);
        }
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
        if (pivotSource != null) {
            List<Map<String, Object>> rows = LinkOps.finalizeLocalRows(type, pivotRows(pivotSource), where, null);
            return QueryOps.computeAggregations(type, rows, validated);
        }
        if (linkBinding != null) {
            if (linkBinding.directed.direction == LinkCardinality.ONE_TO_MANY) {
                Filter fk = linkBinding.directed.targetFilter(linkBinding.sourcePk);
                Filter combined = where == null ? fk : Filter.and(fk, where);
                return client.backend().aggregate(client, type, combined, validated);
            }
            Backend.Page one = client.backend().listLinkedObjects(client, linkBinding.sourceType, linkBinding.sourcePk,
                    linkBinding.directed.apiName, linkBinding.directed.targetType, 1, null);
            List<Map<String, Object>> rows = LinkOps.finalizeLocalRows(type, one.data, where, null);
            return QueryOps.computeAggregations(type, rows, validated);
        }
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
