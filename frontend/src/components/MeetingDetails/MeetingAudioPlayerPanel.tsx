"use client";

import { useEffect } from 'react';
import { Pause, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import '@/i18n';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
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
}

/** Seconds as `M:SS` (`0:00`, `12:34`) — the clock form of the player row. */
function formatPlayerTime(seconds: number): string {
  const totalSecs = Math.floor(seconds);
  const mins = Math.floor(totalSecs / 60);
  const secs = totalSecs % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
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
 * Floating audio-player bar for a completed meeting's transcript (spec
 * .scratch/meeting-audio-player, tickets 01–02): one translucent, blurred row
 * pinned to the bottom of the transcript panel, floating over the
 * additional-context field while the transcript text scrolls beneath it.
 *
 * Row so far: play/pause, the `0:00 / 12:34` clock and the flex-1 seek slider
 * (dragging scrubs, release keeps playing). The speed group joins with the
 * later ticket. Only this row subscribes to time ticks — the virtualized
 * transcript list never re-renders from `currentTime`.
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

  // Player keyboard (spec stories 5–6): ←/→ seek ±5s, Space toggles playback,
  // but never while the user is typing in a field. Arrow seeks are gated on
  // metadata like the slider is, so keys cannot invent a position the track
  // has not confirmed. `defaultPrevented` leaves room for a focused widget
  // (e.g. the slider thumb's own Arrow handling) to own the key first.
  const { hasAudio, duration, toggle, seekBy } = player;
  useEffect(() => {
    if (!hasAudio) return;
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
  }, [hasAudio, duration, toggle, seekBy]);

  if (!player.hasAudio) return null;

  const label = t(player.isPlaying ? 'meetingDetails.player.pause' : 'meetingDetails.player.play');
  // `--:--` and a disabled slider until loadedmetadata (spec story 19): the
  // hook's duration is null exactly while the element has not reported.
  const totalLabel = player.duration === null ? '--:--' : formatPlayerTime(player.duration);
  const seekLabel = t('meetingDetails.player.seek');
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
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
        {`${formatPlayerTime(player.currentTime)} / ${totalLabel}`}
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
    </div>
  );
}
