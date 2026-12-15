package network.awai.platform;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Offline Ed25519 + SHA-256 + CRL entitlement verifier for Itonami Store (ADR-0016 / AWAI-3729).
 *
 * <p>Pure JDK / Android API 33+ standard crypto with zero external dependencies and fail-closed
 * semantics: unpinned keys, payload digest mismatches, invalid Ed25519 signatures, expired
 * timestamps, CRL revocations, and app/device binding mismatches are all refused.
 */
public final class StoreEntitlementVerifier {
    public static final class EntitlementRecord {
        public final String entitlementId;
        public final String orderId;
        public final String skuId;
        public final String appId;
        public final String buyerDid;
        public final String deviceBindingHash;
        public final String keyId;
        public final String publicKeySpkiB64;
        public final String issuedAt;
        public final String expiresAt;
        public final long crlEpoch;
        public final boolean revoked;
        public final String payloadSha256;
        public final String ed25519SignatureB64;

        public EntitlementRecord(
                String entitlementId,
                String orderId,
                String skuId,
                String appId,
                String buyerDid,
                String deviceBindingHash,
                String keyId,
                String publicKeySpkiB64,
                String issuedAt,
                String expiresAt,
                long crlEpoch,
                boolean revoked,
                String payloadSha256,
                String ed25519SignatureB64) {
            this.entitlementId = entitlementId;
            this.orderId = orderId;
            this.skuId = skuId;
            this.appId = appId;
            this.buyerDid = buyerDid;
            this.deviceBindingHash = deviceBindingHash;
            this.keyId = keyId;
            this.publicKeySpkiB64 = publicKeySpkiB64;
            this.issuedAt = issuedAt;
            this.expiresAt = expiresAt;
            this.crlEpoch = crlEpoch;
            this.revoked = revoked;
            this.payloadSha256 = payloadSha256;
            this.ed25519SignatureB64 = ed25519SignatureB64;
        }
    }

    public static final class VerificationResult {
        public final boolean valid;
        public final List<String> reasons;
        public final String computedPayloadSha256;

        public VerificationResult(boolean valid, List<String> reasons, String computedPayloadSha256) {
            this.valid = valid;
            this.reasons = Collections.unmodifiableList(reasons);
            this.computedPayloadSha256 = computedPayloadSha256;
        }
    }

    public static String canonicalPayloadJson(EntitlementRecord r) {
        return "{"
                + "\"appId\":" + jsonString(r.appId) + ","
                + "\"buyerDid\":" + jsonString(r.buyerDid) + ","
                + "\"crlEpoch\":" + r.crlEpoch + ","
                + "\"deviceBindingHash\":" + jsonString(r.deviceBindingHash) + ","
                + "\"entitlementId\":" + jsonString(r.entitlementId) + ","
                + "\"expiresAt\":" + jsonString(r.expiresAt) + ","
                + "\"issuedAt\":" + jsonString(r.issuedAt) + ","
                + "\"keyId\":" + jsonString(r.keyId) + ","
                + "\"orderId\":" + jsonString(r.orderId) + ","
                + "\"skuId\":" + jsonString(r.skuId)
                + "}";
    }

    public static String sha256Prefixed(String text) throws GeneralSecurityException {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder("sha256:");
        for (byte b : digest) {
            sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    public static VerificationResult verifyOffline(
            EntitlementRecord record,
            Map<String, String> pinnedKeysById,
            Set<String> revokedEntitlementIds,
            Set<String> revokedKeyIds,
            String expectedAppId,
            String expectedDeviceBindingHash,
            Instant now) {
        List<String> reasons = new ArrayList<>();
        String canonical = canonicalPayloadJson(record);
        String computedSha = "";
        try {
            computedSha = sha256Prefixed(canonical);
            if (!computedSha.equals(record.payloadSha256)) {
                reasons.add("payload-sha256-mismatch");
            }
        } catch (GeneralSecurityException e) {
            reasons.add("sha256-exception");
        }

        String pinnedSpkiB64 = pinnedKeysById == null ? null : pinnedKeysById.get(record.keyId);
        if (pinnedSpkiB64 == null || pinnedSpkiB64.isEmpty()) {
            reasons.add("unpinned-key:" + record.keyId);
        } else if (!pinnedSpkiB64.equals(record.publicKeySpkiB64)) {
            reasons.add("key-mismatch:" + record.keyId);
        } else {
            try {
                byte[] spkiDer = Base64.getDecoder().decode(pinnedSpkiB64);
                PublicKey pub = KeyFactory.getInstance("Ed25519").generatePublic(new X509EncodedKeySpec(spkiDer));
                Signature verifier = Signature.getInstance("Ed25519");
                verifier.initVerify(pub);
                verifier.update(canonical.getBytes(StandardCharsets.UTF_8));
                byte[] sigBytes = Base64.getDecoder().decode(record.ed25519SignatureB64);
                if (!verifier.verify(sigBytes)) {
                    reasons.add("ed25519-signature-invalid");
                }
            } catch (Exception e) {
                reasons.add("ed25519-verify-exception");
            }
        }

        if (record.revoked) {
            reasons.add("entitlement-flagged-revoked");
        }
        if (revokedEntitlementIds != null && revokedEntitlementIds.contains(record.entitlementId)) {
            reasons.add("crl-entitlement-revoked");
        }
        if (revokedKeyIds != null && revokedKeyIds.contains(record.keyId)) {
            reasons.add("crl-key-revoked");
        }

        try {
            Instant issued = Instant.parse(record.issuedAt);
            Instant expires = Instant.parse(record.expiresAt);
            if (now.isAfter(expires)) {
                reasons.add("entitlement-expired");
            }
            if (now.isBefore(issued.minusSeconds(60))) {
                reasons.add("entitlement-not-yet-valid");
            }
        } catch (Exception e) {
            reasons.add("invalid-timestamp");
        }

        if (expectedAppId != null && !expectedAppId.equals(record.appId)) {
            reasons.add("app-id-mismatch");
        }
        if (expectedDeviceBindingHash != null && !expectedDeviceBindingHash.equals(record.deviceBindingHash)) {
            reasons.add("device-binding-mismatch");
        }

        return new VerificationResult(reasons.isEmpty(), reasons, computedSha);
    }

    private static String jsonString(String s) {
        if (s == null) return "null";
        StringBuilder out = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\' || c == '"') {
                out.append('\\').append(c);
            } else if (c == '\n') {
                out.append("\\n");
            } else if (c == '\r') {
                out.append("\\r");
            } else if (c == '\t') {
                out.append("\\t");
            } else {
                out.append(c);
            }
        }
        out.append("\"");
        return out.toString();
    }

    private StoreEntitlementVerifier() {}
}
