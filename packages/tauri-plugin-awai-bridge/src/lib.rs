//! Shared Tauri v3 Android bridge plugin for the Awai standard apps
//! (AWAI-4599, Bot item 1443, parent AWAI-4389).
//!
//! One plugin replaces per-app copies of the native journal store. It moves
//! authoritative state off WebView localStorage onto the calling app private
//! storage with atomic writes and monotonic revision CAS, and advertises
//! awai.bridge.v1 so packages/awai-shell can route reads and writes through
//! bridge_read / bridge_write instead of localStorage.
//!
//! The same store is exposed to same-signer callers through
//! AwaiBridgeProvider (authority appId.bridge, protectionLevel signature).
//! Commands accept no paths, URLs or shell arguments. No network egress, no
//! secrets (ADR-0093). Web standalone stays pilot-local (localStorage).

use serde::Serialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::Manager;
use tauri::plugin::{Builder, TauriPlugin};

pub mod store;

use store::{BridgeState, BridgeStore, BRIDGE_SCHEMA, MAX_BYTES, SCHEMA};
use std::sync::Arc;

/// Managed state: the store bound to this app private data directory.
struct BridgeStateHandle(Arc<BridgeStore>);

fn app_data_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())
}

fn to_value(state: &BridgeState) -> Value {
    json!({
        "schema": state.schema,
        "revision": state.revision,
        "data": state.data,
    })
}

/// Read the full journal envelope from the native store.
#[tauri::command]
fn bridge_read(handle: tauri::State<'_, BridgeStateHandle>) -> Result<Value, String> {
    let state = handle.0.read().map_err(|e| e.0.to_string())?;
    Ok(to_value(&state))
}

/// CAS-write data when expected_revision matches the stored revision.
#[tauri::command]
fn bridge_write(
    handle: tauri::State<'_, BridgeStateHandle>,
    expected_revision: u64,
    data: Value,
) -> Result<Value, String> {
    let written = handle
        .0
        .write(expected_revision, data)
        .map_err(|e| e.0.to_string())?;
    Ok(to_value(&written))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeStatus {
    pub schema: &'static str,
    pub host_schema: &'static str,
    pub max_bytes: usize,
    pub revision: u64,
    pub egress: &'static str,
}

/// Advertise awai.bridge.v1 availability to the Awai Shell host.
#[tauri::command]
fn bridge_status(handle: tauri::State<'_, BridgeStateHandle>) -> Result<BridgeStatus, String> {
    let revision = handle.0.read().map_err(|e| e.0.to_string())?.revision;
    Ok(BridgeStatus {
        schema: BRIDGE_SCHEMA,
        host_schema: SCHEMA,
        max_bytes: MAX_BYTES,
        revision,
        egress: "off",
    })
}

/// Initialize the plugin. Binds the store to app_local_data_dir and, on
/// Android, registers the Kotlin bridge plugin so the WebView IPC path and
/// the ContentProvider path share one on-disk journal.
pub fn init<R: tauri::Runtime>() -> TauriPlugin<R> {
    Builder::new("awai-bridge")
        .invoke_handler(tauri::generate_handler![
            bridge_read,
            bridge_write,
            bridge_status,
        ])
        .setup(|app, _api| {
            let dir = app_data_dir(app)?;
            app.manage(BridgeStateHandle(Arc::new(BridgeStore::new(dir))));
            #[cfg(target_os = "android")]
            {
                let _handle = _api.register_android_plugin(
                    "network.awai.bridge",
                    "AwaiBridgePlugin",
                )?;
            }
            Ok(())
        })
        .build()
}
