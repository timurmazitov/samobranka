# CI/CD Hardware Acceleration Guide

This document explains the hardware acceleration configuration used by Samobranka CI/CD workflows.

## Overview

The application itself compiles CPU-only Rust on every platform: there are no compile-time GPU feature flags anywhere in the workspace. Acceleration comes from the native runtimes the app loads at execution:

| Component | Acceleration | How it is chosen |
| --- | --- | --- |
| **Transcription (transcribe.cpp)** | Vulkan or CPU (Metal on macOS) | Staged prebuilt runtime; compute mode Auto / Vulkan / CPU in settings; driver-provided system Vulkan loader |
| **Diarization (audio.cpp)** | Vulkan or CPU | Staged prebuilt runtime; follows the shared compute mode with one CPU retry + toast when the requested backend fails at session creation |
| **Summaries (llama-helper sidecar)** | Vulkan or CPU (Metal on macOS) | Staged prebuilt llama.cpp runtime (pinned `v1.1.0` → nightly `b12774`), dlopen'd by the sidecar; the compute mode reaches it per generate request |

No workflow installs a Vulkan SDK, and `vulkan-1.dll` / `libvulkan.so` are never vendored: every runtime resolves the Vulkan loader from the system (installed with GPU drivers). Without a usable driver the engines fall back to CPU. CUDA is not a CI configuration; see [docs/GPU_ACCELERATION.md](../../docs/GPU_ACCELERATION.md) for the runtime model.

The `llama-helper` sidecar (local summary inference) builds as plain Rust on every lane — there is nothing GPU-specific to compile:

| Workflow | Platform | llama-helper build |
| --- | --- | --- |
| `build.yml` (shared release) | Linux / Windows / macOS | `cargo build --release -p llama-helper` |
| `build-devtest.yml` | Linux / Windows / macOS | `cargo build --release -p llama-helper` |
| `build-windows.yml` | Windows | `cargo build --release -p llama-helper` |
| `build-linux.yml` | Linux | `cargo build --release -p llama-helper` |

## Windows Package Portability

ISA portability is provided by the upstream runtimes, not by our build: the staged llama.cpp and transcribe.cpp archives ship per-ISA CPU backend modules (`libggml-cpu-*` / `ggml-cpu-*.dll`) and the loader picks the best one for the host CPU at runtime. There is no CMake hook, no `RUSTFLAGS` baseline override and no pre-bundle cache verifier in the workflows anymore — those existed only for the removed static llama.cpp build (`llama-cpp-sys-2`).

All lanes share the single `v0-rust` Rust-cache prefix; the old `windows-portable-v1` / `linux-portable-v1` namespaces were retired together with the flags that motivated them.

## Native Runtime Staging

Instead of compiling GPU backends, the workflows stage prebuilt native runtimes before bundling:

- **transcribe.cpp** — `node scripts/stage-transcribe-native.mjs` (from `frontend/`) downloads the pinned v0.4.2 lane for the platform (`linux-x86_64-cpu-vulkan`, `windows-x86_64-cpu-vulkan`, `macos-arm64-metal`), verifies the SHA-256 pin, and extracts into `frontend/src-tauri/transcribecpp-runtime/`. A `--verify` step asserts completeness.
- **audio.cpp (diarization)** — on Windows, `frontend/src-tauri/scripts/stage-audiocpp-runtime.ps1` downloads the pinned v0.9.5 vulkan lib archive (SHA256-verified) and stages `audiocpp.dll` plus the MSVC runtime bundle into `frontend/src-tauri/audiocpp-runtime/`.
- **llama.cpp (summaries)** — `pnpm run stage:llama` (from `frontend/`) self-selects the current lane (`ubuntu-vulkan-x64`, `win-vulkan-x64`, `macos-arm64`), downloads the pinned `b12774` archive, verifies its SHA-256, extracts it and prunes everything the sidecar never dlopens (CLI binaries, `*-impl` libraries, `llama-common`, `mtmd`, `ggml-rpc`) so only the core modules land in `frontend/src-tauri/llama-runtime/`; a `--verify` step asserts completeness of that pruned set. The win zip ships no MIT `LICENSE` (only `LICENSE-LLVM-OpenMP`), so the staging script itself downloads the MIT text from the pinned `v1.1.0` tag and hash-verifies it into the staged directory — the MIT pin lives only in `scripts/stage-llama-native.mjs`, not in the workflows.

### Bundling the staged runtimes

`tauri.windows.conf.json` maps `audiocpp-runtime` and `transcribecpp-runtime` into the Windows install root, flat next to the executables, and `llama-runtime` into a same-named **subdirectory** of the install root — that is where the engines probe at runtime. The subdirectory isolates the llama.cpp `ggml*.dll` from the transcribe.cpp runtime's same-named DLLs (a flat layout would overwrite them; the sidecar probes the subdirectory first and falls back to the flat exe directory for pre-isolation installs). **Linux and macOS have no equivalent mapping yet** (a pre-existing gap that also applies to transcribe.cpp): the staged trees are downloaded and verified in CI, but only Windows installers currently carry them.

## Verification

### How to Verify a Package Build

1. **Check the workflow configuration**
   - No Vulkan SDK install steps, no GPU feature flags on any `cargo build`.
   - The `pnpm run stage:llama` and `--verify` steps completed for the lane.
2. **Check staged runtimes**
   - transcribe.cpp staging + `--verify` steps completed.
   - On Windows, the audio.cpp runtime verify step found `audiocpp.dll` and the MSVC bundle, and the llama.cpp MIT license step completed.
3. **Check the bundle (Windows)**
   - The install root contains the llama.cpp module set (`llama.dll`, `ggml*.dll`, `LICENSE`, `LICENSE-LLVM-OpenMP`) in the `llama-runtime\` subdirectory; only the transcribe.cpp `ggml*.dll` lie flat next to the executables.

### Runtime Verification

Confirm the packaged application transcribes and summarizes on the staged runtimes, uses the GPU where a Vulkan driver is present, and falls back to CPU with a warning where it is not.

## Troubleshooting

### Summarization Runs on CPU

No usable Vulkan driver/loader on the machine, or the compute mode is set to CPU — the sidecar falls back to CPU. Check the compute-mode setting and the sidecar stderr diagnostics (loaded runtime version, enumerated devices).

### Staging Fails

A SHA-256 mismatch deletes the partial download and fails the step by design: treat it as a packaging blocker and inspect the pin against the upstream release before changing anything. pnpm installation does not install or repair GPU toolchains — none are needed.

## Related Documentation

- [Building from Source](../../docs/BUILDING.md)
- [GPU Acceleration Guide](../../docs/GPU_ACCELERATION.md)
- [Workflow Overview](WORKFLOWS_OVERVIEW.md)
- [DevTest Workflow Guide](README_DEVTEST.md)
- [llama.cpp releases](https://github.com/ggml-org/llama.cpp/releases)
- [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp)

## Summary

- The Tauri app and the `llama-helper` sidecar always compile CPU-only Rust; acceleration is a runtime decision of the staged transcribe.cpp / audio.cpp / llama.cpp runtimes through the system Vulkan loader (Metal on macOS), with automatic CPU fallback.
- ISA portability comes from the upstream per-ISA CPU modules in the staged archives; the portable CMake hook, `x86-64-v2` RUSTFLAGS and the pre-bundle ggml verifier were removed with the static llama.cpp build.
- No workflow installs a Vulkan SDK.
- CUDA is not shipped in any staged lane and has no codepath in the app; NVIDIA GPUs are served through Vulkan, uniformly across the engines.
