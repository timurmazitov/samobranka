//! Error type of the llama.cpp FFI layer (runtime discovery, library load,
//! symbol resolution, ABI gate). Generation-time failures use `anyhow` like
//! the rest of the sidecar; everything before the first successful native
//! call goes through this type so the ABI gate is testable.

use std::fmt;
use std::path::PathBuf;

#[derive(Debug)]
pub enum FfiError {
    /// No runtime directory with a llama library was found (or the
    /// `LLAMA_RUNTIME_PATH` override does not contain one).
    RuntimeNotFound {
        /// What went wrong, naming the env override when it was the source.
        detail: String,
        /// Every directory that was probed.
        searched: Vec<PathBuf>,
    },
    /// A library file exists but could not be dlopen'd (or a required
    /// companion library of the runtime is missing).
    LibraryLoad { path: PathBuf, detail: String },
    /// A required entry point is missing from a loaded library.
    SymbolMissing {
        symbol: &'static str,
        detail: String,
    },
    /// The loaded runtime disagrees with the pinned ABI (version string or
    /// backend-module set). Raised before the runtime is used for inference.
    IncompatibleAbi { found: String, detail: String },
}

impl fmt::Display for FfiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FfiError::RuntimeNotFound { detail, searched } => {
                write!(f, "llama.cpp runtime not found: {detail}. Searched: {}", {
                    let paths = searched
                        .iter()
                        .map(|p| p.display().to_string())
                        .collect::<Vec<_>>()
                        .join(", ");
                    if paths.is_empty() {
                        "(nothing)".to_string()
                    } else {
                        paths
                    }
                })
            }
            FfiError::LibraryLoad { path, detail } => {
                write!(
                    f,
                    "failed to load llama.cpp library from {}: {detail}",
                    path.display()
                )
            }
            FfiError::SymbolMissing { symbol, detail } => {
                write!(
                    f,
                    "llama.cpp library is missing required entry point {symbol}: {detail}"
                )
            }
            FfiError::IncompatibleAbi { found, detail } => {
                write!(
                    f,
                    "incompatible llama.cpp runtime: {detail} (found {found}). \
                     Update the staged llama.cpp runtime or the llama-helper integration."
                )
            }
        }
    }
}

impl std::error::Error for FfiError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runtime_not_found_display_lists_searched_dirs() {
        let err = FfiError::RuntimeNotFound {
            detail: "no llama library in any search directory".to_string(),
            searched: vec![PathBuf::from("/opt/samobranka"), PathBuf::from("/tmp/rt")],
        };
        let text = err.to_string();
        assert!(text.contains("/opt/samobranka"), "text: {text}");
        assert!(text.contains("/tmp/rt"), "text: {text}");
    }

    #[test]
    fn incompatible_abi_display_shows_found_and_detail() {
        let err = FfiError::IncompatibleAbi {
            found: "llama_version() = \"0.9.0\"".to_string(),
            detail: "version mismatch".to_string(),
        };
        let text = err.to_string();
        assert!(text.contains("0.9.0"), "text: {text}");
        assert!(text.contains("version mismatch"), "text: {text}");
        assert!(
            text.contains("incompatible llama.cpp runtime"),
            "text: {text}"
        );
    }
}
