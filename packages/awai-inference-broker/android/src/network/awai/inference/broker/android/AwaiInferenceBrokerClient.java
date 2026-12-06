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
import android.os.IBinder;
import android.os.RemoteException;
import java.util.Objects;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import network.awai.inference.broker.IAwaiInferenceBroker;
import network.awai.inference.broker.InferenceErrorCode;
import network.awai.inference.broker.InferenceOperation;
import network.awai.inference.broker.InferenceRequest;
import network.awai.inference.broker.InferenceResponse;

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
        this.appContext = Objects.requireNonNull(context, "context").getApplicationContext();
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
     * permission, and shares a verified signature match with this caller.
     */
    public boolean isBrokerTrustedAndInstalled() {
        try {
            PackageManager pm = appContext.getPackageManager();
            PackageInfo pkgInfo = pm.getPackageInfo(BROKER_PACKAGE, 0);
            if (pkgInfo.applicationInfo == null || !pkgInfo.applicationInfo.enabled) {
                return false;
            }
            PermissionInfo perm = pm.getPermissionInfo(BROKER_PERMISSION, 0);
            boolean sigProtected = (perm.protectionLevel & PermissionInfo.PROTECTION_MASK_BASE)
                    == PermissionInfo.PROTECTION_SIGNATURE;
            return BROKER_PACKAGE.equals(perm.packageName)
                    && sigProtected
                    && pm.checkSignatures(appContext.getPackageName(), BROKER_PACKAGE)
                    == PackageManager.SIGNATURE_MATCH;
        } catch (PackageManager.NameNotFoundException | SecurityException e) {
            return false;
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
