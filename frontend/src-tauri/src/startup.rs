//! App-launch settings read path (app launch settings ticket 02).
//!
//! The frontend's launch bridge (`frontend/src/lib/app-launch.ts`) stores the
//! «Показывать окно при запуске» choice under the `show_window_on_start` key
//! in `preferences.json`; this module reads that key in early initialization
//! and hides the main window before first paint when it is `false`, so a
//! hidden start never flashes the window. Re-showing works through the
//! regular paths (tray «Открыть главное окно» and the single-instance
//! callback, both via `tray::focus_main_window`). The store keeps exactly one
//! writer (the frontend, same invariant as `theme`); Rust only reads here.

use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

/// The store file the frontend writes launch preferences to — must match
/// `frontend/src/lib/app-launch.ts` (`STORE_FILE`); the same file the theme
/// and interface language live in.
pub const PREFERENCES_STORE_FILE: &str = "preferences.json";

/// The key the frontend writes the window-visibility choice to — must match
/// `frontend/src/lib/app-launch.ts` (`SHOW_WINDOW_KEY`).
pub const SHOW_WINDOW_ON_START_KEY: &str = "show_window_on_start";

/// The key the frontend writes the compute mode («режим вычислений») to —
/// must match `frontend/src/lib/app-launch.ts` (`COMPUTE_MODE_KEY`). The
/// shared reader [`saved_compute_mode`] resolves the mode for
/// transcription, diarization and BuiltInAI summary from this key;
/// the old `transcribeBackend` transcript-config column is no longer the
/// source of truth (app launch settings ticket 04, no migration).
pub const COMPUTE_MODE_KEY: &str = "compute_mode";

/// Extracts the stored choice from the raw `serde_json::Value` the store
/// holds under [`SHOW_WINDOW_ON_START_KEY`]: only a JSON boolean counts (the
/// bridge writes `true`/`false`); anything else — an absent key or garbage
/// from a hand-edited file — behaves as the factory default `true` (show the
/// window), so a broken launch-preference read never costs the user their
/// window (spec решение «Скрытие окна на старте»).
pub fn stored_show_window_on_start(raw: Option<Value>) -> bool {
    raw.and_then(|v| v.as_bool()).unwrap_or(true)
}

/// The raw value the frontend's launch bridge stored under `key` in
/// [`PREFERENCES_STORE_FILE`], or `None` when the store cannot be opened (the
/// failure is logged; the caller falls back to its factory default) or the
/// key is absent. Shared by the launch-preference readers: an unreadable
/// store behaves exactly like a missing key, so a startup probe never fails
/// over a preferences read (same contract as `theme::apply_startup_theme`).
fn read_preference_raw<R: Runtime>(app: &AppHandle<R>, key: &str) -> Option<Value> {
    use tauri_plugin_store::StoreExt;

    match app.store(PREFERENCES_STORE_FILE) {
        Ok(store) => store.get(key),
        Err(e) => {
            log::warn!("startup: failed to open {PREFERENCES_STORE_FILE} for {key}: {e}");
            None
        }
    }
}

/// Reads `show_window_on_start` from `preferences.json` and hides the main
/// window when the stored choice is exactly `false`, before the window's
/// first paint. Called from `setup()` next to the theme/language
/// application: the config windows already exist at that point (tauri builds
/// them before the user `setup` closure runs). A store that cannot be opened,
/// an absent key, or a non-boolean value all behave like `true` — the window
/// shows as before; startup must never fail over a launch-preference probe.
/// An absent window is only a warning (same contract as `apply_startup_theme`).
pub fn apply_startup_window_visibility<R: Runtime>(app: &AppHandle<R>) {
    let show = stored_show_window_on_start(read_preference_raw(app, SHOW_WINDOW_ON_START_KEY));
    if show {
        log::info!("startup: main window stays visible (show_window_on_start=true)");
        return;
    }
    match app.get_webview_window("main") {
        Some(window) => {
            if let Err(e) = window.hide() {
                log::warn!("startup: failed to hide the main window: {e}");
            } else {
                log::info!("startup: main window hidden (show_window_on_start=false)");
            }
        }
        None => log::warn!("startup: main window not found; hidden start not applied"),
    }
}

/// Extracts the stored compute mode («режим вычислений») from the raw
/// `serde_json::Value` the store holds under [`COMPUTE_MODE_KEY`]: only the
/// exact tokens `auto`/`vulkan`/`cpu` count (the frontend's bridge writes
/// them verbatim). This is deliberately NOT the lenient
/// [`crate::transcribe_cpp_engine::backend::ComputeMode::parse`] — that
/// trim/lowercase leniency belongs to the historic `transcribeBackend`
/// column, not to the store key. Anything else — an absent key, a
/// non-string, or an unknown string from a hand-edited file — reads as
/// Auto, so a broken compute-mode read never breaks an engine.
pub fn stored_compute_mode(raw: Option<Value>) -> crate::transcribe_cpp_engine::backend::ComputeMode {
    use crate::transcribe_cpp_engine::backend::ComputeMode;
    match raw.and_then(|v| v.as_str().map(str::to_owned)) {
        Some(ref v) if v == "vulkan" => ComputeMode::Vulkan,
        Some(ref v) if v == "cpu" => ComputeMode::Cpu,
        // "auto", absent, and all garbage land here.
        _ => ComputeMode::Auto,
    }
}

/// Reads the compute mode from the `compute_mode` key of
/// `preferences.json` — the same store path [`apply_startup_theme`] and
/// [`apply_startup_window_visibility`] use. The single shared reader for
/// transcription, diarization and BuiltInAI summary calls this (app launch
/// settings ticket 04); the transcript-config `transcribeBackend` column is
/// no longer consulted. The read is cheap (the plugin caches the file in
/// memory, like the theme read), so it never blocks an audio callback or an
/// async task. A store that cannot be opened, an absent key, or garbage all
/// mean Auto.
///
/// [`apply_startup_theme`]: crate::theme::apply_startup_theme
pub fn saved_compute_mode<R: Runtime>(
    app: &AppHandle<R>,
) -> crate::transcribe_cpp_engine::backend::ComputeMode {
    stored_compute_mode(read_preference_raw(app, COMPUTE_MODE_KEY))
}

#[cfg(test)]
mod tests {
    use super::*;

    // ---- resolution: only a JSON boolean is a stored choice ----------------

    #[test]
    fn stored_show_window_requires_a_json_boolean() {
        // The store hands the raw `serde_json::Value` for
        // `show_window_on_start`; only a JSON boolean is a stored choice
        // (the frontend's bridge writes `true`/`false`). Everything else —
        // an absent key, a string/number/object/null from a hand-edited
        // file — behaves as the default: show the window (spec: a broken
        // launch-preference read must not cost the user their window).
        use serde_json::json;
        assert!(stored_show_window_on_start(Some(json!(true))));
        assert!(!stored_show_window_on_start(Some(json!(false))));
        assert!(stored_show_window_on_start(Some(json!("false"))));
        assert!(stored_show_window_on_start(Some(json!("true"))));
        assert!(stored_show_window_on_start(Some(json!(0))));
        assert!(stored_show_window_on_start(Some(json!(1))));
        assert!(stored_show_window_on_start(Some(json!(null))));
        assert!(stored_show_window_on_start(Some(json!({"on": false}))));
        assert!(stored_show_window_on_start(None));
    }

    // ---- startup application (spec «Скрытие окна на старте») ---------------

    /// A mock app with the store plugin installed:
    /// `apply_startup_window_visibility` reads through `app.store`, which
    /// panics without the plugin's managed `StoreState` (the real app
    /// installs it in `run()`). Same fixture as `theme.rs` /
    /// `l10n/language.rs` tests.
    fn mock_app_with_store() -> tauri::App<tauri::test::MockRuntime> {
        tauri::test::mock_builder()
            .plugin(tauri_plugin_store::Builder::default().build())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app with the store plugin")
    }

    #[test]
    fn apply_startup_window_visibility_never_panics_without_a_window() {
        // The mock runtime has no "main" window, so the observable contract
        // here is the read path: an absent key, `false`, `true`, and a
        // corrupt value all resolve and log without panicking — startup must
        // never fail over a launch-preference probe. The real window
        // hiding is verified in the Tauri app.
        use tauri_plugin_store::StoreExt;

        let app = mock_app_with_store();
        apply_startup_window_visibility(app.handle()); // absent key -> show

        let store = app.store(PREFERENCES_STORE_FILE).expect("store opens");
        store.set(SHOW_WINDOW_ON_START_KEY, serde_json::json!(false));
        apply_startup_window_visibility(app.handle()); // hidden start -> warn about the window

        store.set(SHOW_WINDOW_ON_START_KEY, serde_json::json!(true));
        apply_startup_window_visibility(app.handle()); // stored true -> stays visible

        store.set(SHOW_WINDOW_ON_START_KEY, serde_json::json!("false"));
        apply_startup_window_visibility(app.handle()); // corrupt value -> show
    }

    // ---- compute mode («режим вычислений») from preferences.json -----------

    #[test]
    fn stored_compute_mode_requires_exact_tokens() {
        // The store hands the raw `serde_json::Value` for `compute_mode`;
        // only the exact tokens "auto"/"vulkan"/"cpu" are a stored choice
        // (the frontend's bridge writes them verbatim). Deliberately NOT the
        // lenient `ComputeMode::parse` — the transcript-config column's
        // historic trim/lowercase does not apply to the store key. Anything
        // else — an absent key, a string/number/object/null from a
        // hand-edited file — reads as Auto (the spec default), so a broken
        // compute-mode read never takes an engine down.
        use crate::transcribe_cpp_engine::backend::ComputeMode;
        use serde_json::json;

        assert_eq!(stored_compute_mode(Some(json!("auto"))), ComputeMode::Auto);
        assert_eq!(stored_compute_mode(Some(json!("vulkan"))), ComputeMode::Vulkan);
        assert_eq!(stored_compute_mode(Some(json!("cpu"))), ComputeMode::Cpu);

        // Non-exact strings: the lenient parser's inputs must NOT resolve.
        assert_eq!(stored_compute_mode(Some(json!("Vulkan"))), ComputeMode::Auto);
        assert_eq!(stored_compute_mode(Some(json!(" auto"))), ComputeMode::Auto);
        assert_eq!(stored_compute_mode(Some(json!("CPU"))), ComputeMode::Auto);
        assert_eq!(stored_compute_mode(Some(json!("gpu"))), ComputeMode::Auto);

        // Non-string JSON and an absent key all mean Auto.
        assert_eq!(stored_compute_mode(Some(json!(42))), ComputeMode::Auto);
        assert_eq!(stored_compute_mode(Some(json!(null))), ComputeMode::Auto);
        assert_eq!(
            stored_compute_mode(Some(json!({"mode": "vulkan"}))),
            ComputeMode::Auto
        );
        assert_eq!(stored_compute_mode(None), ComputeMode::Auto);
    }

    #[test]
    fn read_preference_raw_returns_the_stored_value_or_nothing() {
        // The shared store-read helper behind both launch readers: the raw
        // value under the key comes back verbatim (the resolvers judge it),
        // and an absent key — the same shape the unopenable-store fallback
        // produces — reads as None. The store-open error branch cannot be
        // triggered on the mock runtime (removing the plugin makes
        // `app.store` panic, not fail), and it behaves identically: `None`
        // plus a WARN, after which each caller applies its factory default.
        // A sentinel key is used on both ends: mock apps share the on-disk
        // store file with the sibling tests' debounced auto-saves, and the
        // real keys `compute_mode` / `show_window_on_start` belong to those
        // tests' read-back expectations (covered through the public readers).
        use serde_json::json;
        use tauri_plugin_store::StoreExt;

        let app = mock_app_with_store();
        assert_eq!(read_preference_raw(app.handle(), "read-preference-raw-absent"), None);

        let store = app.store(PREFERENCES_STORE_FILE).expect("store opens");
        store.set("read-preference-raw-stored", json!({"nested": "value"}));
        assert_eq!(
            read_preference_raw(app.handle(), "read-preference-raw-stored"),
            Some(json!({"nested": "value"}))
        );
    }

    #[test]
    fn saved_compute_mode_reads_the_store_and_never_panics() {
        // The shared reader used by transcription, diarization and the
        // BuiltInAI summary: it must resolve the stored token through the
        // same store path as the theme, and an absent/garbage value — or a
        // store read that goes wrong — must fall back to Auto without
        // panicking, never breaking an engine on the way.
        use crate::transcribe_cpp_engine::backend::ComputeMode;
        use tauri_plugin_store::StoreExt;

        let app = mock_app_with_store();
        assert_eq!(saved_compute_mode(app.handle()), ComputeMode::Auto); // absent key

        let store = app.store(PREFERENCES_STORE_FILE).expect("store opens");
        store.set(COMPUTE_MODE_KEY, serde_json::json!("vulkan"));
        assert_eq!(saved_compute_mode(app.handle()), ComputeMode::Vulkan);

        store.set(COMPUTE_MODE_KEY, serde_json::json!("cpu"));
        assert_eq!(saved_compute_mode(app.handle()), ComputeMode::Cpu);

        store.set(COMPUTE_MODE_KEY, serde_json::json!("Vulkan"));
        assert_eq!(saved_compute_mode(app.handle()), ComputeMode::Auto); // not exact -> Auto

        store.set(COMPUTE_MODE_KEY, serde_json::json!(null));
        assert_eq!(saved_compute_mode(app.handle()), ComputeMode::Auto); // corrupt -> Auto
    }
}
