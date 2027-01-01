package android.content.pm;

public class PackageInfo {
    public String packageName;
    public String[] requestedPermissions;
    public ApplicationInfo applicationInfo = new ApplicationInfo();
    public SigningInfo signingInfo;
    public long version;

    public long getLongVersionCode() { return version; }
}
