//! Runtime-directory resolution for the pinned llama.cpp runtime.
//!
//! The sidecar dlopens `libllama` and the ggml backend modules from one
//! directory, resolved in this order (mirroring the `TRANSCRIBECPP_LIBRARY_PATH`
//! / `AUDIOCPP_LIBRARY_PATH` pattern, but naming a directory because the ggml
//! modules must sit next to the library):
//!
//! 1. the `LLAMA_RUNTIME_PATH` env override (development escape hatch; a set
//!    override that has no llama library is a hard error, not a fallback);
//! 2. `<exe dir>/llama-runtime` — the bundled layout since the Windows
//!    installer isolates the runtime in a subdirectory of the install root
//!    (`tauri.windows.conf.json` maps `llama-runtime` → `llama-runtime`) so
//!    its ggml modules never collide with the transcribe.cpp runtime's
//!    same-named files next to the executable (ticket 11);
//! 3. the directory of the sidecar executable — the pre-isolation bundled
//!    layout and hand-staged runtimes;
//! 4. debug builds only: `<workspace>/frontend/src-tauri/llama-runtime`, the
//!    staging directory of `pnpm run stage:llama`.

use std::path::{Path, PathBuf};

use crate::error::FfiError;

/// Environment variable overriding the llama.cpp runtime directory.
pub const LLAMA_RUNTIME_ENV: &str = "LLAMA_RUNTIME_PATH";

/// `libllama` file names probed in each candidate directory, first match
/// wins. The SONAME name (`libllama.so.1`) is what the b12774 archives ship
/// as a symlink chain; the plain name covers hand-staged runtimes.
#[cfg(target_os = "linux")]
pub const LLAMA_LIBRARY_NAMES: &[&str] = &["libllama.so.1", "libllama.so"];
#[cfg(target_os = "windows")]
pub const LLAMA_LIBRARY_NAMES: &[&str] = &["llama.dll"];
#[cfg(target_os = "macos")]
pub const LLAMA_LIBRARY_NAMES: &[&str] = &["libllama.dylib", "libllama.1.dylib"];

/// `libggml` file names (the backend registry / module loader).
#[cfg(target_os = "linux")]
pub const GGML_LIBRARY_NAMES: &[&str] = &["libggml.so.1", "libggml.so"];
#[cfg(target_os = "windows")]
pub const GGML_LIBRARY_NAMES: &[&str] = &["ggml.dll"];
#[cfg(target_os = "macos")]
pub const GGML_LIBRARY_NAMES: &[&str] = &["libggml.dylib", "libggml.1.dylib"];

/// `libggml-base` file names (device accessors such as
/// `ggml_backend_dev_memory`; a separate handle because Windows
/// `GetProcAddress` does not search a module's dependencies).
#[cfg(target_os = "linux")]
pub const GGML_BASE_LIBRARY_NAMES: &[&str] = &["libggml-base.so.1", "libggml-base.so"];
#[cfg(target_os = "windows")]
pub const GGML_BASE_LIBRARY_NAMES: &[&str] = &["ggml-base.dll"];
#[cfg(target_os = "macos")]
pub const GGML_BASE_LIBRARY_NAMES: &[&str] = &["libggml-base.dylib", "libggml-base.1.dylib"];

/// First existing file among `names` inside `dir`.
pub fn find_library(dir: &Path, names: &[&str]) -> Option<PathBuf> {
    names
        .iter()
        .map(|name| dir.join(name))
        .find(|candidate| candidate.is_file())
}

/// The debug-build fallback: the staging directory of `pnpm run stage:llama`
/// (`frontend/src-tauri/llama-runtime`), relative to this crate's manifest.
#[cfg(debug_assertions)]
pub fn dev_runtime_dir() -> Option<PathBuf> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("frontend")
        .join("src-tauri")
        .join("llama-runtime");
    Some(dir)
}

/// Name of the runtime subdirectory probed next to the executable — the
/// install-root subdirectory `tauri.windows.conf.json` maps the staged
/// runtime into (`"llama-runtime": "llama-runtime"`).
pub const RUNTIME_SUBDIR: &str = "llama-runtime";

/// The bundled-layout candidates for an executable living in `exe_dir`, in
/// probe order: the isolated runtime subdirectory first (current packaging),
/// then the flat exe dir (pre-isolation installs, hand-staged runtimes).
pub fn install_search_dirs(exe_dir: &Path) -> Vec<PathBuf> {
    vec![exe_dir.join(RUNTIME_SUBDIR), exe_dir.to_path_buf()]
}

/// Directories probed for the runtime, in order (after the env override).
pub fn runtime_search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            dirs.extend(install_search_dirs(dir));
        }
    }
    #[cfg(debug_assertions)]
    if let Some(dev) = dev_runtime_dir() {
        dirs.push(dev);
    }
    dirs
}

/// Resolves the runtime directory using the real process environment.
pub fn resolve_runtime_dir() -> Result<PathBuf, FfiError> {
    let env_override = std::env::var_os(LLAMA_RUNTIME_ENV).map(PathBuf::from);
    resolve_runtime_dir_in(env_override.as_deref(), &runtime_search_dirs())
}

/// The resolution order, with the environment and search dirs injected so
/// the tests need no process-env mutation.
pub fn resolve_runtime_dir_in(
    env_override: Option<&Path>,
    search_dirs: &[PathBuf],
) -> Result<PathBuf, FfiError> {
    if let Some(dir) = env_override {
        if find_library(dir, LLAMA_LIBRARY_NAMES).is_some() {
            return Ok(dir.to_path_buf());
        }
        return Err(FfiError::RuntimeNotFound {
            detail: format!(
                "{LLAMA_RUNTIME_ENV} points to {} which contains no llama library",
                dir.display()
            ),
            searched: vec![dir.to_path_buf()],
        });
    }

    let mut searched = Vec::new();
    for dir in search_dirs {
        if find_library(dir, LLAMA_LIBRARY_NAMES).is_some() {
            return Ok(dir.clone());
        }
        searched.push(dir.clone());
    }
    Err(FfiError::RuntimeNotFound {
        detail: "no llama library in any search directory".to_string(),
        searched,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stage_lib(dir: &Path) {
        std::fs::create_dir_all(dir).expect("mkdir");
        std::fs::write(dir.join(LLAMA_LIBRARY_NAMES[0]), b"fake").expect("write lib");
    }

    #[test]
    fn env_override_wins_over_search_dirs() {
        let root = tempfile::tempdir().expect("tempdir");
        let override_dir = root.path().join("override");
        let search_dir = root.path().join("search");
        stage_lib(&override_dir);
        stage_lib(&search_dir);

        let resolved =
            resolve_runtime_dir_in(Some(&override_dir), &[search_dir]).expect("override resolves");
        assert_eq!(resolved, override_dir);
    }

    #[test]
    fn a_broken_env_override_is_an_error_not_a_fallback() {
        let root = tempfile::tempdir().expect("tempdir");
        let override_dir = root.path().join("override"); // no lib inside
        let search_dir = root.path().join("search");
        stage_lib(&search_dir);

        let err = resolve_runtime_dir_in(Some(&override_dir), &[search_dir])
            .expect_err("broken override must fail");
        match err {
            FfiError::RuntimeNotFound { detail, .. } => {
                assert!(
                    detail.contains(LLAMA_RUNTIME_ENV),
                    "detail must name the env var: {detail}"
                );
            }
            other => panic!("expected RuntimeNotFound, got {other:?}"),
        }
    }

    #[test]
    fn the_first_search_dir_with_a_library_wins() {
        let root = tempfile::tempdir().expect("tempdir");
        let empty = root.path().join("empty");
        let staged = root.path().join("staged");
        std::fs::create_dir_all(&empty).expect("mkdir empty");
        stage_lib(&staged);

        let resolved =
            resolve_runtime_dir_in(None, &[empty, staged.clone()]).expect("second dir resolves");
        assert_eq!(resolved, staged);
    }

    #[test]
    fn a_missing_runtime_reports_every_searched_dir() {
        let root = tempfile::tempdir().expect("tempdir");
        let a = root.path().join("a");
        let b = root.path().join("b");

        let err =
            resolve_runtime_dir_in(None, &[a.clone(), b.clone()]).expect_err("nothing to find");
        match err {
            FfiError::RuntimeNotFound { searched, .. } => {
                assert_eq!(searched, vec![a, b]);
            }
            other => panic!("expected RuntimeNotFound, got {other:?}"),
        }
    }

    #[test]
    fn install_layout_probes_the_runtime_subdirectory_before_the_flat_exe_dir() {
        // The Windows installer maps the staged runtime into an
        // `llama-runtime` subdirectory of the install root
        // (tauri.windows.conf.json), so the sidecar probes that subdirectory
        // first and the flat exe dir second (literal names — the config is
        // the source of truth, not the constant under test).
        let dirs = install_search_dirs(Path::new("/install"));
        assert_eq!(
            dirs,
            vec![
                PathBuf::from("/install/llama-runtime"),
                PathBuf::from("/install")
            ]
        );
    }

    #[test]
    fn the_bundled_subdirectory_wins_over_a_stray_flat_runtime() {
        // An install root that still carries a flat runtime next to the exe
        // (left over from a pre-isolation install) must not shadow the
        // isolated subdirectory.
        let root = tempfile::tempdir().expect("tempdir");
        let exe_dir = root.path().join("install");
        let subdir = exe_dir.join("llama-runtime");
        stage_lib(&exe_dir);
        stage_lib(&subdir);

        let resolved = resolve_runtime_dir_in(None, &install_search_dirs(&exe_dir))
            .expect("the subdirectory resolves");
        assert_eq!(resolved, subdir);
    }

    #[test]
    fn a_flat_runtime_next_to_the_exe_still_resolves() {
        // Back-compat: pre-isolation installs and hand-staged dev layouts
        // keep the runtime flat in the executable's directory.
        let root = tempfile::tempdir().expect("tempdir");
        let exe_dir = root.path().join("install");
        stage_lib(&exe_dir);

        let resolved = resolve_runtime_dir_in(None, &install_search_dirs(&exe_dir))
            .expect("the flat layout resolves");
        assert_eq!(resolved, exe_dir);
    }

    #[test]
    fn library_file_names_cover_the_current_platform() {
        assert!(!LLAMA_LIBRARY_NAMES.is_empty());
        assert!(!GGML_LIBRARY_NAMES.is_empty());
        assert!(!GGML_BASE_LIBRARY_NAMES.is_empty());
        #[cfg(target_os = "linux")]
        {
            assert!(LLAMA_LIBRARY_NAMES.contains(&"libllama.so.1"));
            assert!(GGML_LIBRARY_NAMES.contains(&"libggml.so.1"));
            assert!(GGML_BASE_LIBRARY_NAMES.contains(&"libggml-base.so.1"));
        }
        #[cfg(target_os = "windows")]
        {
            assert!(LLAMA_LIBRARY_NAMES.contains(&"llama.dll"));
            assert!(GGML_LIBRARY_NAMES.contains(&"ggml.dll"));
            assert!(GGML_BASE_LIBRARY_NAMES.contains(&"ggml-base.dll"));
        }
        #[cfg(target_os = "macos")]
        {
            assert!(LLAMA_LIBRARY_NAMES.contains(&"libllama.dylib"));
            assert!(GGML_LIBRARY_NAMES.contains(&"libggml.dylib"));
            assert!(GGML_BASE_LIBRARY_NAMES.contains(&"libggml-base.dylib"));
        }
    }
}
