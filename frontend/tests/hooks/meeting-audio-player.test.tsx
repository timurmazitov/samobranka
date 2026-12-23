import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

// Player hook seam (ticket 01, spec .scratch/meeting-audio-player): the hook
// resolves the meeting's audio through `get_meeting_audio_path_command`, exposes the
// asset URL on the media element it owns, and tracks play/pause. Ticket 06
// adds the failure lifecycle: a failing resolve, a media-element `error`
// event, or a rejected `play()` flip the hook into an error state (the panel
// shows an inline message + retry instead of controls), and `retry`
// re-resolves the path through the command and tries to play again. Meeting
// changes stop the previous element and start from a fresh one. Everything
// Tauri-facing arrives through the hook's injectable seams (invokeImpl like
// RetranscribeDialog's, createMediaElement for the missing HTMLMediaElement,
// toAssetUrl for convertFileSrc), so this file registers NO module mocks: a
// load-time `mock.module` leaks through bun's global registry into suites
// that register their fakes at load time only and run later.

const { useMeetingAudioPlayer } = await import('../../src/hooks/useMeetingAudioPlayer');
import type { MeetingAudioMediaElement } from '../../src/hooks/useMeetingAudioPlayer';


type Request = {
  command: string;
  args: Record<string, unknown>;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
};

/**
 * Records calls and event subscriptions; tests drive play/pause by hand.
 * `currentTime` is a plain property: a seek is an assignment the test reads
 * back, which is exactly the real element's seek seam (tickets 02–03).
 */
class FakeMediaElement implements MeetingAudioMediaElement {
  src = '';
  // 0 is impossible on a real element: every assignment the hook makes
  // (initial rate included) becomes observable.
  playbackRate = 0;
  calls: string[] = [];
  // Plain data mirrors HTMLMediaElement: NaN until "metadata" arrives, a
  // directly assignable playback position the hook writes on seek.
  currentTime = 0;
  duration = NaN;
  private listeners = new Map<string, Array<() => void>>();

  playRejects = false;

  play(): Promise<void> {
    this.calls.push('play');
    if (this.playRejects) return Promise.reject(new Error('play failed'));
    this.dispatch('play');
    return Promise.resolve();
  }

  pause(): void {
    this.calls.push('pause');
    this.dispatch('pause');
  }

  addEventListener(type: string, listener: () => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: () => void): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(type, list.filter(entry => entry !== listener));
  }

  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
}

const requests: Request[] = [];
const created: FakeMediaElement[] = [];
const invokeImpl = mock((command: string, args?: Record<string, unknown>) =>
  new Promise((resolve, reject) => {
    requests.push({ command, args: args ?? {}, resolve, reject });
  }),
);
const createMediaElement = mock(() => {
  const element = new FakeMediaElement();
  created.push(element);
  return element;
});
// Stands in for Tauri's convertFileSrc (WKWebView asset form).
const toAssetUrl = (filePath: string) => `asset://localhost${filePath}`;

let state: ReturnType<typeof useMeetingAudioPlayer>;
let renderer: ReactTestRenderer | undefined;

// Fresh store per test: rate selection is app-memory state (no persist), so
// each test starts from 1x; tests share one store instance across hook
// instances to simulate the app-level singleton surviving a meeting switch.
const { MeetingAudioPlaybackRateStore } = await import(
  '../../src/lib/meeting-audio-playback-rate'
);
let rateStore: InstanceType<typeof MeetingAudioPlaybackRateStore>;

function View({ folderPath }: { folderPath: string | null }) {
  state = useMeetingAudioPlayer({
    folderPath,
    invokeImpl,
    createMediaElement,
    toAssetUrl,
    playbackRateStore: rateStore,
  });
  return (
    <output>
      {String(state.hasAudio)}:{String(state.isPlaying)}:{String(state.error)}
    </output>
  );
}

beforeEach(() => {
  requests.length = 0;
  created.length = 0;
  rateStore = new MeetingAudioPlaybackRateStore();
  invokeImpl.mockClear();
  createMediaElement.mockClear();
});

afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
});

async function show(folderPath: string | null) {
  await act(async () => {
    renderer = create(<View folderPath={folderPath} />);
  });
}

function resolveRequest(index = 0, value: unknown) {
  expect(requests[index]).toBeDefined();
  return act(async () => {
    requests[index].resolve(value);
  });
}

describe('meeting audio player hook', () => {
  test('resolves the audio path through the command and puts the asset URL on the element', async () => {
    await show('/meetings/a');
    expect(requests).toHaveLength(1);
    expect(requests[0].command).toBe('get_meeting_audio_path_command');
    expect(requests[0].args).toEqual({ folderPath: '/meetings/a' });
    expect(state.hasAudio).toBe(false);

    await resolveRequest(0, '/meetings/a/audio.mp4');
    expect(state.hasAudio).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0].src).toBe('asset://localhost/meetings/a/audio.mp4');
  });

  test('no audio file in the folder keeps the panel-less state and creates no element', async () => {
    await show('/meetings/a');
    await resolveRequest(0, null);
    expect(state.hasAudio).toBe(false);
    expect(created).toHaveLength(0);
  });

  test('a missing folder path asks the backend nothing and reports no audio', async () => {
    await show(null);
    expect(requests).toHaveLength(0);
    expect(state.hasAudio).toBe(false);
    expect(created).toHaveLength(0);
  });

  test('a failing resolve surfaces the error state instead of a dead control', async () => {
    // Ticket 06: an invoke failure is NOT silence — the panel must show an
    // inline message with retry, so the hook reports it as `error`.
    await show('/meetings/a');
    await act(async () => {
      requests[0].reject(new Error('folder unavailable'));
    });
    expect(state.hasAudio).toBe(false);
    expect(state.error).toBe(true);
    expect(created).toHaveLength(0);
  });

  test('play and pause flip isPlaying through the media element', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');

    await act(async () => state.play());
    expect(created[0].calls).toEqual(['play']);
    expect(state.isPlaying).toBe(true);

    await act(async () => state.pause());
    expect(created[0].calls).toEqual(['play', 'pause']);
    expect(state.isPlaying).toBe(false);
  });

  test('seekTo sets the element position and starts playing (the timestamp click seam)', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');

    await act(async () => state.seekTo(42.5));
    expect(created[0].currentTime).toBe(42.5);
    expect(created[0].calls).toEqual(['play']);
    expect(state.isPlaying).toBe(true);
  });

  test('toggle alternates play and pause', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');

    await act(async () => state.toggle());
    expect(created[0].calls).toEqual(['play']);
    expect(state.isPlaying).toBe(true);

    await act(async () => state.toggle());
    expect(created[0].calls).toEqual(['play', 'pause']);
    expect(state.isPlaying).toBe(false);
  });

  test('an ended playback reported by the element clears isPlaying', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => state.play());
    expect(state.isPlaying).toBe(true);

    await act(async () => {
      created[0].dispatch('ended');
    });
    expect(state.isPlaying).toBe(false);
  });

  test('setting the playback rate puts it on the media element without restarting playback', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => state.play());

    await act(async () => state.setPlaybackRate(1.5));
    expect(created[0].playbackRate).toBe(1.5);
    expect(state.playbackRate).toBe(1.5);
    // The rate change rides the native playbackRate: the element is never
    // restarted by the hook (the play/pause calls stay exactly the first play).
    expect(created[0].calls).toEqual(['play']);
    expect(state.isPlaying).toBe(true);
  });

  test('the hook starts at 1x and the element is born at the stored rate', async () => {
    await show('/meetings/a');
    expect(state.playbackRate).toBe(1);
    await resolveRequest(0, '/meetings/a/audio.mp4');
    expect(created[0].playbackRate).toBe(1);
  });

  test('the selected rate survives a meeting switch (shared app-memory store)', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => state.setPlaybackRate(2));
    expect(created[0].playbackRate).toBe(2);

    // Meeting switch: the panel unmounts and remounts with a new folder
    // (page.tsx remounts the tree per meeting); the store is the same
    // app-level instance, so the next element must open at 2x, not 1x.
    await act(async () => renderer!.unmount());
    renderer = undefined;
    await show('/meetings/b');
    await resolveRequest(requests.length - 1, '/meetings/b/audio.mp4');

    expect(created).toHaveLength(2);
    expect(created[1].playbackRate).toBe(2);
    expect(state.playbackRate).toBe(2);
  });

  test('a new store resets the rate to 1x (app restart, no persist)', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => state.setPlaybackRate(1.5));

    // "Restarting the app" is a fresh store instance — the default export
    // pattern (diarizationPassStore) holds the singleton only in memory.
    const restarted = new MeetingAudioPlaybackRateStore();
    expect(restarted.getRate()).toBe(1);

    // The hook on the restarted store ignores the previous session's choice.
    await act(async () => renderer!.unmount());
    renderer = undefined;
    rateStore = restarted;
    await show('/meetings/a');
    await resolveRequest(requests.length - 1, '/meetings/a/audio.mp4');
    expect(state.playbackRate).toBe(1);
    expect(created[1].playbackRate).toBe(1);
  });

  test('unmounting pauses the element (leaving the tab stops the sound)', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => state.play());

    await act(async () => {
      renderer!.unmount();
      renderer = undefined;
    });
    expect(created[0].calls).toEqual(['play', 'pause']);
  });

  // Ticket 02 (time scale): duration arrives from loadedmetadata, currentTime
  // follows the element position on timeupdate, and seek moves the element —
  // continuing playback when it was playing (spec stories 3 and 4).
  test('duration is unknown until the element reports loadedmetadata', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    expect(state.duration).toBe(null);

    await act(async () => {
      created[0].duration = 754;
      created[0].dispatch('loadedmetadata');
    });
    expect(state.duration).toBe(754);
  });

  test('currentTime follows the element position on timeupdate', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    expect(state.currentTime).toBe(0);

    await act(async () => {
      created[0].currentTime = 42.5;
      created[0].dispatch('timeupdate');
    });
    expect(state.currentTime).toBe(42.5);
  });

  test('seek moves the element position without starting playback', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => {
      created[0].duration = 754;
      created[0].dispatch('loadedmetadata');
    });

    await act(async () => state.seek(120));
    expect(created[0].currentTime).toBe(120);
    expect(state.currentTime).toBe(120);
    expect(created[0].calls).toEqual([]);
    expect(state.isPlaying).toBe(false);
  });

  test('seeking during playback keeps playing from the new position', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => state.play());
    expect(state.isPlaying).toBe(true);

    await act(async () => state.seek(300));
    expect(created[0].currentTime).toBe(300);
    expect(state.isPlaying).toBe(true);
    // No pause around the seek: the element keeps playing through it.
    expect(created[0].calls).toEqual(['play']);
  });

  test('seek clamps to the media boundaries', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => {
      created[0].duration = 754;
      created[0].dispatch('loadedmetadata');
    });

    await act(async () => state.seek(9999));
    expect(created[0].currentTime).toBe(754);

    await act(async () => state.seek(-10));
    expect(created[0].currentTime).toBe(0);
  });

  test('seekBy nudges the position by relative seconds (the keyboard seam)', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => {
      created[0].duration = 754;
      created[0].dispatch('loadedmetadata');
      created[0].currentTime = 100;
      created[0].dispatch('timeupdate');
    });

    await act(async () => state.seekBy(5));
    expect(created[0].currentTime).toBe(105);

    await act(async () => state.seekBy(-5));
    expect(created[0].currentTime).toBe(100);

    // Clamping keeps the helper keyboard-safe at both ends of the track.
    await act(async () => state.seekBy(-1000));
    expect(created[0].currentTime).toBe(0);
  });

  test('a meeting switch resets the time scale with the element', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => {
      created[0].duration = 754;
      created[0].dispatch('loadedmetadata');
    });
    await act(async () => state.play());
    await act(async () => {
      created[0].currentTime = 300;
      created[0].dispatch('timeupdate');
    });
    expect(state.currentTime).toBe(300);
    expect(state.duration).toBe(754);

    await act(async () => {
      renderer!.update(<View folderPath="/meetings/b" />);
    });
    await resolveRequest(1, '/meetings/b/audio.mp4');
    expect(state.isPlaying).toBe(false);
    expect(state.currentTime).toBe(0);
    expect(state.duration).toBe(null);
  });
});

// Ticket 04 (highlight + autoscroll): the list subscribes to the position
// through these callbacks instead of React state, so time ticks never reach
// the list's renders. The subscription is an external-store seam: listeners
// get the raw positions, unsubscribe is idempotent, and only the boundary
// crossing matters to the consumer (it compares the computed id itself).
describe('meeting audio player time subscription', () => {
  test('subscribeTime delivers every element timeupdate and the immediate seek position', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => {
      created[0].duration = 754;
      created[0].dispatch('loadedmetadata');
    });

    const times: number[] = [];
    const unsubscribe = state.subscribeTime(t => times.push(t));

    await act(async () => {
      created[0].currentTime = 10;
      created[0].dispatch('timeupdate');
      created[0].currentTime = 10.5;
      created[0].dispatch('timeupdate');
    });
    expect(times).toEqual([10, 10.5]);

    // A seek publishes immediately — the list follows a timestamp click even
    // if the element never fires timeupdate (and the panel keeps its own
    // label in sync through the hook's state, not this channel).
    await act(async () => state.seek(300));
    expect(times).toEqual([10, 10.5, 300]);

    // Unsubscribed listeners go silent.
    unsubscribe();
    await act(async () => {
      created[0].currentTime = 301;
      created[0].dispatch('timeupdate');
    });
    expect(times).toEqual([10, 10.5, 300]);
  });

  test('a meeting switch publishes the position reset through the subscription', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => state.play());
    await act(async () => {
      created[0].currentTime = 300;
      created[0].dispatch('timeupdate');
    });

    const times: number[] = [];
    const unsubscribe = state.subscribeTime(t => times.push(t));

    await act(async () => {
      renderer!.update(<View folderPath="/meetings/b" />);
    });
    // The stale 300 would keep a row of meeting A highlighted under meeting B.
    expect(times).toEqual([0]);
    unsubscribe();
  });

  test('subscribeActivity fires on play and on every seek, and never on pause or ticks', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => {
      created[0].duration = 754;
      created[0].dispatch('loadedmetadata');
    });

    let activities = 0;
    const unsubscribe = state.subscribeActivity(() => {
      activities += 1;
    });

    // Start: the element's `play` event is authoritative, so the follow
    // resume rides the same signal as the panel's isPlaying flip.
    await act(async () => state.play());
    expect(activities).toBe(1);

    // Ticks alone are not an activity: mid-playback timeupdates must not
    // re-arm autoscroll the user paused with a manual scroll.
    await act(async () => {
      created[0].currentTime = 40;
      created[0].dispatch('timeupdate');
    });
    expect(activities).toBe(1);

    // Pause is not an activity either.
    await act(async () => state.pause());
    expect(activities).toBe(1);

    // Every seek seam re-arms: slider scrub (seek), keyboard nudge (seekBy).
    await act(async () => state.seek(120));
    expect(activities).toBe(2);
    await act(async () => state.seekBy(5));
    expect(activities).toBe(3);
    // The row timestamp click (seekTo) re-arms twice — once through the
    // seek, once through the element's `play` event. The consumer's resume
    // is idempotent (set follow + scroll to the same target), so the list
    // still follows once; the count just documents both signals.
    await act(async () => state.seekTo(42.5));
    expect(activities).toBe(5);

    unsubscribe();
    await act(async () => state.seek(1));
    expect(activities).toBe(5);
  });
});


// Speaker voice preview (spec .scratch/speaker-voice-preview, ticket 02):
// «воспроизвести отрезок [start, end)» — a bounded window on the SAME media
// element the hook already owns. A segment pauses the current playback and
// starts at `start`, forces 1x without touching the meeting's stored rate,
// auto-pauses at `end` on the time ticks, and any regular play/seek/seekBy/
// seekTo clears the boundary (the boundary is transient, never persisted).
describe('meeting audio player segment playback (speaker cue, ticket 02)', () => {
  // Shared setup: resolve the audio, load metadata, and have the meeting
  // playing at a non-default rate before the cue starts.
  async function playingMeeting(rate: number) {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => {
      created[0].duration = 754;
      created[0].dispatch('loadedmetadata');
    });
    if (rate !== 1) await act(async () => state.setPlaybackRate(rate));
    await act(async () => state.play());
  }

  test('a segment pauses the current playback and starts playing at start', async () => {
    await playingMeeting(1);
    expect(state.isPlaying).toBe(true);

    await act(async () => state.playSegment(10, 20));
    // The running meeting stops, the element seeks to the cue start, and the
    // cue plays on the same element the hook already owns.
    expect(created[0].calls).toEqual(['play', 'pause', 'play']);
    expect(created[0].currentTime).toBe(10);
    expect(state.isPlaying).toBe(true);
    expect(state.currentTime).toBe(10);
  });

  test('a segment with no resolved audio re-runs the resolve and surfaces failure as the error state', async () => {
    // Spec story 19 (`.scratch/speaker-voice-preview`): the cue click is not
    // inert without audio — it takes the SAME door a regular play attempt
    // takes when the file is missing (the retry's re-resolve): the resolve
    // runs again and the existing error state (panel inline message + retry)
    // surfaces the failure. No second error path.
    await show('/meetings/a');
    await resolveRequest(0, null);
    expect(state.hasAudio).toBe(false);
    expect(state.error).toBe(false);

    await act(async () => state.playSegment(10, 20));
    // The click re-resolves through the command (the retry's door)…
    expect(requests).toHaveLength(2);
    expect(requests[1].command).toBe('get_meeting_audio_path_command');
    // …and the missing file lands in the hook's existing error state.
    await resolveRequest(1, null);
    expect(state.error).toBe(true);
    expect(state.hasAudio).toBe(false);
    expect(created).toHaveLength(0);
    expect(state.isPlaying).toBe(false);
  });

  test('a segment click on a failing resolve sets the error state', async () => {
    await show('/meetings/a');
    await resolveRequest(0, null);

    await act(async () => state.playSegment(10, 20));
    expect(requests).toHaveLength(2);
    await act(async () => {
      requests[1].reject(new Error('folder gone'));
    });
    expect(state.error).toBe(true);
    expect(state.isPlaying).toBe(false);
  });

  test('reaching the segment end auto-pauses at the end position', async () => {
    await playingMeeting(1);

    await act(async () => state.playSegment(10, 20));
    // A tick still inside the window keeps playing.
    await act(async () => {
      created[0].currentTime = 19.5;
      created[0].dispatch('timeupdate');
    });
    expect(state.isPlaying).toBe(true);
    expect(created[0].calls).toEqual(['play', 'pause', 'play']);

    // Crossing `end` on the ticks stops the playback right at the boundary.
    await act(async () => {
      created[0].currentTime = 20;
      created[0].dispatch('timeupdate');
    });
    expect(state.isPlaying).toBe(false);
    expect(created[0].calls).toEqual(['play', 'pause', 'play', 'pause']);
    expect(created[0].currentTime).toBe(20);
    expect(state.currentTime).toBe(20);
  });

  test('a degenerate window is ignored: nothing armed, nothing played', async () => {
    await playingMeeting(1);
    const callsBefore = [...created[0].calls];

    // Non-finite bounds, a negative start, and an empty/inverted window are
    // all meaningless: no boundary, no calls at all.
    await act(async () => state.playSegment(NaN, 20));
    await act(async () => state.playSegment(10, Infinity));
    await act(async () => state.playSegment(-1, 20));
    await act(async () => state.playSegment(15, 15));
    await act(async () => state.playSegment(20, 10));
    expect(created[0].calls).toEqual(callsBefore);

    // Proof the boundary was never armed: a tick past the refused window's
    // end keeps playing.
    await act(async () => {
      created[0].currentTime = 20;
      created[0].dispatch('timeupdate');
    });
    expect(state.isPlaying).toBe(true);
  });

  test('a degenerate window with no audio is a no-op (no resolve attempt)', async () => {
    await show('/meetings/a');
    await resolveRequest(0, null);
    expect(requests).toHaveLength(1);

    // Validation runs BEFORE the no-element retry door: a meaningless window
    // must not even re-resolve through the command.
    await act(async () => state.playSegment(10, 10));
    expect(requests).toHaveLength(1);
    expect(state.error).toBe(false);
  });

  test('a segment plays at 1x while the meeting rate stays selected, and regular play restores it', async () => {
    await playingMeeting(2);
    expect(created[0].playbackRate).toBe(2);

    await act(async () => state.playSegment(10, 20));
    // The cue is 1x on the element...
    expect(created[0].playbackRate).toBe(1);
    // ...but the meeting's remembered rate is untouched in the store (spec
    // story 9: the cue never rewrites the user's speed choice).
    expect(state.playbackRate).toBe(2);
    expect(rateStore.getRate()).toBe(2);

    // A regular play restores the remembered rate on the live element.
    await act(async () => state.play());
    expect(created[0].playbackRate).toBe(2);
  });

  test('a regular play after the segment end continues past it without a stop boundary', async () => {
    await playingMeeting(1);
    await act(async () => state.playSegment(10, 20));
    await act(async () => {
      created[0].currentTime = 20;
      created[0].dispatch('timeupdate');
    });
    expect(state.isPlaying).toBe(false);

    // Story 13: resuming the meeting from the cue's pause runs to the end of
    // the recording — the old cue end no longer stops anything.
    await act(async () => state.play());
    await act(async () => {
      created[0].currentTime = 25;
      created[0].dispatch('timeupdate');
    });
    expect(state.isPlaying).toBe(true);
    expect(created[0].calls).toEqual(['play', 'pause', 'play', 'pause', 'play']);
  });

  test('a regular play during a segment clears the boundary and runs to the end', async () => {
    await playingMeeting(1);
    await act(async () => state.playSegment(10, 20));

    // Story 14: any regular play drops the boundary immediately.
    await act(async () => state.play());
    await act(async () => {
      created[0].currentTime = 21;
      created[0].dispatch('timeupdate');
    });
    expect(state.isPlaying).toBe(true);
  });

  test('seek and seekBy clear the boundary', async () => {
    await playingMeeting(1);
    await act(async () => state.playSegment(10, 20));

    // Slider scrub (seek): past the old end, no auto-pause.
    await act(async () => state.seek(120));
    await act(async () => {
      created[0].currentTime = 130;
      created[0].dispatch('timeupdate');
    });
    expect(state.isPlaying).toBe(true);

    // Keyboard nudge (seekBy) from a fresh segment does the same.
    await act(async () => state.playSegment(50, 60));
    await act(async () => state.seekBy(15));
    await act(async () => {
      created[0].currentTime = 70;
      created[0].dispatch('timeupdate');
    });
    expect(state.isPlaying).toBe(true);
  });

  test('seekTo (the segment timestamp click) clears the boundary', async () => {
    await playingMeeting(1);
    await act(async () => state.playSegment(10, 20));

    // The row timestamp click (ticket 03's seam): plays from the timestamp
    // without the cue boundary, same rule as play and seek.
    await act(async () => state.seekTo(300));
    await act(async () => {
      created[0].currentTime = 310;
      created[0].dispatch('timeupdate');
    });
    expect(state.isPlaying).toBe(true);
  });

  test('a new segment switches to the new window in one call', async () => {
    await playingMeeting(1);
    await act(async () => state.playSegment(10, 20));

    // Comparing voices in one click: the same call re-arms the element on the
    // other cue's window — pause the old cue, seek, play.
    await act(async () => state.playSegment(100, 110));
    expect(created[0].calls).toEqual(['play', 'pause', 'play', 'pause', 'play']);
    expect(created[0].currentTime).toBe(100);
    expect(state.isPlaying).toBe(true);

    // The old end no longer stops the new window...
    await act(async () => {
      created[0].currentTime = 105;
      created[0].dispatch('timeupdate');
    });
    expect(state.isPlaying).toBe(true);

    // ...and the new end stops it.
    await act(async () => {
      created[0].currentTime = 110;
      created[0].dispatch('timeupdate');
    });
    expect(state.isPlaying).toBe(false);
    expect(created[0].currentTime).toBe(110);
  });

  test('stopSegment pauses and leaves the segment mode', async () => {
    await playingMeeting(1);
    await act(async () => state.playSegment(10, 20));

    // Closing the speakers panel: pause and exit segment mode in one call.
    await act(async () => state.stopSegment());
    expect(state.isPlaying).toBe(false);
    expect(created[0].calls).toEqual(['play', 'pause', 'play', 'pause']);

    // The next regular play runs the meeting without the old stop boundary.
    await act(async () => state.play());
    await act(async () => {
      created[0].currentTime = 25;
      created[0].dispatch('timeupdate');
    });
    expect(state.isPlaying).toBe(true);
  });
});

describe('meeting audio player failure lifecycle (ticket 06)', () => {
  test('retry re-resolves the path through the command and plays again', async () => {
    await show('/meetings/a');
    await act(async () => {
      requests[0].reject(new Error('folder unavailable'));
    });
    expect(state.error).toBe(true);

    await act(async () => {
      state.retry();
    });
    expect(requests).toHaveLength(2);
    expect(requests[1].command).toBe('get_meeting_audio_path_command');
    expect(requests[1].args).toEqual({ folderPath: '/meetings/a' });

    await resolveRequest(1, '/meetings/a/audio.mp4');
    expect(state.error).toBe(false);
    expect(state.hasAudio).toBe(true);
    expect(created).toHaveLength(1);
    // Retry attempts to play again, not just to resolve.
    expect(created[0].calls).toEqual(['play']);
    expect(state.isPlaying).toBe(true);
  });

  test('a media element error flips playing to the error state', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => state.play());
    expect(state.isPlaying).toBe(true);

    // Decode error / file vanished mid-playback: the element reports `error`.
    await act(async () => {
      created[0].dispatch('error');
    });
    expect(state.error).toBe(true);
    expect(state.isPlaying).toBe(false);
  });

  test('a rejected play flips the state to error', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    created[0].playRejects = true;

    await act(async () => {
      await state.play();
    });
    expect(state.error).toBe(true);
    expect(state.isPlaying).toBe(false);
  });

  test('a retry that finds no file keeps the error visible', async () => {
    await show('/meetings/a');
    await act(async () => {
      requests[0].reject(new Error('boom'));
    });
    expect(state.error).toBe(true);

    await act(async () => {
      state.retry();
    });
    await resolveRequest(1, null);
    // The user is looking at a failed playback; going silent now would hide
    // the failure. The message stays with its retry button.
    expect(state.error).toBe(true);
    expect(state.hasAudio).toBe(false);
    expect(created).toHaveLength(0);
  });

  test('switching meetings stops the old element and starts fresh for the new one', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => state.play());
    expect(state.isPlaying).toBe(true);

    await act(async () => {
      renderer!.update(<View folderPath="/meetings/b" />);
    });
    // The old element is stopped and the stale panel state clears.
    expect(created[0].calls).toEqual(['play', 'pause']);
    expect(state.isPlaying).toBe(false);
    expect(state.hasAudio).toBe(false);

    // A new resolve runs for the new folder and owns a new element; the
    // fresh element starts at position 0 and never played (position reset).
    expect(requests).toHaveLength(2);
    expect(requests[1].args).toEqual({ folderPath: '/meetings/b' });
    await resolveRequest(1, '/meetings/b/audio.mp4');
    expect(state.hasAudio).toBe(true);
    expect(created).toHaveLength(2);
    expect(created[1].src).toBe('asset://localhost/meetings/b/audio.mp4');
    expect(created[1].calls).toEqual([]);
  });

  test('switching to a meeting without audio hides the panel', async () => {
    await show('/meetings/a');
    await resolveRequest(0, '/meetings/a/audio.mp4');
    await act(async () => state.play());

    await act(async () => {
      renderer!.update(<View folderPath="/meetings/b" />);
    });
    await resolveRequest(1, null);
    expect(state.hasAudio).toBe(false);
    expect(state.isPlaying).toBe(false);
    expect(state.error).toBe(false);
  });

  test('switching meetings clears the previous meeting error', async () => {
    await show('/meetings/a');
    await act(async () => {
      requests[0].reject(new Error('boom'));
    });
    expect(state.error).toBe(true);

    await act(async () => {
      renderer!.update(<View folderPath="/meetings/b" />);
    });
    expect(state.error).toBe(false);
    await resolveRequest(1, '/meetings/b/audio.mp4');
    expect(state.hasAudio).toBe(true);
  });
});
