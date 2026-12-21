package network.awai.inference.broker.android;

import android.app.Service;
import android.content.Intent;
import android.os.Binder;
import android.os.IBinder;
import android.system.Os;
import android.util.Log;
import java.io.File;
import network.awai.inference.broker.AuditLogger;
import network.awai.inference.broker.IAwaiInferenceBroker;
import network.awai.inference.broker.InMemoryConsentStore;
import network.awai.inference.broker.InMemoryVmSessionVerifier;
import network.awai.inference.broker.InVmOllamaRuntimeClient;
import network.awai.inference.broker.InferenceBrokerEngine;
import network.awai.inference.broker.InferenceBrokerPolicy;
import network.awai.inference.broker.InferenceOperation;
import network.awai.inference.broker.InferenceResponse;
import network.awai.inference.broker.InferenceRuntimeClient;
import network.awai.inference.broker.OllamaLaunchSpec;
import network.awai.inference.broker.RuntimeSupervisor;
import network.awai.inference.broker.SignerPinConfig;

/**
 * Authenticated In-VM Android Binder Service for guest-local Vulkan inference (AWAI-4309 v0.2).
 *
 * Captures kernel-attested Binder.getCallingUid() before clearing calling identity, delegates
 * enforcement to InferenceBrokerEngine, and talks strictly to the in-VM guest Vulkan runtime.
 * Never logs prompts, responses, tokens, or consent credentials.
 */
public class AwaiInferenceBrokerService extends Service {
    public static final String ACTION_BIND = "network.awai.inference.broker.ACTION_BIND";
    private static final String LOG_TAG = "AwaiInferenceBroker";
    private static volatile InferenceBrokerEngine sharedEngine;

    private InferenceBrokerEngine engine;
    private RuntimeSupervisor runtimeSupervisor;

    /**
     * Returns the process-local active engine shared with AwaiInferenceConsentActivity inside
     * the broker APK process (never exposed cross-process).
     */
    public static InferenceBrokerEngine getSharedEngine() {
        return sharedEngine;
    }

    protected static void setSharedEngine(InferenceBrokerEngine instance) {
        sharedEngine = instance;
    }

    private final IAwaiInferenceBroker.Stub binder = new IAwaiInferenceBroker.Stub() {
        @Override
        public String listModels(String requestJson) {
            final int callingUid = Binder.getCallingUid();
            final long token = Binder.clearCallingIdentity();
            try {
                InferenceResponse resp = getEngine().handleJsonRequest(
                        callingUid, InferenceOperation.MODELS_LIST, requestJson);
                return resp.toJson();
            } finally {
                Binder.restoreCallingIdentity(token);
            }
        }

        @Override
        public String generate(String requestJson) {
            final int callingUid = Binder.getCallingUid();
            final long token = Binder.clearCallingIdentity();
            try {
                InferenceResponse resp = getEngine().handleJsonRequest(
                        callingUid, InferenceOperation.GENERATE, requestJson);
                return resp.toJson();
            } finally {
                Binder.restoreCallingIdentity(token);
            }
        }

        @Override
        public String getLoadedModels(String requestJson) {
            final int callingUid = Binder.getCallingUid();
            final long token = Binder.clearCallingIdentity();
            try {
                InferenceResponse resp = getEngine().handleJsonRequest(
                        callingUid, InferenceOperation.LOADED_MODELS_LIST, requestJson);
                return resp.toJson();
            } finally {
                Binder.restoreCallingIdentity(token);
            }
        }

        @Override
        public String unloadModel(String requestJson) {
            final int callingUid = Binder.getCallingUid();
            final long token = Binder.clearCallingIdentity();
            try {
                InferenceResponse resp = getEngine().handleJsonRequest(
                        callingUid, InferenceOperation.MODEL_UNLOAD, requestJson);
                return resp.toJson();
            } finally {
                Binder.restoreCallingIdentity(token);
            }
        }

        @Override
        public String getBrokerStatus() {
            final int callingUid = Binder.getCallingUid();
            final long token = Binder.clearCallingIdentity();
            try {
                return withRuntimeStatus(getEngine().getBrokerStatusJson(callingUid));
            } finally {
                Binder.restoreCallingIdentity(token);
            }
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        getEngine();
        runtimeSupervisor = createRuntimeSupervisor();
        if (runtimeSupervisor != null) {
            RuntimeSupervisor.State s = runtimeSupervisor.start();
            Log.i(LOG_TAG, "runtime supervisor state=" + s.name().toLowerCase(java.util.Locale.ROOT));
        }
    }

    @Override
    public void onDestroy() {
        if (runtimeSupervisor != null) {
            runtimeSupervisor.stop();
        }
        super.onDestroy();
    }

    /**
     * Starts and supervises the APK-packaged in-VM runtime (AWAI-4361 items 2 and 3):
     * nativeLibraryDir/libollama.so serve, on the broker-private UDS, with the memory
     * environment of {@link OllamaLaunchSpec#MEMORY_ENV}. Returns null when the runtime is
     * provided some other way (QA harness subclasses may override).
     */
    protected RuntimeSupervisor createRuntimeSupervisor() {
        final OllamaLaunchSpec spec;
        try {
            File models = new File(getFilesDir(), OllamaLaunchSpec.MODELS_SUBDIR);
            if (!models.exists()) {
                models.mkdirs();
            }
            try {
                Os.chmod(models.getPath(), 0700);
            } catch (Exception ignored) {
                // The runtime keeps working; the directory is inside the app's private files.
            }
            spec = OllamaLaunchSpec.forBroker(
                    new File(getApplicationInfo().nativeLibraryDir),
                    getFilesDir(),
                    getCacheDir(),
                    ensurePrivateRuntimeDir(),
                    InVmOllamaRuntimeClient.DEFAULT_SOCKET_FILENAME);
        } catch (IllegalArgumentException e) {
            Log.w(LOG_TAG, "runtime launch spec rejected");
            return null;
        }
        return new RuntimeSupervisor(new RuntimeSupervisor.Starter() {
            @Override
            public Process start() throws Exception {
                return spec.start();
            }

            @Override
            public boolean available() {
                File exe = spec.getExecutable();
                return exe.isFile() && exe.canExecute();
            }
        }, RuntimeSupervisor.SYSTEM_CLOCK);
    }

    private String withRuntimeStatus(String statusJson) {
        RuntimeSupervisor s = runtimeSupervisor;
        if (s == null || statusJson == null || !statusJson.trim().endsWith("}")) {
            return statusJson;
        }
        String extra = s.toStatusJson();
        String body = statusJson.trim();
        String inner = extra.substring(1, extra.length() - 1);
        return body.equals("{}") ? extra : body.substring(0, body.length() - 1) + "," + inner + "}";
    }

    @Override
    public IBinder onBind(Intent intent) {
        if (intent == null || !ACTION_BIND.equals(intent.getAction())) {
            return null;
        }
        return binder;
    }

    /**
     * Returns the in-VM guest-local runtime client over the broker's private 0700/0600 filesystem
     * Unix Domain Socket (files/runtime/ollama.sock) with zero TCP sockets and zero INTERNET
     * permission. Subclasses may override for QA harnesses.
     */
    protected InferenceRuntimeClient createRuntimeClient() {
        File runtimeDir = ensurePrivateRuntimeDir();
        return InVmOllamaRuntimeClient.forBrokerPrivateDir(
                runtimeDir,
                InVmOllamaRuntimeClient.DEFAULT_SOCKET_FILENAME,
                InVmOllamaRuntimeClient.DEFAULT_ACCELERATOR_LABEL,
                new AndroidLocalSocketConnector());
    }

    /**
     * Ensures the broker's private runtime socket directory (files/runtime) exists with strict
     * 0700 permissions owned by the broker UID.
     */
    protected File ensurePrivateRuntimeDir() {
        File runtimeDir = new File(getFilesDir(), InVmOllamaRuntimeClient.DEFAULT_RUNTIME_SUBDIR);
        if (!runtimeDir.exists()) {
            runtimeDir.mkdirs();
        }
        try {
            Os.chmod(runtimeDir.getPath(), 0700);
        } catch (Exception ignored) {
            // Permission check will fail closed at connect time if directory mode is not 0700.
        }
        return runtimeDir;
    }

    /**
     * Resolves the build-profile signer certificate pin configuration.
     *
     * Checked-in default BrokerBuildConfig is strictly fail-closed in RELEASE profile with an
     * empty pin spec, admitting zero callers until a release or QA build injects explicit
     * per-package public certificate SHA-256 pins (never private keys and never dev-QA pins in
     * RELEASE builds).
     */
    protected SignerPinConfig resolveSignerPinConfig() {
        return SignerPinConfig.forProviderHostSpec(
                BrokerBuildConfig.BUILD_PROFILE,
                BrokerBuildConfig.ALLOWED_CALLER_PIN_SPEC,
                BrokerBuildConfig.PROVIDER_HOST_SIGNER_SHA256);
    }

    /**
     * Subclasses or dependency wiring in the hosting Awai OS system/broker APK override this
     * to inject the pinned production caller allowlist, model digests, active VM session verifier,
     * and canonical Kotoba consent store.
     *
     * Default policy is strictly fail-closed (empty caller allowlist and empty model allowlist).
     */
    protected InferenceBrokerEngine createDefaultEngine() {
        InferenceBrokerEngine custom = BrokerBuildConfig.createCustomEngineOrNull(this);
        if (custom != null) {
            return custom;
        }
        InferenceBrokerPolicy failClosedPolicy = InferenceBrokerPolicy.builder()
                .allowSigners(resolveSignerPinConfig())
                .build();
        return new InferenceBrokerEngine(
                failClosedPolicy,
                new AndroidCallerVerifier(this),
                new InMemoryVmSessionVerifier("awai-vm-uninitialized"),
                new InMemoryConsentStore(),
                createRuntimeClient(),
                new SafeAndroidAuditLogger(),
                System::currentTimeMillis);
    }

    protected synchronized InferenceBrokerEngine getEngine() {
        if (engine == null) {
            engine = createDefaultEngine();
        }
        sharedEngine = engine;
        return engine;
    }

    /**
     * Redacting Android Logcat audit sink: logs ONLY non-sensitive metadata fields.
     * Never accepts prompt text, model output, tokens, or consent IDs.
     */
    private static final class SafeAndroidAuditLogger implements AuditLogger {
        @Override
        public void recordDecision(
                long timestampEpochMs,
                String requestId,
                String operation,
                int callingUid,
                String callerPackage,
                String modelId,
                String outcome,
                long durationMs) {
            Log.i(LOG_TAG, "audit ts=" + timestampEpochMs
                    + " req=" + (requestId == null ? "" : requestId)
                    + " op=" + (operation == null ? "" : operation)
                    + " uid=" + callingUid
                    + " pkg=" + (callerPackage == null ? "unverified" : callerPackage)
                    + " model=" + (modelId == null ? "-" : modelId)
                    + " outcome=" + outcome
                    + " ms=" + durationMs);
        }
    }
}
