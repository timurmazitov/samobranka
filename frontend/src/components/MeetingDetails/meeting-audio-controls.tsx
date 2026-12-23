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
   * Whether the element is playing now. Published for the cue button's
   * playing state (speaker voice preview, ticket 03): the auto-pause at the
   * cue's end and a rejected play (file broken or gone — the player panel's
   * inline error then owns the failure, spec story 19) reach the button
   * through the element's own events. Flips only on user-driven
   * play/pause/ended, never on time ticks, so the one extra context render
   * per press stays within the tick rule's budget.
   */
  isPlaying: boolean;
  /**
   * Seek to `seconds` from the recording start and start playing. Playback
   * continues to the end of the recording (spec story 11).
   */
  seekTo: (seconds: number) => void;
  /** Raw playback positions (every `timeupdate` and immediate seek). */
  subscribeTime: (listener: (seconds: number) => void) => () => void;
  /** Player activities: a play that starts playback, and every seek. */
  subscribeActivity: (listener: () => void) => () => void;
  /**
   * Play the bounded segment `[startSeconds, endSeconds)` on the same element
   * (speaker voice preview, spec .scratch/speaker-voice-preview ticket 03):
   * forwarded verbatim from the hook, so the speakers panel — hoisted into
   * the split view's toolbar bar — drives the SAME media element as the rows.
   * Without a resolved element the call re-runs the hook's resolve attempt,
   * so a missing or broken file surfaces through the player panel's inline
   * error (spec story 19) — the cue button never needs an audio gate.
   */
  playSegment: (startSeconds: number, endSeconds: number) => void;
  /**
   * Pause and leave segment mode in one call (forwarded from the hook):
   * closing the speakers sheet runs it so no sound stays behind the panel.
   */
  stopSegment: () => void;
}

// The setter half is kept out of the consumer surface: rows read only the
// controls, and nothing but the player panel may publish them.
const PublishContext = createContext<
  ((controls: MeetingAudioControls | null) => void) | null
>(null);

const ControlsContext = createContext<MeetingAudioControls | null>(null);

/**
 * The paired provider the meeting view renders around the player panel, the
 * transcript rows, and — since the speaker voice preview (ticket 03) — the
 * toolbar subtree `usePanelToolbar` hoists into the split view's bar. The
 * published value changes only when the panel's memoized controls change
 * (the `hasAudio` flip and the playing-state flips the cue button reads),
 * so time ticks never re-render this subtree.
 *
 * Nested outlets pass their children through instead of starting a second
 * provider: the meeting page mounts the outlet at `MeetingDetailsSplitView`
 * so the hoisted toolbar (SpeakersPanel) and the panel subtree share ONE
 * provider, while `TranscriptPanel` keeps rendering its own outlet for
 * standalone use (tests, non-split hosts) — whichever outlet is outermost
 * owns the publication.
 */
export function MeetingAudioControlsOutlet({ children }: { children: ReactNode }) {
  // Hoisted inside another outlet (the split view lifted one): its provider
  // already covers this subtree, and a nested pair would shadow it — the
  // player would publish into the inner context while the toolbar consumers
  // read the outer one. Pass through instead.
  const outerSetControls = useContext(PublishContext);
  const [controls, setControls] = useState<MeetingAudioControls | null>(null);
  if (outerSetControls) return <>{children}</>;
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
