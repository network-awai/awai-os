package network.awai.inference.broker.android;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.Process;
import android.os.UserHandle;
import java.util.Objects;
import network.awai.inference.broker.CallerIdentity;
import network.awai.inference.broker.CallerIdentityResolver;
import network.awai.inference.broker.CallerVerifier;
import network.awai.inference.broker.SigningCertValidator;

/**
 * OS-attested Android caller verifier backed strictly by Binder.getCallingUid(), same-user
 * PackageManager.getPackagesForUid(), and SigningInfo.getApkContentsSigners() (AWAI-4309
 * independent-signer addendum 463ffb14).
 *
 * Security invariants:
 * - Never depends on PackageManager.checkSignatures() same-signer equality.
 * - Rejects cross-user UIDs, unresolvable UIDs, and shared UIDs (packages.length != 1).
 * - Inspects ONLY current APK contents signers (SigningInfo.getApkContentsSigners()), strictly
 *   rejecting multi-signer APKs and NEVER accepting past certificates from
 *   getSigningCertificateHistory().
 * - Never reads /data/local/tmp or any world-writable discovery file.
 */
public final class AndroidCallerVerifier implements CallerVerifier {
    private final CallerIdentityResolver resolver;

    public AndroidCallerVerifier(Context context) {
        final PackageManager pm = Objects.requireNonNull(context, "context").getPackageManager();
        final UserHandle myUser = Process.myUserHandle();
        this.resolver = new CallerIdentityResolver(new CallerIdentityResolver.PlatformLookup() {
            @Override
            public boolean isSameAndroidUser(int callingUid) {
                UserHandle callerUser = UserHandle.getUserHandleForUid(callingUid);
                return myUser.equals(callerUser);
            }

            @Override
            public String[] getPackagesForUid(int callingUid) {
                return pm.getPackagesForUid(callingUid);
            }

            @Override
            public CallerIdentityResolver.CurrentSigners getCurrentApkSigners(String packageName) {
                try {
                    PackageInfo info = pm.getPackageInfo(
                            packageName, PackageManager.GET_SIGNING_CERTIFICATES);
                    if (info == null || info.signingInfo == null) {
                        return null;
                    }
                    SigningInfo signingInfo = info.signingInfo;
                    Signature[] raw = signingInfo.getApkContentsSigners();
                    byte[][] certBytes = null;
                    if (raw != null) {
                        certBytes = new byte[raw.length][];
                        for (int i = 0; i < raw.length; i++) {
                            certBytes[i] = raw[i] == null ? null : raw[i].toByteArray();
                        }
                    }
                    return new CallerIdentityResolver.CurrentSigners(
                            signingInfo.hasMultipleSigners(), certBytes);
                } catch (PackageManager.NameNotFoundException | SecurityException e) {
                    return null;
                }
            }
        });
    }

    @Override
    public CallerIdentity verifyCallingUid(int callingUid, String declaredPackageHint) {
        return resolver.verifyCallingUid(callingUid, declaredPackageHint);
    }

    public static String sha256Hex(byte[] bytes) {
        return SigningCertValidator.sha256Hex(bytes);
    }
}
