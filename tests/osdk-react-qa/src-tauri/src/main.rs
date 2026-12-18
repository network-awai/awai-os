use std::time::Duration;
use tauri::{webview::NewWindowResponse, Manager, WebviewUrl, WebviewWindowBuilder};

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Prohibited);

            WebviewWindowBuilder::new(app, "qa", WebviewUrl::App("index.html".into()))
                .inner_size(360.0, 640.0)
                .visible(false)
                .focused(false)
                .incognito(true)
                .on_navigation(|url| url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .on_document_title_changed(|window, title| {
                    let Some(result) = title.strip_prefix("OSDK_QA_RESULT ") else {
                        return;
                    };
                    println!("{result}");
                    let parsed = serde_json::from_str::<serde_json::Value>(result);
                    let passed = parsed
                        .ok()
                        .and_then(|value| value.get("pass")?.as_bool())
                        .unwrap_or(false);
                    window.app_handle().exit(if passed { 0 } else { 1 });
                })
                .build()?;

            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(15));
                eprintln!("Timed out waiting for the hidden Tauri WebView report");
                handle.exit(1);
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("run the isolated Tauri QA fixture");
}
