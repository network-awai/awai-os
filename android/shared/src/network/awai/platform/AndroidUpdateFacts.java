package network.awai.platform;

import android.content.pm.PackageInfo;
import android.content.pm.Signature;

import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.TreeSet;

import org.json.JSONArray;
import org.json.JSONObject;

/** Android package information used by the common update policy. */
public final class AndroidUpdateFacts {
    private AndroidUpdateFacts() {}

    public static String signer(PackageInfo info) throws GeneralSecurityException {
        if (info.signingInfo == null || info.signingInfo.hasMultipleSigners()) return null;
        Signature[] signers = info.signingInfo.getApkContentsSigners();
        return signers != null && signers.length == 1 ? Integrity.sha256(signers[0].toByteArray()) : null;
    }

    public static Set<String> permissions(PackageInfo info) {
        return info.requestedPermissions == null ? Collections.emptySet() : new HashSet<>(Arrays.asList(info.requestedPermissions));
    }

    /** An online APK needs a signed declaration of its external operations. */
    public static Set<String> operations(JSONObject entry, PackageInfo info) throws Exception {
        if (!permissions(info).contains("android.permission.INTERNET")) return Collections.emptySet();
        JSONArray operations = entry.optJSONArray("operations");
        if (operations == null || operations.length() > 64) return null;
        Set<String> result = new TreeSet<>();
        for (int index = 0; index < operations.length(); index++) {
            Object value = operations.get(index);
            if (!(value instanceof String) || ((String) value).length() > 256
                    || !((String) value).matches("[\\x21-\\x7e]+"))
                return null;
            result.add((String) value);
        }
        return result;
    }
}
