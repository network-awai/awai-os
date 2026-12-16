package network.itonami.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.PatternMatcher
import network.awai.inference.broker.BrokerJson
import network.awai.inference.broker.InferenceOperation
import network.awai.inference.broker.InferenceRequest
import network.awai.inference.broker.SignerPinConfig
import network.awai.inference.broker.android.AwaiInferenceBrokerClient
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Direct authenticated In-VM Binder Inference Broker client for Itonami
 * (AWAI-4309 §1, AwaiSpec msg_3bac3c26b132).
 *
 * Security invariants:
 * - Binds strictly to explicit ComponentName (network.awai.inference.broker /
 *   AwaiInferenceBrokerService + ACTION_BIND); never uses implicit intent resolution.
 * - Verifies Broker's installed current APK signing certificate SHA-256 against the configured
 *   pin (fail-closed: default deny when unset, malformed, placeholder, dev-QA-in-release, or
 *   mismatched).
 * - Exposes ONLY minimal UI readiness + target model state {ready, model, reason} to WebView;
 *   never surfaces consent tokens, vmSessionId, vmInstanceId, or internal Broker details.
 * - Invalidates cached binding and bumps connectionEpoch on disconnect, binding death, null
 *   binding, pin mismatch, or Broker package update/change so stale readiness and pending consent
 *   cannot survive.
 * - Never falls back to remote/cloud endpoints or TCP loopback; never logs prompts, outputs,
 *   tokens, or consent identifiers.
 */
internal object InferenceBrokerBridge {
    const val RESULT_SCHEMA = "awai.inference.broker.result.v1"

    data class MinimalStatus(
        val ready: Boolean,
        val model: String?,
        val reason: String?
    ) {
        fun toJsonObject(): JSONObject =
            JSONObject()
                .put("ready", ready)
                .put("model", if (ready && !model.isNullOrBlank()) model else JSONObject.NULL)
                .put("reason", if (!ready && !reason.isNullOrBlank()) reason else JSONObject.NULL)
    }

    val probeExecutor = Executors.newSingleThreadExecutor()
    val inferenceExecutor = Executors.newSingleThreadExecutor()

    private const val BIND_TIMEOUT_MS = 800L
    private val lock = Any()
    private var client: AwaiInferenceBrokerClient? = null
    private val connectionEpoch = AtomicLong(0L)
    private val packageReceiverRegistered = AtomicBoolean(false)
    @Volatile private var disconnectListener: (() -> Unit)? = null

    fun currentConnectionEpoch(): Long = connectionEpoch.get()

    fun setDisconnectListener(listener: (() -> Unit)?) {
        disconnectListener = listener
    }

    fun invalidateConnection() {
        synchronized(lock) { closeLocked() }
        connectionEpoch.incrementAndGet()
        notifyDisconnectedAsync()
    }

    fun verifyActiveBroker(context: Context): Boolean {
        ensurePackageMonitor(context)
        val active = synchronized(lock) { client } ?: return false
        if (active.isBound) {
            return true
        }
        onClientDisconnected(active)
        return false
    }

    /**
     * Pure fail-closed projection of raw Broker status JSON into the minimal UI surface
     * {ready, model, reason}. Drops all internal Broker fields (vmSessionId, vmInstanceId,
     * tokens, transport internals).
     */
    fun projectMinimalStatus(rawStatusJson: String?): MinimalStatus {
        if (rawStatusJson.isNullOrBlank()) {
            return MinimalStatus(ready = false, model = null, reason = "broker-unavailable")
        }
        val parsed = try {
            BrokerJson.parseObject(rawStatusJson)
        } catch (_: RuntimeException) {
            return MinimalStatus(ready = false, model = null, reason = "broker-unavailable")
        }
        if (parsed["ok"] != java.lang.Boolean.TRUE) {
            val errObj = parsed["error"] as? Map<*, *>
            val errCode = errObj?.get("code")?.toString() ?: ""
            val reason = when (errCode) {
                "UNAUTHORIZED_CALLER" -> "caller-denied"
                "RUNTIME_UNAVAILABLE" -> "runtime-unavailable"
                else -> "broker-unavailable"
            }
            return MinimalStatus(ready = false, model = null, reason = reason)
        }
        if (parsed["remote"] != java.lang.Boolean.FALSE) {
            return MinimalStatus(ready = false, model = null, reason = "broker-unavailable")
        }
        if (parsed["runtimeReachable"] != java.lang.Boolean.TRUE) {
            return MinimalStatus(ready = false, model = null, reason = "runtime-unavailable")
        }
        val allowed = parsed["allowedModels"] as? List<*>
        val firstModel = allowed
            ?.asSequence()
            ?.mapNotNull { it?.toString()?.trim() }
            ?.firstOrNull { it.isNotEmpty() }
            ?: ""
        if (firstModel.isEmpty()) {
            return MinimalStatus(ready = false, model = null, reason = "model-not-allowed")
        }
        return MinimalStatus(ready = true, model = firstModel, reason = null)
    }

    private fun ensurePackageMonitor(context: Context) {
        if (!packageReceiverRegistered.compareAndSet(false, true)) {
            return
        }
        val appCtx = context.applicationContext
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_PACKAGE_REPLACED)
            addAction(Intent.ACTION_PACKAGE_CHANGED)
            addAction(Intent.ACTION_PACKAGE_REMOVED)
            addAction(Intent.ACTION_PACKAGE_FULLY_REMOVED)
            addAction(Intent.ACTION_PACKAGE_RESTARTED)
            addDataScheme("package")
            addDataSchemeSpecificPart(AwaiInferenceBrokerClient.BROKER_PACKAGE, PatternMatcher.PATTERN_LITERAL)
        }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                val pkg = intent?.data?.schemeSpecificPart ?: ""
                if (pkg == AwaiInferenceBrokerClient.BROKER_PACKAGE) {
                    invalidateConnection()
                }
            }
        }
        try {
            appCtx.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } catch (_: RuntimeException) {
            packageReceiverRegistered.set(false)
        }
    }

    private fun notifyDisconnectedAsync() {
        val listener = disconnectListener ?: return
        probeExecutor.execute {
            try {
                listener.invoke()
            } catch (_: RuntimeException) {
                // Never propagate listener errors across Binder callbacks.
            }
        }
    }

    private fun onClientDisconnected(source: AwaiInferenceBrokerClient) {
        var invalidated = false
        synchronized(lock) {
            if (client === source) {
                closeLocked()
                invalidated = true
            } else {
                try {
                    source.close()
                } catch (_: RuntimeException) {
                    // Ignore unbind cleanup races for already-replaced handles.
                }
            }
        }
        if (invalidated) {
            connectionEpoch.incrementAndGet()
            notifyDisconnectedAsync()
        }
    }

    private fun invalidateIfSame(target: AwaiInferenceBrokerClient) {
        var invalidated = false
        synchronized(lock) {
            if (client === target) {
                closeLocked()
                invalidated = true
            }
        }
        if (invalidated) {
            connectionEpoch.incrementAndGet()
            notifyDisconnectedAsync()
        }
    }

    private fun newBrokerClient(context: Context): AwaiInferenceBrokerClient {
        val profile = SignerPinConfig.BuildProfile.parseFailClosed(BuildConfig.AWAI_BROKER_BUILD_PROFILE)
        return AwaiInferenceBrokerClient(
            context.applicationContext,
            profile,
            BuildConfig.AWAI_BROKER_SIGNER_SHA256
        )
    }

    private fun ensureBound(context: Context): AwaiInferenceBrokerClient? {
        ensurePackageMonitor(context)
        return synchronized(lock) {
            val existing = client
            if (existing != null && existing.isBound) {
                return@synchronized existing
            }
            if (existing != null) {
                closeLocked()
                connectionEpoch.incrementAndGet()
            }
            val next = newBrokerClient(context)
            next.setOnDisconnectedListener { onClientDisconnected(next) }
            if (!next.bind(BIND_TIMEOUT_MS)) {
                next.close()
                return@synchronized null
            }
            client = next
            return@synchronized next
        }
    }

    private fun closeLocked() {
        val old = client
        client = null
        if (old != null) {
            try {
                old.close()
            } catch (_: RuntimeException) {
                // Ignore unbind cleanup races.
            }
        }
    }

    fun resolveConsentIntent(context: Context, modelId: String): Intent? {
        val trimmedModel = modelId.trim()
        if (trimmedModel.isEmpty()) return null
        val helper = newBrokerClient(context)
        return helper.createVerifiedConsentIntent(InferenceOperation.GENERATE.wireName, trimmedModel)
    }

    /**
     * Performs a live Binder status probe against the authenticated Broker service and returns
     * ONLY minimal readiness + target model state {ready, model, reason}.
     */
    fun probeMinimalStatus(context: Context): MinimalStatus {
        val bound = ensureBound(context)
            ?: return MinimalStatus(ready = false, model = null, reason = "broker-unavailable")
        val raw = try {
            bound.brokerStatusJson
        } catch (_: RuntimeException) {
            invalidateIfSame(bound)
            return MinimalStatus(ready = false, model = null, reason = "broker-unavailable")
        }
        val status = projectMinimalStatus(raw)
        if (!status.ready && status.reason == "broker-unavailable") {
            invalidateIfSame(bound)
        }
        return status
    }

    /**
     * Executes bounded text generation directly through the authenticated In-VM Binder Broker
     * after per-operation user consent has been minted by AwaiInferenceConsentActivity.
     * Never logs prompts, outputs, tokens, or consent IDs.
     */
    fun generateViaBroker(
        context: Context,
        requestId: String,
        prompt: String,
        maxTokens: Int,
        consentToken: String,
        modelId: String,
        vmSessionId: String,
        messages: List<InferenceRequest.ChatMessage> = emptyList()
    ): JSONObject {
        val cleanRequestId = requestId.trim().lowercase(Locale.ROOT)
        require(cleanRequestId.matches(Regex("[a-f0-9-]{36}"))) { "invalid-request" }
        require(maxTokens in 1..256) { "invalid-request" }
        if (messages.isEmpty()) {
            require(prompt.isNotBlank() && prompt.toByteArray(Charsets.UTF_8).size <= 8192) {
                "invalid-request"
            }
        } else {
            val totalBytes = messages.sumOf { it.content.toByteArray(Charsets.UTF_8).size }
            require(messages.size <= 16 && totalBytes <= 8192) { "invalid-request" }
        }
        val cleanConsent = consentToken.trim()
        check(cleanConsent.isNotBlank()) { "broker-consent-required" }
        val bound = ensureBound(context) ?: throw IllegalStateException("broker-unavailable")

        val statusRaw = try {
            bound.brokerStatusJson
        } catch (_: RuntimeException) {
            invalidateIfSame(bound)
            throw IllegalStateException("broker-unavailable")
        }
        val statusJson = try {
            JSONObject(statusRaw)
        } catch (_: Exception) {
            invalidateIfSame(bound)
            throw IllegalStateException("broker-unavailable")
        }
        if (!statusJson.optBoolean("ok", false)) {
            val statusErr = statusJson.optJSONObject("error")?.optString("code", "") ?: ""
            when (statusErr) {
                "UNAUTHORIZED_CALLER" -> throw IllegalStateException("caller-denied")
                "RUNTIME_UNAVAILABLE" -> {
                    invalidateIfSame(bound)
                    throw IllegalStateException("broker-unavailable")
                }
                else -> throw IllegalStateException("broker-unavailable")
            }
        }
        if (statusJson.optBoolean("remote", true)) {
            throw IllegalStateException("broker-unavailable")
        }
        if (!statusJson.optBoolean("runtimeReachable", false)) {
            throw IllegalStateException("runtime-unavailable")
        }
        val allowedModels = statusJson.optJSONArray("allowedModels") ?: JSONArray()
        val resolvedModel = modelId.trim().ifBlank {
            if (allowedModels.length() > 0) allowedModels.optString(0, "").trim() else ""
        }
        check(resolvedModel.isNotBlank()) { "model-not-allowed" }
        val resolvedSession = vmSessionId.trim().ifBlank {
            statusJson.optString("activeSessionId", "").trim()
        }
        check(resolvedSession.isNotBlank()) { "broker-session-expired" }

        val req = InferenceRequest(
            cleanRequestId,
            InferenceOperation.GENERATE.wireName,
            context.packageName,
            resolvedSession,
            cleanConsent,
            resolvedModel,
            if (messages.isEmpty()) prompt else null,
            messages,
            maxTokens,
            0.0,
            null
        )
        val raw = try {
            bound.generateJson(req)
        } catch (_: RuntimeException) {
            invalidateIfSame(bound)
            throw IllegalStateException("broker-unavailable")
        }
        val json = try {
            JSONObject(raw)
        } catch (_: Exception) {
            throw IllegalStateException("inference-failed")
        }
        if (!json.optBoolean("ok", false)) {
            val errCode = json.optJSONObject("error")?.optString("code", "") ?: ""
            when (errCode) {
                "CONSENT_REQUIRED" -> throw IllegalStateException("broker-consent-required")
                "SESSION_EXPIRED" -> throw IllegalStateException("broker-session-expired")
                "RUNTIME_UNAVAILABLE" -> throw IllegalStateException("runtime-unavailable")
                "UNAUTHORIZED_CALLER" -> throw IllegalStateException("caller-denied")
                "MODEL_NOT_ALLOWED" -> throw IllegalStateException("model-not-allowed")
                "INVALID_REQUEST" -> throw IllegalStateException("invalid-request")
                else -> throw IllegalStateException("inference-failed")
            }
        }
        val text = json.optString("text", "")
        check(text.isNotBlank()) { "empty-result" }
        val tokens = json.optInt("outputTokens", 0).coerceAtLeast(0)
        return JSONObject()
            .put("schema", RESULT_SCHEMA)
            .put("requestId", cleanRequestId)
            .put("model", resolvedModel)
            .put("text", text)
            .put("outputTokens", tokens)
            .put("remote", false)
    }
}
