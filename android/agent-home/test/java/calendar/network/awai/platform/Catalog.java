package network.awai.platform;

import android.os.Bundle;
import org.json.JSONObject;

/** Only what AccountGate asks of it. */
public class Catalog {
    public static String assetFor(String id) { return id; }
    public static int maxApkBytes(String id) { return 1024; }
    public JSONObject app(String id) { return null; }
    public JSONObject artifact(String id) { return null; }
    public boolean matchesBundledCalendar(JSONObject app) { return false; }
    public void putEvidence(Bundle target) {}
}
