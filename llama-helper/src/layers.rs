//! VRAM detection and the GPU layer-count heuristic.
//!
//! Ticket 03 keeps the historic heuristic (KV-cache guess from the file size,
//! 0.5 GB reserve, layer cost from the file size) and the conservative 4 GB
//! Vulkan VRAM stub; only the *shape* changes — the calculation is now a pure
//! function ([`estimate_gpu_layers`]) so it can be unit-tested without
//! hardware. Ticket 04 replaces the VRAM *source* ([`detect_vram_gb`]) with
//! the real `ggml_backend_dev_memory` reading; the pure function is where
//! that number plugs in.

use std::path::Path;

/// The outcome of the layer-count heuristic, with the intermediate values the
/// stderr diagnostics report.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LayerEstimate {
    /// Layers to offload to the GPU (0 = CPU only).
    pub layers: u32,
    /// Total layers the estimate assumed for the model.
    pub model_layers: u32,
    /// Model file size in GiB (0 when unreadable).
    pub file_size_gb: f32,
    /// Estimated KV-cache size for the requested context, in GiB.
    pub kv_cache_gb: f32,
    /// VRAM minus the 0.5 GiB safety reserve; may be negative.
    pub safe_vram_gb: f32,
}

/// Pure GPU layer-count heuristic: how many of `model_layers` fit into
/// `vram_gb` given a model file of `file_size_gb` and a `context_size` KV
/// cache. Mirrors the historic `calculate_gpu_layers` semantics exactly:
/// zero/unreadable file size → 0, no safe VRAM → 0, otherwise
/// `floor(safe_vram / per-layer cost)` clamped to `model_layers`.
pub fn estimate_gpu_layers(
    file_size_gb: f32,
    model_layers: u32,
    vram_gb: f32,
    context_size: u32,
) -> LayerEstimate {
    // Heuristic: Estimate KV cache size
    // 7B models (approx > 2.5GB) usually have 4096 hidden dim -> ~256MB per 1k context
    // 1B models (approx < 2.5GB) usually have 2048 hidden dim -> ~128MB per 1k context
    let kv_per_1k_gb = if file_size_gb > 2.5 { 0.25 } else { 0.12 };
    let kv_cache_gb = (context_size as f32 / 1000.0) * kv_per_1k_gb;

    // Safety buffer (500MB) for OS/Display
    let safe_vram_gb = vram_gb - 0.5;

    let layers = if file_size_gb <= 0.0 || safe_vram_gb <= 0.0 || model_layers == 0 {
        0
    } else {
        let weight_per_layer = file_size_gb / model_layers as f32;
        let kv_per_layer = kv_cache_gb / model_layers as f32;
        let total_per_layer = weight_per_layer + kv_per_layer;
        ((safe_vram_gb / total_per_layer).floor() as u32).min(model_layers)
    };

    LayerEstimate {
        layers,
        model_layers,
        file_size_gb,
        kv_cache_gb,
        safe_vram_gb,
    }
}

/// Detect available VRAM in GB.
///
/// Historic behavior kept for ticket 03: Metal/CUDA probes behind the legacy
/// cargo features, then a conservative 4 GB fallback that also covers Vulkan.
/// Ticket 04 replaces this with `ggml_backend_dev_memory` on the selected
/// device.
pub fn detect_vram_gb() -> f32 {
    #[cfg(feature = "metal")]
    {
        if let Some(vram) = detect_metal_vram() {
            eprintln!("Metal VRAM detected: {:.2} GB", vram);
            return vram;
        }
    }

    #[cfg(feature = "cuda")]
    {
        if let Some(vram) = detect_cuda_vram() {
            eprintln!("CUDA VRAM detected: {:.2} GB", vram);
            return vram;
        }
    }

    // TODO(ticket 04): Vulkan VRAM detection via ggml_backend_dev_memory.
    eprintln!("VRAM detection not available, using conservative estimate");
    4.0 // Conservative fallback
}

#[cfg(feature = "metal")]
fn detect_metal_vram() -> Option<f32> {
    if let Ok(output) = std::process::Command::new("sysctl")
        .arg("hw.memsize")
        .output()
    {
        if let Ok(stdout) = String::from_utf8(output.stdout) {
            if let Some(bytes_str) = stdout.split(':').nth(1) {
                if let Ok(bytes) = bytes_str.trim().parse::<u64>() {
                    let gb = bytes as f32 / (1024.0 * 1024.0 * 1024.0);
                    // Assume GPU can use ~60% of system memory on Apple Silicon
                    return Some(gb * 0.6);
                }
            }
        }
    }
    None
}

#[cfg(feature = "cuda")]
fn detect_cuda_vram() -> Option<f32> {
    // Use nvidia-smi to query VRAM
    if let Ok(output) = std::process::Command::new("nvidia-smi")
        .args(["--query-gpu=memory.free", "--format=csv,noheader,nounits"])
        .output()
    {
        if let Ok(stdout) = String::from_utf8(output.stdout) {
            if let Ok(mb) = stdout.trim().parse::<f32>() {
                return Some(mb / 1024.0); // Convert MB to GB
            }
        }
    }
    None
}

/// Historic entry point: estimate the model's layer count from its file size
/// (TODO: use actual model metadata), read the file size, detect VRAM, and
/// run the pure heuristic — printing the same stderr diagnostics the old
/// sidecar printed.
pub fn default_gpu_layers(model_path: &Path, context_size: u32) -> u32 {
    let vram = detect_vram_gb();
    // TODO: Use actual model metadata instead of heuristics
    // Heuristic: Estimate total layers based on file size
    // 7B models (Q4) are ~4.1GB and have ~32-35 layers
    // 1B models (Q4) are ~1.1GB and have ~20-28 layers
    let file_size_gb = std::fs::metadata(model_path)
        .map(|m| m.len() as f32 / 1024.0 / 1024.0 / 1024.0)
        .unwrap_or(0.0);

    let estimated_layers = if file_size_gb > 2.5 { 33 } else { 28 };

    let estimate = estimate_gpu_layers(file_size_gb, estimated_layers, vram, context_size);

    if estimate.file_size_gb == 0.0 {
        eprintln!("⚠️ Could not determine model file size, using conservative default");
        return 0;
    }

    // Safety buffer (500MB) for OS/Display
    eprintln!("📊 VRAM Analysis:");
    eprintln!("   • Available: {:.2} GB", vram);
    eprintln!("   • Safe Limit: {:.2} GB", estimate.safe_vram_gb);
    eprintln!("   • Model Weights: {:.2} GB", estimate.file_size_gb);
    eprintln!(
        "   • KV Cache ({} ctx): {:.2} GB",
        context_size, estimate.kv_cache_gb
    );

    if estimate.safe_vram_gb <= 0.0 {
        eprintln!("⚠️ No safe VRAM available, using CPU only");
        return 0;
    }

    let weight_per_layer = estimate.file_size_gb / estimate.model_layers as f32;
    let kv_per_layer = estimate.kv_cache_gb / estimate.model_layers as f32;
    eprintln!(
        "   • Cost per layer: {:.2} MB (Weights) + {:.2} MB (KV) = {:.2} MB",
        weight_per_layer * 1024.0,
        kv_per_layer * 1024.0,
        (weight_per_layer + kv_per_layer) * 1024.0
    );

    if estimate.layers < estimate.model_layers {
        eprintln!(
            "⚠️ Memory constrained. Offloading {}/{} layers ({:.1}%)",
            estimate.layers,
            estimate.model_layers,
            (estimate.layers as f32 / estimate.model_layers as f32) * 100.0
        );
    } else {
        eprintln!("✅ Full offload possible ({} layers)", estimate.layers);
    }

    estimate.layers
}

#[cfg(test)]
mod tests {
    use super::*;

    // Known-answer cases; the expected values are computed by hand from the
    // documented heuristic (KV guess 0.25/0.12 GiB per 1k ctx, 0.5 GiB
    // reserve, per-layer cost = weights + KV share).

    #[test]
    fn full_offload_when_vram_covers_everything() {
        // 4 GiB file, 33 layers, 8 GiB VRAM, 2048 ctx:
        // kv = 2.048 * 0.25 = 0.512; safe = 7.5; per-layer = 4/33 + 0.512/33
        // ≈ 0.13673; 7.5 / 0.13673 ≈ 54.85 → 54 → clamped to 33.
        let estimate = estimate_gpu_layers(4.0, 33, 8.0, 2048);
        assert_eq!(estimate.layers, 33);
        assert_eq!(estimate.model_layers, 33);
    }

    #[test]
    fn partial_offload_when_vram_is_tight() {
        // 4 GiB file, 33 layers, 2 GiB VRAM, 2048 ctx:
        // safe = 1.5; per-layer ≈ 0.13673; 1.5 / 0.13673 ≈ 10.97 → 10.
        let estimate = estimate_gpu_layers(4.0, 33, 2.0, 2048);
        assert_eq!(estimate.layers, 10);
    }

    #[test]
    fn partial_offload_for_a_small_model() {
        // 1 GiB file, 28 layers, 1 GiB VRAM, 4096 ctx:
        // kv = 4.096 * 0.12 = 0.49152; safe = 0.5;
        // per-layer = 1/28 + 0.49152/28 ≈ 0.0532686; 0.5 / 0.0532686 ≈ 9.39 → 9.
        let estimate = estimate_gpu_layers(1.0, 28, 1.0, 4096);
        assert_eq!(estimate.layers, 9);
    }

    #[test]
    fn zero_vram_means_cpu_only() {
        let estimate = estimate_gpu_layers(4.0, 33, 0.0, 2048);
        assert_eq!(estimate.layers, 0);
    }

    #[test]
    fn vram_below_the_reserve_means_cpu_only() {
        // 0.4 GiB VRAM - 0.5 GiB reserve < 0 → no layers.
        let estimate = estimate_gpu_layers(4.0, 33, 0.4, 2048);
        assert_eq!(estimate.layers, 0);
    }

    #[test]
    fn unreadable_file_size_means_cpu_only() {
        let estimate = estimate_gpu_layers(0.0, 33, 8.0, 2048);
        assert_eq!(estimate.layers, 0);
        assert_eq!(estimate.file_size_gb, 0.0);
    }

    #[test]
    fn estimate_reports_the_intermediate_values() {
        let estimate = estimate_gpu_layers(4.0, 33, 8.0, 2048);
        assert!((estimate.kv_cache_gb - 0.512).abs() < 1e-6);
        assert!((estimate.safe_vram_gb - 7.5).abs() < 1e-6);
    }
}
