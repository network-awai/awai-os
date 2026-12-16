package network.awai.murakumo

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.PatternMatcher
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
 * Authenticated In-VM Binder Inference Broker adapter for Murakumo's normal entrypoint
 * (AWAI-4309 v0.4 independent-signer mutual-authentication IPC).
 *
 * Security invariants:
 * - Uses AwaiInferenceBrokerClient strictly over explicit ComponentName Android Binder IPC
 *   with independent-signer current-certificate SHA-256 pinning (zero INTERNET permission,
 *   zero loopback HTTP, zero same-signature checkSignatures() assumption).
 * - Invalidates cached connection and bumps connectionEpoch on disconnect, binding death,
 *   null binding, or Broker package update/change so pending consent state cannot survive.
 * - Never fabricates GPU availability when the broker or in-VM Vulkan runtime is absent.
 * - Never falls back to remote/cloud endpoints.
 * - Never logs prompts, outputs, tokens, or consent identifiers (PHI path rule).
 * - Executes Binder status probes and inference calls on dedicated background executors so UI
 *   threads never ANR.
 */
internal object BinderBrokerBridge {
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
  }
 }

 private fun unavailable(reason: String, connected: Boolean = false, backend: String = "llama.cpp-cpu"): JSONObject =
  JSONObject()
   .put("available", false)
   .put("connected", connected)
   .put("remote", false)
   .put("transport", if (connected) "android-binder" else "none")
   .put("backend", backend)
   .put("accelerator", "")
   .put("vmInstanceId", "")
   .put("activeSessionId", "")
   .put("allowedModels", JSONArray())
  .put("loadedModels", JSONArray())
   .put("reason", reason)

 private fun newBrokerClient(context: Context): AwaiInferenceBrokerClient {
  val profile = SignerPinConfig.BuildProfile.parseFailClosed(BuildConfig.AWAI_BROKER_BUILD_PROFILE)
  return AwaiInferenceBrokerClient(context.applicationContext, profile, BuildConfig.AWAI_BROKER_SIGNER_SHA256)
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

 fun resolveUnloadConsentIntent(context: Context, modelId: String): Intent? {
  val trimmedModel = modelId.trim()
  if (trimmedModel.isEmpty()) return null
  val helper = newBrokerClient(context)
  return helper.createVerifiedConsentIntent(InferenceOperation.MODEL_UNLOAD.wireName, trimmedModel)
 }

 /**
  * Always performs a live Binder status verification against the broker service.
  * Never returns stale cached GPU claims; immediately invalidates the binding on failure.
  */
 fun probeStatus(context: Context): JSONObject {
  val bound = ensureBound(context) ?: return unavailable("broker-unavailable")
  val raw = try {
   bound.brokerStatusJson
  } catch (_: RuntimeException) {
   invalidateIfSame(bound)
   return unavailable("broker-unavailable")
  }
  val json = try {
   JSONObject(raw)
  } catch (_: Exception) {
   invalidateIfSame(bound)
   return unavailable("broker-unavailable")
  }
  if (!json.optBoolean("ok", false)) {
   val errCode = json.optJSONObject("error")?.optString("code", "") ?: ""
   if (errCode == "RUNTIME_UNAVAILABLE") {
    invalidateIfSame(bound)
   }
   return unavailable("broker-unavailable")
  }
  if (json.optBoolean("remote", true)) {
   return unavailable("broker-unavailable")
  }
  val backend = json.optString("runtimeBackend", "in-vm-ollama-vulkan").ifBlank { "in-vm-ollama-vulkan" }
  val reachable = json.optBoolean("runtimeReachable", false)
  if (!reachable) {
   return unavailable("runtime-unavailable", connected = true, backend = backend)
  }
  val accelerator = json.optString("accelerator", "")
  val vmInstanceId = json.optString("vmInstanceId", "")
  val activeSessionId = json.optString("activeSessionId", "")
  val models = json.optJSONArray("allowedModels") ?: JSONArray()
  val loadedModels = json.optJSONArray("loadedModels") ?: JSONArray()
  return JSONObject()
   .put("available", true)
   .put("connected", true)
   .put("remote", false)
   .put("transport", "android-binder")
   .put("backend", backend)
   .put("accelerator", accelerator)
   .put("vmInstanceId", vmInstanceId)
   .put("activeSessionId", activeSessionId)
   .put("allowedModels", models)
   .put("loadedModels", loadedModels)
   .put("reason", "")
 }

 /**
  * Executes bounded text generation through the authenticated In-VM Binder Inference Broker.
  * Fails closed with fixed ErrorCodes when consent, VM session, model allowlist, caller trust,
  * or the in-VM Vulkan runtime is missing or refuses. Zero cloud fallback, zero secret logging.
  */
 fun generateViaBroker(
  context: Context,
  prompt: String,
  maxTokens: Int,
  consentToken: String,
  modelId: String = "",
  vmSessionId: String = ""
 ): JSONObject {
  require(prompt.isNotBlank() && prompt.toByteArray(Charsets.UTF_8).size <= 8192 && maxTokens in 1..256) { "invalid-request" }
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
  val accelerator = statusJson.optString("accelerator", "")
  val allowedModels = statusJson.optJSONArray("allowedModels") ?: JSONArray()
  val resolvedModel = modelId.trim().ifBlank {
   if (allowedModels.length() > 0) allowedModels.optString(0, "").trim() else ""
  }
  check(resolvedModel.isNotBlank()) { "model-not-allowed" }
  val resolvedSession = vmSessionId.trim().ifBlank { statusJson.optString("activeSessionId", "").trim() }
  check(resolvedSession.isNotBlank()) { "broker-session-expired" }

  val req = InferenceRequest(
   UUID.randomUUID().toString().lowercase(Locale.ROOT),
   InferenceOperation.GENERATE.wireName,
   context.packageName,
   resolvedSession,
   cleanConsent,
   resolvedModel,
   prompt,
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
  val backend = json.optString("runtimeBackend", "in-vm-ollama-vulkan").ifBlank { "in-vm-ollama-vulkan" }
  val tokens = json.optInt("outputTokens", 0)
  val durationMs = json.optLong("durationMs", 0L)
  return JSONObject()
   .put("text", text)
   .put("outputTokens", tokens)
   .put("durationMs", durationMs)
   .put("engine", backend)
   .put("accelerator", accelerator)
   .put("model", resolvedModel)
   .put("transport", "android-binder")
   .put("remote", false)
   .put("modality", "text")
 }

 fun generate(
  context: Context,
  modelId: String,
  prompt: String,
  maxTokens: Int,
  vmSessionId: String,
  consentId: String
 ): JSONObject = generateViaBroker(context, prompt, maxTokens, consentId, modelId, vmSessionId)

 fun listModels(context: Context, vmSessionId: String, consentId: String): JSONObject {
  check(vmSessionId.isNotBlank() && consentId.isNotBlank()) { "broker-consent-required" }
  val bound = ensureBound(context) ?: throw IllegalStateException("broker-unavailable")
  val req = InferenceRequest(
   UUID.randomUUID().toString().lowercase(Locale.ROOT),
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
    "UNAUTHORIZED_CALLER" -> throw IllegalStateException("caller-denied")
    "RUNTIME_UNAVAILABLE" -> throw IllegalStateException("runtime-unavailable")
    else -> throw IllegalStateException("broker-unavailable")
   }
  }
  return JSONObject()
   .put("operation", InferenceOperation.MODELS_LIST.wireName)
   .put("backend", json.optString("runtimeBackend", "in-vm-ollama-vulkan"))
   .put("models", json.optJSONArray("models") ?: JSONArray())
 }

 fun getLoadedModels(context: Context, vmSessionId: String, consentId: String): JSONObject {
  check(vmSessionId.isNotBlank() && consentId.isNotBlank()) { "broker-consent-required" }
  val bound = ensureBound(context) ?: throw IllegalStateException("broker-unavailable")
  val req = InferenceRequest(
   UUID.randomUUID().toString().lowercase(Locale.ROOT),
   InferenceOperation.LOADED_MODELS_LIST.wireName,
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
   bound.getLoadedModelsJson(req)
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
    "UNAUTHORIZED_CALLER" -> throw IllegalStateException("caller-denied")
    "RUNTIME_UNAVAILABLE" -> throw IllegalStateException("runtime-unavailable")
    else -> throw IllegalStateException("broker-unavailable")
   }
  }
  return JSONObject()
   .put("operation", InferenceOperation.LOADED_MODELS_LIST.wireName)
   .put("backend", json.optString("runtimeBackend", "in-vm-ollama-vulkan"))
   .put("models", json.optJSONArray("models") ?: JSONArray())
 }

 fun unloadModel(context: Context, modelId: String, vmSessionId: String, consentId: String): JSONObject {
  val cleanModel = modelId.trim()
  check(cleanModel.isNotBlank()) { "model-not-allowed" }
  check(vmSessionId.isNotBlank() && consentId.isNotBlank()) { "broker-consent-required" }
  val bound = ensureBound(context) ?: throw IllegalStateException("broker-unavailable")
  val req = InferenceRequest(
   UUID.randomUUID().toString().lowercase(Locale.ROOT),
   InferenceOperation.MODEL_UNLOAD.wireName,
   context.packageName,
   vmSessionId,
   consentId,
   cleanModel,
   "",
   1,
   0.0,
   null
  )
  val raw = try {
   bound.unloadModelJson(req)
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
    "UNAUTHORIZED_CALLER" -> throw IllegalStateException("caller-denied")
    "MODEL_NOT_ALLOWED" -> throw IllegalStateException("model-not-allowed")
    "RUNTIME_UNAVAILABLE" -> throw IllegalStateException("runtime-unavailable")
    else -> throw IllegalStateException("broker-unavailable")
   }
  }
  return JSONObject()
   .put("operation", InferenceOperation.MODEL_UNLOAD.wireName)
   .put("model", cleanModel)
   .put("unloaded", json.optBoolean("unloaded", true))
 }
}
