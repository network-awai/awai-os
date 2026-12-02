package network.itonami.app

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.provider.Settings
import android.os.Handler
import android.os.Looper
import androidx.activity.result.ActivityResult
import androidx.lifecycle.Lifecycle
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import app.tauri.plugin.PluginManager
import java.util.UUID

@TauriPlugin
class ScreenToolsPlugin(activity: Activity) : Plugin(activity) {
    private val main = Handler(Looper.getMainLooper())
    private var approvalOwner: MainActivity? = null

    @Command
    fun operation(invoke: Invoke) {
        val args = invoke.getArgs()
        val action = args.opt("action") as? String
        when (action) {
            "sensitive-document", "sensitive-enter", "sensitive-leave" -> {
                val documentId = uuid(args.opt("documentId"))
                val token = uuid(args.opt("token"))
                val registration = action == "sensitive-document"
                if (documentId == null || args.length() != (if (registration) 2 else 3) ||
                    (!registration && token == null)) {
                    invoke.reject("invalid-screen-operation")
                    return
                }
                main.post { sensitiveOperation(action, documentId, token, invoke) }
                return
            }
        }
        if (args.length() != 1 || action == null) {
            invoke.reject("invalid-screen-operation")
            return
        }
        main.post { execute(action, invoke) }
    }

    private fun uuid(value: Any?): String? {
        val text = value as? String ?: return null
        return text.takeIf { runCatching { UUID.fromString(it).toString() }.getOrNull() == it }
    }

    private fun sensitiveOperation(action: String, documentId: String, token: String?, invoke: Invoke) {
        val owner = PluginManager.activity as? MainActivity
        val view = owner?.captureWebView
        if (owner == null || owner.isDestroyed || owner.isFinishing ||
            view == null || !view.isHardwareAccelerated || view.rootView !== owner.window.decorView) {
            invoke.reject("screen-operation-unavailable")
            return
        }
        val complete = { invoke.resolve(ScreenRecordingService.result()) }
        if (action == "sensitive-document") {
            owner.setCaptureDocument(documentId, view)
            complete()
            return
        }
        if (owner.captureDocument != documentId || token == null) {
            invoke.reject("screen-operation-unavailable")
            return
        }
        if (action == "sensitive-enter") owner.enterSensitiveSurface(token, complete)
        else owner.leaveSensitiveSurface(token, view, complete)
    }

    private fun execute(action: String, invoke: Invoke) {
        if (action == "status") {
            invoke.resolve(ScreenRecordingService.result())
            return
        }
        val owner = PluginManager.activity as? MainActivity
        if (owner == null || !foreground(owner) || approvalOwner?.isDestroyed == false) {
            invoke.reject("screen-operation-unavailable")
            return
        }
        if (action == "open-gaka") {
            launchGaka(owner, invoke)
            return
        }
        if (action == "record-stop") {
            if (ScreenRecordingService.requestStop()) invoke.resolve(ScreenRecordingService.result())
            else invoke.reject("screen-recording-inactive")
            return
        }
        if (action == "record-start") {
            if (owner.isSensitiveSurfaceActive) {
                invoke.reject("screen-operation-unavailable")
                return
            }
            if (ScreenRecordingService.isBusy()) {
                invoke.reject("screen-recording-busy")
                return
            }
            approvalOwner = owner
            try {
                val manager = owner.getSystemService(MediaProjectionManager::class.java)
                owner.requestScreenCapture(manager.createScreenCaptureIntent()) { result ->
                    projectionApproved(owner, invoke, result)
                }
            } catch (_: Exception) {
                clearApproval(owner)
                invoke.reject("screen-capture-unavailable")
            }
            return
        }
        val message = when (action) {
            "home" -> R.string.screen_home
            "recents" -> R.string.screen_recents
            "settings" -> R.string.screen_settings
            "accessibility-settings" -> R.string.screen_accessibility
            else -> {
                invoke.reject("unsupported-screen-operation")
                return
            }
        }
        approvalOwner = owner
        AlertDialog.Builder(owner)
            .setTitle(R.string.screen_confirm)
            .setMessage(message)
            .setNegativeButton(android.R.string.cancel) { _, _ ->
                invoke.reject("screen-operation-denied")
            }
            .setOnCancelListener { invoke.reject("screen-operation-denied") }
            .setPositiveButton(R.string.screen_allow) { _, _ ->
                if (!foreground(owner)) {
                    invoke.reject("screen-operation-unavailable")
                } else {
                    try {
                        when (action) {
                            "home" -> owner.startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME))
                            "settings" -> owner.startActivity(Intent(Settings.ACTION_SETTINGS))
                            "accessibility-settings" -> owner.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                            "recents" -> {
                                if (!ScreenNavigationService.showRecents()) {
                                    invoke.reject("screen-navigation-unavailable")
                                    return@setPositiveButton
                                }
                            }
                        }
                        invoke.resolve(ScreenRecordingService.result())
                    } catch (_: Exception) {
                        invoke.reject("screen-operation-unavailable")
                    }
                }
            }
            .setOnDismissListener { clearApproval(owner) }
            .show()
    }

    private fun launchGaka(owner: MainActivity, invoke: Invoke) {
        val packageName = "network.awai.gaka"
        val launcher = owner.packageManager.getLaunchIntentForPackage(packageName)
        if (launcher == null || launcher.component?.packageName != packageName) {
            invoke.reject("gaka-unavailable")
            return
        }
        try {
            owner.startActivity(launcher)
            invoke.resolve(JSObject()
                .put("schema", "awai.local-app-launch.v1")
                .put("packageId", packageName)
                .put("opened", true))
        } catch (_: Exception) {
            invoke.reject("gaka-unavailable")
        }
    }

    private fun projectionApproved(owner: MainActivity, invoke: Invoke, result: ActivityResult) {
        clearApproval(owner)
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null || owner.isDestroyed ||
            PluginManager.activity !== owner || owner.isSensitiveSurfaceActive) {
            invoke.reject("screen-operation-denied")
            return
        }
        val reservation = ScreenRecordingService.reserve()
        if (reservation == null) {
            invoke.reject("screen-recording-busy")
            return
        }
        try {
            owner.startForegroundService(ScreenRecordingService.startIntent(owner, data, reservation))
            invoke.resolve(ScreenRecordingService.result())
        } catch (_: Exception) {
            ScreenRecordingService.failStart(reservation)
            invoke.reject("screen-capture-unavailable")
        }
    }

    private fun clearApproval(owner: MainActivity) {
        if (approvalOwner === owner) approvalOwner = null
    }

    private fun foreground(owner: MainActivity) =
        PluginManager.activity === owner && !owner.isFinishing &&
            owner.lifecycle.currentState == Lifecycle.State.RESUMED
}
