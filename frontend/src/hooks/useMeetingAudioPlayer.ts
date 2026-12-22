import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import {
  MeetingAudioPlaybackRateStore,
  meetingAudioPlaybackRateStore as defaultRateStore,
} from '@/lib/meeting-audio-playback-rate';

/**
 * The slice of HTMLMediaElement the player tickets use, as a seam: tests
 * inject a fake (there is no HTMLMediaElement under bun test), the hook falls
 * back to a real `new Audio()` in the app. `currentTime` is the seek seam
 * (tickets 02–03), `playbackRate` the native rate control (pitch preserved,
 * no custom time-stretch — ticket 05).
 */
export interface MeetingAudioMediaElement {
  src: string;
  /** Read on `timeupdate`, written by `seek` (HTMLMediaElement semantics). */
  currentTime: number;
  /** NaN until `loadedmetadata`; read only after that event. */
  duration: number;
  playbackRate: number;
  play(): Promise<void>;
  pause(): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface UseMeetingAudioPlayerOptions {
  /** The meeting folder the audio lives in; null/undefined until loaded. */
  folderPath?: string | null;
  /** Command-call seam (RetranscribeDialog's `invokeImpl` pattern). */
  invokeImpl?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  /** Media-element factory seam; defaults to `new Audio()`. */
  createMediaElement?: () => MeetingAudioMediaElement;
  /** File-path to asset-URL seam; defaults to Tauri's `convertFileSrc`. */
  toAssetUrl?: (filePath: string) => string;
  /**
   * App-memory rate seam (diarizationPassStore pattern); defaults to the
   * shared singleton so every meeting's player remembers one rate, while a
   * test constructs a fresh store to simulate an app restart.
   */
  playbackRateStore?: MeetingAudioPlaybackRateStore;
}

export interface MeetingAudioPlayerState {
  /** Whether the meeting folder holds an audio file (panel visibility gate). */
  hasAudio: boolean;
  isPlaying: boolean;
  /**
   * The file failed to resolve, load, or play (ticket 06): the panel shows
   * an inline message with `retry` instead of the controls. Never carries
   * the backend's message — only the fact that something failed.
   */
  error: boolean;
  /** Playback position in seconds; follows the element on `timeupdate`. */
  currentTime: number;
  /** Total length in seconds from `loadedmetadata`; null until it arrives
   *  (the panel shows `--:--` and disables the slider while null). */
  duration: number | null;
  play: () => void;
  pause: () => void;
  /** Start when stopped, stop when playing (the panel's single button). */
  toggle: () => void;
  /**
   * Seek to `seconds` from the start of the recording and start playing
   * (segment-timestamp clicks, ticket 03). Playback continues past the
   * segment to the end of the recording — only the start time is used.
   */
  seekTo: (seconds: number) => void;
  /** Jump to an absolute position; playing continues from there. */
  seek: (seconds: number) => void;
  /** Relative seek (the ±5s keyboard seam); clamps to the track bounds. */
  seekBy: (deltaSeconds: number) => void;
  /** The remembered rate (1 | 1.5 | 2), from the shared app-memory store. */
  playbackRate: number;
  /** Remembers the rate and applies it to the live element immediately. */
  setPlaybackRate: (rate: number) => void;
  /** Re-resolve the path through the command and attempt to play again. */
  retry: () => void;
}

// Module-level defaults so the resolve effect does not restart on every
// render (stable identities across renders).
const defaultInvoke = (command: string, args?: Record<string, unknown>) =>
  invoke(command, args);
const defaultCreateMediaElement = () =>
  new Audio() as unknown as MeetingAudioMediaElement;
const defaultToAssetUrl = (filePath: string) => convertFileSrc(filePath);

/**
 * Plays a completed meeting's mixed audio track through the Tauri asset
 * protocol (HTML audio element + streaming/Range seeks from the WebView).
 *
 * The path comes from `get_meeting_audio_path`, the single Rust resolver over
 * the shared meeting-audio lookup, so the frontend never hardcodes file
 * names (spec .scratch/meeting-audio-player, ticket 01). No folder path or
 * no file means `hasAudio: false`: the panel renders nothing instead of a
 * dead play button. A failing resolve, a media-element `error` event, or a
 * rejected `play()` means `error: true` (ticket 06): the panel shows an
 * inline message with retry, and retry re-resolves and attempts to play.
 *
 * Lifecycle: the panel lives inside the transcript tab subtree, which
 * unmounts on tab switch and remounts per meeting (page `key={meetingId}`),
 * so unmount-pause here covers "leave the tab stops the sound" and
 * "meeting switch starts fresh" without extra state.
 */
export function useMeetingAudioPlayer({
  folderPath,
  invokeImpl = defaultInvoke,
  createMediaElement = defaultCreateMediaElement,
  toAssetUrl = defaultToAssetUrl,
  playbackRateStore = defaultRateStore,
}: UseMeetingAudioPlayerOptions): MeetingAudioPlayerState {
  const [hasAudio, setHasAudio] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [error, setError] = useState(false);
  // Bumped by `retry`: re-running the resolve effect IS the retry, so the
  // element teardown/creation and the state resets all go through one path.
  const [attempt, setAttempt] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState<number | null>(null);
  const elementRef = useRef<MeetingAudioMediaElement | null>(null);

  // The rate lives in the shared app-memory store (not component state): the
  // panel remounts per meeting, so only an external store lets meeting B open
  // at the rate chosen in meeting A. The snapshot is a stable number, so
  // useSyncExternalStore is quiet between changes.
  const subscribeRate = useCallback(
    (onChange: () => void) => playbackRateStore.subscribe(onChange),
    [playbackRateStore],
  );
  const readRate = useCallback(() => playbackRateStore.getRate(), [playbackRateStore]);
  const playbackRate = useSyncExternalStore(subscribeRate, readRate, readRate);
  // The resolve effect reads the rate through a ref so a rate change never
  // restarts it (the element must not be rebuilt to change speed) while a
  // newly created element still opens at the remembered rate.
  const rateRef = useRef(playbackRate);
  rateRef.current = playbackRate;

  // Resolve the audio file, then own the media element for as long as this
  // meeting's panel is mounted. One effect covers both halves so the element
  // only ever exists with a resolved path, and every meeting change (or
  // unmount) tears the previous one down through the same cleanup.
  useEffect(() => {
    let cancelled = false;
    let element: MeetingAudioMediaElement | null = null;
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onEnded = () => setIsPlaying(false);
    const onTimeUpdate = () => {
      if (element) setCurrentTime(element.currentTime);
    };
    const onLoadedMetadata = () => {
      if (element) setDuration(element.duration);
    };
    // Decode failure or the file vanishing mid-playback: the element is
    // authoritative, its `error` event means the controls are dead — show
    // the inline message (ticket 06). The real element also stops on error.
    const onError = () => {
      setIsPlaying(false);
      setError(true);
    };
    // A rejected play() (file gone between resolve and play) is the same
    // failure arriving through a different door.
    const attemptPlay = () => {
      element?.play().catch(() => {
        if (!cancelled) setError(true);
      });
    };
    // A retry must leave a clean slate; a meeting switch also resets the
    // position (the fresh element starts at 0) and stops the old sound.
    setHasAudio(false);
    setIsPlaying(false);
    setError(false);
    setCurrentTime(0);
    setDuration(null);
    if (!folderPath) return;

    const isRetry = attempt > 0;
    void (async () => {
      let resolved: unknown;
      try {
        resolved = await invokeImpl('get_meeting_audio_path', { folderPath });
      } catch {
        // The command failing (folder gone, lookup broken) is a file error
        // the user can retry — not silence (ticket 06). The backend message
        // stays here; the panel shows only the user-friendly catalog string.
        if (!cancelled) setError(true);
        return;
      }
      if (cancelled || typeof resolved !== 'string' || resolved.length === 0) {
        // No file in the folder hides the panel — except on a retry, where
        // the user is already looking at a failed playback: going silent
        // then would hide the failure from under them.
        if (!cancelled && isRetry) setError(true);
        return;
      }

      element = createMediaElement();
      element.src = toAssetUrl(resolved);
      // A meeting opened after the user picked a speed starts at that speed
      // (ticket 05); a fresh app run — fresh singleton — is 1x.
      element.playbackRate = rateRef.current;
      element.addEventListener('play', onPlay);
      element.addEventListener('pause', onPause);
      element.addEventListener('ended', onEnded);
      element.addEventListener('timeupdate', onTimeUpdate);
      element.addEventListener('loadedmetadata', onLoadedMetadata);
      element.addEventListener('error', onError);
      elementRef.current = element;
      setHasAudio(true);
      // A retry is a full attempt: resolve, then play (tickets 02+ seek to
      // the preserved position first); the first load stays paused.
      if (isRetry) attemptPlay();
    })();

    return () => {
      cancelled = true;
      if (element) {
        element.removeEventListener('play', onPlay);
        element.removeEventListener('pause', onPause);
        element.removeEventListener('ended', onEnded);
        element.removeEventListener('timeupdate', onTimeUpdate);
        element.removeEventListener('loadedmetadata', onLoadedMetadata);
        element.removeEventListener('error', onError);
        // Leaving the tab (or the meeting) must stop the sound; a real
        // paused element treats this as a no-op.
        element.pause();
      }
      if (elementRef.current === element) elementRef.current = null;
    };
  }, [folderPath, attempt, invokeImpl, createMediaElement, toAssetUrl]);

  const play = useCallback(() => {
    elementRef.current?.play().catch(() => setError(true));
  }, []);

  // The remembered rate reaches the element two ways: at creation (above,
  // for the next meeting) and here, immediately on a live element — a native
  // playbackRate assignment takes effect mid-playback without restart
  // (ticket 05). This also covers a rate change from any other subscriber.
  useEffect(() => {
    if (elementRef.current) elementRef.current.playbackRate = playbackRate;
  }, [playbackRate]);

  const setPlaybackRate = useCallback(
    (rate: number) => {
      playbackRateStore.setRate(rate);
    },
    [playbackRateStore],
  );

  const pause = useCallback(() => {
    elementRef.current?.pause();
  }, []);

  // The panel's single button: start when stopped, stop when playing. The
  // play/pause state itself stays event-driven (the element is authoritative).
  const toggle = useCallback(() => {
    if (isPlaying) {
      elementRef.current?.pause();
    } else {
      elementRef.current?.play().catch(() => setError(true));
    }
  }, [isPlaying]);

  // Assigning currentTime is the whole seek (HTML audio streams through the
  // asset protocol with Range requests); a playing element keeps playing from
  // the new position — the element's `timeupdate`/play events stay the source
  // of truth, so no optimistic state here beyond the immediate label update.
  const seek = useCallback((seconds: number) => {
    const element = elementRef.current;
    if (!element) return;
    const upper = Number.isFinite(element.duration) ? element.duration : seconds;
    const position = Math.min(Math.max(seconds, 0), upper);
    element.currentTime = position;
    setCurrentTime(position);
  }, []);

  // The keyboard seam: ±5s nudges from the element's live position, clamped
  // to the track by seek itself.
  const seekBy = useCallback(
    (deltaSeconds: number) => {
      const element = elementRef.current;
      if (!element) return;
      seek(element.currentTime + deltaSeconds);
    },
    [seek],
  );

  // The timestamp-click seam (ticket 03): the clamped seek above (so the
  // label follows, and a bogus timestamp cannot outrun the track), then
  // play. No segment-end stop is armed — playback runs to the end of the
  // recording (spec story 11). Before the audio resolves the click is
  // inert, the same rule as play; by then the panel itself is not visible.
  const seekTo = useCallback(
    (seconds: number) => {
      const element = elementRef.current;
      if (!element) return;
      seek(seconds);
      element.play().catch(() => setError(true));
    },
    [seek],
  );

  const retry = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  return {
    hasAudio,
    isPlaying,
    error,
    currentTime,
    duration,
    play,
    pause,
    toggle,
    seek,
    seekTo,
    seekBy,
    playbackRate,
    setPlaybackRate,
    retry,
  };
}
