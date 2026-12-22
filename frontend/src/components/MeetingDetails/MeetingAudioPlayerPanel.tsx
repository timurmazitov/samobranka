"use client";

import { useMemo } from 'react';
import { Pause, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import '@/i18n';
import { Button } from '@/components/ui/button';
import {
  useMeetingAudioPlayer,
  type MeetingAudioMediaElement,
} from '@/hooks/useMeetingAudioPlayer';
import { usePublishMeetingAudioControls } from './meeting-audio-controls';

interface MeetingAudioPlayerPanelProps {
  /** The meeting folder holding the recording; null until the page has it. */
  folderPath?: string | null;
  /** Panel seams, forwarded to the hook so component tests can inject fakes. */
  invokeImpl?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  createMediaElement?: () => MeetingAudioMediaElement;
  toAssetUrl?: (filePath: string) => string;
}

/**
 * Floating audio-player bar for a completed meeting's transcript (spec
 * .scratch/meeting-audio-player, ticket 01): one translucent, blurred row
 * pinned to the bottom of the transcript panel, floating over the
 * additional-context field while the transcript text scrolls beneath it.
 *
 * Ticket 01 ships the play/pause control only; time labels, the seek slider
 * and the speed group arrive with the later player tickets in the same row.
 *
 * The panel is invisible until the meeting's audio file resolves through
 * `get_meeting_audio_path` (hook contract): no folder, no file, or a failed
 * resolve all render nothing, never a dead play button.
 */
export function MeetingAudioPlayerPanel({
  folderPath,
  invokeImpl,
  createMediaElement,
  toAssetUrl,
}: MeetingAudioPlayerPanelProps) {
  const { t } = useTranslation();
  const player = useMeetingAudioPlayer({ folderPath, invokeImpl, createMediaElement, toAssetUrl });

  // The row timestamps seek this very element (ticket 03): the controls the
  // rows read through the transcript panel's outlet are memoized from the
  // hook's stable `seekTo` and flip once when the audio resolves — never on
  // time ticks (spec tick rule; see meeting-audio-controls.tsx).
  const controls = useMemo(
    () => ({ hasAudio: player.hasAudio, seekTo: player.seekTo }),
    [player.hasAudio, player.seekTo],
  );
  usePublishMeetingAudioControls(controls);

  if (!player.hasAudio) return null;

  const label = t(player.isPlaying ? 'meetingDetails.player.pause' : 'meetingDetails.player.play');
  return (
    <div
      data-audio-player-panel="true"
      className="absolute inset-x-0 bottom-0 z-10 flex items-center gap-2 border-t border-border bg-card/80 px-3 py-2 backdrop-blur-sm"
    >
      <Button
        type="button"
        size="icon"
        variant="ghost"
        onClick={player.toggle}
        aria-label={label}
        title={label}
      >
        {player.isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
      </Button>
    </div>
  );
}
