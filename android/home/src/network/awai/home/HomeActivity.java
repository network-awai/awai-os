package network.awai.home;

import org.json.JSONObject;

public final class HomeActivity extends network.awai.platform.HostActivity {
    private AccountPreferences preferences;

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
