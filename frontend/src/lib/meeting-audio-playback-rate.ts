/**
 * The meeting-audio player's playback speed as app-memory state (spec
 * .scratch/meeting-audio-player, ticket 05): the chosen rate survives
 * meeting switches for the rest of the app run and resets to 1x on restart —
 * deliberately no localStorage, unlike the diarization pass store's Tauri
 * bridge there is nothing to attach to, the singleton IS the state.
 *
 * The class/seam-plus-default-export split mirrors `diarization.ts` +
 * `diarizationPassStore.ts`: tests construct their own store to simulate an
 * app restart, while the app shares the exported singleton across hook
 * instances (one player per meeting, one remembered rate for all of them).
 */

/** The segmented control's fixed choices (ticket 05: 1x | 1.5x | 2x). */
export const MEETING_AUDIO_PLAYBACK_RATES = [1, 1.5, 2] as const;
export type MeetingAudioPlaybackRate = (typeof MEETING_AUDIO_PLAYBACK_RATES)[number];

const DEFAULT_PLAYBACK_RATE: MeetingAudioPlaybackRate = 1;

export class MeetingAudioPlaybackRateStore {
  private rate: MeetingAudioPlaybackRate;
  private readonly subscribers = new Set<() => void>();

  constructor(initialRate: MeetingAudioPlaybackRate = DEFAULT_PLAYBACK_RATE) {
    this.rate = initialRate;
  }

  /** The remembered rate; a fresh store (app start) is always 1x. */
  getRate(): MeetingAudioPlaybackRate {
    return this.rate;
  }

  /**
   * Remembers `rate` and notifies subscribers; only the segmented control's
   * three choices are accepted so a stray value cannot reach the media
   * element. Returns whether the selection actually changed.
   */
  setRate(rate: number): boolean {
    if (!(MEETING_AUDIO_PLAYBACK_RATES as readonly number[]).includes(rate)) {
      return false;
    }
    if (rate === this.rate) return false;
    this.rate = rate as MeetingAudioPlaybackRate;
    this.notify();
    return true;
  }

  /** Registers a change listener; returns the unsubscribe. */
  subscribe(onChange: () => void): () => void {
    this.subscribers.add(onChange);
    return () => {
      this.subscribers.delete(onChange);
    };
  }

  private notify(): void {
    for (const listener of [...this.subscribers]) listener();
  }
}

/**
 * The production rate store: one shared instance every player hook reads,
 * so meeting B opens at the rate chosen during meeting A (ticket 05).
 * Lives in `src/lib/` beside `diarizationPassStore.ts` under the same rule:
 * the class stays injectable for tests, the app gets this singleton.
 */
export const meetingAudioPlaybackRateStore: MeetingAudioPlaybackRateStore =
  new MeetingAudioPlaybackRateStore();
