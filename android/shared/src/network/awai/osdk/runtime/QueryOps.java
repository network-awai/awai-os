// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Shared validation, ordering, aggregation, and response-parsing helpers for all Java backends. */
final class QueryOps {
    private QueryOps() {}

    static void validateOrderBy(ObjectTypeSpec type, OrderBy orderBy) {
        if (orderBy == null) return;
        for (OrderBy.Field f : orderBy.fields()) type.property(f.field);
    }

    static List<Map<String, Object>> sortRows(ObjectTypeSpec type, List<Map<String, Object>> rows, OrderBy orderBy) {
        validateOrderBy(type, orderBy);
        List<Map<String, Object>> out = new ArrayList<>(rows);
        if (orderBy == null) return out;
        final List<OrderBy.Field> fields = orderBy.fields();
        final List<PropertyType> types = new ArrayList<>(fields.size());
        for (OrderBy.Field f : fields) types.add(type.property(f.field).type);
        Collections.sort(out, new Comparator<Map<String, Object>>() {
            @Override public int compare(Map<String, Object> left, Map<String, Object> right) {
                for (int i = 0; i < fields.size(); i++) {
                    OrderBy.Field f = fields.get(i);
                    Object a = left.get(f.field);
                    Object b = right.get(f.field);
                    if (a == null && b == null) continue;
                    // Nulls always sort last in both asc and desc.
                    if (a == null) return 1;
                    if (b == null) return -1;
                    int cmp = compareValues(types.get(i), a, b);
                    if (cmp != 0) return f.direction == OrderDirection.DESC ? -cmp : cmp;
                }
                return 0;
            }
        });
        return out;
    }

    private static boolean isNumeric(PropertyType type) {
        return type == PropertyType.INTEGER || type == PropertyType.LONG || type == PropertyType.DOUBLE;
    }

    private static boolean isOrdered(PropertyType type) {
        return isNumeric(type) || type == PropertyType.TIMESTAMP || type == PropertyType.STRING;
    }

    private static boolean isIntegralValue(Object v) {
        return v instanceof Integer || v instanceof Long || v instanceof Short || v instanceof Byte;
    }

    private static Instant parseTimestamp(Object v) {
        if (!(v instanceof String))
            throw new OsdkException("INVALID_ARGUMENT", "expected timestamp string, got " + v.getClass().getSimpleName());
        String failed = PropertyType.TIMESTAMP.check(v);
        if (failed != null) throw new OsdkException("INVALID_ARGUMENT", failed + ": " + v);
        try {
            return OffsetDateTime.parse((String) v).toInstant();
        } catch (DateTimeParseException bad) {
            throw new OsdkException("INVALID_ARGUMENT", "invalid timestamp: " + v);
        }
    }

    private static double finiteDouble(PropertyType type, Object v) {
        if (!(v instanceof Number))
            throw new OsdkException("INVALID_ARGUMENT", "expected " + type + ", got " + v.getClass().getSimpleName());
        double d = ((Number) v).doubleValue();
        if (Double.isNaN(d) || Double.isInfinite(d))
            throw new OsdkException("INVALID_ARGUMENT", type + " must be finite");
        return d;
    }

    private static int compareValues(PropertyType type, Object a, Object b) {
        if (type == PropertyType.TIMESTAMP) return parseTimestamp(a).compareTo(parseTimestamp(b));
        if (isNumeric(type)) {
            if (isIntegralValue(a) && isIntegralValue(b)) return Long.compare(((Number) a).longValue(), ((Number) b).longValue());
            return Double.compare(finiteDouble(type, a), finiteDouble(type, b));
        }
        if (type == PropertyType.BOOLEAN) {
            if (!(a instanceof Boolean) || !(b instanceof Boolean))
                throw new OsdkException("INVALID_ARGUMENT", "expected boolean");
            return Boolean.compare((Boolean) a, (Boolean) b);
        }
        if (!(a instanceof String) || !(b instanceof String))
            throw new OsdkException("INVALID_ARGUMENT", "expected " + type);
        return ((String) a).compareTo((String) b);
    }

    private static Object distinctKey(PropertyType type, Object v) {
        if (type == PropertyType.TIMESTAMP) return parseTimestamp(v);
        if (type == PropertyType.DOUBLE) {
            double d = finiteDouble(type, v);
            return d == 0.0 ? Double.valueOf(0.0) : Double.valueOf(d);
        }
        if (type == PropertyType.INTEGER || type == PropertyType.LONG) {
            if (!isIntegralValue(v))
                throw new OsdkException("INVALID_ARGUMENT", "expected " + type + ", got " + v.getClass().getSimpleName());
            return Long.valueOf(((Number) v).longValue());
        }
        if (type == PropertyType.BOOLEAN) {
            if (!(v instanceof Boolean))
                throw new OsdkException("INVALID_ARGUMENT", "expected boolean, got " + v.getClass().getSimpleName());
            return v;
        }
        if (!(v instanceof String))
            throw new OsdkException("INVALID_ARGUMENT", "expected " + type + ", got " + v.getClass().getSimpleName());
        return v;
    }

    /** Safely coerces JSON-parsed numbers (Long/Double) to the ontology property's declared Java type. */
    static Object coerceValue(PropertyType type, Object value) {
        if (value == null) return null;
        String failed = type.check(value);
        if (failed != null) throw new OsdkException("INVALID_ARGUMENT", type + ": " + failed);
        switch (type) {
            case INTEGER: return Integer.valueOf(((Number) value).intValue());
            case LONG: return Long.valueOf(((Number) value).longValue());
            case DOUBLE: return Double.valueOf(((Number) value).doubleValue());
            case BOOLEAN: return value;
            default: return value;
        }
    }

    static List<Aggregation> validateAggregations(ObjectTypeSpec type, List<Aggregation> aggregations) {
        if (aggregations == null || aggregations.isEmpty())
            throw new OsdkException("INVALID_ARGUMENT", "aggregate requires at least one aggregation");
        List<Aggregation> out = new ArrayList<>(aggregations.size());
        Set<String> names = new HashSet<>();
        for (Aggregation agg : aggregations) {
            if (agg == null) throw new OsdkException("INVALID_ARGUMENT", "aggregation must not be null");
            if (!names.add(agg.name)) throw new OsdkException("INVALID_ARGUMENT", "duplicate aggregation name " + agg.name);
            if (agg.type != Aggregation.Type.COUNT) {
                PropertySpec prop = type.property(agg.field);
                if ((agg.type == Aggregation.Type.SUM || agg.type == Aggregation.Type.AVG) && !isNumeric(prop.type))
                    throw new OsdkException("INVALID_ARGUMENT", agg.type.wireValue() + " requires a numeric property, got "
                            + type.apiName + "." + prop.apiName + " (" + prop.type + ")");
                if ((agg.type == Aggregation.Type.MIN || agg.type == Aggregation.Type.MAX) && !isOrdered(prop.type))
                    throw new OsdkException("INVALID_ARGUMENT", agg.type.wireValue() + " does not support "
                            + type.apiName + "." + prop.apiName + " (" + prop.type + ")");
            }
            out.add(agg);
        }
        return out;
    }

    static AggregateResponse computeAggregations(ObjectTypeSpec type, List<Map<String, Object>> rows, List<Aggregation> aggregations) {
        List<Aggregation> validated = validateAggregations(type, aggregations);
        List<AggregateResponse.MetricResult> metrics = new ArrayList<>(validated.size());
        for (Aggregation agg : validated) {
            if (agg.type == Aggregation.Type.COUNT) {
                metrics.add(new AggregateResponse.MetricResult(agg.name, Long.valueOf(rows.size())));
                continue;
            }
            PropertySpec prop = type.property(agg.field);
            List<Object> values = new ArrayList<>();
            for (Map<String, Object> row : rows) {
                Object v = row.get(prop.apiName);
                if (v != null) values.add(v);
            }
            if (agg.type == Aggregation.Type.EXACT_DISTINCT) {
                Set<Object> distinct = new HashSet<>();
                for (Object v : values) distinct.add(distinctKey(prop.type, v));
                metrics.add(new AggregateResponse.MetricResult(agg.name, Long.valueOf(distinct.size())));
            } else if (values.isEmpty()) {
                metrics.add(new AggregateResponse.MetricResult(agg.name, null));
            } else if (agg.type == Aggregation.Type.MIN || agg.type == Aggregation.Type.MAX) {
                Object best = values.get(0);
                for (int i = 1; i < values.size(); i++) {
                    Object cur = values.get(i);
                    int cmp = compareValues(prop.type, cur, best);
                    if ((agg.type == Aggregation.Type.MIN && cmp < 0) || (agg.type == Aggregation.Type.MAX && cmp > 0))
                        best = cur;
                }
                metrics.add(new AggregateResponse.MetricResult(agg.name, coerceValue(prop.type, best)));
            } else if (agg.type == Aggregation.Type.SUM) {
                if (prop.type == PropertyType.DOUBLE) {
                    double total = 0.0;
                    for (Object v : values) total += finiteDouble(prop.type, v);
                    metrics.add(new AggregateResponse.MetricResult(agg.name, Double.valueOf(total)));
                } else {
                    long total = 0L;
                    for (Object v : values) {
                        if (!isIntegralValue(v))
                            throw new OsdkException("INVALID_ARGUMENT", "expected " + prop.type + ", got " + v.getClass().getSimpleName());
                        total += ((Number) v).longValue();
                    }
                    metrics.add(new AggregateResponse.MetricResult(agg.name, Long.valueOf(total)));
                }
            } else {
                double total = 0.0;
                for (Object v : values) total += finiteDouble(prop.type, v);
                metrics.add(new AggregateResponse.MetricResult(agg.name, Double.valueOf(total / values.size())));
            }
        }
        AggregateResponse.Group single = new AggregateResponse.Group(Collections.<String, Object>emptyMap(), metrics);
        return new AggregateResponse(Collections.singletonList(single), 0L, "ACCURATE");
    }

    @SuppressWarnings("unchecked")
    static AggregateResponse parseAggregateResponse(ObjectTypeSpec type, Object raw, List<Aggregation> aggregations) {
        List<Aggregation> validated = validateAggregations(type, aggregations);
        Map<String, Aggregation> byName = new LinkedHashMap<>();
        for (Aggregation a : validated) byName.put(a.name, a);
        Map<String, Object> root = raw instanceof Map ? (Map<String, Object>) raw : Collections.<String, Object>emptyMap();
        long excluded = root.get("excludedItems") instanceof Number ? ((Number) root.get("excludedItems")).longValue() : 0L;
        String accuracy = root.get("accuracy") instanceof String ? (String) root.get("accuracy") : "ACCURATE";
        Object rawData = root.get("data");
        if (!(rawData instanceof List) || ((List<?>) rawData).isEmpty()) {
            List<AggregateResponse.MetricResult> empty = new ArrayList<>(validated.size());
            for (Aggregation a : validated) {
                Object value = (a.type == Aggregation.Type.COUNT || a.type == Aggregation.Type.EXACT_DISTINCT)
                        ? Long.valueOf(0L) : null;
                empty.add(new AggregateResponse.MetricResult(a.name, value));
            }
            return new AggregateResponse(Collections.singletonList(
                    new AggregateResponse.Group(Collections.<String, Object>emptyMap(), empty)), excluded, accuracy);
        }
        List<AggregateResponse.Group> groups = new ArrayList<>();
        for (Object item : (List<Object>) rawData) {
            if (!(item instanceof Map)) continue;
            Map<String, Object> entry = (Map<String, Object>) item;
            Map<String, Object> grp = entry.get("group") instanceof Map
                    ? (Map<String, Object>) entry.get("group") : Collections.<String, Object>emptyMap();
            List<AggregateResponse.MetricResult> ms = new ArrayList<>();
            if (entry.get("metrics") instanceof List) {
                for (Object mo : (List<Object>) entry.get("metrics")) {
                    if (!(mo instanceof Map)) continue;
                    Map<String, Object> m = (Map<String, Object>) mo;
                    if (!(m.get("name") instanceof String)) continue;
                    String name = (String) m.get("name");
                    Object val = coerceMetricValue(type, byName.get(name), m.get("value"));
                    ms.add(new AggregateResponse.MetricResult(name, val));
                }
            }
            groups.add(new AggregateResponse.Group(grp, ms));
        }
        return new AggregateResponse(groups, excluded, accuracy);
    }

    private static Object coerceMetricValue(ObjectTypeSpec type, Aggregation agg, Object value) {
        if (value == null || agg == null) return value;
        if (agg.type == Aggregation.Type.COUNT || agg.type == Aggregation.Type.EXACT_DISTINCT)
            return value instanceof Number ? Long.valueOf(((Number) value).longValue()) : value;
        PropertySpec prop = type.property(agg.field);
        if (agg.type == Aggregation.Type.AVG)
            return value instanceof Number ? Double.valueOf(((Number) value).doubleValue()) : value;
        if (agg.type == Aggregation.Type.SUM) {
            if (!(value instanceof Number)) return value;
            if (prop.type == PropertyType.DOUBLE) return Double.valueOf(((Number) value).doubleValue());
            if (isIntegralValue(value)) return Long.valueOf(((Number) value).longValue());
            return Double.valueOf(((Number) value).doubleValue());
        }
        return coerceValue(prop.type, value);
    }
}
