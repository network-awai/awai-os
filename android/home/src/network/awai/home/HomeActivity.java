package network.awai.home;

import org.json.JSONObject;

public final class HomeActivity extends network.awai.platform.HostActivity {
    private AccountPreferences preferences;
    private SessionBridge session;
    private AppPages pages;
    @Override protected void attachSessionInterface(android.webkit.WebView view) {
        session = new SessionBridge(this, view);
        view.addJavascriptInterface(session, "AwaiSession");
        pages = new AppPages(this, view, ORIGIN + "/awai/index.html");
        view.addJavascriptInterface(pages, "AwaiAppPages");
        view.addJavascriptInterface(new SessionVault(this), "AwaiHomeVault");
    }
    @Override protected void onActivityResult(int request, int result, android.content.Intent data) {
        if (session == null || !session.receive(request, result, data)) super.onActivityResult(request, result, data);
    }
    @Override protected void onDestroy() {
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
