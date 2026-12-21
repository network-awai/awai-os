package network.itonami.app

import android.app.Activity
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.util.Locale
import network.awai.inference.broker.InferenceRequest
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Tauri Android plugin for direct authenticated Itonami -> Awai Inference Broker IPC
 * (AWAI-4309 §1).
 *
 * Security invariants:
 * - Status probe and per-operation inference execution are strictly independent.
 * - Never accepts a pre-supplied consent token from WebView: every generate call launches the
 *   Broker's verified explicit AwaiInferenceConsentActivity; Deny/Cancel produces 0 Broker
 *   inference calls.
 * - Invalidates pending consent and notifies WebView immediately on Broker disconnect, binding
 *   death, null binding, pin mismatch, or Broker package update/change.
 */
@TauriPlugin
class InferenceBrokerPlugin(private val owner: Activity) : Plugin(owner) {
    private data class PendingBrokerRequest(
        val requestId: String,
        val prompt: String,
        val messages: List<InferenceRequest.ChatMessage>,
        val maxTokens: Int,
        val modelId: String,
        val brokerEpoch: Long
    )

    private val busy = AtomicBoolean(false)
    @Volatile private var pendingBroker: PendingBrokerRequest? = null
    @Volatile private var attachedWebView: WebView? = null

    override fun load(webView: WebView) {
        super.load(webView)
        attachedWebView = webView
        InferenceBrokerBridge.setDisconnectListener {
            pendingBroker = null
            dispatchBrokerEvent("awai-broker-disconnected")
        }
    }

    override fun onResume(activity: AppCompatActivity) {
        super.onResume(activity)
        InferenceBrokerBridge.probeExecutor.execute {
            InferenceBrokerBridge.verifyActiveBroker(owner)
        }
        dispatchBrokerEvent("awai-broker-resume")
    }

    override fun onDestroy(activity: AppCompatActivity) {
        InferenceBrokerBridge.setDisconnectListener(null)
        pendingBroker = null
        attachedWebView = null
        super.onDestroy(activity)
    }

    private fun dispatchBrokerEvent(eventName: String) {
        val wv = attachedWebView ?: return
        wv.post {
            wv.evaluateJavascript("window.dispatchEvent(new CustomEvent('$eventName'))", null)
        }
    }

    private fun fixedErrorCode(e: Exception, fallback: String): String {
        val msg = e.message?.trim() ?: ""
        return when (msg) {
            "inference-denied",
            "broker-consent-required",
            "broker-unavailable",
            "broker-session-expired",
            "runtime-unavailable",
            "caller-denied",
            "model-not-allowed",
            "invalid-request",
            "busy",
            "empty-result",
            "inference-failed" -> msg
            else -> fallback
        }
    }

    @Command
    fun operation(invoke: Invoke) {
        val args = invoke.getArgs()
        val action = args.optString("action")
        when (action) {
            "status" -> {
                InferenceBrokerBridge.probeExecutor.execute {
                    try {
                        val minimal = InferenceBrokerBridge.probeMinimalStatus(owner)
                        invoke.resolve(JSObject(minimal.toJsonObject().toString()))
                    } catch (_: Exception) {
                        val unavailable = InferenceBrokerBridge.MinimalStatus(
                            ready = false,
                            model = null,
                            reason = "broker-unavailable"
                        )
                        invoke.resolve(JSObject(unavailable.toJsonObject().toString()))
                    }
                }
            }
            "generate" -> startBrokerGenerate(invoke, args)
            else -> invoke.reject("invalid-request")
        }
    }

    private fun startBrokerGenerate(invoke: Invoke, args: JSObject) {
        val requestId = args.optString("requestId").trim().lowercase(Locale.ROOT)
        val prompt = args.optString("prompt")
        val maxTokens = args.optInt("maxTokens", 128)
        val parsedMessages = mutableListOf<InferenceRequest.ChatMessage>()
        val rawMessages = args.optJSONArray("messages")
        if (rawMessages != null) {
            if (rawMessages.length() == 0 || rawMessages.length() > 16) {
                invoke.reject("invalid-request")
                return
            }
            var totalBytes = 0
            for (i in 0 until rawMessages.length()) {
                val entry = rawMessages.optJSONObject(i)
                if (entry == null) {
                    invoke.reject("invalid-request")
                    return
                }
                val role = entry.optString("role")
                val content = entry.optString("content")
                if (role !in setOf("system", "user", "assistant") || content.isBlank()) {
                    invoke.reject("invalid-request")
                    return
                }
                totalBytes += content.toByteArray(Charsets.UTF_8).size
                parsedMessages.add(InferenceRequest.ChatMessage(role, content))
            }
            if (totalBytes > 8192) {
                invoke.reject("prompt-too-long")
                return
            }
        }
        if (!requestId.matches(Regex("[a-f0-9-]{36}")) ||
            maxTokens !in 1..256
        ) {
            invoke.reject("invalid-request")
            return
        }
        if (parsedMessages.isEmpty()) {
            if (prompt.isBlank()) {
                invoke.reject("invalid-request")
                return
            }
            if (prompt.toByteArray(Charsets.UTF_8).size > 8192) {
                invoke.reject("prompt-too-long")
                return
            }
        }
        if (!busy.compareAndSet(false, true)) {
            invoke.reject("busy")
            return
        }
        // Strictly ignore any consentToken/vmSessionId from WebView: always require fresh
        // per-operation user consent via Broker's AwaiInferenceConsentActivity.
        InferenceBrokerBridge.probeExecutor.execute {
            try {
                val status = InferenceBrokerBridge.probeMinimalStatus(owner)
                if (!status.ready || status.model.isNullOrBlank()) {
                    busy.set(false)
                    invoke.reject(status.reason ?: "broker-unavailable")
                    return@execute
                }
                val targetModel = status.model
                val consentIntent = InferenceBrokerBridge.resolveConsentIntent(owner, targetModel)
                if (consentIntent == null) {
                    busy.set(false)
                    invoke.reject("broker-unavailable")
                    return@execute
                }
                pendingBroker = PendingBrokerRequest(
                    requestId = requestId,
                    prompt = prompt,
                    messages = parsedMessages.toList(),
                    maxTokens = maxTokens,
                    modelId = targetModel,
                    brokerEpoch = InferenceBrokerBridge.currentConnectionEpoch()
                )
                owner.runOnUiThread {
                    try {
                        startActivityForResult(invoke, consentIntent, "brokerConsentResult")
                    } catch (_: Exception) {
                        pendingBroker = null
                        busy.set(false)
                        invoke.reject("broker-unavailable")
                    }
                }
            } catch (e: Exception) {
                pendingBroker = null
                busy.set(false)
                invoke.reject(fixedErrorCode(e, "broker-unavailable"))
            }
        }
    }

    @ActivityCallback
    fun brokerConsentResult(invoke: Invoke, result: ActivityResult) {
        dispatchBrokerEvent("awai-broker-resume")
        val pending = pendingBroker
        pendingBroker = null
        if (pending == null) {
            busy.set(false)
            invoke.reject("invalid-request")
            return
        }
        if (InferenceBrokerBridge.currentConnectionEpoch() != pending.brokerEpoch) {
            busy.set(false)
            invoke.reject("broker-session-expired")
            return
        }
        if (result.resultCode != Activity.RESULT_OK) {
            val rawErr = result.data?.getStringExtra("error") ?: ""
            val code = when (rawErr) {
                "UNAUTHORIZED_CALLER" -> "caller-denied"
                "SESSION_EXPIRED" -> "broker-session-expired"
                "MODEL_NOT_ALLOWED" -> "model-not-allowed"
                "RUNTIME_UNAVAILABLE" -> "runtime-unavailable"
                "INVALID_REQUEST" -> "invalid-request"
                else -> "inference-denied"
            }
            busy.set(false)
            invoke.reject(code)
            return
        }
        val consentToken = result.data?.getStringExtra("consentId")?.trim() ?: ""
        val vmSessionId = result.data?.getStringExtra("vmSessionId")?.trim() ?: ""
        if (consentToken.isBlank()) {
            busy.set(false)
            invoke.reject("inference-denied")
            return
        }
        InferenceBrokerBridge.inferenceExecutor.execute {
            try {
                val out = InferenceBrokerBridge.generateViaBroker(
                    context = owner,
                    requestId = pending.requestId,
                    prompt = pending.prompt,
                    maxTokens = pending.maxTokens,
                    consentToken = consentToken,
                    modelId = pending.modelId,
                    vmSessionId = vmSessionId,
                    messages = pending.messages
                )
                invoke.resolve(JSObject(out.toString()))
            } catch (e: Exception) {
                invoke.reject(fixedErrorCode(e, "inference-failed"))
            } finally {
                busy.set(false)
            }
        }
    }
}
