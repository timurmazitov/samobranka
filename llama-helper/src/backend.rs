//! Compute-backend selection for summary generation (spec ticket 06).
//!
//! The app sends the shared «режим вычислений» setting (`auto`/`vulkan`/`cpu`)
//! as the additive `backend` field of the generate request; this module is the
//! sidecar's side of that contract: a tolerant parse (missing or unknown
//! values mean `auto`, mirroring the app-side `ComputeMode::parse`), the
//! device-eligibility rule used by `ffi::select_gpu_device`, and the
//! requested-vs-actual comparison logged at model-load time.

/// The compute backend the app requests for a generation. Serialized as the
/// `backend` field of the generate request (`"auto"`/`"vulkan"`/`"cpu"`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BackendRequest {
    /// Let the runtime pick the best device (first registered GPU, else CPU).
    Auto,
    /// Only Vulkan GPU devices are eligible for offload; without one the
    /// load degrades to CPU (the upstream auto semantics — ticket 07 adds the
    /// managed retry + warning event on top).
    Vulkan,
    /// Strict CPU: no GPU device is eligible, zero layers are offloaded.
    Cpu,
}

impl BackendRequest {
    /// Parses a protocol token; a missing or unknown value means Auto —
    /// mirroring the app-side `ComputeMode::parse` tolerance, so an old or
    /// buggy client can never make the sidecar reject a generation.
    pub fn parse(value: Option<&str>) -> Self {
        match value.map(|v| v.trim().to_ascii_lowercase()) {
            Some(ref v) if v == "vulkan" => Self::Vulkan,
            Some(ref v) if v == "cpu" => Self::Cpu,
            _ => Self::Auto,
        }
    }

    /// Stable token for logs and the requested-vs-actual report.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Vulkan => "vulkan",
            Self::Cpu => "cpu",
        }
    }
}

/// The outcome of comparing the requested compute backend with what the
/// model load actually used, computed once per load in
/// `engine::load_model_if_needed`.
///
/// Ticket 07 seam: the managed Vulkan→CPU retry and the
/// `summary-backend-warning` event hang off [`BackendReport::mismatch`]
/// (requested token + actual backend are exactly the event's payload).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackendReport {
    /// Normalized token of the backend the model actually computes on:
    /// the selected GPU device's backend (lowercased, e.g. "vulkan") when
    /// layers were offloaded, otherwise "cpu".
    pub actual: String,
    /// True when an explicit request (`vulkan`/`cpu`) was not honored.
    /// `auto` never mismatches — degradation is its semantics.
    pub mismatch: bool,
}

/// The backend outcome of the sidecar's current model load — what the
/// protocol's `prepare` response reports to the app (ticket 07). `actual` is
/// the normalized token the model runs on and `fell_back` whether the
/// managed CPU retry (not the upstream silent degradation) produced the
/// load. `requested` follows the diarization warning's discipline: when the
/// first attempt succeeded it is the request token the app asked for (so an
/// explicit request that degraded to CPU reads as requested≠actual), and
/// when the managed retry produced the load it is the ATTEMPTED GPU backend
/// — in `auto` mode that is the autodetected token that failed (`vulkan`),
/// so the warning toast names a backend, never the `auto` mode. The app
/// turns a requested≠actual pair or a fallback into the
/// `summary-backend-warning` event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedBackendReport {
    pub requested: String,
    pub actual: String,
    pub fell_back: bool,
}

/// Compares the requested backend with the load's outcome. Pure, so the
/// comparison discipline is unit-testable without a native runtime.
pub fn report_actual_backend(
    requested: BackendRequest,
    selected_gpu_backend: Option<&str>,
    gpu_layers: u32,
) -> BackendReport {
    let actual = match (gpu_layers, selected_gpu_backend) {
        (0, _) | (_, None) => "cpu".to_string(),
        (_, Some(backend)) => backend.to_lowercase(),
    };
    let mismatch = match requested {
        BackendRequest::Auto => false,
        BackendRequest::Vulkan => actual != "vulkan",
        BackendRequest::Cpu => actual != "cpu",
    };
    BackendReport { actual, mismatch }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_maps_the_protocol_tokens() {
        assert_eq!(BackendRequest::parse(Some("auto")), BackendRequest::Auto);
        assert_eq!(BackendRequest::parse(Some("vulkan")), BackendRequest::Vulkan);
        assert_eq!(BackendRequest::parse(Some("cpu")), BackendRequest::Cpu);
    }

    #[test]
    fn parse_is_tolerant_like_the_app_side_reader() {
        // Missing field, unknown tokens and stray casing/whitespace all mean
        // Auto — the same discipline as the app's ComputeMode::parse.
        assert_eq!(BackendRequest::parse(None), BackendRequest::Auto);
        assert_eq!(BackendRequest::parse(Some("cuda")), BackendRequest::Auto);
        assert_eq!(BackendRequest::parse(Some("")), BackendRequest::Auto);
        assert_eq!(BackendRequest::parse(Some(" Vulkan ")), BackendRequest::Vulkan);
        assert_eq!(BackendRequest::parse(Some("CPU")), BackendRequest::Cpu);
    }

    #[test]
    fn tokens_round_trip() {
        for mode in [BackendRequest::Auto, BackendRequest::Vulkan, BackendRequest::Cpu] {
            assert_eq!(BackendRequest::parse(Some(mode.as_str())), mode);
        }
        assert_eq!(BackendRequest::Auto.as_str(), "auto");
        assert_eq!(BackendRequest::Vulkan.as_str(), "vulkan");
        assert_eq!(BackendRequest::Cpu.as_str(), "cpu");
    }

    #[test]
    fn report_auto_never_mismatches() {
        // Auto IS the degradation-tolerant mode: whatever the registry gave
        // is what was asked for.
        let report = report_actual_backend(BackendRequest::Auto, None, 0);
        assert_eq!(report.actual, "cpu");
        assert!(!report.mismatch);
        let report = report_actual_backend(BackendRequest::Auto, Some("Vulkan"), 28);
        assert_eq!(report.actual, "vulkan");
        assert!(!report.mismatch);
    }

    #[test]
    fn report_vulkan_without_a_vulkan_device_is_a_mismatch() {
        // The upstream degradation case: vulkan was requested, no vulkan
        // device registered, the model runs on the CPU. Ticket 07 hangs the
        // single CPU retry + summary-backend-warning event off this flag.
        let report = report_actual_backend(BackendRequest::Vulkan, None, 0);
        assert_eq!(report.actual, "cpu");
        assert!(report.mismatch);
    }

    #[test]
    fn report_vulkan_with_offloaded_layers_matches() {
        let report = report_actual_backend(BackendRequest::Vulkan, Some("Vulkan"), 28);
        assert_eq!(report.actual, "vulkan");
        assert!(!report.mismatch);
    }

    #[test]
    fn report_zero_offloaded_layers_means_the_model_runs_on_cpu() {
        // A Vulkan device was found but the heuristic offloaded nothing
        // (VRAM below the reserve): the model computes on the CPU, so an
        // explicit vulkan request is honestly reported as not honored.
        let report = report_actual_backend(BackendRequest::Vulkan, Some("Vulkan"), 0);
        assert_eq!(report.actual, "cpu");
        assert!(report.mismatch);
    }

    #[test]
    fn report_cpu_request_is_always_honored() {
        let report = report_actual_backend(BackendRequest::Cpu, None, 0);
        assert_eq!(report.actual, "cpu");
        assert!(!report.mismatch);
    }
}
