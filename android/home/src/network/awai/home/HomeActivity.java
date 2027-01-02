package network.awai.home;

import network.awai.platform.AccountGate;
import network.awai.platform.LaunchRule;
import network.awai.platform.Strings;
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
    @Override protected void explainClosedApp(String id, LaunchRule.Outcome why, Runnable retry) { explainClosedApp(id, why, retry, () -> {}); }
    /** Runs {@code retry} when a fresh read of the age group opens the app after all, else {@code closed} and a dialog. */
    void explainClosedApp(String id, LaunchRule.Outcome why, Runnable retry, Runnable closed) {
        if (why == LaunchRule.Outcome.DECLARE_AGE && LaunchAge.unread(this)) {
            Runnable slow = () -> message(Strings.get(this, ClosedApp.READING));
            web.postDelayed(slow, 700);
            LaunchAge.read(this, () -> runOnUiThread(() -> {
                web.removeCallbacks(slow);
                if (isFinishing() || isDestroyed()) return;
                LaunchRule.Outcome now = AccountGate.launch(this, id);
                if (now == LaunchRule.Outcome.OPEN) { retry.run(); return; }
                closed.run();
                ClosedApp.show(this, id, now, retry, this::declareAge);
            }));
            return;
        }
        closed.run();
        ClosedApp.show(this, id, why, retry, this::declareAge);
    }
    private void declareAge() {
        if (LaunchAge.settled(this)) { showAccountPreferences(null); return; }
        // A refresh first: it notices a link that has just ended. The page has the account step of the setup; after it links, Home asks for the age group.
        web.evaluateJavascript("window.awaiRefresh?.();window.awaiLinkAccount?.()", opened -> {
            if (!"true".equals(opened) && !isFinishing()) showAccountPreferences(null);
        });
    }
    /** Says once that the link of the account ended by time. Apps with a saved age group go on; the person links again for the Store. */
    private void tellLinkEnded() {
        android.content.SharedPreferences told = getSharedPreferences("link-ended-notice", 0);
        if (isFinishing() || isDestroyed()) return;
        if (LaunchAge.settled(this)) {
            if (!LaunchAge.unread(this)) told.edit().clear().apply(); // a failed read says nothing about the link
            return;
        }
        if (!LaunchAge.ended(this) || LaunchAge.unread(this) || LaunchAge.now(this) == LaunchRule.Declared.NONE || told.getBoolean("told", false)) return;
        told.edit().putBoolean("told", true).apply();
        new android.app.AlertDialog.Builder(this).setTitle(Strings.get(this, "home_link_ended_title")).setMessage(Strings.get(this, "home_link_ended"))
                .setNegativeButton(Strings.get(this, "home_closed_close"), null)
                // A refresh first, so that the page has noticed the end too and has the account step.
                .setPositiveButton(Strings.get(this, "home_closed_link_step"), (d, w) -> web.evaluateJavascript("window.awaiRefresh?.();window.awaiLinkAccount?.()", null)).show();
    }
    /** A PC runs for weeks without loading this page again, so Home looks each time it comes to the front. */
    private void lookAtLink() {
        if (!LaunchAge.settled(this)) tellLinkEnded();
        // Linked again after the notice: the next end is said too. Only a read can tell a new link from an old one.
        else if (getSharedPreferences("link-ended-notice", 0).getBoolean("told", false)) LaunchAge.read(this, () -> runOnUiThread(this::tellLinkEnded));
    }
    @Override protected void attachSessionInterface(android.webkit.WebView view) {
        LaunchAge.read(this, () -> runOnUiThread(this::tellLinkEnded));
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
    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) UnlockedActivity.atFront(this);
        if (focused) lookAtLink();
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
