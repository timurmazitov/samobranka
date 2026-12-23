import { useState, useCallback, useRef, useEffect } from 'react';
import { MeetingSummary, Summary, Transcript } from '@/types';
import { BlockNoteSummaryViewRef } from '@/components/AISummary/BlockNoteSummaryView';
import { CurrentMeeting, useSidebar } from '@/components/Sidebar/SidebarProvider';
import { invoke as invokeTauri } from '@tauri-apps/api/core';
import { hasVisibleSummaryContent } from '@/lib/summary-content';

interface UseMeetingDataProps {
  meeting: any;
  summaryData: MeetingSummary | null;
  onMeetingUpdated?: () => Promise<void>;
}

export function useMeetingData({ meeting, summaryData, onMeetingUpdated }: UseMeetingDataProps) {
  // State
  // Use prop directly since summary generation fetches transcripts independently
  const transcripts = meeting.transcripts;
  const [meetingTitle, setMeetingTitle] = useState<string>(meeting.title || '+ New Call');
  const [aiSummary, setAiSummary] = useState<MeetingSummary | null>(summaryData);

  // Ref for BlockNoteSummaryView
  const blockNoteSummaryRef = useRef<BlockNoteSummaryViewRef>(null);

  // The last payload an editor save persisted for THIS meeting, together with
  // the displayed summary at the moment of that save, so the page can converge
  // the display on the saved truth when it leaves the summary tab (see
  // `syncAiSummaryToSaved`). The blur autosave keeps the editor mounted and
  // must NOT re-sync — pushing the freshly-saved markdown back through
  // `aiSummary` would re-run the mounted markdown editor's parse effect on
  // content it already shows. The captured display makes the sync a no-op when
  // something else replaced the summary between the save and the switch (a
  // regeneration completing through `setAiSummary`), so a stale payload is
  // never replayed over fresher content.
  const lastSavedSummaryRef = useRef<{
    payload: MeetingSummary;
    displayAtSave: MeetingSummary | null;
  } | null>(null);
  // The summary this render displays, read at save time as the sync baseline.
  const displayedSummaryRef = useRef<MeetingSummary | null>(aiSummary);
  displayedSummaryRef.current = aiSummary;

  // Sidebar context
  const { setCurrentMeeting, setMeetings, meetings: sidebarMeetings } = useSidebar();

  // Sync aiSummary state when summaryData prop changes (fixes display of fetched summaries)
  useEffect(() => {
    console.log('[useMeetingData] Syncing summary data from prop:', summaryData ? 'present' : 'null');
    setAiSummary(summaryData);
    // A fresh summaryData from the route (a meeting switch's `api_get_summary`
    // reload, or a regeneration restore) is the new database truth, so the
    // stale last-saved payload must not be replayed over it.
    lastSavedSummaryRef.current = null;
  }, [summaryData]); // Only trigger when parent prop changes, not when aiSummary changes

  // Sync meetingTitle state when the meeting data carries a different title
  // (e.g. after a sidebar rename reloads the metadata), so the title the user
  // sees and the title the exports write are always the same current value.
  // Compares before set and skips an empty source: the auto-title
  // `updateMeetingTitle` just applied is never rolled back while the backend
  // metadata has not caught up yet (the sync converges once it does).
  useEffect(() => {
    const sourceTitle = meeting.title;
    if (!sourceTitle) return;
    setMeetingTitle(prev => (prev === sourceTitle ? prev : sourceTitle));
  }, [meeting.title]); // Only trigger when the source value changes, not when meetingTitle changes

  const handleSummaryChange = useCallback((newSummary: Summary) => {
    setAiSummary(newSummary);
  }, []);



  const handleSaveSummary = useCallback(async (summary: MeetingSummary) => {
    if (!hasVisibleSummaryContent(summary)) {
      throw new Error('Summary contains no visible content to save.');
    }

    const formattedSummary = 'markdown' in summary || 'summary_json' in summary
      ? summary
      : { MeetingName: meetingTitle, ...summary };
    await invokeTauri('api_save_meeting_summary', {
      meetingId: meeting.id,
      summary: formattedSummary,
    });
    // The save persisted `formattedSummary` as this meeting's stored summary.
    // Remember it (with the display it replaced) so leaving the summary tab
    // can point the displayed summary at the saved content; a tab switch
    // remounts the editor from `aiSummary` and would otherwise rebuild from
    // the pre-edit content the meeting was opened with (the bug a meeting
    // switch hides via its route reload).
    lastSavedSummaryRef.current = {
      payload: formattedSummary,
      displayAtSave: displayedSummaryRef.current,
    };
  }, [meeting.id, meetingTitle]);

  // Converge the displayed summary on the payload the last editor save wrote.
  // The page calls this on the save-guarded tab switch only, right after the
  // save settles and as the summary tab unmounts — so the editor it remounts
  // on the next switch reads the saved edits, not the stale mount-time copy.
  // A no-op when no editor save has run, and when the display already moved
  // past what that save replaced (a regeneration completing in between), so a
  // stale payload never overrides fresher content.
  const syncAiSummaryToSaved = useCallback(() => {
    const saved = lastSavedSummaryRef.current;
    if (!saved) return;
    setAiSummary(prev => (prev === saved.displayAtSave ? saved.payload : prev));
  }, []);

  // Update meeting title from external source (e.g., AI summary)
  const updateMeetingTitle = useCallback((newTitle: string) => {
    console.log('📝 Updating meeting title to:', newTitle);
    setMeetingTitle(newTitle);
    // Keep the row's own date and length: a rename must not blank them.
    const updatedMeetings = sidebarMeetings.map((m: CurrentMeeting) =>
      m.id === meeting.id ? { ...m, title: newTitle } : m
    );
    setMeetings(updatedMeetings);
    setCurrentMeeting({ id: meeting.id, title: newTitle });
  }, [meeting.id, sidebarMeetings, setMeetings, setCurrentMeeting]);

  return {
    // State
    transcripts,
    meetingTitle,
    aiSummary,
    blockNoteSummaryRef,

    // Setters
    setMeetingTitle,
    setAiSummary,

    // Handlers
    handleSummaryChange,
    handleSaveSummary,
    syncAiSummaryToSaved,
    updateMeetingTitle,
  };
}
