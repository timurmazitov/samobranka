import { describe, expect, mock, test } from 'bun:test';

import {
  MEETING_AUDIO_PLAYBACK_RATES,
  MeetingAudioPlaybackRateStore,
  meetingAudioPlaybackRateStore,
} from '../../src/lib/meeting-audio-playback-rate';

/**
 * Playback-rate store seam (ticket 05, spec .scratch/meeting-audio-player):
 * app-memory-only state (no localStorage) that every player hook shares, so
 * the chosen speed survives meeting switches and resets on app restart. The
 * player hook drives it through its `playbackRateStore` seam; these tests pin
 * the store's own contract: 1x default, the three segmented choices only,
 * and subscriber notification exactly on a real change. The store instance
 * the app imports (`meetingAudioPlaybackRateStore`) is exercised through the
 * hook and panel suites, which mount the real hook with its default store.
 */

describe('meeting audio playback rate store', () => {
  test('a fresh store is 1x and the segmented choices are 1x / 1.5x / 2x', () => {
    // Independent literals (the ticket's control), not derived from the list.
    expect(new MeetingAudioPlaybackRateStore().getRate()).toBe(1);
    expect([...MEETING_AUDIO_PLAYBACK_RATES]).toEqual([1, 1.5, 2]);
  });

  test('the app singleton is a plain in-memory store of that class', () => {
    // No persist: the singleton is just `new MeetingAudioPlaybackRateStore()`
    // (the diarizationPassStore pattern), so a restart re-evaluates the
    // module and lands on the 1x default asserted above.
    expect(meetingAudioPlaybackRateStore).toBeInstanceOf(MeetingAudioPlaybackRateStore);
  });

  test('each segmented choice becomes the remembered rate', () => {
    const store = new MeetingAudioPlaybackRateStore();
    expect(store.setRate(1.5)).toBe(true);
    expect(store.getRate()).toBe(1.5);
    expect(store.setRate(2)).toBe(true);
    expect(store.getRate()).toBe(2);
    expect(store.setRate(1)).toBe(true);
    expect(store.getRate()).toBe(1);
  });

  test('a rate outside the segmented choices is refused and changes nothing', () => {
    const store = new MeetingAudioPlaybackRateStore();
    expect(store.setRate(4)).toBe(false);
    expect(store.getRate()).toBe(1);
    expect(store.setRate(0)).toBe(false);
    expect(store.setRate(NaN)).toBe(false);
    expect(store.getRate()).toBe(1);
  });

  test('subscribers hear a real change, not a repeat of the same rate', () => {
    const store = new MeetingAudioPlaybackRateStore();
    const onChange = mock(() => {});
    const unsubscribe = store.subscribe(onChange);

    store.setRate(1.5);
    expect(onChange).toHaveBeenCalledTimes(1);
    store.setRate(1.5);
    expect(onChange).toHaveBeenCalledTimes(1);

    unsubscribe();
    store.setRate(2);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
