const QA_IDENTIFIER: &str = "com.mianjingbao.critical024.qa";
const PRODUCT_IDENTIFIER: &str = "com.mianjingbao.desktop";

fn check_identity() {
    if std::env::var_os("TAURI_CONFIG").is_some_and(|value| value.is_empty()) {
        // SAFETY: build scripts run before the crate starts its own threads.
        unsafe { std::env::remove_var("TAURI_CONFIG") };
    }
    println!("cargo:rerun-if-env-changed=TAURI_CONFIG");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    let base: serde_json::Value =
        serde_json::from_str(include_str!("tauri.conf.json")).expect("invalid base Tauri config");
    let overlay: serde_json::Value = std::env::var("TAURI_CONFIG")
        .ok()
        .filter(|raw| !raw.trim().is_empty())
        .map(|raw| serde_json::from_str(&raw).expect("invalid Tauri config overlay"))
        .unwrap_or_default();
    let qa = std::env::var_os("CARGO_FEATURE_QA_NATIVE").is_some();
    let effective_id = overlay["identifier"]
        .as_str()
        .or(base["identifier"].as_str());
    assert_eq!(
        effective_id,
        Some(if qa {
            QA_IDENTIFIER
        } else {
            PRODUCT_IDENTIFIER
        }),
        "Tauri identifier does not match the build mode"
    );
    if qa {
        assert_eq!(
            overlay["bundle"]["active"].as_bool(),
            Some(false),
            "QA bundling is disabled"
        );
    } else {
        for config in [&base, &overlay] {
            let serialized = config.to_string().to_ascii_lowercase();
            assert!(
                !serialized.contains("remote-debugging")
                    && !serialized.contains("remote-allow-origins")
                    && !serialized.contains("webview2_additional_browser_arguments")
                    && !serialized.contains("\"devtools\":true"),
                "production Tauri config grants QA debugging"
            );
        }
    }
}

fn main() {
    check_identity();
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new()
                .commands(&["pending_window_close", "complete_window_close"]),
        ),
    )
    .expect("failed to prepare Tauri build");
}
