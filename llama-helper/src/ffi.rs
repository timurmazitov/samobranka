//! Raw `extern "C"` bindings to the pinned llama.cpp runtime (release
//! v1.1.0, nightly b12774), loaded with libloading — there are no official
//! Rust bindings for the v1.x C API. Every signature below is copied from
//! the pinned headers (`include/llama.h`, `ggml/include/ggml-backend.h` at
//! tag v1.1.0); the `#[repr(C)]` struct layouts are cross-checked against
//! the C compiler in the unit tests.
//!
//! ABI gate (mirrors the transcribe.cpp gate-before-use discipline):
//! 1. `llama_version()` must report the pinned version line
//!    ([`check_llama_version`]) — checked before any other call;
//! 2. after `ggml_backend_load_all_from_path`, at least one CPU device must
//!    be registered. Upstream enforces the backend-module ABI internally
//!    (`load_backend` rejects modules whose `api_version` differs from
//!    `GGML_BACKEND_API_VERSION` = 3, ggml-backend-impl.h — not an installed
//!    header, so there is no public symbol to query; a module set built
//!    against another ABI registers zero devices and trips this gate).
//!
//! The symbol set is deliberately minimal: exactly what model load, one
//! generation loop, the sampler chain and device diagnostics need.

#![allow(non_camel_case_types)]

use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::path::Path;
use std::sync::Arc;

use crate::backend::BackendRequest;
use crate::error::FfiError;
use crate::runtime::{
    find_library, GGML_BASE_LIBRARY_NAMES, GGML_LIBRARY_NAMES, LLAMA_LIBRARY_NAMES,
};

/// Pinned upstream version: release v1.1.0 (which points at nightly
/// b12774). At the tag, `llama_version()` returns "1.1.0-dev"
/// (`LLAMA_VERSION_BASE "-dev"`, CMakeLists.txt); a release-tagged build of
/// the same commit would return "1.1.0".
pub const LLAMA_PINNED_VERSION: &str = "1.1.0";

/// The ggml backend-module ABI version the pinned runtime is built against
/// (`GGML_BACKEND_API_VERSION` in ggml/src/ggml-backend-impl.h at v1.1.0).
/// Not queryable through a public symbol; enforced by upstream's
/// `load_backend` and observed by the post-load device gate (module docs).
pub const GGML_BACKEND_API_VERSION: u32 = 3;

/// The explicit preload sequence as per-OS file-name sets, dependency-safe
/// on every platform: each library precedes every library that imports it
/// (`ggml-base` has no ggml-family imports, `ggml` imports `ggml-base`,
/// `libllama` imports both; the per-ISA backend modules come last, via
/// `ggml_backend_load_all_from_path`). Windows binds a same-named import to
/// the first loaded copy process-wide and otherwise searches the
/// application directory before the module's own — loading in this order
/// keeps every import on the runtime directory's copies even with a foreign
/// ggml set next to the executable (the transcribe.cpp runtime ships
/// identical ggml*.dll names flat in the install root; ticket 11).
pub fn preload_order() -> [&'static [&'static str]; 3] {
    [
        GGML_BASE_LIBRARY_NAMES,
        GGML_LIBRARY_NAMES,
        LLAMA_LIBRARY_NAMES,
    ]
}

// ---------------------------------------------------------------------------
// Scalar and opaque handle types (llama.h / ggml-backend.h)
// ---------------------------------------------------------------------------

pub type llama_token = i32;
pub type llama_pos = i32;
pub type llama_seq_id = i32;

pub enum llama_model {}
pub enum llama_context {}
pub enum llama_vocab {}
pub enum llama_sampler {}
pub enum llama_batch_ext {}

/// `ggml_backend_dev_t` / `ggml_backend_reg_t` (opaque pointers).
pub type ggml_backend_dev_t = *mut c_void;
pub type ggml_backend_reg_t = *mut c_void;

/// `enum llama_process_type` (llama.h).
pub const LLAMA_PROCESS_TYPE_DECODE: c_int = 1;

/// `enum ggml_backend_dev_type` (ggml-backend.h).
pub const GGML_BACKEND_DEVICE_TYPE_CPU: c_int = 0;
pub const GGML_BACKEND_DEVICE_TYPE_GPU: c_int = 1;
pub const GGML_BACKEND_DEVICE_TYPE_IGPU: c_int = 2;

// ---------------------------------------------------------------------------
// Plain-old-data structs shared with the C ABI (layouts verified against the
// v1.1.0 headers with the C compiler — see the unit tests)
// ---------------------------------------------------------------------------

pub type llama_progress_callback = Option<unsafe extern "C" fn(f32, *mut c_void) -> bool>;
pub type ggml_backend_sched_eval_callback =
    Option<unsafe extern "C" fn(*mut c_void, bool, *mut c_void) -> bool>;
pub type ggml_abort_callback = Option<unsafe extern "C" fn(*mut c_void) -> bool>;

/// `struct llama_model_params` (llama.h). Built via
/// `llama_model_default_params`, then `n_gpu_layers` is overridden.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct llama_model_params {
    pub devices: *mut ggml_backend_dev_t,
    pub tensor_buft_overrides: *const c_void,
    pub n_gpu_layers: i32,
    pub split_mode: c_int,
    pub load_mode: c_int,
    pub lazy_mode: c_int,
    pub main_gpu: i32,
    pub tensor_split: *const f32,
    pub progress_callback: llama_progress_callback,
    pub progress_callback_user_data: *mut c_void,
    pub kv_overrides: *const c_void,
    pub vocab_only: bool,
    pub check_tensors: bool,
    pub use_extra_bufts: bool,
    pub no_host: bool,
    pub no_alloc: bool,
    pub load_mtp: bool,
}

/// `struct llama_context_params` (llama.h). Built via
/// `llama_context_default_params`, then `n_ctx`, `n_batch`, `n_threads` and
/// `n_threads_batch` are overridden.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct llama_context_params {
    pub n_ctx: u32,
    pub n_batch: u32,
    pub n_ubatch: u32,
    pub n_seq_max: u32,
    pub n_rs_seq: u32,
    pub n_outputs_max: u32,
    pub n_outputs_max_per_seq: u32,
    pub n_threads: i32,
    pub n_threads_batch: i32,
    pub ctx_type: c_int,
    pub rope_scaling_type: c_int,
    pub pooling_type: c_int,
    pub attention_type: c_int,
    pub flash_attn_type: c_int,
    pub rope_freq_base: f32,
    pub rope_freq_scale: f32,
    pub yarn_ext_factor: f32,
    pub yarn_attn_factor: f32,
    pub yarn_beta_fast: f32,
    pub yarn_beta_slow: f32,
    pub yarn_orig_ctx: u32,
    pub cb_eval: ggml_backend_sched_eval_callback,
    pub cb_eval_user_data: *mut c_void,
    pub type_k: c_int,
    pub type_v: c_int,
    pub moe_cache_size: usize,
    pub moe_cache_cpu_share: f32,
    pub abort_callback: ggml_abort_callback,
    pub abort_callback_data: *mut c_void,
    pub embeddings: bool,
    pub offload_kqv: bool,
    pub no_perf: bool,
    pub op_offload: bool,
    pub swa_full: bool,
    pub kv_unified: bool,
    pub samplers: *mut c_void,
    pub n_samplers: usize,
    pub ctx_other: *mut llama_context,
}

/// `struct llama_sampler_chain_params` (llama.h).
#[repr(C)]
#[derive(Clone, Copy)]
pub struct llama_sampler_chain_params {
    pub no_perf: bool,
}

// ---------------------------------------------------------------------------
// Function pointer types (signatures from the pinned headers)
// ---------------------------------------------------------------------------

type FnLlamaVersion = unsafe extern "C" fn() -> *const c_char;
type FnBackendInit = unsafe extern "C" fn();
type FnBackendFree = unsafe extern "C" fn();
type FnModelDefaultParams = unsafe extern "C" fn() -> llama_model_params;
type FnModelLoadFromFile =
    unsafe extern "C" fn(*const c_char, llama_model_params) -> *mut llama_model;
type FnModelFree = unsafe extern "C" fn(*mut llama_model);
type FnModelGetVocab = unsafe extern "C" fn(*const llama_model) -> *const llama_vocab;
type FnModelNLayer = unsafe extern "C" fn(*const llama_model) -> c_int;
type FnContextDefaultParams = unsafe extern "C" fn() -> llama_context_params;
type FnInitFromModel =
    unsafe extern "C" fn(*mut llama_model, llama_context_params) -> *mut llama_context;
type FnContextFree = unsafe extern "C" fn(*mut llama_context);
type FnTokenize = unsafe extern "C" fn(
    *const llama_vocab,
    *const c_char,
    c_int,
    *mut llama_token,
    c_int,
    bool,
    bool,
) -> c_int;
type FnTokenToPiece =
    unsafe extern "C" fn(*const llama_vocab, llama_token, *mut c_char, c_int, c_int, bool) -> c_int;
type FnVocabIsEog = unsafe extern "C" fn(*const llama_vocab, llama_token) -> bool;
type FnVocabNTokens = unsafe extern "C" fn(*const llama_vocab) -> c_int;
type FnBatchExtInit = unsafe extern "C" fn(*mut llama_context) -> *mut llama_batch_ext;
type FnBatchExtFree = unsafe extern "C" fn(*mut llama_batch_ext);
type FnBatchExtClear = unsafe extern "C" fn(*mut llama_batch_ext);
type FnBatchExtAddToken =
    unsafe extern "C" fn(*mut llama_batch_ext, llama_seq_id, llama_token) -> c_int;
type FnBatchExtSetPos = unsafe extern "C" fn(*mut llama_batch_ext, c_int, *const llama_pos) -> bool;
type FnBatchExtSetOutputLogits = unsafe extern "C" fn(*mut llama_batch_ext, c_int, bool) -> bool;
type FnProcess = unsafe extern "C" fn(*mut llama_context, c_int, *mut llama_batch_ext) -> c_int;
type FnSamplerChainDefaultParams = unsafe extern "C" fn() -> llama_sampler_chain_params;
type FnSamplerChainInit = unsafe extern "C" fn(llama_sampler_chain_params) -> *mut llama_sampler;
type FnSamplerChainAdd = unsafe extern "C" fn(*mut llama_sampler, *mut llama_sampler);
type FnSamplerFree = unsafe extern "C" fn(*mut llama_sampler);
type FnSamplerSample =
    unsafe extern "C" fn(*mut llama_sampler, *mut llama_context, c_int) -> llama_token;
type FnSamplerInitPenalties =
    unsafe extern "C" fn(c_int, c_int, f32, f32, f32) -> *mut llama_sampler;
type FnSamplerInitTopK = unsafe extern "C" fn(c_int) -> *mut llama_sampler;
type FnSamplerInitTopP = unsafe extern "C" fn(f32, usize) -> *mut llama_sampler;
type FnSamplerInitTemp = unsafe extern "C" fn(f32) -> *mut llama_sampler;
type FnSamplerInitDist = unsafe extern "C" fn(u32) -> *mut llama_sampler;
type FnSamplerInitGreedy = unsafe extern "C" fn() -> *mut llama_sampler;

type FnBackendLoadAllFromPath = unsafe extern "C" fn(*const c_char);
type FnBackendDevCount = unsafe extern "C" fn() -> usize;
type FnBackendDevGet = unsafe extern "C" fn(usize) -> ggml_backend_dev_t;
type FnBackendDevByType = unsafe extern "C" fn(c_int) -> ggml_backend_dev_t;
type FnBackendDevType = unsafe extern "C" fn(ggml_backend_dev_t) -> c_int;
type FnBackendDevName = unsafe extern "C" fn(ggml_backend_dev_t) -> *const c_char;
type FnBackendDevBackendReg = unsafe extern "C" fn(ggml_backend_dev_t) -> ggml_backend_reg_t;
type FnBackendRegName = unsafe extern "C" fn(ggml_backend_reg_t) -> *const c_char;
type FnBackendDevMemory = unsafe extern "C" fn(ggml_backend_dev_t, *mut usize, *mut usize);

// ---------------------------------------------------------------------------
// Loaded libraries
// ---------------------------------------------------------------------------

/// Loads one runtime library with the platform-appropriate loader flags.
///
/// On Windows this is `LoadLibraryExW` with `LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR
/// | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS`: the loaded module's own imports then
/// resolve from the module's directory first, so a foreign same-named DLL in
/// the application directory (the transcribe.cpp runtime's ggml*.dll, ticket
/// 11) cannot satisfy them. The preload order ([`preload_order`]) covers the
/// rest — a library enters the process only after every library it imports,
/// and Windows reuses the first loaded same-named module for later imports.
/// Elsewhere plain `dlopen` suffices: an already-loaded SONAME satisfies a
/// later dependency without any directory search.
///
/// # Safety
///
/// Same contract as [`libloading::Library::new`]: loading a native library
/// runs its initializers, and the file must be a genuine llama.cpp build
/// with the pinned C ABI (callers ABI-gate the runtime before use).
unsafe fn load_library(path: &Path) -> Result<libloading::Library, FfiError> {
    #[cfg(target_os = "windows")]
    {
        use libloading::os::windows::{
            Library as WindowsLibrary, LOAD_LIBRARY_SEARCH_DEFAULT_DIRS,
            LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR,
        };
        // SAFETY: forwarded from this function's contract; the flags only
        // narrow where the module's imports are searched.
        let library = unsafe {
            WindowsLibrary::load_with_flags(
                path,
                LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS,
            )
        }
        .map_err(|e| FfiError::LibraryLoad {
            path: path.to_path_buf(),
            detail: e.to_string(),
        })?;
        Ok(libloading::Library::from(library))
    }
    #[cfg(not(target_os = "windows"))]
    {
        // SAFETY: forwarded from this function's contract.
        unsafe { libloading::Library::new(path) }.map_err(|e| FfiError::LibraryLoad {
            path: path.to_path_buf(),
            detail: e.to_string(),
        })
    }
}

/// A loaded `libllama` with every entry point the sidecar uses resolved.
/// The pointers stay valid for the lifetime of `_library`.
pub struct LlamaApi {
    _library: libloading::Library,
    pub version: FnLlamaVersion,
    pub backend_init: FnBackendInit,
    pub backend_free: FnBackendFree,
    pub model_default_params: FnModelDefaultParams,
    pub model_load_from_file: FnModelLoadFromFile,
    pub model_free: FnModelFree,
    pub model_get_vocab: FnModelGetVocab,
    pub model_n_layer: FnModelNLayer,
    pub context_default_params: FnContextDefaultParams,
    pub init_from_model: FnInitFromModel,
    pub context_free: FnContextFree,
    pub tokenize: FnTokenize,
    pub token_to_piece: FnTokenToPiece,
    pub vocab_is_eog: FnVocabIsEog,
    pub vocab_n_tokens: FnVocabNTokens,
    pub batch_ext_init: FnBatchExtInit,
    pub batch_ext_free: FnBatchExtFree,
    pub batch_ext_clear: FnBatchExtClear,
    pub batch_ext_add_token: FnBatchExtAddToken,
    pub batch_ext_set_pos: FnBatchExtSetPos,
    pub batch_ext_set_output_logits: FnBatchExtSetOutputLogits,
    pub process: FnProcess,
    pub sampler_chain_default_params: FnSamplerChainDefaultParams,
    pub sampler_chain_init: FnSamplerChainInit,
    pub sampler_chain_add: FnSamplerChainAdd,
    pub sampler_free: FnSamplerFree,
    pub sampler_sample: FnSamplerSample,
    pub sampler_init_penalties: FnSamplerInitPenalties,
    pub sampler_init_top_k: FnSamplerInitTopK,
    pub sampler_init_top_p: FnSamplerInitTopP,
    pub sampler_init_temp: FnSamplerInitTemp,
    pub sampler_init_dist: FnSamplerInitDist,
    pub sampler_init_greedy: FnSamplerInitGreedy,
}

impl LlamaApi {
    /// Loads `libllama` from `path` and resolves every entry point. A
    /// missing symbol yields [`FfiError::SymbolMissing`] naming it.
    ///
    /// # Safety
    ///
    /// Loading a native library and calling its entry points is inherently
    /// unsafe: the file must be a genuine llama.cpp build with the pinned C
    /// ABI. Callers must pass the ABI gate ([`LlamaRuntime::load_from`])
    /// before any use.
    pub unsafe fn load(path: &Path) -> Result<LlamaApi, FfiError> {
        // SAFETY: forwarded from this function's contract.
        let library = unsafe { load_library(path) }?;

        macro_rules! sym {
            ($name:literal, $ty:ty) => {
                *unsafe { library.get::<$ty>(concat!($name, "\0").as_bytes()) }.map_err(|e| {
                    FfiError::SymbolMissing {
                        symbol: $name,
                        detail: e.to_string(),
                    }
                })?
            };
        }

        Ok(LlamaApi {
            version: sym!("llama_version", FnLlamaVersion),
            backend_init: sym!("llama_backend_init", FnBackendInit),
            backend_free: sym!("llama_backend_free", FnBackendFree),
            model_default_params: sym!("llama_model_default_params", FnModelDefaultParams),
            model_load_from_file: sym!("llama_model_load_from_file", FnModelLoadFromFile),
            model_free: sym!("llama_model_free", FnModelFree),
            model_get_vocab: sym!("llama_model_get_vocab", FnModelGetVocab),
            model_n_layer: sym!("llama_model_n_layer", FnModelNLayer),
            context_default_params: sym!("llama_context_default_params", FnContextDefaultParams),
            init_from_model: sym!("llama_init_from_model", FnInitFromModel),
            context_free: sym!("llama_free", FnContextFree),
            tokenize: sym!("llama_tokenize", FnTokenize),
            token_to_piece: sym!("llama_token_to_piece", FnTokenToPiece),
            vocab_is_eog: sym!("llama_vocab_is_eog", FnVocabIsEog),
            vocab_n_tokens: sym!("llama_vocab_n_tokens", FnVocabNTokens),
            batch_ext_init: sym!("llama_batch_ext_init", FnBatchExtInit),
            batch_ext_free: sym!("llama_batch_ext_free", FnBatchExtFree),
            batch_ext_clear: sym!("llama_batch_ext_clear", FnBatchExtClear),
            batch_ext_add_token: sym!("llama_batch_ext_add_token", FnBatchExtAddToken),
            batch_ext_set_pos: sym!("llama_batch_ext_set_pos", FnBatchExtSetPos),
            batch_ext_set_output_logits: sym!(
                "llama_batch_ext_set_output_logits",
                FnBatchExtSetOutputLogits
            ),
            process: sym!("llama_process", FnProcess),
            sampler_chain_default_params: sym!(
                "llama_sampler_chain_default_params",
                FnSamplerChainDefaultParams
            ),
            sampler_chain_init: sym!("llama_sampler_chain_init", FnSamplerChainInit),
            sampler_chain_add: sym!("llama_sampler_chain_add", FnSamplerChainAdd),
            sampler_free: sym!("llama_sampler_free", FnSamplerFree),
            sampler_sample: sym!("llama_sampler_sample", FnSamplerSample),
            sampler_init_penalties: sym!("llama_sampler_init_penalties", FnSamplerInitPenalties),
            sampler_init_top_k: sym!("llama_sampler_init_top_k", FnSamplerInitTopK),
            sampler_init_top_p: sym!("llama_sampler_init_top_p", FnSamplerInitTopP),
            sampler_init_temp: sym!("llama_sampler_init_temp", FnSamplerInitTemp),
            sampler_init_dist: sym!("llama_sampler_init_dist", FnSamplerInitDist),
            sampler_init_greedy: sym!("llama_sampler_init_greedy", FnSamplerInitGreedy),
            _library: library,
        })
    }

    /// The runtime's own version string, e.g. "1.1.0-dev".
    pub fn version(&self) -> String {
        unsafe { borrowed_str((self.version)()) }.unwrap_or_default()
    }
}

/// The ggml backend registry: module loading plus device enumeration.
/// Symbols are resolved from two handles — the registry/loader lives in
/// `libggml`, the device accessors in `libggml-base` (Windows
/// `GetProcAddress` does not search a module's dependencies, so each symbol
/// is taken from the library that exports it).
pub struct GgmlApi {
    _ggml: libloading::Library,
    _ggml_base: libloading::Library,
    pub backend_load_all_from_path: FnBackendLoadAllFromPath,
    pub backend_dev_count: FnBackendDevCount,
    pub backend_dev_get: FnBackendDevGet,
    pub backend_dev_by_type: FnBackendDevByType,
    pub backend_dev_type: FnBackendDevType,
    pub backend_dev_name: FnBackendDevName,
    pub backend_dev_backend_reg: FnBackendDevBackendReg,
    pub backend_reg_name: FnBackendRegName,
    pub backend_dev_memory: FnBackendDevMemory,
}

impl GgmlApi {
    /// Loads `libggml-base` and `libggml` from `dir` — in that order, the
    /// dependency-safe prefix of [`preload_order`] — and resolves the
    /// registry symbols.
    ///
    /// # Safety
    ///
    /// Same contract as [`LlamaApi::load`].
    pub unsafe fn load(
        dir: &Path,
        ggml_base_names: &[&str],
        ggml_names: &[&str],
    ) -> Result<GgmlApi, FfiError> {
        let ggml_base_path =
            find_library(dir, ggml_base_names).ok_or_else(|| FfiError::LibraryLoad {
                path: dir.to_path_buf(),
                detail: format!("no ggml-base library among {ggml_base_names:?}"),
            })?;
        let ggml_path =
            find_library(dir, ggml_names).ok_or_else(|| FfiError::LibraryLoad {
                path: dir.to_path_buf(),
                detail: format!("no ggml library among {ggml_names:?}"),
            })?;
        // SAFETY: forwarded from this function's contract. ggml-base enters
        // the process before ggml so that ggml's import of ggml-base binds
        // to this copy (Windows reuses the first loaded same-named module).
        let ggml_base = unsafe { load_library(&ggml_base_path) }?;
        let ggml = unsafe { load_library(&ggml_path) }?;

        macro_rules! sym {
            ($lib:ident, $name:literal, $ty:ty) => {
                *unsafe { $lib.get::<$ty>(concat!($name, "\0").as_bytes()) }.map_err(|e| {
                    FfiError::SymbolMissing {
                        symbol: $name,
                        detail: e.to_string(),
                    }
                })?
            };
        }

        Ok(GgmlApi {
            backend_load_all_from_path: sym!(
                ggml,
                "ggml_backend_load_all_from_path",
                FnBackendLoadAllFromPath
            ),
            backend_dev_count: sym!(ggml, "ggml_backend_dev_count", FnBackendDevCount),
            backend_dev_get: sym!(ggml, "ggml_backend_dev_get", FnBackendDevGet),
            backend_dev_by_type: sym!(ggml, "ggml_backend_dev_by_type", FnBackendDevByType),
            backend_dev_type: sym!(ggml_base, "ggml_backend_dev_type", FnBackendDevType),
            backend_dev_name: sym!(ggml_base, "ggml_backend_dev_name", FnBackendDevName),
            backend_dev_backend_reg: sym!(
                ggml_base,
                "ggml_backend_dev_backend_reg",
                FnBackendDevBackendReg
            ),
            backend_reg_name: sym!(ggml_base, "ggml_backend_reg_name", FnBackendRegName),
            backend_dev_memory: sym!(ggml_base, "ggml_backend_dev_memory", FnBackendDevMemory),
            _ggml: ggml,
            _ggml_base: ggml_base,
        })
    }
}

/// One registered compute device, copied out of the registry for
/// diagnostics (and for the ticket 04 VRAM probe / ticket 06/07
/// requested-vs-actual backend reporting).
#[derive(Debug, Clone)]
pub struct DeviceInfo {
    pub name: String,
    /// `GGML_BACKEND_DEVICE_TYPE_*`.
    pub device_type: c_int,
    /// Name of the backend the device belongs to (e.g. "Vulkan", "CPU").
    pub backend: String,
    pub memory_free: usize,
    pub memory_total: usize,
}

/// A loaded, ABI-gated llama.cpp runtime: `libllama` + the ggml registry
/// with all backend modules loaded from the same directory. The `ggml`
/// handle is kept for the process lifetime (the registered devices and the
/// loaded modules belong to it); the device enumeration is re-exposed
/// through [`LlamaRuntime::devices`] for the VRAM probe (ticket 04) and the
/// requested-vs-actual backend report (tickets 06/07).
pub struct LlamaRuntime {
    pub api: Arc<LlamaApi>,
    ggml: GgmlApi,
}

impl LlamaRuntime {
    /// Resolves the runtime directory ([`crate::runtime::resolve_runtime_dir`])
    /// and loads from it.
    pub fn load() -> Result<LlamaRuntime, FfiError> {
        let dir = crate::runtime::resolve_runtime_dir()?;
        Self::load_from(&dir)
    }

    /// Loads the runtime from an explicit directory, gating on the pinned
    /// ABI before the runtime is used: version check first, then the
    /// explicit module load from this directory (BEFORE backend init — see
    /// the load-order comment below), then llama's backend init, then the
    /// device-registration check (module docs).
    pub fn load_from(dir: &Path) -> Result<LlamaRuntime, FfiError> {
        // The explicit loads below follow this sequence: ggml-base and ggml
        // inside `GgmlApi::load`, then libllama.
        let [ggml_base_names, ggml_names, llama_names] = preload_order();
        let llama_path =
            find_library(dir, llama_names).ok_or_else(|| FfiError::RuntimeNotFound {
                detail: format!(
                    "no llama library among {llama_names:?} in {}",
                    dir.display()
                ),
                searched: vec![dir.to_path_buf()],
            })?;

        // SAFETY: the ABI gate below runs before the runtime is used for
        // anything beyond version reporting; the symbol set is verified
        // during load.
        let ggml = unsafe { GgmlApi::load(dir, ggml_base_names, ggml_names) }?;
        let api = unsafe { LlamaApi::load(&llama_path) }?;

        // Gate 1: the version pin, before any other native call.
        let version = api.version();
        check_llama_version(&version)?;

        // Load every backend module from this directory BEFORE initializing
        // llama — the order is the production crash fix, not a style choice.
        // Upstream's llama_backend_init (llama.cpp at b12774) autoloads the
        // registry via ggml_backend_load_all() with the DEFAULT search paths
        // (compiled-in GGML_BACKEND_DIR, the process's own exe directory, the
        // cwd) whenever the registry is still empty. The sidecar's exe sits
        // in the install root, where the transcribe.cpp runtime's same-named
        // ggml-vulkan.dll / ggml-cpu-*.dll lie flat (tauri.windows.conf.json
        // maps that runtime to "."), so an exe-dir autoload registers
        // transcribe.cpp's Vulkan module and — because Windows reuses the
        // first loaded same-named module — the pinned runtime's
        // llama-runtime\ggml-vulkan.dll never enters the process. That
        // foreign device then asserted "unsupported buffer type" and crashed
        // the sidecar when the pinned loader placed q6_K tensors in
        // CPU_REPACK buffers (Samobranka.log, GGML_ASSERT in a
        // transcribe.cpp build path). Loading explicitly from the runtime
        // directory first registers the pinned modules, after which
        // llama_backend_init's `if (!ggml_backend_reg_count())` guard skips
        // the autoload entirely.
        let dir_c =
            CString::new(dir.to_string_lossy().as_bytes()).map_err(|_| FfiError::LibraryLoad {
                path: dir.to_path_buf(),
                detail: "runtime directory path contains an interior NUL byte".to_string(),
            })?;
        unsafe { (ggml.backend_load_all_from_path)(dir_c.as_ptr()) };

        // Initialize llama (f16 tables + the guarded autoload, which is a
        // no-op now that the registry above registered devices).
        unsafe { (api.backend_init)() };

        // Gate 2: the backend modules must actually have registered — a
        // module built against a different GGML_BACKEND_API_VERSION is
        // rejected by upstream's loader, and the CPU module is always
        // present in the pinned archives, so "no CPU device" means the
        // module set is missing or ABI-incompatible.
        let cpu_device = unsafe { (ggml.backend_dev_by_type)(GGML_BACKEND_DEVICE_TYPE_CPU) };
        if cpu_device.is_null() {
            return Err(FfiError::IncompatibleAbi {
                found: format!(
                    "no CPU device registered after ggml_backend_load_all_from_path({})",
                    dir.display()
                ),
                detail: format!(
                    "the ggml backend modules are missing or built against a different \
                     backend ABI (this build requires GGML_BACKEND_API_VERSION = \
                     {GGML_BACKEND_API_VERSION})"
                ),
            });
        }
        let devices = enumerate_devices(&ggml);

        eprintln!(
            "🦙 llama.cpp runtime {} loaded from {}",
            version,
            dir.display()
        );
        for device in &devices {
            eprintln!(
                "   • device {}: type {}, backend {}, {:.2}/{:.2} GiB free/total",
                device.name,
                device_type_name(device.device_type),
                device.backend,
                device.memory_free as f64 / (1024.0 * 1024.0 * 1024.0),
                device.memory_total as f64 / (1024.0 * 1024.0 * 1024.0),
            );
        }

        Ok(LlamaRuntime {
            api: Arc::new(api),
            ggml,
        })
    }

    /// Re-enumerates the registered devices. Fresh on every call so
    /// `memory_free` reflects the moment of the query (free VRAM shrinks
    /// once a model is loaded), not the process start.
    pub fn devices(&self) -> Vec<DeviceInfo> {
        enumerate_devices(&self.ggml)
    }

    /// The device a model load with the requested backend will offload to
    /// ([`select_gpu_device`]), with its current free/total memory; None on a
    /// CPU-only machine or when the requested mode makes every GPU
    /// ineligible.
    pub fn selected_gpu_device(&self, mode: BackendRequest) -> Option<DeviceInfo> {
        let devices = self.devices();
        select_gpu_device(&devices, mode).cloned()
    }
}

impl Drop for LlamaRuntime {
    fn drop(&mut self) {
        // Mirrors the old LlamaBackend drop: all models/contexts must be
        // gone by now (ModelState drops them first).
        unsafe { (self.api.backend_free)() };
    }
}

/// The GPU device a model load will offload to when `llama_model_params`
/// keeps the defaults (`devices = NULL`, `main_gpu = 0`): the first
/// GPU/iGPU device in ggml registry order that the requested `mode` makes
/// eligible (llama-model.cpp enumerates `ggml_backend_dev_count()` in the
/// same order). `auto` accepts any GPU/iGPU; `vulkan` only devices whose
/// backend registry name is Vulkan; `cpu` none at all (zero offload).
/// Pure, for testing; the VRAM probe must query this exact device so the
/// heuristic and the model agree on where the layers go.
pub fn select_gpu_device(devices: &[DeviceInfo], mode: BackendRequest) -> Option<&DeviceInfo> {
    devices.iter().find(|device| {
        let is_gpu = device.device_type == GGML_BACKEND_DEVICE_TYPE_GPU
            || device.device_type == GGML_BACKEND_DEVICE_TYPE_IGPU;
        is_gpu
            && match mode {
                BackendRequest::Auto => true,
                BackendRequest::Vulkan => device.backend.eq_ignore_ascii_case("vulkan"),
                BackendRequest::Cpu => false,
            }
    })
}

/// Enumerates the registered devices with their backend names and memory.
fn enumerate_devices(ggml: &GgmlApi) -> Vec<DeviceInfo> {
    let count = unsafe { (ggml.backend_dev_count)() };
    let mut devices = Vec::with_capacity(count);
    for index in 0..count {
        let dev = unsafe { (ggml.backend_dev_get)(index) };
        if dev.is_null() {
            continue;
        }
        let name = unsafe { borrowed_str((ggml.backend_dev_name)(dev)) }.unwrap_or_default();
        let device_type = unsafe { (ggml.backend_dev_type)(dev) };
        let reg = unsafe { (ggml.backend_dev_backend_reg)(dev) };
        let backend = if reg.is_null() {
            String::new()
        } else {
            unsafe { borrowed_str((ggml.backend_reg_name)(reg)) }.unwrap_or_default()
        };
        let (mut free, mut total) = (0usize, 0usize);
        unsafe { (ggml.backend_dev_memory)(dev, &mut free, &mut total) };
        devices.push(DeviceInfo {
            name,
            device_type,
            backend,
            memory_free: free,
            memory_total: total,
        });
    }
    devices
}

/// Human-readable `ggml_backend_dev_type`, for diagnostics.
fn device_type_name(device_type: c_int) -> &'static str {
    match device_type {
        GGML_BACKEND_DEVICE_TYPE_CPU => "cpu",
        GGML_BACKEND_DEVICE_TYPE_GPU => "gpu",
        GGML_BACKEND_DEVICE_TYPE_IGPU => "igpu",
        _ => "other",
    }
}

/// The version gate, pure for testing: accepts exactly the pinned version
/// line ("1.1.0" or "1.1.0-dev" — what the v1.1.0 tag reports), rejects
/// everything else with the found string preserved.
pub fn check_llama_version(found: &str) -> Result<(), FfiError> {
    let pinned = LLAMA_PINNED_VERSION;
    if found == pinned
        || found
            .strip_prefix(pinned)
            .is_some_and(|rest| rest.starts_with('-'))
    {
        return Ok(());
    }
    Err(FfiError::IncompatibleAbi {
        found: format!("llama_version() = {found:?}"),
        detail: format!(
            "version mismatch: this build of llama-helper requires llama.cpp {pinned} \
             (release v1.1.0, nightly b12774)"
        ),
    })
}

/// Copies a borrowed C string; None for NULL.
///
/// # Safety
/// `ptr` must be NULL or a valid NUL-terminated string.
pub(crate) unsafe fn borrowed_str(ptr: *const c_char) -> Option<String> {
    if ptr.is_null() {
        return None;
    }
    Some(
        unsafe { CStr::from_ptr(ptr) }
            .to_string_lossy()
            .into_owned(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::{offset_of, size_of};

    // Expected sizes/offsets below come from the C compiler against the
    // pinned v1.1.0 headers (gcc -I include -I ggml/include), not from the
    // Rust structs — an independent source of truth for the ABI layout.
    // 64-bit targets only (x86_64/aarch64 are the pinned lanes).

    #[test]
    fn model_params_layout_matches_the_c_header() {
        if size_of::<usize>() != 8 {
            return;
        }
        assert_eq!(size_of::<llama_model_params>(), 80);
        assert_eq!(offset_of!(llama_model_params, n_gpu_layers), 16);
        assert_eq!(offset_of!(llama_model_params, split_mode), 20);
        assert_eq!(offset_of!(llama_model_params, main_gpu), 32);
        assert_eq!(offset_of!(llama_model_params, tensor_split), 40);
        assert_eq!(offset_of!(llama_model_params, progress_callback), 48);
        assert_eq!(offset_of!(llama_model_params, kv_overrides), 64);
        assert_eq!(offset_of!(llama_model_params, vocab_only), 72);
    }

    #[test]
    fn context_params_layout_matches_the_c_header() {
        if size_of::<usize>() != 8 {
            return;
        }
        assert_eq!(size_of::<llama_context_params>(), 176);
        assert_eq!(offset_of!(llama_context_params, n_ctx), 0);
        assert_eq!(offset_of!(llama_context_params, n_threads), 28);
        assert_eq!(offset_of!(llama_context_params, ctx_type), 36);
        assert_eq!(offset_of!(llama_context_params, rope_freq_base), 56);
        assert_eq!(offset_of!(llama_context_params, yarn_orig_ctx), 80);
        assert_eq!(offset_of!(llama_context_params, cb_eval), 88);
        assert_eq!(offset_of!(llama_context_params, type_k), 104);
        assert_eq!(offset_of!(llama_context_params, moe_cache_size), 112);
        assert_eq!(offset_of!(llama_context_params, abort_callback), 128);
        assert_eq!(offset_of!(llama_context_params, embeddings), 144);
        assert_eq!(offset_of!(llama_context_params, samplers), 152);
        assert_eq!(offset_of!(llama_context_params, ctx_other), 168);
    }

    #[test]
    fn sampler_chain_params_layout_matches_the_c_header() {
        assert_eq!(size_of::<llama_sampler_chain_params>(), 1);
    }

    #[test]
    fn enum_values_match_the_c_header() {
        // From the C compiler against the pinned headers.
        assert_eq!(LLAMA_PROCESS_TYPE_DECODE, 1);
        assert_eq!(GGML_BACKEND_DEVICE_TYPE_CPU, 0);
        assert_eq!(GGML_BACKEND_DEVICE_TYPE_GPU, 1);
        assert_eq!(GGML_BACKEND_DEVICE_TYPE_IGPU, 2);
    }

    fn device(name: &str, device_type: c_int, backend: &str) -> DeviceInfo {
        DeviceInfo {
            name: name.to_string(),
            device_type,
            backend: backend.to_string(),
            memory_free: 0,
            memory_total: 0,
        }
    }

    #[test]
    fn gpu_selection_finds_nothing_without_devices() {
        assert!(select_gpu_device(&[], BackendRequest::Auto).is_none());
    }

    #[test]
    fn gpu_selection_finds_nothing_on_a_cpu_only_machine() {
        let devices = vec![device("CPU", GGML_BACKEND_DEVICE_TYPE_CPU, "CPU")];
        assert!(select_gpu_device(&devices, BackendRequest::Auto).is_none());
    }

    #[test]
    fn gpu_selection_picks_the_gpu_next_to_the_cpu_device() {
        // Both registry orders occur in practice (module load order).
        let gpu_first = vec![
            device("Vulkan0", GGML_BACKEND_DEVICE_TYPE_GPU, "Vulkan"),
            device("CPU", GGML_BACKEND_DEVICE_TYPE_CPU, "CPU"),
        ];
        let cpu_first = vec![
            device("CPU", GGML_BACKEND_DEVICE_TYPE_CPU, "CPU"),
            device("Vulkan0", GGML_BACKEND_DEVICE_TYPE_GPU, "Vulkan"),
        ];
        assert_eq!(
            select_gpu_device(&gpu_first, BackendRequest::Auto).map(|d| d.name.as_str()),
            Some("Vulkan0")
        );
        assert_eq!(
            select_gpu_device(&cpu_first, BackendRequest::Auto).map(|d| d.name.as_str()),
            Some("Vulkan0")
        );
    }

    #[test]
    fn gpu_selection_accepts_an_integrated_gpu() {
        let devices = vec![
            device("CPU", GGML_BACKEND_DEVICE_TYPE_CPU, "CPU"),
            device("Intel(R) Graphics", GGML_BACKEND_DEVICE_TYPE_IGPU, "Vulkan"),
        ];
        assert_eq!(
            select_gpu_device(&devices, BackendRequest::Auto).map(|d| d.name.as_str()),
            Some("Intel(R) Graphics")
        );
    }

    #[test]
    fn gpu_selection_takes_the_first_gpu_in_registry_order() {
        // With `devices = NULL, main_gpu = 0` a model load offloads to the
        // first GPU device the registry enumerates; the heuristic must query
        // the same one.
        let devices = vec![
            device("CPU", GGML_BACKEND_DEVICE_TYPE_CPU, "CPU"),
            device("Vulkan0", GGML_BACKEND_DEVICE_TYPE_GPU, "Vulkan"),
            device("Vulkan1", GGML_BACKEND_DEVICE_TYPE_GPU, "Vulkan"),
        ];
        assert_eq!(
            select_gpu_device(&devices, BackendRequest::Auto).map(|d| d.name.as_str()),
            Some("Vulkan0")
        );
    }

    #[test]
    fn cpu_mode_selects_no_gpu_even_when_one_is_registered() {
        // Strict CPU: the Vulkan device is right there, but the requested
        // mode makes it ineligible — zero layers will be offloaded.
        let devices = vec![
            device("Vulkan0", GGML_BACKEND_DEVICE_TYPE_GPU, "Vulkan"),
            device("CPU", GGML_BACKEND_DEVICE_TYPE_CPU, "CPU"),
        ];
        assert!(select_gpu_device(&devices, BackendRequest::Cpu).is_none());
    }

    #[test]
    fn vulkan_mode_selects_only_vulkan_devices() {
        // A GPU of another backend (here a hypothetical CUDA device) is not
        // eligible for a vulkan request.
        let devices = vec![
            device("CUDA0", GGML_BACKEND_DEVICE_TYPE_GPU, "CUDA"),
            device("Vulkan0", GGML_BACKEND_DEVICE_TYPE_GPU, "Vulkan"),
        ];
        assert_eq!(
            select_gpu_device(&devices, BackendRequest::Vulkan).map(|d| d.name.as_str()),
            Some("Vulkan0")
        );
    }

    #[test]
    fn vulkan_mode_without_a_vulkan_device_selects_nothing() {
        // Upstream degradation: the request cannot be honored, the load
        // falls to the CPU (reported via backend::report_actual_backend).
        let devices = vec![
            device("CUDA0", GGML_BACKEND_DEVICE_TYPE_GPU, "CUDA"),
            device("CPU", GGML_BACKEND_DEVICE_TYPE_CPU, "CPU"),
        ];
        assert!(select_gpu_device(&devices, BackendRequest::Vulkan).is_none());
    }

    #[test]
    fn preload_order_is_dependency_safe_with_platform_file_names() {
        // Literal file names are the source of truth (the archives' actual
        // contents), not the name constants under test.
        let flat: Vec<&str> = preload_order()
            .iter()
            .flat_map(|names| names.iter().copied())
            .collect();
        let position = |name: &str| {
            flat.iter()
                .position(|candidate| *candidate == name)
                .unwrap_or_else(|| panic!("{name} must be in the preload order"))
        };
        #[cfg(target_os = "windows")]
        {
            assert!(position("ggml-base.dll") < position("ggml.dll"));
            assert!(position("ggml.dll") < position("llama.dll"));
        }
        #[cfg(target_os = "linux")]
        {
            assert!(position("libggml-base.so.1") < position("libggml.so.1"));
            assert!(position("libggml.so.1") < position("libllama.so.1"));
        }
        #[cfg(target_os = "macos")]
        {
            assert!(position("libggml-base.dylib") < position("libggml.dylib"));
            assert!(position("libggml.dylib") < position("libllama.dylib"));
        }
    }

    #[test]
    fn version_gate_accepts_the_pinned_version_line() {
        // What llama_version() returns at the v1.1.0 tag, and the
        // release-tagged spelling of the same commit.
        assert!(check_llama_version("1.1.0-dev").is_ok());
        assert!(check_llama_version("1.1.0").is_ok());
    }

    #[test]
    fn version_gate_rejects_other_versions() {
        for found in [
            "",
            "0.9.0",
            "1.0.0",
            "1.1.1",
            "1.1.1-dev",
            "1.10.0",
            "2.0.0",
        ] {
            let err = check_llama_version(found).expect_err("must reject {found}");
            match err {
                FfiError::IncompatibleAbi {
                    found: reported, ..
                } => {
                    assert!(
                        reported.contains(found) || found.is_empty(),
                        "the found version must be preserved: {reported}"
                    );
                }
                other => panic!("expected IncompatibleAbi for {found:?}, got {other:?}"),
            }
        }
    }
}
