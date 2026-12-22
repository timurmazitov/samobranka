import { describe, expect, test } from 'bun:test';

import {
  findActiveMeetingAudioSegment,
  type MeetingAudioSegmentInterval,
} from '../../src/lib/meeting-audio-active-segment';

/**
 * The active-segment contract (spec .scratch/meeting-audio-player, ticket 04):
 * given the playback position and the meeting's ordered segment intervals, the
 * active segment is the one whose interval covers the position —
 * start-INCLUSIVE, end-EXCLUSIVE (`[start, end)`), so the boundary second
 * belongs to the segment that STARTS there and exactly one segment is ever
 * active across adjacent intervals. The position is in seconds from the start
 * of the recording, the same timebase as `audio_start_time`/`audio_end_time`.
 * No covering interval means `null`: holes between segments, before the
 * first one, after the last one, and an empty list.
 */
const intervals = (...spans: Array<[string, number?, number?]>): MeetingAudioSegmentInterval[] =>
  spans.map(([id, start, end]) => ({ id, start, end }));

describe('findActiveMeetingAudioSegment', () => {
  test('a position inside an interval activates that segment', () => {
    const list = intervals(['a', 0, 10], ['b', 10, 20]);
    expect(findActiveMeetingAudioSegment(5, list)).toBe('a');
    expect(findActiveMeetingAudioSegment(15, list)).toBe('b');
  });

  test('the start is inclusive and the end exclusive: the boundary belongs to the next segment', () => {
    const list = intervals(['a', 0, 10], ['b', 10, 20]);
    expect(findActiveMeetingAudioSegment(0, list)).toBe('a');
    // Exactly at 10 `a` has ended (end exclusive) and `b` has begun (start
    // inclusive) — the whole point of [start, end) for adjacent segments.
    expect(findActiveMeetingAudioSegment(10, list)).toBe('b');
    expect(findActiveMeetingAudioSegment(20, list)).toBe(null);
  });

  test('a hole between segments activates nothing', () => {
    const list = intervals(['a', 0, 10], ['b', 15, 20]);
    expect(findActiveMeetingAudioSegment(12, list)).toBe(null);
    // The hole's own edges keep the same rules.
    expect(findActiveMeetingAudioSegment(10, list)).toBe(null);
    expect(findActiveMeetingAudioSegment(15, list)).toBe('b');
  });

  test('before the first segment and after the last one nothing is active', () => {
    const list = intervals(['a', 5, 10]);
    expect(findActiveMeetingAudioSegment(4.999, list)).toBe(null);
    expect(findActiveMeetingAudioSegment(10, list)).toBe(null);
  });

  test('an open-ended last segment runs to the end of the recording', () => {
    // No `end` on the last segment (no audio_end_time): it extends to +Infinity,
    // the documented extension rule — the user is still listening to this line.
    const list = intervals(['a', 0, 10], ['b', 10]);
    expect(findActiveMeetingAudioSegment(10, list)).toBe('b');
    expect(findActiveMeetingAudioSegment(3_600_000, list)).toBe('b');
  });

  test('an open-ended segment ends where the next started segment begins', () => {
    // A missing end extends to the next interval that HAS a start, so the
    // open segment never swallows a later known one.
    const list = intervals(['a', 0], ['b', 30]);
    expect(findActiveMeetingAudioSegment(29.9, list)).toBe('a');
    expect(findActiveMeetingAudioSegment(30, list)).toBe('b');
  });

  test('several consecutive open-ended segments share the following start', () => {
    const list = intervals(['a', 0], ['b', 10], ['c', 30]);
    expect(findActiveMeetingAudioSegment(5, list)).toBe('a');
    expect(findActiveMeetingAudioSegment(15, list)).toBe('b');
    expect(findActiveMeetingAudioSegment(35, list)).toBe('c');
  });

  test('segments without a start are skipped and cannot block the extension', () => {
    // A startless interval is never active, and an open segment extends past
    // it to the next interval that has a start.
    const list = intervals(['a', 0], ['x'], ['b', 30]);
    expect(findActiveMeetingAudioSegment(10, list)).toBe('a');
    expect(findActiveMeetingAudioSegment(30, list)).toBe('b');
    const onlyStartless = intervals(['x'], ['y', undefined, 5]);
    expect(findActiveMeetingAudioSegment(2, onlyStartless)).toBe(null);
  });

  test('an empty list activates nothing', () => {
    expect(findActiveMeetingAudioSegment(10, [])).toBe(null);
  });

  test('a non-finite position (NaN before metadata) activates nothing', () => {
    const list = intervals(['a', 0, 10]);
    expect(findActiveMeetingAudioSegment(NaN, list)).toBe(null);
    expect(findActiveMeetingAudioSegment(-Infinity, list)).toBe(null);
  });

  test('overlapping intervals resolve to the later segment', () => {
    // Diarization can let intervals overlap; the one that started most
    // recently owns the position — the user just heard this line begin.
    const list = intervals(['a', 0, 12], ['b', 10, 20]);
    expect(findActiveMeetingAudioSegment(11, list)).toBe('b');
    expect(findActiveMeetingAudioSegment(5, list)).toBe('a');
  });

  test('boundary values on unsorted-looking positions still follow the order', () => {
    const list = intervals(
      ['a', 0, 5],
      ['b', 5, 5], // zero-length: start == end, [5, 5) never matches
      ['c', 5, 15],
    );
    // The zero-length interval must not steal its own start from `c`.
    expect(findActiveMeetingAudioSegment(5, list)).toBe('c');
    expect(findActiveMeetingAudioSegment(14.5, list)).toBe('c');
  });
});
