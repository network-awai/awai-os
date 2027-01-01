// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.io.UnsupportedEncodingException;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/** Shared validation, URL query formatting, and deterministic local link traversal helpers for Java backends. */
final class LinkOps {
    private LinkOps() {}

    private static final Comparator<Object> PK_COMPARATOR = new Comparator<Object>() {
        @Override public int compare(Object a, Object b) {
            if (a instanceof Number && b instanceof Number) {
                return Double.compare(((Number) a).doubleValue(), ((Number) b).doubleValue());
            }
            if (a instanceof Number) return -1;
            if (b instanceof Number) return 1;
            return String.valueOf(a).compareTo(String.valueOf(b));
        }
    };

    static Object validatePrimaryKey(String sourceType, Object pk) {
        if (pk == null || pk instanceof Boolean) {
            throw new OsdkException("INVALID_PRIMARY_KEY", sourceType + " primary key is required");
        }
        if (pk instanceof String && ((String) pk).isEmpty()) {
            throw new OsdkException("INVALID_PRIMARY_KEY", sourceType + " primary key is empty");
        }
        if (!(pk instanceof String || pk instanceof Integer || pk instanceof Long)) {
            throw new OsdkException("INVALID_PRIMARY_KEY",
                    sourceType + " primary key must be string or integer, got " + pk.getClass().getSimpleName());
        }
        return pk;
    }

    static void validatePageArgs(int pageSize, String pageToken) {
        if (pageSize <= 0) {
            throw new OsdkException("INVALID_ARGUMENT", "pageSize must be positive, got " + pageSize);
        }
        if (pageToken != null && pageToken.isEmpty()) {
            throw new OsdkException("INVALID_ARGUMENT", "pageToken must be non-empty or null");
        }
    }

    static int parsePageToken(String pageToken) {
        if (pageToken == null) return 0;
        if (pageToken.isEmpty()) {
            throw new OsdkException("INVALID_ARGUMENT", "pageToken must be non-empty or null");
        }
        for (int i = 0; i < pageToken.length(); i++) {
            char ch = pageToken.charAt(i);
            if (ch < '0' || ch > '9') {
                throw new OsdkException("INVALID_ARGUMENT", "pageToken must be a non-negative integer offset, got " + pageToken);
            }
        }
        try {
            return Integer.parseInt(pageToken);
        } catch (NumberFormatException bad) {
            throw new OsdkException("INVALID_ARGUMENT", "pageToken out of range: " + pageToken);
        }
    }

    static String formatLinkQuery(int pageSize, String pageToken) {
        validatePageArgs(pageSize, pageToken);
        StringBuilder sb = new StringBuilder("pageSize=").append(pageSize);
        if (pageToken != null) {
            sb.append("&pageToken=").append(urlEncode(pageToken));
        }
        return sb.toString();
    }

    private static String urlEncode(String s) {
        try {
            return URLEncoder.encode(s, "UTF-8").replace("+", "%20");
        } catch (UnsupportedEncodingException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    static void checkSingleRowResponse(LinkTypeSpec.Directed directed, List<Map<String, Object>> rows) {
        if (directed.direction == LinkCardinality.MANY_TO_ONE && rows.size() > 1) {
            throw new OsdkException("INVALID_LINK_RESPONSE",
                    directed.sourceType + "." + directed.apiName + " (MANY_TO_ONE) returned " + rows.size() + " rows");
        }
    }

    static LinkTypeSpec.Directed resolveLink(List<LinkTypeSpec> linkTypes, Map<String, ObjectTypeSpec> objectTypes,
                                             String sourceType, String linkApiName, String expectedTargetType) {
        if (!objectTypes.containsKey(sourceType)) {
            throw new OsdkException("UNKNOWN_OBJECT_TYPE", sourceType);
        }
        if (linkApiName == null || linkApiName.isEmpty()) {
            throw new OsdkException("UNKNOWN_LINK", sourceType + ".<empty>");
        }
        LinkTypeSpec.Directed found = null;
        for (LinkTypeSpec spec : linkTypes) {
            if (spec.oneSide.equals(sourceType) && spec.forwardApiName.equals(linkApiName)) {
                found = new LinkTypeSpec.Directed(spec, LinkCardinality.ONE_TO_MANY,
                        spec.oneSide, spec.manySide, spec.onePrimaryKey, spec.manyForeignKey,
                        spec.forwardApiName, spec.reverseApiName);
                break;
            }
            if (spec.manySide.equals(sourceType) && spec.reverseApiName.equals(linkApiName)) {
                found = new LinkTypeSpec.Directed(spec, LinkCardinality.MANY_TO_ONE,
                        spec.manySide, spec.oneSide, spec.manyForeignKey, spec.onePrimaryKey,
                        spec.reverseApiName, spec.forwardApiName);
                break;
            }
        }
        if (found == null) {
            throw new OsdkException("UNKNOWN_LINK", sourceType + "." + linkApiName);
        }
        if (expectedTargetType != null && !expectedTargetType.equals(found.targetType)) {
            throw new OsdkException("LINK_TYPE_MISMATCH",
                    sourceType + "." + linkApiName + " targets " + found.targetType + ", not " + expectedTargetType);
        }
        if (!objectTypes.containsKey(found.targetType)) {
            throw new OsdkException("UNKNOWN_OBJECT_TYPE", found.targetType);
        }
        return found;
    }

    static Backend.Page sliceRows(List<Map<String, Object>> rows, int pageSize, String pageToken) {
        validatePageArgs(pageSize, pageToken);
        int start = parsePageToken(pageToken);
        int from = Math.min(start, rows.size());
        int end = Math.min(rows.size(), start + pageSize);
        String next = end < rows.size() ? Integer.toString(end) : null;
        return new Backend.Page(new ArrayList<>(rows.subList(from, end)), next);
    }

    static boolean keysEqual(Object a, Object b) {
        if (a == null || b == null) return false;
        if (a instanceof Number && b instanceof Number) {
            return Long.compare(((Number) a).longValue(), ((Number) b).longValue()) == 0
                    && Double.compare(((Number) a).doubleValue(), ((Number) b).doubleValue()) == 0;
        }
        return a.equals(b);
    }

    static List<Map<String, Object>> listLocalRows(Map<String, TreeMap<Object, Map<String, Object>>> store,
                                                   ObjectTypeSpec targetSpec, LinkTypeSpec.Directed directed,
                                                   Object sourcePk) {
        Object pk = validatePrimaryKey(directed.sourceType, sourcePk);
        List<Map<String, Object>> matches = new ArrayList<>();
        if (directed.direction == LinkCardinality.ONE_TO_MANY) {
            TreeMap<Object, Map<String, Object>> targetTable = store.get(directed.targetType);
            if (targetTable != null) {
                for (Map<String, Object> row : targetTable.values()) {
                    if (keysEqual(row.get(directed.targetKey), pk)) matches.add(new LinkedHashMap<>(row));
                }
                sortByPrimaryKey(matches, targetSpec.primaryKey);
            }
        } else {
            TreeMap<Object, Map<String, Object>> sourceTable = store.get(directed.sourceType);
            TreeMap<Object, Map<String, Object>> targetTable = store.get(directed.targetType);
            Map<String, Object> sourceRow = sourceTable == null ? null : sourceTable.get(pk);
            Object fk = sourceRow == null ? null : sourceRow.get(directed.sourceKey);
            if (fk != null && targetTable != null) {
                Map<String, Object> targetRow = targetTable.get(fk);
                if (targetRow != null) matches.add(new LinkedHashMap<>(targetRow));
            }
        }
        return matches;
    }

    static List<Map<String, Object>> pivotLocalRows(Map<String, TreeMap<Object, Map<String, Object>>> store,
                                                    ObjectTypeSpec targetSpec, LinkTypeSpec.Directed directed,
                                                    List<Map<String, Object>> sourceRows) {
        Set<Object> keys = new LinkedHashSet<>();
        for (Map<String, Object> row : sourceRows) {
            Object k = row.get(directed.sourceKey);
            if (k != null) keys.add(k);
        }
        if (keys.isEmpty()) return Collections.emptyList();
        TreeMap<Object, Map<String, Object>> targetTable = store.get(directed.targetType);
        if (targetTable == null) return Collections.emptyList();
        List<Map<String, Object>> matches = new ArrayList<>();
        if (directed.direction == LinkCardinality.ONE_TO_MANY) {
            for (Map<String, Object> row : targetTable.values()) {
                Object fk = row.get(directed.targetKey);
                if (fk != null && keys.contains(fk)) matches.add(new LinkedHashMap<>(row));
            }
        } else {
            List<Object> sortedKeys = new ArrayList<>(keys);
            Collections.sort(sortedKeys, PK_COMPARATOR);
            for (Object k : sortedKeys) {
                Map<String, Object> targetRow = targetTable.get(k);
                if (targetRow != null) matches.add(new LinkedHashMap<>(targetRow));
            }
        }
        sortByPrimaryKey(matches, targetSpec.primaryKey);
        return matches;
    }

    static void sortByPrimaryKey(List<Map<String, Object>> rows, final String pkField) {
        Collections.sort(rows, new Comparator<Map<String, Object>>() {
            @Override public int compare(Map<String, Object> a, Map<String, Object> b) {
                return PK_COMPARATOR.compare(a.get(pkField), b.get(pkField));
            }
        });
    }

    static List<Map<String, Object>> finalizeLocalRows(ObjectTypeSpec targetSpec, List<Map<String, Object>> rows,
                                                       Filter where, OrderBy orderBy) {
        QueryOps.validateOrderBy(targetSpec, orderBy);
        List<Map<String, Object>> filtered = new ArrayList<>();
        for (Map<String, Object> row : rows) {
            if (where == null || where.matches(row)) filtered.add(row);
        }
        return orderBy == null ? filtered : QueryOps.sortRows(targetSpec, filtered, orderBy);
    }

    static List<Map<String, Object>> collectLinkedRowsViaBackend(OntologyClient client, ObjectTypeSpec sourceSpec,
                                                                 ObjectTypeSpec targetSpec, LinkTypeSpec.Directed directed,
                                                                 List<Map<String, Object>> sourceRows) {
        Map<Object, Map<String, Object>> dedup = new LinkedHashMap<>();
        for (Map<String, Object> srow : sourceRows) {
            Object spk = srow.get(sourceSpec.primaryKey);
            if (spk == null) continue;
            String token = null;
            do {
                Backend.Page page = client.backend().listLinkedObjects(
                        client, sourceSpec, spk, directed.apiName, directed.targetType, 1000, token);
                for (Map<String, Object> trow : page.data) {
                    Object tpk = trow.get(targetSpec.primaryKey);
                    if (tpk != null && !dedup.containsKey(tpk)) dedup.put(tpk, new LinkedHashMap<>(trow));
                }
                token = page.nextPageToken;
            } while (token != null);
        }
        List<Map<String, Object>> out = new ArrayList<>(dedup.values());
        sortByPrimaryKey(out, targetSpec.primaryKey);
        return out;
    }
}
