//! Black-box smoke for the llama-helper stdio protocol (spec Testing
//! Decision 1), `#[ignore]`d so CI never runs it — the prior art is
//! `frontend/src-tauri/tests/transcribecpp_live_smoke.rs`.
//!
//! The sidecar binary is driven as a black box over its public contract:
//! one spawned process, JSONL on stdin, JSONL on stdout, diagnostics on
//! stderr. Covers: `ping` reports the protocol version; `generate` accepts
//! the `backend` field and tolerates unknown fields; the Vulkan-less CPU
//! fallback (via `GGML_VK_VISIBLE_DEVICES=` — `GGML_DISABLE_VULKAN` is inert
//! for the dlopen'd module, see ticket 01) succeeds and `prepare` reports
//! requested=vulkan/actual=cpu before generation; switching `backend`
//! between requests reloads the model (stderr evidence).
//!
//! Requirements (each missing one prints SKIP and passes — the assertions
//! run only against the real pinned runtime):
//! - staged llama.cpp runtime: `LLAMA_RUNTIME_PATH` or the dev fallback
//!   `frontend/src-tauri/llama-runtime/` (from the crate root:
//!   `pnpm run stage:llama` in `frontend/`);
//! - a GGUF model: `SAMOBRANKA_LLAMA_SMOKE_MODEL` pointing at one (e.g. the
//!   golden-set `Qwen3.5-2B-Q4_K_M.gguf` or a small SmolLM2).
//!
//! Run with: `cargo test -p llama-helper --test protocol_smoke -- --ignored --nocapture`
//! (with the two environment variables above set).

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const PROTOCOL_VERSION: u64 = 3;
const LINE_TIMEOUT: Duration = Duration::from_secs(180);

fn staged_runtime_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("LLAMA_RUNTIME_PATH") {
        let path = PathBuf::from(dir);
        return has_llama_library(&path).then_some(path);
    }
    // The debug dev fallback of runtime.rs: frontend/src-tauri/llama-runtime
    // relative to this crate's manifest directory.
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("frontend")
        .join("src-tauri")
        .join("llama-runtime");
    has_llama_library(&dir).then_some(dir)
}

fn has_llama_library(dir: &Path) -> bool {
    ["libllama.so.1", "libllama.so", "llama.dll", "libllama.dylib"]
        .iter()
        .any(|name| dir.join(name).is_file())
}

fn smoke_model() -> Option<PathBuf> {
    let model = PathBuf::from(std::env::var_os("SAMOBRANKA_LLAMA_SMOKE_MODEL")?);
    model.is_file().then_some(model)
}

/// The sidecar as a black box: one child process, JSONL request/response
/// pairs on stdin/stdout, stderr drained to a buffer for assertions.
struct Sidecar {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    stderr: thread::JoinHandle<String>,
}

impl Sidecar {
    fn spawn(runtime_dir: &Path, extra_env: &[(&str, &str)]) -> Sidecar {
        let mut command = Command::new(env!("CARGO_BIN_EXE_llama-helper"));
        command
            .env("LLAMA_RUNTIME_PATH", runtime_dir)
            .env("LLAMA_IDLE_TIMEOUT", "600")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for (key, value) in extra_env {
            command.env(key, value);
        }
        let mut child = command.spawn().expect("spawn llama-helper");
        let stdin = child.stdin.take().expect("stdin");
        let stdout = BufReader::new(child.stdout.take().expect("stdout"));
        let stderr_pipe = child.stderr.take().expect("stderr");
        let stderr = thread::spawn(move || {
            let mut reader = BufReader::new(stderr_pipe);
            let mut log = String::new();
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap_or(0) > 0 {
                log.push_str(&line);
                line.clear();
            }
            log
        });
        Sidecar {
            child,
            stdin,
            stdout,
            stderr,
        }
    }

    fn request(&mut self, request: &serde_json::Value) -> serde_json::Value {
        writeln!(self.stdin, "{request}").expect("write request");
        self.stdin.flush().expect("flush request");
        let deadline = Instant::now() + LINE_TIMEOUT;
        let mut line = String::new();
        loop {
            line.clear();
            let read = self.stdout.read_line(&mut line).expect("read response line");
            assert!(read > 0, "sidecar closed stdout before answering {request}");
            let trimmed = line.trim();
            if trimmed.is_empty() {
                assert!(Instant::now() < deadline, "timeout waiting for {request}");
                continue;
            }
            assert!(Instant::now() < deadline, "timeout waiting for {request}");
            return serde_json::from_str(trimmed)
                .unwrap_or_else(|e| panic!("invalid JSON response {trimmed:?}: {e}"));
        }
    }

    /// Stop the process and return everything it wrote to stderr.
    fn finish(mut self) -> String {
        let _ = self.request(&serde_json::json!({ "type": "shutdown" }));
        let deadline = Instant::now() + LINE_TIMEOUT;
        while self.child.try_wait().ok().flatten().is_none() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(50));
        }
        let _ = self.child.wait();
        self.stderr.join().expect("join stderr reader")
    }
}

fn ping_ok(sidecar: &mut Sidecar) -> serde_json::Value {
    let pong = sidecar.request(&serde_json::json!({ "type": "ping" }));
    assert_eq!(pong.get("type").and_then(|t| t.as_str()), Some("pong"));
    assert_eq!(
        pong.get("protocol").and_then(|p| p.as_u64()),
        Some(PROTOCOL_VERSION),
        "pong must carry the protocol version (spec Testing Decision 1)"
    );
    pong
}

/// One process, all protocol-level assertions that share the loaded model.
fn happy_path(runtime_dir: &Path, model: &Path) {
    let mut sidecar = Sidecar::spawn(runtime_dir, &[]);
    ping_ok(&mut sidecar);

    // `backend` field accepted; unknown fields tolerated (serde default).
    let response = sidecar.request(&serde_json::json!({
        "type": "generate",
        "model_path": model.to_str().expect("utf-8 model path"),
        "prompt": "Reply with exactly: OK",
        "max_tokens": 8,
        "temperature": 0.0,
        "backend": "cpu",
        "some_future_field": {"ignored": true}
    }));
    assert_eq!(response.get("type").and_then(|t| t.as_str()), Some("response"));
    assert!(
        response.get("error").map(|e| e.is_null()).unwrap_or(true),
        "generate must succeed: {response:?}"
    );
    let text = response
        .get("text")
        .and_then(|t| t.as_str())
        .expect("response text");
    assert!(!text.trim().is_empty(), "generation produced no text");

    // Switching `backend` between requests reloads the model (stderr).
    let switch = sidecar.request(&serde_json::json!({
        "type": "generate",
        "model_path": model.to_str().expect("utf-8 model path"),
        "prompt": "Reply with exactly: OK",
        "max_tokens": 8,
        "temperature": 0.0,
        "backend": "vulkan"
    }));
    assert!(
        switch.get("error").map(|e| e.is_null()).unwrap_or(true),
        "generate after backend switch must succeed (upstream CPU degradation): {switch:?}"
    );
    let stderr = sidecar.finish();

    // Backend-isolation guard (the production crash fix): every backend the
    // registry loaded must come from the pinned runtime directory. A
    // load_backend line naming a path elsewhere means llama_backend_init's
    // guarded autoload fired (compiled-in GGML_BACKEND_DIR / the process's
    // exe dir / the cwd) and a foreign same-named module entered the process
    // — on Windows that foreign ggml-vulkan.dll shadows the pinned one
    // because LoadLibrary reuses the first loaded same-named module, which
    // is what crashed the sidecar with transcribe.cpp's GGML_ASSERT
    // "unsupported buffer type" (Samobranka.log). Release runtimes may
    // suppress these INFO lines, so an absence of load_backend lines passes.
    let runtime_prefix = runtime_dir.display().to_string();
    let stray: Vec<&str> = stderr
        .lines()
        .filter(|line| line.starts_with("load_backend: loaded"))
        .filter(|line| !line.contains(&runtime_prefix))
        .collect();
    assert!(
        stray.is_empty(),
        "a ggml backend was loaded outside the pinned runtime directory \
         ({runtime_prefix}) — the exe-dir/cwd autoload must stay suppressed:\n{}\n{stderr}",
        stray.join("\n")
    );

    let loads = stderr.matches("📥 Loading model:").count();
    assert!(
        loads >= 2,
        "backend switch must reload the model (expected >= 2 load lines, got {loads}):\n{stderr}"
    );
    assert!(
        stderr.contains("(backend: cpu)") && stderr.contains("(backend: vulkan)"),
        "the two loads must name the switched backends:\n{stderr}"
    );
    assert!(
        stderr.contains("requested compute backend 'vulkan'"),
        "the vulkan switch without a Vulkan device must log the requested-vs-actual WARN:\n{stderr}"
    );
}

/// Vulkan unavailable (no devices via GGML_VK_VISIBLE_DEVICES=): requesting
/// vulkan still generates successfully on CPU, and `prepare` reports the
/// degradation BEFORE generation (ticket 07's protocol v3 seam).
fn vulkanless_fallback(runtime_dir: &Path, model: &Path) {
    let mut sidecar = Sidecar::spawn(runtime_dir, &[("GGML_VK_VISIBLE_DEVICES", "")]);
    ping_ok(&mut sidecar);

    let model_str = model.to_str().expect("utf-8 model path");
    let prepared = sidecar.request(&serde_json::json!({
        "type": "prepare",
        "model_path": model_str,
        "backend": "vulkan"
    }));
    assert_eq!(
        prepared.get("type").and_then(|t| t.as_str()),
        Some("prepared"),
        "prepare must report the backend before generation: {prepared:?}"
    );
    assert_eq!(prepared.get("requested").and_then(|t| t.as_str()), Some("vulkan"));
    assert_eq!(prepared.get("actual").and_then(|t| t.as_str()), Some("cpu"));

    let response = sidecar.request(&serde_json::json!({
        "type": "generate",
        "model_path": model_str,
        "prompt": "Reply with exactly: OK",
        "max_tokens": 8,
        "temperature": 0.0,
        "backend": "vulkan"
    }));
    assert_eq!(response.get("type").and_then(|t| t.as_str()), Some("response"));
    assert!(
        response.get("error").map(|e| e.is_null()).unwrap_or(true),
        "generate with backend=vulkan must succeed on CPU without Vulkan devices: {response:?}"
    );
    assert!(!response["text"].as_str().unwrap_or("").trim().is_empty());

    // prepare with backend=cpu is an honest cpu/cpu match.
    let prepared_cpu = sidecar.request(&serde_json::json!({
        "type": "prepare",
        "model_path": model_str,
        "backend": "cpu"
    }));
    assert_eq!(prepared_cpu.get("requested").and_then(|t| t.as_str()), Some("cpu"));
    assert_eq!(prepared_cpu.get("actual").and_then(|t| t.as_str()), Some("cpu"));

    let stderr = sidecar.finish();
    assert!(
        stderr.contains("No devices found") || stderr.contains("requested compute backend 'vulkan'"),
        "stderr must show the Vulkan-less degradation diagnostics:\n{stderr}"
    );
}

#[test]
#[ignore = "live protocol smoke: requires the staged llama.cpp runtime and SAMOBRANKA_LLAMA_SMOKE_MODEL"]
fn black_box_protocol_over_the_real_binary() {
    let Some(runtime_dir) = staged_runtime_dir() else {
        eprintln!("SKIP: staged llama.cpp runtime not present (pnpm run stage:llama or LLAMA_RUNTIME_PATH)");
        return;
    };
    let Some(model) = smoke_model() else {
        eprintln!("SKIP: SAMOBRANKA_LLAMA_SMOKE_MODEL not set to an existing .gguf");
        return;
    };

    happy_path(&runtime_dir, &model);
    vulkanless_fallback(&runtime_dir, &model);
}
