import React from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

// Active-segment highlight and follow-scroll (ticket 04, spec
// .scratch/meeting-audio-player): while the meeting audio plays, the row
// whose interval covers the playback position carries the active marker and
// the container follows it with a smooth scroll; a manual wheel/touch on the
// container pauses the follow until the next play or seek, and time ticks
// never re-render the virtualized list (spec tick rule — counted through the
// virtualizer stub's getVirtualItems, the render path of the list). Same
// seam as transcript-timestamp-seek.test.tsx: the real TranscriptPanel with
// portal/motion stand-ins and the player's injectable seams, so the whole
// player → outlet → rows chain is exercised without Tauri.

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

const originalConfigContext = { ...(await import('../../src/contexts/ConfigContext')) };
mock.module('../../src/contexts/ConfigContext', () => ({
  ...originalConfigContext,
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

// The virtualizer stub records every render path through the list
// (getVirtualItems), every follow scroll (scrollToIndex), and hands back all
// items — headless react-test-renderer gives the real one no viewport. The
// per-instance counters are reset by each test's factory.
let virtualizerCalls: { items: number; scrollToIndex: Array<[number, any]> } = {
  items: 0,
  scrollToIndex: [],
};
mock.module('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () => {
      virtualizerCalls.items += 1;
      return Array.from({ length: count }, (_, index) => ({
        index,
        start: index * 60,
        size: 60,
      }));
    },
    getTotalSize: () => count * 60,
    measureElement: () => {},
    scrollToIndex: (index: number, options?: unknown) => {
      virtualizerCalls.scrollToIndex.push([index, options]);
    },
  }),
}));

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
  // Release every load-time mock (the ticket-01 panel test's pattern): bun's
  // module registry is global, and a mock left bound leaks into later suites.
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

/** Media-element fake with the surface the hook owns (ticket 01's pattern). */
class FakeMediaElement {
  src = '';
  currentTime = 0;
  duration = NaN;
  playbackRate = 1;
  calls: string[] = [];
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

// document shim for the small-list branch's scrollIntoView (rows outside the
// virtualizer scroll through the `segment-<id>` DOM anchor).
let scrollIntoViewCalls: Array<{ id: string; options: any }> = [];

beforeEach(() => {
  // Re-applied per test: earlier suites' `afterAll` restores can rebind the
  // core module before this file's tests run (logo-doodle.test.tsx gotcha).
  mock.module('@tauri-apps/api/core', coreFake);
  invoke.mockClear();
  virtualizerCalls = { items: 0, scrollToIndex: [] };
  scrollIntoViewCalls = [];
  (globalThis as any).document = {
    getElementById: (id: string) => ({
      scrollIntoView: (options: unknown) => {
        scrollIntoViewCalls.push({ id, options });
      },
    }),
  };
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
  Reflect.deleteProperty(globalThis, 'document');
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

type TranscriptProps = React.ComponentProps<typeof TranscriptPanel>;
type SegmentData = import('../../src/types').TranscriptSegmentData;
type PlayerOverrides = import('../../src/hooks/useMeetingAudioPlayer').MeetingAudioPlayerOverrides;

const createdElements: FakeMediaElement[] = [];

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
    segments: [{ id: 't1', timestamp: 40, endTime: 50, text: 'first words' }],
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
      playbackRateStore: playerPlaybackRateStore,
    },
    ...rest,
  };
}

function segmentRows(n: number): SegmentData[] {
  return Array.from({ length: n }, (_, index) => ({
    id: `s${index}`,
    timestamp: index * 10,
    endTime: index * 10 + 5,
    text: `text s${index}`,
  }));
}

// Warm the module graph once at load (i18n, radix, the panel tree): without
// this the first test eats the whole cold-compile time and hits bun's 5s
// per-test timeout.
async function warmup() {
  let warm: ReactTestRenderer | undefined;
  await act(async () => {
    warm = create(
      <TranscriptPanel
        {...transcriptProps({ segments: [], playerInvokeImpl: async () => null })}
      />,
    );
  });
  await act(async () => warm?.unmount());
}
await warmup();

async function renderPanel(props: TranscriptProps) {
  createdElements.length = 0;
  await act(async () => {
    renderer = create(<TranscriptPanel {...props} />);
  });
  return renderer!;
}

/** The row root (`segment-<id>`) for a row id. */
function rowRoot(view: ReactTestRenderer, segmentId: string) {
  const roots = view.root.findAll(
    node => typeof node.type === 'string' && node.props.id === `segment-${segmentId}`,
  );
  expect(roots).toHaveLength(1);
  return roots[0];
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

/** The row's clickable time control (ticket 03), clicked as the seek seam. */
async function clickTime(view: ReactTestRenderer, segmentId: string) {
  const roots = rowRoot(view, segmentId).findAll(
    node =>
      typeof node.type === 'string' &&
      node.type === 'button' &&
      /^\[.+\]$/.test(node.children.join('')),
  );
  expect(roots).toHaveLength(1);
  await act(async () => {
    roots[0].props.onClick({ stopPropagation: () => {}, preventDefault: () => {} });
  });
}

function element(): FakeMediaElement {
  expect(createdElements).toHaveLength(1);
  return createdElements[0];
}

async function tick(view: ReactTestRenderer, seconds: number) {
  await act(async () => {
    element().currentTime = seconds;
    element().dispatch('timeupdate');
  });
  void view;
}

function scrollContainer(view: ReactTestRenderer) {
  const nodes = view.root.findAll(
    node => typeof node.type === 'string' && node.props.onWheel,
  );
  expect(nodes).toHaveLength(1);
  return nodes[0];
}

describe('active segment highlight', () => {
  test('the row covering the position carries the active marker and highlight class', async () => {
    const view = await renderPanel(transcriptProps());
    expect(playButton(view)).toHaveLength(1);

    // Before any position: nothing active.
    expect(rowRoot(view, 't1').props['data-audio-active']).toBeUndefined();

    // The timestamp click seeks to 40 (inside [40, 50)) and plays.
    await clickTime(view, 't1');
    expect(rowRoot(view, 't1').props['data-audio-active']).toBe('true');
    // The visible style: a distinct fill on the row's inner box.
    const highlighted = rowRoot(view, 't1').findAll(
      node =>
        typeof node.type === 'string' &&
        String(node.props.className ?? '').includes('bg-primary/15'),
    );
    expect(highlighted.length).toBeGreaterThan(0);

    // The exclusive end: at 50 the segment is over.
    await tick(view, 50);
    expect(rowRoot(view, 't1').props['data-audio-active']).toBeUndefined();
  });

  test('exactly one row is active as the position crosses segments', async () => {
    const view = await renderPanel(transcriptProps({ segments: segmentRows(12) }));
    await clickTime(view, 's0');
    expect(rowRoot(view, 's0').props['data-audio-active']).toBe('true');

    await tick(view, 3);
    await tick(view, 12);
    expect(rowRoot(view, 's1').props['data-audio-active']).toBe('true');
    expect(rowRoot(view, 's0').props['data-audio-active']).toBeUndefined();

    // A hole (5..10 of each 10s cell): nothing active.
    await tick(view, 27);
    const active = ['s0','s1','s2'].filter(
      id => rowRoot(view, id).props['data-audio-active'] === 'true',
    );
    expect(active).toEqual([]);
  });

  test('the highlight follows the actual element position at 2x (bigger deltas)', async () => {
    const view = await renderPanel(transcriptProps({ segments: segmentRows(12) }));
    await act(async () => {
      playButton(view)[0].props.onClick();
      element().playbackRate = 2;
    });

    // 2x ticks arrive with double the deltas: the highlight tracks the raw
    // published position, so it lands on the segment the element is really
    // in (24 -> s2, 44 -> s4), independent of the rate.
    await tick(view, 24);
    expect(rowRoot(view, 's2').props['data-audio-active']).toBe('true');
    await tick(view, 44);
    expect(rowRoot(view, 's4').props['data-audio-active']).toBe('true');
    expect(rowRoot(view, 's2').props['data-audio-active']).toBeUndefined();
  });

  test('the live recording page (no outlet) renders no active marker at all', async () => {
    // The outlet is only inside the meeting TranscriptPanel; without it the
    // rows never subscribe. A panel without resolved audio already covers
    // the other half: nothing is ever active.
    const view = await renderPanel(
      transcriptProps({ playerInvokeImpl: async () => null, segments: segmentRows(12) }),
    );
    const marked = view.root.findAll(
      node => typeof node.type === 'string' && node.props['data-audio-active'] === 'true',
    );
    expect(marked).toHaveLength(0);
  });
});

describe('follow scroll', () => {
  test('the virtualized branch smoothly follows the active segment', async () => {
    const view = await renderPanel(transcriptProps({ segments: segmentRows(12) }));
    await clickTime(view, 's3');
    // s3 became active; the list follows it with a smooth minimal scroll.
    expect(virtualizerCalls.scrollToIndex).toEqual([[3, { align: 'auto', behavior: 'smooth' }]]);

    await tick(view, 34); // still s3: no repeated scroll for the same segment
    expect(virtualizerCalls.scrollToIndex).toHaveLength(1);

    await tick(view, 42); // crossing into s4 scrolls once more
    expect(virtualizerCalls.scrollToIndex).toHaveLength(2);
    expect(virtualizerCalls.scrollToIndex[1][0]).toBe(4);
  });

  test('the small-list branch smoothly scrolls the row anchor into view', async () => {
    const view = await renderPanel(
      transcriptProps({ segments: [{ id: 't1', timestamp: 40, endTime: 50, text: 'hello' }] }),
    );
    await clickTime(view, 't1');
    expect(scrollIntoViewCalls).toEqual([
      { id: 'segment-t1', options: { behavior: 'smooth', block: 'nearest' } },
    ]);
  });

  test('a manual wheel scroll pauses the follow; the next play resumes it', async () => {
    const view = await renderPanel(transcriptProps({ segments: segmentRows(12) }));
    await clickTime(view, 's0');
    expect(virtualizerCalls.scrollToIndex).toHaveLength(1);

    await tick(view, 12); // s1
    expect(virtualizerCalls.scrollToIndex).toHaveLength(2);

    // The user takes over: the follow pauses, and further crossings do not
    // scroll the container (the highlight stays live — it follows the sound).
    await act(async () => {
      scrollContainer(view).props.onWheel({ deltaY: 240 });
    });
    await tick(view, 22); // s2, no scroll while paused
    await tick(view, 32); // s3, no scroll while paused
    expect(virtualizerCalls.scrollToIndex).toHaveLength(2);
    expect(rowRoot(view, 's3').props['data-audio-active']).toBe('true');

    // The panel's play button is a player activity: the follow resumes on
    // the CURRENT segment (the highlight position), not from the start.
    // The element is still playing, so the first press stops it — a pause
    // is NOT an activity and must not resume the follow. The next press
    // starts playback again: that is the spec's «следующий запуск».
    await act(async () => {
      playButton(view)[0].props.onClick();
    });
    expect(virtualizerCalls.scrollToIndex).toHaveLength(2);
    await act(async () => {
      playButton(view)[0].props.onClick();
    });
    expect(virtualizerCalls.scrollToIndex).toHaveLength(3);
    expect(virtualizerCalls.scrollToIndex[2][0]).toBe(3);
  });

  test('a touch on the container pauses the follow too', async () => {
    const view = await renderPanel(transcriptProps({ segments: segmentRows(12) }));
    await clickTime(view, 's0');
    await tick(view, 12);
    expect(virtualizerCalls.scrollToIndex).toHaveLength(2);

    await act(async () => {
      scrollContainer(view).props.onTouchStart({});
    });
    await tick(view, 22);
    expect(virtualizerCalls.scrollToIndex).toHaveLength(2);
  });

  test('a slider seek (player activity) resumes the paused follow', async () => {
    const view = await renderPanel(transcriptProps({ segments: segmentRows(12) }));
    await clickTime(view, 's0');
    await act(async () => {
      scrollContainer(view).props.onWheel({ deltaY: 240 });
    });
    await tick(view, 12);
    expect(virtualizerCalls.scrollToIndex).toHaveLength(1); // only the pre-pause click scroll

    // The panel's seek slider: onValueChange is a seek — an activity that
    // re-arms the follow and scrolls to the segment at the new position.
    const slider = view.root.findAll(node => node.props.role === 'slider')[0];
    await act(async () => {
      element().duration = 200;
      element().dispatch('loadedmetadata');
    });
    await act(async () => {
      slider.props.onValueChange([82]);
    });
    expect(virtualizerCalls.scrollToIndex).toHaveLength(2);
    expect(virtualizerCalls.scrollToIndex[1][0]).toBe(8);
    expect(rowRoot(view, 's8').props['data-audio-active']).toBe('true');
  });

  test('a scrollbar drag pauses the follow; a plain click over a row does not', async () => {
    const view = await renderPanel(transcriptProps({ segments: segmentRows(12) }));
    await clickTime(view, 's0');
    await tick(view, 12);
    expect(virtualizerCalls.scrollToIndex).toHaveLength(2);

    // Pressing a row (target is a descendant of the container) is a click,
    // not a scroll gesture: the follow stays armed (spec story 14 speaks of
    // the user scrolling the text).
    const container = scrollContainer(view);
    const rowTarget = { nodeName: 'P' };
    await act(async () => {
      container.props.onPointerDown({ target: rowTarget, currentTarget: container });
    });
    await tick(view, 22);
    expect(virtualizerCalls.scrollToIndex).toHaveLength(3);
    expect(virtualizerCalls.scrollToIndex[2][0]).toBe(2);

    // The scrollbar renders inside the container itself: a press on the
    // container is the scrollbar drag — the follow pauses there.
    await act(async () => {
      container.props.onPointerDown({ target: container, currentTarget: container });
    });
    await tick(view, 32);
    expect(virtualizerCalls.scrollToIndex).toHaveLength(3);
  });
});

describe('tick performance contract', () => {
  test('repeated timeupdates inside one segment never re-render the virtualized list', async () => {
    const view = await renderPanel(transcriptProps({ segments: segmentRows(12) }));
    await clickTime(view, 's0');

    // The list renders through the virtualizer's getVirtualItems; a tick
    // reaching the list's state would bump this counter (spec tick rule).
    await tick(view, 0.5);
    await tick(view, 1);
    await tick(view, 2);
    await tick(view, 3.25);
    await tick(view, 4.9);
    const itemsAfterCrossing = virtualizerCalls.items;
    await tick(view, 4.95);
    expect(virtualizerCalls.items).toBe(itemsAfterCrossing);

    // Sanity: the active marker really moved without renders — and a real
    // crossing does re-render the list exactly once, proving the counter is
    // sensitive (a dead stub would pass the silence check vacuously).
    await tick(view, 12);
    expect(rowRoot(view, 's1').props['data-audio-active']).toBe('true');
    expect(virtualizerCalls.items).toBe(itemsAfterCrossing + 1);
  });
});
