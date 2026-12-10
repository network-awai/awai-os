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
    private boolean bindRegistered;
    private boolean connected;
    private boolean closed;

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
        if (closed || !verifySnapshot(snapshot)) {
            invalidateLocked();
            return false;
        }
        preBindSnapshot = snapshot;
        connectedSnapshot = null;
        connected = false;
        return true;
    }

    /**
     * Marks that a ServiceConnection registration with Android ActivityManager (bindService) has
     * been initiated. Kept strictly separate from active connected state so disconnect/death/null
     * binding never suppresses the eventual unbindService() call in close().
     */
    public synchronized boolean markBindInitiated() {
        if (closed || bindRegistered) {
            return false;
        }
        bindRegistered = true;
        return true;
    }

    public synchronized boolean verifyOnConnect(
            String connectedPackage, String connectedClass, BrokerIdentitySnapshot onConnectSnapshot) {
        if (closed
                || connectedPackage == null || connectedClass == null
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
        connected = true;
        return true;
    }

    public synchronized boolean verifyConnectedUnchanged(BrokerIdentitySnapshot currentSnapshot) {
        if (closed || !connected || connectedSnapshot == null) {
            return false;
        }
        if (!verifySnapshot(currentSnapshot) || !connectedSnapshot.sameInstalledInstance(currentSnapshot)) {
            invalidateLocked();
            return false;
        }
        return true;
    }

    /**
     * Transitions the active Binder connection to disconnected and bumps invalidationEpoch WITHOUT
     * clearing bindRegistered so close() still invokes unbindService() exactly once.
     */
    public synchronized void markDisconnected() {
        invalidateLocked();
    }

    public synchronized void invalidate() {
        invalidateLocked();
    }

    /**
     * Atomically consumes the bind registration flag so unbindService() runs strictly once.
     */
    public synchronized boolean consumePendingUnbind() {
        if (!bindRegistered) {
            return false;
        }
        bindRegistered = false;
        return true;
    }

    /**
     * Closes the client handle, invalidates active connected state, and returns true strictly once
     * if a bindService() registration still requires unbindService().
     */
    public synchronized boolean closeAndConsumeUnbind() {
        closed = true;
        invalidateLocked();
        if (!bindRegistered) {
            return false;
        }
        bindRegistered = false;
        return true;
    }

    private void invalidateLocked() {
        preBindSnapshot = null;
        connectedSnapshot = null;
        connected = false;
        invalidationEpoch++;
    }

    public synchronized boolean isBindRegistered() {
        return bindRegistered;
    }

    public synchronized boolean isConnected() {
        return connected && !closed && connectedSnapshot != null;
    }

    public synchronized boolean isClosed() {
        return closed;
    }

    public synchronized BrokerIdentitySnapshot getConnectedSnapshot() {
        return connectedSnapshot;
    }

    public synchronized long getInvalidationEpoch() {
        return invalidationEpoch;
    }
}
