# audio.cpp diarization on CPU-only machines: why it hard-fails and how to fix it

Date: 2026-11-30. Investigated against the v1.4.0 source tree (HEAD = release commit `d478a24`).
Trigger: user log from Windows, Samobranka 1.4.0, machine without a working Vulkan driver —
diarization died with `AUDIOCPP_ERR_RUNTIME ... Vulkan backend requested but it is not
registered in this build (available: CPU:0 ...)` while transcribe.cpp transcription fell back
to CPU and kept working.

---

## 1. TL;DR — how to run diarization on CPU right now

**There is no supported switch.** Samobranka 1.4.0 has *no* UI setting, *no* persisted config
key, and *no* environment variable that forces the audio.cpp diarization engine onto CPU:

- The only compute-mode setting in the app, **Settings → Transcription → "Compute mode"**
  (`transcribeBackend` = `auto`/`vulkan`/`cpu`), feeds **only transcribe.cpp**
  (transcription). It is never read by the audio.cpp diarization path.
- The only audio.cpp environment variable, `AUDIOCPP_LIBRARY_PATH`
  (`frontend/src-tauri/src/audio_cpp_engine/wrapper.rs:26`), overrides *which library file is
  loaded*, not the backend token requested from it — pointing it at a CPU-flavoured
  `audiocpp.dll` fails with the exact same error (see Q2 in §3).

What actually works today, in order of preference:

1. **Repair the Vulkan driver on the machine.** The failing machine is an i7-1185G7 (Iris Xe,
   Vulkan-capable). The shipped `audiocpp.dll` *is* the Vulkan variant
   (`.github/workflows/build-windows.yml:176`), and the Windows Vulkan loader
   `C:\Windows\System32\vulkan-1.dll` is present (that is why hardware detection reported
   `gpu_type: Vulkan` — `frontend/src-tauri/src/audio/hardware_detector.rs:199-201`). The
   audio.cpp Vulkan backend still did not register, which points at a broken/missing GPU
   driver ICD behind the loader. Installing/repairing the Intel graphics driver (verify with
   `vulkaninfo`, cf. `docs/GPU_ACCELERATION.md:19`) makes diarization work on GPU with zero
   app changes.
2. **After the driver is fixed (or after a patched build), re-run diarization from the
   meeting's Speakers panel** — the button calls `audiocpp_diarize_meeting`
   (`frontend/src/components/MeetingDetails/SpeakersPanel.tsx:438`,
   `frontend/src/lib/diarization.ts:45`). The transcript is already saved; only the speaker
   labels are missing, so nothing needs to be re-recorded or re-transcribed.
3. **Last-resort, unsupported hack (do NOT recommend to users):** the CPU/Vulkan decision is
   a pure file-presence check of `C:\Windows\System32\vulkan-1.dll`
   (`hardware_detector.rs:199-201`). If that file were absent, detection would return
   `GpuType::None` → backend `cpu` → diarization would run on CPU (the shipped Vulkan DLL
   also registers a CPU backend — the user's own error message lists `available: CPU:0 ...`).
   But `vulkan-1.dll` is a driver-owned system file; deleting/renaming it can break other
   software and Windows may restore it. There is deliberately no env override: the env vars
   the detector reads (`VULKAN_SDK`, `CUDA_PATH`, `CUDA_HOME`, `MEMORY_GB`) can only *add*
   false positives, never remove one (`hardware_detector.rs:160-184`, and the hardcoded
   `C:\Windows` fallback at `hardware_detector.rs:196` defeats `SystemRoot` overrides).

The real fix is a code change (Vulkan→CPU session fallback, mirroring transcribe.cpp) — see §4.

---

## 2. What happened (root cause)

Chain of events on the user's machine, each step cited:

1. **Hardware detection false-positive.** `HardwareProfile::detect()` logged
   `gpu_type: Vulkan, has_gpu_acceleration: true` (`hardware_detector.rs:56`). On Windows,
   "Vulkan support" means exactly one thing: the *file* `C:\Windows\System32\vulkan-1.dll`
   exists (`has_windows_vulkan_loader`, `hardware_detector.rs:199-201`, reached via
   `has_windows_vulkan_runtime`, `hardware_detector.rs:186-197`, and `has_vulkan_support`,
   `hardware_detector.rs:167-184`). The DLL is never loaded, no device is enumerated, no ICD
   is checked. The loader DLL can be present (Windows Update, leftover driver, another
   vendor's package) while no working Vulkan driver exists → false positive.
2. **Backend selection trusts the detection.** The diarization engine load calls
   `load_native_engine()` (`frontend/src-tauri/src/audio_cpp_engine/engine.rs:105-114`), which
   calls `autodetect_backend()` (`frontend/src-tauri/src/audio_cpp_engine/backend.rs:70-72`) =
   `AudioCppBackend::autodetect(HardwareProfile::detect().gpu_type)`; `GpuType::Vulkan` maps to
   `AudioCppBackend::Vulkan` (`backend.rs:41-46`). This is logged as
   `audioCpp compute backend: Vulkan GPU acceleration (vulkan)` (`engine.rs:107-111`).
   **No settings store, config file, or env var is consulted anywhere in this path.**
3. **The Vulkan-variant library loads fine.** Packaging ships exactly one `audiocpp.dll` on
   Windows — the one from the pinned **Vulkan** archive
   `audio-v0.9.5-lib-windows-x64-vulkan.zip` (`.github/workflows/build-windows.yml:167-178`,
   same in `.github/workflows/build.yml:182-193`), copied flat into the install root
   (`frontend/src-tauri/scripts/stage-audiocpp-runtime.ps1:89-93`,
   `frontend/src-tauri/tauri.windows.conf.json:5`). The loader finds it next to the executable
   (`wrapper.rs:60-100`, flat-layout branch at 89-95). Per the repo's own research, this DLL
   depends on `vulkan-1.dll` (`docs/research/audio-cpp-c-api.md:92-95`), which exists on the
   machine, so the library loads and the ABI gate passes (`wrapper.rs:136-148`).
4. **Model load succeeds; no session exists yet.** `AudioCppDiarizer::load_blocking` spawns
   the session thread, which only loads the GGUF and queries capabilities
   (`frontend/src-tauri/src/audio_cpp_engine/session_thread.rs:206-244` —
   `engine.load_model` + `model.supports`; **no `audiocpp_session_create`**). Hence the log
   `audioCpp diarization model 'nemotron-3-diarization-bf16.gguf' loaded (family
   'nemotron_3_diar'), supports diar / offline`
   (`frontend/src-tauri/src/audio/transcription/audio_cpp_diarizer.rs:140-143`).
5. **First `diarize()` lazily creates the session — and hard-fails.** The first request runs
   `NativeAudioCppModel::run_offline` (`audio_cpp_engine/engine.rs:127-152`), which creates the
   session with `session_config(self.backend)` = `{ backend: Some("vulkan"), device: 0,
   threads: N }` (`backend.rs:82-91`, token from `backend.rs:51-56`) via
   `audiocpp_session_create` (`wrapper.rs:323-368`). The native library has **only CPU
   registered** (its Vulkan backend never initialized — no working driver; the repo's research
   notes "GPU drivers and the Vulkan loader must be installed on the host",
   `docs/research/audio-cpp-c-api.md:98`), so it returns `AUDIOCPP_ERR_RUNTIME` with the detail
   text the user saw. The error is wrapped as `AudioCppError::Native { status: Runtime, .. }`
   (`frontend/src-tauri/src/audio_cpp_engine/error.rs:158-171`), displayed as
   `audiocpp_session_create failed: AUDIOCPP_ERR_RUNTIME (runtime error): <detail>`
   (`error.rs:211-224`), re-wrapped as `DiarizationError::EngineFailed` →
   `Diarization failed: ...` (`audio_cpp_diarizer.rs:70,219`), and logged by
   `run_and_overlay` (`frontend/src-tauri/src/audio/transcription/diarization_service.rs:481-484`)
   with the pass outcome `DiarizationStatus::Failed` (`diarization_service.rs:485-490`).
6. **The UI shows the generic failure.** Status `failed` maps to the toast/panel sentence
   "Speaker labels were skipped because diarization failed."
   (`frontend/src/i18n/locales/en/translation.json:1024`, resolver
   `frontend/src/lib/diarization.ts:110-125`). The transcript itself is kept — diarization is
   strictly optional (`diarization_service.rs:1-11`).

Why the "runtime unavailable" guard did not catch this: the pre-flight probe
`detect_runtime_available()` → `collect_diagnostics()` only *loads the library* and creates a
registry (`frontend/src-tauri/src/audio_cpp_engine/commands.rs:80-97`,
`wrapper.rs:123-148`) — it never creates a session, so a machine whose Vulkan backend fails
only at `audiocpp_session_create` still probes as `available: true` and the pass runs
(`frontend/src-tauri/src/audio/transcription/diarization_run.rs:457-466`).

---

## 3. Answers to the research questions

### Q1. How does the audio.cpp engine decide its compute backend?

Pure runtime hardware autodetect, nothing else:

- `load_native_engine()` (`audio_cpp_engine/engine.rs:105-114`) is the single construction
  site; it calls `autodetect_backend()` and logs the choice (`engine.rs:107-111`).
- `autodetect_backend()` (`audio_cpp_engine/backend.rs:70-72`) =
  `AudioCppBackend::autodetect(HardwareProfile::detect().gpu_type)`.
- The mapping (`backend.rs:41-46`): `Cuda | Vulkan → Vulkan`; `Metal | OpenCL | None → Cpu`.
  There is intentionally no CUDA value — the pinned audio.cpp archives ship only `cpu` and
  `vulkan` library flavours, and NVIDIA is served through the Vulkan ICD (module docs,
  `backend.rs:1-18`).
- `HardwareProfile::detect()` is cached process-wide in a `OnceLock`
  (`hardware_detector.rs:49-59`) and computes `gpu_type` by env-var/file heuristics (see Q4).
- The chosen backend becomes the session token `"vulkan"`/`"cpu"` (`backend.rs:51-56`) inside
  `audiocpp_backend_config` (`session_config`, `backend.rs:82-91`; FFI marshalling
  `wrapper.rs:330-342`).

So the value `"vulkan"` comes from **hardware detection only** — not a settings store, not a
config file, not an environment variable, not a hardcoded default. Searched for any override
(`AUDIOCPP_BACKEND`, `audiocppBackend`, `audioCppBackend`, `AUDIOCPP_COMPUTE`): **no matches
anywhere in the repo**.

### Q2. Is there any way to force CPU for diarization TODAY?

No. Evidence per channel:

- **Settings UI:** the only compute-mode selector is "Compute mode" in
  `frontend/src/components/TranscriptSettings.tsx:94-110` (values `auto`/`vulkan`/`cpu`,
  i18n keys `settingsTranscription.transcribeBackend*`,
  `frontend/src/i18n/locales/en/translation.json:765-768`). It saves `transcribeBackend` via
  `api_save_transcript_config` (`TranscriptSettings.tsx:72-84`), which is read back only by
  `saved_transcribe_cpp_compute_mode`
  (`frontend/src-tauri/src/audio/transcription/engine.rs:473-486`) for the **transcribe.cpp**
  engine. `frontend/src/components/AudioCppModelManager.tsx` contains no
  backend/vulkan/cpu/GPU control at all (grep: no matches).
- **Persisted setting keys:** the transcript settings table has exactly one backend column,
  `transcribeBackend TEXT NOT NULL DEFAULT 'auto'`
  (`frontend/src-tauri/migrations/20261120000000_add_transcribe_backend.sql:8`; upsert
  `frontend/src-tauri/src/database/repositories/setting.rs:223-233`; serde fields
  `frontend/src-tauri/src/api/api.rs:115-116,127-128`). There is no audio.cpp/diarization
  backend key.
- **Environment variables:** the only audio.cpp env var is `AUDIOCPP_LIBRARY_PATH`
  (`wrapper.rs:26`, read at `wrapper.rs:68-77`). It selects the library *file*
  (`resolve_library_path_in`, `wrapper.rs:64-100`) but the backend token still comes from
  autodetect (`engine.rs:106` → `session_config(self.backend)`, `engine.rs:141`), so a
  CPU-flavoured DLL would still be asked for `"vulkan"` and fail identically. The
  hardware-detector env vars (`CUDA_PATH`, `CUDA_HOME` — `hardware_detector.rs:160-165`;
  `VULKAN_SDK` — `hardware_detector.rs:168`; `MEMORY_GB` — `hardware_detector.rs:111`) can
  only force detection *toward* GPU, never toward CPU; the Windows check ends in a hardcoded
  `C:\Windows` probe (`hardware_detector.rs:196`) that no env var can suppress.
- **Config files on disk:** none. The app persists transcript settings in SQLite (above);
  audio.cpp reads no config file (its `registry_create` is called with `config_path = NULL`,
  `wrapper.rs:184-186`).

### Q3. Why does it fail — and why does transcribe.cpp survive?

**audio.cpp path (hard-fail):** autodetect says Vulkan (Q1) → `session_config` bakes in
`backend: "vulkan"` (`backend.rs:86-89`) → the *first* diarization request lazily calls
`audiocpp_session_create` (`audio_cpp_engine/engine.rs:137-143` → `wrapper.rs:345-358`) → the
native library, which on this machine registered only `CPU:0`, rejects the unregistered
requested backend with `AUDIOCPP_ERR_RUNTIME` → the error propagates unchanged
(the `?` on `create_session` at `engine.rs:138-143`, `audio_cpp_diarizer.rs:219`,
`diarization_service.rs:480-490`). There is
**no retry and no fallback branch anywhere in `audio_cpp_engine`** — the module docs state the
backend "is already limited to the library variants the pinned archives ship"
(`engine.rs:98-101`), i.e. the design assumed the *library variant* matches the machine, but
nothing validates that the *backend inside the loaded library* actually registered.

The audio.cpp C ABI offers no pre-flight backend query to build such a check on: the pinned
header's export list (registry/model/session/options/request/result/streaming/version/error
functions) contains no "is backend X available" entry point
(`docs/research/audio-cpp-c-api.md:21-38`); the failure is only observable *at*
`audiocpp_session_create`.

**transcribe.cpp path (designed degradation):**

- The app-level mode is a *user setting* with an `Auto` default
  (`ComputeMode`, `frontend/src-tauri/src/transcribe_cpp_engine/backend.rs:31-40`; parsing
  `backend.rs:86-92`; read from the DB at `audio/transcription/engine.rs:473-486`).
- Before loading a model, the app queries the library's **device registry**:
  `select_device(mode, devices)` checks `devices.backend_available(TRANSCRIBE_BACKEND_VULKAN)`
  and, when Vulkan was requested but never registered (missing driver), rewrites the request
  to CPU and sets `fell_back_to_cpu = true`
  (`transcribe_cpp_engine/backend.rs:191-218`, degrade at 198-201). In `Auto` mode the mask
  allows everything and the library itself ranks "discrete GPU → iGPU → CPU"
  (`backend.rs:32-33`), so a missing Vulkan driver simply leaves CPU devices.
- The fallback is surfaced: `vulkan_fell_back` + `vulkan_fallback_warning`
  (`frontend/src-tauri/src/transcribe_cpp_engine/transcription.rs:213-226`), emitted as a
  `transcription-warning` event (`audio/transcription/engine.rs:400-407`). (Caveat found
  during research: that event currently has **no frontend listener** —
  `.scratch/native-i18n/issues/08-delete-dead-strings.md:21` — so today the warning reaches
  only the log.)
- The user's log line `transcribeCpp model 'parakeet-ultra-Q8_0' loaded (backend 'CPU')`
  comes from `frontend/src-tauri/src/audio/transcription/transcribe_cpp_provider.rs:128-131`,
  printing the backend the model actually bound to.

In short: transcribe.cpp *asks the library what registered* and degrades before committing;
audio.cpp *tells the library what to use* and treats refusal as fatal.

### Q4. How does `hardware_detector.rs` decide `gpu_type: Vulkan`? Real probe or heuristic?

Heuristic — file/env presence only, no Vulkan API is ever touched
(`frontend/src-tauri/src/audio/hardware_detector.rs`):

- Order: Metal (macOS arch check, 87-92/154-158) → CUDA → Vulkan → None (`detect_gpu`,
  85-106).
- CUDA: `CUDA_PATH`/`CUDA_HOME` env vars set, or `/usr/local/cuda` exists (160-165).
- Vulkan: `VULKAN_SDK` env var set, or `/usr/lib/x86_64-linux-gnu/libvulkan.so` /
  `/usr/lib/libvulkan.so` exists (167-173); on Windows,
  `has_windows_vulkan_runtime` (186-197) → `has_windows_vulkan_loader` (199-201):
  `SystemRoot\System32\vulkan-1.dll` **is_file**, with a hardcoded `C:\Windows` fallback.
- Nothing calls `vkEnumeratePhysicalDevices`, loads the DLL, or checks for an ICD. So yes —
  it false-positives on any machine where the loader file exists without a working driver,
  exactly the reported case. (Bonus findings: memory is not detected either — it defaults to
  8 GB unless a `MEMORY_GB` env var is set, 109-118; the whole profile feeds only
  performance-tier/chunking defaults besides the audio.cpp backend choice.)
- Unit tests pin the file-presence behavior
  (`hardware_detector_finds_windows_vulkan_loader_in_system32`, 310-325), i.e. the heuristic
  is intentional, not an accident.

### Q5. Does the shipped audio.cpp build include Vulkan support?

**Windows: yes — Vulkan-only, in fact.** Both Windows workflows stage
`audio-v0.9.5-lib-windows-x64-vulkan.zip` (SHA256-pinned) and copy `audiocpp.dll` + MSVC
runtime flat into the install root (`.github/workflows/build-windows.yml:167-198`,
`.github/workflows/build.yml:182-208`, `stage-audiocpp-runtime.ps1:89-93`,
`tauri.windows.conf.json:5`). No CPU archive is staged and no `audiocpp-libs/<variant>/`
directories are produced by any CI job — the loader's per-variant directory support
(`wrapper.rs:49-58`, `LIBRARY_VARIANTS_DIR = "audiocpp-libs"`) is currently exercised only by
unit tests and dev instructions (`docs/RUNNING_LINUX.md:140-160`). So on a machine **with** a
working Vulkan driver, the shipped binaries *would* run diarization on Vulkan: the library
registers its Vulkan backend (repo research: the Windows Vulkan build imports `vulkan-1.dll`,
`docs/research/audio-cpp-c-api.md:92-95`) and the autodetected `"vulkan"` token succeeds.
Note `.github/workflows/ACCELERATION_GUIDE.md:12` claims packaging is
`audiocpp-libs/cpu|vulkan` — that does not match the CI reality (flat, Vulkan-only) and is a
doc bug.

**Linux: audio.cpp is not shipped at all.** The base `tauri.conf.json` bundle resources
contain only `templates/*.json`; no workflow stages `libaudiocpp.so` for Linux (grep over
`.github/workflows/build-linux.yml`, `release.yml`: no matches; the staging steps in
`build.yml` are gated `if: contains(inputs.platform, 'windows')`). Without the library,
diarization degrades to `no_runtime` by design (`docs/RUNNING_LINUX.md:163-165`,
`diarization_service.rs:42-44`). The deb does declare `libvulkan1` as a dependency
(`tauri.conf.json` bundle.linux.deb.depends).

**macOS:** no staging either; macOS is explicitly a later stage
(`wrapper.rs:29-30`, ADR `docs/adr/0001-audio-cpp-as-third-engine.md`).

### Q6. Minimal correct fix (research only — not implemented)

Mirror the transcribe.cpp degradation pattern at the one seam where audio.cpp commits to a
backend. Because the C ABI has no backend-availability query (Q3), the honest probe *is*
`audiocpp_session_create` itself — and the already-loaded Vulkan-variant DLL also registers
`CPU:0` (proven by the user's own error text), so the fallback needs no second DLL:

- **Primary change — `NativeAudioCppModel::run_offline` in
  `frontend/src-tauri/src/audio_cpp_engine/engine.rs:127-152`.** When the lazily created
  session's `create_session` fails and `self.backend != AudioCppBackend::Cpu`, log a warning
  and retry once with `session_config(AudioCppBackend::Cpu)` (`backend.rs:82-91`), storing the
  CPU session in the same `diar_session` slot. This is the exact analogue of
  `select_device`'s degrade branch (`transcribe_cpp_engine/backend.rs:198-201`) and of
  `vulkan_fell_back` (`transcribe_cpp_engine/transcription.rs:213-218`), and it keeps the
  failure mode identical to transcribe.cpp's: "transcripts/labels unaffected, just slower".
- **Surface the fallback.** Log via `warn!` (existing style), and consider a user-facing
  notice; the `transcription-warning` channel exists
  (`audio/transcription/engine.rs:400-407`) but currently has no frontend listener
  (`.scratch/native-i18n/issues/08-delete-dead-strings.md:21`), so reusing it implies adding
  one — alternatively extend the diarization terminal events the Speakers panel already
  renders (`diarization_service.rs:26-61`, `frontend/src/lib/diarization.ts:110-125`).
- **Optional hardening (not required for the minimal fix):**
  - Make `collect_diagnostics` (`audio_cpp_engine/commands.rs:80-85`) exercise a throwaway
    session so `detect_runtime_available` (`commands.rs:93-97`) and the `no_runtime` decision
    (`diarization_run.rs:457-466`) reflect session-level reality.
  - Record the fell-back state on `NativeAudioCppEngine` so a later pass can skip the doomed
    Vulkan attempt (today each pass re-loads the engine, `diarization_service.rs:518-524`).
  - Ship the CPU archive as `audiocpp-libs/cpu/audiocpp.dll` on Windows so a future
    "force CPU" setting has a matching variant; unnecessary for the fallback itself since the
    Vulkan DLL serves CPU sessions.
  - Fix the two stale docs: `docs/GPU_ACCELERATION.md:27` ("No supported GPU — the CPU
    variant is used and the app keeps working" is false when detection false-positives) and
    `.github/workflows/ACCELERATION_GUIDE.md:12` (packaging layout).
- **Not recommended as the fix:** making `hardware_detector.rs` probe Vulkan for real
  (loading `vulkan-1.dll`/`vkEnumeratePhysicalDevices`). It duplicates knowledge the native
  library already has, adds a new unsafe dependency to a shared detector used by unrelated
  features, and still races driver changes between detection and session creation. The
  session-create fallback fixes the failure at the exact point it occurs, for every cause
  (missing driver, broken ICD, headless session, future backend removals).

### Q7. Immediate practical steps for the affected user (strictly what the code reads)

1. **No setting exists — do not hunt for one.** "Compute mode" in Settings affects only
   transcription (transcribe.cpp), never diarization (Q2).
2. **Fix Vulkan on the machine** (preferred): install/repair the Intel graphics driver so the
   Vulkan ICD works; confirm with `vulkaninfo` (mentioned in `docs/GPU_ACCELERATION.md:19`).
   Then open the meeting → Speakers panel → run diarization again
   (`SpeakersPanel.tsx:404-475` → `audiocpp_diarize_meeting`,
   `frontend/src-tauri/src/audio/diarization_commands.rs:59`, registered in
   `frontend/src-tauri/src/lib.rs:804`). The existing transcript gets speaker labels without
   re-transcription (`diarization_run.rs:423-541`).
3. **If Vulkan cannot be fixed:** there is no supported CPU override in 1.4.0; the options
   are a patched build implementing §4, or — with full awareness of the risk — removing the
   *file* `C:\Windows\System32\vulkan-1.dll`, which flips the detector to `GpuType::None`
   (`hardware_detector.rs:199-201` → `backend.rs:44`) and makes diarization request `"cpu"`.
   This tampers with a driver-owned system file and is **not** a recommendation; it is stated
   only because it is the single lever the code actually reads.
4. `AUDIOCPP_LIBRARY_PATH` does **not** help (Q2): it swaps the DLL, not the requested
   backend token.

---

## 4. Recommended fix (summary, not implemented)

In `frontend/src-tauri/src/audio_cpp_engine/engine.rs`, function
`NativeAudioCppModel::run_offline` (lines 127-152): on `create_session` failure with a
non-CPU backend, warn and retry once with `AudioCppBackend::Cpu`, reusing the loaded library
and model (both backend-agnostic: `backend.rs:16-18`, `wrapper.rs:323-368`). Add a unit test
with a fake `AudioCppModel`/engine mirroring the existing fake-based tests in
`audio_cpp_diarizer.rs:236-505`. Optionally propagate a "fell back to CPU" signal to the UI
via the diarization events, and correct `docs/GPU_ACCELERATION.md` /
`.github/workflows/ACCELERATION_GUIDE.md`. This gives audio.cpp the same
"Vulkan requested → CPU degradation with a warning" contract transcribe.cpp already has
(`transcribe_cpp_engine/backend.rs:34-37`, `transcription.rs:222-226`), and turns the user's
hard failure into slower-but-working speaker labels.
