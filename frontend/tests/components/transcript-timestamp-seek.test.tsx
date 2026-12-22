import React from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

// Clickable segment timestamps (ticket 03, spec .scratch/meeting-audio-player):
// clicking a row's left time code seeks the meeting audio to the segment
// start and starts playing on the SAME element the floating panel controls —
// the panel and the rows share the player through the transcript panel's
// controls outlet. The real TranscriptPanel renders with the same
// portal/motion stand-ins as meeting-audio-player-panel.test.tsx; the player
// reaches its seams through the panel props, so no Tauri mocking is needed
// for the resolve command.

const Container = ({ children }: any) => <div>{children}</div>;

const originals = {
  tooltip: { ...(await import('../../src/components/ui/tooltip')) },
  popover: { ...(await import('../../src/components/ui/popover')) },
  dialog: { ...(await import('../../src/components/ui/dialog')) },
  dropdownMenu: { ...(await import('../../src/components/ui/dropdown-menu')) },
  slider: { ...(await import('../../src/components/ui/slider')) },
  config: { ...(await import('../../src/contexts/ConfigContext')) },
  motion: { ...(await import('framer-motion')) },
  virtual: { ...(await import('@tanstack/react-virtual')) },
  core: { ...(await import('@tauri-apps/api/core')) },
  event: { ...(await import('@tauri-apps/api/event')) },
  sonner: { ...(await import('sonner')) },
  recording: { ...(await import('../../src/contexts/RecordingStateContext')) },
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
// react-test-renderer); the same stand-in meeting-audio-player-panel.test.tsx
// gives it, so the panel row renders and the row-click behavior stays the
// only thing under test here.
mock.module('../../src/components/ui/slider', () => ({
  Slider: ({ value, max, step, disabled, 'aria-label': ariaLabel, onValueChange, onValueCommit, className }: any) => (
    <div
      role="slider"
      {...{
        'aria-label': ariaLabel,
        'aria-valuemax': max,
        'data-disabled': disabled ? '' : undefined,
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

// The retranscribe dialog inside the transcript button group reads the config
// context on mount; only that edge is stubbed, the rest stays real.
const originalConfig = { ...(await import('../../src/contexts/ConfigContext')) };
mock.module('../../src/contexts/ConfigContext', () => ({
  ...originalConfig,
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

// The virtualized branch (>= 10 segments) renders through the same rows; this
// stub renders every item so both branches are testable under headless
// react-test-renderer (house precedent: transcript-selection-mode.test.tsx).
mock.module('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({ index, start: index * 60, size: 60 })),
    getTotalSize: () => count * 60,
    measureElement: () => {},
    scrollToIndex: () => {},
  }),
}));

// The shared Tauri core stays behind a fake for unrelated side channels; the
// player's own command goes through the panel's playerInvokeImpl seam.
const originalCore = { ...(await import('@tauri-apps/api/core')) };
const invoke = mock(async (command: string): Promise<unknown> => {
  if (command === 'api_get_meeting_speakers') return [];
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

mock.module('../../src/contexts/RecordingStateContext', () => ({
  useRecordingState: () => ({
    isRecording: false,
    isPaused: false,
    isProcessing: false,
    isStopping: false,
    duration: 0,
  }),
}));

afterAll(() => {
  // Release every load-time mock (the ticket-01 panel test's pattern, taken
  // to its full set here): bun's module registry is global, and a mock left
  // bound leaks into suites that register their fakes at load time only and
  // run later (speakers-panel, meeting-rename-export).
  mock.module('../../src/components/ui/tooltip', () => originals.tooltip);
  mock.module('../../src/components/ui/popover', () => originals.popover);
  mock.module('../../src/components/ui/dialog', () => originals.dialog);
  mock.module('../../src/components/ui/dropdown-menu', () => originals.dropdownMenu);
  mock.module('../../src/components/ui/slider', () => originals.slider);
  mock.module('../../src/contexts/ConfigContext', () => originals.config);
  mock.module('framer-motion', () => originals.motion);
  mock.module('@tanstack/react-virtual', () => originals.virtual);
  mock.module('@tauri-apps/api/core', () => originals.core);
  mock.module('@tauri-apps/api/event', () => originals.event);
  mock.module('sonner', () => originals.sonner);
  mock.module('../../src/contexts/RecordingStateContext', () => originals.recording);
});

beforeEach(() => {
  // Re-applied per test: earlier suites' `afterAll` restores can rebind the
  // core module before this file's tests run (logo-doodle.test.tsx gotcha).
  mock.module('@tauri-apps/api/core', coreFake);
  invoke.mockClear();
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
    addEventListener: () => {},
    removeEventListener: () => {},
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

/** Media-element fake with the minimal surface the hook owns (ticket 01). */
class FakeMediaElement {
  src = '';
  currentTime = 0;
  calls: string[] = [];
  private listeners = new Map<string, Array<() => void>>();
  play(): Promise<void> {
    this.calls.push('play');
    for (const l of this.listeners.get('play') ?? []) l();
    return Promise.resolve();
  }
  pause(): void {
    this.calls.push('pause');
    for (const l of this.listeners.get('pause') ?? []) l();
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
}

type TranscriptProps = React.ComponentProps<typeof TranscriptPanel>;
type SegmentData = import('../../src/types').TranscriptSegmentData;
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
    segments: [{ id: 't1', timestamp: 42.5, text: 'first words' }],
    customPrompt: '',
    onPromptChange: () => {},
    playerOverrides: {
      invokeImpl: async (command, args) => {
        const impl = playerInvokeImpl;
        if (impl) return impl(command, args);
        if (command === 'get_meeting_audio_path_command' && args?.folderPath === '/meetings/a') {
          return '/meetings/a/audio.mp4';
        }
        return null;
      },
      createMediaElement:
        createPlayerMediaElement ?? (() => new FakeMediaElement() as any),
      toAssetUrl: playerToAssetUrl,
      playbackRateStore: playerPlaybackRateStore,
    },
    ...rest,
  };
}

// Warm the module graph once at load (i18n, radix, the panel tree): without
// this the first test eats the whole cold-compile time and hits bun's 5s
// per-test timeout.
async function warmup() {
  let warm: ReactTestRenderer | undefined;
  await act(async () => {
    warm = create(
      <TranscriptPanel
        {...transcriptProps({
          segments: [],
          playerInvokeImpl: async () => null,
        })}
      />,
    );
  });
  await act(async () => warm?.unmount());
}
await warmup();

async function renderPanel(props: TranscriptProps) {
  await act(async () => {
    renderer = create(<TranscriptPanel {...props} />);
  });
  return renderer!;
}

/** The row's clickable time control, or the plain time text, by row id. */
function timeNodeByRow(view: ReactTestRenderer, segmentId: string) {
  const roots = view.root.findAll(
    node => typeof node.type === 'string' && node.props.id === `segment-${segmentId}`,
  );
  expect(roots).toHaveLength(1);
  const nodes = roots[0].findAll(
    node =>
      typeof node.type === 'string' &&
      (node.type === 'span' || node.type === 'button') &&
      /^\[.+\]$/.test(node.children.join('')),
  );
  expect(nodes).toHaveLength(1);
  return nodes[0];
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

describe('clickable segment timestamps', () => {
  test('clicking a row time seeks the panel audio element and plays, continuing to the end', async () => {
    let element: FakeMediaElement | undefined;
    const view = await renderPanel(
      transcriptProps({
        createPlayerMediaElement: () => {
          element = new FakeMediaElement();
          return element as any;
        },
      }),
    );

    // The panel is up (audio resolved), so its element is the one under test.
    expect(playButton(view)).toHaveLength(1);
    await act(async () => {
      timeNodeByRow(view, 't1').props.onClick({
        stopPropagation: () => {},
        preventDefault: () => {},
      });
    });

    expect(element).toBeDefined();
    expect(element!.currentTime).toBe(42.5);
    // Seek + start; nothing pauses at the segment end — the element keeps
    // playing to the end of the recording (spec story 11).
    expect(element!.calls).toEqual(['play']);
  });

  test('the row time and the panel button drive the SAME media element', async () => {
    const elements: FakeMediaElement[] = [];
    const view = await renderPanel(
      transcriptProps({
        createPlayerMediaElement: () => {
          const element = new FakeMediaElement();
          elements.push(element);
          return element as any;
        },
      }),
    );

    await act(async () => {
      playButton(view)[0].props.onClick();
    });
    await act(async () => {
      timeNodeByRow(view, 't1').props.onClick({
        stopPropagation: () => {},
        preventDefault: () => {},
      });
    });

    // One element for the meeting: the first play came from the panel button,
    // the seeked play from the row — same instance, shared through the outlet.
    expect(elements).toHaveLength(1);
    expect(elements[0].calls).toEqual(['play', 'play']);
    expect(elements[0].currentTime).toBe(42.5);
  });

  test('a segment without a start timecode renders like before, non-clickable', async () => {
    const elements: FakeMediaElement[] = [];
    const view = await renderPanel(
      transcriptProps({
        segments: [{ id: 't1', text: 'no timecode here' }] as SegmentData[],
        createPlayerMediaElement: () => {
          const element = new FakeMediaElement();
          elements.push(element);
          return element as any;
        },
      }),
    );

    // Spec story 23: a no-timecode row looks «как раньше». Before the player
    // effort the converter coerced the missing audio_start_time to 0, so the
    // row showed `[00:00]`; the ticket-03 undefined-timestamp signal stays
    // internal (it gates the button) and never reaches the display.
    const time = timeNodeByRow(view, 't1');
    expect(time.type).toBe('span');
    expect(time.children.join('')).toBe('[00:00]');
    expect(time.props.onClick).toBeUndefined();
    expect(String(time.props.className)).not.toContain('cursor-pointer');
    // Nothing ever played: with no clickable affordance the element (the
    // panel still resolves the audio) was never asked to play.
    expect(elements).toHaveLength(1);
    expect(elements[0].calls).toEqual([]);
  });

  test('a row without an audio file keeps plain non-clickable text', async () => {
    const view = await renderPanel(
      transcriptProps({
        playerInvokeImpl: async () => null,
      }),
    );

    const time = timeNodeByRow(view, 't1');
    expect(time.type).toBe('span');
    expect(time.props.onClick).toBeUndefined();
    expect(playButton(view)).toHaveLength(0);
  });

  test('the timestamp click leaves row selection alone while the text still range-selects', async () => {
    const rangeSelects: Array<[string, { shift: boolean }]> = [];
    const toggleSelects: string[] = [];
    const view = await renderPanel(
      transcriptProps({
        selectionMode: true,
        selectedIds: ['other'],
        onToggleSelected: (id: string) => { toggleSelects.push(id); },
        onRowRangeSelect: (id: string, modifiers: { shift: boolean }) => {
          rangeSelects.push([id, modifiers]);
        },
        onSegmentsBulkDeleted: async () => {},
      }),
    );

    // The timestamp click stops at the time control: no range, no toggle.
    let propagated = false;
    await act(async () => {
      timeNodeByRow(view, 't1').props.onClick({
        stopPropagation: () => { propagated = true; },
        preventDefault: () => {},
      });
    });
    expect(propagated).toBe(true);
    expect(rangeSelects).toEqual([]);
    expect(toggleSelects).toEqual([]);

    // The text keeps its file-manager click: shift ranges to the row. The
    // panel's toolbar carries other <p>s, so the search stays inside the row.
    const row = view.root.findAll(
      node => typeof node.type === 'string' && node.props.id === 'segment-t1',
    )[0];
    const text = row.findAll(
      node => typeof node.type === 'string' && node.type === 'p',
    )[0];
    await act(async () => {
      text.props.onClick({ shiftKey: true, ctrlKey: false, metaKey: false, preventDefault: () => {} });
    });
    expect(rangeSelects).toEqual([['t1', { shift: true }]]);
  });

  test('the time code is clickable in the virtualized branch too', async () => {
    const segments: SegmentData[] = Array.from({ length: 12 }, (_, index) => ({
      id: `s${index}`,
      timestamp: index * 10,
      endTime: index * 10 + 5,
      text: `text s${index}`,
    }));
    let element: FakeMediaElement | undefined;
    const view = await renderPanel(
      transcriptProps({
        segments,
        createPlayerMediaElement: () => {
          element = new FakeMediaElement();
          return element as any;
        },
      }),
    );

    await act(async () => {
      timeNodeByRow(view, 's7').props.onClick({
        stopPropagation: () => {},
        preventDefault: () => {},
      });
    });
    expect(element!.currentTime).toBe(70);
    expect(element!.calls).toEqual(['play']);
  });

  test('rows carry audio_end_time for the ticket-04 highlight boundaries', async () => {
    const segments: SegmentData[] = [
      { id: 't1', timestamp: 42.5, endTime: 47.25, text: 'first words' },
      { id: 't2', text: 'no timings' },
    ];
    const view = await renderPanel(transcriptProps({ segments }));

    const withEnd = view.root.findAll(
      node => typeof node.type === 'string' && node.props.id === 'segment-t1',
    )[0];
    expect(withEnd.props['data-audio-end-time']).toBe(47.25);
    const withoutEnd = view.root.findAll(
      node => typeof node.type === 'string' && node.props.id === 'segment-t2',
    )[0];
    expect(withoutEnd.props['data-audio-end-time']).toBeUndefined();
  });

  test('the time click carries a translated action label', async () => {
    const view = await renderPanel(transcriptProps());
    const time = timeNodeByRow(view, 't1');
    expect(time.props['aria-label']).toBe(lookup('meetingDetails.player.seekToSegment'));
    expect(time.props.title).toBe(lookup('meetingDetails.player.seekToSegment'));
  });
});
