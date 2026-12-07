package network.awai.inference.broker.android;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.view.WindowManager;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import network.awai.inference.broker.InferenceBrokerEngine;
import network.awai.inference.broker.InferenceErrorCode;
import network.awai.inference.broker.InferenceOperation;

/**
 * Broker-owned per-operation explicit user consent Activity (AWAI-4309 v0.4).
 *
 * Security invariants:
 * - Authoritative runtime caller authentication independent of manifest protectionLevel:
 *   verifies OS-attested callingPackage + same-user single-package UID + current APK contents
 *   signing certificate SHA-256 allowlist + pinned model + active VM session BEFORE showing any
 *   dialog (fail-closed).
 * - Never receives, displays, or logs prompt text, outputs, or consent token material.
 * - Marks both Activity and AlertDialog windows FLAG_SECURE and disables Recents snapshots.
 * - Mints a single-use, short-lived consent token only after the user explicitly confirms.
 */
public class AwaiInferenceConsentActivity extends Activity {
    public static final String ACTION_REQUEST_CONSENT =
            AwaiInferenceBrokerClient.ACTION_REQUEST_CONSENT;
    public static final String EXTRA_OPERATION = "operation";
    public static final String EXTRA_MODEL_ID = "modelId";
    public static final String EXTRA_CONSENT_ID = "consentId";
    public static final String EXTRA_VM_SESSION_ID = "vmSessionId";
    public static final String EXTRA_ERROR = "error";
    private static final long CONSENT_TTL_MS = 60_000L;

    private final AtomicBoolean settled = new AtomicBoolean(false);

    protected InferenceBrokerEngine resolveEngine() {
        return AwaiInferenceBrokerService.getSharedEngine();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        secureWindow(getWindow());
        if (Build.VERSION.SDK_INT >= 33) {
            setRecentsScreenshotEnabled(false);
        }

        final String callerPkg = getCallingPackage();
        if (callerPkg == null || callerPkg.isEmpty()) {
            finishDenied(InferenceErrorCode.UNAUTHORIZED_CALLER);
            return;
        }
        final int callerUid;
        try {
            callerUid = getPackageManager().getPackageUid(callerPkg, 0);
        } catch (PackageManager.NameNotFoundException e) {
            finishDenied(InferenceErrorCode.UNAUTHORIZED_CALLER);
            return;
        }

        final InferenceBrokerEngine engine = resolveEngine();
        if (engine == null) {
            finishDenied(InferenceErrorCode.RUNTIME_UNAVAILABLE);
            return;
        }

        final Intent intent = getIntent();
        final String opWire = intent == null ? null : intent.getStringExtra(EXTRA_OPERATION);
        final String modelId = intent == null ? "" : safeTrim(intent.getStringExtra(EXTRA_MODEL_ID));
        final InferenceOperation operation = InferenceOperation.fromWireName(opWire);
        if (operation == null) {
            finishDenied(InferenceErrorCode.INVALID_REQUEST);
            return;
        }

        final InferenceErrorCode preErr =
                engine.validateConsentPreconditions(callerUid, callerPkg, operation, modelId);
        if (preErr != null) {
            finishDenied(preErr);
            return;
        }

        final String appLabel = resolveAppLabel(callerPkg);
        final boolean ja = Locale.getDefault().getLanguage().startsWith("ja");
        final String title = ja
                ? "VM 内 Vulkan 推論を許可"
                : "Allow In-VM Vulkan inference";
        final String message = ja
                ? (appLabel + " がこの端末の VM 内 Vulkan（" + modelId
                        + "）でテキストを生成します。外部へ送信しません。")
                : ("Allow " + appLabel + " to generate text locally using In-VM Vulkan ("
                        + modelId + ")? Nothing leaves this device.");
        final String allowLabel = ja ? "許可する" : "Allow";
        final String cancelLabel = ja ? "キャンセル" : "Cancel";

        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle(title)
                .setMessage(message)
                .setNegativeButton(cancelLabel, (d, which) ->
                        finishDenied(InferenceErrorCode.CONSENT_REQUIRED))
                .setOnCancelListener(d ->
                        finishDenied(InferenceErrorCode.CONSENT_REQUIRED))
                .setPositiveButton(allowLabel, (d, which) -> {
                    InferenceBrokerEngine.ConsentGrant grant = engine.issuePerOperationConsent(
                            callerUid, callerPkg, operation, modelId, CONSENT_TTL_MS);
                    if (!grant.isOk()) {
                        finishDenied(grant.getErrorCode());
                        return;
                    }
                    if (!settled.compareAndSet(false, true)) {
                        return;
                    }
                    Intent out = new Intent()
                            .putExtra(EXTRA_CONSENT_ID, grant.getConsentId())
                            .putExtra(EXTRA_VM_SESSION_ID, grant.getVmSessionId())
                            .putExtra(EXTRA_MODEL_ID, grant.getModelId());
                    setResult(RESULT_OK, out);
                    finish();
                })
                .create();
        Window dialogWindow = dialog.getWindow();
        if (dialogWindow != null) {
            secureWindow(dialogWindow);
        }
        dialog.show();
    }

    private String resolveAppLabel(String pkg) {
        try {
            PackageManager pm = getPackageManager();
            CharSequence label = pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0));
            String s = label == null ? pkg : label.toString().trim();
            return s.isEmpty() ? pkg : (s.length() > 60 ? s.substring(0, 60) : s);
        } catch (PackageManager.NameNotFoundException e) {
            return pkg;
        }
    }

    private static String safeTrim(String s) {
        return s == null ? "" : s.trim();
    }

    private static void secureWindow(Window w) {
        if (w != null) {
            w.setFlags(WindowManager.LayoutParams.FLAG_SECURE,
                    WindowManager.LayoutParams.FLAG_SECURE);
        }
    }

    private void finishDenied(InferenceErrorCode code) {
        if (!settled.compareAndSet(false, true)) {
            return;
        }
        String name = code == null ? InferenceErrorCode.CONSENT_REQUIRED.name() : code.name();
        setResult(RESULT_CANCELED, new Intent().putExtra(EXTRA_ERROR, name));
        finish();
    }
}
