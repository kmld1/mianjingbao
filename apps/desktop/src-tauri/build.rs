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

fn build_speech() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    use std::process::Command;
    let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        Ok("x86_64") => "x86_64",
        _ => panic!("unsupported macOS architecture"),
    };
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    let files = [
        "macos/Dictation.swift",
        "macos/Microphone.swift",
        "macos/QuitGuard.swift",
    ];
    for file in files {
        println!("cargo:rerun-if-changed={file}");
    }
    println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");
    let info = Command::new("xcrun")
        .args(["swiftc", "-print-target-info"])
        .output()
        .expect("Swift compiler is required");
    let info: serde_json::Value =
        serde_json::from_slice(&info.stdout).expect("invalid Swift toolchain metadata");
    let status = Command::new("xcrun")
        .args([
            "swiftc",
            "-parse-as-library",
            "-O",
            "-swift-version",
            "5",
            "-target",
        ])
        .arg(format!("{arch}-apple-macosx14.0"))
        .args([
            "-emit-library",
            "-static",
            "-module-name",
            "MJBVoice",
            "-file-prefix-map",
        ])
        .arg(format!(
            "{}=/src",
            std::env::current_dir().unwrap().display()
        ))
        .args(files)
        .arg("-o")
        .arg(out.join("libMJBVoice.a"))
        .status()
        .expect("failed to build local dictation");
    assert!(
        status.success(),
        "building dictation requires the macOS 26 SDK or later"
    );
    for path in info["paths"]["runtimeLibraryPaths"].as_array().unwrap() {
        println!("cargo:rustc-link-search=native={}", path.as_str().unwrap());
    }
    println!("cargo:rustc-link-search=native={}", out.display());
    // Cargo also links the Swift object into test executables, for which
    // Tauri does not set a deployment target. Resolve @rpath in the OS.
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    println!("cargo:rustc-link-lib=static=MJBVoice");
    for framework in ["Speech", "AVFoundation", "AVFAudio", "AppKit"] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}

fn main() {
    check_identity();
    build_speech();
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new()
                .commands(&["pending_window_close", "complete_window_close"]),
        ),
    )
    .expect("failed to prepare Tauri build");
}
