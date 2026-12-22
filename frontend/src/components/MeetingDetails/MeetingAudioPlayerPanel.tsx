"use client";

import { Pause, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import '@/i18n';
import { Button } from '@/components/ui/button';
import {
  MEETING_AUDIO_PLAYBACK_RATES,
  type MeetingAudioPlaybackRateStore,
} from '@/lib/meeting-audio-playback-rate';
import {
  useMeetingAudioPlayer,
  type MeetingAudioMediaElement,
} from '@/hooks/useMeetingAudioPlayer';

interface MeetingAudioPlayerPanelProps {
  /** The meeting folder holding the recording; null until the page has it. */
  folderPath?: string | null;
  /** Panel seams, forwarded to the hook so component tests can inject fakes. */
  invokeImpl?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  createMediaElement?: () => MeetingAudioMediaElement;
  toAssetUrl?: (filePath: string) => string;
  /** Rate-store seam (diarizationPassStore pattern), forwarded to the hook. */
  playbackRateStore?: MeetingAudioPlaybackRateStore;
}

/**
 * Floating audio-player bar for a completed meeting's transcript (spec
 * .scratch/meeting-audio-player, ticket 01): one translucent, blurred row
 * pinned to the bottom of the transcript panel, floating over the
 * additional-context field while the transcript text scrolls beneath it.
 *
 * Ticket 01 ships the play/pause control; ticket 05 adds the speed group
 * (1x | 1.5x | 2x); time labels and the seek slider arrive with the later
 * player tickets in the same row.
 *
 * The panel is invisible until the meeting's audio file resolves through
 * `get_meeting_audio_path` (hook contract): no folder or no file renders
 * nothing, never a dead play button. Once the meeting has been playing, a
 * file error — the command failing, a decode failure, the file vanishing —
 * swaps the controls for an inline message with a retry button (ticket 06);
 * retry re-resolves the path and attempts to play again, no toasts.
 */
export function MeetingAudioPlayerPanel({
  folderPath,
  invokeImpl,
  createMediaElement,
  toAssetUrl,
  playbackRateStore,
}: MeetingAudioPlayerPanelProps) {
  const { t } = useTranslation();
  const player = useMeetingAudioPlayer({
    folderPath,
    invokeImpl,
    createMediaElement,
    toAssetUrl,
    playbackRateStore,
  });

  if (!player.hasAudio && !player.error) return null;

  // File failed to resolve, load, or play (ticket 06): an inline, translated
  // message with retry instead of controls that would do nothing. No toasts
  // and no backend detail — the message must not leak private meeting paths.
  if (player.error) {
    return (
      <div
        data-audio-player-panel="true"
        className="absolute inset-x-0 bottom-0 z-10 flex items-center gap-2 border-t border-border bg-card/80 px-3 py-2 backdrop-blur-sm"
      >
        <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
          {t('meetingDetails.player.error')}
        </span>
        <Button type="button" size="sm" variant="outline" onClick={player.retry}>
          {t('meetingDetails.player.retry')}
        </Button>
      </div>
    );
  }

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

      {/* Speed group (ticket 05): one row of the three native-rate choices
          (pitch preserved; the WebView's own playbackRate, no custom
          time-stretch). The selection lives in the app-memory store, so the
          next meeting opens at the same speed. `hidden @[22rem]:flex`
          collapses it last on a narrow panel (the repo's secondary-control
          breakpoint in this @container): play and the time scale stay
          usable at widths where the group is already gone. */}
      <div
        role="group"
        aria-label={t('meetingDetails.player.speed')}
        className="hidden items-center gap-1 @[22rem]:flex"
      >
        {MEETING_AUDIO_PLAYBACK_RATES.map(rate => (
          <Button
            key={rate}
            type="button"
            size="sm"
            variant={player.playbackRate === rate ? 'secondary' : 'ghost'}
            className="px-2 text-xs"
            aria-pressed={player.playbackRate === rate}
            aria-label={t('meetingDetails.player.speedTooltip', { rate: `${rate}x` })}
            title={t('meetingDetails.player.speedTooltip', { rate: `${rate}x` })}
            onClick={() => player.setPlaybackRate(rate)}
          >
            {`${rate}x`}
          </Button>
        ))}
      </div>
    </div>
  );
}
