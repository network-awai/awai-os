const COMMANDS: &[&str] = &["bridge_read", "bridge_write", "bridge_status"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}
