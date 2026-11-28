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
use tauri::{AppHandle, Runtime, Theme};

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
}
