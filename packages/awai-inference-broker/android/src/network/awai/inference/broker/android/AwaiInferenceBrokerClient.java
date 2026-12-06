package network.awai.inference.broker.android;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.PermissionInfo;
import android.content.pm.ResolveInfo;
import android.content.pm.ServiceInfo;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.IBinder;
import android.os.RemoteException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Objects;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import network.awai.inference.broker.IAwaiInferenceBroker;
import network.awai.inference.broker.InferenceErrorCode;
import network.awai.inference.broker.InferenceOperation;
import network.awai.inference.broker.InferenceRequest;
import network.awai.inference.broker.InferenceResponse;
import network.awai.inference.broker.SignerPinConfig;

/**
 * Android Binder client helper for Awai apps (e.g. Murakumo, Itonami) talking to the in-VM
 * AwaiInferenceBrokerService.
 *
 * Security invariants (AWAI-4309 v0.2):
 * - Requires ZERO android.permission.INTERNET on client apps.
 * - Verifies broker package + signature-level permission before binding.
 * - Binds explicitly by ComponentName (no implicit broadcast/service resolution).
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
    public static final String BROKER_PERMISSION = "network.awai.permission.INFERENCE_BROKER";

    private final Context appContext;
    private final SignerPinConfig.BuildProfile buildProfile;
    private final String expectedBrokerSignerSha256;
    private final AtomicReference<IAwaiInferenceBroker> remote = new AtomicReference<>();
    private final CountDownLatch connectedLatch = new CountDownLatch(1);
    private volatile boolean bound = false;
    private volatile Runnable disconnectedListener;

    private final ServiceConnection connection = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder service) {
            remote.set(IAwaiInferenceBroker.Stub.asInterface(service));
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
            markDisconnected();
            connectedLatch.countDown();
        }
    };

    public AwaiInferenceBrokerClient(Context context) {
        this(context, SignerPinConfig.BuildProfile.DEV_QA, "");
    }

    public AwaiInferenceBrokerClient(
            Context context,
            SignerPinConfig.BuildProfile buildProfile,
            String expectedBrokerSignerSha256) {
        this.appContext = Objects.requireNonNull(context, "context").getApplicationContext();
        this.buildProfile = buildProfile == null ? SignerPinConfig.BuildProfile.RELEASE : buildProfile;
        this.expectedBrokerSignerSha256 = SignerPinConfig.normalizeSha256(expectedBrokerSignerSha256);
    }

    /**
     * Registers a callback invoked immediately when the Binder service disconnects, dies, or fails
     * with a RemoteException so callers can invalidate any GPU/broker status without stale claims.
     */
    public void setOnDisconnectedListener(Runnable listener) {
        this.disconnectedListener = listener;
    }

    private void markDisconnected() {
        remote.set(null);
        bound = false;
        Runnable listener = disconnectedListener;
        if (listener != null) {
            listener.run();
        }
    }

    /**
     * Checks that the broker package is installed, enabled, declares the signature-protected
     * permission, shares a verified signature match with this caller, and (when in RELEASE profile
     * or explicitly pinned) matches the injected signing certificate SHA-256 fail-closed.
     */
    public boolean isBrokerTrustedAndInstalled() {
        try {
            PackageManager pm = appContext.getPackageManager();
            PackageInfo pkgInfo = pm.getPackageInfo(
                    BROKER_PACKAGE, PackageManager.GET_SIGNING_CERTIFICATES);
            if (pkgInfo.applicationInfo == null || !pkgInfo.applicationInfo.enabled) {
                return false;
            }
            PermissionInfo perm = pm.getPermissionInfo(BROKER_PERMISSION, 0);
            boolean sigProtected = (perm.protectionLevel & PermissionInfo.PROTECTION_MASK_BASE)
                    == PermissionInfo.PROTECTION_SIGNATURE;
            boolean baseTrust = BROKER_PACKAGE.equals(perm.packageName)
                    && sigProtected
                    && pm.checkSignatures(appContext.getPackageName(), BROKER_PACKAGE)
                    == PackageManager.SIGNATURE_MATCH;
            if (!baseTrust) {
                return false;
            }
            if (buildProfile == SignerPinConfig.BuildProfile.RELEASE
                    || !expectedBrokerSignerSha256.isEmpty()) {
                String observedSha256 = resolveSingleSignerSha256(pkgInfo.signingInfo);
                return SignerPinConfig.isValidBrokerSignerPin(
                        buildProfile, expectedBrokerSignerSha256, observedSha256);
            }
            return true;
        } catch (PackageManager.NameNotFoundException | SecurityException e) {
            return false;
        }
    }

    private static String resolveSingleSignerSha256(SigningInfo signingInfo) {
        if (signingInfo == null || signingInfo.hasMultipleSigners()) {
            return null;
        }
        Signature[] signers = signingInfo.getSigningCertificateHistory();
        if (signers == null || signers.length == 0) {
            return null;
        }
        Signature current = signers[signers.length - 1];
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(current.toByteArray());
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
            return null;
        }
    }

    public boolean isBound() {
        IAwaiInferenceBroker svc = remote.get();
        if (!bound || svc == null) {
            return false;
        }
        IBinder binder = svc.asBinder();
        if (binder == null || !binder.isBinderAlive()) {
            markDisconnected();
            return false;
        }
        return true;
    }

    /**
     * Builds an explicit Intent targeting the broker's signature-protected per-operation consent
     * Activity. Returns null fail-closed if the broker is missing, disabled, untrusted, or lacks
     * a verified consent Activity. Never accepts or attaches prompt text.
     */
    public Intent createVerifiedConsentIntent(String operationWire, String modelId) {
        if (!isBrokerTrustedAndInstalled()) {
            return null;
        }
        if (operationWire == null || operationWire.trim().isEmpty()) {
            return null;
        }
        try {
            PackageManager pm = appContext.getPackageManager();
            Intent query = new Intent(ACTION_REQUEST_CONSENT).setPackage(BROKER_PACKAGE);
            ResolveInfo info = pm.resolveActivity(query, 0);
            if (info == null || info.activityInfo == null) {
                return null;
            }
            ActivityInfo ai = info.activityInfo;
            if (!BROKER_PACKAGE.equals(ai.packageName)
                    || !BROKER_PERMISSION.equals(ai.permission)
                    || !ai.exported
                    || ai.name == null
                    || ai.name.isEmpty()) {
                return null;
            }
            return new Intent(ACTION_REQUEST_CONSENT)
                    .setComponent(new ComponentName(BROKER_PACKAGE, ai.name))
                    .putExtra("operation", operationWire.trim())
                    .putExtra("modelId", modelId == null ? "" : modelId.trim());
        } catch (RuntimeException e) {
            return null;
        }
    }

    private ComponentName resolveVerifiedBrokerComponent() {
        try {
            PackageManager pm = appContext.getPackageManager();
            Intent query = new Intent(ACTION_BIND).setPackage(BROKER_PACKAGE);
            ResolveInfo info = pm.resolveService(query, 0);
            if (info != null && info.serviceInfo != null) {
                ServiceInfo si = info.serviceInfo;
                if (BROKER_PACKAGE.equals(si.packageName)
                        && BROKER_PERMISSION.equals(si.permission)
                        && si.exported
                        && si.name != null
                        && !si.name.isEmpty()) {
                    return new ComponentName(BROKER_PACKAGE, si.name);
                }
            }
        } catch (RuntimeException ignored) {
            // Fall through to default explicit component.
        }
        return new ComponentName(BROKER_PACKAGE, BROKER_SERVICE_CLASS);
    }

    public boolean bind(long timeoutMs) {
        if (!isBrokerTrustedAndInstalled()) {
            return false;
        }
        Intent intent = new Intent(ACTION_BIND).setComponent(resolveVerifiedBrokerComponent());
        bound = appContext.bindService(intent, connection, Context.BIND_AUTO_CREATE);
        if (!bound) {
            return false;
        }
        try {
            return connectedLatch.await(Math.max(100L, timeoutMs), TimeUnit.MILLISECONDS)
                    && remote.get() != null;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    public String getBrokerStatusJson() {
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

    @Override
    public void close() {
        disconnectedListener = null;
        if (bound) {
            bound = false;
            remote.set(null);
            try {
                appContext.unbindService(connection);
            } catch (IllegalArgumentException ignored) {
                // Already unbound.
            }
        }
    }
}
