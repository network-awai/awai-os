package network.awai.inference.broker;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/**
 * Pure-Java validator for Android APK current signing certificates (AWAI-4309 independent-signer
 * addendum 463ffb14).
 *
 * Security invariants:
 * - Strictly inspects ONLY the current APK contents signers (SigningInfo.getApkContentsSigners()
 *   on API 28+), NEVER historical rotated certificates (getSigningCertificateHistory()).
 * - Fails closed on multi-signer APKs (hasMultipleSigners == true or signers.length != 1).
 * - Fails closed on null, empty, or placeholder digests.
 */
public final class SigningCertValidator {
    private SigningCertValidator() {
    }

    /**
     * Validates that an APK has exactly one current contents signer and returns its normalized
     * lowercase 64-hex SHA-256 digest, or null fail-closed on any violation.
     */
    public static String extractSingleCurrentSignerSha256(
            boolean hasMultipleSigners, byte[][] apkContentsSigners) {
        if (hasMultipleSigners) {
            return null;
        }
        if (apkContentsSigners == null || apkContentsSigners.length != 1) {
            return null;
        }
        byte[] currentCert = apkContentsSigners[0];
        if (currentCert == null || currentCert.length == 0) {
            return null;
        }
        String sha256 = sha256Hex(currentCert);
        if (!CallerIdentity.isSha256Hex(sha256) || SignerPinConfig.isPlaceholderPin(sha256)) {
            return null;
        }
        return sha256;
    }

    public static String sha256Hex(byte[] bytes) {
        if (bytes == null || bytes.length == 0) {
            return null;
        }
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(bytes);
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                int v = b & 0xff;
                if (v < 0x10) {
                    sb.append('0');
                }
                sb.append(Integer.toHexString(v));
            }
            return sb.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }
}
