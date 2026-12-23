import React from 'react';
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

// The Speakers panel lives inside a Radix Sheet / Popover / Command stack. None
// of those render without a DOM, so the app wrappers are replaced with plain
// containers. The Sheet keeps its real `open`/`onOpenChange` contract; the last
// handler is captured so a test can trigger Escape / outside-click dismissal.
const Container = ({ children }: any) => <div>{children}</div>;

let sheetOnOpenChange: ((open: boolean) => void) | null = null;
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
const originalSheet = { ...(await import('../../src/components/ui/sheet')) };
afterAll(() => {
  mock.module('../../src/components/ui/sheet', () => originalSheet);
});

// Popover content stays mounted so the picker list is observable; the component
// under test still owns all the ordering / filtering logic.
mock.module('../../src/components/ui/popover', () => ({
  Popover: Container,
  PopoverTrigger: Container,
  PopoverContent: Container,
  PopoverAnchor: Container,
}));
const originalPopover = { ...(await import('../../src/components/ui/popover')) };
afterAll(() => {
  mock.module('../../src/components/ui/popover', () => originalPopover);
});

mock.module('../../src/components/ui/command', () => ({
  Command: Container,
  CommandInput: ({ value, onValueChange, placeholder }: any) => (
    <input
      value={value}
      placeholder={placeholder}
      onChange={(event) => onValueChange?.(event.target.value)}
    />
  ),
  CommandList: Container,
  CommandEmpty: Container,
  CommandGroup: Container,
  // Mirrors cmdk: a disabled item is not clickable and never fires `onSelect`
  // (cmdk drops the click handler and marks the node aria-disabled).
  CommandItem: ({ children, onSelect, disabled, className }: any) => (
    <button
      type="button"
      disabled={disabled}
      aria-disabled={disabled || undefined}
      className={className}
      onClick={() => {
        if (disabled) return;
        onSelect?.();
      }}
    >
      {children}
    </button>
  ),
  CommandSeparator: Container,
  CommandShortcut: Container,
}));
const originalCommand = { ...(await import('../../src/components/ui/command')) };
afterAll(() => {
  mock.module('../../src/components/ui/command', () => originalCommand);
});

mock.module('../../src/contexts/ConfigContext', () => ({
  useConfig: () => ({
    selectedLanguage: 'auto',
    transcriptModelConfig: { provider: 'whisper', model: 'large-v3' },
  }),
}));
const originalConfig = { ...(await import('../../src/contexts/ConfigContext')) };
afterAll(() => {
  mock.module('../../src/contexts/ConfigContext', () => originalConfig);
});

// The transcript button group's Export dropdown is Radix-based and needs a
// DOM; the group renders here only as the Speakers button's host, so the menu
// wrappers become plain containers.
mock.module('../../src/components/ui/dropdown-menu', () => ({
  DropdownMenu: Container,
  DropdownMenuTrigger: Container,
  DropdownMenuContent: Container,
  DropdownMenuItem: Container,
}));
const originalDropdownMenu = { ...await import('../../src/components/ui/dropdown-menu') };
afterAll(() => {
  mock.module('../../src/components/ui/dropdown-menu', () => originalDropdownMenu);
});

// Variadic so a test can read the message off `notify.mock.calls` (e.g. the
// closed-panel save-failure toast) without losing the shared single-mock shape.
const notify = mock((..._args: unknown[]) => {});
mock.module('sonner', () => ({
  toast: { info: notify, error: notify, success: notify, warning: notify },
}));
const originalToast = { ...(await import('sonner')) };
afterAll(() => {
  mock.module('sonner', () => originalToast);
});

type MeetingSpeaker = import('../../src/types').MeetingSpeaker;
const { personNameKey } = await import('../../src/lib/person-sort');

let speakers: MeetingSpeaker[] = [];
/** The whole people directory, as the command returns it (unordered). */
let directory: string[] = [];
let directoryError: string | null = null;
let assignError: string | null = null;
/**
 * When set, the assign command stops resolving and its waiters are collected
 * instead, so a test can observe the panel while a save is genuinely in flight
 * and decide when it settles.
 */
let holdAssignments = false;
const assignWaiters: Array<{
  assignments: Array<{ label: string; name: string | null }>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}> = [];

/** Resolves the `index`-th held assignment (the newest by default) and lets
 * the panel process what its settlement triggers. */
async function releaseAssignment(index = assignWaiters.length - 1) {
  const waiter = assignWaiters[index];
  await act(async () => {
    waiter.resolve(applyAssignments(waiter.assignments));
  });
}

/** Rejects the `index`-th held assignment (the newest by default) and lets
 * the panel process what its rejection triggers. */
async function rejectAssignment(index = assignWaiters.length - 1, error: string) {
  const waiter = assignWaiters[index];
  await act(async () => {
    waiter.reject(error);
  });
}

// --- Diarization seams, injected so no Tauri module mocks are needed here ---
type DiarizationResult = import('../../src/lib/diarization').DiarizationResult;
type AudioCppModelInfo = import('../../src/lib/audiocpp').AudioCppModelInfo;

function diarizationResult(
  status: DiarizationResult['status'],
  overrides: Partial<DiarizationResult> = {},
): DiarizationResult {
  return {
    meeting_id: 'meeting-a',
    status,
    labeled_segments: status === 'ran' ? 2 : 0,
    total_segments: 2,
    speakers_available: status === 'ran',
    error: status === 'failed' ? 'engine exploded' : null,
    ...overrides,
  };
}

function diarizationModel(overrides: Partial<AudioCppModelInfo> = {}): AudioCppModelInfo {
  return {
    name: 'nemotron-3-diarization-bf16',
    display_name: 'Nemotron-3 Diarization',
    family: 'nemotron_3_diar',
    task: 'diar',
    quantization: 'BF16',
    filename: 'nemotron-3-diarization-bf16.gguf',
    path: '/models/audiocpp/nemotron-3-diarization-bf16.gguf',
    size_mb: 190,
    size_bytes: 198_720_928,
    description: 'Speaker diarization',
    status: 'Available',
    ...overrides,
  };
}

let diarizationStep: () => Promise<DiarizationResult> = async () => diarizationResult('ran');
const diarizeMeeting = mock(async (_meetingId: string) => diarizationStep());
const diarizationClient = { diarizeMeeting };
let availableModels: AudioCppModelInfo[] = [];
let modelListError: string | null = null;
const getAvailableModels = mock(async () => {
  if (modelListError) throw new Error(modelListError);
  return availableModels;
});
const modelClient = { getAvailableModels };

/**
 * A faithful double of the backend's batch command: applies the assignments to
 * the stored rows, rejects a person two rows would hold (the resulting-state
 * check, in the backend's own wording), and answers with the refreshed panel —
 * the real command's documented contract. A `let` binding so one test can wrap
 * it with the backend's find-or-create (registering a saved new name in the
 * directory) and restore the plain double afterwards.
 */
let applyAssignments = (
  assignments: Array<{ label: string; name: string | null }>,
): MeetingSpeaker[] => {
  const desired = new Map(speakers.map((row) => [row.label, row.speaker_name]));
  for (const assignment of assignments) {
    desired.set(assignment.label, assignment.name);
  }
  const holders = new Map<string, string>();
  for (const row of speakers) {
    const name = desired.get(row.label);
    const folded = name ? personNameKey(name) : '';
    if (!folded) continue;
    const owner = holders.get(folded);
    if (owner !== undefined && owner !== row.label) {
      const display = /^speaker_(\d+)$/.exec(owner);
      throw `this person is already assigned to ${
        display ? `Speaker ${Number(display[1]) + 1}` : owner
      }`;
    }
    holders.set(folded, row.label);
  }
  speakers = speakers.map((row) =>
    desired.has(row.label) ? { ...row, speaker_name: desired.get(row.label) ?? null } : row,
  );
  return speakers;
}

function assignmentBatch(args?: Record<string, unknown>) {
  return (args?.assignments ?? []) as Array<{ label: string; name: string | null }>;
}

const invoke = mock(async (command: string, args?: Record<string, unknown>): Promise<unknown> => {
  if (command === 'api_get_meeting_speakers') return speakers;
  if (command === 'api_get_speaker_names') {
    if (directoryError) throw directoryError;
    return directory;
  }
  if (command === 'api_assign_meeting_speakers') {
    if (holdAssignments) {
      const assignments = assignmentBatch(args);
      return new Promise((resolve, reject) =>
        assignWaiters.push({ assignments, resolve, reject }),
      );
    }
    if (assignError) throw assignError;
    return applyAssignments(assignmentBatch(args));
  }
  throw new Error(`Unexpected command: ${command}`);
});
// Keep the real exports (`transformCallback`, …) that other modules pull in;
// only `invoke` is replaced.
const originalCore = { ...(await import('@tauri-apps/api/core')) };
afterAll(() => {
  mock.module('@tauri-apps/api/core', () => originalCore);
});
const coreMock = () => ({ ...originalCore, invoke });

mock.module('@tauri-apps/api/core', coreMock);

const { TranscriptButtonGroup } = await import(
  '../../src/components/MeetingDetails/TranscriptButtonGroup'
);
const { SpeakersPanel } = await import(
  '../../src/components/MeetingDetails/SpeakersPanel'
);

let renderer: ReactTestRenderer | undefined;

beforeEach(() => {
  mock.module('@tauri-apps/api/core', coreMock);
  (globalThis as any).window = {
    __TAURI_INTERNALS__: { invoke },
    dispatchEvent: () => true,
  };
  invoke.mockClear();
  notify.mockClear();
  onRefetchTranscripts.mockClear();
  diarizeMeeting.mockClear();
  getAvailableModels.mockClear();
  diarizationStep = async () => diarizationResult('ran');
  availableModels = [];
  modelListError = null;
  sheetOnOpenChange = null;
  assignError = null;
  directoryError = null;
  holdAssignments = false;
  assignWaiters.length = 0;
  speakers = [];
  directory = [];
});

afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
});

const onRefetchTranscripts = mock(async () => {});

async function render() {
  await act(async () => {
    renderer = create(
      <TranscriptButtonGroup
        transcriptCount={0}
        onCopyTranscript={() => {}}
        onExportTranscript={() => {}}
        meetingId="meeting-a"
        meetingFolderPath="/tmp/meeting-a"
        onRefetchTranscripts={onRefetchTranscripts}
        diarizationClient={diarizationClient}
        diarizationModelClient={modelClient}
      />
    );
  });
  return renderer!;
}

/** Renders the panel itself so the diarization seams can be injected. */
async function renderPanel() {
  await act(async () => {
    renderer = create(
      <SpeakersPanel
        open
        onOpenChange={() => {}}
        meetingId="meeting-a"
        onRefetchTranscripts={onRefetchTranscripts}
        diarizationClient={diarizationClient}
        modelClient={modelClient}
      />
    );
  });
  return renderer!;
}

function nodeText(node: any): string {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (node?.children) return node.children.map(nodeText).join('');
  return '';
}

function text(instance: ReactTestRenderer): string {
  return nodeText(instance.toJSON());
}

/** Concatenated text of a mounted test instance subtree. */
function instanceText(node: any): string {
  return (node.children ?? [])
    .map((child: any) => (typeof child === 'string' ? child : instanceText(child)))
    .join('');
}

/** Clicks the first button whose subtree text contains `label`. Accepts the
 * renderer itself or any nested test instance (a row). */
async function clickIn(node: any, label: string) {
  const scoped = typeof node.findAll === 'function' ? node : node.root;
  const button = scoped.find(
    (n: any) => n.type === 'button' && instanceText(n).includes(label)
  );
  await act(async () => button.props.onClick());
}

async function clickButton(instance: any, label: string) {
  await clickIn(instance, label);
}

/** Clicks one of a row's picker options (never its trigger, which may carry
 * the same text once the row already shows that name). */
async function clickOption(instance: ReactTestRenderer, label: string, option: string) {
  const buttons = speakerRow(instance, label)
    .findAll((n: any) => n.type === 'button')
    .slice(1);
  const button = buttons.find((n: any) => instanceText(n).includes(option));
  if (!button) throw new Error(`picker option "${option}" not found on ${label}`);
  await act(async () => button.props.onClick());
}

async function openPanel(instance: ReactTestRenderer) {
  const button = instance.root.find(
    (n) => n.type === 'button' && n.props.title === 'Speakers'
  );
  await act(async () => button.props.onClick());
}

function speakerRow(instance: ReactTestRenderer, label: string) {
  return instance.root.find(
    (n) => n.props?.['data-testid'] === `speaker-row-${label}`
  );
}

/** A row's picker trigger: the first button of the row, showing the current name. */
function pickerTrigger(instance: ReactTestRenderer, label: string) {
  return speakerRow(instance, label).findAll((n: any) => n.type === 'button')[0];
}

async function typeName(instance: ReactTestRenderer, label: string, value: string) {
  const input = speakerRow(instance, label).find((n: any) => n.type === 'input');
  await act(async () => input.props.onChange({ target: { value } }));
}

function assignCalls() {
  return invoke.mock.calls.filter(([command]) => command === 'api_assign_meeting_speakers');
}

function directoryCalls() {
  return invoke.mock.calls.filter(([command]) => command === 'api_get_speaker_names');
}

interface PickerOption {
  /** The option's own label, without the "which speaker holds it" hint. */
  text: string;
  /** The speaker that currently holds this name, when another row does. */
  owner: string | null;
  /** cmdk marks a disabled item aria-disabled and drops its select handler. */
  disabled: boolean;
  className: string | undefined;
}

/**
 * The options of one row's name picker, in render order. The first button of a
 * row is the picker trigger; the rest are the "No name", "Create" and
 * directory entries.
 */
function pickerOptionEntries(
  instance: ReactTestRenderer,
  label: string,
): PickerOption[] {
  return speakerRow(instance, label)
    .findAll((n: any) => n.type === 'button')
    .slice(1)
    .map((button: any) => {
      const spans = button.findAll((n: any) => n.type === 'span');
      const owner = spans.find(
        (span: any) => span.props?.['data-testid'] === 'name-owner',
      );
      return {
        text: spans[0] ? instanceText(spans[0]) : instanceText(button),
        owner: owner ? instanceText(owner) : null,
        disabled:
          Boolean(button.props.disabled) ||
          button.props['aria-disabled'] === true ||
          button.props['aria-disabled'] === 'true',
        className: button.props.className,
      };
    });
}

/** The option labels of one row's name picker, in render order. */
function pickerOptions(instance: ReactTestRenderer, label: string): string[] {
  return pickerOptionEntries(instance, label).map((option) => option.text);
}

test('rows show the Speaker N placeholder, segment count and current name', async () => {
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: null,
      segment_count: 12,
      first_start_time: 0,
    },
    {
      label: 'speaker_1',
      speaker_name: 'Maria',
      segment_count: 1,
      first_start_time: 30,
    },
  ];

  const instance = await render();
  await openPanel(instance);
  const rendered = text(instance);

  expect(rendered).toContain('Speaker 1');
  expect(rendered).toContain('Speaker 2');
  expect(rendered).toContain('12 segments');
  expect(rendered).toContain('1 segment');
  expect(rendered).toContain('Maria');
});

test('picking an existing directory name saves it immediately, without a commit step', async () => {
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: null,
      segment_count: 3,
      first_start_time: 0,
    },
  ];
  directory = ['Alex'];

  const instance = await render();
  await openPanel(instance);

  await typeName(instance, 'speaker_0', 'al');
  await clickButton(speakerRow(instance, 'speaker_0'), 'Alex');

  // The selection alone is the save: exactly one batch for that row.
  expect(assignCalls()).toEqual([
    [
      'api_assign_meeting_speakers',
      { meetingId: 'meeting-a', assignments: [{ label: 'speaker_0', name: 'Alex' }] },
    ],
  ]);
  // The value staying in the row's selector is the confirmation — no success toast.
  expect(instanceText(pickerTrigger(instance, 'speaker_0'))).toContain('Alex');
  expect(notify).not.toHaveBeenCalled();
  // The transcript behind the panel refreshes so the chips show the new name.
  expect(onRefetchTranscripts).toHaveBeenCalled();
  // The panel is not a commit dialog: a saved change never closes it.
  expect(speakerRow(instance, 'speaker_0')).toBeDefined();
});

test('a selection saves only its own row, leaving untouched rows unsent', async () => {
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: 'Alex',
      segment_count: 3,
      first_start_time: 0,
    },
    {
      label: 'speaker_1',
      speaker_name: null,
      segment_count: 2,
      first_start_time: 40,
    },
  ];
  directory = ['Alex', 'Maria'];

  const instance = await render();
  await openPanel(instance);
  await clickButton(speakerRow(instance, 'speaker_1'), 'Maria');

  expect(assignCalls()).toEqual([
    [
      'api_assign_meeting_speakers',
      { meetingId: 'meeting-a', assignments: [{ label: 'speaker_1', name: 'Maria' }] },
    ],
  ]);
});

test('typing a new name offers Create and saves that name on choice', async () => {
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: null,
      segment_count: 2,
      first_start_time: 0,
    },
  ];
  directory = [];

  const instance = await render();
  await openPanel(instance);

  await typeName(instance, 'speaker_0', 'Мария');
  expect(text(instance)).toContain('Create „Мария“');

  await clickButton(speakerRow(instance, 'speaker_0'), 'Create „Мария“');

  expect(assignCalls()).toEqual([
    [
      'api_assign_meeting_speakers',
      { meetingId: 'meeting-a', assignments: [{ label: 'speaker_0', name: 'Мария' }] },
    ],
  ]);
});

test('an exact case-insensitive match does not offer Create', async () => {
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: null,
      segment_count: 2,
      first_start_time: 0,
    },
  ];
  directory = ['Alex'];

  const instance = await render();
  await openPanel(instance);

  await typeName(instance, 'speaker_0', '  aLeX ');

  const row = speakerRow(instance, 'speaker_0');
  expect(instanceText(row)).toContain('Alex');
  expect(text(instance)).not.toContain('Create „');
});

// --- Whole directory in the picker ---------------------------------------

test('the opened list offers the whole directory, sorted by the shared rule', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: null, segment_count: 2, first_start_time: 0 },
  ];
  // Deliberately unordered and larger than the old eight-name cap.
  directory = [
    'Zoe',
    'Мария',
    'Alex',
    'анна',
    'Борис',
    '2B',
    'Иван',
    'Viktor',
    'Ольга',
    'Dan',
  ];

  const instance = await render();
  await openPanel(instance);

  expect(pickerOptions(instance, 'speaker_0')).toEqual([
    'No name',
    'анна',
    'Борис',
    'Иван',
    'Мария',
    'Ольга',
    'Alex',
    'Dan',
    'Viktor',
    'Zoe',
    '2B',
  ]);
});

test('the directory is read once per panel open, not once per speaker row', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: null, segment_count: 2, first_start_time: 0 },
    { label: 'speaker_1', speaker_name: null, segment_count: 1, first_start_time: 20 },
    { label: 'speaker_2', speaker_name: null, segment_count: 1, first_start_time: 40 },
  ];
  directory = ['Alex', 'Мария'];

  const instance = await render();
  await openPanel(instance);

  expect(directoryCalls().map(([command]) => command)).toEqual(['api_get_speaker_names']);
});

test('typing filters locally, in the same alphabetical order, with no request', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: null, segment_count: 2, first_start_time: 0 },
  ];
  directory = ['Мария', 'Максим', 'Alex', 'анна', 'Zoe'];

  const instance = await render();
  await openPanel(instance);
  invoke.mockClear();

  await typeName(instance, 'speaker_0', 'ма');

  expect(directoryCalls()).toEqual([]);
  expect(pickerOptions(instance, 'speaker_0')).toEqual([
    'No name',
    'Create „ма“',
    'Максим',
    'Мария',
  ]);
});

test('filtering is case-insensitive for Cyrillic and Latin alike', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: null, segment_count: 2, first_start_time: 0 },
  ];
  directory = ['Мария', 'Alex'];

  const instance = await render();
  await openPanel(instance);

  await typeName(instance, 'speaker_0', 'МАРИЯ');
  expect(pickerOptions(instance, 'speaker_0')).toEqual(['No name', 'Мария']);

  await typeName(instance, 'speaker_0', 'AL');
  expect(pickerOptions(instance, 'speaker_0')).toEqual(['No name', 'Create „AL“', 'Alex']);
});

test('an unreadable directory keeps No name and Create, and says so inside the list', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: 'Alex', segment_count: 2, first_start_time: 0 },
  ];
  directoryError = 'database is locked';

  const instance = await render();
  await openPanel(instance);

  const options = pickerOptions(instance, 'speaker_0');
  expect(options[0]).toBe('No name');
  expect(instanceText(speakerRow(instance, 'speaker_0'))).toContain(
    'Could not read the people directory.',
  );
  // The raw backend string is a diagnostic, not something to show a user.
  expect(instanceText(speakerRow(instance, 'speaker_0'))).not.toContain('database is locked');
  expect(text(instance)).not.toContain('Create „');

  // Removing the name still works: a broken read is not a broken panel.
  await clickButton(speakerRow(instance, 'speaker_0'), 'No name');

  expect(assignCalls()).toEqual([
    [
      'api_assign_meeting_speakers',
      { meetingId: 'meeting-a', assignments: [{ label: 'speaker_0', name: null }] },
    ],
  ]);
});

test('a broken directory still allows creating a new person from what was typed', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: 'Alex', segment_count: 2, first_start_time: 0 },
  ];
  directoryError = 'database is locked';

  const instance = await render();
  await openPanel(instance);

  await typeName(instance, 'speaker_0', 'Ghost');
  await clickButton(speakerRow(instance, 'speaker_0'), 'Create „Ghost“');

  expect(assignCalls()).toEqual([
    [
      'api_assign_meeting_speakers',
      { meetingId: 'meeting-a', assignments: [{ label: 'speaker_0', name: 'Ghost' }] },
    ],
  ]);
});

test('creating a person registers it in the directory and the name becomes selectable for other rows', async () => {
  // The backend's find-or-create is part of the assign command: saving a name
  // the directory does not list registers that person. The double mirrors that
  // so the test observes registration through the directory read, the same
  // seam the panel uses.
  speakers = [
    { label: 'speaker_0', speaker_name: null, segment_count: 2, first_start_time: 0 },
    { label: 'speaker_1', speaker_name: null, segment_count: 1, first_start_time: 20 },
  ];
  directory = ['Анна'];
  const plainApplyAssignments = applyAssignments;
  try {
    applyAssignments = (assignments) => {
      const panel = plainApplyAssignments(assignments);
      for (const assignment of assignments) {
        if (assignment.name !== null && !directory.includes(assignment.name)) {
          directory.push(assignment.name);
        }
      }
      return panel;
    };

    const instance = await render();
    await openPanel(instance);
    const directoryReadsOnOpen = directoryCalls().length;

    // The Create path is an ordinary instant save with the typed name: one
    // immediate batch, no commit step.
    await typeName(instance, 'speaker_0', 'Мария');
    await clickButton(speakerRow(instance, 'speaker_0'), 'Create „Мария“');
    expect(assignCalls()).toEqual([
      [
        'api_assign_meeting_speakers',
        { meetingId: 'meeting-a', assignments: [{ label: 'speaker_0', name: 'Мария' }] },
      ],
    ]);

    // The save may have created a person, so the directory is re-read without
    // closing or reopening the panel, and the other row's picker already offers
    // the new name — in the shared alphabetical order — without reopening.
    expect(directoryCalls().length).toBe(directoryReadsOnOpen + 1);
    expect(pickerOptions(instance, 'speaker_1')).toEqual(['No name', 'Анна', 'Мария']);
    // The row that holds the new name keeps it selectable (its own choice is
    // never blocked by its own ownership).
    const own = pickerOptionEntries(instance, 'speaker_0').find(
      (option) => option.text === 'Мария',
    );
    expect(own).toBeDefined();
    expect(own!.disabled).toBeFalse();
  } finally {
    applyAssignments = plainApplyAssignments;
  }
});

test('a saved name is in the list on the next open, because the directory is re-read', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: null, segment_count: 2, first_start_time: 0 },
  ];
  directory = [];

  const instance = await render();
  await openPanel(instance);

  await typeName(instance, 'speaker_0', 'Мария');
  await clickButton(speakerRow(instance, 'speaker_0'), 'Create „Мария“');

  // Saving creates the person; the directory is re-read right after the save,
  // and a later open shows the new name without typing.
  speakers = [
    { label: 'speaker_0', speaker_name: 'Мария', segment_count: 2, first_start_time: 0 },
  ];
  directory = ['Мария'];
  await act(async () => sheetOnOpenChange?.(false));
  await openPanel(instance);

  expect(directoryCalls().length).toBe(3);
  expect(pickerOptions(instance, 'speaker_0')).toEqual(['No name', 'Мария']);
});

// --- Names already taken by another speaker ------------------------------

test('choosing a name another row holds hands the person over in one atomic save', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: 'Alex', segment_count: 2, first_start_time: 0 },
    { label: 'speaker_1', speaker_name: null, segment_count: 1, first_start_time: 20 },
  ];
  directory = ['Alex', 'Zoe'];

  const instance = await render();
  await openPanel(instance);

  // The held name is selectable now — the old blocking rule is gone — while
  // the owner hint still says who holds it (spec stories 10, 21).
  const alex = pickerOptionEntries(instance, 'speaker_1').find((option) =>
    option.text.includes('Alex'),
  );
  expect(alex).toBeDefined();
  expect(alex!.disabled).toBeFalse();
  expect(alex!.owner).toBe('Speaker 1');
  expect(String(alex!.className ?? '')).not.toContain('opacity-50');

  await clickOption(instance, 'speaker_1', 'Alex');

  // One save carries the whole hand-over: the person moves to the chosen row
  // and its previous holder is released to null in the same batch, so the
  // backend's resulting-state check accepts the swap and the person keeps its
  // identity — no orphan window between two separate calls (story 9).
  expect(assignCalls()).toEqual([
    [
      'api_assign_meeting_speakers',
      {
        meetingId: 'meeting-a',
        assignments: [
          { label: 'speaker_1', name: 'Alex' },
          { label: 'speaker_0', name: null },
        ],
      },
    ],
  ]);
  // The command double accepted the swap; both rows show the new truth.
  expect(instanceText(pickerTrigger(instance, 'speaker_1'))).toContain('Alex');
  expect(instanceText(pickerTrigger(instance, 'speaker_0'))).toContain('No name');
  expect(onRefetchTranscripts).toHaveBeenCalledTimes(1);
});

test('a refused hand-over rolls both rows back — nobody loses a name the backend kept', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: 'Alex', segment_count: 2, first_start_time: 0 },
    { label: 'speaker_1', speaker_name: null, segment_count: 1, first_start_time: 20 },
  ];
  directory = ['Alex', 'Zoe'];
  assignError = 'database is locked';

  const instance = await render();
  await openPanel(instance);
  await clickOption(instance, 'speaker_1', 'Alex');

  // The batch carried the assignment and the release; the refusal means the
  // backend kept the old state, so both rows return to their last saved names.
  expect(assignCalls()).toHaveLength(1);
  expect(instanceText(pickerTrigger(instance, 'speaker_1'))).toContain('No name');
  expect(instanceText(pickerTrigger(instance, 'speaker_0'))).toContain('Alex');
  expect(text(instance)).toContain('database is locked');
});

test('a name another speaker holds stays listed, enabled, and names its owner', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: 'Alex', segment_count: 2, first_start_time: 0 },
    { label: 'speaker_1', speaker_name: null, segment_count: 1, first_start_time: 20 },
  ];
  directory = ['Alex', 'Zoe'];

  const instance = await render();
  await openPanel(instance);

  const alex = pickerOptionEntries(instance, 'speaker_1').find((option) =>
    option.text.includes('Alex'),
  );

  // Still listed, now selectable (choosing it hands the person over — the
  // save itself is asserted by the hand-over test), and it says who holds it.
  expect(alex).toBeDefined();
  expect(alex!.disabled).toBeFalse();
  expect(alex!.owner).toBe('Speaker 1');
});

test('a held name is styled like an available one — the owner hint is the only marker', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: 'Alex', segment_count: 2, first_start_time: 0 },
    { label: 'speaker_1', speaker_name: null, segment_count: 1, first_start_time: 20 },
  ];
  directory = ['Alex', 'Zoe'];

  const instance = await render();
  await openPanel(instance);

  const options = pickerOptionEntries(instance, 'speaker_1');
  const alex = options.find((option) => option.text.includes('Alex'))!;
  const zoe = options.find((option) => option.text.includes('Zoe'))!;

  // Nothing is greyed out anymore: the hand-over is a normal choice, and only
  // the owner hint distinguishes a held name from a free one.
  expect(alex.className).toBe(zoe.className);
  expect(String(alex.className ?? '')).not.toContain('opacity-50');
});

test('the speaker that holds a name keeps it selectable', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: 'Alex', segment_count: 2, first_start_time: 0 },
    { label: 'speaker_1', speaker_name: null, segment_count: 1, first_start_time: 20 },
  ];
  directory = ['Alex', 'Zoe'];

  const instance = await render();
  await openPanel(instance);

  const own = pickerOptionEntries(instance, 'speaker_0').find((option) =>
    option.text.includes('Alex'),
  );
  expect(own!.disabled).toBeFalse();
  expect(own!.owner).toBeNull();
});

test('free-then-assign still works and carries no spurious release', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: 'Alex', segment_count: 2, first_start_time: 0 },
    { label: 'speaker_1', speaker_name: null, segment_count: 1, first_start_time: 20 },
  ];
  directory = ['Alex', 'Zoe'];

  const instance = await render();
  await openPanel(instance);

  const heldByOther = (label: string) =>
    pickerOptionEntries(instance, label).find((option) =>
      option.text.includes('Alex'),
    )!.owner;

  // The held name is selectable from the start and names its owner.
  expect(heldByOther('speaker_1')).toBe('Speaker 1');

  // The manual two-step still works: speaker_0 moves to Zoe, then speaker_1
  // takes the now-free Alex. Because Alex is free when speaker_1 chooses it,
  // each save is a single assignment — no auto-release is attached to a name
  // nobody holds (it would free a row the user never touched).
  await clickButton(speakerRow(instance, 'speaker_0'), 'Zoe');
  expect(heldByOther('speaker_1')).toBeNull();

  await clickButton(speakerRow(instance, 'speaker_1'), 'Alex');

  expect(assignCalls()).toEqual([
    [
      'api_assign_meeting_speakers',
      { meetingId: 'meeting-a', assignments: [{ label: 'speaker_0', name: 'Zoe' }] },
    ],
    [
      'api_assign_meeting_speakers',
      { meetingId: 'meeting-a', assignments: [{ label: 'speaker_1', name: 'Alex' }] },
    ],
  ]);
});

test('a still-held name stays enabled and keeps the alphabetical order while filtering', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: 'Мария', segment_count: 2, first_start_time: 0 },
    { label: 'speaker_1', speaker_name: null, segment_count: 1, first_start_time: 20 },
  ];
  directory = ['Мария', 'Максим', 'Alex', 'анна'];

  const instance = await render();
  await openPanel(instance);

  expect(pickerOptions(instance, 'speaker_1')).toEqual([
    'No name',
    'анна',
    'Максим',
    'Мария',
    'Alex',
  ]);
  const held = (option: { text: string }) => option.text.includes('Мария');

  await typeName(instance, 'speaker_1', 'ма');
  expect(pickerOptions(instance, 'speaker_1')).toEqual([
    'No name',
    'Create „ма“',
    'Максим',
    'Мария',
  ]);
  const maria = pickerOptionEntries(instance, 'speaker_1').filter(held)[0]!;
  expect(maria.disabled).toBeFalse();
  expect(maria.owner).toBe('Speaker 1');
});

test('occupancy (the owner hint) ignores case and surrounding whitespace, including Cyrillic', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: '  АЛЕКС ', segment_count: 2, first_start_time: 0 },
    { label: 'speaker_1', speaker_name: null, segment_count: 1, first_start_time: 20 },
  ];
  directory = ['Алекс', 'Zoe'];

  const instance = await render();
  await openPanel(instance);

  const alex = pickerOptionEntries(instance, 'speaker_1').find((option) =>
    option.text.includes('Алекс'),
  );
  expect(alex!.disabled).toBeFalse();
  expect(alex!.owner).toBe('Speaker 1');
});

test('No name is sent as null immediately', async () => {
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: 'Alex',
      segment_count: 2,
      first_start_time: 0,
    },
  ];
  directory = ['Alex'];

  const instance = await render();
  await openPanel(instance);

  await clickButton(speakerRow(instance, 'speaker_0'), 'No name');

  expect(assignCalls()).toEqual([
    [
      'api_assign_meeting_speakers',
      { meetingId: 'meeting-a', assignments: [{ label: 'speaker_0', name: null }] },
    ],
  ]);
  // The cleared row shows the placeholder at once — it stays cleared.
  expect(instanceText(pickerTrigger(instance, 'speaker_0'))).toContain('No name');
});

test('closing the sheet keeps the chosen name — there is nothing to discard', async () => {
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: null,
      segment_count: 2,
      first_start_time: 0,
    },
  ];

  const instance = await render();
  await openPanel(instance);

  await typeName(instance, 'speaker_0', 'Ghost');
  await clickButton(speakerRow(instance, 'speaker_0'), 'Create „Ghost“');
  expect(assignCalls()).toHaveLength(1);

  // Outside click / Escape after the save settled: the change is stored, so
  // dismissal loses nothing.
  await act(async () => sheetOnOpenChange?.(false));

  // Reopening reloads the panel from the backend: the saved name is still there.
  await openPanel(instance);
  expect(text(instance)).toContain('Ghost');
});

test('the panel has no footer: neither Done nor Cancel is offered', async () => {
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: 'Alex',
      segment_count: 2,
      first_start_time: 0,
    },
  ];
  directory = ['Alex'];

  const instance = await render();
  await openPanel(instance);

  // Every choice saves itself, so the commit step is gone entirely — the panel
  // closes via its close button, Escape, or an outside click only.
  const rendered = text(instance);
  expect(rendered).not.toContain('Done');
  expect(rendered).not.toContain('Cancel');
});

test('closing while a save is in flight neither blocks the close nor loses the change', async () => {
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: null,
      segment_count: 2,
      first_start_time: 0,
    },
  ];
  directory = ['Alex'];
  holdAssignments = true;

  const instance = await render();
  await openPanel(instance);
  await clickButton(speakerRow(instance, 'speaker_0'), 'Alex');
  expect(assignCalls()).toHaveLength(1);

  // The user is never trapped by a slow request: Escape / outside click close
  // the panel even while the save is still running.
  await act(async () => sheetOnOpenChange?.(false));
  expect(text(instance)).not.toContain('segments');

  // Closing cancels nothing: the save completes on its own.
  await releaseAssignment(0);
  expect(onRefetchTranscripts).toHaveBeenCalledTimes(1);

  // And the change stands: reopening reloads the saved name from the backend.
  await openPanel(instance);
  expect(instanceText(pickerTrigger(instance, 'speaker_0'))).toContain('Alex');
});

test('a save that settles after the panel closed still refreshes the transcript', async () => {
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: null,
      segment_count: 2,
      first_start_time: 0,
    },
  ];
  directory = ['Alex'];
  holdAssignments = true;

  const instance = await render();
  await openPanel(instance);
  await clickButton(speakerRow(instance, 'speaker_0'), 'Alex');
  await act(async () => sheetOnOpenChange?.(false));
  expect(onRefetchTranscripts).not.toHaveBeenCalled();

  // The refetch is the panel's prop callback, not a rendered concern: the
  // chips behind the sheet refresh when the save settles, closed or not.
  await releaseAssignment(0);
  expect(onRefetchTranscripts).toHaveBeenCalledTimes(1);
});

test('a save that fails after the panel closed raises an error toast', async () => {
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: null,
      segment_count: 2,
      first_start_time: 0,
    },
  ];
  directory = ['Alex'];
  holdAssignments = true;

  const instance = await render();
  await openPanel(instance);
  await clickButton(speakerRow(instance, 'speaker_0'), 'Alex');
  await act(async () => sheetOnOpenChange?.(false));

  // The refusal arrives when there is no row left to carry it: the failure
  // must not be silent, so it surfaces as a toast (spec story 16).
  await rejectAssignment(0, 'database is locked');
  const en = (await import('../../src/i18n/locales/en/translation.json')).default;
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify.mock.calls[0][0]).toBe(en.speakers.saveFailed);
  expect(onRefetchTranscripts).not.toHaveBeenCalled();
});

test('a typed query that was never chosen saves nothing and is gone on reopen', async () => {
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: null,
      segment_count: 2,
      first_start_time: 0,
    },
  ];

  const instance = await render();
  await openPanel(instance);

  await typeName(instance, 'speaker_0', 'Ghost');
  // The sheet's close affordance (its button, Escape, or an outside click all
  // route through onOpenChange): closing never discards, and here there was
  // simply nothing to save.
  await act(async () => sheetOnOpenChange?.(false));

  // Typing alone is not a decision: no option was chosen, nothing was saved.
  expect(assignCalls()).toHaveLength(0);

  await openPanel(instance);
  expect(text(instance)).not.toContain('Ghost');
  expect(text(instance)).toContain('No name');
});

test('empty panel shows the diarization hint', async () => {
  speakers = [];

  const instance = await render();
  await openPanel(instance);

  const en = (await import('../../src/i18n/locales/en/translation.json')).default;
  // No diarization model installed: the panel states the download sentence
  // (the frontend catalog is the single source, native-i18n spec D8).
  expect(text(instance)).toContain(en.speakers.failures.unavailable);
});

test('a refetch failure after a committed save keeps the saved name and reports no failure', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: null, segment_count: 2, first_start_time: 0 },
  ];
  directory = ['Alex'];

  const instance = await render();
  await openPanel(instance);

  // The backend accepted the name; only the transcript refresh afterwards fails.
  // A failed refetch is not a failed save: it must neither roll the row back
  // nor claim a save failure for a save that succeeded.
  onRefetchTranscripts.mockRejectedValueOnce(new Error('refetch exploded'));
  await clickButton(speakerRow(instance, 'speaker_0'), 'Alex');

  expect(assignCalls()).toHaveLength(1);
  // The committed name stays displayed as the confirmation it always was.
  expect(instanceText(pickerTrigger(instance, 'speaker_0'))).toContain('Alex');
  // And the failure is not reported as a save failure anywhere: no row error,
  // no panel error, no closed-panel toast.
  expect(instanceText(speakerRow(instance, 'speaker_0'))).not.toContain('refetch exploded');
  expect(text(instance)).not.toContain('refetch exploded');
  expect(notify).not.toHaveBeenCalled();
});

test('a typed name another row holds hands the person over even when the directory could not be read', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: 'Alex', segment_count: 2, first_start_time: 0 },
    { label: 'speaker_1', speaker_name: null, segment_count: 1, first_start_time: 20 },
  ];
  // The directory read failed: the picker offers only typing, and the list
  // must never be the condition for a release — the other row holding the
  // name is (spec hand-over decision). Without the release the backend's
  // resulting-state check refuses the assignment and the row rolls back.
  directoryError = 'database is locked';

  const instance = await render();
  await openPanel(instance);

  await typeName(instance, 'speaker_1', 'Alex');
  await clickButton(speakerRow(instance, 'speaker_1'), 'Create „Alex“');

  // One atomic swap-shaped batch: the assignment plus the previous holder's
  // release, even though no directory entry ever listed the name.
  expect(assignCalls()).toEqual([
    [
      'api_assign_meeting_speakers',
      {
        meetingId: 'meeting-a',
        assignments: [
          { label: 'speaker_1', name: 'Alex' },
          { label: 'speaker_0', name: null },
        ],
      },
    ],
  ]);
  // The double accepted the swap; both rows show the new truth.
  expect(instanceText(pickerTrigger(instance, 'speaker_1'))).toContain('Alex');
  expect(instanceText(pickerTrigger(instance, 'speaker_0'))).toContain('No name');
});

test('a queued hand-over releases according to the saved state at send time, not an uncommitted display', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: 'Alex', segment_count: 2, first_start_time: 0 },
    { label: 'speaker_1', speaker_name: null, segment_count: 1, first_start_time: 20 },
  ];
  directory = ['Alex', 'Maria'];
  holdAssignments = true;

  const instance = await render();
  await openPanel(instance);

  // The first save is refused, so its display change (speaker_0 leaving Alex)
  // stays uncommitted and the rollback lands only when it settles.
  await clickButton(speakerRow(instance, 'speaker_0'), 'Maria');
  expect(assignCalls()).toHaveLength(1);

  // While that save runs, the other row hands Alex to itself. Against the
  // uncommitted display speaker_0 has already left Alex, so nothing seems to
  // need a release; against the saved state — what the refused save returns
  // to — speaker_0 still holds the name.
  await clickOption(instance, 'speaker_1', 'Alex');
  expect(assignCalls()).toHaveLength(1);

  // The refusal settles first (both rows back to their saved names), and only
  // then the queued batch goes out: it must carry speaker_0's release, built
  // from the freshest saved state at that moment, or the backend refuses the
  // swap the owner hint just promised.
  await rejectAssignment(0, 'database is locked');
  expect(assignCalls()).toHaveLength(2);
  expect(assignCalls()[1][1]).toEqual({
    meetingId: 'meeting-a',
    assignments: [
      { label: 'speaker_1', name: 'Alex' },
      { label: 'speaker_0', name: null },
    ],
  });

  await releaseAssignment(1);
  expect(instanceText(pickerTrigger(instance, 'speaker_1'))).toContain('Alex');
  expect(instanceText(pickerTrigger(instance, 'speaker_0'))).toContain('No name');
});

// --- Manual diarization from the panel ------------------------------------

function diarizeButton(instance: ReactTestRenderer) {
  return instance.root.find(
    (n) => n.props?.['data-testid'] === 'diarize-meeting-button',
  );
}

test('the empty state keeps the hint and offers a manual run button', async () => {
  speakers = [];
  availableModels = [diarizationModel()];

  const instance = await renderPanel();

  const en = (await import('../../src/i18n/locales/en/translation.json')).default;
  expect(text(instance)).toContain(en.speakers.hints.noModel);
  expect(diarizeButton(instance)).toBeDefined();
});

test('without a diarization model the button is disabled and explains why', async () => {
  speakers = [];
  // A catalog entry that is not the diarization model: the install check must
  // not mistake it for Nemotron. (A pre-migration ASR entry, hence the cast.)
  availableModels = [diarizationModel({ name: 'gigaam', task: 'asr' as unknown as 'diar' })];

  const instance = await renderPanel();

  const button = diarizeButton(instance);
  expect(button.props.disabled).toBeTrue();
  expect(String(button.props.title)).toContain('Download the Nemotron-3-Diarization model');

  await act(async () => button.props.onClick());
  expect(diarizeMeeting).not.toHaveBeenCalled();
});

test('a catalog that cannot be read keeps the button usable and says why it is unknown', async () => {
  // A failed catalog read is not knowledge: the panel must not pretend the
  // model is missing and lock the button forever. The manual run is the user's
  // way to find out, and native code reports the real reason.
  speakers = [];
  modelListError = 'catalog unavailable';

  const instance = await renderPanel();

  const button = diarizeButton(instance);
  expect(button.props.disabled).toBeFalse();
  expect(text(instance)).toContain('Could not read the diarization model list');

  await act(async () => button.props.onClick());
  expect(diarizeMeeting.mock.calls).toEqual([['meeting-a']]);
});

test('with an installed model the button is enabled and runs the pass', async () => {
  speakers = [];
  availableModels = [diarizationModel()];
  diarizationStep = async () => diarizationResult('ran');

  const instance = await renderPanel();

  const button = diarizeButton(instance);
  expect(button.props.disabled).toBeFalse();

  await act(async () => button.props.onClick());
  expect(diarizeMeeting.mock.calls).toEqual([['meeting-a']]);
});

test('a running pass shows progress and refuses a second concurrent run', async () => {
  speakers = [];
  availableModels = [diarizationModel()];
  let finish!: (result: DiarizationResult) => void;
  diarizationStep = () => new Promise<DiarizationResult>((resolve) => { finish = resolve; });

  const instance = await renderPanel();
  await act(async () => {
    void diarizeButton(instance).props.onClick();
  });

  // In-panel progress instead of a toast the user may miss.
  expect(text(instance)).toContain('Running diarization');

  const during = diarizeButton(instance);
  expect(during.props.disabled).toBeTrue();
  await act(async () => {
    void during.props.onClick();
  });
  expect(diarizeMeeting).toHaveBeenCalledTimes(1);

  await act(async () => finish(diarizationResult('deferred')));
  expect(diarizeMeeting).toHaveBeenCalledTimes(1);
});

test('a successful run reloads the speaker list', async () => {
  speakers = [];
  availableModels = [diarizationModel()];
  diarizationStep = async () => {
    // The pass writes labels to the database; the follow-up read returns them.
    speakers = [
      {
        label: 'speaker_0',
        speaker_name: null,
        segment_count: 2,
        first_start_time: 0,
      },
    ];
    return diarizationResult('ran');
  };

  const instance = await renderPanel();
  invoke.mockClear();

  await act(async () => diarizeButton(instance).props.onClick());

  expect(
    invoke.mock.calls.filter(([command]) => command === 'api_get_meeting_speakers'),
  ).toHaveLength(1);
  expect(text(instance)).toContain('Speaker 1');
  expect(onRefetchTranscripts).toHaveBeenCalled();
});

test('a refused run explains the reason in the panel and keeps the button usable', async () => {
  for (const [status, expected] of [
    ['no_model', 'Download the Nemotron-3-Diarization model'],
    ['no_runtime', 'The audio.cpp engine is unavailable'],
    ['deferred', 'a recording is in progress'],
    ['failed', 'because diarization failed'],
  ] as const) {
    speakers = [];
    availableModels = [diarizationModel()];
    diarizationStep = async () => diarizationResult(status);

    if (renderer) await act(async () => renderer!.unmount());
    const instance = await renderPanel();
    await act(async () => diarizeButton(instance).props.onClick());

    expect(text(instance)).toContain(expected);
    expect(diarizeButton(instance).props.disabled).toBeFalse();
    expect(text(instance)).not.toContain('Running diarization');
  }
});

test('a rejected command reports the failure instead of leaving an empty panel', async () => {
  speakers = [];
  availableModels = [diarizationModel()];
  diarizationStep = async () => { throw new Error('backend went away'); };

  const instance = await renderPanel();
  await act(async () => diarizeButton(instance).props.onClick());

  expect(text(instance)).toContain('backend went away');
  expect(diarizeButton(instance).props.disabled).toBeFalse();
});

test('a failed pass shows its diagnostic detail next to the reason', async () => {
  speakers = [];
  availableModels = [diarizationModel()];
  diarizationStep = async () =>
    diarizationResult('failed', { error: 'engine exploded' });

  const instance = await renderPanel();
  await act(async () => diarizeButton(instance).props.onClick());

  const reason = instance.root.find(
    (n) => n.props?.['data-testid'] === 'diarization-reason',
  );
  expect(instanceText(reason)).toContain('because diarization failed');
  expect(instanceText(reason)).toContain('engine exploded');
});

test('a pass that labeled nothing explains the empty list', async () => {
  speakers = [];
  availableModels = [diarizationModel()];
  diarizationStep = async () =>
    diarizationResult('ran', { labeled_segments: 0, total_segments: 2 });

  const instance = await renderPanel();
  await act(async () => diarizeButton(instance).props.onClick());

  expect(text(instance)).toContain('found no distinct speakers');
});

test('the manual run does not toast: the panel itself answers the action', async () => {
  for (const status of ['ran', 'no_model', 'no_runtime', 'deferred', 'failed'] as const) {
    speakers = [];
    availableModels = [diarizationModel()];
    diarizationStep = async () => diarizationResult(status);

    if (renderer) await act(async () => renderer!.unmount());
    const instance = await renderPanel();
    await act(async () => diarizeButton(instance).props.onClick());
  }

  expect(notify).not.toHaveBeenCalled();
});

test('a typed name that matches another row’s current name is a hand-over, not a conflict', async () => {
  // A typed name the directory does not list is the "Create" path; when it
  // matches the name another row currently holds, it is the same hand-over as
  // picking the held option: one swap-shaped batch the backend accepts, so
  // the row is never punished for choosing a name the hint already showed as
  // held. The folded match ignores case and surrounding whitespace.
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: 'Alex',
      segment_count: 2,
      first_start_time: 0,
    },
    {
      label: 'speaker_1',
      speaker_name: null,
      segment_count: 1,
      first_start_time: 20,
    },
  ];
  directory = [];

  const instance = await render();
  await openPanel(instance);

  await typeName(instance, 'speaker_1', '  aLeX ');
  await clickButton(speakerRow(instance, 'speaker_1'), 'Create „aLeX“');

  expect(assignCalls()).toEqual([
    [
      'api_assign_meeting_speakers',
      {
        meetingId: 'meeting-a',
        assignments: [
          { label: 'speaker_1', name: 'aLeX' },
          { label: 'speaker_0', name: null },
        ],
      },
    ],
  ]);
  // The double accepted the swap: the person ends up on one row only.
  expect(instanceText(pickerTrigger(instance, 'speaker_1'))).toContain('aLeX');
  expect(instanceText(pickerTrigger(instance, 'speaker_0'))).toContain('No name');
  // Nothing failed, so no row error, no toast; the transcript refreshed once.
  expect(text(instance)).not.toContain('already assigned');
  expect(notify).not.toHaveBeenCalled();
  expect(onRefetchTranscripts).toHaveBeenCalledTimes(1);
});

test('a row choosing another row’s just-saved name hands the person over', async () => {
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: null,
      segment_count: 2,
      first_start_time: 0,
    },
    {
      label: 'speaker_1',
      speaker_name: null,
      segment_count: 1,
      first_start_time: 20,
    },
  ];
  directory = [];

  const instance = await render();
  await openPanel(instance);

  // The first name saves; a folded-equal choice on the second row is the same
  // hand-over as picking a held option — the release is built from the saved
  // state, which already includes the first row's just-committed name.
  await typeName(instance, 'speaker_0', 'Maria');
  await clickButton(speakerRow(instance, 'speaker_0'), 'Create „Maria“');
  await typeName(instance, 'speaker_1', ' maria ');
  await clickButton(speakerRow(instance, 'speaker_1'), 'Create „maria“');

  expect(assignCalls()).toHaveLength(2);
  expect(assignCalls()[1][1]).toEqual({
    meetingId: 'meeting-a',
    assignments: [
      { label: 'speaker_1', name: 'maria' },
      { label: 'speaker_0', name: null },
    ],
  });
  // Nobody is refused: the person ends on one row, the previous holder is
  // released, and both saves refreshed the transcript.
  const rendered = text(instance);
  expect(rendered).not.toContain('already assigned');
  expect(instanceText(pickerTrigger(instance, 'speaker_1'))).toContain('maria');
  expect(instanceText(pickerTrigger(instance, 'speaker_0'))).toContain('No name');
  expect(onRefetchTranscripts).toHaveBeenCalledTimes(2);
});

test('a rejected save rolls the row back to its last saved name', async () => {
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: 'Alex',
      segment_count: 2,
      first_start_time: 0,
    },
  ];
  directory = ['Alex', 'Zoe'];
  assignError = 'database is locked';

  const instance = await render();
  await openPanel(instance);

  await clickButton(speakerRow(instance, 'speaker_0'), 'Zoe');

  expect(assignCalls()).toHaveLength(1);
  // The panel shows a plain sentence for a message naming no row, and the row
  // keeps the name that is actually stored.
  expect(text(instance)).toContain('database is locked');
  expect(instanceText(pickerTrigger(instance, 'speaker_0'))).toContain('Alex');
  expect(onRefetchTranscripts).not.toHaveBeenCalled();
});

test('the pickers wait for an in-flight save and apply later choices in order', async () => {
  speakers = [
    { label: 'speaker_0', speaker_name: null, segment_count: 2, first_start_time: 0 },
    { label: 'speaker_1', speaker_name: null, segment_count: 1, first_start_time: 20 },
  ];
  directory = ['Alex', 'Maria'];
  holdAssignments = true;

  const instance = await render();
  await openPanel(instance);

  await clickButton(speakerRow(instance, 'speaker_0'), 'Alex');
  expect(assignCalls()).toHaveLength(1);

  // While that save runs, every name picker is unavailable (spec story 17):
  // the user cannot race the backend into a half-applied state.
  expect(pickerTrigger(instance, 'speaker_0').props.disabled).toBeTrue();
  expect(pickerTrigger(instance, 'speaker_1').props.disabled).toBeTrue();

  // A second choice made now queues — it must not run alongside the first.
  await clickButton(speakerRow(instance, 'speaker_1'), 'Maria');
  expect(assignCalls()).toHaveLength(1);

  // The first save settles: only then is the queued one sent, in order.
  await releaseAssignment(0);
  expect(assignCalls()).toHaveLength(2);
  expect(assignCalls()[1][1]).toEqual({
    meetingId: 'meeting-a',
    assignments: [{ label: 'speaker_1', name: 'Maria' }],
  });

  // It settles too; both names now stand and the pickers free again.
  await releaseAssignment(1);
  expect(assignCalls()).toHaveLength(2);
  expect(onRefetchTranscripts).toHaveBeenCalledTimes(2);
  expect(pickerTrigger(instance, 'speaker_0').props.disabled).toBeFalse();
  expect(pickerTrigger(instance, 'speaker_1').props.disabled).toBeFalse();
  expect(instanceText(pickerTrigger(instance, 'speaker_0'))).toContain('Alex');
  expect(instanceText(pickerTrigger(instance, 'speaker_1'))).toContain('Maria');
});

test('choosing the name a row already shows saves nothing', async () => {
  speakers = [
    {
      label: 'speaker_0',
      speaker_name: 'Alex',
      segment_count: 2,
      first_start_time: 0,
    },
  ];
  directory = ['Alex'];

  const instance = await render();
  await openPanel(instance);

  await clickOption(instance, 'speaker_0', 'Alex');

  // Re-confirming the current name is not a change: no save, no refetch.
  expect(assignCalls()).toHaveLength(0);
  expect(onRefetchTranscripts).not.toHaveBeenCalled();
});
