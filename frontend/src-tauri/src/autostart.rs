//! Autostart registration commands (app launch settings ticket 01).
//!
//! The «Запускать при старте системы» switch in the frontend's «Приложение»
//! card talks to these commands. The source of truth is the OS registration
//! itself (`tauri-plugin-autostart`: Windows registry / macOS LaunchAgent /
//! XDG-autostart on Linux) — no mirror flag in `preferences.json`, so a
//! manual switch-off in the system settings shows as off on the next read.
//! Errors propagate to the frontend verbatim so it can surface a warning
//! toast and revert the switch.

use tauri::AppHandle;

/// OS support lives in one place: the plugin is a desktop-only dependency
/// (same cfg as its Cargo entry and its registration in `run()`).
#[cfg(any(target_os = "macos", windows, target_os = "linux"))]
mod platform {
    use tauri::{AppHandle, Runtime};
    use tauri_plugin_autostart::ManagerExt;

    pub fn is_enabled<R: Runtime>(app: &AppHandle<R>) -> Result<bool, String> {
        app.autolaunch().is_enabled().map_err(|e| e.to_string())
    }

    pub fn enable<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
        app.autolaunch().enable().map_err(|e| e.to_string())
    }

    pub fn disable<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
        app.autolaunch().disable().map_err(|e| e.to_string())
    }
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
mod platform {
    use tauri::{AppHandle, Runtime};

    pub fn is_enabled<R: Runtime>(_app: &AppHandle<R>) -> Result<bool, String> {
        Err("Autostart is only available in the desktop app".to_string())
    }

    pub fn enable<R: Runtime>(_app: &AppHandle<R>) -> Result<(), String> {
        Err("Autostart is only available in the desktop app".to_string())
    }

    pub fn disable<R: Runtime>(_app: &AppHandle<R>) -> Result<(), String> {
        Err("Autostart is only available in the desktop app".to_string())
    }
}

/// Whether the app is currently registered with the OS for autostart. Read
/// on every settings open so the switch reflects the real registration.
#[tauri::command]
pub fn api_get_autostart_enabled(app: AppHandle) -> Result<bool, String> {
    platform::is_enabled(&app)
}

/// Register the app to launch at login (macOS uses the LaunchAgent scheme).
#[tauri::command]
pub fn api_enable_autostart(app: AppHandle) -> Result<(), String> {
    platform::enable(&app)
}

/// Remove the app's autostart registration.
#[tauri::command]
pub fn api_disable_autostart(app: AppHandle) -> Result<(), String> {
    platform::disable(&app)
}

#[cfg(all(
    test,
    any(target_os = "macos", windows, target_os = "linux")
))]
mod tests {
    use super::platform;

    /// The plugin registers its `AutoLaunchManager` state in its setup hook;
    /// the commands read through that state, so the observable contract on a
    /// mock app is: with the plugin installed the read path succeeds without
    /// panicking. `is_enabled` only probes the OS registration (a file-exists
    /// check on Linux), so this never writes to the user's autostart entry.
    /// The real enable/disable round-trip is verified in the Tauri app.
    #[test]
    fn is_enabled_reads_plugin_state_without_panicking() {
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_autostart::Builder::new().build())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app with the autostart plugin");

        let enabled = platform::is_enabled(app.handle());
        assert!(
            enabled.is_ok(),
            "the autostart read path must succeed with the plugin installed: {enabled:?}"
        );
    }
}
