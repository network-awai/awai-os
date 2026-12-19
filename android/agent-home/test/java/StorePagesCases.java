package network.awai.platform;

import org.json.JSONArray;
import org.json.JSONObject;

/** Run on Android with the platform org.json implementation. No network, package or catalog access. */
public final class StorePagesCases {
    private static void check(boolean passed) {
        if (!passed) throw new AssertionError();
    }
    public static int verify() throws Exception {
        String id = java.util.UUID.randomUUID().toString();
        JSONObject params = new JSONObject().put("name", "read_pages").put("arguments", new JSONObject());
        JSONObject rpc = new JSONObject().put("jsonrpc", "2.0").put("method", "tools/call")
            .put("id", id).put("params", params);
        check(id.equals(StorePagesProvider.requestId(rpc)));
        check(StorePagesProvider.requestId(rpc.put("extra", "hidden")) == null);
        rpc.remove("extra");
        params.put("name", "install");
        check(StorePagesProvider.requestId(rpc) == null);
        params.put("name", "read_pages").getJSONObject("arguments").put("query", "private");
        check(StorePagesProvider.requestId(rpc) == null);
        params.put("arguments", new JSONObject());
        check(StorePagesProvider.requestId(rpc.put("id", "bad")) == null);
        JSONArray apps = new JSONArray();
        JSONObject catalog = new JSONObject().put("apps", apps);
        for (int i = 0; i < 73; i++) {
            apps.put(new JSONObject().put("id", "demo.app" + i).put("versionCode", i+1)
                .put("name", i == 1 ? "fake\nname" : "Label " + i).put("artifacts", "secret-path"));
        }
        JSONObject doc = StorePagesProvider.pages(catalog, pkg -> true);
        check(doc.getString("uri").equals("ui://network.awai.store/pages"));
        JSONArray pages = doc.getJSONArray("pages");
        check(doc.length() == 2 && pages.length() == 12 && doc.toString().length() < 65536);
        check(!doc.toString().contains("secret-path") && !doc.toString().contains("fake"));
        check(pages.getJSONObject(0).getString("body").contains("demo.app1"));
        check(pages.getJSONObject(1).getString("body").startsWith("Label 6 "));
        check(pages.getJSONObject(11).getString("body").contains("続きはストア"));
        check(!doc.toString().contains("demo.app72"));
        JSONObject subset = StorePagesProvider.pages(catalog, pkg -> pkg.equals("demo.app7"));
        JSONArray allowed = subset.getJSONArray("pages");
        check(allowed.length() == 1);
        check(allowed.getJSONObject(0).getString("title").endsWith("1–1 / 1"));
        check(allowed.getJSONObject(0).getString("body").contains("demo.app7"));
        check(!subset.toString().contains("demo.app6"));
        boolean rejected = false;
        try { StorePagesProvider.pages(catalog, pkg -> false); }
        catch (IllegalArgumentException empty) { rejected = true; }
        check(rejected);
        return 17;
    }
}
