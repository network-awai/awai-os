package network.awai.inference.broker;

import java.util.Locale;
import java.util.Objects;

/**
 * OS-attested caller identity resolved strictly from Binder.getCallingUid() and Android
 * PackageManager signing certificates. Never constructed from untrusted request metadata.
 */
public final class CallerIdentity {
    private final int uid;
    private final String packageName;
    private final String signingCertSha256;

    public CallerIdentity(int uid, String packageName, String signingCertSha256) {
        if (uid < 0) {
            throw new IllegalArgumentException("uid must be non-negative");
        }
        this.uid = uid;
        this.packageName = Objects.requireNonNull(packageName, "packageName").trim();
        this.signingCertSha256 = Objects.requireNonNull(signingCertSha256, "signingCertSha256")
                .trim()
                .toLowerCase(Locale.ROOT);
        if (this.packageName.isEmpty()) {
            throw new IllegalArgumentException("packageName must not be empty");
        }
        if (!isSha256Hex(this.signingCertSha256)) {
            throw new IllegalArgumentException("signingCertSha256 must be 64 lowercase hex chars");
        }
    }

    public int getUid() {
        return uid;
    }

    public String getPackageName() {
        return packageName;
    }

    public String getSigningCertSha256() {
        return signingCertSha256;
    }

    public static boolean isSha256Hex(String value) {
        if (value == null || value.length() != 64) {
            return false;
        }
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            boolean hex = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
            if (!hex) {
                return false;
            }
        }
        return true;
    }

    @Override
    public String toString() {
        return "CallerIdentity{uid=" + uid + ", packageName='" + packageName + "'}";
    }
}
