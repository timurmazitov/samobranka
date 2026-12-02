//! Inference engine over the raw FFI: model state, per-request context,
//! batch and sampler chain. Mirrors the historic llama-cpp-2 engine's
//! observable behavior — context-size/threads logic, prompt batching with
//! logits on the last token, sampler chain order, eog/stop-token handling,
//! stderr statistics — on the pinned llama.cpp v1.1.0 C API.
//!
//! v1.1.0 API-surface decisions (the removed/deprecated list):
//! - `llama_init_from_model` instead of the removed
//!   `llama_new_context_with_model`;
//! - `llama_batch_ext_*` + `llama_process(LLAMA_PROCESS_TYPE_DECODE)`
//!   instead of the deprecated `llama_batch`/`llama_decode`;
//! - `llama_vocab_is_eog` instead of the removed `llama_token_eog`;
//! - `llama_token_to_piece` takes the vocab, not the context;
//! - `llama_sampler_init_penalties` takes 5 arguments (`n_vocab` first);
//! - no explicit `llama_sampler_accept` after `llama_sampler_sample`: the
//!   v1.1.0 `llama_sampler_sample` accepts the sampled token internally
//!   (llama-sampler.cpp), so the chain state advances exactly once per
//!   token.

use std::ffi::CString;
use std::path::{Path, PathBuf};
use std::ptr::NonNull;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use anyhow::{bail, Context as AnyhowContext, Result};

use crate::backend::{self, BackendRequest};
use crate::ffi::{
    llama_batch_ext, llama_context, llama_model, llama_sampler, llama_token, llama_vocab, LlamaApi,
    LlamaRuntime, LLAMA_PROCESS_TYPE_DECODE,
};
use crate::layers;
use crate::sampling::{sampling_plan, SamplingConfig, SamplingPlan};

// ============================================================================
// Model State Management
// ============================================================================

/// Whether a generate request needs a (re)load: nothing is loaded yet, or
/// the model path, context size or requested compute backend changed since
/// the last load. The backend comparison is what applies a new «режим
/// вычислений» setting from the next generation, in-process.
fn load_needed(
    loaded: Option<(&Path, u32, BackendRequest)>,
    path: &Path,
    context_size: u32,
    backend: BackendRequest,
) -> bool {
    match loaded {
        Some((loaded_path, loaded_context_size, loaded_backend)) => {
            loaded_path != path
                || loaded_context_size != context_size
                || loaded_backend != backend
        }
        None => true,
    }
}

/// What one load attempt produced: the loaded value plus the
/// requested-vs-actual backend report computed for it.
#[derive(Debug)]
pub struct LoadAttempt<T> {
    pub value: T,
    pub report: backend::BackendReport,
}

/// One planned load attempt: the backend token it targets — the selected GPU
/// device's backend (lowercased) when layers are offloaded, otherwise
/// `"cpu"` — plus the attempt's outcome. The token accompanies failures too:
/// it decides whether the managed CPU retry applies (only a failed non-CPU
/// attempt is retried — retrying a failed CPU attempt would repeat the
/// identical load) and names the attempted backend in the `prepare` report.
#[derive(Debug)]
pub struct PlannedAttempt<T> {
    pub attempted: String,
    pub result: Result<LoadAttempt<T>>,
}

/// The managed fallback's outcome: the loaded value, the backend token it
/// actually runs on, and whether the CPU retry was needed. `requested` is
/// what the `prepare` response reports under that name: the honored request
/// token when the first attempt succeeded (upstream degradation included —
/// the app compares it with `actual`), or the attempted GPU backend when the
/// managed retry produced the load (see [`backend::LoadedBackendReport`]).
#[derive(Debug)]
pub struct FallbackLoad<T> {
    pub value: T,
    pub requested: String,
    pub actual: String,
    pub fell_back: bool,
}

/// Loads through the injected `attempt` factory with the managed
/// Vulkan→CPU retry (the audio.cpp `create_session_with_fallback` pattern):
/// when model/context creation on a non-CPU backend fails — for any reason,
/// with no native error classification — the load is retried exactly once on
/// CPU. A failed attempt that already targeted the CPU is not retried (the
/// retry would repeat the identical load); when the retry also fails, the
/// retry's error is returned and both errors are in the log.
///
/// The retry is not sticky: nothing here caches the degradation, so the next
/// load (a new model, context size or backend, or a sidecar restart) tries
/// the requested mode again.
fn load_with_fallback<T>(
    requested: BackendRequest,
    mut attempt: impl FnMut(BackendRequest) -> PlannedAttempt<T>,
) -> Result<FallbackLoad<T>> {
    let first = attempt(requested);
    let attempted = first.attempted;
    match first.result {
        Ok(outcome) => Ok(FallbackLoad {
            value: outcome.value,
            requested: requested.as_str().to_string(),
            actual: outcome.report.actual,
            fell_back: false,
        }),
        Err(error) if attempted == "cpu" => Err(error),
        Err(error) => {
            eprintln!(
                "⚠️ WARN: model/context creation on the attempted '{attempted}' backend failed: {error:#}; falling back to 'cpu'"
            );
            match attempt(BackendRequest::Cpu).result {
                Ok(outcome) => Ok(FallbackLoad {
                    value: outcome.value,
                    requested: attempted,
                    actual: outcome.report.actual,
                    fell_back: true,
                }),
                Err(retry_error) => {
                    eprintln!(
                        "⚠️ WARN: the 'cpu' fallback attempt failed as well: {retry_error:#} \
                         (original '{attempted}' error: {error:#})"
                    );
                    Err(retry_error)
                }
            }
        }
    }
}

/// Conservative thread default: max(1, (cores / 2) + 2), so the UI thread is
/// never starved. Shared by the load-time validation context and the
/// per-request generation contexts.
fn default_threads() -> i32 {
    std::thread::available_parallelism()
        .map(|n| {
            let cores = n.get() as i32;
            ((cores / 2) + 2).max(1)
        })
        .unwrap_or(2)
}

/// Context params for a full-size KV cache and batch; one builder so the
/// load-time validation context and the per-request contexts can never
/// diverge.
fn context_params(
    api: &LlamaApi,
    context_size: u32,
    threads: i32,
) -> crate::ffi::llama_context_params {
    let mut params = unsafe { (api.context_default_params)() };
    params.n_ctx = context_size;
    params.n_batch = context_size;
    params.n_threads = threads;
    params.n_threads_batch = threads;
    params
}

pub struct ModelState {
    // Field order matters: the model must drop before the runtime, whose
    // Drop calls llama_backend_free.
    model: Option<Model>,
    model_path: Option<PathBuf>,
    context_size: u32,
    /// The backend the loaded model was loaded with (meaningful only while
    /// `model` is Some).
    backend: BackendRequest,
    /// The requested-vs-actual outcome of the current load (Some exactly
    /// while `model` is Some); a skipped reload re-reports it.
    loaded_report: Option<backend::LoadedBackendReport>,
    last_activity: Arc<AtomicU64>,
    runtime: LlamaRuntime,
}

impl ModelState {
    pub fn new() -> Result<Self> {
        let runtime = LlamaRuntime::load().context("Failed to load the llama.cpp runtime")?;
        Ok(Self {
            model: None,
            model_path: None,
            context_size: 2048,
            backend: BackendRequest::Auto,
            loaded_report: None,
            last_activity: Arc::new(AtomicU64::new(Self::current_timestamp())),
            runtime,
        })
    }

    fn current_timestamp() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
    }

    pub fn update_activity(&self) {
        self.last_activity
            .store(Self::current_timestamp(), Ordering::SeqCst);
    }

    pub fn seconds_since_activity(&self) -> u64 {
        Self::current_timestamp() - self.last_activity.load(Ordering::SeqCst)
    }

    /// Loads the model when path, context size or requested backend changed
    /// (see [`load_needed`]) and returns the load's backend report; a skipped
    /// reload re-reports the current load's outcome. The load goes through
    /// the managed Vulkan→CPU retry ([`load_with_fallback`]): one attempt
    /// validates model AND context creation on the requested backend, and a
    /// failure there is retried exactly once on CPU. The retry is not
    /// sticky — the stored backend stays the requested one, so nothing here
    /// turns a fallback into a preference; a later load trigger (new model,
    /// context size, backend, or a sidecar restart) tries the requested mode
    /// again.
    pub fn load_model_if_needed(
        &mut self,
        model_path: PathBuf,
        context_size: u32,
        backend: BackendRequest,
    ) -> Result<backend::LoadedBackendReport> {
        // Skip the reload only when nothing relevant changed (path, context
        // size AND requested backend — see load_needed).
        let loaded = self
            .model_path
            .as_deref()
            .map(|path| (path, self.context_size, self.backend));
        if !load_needed(loaded, &model_path, context_size, backend) {
            eprintln!("✓ Model already loaded");
            self.update_activity();
            return Ok(self
                .loaded_report
                .clone()
                .expect("a loaded model always has a backend report"));
        }

        eprintln!(
            "📥 Loading model: {} (backend: {})",
            model_path.display(),
            backend.as_str()
        );

        let runtime = &self.runtime;
        let path = model_path.as_path();
        let attempt = |attempt_backend: BackendRequest| -> PlannedAttempt<Model> {
            // GPU layers from the historic heuristic fed with the real free
            // VRAM of the device this attempt offloads to
            // (ggml_backend_dev_memory).
            let (gpu_layers, selected) =
                layers::default_gpu_layers(runtime, path, context_size, attempt_backend);

            // The token this attempt actually targets: the selected GPU
            // device's backend when layers are offloaded, otherwise the CPU.
            // Reported even when the load below fails — it decides the
            // managed retry and names the attempted backend in the report.
            let attempted = match (&selected, gpu_layers) {
                (Some(device), layers) if layers > 0 => device.backend.to_lowercase(),
                _ => "cpu".to_string(),
            };

            let result = (|| {
                // Requested-vs-actual backend comparison, computed for every
                // attempt; on the requested backend an upstream degradation
                // (no eligible device → CPU) is only logged, while a creation
                // FAILURE below drives the managed retry.
                let report = backend::report_actual_backend(
                    attempt_backend,
                    selected.as_ref().map(|device| device.backend.as_str()),
                    gpu_layers,
                );
                if report.mismatch {
                    eprintln!(
                        "⚠️ WARN: requested compute backend '{}' but the model will run on '{}'",
                        attempt_backend.as_str(),
                        report.actual
                    );
                } else {
                    eprintln!(
                        "   • Compute backend: requested {}, actual {}",
                        attempt_backend.as_str(),
                        report.actual
                    );
                }

                let model = Model::load(&runtime.api, path, gpu_layers)
                    .with_context(|| format!("unable to load model at {:?}", path))?;
                eprintln!(
                    "   • Model layers: {} total, {} offloaded",
                    model.n_layer(),
                    gpu_layers
                );

                // Validate context creation on this backend right away (the
                // ticket's "model/context creation"): per-request contexts are
                // built in generate(), so this throwaway one exists only to
                // surface a broken backend at load time, where the managed
                // retry can still heal it.
                let ctx = Context::new(
                    &runtime.api,
                    &model,
                    context_params(&runtime.api, context_size, default_threads()),
                )
                .context("unable to create the llama_context")?;
                drop(ctx);

                Ok(LoadAttempt { value: model, report })
            })();

            PlannedAttempt { attempted, result }
        };

        let FallbackLoad {
            value: model,
            requested,
            actual,
            fell_back,
        } = load_with_fallback(backend, attempt)?;

        self.model = Some(model);
        self.model_path = Some(model_path);
        self.context_size = context_size;
        self.backend = backend;
        self.loaded_report = Some(backend::LoadedBackendReport {
            requested,
            actual,
            fell_back,
        });
        self.update_activity();

        eprintln!("✅ Model loaded successfully");
        Ok(self
            .loaded_report
            .clone()
            .expect("the report was just stored"))
    }

    pub fn generate(
        &mut self,
        prompt: String,
        max_tokens: i32,
        sampling: SamplingConfig,
        stop_tokens: Vec<String>,
    ) -> Result<String> {
        let start_time = Instant::now();
        let model = self.model.as_ref().context("Model not loaded")?;
        let api = Arc::clone(&self.runtime.api);

        let ctx = Context::new(
            &api,
            model,
            context_params(&api, self.context_size, default_threads()),
        )
        .context("unable to create the llama_context")?;

        let vocab = model.vocab();
        let tokens_list = tokenize(&api, vocab, &prompt).context("failed to tokenize prompt")?;

        eprintln!("📝 Tokenized prompt: {} tokens", tokens_list.len());

        // The batch capacity comes from n_batch = context size, so long
        // prompts fit in one batch, like the old LlamaBatch::new(ctx, 1).
        let mut batch = BatchExt::new(&api, &ctx)?;

        let last_index = tokens_list.len() - 1;
        for (i, &token) in tokens_list.iter().enumerate() {
            let idx = batch.add_token(0, token)?;
            batch.set_pos(idx, i as i32)?;
            if i == last_index {
                batch.set_output_logits(idx, true)?;
            }
        }

        ctx.process(&batch)?;
        let prompt_time = start_time.elapsed();

        let n_prompt_tokens = tokens_list.len() as i32;
        let mut n_cur = n_prompt_tokens;
        let mut decoder = encoding_rs::UTF_8.new_decoder();
        let mut output = String::new();

        eprintln!("🔄 Starting generation (max_tokens: {})", max_tokens);

        let seed = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u32;
        let mut sampler = SamplerChain::build(&api, vocab, &sampling_plan(&sampling), seed)?;

        // Logits of the last prompt token on the first pass, then the only
        // token of each single-token batch.
        let mut sample_idx = last_index as i32;

        loop {
            // Check if we've generated enough tokens
            if (n_cur - n_prompt_tokens) >= max_tokens {
                eprintln!("✓ Reached max_tokens limit");
                break;
            }

            let token = sampler.sample(&ctx, sample_idx);

            if unsafe { (api.vocab_is_eog)(vocab, token) } {
                eprintln!(
                    "✓ End-of-generation token reached (generated {} chars)",
                    output.len()
                );
                break;
            }

            let output_bytes = token_to_piece_bytes(&api, vocab, token)?;

            let mut token_text = String::with_capacity(32);
            let _ = decoder.decode_to_string(&output_bytes, &mut token_text, false);
            output.push_str(&token_text);

            // Check for model-specific stop tokens
            let mut should_stop = false;
            for stop_token in &stop_tokens {
                if output.contains(stop_token) {
                    eprintln!(
                        "✓ Stop token '{}' detected (generated {} chars)",
                        stop_token,
                        output.len()
                    );
                    // Remove the stop token from output
                    output = output.replace(stop_token, "").trim_end().to_string();
                    should_stop = true;
                    break;
                }
            }
            if should_stop {
                break;
            }

            batch.clear();
            let idx = batch.add_token(0, token)?;
            batch.set_pos(idx, n_cur)?;
            batch.set_output_logits(idx, true)?;
            n_cur += 1;
            ctx.process(&batch)?;
            sample_idx = 0;
        }

        // Generation statistics
        let total_time = start_time.elapsed();
        let gen_time = total_time.saturating_sub(prompt_time);
        let output_tokens = (n_cur - n_prompt_tokens) as u64;
        let prompt_tokens = n_prompt_tokens as u64;

        let tokens_per_sec = if gen_time.as_secs_f64() > 0.0 {
            output_tokens as f64 / gen_time.as_secs_f64()
        } else {
            0.0
        };

        eprintln!("📊 Generation Statistics:");
        eprintln!("   • Prompt tokens: {}", prompt_tokens);
        eprintln!("   • Output tokens: {}", output_tokens);
        eprintln!("   • Prompt processing: {:.2}s", prompt_time.as_secs_f64());
        eprintln!("   • Generation time: {:.2}s", gen_time.as_secs_f64());
        eprintln!("   • Total time: {:.2}s", total_time.as_secs_f64());
        eprintln!("   • Speed: {:.2} tokens/sec", tokens_per_sec);

        self.update_activity();
        Ok(output)
    }
}

// ============================================================================
// RAII wrappers over the opaque handles
// ============================================================================

/// Opaque wrapper over `struct llama_model`.
struct Model {
    ptr: NonNull<llama_model>,
    api: Arc<LlamaApi>,
}

impl Model {
    fn load(api: &Arc<LlamaApi>, path: &Path, n_gpu_layers: u32) -> Result<Model> {
        let mut params = unsafe { (api.model_default_params)() };
        params.n_gpu_layers = i32::try_from(n_gpu_layers).unwrap_or(i32::MAX);

        let path_c = CString::new(path.to_string_lossy().as_bytes())
            .context("model path contains an interior NUL byte")?;
        let ptr = unsafe { (api.model_load_from_file)(path_c.as_ptr(), params) };
        let ptr = NonNull::new(ptr).context("llama_model_load_from_file returned null")?;
        Ok(Model {
            ptr,
            api: Arc::clone(api),
        })
    }

    fn vocab(&self) -> *const llama_vocab {
        unsafe { (self.api.model_get_vocab)(self.ptr.as_ptr()) }
    }

    fn n_layer(&self) -> i32 {
        unsafe { (self.api.model_n_layer)(self.ptr.as_ptr()) }
    }
}

impl Drop for Model {
    fn drop(&mut self) {
        unsafe { (self.api.model_free)(self.ptr.as_ptr()) }
    }
}

/// Opaque wrapper over `struct llama_context`; the model must outlive it.
struct Context {
    ptr: NonNull<llama_context>,
    api: Arc<LlamaApi>,
}

impl Context {
    fn new(
        api: &Arc<LlamaApi>,
        model: &Model,
        params: crate::ffi::llama_context_params,
    ) -> Result<Context> {
        let ptr = unsafe { (api.init_from_model)(model.ptr.as_ptr(), params) };
        let ptr = NonNull::new(ptr).context("llama_init_from_model returned null")?;
        Ok(Context {
            ptr,
            api: Arc::clone(api),
        })
    }

    /// `llama_process(LLAMA_PROCESS_TYPE_DECODE)`; any non-zero status is an
    /// error, like the old `llama_decode` wrapper.
    fn process(&self, batch: &BatchExt) -> Result<()> {
        let status = unsafe {
            (self.api.process)(
                self.ptr.as_ptr(),
                LLAMA_PROCESS_TYPE_DECODE,
                batch.ptr.as_ptr(),
            )
        };
        if status != 0 {
            bail!("llama_process(LLAMA_PROCESS_TYPE_DECODE) failed with status {status}");
        }
        Ok(())
    }
}

impl Drop for Context {
    fn drop(&mut self) {
        unsafe { (self.api.context_free)(self.ptr.as_ptr()) }
    }
}

/// Opaque wrapper over `struct llama_batch_ext`.
struct BatchExt {
    ptr: NonNull<llama_batch_ext>,
    api: Arc<LlamaApi>,
}

impl BatchExt {
    fn new(api: &Arc<LlamaApi>, ctx: &Context) -> Result<BatchExt> {
        let ptr = unsafe { (api.batch_ext_init)(ctx.ptr.as_ptr()) };
        let ptr = NonNull::new(ptr).context("llama_batch_ext_init returned null")?;
        Ok(BatchExt {
            ptr,
            api: Arc::clone(api),
        })
    }

    /// Adds a token for sequence 0; returns its batch index.
    fn add_token(&mut self, seq_id: i32, token: llama_token) -> Result<i32> {
        let idx = unsafe { (self.api.batch_ext_add_token)(self.ptr.as_ptr(), seq_id, token) };
        if idx < 0 {
            bail!("llama_batch_ext_add_token failed with code {idx}");
        }
        Ok(idx)
    }

    fn set_pos(&mut self, idx: i32, pos: i32) -> Result<()> {
        let ok = unsafe { (self.api.batch_ext_set_pos)(self.ptr.as_ptr(), idx, &pos) };
        if !ok {
            bail!("llama_batch_ext_set_pos rejected batch index {idx}");
        }
        Ok(())
    }

    fn set_output_logits(&mut self, idx: i32, value: bool) -> Result<()> {
        let ok = unsafe { (self.api.batch_ext_set_output_logits)(self.ptr.as_ptr(), idx, value) };
        if !ok {
            bail!("llama_batch_ext_set_output_logits rejected batch index {idx}");
        }
        Ok(())
    }

    fn clear(&mut self) {
        unsafe { (self.api.batch_ext_clear)(self.ptr.as_ptr()) }
    }
}

impl Drop for BatchExt {
    fn drop(&mut self) {
        unsafe { (self.api.batch_ext_free)(self.ptr.as_ptr()) }
    }
}

/// A sampler chain owning its samplers (the chain frees them on drop).
struct SamplerChain {
    ptr: NonNull<llama_sampler>,
    api: Arc<LlamaApi>,
}

impl SamplerChain {
    /// Builds the chain for the plan: penalties (when configured) → top_k →
    /// top_p → temp → dist(seed), or greedy when temperature <= 0 — the
    /// historic chain order.
    fn build(
        api: &Arc<LlamaApi>,
        vocab: *const llama_vocab,
        plan: &SamplingPlan,
        seed: u32,
    ) -> Result<SamplerChain> {
        let params = unsafe { (api.sampler_chain_default_params)() };
        let chain_ptr = unsafe { (api.sampler_chain_init)(params) };
        let chain = NonNull::new(chain_ptr).context("llama_sampler_chain_init returned null")?;
        let mut chain = SamplerChain {
            ptr: chain,
            api: Arc::clone(api),
        };

        let penalties = match plan {
            SamplingPlan::Greedy { penalties } => *penalties,
            SamplingPlan::Sampled { penalties, .. } => *penalties,
        };
        if let Some(penalties) = penalties {
            let n_vocab = unsafe { (api.vocab_n_tokens)(vocab) };
            let smpl = unsafe {
                (api.sampler_init_penalties)(
                    n_vocab,
                    penalties.last_n,
                    penalties.repeat,
                    penalties.frequency,
                    penalties.presence,
                )
            };
            chain.add(smpl, "llama_sampler_init_penalties")?;
        }

        match plan {
            SamplingPlan::Greedy { .. } => {
                let smpl = unsafe { (api.sampler_init_greedy)() };
                chain.add(smpl, "llama_sampler_init_greedy")?;
            }
            SamplingPlan::Sampled {
                top_k,
                top_p,
                temperature,
                ..
            } => {
                let smpl = unsafe { (api.sampler_init_top_k)(*top_k) };
                chain.add(smpl, "llama_sampler_init_top_k")?;
                let smpl = unsafe { (api.sampler_init_top_p)(*top_p, 1) };
                chain.add(smpl, "llama_sampler_init_top_p")?;
                let smpl = unsafe { (api.sampler_init_temp)(*temperature) };
                chain.add(smpl, "llama_sampler_init_temp")?;
                let smpl = unsafe { (api.sampler_init_dist)(seed) };
                chain.add(smpl, "llama_sampler_init_dist")?;
            }
        }

        Ok(chain)
    }

    /// The chain takes ownership of the sampler.
    fn add(&mut self, smpl: *mut llama_sampler, what: &'static str) -> Result<()> {
        let smpl = NonNull::new(smpl).with_context(|| format!("{what} returned null"))?;
        unsafe { (self.api.sampler_chain_add)(self.ptr.as_ptr(), smpl.as_ptr()) };
        Ok(())
    }

    /// Samples the next token; the v1.1.0 `llama_sampler_sample` also
    /// accepts it into the chain (no separate accept call — see module
    /// docs).
    fn sample(&mut self, ctx: &Context, idx: i32) -> llama_token {
        unsafe { (self.api.sampler_sample)(self.ptr.as_ptr(), ctx.ptr.as_ptr(), idx) }
    }
}

impl Drop for SamplerChain {
    fn drop(&mut self) {
        unsafe { (self.api.sampler_free)(self.ptr.as_ptr()) }
    }
}

// ============================================================================
// Tokenization helpers
// ============================================================================

/// `llama_tokenize` with `add_special = true, parse_special = true` — the
/// exact flags the old `str_to_token(prompt, AddBos::Always)` used.
fn tokenize(api: &LlamaApi, vocab: *const llama_vocab, text: &str) -> Result<Vec<llama_token>> {
    let text_c = CString::new(text).context("prompt contains an interior NUL byte")?;
    let text_len = text_c.as_bytes().len() as i32;

    // Sizing call: with n_tokens_max = 0 the API returns the negative of the
    // required token count.
    let needed = unsafe {
        (api.tokenize)(
            vocab,
            text_c.as_ptr(),
            text_len,
            std::ptr::null_mut(),
            0,
            true,
            true,
        )
    };
    if needed == i32::MIN {
        bail!("llama_tokenize overflowed for a {} byte prompt", text_len);
    }
    let count = if needed < 0 { -needed } else { needed };
    let mut tokens = vec![0 as llama_token; count as usize];

    let n = unsafe {
        (api.tokenize)(
            vocab,
            text_c.as_ptr(),
            text_len,
            tokens.as_mut_ptr(),
            tokens.len() as i32,
            true,
            true,
        )
    };
    if n < 0 {
        bail!("llama_tokenize failed with code {n}");
    }
    tokens.truncate(n as usize);
    Ok(tokens)
}

/// `llama_token_to_piece` with the historic retry: 32-byte buffer first,
/// then the required size when the piece does not fit. `lstrip = 0`,
/// `special = true`, as the old binding called it.
fn token_to_piece_bytes(
    api: &LlamaApi,
    vocab: *const llama_vocab,
    token: llama_token,
) -> Result<Vec<u8>> {
    let mut buf = vec![0u8; 32];
    let n = unsafe {
        (api.token_to_piece)(
            vocab,
            token,
            buf.as_mut_ptr().cast(),
            buf.len() as i32,
            0,
            true,
        )
    };
    if n >= 0 {
        buf.truncate(n as usize);
        return Ok(buf);
    }

    let required: usize = n
        .checked_neg()
        .context("Invalid token piece buffer size")?
        .try_into()
        .context("Invalid token piece buffer size")?;
    buf.resize(required, 0);
    let n = unsafe {
        (api.token_to_piece)(
            vocab,
            token,
            buf.as_mut_ptr().cast(),
            required as i32,
            0,
            true,
        )
    };
    if n < 0 {
        bail!("llama_token_to_piece failed for token {token} with code {n}");
    }
    buf.truncate(n as usize);
    Ok(buf)
}

#[cfg(test)]
mod tests {
    // Live smoke against the staged runtime when present (debug builds stage
    // it via `pnpm run stage:llama`, or point LLAMA_RUNTIME_PATH at one).
    // `#[ignore]`d so CI never runs it; requires a GGUF model via
    // LLAMA_HELPER_SMOKE_MODEL. Run with:
    //   LLAMA_HELPER_SMOKE_MODEL=/path/model.gguf \
    //     cargo test -p llama-helper -- --ignored --nocapture
    use super::*;
    use crate::backend::{BackendReport, BackendRequest};

    // ------------------------------------------------------------------
    // load_with_fallback: the managed Vulkan→CPU retry orchestration.
    // The attempt closure is injected, so the outcome cases are
    // unit-testable without a native runtime (the audio.cpp
    // create_session_with_fallback pattern).
    // ------------------------------------------------------------------

    /// One scripted step: the backend the attempt is expected to be called
    /// with, the token that attempt targets (a GPU backend, or "cpu" when
    /// nothing is offloaded), and its result — the loaded value plus the
    /// backend it actually runs on.
    struct ScriptedStep {
        expect_backend: &'static str,
        attempted: &'static str,
        result: Result<(&'static str, &'static str)>,
    }

    /// An attempt factory that replays scripted steps and records the
    /// backends it was called with, in order.
    struct ScriptedAttempts {
        calls: Vec<BackendRequest>,
        script: Vec<ScriptedStep>,
    }

    impl ScriptedAttempts {
        fn new(script: Vec<ScriptedStep>) -> Self {
            Self {
                calls: Vec::new(),
                script,
            }
        }

        fn attempt(&mut self, backend: BackendRequest) -> PlannedAttempt<&'static str> {
            self.calls.push(backend);
            let step = self.script.remove(0);
            assert_eq!(
                step.expect_backend,
                backend.as_str(),
                "attempt #{} was scripted for a different backend",
                self.calls.len()
            );
            let result = step.result.map(|(value, actual)| LoadAttempt {
                value,
                report: BackendReport {
                    actual: actual.to_string(),
                    mismatch: false,
                },
            });
            PlannedAttempt {
                attempted: step.attempted.to_string(),
                result,
            }
        }
    }

    #[test]
    fn fallback_success_on_the_first_attempt_does_not_retry() {
        let mut factory = ScriptedAttempts::new(vec![ScriptedStep {
            expect_backend: "vulkan",
            attempted: "vulkan",
            result: Ok(("model", "vulkan")),
        }]);

        let loaded = load_with_fallback(BackendRequest::Vulkan, |backend| {
            factory.attempt(backend)
        })
        .expect("the first attempt succeeds");

        assert_eq!(factory.calls, vec![BackendRequest::Vulkan]);
        assert_eq!(loaded.value, "model");
        assert_eq!(loaded.requested, "vulkan");
        assert_eq!(loaded.actual, "vulkan");
        assert!(!loaded.fell_back);
    }

    #[test]
    fn a_degraded_first_attempt_keeps_the_request_token_as_requested() {
        // Upstream degradation: vulkan was requested, no eligible device
        // registered, the load succeeds on the CPU without any retry. The
        // report keeps requested="vulkan" so the app sees requested≠actual
        // and owes the warning event — no fallback flag needed.
        let mut factory = ScriptedAttempts::new(vec![ScriptedStep {
            expect_backend: "vulkan",
            attempted: "cpu",
            result: Ok(("model", "cpu")),
        }]);

        let loaded = load_with_fallback(BackendRequest::Vulkan, |backend| {
            factory.attempt(backend)
        })
        .expect("the degraded load succeeds");

        assert_eq!(factory.calls, vec![BackendRequest::Vulkan]);
        assert_eq!(loaded.requested, "vulkan");
        assert_eq!(loaded.actual, "cpu");
        assert!(!loaded.fell_back);
    }

    #[test]
    fn fallback_retries_once_on_cpu_and_reports_the_fallback() {
        let mut factory = ScriptedAttempts::new(vec![
            ScriptedStep {
                expect_backend: "vulkan",
                attempted: "vulkan",
                result: Err(anyhow::anyhow!("vulkan device lost")),
            },
            ScriptedStep {
                expect_backend: "cpu",
                attempted: "cpu",
                result: Ok(("model", "cpu")),
            },
        ]);

        let loaded = load_with_fallback(BackendRequest::Vulkan, |backend| {
            factory.attempt(backend)
        })
        .expect("the cpu retry succeeds");

        assert_eq!(
            factory.calls,
            vec![BackendRequest::Vulkan, BackendRequest::Cpu]
        );
        assert_eq!(loaded.value, "model");
        assert_eq!(loaded.requested, "vulkan");
        assert_eq!(loaded.actual, "cpu");
        assert!(loaded.fell_back);
    }

    #[test]
    fn fallback_returns_the_retry_error_when_both_attempts_fail() {
        let mut factory = ScriptedAttempts::new(vec![
            ScriptedStep {
                expect_backend: "vulkan",
                attempted: "vulkan",
                result: Err(anyhow::anyhow!("vulkan device lost")),
            },
            ScriptedStep {
                expect_backend: "cpu",
                attempted: "cpu",
                result: Err(anyhow::anyhow!("cpu load failed too")),
            },
        ]);

        let error = load_with_fallback(BackendRequest::Vulkan, |backend| {
            factory.attempt(backend)
        })
        .expect_err("both attempts fail");

        assert_eq!(
            factory.calls,
            vec![BackendRequest::Vulkan, BackendRequest::Cpu],
            "exactly one retry, on cpu"
        );
        assert!(
            error.to_string().contains("cpu load failed too"),
            "the retry's error is returned (both errors are in the log): {error}"
        );
    }

    #[test]
    fn fallback_does_not_retry_a_cpu_request() {
        let mut factory = ScriptedAttempts::new(vec![ScriptedStep {
            expect_backend: "cpu",
            attempted: "cpu",
            result: Err(anyhow::anyhow!("cpu load failed")),
        }]);

        let error = load_with_fallback(BackendRequest::Cpu, |backend| factory.attempt(backend))
            .expect_err("the cpu attempt fails");

        assert_eq!(factory.calls, vec![BackendRequest::Cpu]);
        assert!(error.to_string().contains("cpu load failed"));
    }

    #[test]
    fn fallback_does_not_retry_when_the_failed_attempt_already_targeted_cpu() {
        // An explicit vulkan request on a machine with no eligible device
        // plans a CPU load; when THAT fails, a "retry on cpu" would repeat
        // the identical load — the retry applies to failed non-CPU attempts
        // only (the ticket's «ошибка создания на не-CPU бэкенде»).
        let mut factory = ScriptedAttempts::new(vec![ScriptedStep {
            expect_backend: "vulkan",
            attempted: "cpu",
            result: Err(anyhow::anyhow!("corrupt model file")),
        }]);

        let error = load_with_fallback(BackendRequest::Vulkan, |backend| {
            factory.attempt(backend)
        })
        .expect_err("the cpu-planned attempt fails");

        assert_eq!(factory.calls, vec![BackendRequest::Vulkan]);
        assert!(error.to_string().contains("corrupt model file"));
    }

    #[test]
    fn fallback_in_auto_mode_retries_and_reports_the_attempted_backend() {
        // Auto's first attempt picks the best registered device; when that
        // attempt itself fails (a broken driver that still registers), the
        // managed retry on strict CPU is what keeps story 3 («конспект всё
        // равно получен») true. The report names the ATTEMPTED backend —
        // the diarization discipline — so the warning toast says "vulkan is
        // unavailable", never "auto is unavailable".
        let mut factory = ScriptedAttempts::new(vec![
            ScriptedStep {
                expect_backend: "auto",
                attempted: "vulkan",
                result: Err(anyhow::anyhow!("gpu init crashed")),
            },
            ScriptedStep {
                expect_backend: "cpu",
                attempted: "cpu",
                result: Ok(("model", "cpu")),
            },
        ]);

        let loaded = load_with_fallback(BackendRequest::Auto, |backend| {
            factory.attempt(backend)
        })
        .expect("the cpu retry succeeds");

        assert_eq!(factory.calls, vec![BackendRequest::Auto, BackendRequest::Cpu]);
        assert!(loaded.fell_back);
        assert_eq!(loaded.requested, "vulkan");
        assert_eq!(loaded.actual, "cpu");
    }

    #[test]
    fn load_needed_when_nothing_is_loaded() {
        let path = Path::new("/models/a.gguf");
        assert!(load_needed(None, path, 2048, BackendRequest::Auto));
    }

    #[test]
    fn load_skipped_only_when_path_context_and_backend_all_match() {
        let path = Path::new("/models/a.gguf");
        let loaded = Some((path, 2048, BackendRequest::Vulkan));
        assert!(!load_needed(loaded, path, 2048, BackendRequest::Vulkan));
        // The ticket-06 rule: a backend change alone forces a reload, so the
        // new compute-mode setting applies from the next generation without
        // an app restart.
        assert!(load_needed(loaded, path, 2048, BackendRequest::Cpu));
        assert!(load_needed(loaded, path, 2048, BackendRequest::Auto));
        assert!(load_needed(loaded, path, 4096, BackendRequest::Vulkan));
        assert!(load_needed(loaded, Path::new("/models/b.gguf"), 2048, BackendRequest::Vulkan));
    }

    fn smoke_model() -> Option<PathBuf> {
        let path = PathBuf::from(std::env::var_os("LLAMA_HELPER_SMOKE_MODEL")?);
        path.is_file().then_some(path)
    }

    #[test]
    #[ignore = "live native smoke: requires the staged llama.cpp runtime and LLAMA_HELPER_SMOKE_MODEL"]
    fn staged_runtime_loads_a_model_and_generates() {
        let Some(model_path) = smoke_model() else {
            eprintln!("SKIP: LLAMA_HELPER_SMOKE_MODEL not set or missing");
            return;
        };

        let mut state = ModelState::new().expect("staged runtime loads and passes the gate");
        state
            .load_model_if_needed(model_path, 512, BackendRequest::Auto)
            .expect("model loads");
        let text = state
            .generate(
                "The capital of France is".to_string(),
                8,
                SamplingConfig::from_request(Some(0.0), None, None, None, None, None, None),
                Vec::new(),
            )
            .expect("generation succeeds");
        eprintln!("generated: {text:?}");
        assert!(
            !text.trim().is_empty(),
            "greedy generation must produce text"
        );
    }
}
