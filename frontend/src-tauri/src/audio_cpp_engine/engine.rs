//! The engine seam between the diarizer and the native FFI wrapper.
//!
//! Everything audio.cpp needs from the library goes through the traits in
//! this module: load a model file (family auto-detected, `family_hint =
//! NULL`), ask the model which tasks/modes it supports, and run one offline
//! diarization. Production uses [`NativeAudioCppEngine`] over
//! [`super::wrapper::AudioCpp`]; tests inject a fake so the diarizer contract
//! is exercised without a native library.
//!
//! Threading: the diarizer calls [`AudioCppModel::diarize`] from
//! `tokio::task::spawn_blocking` and guards the model handle with a mutex, so
//! a handle is never touched by two threads at once. The native implementation
//! keeps one diar/offline session and reuses it for sequential requests — one
//! session serviced by one thread at a time, never concurrent.

use std::path::Path;
use std::sync::{Arc, Mutex};

use super::backend::{session_config, AudioCppBackend};
use super::error::AudioCppError;
use super::wrapper::{AudioCpp, AudioCppResult, Model, Request, Session, SpeakerTurn};

/// audio.cpp task token for speaker diarization.
pub const DIAR_TASK: &str = "diar";
/// audio.cpp mode token for offline (whole-buffer) requests.
pub const OFFLINE_MODE: &str = "offline";

/// The audio pipeline delivers 16 kHz mono f32; the engine takes that same
/// contract for diarization.
pub const SAMPLE_RATE: i32 = 16_000;

/// Shortest input worth sending to the engine (10 ms at 16 kHz).
pub const MIN_SAMPLES: usize = 160;

/// Output of one offline diarization request.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct DiarizationOutput {
    /// Speaker turns with sample-based timestamps (16 kHz input).
    pub turns: Vec<SpeakerTurn>,
}

/// Loads model files. The diarizer only needs this one operation from the
/// library, so a fake can stand in for the whole FFI layer in tests.
pub trait AudioCppEngine: Send + Sync {
    fn load_model(&self, path: &Path) -> Result<Box<dyn AudioCppModel>, AudioCppError>;
}

/// A loaded model file. Handles are not thread-safe; callers serialize access.
pub trait AudioCppModel: Send {
    /// Family auto-detected from the GGUF embedded spec.
    fn family(&self) -> String;

    /// Capability query (`audiocpp_model_supports`): whether this model can
    /// run `task` in `mode`.
    fn supports(&self, task: &str, mode: &str) -> Result<bool, AudioCppError>;

    /// Creates the offline diarization session eagerly, at model load,
    /// falling back to CPU once when the requested non-CPU backend fails
    /// (`create_session_with_fallback`). After this returns, `diarize`
    /// reuses the live session instead of creating one lazily. Returns the
    /// requested and actual backends of the created session.
    fn prepare_diar_session(&self) -> Result<SessionBackends, AudioCppError>;

    /// Runs one offline diarization request on the calling thread.
    fn diarize(
        &mut self,
        audio: &[f32],
        sample_rate: i32,
    ) -> Result<DiarizationOutput, AudioCppError>;
}

/// [`AudioCppEngine`] backed by the loaded native library.
pub struct NativeAudioCppEngine {
    library: AudioCpp,
    /// The compute backend every session of every model loaded through
    /// this engine runs on (chosen by the caller from the saved compute
    /// mode and mapped to a shipped library variant at load time).
    backend: AudioCppBackend,
}

impl NativeAudioCppEngine {
    pub fn new(library: AudioCpp, backend: AudioCppBackend) -> Self {
        Self { library, backend }
    }
}

impl AudioCppEngine for NativeAudioCppEngine {
    fn load_model(&self, path: &Path) -> Result<Box<dyn AudioCppModel>, AudioCppError> {
        // Family-agnostic by design: the GGUF carries its own spec, so the
        // caller never guesses a family (docs/research/audio-cpp-c-api.md).
        let registry = self.library.create_registry()?;
        let model = registry.load_model(path, None)?;
        let backend = self.backend;
        Ok(Box::new(NativeAudioCppModel {
            library: self.library.clone(),
            model,
            backend,
            diar_session: Mutex::new(None),
        }))
    }
}

/// Loads the native audio.cpp library into an [`AudioCppEngine`] on the
/// caller-chosen compute backend.
///
/// This is the single place that constructs the engine; the diarization
/// service picks the backend from the saved compute mode
/// (`backend::backend_for_saved_mode`) before calling. The backend is mapped
/// to a shipped library variant at load time.
///
/// Blocking: the dynamic library load and ABI gate are slow. From async code
/// call this inside `tokio::task::spawn_blocking`.
pub fn load_native_engine(
    backend: AudioCppBackend,
) -> Result<Arc<dyn AudioCppEngine>, AudioCppError> {
    log::info!(
        "audioCpp compute backend: {} ({})",
        backend.label(),
        backend.session_token()
    );
    let library = AudioCpp::load_backend(backend)?;
    Ok(Arc::new(NativeAudioCppEngine::new(library, backend)))
}

/// The compute backend a diarization session was requested on and the one it
/// actually runs on. They differ when session creation fell back to CPU
/// (see `create_session_with_fallback`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionBackends {
    /// The backend the saved compute mode asked for; in `auto` this is the
    /// autodetected backend that was actually attempted first.
    pub requested: AudioCppBackend,
    /// The backend of the live session.
    pub actual: AudioCppBackend,
}

/// Creates the diarization session on `requested` through the injected
/// `factory` (the native model in production, a stub in tests).
///
/// When a non-CPU backend fails — for any reason, with no native status
/// classification: the library reports an unregistered backend only at
/// session creation — the creation is retried exactly once on CPU. A CPU
/// failure is not retried. When the retry also fails, the retry's error is
/// returned and both errors are in the log.
fn create_session_with_fallback<T>(
    requested: AudioCppBackend,
    mut factory: impl FnMut(AudioCppBackend) -> Result<T, AudioCppError>,
) -> Result<(T, SessionBackends), AudioCppError> {
    match factory(requested) {
        Ok(session) => Ok((
            session,
            SessionBackends {
                requested,
                actual: requested,
            },
        )),
        Err(error) if requested == AudioCppBackend::Cpu => Err(error),
        Err(error) => {
            log::warn!(
                "audioCpp session creation on the requested '{}' backend failed: {}; falling back to 'cpu'",
                requested.session_token(),
                error
            );
            match factory(AudioCppBackend::Cpu) {
                Ok(session) => Ok((
                    session,
                    SessionBackends {
                        requested,
                        actual: AudioCppBackend::Cpu,
                    },
                )),
                Err(retry_error) => {
                    log::warn!(
                        "audioCpp session creation on the 'cpu' fallback failed as well: {retry_error}"
                    );
                    Err(retry_error)
                }
            }
        }
    }
}

/// [`AudioCppModel`] backed by the native library.
struct NativeAudioCppModel {
    library: AudioCpp,
    model: Model,
    backend: AudioCppBackend,
    /// The diar/offline session, created eagerly at model load and reused
    /// for sequential requests.
    diar_session: Mutex<Option<Session>>,
}

impl NativeAudioCppModel {
    /// Runs one offline request on the session created at model load.
    fn run_offline(
        &self,
        session_slot: &Mutex<Option<Session>>,
        audio: &[f32],
        sample_rate: i32,
    ) -> Result<AudioCppResult, AudioCppError> {
        let guard = session_slot
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let session = guard
            .as_ref()
            .expect("the diarization session is created at model load");

        let mut request = Request::new(&self.library)?;
        request.set_audio(audio, sample_rate, 1)?;
        session.run(&request)
    }
}

impl AudioCppModel for NativeAudioCppModel {
    fn family(&self) -> String {
        self.model.family()
    }

    fn supports(&self, task: &str, mode: &str) -> Result<bool, AudioCppError> {
        self.model.supports(task, mode)
    }

    fn prepare_diar_session(&self) -> Result<SessionBackends, AudioCppError> {
        // The native session factory: one task, one mode, on the backend's
        // already-loaded library variant.
        let (session, backends) = create_session_with_fallback(self.backend, |backend| {
            self.model.create_session(
                DIAR_TASK,
                OFFLINE_MODE,
                Some(&session_config(backend)),
                None,
            )
        })?;
        *self
            .diar_session
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(session);
        Ok(backends)
    }

    fn diarize(
        &mut self,
        audio: &[f32],
        sample_rate: i32,
    ) -> Result<DiarizationOutput, AudioCppError> {
        let result = self.run_offline(&self.diar_session, audio, sample_rate)?;

        Ok(DiarizationOutput {
            turns: result.speaker_turns()?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio_cpp_engine::error::Status;

    /// A session-creation failure, shaped like the native one.
    fn native_create_error(detail: &str) -> AudioCppError {
        AudioCppError::Native {
            status: Status::Runtime,
            detail: Some(detail.to_string()),
            context: "audiocpp_session_create",
        }
    }

    #[test]
    fn a_session_created_on_the_first_try_reports_no_fallback() {
        let mut attempts = Vec::new();
        let (session, backends) =
            create_session_with_fallback(AudioCppBackend::Vulkan, |backend| {
                attempts.push(backend);
                Ok("session")
            })
            .expect("session creation succeeds");

        assert_eq!(attempts, vec![AudioCppBackend::Vulkan]);
        assert_eq!(session, "session");
        assert_eq!(
            backends,
            SessionBackends {
                requested: AudioCppBackend::Vulkan,
                actual: AudioCppBackend::Vulkan,
            }
        );
    }

    #[test]
    fn a_failed_vulkan_attempt_retries_once_on_cpu_and_reports_the_fallback() {
        let mut attempts = Vec::new();
        let (session, backends) =
            create_session_with_fallback(AudioCppBackend::Vulkan, |backend| {
                attempts.push(backend);
                if backend == AudioCppBackend::Vulkan {
                    Err(native_create_error(
                        "Vulkan backend requested but it is not registered in this build",
                    ))
                } else {
                    Ok("cpu session")
                }
            })
            .expect("the cpu retry succeeds");

        assert_eq!(
            attempts,
            vec![AudioCppBackend::Vulkan, AudioCppBackend::Cpu],
            "exactly one cpu retry"
        );
        assert_eq!(session, "cpu session");
        assert_eq!(
            backends,
            SessionBackends {
                requested: AudioCppBackend::Vulkan,
                actual: AudioCppBackend::Cpu,
            }
        );
    }

    #[test]
    fn a_failed_cpu_attempt_is_not_retried() {
        let mut attempts = Vec::new();
        let result = create_session_with_fallback(
            AudioCppBackend::Cpu,
            |backend| -> Result<&str, AudioCppError> {
                attempts.push(backend);
                Err(native_create_error("out of memory"))
            },
        );

        assert_eq!(attempts, vec![AudioCppBackend::Cpu], "no retry on cpu");
        let error = result.unwrap_err();
        assert!(
            error.to_string().contains("out of memory"),
            "the original error is returned: {error}"
        );
    }

    #[test]
    fn when_the_cpu_retry_also_fails_the_retry_error_is_returned() {
        let mut attempts = Vec::new();
        let result = create_session_with_fallback(
            AudioCppBackend::Vulkan,
            |backend| -> Result<&str, AudioCppError> {
                attempts.push(backend);
                Err(native_create_error(if backend == AudioCppBackend::Vulkan {
                    "vulkan is not registered"
                } else {
                    "cpu is out of memory"
                }))
            },
        );

        assert_eq!(
            attempts,
            vec![AudioCppBackend::Vulkan, AudioCppBackend::Cpu],
            "exactly one cpu retry"
        );
        let error = result.unwrap_err();
        assert!(
            error.to_string().contains("cpu is out of memory"),
            "the retry error is returned outward: {error}"
        );
        assert!(
            !error.to_string().contains("vulkan is not registered"),
            "the original error stays in the log: {error}"
        );
    }

    #[test]
    fn task_and_mode_tokens_match_the_audio_cpp_vocabulary() {
        // Independent source of truth: audiocpp_model_supports(model,
        // "diar", "offline"|"streaming").
        assert_eq!(DIAR_TASK, "diar");
        assert_eq!(OFFLINE_MODE, "offline");
    }

    #[test]
    fn empty_diarization_output_has_no_turns() {
        let output = DiarizationOutput::default();
        assert!(output.turns.is_empty());
    }
}
