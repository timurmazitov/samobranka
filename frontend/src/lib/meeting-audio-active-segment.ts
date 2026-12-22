/**
 * The active segment of the meeting audio player (spec
 * .scratch/meeting-audio-player, ticket 04): which transcript segment is
 * sounding at a playback position. Pure and dependency-free — the list and
 * the panel subscribe to the player through a store, this module is the one
 * place the interval semantics live, unit-tested in
 * tests/lib/meeting-audio-active-segment.test.ts.
 */

/** One transcript segment's sounding interval, in seconds from the start of
 *  the recording (the same timebase as `audio_start_time`/`audio_end_time`). */
export interface MeetingAudioSegmentInterval {
  id: string;
  /** `audio_start_time`; undefined for segments without a timecode. */
  start?: number;
  /** `audio_end_time`; undefined when the segment has no end mark. */
  end?: number;
}

/**
 * Finds the segment sounding at `currentTime`.
 *
 * The contract (pinned by the tests):
 * - Intervals are half-open, `[start, end)`: the start is inclusive and the
 *   end exclusive, so at the shared boundary of two adjacent segments exactly
 *   the later one is active — the boundary second belongs to what just began.
 * - A segment without `start` is never active (a row with no timecode has no
 *   position to match) and does not interrupt anything.
 * - A segment without `end` extends to the next interval's `start` (the next
 *   known boundary); the last open segment extends to +Infinity, so playback
 *   of an unterminated tail keeps it highlighted to the end of the recording.
 * - Intervals arriving out of order are tolerated: the scan takes the LAST
 *   covering interval, so with overlapping diarization intervals the segment
 *   that started most recently wins.
 * - `null` for holes between segments, before the first segment, after the
 *   last closed one, for an empty list, and for a non-finite position (the
 *   panel has no position before `loadedmetadata`/first `timeupdate`).
 */
export function findActiveMeetingAudioSegment(
  currentTime: number,
  segments: readonly MeetingAudioSegmentInterval[],
): string | null {
  if (!Number.isFinite(currentTime) || segments.length === 0) return null;

  let active: string | null = null;
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    const { start, end } = segment;
    if (start === undefined || !Number.isFinite(start)) continue;
    if (currentTime < start) continue;
    // The effective end: the given end when present, otherwise the next
    // interval with a start (an open tail runs to +Infinity).
    let boundary = end;
    if (boundary === undefined || !Number.isFinite(boundary)) {
      boundary = Infinity;
      for (let j = i + 1; j < segments.length; j += 1) {
        const next = segments[j].start;
        if (next !== undefined && Number.isFinite(next)) {
          boundary = next;
          break;
        }
      }
    }
    if (currentTime < boundary) active = segment.id;
  }
  return active;
}
