package android.content.pm;

import java.util.HashMap;
import java.util.Map;

public class PackageManager {
    public static final int GET_PERMISSIONS = 1, GET_SIGNING_CERTIFICATES = 2;
    public static class NameNotFoundException extends Exception {}
    public final Map<String, PackageInfo> installed = new HashMap<>();

    public PackageInfo getPackageInfo(String name, int flags) throws NameNotFoundException {
        PackageInfo found = installed.get(name);
        if (found == null) throw new NameNotFoundException();
        return found;
    }

    public ApplicationInfo getApplicationInfo(String name, int flags) throws NameNotFoundException {
        return getPackageInfo(name, flags).applicationInfo;
    }
}
