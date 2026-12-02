//! llama-helper: the BuiltInAI summary sidecar.
//!
//! Stdio JSON protocol (stdout = responses only, stderr = diagnostics):
//! requests `{"type":"generate", ...}` / `{"type":"prepare", ...}` /
//! `{"type":"ping"}` / `{"type":"shutdown"}`, responses
//! `{"type":"response", ...}` / `{"type":"pong","protocol":N}` /
//! `{"type":"prepared", ...}` / `{"type":"goodbye"}` /
//! `{"type":"error", ...}`. Inference runs on the pinned llama.cpp runtime
//! (v1.1.0 / b12774) dlopen'd from the runtime directory — see
//! `ffi.rs`/`runtime.rs`. The generate request's optional `backend` field
//! selects the compute backend (see `backend.rs`).

mod backend;
mod engine;
mod error;
mod ffi;
mod layers;
mod runtime;
mod sampling;

use std::io::{self, BufRead, Write};
use std::path::PathBuf;

use anyhow::Result;
use serde::{Deserialize, Serialize};

use engine::ModelState;
use sampling::SamplingConfig;

// ============================================================================
// Protocol Messages (JSON over stdin/stdout)
// ============================================================================

/// The sidecar protocol version, reported in every `pong`. Version 1 is the
/// pre-versioned protocol (no field — the app treats a missing field as
/// "outdated binary"); version 2 adds the optional `backend` field to the
/// generate request and this `protocol` field to pong; version 3 adds the
/// `prepare` request and its `prepared` response (the eager model load that
/// reports the requested-vs-actual backend before generation). Both
/// directions stay compatible: old clients ignore unknown response fields,
/// old sidecars ignore unknown request fields and answer an unknown request
/// type with an `error` response, which the app tolerates.
pub const PROTOCOL_VERSION: u32 = 3;

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Request {
    Generate {
        prompt: String,
        max_tokens: Option<i32>,
        context_size: Option<u32>,
        model_path: Option<String>,
        // Sampling parameters
        temperature: Option<f32>,
        top_k: Option<i32>,
        top_p: Option<f32>,
        presence_penalty: Option<f32>,
        frequency_penalty: Option<f32>,
        repeat_penalty: Option<f32>,
        penalty_last_n: Option<i32>,
        stop_tokens: Option<Vec<String>>,
        /// Requested compute backend ("auto"/"vulkan"/"cpu"); missing or
        /// unknown values mean auto (see `backend::BackendRequest::parse`).
        backend: Option<String>,
    },
    /// Eager model load (protocol v3): loads exactly like a generate request
    /// would — including the managed Vulkan→CPU retry — but generates
    /// nothing, so the app learns the requested-vs-actual backend before
    /// generation starts and can emit `summary-backend-warning`. A following
    /// generate reuses the loaded model.
    Prepare {
        model_path: String,
        context_size: Option<u32>,
        /// Same tolerance as the generate request's `backend`.
        backend: Option<String>,
    },
    Ping,
    Shutdown,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Response {
    Response { text: String, error: Option<String> },
    Pong { protocol: u32 },
    /// The answer to `prepare`: the backend tokens the load requested and
    /// actually runs on, plus whether the managed CPU retry was needed.
    Prepared {
        requested: String,
        actual: String,
        fallback: bool,
    },
    Goodbye,
    Error { message: String },
}

// ============================================================================
// Main Loop with Keep-Alive Protocol
// ============================================================================

fn send_response(response: &Response) -> Result<()> {
    let json = serde_json::to_string(response)?;
    println!("{}", json);
    io::stdout().flush()?;
    Ok(())
}

fn main() -> Result<()> {
    // Get idle timeout from environment variable (default 5 minutes)
    let idle_timeout_secs = std::env::var("LLAMA_IDLE_TIMEOUT")
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(300); // 5 minutes default

    eprintln!(
        "🦙 llama-helper starting (idle timeout: {}s)",
        idle_timeout_secs
    );

    let mut state = ModelState::new()?;

    let stdin = io::stdin();
    let mut stdin_lock = stdin.lock();
    let mut buffer = String::new();

    loop {
        // Check idle timeout
        if state.seconds_since_activity() > idle_timeout_secs {
            eprintln!("💤 Idle timeout reached, shutting down");
            send_response(&Response::Goodbye)?;
            break;
        }

        // Read line from stdin
        buffer.clear();
        match stdin_lock.read_line(&mut buffer) {
            Ok(0) => {
                // EOF reached
                eprintln!("📪 EOF received, shutting down");
                break;
            }
            Ok(_) => {
                let line = buffer.trim();
                if line.is_empty() {
                    continue;
                }

                // Parse request
                match serde_json::from_str::<Request>(line) {
                    Ok(Request::Generate {
                        prompt,
                        max_tokens,
                        context_size,
                        model_path,
                        temperature,
                        top_k,
                        top_p,
                        presence_penalty,
                        frequency_penalty,
                        repeat_penalty,
                        penalty_last_n,
                        stop_tokens,
                        backend,
                    }) => {
                        let max_tokens = max_tokens.unwrap_or(512);
                        let context_size = context_size.unwrap_or(2048);
                        let backend = backend::BackendRequest::parse(backend.as_deref());

                        let sampling = SamplingConfig::from_request(
                            temperature,
                            top_k,
                            top_p,
                            presence_penalty,
                            frequency_penalty,
                            repeat_penalty,
                            penalty_last_n,
                        );
                        let stop_tokens = stop_tokens.unwrap_or_else(Vec::new);

                        // Load model if path provided
                        if let Some(path_str) = model_path {
                            let path = PathBuf::from(path_str);
                            if let Err(e) = state.load_model_if_needed(path, context_size, backend)
                            {
                                send_response(&Response::Response {
                                    text: String::new(),
                                    error: Some(format!("Failed to load model: {}", e)),
                                })?;
                                continue;
                            }
                        }

                        // Generate response with sampling parameters
                        match state.generate(prompt, max_tokens, sampling, stop_tokens) {
                            Ok(text) => {
                                send_response(&Response::Response { text, error: None })?;
                            }
                            Err(e) => {
                                send_response(&Response::Response {
                                    text: String::new(),
                                    error: Some(format!("Generation failed: {}", e)),
                                })?;
                            }
                        }
                    }
                    Ok(Request::Prepare {
                        model_path,
                        context_size,
                        backend,
                    }) => {
                        let context_size = context_size.unwrap_or(2048);
                        let backend = backend::BackendRequest::parse(backend.as_deref());

                        let path = PathBuf::from(model_path);
                        match state.load_model_if_needed(path, context_size, backend) {
                            Ok(report) => {
                                send_response(&Response::Prepared {
                                    requested: report.requested,
                                    actual: report.actual,
                                    fallback: report.fell_back,
                                })?;
                            }
                            Err(e) => {
                                send_response(&Response::Error {
                                    message: format!("Failed to load model: {}", e),
                                })?;
                            }
                        }
                    }
                    Ok(Request::Ping) => {
                        state.update_activity();
                        send_response(&Response::Pong {
                            protocol: PROTOCOL_VERSION,
                        })?;
                    }
                    Ok(Request::Shutdown) => {
                        eprintln!("🛑 Shutdown requested");
                        send_response(&Response::Goodbye)?;
                        break;
                    }
                    Err(e) => {
                        eprintln!("❌ Failed to parse request: {}", e);
                        send_response(&Response::Error {
                            message: format!("Invalid request: {}", e),
                        })?;
                    }
                }
            }
            Err(e) => {
                eprintln!("❌ Error reading stdin: {}", e);
                break;
            }
        }
    }

    eprintln!("👋 llama-helper exiting");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generate_request_defaults_penalties_when_omitted() {
        let json =
            r#"{"type":"generate","prompt":"summarize","temperature":0.5,"top_k":20,"top_p":0.8}"#;
        let request: Request = serde_json::from_str(json).unwrap();
        let Request::Generate {
            temperature,
            top_k,
            top_p,
            presence_penalty,
            frequency_penalty,
            repeat_penalty,
            penalty_last_n,
            ..
        } = request
        else {
            panic!("expected generate request");
        };

        let sampling = SamplingConfig::from_request(
            temperature,
            top_k,
            top_p,
            presence_penalty,
            frequency_penalty,
            repeat_penalty,
            penalty_last_n,
        );

        assert_eq!(sampling.presence_penalty, 0.0);
        assert_eq!(sampling.frequency_penalty, 0.0);
        assert_eq!(sampling.repeat_penalty, 1.0);
        assert_eq!(sampling.penalty_last_n, 0);
        assert!(!sampling.uses_penalties());
    }

    #[test]
    fn generate_request_deserializes_qwen_penalties() {
        let json = r#"{"type":"generate","prompt":"summarize","temperature":0.5,"top_k":20,"top_p":0.8,"presence_penalty":0.3,"frequency_penalty":0.0,"repeat_penalty":1.05,"penalty_last_n":256}"#;
        let request: Request = serde_json::from_str(json).unwrap();
        let Request::Generate {
            temperature,
            top_k,
            top_p,
            presence_penalty,
            frequency_penalty,
            repeat_penalty,
            penalty_last_n,
            ..
        } = request
        else {
            panic!("expected generate request");
        };

        let sampling = SamplingConfig::from_request(
            temperature,
            top_k,
            top_p,
            presence_penalty,
            frequency_penalty,
            repeat_penalty,
            penalty_last_n,
        );

        assert_eq!(sampling.temperature, 0.5);
        assert_eq!(sampling.top_k, 20);
        assert_eq!(sampling.top_p, 0.8);
        assert_eq!(sampling.presence_penalty, 0.3);
        assert_eq!(sampling.frequency_penalty, 0.0);
        assert_eq!(sampling.repeat_penalty, 1.05);
        assert_eq!(sampling.penalty_last_n, 256);
        assert!(sampling.uses_penalties());
    }

    #[test]
    fn generate_request_accepts_the_backend_field() {
        let json = r#"{"type":"generate","prompt":"summarize","backend":"vulkan"}"#;
        let request: Request = serde_json::from_str(json).unwrap();
        let Request::Generate { backend, .. } = request else {
            panic!("expected generate request");
        };
        assert_eq!(backend.as_deref(), Some("vulkan"));
        assert_eq!(
            crate::backend::BackendRequest::parse(backend.as_deref()),
            crate::backend::BackendRequest::Vulkan
        );
    }

    #[test]
    fn generate_request_without_backend_means_auto() {
        // Old clients predate the field; the sidecar must treat them as auto.
        let json = r#"{"type":"generate","prompt":"summarize"}"#;
        let request: Request = serde_json::from_str(json).unwrap();
        let Request::Generate { backend, .. } = request else {
            panic!("expected generate request");
        };
        assert_eq!(backend, None);
        assert_eq!(
            crate::backend::BackendRequest::parse(backend.as_deref()),
            crate::backend::BackendRequest::Auto
        );
    }

    #[test]
    fn generate_request_tolerates_unknown_backend_and_fields() {
        // A future/buggy client may send anything: unknown backend tokens
        // degrade to auto, unknown fields are ignored (pre-06 behavior).
        let json = r#"{"type":"generate","prompt":"summarize","backend":"cuda","future_field":42}"#;
        let request: Request = serde_json::from_str(json).unwrap();
        let Request::Generate { backend, .. } = request else {
            panic!("expected generate request");
        };
        assert_eq!(
            crate::backend::BackendRequest::parse(backend.as_deref()),
            crate::backend::BackendRequest::Auto
        );
    }

    #[test]
    fn pong_carries_the_protocol_version() {
        let json = serde_json::to_string(&Response::Pong {
            protocol: PROTOCOL_VERSION,
        })
        .unwrap();
        assert_eq!(json, r#"{"type":"pong","protocol":3}"#);
    }

    #[test]
    fn prepare_request_deserializes_the_model_load_fields() {
        // Ticket 07: the app prepares the model eagerly (once per summary
        // job) so a backend fallback is known before generation starts.
        let json = r#"{"type":"prepare","model_path":"/models/a.gguf","context_size":4096,"backend":"vulkan"}"#;
        let request: Request = serde_json::from_str(json).unwrap();
        let Request::Prepare {
            model_path,
            context_size,
            backend,
        } = request
        else {
            panic!("expected prepare request");
        };
        assert_eq!(model_path, "/models/a.gguf");
        assert_eq!(context_size, Some(4096));
        assert_eq!(
            crate::backend::BackendRequest::parse(backend.as_deref()),
            crate::backend::BackendRequest::Vulkan
        );
    }

    #[test]
    fn prepare_request_tolerates_missing_backend_and_unknown_fields() {
        let json = r#"{"type":"prepare","model_path":"/models/a.gguf","future_field":42}"#;
        let request: Request = serde_json::from_str(json).unwrap();
        let Request::Prepare {
            context_size,
            backend,
            ..
        } = request
        else {
            panic!("expected prepare request");
        };
        assert_eq!(context_size, None);
        assert_eq!(
            crate::backend::BackendRequest::parse(backend.as_deref()),
            crate::backend::BackendRequest::Auto
        );
    }

    #[test]
    fn prepared_response_carries_the_backend_report() {
        let json = serde_json::to_string(&Response::Prepared {
            requested: "vulkan".to_string(),
            actual: "cpu".to_string(),
            fallback: true,
        })
        .unwrap();
        assert_eq!(
            json,
            r#"{"type":"prepared","requested":"vulkan","actual":"cpu","fallback":true}"#
        );
    }
}
