package network.awai.bridge

import android.app.Activity
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

/**
 * Tauri mobile plugin shell (AWAI-4599). Rust commands own the journal;
 * cross-app access goes through AwaiBridgeProvider.
 */
@TauriPlugin
class AwaiBridgePlugin(private val owner: Activity) : Plugin(owner) {
    @Command fun ping(invoke: Invoke) { invoke.resolve() }
}
