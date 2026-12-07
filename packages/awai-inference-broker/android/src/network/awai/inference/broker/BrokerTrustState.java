package network.awai.inference.broker;

import java.util.Objects;

/**
 * Pure-Java client-side mutual-authentication and connection-invalidation state machine for
 * binding to the independently signed Awai Inference Broker (AWAI-4309 addendum 463ffb14).
 *
 * Security invariants:
 * - Enforces explicit fixed Broker package and fixed service/activity class names (zero implicit
 *   intent resolution).
 * - Verifies Broker current APK signer SHA-256 pin BOTH pre-bind AND on-connect.
 * - Rejects same-cert equality assumptions; requires exact expected Broker pin match.
 * - Detects Broker package updates/reinstalls/resigning via (uid, longVersionCode, currentSignerSha256)
 *   and invalidates cached connection + bumps a monotonic epoch for consent invalidation.
 */
public final class BrokerTrustState {
    public static final class BrokerIdentitySnapshot {
        private final String packageName;
        private final int uid;
        private final long longVersionCode;
        private final String currentSignerSha256;
        private final boolean enabled;
        private final boolean componentVerified;

        public BrokerIdentitySnapshot(
                String packageName,
                int uid,
                long longVersionCode,
                String currentSignerSha256,
                boolean enabled,
                boolean componentVerified) {
            this.packageName = packageName == null ? "" : packageName.trim();
            this.uid = uid;
            this.longVersionCode = longVersionCode;
            this.currentSignerSha256 = SignerPinConfig.normalizeSha256(currentSignerSha256);
            this.enabled = enabled;
            this.componentVerified = componentVerified;
        }

        public String getPackageName() {
            return packageName;
        }

        public int getUid() {
            return uid;
        }

        public long getLongVersionCode() {
            return longVersionCode;
        }

        public String getCurrentSignerSha256() {
            return currentSignerSha256;
        }

        public boolean isEnabled() {
            return enabled;
        }

        public boolean isComponentVerified() {
            return componentVerified;
        }

        public boolean sameInstalledInstance(BrokerIdentitySnapshot other) {
            if (other == null) {
                return false;
            }
            return packageName.equals(other.packageName)
                    && uid == other.uid
                    && longVersionCode == other.longVersionCode
                    && currentSignerSha256.equals(other.currentSignerSha256);
        }
    }

    private final SignerPinConfig.BuildProfile buildProfile;
    private final String expectedBrokerSignerSha256;
    private final String expectedBrokerPackage;
    private final String expectedServiceClass;

    private BrokerIdentitySnapshot preBindSnapshot;
    private BrokerIdentitySnapshot connectedSnapshot;
    private long invalidationEpoch;

    public BrokerTrustState(
            SignerPinConfig.BuildProfile buildProfile,
            String expectedBrokerSignerSha256,
            String expectedBrokerPackage,
            String expectedServiceClass) {
        this.buildProfile = buildProfile == null ? SignerPinConfig.BuildProfile.RELEASE : buildProfile;
        this.expectedBrokerSignerSha256 = SignerPinConfig.normalizeSha256(expectedBrokerSignerSha256);
        this.expectedBrokerPackage = Objects.requireNonNull(expectedBrokerPackage, "expectedBrokerPackage").trim();
        this.expectedServiceClass = Objects.requireNonNull(expectedServiceClass, "expectedServiceClass").trim();
    }

    public boolean verifySnapshot(BrokerIdentitySnapshot observed) {
        if (observed == null || !observed.isEnabled() || !observed.isComponentVerified()) {
            return false;
        }
        if (!expectedBrokerPackage.equals(observed.getPackageName())) {
            return false;
        }
        if (observed.getUid() < 0 || observed.getLongVersionCode() < 0) {
            return false;
        }
        return SignerPinConfig.isValidBrokerSignerPin(
                buildProfile, expectedBrokerSignerSha256, observed.getCurrentSignerSha256());
    }

    public synchronized boolean recordPreBind(BrokerIdentitySnapshot snapshot) {
        if (!verifySnapshot(snapshot)) {
            preBindSnapshot = null;
            connectedSnapshot = null;
            invalidationEpoch++;
            return false;
        }
        preBindSnapshot = snapshot;
        connectedSnapshot = null;
        return true;
    }

    public synchronized boolean verifyOnConnect(
            String connectedPackage, String connectedClass, BrokerIdentitySnapshot onConnectSnapshot) {
        if (connectedPackage == null || connectedClass == null
                || !expectedBrokerPackage.equals(connectedPackage)
                || !expectedServiceClass.equals(connectedClass)) {
            invalidateLocked();
            return false;
        }
        if (preBindSnapshot == null || !verifySnapshot(onConnectSnapshot)) {
            invalidateLocked();
            return false;
        }
        if (!preBindSnapshot.sameInstalledInstance(onConnectSnapshot)) {
            invalidateLocked();
            return false;
        }
        connectedSnapshot = onConnectSnapshot;
        return true;
    }

    public synchronized boolean verifyConnectedUnchanged(BrokerIdentitySnapshot currentSnapshot) {
        if (connectedSnapshot == null) {
            return false;
        }
        if (!verifySnapshot(currentSnapshot) || !connectedSnapshot.sameInstalledInstance(currentSnapshot)) {
            invalidateLocked();
            return false;
        }
        return true;
    }

    public synchronized void invalidate() {
        invalidateLocked();
    }

    private void invalidateLocked() {
        preBindSnapshot = null;
        connectedSnapshot = null;
        invalidationEpoch++;
    }

    public synchronized BrokerIdentitySnapshot getConnectedSnapshot() {
        return connectedSnapshot;
    }

    public synchronized long getInvalidationEpoch() {
        return invalidationEpoch;
    }
}
