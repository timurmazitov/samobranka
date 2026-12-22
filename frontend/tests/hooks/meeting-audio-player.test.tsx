import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

// Player hook seam (ticket 01, spec .scratch/meeting-audio-player): the hook
// resolves the meeting's audio through `get_meeting_audio_path`, exposes the
// asset URL on the media element it owns, and tracks play/pause. Everything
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

/** Records calls and event subscriptions; tests drive play/pause by hand. */
class FakeMediaElement implements MeetingAudioMediaElement {
  src = '';
  calls: string[] = [];
  // Plain data mirrors HTMLMediaElement: NaN until "metadata" arrives, a
  // directly assignable playback position the hook writes on seek.
  currentTime = 0;
  duration = NaN;
  private listeners = new Map<string, Array<() => void>>();

  play(): Promise<void> {
    this.calls.push('play');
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

function View({ folderPath }: { folderPath: string | null }) {
  state = useMeetingAudioPlayer({ folderPath, invokeImpl, createMediaElement, toAssetUrl });
  return (
    <output>
      {String(state.hasAudio)}:{String(state.isPlaying)}
    </output>
  );
}

beforeEach(() => {
  requests.length = 0;
  created.length = 0;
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
    expect(requests[0].command).toBe('get_meeting_audio_path');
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

  test('a failing resolve degrades to no audio instead of a dead control', async () => {
    await show('/meetings/a');
    await act(async () => {
      requests[0].reject(new Error('folder unavailable'));
    });
    expect(state.hasAudio).toBe(false);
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
