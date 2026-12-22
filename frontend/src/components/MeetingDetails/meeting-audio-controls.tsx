'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

/**
 * The player controls flow between the meeting transcript panel's two
 * subtrees: the floating player owns the single media element (it lives in
 * `MeetingAudioPlayerPanel`, which calls the player hook), while the rows —
 * rendered by `VirtualizedTranscriptView` in a sibling subtree — need its
 * seek-and-play. `TranscriptPanel` wraps both subtrees in
 * `MeetingAudioControlsOutlet` (house precedent: `panel-toolbar.tsx`'s
 * outlet); the panel registers its controls with
 * `usePublishMeetingAudioControls` and rows read them with
 * `useMeetingAudioControls`, so the panel and the rows always drive the SAME
 * media element instance.
 *
 * Rows never see the hook's time state: the published value carries the
 * stable callback identity and the one-time `hasAudio` flip only, so the
 * virtualized list does not re-render on player time ticks (spec
 * .scratch/meeting-audio-player, tick rule). The ticket-04 follow consumes
 * the position through `subscribeTime`/`subscribeActivity` instead — raw
 * publishes outside React, delivered at most once per listener per publish —
 * so a tick re-renders nothing until the derived active segment actually
 * changes. Outside a meeting transcript panel — the live recording page —
 * the context is null and rows keep their inert plain-text timestamps.
 */

/**
 * What a transcript row needs from the meeting audio player: the stable
 * seek-and-play callback (ticket 03's timestamp click), the resolve gate
 * (`hasAudio`) so a row never advertises a click that goes nowhere, and the
 * ticket-04 position channels: `subscribeTime` delivers every playback
 * position (ticks and seeks) for the list to derive the active segment, and
 * `subscribeActivity` delivers play/seek moments, on which the list resumes
 * its follow-scroll after a manual-scroll pause.
 */
export interface MeetingAudioControls {
  /** Whether the meeting's audio resolved; false until the panel knows. */
  hasAudio: boolean;
  /**
   * Seek to `seconds` from the recording start and start playing. Playback
   * continues to the end of the recording (spec story 11).
   */
  seekTo: (seconds: number) => void;
  /** Raw playback positions (every `timeupdate` and immediate seek). */
  subscribeTime: (listener: (seconds: number) => void) => () => void;
  /** Player activities: a play that starts playback, and every seek. */
  subscribeActivity: (listener: () => void) => () => void;
}

// The setter half is kept out of the consumer surface: rows read only the
// controls, and nothing but the player panel may publish them.
const PublishContext = createContext<
  ((controls: MeetingAudioControls | null) => void) | null
>(null);

const ControlsContext = createContext<MeetingAudioControls | null>(null);

/**
 * The paired provider `TranscriptPanel` renders around the player panel and
 * the transcript view. The published value changes only when the panel's
 * memoized controls change (the one-time `hasAudio` flip), so time ticks
 * never re-render this subtree.
 */
export function MeetingAudioControlsOutlet({ children }: { children: ReactNode }) {
  const [controls, setControls] = useState<MeetingAudioControls | null>(null);
  return (
    <PublishContext.Provider value={setControls}>
      <ControlsContext.Provider value={controls}>
        {children}
      </ControlsContext.Provider>
    </PublishContext.Provider>
  );
}

/** The panel's player controls, or null outside the meeting transcript panel. */
export function useMeetingAudioControls(): MeetingAudioControls | null {
  return useContext(ControlsContext);
}

/**
 * Publishes the player panel's controls to the rows while the panel is
 * mounted; the unmount cleanup withdraws them, so a panel that disappears
 * with the audio (or the tab) leaves no click that would seek a dead
 * element. `controls` must be identity-stable in the caller (memoized): the
 * effect re-registers per render like `usePanelToolbar`, and a stable object
 * makes the provider's setState bail out.
 */
export function usePublishMeetingAudioControls(controls: MeetingAudioControls): void {
  const setControls = useContext(PublishContext);
  useEffect(() => {
    if (!setControls) return;
    setControls(controls);
    return () => setControls(null);
  });
}
