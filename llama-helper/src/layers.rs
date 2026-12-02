//! VRAM detection and the GPU layer-count heuristic.
//!
//! The heuristic itself is historic and deliberately unchanged (KV-cache
//! guess from the file size, 0.5 GB reserve, layer cost from the file size)
//! and stays a pure function ([`estimate_gpu_layers`]) so it can be
//! unit-tested without hardware. The VRAM *source* is ggml: free/total
//! memory of the device the model load will actually offload to, queried
//! through `ggml_backend_dev_memory` ([`default_gpu_layers`]). The old
//! conservative "4 GB for Vulkan" stub and the per-backend Metal/CUDA probes
//! are gone — every backend (Vulkan/Metal/CUDA) enumerates through the same
//! ggml device registry, so one ggml call covers them all.

use std::path::Path;

use crate::ffi::LlamaRuntime;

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
    /// Weight cost of one layer (`file_size_gb / model_layers`); 0 on the
    /// short-circuited CPU-only paths (the breakdown is only defined when
    /// the per-layer division actually ran).
    pub weight_per_layer_gb: f32,
    /// KV-cache cost of one layer (`kv_cache_gb / model_layers`); 0 on the
    /// short-circuited CPU-only paths.
    pub kv_per_layer_gb: f32,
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

    // The per-layer cost breakdown the load diagnostics also print; 0 on the
    // short-circuited CPU-only paths so it is never NaN/inf from dividing by
    // a zero layer count.
    let (layers, weight_per_layer_gb, kv_per_layer_gb) =
        if file_size_gb <= 0.0 || safe_vram_gb <= 0.0 || model_layers == 0 {
            (0, 0.0, 0.0)
        } else {
            let weight_per_layer = file_size_gb / model_layers as f32;
            let kv_per_layer = kv_cache_gb / model_layers as f32;
            let total_per_layer = weight_per_layer + kv_per_layer;
            let layers = ((safe_vram_gb / total_per_layer).floor() as u32).min(model_layers);
            (layers, weight_per_layer, kv_per_layer)
        };

    LayerEstimate {
        layers,
        model_layers,
        file_size_gb,
        kv_cache_gb,
        safe_vram_gb,
        weight_per_layer_gb,
        kv_per_layer_gb,
    }
}

const GIB: f32 = 1024.0 * 1024.0 * 1024.0;

/// Historic entry point: estimate the model's layer count from its file size
/// (TODO: use actual model metadata), read the file size, query the real
/// free VRAM of the device the requested `mode` selects, and run the pure
/// heuristic — printing the stderr diagnostics. Returns the layer count and
/// the selected device (for the engine's requested-vs-actual report).
pub fn default_gpu_layers(
    runtime: &LlamaRuntime,
    model_path: &Path,
    context_size: u32,
    mode: crate::backend::BackendRequest,
) -> (u32, Option<crate::ffi::DeviceInfo>) {
    // The device the model load will offload to (default params:
    // devices = NULL, main_gpu = 0 → the first registered GPU the mode
    // allows). Its free memory — read now, at model-load time — is the
    // heuristic's VRAM budget; no eligible device means 0 and CPU.
    let gpu = runtime.selected_gpu_device(mode);
    let vram = gpu
        .as_ref()
        .map(|device| device.memory_free as f32 / GIB)
        .unwrap_or(0.0);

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
        return (0, gpu);
    }

    eprintln!("📊 VRAM Analysis:");
    match &gpu {
        Some(device) => {
            eprintln!("   • Device: {} (backend {})", device.name, device.backend);
            eprintln!(
                "   • VRAM free/total: {:.2} / {:.2} GB",
                device.memory_free as f32 / GIB,
                device.memory_total as f32 / GIB
            );
        }
        None => {
            if mode == crate::backend::BackendRequest::Cpu {
                eprintln!("   • Device: none — CPU mode requested, GPU offload disabled");
            } else {
                eprintln!("   • Device: none — no eligible GPU registered, 0.00 GB available");
            }
        }
    }
    // Safety buffer (500MB) for OS/Display
    eprintln!("   • Safe Limit: {:.2} GB", estimate.safe_vram_gb);
    eprintln!("   • Model Weights: {:.2} GB", estimate.file_size_gb);
    eprintln!(
        "   • KV Cache ({} ctx): {:.2} GB",
        context_size, estimate.kv_cache_gb
    );

    if estimate.safe_vram_gb <= 0.0 {
        eprintln!("⚠️ No safe VRAM available, using CPU only");
        return (0, gpu);
    }

    let weight_per_layer = estimate.weight_per_layer_gb;
    let kv_per_layer = estimate.kv_per_layer_gb;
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

    (estimate.layers, gpu)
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
    fn vram_exactly_at_the_reserve_means_cpu_only() {
        // safe = 0.5 - 0.5 = 0.0 → the `<= 0.0` guard, not a single layer.
        let estimate = estimate_gpu_layers(4.0, 33, 0.5, 2048);
        assert_eq!(estimate.layers, 0);
        assert_eq!(estimate.safe_vram_gb, 0.0);
    }

    #[test]
    fn zero_model_layers_means_cpu_only() {
        // Guards the division by model_layers in the per-layer cost.
        let estimate = estimate_gpu_layers(4.0, 0, 8.0, 2048);
        assert_eq!(estimate.layers, 0);
    }

    #[test]
    fn exact_fit_floor_boundary() {
        // All values exactly representable in f32: 3 GiB file, 32 layers,
        // 1000 ctx → kv = 0.25, per-layer = 3.25/32 = 0.1015625 GiB.
        // safe = 1.015625 = exactly 10 layers' worth → 10, not 9 or 11.
        let exact = estimate_gpu_layers(3.0, 32, 1.515625, 1000);
        assert_eq!(exact.layers, 10);
        // A hair below the exact fit drops one layer.
        let below = estimate_gpu_layers(3.0, 32, 1.515625 - 0.0001, 1000);
        assert_eq!(below.layers, 9);
    }

    #[test]
    fn estimate_reports_the_intermediate_values() {
        let estimate = estimate_gpu_layers(4.0, 33, 8.0, 2048);
        assert!((estimate.kv_cache_gb - 0.512).abs() < 1e-6);
        assert!((estimate.safe_vram_gb - 7.5).abs() < 1e-6);
        // The per-layer cost breakdown the load diagnostics print:
        // 4 GiB weights / 33 layers and 0.512 GiB KV / 33 layers.
        assert!((estimate.weight_per_layer_gb - 4.0 / 33.0).abs() < 1e-6);
        assert!((estimate.kv_per_layer_gb - 0.512 / 33.0).abs() < 1e-6);
    }

    #[test]
    fn the_per_layer_breakdown_is_zero_on_the_cpu_only_paths() {
        // The short-circuited estimates never divide by the model layer
        // count, so the breakdown fields stay 0 instead of NaN/inf.
        let no_vram = estimate_gpu_layers(4.0, 33, 0.0, 2048);
        assert_eq!(no_vram.weight_per_layer_gb, 0.0);
        assert_eq!(no_vram.kv_per_layer_gb, 0.0);
        let no_layers = estimate_gpu_layers(4.0, 0, 8.0, 2048);
        assert_eq!(no_layers.weight_per_layer_gb, 0.0);
        assert_eq!(no_layers.kv_per_layer_gb, 0.0);
    }
}
