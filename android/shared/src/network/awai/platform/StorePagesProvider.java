package network.awai.platform;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import org.json.JSONArray;
import org.json.JSONObject;

/** One authenticated catalog snapshot. Never refresh, enumerate installed packages, or dispatch an install. */
public final class StorePagesProvider extends ContentProvider {
    private static final int PER_PAGE = 6, LIMIT = 12 * PER_PAGE;

    @Override public boolean onCreate() { return true; }

    @Override public Bundle call(String method, String request, Bundle extras) {
        if (!"mcp".equals(method) || request == null || request.length() > 1024 || extras != null
            || !Catalog.STORE_PACKAGE.equals(getContext().getPackageName())
            || !"network.awai.home".equals(getCallingPackage())
            || !SessionPublishers.trusted(getContext(), getCallingPackage())) return null;
        try {
            String id = requestId(new JSONObject(request));
            if (id == null) return null;
            Catalog catalog = new Catalog(getContext(), true);
            JSONObject document = pages(new JSONObject(catalog.json()), pkg ->
                AccountGate.store(getContext(), catalog, pkg, AccountGate.Action.DISPLAY) == AccountGate.Decision.ALLOW);
            JSONObject result = new JSONObject().put("structuredContent", document)
                .put("content", new JSONArray().put(new JSONObject().put("type", "text")
                    .put("text", document.getJSONArray("pages").getJSONObject(0).getString("title"))));
            String reply = new JSONObject().put("jsonrpc", "2.0").put("id", id).put("result", result).toString();
            if (reply.length() > 65536) return null;
            Bundle out = new Bundle();
            out.putString("jsonrpc", reply);
            return out;
        } catch (Exception unavailable) { return null; }
    }

    static String requestId(JSONObject rpc) throws Exception {
        if (rpc.length() != 4 || !"2.0".equals(rpc.opt("jsonrpc"))
            || !"tools/call".equals(rpc.opt("method")) || !(rpc.opt("id") instanceof String)) return null;
        String id = rpc.getString("id");
        JSONObject params = rpc.getJSONObject("params");
        return id.matches("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")
            && params.length() == 2 && "read_pages".equals(params.opt("name"))
            && params.getJSONObject("arguments").length() == 0 ? id : null;
    }

    static JSONObject pages(JSONObject catalog, java.util.function.Predicate<String> canDisplay) throws Exception {
        // Filter before paginating. Even totals, page counts and continuation hints
        // must not disclose the presence of a restricted listing.
        JSONArray known = catalog.getJSONArray("apps"), apps = new JSONArray(), pages = new JSONArray();
        for (int i = 0; i < known.length(); i++) {
            JSONObject entry = known.getJSONObject(i);
            if (canDisplay.test(entry.getString("id"))) apps.put(entry);
        }
        int count = Math.min(apps.length(), LIMIT);
        if (count == 0) throw new IllegalArgumentException();
        for (int start = 0; start < count; start += PER_PAGE) {
            int end = Math.min(count, start + PER_PAGE);
            StringBuilder body = new StringBuilder();
            for (int i = start; i < end; i++) {
                JSONObject app = apps.getJSONObject(i);
                String pkg = app.getString("id");
                if (pkg.length() > 200 || !pkg.matches("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+"))
                    throw new IllegalArgumentException();
                String name = app.opt("name") instanceof String ? app.getString("name").trim() : "";
                if (name.length() > 80 || name.isEmpty() || name.matches("(?s).*[\\p{Cc}\\p{Cf}].*")) name = pkg;
                if (i > start) body.append("\n\n");
                body.append(name).append("  ·  v").append(app.getLong("versionCode"));
                if (!name.equals(pkg)) body.append("\n").append(pkg);
            }
            if (end == LIMIT && apps.length() > LIMIT) body.append("\n\n続きはストアで確認できます。");
            pages.put(new JSONObject().put("title", "ストアのアプリ " + (start + 1) + "–" + end + " / " + apps.length())
                .put("body", body.toString()));
        }
        return new JSONObject().put("uri", "ui://" + Catalog.STORE_PACKAGE + "/pages").put("pages", pages);
    }

    @Override public String getType(Uri u) { return null; }
    @Override public Cursor query(Uri u, String[] p, String s, String[] a, String o) { return null; }
    @Override public int delete(Uri u, String s, String[] a) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri u, ContentValues v, String s, String[] a) { throw new UnsupportedOperationException(); }
    @Override public Uri insert(Uri u, ContentValues v) { throw new UnsupportedOperationException(); }
}
