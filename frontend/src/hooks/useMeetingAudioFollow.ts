import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Virtualizer } from '@tanstack/react-virtual';
import { findActiveMeetingAudioSegment } from '@/lib/meeting-audio-active-segment';
import type { MeetingAudioControls } from '@/components/MeetingDetails/meeting-audio-controls';
import type { TranscriptSegmentData } from '@/types';

/**
 * The transcript list's side of the ticket-04 follow (spec
 * .scratch/meeting-audio-player): while the meeting audio plays, the segment
 * whose interval covers the playback position is active and the list follows
 * it with a smooth minimal scroll; a manual scroll gesture on the container
 * pauses the follow, and the next player activity (play or seek) resumes it.
 *
 * The tick rule (spec): positions arrive through `subscribeTime`, OUTSIDE
 * React, and the only state here — `activeSegmentId` — is set when the
 * derived segment actually CHANGES. Time ticks within one segment therefore
 * produce no render at all; a crossing produces exactly one, and the
 * memoized rows re-render only for the two rows the highlight moves between.
 */
export interface UseMeetingAudioFollowProps {
  /** The player's published controls, or null outside the meeting panel. */
  controls: MeetingAudioControls | null;
  segments: TranscriptSegmentData[];
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  /** Whether the virtualized branch renders (same threshold as the view). */
  useVirtualization: boolean;
}

export interface UseMeetingAudioFollowReturn {
  /** The segment sounding now, or null. Drives the per-row highlight. */
  activeSegmentId: string | null;
  /**
   * Handlers for the scroll container: any user scroll gesture (wheel,
   * touch, pointer — the scrollbar drag is a container pointerdown too)
   * pauses the follow until the next play/seek.
   */
  pauseFollow: () => void;
}

export function useMeetingAudioFollow({
  controls,
  segments,
  virtualizer,
  useVirtualization,
}: UseMeetingAudioFollowProps): UseMeetingAudioFollowReturn {
  const [activeSegmentId, setActiveSegmentId] = useState<string | null>(null);
  // The row data speaks `timestamp`/`endTime`; the pure matcher speaks
  // `start`/`end`. Map once per segments change (never per tick — mapping
  // thousands of loaded rows on a tick would undo the tick rule), and keep
  // the latest value in a ref so the subscription callbacks never re-register
  // on a pagination append (the useAutoScroll latest-ref pattern).
  const intervals = useMemo(
    () =>
      segments.map(segment => ({
        id: segment.id,
        start: segment.timestamp,
        end: segment.endTime,
      })),
    [segments],
  );
  const intervalsRef = useRef(intervals);
  intervalsRef.current = intervals;
  // Refs the subscription callbacks read: the follow switch lives outside
  // state so pausing costs no render either.
  const activeRef = useRef<string | null>(null);
  const followRef = useRef(true);
  const virtualizerRef = useRef(virtualizer);
  virtualizerRef.current = virtualizer;
  const useVirtualizationRef = useRef(useVirtualization);
  useVirtualizationRef.current = useVirtualization;

  useEffect(() => {
    if (!controls?.hasAudio) {
      // The audio went away under an active row (resolve failure, retry,
      // meeting switch): a stale highlight would lie about what is sounding.
      if (activeRef.current !== null) {
        activeRef.current = null;
        setActiveSegmentId(null);
      }
      return;
    }

    // The follow itself: the same two-channel pattern the find-navigation
    // scroll uses (the virtualized rows are absolutely positioned and
    // unmeasured outside the viewport, so DOM anchors are unreliable there).
    // 'auto'/'nearest' keeps an already-visible row from jumping. One scroll
    // per signal BURST: a timestamp click publishes position + activity +
    // the element's play event synchronously, and restarting three smooth
    // scrolls at the same target would only stutter. The flag clears on the
    // microtask boundary, so separate ticks/seeks (separate tasks) each get
    // their own scroll.
    let followScheduled = false;
    const followActive = () => {
      if (followScheduled) return;
      followScheduled = true;
      queueMicrotask(() => {
        followScheduled = false;
      });
      const id = activeRef.current;
      if (!id) return;
      if (useVirtualizationRef.current) {
        const index = intervalsRef.current.findIndex(interval => interval.id === id);
        if (index >= 0) {
          virtualizerRef.current.scrollToIndex(index, { align: 'auto', behavior: 'smooth' });
        }
      } else {
        // Headless-safe (the repo's split-view precedent shims a partial
        // `document`): every DOM step is optional — a test environment
        // without the anchor simply skips the scroll.
        const anchor =
          typeof document !== 'undefined' ? document.getElementById?.(`segment-${id}`) : null;
        anchor?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      }
    };

    const onTime = (seconds: number) => {
      const next = findActiveMeetingAudioSegment(seconds, intervalsRef.current);
      if (next === activeRef.current) return; // the tick rule: only crossings
      activeRef.current = next;
      setActiveSegmentId(next);
      if (followRef.current) followActive();
    };

    const onActivity = () => {
      // play/seek from the player (or a row timestamp) re-arms the follow —
      // spec story 14 — and immediately recenters on the current segment;
      // the seek's own position publish ran first, so activeRef is current.
      followRef.current = true;
      followActive();
    };

    const unsubscribeTime = controls.subscribeTime(onTime);
    const unsubscribeActivity = controls.subscribeActivity(onActivity);
    return () => {
      unsubscribeTime();
      unsubscribeActivity();
    };
  }, [controls]);

  const pauseFollow = useCallback(() => {
    followRef.current = false;
  }, []);

  return { activeSegmentId, pauseFollow };
}
