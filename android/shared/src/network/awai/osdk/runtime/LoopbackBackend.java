// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Foundry v2 REST on a loopback server (the Yataverse loopback OSDK server): 127.0.0.1, localhost or ::1 only,
 * no user info in the URL. The token is held in memory only and never logged or put in a message.
 */
public final class LoopbackBackend implements Backend {
    private static final int MAX_RESPONSE = 16 * 1024 * 1024;
    private final String base;
    private final String token;
    private final int timeoutMillis;
    private final Map<String, String> rids = new LinkedHashMap<>();

    public LoopbackBackend(String baseUrl, String token) { this(baseUrl, token, 10_000); }

    public LoopbackBackend(String baseUrl, String token, int timeoutMillis) {
        String rawUrl = baseUrl != null ? baseUrl : System.getenv("YATAVERSE_OSDK_URL");
        URI uri;
        try {
            uri = URI.create(rawUrl == null ? "" : rawUrl);
        } catch (IllegalArgumentException bad) {
            throw new OsdkException("NON_LOOPBACK_REFUSED", "not a URL");
        }
        String host = uri.getHost();
        boolean loopback = host != null && (host.equals("127.0.0.1") || host.equals("localhost") || host.equals("[::1]") || host.equals("::1"));
        if (!("http".equals(uri.getScheme()) || "https".equals(uri.getScheme())) || !loopback || uri.getUserInfo() != null)
            throw new OsdkException("NON_LOOPBACK_REFUSED", "the OSDK server must be on 127.0.0.1, localhost or ::1");
        String resolvedToken = token != null ? token : System.getenv("YATAVERSE_OSDK_TOKEN");
        if (resolvedToken == null || resolvedToken.isEmpty()) throw new OsdkException("NO_TOKEN", "no token given");
        this.base = rawUrl.replaceAll("/+$", "");
        this.token = resolvedToken;
        this.timeoutMillis = timeoutMillis;
    }

    @Override public String toString() { return "LoopbackBackend(" + base + ")"; }

    private static String enc(Object s) {
        try {
            return URLEncoder.encode(String.valueOf(s), "UTF-8").replace("+", "%20");
        } catch (java.io.UnsupportedEncodingException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private Object call(String method, String path, Object body) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(base + path).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(timeoutMillis);
            c.setReadTimeout(timeoutMillis);
            c.setRequestMethod(method);
            c.setRequestProperty("Authorization", "Bearer " + token);
            c.setRequestProperty("Accept", "application/json");
            if (body != null) {
                byte[] data = Json.write(body).getBytes(StandardCharsets.UTF_8);
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                try (OutputStream out = c.getOutputStream()) { out.write(data); }
            }
            int status = c.getResponseCode();
            if (status == 404) return null;
            if (status < 200 || status >= 300) throw new OsdkException("SERVER_REFUSED", method + " " + path + " -> HTTP " + status);
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                byte[] chunk = new byte[8192];
                for (int n; (n = in.read(chunk)) > 0; ) {
                    if (buf.size() + n > MAX_RESPONSE) throw new OsdkException("SERVER_REFUSED", "response too large");
                    buf.write(chunk, 0, n);
                }
                String text = new String(buf.toByteArray(), StandardCharsets.UTF_8);
                return text.trim().isEmpty() ? null : Json.parse(text);
            }
        } catch (IOException unreachable) {
            throw new OsdkException("UNREACHABLE", method + " " + path + ": " + unreachable.getClass().getSimpleName());
        } finally {
            if (c != null) c.disconnect();
        }
    }

    @SuppressWarnings("unchecked")
    private String rid(OntologyClient client) {
        String name = client.ontologyApiName();
        synchronized (rids) {
            if (!rids.containsKey(name)) {
                Object listed = call("GET", "/api/v2/ontologies", null);
                Object data = listed instanceof Map ? ((Map<String, Object>) listed).get("data") : null;
                if (data instanceof List) for (Object o : (List<Object>) data)
                    if (o instanceof Map && name.equals(((Map<String, Object>) o).get("apiName")))
                        rids.put(name, String.valueOf(((Map<String, Object>) o).get("rid")));
                if (!rids.containsKey(name)) throw new OsdkException("ONTOLOGY_MISSING", name);
            }
            return enc(rids.get(name));
        }
    }

    @SuppressWarnings("unchecked")
    @Override public Map<String, Object> getObject(OntologyClient client, ObjectTypeSpec type, Object primaryKey) {
        Object row = call("GET", "/api/v2/ontologies/" + rid(client) + "/objects/" + enc(type.apiName) + "/" + enc(primaryKey), null);
        return row instanceof Map ? (Map<String, Object>) row : null;
    }

    @SuppressWarnings("unchecked")
    @Override public Page search(OntologyClient client, ObjectTypeSpec type, Filter where, OrderBy orderBy, int pageSize, String pageToken) {
        QueryOps.validateOrderBy(type, orderBy);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("pageSize", pageSize);
        if (where != null) body.put("where", where.toWire());
        if (orderBy != null) body.put("orderBy", orderBy.toWire());
        if (pageToken != null) body.put("pageToken", pageToken);
        Object out = call("POST", "/api/v2/ontologies/" + rid(client) + "/objects/" + enc(type.apiName) + "/search", body);
        List<Map<String, Object>> rows = new ArrayList<>();
        String next = null;
        if (out instanceof Map) {
            Object data = ((Map<String, Object>) out).get("data");
            if (data instanceof List) for (Object o : (List<Object>) data) if (o instanceof Map) rows.add((Map<String, Object>) o);
            Object token = ((Map<String, Object>) out).get("nextPageToken");
            next = token instanceof String ? (String) token : null;
        }
        return new Page(rows, next);
    }

    @Override public AggregateResponse aggregate(OntologyClient client, ObjectTypeSpec type, Filter where, List<Aggregation> aggregations) {
        List<Aggregation> validated = QueryOps.validateAggregations(type, aggregations);
        List<Object> wireAggs = new ArrayList<>(validated.size());
        for (Aggregation a : validated) wireAggs.add(a.toWire());
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("aggregation", wireAggs);
        if (where != null) body.put("where", where.toWire());
        Object out = call("POST", "/api/v2/ontologies/" + rid(client) + "/objects/" + enc(type.apiName) + "/aggregate", body);
        return QueryOps.parseAggregateResponse(type, out, validated);
    }

    @SuppressWarnings("unchecked")
    @Override public Page listLinkedObjects(OntologyClient client, ObjectTypeSpec sourceType, Object primaryKey,
                                            String linkApiName, String expectedTargetType, int pageSize, String pageToken) {
        LinkTypeSpec.Directed directed = client.resolveLink(sourceType.apiName, linkApiName, expectedTargetType);
        Object pk = LinkOps.validatePrimaryKey(sourceType.apiName, primaryKey);
        String query = LinkOps.formatLinkQuery(pageSize, pageToken);
        String path = "/api/v2/ontologies/" + rid(client) + "/objects/" + enc(sourceType.apiName)
                + "/" + enc(pk) + "/links/" + enc(directed.apiName) + "?" + query;
        Object out = call("GET", path, null);
        if (out == null) return new Page(new ArrayList<Map<String, Object>>(), null);
        List<Map<String, Object>> rows = new ArrayList<>();
        String next = null;
        if (out instanceof Map) {
            Object data = ((Map<String, Object>) out).get("data");
            if (data instanceof List) for (Object o : (List<Object>) data) if (o instanceof Map) rows.add((Map<String, Object>) o);
            Object token = ((Map<String, Object>) out).get("nextPageToken");
            next = token instanceof String ? (String) token : null;
        }
        LinkOps.checkSingleRowResponse(directed, rows);
        return new Page(rows, next);
    }

    @SuppressWarnings("unchecked")
    @Override public ActionResponse applyAction(OntologyClient client, ActionTypeSpec action, Map<String, Object> params, ActionMode mode, ReturnEditsMode edits) {
        ValidateActionResponse local = action.validate(params, null);
        if (!local.isValid()) return new ActionResponse(local, null);
        Map<String, Object> options = new LinkedHashMap<>();
        options.put("mode", mode.name());
        options.put("returnEdits", edits.name());
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("parameters", params);
        body.put("options", options);
        Object out = call("POST", "/api/v2/ontologies/" + rid(client) + "/actions/" + enc(action.apiName) + "/apply", body);
        Map<String, Object> response = out instanceof Map ? (Map<String, Object>) out : new LinkedHashMap<String, Object>();
        Object v = response.get("validation");
        ValidateActionResponse validation = local;
        if (v instanceof Map) {
            Map<String, Object> vm = (Map<String, Object>) v;
            List<String> criteria = new ArrayList<>();
            if (vm.get("submissionCriteria") instanceof List) for (Object c : (List<Object>) vm.get("submissionCriteria")) criteria.add(String.valueOf(c));
            Map<String, ParameterEvaluation> results = new LinkedHashMap<>(local.parameters());
            if (vm.get("parameters") instanceof Map) for (Map.Entry<String, Object> e : ((Map<String, Object>) vm.get("parameters")).entrySet()) {
                Map<String, Object> p = e.getValue() instanceof Map ? (Map<String, Object>) e.getValue() : new LinkedHashMap<String, Object>();
                List<String> constraints = new ArrayList<>();
                if (p.get("evaluatedConstraints") instanceof List) for (Object c : (List<Object>) p.get("evaluatedConstraints")) constraints.add(String.valueOf(c));
                results.put(e.getKey(), new ParameterEvaluation(ValidationResult.valueOf(String.valueOf(p.getOrDefault("result", "VALID"))),
                        Boolean.TRUE.equals(p.get("required")), constraints));
            }
            validation = new ValidateActionResponse(ValidationResult.valueOf(String.valueOf(vm.getOrDefault("result", "VALID"))), criteria, results);
        }
        List<ObjectEdit> listed = null;
        Object e = response.get("edits");
        if (e instanceof Map && ((Map<String, Object>) e).get("edits") instanceof List) {
            listed = new ArrayList<>();
            for (Object x : (List<Object>) ((Map<String, Object>) e).get("edits")) if (x instanceof Map) {
                Map<String, Object> m = (Map<String, Object>) x;
                listed.add(new ObjectEdit(String.valueOf(m.get("type")), String.valueOf(m.get("objectType")), m.get("primaryKey")));
            }
        }
        return new ActionResponse(validation, listed);
    }
}
