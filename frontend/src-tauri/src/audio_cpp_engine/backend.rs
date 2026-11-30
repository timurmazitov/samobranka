//! Compute-backend selection for the audio.cpp engine.
//!
//! The engine picks its compute backend with the app's existing hardware
//! autodetect (priority CUDA → Vulkan → CPU, see
//! `crate::audio::hardware_detector`). The pinned audio.cpp
//! release archives ship `cpu` and `vulkan` library variants only
//! (`lib-<platform>-cpu`, `lib-<platform>-vulkan`), so an NVIDIA machine is
//! served by the Vulkan variant, which accelerates on NVIDIA GPUs through
//! the vendor Vulkan ICD. There is no CUDA library variant in the pin, so
//! this module deliberately has no CUDA value: advertising one would
//! describe a codepath that does not exist.
//!
//! Everything in this module is a pure function of the detected [`GpuType`],
//! so the selection is tested without a native library.
//!
//! Downloaded models are backend-agnostic: every variant loads the same
//! GGUF catalog, so switching the compute backend never invalidates an
//! installed model.

use crate::audio::{GpuType, HardwareProfile};
use crate::transcribe_cpp_engine::ComputeMode;

use super::wrapper::BackendConfig;

/// The compute backend an audio.cpp session runs on, limited to the library
/// variants the pinned archives actually ship (the C ABI vocabulary also
/// knows `"cuda"`, but no pinned archive provides that flavour).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioCppBackend {
    Vulkan,
    Cpu,
}

impl AudioCppBackend {
    /// The backend the detected GPU asks for, using the app's existing
    /// autodetect priority: CUDA (NVIDIA) → Vulkan (AMD/Intel) → CPU.
    ///
    /// NVIDIA is served by the Vulkan variant because the pinned archives
    /// ship no CUDA flavour; Vulkan runs on NVIDIA through the vendor ICD.
    /// GPU types without a pinned library variant (Metal, OpenCL) fall back
    /// to CPU so the app keeps working everywhere.
    pub fn autodetect(gpu: GpuType) -> Self {
        match gpu {
            GpuType::Cuda | GpuType::Vulkan => Self::Vulkan,
            GpuType::Metal | GpuType::OpenCL | GpuType::None => Self::Cpu,
        }
    }

    /// Session token for `audiocpp_backend_config.backend`
    /// (docs/research/audio-cpp-c-api.md). Only tokens whose library
    /// variant ships in the pinned release are reachable here.
    pub fn session_token(self) -> &'static str {
        match self {
            Self::Vulkan => "vulkan",
            Self::Cpu => "cpu",
        }
    }

    /// Human-readable status label, in the style of the Whisper
    /// acceleration labels.
    pub fn label(self) -> &'static str {
        match self {
            Self::Vulkan => "Vulkan GPU acceleration",
            Self::Cpu => "CPU processing only",
        }
    }
}

/// Detects the backend for this machine via the shared hardware profile
/// (cached after the first call).
pub fn autodetect_backend() -> AudioCppBackend {
    AudioCppBackend::autodetect(HardwareProfile::detect().gpu_type)
}

/// The backend a compute mode («режим вычислений», the setting shared with
/// transcribe.cpp) asks for on a machine with the given GPU.
///
/// Pure over the injected GPU type so the mapping is tested without a native
/// library or a particular machine: `auto` defers to the hardware autodetect
/// (the behavior from before the mode was shared), `vulkan` and `cpu` pin the
/// backend. Unknown setting values never reach here as anything but `Auto`:
/// `ComputeMode::parse` already maps them.
pub fn backend_for_mode(mode: ComputeMode, gpu: GpuType) -> AudioCppBackend {
    match mode {
        ComputeMode::Auto => AudioCppBackend::autodetect(gpu),
        ComputeMode::Vulkan => AudioCppBackend::Vulkan,
        ComputeMode::Cpu => AudioCppBackend::Cpu,
    }
}

/// The backend the saved compute mode asks for on this machine: `auto` keeps
/// the cached hardware-profile autodetect; explicit modes pin the backend
/// without consulting the hardware profile.
pub fn backend_for_saved_mode(mode: ComputeMode) -> AudioCppBackend {
    match mode {
        ComputeMode::Auto => autodetect_backend(),
        // An explicit mode pins the backend whatever the machine has, so the
        // GPU type handed to the pure mapping is irrelevant on this path.
        other => backend_for_mode(other, GpuType::None),
    }
}

/// The `audiocpp_backend_config` for a session on the given backend:
/// explicit backend token, default device, and every hardware thread
/// (the library never touches the global OpenMP thread count).
///
/// `threads` must be positive: `audiocpp_session_create` rejects 0 with
/// `AUDIOCPP_ERR_INVALID_ARGUMENT` ("threads must be positive"), so 0 is
/// not a "let the library pick" sentinel here — falling back to 1 when
/// the hardware thread count cannot be determined.
pub fn session_config(backend: AudioCppBackend) -> BackendConfig {
    let threads = std::thread::available_parallelism()
        .map(|count| count.get() as i32)
        .unwrap_or(1);
    BackendConfig {
        backend: Some(backend.session_token().to_string()),
        device: 0,
        threads: threads.max(1),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_nvidia_gpu_is_served_by_the_vulkan_variant() {
        // The pin ships cpu and vulkan archives only; Vulkan accelerates on
        // NVIDIA GPUs through the vendor ICD.
        assert_eq!(
            AudioCppBackend::autodetect(GpuType::Cuda),
            AudioCppBackend::Vulkan
        );
    }

    #[test]
    fn autodetect_uses_vulkan_for_a_non_nvidia_gpu() {
        assert_eq!(
            AudioCppBackend::autodetect(GpuType::Vulkan),
            AudioCppBackend::Vulkan
        );
    }

    #[test]
    fn autodetect_falls_back_to_cpu_without_a_supported_gpu() {
        for gpu in [GpuType::None, GpuType::Metal, GpuType::OpenCL] {
            assert_eq!(AudioCppBackend::autodetect(gpu), AudioCppBackend::Cpu);
        }
    }

    #[test]
    fn an_explicit_compute_mode_pins_the_backend() {
        // The shared compute mode («режим вычислений»): vulkan and cpu pin
        // the backend whatever the machine has.
        for gpu in [GpuType::Cuda, GpuType::Vulkan, GpuType::None] {
            assert_eq!(
                backend_for_mode(ComputeMode::Vulkan, gpu),
                AudioCppBackend::Vulkan
            );
            assert_eq!(backend_for_mode(ComputeMode::Cpu, gpu), AudioCppBackend::Cpu);
        }
    }

    #[test]
    fn auto_keeps_the_hardware_autodetect() {
        // The behavior from before the mode was shared: the detected GPU
        // decides, NVIDIA included (served by the Vulkan variant).
        assert_eq!(
            backend_for_mode(ComputeMode::Auto, GpuType::Cuda),
            AudioCppBackend::Vulkan
        );
        assert_eq!(
            backend_for_mode(ComputeMode::Auto, GpuType::Vulkan),
            AudioCppBackend::Vulkan
        );
        for gpu in [GpuType::None, GpuType::Metal, GpuType::OpenCL] {
            assert_eq!(backend_for_mode(ComputeMode::Auto, gpu), AudioCppBackend::Cpu);
        }
    }

    #[test]
    fn an_unknown_saved_value_maps_like_auto() {
        // ComputeMode::parse tolerates unknown setting tokens as Auto, so an
        // unknown value must behave exactly like Auto here.
        let mode = ComputeMode::parse(Some("cuda"));
        assert_eq!(mode, ComputeMode::Auto);
        assert_eq!(
            backend_for_mode(mode, GpuType::Vulkan),
            AudioCppBackend::Vulkan
        );
        assert_eq!(
            backend_for_mode(mode, GpuType::None),
            AudioCppBackend::Cpu
        );
    }

    #[test]
    fn the_saved_mode_pins_the_backend_without_hardware_detection() {
        // Explicit modes never consult the hardware profile; the auto arm is
        // the cached autodetect itself (host-dependent, covered by the pure
        // mapping tests above).
        assert_eq!(
            backend_for_saved_mode(ComputeMode::Vulkan),
            AudioCppBackend::Vulkan
        );
        assert_eq!(backend_for_saved_mode(ComputeMode::Cpu), AudioCppBackend::Cpu);
    }

    #[test]
    fn session_tokens_match_the_shipped_library_variants() {
        // Independent source of truth: the pinned release archives
        // (`lib-<platform>-cpu`, `lib-<platform>-vulkan`). No CUDA archive
        // exists in the pin, so no CUDA token is reachable.
        assert_eq!(AudioCppBackend::Vulkan.session_token(), "vulkan");
        assert_eq!(AudioCppBackend::Cpu.session_token(), "cpu");
    }

    #[test]
    fn session_config_requests_the_backend_token_with_all_hardware_threads() {
        for backend in [AudioCppBackend::Vulkan, AudioCppBackend::Cpu] {
            let config = session_config(backend);
            assert_eq!(config.backend.as_deref(), Some(backend.session_token()));
            assert_eq!(config.device, 0);
            // audiocpp_session_create rejects threads <= 0; use the full
            // hardware thread count, never 0.
            assert!(config.threads >= 1);
            assert_eq!(
                config.threads,
                std::thread::available_parallelism()
                    .map(|count| count.get() as i32)
                    .unwrap_or(1)
                    .max(1)
            );
        }
    }
}
