"use client";

import { useEffect, useMemo } from 'react';
import { FolderOpen, Pause, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import '@/i18n';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { MEETING_AUDIO_PLAYBACK_RATES } from '@/lib/meeting-audio-playback-rate';
import {
  useMeetingAudioPlayer,
  type MeetingAudioPlayerOverrides,
} from '@/hooks/useMeetingAudioPlayer';
import { formatTranscriptTime } from '@/lib/transcript-format';
import { usePublishMeetingAudioControls } from './meeting-audio-controls';

interface MeetingAudioPlayerPanelProps {
  /** The meeting folder holding the recording; null until the page has it. */
  folderPath?: string | null;
  /** Opens the meeting's recording folder (the row's rightmost button). */
  onOpenMeetingFolder: () => Promise<void>;
  /**
   * The hook's seams as one bundle (command call, media-element factory,
   * asset-URL conversion, app-memory rate store), forwarded verbatim so
   * component tests inject fakes — and so the transcript panel threads one
   * prop instead of four parallel ones.
   */
  playerOverrides?: MeetingAudioPlayerOverrides;
}

/** Whether the keydown arrived from an editable field; its keys stay its own
 *  (typing in the additional-context textarea must keep working, spec 02).
 *  Duck-typed, not `instanceof HTMLElement`: the hook tests run headless. */
function isEditableTarget(target: EventTarget | null): boolean {
  const node = target as (EventTarget & { tagName?: string; isContentEditable?: boolean }) | null;
  if (!node) return false;
  const tag = node.tagName ?? '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || node.isContentEditable === true;
}

/**
 * Audio-player footer for a completed meeting's transcript (spec
 * .scratch/meeting-audio-player, tickets 01, 02 and 05): one solid row in
 * the transcript panel's normal flow, between the scrolling rows and the
 * additional-context field, so the transcript text can never sit under it.
 *
 * Row: play/pause, the `0:00 / 12:34` clock and the flex-1 seek slider
 * (dragging scrubs, release keeps playing — ticket 02), then the speed group
 * (1x | 1.5x | 2x, ticket 05), then the recording-folder button as the
 * rightmost control (moved out of the top toolbar; it stays available even
 * while the file error shows — the folder exists regardless of the audio).
 * Only this row subscribes to time ticks — the virtualized transcript list
 * never re-renders from `currentTime`.
 *
 * The panel is invisible until the meeting's audio file resolves through
 * `get_meeting_audio_path_command` (hook contract): no folder or no file renders
 * nothing, never a dead play button. Once the meeting has been playing, a
 * file error — the command failing, a decode failure, the file vanishing —
 * swaps the controls for an inline message with a retry button (ticket 06);
 * retry re-resolves the path and attempts to play again, no toasts.
 */
export function MeetingAudioPlayerPanel({
  folderPath,
  onOpenMeetingFolder,
  playerOverrides,
}: MeetingAudioPlayerPanelProps) {
  const { t } = useTranslation();
  const player = useMeetingAudioPlayer({
    folderPath,
    ...playerOverrides,
  });

  // The row timestamps seek this very element (ticket 03): the controls the
  // rows read through the transcript panel's outlet are memoized from the
  // hook's stable `seekTo` and flip once when the audio resolves — never on
  // time ticks (spec tick rule; see meeting-audio-controls.tsx). The
  // ticket-04 subscriptions join the same stable bundle: the list consumes
  // raw positions outside React, so ticks stay out of every render. The
  // speaker voice preview's segment seam (ticket 03) rides the same bundle so
  // the cue button in the hoisted toolbar drives the SAME element; `isPlaying`
  // rides it too (the cue's playing icon) and flips only on user play/pause/
  // ended, never on a tick. Published before the early returns: a row click
  // follows the same visibility the panel has, and publishing is an effect, so
  // it must not skip a render.
  const controls = useMemo(
    () => ({
      hasAudio: player.hasAudio,
      isPlaying: player.isPlaying,
      seekTo: player.seekTo,
      subscribeTime: player.subscribeTime,
      subscribeActivity: player.subscribeActivity,
      playSegment: player.playSegment,
      stopSegment: player.stopSegment,
    }),
    [
      player.hasAudio,
      player.isPlaying,
      player.seekTo,
      player.subscribeTime,
      player.subscribeActivity,
      player.playSegment,
      player.stopSegment,
    ],
  );
  usePublishMeetingAudioControls(controls);

  // Player keyboard (spec stories 5–6): ←/→ seek ±5s, Space toggles playback,
  // but never while the user is typing in a field. Arrow seeks are gated on
  // metadata like the slider is, so keys cannot invent a position the track
  // has not confirmed. `defaultPrevented` leaves room for a focused widget
  // (e.g. the slider thumb's own Arrow handling) to own the key first. While
  // the file error is shown (ticket 06) the controls are replaced, so the
  // shortcuts must stay inert too.
  const { hasAudio, error, duration, toggle, seekBy } = player;
  useEffect(() => {
    if (!hasAudio || error) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      if (event.key === ' ') {
        // A focused button (play/pause itself) activates on Space natively;
        // handling it here would toggle twice.
        const tag = (event.target as { tagName?: string } | null)?.tagName;
        if (tag === 'BUTTON' || tag === 'A') return;
        event.preventDefault();
        toggle();
      } else if (event.key === 'ArrowRight' && duration !== null) {
        event.preventDefault();
        seekBy(5);
      } else if (event.key === 'ArrowLeft' && duration !== null) {
        event.preventDefault();
        seekBy(-5);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasAudio, error, duration, toggle, seekBy]);

  if (!player.hasAudio && !player.error) return null;

  // The recording-folder button (moved out of the top toolbar's transcript
  // button group): the row's rightmost control, an icon-only ghost button in
  // the neighbors' style. It stays in BOTH renders — a meeting whose audio
  // file broke still has a folder worth opening — and it never collapses on
  // a narrow panel: with the toolbar button gone, this is the only door left.
  const folderLabel = t('transcript.openRecordingFolder');
  const folderButton = (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      className="shrink-0"
      onClick={() => {
        void onOpenMeetingFolder();
      }}
      aria-label={folderLabel}
      title={folderLabel}
    >
      <FolderOpen className="h-4 w-4" />
    </Button>
  );

  // File failed to resolve, load, or play (ticket 06): an inline, translated
  // message with retry instead of controls that would do nothing — the whole
  // control row (clock, slider, speed group) is replaced. No toasts and no
  // backend detail — the message must not leak private meeting paths.
  if (player.error) {
    return (
      <div
        data-audio-player-panel="true"
        className="flex shrink-0 items-center gap-2 border-t border-border bg-card px-3 py-2"
      >
        <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
          {t('meetingDetails.player.error')}
        </span>
        <Button type="button" size="sm" variant="outline" onClick={player.retry}>
          {t('meetingDetails.player.retry')}
        </Button>
        {folderButton}
      </div>
    );
  }

  const label = t(player.isPlaying ? 'meetingDetails.player.pause' : 'meetingDetails.player.play');
  // `--:--` and a disabled slider until loadedmetadata (spec story 19): the
  // hook's duration is null exactly while the element has not reported. The
  // shared formatter's unpadded form is the row's `0:00 / 12:34` clock.
  const totalLabel = player.duration === null
    ? '--:--'
    : formatTranscriptTime(player.duration, { padMinutes: false });
  const seekLabel = t('meetingDetails.player.seek');
  return (
    <div
      data-audio-player-panel="true"
      className="flex shrink-0 items-center gap-2 border-t border-border bg-card px-3 py-2"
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
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
        {`${formatTranscriptTime(player.currentTime, { padMinutes: false })} / ${totalLabel}`}
      </span>
      <Slider
        aria-label={seekLabel}
        className="flex-1"
        value={[player.currentTime]}
        max={player.duration ?? 0}
        step={1}
        disabled={player.duration === null}
        onValueChange={([seconds]) => player.seek(seconds)}
        onValueCommit={([seconds]) => player.seek(seconds)}
      />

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
      {folderButton}
    </div>
  );
}
