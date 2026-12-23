import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { MeetingSummary } from '../../src/types';

// The displayed summary must converge on the payload an editor save persisted
// (the autosave bug: edit the summary, switch to the transcript tab and back,
// and the editor remounted from the stale mount-time `aiSummary` because the
// save only wrote to the database — a meeting switch hid the bug solely
// through the route's `api_get_summary` reload). `handleSaveSummary` records
// the saved payload; the page calls `syncAiSummaryToSaved` on the save-guarded
// tab switch, and this seam proves the recorded payload reaches `aiSummary`,
// survives the legacy `MeetingName` normalization, and never overrides a
// fresher route reload. Prior art: meeting-details-refresh.test.tsx (the
// same real-hook-under-SidebarProvider harness).

const originalCore = { ...await import('@tauri-apps/api/core') };
const originalToast = { ...await import('sonner') };
const originalNavigation = { ...await import('next/navigation') };
const originalRecordingState = { ...await import('../../src/contexts/RecordingStateContext') };
afterAll(() => {
  mock.module('@tauri-apps/api/core', () => originalCore);
  mock.module('sonner', () => originalToast);
  mock.module('next/navigation', () => originalNavigation);
  mock.module('../../src/contexts/RecordingStateContext', () => originalRecordingState);
});

mock.module('next/navigation', () => ({
  usePathname: () => '/meeting-details',
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams({ id: 'meeting-a' }),
}));
mock.module('../../src/contexts/RecordingStateContext', () => ({
  useRecordingState: () => ({ isRecording: false }),
}));
const notify = mock(() => {});
mock.module('sonner', () => ({ toast: { info: notify, error: notify, success: notify, warning: notify } }));

let saveOutcome: () => Promise<void> = async () => {};
const saveCalls: Array<Record<string, unknown>> = [];
const invoke = mock(async (command: string, args?: Record<string, unknown>): Promise<unknown> => {
  if (command === 'api_get_meetings') return [];
  if (command === 'doodle_sync') return null;
  if (command === 'api_save_meeting_summary') {
    saveCalls.push(args ?? {});
    return saveOutcome();
  }
  throw new Error(`Unexpected command: ${command}`);
});
mock.module('@tauri-apps/api/core', () => ({ ...originalCore, invoke }));

const { SidebarProvider } = await import('../../src/components/Sidebar/SidebarProvider');
const { useMeetingData } = await import('../../src/hooks/meeting-details/useMeetingData');

const MEETING = { id: 'meeting-a', title: 'Release planning', transcripts: [] };

let data: ReturnType<typeof useMeetingData>;
function Probe(props: { meeting: any; summaryData: MeetingSummary | null }) {
  data = useMeetingData(props);
  return <output>{JSON.stringify(data.aiSummary)}</output>;
}

let renderer: ReactTestRenderer | undefined;
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
beforeEach(() => {
  // SidebarProvider subscribes to visibility changes on mount.
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
  });
  saveOutcome = async () => {};
  saveCalls.length = 0;
  invoke.mockClear();
  notify.mockClear();
});
afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else Reflect.deleteProperty(globalThis, 'document');
});

async function show(summaryData: MeetingSummary | null) {
  const view = (
    <SidebarProvider>
      <Probe meeting={MEETING} summaryData={summaryData} />
    </SidebarProvider>
  );
  await act(async () => {
    if (renderer) renderer.update(view);
    else renderer = create(view);
  });
}

const OPENED_SUMMARY = { markdown: 'Old text' } as any;
const EDITED_SUMMARY = { markdown: 'Fixed text' } as any;

describe('summary save convergence for the tab switch back', () => {
  test('the tab-switch sync points the displayed summary at the payload the save persisted', async () => {
    await show(OPENED_SUMMARY);
    expect(data.aiSummary).toEqual(OPENED_SUMMARY);

    await act(async () => { await data.handleSaveSummary(EDITED_SUMMARY); });
    // The save itself leaves the displayed content alone (the blur autosave
    // keeps the mounted editor untouched); the page's switch calls the sync.
    await act(async () => { data.syncAiSummaryToSaved(); });

    expect(data.aiSummary).toEqual(EDITED_SUMMARY);
    // The very payload written to the database is what the remounted editor
    // will rebuild from.
    expect(saveCalls).toHaveLength(1);
    expect(saveCalls[0].summary).toEqual(EDITED_SUMMARY);
  });

  test('a legacy save stores the meeting title and the sync shows the stored object', async () => {
    const legacy = {
      section_1: { title: 'Key points', blocks: [{ type: 'text', content: 'Ship on Friday' }] },
    } as any;
    await show(OPENED_SUMMARY);

    await act(async () => { await data.handleSaveSummary(legacy); });
    await act(async () => { data.syncAiSummaryToSaved(); });

    // The object written to the database — `MeetingName` included — is the
    // displayed truth, so a later remount renders exactly what is stored.
    expect(saveCalls[0].summary).toEqual({ MeetingName: 'Release planning', ...legacy });
    expect(data.aiSummary).toEqual({ MeetingName: 'Release planning', ...legacy });
  });

  test('without a save the sync leaves the displayed summary untouched', async () => {
    await show(OPENED_SUMMARY);

    await act(async () => { data.syncAiSummaryToSaved(); });

    expect(data.aiSummary).toEqual(OPENED_SUMMARY);
    expect(saveCalls).toHaveLength(0);
  });

  test('a failed save records nothing, so a later sync cannot display unpersisted edits', async () => {
    await show(OPENED_SUMMARY);
    saveOutcome = async () => { throw new Error('disk full'); };

    await act(async () => {
      await expect(data.handleSaveSummary(EDITED_SUMMARY)).rejects.toThrow('disk full');
    });
    await act(async () => { data.syncAiSummaryToSaved(); });

    // The user never reached the transcript tab (the switch aborts on the
    // failed save); even if a later switch syncs, the display keeps the truth.
    expect(data.aiSummary).toEqual(OPENED_SUMMARY);
  });

  test('a fresher route reload supersedes an earlier save, and the stale payload is not replayed', async () => {
    await show(OPENED_SUMMARY);
    await act(async () => { await data.handleSaveSummary(EDITED_SUMMARY); });

    // A meeting switch / regeneration restore pushes fresh route data.
    const routeTruth = { markdown: 'Reloaded from the database' } as any;
    await show(routeTruth);
    expect(data.aiSummary).toEqual(routeTruth);

    await act(async () => { data.syncAiSummaryToSaved(); });
    expect(data.aiSummary).toEqual(routeTruth);
  });

  test('a regeneration that replaced the display after the save is not overridden by the sync', async () => {
    await show(OPENED_SUMMARY);
    await act(async () => { await data.handleSaveSummary(EDITED_SUMMARY); });

    // A regeneration completing replaces the display directly (no route
    // prop change): the save's baseline is gone, so the sync must not replay
    // the pre-regeneration payload over the new content.
    const regenerated = { markdown: 'Freshly regenerated' } as any;
    await act(async () => { data.setAiSummary(regenerated); });

    await act(async () => { data.syncAiSummaryToSaved(); });
    expect(data.aiSummary).toEqual(regenerated);
  });
});
