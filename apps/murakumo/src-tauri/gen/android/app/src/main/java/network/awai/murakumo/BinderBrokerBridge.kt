package network.awai.murakumo

import android.content.Context
import network.awai.inference.broker.InferenceOperation
import network.awai.inference.broker.InferenceRequest
import network.awai.inference.broker.android.AwaiInferenceBrokerClient
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.Executors

/**
 * Authenticated In-VM Binder Inference Broker adapter for Murakumo's normal entrypoint
 * (AWAI-4309 v0.2).
 *
 * Security invariants:
 * - Uses AwaiInferenceBrokerClient strictly over Android Binder IPC guarded by
 *   network.awai.permission.INFERENCE_BROKER (zero INTERNET permission, zero loopback HTTP).
 * - Never fabricates GPU availability when the broker or in-VM Vulkan runtime is absent.
 * - Never falls back to remote/cloud endpoints.
 * - Never logs prompts, outputs, tokens, or consent identifiers (PHI path rule).
 */
internal object BinderBrokerBridge {
 val probeExecutor = Executors.newSingleThreadExecutor()
 private const val BIND_TIMEOUT_MS = 800L
 private val lock = Any()
 private var client: AwaiInferenceBrokerClient? = null

 private fun unavailable(reason: String, connected: Boolean = false, backend: String = "llama.cpp-cpu"): JSONObject =
  JSONObject()
   .put("available", false)
   .put("connected", connected)
   .put("remote", false)
   .put("transport", if (connected) "android-binder" else "none")
   .put("backend", backend)
   .put("accelerator", "")
   .put("vmInstanceId", "")
   .put("allowedModels", JSONArray())
   .put("reason", reason)

 private fun ensureBoundLocked(context: Context): AwaiInferenceBrokerClient? {
  val existing = client
  if (existing != null && existing.isBound && existing.isBrokerTrustedAndInstalled) {
   return existing
  }
  closeLocked()
  val next = AwaiInferenceBrokerClient(context.applicationContext)
  if (!next.bind(BIND_TIMEOUT_MS)) {
   next.close()
   return null
  }
  client = next
  return next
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

 fun probeStatus(context: Context): JSONObject = synchronized(lock) {
  val bound = ensureBoundLocked(context) ?: return@synchronized unavailable("broker-unavailable")
  val raw = try {
   bound.brokerStatusJson
  } catch (_: RuntimeException) {
   closeLocked()
   return@synchronized unavailable("broker-unavailable")
  }
  val json = try {
   JSONObject(raw)
  } catch (_: Exception) {
   closeLocked()
   return@synchronized unavailable("broker-unavailable")
  }
  if (!json.optBoolean("ok", false)) {
   val errCode = json.optJSONObject("error")?.optString("code", "") ?: ""
   if (errCode == "RUNTIME_UNAVAILABLE") {
    closeLocked()
   }
   return@synchronized unavailable("broker-unavailable")
  }
  if (json.optBoolean("remote", true)) {
   return@synchronized unavailable("broker-unavailable")
  }
  val backend = json.optString("runtimeBackend", "in-vm-ollama-vulkan").ifBlank { "in-vm-ollama-vulkan" }
  val reachable = json.optBoolean("runtimeReachable", false)
  if (!reachable) {
   return@synchronized unavailable("runtime-unavailable", connected = true, backend = backend)
  }
  val accelerator = json.optString("accelerator", "")
  val vmInstanceId = json.optString("vmInstanceId", "")
  val models = json.optJSONArray("allowedModels") ?: JSONArray()
  return@synchronized JSONObject()
   .put("available", true)
   .put("connected", true)
   .put("remote", false)
   .put("transport", "android-binder")
   .put("backend", backend)
   .put("accelerator", accelerator)
   .put("vmInstanceId", vmInstanceId)
   .put("allowedModels", models)
   .put("reason", "")
 }

 fun generate(
  context: Context,
  modelId: String,
  prompt: String,
  maxTokens: Int,
  vmSessionId: String,
  consentId: String
 ): JSONObject = synchronized(lock) {
  require(prompt.isNotBlank() && prompt.toByteArray(Charsets.UTF_8).size <= 8192 && maxTokens in 1..256) { "invalid-request" }
  check(modelId.isNotBlank()) { "unknown-model" }
  check(vmSessionId.isNotBlank() && consentId.isNotBlank()) { "broker-consent-required" }
  val bound = ensureBoundLocked(context) ?: throw IllegalStateException("broker-unavailable")
  val req = InferenceRequest(
   "murakumo-" + UUID.randomUUID().toString(),
   InferenceOperation.GENERATE.wireName,
   context.packageName,
   vmSessionId,
   consentId,
   modelId,
   prompt,
   maxTokens,
   0.0,
   null
  )
  val raw = try {
   bound.generateJson(req)
  } catch (_: RuntimeException) {
   closeLocked()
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
    "CONSENT_REQUIRED", "SESSION_EXPIRED" -> throw IllegalStateException("broker-consent-required")
    "RUNTIME_UNAVAILABLE" -> throw IllegalStateException("broker-unavailable")
    "UNAUTHORIZED_CALLER" -> throw IllegalStateException("caller-denied")
    "MODEL_NOT_ALLOWED" -> throw IllegalStateException("unknown-model")
    "INVALID_REQUEST" -> throw IllegalStateException("invalid-request")
    else -> throw IllegalStateException("inference-failed")
   }
  }
  val text = json.optString("text", "")
  check(text.isNotBlank()) { "empty-result" }
  val backend = json.optString("runtimeBackend", "in-vm-ollama-vulkan")
  val tokens = json.optInt("outputTokens", 0)
  return@synchronized JSONObject()
   .put("text", text)
   .put("outputTokens", tokens)
   .put("engine", backend)
   .put("transport", "android-binder")
   .put("modality", "text")
 }

 fun listModels(context: Context, vmSessionId: String, consentId: String): JSONObject = synchronized(lock) {
  check(vmSessionId.isNotBlank() && consentId.isNotBlank()) { "broker-consent-required" }
  val bound = ensureBoundLocked(context) ?: throw IllegalStateException("broker-unavailable")
  val req = InferenceRequest(
   "murakumo-" + UUID.randomUUID().toString(),
   InferenceOperation.MODELS_LIST.wireName,
   context.packageName,
   vmSessionId,
   consentId,
   "",
   "",
   1,
   0.0,
   null
  )
  val raw = try {
   bound.listModelsJson(req)
  } catch (_: RuntimeException) {
   closeLocked()
   throw IllegalStateException("broker-unavailable")
  }
  val json = try {
   JSONObject(raw)
  } catch (_: Exception) {
   throw IllegalStateException("inference-failed")
  }
  if (!json.optBoolean("ok", false)) {
   throw IllegalStateException("broker-unavailable")
  }
  return@synchronized JSONObject()
   .put("operation", InferenceOperation.MODELS_LIST.wireName)
   .put("backend", json.optString("runtimeBackend", "in-vm-ollama-vulkan"))
   .put("models", json.optJSONArray("models") ?: JSONArray())
 }
}
