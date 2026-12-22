import { useCallback, useEffect, useRef, useState } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';

/**
 * The slice of HTMLMediaElement the player tickets use, as a seam: tests
 * inject a fake (there is no HTMLMediaElement under bun test), the hook falls
 * back to a real `new Audio()` in the app. `currentTime` is the seek seam
 * (ticket 03); `duration` and `playbackRate` join it with the later player
 * tickets.
 */
export interface MeetingAudioMediaElement {
  src: string;
  /** Seconds from the start of the recording; assigning seeks (ticket 03). */
  currentTime: number;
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
}

export interface MeetingAudioPlayerState {
  /** Whether the meeting folder holds an audio file (panel visibility gate). */
  hasAudio: boolean;
  isPlaying: boolean;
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
 * names (spec .scratch/meeting-audio-player, ticket 01). No folder path, no
 * file, or a failing resolve all mean `hasAudio: false`: the panel renders
 * nothing instead of a dead play button.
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
}: UseMeetingAudioPlayerOptions): MeetingAudioPlayerState {
  const [hasAudio, setHasAudio] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const elementRef = useRef<MeetingAudioMediaElement | null>(null);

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
    setHasAudio(false);
    setIsPlaying(false);
    if (!folderPath) return;

    void (async () => {
      let resolved: unknown;
      try {
        resolved = await invokeImpl('get_meeting_audio_path', { folderPath });
      } catch {
        // A missing/unreadable folder simply has no playable audio (the same
        // rule the Rust resolver follows); no toast, the panel hides itself.
        return;
      }
      if (cancelled || typeof resolved !== 'string' || resolved.length === 0) return;

      element = createMediaElement();
      element.src = toAssetUrl(resolved);
      element.addEventListener('play', onPlay);
      element.addEventListener('pause', onPause);
      element.addEventListener('ended', onEnded);
      elementRef.current = element;
      setHasAudio(true);
    })();

    return () => {
      cancelled = true;
      if (element) {
        element.removeEventListener('play', onPlay);
        element.removeEventListener('pause', onPause);
        element.removeEventListener('ended', onEnded);
        // Leaving the tab (or the meeting) must stop the sound; a real
        // paused element treats this as a no-op.
        element.pause();
      }
      if (elementRef.current === element) elementRef.current = null;
    };
  }, [folderPath, invokeImpl, createMediaElement, toAssetUrl]);

  const play = useCallback(() => {
    void elementRef.current?.play();
  }, []);

  const pause = useCallback(() => {
    elementRef.current?.pause();
  }, []);

  // The panel's single button: start when stopped, stop when playing. The
  // play/pause state itself stays event-driven (the element is authoritative).
  const toggle = useCallback(() => {
    if (isPlaying) {
      elementRef.current?.pause();
    } else {
      void elementRef.current?.play();
    }
  }, [isPlaying]);

  // The timestamp-click seam (ticket 03): assign the position, then play.
  // No segment-end stop is armed — playback runs to the end of the recording
  // (spec story 11). Before the audio resolves the click is inert, the same
  // rule as play; by then the panel itself is not visible.
  const seekTo = useCallback((seconds: number) => {
    const element = elementRef.current;
    if (!element) return;
    element.currentTime = seconds;
    void element.play();
  }, []);

  return { hasAudio, isPlaying, play, pause, toggle, seekTo };
}
