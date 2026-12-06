use std::path::PathBuf;

fn main() {
    // The exe's embedded icon (window title bar, taskbar, shortcuts) is compiled
    // from icons/icon.ico into a cached resource.lib. tauri-build only compares
    // that cache against resource.rc, so a regenerated icon.ico would otherwise
    // be silently ignored and the old artwork would stay in the binary.
    println!("cargo:rerun-if-changed=icons/icon.ico");
    // These are read with `option_env!`, which Cargo does not track by itself.
    // Without this, changing the Client ID would not rebuild the crate.
    println!("cargo:rerun-if-env-changed=GITPAPER_GITHUB_CLIENT_ID");
    println!("cargo:rerun-if-env-changed=GITPAPER_GITEE_CLIENT_ID");

    let icon = PathBuf::from("icons/icon.ico");
    if let Ok(out_dir) = std::env::var("OUT_DIR") {
        let cached = PathBuf::from(out_dir).join("resource.lib");
        let icon_newer = match (
            icon.metadata().and_then(|m| m.modified()),
            cached.metadata().and_then(|m| m.modified()),
        ) {
            (Ok(icon_time), Ok(cached_time)) => icon_time > cached_time,
            _ => false,
        };
        if icon_newer {
            let _ = std::fs::remove_file(&cached);
        }
    }

    tauri_build::build()
}
