# GPU Acceleration Guide

Samobranka has no compile-time GPU build variants. The application always compiles CPU-only; hardware acceleration is chosen at runtime by the native runtimes it loads:

*   **Transcription** runs on the prebuilt transcribe.cpp runtime (staged with `pnpm run stage:transcribe`) and follows the compute-mode setting in **Settings → Transcript Model**: **Auto**, **Vulkan (GPU)**, or **CPU**.
*   **Diarization** runs on the audio.cpp library (Nemotron-3 Diarization model) and follows the same compute-mode setting as transcription; in **Auto** it picks its compute backend from the available hardware.
*   **Summaries** via the local `llama-helper` sidecar can use its optional GPU features (`metal`, `cuda`, `vulkan`); the shipped release lanes build it CPU-only on Windows/Linux and with Metal on macOS. See the [build instructions](BUILDING.md#first-run-sidecar-setup).

## transcribe.cpp (transcription)

The staged release lanes ship prebuilt Vulkan backend modules next to the CPU ones. No SDK or toolkit is needed at build time: running on GPU only requires a working Vulkan driver/loader provided by the system (`libvulkan.so.1` on Linux, `vulkan-1.dll` on Windows — both installed with GPU drivers).

Behavior:

*   **Vulkan requested but no usable driver** — the engine falls back to CPU automatically with a user-facing warning (`transcription-warning`) and a log entry; transcripts are unaffected, just slower.
*   **The backend mask is fixed per process.** The transcribe.cpp library fixes the set of allowed backends at the first registration, so changing Auto/Vulkan/CPU takes effect only after restarting the app.
*   On macOS the staged lane carries Metal backend modules instead of Vulkan.

Verify a Vulkan driver without the app: `vulkaninfo` (Linux/Windows SDK tools) or the `transcribecpp_diagnostics` Tauri command, which reports the loaded library, version, ABI hash, and the lane's backend list.

## Diarization (audio.cpp)

The audio.cpp diarization library is loaded at runtime and follows the same compute-mode setting as transcription (**Settings → Transcript Model** → **Auto** / **Vulkan (GPU)** / **CPU**):

*   **Auto** — the compute backend is chosen from hardware detection: an NVIDIA, AMD, or Intel GPU selects the Vulkan backend (Vulkan is served by the GPU driver's ICD, so no manual configuration is needed); no supported GPU selects CPU.
*   **Vulkan (GPU)** — the Vulkan backend is requested regardless of detection.
*   **CPU** — the CPU backend is requested.

The setting is read at the start of every diarization pass — the engine, model, and session live for exactly one pass — so a change applies from the next pass without restarting the app. (Transcription keeps its per-process rule: the transcribe.cpp backend mask is fixed at the first registration, so its mode changes take effect only after a restart.)

**CPU fallback.** If session creation on the requested non-CPU backend fails — for any reason, e.g. a Vulkan driver that passes detection but cannot actually serve the backend — the pass retries exactly once on CPU instead of finishing without speaker labels. Every fallback is logged (WARN with the requested backend and the original error), and the `diarization-backend-warning` event surfaces as a toast at the start of the pass — at most once per app session, and also in **Auto** mode, whose detection is a heuristic that can false-positive exactly on the machines that fall back. The fallback does not stick: each new pass retries the requested mode, so fixing the driver restores GPU diarization.

There is **no CUDA codepath** for audio.cpp. The C ABI accepts a `"cuda"` backend token, but the pinned audio.cpp release archives ship only `cpu` and `vulkan` library flavours, so this app never selects or loads a CUDA library. NVIDIA hardware is accelerated through Vulkan; that is the supported path.

On Windows, packaging stages a single flat Vulkan-flavoured `audiocpp.dll` (plus the MSVC runtime) next to the executable; the Vulkan flavour also registers the CPU backend, so the CPU fallback needs no second library. The loader additionally probes a per-variant `audiocpp-libs/cpu|vulkan/` layout for multi-variant and development installs, and the `AUDIOCPP_LIBRARY_PATH` environment variable overrides everything. On Linux and macOS no audio.cpp library is packaged, so diarization degrades to the `no_runtime` state there (see [RUNNING_LINUX.md](RUNNING_LINUX.md)).

Downloaded models are backend-agnostic GGUF files: every library variant
loads the same catalog, so switching the compute backend (or moving a model
directory between machines) never invalidates an already-downloaded model or
any setting.

## Platform Notes

### Linux

Nothing to install for GPU acceleration: the Vulkan loader comes from the system with the GPU drivers. The transcribe.cpp runtime is staged with `pnpm run stage:transcribe` (see [RUNNING_LINUX.md](RUNNING_LINUX.md)). The optional `vulkan` feature of the `llama-helper` sidecar is the only build that needs a Vulkan SDK, and only if you choose to build it that way.

### macOS

The transcribe.cpp `macos-arm64-metal` lane provides Metal acceleration at runtime; no configuration is required.

### Windows

GPU drivers must provide `vulkan-1.dll` (the system Vulkan loader). It is never vendored into the installer; the transcribe.cpp and audio.cpp runtimes resolve it at execution. See [RUNNING_WINDOWS.md](RUNNING_WINDOWS.md) for staging and the VC++ Redistributable requirement.

The staged llama.cpp runtime behind BuiltInAI summaries follows the same rule: `ggml-vulkan.dll` imports the driver-provided `vulkan-1.dll`, so without a working Vulkan driver the GPU module simply fails to load and summary generation falls back to CPU (surfaced as a `summary-backend-warning` toast, at most once per app session). The upstream `win-vulkan-x64` archive ships no MSVC runtime — its DLLs import `MSVCP140.dll` / `VCRUNTIME140.dll` / `VCRUNTIME140_1.dll`, which the installed app already carries next to the executable via the audio.cpp staging; on a bare machine without those DLLs (e.g. a dev layout) install the Visual C++ 2015-2022 Redistributable (x64). The archive bundles `libomp.dll` (LLVM OpenMP) and its `LICENSE-LLVM-OpenMP` but no MIT `LICENSE`; Windows packaging fetches the llama.cpp MIT license from the pinned `v1.1.0` tag with a SHA-256 check before bundling. The installer maps the staged runtime into an `llama-runtime\` subdirectory of the install root so its `ggml*.dll` never collide with the transcribe.cpp runtime's same-named DLLs lying flat next to the executable; the sidecar probes that subdirectory first and falls back to the flat exe directory for pre-isolation layouts (`llama-helper/src/runtime.rs`).
