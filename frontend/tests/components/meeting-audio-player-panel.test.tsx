import React from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

// Panel visibility seam (ticket 01, spec .scratch/meeting-audio-player):
// the floating player bar renders inside the meeting transcript panel only
// when the meeting's audio resolves — never during a live recording (the
// panel-level `isRecording` gate), never for a meeting without an audio file
// (the hook's resolve gate). The real TranscriptPanel is rendered with the
// same portal/motion stand-ins as `panel-meeting-date.test.tsx`; the player
// reaches its seams through the panel's `playerOverrides` prop
// (invokeImpl/createMediaElement/playbackRateStore), so no Tauri mocking is
// needed for the command.

const Container = ({ children }: any) => <div>{children}</div>;

const originals = {
  tooltip: { ...(await import('../../src/components/ui/tooltip')) },
  popover: { ...(await import('../../src/components/ui/popover')) },
  dialog: { ...(await import('../../src/components/ui/dialog')) },
  dropdownMenu: { ...(await import('../../src/components/ui/dropdown-menu')) },
  slider: { ...(await import('../../src/components/ui/slider')) },
  config: { ...(await import('../../src/contexts/ConfigContext')) },
};

mock.module('../../src/components/ui/tooltip', () => ({
  Tooltip: Container,
  TooltipTrigger: Container,
  TooltipContent: Container,
  TooltipProvider: Container,
}));
mock.module('../../src/components/ui/popover', () => ({
  Popover: Container,
  PopoverTrigger: Container,
  PopoverContent: Container,
  PopoverAnchor: Container,
}));
mock.module('../../src/components/ui/dialog', () => ({
  Dialog: Container,
  DialogContent: Container,
  DialogTrigger: Container,
  DialogTitle: Container,
  DialogDescription: Container,
  DialogHeader: Container,
  DialogFooter: Container,
  DialogClose: Container,
  DialogPortal: Container,
}));
mock.module('../../src/components/ui/dropdown-menu', () => ({
  DropdownMenu: Container,
  DropdownMenuTrigger: Container,
  DropdownMenuContent: Container,
  DropdownMenuItem: Container,
  DropdownMenuLabel: Container,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuGroup: Container,
  DropdownMenuCheckboxItem: Container,
  DropdownMenuRadioItem: Container,
  DropdownMenuRadioGroup: Container,
}));

// Radix Slider measures its track through DOM refs (absent under
// react-test-renderer); this stand-in keeps the Root's props contract
// (`role="slider"`, `data-disabled`, `aria-valuemax`, `value`, the two
// change callbacks) so the panel's wiring stays under test — the same
// module-stub treatment the file already gives tooltip/popover/dialog.
mock.module('../../src/components/ui/slider', () => ({
  Slider: ({
    value,
    max,
    step,
    disabled,
    'aria-label': ariaLabel,
    onValueChange,
    onValueCommit,
    className,
  }: any) => (
    <div
      role="slider"
      {...{
        'aria-label': ariaLabel,
        'aria-valuemax': max,
        'data-disabled': disabled ? '' : undefined,
        'data-testid': 'seek-slider',
        className,
        value,
        max,
        step,
        disabled,
        onValueChange,
        onValueCommit,
      }}
    />
  ),
}));

afterAll(() => {
  mock.module('../../src/components/ui/tooltip', () => originals.tooltip);
  mock.module('../../src/components/ui/popover', () => originals.popover);
  mock.module('../../src/components/ui/dialog', () => originals.dialog);
  mock.module('../../src/components/ui/dropdown-menu', () => originals.dropdownMenu);
  mock.module('../../src/components/ui/slider', () => originals.slider);
  mock.module('../../src/contexts/ConfigContext', () => originals.config);
});

// The retranscribe dialog inside the transcript button group reads the config
// context on mount; only that edge is stubbed, the rest stays real.
mock.module('../../src/contexts/ConfigContext', () => ({
  ...originals.config,
  useConfig: () => ({
    selectedLanguage: 'auto',
    transcriptModelConfig: { provider: 'transcribeCpp' },
  }),
}));

const motionContainer = (props: any) => <div>{props.children}</div>;
mock.module('framer-motion', () => ({
  motion: new Proxy({}, { get: () => motionContainer }),
  AnimatePresence: Container,
}));

// The shared Tauri core stays behind a fake for unrelated side channels
// (speakers, diarization listeners); the player's own command goes through
// the panel's playerInvokeImpl seam instead.
const originalCore = { ...(await import('@tauri-apps/api/core')) };
const invoke = mock(async (command: string): Promise<unknown> => {
  if (command === 'api_get_meeting_speakers') return [];
  if (command === 'get_meeting_audio_path_command') return null;
  throw new Error(`Unexpected command: ${command}`);
});
const coreFake = () => ({
  ...originalCore,
  invoke,
  convertFileSrc: (path: string) => `asset://localhost${path}`,
});
mock.module('@tauri-apps/api/core', coreFake);
const originalEvent = { ...(await import('@tauri-apps/api/event')) };
mock.module('@tauri-apps/api/event', () => ({
  ...originalEvent,
  listen: async () => () => {},
  emit: async () => {},
}));
mock.module('sonner', () => ({
  toast: Object.assign(() => {}, {
    success: () => {},
    error: () => {},
    info: () => {},
    warning: () => {},
  }),
}));

// The live-recording variant renders the recording status bar, which reads
// the recording context; the fake keeps that side channel quiet (the player
// gate under test is the panel's own `isRecording` prop).
mock.module('../../src/contexts/RecordingStateContext', () => ({
  useRecordingState: () => ({
    isRecording: false,
    isPaused: false,
    isProcessing: false,
    isStopping: false,
    duration: 0,
  }),
}));

beforeEach(() => {
  // Re-applied per test: earlier suites' `afterAll` restores can rebind the
  // core module before this file's tests run (logo-doodle.test.tsx gotcha).
  mock.module('@tauri-apps/api/core', coreFake);
  invoke.mockClear();
  createdElements.length = 0;
  keydownListeners.length = 0;
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: (callback: () => void) => {
      callback();
      return 0;
    },
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: () => {},
  });
  (globalThis as any).window = {
    matchMedia: () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    addEventListener: (type: string, handler: (event: any) => void) => {
      if (type === 'keydown') keydownListeners.push(handler);
    },
    removeEventListener: (type: string, handler: (event: any) => void) => {
      if (type === 'keydown') {
        keydownListeners.splice(keydownListeners.indexOf(handler), 1);
      }
    },
  };
});

let renderer: ReactTestRenderer | undefined;
afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
  Reflect.deleteProperty(globalThis, 'window');
  Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
});

const { TranscriptPanel } = await import('../../src/components/MeetingDetails/TranscriptPanel');
const { default: i18n } = await import('../../src/i18n');
const en = (await import('../../src/i18n/locales/en/translation.json')).default;

await i18n.changeLanguage('en');

function lookup(key: string): string {
  const value = key.split('.').reduce((acc: any, part) => acc?.[part], en);
  if (typeof value !== 'string') throw new Error(`catalog key ${key} is missing`);
  return value;
}

/** Media-element fake with the minimal surface the hook owns. */
class FakeMediaElement {
  src = '';
  // 0 is impossible on a real element: every assignment the hook makes
  // (initial rate included) becomes observable.
  playbackRate = 0;
  calls: string[] = [];
  // HTMLMediaElement-style plain data: NaN until "metadata", assignable
  // playback position; tests drive the time events by hand.
  currentTime = 0;
  duration = NaN;
  playRejects = false;
  private listeners = new Map<string, Array<() => void>>();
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
    for (const l of this.listeners.get(type) ?? []) l();
  }
}

const SEGMENTS = [{ id: 't1', timestamp: 0, text: 'alpha first' }];

/** Elements the panel's `createPlayerMediaElement` seam hands out per render. */
const createdElements: FakeMediaElement[] = [];
/** Panel keyboard seam: the fake window records keydown handlers here. */
const keydownListeners: Array<(event: any) => void> = [];

async function pressKey(key: string, target: Record<string, unknown> = { tagName: 'BODY' }) {
  let prevented = false;
  const event = {
    key,
    target,
    get defaultPrevented() {
      return prevented;
    },
    preventDefault: () => {
      prevented = true;
    },
  };
  await act(async () => {
    for (const listener of [...keydownListeners]) listener(event);
  });
  return event;
}

// Fresh app-memory rate store per render: the panel's speed group reads it
// through the hook's `playbackRateStore` seam (inside the panel's
// `playerOverrides`), so tests start at the 1x default and can watch
// a click reach the media element.
const { MeetingAudioPlaybackRateStore } = await import(
  '../../src/lib/meeting-audio-playback-rate'
);

type TranscriptProps = React.ComponentProps<typeof TranscriptPanel>;
type PlayerOverrides = import('../../src/hooks/useMeetingAudioPlayer').MeetingAudioPlayerOverrides;

// The player seams arrive through the panel's single `playerOverrides` prop;
// these tests keep the individual names locally and merge them into the
// bundle here, so the call sites read like the seams they exercise.
type TestProps = Partial<TranscriptProps> & {
  playerInvokeImpl?: PlayerOverrides['invokeImpl'];
  createPlayerMediaElement?: PlayerOverrides['createMediaElement'];
  playerToAssetUrl?: PlayerOverrides['toAssetUrl'];
  playerPlaybackRateStore?: PlayerOverrides['playbackRateStore'];
};

function transcriptProps(overrides: TestProps = {}): TranscriptProps {
  const {
    playerInvokeImpl,
    createPlayerMediaElement,
    playerToAssetUrl,
    playerPlaybackRateStore,
    ...rest
  } = overrides;
  return {
    transcripts: [],
    onCopyTranscript: () => {},
    onExportTranscript: () => {},
    onOpenMeetingFolder: async () => {},
    isRecording: false,
    meetingId: 'meeting-a',
    meetingFolderPath: '/meetings/a',
    usePagination: true,
    segments: SEGMENTS,
    customPrompt: '',
    onPromptChange: () => {},
    playerOverrides: {
      invokeImpl:
        playerInvokeImpl ??
        (async (command, args) => {
          if (command === 'get_meeting_audio_path_command' && args?.folderPath === '/meetings/a') {
            return '/meetings/a/audio.mp4';
          }
          return null;
        }),
      createMediaElement: createPlayerMediaElement ?? (() => {
        const element = new FakeMediaElement();
        createdElements.push(element);
        return element as any;
      }),
      toAssetUrl: playerToAssetUrl,
      // Fresh app-memory rate store per render: the panel's speed group reads
      // it through the hook's seam, so tests start at the 1x default and can
      // watch a click reach the media element.
      playbackRateStore: playerPlaybackRateStore ?? new MeetingAudioPlaybackRateStore(),
    },
    ...rest,
  };
}

async function renderPanel(props: TranscriptProps) {
  await act(async () => {
    renderer = create(<TranscriptPanel {...props} />);
  });
  return renderer!;
}

function panelNode(view: ReactTestRenderer) {
  return view.root.findAll(
    node => typeof node.type === 'string' && node.props['data-audio-player-panel'] === 'true',
  );
}

function playButton(view: ReactTestRenderer) {
  return view.root.findAll(
    node =>
      typeof node.type === 'string' &&
      node.type === 'button' &&
      (node.props['aria-label'] === lookup('meetingDetails.player.play') ||
        node.props['aria-label'] === lookup('meetingDetails.player.pause')),
  );
}

describe('meeting audio player panel visibility', () => {
  test('renders the footer row with a play button when the meeting has audio', async () => {
    const view = await renderPanel(transcriptProps());

    const panels = panelNode(view);
    expect(panels).toHaveLength(1);
    // Solid footer in the panel's normal flow (never over the transcript text):
    // no absolute overlay, no translucency.
    const className = String(panels[0].props.className);
    expect(className).not.toContain('absolute');
    expect(className).not.toContain('backdrop-blur');
    expect(className).toContain('shrink-0');

    const buttons = playButton(view);
    expect(buttons).toHaveLength(1);
    expect(buttons[0].props['aria-label']).toBe(lookup('meetingDetails.player.play'));

    // Clicking starts playback and flips the button to pause.
    await act(async () => {
      buttons[0].props.onClick();
    });
    expect(playButton(view)[0].props['aria-label']).toBe(lookup('meetingDetails.player.pause'));
  });

  test('renders nothing when the meeting folder holds no audio file', async () => {
    const props = transcriptProps({
      playerInvokeImpl: async () => null,
    });
    const view = await renderPanel(props);

    expect(panelNode(view)).toHaveLength(0);
  });

  test('renders nothing while recording and never asks the backend for audio', async () => {
    let playerCalls = 0;
    const props = transcriptProps({
      isRecording: true,
      playerInvokeImpl: async () => {
        playerCalls += 1;
        return '/meetings/a/audio.mp4';
      },
    });
    const view = await renderPanel(props);

    expect(panelNode(view)).toHaveLength(0);
    expect(playerCalls).toBe(0);
  });

  test('renders nothing without a folder path and never asks the backend', async () => {
    let playerCalls = 0;
    const props = transcriptProps({
      meetingFolderPath: null,
      playerInvokeImpl: async () => {
        playerCalls += 1;
        return '/meetings/a/audio.mp4';
      },
    });
    const view = await renderPanel(props);

    expect(panelNode(view)).toHaveLength(0);
    expect(playerCalls).toBe(0);
  });

  test("the recording-folder button sits at the row's right edge and opens the folder", async () => {
    const openFolder = mock(async () => {});
    const view = await renderPanel(transcriptProps({ onOpenMeetingFolder: openFolder }));

    const panel = panelNode(view)[0];
    const buttons = panel.findAll(node => node.type === 'button');
    const folder = buttons[buttons.length - 1];
    expect(folder.props['aria-label']).toBe(lookup('transcript.openRecordingFolder'));
    expect(folder.props.title).toBe(lookup('transcript.openRecordingFolder'));
    // Always visible on a narrow panel: the toolbar button is gone, this is
    // the only door to the folder, so it never collapses like the speed group.
    expect(String(folder.props.className)).not.toContain('hidden');

    await act(async () => {
      folder.props.onClick();
    });
    expect(openFolder).toHaveBeenCalledTimes(1);
  });
});

// Ticket 02 (time scale): current/total labels, the seek slider, and the
// keyboard layer (←/→ ±5s, Space play/pause, typing untouched). Same seam
// as above: the real TranscriptPanel renders the real player row, the media
// element fake drives loadedmetadata/timeupdate, the fake window captures
// the panel's keydown handler.
describe('meeting audio player panel time scale', () => {
  function sliderNode(view: ReactTestRenderer) {
    return view.root.findAll(
      node => node.props.role === 'slider',
    );
  }

  /** Both clock labels render joined in the row, e.g. `0:00 / 12:34`. */
  function timeText(view: ReactTestRenderer): string {
    return JSON.stringify(view.toJSON());
  }

  async function renderWithAudio() {
    const view = await renderPanel(transcriptProps());
    expect(createdElements).toHaveLength(1);
    return { view, element: createdElements[0] };
  }

  test('before metadata the total time reads --:-- and the slider is disabled', async () => {
    const { view } = await renderWithAudio();

    expect(timeText(view)).toContain('--:--');
    // The clock form of the shared formatter (unpadded minutes): the current
    // position starts at `0:00`, and the placeholder keeps its own `--:--`
    // (formatTranscriptTime's undefined branch), never `00:00`.
    expect(timeText(view)).toContain('0:00 / --:--');
    const sliders = sliderNode(view);
    expect(sliders).toHaveLength(1);
    expect(sliders[0].props['data-disabled']).toBeDefined();
  });

  test('metadata brings the total time on and enables the slider', async () => {
    const { view, element } = await renderWithAudio();

    await act(async () => {
      element.duration = 754;
      element.dispatch('loadedmetadata');
    });

    expect(timeText(view)).toContain('12:34');
    const sliders = sliderNode(view);
    expect(sliders[0].props['data-disabled']).toBeUndefined();
    expect(sliders[0].props['aria-valuemax']).toBe(754);
    expect(sliders[0].props.value).toEqual([0]);
  });

  test('the current-time label follows the element on timeupdate', async () => {
    const { view, element } = await renderWithAudio();
    await act(async () => {
      element.duration = 754;
      element.dispatch('loadedmetadata');
    });

    await act(async () => {
      element.currentTime = 120;
      element.dispatch('timeupdate');
    });
    expect(timeText(view)).toContain('2:00 / 12:34');
  });

  test('dragging the slider scrubs and the release continues playing', async () => {
    const { view, element } = await renderWithAudio();
    await act(async () => {
      element.duration = 754;
      element.dispatch('loadedmetadata');
    });
    await act(async () => {
      playButton(view)[0].props.onClick();
    });
    expect(element.calls).toEqual(['play']);

    const slider = sliderNode(view)[0];
    // Drag (Radix onValueChange fires per move): instant seek, still playing.
    await act(async () => {
      slider.props.onValueChange([300]);
    });
    expect(element.currentTime).toBe(300);
    expect(element.calls).toEqual(['play']);
    expect(playButton(view)[0].props['aria-label']).toBe(lookup('meetingDetails.player.pause'));

    // Release (onValueCommit): play continues from the new position.
    await act(async () => {
      slider.props.onValueCommit([300]);
    });
    expect(element.currentTime).toBe(300);
    expect(element.calls).toEqual(['play']);
    expect(timeText(view)).toContain('5:00 / 12:34');
  });

  test('ArrowLeft/ArrowRight nudge ±5s and Space toggles playback', async () => {
    const { view, element } = await renderWithAudio();
    await act(async () => {
      element.duration = 754;
      element.dispatch('loadedmetadata');
    });

    await pressKey('ArrowRight');
    expect(element.currentTime).toBe(5);
    await pressKey('ArrowLeft');
    await pressKey('ArrowLeft');
    expect(element.currentTime).toBe(0);

    await pressKey(' ');
    expect(element.calls).toEqual(['play']);
    expect(playButton(view)[0].props['aria-label']).toBe(lookup('meetingDetails.player.pause'));
    await pressKey(' ');
    expect(element.calls).toEqual(['play', 'pause']);
  });

  test('typing in the additional-context field keeps its keys — Space does not hijack', async () => {
    const { view, element } = await renderWithAudio();

    const field = { tagName: 'TEXTAREA' };
    await pressKey(' ', field);
    await pressKey('ArrowLeft', field);
    await pressKey('ArrowRight', field);
    expect(element.calls).toEqual([]);
    expect(element.currentTime).toBe(0);
  });

  test('arrow keys do nothing before the metadata arrives (no bogus seek)', async () => {
    const { view, element } = await renderWithAudio();
    await act(async () => {
      element.currentTime = 50;
      element.dispatch('timeupdate');
    });

    await pressKey('ArrowRight');
    expect(element.currentTime).toBe(50);
  });
});

describe('meeting audio player speed group', () => {
  const SPEEDS = ['1x', '1.5x', '2x'] as const;

  function speedButtons(view: ReactTestRenderer) {
    return view.root.findAll(
      node =>
        typeof node.type === 'string' &&
        node.type === 'button' &&
        SPEEDS.some(rate => node.props['aria-label'] === speedTooltip(rate)),
    );
  }

  // The per-button tooltip doubles as the accessible name; the catalog is the
  // source of both (i18n parity covers ru).
  function speedTooltip(rate: string): string {
    return i18n.t('meetingDetails.player.speedTooltip', { rate });
  }

  test('renders the segmented 1x | 1.5x | 2x group with the selected rate marked', async () => {
    const view = await renderPanel(transcriptProps());

    const buttons = speedButtons(view);
    expect(buttons.map(node => node.props['aria-label'])).toEqual(
      SPEEDS.map(rate => speedTooltip(rate)),
    );
    // Fresh app-memory store: 1x is selected, the others are not.
    expect(buttons.map(node => node.props['aria-pressed'])).toEqual([true, false, false]);
  });

  test('the group carries a localized caption for assistive tech', async () => {
    const view = await renderPanel(transcriptProps());

    const groups = view.root.findAll(
      node =>
        typeof node.type === 'string' &&
        node.type === 'div' &&
        node.props.role === 'group' &&
        node.props['aria-label'] === lookup('meetingDetails.player.speed'),
    );
    expect(groups).toHaveLength(1);
  });

  test('choosing a speed applies it to the live element without restarting playback', async () => {
    const created: FakeMediaElement[] = [];
    const props = transcriptProps({
      createPlayerMediaElement: () => {
        const element = new FakeMediaElement();
        created.push(element);
        return element as any;
      },
    });
    const view = await renderPanel(props);

    await act(async () => {
      playButton(view)[0].props.onClick(); // playing at 1x
    });
    expect(created[0].calls).toEqual(['play']);
    expect(created[0].playbackRate).toBe(1);

    await act(async () => {
      speedButtons(view)[1].props.onClick(); // 1.5x
    });
    expect(created[0].playbackRate).toBe(1.5);
    // Native playbackRate: no re-create, no pause/play round-trip.
    expect(created).toHaveLength(1);
    expect(created[0].calls).toEqual(['play']);

    // The pressed state follows the selection.
    expect(speedButtons(view).map(node => node.props['aria-pressed'])).toEqual([
      false,
      true,
      false,
    ]);
  });

  test('the speed group hides last on a narrow panel while play stays usable', async () => {
    // The transcript panel root is a @container; the repo collapses
    // secondary controls at container breakpoints (hidden @[Nrem]:…). The
    // speed group carries the hide-until breakpoint, the play button does
    // not — so play and the time scale outlive it at any width.
    const view = await renderPanel(transcriptProps());

    const group = view.root.findAll(
      node =>
        typeof node.type === 'string' &&
        node.type === 'div' &&
        node.props.role === 'group' &&
        node.props['aria-label'] === lookup('meetingDetails.player.speed'),
    );
    expect(String(group[0].props.className)).toContain('hidden');
    expect(String(group[0].props.className)).toMatch(/@\[[0-9.]+rem\]:flex/);

    const buttons = playButton(view);
    expect(String(buttons[0].props.className)).not.toContain('hidden');
  });
});

/** The panel's inline error message + retry button (ticket 06). */
function retryButton(view: ReactTestRenderer) {
  return view.root.findAll(
    node =>
      typeof node.type === 'string' &&
      node.type === 'button' &&
      textOf(node.props.children) === lookup('meetingDetails.player.retry'),
  );
}

function textOf(node: any): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node?.props?.children !== undefined) return textOf(node.props.children);
  if (node?.children) return node.children.map(textOf).join('');
  return '';
}

describe('meeting audio player failure lifecycle (ticket 06)', () => {
  test('a failing resolve shows an inline message with retry instead of controls', async () => {
    let fail = true;
    const props = transcriptProps({
      playerInvokeImpl: async () => {
        if (fail) throw new Error('folder unavailable');
        return '/meetings/a/audio.mp4';
      },
    });
    const view = await renderPanel(props);

    expect(panelNode(view)).toHaveLength(1);
    expect(textOf(panelNode(view)[0].props.children)).toContain(
      lookup('meetingDetails.player.error'),
    );
    // No dead play button while the file is broken.
    expect(playButton(view)).toHaveLength(0);
    const retries = retryButton(view);
    expect(retries).toHaveLength(1);
    // The folder door survives the broken file: the meeting folder exists
    // regardless of the audio, and the button stays the row's rightmost one.
    const panelButtons = panelNode(view)[0].findAll(node => node.type === 'button');
    expect(panelButtons[panelButtons.length - 1].props['aria-label']).toBe(
      lookup('transcript.openRecordingFolder'),
    );

    // Retry re-resolves through the command and the controls come back.
    fail = false;
    await act(async () => {
      retries[0].props.onClick();
    });
    expect(playButton(view)).toHaveLength(1);
    expect(retryButton(view)).toHaveLength(0);
  });

  test('a media element error mid-playback swaps the controls for the message', async () => {
    const created: FakeMediaElement[] = [];
    const props = transcriptProps({
      createPlayerMediaElement: () => {
        const element = new FakeMediaElement();
        created.push(element);
        return element as any;
      },
    });
    const view = await renderPanel(props);

    const buttons = playButton(view);
    expect(buttons).toHaveLength(1);
    await act(async () => {
      buttons[0].props.onClick();
    });
    expect(created).toHaveLength(1);

    // The file vanishes / fails to decode: the element reports `error`.
    await act(async () => {
      created[0].dispatch('error');
    });
    expect(playButton(view)).toHaveLength(0);
    expect(retryButton(view)).toHaveLength(1);
    expect(textOf(panelNode(view)[0].props.children)).toContain(
      lookup('meetingDetails.player.error'),
    );

    // Retry runs a fresh resolve and a fresh attempt to play.
    await act(async () => {
      retryButton(view)[0].props.onClick();
    });
    expect(created).toHaveLength(2);
    expect(created[1].calls).toEqual(['play']);
    expect(playButton(view)[0].props['aria-label']).toBe(lookup('meetingDetails.player.pause'));
  });

  test('a rejected play shows the message without any reaching for the element again', async () => {
    const created: FakeMediaElement[] = [];
    const props = transcriptProps({
      createPlayerMediaElement: () => {
        const element = new FakeMediaElement();
        element.playRejects = true;
        created.push(element);
        return element as any;
      },
    });
    const view = await renderPanel(props);

    await act(async () => {
      playButton(view)[0].props.onClick();
    });
    expect(playButton(view)).toHaveLength(0);
    expect(retryButton(view)).toHaveLength(1);
  });

  test('switching meetings stops the old audio and re-attaches to the new one', async () => {
    const created: FakeMediaElement[] = [];
    const makeElement = () => {
      const element = new FakeMediaElement();
      created.push(element);
      return element as any;
    };
    const view = await renderPanel(
      transcriptProps({
        meetingFolderPath: '/meetings/a',
        playerInvokeImpl: async (_command, args) =>
          args?.folderPath === '/meetings/a' ? '/meetings/a/audio.mp4' : null,
        createPlayerMediaElement: makeElement,
      }),
    );
    await act(async () => {
      playButton(view)[0].props.onClick();
    });
    expect(created[0].calls).toEqual(['play']);

    // The page remounts the panel per meeting (key={meetingId}); the folder
    // change alone must already stop the old element and reset the panel.
    await act(async () => {
      view.update(
        <TranscriptPanel
          {...transcriptProps({
            meetingFolderPath: '/meetings/b',
            playerInvokeImpl: async (_command, args) =>
              args?.folderPath === '/meetings/b' ? '/meetings/b/audio.mp4' : null,
            createPlayerMediaElement: makeElement,
          })}
        />,
      );
    });
    expect(created[0].calls).toEqual(['play', 'pause']);
    // New meeting resolves through the command with its own folder.
    await act(async () => {
      await Promise.resolve();
    });
    expect(created).toHaveLength(2);
    expect(created[1].src).toBe('asset://localhost/meetings/b/audio.mp4');
    // Fresh element: never played, so the position is at the start.
    expect(created[1].calls).toEqual([]);
    expect(playButton(view)[0].props['aria-label']).toBe(lookup('meetingDetails.player.play'));
  });

  test('switching to a meeting without audio hides the panel', async () => {
    const view = await renderPanel(
      transcriptProps({
        playerInvokeImpl: async (_command, args) =>
          args?.folderPath === '/meetings/a' ? '/meetings/a/audio.mp4' : null,
      }),
    );
    expect(panelNode(view)).toHaveLength(1);

    await act(async () => {
      view.update(
        <TranscriptPanel
          {...transcriptProps({
            playerInvokeImpl: async () => null,
          })}
        />,
      );
    });
    expect(panelNode(view)).toHaveLength(0);
  });
});

describe('meeting audio player tab lifecycle (ticket 06)', () => {
  // "Leaving the Transcript tab stops the sound" is wired through unmount:
  // Radix TabsContent removes the inactive panel, taking the player subtree
  // with it, and the hook's unmount cleanup pauses the element. The proof
  // that a tab switch unmounts the panel belongs to
  // tests/components/meeting-details-split-view.test.tsx ("switching tabs
  // unmounts the inactive panel"); under `bun test` that whole mechanism
  // depends on Radix Presence picking the real useLayoutEffect at module
  // load, which earlier suites in the full run poison (their tab-switch
  // tests are in the documented baseline failures). So this seam pins the
  // half the player owns: when the transcript subtree is taken away while
  // playing — exactly what the tab switch does — the sound stops and the
  // panel goes with it.
  test('taking the transcript panel away while playing stops the audio', async () => {
    const created: FakeMediaElement[] = [];
    const props = transcriptProps({
      createPlayerMediaElement: () => {
        const element = new FakeMediaElement();
        created.push(element);
        return element as any;
      },
    });
    function TabHost({ showTranscript }: { showTranscript: boolean }) {
      // Mirrors how the split view keeps only the active tab's subtree.
      return <div>{showTranscript ? <TranscriptPanel {...props} /> : null}</div>;
    }
    await act(async () => {
      renderer = create(<TabHost showTranscript />);
    });
    const view = renderer!;

    await act(async () => {
      playButton(view)[0].props.onClick();
    });
    expect(created).toHaveLength(1);
    expect(created[0].calls).toEqual(['play']);

    // Switch to Summary: the transcript subtree is removed.
    await act(async () => {
      view.update(<TabHost showTranscript={false} />);
    });
    // The unmount cleanup paused the element — no audio behind the Summary tab.
    expect(created[0].calls).toEqual(['play', 'pause']);
    expect(panelNode(view)).toHaveLength(0);
  });
});
