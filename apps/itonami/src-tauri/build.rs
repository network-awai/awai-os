fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        panic!("The Android owner is cloud-itonami/itonami. Run pnpm run build:android in apps/itonami.");
    }
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&["awai_host_info","awai_host_account","awai_local_inference","awai_inference_broker","awai_setup_state","awai_agent_transport","awai_local_speech","awai_screen_tools"]),
    )).expect("Itonami build");
}
