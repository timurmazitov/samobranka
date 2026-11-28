//! Which theme the native window chrome renders in (dark-theme ticket 02).
//!
//! The frontend's theme core (`frontend/src/lib/theme.ts`) stores the
//! interface theme under the `theme` key in `preferences.json`; this module
//! reads that key at startup and applies it to the main window before the
//! window is shown, so the native chrome (title bar, frame) matches the
//! interface from the first paint. Live switches go through the frontend's
//! `setTheme` call (`@tauri-apps/api/window`), not through this module; the
//! store keeps exactly one writer (the frontend), Rust only reads.

use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime, Theme};

/// The store file the frontend writes the theme to — must match
/// `frontend/src/lib/theme.ts` (`STORE_FILE`); the same file the interface
/// language lives in.
pub const PREFERENCES_STORE_FILE: &str = "preferences.json";

/// The key the frontend writes the interface theme to — must match
/// `frontend/src/lib/theme.ts` (`SETTING_KEY`).
pub const THEME_KEY: &str = "theme";

/// Extracts the stored theme from the raw `serde_json::Value` the store
/// holds under [`THEME_KEY`]: only a JSON string can be a stored choice;
/// anything else behaves as if the key were absent.
pub fn stored_theme_value(raw: Option<Value>) -> Option<String> {
    raw.and_then(|v| v.as_str().map(str::to_owned))
}

/// Maps the stored mode onto the native window theme: an exact `"light"` or
/// `"dark"` pins the chrome; anything else — `"system"`, an absent key, a
/// hand-edited value — follows the OS (`None`). The exact-match gate mirrors
/// the frontend's `isAppTheme` (case-sensitive), so a value the interface
/// would reject never pins the chrome either.
pub fn resolve_theme(stored: Option<&str>) -> Option<Theme> {
    match stored {
        Some("light") => Some(Theme::Light),
        Some("dark") => Some(Theme::Dark),
        _ => None,
    }
}

/// Reads `theme` from `preferences.json` and applies it to the main window
/// before the window is shown (spec решение 6). A store that cannot be
/// opened behaves like the absent key — the chrome follows the OS; startup
/// must never fail over a theme probe. Called from `setup()` next to the
/// l10n init: the config windows already exist at that point (tauri builds
/// them before the user `setup` closure runs), so the theme lands before
/// first meaningful paint.
pub fn apply_startup_theme<R: Runtime>(app: &AppHandle<R>) {
    use tauri_plugin_store::StoreExt;

    let raw = match app.store(PREFERENCES_STORE_FILE) {
        Ok(store) => store.get(THEME_KEY),
        Err(e) => {
            log::warn!(
                "theme: failed to open {PREFERENCES_STORE_FILE}: {e}; following the OS theme"
            );
            None
        }
    };
    let stored = stored_theme_value(raw);
    let theme = resolve_theme(stored.as_deref());
    match app.get_webview_window("main") {
        Some(window) => {
            if let Err(e) = window.set_theme(theme) {
                log::warn!("theme: failed to apply the startup theme: {e}");
            }
        }
        None => log::warn!("theme: main window not found; startup theme not applied"),
    }
    log::info!("theme: startup theme {theme:?} (stored={stored:?})");
}

#[cfg(test)]
mod tests {
    use super::*;

    // ---- resolution: exact-match gate mirroring the frontend's isAppTheme --

    #[test]
    fn resolve_theme_pins_only_the_two_exact_modes() {
        // Expected values are hand-derived from the spec (решение 6):
        // `light`/`dark` -> set_theme, everything else -> None (follow the OS).
        assert_eq!(resolve_theme(Some("light")), Some(Theme::Light));
        assert_eq!(resolve_theme(Some("dark")), Some(Theme::Dark));
    }

    #[test]
    fn resolve_theme_follows_the_os_for_system_absent_and_garbage() {
        // `system` is the frontend's explicit "follow the OS" mode; an absent
        // key is the factory default (also `system`); anything the frontend's
        // `isAppTheme` would reject (case variants, other strings, empty)
        // behaves like the key was missing, never pins the chrome.
        for stored in [
            Some("system"),
            None,
            Some(""),
            Some("Light"),
            Some("DARK"),
            Some("auto"),
            Some("neon"),
        ] {
            assert_eq!(
                resolve_theme(stored),
                None,
                "resolve_theme({stored:?}) must follow the OS"
            );
        }
    }

    #[test]
    fn stored_theme_requires_a_json_string() {
        // The store hands the raw `serde_json::Value` for `theme`; only a JSON
        // string can even be a stored choice. Non-strings behave like the key
        // was absent.
        use serde_json::json;
        assert_eq!(stored_theme_value(Some(json!("dark"))).as_deref(), Some("dark"));
        assert_eq!(stored_theme_value(Some(json!("light"))).as_deref(), Some("light"));
        assert_eq!(stored_theme_value(Some(json!("system"))).as_deref(), Some("system"));
        assert_eq!(stored_theme_value(Some(json!(null))), None);
        assert_eq!(stored_theme_value(Some(json!(42))), None);
        assert_eq!(stored_theme_value(Some(json!({"mode": "dark"}))), None);
        assert_eq!(stored_theme_value(None), None);
    }

    // ---- startup application (spec решение 6) ------------------------------

    /// A mock app with the store plugin installed: `apply_startup_theme`
    /// reads through `app.store`, which panics without the plugin's managed
    /// `StoreState` (the real app installs it in `run()`). Same fixture as
    /// `l10n/language.rs` tests.
    fn mock_app_with_store() -> tauri::App<tauri::test::MockRuntime> {
        tauri::test::mock_builder()
            .plugin(tauri_plugin_store::Builder::default().build())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app with the store plugin")
    }

    #[test]
    fn apply_startup_theme_never_panics_without_a_window() {
        // The mock runtime has no "main" window (and its `set_theme` is
        // `unimplemented!()`), so the observable contract here is the read
        // path: an absent key and a stored value both resolve and log without
        // panicking — startup must never fail over a theme probe. The real
        // window application is verified in the Tauri app (ticket 07).
        use tauri_plugin_store::StoreExt;

        let app = mock_app_with_store();
        apply_startup_theme(app.handle()); // absent key -> follow the OS

        let store = app.store(PREFERENCES_STORE_FILE).expect("store opens");
        store.set(THEME_KEY, serde_json::json!("dark"));
        apply_startup_theme(app.handle()); // stored value -> resolve + warn about the window

        store.set(THEME_KEY, serde_json::json!({"mode": "dark"}));
        apply_startup_theme(app.handle()); // corrupt value -> follow the OS
    }
}
