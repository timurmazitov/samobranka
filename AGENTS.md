# Agent Guide for Samobranka

These instructions apply to AI coding agents working in this repository.

## Project Overview

- Samobranka is a desktop application for recording meetings, transcribing audio, and generating summaries.
- The supported app lives in `frontend/`: Next.js/React provides the UI, and the Rust/Tauri core handles native behavior, audio, persistence, transcription, and summary orchestration.
- Local transcription uses a single engine: transcribe.cpp (provider `transcribeCpp`, runtime compute modes auto/vulkan/cpu; GGUF model catalog). Diarization is a separate, provider-independent stage performed by the audio.cpp library (Nemotron model). The compute-mode setting is shared by all three engines — transcription, diarization, and summary generation; a diarization pass whose requested backend fails at session creation falls back to CPU once with a `diarization-backend-warning` toast, and BuiltInAI summary generation gets the same managed fallback with a `summary-backend-warning` toast. The BuiltInAI summary provider runs in the `llama-helper` sidecar over the pinned, staged llama.cpp runtime (dlopen FFI, ADR 0008); other summary providers (Ollama, cloud) run outside it — do not assume every provider runs locally.
- Frontend code invokes Tauri commands; Rust emits events that update frontend state. Preserve existing command contracts, event payloads, and state ownership.

See [architecture and audio pipeline](docs/architecture.md), including [frontend/native communication](docs/architecture.md#frontend-and-native-communication) and [model management](docs/architecture.md#transcription-and-model-management).

## Agent skills

### Issue tracker

Issues and specs live as markdown files under `.scratch/` in this repo. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: the five canonical labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Development Commands

Use pnpm 9.15.9. Run these commands from `frontend/`:

Before running desktop dev/build commands, complete the [first-run sidecar setup](docs/BUILDING.md#first-run-sidecar-setup). Installing frontend dependencies alone does not stage `llama-helper`. For summary generation the sidecar also needs the pinned llama.cpp runtime: run `pnpm run stage:llama` once — debug sidecar builds find `frontend/src-tauri/llama-runtime/` through a compile-time workspace fallback, packaged layouts place the runtime next to the sidecar binary, and `LLAMA_RUNTIME_PATH` overrides both.

There are no compile-time GPU build variants for the app: transcription acceleration is a runtime decision of the transcribe.cpp engine (Vulkan through the system loader). Summary inference in the `llama-helper` sidecar dlopens the pinned llama.cpp runtime staged by `pnpm run stage:llama`; the sidecar has no cargo GPU features — the compute mode is a runtime decision there too. See [GPU acceleration](docs/GPU_ACCELERATION.md).

macOS builds require libclang for `bindgen` (pulled in by `coreaudio-sys`); download a current LLVM release into `.tools/` and set `LLVM_CONFIG_PATH`/`LIBCLANG_PATH`. Linux and Windows builds no longer need libclang — the `llama-helper` sidecar stopped compiling llama.cpp from source and dlopens the staged runtime instead. See [local LLVM toolchain](docs/BUILDING.md#local-llvm-toolchain-tools).

| Command | Purpose |
| --- | --- |
| `pnpm install --frozen-lockfile` | Install the committed dependency set |
| `pnpm run tauri:dev` | Run the full desktop app |
| `pnpm run tauri:build` | Build the desktop app for production |

Use the Tauri app for development and validation; a standalone Next.js server does not exercise native commands, audio, or permissions.

See [build and platform setup](docs/BUILDING.md), [development commands and debugging](docs/BUILDING.md#development-commands-and-debugging), and [GPU acceleration](docs/GPU_ACCELERATION.md) for prerequisites and platform-specific options. After sidecar preparation, prefer the package scripts over clean-run wrappers, which can remove dependencies and generated output.

## Working in This Repository

- Read the relevant source before editing and follow existing patterns. Keep changes focused on the requested problem.
- Implement native behavior through existing Rust services and Tauri commands/events. Check callers and listeners when changing an interface.
- Check source and configuration before repeating technical examples or assumptions from documentation.

## Engineering Guardrails

- Preserve both audio outputs: recordings receive mixed audio, while transcription receives VAD-selected speech. A change to one path must not silently break the other.
- Preserve sample-rate conversions and the channel-drain/flush behavior during recording shutdown. Read the current pipeline and VAD implementation rather than assuming timing constants.
- Follow existing shared-state synchronization and async boundaries. Do not block async tasks or audio callbacks with expensive work.
- Use `perf_debug!()` and `perf_trace!()` for hot-path logging that should disappear in release builds. Keep pipeline and worker diagnostics aggregated rather than adding per-chunk logs.
- Reuse `AudioBufferPool` where applicable instead of adding avoidable audio-buffer allocations.
- Use Tauri path APIs for application files; do not hardcode platform-specific paths. Preserve platform permission handling.
- Use "microphone" and "system" consistently for audio-device roles. Keep errors user-friendly and logs diagnostic without exposing private meeting content.

## Source Map

| Area | Start here |
| --- | --- |
| Tauri entry point and command registration | [lib.rs](frontend/src-tauri/src/lib.rs) |
| Meeting persistence | [database/](frontend/src-tauri/src/database/) |
| Recording commands and lifecycle | [recording_commands.rs](frontend/src-tauri/src/audio/recording_commands.rs), [recording_manager.rs](frontend/src-tauri/src/audio/recording_manager.rs) |
| Device discovery and platform configuration | [devices/](frontend/src-tauri/src/audio/devices/) |
| Audio permissions | [permissions.rs](frontend/src-tauri/src/audio/permissions.rs) |
| Audio capture | [capture/](frontend/src-tauri/src/audio/capture/) |
| Mixing, resampling, and VAD | [pipeline.rs](frontend/src-tauri/src/audio/pipeline.rs), [vad.rs](frontend/src-tauri/src/audio/vad.rs) |
| Recording output | [recording_saver.rs](frontend/src-tauri/src/audio/recording_saver.rs) |
| Transcription providers and workers | [transcription/](frontend/src-tauri/src/audio/transcription/) |
| transcribe.cpp engine FFI layer (native library loading, ABI gate, compute modes) | [transcribe_cpp_engine/](frontend/src-tauri/src/transcribe_cpp_engine/) |
| transcribe.cpp model catalog and downloads | [catalog.rs](frontend/src-tauri/src/transcribe_cpp_engine/catalog.rs), [models.rs](frontend/src-tauri/src/transcribe_cpp_engine/models.rs), [TranscribeCppModelManager.tsx](frontend/src/components/TranscribeCppModelManager.tsx) |
| audio.cpp engine FFI layer (diarization only; native library loading, ABI gate) | [audio_cpp_engine/](frontend/src-tauri/src/audio_cpp_engine/) |
| audio.cpp diarization model catalog and downloads | [catalog.rs](frontend/src-tauri/src/audio_cpp_engine/catalog.rs), [models.rs](frontend/src-tauri/src/audio_cpp_engine/models.rs), [AudioCppModelManager.tsx](frontend/src/components/AudioCppModelManager.tsx) |
| Summary providers and orchestration | [summary/](frontend/src-tauri/src/summary/) |
| llama-helper sidecar: protocol, FFI engine over the pinned llama.cpp runtime (dlopen, ABI gate, inference), compute-backend selection | [main.rs](llama-helper/src/main.rs), [ffi.rs](llama-helper/src/ffi.rs), [engine.rs](llama-helper/src/engine.rs), [runtime.rs](llama-helper/src/runtime.rs), [backend.rs](llama-helper/src/backend.rs) |
| Recording UI and shared frontend state | [page.tsx](frontend/src/app/page.tsx), [SidebarProvider.tsx](frontend/src/components/Sidebar/SidebarProvider.tsx), [RecordingStateContext.tsx](frontend/src/contexts/RecordingStateContext.tsx) |
| Notes column (permanent meeting list between sidebar and content), its width persistence and layout offsets | [NotesColumn/](frontend/src/components/NotesColumn/), [notes-column-width.ts](frontend/src/lib/notes-column-width.ts), [layout-offset.ts](frontend/src/lib/layout-offset.ts), [meeting-route.ts](frontend/src/lib/meeting-route.ts) |
| Theme model and store/localStorage bridge, provider, anti-flash script, settings card | [theme.ts](frontend/src/lib/theme.ts), [ThemeContext.tsx](frontend/src/contexts/ThemeContext.tsx), [theme-init.js](frontend/public/theme-init.js), [ThemeSelector.tsx](frontend/src/components/ThemeSelector.tsx) |
| Native window theme at startup | [theme.rs](frontend/src-tauri/src/theme.rs) |
| App launch settings: autostart registration commands (OS registration is the source of truth), the show_window_on_start early read, the shared compute_mode read path (`saved_compute_mode` for transcription/diarization/BuiltInAI summary), and the «Приложение» settings card | [autostart.rs](frontend/src-tauri/src/autostart.rs), [startup.rs](frontend/src-tauri/src/startup.rs), [app-launch.ts](frontend/src/lib/app-launch.ts), [PreferenceSettings.tsx](frontend/src/components/PreferenceSettings.tsx) |

## Verification and Privacy

- Exercise the changed path in the Tauri app when application behavior changes. Check relevant platform permissions, devices, and models for native/audio work.
- Use existing frontend tests under `frontend/tests/` and Rust tests for the affected subsystem. Inspect their runner and configuration before choosing commands; do not assume a `pnpm test` script exists.
- For documentation-only changes, check links and any changed commands or configuration rather than building the app unnecessarily.
- Report exactly what ran, observed results, the platform, and what remains untested. Never invent build, test, or hardware results.
- Use synthetic or redacted reproduction data. Never share private recordings, transcripts, credentials, or unredacted logs and attachments.

## Issues, PRs, and Authorization

- When preparing an issue or PR, read and follow [CONTRIBUTING.md](CONTRIBUTING.md) for duplicate searches, coordination with existing work, branch targets, review expectations, and submission requirements. Local-only edits and investigations do not require a GitHub duplicate search.
- Do not commit, push, create issues or PRs, or post comments without explicit user authorization for that action. Permission to edit locally is not permission to publish.
- Before requesting publication authorization, provide related issue/PR links, a concise change explanation, verification results, and known limitations.
