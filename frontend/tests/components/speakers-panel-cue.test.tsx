import React from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

// Speaker voice preview, ticket 03 (spec .scratch/speaker-voice-preview): the
// cue button in a speakers row plays the row's speaker-turn window through
// the player's published segment controls. The real `TranscriptPanel` is
// rendered with the same stub stack as `meeting-audio-player-panel.test.tsx`
// (the player reaches its seams through `playerOverrides`), in two shapes:
//
// 1. Standalone — the toolbar (SpeakersPanel) renders inside the panel's own
//    controls outlet: visibility on the null window, the toggle, the
//    one-click switch between speakers, and the Sheet-close stop, all driven
//    through the player's fake media element.
// 2. The real page — the panel inside the real `MeetingDetailsSplitView`,
//    where `usePanelToolbar` hoists the toolbar OUT of the panel subtree:
//    the cue button only reaches the player through the outlet lifted to the
//    split view (see meeting-audio-controls.tsx). A cue's clicks land on the
//    same fake element the player owns — bounded segment start, forced 1x,
//    the auto-pause at the end — and a failing play leaves the player
//    panel's inline error as the single error UI.

const Container = ({ children }: any) => <div>{children}</div>;

let sheetOnOpenChange: ((open: boolean) => void) | null = null;
const originalSheet = { ...(await import('../../src/components/ui/sheet')) };
const originalPopover = { ...(await import('../../src/components/ui/popover')) };
const originalCommand = { ...(await import('../../src/components/ui/command')) };
const originalDropdownMenu = { ...(await import('../../src/components/ui/dropdown-menu')) };
const originalTooltip = { ...(await import('../../src/components/ui/tooltip')) };
const originalSlider = { ...(await import('../../src/components/ui/slider')) };
const originalDialog = { ...(await import('../../src/components/ui/dialog')) };
const originalConfig = { ...(await import('../../src/contexts/ConfigContext')) };
const originalMotion = { ...(await import('framer-motion')) };
const originalSonner = { ...(await import('sonner')) };
const originalRecording = { ...(await import('../../src/contexts/RecordingStateContext')) };
const originalCore = { ...(await import('@tauri-apps/api/core')) };
const originalEvent = { ...(await import('@tauri-apps/api/event')) };

mock.module('../../src/components/ui/sheet', () => ({
  Sheet: ({ open, onOpenChange, children }: any) => {
    sheetOnOpenChange = onOpenChange;
    return open ? <div>{children}</div> : null;
  },
  SheetContent: Container,
  SheetHeader: Container,
  SheetFooter: Container,
  SheetTitle: Container,
  SheetDescription: Container,
  SheetClose: Container,
  SheetTrigger: Container,
  SheetPortal: Container,
  SheetOverlay: Container,
}));
mock.module('../../src/components/ui/popover', () => ({
  Popover: Container,
  PopoverTrigger: Container,
  PopoverContent: Container,
  PopoverAnchor: Container,
}));
mock.module('../../src/components/ui/command', () => ({
  Command: Container,
  CommandInput: ({ value, onValueChange, placeholder }: any) => (
    <input value={value} placeholder={placeholder} onChange={(e: any) => onValueChange?.(e.target.value)} />
  ),
  CommandList: Container,
  CommandEmpty: Container,
  CommandGroup: Container,
  CommandItem: ({ children, onSelect, disabled, className }: any) => (
    <button type="button" disabled={disabled} aria-disabled={disabled || undefined} className={className} onClick={() => { if (!disabled) onSelect?.(); }}>
      {children}
    </button>
  ),
  CommandSeparator: Container,
  CommandShortcut: Container,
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
mock.module('../../src/components/ui/tooltip', () => ({
  Tooltip: Container,
  TooltipTrigger: Container,
  TooltipContent: Container,
  TooltipProvider: Container,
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
// Radix Slider measures its track through DOM refs (absent under
// react-test-renderer); keep the Root's props contract, as the player-panel
// test does.
mock.module('../../src/components/ui/slider', () => ({
  Slider: ({ value, max, step, disabled, 'aria-label': ariaLabel, onValueChange, onValueCommit, className }: any) => (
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
mock.module('../../src/contexts/ConfigContext', () => ({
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
mock.module('sonner', () => ({
  toast: Object.assign(() => {}, { success: () => {}, error: () => {}, info: () => {}, warning: () => {} }),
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

const invoke = mock(async (command: string): Promise<unknown> => {
  if (command === 'api_get_meeting_speakers') return speakers;
  if (command === 'api_get_speaker_names') return [];
  if (command === 'get_meeting_audio_path_command') return null;
  throw new Error(`Unexpected command: ${command}`);
});
const coreFake = () => ({
  ...originalCore,
  invoke,
  convertFileSrc: (path: string) => `asset://localhost${path}`,
});
mock.module('@tauri-apps/api/core', coreFake);
mock.module('@tauri-apps/api/event', () => ({
  ...originalEvent,
  listen: async () => () => {},
  emit: async () => {},
}));

afterAll(() => {
  mock.module('../../src/components/ui/sheet', () => originalSheet);
  mock.module('../../src/components/ui/popover', () => originalPopover);
  mock.module('../../src/components/ui/command', () => originalCommand);
  mock.module('../../src/components/ui/dropdown-menu', () => originalDropdownMenu);
  mock.module('../../src/components/ui/tooltip', () => originalTooltip);
  mock.module('../../src/components/ui/dialog', () => originalDialog);
  mock.module('../../src/components/ui/slider', () => originalSlider);
  mock.module('../../src/contexts/ConfigContext', () => originalConfig);
  mock.module('framer-motion', () => originalMotion);
  mock.module('sonner', () => originalSonner);
  mock.module('../../src/contexts/RecordingStateContext', () => originalRecording);
  mock.module('@tauri-apps/api/core', () => originalCore);
  mock.module('@tauri-apps/api/event', () => originalEvent);
});

type MeetingSpeaker = import('../../src/types').MeetingSpeaker;

/** The panel's speakers, as `api_get_meeting_speakers` returns them. */
let speakers: MeetingSpeaker[] = [];

function speakerRow(overrides: Partial<MeetingSpeaker> = {}): MeetingSpeaker {
  return {
    label: 'speaker_0',
    speaker_name: null,
    segment_count: 2,
    first_start_time: 0,
    preview_start: 30,
    preview_end: 37,
    ...overrides,
  };
}

const { MeetingDetailsSplitView } = await import('../../src/components/MeetingDetails/MeetingDetailsSplitView');
const { MeetingAudioPlaybackRateStore } = await import('../../src/lib/meeting-audio-playback-rate');
const { default: i18n } = await import('../../src/i18n');
const en = (await import('../../src/i18n/locales/en/translation.json')).default;

await i18n.changeLanguage('en');

function lookup(key: string, options?: Record<string, unknown>): string {
  const value = key.split('.').reduce((acc: any, part) => acc?.[part], en);
  if (typeof value !== 'string') throw new Error(`catalog key ${key} is missing`);
  return value.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(options?.[name] ?? ''));
}

const PLAY_LABEL = (speaker: string) => lookup('speakers.cue.play', { speaker });
const STOP_LABEL = (speaker: string) => lookup('speakers.cue.stop', { speaker });

/** Media-element fake with the minimal surface the hook owns (the player
 *  tests' FakeMediaElement, same contract). */
class FakeMediaElement {
  src = '';
  playbackRate = 0;
  calls: string[] = [];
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

const createdElements: FakeMediaElement[] = [];

let renderer: ReactTestRenderer | undefined;

beforeEach(() => {
  // Re-applied per test: earlier suites' afterAll restores can rebind core
  // before this file's tests run (the logo-doodle gotcha).
  mock.module('@tauri-apps/api/core', coreFake);
  (globalThis as any).window = {
    __TAURI_INTERNALS__: { invoke },
    dispatchEvent: () => true,
    matchMedia: () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }),
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  // Radix Tabs schedules its mount animation through rAF (the player-panel
  // test's shim): run it synchronously.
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
  invoke.mockClear();
  createdElements.length = 0;
  speakers = [];
  sheetOnOpenChange = null;
});

afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
  Reflect.deleteProperty(globalThis, 'window');
  Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
});

/** The cue button's host `<button>` for one speaker row. */
function cueButton(view: ReactTestRenderer, label: string) {
  return view.root.findAll(
    (node) =>
      typeof node.type === 'string' &&
      node.type === 'button' &&
      node.props?.['data-testid'] === `speaker-cue-${label}`,
  );
}

async function clickButton(node: any) {
  await act(async () => node.props.onClick());
}

/** Concatenated text of a mounted test-instance subtree. */
function instanceText(node: any): string {
  return (node.children ?? [])
    .map((child: any) => (typeof child === 'string' ? child : instanceText(child)))
    .join('');
}

function playerProps(overrides: { playRejects?: boolean; audioPath?: string | null } = {}) {
  const { playRejects, audioPath = '/meetings/a/audio.mp4' } = overrides;
  return {
    transcripts: [],
    onCopyTranscript: () => {},
    onExportTranscript: () => {},
    onOpenMeetingFolder: async () => {},
    isRecording: false,
    meetingId: 'meeting-a',
    meetingFolderPath: '/meetings/a',
    usePagination: true,
    segments: [{ id: 't1', timestamp: 30, endTime: 37, text: 'first words' }],
    playerOverrides: {
      invokeImpl: async (command: string) =>
        command === 'get_meeting_audio_path_command' ? audioPath : null,
      createMediaElement: () => {
        const element = new FakeMediaElement();
        if (playRejects) element.playRejects = true;
        createdElements.push(element);
        return element as any;
      },
      playbackRateStore: new MeetingAudioPlaybackRateStore(),
    },
  };
}

// `TranscriptPanel` is imported only when the first test runs, never at file
// load: a load-time import would evaluate the transcript-view chain before
// `transcript-active-segment.test.tsx` registers its `@tanstack/react-virtual`
// stub, binding the shared module to the real virtualizer (bun's global
// mock.module registry, the cross-file gotcha the docs record).
let transcriptPanelPromise: Promise<any> | null = null;
function loadTranscriptPanel() {
  transcriptPanelPromise ??= import('../../src/components/MeetingDetails/TranscriptPanel');
  return transcriptPanelPromise;
}

async function renderStandalonePanel() {
  const { TranscriptPanel } = await loadTranscriptPanel();
  await act(async () => {
    renderer = create(<TranscriptPanel {...(playerProps() as any)} />);
  });
  return renderer!;
}

async function renderSplitView() {
  const { TranscriptPanel } = await loadTranscriptPanel();
  await act(async () => {
    renderer = create(
      <MeetingDetailsSplitView
        activeTab="transcript"
        onTabChange={() => {}}
        transcript={<TranscriptPanel {...(playerProps() as any)} />}
        summary={<div />}
      />,
    );
  });
  return renderer!;
}

async function openSpeakersSheet(view: ReactTestRenderer) {
  const trigger = view.root.find(
    (node) => node.type === 'button' && node.props.title === lookup('speakers.title'),
  );
  await act(async () => trigger.props.onClick());
}

async function element(): Promise<FakeMediaElement> {
  expect(createdElements).toHaveLength(1);
  return createdElements[0];
}

// Warm the module graph once (i18n, the panel tree): without this the first
// test eats the whole cold-compile time and hits bun's 5s timeout. Runs at
// load, so it sets up the same minimal globals `beforeEach` provides.
{
  let warm: ReactTestRenderer | undefined;
  const { TranscriptPanel } = await loadTranscriptPanel();
  (globalThis as any).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }),
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: (callback: () => void) => {
      callback();
      return 0;
    },
  });
  await act(async () => {
    warm = create(<TranscriptPanel {...(playerProps() as any)} />);
  });
  await act(async () => warm?.unmount());
  Reflect.deleteProperty(globalThis, 'window');
  Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
}

describe('speakers panel cue button (standalone transcript panel)', () => {
  test('the button is hidden when the row has no preview window', async () => {
    speakers = [speakerRow({ preview_start: null, preview_end: null }), speakerRow({ label: 'speaker_1' })];
    const view = await renderStandalonePanel();
    await openSpeakersSheet(view);

    expect(cueButton(renderer!, 'speaker_0')).toHaveLength(0);
    expect(cueButton(renderer!, 'speaker_1')).toHaveLength(1);
    // The rest of the row is unchanged: label and segment count stay.
    const row = renderer!.root.find((n) => n.props?.['data-testid'] === 'speaker-row-speaker_0');
    expect(instanceText(row)).toContain('Speaker 1');
  });

  test('the cue button is unavailable without published controls (no player mounted)', async () => {
    speakers = [speakerRow()];
    // The live-recording gate keeps `MeetingAudioPlayerPanel` unmounted, so
    // nothing publishes controls — the same shape the live page has. The
    // button stays visible (the window exists) but disabled and inert.
    const { TranscriptPanel } = await loadTranscriptPanel();
    await act(async () => {
      renderer = create(<TranscriptPanel {...(playerProps() as any)} isRecording />);
    });
    await openSpeakersSheet(renderer!);

    const [button] = cueButton(renderer!, 'speaker_0');
    expect(button.props.disabled).toBe(true);
    // An inert click keeps the idle play label (no crash, no state change).
    await clickButton(button);
    const [after] = cueButton(renderer!, 'speaker_0');
    expect(after.props['aria-label']).toBe(PLAY_LABEL('Speaker 1'));
    expect(createdElements).toHaveLength(0);
  });

  test('the cue button is a play/stop toggle driven by the player', async () => {
    speakers = [speakerRow({ preview_start: 30, preview_end: 37 })];
    const view = await renderStandalonePanel();
    await openSpeakersSheet(view);

    const [button] = cueButton(view, 'speaker_0');
    // aria-label and title come from the same string (the panel's button convention).
    expect(button.props['aria-label']).toBe(PLAY_LABEL('Speaker 1'));
    expect(button.props.title).toBe(PLAY_LABEL('Speaker 1'));
    expect(button.props['aria-pressed']).toBe(false);
    expect(button.props.disabled).toBeFalsy();

    // Press → segment playback on the player element: bounded seek + 1x + play.
    await clickButton(button);
    const media = await element();
    expect(media.currentTime).toBe(30);
    expect(media.playbackRate).toBe(1);
    expect(media.calls.slice(-2)).toEqual(['pause', 'play']);
    const [playing] = cueButton(renderer!, 'speaker_0');
    expect(playing.props['aria-label']).toBe(STOP_LABEL('Speaker 1'));
    expect(playing.props.title).toBe(STOP_LABEL('Speaker 1'));
    expect(playing.props['aria-pressed']).toBe(true);

    // Press again on the same row → stop: pause + leave segment mode. A
    // later regular play must run without the boundary: the tick that would
    // hit the old end no longer pauses (hook ticket 02's stop door).
    await clickButton(playing);
    expect(media.calls.at(-1)).toBe('pause');
    const [idle] = cueButton(renderer!, 'speaker_0');
    expect(idle.props['aria-label']).toBe(PLAY_LABEL('Speaker 1'));
    media.currentTime = 36.5; // still inside the old window
    await act(async () => media.dispatch('timeupdate'));
    expect(media.calls.at(-1)).toBe('pause'); // not a boundary re-pause…
    media.currentTime = 45;
    await act(async () => media.dispatch('timeupdate'));
    expect(media.calls.at(-1)).toBe('pause'); // …and past it too: no extra pause
  });

  test('pressing another speaker switches the cue in one click', async () => {
    speakers = [
      speakerRow({ label: 'speaker_0', preview_start: 30, preview_end: 37 }),
      speakerRow({ label: 'speaker_1', preview_start: 60, preview_end: 70 }),
    ];
    const view = await renderStandalonePanel();
    await openSpeakersSheet(view);

    await clickButton(cueButton(view, 'speaker_0')[0]);
    const media = await element();
    expect(media.currentTime).toBe(30);

    // One click on the other row: straight to the new window, playing.
    await clickButton(cueButton(renderer!, 'speaker_1')[0]);
    expect(media.currentTime).toBe(60);
    expect(media.playbackRate).toBe(1);

    // Exactly one cue shows the playing state.
    const [a] = cueButton(renderer!, 'speaker_0');
    const [b] = cueButton(renderer!, 'speaker_1');
    expect(a.props['aria-label']).toBe(PLAY_LABEL('Speaker 1'));
    expect(a.props['aria-pressed']).toBe(false);
    expect(b.props['aria-label']).toBe(STOP_LABEL('Speaker 2'));
    expect(b.props['aria-pressed']).toBe(true);
  });

  test('a cue click without an audio file shows the player panel inline error and the button returns to idle', async () => {
    // Spec «Условия показа» / story 19 (`.scratch/speaker-voice-preview`):
    // missing audio is NOT a separate gate — the button stays enabled and the
    // click takes the same door a regular play attempt takes when the file is
    // gone: the player panel's single inline error, and the button back in
    // its idle play state.
    speakers = [speakerRow()];
    const { TranscriptPanel } = await loadTranscriptPanel();
    await act(async () => {
      renderer = create(
        <TranscriptPanel {...(playerProps({ audioPath: null }) as any)} />,
      );
    });
    await openSpeakersSheet(renderer!);

    const [button] = cueButton(renderer!, 'speaker_0');
    expect(button.props.disabled).toBeFalsy();

    await clickButton(button);
    // The single error UI is the player panel's inline message + retry…
    const errorPanels = renderer!.root.findAll(
      (node) =>
        typeof node.type === 'string' &&
        node.props['data-audio-player-panel'] === 'true' &&
        instanceText(node).includes(lookup('meetingDetails.player.error')),
    );
    expect(errorPanels).toHaveLength(1);
    // …the cue button is back in its idle play state…
    const [idle] = cueButton(renderer!, 'speaker_0');
    expect(idle.props['aria-label']).toBe(PLAY_LABEL('Speaker 1'));
    expect(idle.props['aria-pressed']).toBe(false);
    // …no media element was ever created, and the sheet grows no second
    // error UI of its own.
    expect(createdElements).toHaveLength(0);
    const sheetErrors = renderer!.root.findAll(
      (node) => typeof node.type === 'string' && typeof node.props.className === 'string'
        && node.props.className.includes('text-destructive'),
    );
    expect(sheetErrors).toHaveLength(0);
  });

  test('closing the sheet stops the cue and leaves segment mode', async () => {
    speakers = [speakerRow()];
    const view = await renderStandalonePanel();
    await openSpeakersSheet(view);

    await clickButton(cueButton(view, 'speaker_0')[0]);
    const media = await element();
    expect(media.calls.at(-1)).toBe('play');

    // Escape / outside-click / Cancel all route through the Sheet's onOpenChange.
    expect(sheetOnOpenChange).not.toBeNull();
    await act(async () => sheetOnOpenChange!(false));
    expect(media.calls.at(-1)).toBe('pause');
    // Segment mode left: crossing the old end no longer pauses again.
    const pausesBefore = media.calls.filter((c) => c === 'pause').length;
    media.currentTime = 45;
    await act(async () => media.dispatch('timeupdate'));
    expect(media.calls.filter((c) => c === 'pause')).toHaveLength(pausesBefore);
  });

  test('closing the sheet without an armed cue does not pause regular playback', async () => {
    speakers = [speakerRow()];
    const view = await renderStandalonePanel();
    await openSpeakersSheet(view);

    // Regular play through the player panel's own button.
    const playButtons = view.root.findAll(
      (node) =>
        typeof node.type === 'string' &&
        node.type === 'button' &&
        node.props['aria-label'] === lookup('meetingDetails.player.play'),
    );
    expect(playButtons).toHaveLength(1);
    await clickButton(playButtons[0]);
    const media = await element();
    const plays = media.calls.filter((c) => c === 'play').length;
    expect(plays).toBeGreaterThan(0);

    // Nothing was cued: closing the panel must not steal that playback.
    await act(async () => sheetOnOpenChange!(false));
    expect(media.calls.filter((c) => c === 'play')).toHaveLength(plays);
    expect(media.calls.at(-1)).not.toBe('pause');
  });
});

// ---------------------------------------------------------------------------
// Real-page wiring: the toolbar (SpeakersPanel) is hoisted out of the panel
// subtree into the split view's bar, so the cue only works through the
// outlet lifted to MeetingDetailsSplitView.
// ---------------------------------------------------------------------------

describe('speakers panel cue on the real split-view page (hoisted toolbar)', () => {
  test('the hoisted cue button drives the player element: bounded start, forced 1x, auto-pause', async () => {
    speakers = [speakerRow({ preview_start: 30, preview_end: 37 })];
    const view = await renderSplitView();
    await openSpeakersSheet(view);

    // The button reaches the published controls despite the toolbar hoisting
    // (without the lifted outlet this would be disabled and inert).
    const [button] = cueButton(renderer!, 'speaker_0');
    expect(button.props.disabled).toBeFalsy();
    expect(button.props['aria-label']).toBe(PLAY_LABEL('Speaker 1'));

    await clickButton(button);
    const media = await element();
    expect(media.currentTime).toBe(30);
    expect(media.playbackRate).toBe(1);
    expect(media.calls.slice(-2)).toEqual(['pause', 'play']);
    const [playing] = cueButton(renderer!, 'speaker_0');
    expect(playing.props['aria-label']).toBe(STOP_LABEL('Speaker 1'));

    // The tick that reaches the end auto-pauses (hook ticket 02) and the
    // button returns to idle.
    media.currentTime = 37;
    await act(async () => media.dispatch('timeupdate'));
    expect(media.calls.at(-1)).toBe('pause');
    const [idle] = cueButton(renderer!, 'speaker_0');
    expect(idle.props['aria-label']).toBe(PLAY_LABEL('Speaker 1'));
  });

  test('a rejected play leaves the player panel error as the single error UI and the button idle', async () => {
    speakers = [speakerRow()];
    const { TranscriptPanel } = await loadTranscriptPanel();
    await act(async () => {
      renderer = create(
        <MeetingDetailsSplitView
          activeTab="transcript"
          onTabChange={() => {}}
          transcript={
            <TranscriptPanel
              {...(playerProps({ playRejects: true }) as any)}
            />
          }
          summary={<div />}
        />,
      );
    });
    await openSpeakersSheet(renderer!);

    await clickButton(cueButton(renderer!, 'speaker_0')[0]);
    // The failed play flips the hook to its inline error (player ticket 06)…
    const errorPanels = renderer!.root.findAll(
      (node) =>
        typeof node.type === 'string' &&
        node.props['data-audio-player-panel'] === 'true' &&
        instanceText(node).includes(lookup('meetingDetails.player.error')),
    );
    expect(errorPanels).toHaveLength(1);
    // …the cue button returns to its idle play state…
    const [button] = cueButton(renderer!, 'speaker_0');
    expect(button.props['aria-label']).toBe(PLAY_LABEL('Speaker 1'));
    expect(button.props['aria-pressed']).toBe(false);
    // …and the speakers sheet grows no error UI of its own.
    const sheetErrors = renderer!.root.findAll(
      (node) => typeof node.type === 'string' && typeof node.props.className === 'string'
        && node.props.className.includes('text-destructive'),
    );
    expect(sheetErrors).toHaveLength(0);
  });
});
