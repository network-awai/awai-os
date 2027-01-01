package network.awai.platform;

import android.content.Context;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The youngest age each app is for, as the owner approved it (AWAI-181, AWAI-4261). One row binds a package to the
 * certificate of its publisher, not to a version, so an update of an app needs no new Home. A row without an approval, an
 * app without a row and an app of another publisher are "not approved".
 *
 * <p>The table is {@code android/home/reviewed-age-classes.json}; Home carries it as {@link #ASSET}, under Home's signature.
 * age_classes.py copies what is read here and turns the link to each approval into yes or no.
 */
public final class AgeClasses {
    public static final String ASSET = "age-classes.json";
    public static final String SCHEMA = "awai.android.age-classes.v1";
    private static final int MAX_BYTES = 131072;
    private final Map<String, Integer> approved;

    private AgeClasses(Map<String, Integer> approved) { this.approved = approved; }

    /** The table of this package. A table that is missing or malformed throws: then nothing is approved. */
    public static AgeClasses load(Context context) throws Exception {
        return parse(new String(Integrity.read(context.getAssets().open(ASSET), MAX_BYTES), StandardCharsets.UTF_8));
    }

    static AgeClasses parse(String text) throws Exception {
        JSONObject table = new JSONObject(text);
        if (!SCHEMA.equals(table.getString("schema"))) throw new SecurityException("age-classes");
        Map<String, Integer> approved = new HashMap<>(), seen = new HashMap<>();
        JSONArray rows = table.getJSONArray("classes");
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            String id = row.getString("package"), signer = row.getString("signerSha256");
            int minimum = minimumAge(row.getString("minimum"));
            // Only a class for every region can be approved: this release has no evidence of where a person is.
            if (!id.matches("[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+") || !signer.matches("[0-9a-f]{64}") || minimum < 0
                    || !"neutral".equals(row.getString("region")) || seen.put(key(id, signer), minimum) != null)
                throw new SecurityException("age-classes");
            if (row.getBoolean("approved")) approved.put(key(id, signer), minimum);
        }
        return new AgeClasses(Collections.unmodifiableMap(approved));
    }

    /** The lowest age of a class: under-13 (all ages) 0, 13-17 13, 18-plus 18. Anything else is -1. */
    public static int minimumAge(String code) {
        if ("under-13".equals(code)) return 0;
        if ("13-17".equals(code)) return 13;
        if ("18-plus".equals(code)) return 18;
        return -1;
    }

    /** The approved lowest age for this app of this publisher, or -1 when the owner did not approve one. */
    public int approvedMinimum(String id, String signerSha256) {
        Integer minimum = id == null || signerSha256 == null ? null : approved.get(key(id, signerSha256));
        return minimum == null ? -1 : minimum;
    }

    /** Whether the owner approved this app of this publisher for a person of at least this age. */
    public boolean allows(String id, String signerSha256, int age) {
        int minimum = approvedMinimum(id, signerSha256);
        return minimum >= 0 && age >= minimum;
    }

    private static String key(String id, String signer) { return id + "/" + signer; }
}
