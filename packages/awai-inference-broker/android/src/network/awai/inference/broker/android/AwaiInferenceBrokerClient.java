package network.awai.inference.broker.android;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.IBinder;
import android.os.RemoteException;
import java.util.Objects;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import network.awai.inference.broker.BrokerTrustState;
import network.awai.inference.broker.IAwaiInferenceBroker;
import network.awai.inference.broker.InferenceErrorCode;
import network.awai.inference.broker.InferenceOperation;
import network.awai.inference.broker.InferenceRequest;
import network.awai.inference.broker.InferenceResponse;
import network.awai.inference.broker.SignerPinConfig;
import network.awai.inference.broker.SigningCertValidator;

/**
 * Android Binder client helper for Awai apps (e.g. Murakumo, Itonami) talking to the independently
 * signed in-VM AwaiInferenceBrokerService (AWAI-4309 addendum 463ffb14).
 *
 * Security invariants:
 * - Requires ZERO android.permission.INTERNET on client apps.
 * - Does NOT require same-signer PackageManager.checkSignatures() equality or signature-only
 *   manifest permissions between client and broker.
 * - Binds strictly to the explicit fixed Broker package and fixed ComponentName (no implicit
 *   intent resolution).
 * - Verifies Broker current APK signer SHA-256 (SigningInfo.getApkContentsSigners() ONLY,
 *   rejecting multi-signer and past-cert-only matches) BOTH pre-bind AND on-connect.
 * - Tracks (uid, longVersionCode, currentSignerSha256) and immediately invalidates cached
 *   connection & notifies callers on service disconnect, binding death, null binding, or
 *   Broker package update/change.
 * - Never falls back to host loopback HTTP or cloud endpoints when unbound/unavailable.
 */
public final class AwaiInferenceBrokerClient implements AutoCloseable {
    public static final String ACTION_BIND = "network.awai.inference.broker.ACTION_BIND";
    public static final String ACTION_REQUEST_CONSENT = "network.awai.inference.broker.ACTION_REQUEST_CONSENT";
    public static final String BROKER_PACKAGE = "network.awai.inference.broker";
    public static final String BROKER_SERVICE_CLASS =
            "network.awai.inference.broker.android.AwaiInferenceBrokerService";
    public static final String BROKER_CONSENT_ACTIVITY_CLASS =
            "network.awai.inference.broker.android.AwaiInferenceConsentActivity";
    public static final ComponentName BROKER_SERVICE_COMPONENT =
            new ComponentName(BROKER_PACKAGE, BROKER_SERVICE_CLASS);
    public static final ComponentName BROKER_CONSENT_COMPONENT =
            new ComponentName(BROKER_PACKAGE, BROKER_CONSENT_ACTIVITY_CLASS);

    private final Context appContext;
    private final BrokerTrustState trustState;
    private final AtomicReference<IAwaiInferenceBroker> remote = new AtomicReference<>();
    private final CountDownLatch connectedLatch = new CountDownLatch(1);
    private volatile Runnable disconnectedListener;

    private final ServiceConnection connection = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder service) {
            if (name == null || service == null) {
                remote.set(null);
                trustState.markDisconnected();
                unbindIfRegisteredQuietly();
                connectedLatch.countDown();
                notifyDisconnected();
                return;
            }
            BrokerTrustState.BrokerIdentitySnapshot onConnectSnapshot =
                    queryBrokerSnapshot(BROKER_SERVICE_COMPONENT, false);
            if (!trustState.verifyOnConnect(
                    name.getPackageName(), name.getClassName(), onConnectSnapshot)) {
                remote.set(null);
                unbindIfRegisteredQuietly();
                connectedLatch.countDown();
                notifyDisconnected();
                return;
            }
            remote.set(IAwaiInferenceBroker.Stub.asInterface(service));
            if (!trustState.isConnected()) {
                remote.set(null);
                unbindIfRegisteredQuietly();
            }
            connectedLatch.countDown();
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            markDisconnected();
        }

        @Override
        public void onBindingDied(ComponentName name) {
            markDisconnected();
        }

        @Override
        public void onNullBinding(ComponentName name) {
            remote.set(null);
            trustState.markDisconnected();
            connectedLatch.countDown();
            notifyDisconnected();
        }
    };

    public AwaiInferenceBrokerClient(
            Context context,
            SignerPinConfig.BuildProfile buildProfile,
            String expectedBrokerSignerSha256) {
        this.appContext = Objects.requireNonNull(context, "context").getApplicationContext();
        this.trustState = new BrokerTrustState(
                buildProfile,
                expectedBrokerSignerSha256,
                BROKER_PACKAGE,
                BROKER_SERVICE_CLASS);
    }

    /**
     * Registers a callback invoked immediately when the Binder service disconnects, dies, fails
     * verification on-connect/update, or raises RemoteException so callers invalidate cached
     * connection, GPU status, and consent state without stale claims.
     */
    public void setOnDisconnectedListener(Runnable listener) {
        this.disconnectedListener = listener;
    }

    private void markDisconnected() {
        remote.set(null);
        trustState.markDisconnected();
        notifyDisconnected();
    }

    private void notifyDisconnected() {
        Runnable listener = disconnectedListener;
        if (listener != null) {
            listener.run();
        }
    }

    private void unbindIfRegisteredQuietly() {
        if (trustState.consumePendingUnbind()) {
            unbindQuietly();
        }
    }

    private void unbindQuietly() {
        try {
            appContext.unbindService(connection);
        } catch (IllegalArgumentException | SecurityException ignored) {
            // Already unbound or rejected before bind completed.
        }
    }

    /**
     * Queries PackageManager explicitly for the fixed Broker package and fixed ComponentName
     * (zero implicit intent resolution) and extracts ONLY the single current APK contents signer.
     */
    private BrokerTrustState.BrokerIdentitySnapshot queryBrokerSnapshot(
            ComponentName fixedComponent, boolean isActivity) {
        try {
            PackageManager pm = appContext.getPackageManager();
            PackageInfo pkgInfo = pm.getPackageInfo(
                    BROKER_PACKAGE, PackageManager.GET_SIGNING_CERTIFICATES);
            if (pkgInfo == null || pkgInfo.applicationInfo == null) {
                return null;
            }
            boolean pkgEnabled = pkgInfo.applicationInfo.enabled;
            boolean componentOk = false;
            if (isActivity) {
                ActivityInfo ai = pm.getActivityInfo(fixedComponent, 0);
                componentOk = ai != null
                        && BROKER_PACKAGE.equals(ai.packageName)
                        && fixedComponent.getClassName().equals(ai.name)
                        && ai.enabled
                        && ai.exported;
            } else {
                ServiceInfo si = pm.getServiceInfo(fixedComponent, 0);
                componentOk = si != null
                        && BROKER_PACKAGE.equals(si.packageName)
                        && fixedComponent.getClassName().equals(si.name)
                        && si.enabled
                        && si.exported;
            }
            String currentSignerSha256 = resolveSingleCurrentSignerSha256(pkgInfo.signingInfo);
            if (currentSignerSha256 == null) {
                return null;
            }
            return new BrokerTrustState.BrokerIdentitySnapshot(
                    pkgInfo.packageName,
                    pkgInfo.applicationInfo.uid,
                    pkgInfo.getLongVersionCode(),
                    currentSignerSha256,
                    pkgEnabled,
                    componentOk);
        } catch (PackageManager.NameNotFoundException | SecurityException e) {
            return null;
        }
    }

    private static String resolveSingleCurrentSignerSha256(SigningInfo signingInfo) {
        if (signingInfo == null) {
            return null;
        }
        Signature[] raw = signingInfo.getApkContentsSigners();
        byte[][] certBytes = null;
        if (raw != null) {
            certBytes = new byte[raw.length][];
            for (int i = 0; i < raw.length; i++) {
                certBytes[i] = raw[i] == null ? null : raw[i].toByteArray();
            }
        }
        return SigningCertValidator.extractSingleCurrentSignerSha256(
                signingInfo.hasMultipleSigners(), certBytes);
    }

    /**
     * Checks that the fixed Broker package is installed, enabled, exports the exact fixed
     * AwaiInferenceBrokerService component, and matches the pinned current APK signing
     * certificate SHA-256 (independent of this client's own signing certificate).
     */
    public boolean isBrokerTrustedAndInstalled() {
        BrokerTrustState.BrokerIdentitySnapshot snapshot =
                queryBrokerSnapshot(BROKER_SERVICE_COMPONENT, false);
        return trustState.verifySnapshot(snapshot);
    }

    /**
     * Verifies the currently bound Broker instance still has the exact same installed UID,
     * longVersionCode, and pinned current signing certificate SHA-256 as when bound.
     * Immediately invalidates and unbinds if the Broker package was updated, reinstalled,
     * disabled, or re-signed.
     */
    public boolean verifyConnectedBrokerUnchanged() {
        BrokerTrustState.BrokerIdentitySnapshot current =
                queryBrokerSnapshot(BROKER_SERVICE_COMPONENT, false);
        if (!trustState.verifyConnectedUnchanged(current)) {
            markDisconnected();
            unbindIfRegisteredQuietly();
            return false;
        }
        return true;
    }

    public boolean isBound() {
        IAwaiInferenceBroker svc = remote.get();
        if (!trustState.isConnected() || svc == null) {
            return false;
        }
        IBinder binder = svc.asBinder();
        if (binder == null || !binder.isBinderAlive()) {
            markDisconnected();
            return false;
        }
        return verifyConnectedBrokerUnchanged();
    }

    public boolean isBindRegistered() {
        return trustState.isBindRegistered();
    }

    public long getInvalidationEpoch() {
        return trustState.getInvalidationEpoch();
    }

    /**
     * Builds an explicit Intent targeting the fixed Broker consent Activity ComponentName after
     * verifying Broker package + current APK signer SHA-256 pin + exported consent component.
     * Never uses implicit intent resolution and never attaches prompt text.
     */
    public Intent createVerifiedConsentIntent(String operationWire, String modelId) {
        if (operationWire == null || operationWire.trim().isEmpty()) {
            return null;
        }
        BrokerTrustState.BrokerIdentitySnapshot consentSnapshot =
                queryBrokerSnapshot(BROKER_CONSENT_COMPONENT, true);
        if (!trustState.verifySnapshot(consentSnapshot)) {
            return null;
        }
        return new Intent(ACTION_REQUEST_CONSENT)
                .setComponent(BROKER_CONSENT_COMPONENT)
                .putExtra("operation", operationWire.trim())
                .putExtra("modelId", modelId == null ? "" : modelId.trim());
    }

    public boolean bind(long timeoutMs) {
        BrokerTrustState.BrokerIdentitySnapshot preBindSnapshot =
                queryBrokerSnapshot(BROKER_SERVICE_COMPONENT, false);
        if (!trustState.recordPreBind(preBindSnapshot)) {
            return false;
        }
        if (!trustState.markBindInitiated()) {
            return false;
        }
        Intent intent = new Intent(ACTION_BIND).setComponent(BROKER_SERVICE_COMPONENT);
        boolean bindAccepted;
        try {
            bindAccepted = appContext.bindService(intent, connection, Context.BIND_AUTO_CREATE);
        } catch (RuntimeException e) {
            markDisconnected();
            unbindIfRegisteredQuietly();
            throw e;
        }
        if (!bindAccepted) {
            markDisconnected();
            unbindIfRegisteredQuietly();
            return false;
        }
        try {
            boolean connected = connectedLatch.await(Math.max(100L, timeoutMs), TimeUnit.MILLISECONDS)
                    && remote.get() != null
                    && trustState.isConnected();
            if (!connected) {
                markDisconnected();
                unbindIfRegisteredQuietly();
                return false;
            }
            return true;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            markDisconnected();
            unbindIfRegisteredQuietly();
            return false;
        }
    }

    public String getBrokerStatusJson() {
        if (!isBound()) {
            return InferenceResponse.failure(
                    "",
                    "broker.status",
                    InferenceErrorCode.RUNTIME_UNAVAILABLE,
                    "broker not bound",
                    0L).toJson();
        }
        IAwaiInferenceBroker svc = remote.get();
        if (svc == null) {
            return InferenceResponse.failure(
                    "",
                    "broker.status",
                    InferenceErrorCode.RUNTIME_UNAVAILABLE,
                    "broker not bound",
                    0L).toJson();
        }
        try {
            return svc.getBrokerStatus();
        } catch (RemoteException e) {
            markDisconnected();
            return InferenceResponse.failure(
                    "",
                    "broker.status",
                    InferenceErrorCode.RUNTIME_UNAVAILABLE,
                    "binder remote failure",
                    0L).toJson();
        }
    }

    public String listModelsJson(InferenceRequest request) {
        if (!isBound()) {
            return InferenceResponse.failure(
                    request == null ? "" : request.getRequestId(),
                    InferenceOperation.MODELS_LIST.getWireName(),
                    InferenceErrorCode.RUNTIME_UNAVAILABLE,
                    "broker not bound",
                    0L).toJson();
        }
        IAwaiInferenceBroker svc = remote.get();
        if (svc == null) {
            return InferenceResponse.failure(
                    request == null ? "" : request.getRequestId(),
                    InferenceOperation.MODELS_LIST.getWireName(),
                    InferenceErrorCode.RUNTIME_UNAVAILABLE,
                    "broker not bound",
                    0L).toJson();
        }
        try {
            return svc.listModels(request.toJson());
        } catch (RemoteException e) {
            markDisconnected();
            return InferenceResponse.failure(
                    request.getRequestId(),
                    InferenceOperation.MODELS_LIST.getWireName(),
                    InferenceErrorCode.RUNTIME_UNAVAILABLE,
                    "binder remote failure",
                    0L).toJson();
        }
    }

    public String generateJson(InferenceRequest request) {
        if (!isBound()) {
            return InferenceResponse.failure(
                    request == null ? "" : request.getRequestId(),
                    InferenceOperation.GENERATE.getWireName(),
                    InferenceErrorCode.RUNTIME_UNAVAILABLE,
                    "broker not bound",
                    0L).toJson();
        }
        IAwaiInferenceBroker svc = remote.get();
        if (svc == null) {
            return InferenceResponse.failure(
                    request == null ? "" : request.getRequestId(),
                    InferenceOperation.GENERATE.getWireName(),
                    InferenceErrorCode.RUNTIME_UNAVAILABLE,
                    "broker not bound",
                    0L).toJson();
        }
        try {
            return svc.generate(request.toJson());
        } catch (RemoteException e) {
            markDisconnected();
            return InferenceResponse.failure(
                    request.getRequestId(),
                    InferenceOperation.GENERATE.getWireName(),
                    InferenceErrorCode.RUNTIME_UNAVAILABLE,
                    "binder remote failure",
                    0L).toJson();
        }
    }

    public String getLoadedModelsJson(InferenceRequest request) {
        if (!isBound()) {
            return InferenceResponse.failure(
                    request == null ? "" : request.getRequestId(),
                    InferenceOperation.LOADED_MODELS_LIST.getWireName(),
                    InferenceErrorCode.RUNTIME_UNAVAILABLE,
                    "broker not bound",
                    0L).toJson();
        }
        IAwaiInferenceBroker svc = remote.get();
        if (svc == null) {
            return InferenceResponse.failure(
                    request == null ? "" : request.getRequestId(),
                    InferenceOperation.LOADED_MODELS_LIST.getWireName(),
                    InferenceErrorCode.RUNTIME_UNAVAILABLE,
                    "broker not bound",
                    0L).toJson();
        }
        try {
            return svc.getLoadedModels(request.toJson());
        } catch (RemoteException e) {
            markDisconnected();
            return InferenceResponse.failure(
                    request.getRequestId(),
                    InferenceOperation.LOADED_MODELS_LIST.getWireName(),
                    InferenceErrorCode.RUNTIME_UNAVAILABLE,
                    "binder remote failure",
                    0L).toJson();
        }
    }

    public String unloadModelJson(InferenceRequest request) {
        if (!isBound()) {
            return InferenceResponse.failure(
                    request == null ? "" : request.getRequestId(),
                    InferenceOperation.MODEL_UNLOAD.getWireName(),
                    InferenceErrorCode.RUNTIME_UNAVAILABLE,
                    "broker not bound",
                    0L).toJson();
        }
        IAwaiInferenceBroker svc = remote.get();
        if (svc == null) {
            return InferenceResponse.failure(
                    request == null ? "" : request.getRequestId(),
                    InferenceOperation.MODEL_UNLOAD.getWireName(),
                    InferenceErrorCode.RUNTIME_UNAVAILABLE,
                    "broker not bound",
                    0L).toJson();
        }
        try {
            return svc.unloadModel(request.toJson());
        } catch (RemoteException e) {
            markDisconnected();
            return InferenceResponse.failure(
                    request.getRequestId(),
                    InferenceOperation.MODEL_UNLOAD.getWireName(),
                    InferenceErrorCode.RUNTIME_UNAVAILABLE,
                    "binder remote failure",
                    0L).toJson();
        }
    }

    @Override
    public void close() {
        disconnectedListener = null;
        remote.set(null);
        if (trustState.closeAndConsumeUnbind()) {
            unbindQuietly();
        }
    }
}
