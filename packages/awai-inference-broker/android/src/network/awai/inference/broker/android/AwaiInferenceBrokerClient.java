package network.awai.inference.broker.android;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.pm.PackageManager;
import android.content.pm.PermissionInfo;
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
    public static final String BROKER_PACKAGE = "network.awai.inference.broker";
    public static final String BROKER_SERVICE_CLASS =
            "network.awai.inference.broker.android.AwaiInferenceBrokerService";
    public static final String BROKER_PERMISSION = "network.awai.permission.INFERENCE_BROKER";

    private final Context appContext;
    private final AtomicReference<IAwaiInferenceBroker> remote = new AtomicReference<>();
    private final CountDownLatch connectedLatch = new CountDownLatch(1);
    private volatile boolean bound = false;

    private final ServiceConnection connection = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder service) {
            remote.set(IAwaiInferenceBroker.Stub.asInterface(service));
            connectedLatch.countDown();
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            remote.set(null);
        }
    };

    public AwaiInferenceBrokerClient(Context context) {
        this.appContext = Objects.requireNonNull(context, "context").getApplicationContext();
    }

    /**
     * Checks that the broker package is installed, declares the signature-protected permission,
     * and shares a verified signature match with this caller.
     */
    public boolean isBrokerTrustedAndInstalled() {
        try {
            PackageManager pm = appContext.getPackageManager();
            pm.getPackageInfo(BROKER_PACKAGE, 0);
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

    public boolean bind(long timeoutMs) {
        if (!isBrokerTrustedAndInstalled()) {
            return false;
        }
        Intent intent = new Intent(AwaiInferenceBrokerService.ACTION_BIND)
                .setComponent(new ComponentName(BROKER_PACKAGE, BROKER_SERVICE_CLASS));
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
