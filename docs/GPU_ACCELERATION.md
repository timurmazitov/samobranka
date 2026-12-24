# GPU Acceleration Guide

Samobranka has no compile-time GPU build variants. The application always compiles CPU-only; hardware acceleration is chosen at runtime by the native runtimes it loads:

*   **Transcription** runs on the prebuilt transcribe.cpp runtime (staged with `pnpm run stage:transcribe`) and follows the compute-mode setting in **Settings → General → Application → Hardware acceleration** («Аппаратное ускорение»): **Auto**, **Vulkan (GPU)**, or **CPU**.
*   **Diarization** runs on the audio.cpp library (Nemotron-3 Diarization model) and follows the same compute-mode setting as transcription; in **Auto** it picks its compute backend from the available hardware.
*   **Summaries** via the local `llama-helper` sidecar run on the pinned, staged llama.cpp runtime (release `v1.1.0` → nightly `b12774`, staged with `pnpm run stage:llama`) and follow the same compute-mode setting as transcription and diarization. Windows gets GPU summaries through the Vulkan lane for the first time; macOS uses the Metal lane. See the [build instructions](BUILDING.md#first-run-sidecar-setup).

## transcribe.cpp (transcription)

The staged release lanes ship prebuilt Vulkan backend modules next to the CPU ones. No SDK or toolkit is needed at build time: running on GPU only requires a working Vulkan driver/loader provided by the system (`libvulkan.so.1` on Linux, `vulkan-1.dll` on Windows — both installed with GPU drivers).

Behavior:

*   **Vulkan requested but no usable driver** — the engine falls back to CPU automatically with a user-facing warning (`transcription-warning`) and a log entry; transcripts are unaffected, just slower.
*   **The backend mask is fixed per process.** The transcribe.cpp library fixes the set of allowed backends at the first registration, so changing Auto/Vulkan/CPU takes effect only after restarting the app.
*   On macOS the staged lane carries Metal backend modules instead of Vulkan.

Verify a Vulkan driver without the app: `vulkaninfo` (Linux/Windows SDK tools) or the `transcribecpp_diagnostics` Tauri command, which reports the loaded library, version, ABI hash, and the lane's backend list.

## Diarization (audio.cpp)

The audio.cpp diarization library is loaded at runtime and follows the same compute-mode setting as transcription (**Settings → General → Application → Hardware acceleration** → **Auto** / **Vulkan (GPU)** / **CPU**):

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

## Summaries (llama.cpp)

Local summary generation (the BuiltInAI provider) runs in the `llama-helper` sidecar, which dlopens the pinned, staged llama.cpp runtime (release `v1.1.0` → nightly `b12774`, SHA-256-pinned per asset; stage it with `pnpm run stage:llama`). The sidecar follows the same compute-mode setting as transcription and diarization (**Settings → General → Application → Hardware acceleration** → **Auto** / **Vulkan (GPU)** / **CPU**); cloud summary providers and Ollama are unaffected by it.

*   **Auto** — the Vulkan module is loaded with the CPU modules; when the ggml device registry sees no usable GPU, generation runs on CPU. This is the intended auto semantics, not a fallback.
*   **Vulkan (GPU)** — GPU offload is requested; the number of offloaded layers is computed from the actually selected device's real free/total VRAM (`ggml_backend_dev_memory`), with partial offload when the VRAM does not fit the whole model.
*   **CPU** — GPU devices are never selected and no layers are offloaded.

The setting is read at the start of every summary generation and passed to the sidecar in the generate/prepare requests (protocol v3), so a change applies from the next generation without restarting the app. The `ping` response carries the protocol version, letting the app diagnose an outdated sidecar binary.

**CPU fallback.** When the requested non-CPU backend cannot serve the model — no device, no driver, or model/context creation failing on the GPU backend — the sidecar degrades or retries exactly once on CPU, logs a WARN with the requested and actual backends (both errors when the retry itself fails), and the app emits `summary-backend-warning` before generation starts, surfaced as a toast at most once per app session — also in **Auto** mode, whose detection is a heuristic that can false-positive exactly on the machines that fall back. The fallback does not stick: each new generation retries the requested mode. One honest limitation: degenerate output from a numerically broken driver (the session is created successfully but generation produces garbage) is not detected by this creation-time mechanism.

There is **no CUDA codepath**: no lane ships a CUDA module, uniformly with audio.cpp; NVIDIA hardware is accelerated through Vulkan. Diagnostic env knobs are passed through to the sidecar: `GGML_VK_VISIBLE_DEVICES` (a working Vulkan kill-switch for testing the fallback — `GGML_DISABLE_VULKAN` only applies to statically linked builds and does nothing in the dlopen scheme), `GGML_BACKEND_PATH`, and `LLAMA_RUNTIME_PATH` overriding the runtime directory itself.

## Platform Notes

### Linux

Nothing to install for GPU acceleration: the Vulkan loader comes from the system with the GPU drivers. The transcribe.cpp runtime is staged with `pnpm run stage:transcribe` and the llama.cpp runtime behind summaries with `pnpm run stage:llama` (see [RUNNING_LINUX.md](RUNNING_LINUX.md)). No build anywhere needs a Vulkan SDK — the sidecar dlopens the staged runtime instead of compiling llama.cpp. The staged Ubuntu archives additionally expect `libgomp1` at runtime (present on any desktop system; without `libvulkan1` the Vulkan module simply does not load and summaries fall back to CPU).

### macOS

The transcribe.cpp `macos-arm64-metal` lane provides Metal acceleration at runtime; no configuration is required. The staged llama.cpp `macos-arm64` lane behind summaries likewise carries the Metal backend module (`libggml-metal.dylib`), so summary Metal acceleration works out of the box.

### Windows

GPU drivers must provide `vulkan-1.dll` (the system Vulkan loader). It is never vendored into the installer; the transcribe.cpp and audio.cpp runtimes resolve it at execution. See [RUNNING_WINDOWS.md](RUNNING_WINDOWS.md) for staging and the VC++ Redistributable requirement.

The staged llama.cpp runtime behind BuiltInAI summaries follows the same rule: `ggml-vulkan.dll` imports the driver-provided `vulkan-1.dll`, so without a working Vulkan driver the GPU module simply fails to load and summary generation falls back to CPU (surfaced as a `summary-backend-warning` toast, at most once per app session). The upstream `win-vulkan-x64` archive ships no MSVC runtime — its DLLs import `MSVCP140.dll` / `VCRUNTIME140.dll` / `VCRUNTIME140_1.dll`, which the installed app already carries next to the executable via the audio.cpp staging; on a bare machine without those DLLs (e.g. a dev layout) install the Visual C++ 2015-2022 Redistributable (x64). The archive bundles `libomp.dll` (LLVM OpenMP) and its `LICENSE-LLVM-OpenMP` but no MIT `LICENSE`; Windows packaging fetches the llama.cpp MIT license from the pinned `v1.1.0` tag with a SHA-256 check before bundling. The installer maps the staged runtime into an `llama-runtime\` subdirectory of the install root so its `ggml*.dll` never collide with the transcribe.cpp runtime's same-named DLLs lying flat next to the executable; the sidecar probes that subdirectory first and falls back to the flat exe directory for pre-isolation layouts (`llama-helper/src/runtime.rs`). Isolation is completed inside the sidecar: it registers the backend modules explicitly from the resolved runtime directory **before** calling `llama_backend_init`, so upstream's guarded autoload (which would search the sidecar's own exe directory — the install root with transcribe.cpp's flat `ggml-vulkan.dll` — when the registry is still empty) never runs. Without that ordering the foreign Vulkan module shadowed the pinned one on Windows (a second copy of an already-loaded DLL base name is never mapped) and model load crashed on transcribe.cpp's `GGML_ASSERT` "unsupported buffer type".
