package network.awai.home;

import org.json.JSONObject;

public final class HomeActivity extends network.awai.platform.HostActivity {
    private AccountPreferences preferences;
    private SessionBridge session;
    private AppPages pages;
    private SavedSearch search;
    private NearbyBridge nearby;
    private volatile java.util.Map<String,String> sessionDocuments=java.util.Collections.emptyMap();

    @Override protected boolean isSessionDocument(android.net.Uri url) {
        if (!"https".equals(url.getScheme()) || url.getPort()!=-1 || url.getUserInfo()!=null ||
            url.getEncodedQuery()!=null || url.getEncodedFragment()!=null || url.toString().length()>512) return false;
        String prefix=sessionDocuments.get("https://"+url.getEncodedAuthority());
        String path=url.getEncodedPath();
        return prefix!=null && path!=null && path.startsWith(prefix) && path.substring(prefix.length())
            .matches("(?:[A-Za-z0-9_~-][A-Za-z0-9_~.-]*/)*[A-Za-z0-9_~-][A-Za-z0-9_~.-]*[.](?:html?|txt)");
    }
    private void loadDocumentRoutes() {
        try (java.io.InputStream stream=getAssets().open("web-routes.json")) {
            byte[] bytes=new byte[4097];
            int count=0, size;
            while (count<bytes.length && (size=stream.read(bytes,count,bytes.length-count))>0) count+=size;
            if (count==bytes.length) return;
            org.json.JSONArray routes=new org.json.JSONArray(new String(bytes,0,count,java.nio.charset.StandardCharsets.UTF_8));
            java.util.Map<String,String> map=new java.util.HashMap<>();
            for (int i=0;i<routes.length();i++) {
                JSONObject row=routes.getJSONObject(i);
                map.put(row.getString("origin"),row.getString("prefix"));
            }
            sessionDocuments=java.util.Collections.unmodifiableMap(map);
        } catch (Exception unavailable) { sessionDocuments=java.util.Collections.emptyMap(); }
    }
    @Override protected void attachSessionInterface(android.webkit.WebView view) {
        loadDocumentRoutes();
        session = new SessionBridge(this, view);
        view.addJavascriptInterface(session, "AwaiSession");
        pages = new AppPages(this, view, ORIGIN + "/awai/index.html");
        view.addJavascriptInterface(pages, "AwaiAppPages");
        SessionVault vault = new SessionVault(this);
        view.addJavascriptInterface(vault, "AwaiHomeVault");
        search = new SavedSearch(vault, view, ORIGIN + "/awai/index.html");
        view.addJavascriptInterface(search, "AwaiSavedSearch");
        if (android.os.Build.VERSION.SDK_INT >= 37) { // the first Android that lets the person allow the local network
            nearby = new NearbyBridge(this, view, ORIGIN + "/awai/index.html");
            view.addJavascriptInterface(nearby, "AwaiNearby");
        }
    }
    @Override protected void onActivityResult(int request, int result, android.content.Intent data) {
        if (preferences != null && preferences.receive(request, result)) return;
        if (session == null || !session.receive(request, result, data)) super.onActivityResult(request, result, data);
    }
    @Override public void onRequestPermissionsResult(int request, String[] names, int[] results) {
        super.onRequestPermissionsResult(request, names, results);
        if (nearby != null) nearby.permission(request, results);
    }
    @Override protected void onStop() {
        // Visible to other devices only while Home is on the screen. The permission dialog pauses Home but does not stop it.
        if (nearby != null) nearby.stopAll();
        super.onStop();
    }
    @Override protected void onPause() {
        if (search != null) search.hide();
        super.onPause();
    }
    @Override protected void onDestroy() {
        if (search != null) search.close();
        if (session != null) session.close();
        if (pages != null) pages.close();
        super.onDestroy();
    }

    @Override protected String mode(){return "home";}

    @Override protected boolean requiresAccountPreferences(String action, int expected, boolean pc) {
        if (!"finish".equals(action) || expected != 7) return false;
        try {
            JSONObject state = pc ? SetupPlatform.pcSnapshot(this) : SetupPlatform.snapshot(this);
            return state.getInt("stage") == expected && !state.getBoolean("complete") &&
                    state.getBoolean("secure") && "linked".equals(state.getString("account"));
        } catch (Exception unavailable) {
            return true;
        }
    }

    @Override protected void showAccountPreferences(Runnable afterSave) {
        if (preferences == null) preferences = new AccountPreferences(this);
        preferences.open(afterSave);
    }
}
