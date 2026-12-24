'use client';

import { useCallback, useRef, useReducer, startTransition, useEffect, useMemo, useState, memo } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { Check, ListChecks, Trash2, Users } from "lucide-react";
import { Button } from "./ui/button";
import { ConfirmationModal } from "./ConfirmationModel/confirmation-modal";
import { useAutoScroll } from "@/hooks/useAutoScroll";
import { useTranscriptStreaming } from "@/hooks/useTranscriptStreaming";
import { ConfidenceIndicator } from "./ConfidenceIndicator";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { RecordingStatusBar } from "./RecordingStatusBar";
import { motion, AnimatePresence } from "framer-motion";
import { MeetingSpeaker, TranscriptSegmentData } from "@/types";
import {
    formatRecordingTime,
    formatSpeakerDisplayLabel,
    isDiarizationSpeakerLabel,
    orderMeetingSpeakersForChip,
} from "@/lib/transcript-format";
import '@/i18n';
import { normalizeTranscriptText } from '@/lib/transcript-format';
import type { Match } from '@/hooks/meeting-details/useFindReplace';
import { useMeetingAudioControls } from './MeetingDetails/meeting-audio-controls';
import { useMeetingAudioFollow } from '@/hooks/useMeetingAudioFollow';

/** Presentational slice of a find match for one row, memo-stable per list. */
interface HighlightRange {
    from: number;
    to: number;
}

export interface VirtualizedTranscriptViewProps {
    /** Transcript segments to display */
    segments: TranscriptSegmentData[];
    /** Whether recording is in progress */
    isRecording?: boolean;
    /** Whether recording is paused */
    isPaused?: boolean;
    /** Whether processing/finalizing transcription */
    isProcessing?: boolean;
    /** Whether stopping */
    isStopping?: boolean;
    /** Enable streaming effect for latest segment */
    enableStreaming?: boolean;
    /** Show confidence indicators */
    showConfidence?: boolean;
    /** Completely disable auto-scroll behavior (for meeting details page) */
    disableAutoScroll?: boolean;

    // Pagination props (infinite scroll)
    hasMore?: boolean;
    isLoadingMore?: boolean;
    totalCount?: number;
    loadedCount?: number;
    onLoadMore?: () => void;

    /**
     * Speakers of this meeting (label + assigned name). When provided and
     * non-empty, a diarized row's chip becomes a dropdown that reassigns
     * that single row. The live panel passes nothing, so it stays inert.
     */
    meetingSpeakers?: MeetingSpeaker[];
    /** Called after a row's speaker was changed and refetched from the backend. */
    onSpeakerChange?: (transcriptId: string, label: string | null) => void | Promise<void>;
    /**
     * Called to save a row's edited text; the meeting page routes it to the
     * pagination hook, which updates the row optimistically and rolls it back
     * on failure, rethrowing so the row can toast. The live panel passes
     * nothing, so rows stay inert.
     */
    onTextEdited?: (transcriptId: string, text: string) => void | Promise<void>;
    /**
     * Called to delete one speech segment; the meeting page routes it to the
     * pagination hook, which removes the row optimistically and rolls it back
     * on failure, rethrowing so the row can toast. The live panel passes
     * nothing, so rows stay inert. A single click deletes immediately: the
     * spec asks for no confirmation for one segment.
     */
    onSegmentDeleted?: (transcriptId: string) => void | Promise<void>;
    /**
     * Whether a diarization pass is running for this meeting. The meeting page
     * reads it from the shared pass store; rows fold it into the edit gate so
     * an edit cannot race the pass's row reload.
     */
    isDiarizing?: boolean;
    /**
     * Whether a retranscription is running for this meeting. Like diarization
     * it rewrites rows from the audio, so deletion closes while it runs (the
     * same gate as editing, per the spec).
     */
    isRetranscribing?: boolean;

    // Bulk selection mode (ticket 02, meeting page only). The page owns the
    // id set (useTranscriptSelection): the view stays shared with the live
    // recording page, which gets none of these props and renders unchanged.
    // While `selectionMode` is on, rows show a checkbox, and the action bar
    // offers «Удалить (N)»; a batch over N>1 asks first (spec: single never
    // confirms). Gates fold into `allowDelete` — recording, diarization and
    // retranscription close the whole mode, like single delete.
    /** Whether the «Выделение» mode is on. */
    selectionMode?: boolean;
    /** The selected segment ids (selection order), owned by the page. */
    selectedIds?: string[];
    /** Flip one row's checkbox. */
    onToggleSelected?: (transcriptId: string) => void;
    /**
     * Delete the given ids as one batch; the host chain (page → pagination
     * hook) owns the optimistic removal, persistence and rollback and rejects
     * on failure so the bar toasts. Absent on the live panel.
     */
    onSegmentsBulkDeleted?: (transcriptIds: string[]) => void | Promise<void>;
    /**
     * Leave the selection mode and clear the id set (ticket 04): the pencil
     * calls it before opening an inline editor, so the two bulk modes over
     * the same rows never run together. Absent on the live panel.
     */
    onExitSelection?: () => void;
    /**
     * «Выделить всё видимое» (ticket 03): the host marks every LOADED row
     * (or clears when all of them are already marked). Absent on the live
     * panel, and while the mode's gates are closed.
     */
    onSelectAllVisible?: () => void;
    /**
     * By-speaker selection (ticket 03): the host marks the loaded segments
     * carrying this diarization label — never the panel's whole-meeting
     * `segment_count`, which would lie in «Удалить (N)».
     */
    onSelectBySpeaker?: (label: string) => void;
    /**
     * Ctrl/Shift-click on a row (ticket 03, file-manager semantics): Ctrl
     * reuses `onToggleSelected` (the checkbox's path); Shift asks the host
     * for the range from the last selected row to this one. Plain clicks
     * never select — the text stays selectable.
     */
    onRowRangeSelect?: (transcriptId: string, modifiers: { shift: boolean }) => void;
    /**
     * Delete-key seam (ticket 03): the page's single document listener
     * bumps this nonce instead of owning the confirmation, so the Delete
     * key presses the very same «Удалить (N)» path (house precedent:
     * FindReplacePanel's focusNonce). 0 means «no request yet».
     */
    bulkDeleteNonce?: number;

    // Find & replace (meeting page). `findOpen` is the mode switch: while it
    // is true rows show their raw text and get <mark>s from `findMatches`.
    // Both render branches share the row component, so highlighting lives
    // there — an empty list is «panel open, this row has no hits».
    findOpen?: boolean;
    findMatches?: Match[];
    /** Index into `findMatches` the panel points at; drawn apart from the rest. */
    findActiveIndex?: number;
}

// Threshold for enabling virtualization (below this, use simple rendering)
const VIRTUALIZATION_THRESHOLD = 10;

// Display label for a meeting speaker used in the row dropdown. Falls back to
// `Speaker N` (taken from the label suffix) when the label has no name.
function formatMeetingSpeakerLabel(speaker: MeetingSpeaker): string {
    return formatSpeakerDisplayLabel(speaker.label, speaker.speaker_name ?? undefined)
        ?? speaker.label;
}

// Helper function to remove filler words and repetitions
function cleanStopWords(text: string): string {
    const stopWords = ['uh', 'um', 'er', 'ah', 'hmm', 'hm', 'eh', 'oh'];

    let cleanedText = text;
    stopWords.forEach(word => {
        const pattern = new RegExp(`\\b${word}\\b[,\\s]*`, 'gi');
        cleanedText = cleanedText.replace(pattern, ' ');
    });

    return cleanedText.replace(/\s+/g, ' ').trim();
}

// A row's find-panel ranges rendered as <mark>s. The active match — the one
// the panel's counter points at — is drawn distinctly so the user can see
// where they are in the list. The ranges carry no active flag: the row is
// handed the active match separately (a stable member of the match list), so
// ↑/↓ re-renders only the two rows the position moves between — the range
// arrays stay identity-stable for the whole list.
function renderHighlightedText(text: string, highlights: HighlightRange[], activeMatch: Match | null) {
    const nodes: React.ReactNode[] = [];
    let cursor = 0;
    highlights.forEach((range, index) => {
        if (range.from > cursor) {
            nodes.push(text.slice(cursor, range.from));
        }
        const active = activeMatch !== null
            && range.from === activeMatch.from
            && range.to === activeMatch.to;
        nodes.push(
            <mark
                key={`${range.from}-${range.to}-${index}`}
                className={active
                    ? 'bg-yellow-300 text-gray-900 rounded-sm dark:bg-yellow-400/50 dark:text-yellow-50'
                    : 'bg-yellow-100 text-gray-900 rounded-sm dark:bg-yellow-500/25 dark:text-yellow-100'}
            >
                {text.slice(range.from, range.to)}
            </mark>,
        );
        cursor = range.to;
    });
    if (cursor < text.length) {
        nodes.push(text.slice(cursor));
    }
    return nodes;
}

// A stable empty list so rows without matches keep their memo identity while
// the find panel is open (defined-but-empty highlights mean «raw display»).
const NO_HIGHLIGHTS: HighlightRange[] = [];

// The failure toast shared by the single delete and the bulk delete: the raw
// failure (possibly a driver-level message carrying transcript content)
// belongs in the logs only — the toast carries translated strings. The
// console message separates the two paths in the logs, and the key pair
// chooses the singular (row) versus the bulk (plural) wording.
function toastDeleteFailure(
    error: unknown,
    consoleMessage: string,
    titleKey: string,
    descriptionKey: string,
    t: TFunction,
): void {
    console.error(consoleMessage, error);
    toast.error(t(titleKey), {
        description: t(descriptionKey),
    });
}

// Memoized transcript segment component
const TranscriptSegment = memo(function TranscriptSegment({
    id,
    timestamp,
    endTime,
    text,
    confidence,
    speaker,
    speakerName,
    isStreaming,
    showConfidence,
    meetingSpeakers,
    onSpeakerChange,
    allowSpeakerEdit,
    onTextEdited,
    allowTextEdit,
    onSegmentDeleted,
    allowDelete,
    selectionMode,
    isSelected,
    onToggleSelected,
    onRowRangeSelect,
    onExitSelection,
    highlights,
    activeMatch,
    isActive,
}: {
    id: string;
    /** Recording-relative start in seconds; undefined = no timecode (plain text). */
    timestamp?: number;
    /** Recording-relative end in seconds; row data for the ticket-04 highlight. */
    endTime?: number;
    text: string;
    confidence?: number;
    speaker?: string;
    speakerName?: string;
    isStreaming: boolean;
    showConfidence: boolean;
    meetingSpeakers?: MeetingSpeaker[];
    onSpeakerChange?: (transcriptId: string, label: string | null) => void | Promise<void>;
    /** False while recording and when the host does not support row edits. */
    allowSpeakerEdit: boolean;
    /** Called to save the row's edited text (host owns optimistic state and rollback); absent on the live panel. */
    onTextEdited?: (transcriptId: string, text: string) => void | Promise<void>;
    /** False while recording; text edits exist only on the meeting page. */
    allowTextEdit: boolean;
    /** Called to delete this segment (host owns optimistic state and rollback); absent on the live panel. */
    onSegmentDeleted?: (transcriptId: string) => void | Promise<void>;
    /** False while recording, diarizing, retranscribing; deletion exists only on the meeting page. */
    allowDelete: boolean;
    /**
     * Whether the bulk selection mode is on for this row: a checkbox leads
     * the row. Already folded with `allowDelete` by the host, so the gates
     * (recording/diarization/retranscription) close the mode uniformly.
     */
    selectionMode?: boolean;
    /** Whether this row is currently selected. */
    isSelected?: boolean;
    /** Flip this row's checkbox; the page owns the id set. Absent on the live panel. */
    onToggleSelected?: (transcriptId: string) => void;
    /**
     * Ctrl/Shift-click on the row's text (ticket 03, file-manager): the row
     * reads the modifiers and routes Ctrl to `onToggleSelected` (the
     * checkbox's path) and Shift here, for the host's range from the last
     * selected row. The text <p>'s click handler exists only while the row
     * is selectable AND this callback is present — without them plain clicks
     * stay free for ordinary text selection.
     */
    onRowRangeSelect?: (transcriptId: string, modifiers: { shift: boolean }) => void;
    /**
     * Leave the selection mode and clear the id set (ticket 04): the pencil
     * asks the host to drop the mode before opening the editor. Absent on
     * the live panel.
     */
    onExitSelection?: () => void;
    /**
     * Find-panel ranges for this row. `undefined` means the panel is closed:
     * the normal filler-cleaned display. An array (possibly empty) means the
     * panel is open: the row shows its RAW text so the ranges are honest,
     * with `<mark>`s over them. Identity-stable per match list so memoized
     * rows only re-render when their own highlights change.
     */
    highlights?: HighlightRange[];
    /**
     * The row's match the panel's counter points at, drawn apart from the
     * rest; null while no match of this row is active. A stable member of the
     * match list, passed separately from `highlights` (which never carries an
     * active flag) so ↑/↓ re-renders only the two rows it moves between.
     */
    activeMatch?: Match | null;
    /**
     * Whether the meeting audio player is sounding THIS row now (ticket 04).
     * Derived by the list once per segment crossing — never per time tick —
     * and passed as a plain boolean, so memoized rows re-render only for the
     * two rows the highlight moves between (the `activeMatch` pattern).
     */
    isActive?: boolean;
}) {
    const { t } = useTranslation();

    // While the find panel is open the row shows its raw text: the panel
    // matches on the stored text, so cleaning filler words here would shift
    // everything after the first filler and the highlight ranges would point
    // at the wrong characters. Closing the panel clears `highlights` and the
    // cleaned display comes back.
    const panelOpen = highlights !== undefined;
    const displayText = panelOpen
        ? (text.trim() === '' ? t('transcript.silence') : text)
        : (cleanStopWords(text) || (text.trim() === '' ? t('transcript.silence') : text));

    // The inline editor: a single-line auto-resizing textarea in place of the
    // text, following EditableTitle. It opens only from the hover pencil and
    // is seeded from the RAW text — never the filler-cleaned display — so
    // saving does not silently drop what the user saw.
    const [isEditing, setIsEditing] = useState(false);
    // A mirror of isEditing in a ref: a browser fires focusout when the
    // focused textarea unmounts, and that stale blur handler still closes over
    // the old draft. The ref — shared by every closure of the open editor —
    // says whether an editor is actually open right now.
    const editingRef = useRef(false);
    const [draft, setDraft] = useState('');
    const draftRef = useRef<HTMLTextAreaElement>(null);

    useEffect(() => {
        if (draftRef.current && isEditing) {
            draftRef.current.style.height = 'auto';
            draftRef.current.style.height = `${draftRef.current.scrollHeight}px`;
        }
    }, [draft, isEditing]);

    // The pencil exists only where an editor has a host: the meeting page
    // passes a callback and opens the gate outside recording and streaming.
    const canEditText = allowTextEdit && !!onTextEdited && !isStreaming;

    // The trash follows the same gate shape as the pencil: the host owns the
    // delete path, and a streaming row is still being written by the
    // pipeline. Recording, diarization and retranscription close the gate via
    // `allowDelete`; a single delete never asks for confirmation (spec).
    const canDelete = allowDelete && !!onSegmentDeleted && !isStreaming;

    const handleDelete = async () => {
        if (!onSegmentDeleted) return;
        // The host save path (page → pagination hook) owns the optimistic
        // removal, the persistence and the rollback. A rejected delete
        // rethrows here, and only this row toasts.
        try {
            await onSegmentDeleted(id);
        } catch (error) {
            // The raw failure (possibly a driver-level message) belongs in the
            // logs only: the toast carries just the translated strings, so no
            // private meeting content or database detail can reach the user.
            toastDeleteFailure(
                error,
                'Failed to delete transcript segment:',
                'transcript.deleteSegmentFailed',
                'transcript.deleteSegmentFailedDescription',
                t,
            );
        }
    };

    const saveDraft = async () => {
        if (!onTextEdited || !editingRef.current) return;
        // Close the editor for every save path first: Enter, blur and a late
        // focusout from the unmount all land here, and only the first call —
        // the one that found the editor open — may save.
        editingRef.current = false;
        setIsEditing(false);
        const normalized = normalizeTranscriptText(draft);
        // An unchanged line stores nothing: a no-op Enter must not bump the
        // meeting. An empty draft does reach the host save path, where the
        // backend rejects it as the authority, so the user gets the error toast.
        if (normalized && normalized === text) return;

        // The host save path (page → pagination hook) owns the optimistic
        // update, the persistence and the rollback. A rejected save rethrows
        // here, and only this row toasts.
        try {
            await onTextEdited(id, normalized);
        } catch (error) {
            // The raw failure (possibly a driver-level message) belongs in the
            // logs only: the toast carries just the translated strings, so no
            // private meeting content or database detail can reach the user.
            console.error('Failed to save transcript text:', error);
            toast.error(t('transcript.updateTextFailed'), {
                description: t('transcript.updateTextFailedDescription'),
            });
        }
    };

    // A diarization pass that starts mid-edit must not drop the draft: when
    // the gate closes under an open editor, the draft goes through the same
    // save path as Enter and the editor closes. The effect only watches the
    // gate, so the save lands on the single transition into the closed gate
    // and never loops; an untouched draft closes without a command.
    useEffect(() => {
        if (!allowTextEdit && isEditing) {
            void saveDraft();
        }
        // The gate transition is the trigger; draft and callback are read
        // from the render that flipped it, which is the current draft.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [allowTextEdit]);

    // Mode exclusivity (ticket 04): entering the selection mode over an open
    // editor must not drop the draft either — the same flush-and-close as the
    // diarization gate, watched on the mode itself. It fires only on the
    // transition into the mode, so the pencil opening an editor while the
    // host is dropping the mode never re-triggers it (the mode left, it did
    // not arrive).
    useEffect(() => {
        if (selectionMode && isEditing) {
            void saveDraft();
        }
        // Same rule as the gate effect: the mode transition is the trigger,
        // the draft comes from the render that flipped it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectionMode]);

    // Optimistic row state: set as soon as the user picks an item, cleared
    // once the refetched segment arrives (or on failure).
    const [override, setOverride] = useState<{ speaker?: string; speakerName?: string } | null>(null);
    useEffect(() => {
        setOverride(null);
    }, [speaker, speakerName]);

    const effectiveSpeaker = override ? override.speaker : speaker;
    const effectiveSpeakerName = override ? override.speakerName : speakerName;
    const speakerLabel = formatSpeakerDisplayLabel(effectiveSpeaker, effectiveSpeakerName);

    // The dropdown exists only on the meeting page: the live panel passes no
    // speaker list, and a meeting without labels has nothing to pick.
    // `mic`/`system`/free-form values are not diarization labels, so they stay
    // inert even when the list is present. A row without a label is editable —
    // its current value is "No speaker".
    const canReassign = !effectiveSpeaker || isDiarizationSpeakerLabel(effectiveSpeaker);
    const interactive = allowSpeakerEdit
        && !!onSpeakerChange
        && (meetingSpeakers?.length ?? 0) > 0
        && canReassign;

    const handleSelect = async (label: string | null) => {
        if (!onSpeakerChange) return;
        if (label === (effectiveSpeaker ?? null)) return;

        const selected = label
            ? meetingSpeakers?.find(s => s.label === label)
            : undefined;
        setOverride({ speaker: label ?? undefined, speakerName: selected?.speaker_name ?? undefined });

        try {
            await invoke('api_set_transcript_speaker', { transcriptId: id, label });
            await onSpeakerChange(id, label);
        } catch (error) {
            setOverride(null);
            toast.error(t('transcript.updateSpeakerFailed'), { description: String(error) });
        }
    };

    const chipClassName = "inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300";
    const noSpeakerChipClassName = "inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground";

    const chipTitle = effectiveSpeaker
        ? t('transcript.speakerAttributedDiarization', { speaker: effectiveSpeaker })
        : t('transcript.noSpeakerAttributed');

    const chip = interactive ? (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    className={`${speakerLabel ? chipClassName : noSpeakerChipClassName} cursor-pointer hover:bg-indigo-100 dark:hover:bg-indigo-900`}
                    title={t('transcript.speakerChipClickToChange', { title: chipTitle })}
                >
                    {speakerLabel ?? t('transcript.noSpeaker')}
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
                {meetingSpeakers?.map(item => {
                    const selected = item.label === effectiveSpeaker;
                    return (
                        <DropdownMenuItem
                            key={item.label}
                            onSelect={() => { void handleSelect(item.label); }}
                            className="flex items-center justify-between gap-2"
                        >
                            <span>{formatMeetingSpeakerLabel(item)}</span>
                            {selected && <Check className="h-4 w-4 text-success" />}
                        </DropdownMenuItem>
                    );
                })}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                    onSelect={() => { void handleSelect(null); }}
                    className="flex items-center justify-between gap-2"
                >
                    <span>{t('transcript.noSpeaker')}</span>
                    {!effectiveSpeaker && <Check className="h-4 w-4 text-success" />}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    ) : speakerLabel ? (
        <span className={chipClassName} title={chipTitle}>
            {speakerLabel}
        </span>
    ) : null;

    // The bulk-mode checkbox: it leads the row so the text never shifts when
    // the mode turns on (an absent column would). A streaming row is still
    // written by the pipeline and never selectable, and without the host's
    // toggle (live panel) the mode does not exist.
    const canSelect = selectionMode && allowDelete && !isStreaming && !!onToggleSelected;

    // The meeting audio player (ticket 03): when the transcript panel's
    // player resolved the meeting's audio, the row's time code becomes the
    // seek control — it drives the SAME element the floating panel does,
    // through the shared controls outlet. A row without a start timecode, a
    // meeting without audio, and the live page (no outlet) all keep the
    // plain read-only text. The published value's identity is stable, so
    // player time ticks never re-render the rows.
    const player = useMeetingAudioControls();
    const canSeek = !!player?.hasAudio && timestamp !== undefined;
    const handleTimestampClick = (event: {
        stopPropagation: () => void;
        preventDefault?: () => void;
    }) => {
        // The row's text click owns bulk selection; the time code owns the
        // seek. Stopping here keeps the two gestures independent (spec
        // story 24).
        event.stopPropagation();
        event.preventDefault?.();
        if (timestamp !== undefined) {
            player?.seekTo(timestamp);
        }
    };
    const seekLabel = t('meetingDetails.player.seekToSegment');

    // Ticket 03's file-manager click on the text: the modifier keys only —
    // a plain click stays free for selecting text. Ctrl routes to the
    // checkbox path (`onToggleSelected`), Shift to the host's range handler.
    // The preventDefault keeps Shift-click from dragging a text selection
    // across the range. The text <p> only gets this handler while the row is
    // selectable and the host owns a range handler.
    const handleRowClick = (event: {
        shiftKey: boolean;
        ctrlKey: boolean;
        metaKey: boolean;
        preventDefault?: () => void;
    }) => {
        const shift = event.shiftKey;
        const ctrl = event.ctrlKey || event.metaKey;
        if (!shift && !ctrl) return;
        event.preventDefault?.();
        if (shift) {
            onRowRangeSelect?.(id, { shift: true });
        } else {
            onToggleSelected?.(id);
        }
    };

    return (
        <div id={`segment-${id}`} className="mb-3" data-audio-end-time={endTime} data-audio-active={isActive ? 'true' : undefined}>
            <div
                className={`group flex items-start gap-2 rounded-md transition-colors hover:bg-accent dark:hover:bg-accent${
                    // The sounding row (ticket 04): a primary-tinted fill, the
                    // repo's selection tint (Sidebar's active row), distinct
                    // from the hover accent in BOTH themes.
                    isActive ? ' bg-primary/15 dark:bg-primary/25' : ''
                }`}
            >
                {canSelect && (
                    <input
                        type="checkbox"
                        checked={!!isSelected}
                        onChange={() => onToggleSelected?.(id)}
                        aria-label={t('transcript.selectSegmentAria')}
                        className="mt-1.5 h-4 w-4 flex-shrink-0 cursor-pointer accent-primary"
                    />
                )}
                <Tooltip>
                    <TooltipTrigger asChild>
                        {canSeek ? (
                            <button
                                type="button"
                                onClick={handleTimestampClick}
                                aria-label={seekLabel}
                                title={seekLabel}
                                className="text-xs text-muted-foreground mt-1 flex-shrink-0 min-w-[50px] dark:text-muted-foreground cursor-pointer hover:text-foreground"
                            >
                                {formatRecordingTime(timestamp)}
                            </button>
                        ) : (
                            // The inert form, and the display rows showed
                            // before the ticket-03 click existed: the old
                            // converter coerced a missing start time to 0, so
                            // a no-timecode row reads `[00:00]`, never
                            // `[--:--]` (spec story 23: «как раньше»). The
                            // undefined timestamp stays the internal absence
                            // signal above — the fallback is display-only,
                            // the row keeps no button and no click handler.
                            <span className="text-xs text-muted-foreground mt-1 flex-shrink-0 min-w-[50px] dark:text-muted-foreground">
                                {formatRecordingTime(timestamp ?? 0)}
                            </span>
                        )}
                    </TooltipTrigger>
                    <TooltipContent>
                        {confidence !== undefined && showConfidence && (
                            <ConfidenceIndicator confidence={confidence} showIndicator={showConfidence} />
                        )}
                    </TooltipContent>
                </Tooltip>
                <div className="flex-1">
                    {chip && (
                        <div className="mb-1">
                            {chip}
                        </div>
                    )}
                    {isStreaming ? (
                        <div className="bg-muted border border-border rounded-lg px-3 py-2">
                            <p className="text-base text-foreground leading-relaxed">{displayText}</p>
                        </div>
                    ) : isEditing ? (
                        <textarea
                            ref={draftRef}
                            value={draft}
                            onChange={(e) => setDraft(e.target.value)}
                            onBlur={() => { void saveDraft(); }}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    // Single-line semantics: a transcript stays one
                                    // logical line, so even Shift+Enter never inserts
                                    // a newline (unlike EditableTitle).
                                    e.preventDefault();
                                    if (!e.shiftKey) {
                                        void saveDraft();
                                    }
                                } else if (e.key === 'Escape') {
                                    // Cancel: leave the editor without saving,
                                    // the stored text was never touched. Closing
                                    // through editingRef means a focusout fired
                                    // by the unmount below finds no open editor.
                                    e.preventDefault();
                                    editingRef.current = false;
                                    setIsEditing(false);
                                }
                            }}
                            className="w-full text-base text-foreground leading-relaxed bg-muted border border-border focus:outline-none focus:ring-2 focus:ring-ring dark:focus:ring-ring rounded px-2 py-1 resize-none overflow-hidden"
                            autoFocus
                            rows={1}
                        />
                    ) : (
                        <div className="flex items-start gap-1">
                            <p
                                className="text-base text-foreground leading-relaxed"
                                onClick={canSelect && onRowRangeSelect ? handleRowClick : undefined}
                            >
                                {highlights && highlights.length > 0
                                    ? renderHighlightedText(displayText, highlights, activeMatch ?? null)
                                    : displayText}
                            </p>
                            {canEditText && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        // Exclusivity (ticket 04): an inline
                                        // editor and the selection mode never
                                        // share the rows, so opening one asks
                                        // the host to drop the other first.
                                        onExitSelection?.();
                                        // Seed from the RAW text, never the cleaned display.
                                        setDraft(text);
                                        editingRef.current = true;
                                        setIsEditing(true);
                                    }}
                                    className="opacity-0 group-hover:opacity-100 transition-opacity duration-200 p-1 hover:bg-accent rounded text-muted-foreground dark:hover:bg-accent flex-shrink-0"
                                    title={t('transcript.editTextTooltip')}
                                >
                                    <svg
                                        xmlns="http://www.w3.org/2000/svg"
                                        width="16"
                                        height="16"
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                    >
                                        <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
                                    </svg>
                                </button>
                            )}
                            {canDelete && (
                                <button
                                    type="button"
                                    onClick={() => { void handleDelete(); }}
                                    className="opacity-0 group-hover:opacity-100 transition-opacity duration-200 p-1 hover:bg-accent rounded text-muted-foreground dark:hover:bg-accent flex-shrink-0"
                                    title={t('transcript.deleteSegmentTooltip')}
                                    aria-label={t('transcript.deleteSegmentTooltip')}
                                >
                                    <Trash2 width={16} height={16} />
                                </button>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
});

export const VirtualizedTranscriptView: React.FC<VirtualizedTranscriptViewProps> = ({
    segments,
    isRecording = false,
    isPaused = false,
    isProcessing = false,
    isStopping = false,
    enableStreaming = false,
    showConfidence = true,
    disableAutoScroll = false,
    hasMore = false,
    isLoadingMore = false,
    totalCount = 0,
    loadedCount = 0,
    onLoadMore,
    meetingSpeakers,
    onSpeakerChange,
    onTextEdited,
    onSegmentDeleted,
    isDiarizing = false,
    isRetranscribing = false,
    selectionMode = false,
    selectedIds,
    onToggleSelected,
    onSegmentsBulkDeleted,
    onExitSelection,
    onSelectAllVisible,
    onSelectBySpeaker,
    onRowRangeSelect,
    bulkDeleteNonce = 0,
    findOpen = false,
    findMatches,
    findActiveIndex = -1,
}) => {
    const { t } = useTranslation();
    // Text edits close while a diarization pass runs: the pass reloads rows,
    // and an open editor or a mid-save would race that reload. The boolean is
    // computed once here so every row takes the same gate in both branches.
    const allowTextEdit = !isRecording && !isDiarizing;
    // Deletion carries the same gate as editing plus the retranscription: both
    // the diarization pass and the retranscription rewrite rows from the
    // audio, so a delete racing either would collide with rows that are about
    // to change underneath it.
    const allowDelete = !isRecording && !isDiarizing && !isRetranscribing;

    // Bulk selection mode (ticket 02). The page owns the id set; the view
    // only draws checkboxes and the action bar and forwards the batch to the
    // host chain. The gates are single delete's gates (spec: identical), and
    // the whole mode — bar included — disappears with them.
    const canBulkDelete = selectionMode && allowDelete && !!onSegmentsBulkDeleted;
    const selection = selectedIds ?? [];
    // Confirmation for N>1 only (spec story 9): one selected segment deletes
    // at once, exactly like the row's hover trash.
    const [confirmingBulkDelete, setConfirmingBulkDelete] = useState(false);
    // A selection that moved under an open confirmation (row unchecked, or
    // cleared by the page) closes it: the modal quotes the old N.
    useEffect(() => {
        setConfirmingBulkDelete(false);
    }, [selection.join(',')]);
    const [deletingBulk, setDeletingBulk] = useState(false);

    const runBulkDelete = useCallback(async (ids: string[]) => {
        if (!onSegmentsBulkDeleted) return;
        setDeletingBulk(true);
        try {
            // The host owns the optimistic removal, persistence and rollback.
            // A rejected batch toasts here, in translated strings only (the
            // privacy pattern of the single delete): the raw failure goes to
            // the logs, never to the toast.
            await onSegmentsBulkDeleted(ids);
        } catch (error) {
            // The batch toasts the bulk (plural) wording; the row's trash
            // keeps the singular keys.
            toastDeleteFailure(
                error,
                'Failed to delete transcript segments:',
                'transcript.deleteSegmentsFailed',
                'transcript.deleteSegmentsFailedDescription',
                t,
            );
        } finally {
            setDeletingBulk(false);
        }
    }, [onSegmentsBulkDeleted, t]);

    const handleBulkDeletePress = useCallback(() => {
        if (selection.length === 0) return;
        if (selection.length === 1) {
            void runBulkDelete(selection);
            return;
        }
        setConfirmingBulkDelete(true);
    }, [selection, runBulkDelete]);

    // Delete-key seam (ticket 03): the page's single document listener bumps
    // `bulkDeleteNonce` instead of owning a second confirmation. The nonce is
    // the whole request — the same handler the «Удалить (N)» button presses,
    // so the N>1 confirmation and the privacy-safe failure toast are shared
    // and can never diverge (FindReplacePanel's focusNonce is the precedent).
    const lastDeleteNonceRef = useRef(bulkDeleteNonce);
    useEffect(() => {
        if (bulkDeleteNonce === lastDeleteNonceRef.current) return;
        lastDeleteNonceRef.current = bulkDeleteNonce;
        if (!canBulkDelete || bulkDeleteNonce === 0) return;
        handleBulkDeletePress();
    }, [bulkDeleteNonce, canBulkDelete, handleBulkDeletePress]);

    // Create scroll ref first - shared between virtualizer and auto-scroll hook
    const scrollRef = useRef<HTMLDivElement>(null);
    // Ref for infinite scroll trigger element
    const loadMoreTriggerRef = useRef<HTMLDivElement>(null);

    // Force re-render without flushSync (avoids React warning)
    const [, rerender] = useReducer((x: number) => x + 1, 0);

    // One dropdown order for every row; the panel's own speaker order (first
    // appearance) is untouched because the sort works on a copy.
    const dropdownSpeakers = useMemo(
        () => (meetingSpeakers ? orderMeetingSpeakersForChip(meetingSpeakers) : undefined),
        [meetingSpeakers],
    );

    // Setup virtualizer for efficient rendering of large lists
    const virtualizer = useVirtualizer({
        count: segments.length,
        getScrollElement: () => scrollRef.current,
        estimateSize: () => 60, // Estimated height per segment
        // Keep measured heights tied to the segment, not its index: deleting a
        // segment shifts every later row up one index, and an index-keyed size
        // cache then applies stale (predecessor) heights, overlapping rows.
        getItemKey: (index) => segments[index].id,
        overscan: 10, // Render extra items above/below viewport
        onChange: () => {
            startTransition(() => {
                rerender();
            });
        },
    });

    // Custom hook for auto-scrolling (supports both virtualized and non-virtualized)
    useAutoScroll({
        scrollRef,
        segments,
        isRecording,
        isPaused,
        virtualizer,
        virtualizationThreshold: VIRTUALIZATION_THRESHOLD,
        disableAutoScroll,
    });

    // Meeting audio player follow (ticket 04): the sounding segment is
    // derived from out-of-React position publishes, so time ticks never
    // re-render this list — only a segment crossing does, and only the two
    // rows the highlight moves between re-render (the row is memoized).
    // Outside the meeting panel (live page) the controls are null and the
    // whole mechanism is inert.
    const audioControls = useMeetingAudioControls();
    const useVirtualization = segments.length >= VIRTUALIZATION_THRESHOLD;
    const { activeSegmentId, pauseFollow } = useMeetingAudioFollow({
        controls: audioControls,
        segments,
        virtualizer,
        useVirtualization,
    });

    // Streaming text effect hook (typewriter animation for new transcripts)
    const { streamingSegmentId, getDisplayText } = useTranscriptStreaming(
        segments,
        isRecording,
        enableStreaming
    );

    // Find & replace: one highlight list per hit row, identity-stable while
    // the match list is, so memoized rows only re-render when their own
    // ranges change. Rows without hits share the frozen empty list — still an
    // array, still «panel open, raw display». The active match is NOT baked
    // into these arrays: the row is handed the active Match (a stable member
    // of the list) separately, so ↑/↓ change that prop on exactly two rows
    // (the ones the position moved off and to) instead of rebuilding every
    // hit row's array on every navigation step.
    const highlightsBySegmentId = useMemo(() => {
        if (!findOpen) return null;
        const map = new Map<string, HighlightRange[]>();
        (findMatches ?? []).forEach(match => {
            if (!match.segmentId) return;
            const list = map.get(match.segmentId) ?? [];
            list.push({ from: match.from, to: match.to });
            map.set(match.segmentId, list);
        });
        return map;
    }, [findOpen, findMatches]);

    // The active match, only while it is a transcript match (a summary match
    // must not bleed into the rows); the row's prop is this same object
    // reference (or null), stable per match list.
    const activeCandidate = findOpen && findActiveIndex >= 0
        ? findMatches?.[findActiveIndex] ?? null
        : null;
    const activeTranscriptMatch = activeCandidate?.source === 'transcript' ? activeCandidate : null;

    // Follow the active match: the virtualized list scrolls through the
    // virtualizer (rows are absolutely positioned and unmeasured outside the
    // viewport, so DOM anchors are unreliable there); the small-list branch
    // uses the row's `segment-${id}` anchor directly.
    useEffect(() => {
        if (!findOpen || !findMatches) return;
        const active = findActiveIndex >= 0 ? findMatches[findActiveIndex] : undefined;
        if (!active?.segmentId) return;
        const index = segments.findIndex(s => s.id === active.segmentId);
        if (index === -1) return;
        if (segments.length >= VIRTUALIZATION_THRESHOLD) {
            virtualizer.scrollToIndex(index, { align: 'center' });
        } else if (typeof document !== 'undefined') {
            document.getElementById(`segment-${active.segmentId}`)
                ?.scrollIntoView({ block: 'center' });
        }
    }, [findOpen, findMatches, findActiveIndex, segments, virtualizer]);

    // Infinite scroll: IntersectionObserver to trigger loading more
    useEffect(() => {
        if (!onLoadMore || !hasMore || isLoadingMore || isRecording || segments.length === 0) {
            return;
        }

        const triggerElement = loadMoreTriggerRef.current;
        if (!triggerElement) return;

        const observer = new IntersectionObserver(
            (entries) => {
                if (entries[0].isIntersecting && hasMore && !isLoadingMore) {
                    onLoadMore();
                }
            },
            {
                root: null,
                rootMargin: '100px',
                threshold: 0,
            }
        );

        observer.observe(triggerElement);

        return () => observer.disconnect();
    }, [hasMore, isLoadingMore, onLoadMore, isRecording, segments.length]);

    // Scroll-based fallback for fast scrolling
    useEffect(() => {
        if (!onLoadMore || !hasMore || isLoadingMore || isRecording) return;

        const scrollElement = scrollRef.current;
        if (!scrollElement) return;

        let ticking = false;

        const handleScroll = () => {
            if (ticking || isLoadingMore || !hasMore) return;

            ticking = true;
            requestAnimationFrame(() => {
                const { scrollTop, scrollHeight, clientHeight } = scrollElement;
                const scrollBottom = scrollHeight - scrollTop - clientHeight;

                // Trigger load when within 200px of bottom
                if (scrollBottom < 200 && hasMore && !isLoadingMore) {
                    onLoadMore();
                }
                ticking = false;
            });
        };

        scrollElement.addEventListener('scroll', handleScroll, { passive: true });
        return () => scrollElement.removeEventListener('scroll', handleScroll);
    }, [onLoadMore, hasMore, isLoadingMore, isRecording]);

    // Content renders below; `useVirtualization` (declared with the follow
    // hook) picks the branch: simple rendering for small lists (better
    // animations), virtualization for large ones.
    return (
        <div
            ref={scrollRef}
            className="flex flex-col h-full overflow-y-auto px-4 py-2"
            // A manual scroll gesture pauses the audio follow (ticket 04,
            // spec story 14): wheel covers mouse/trackpad scroll, touchStart
            // covers touch dragging. A plain click must NOT pause it, so the
            // pointer path only counts a press on the container itself — the
            // scrollbar renders inside the container, so dragging it targets
            // the container directly, while pressing a row targets a
            // descendant. Passive listeners; the handlers never prevent.
            onWheel={audioControls ? pauseFollow : undefined}
            onTouchStart={audioControls ? pauseFollow : undefined}
            onPointerDown={
              audioControls
                ? event => {
                    if (event.target === event.currentTarget) pauseFollow();
                  }
                : undefined
            }
        >
            {/* Selection-mode action bar: «Удалить (N)» with the live counter.
                Single delete's gates close the whole mode, bar included. */}
            {canBulkDelete && (
                <div className="sticky top-0 z-10 flex items-center justify-end gap-2 bg-card pb-2">
                    {/* Ticket 03's assistants, left of the delete: «выделить
                        всё видимое» (a re-press over a fully-marked list
                        clears — the host's toggle) and by-speaker marking
                        over the LOADED segments (the panel's segment_count
                        covers the whole meeting and would lie in the
                        «Удалить (N)» counter). Both share the mode's gates:
                        without a host callback (live panel) they never
                        appear. */}
                    {onSelectAllVisible && (
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={onSelectAllVisible}
                            title={t('transcript.selectAllVisibleTooltip')}
                        >
                            <ListChecks size={16} />
                            {t('transcript.selectAllVisible')}
                        </Button>
                    )}
                    {onSelectBySpeaker && (meetingSpeakers?.length ?? 0) > 0 && (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    title={t('transcript.selectBySpeakerTooltip')}
                                    aria-label={t('transcript.selectBySpeakerTooltip')}
                                >
                                    <Users size={16} />
                                    {t('transcript.selectBySpeaker')}
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                {dropdownSpeakers?.map(item => (
                                    <DropdownMenuItem
                                        key={item.label}
                                        onSelect={() => onSelectBySpeaker(item.label)}
                                    >
                                        <span>{formatMeetingSpeakerLabel(item)}</span>
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                    <Button
                        size="sm"
                        variant="destructive"
                        disabled={selection.length === 0 || deletingBulk}
                        onClick={handleBulkDeletePress}
                        title={t('transcript.deleteSelectedTooltip')}
                    >
                        <Trash2 size={16} />
                        {t('transcript.deleteSelected', { count: selection.length })}
                    </Button>
                </div>
            )}
            {/* Recording Status Bar - Sticky at top, always visible when recording */}
            <AnimatePresence>
                {isRecording && (
                    <div className="sticky top-0 z-10 bg-card pb-2">
                        <RecordingStatusBar isPaused={isPaused} />
                    </div>
                )}
            </AnimatePresence>

            {/* Content - add padding when recording to prevent overlap */}
            <div className={isRecording ? 'pt-2' : ''}>
            {segments.length === 0 ? (
                // Empty state
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="text-center text-muted-foreground mt-8"
                >
                    {isRecording ? (
                        <>
                            <div className="flex items-center justify-center mb-3">
                                <div className={`w-3 h-3 rounded-full ${isPaused ? 'bg-warning' : 'bg-primary animate-pulse'}`}></div>
                            </div>
                            <p className="text-sm text-muted-foreground">
                                {isPaused ? t('transcript.recordingPaused') : t('transcript.listeningForSpeech')}
                            </p>
                            <p className="text-xs mt-1 text-muted-foreground dark:text-muted-foreground">
                                {isPaused ? t('transcript.pausedHint') : t('transcript.speakHint')}
                            </p>
                        </>
                    ) : (
                        <>
                            <p className="text-lg font-semibold">{t('transcript.welcomeTitle')}</p>
                            <p className="text-xs mt-1">{t('transcript.welcomeHint')}</p>
                        </>
                    )}
                </motion.div>
            ) : useVirtualization ? (
                // Virtualized rendering for large lists
                <>
                    <div
                        style={{
                            height: virtualizer.getTotalSize(),
                            width: "100%",
                            position: "relative",
                        }}
                    >
                        {virtualizer.getVirtualItems().map((virtualRow) => {
                            const segment = segments[virtualRow.index];
                            const isStreaming = streamingSegmentId === segment.id;

                            return (
                                <div
                                    key={segment.id}
                                    data-index={virtualRow.index}
                                    ref={virtualizer.measureElement}
                                    style={{
                                        position: "absolute",
                                        top: 0,
                                        left: 0,
                                        width: "100%",
                                        transform: `translateY(${virtualRow.start}px)`,
                                    }}
                                >
                                    <TranscriptSegment
                                        id={segment.id}
                                        timestamp={segment.timestamp}
                                        endTime={segment.endTime}
                                        text={getDisplayText(segment)}
                                        confidence={segment.confidence}
                                        speaker={segment.speaker}
                                        speakerName={segment.speaker_name}
                                        isStreaming={isStreaming}
                                        showConfidence={showConfidence}
                                        meetingSpeakers={dropdownSpeakers}
                                        onSpeakerChange={onSpeakerChange}
                                        allowSpeakerEdit={!isRecording}
                                        onTextEdited={onTextEdited}
                                        allowTextEdit={allowTextEdit}
                                        onSegmentDeleted={onSegmentDeleted}
                                        allowDelete={allowDelete}
                                        selectionMode={canBulkDelete}
                                        isSelected={selection.includes(segment.id)}
                                        onToggleSelected={onToggleSelected}
                                        onRowRangeSelect={onRowRangeSelect}
                                        onExitSelection={onExitSelection}
                                        highlights={highlightsBySegmentId
                                            ? highlightsBySegmentId.get(segment.id) ?? NO_HIGHLIGHTS
                                            : undefined}
                                        activeMatch={activeTranscriptMatch?.segmentId === segment.id
                                            ? activeTranscriptMatch
                                            : null}
                                        isActive={activeSegmentId === segment.id}
                                    />
                                </div>
                            );
                        })}
                    </div>

                    {/* Infinite scroll trigger and loading indicator */}
                    {(hasMore || isLoadingMore) && !isRecording && segments.length > 0 && (
                        <div ref={loadMoreTriggerRef} className="flex justify-center items-center py-4 mt-2">
                            {isLoadingMore ? (
                                <div className="flex items-center gap-2 text-muted-foreground">
                                    <div className="w-4 h-4 border-2 border-input border-t-muted-foreground rounded-full animate-spin dark:border-gray-600 dark:border-t-gray-300" />
                                    <span className="text-sm">{t('transcript.loadingMore')}</span>
                                </div>
                            ) : hasMore && totalCount > 0 ? (
                                <span className="text-sm text-muted-foreground dark:text-muted-foreground">
                                    {t('transcript.showingOf', { loaded: loadedCount, count: totalCount })}
                                </span>
                            ) : null}
                        </div>
                    )}

                    {/* Listening indicator when recording */}
                    {!isStopping && isRecording && !isPaused && !isProcessing && segments.length > 0 && (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="flex items-center gap-2 mt-4 text-muted-foreground"
                        >
                            <div className="w-2 h-2 bg-primary rounded-full animate-pulse"></div>
                            <span className="text-sm">{t('transcript.listening')}</span>
                        </motion.div>
                    )}
                </>
            ) : (
                // Simple rendering for small lists (better animations)
                <>
                    <div className="space-y-1">
                        {segments.map((segment) => {
                            const isStreaming = streamingSegmentId === segment.id;

                            return (
                                <motion.div
                                    key={segment.id}
                                    initial={{ opacity: 0, y: 5 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ duration: 0.15 }}
                                >
                                    <TranscriptSegment
                                        id={segment.id}
                                        timestamp={segment.timestamp}
                                        endTime={segment.endTime}
                                        text={getDisplayText(segment)}
                                        confidence={segment.confidence}
                                        speaker={segment.speaker}
                                        speakerName={segment.speaker_name}
                                        isStreaming={isStreaming}
                                        showConfidence={showConfidence}
                                        meetingSpeakers={dropdownSpeakers}
                                        onSpeakerChange={onSpeakerChange}
                                        allowSpeakerEdit={!isRecording}
                                        onTextEdited={onTextEdited}
                                        allowTextEdit={allowTextEdit}
                                        onSegmentDeleted={onSegmentDeleted}
                                        allowDelete={allowDelete}
                                        selectionMode={canBulkDelete}
                                        isSelected={selection.includes(segment.id)}
                                        onToggleSelected={onToggleSelected}
                                        onRowRangeSelect={onRowRangeSelect}
                                        onExitSelection={onExitSelection}
                                        highlights={highlightsBySegmentId
                                            ? highlightsBySegmentId.get(segment.id) ?? NO_HIGHLIGHTS
                                            : undefined}
                                        activeMatch={activeTranscriptMatch?.segmentId === segment.id
                                            ? activeTranscriptMatch
                                            : null}
                                        isActive={activeSegmentId === segment.id}
                                    />
                                </motion.div>
                            );
                        })}
                    </div>

                    {/* Infinite scroll trigger (for small lists that grow) */}
                    {(hasMore || isLoadingMore) && !isRecording && segments.length > 0 && (
                        <div ref={loadMoreTriggerRef} className="flex justify-center items-center py-4 mt-2">
                            {isLoadingMore ? (
                                <div className="flex items-center gap-2 text-muted-foreground">
                                    <div className="w-4 h-4 border-2 border-input border-t-muted-foreground rounded-full animate-spin dark:border-gray-600 dark:border-t-gray-300" />
                                    <span className="text-sm">{t('transcript.loadingMore')}</span>
                                </div>
                            ) : hasMore && totalCount > 0 ? (
                                <span className="text-sm text-muted-foreground dark:text-muted-foreground">
                                    {t('transcript.showingOf', { loaded: loadedCount, count: totalCount })}
                                </span>
                            ) : null}
                        </div>
                    )}

                    {/* Listening indicator when recording */}
                    {!isStopping && isRecording && !isPaused && !isProcessing && segments.length > 0 && (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="flex items-center gap-2 mt-4 text-muted-foreground"
                        >
                            <div className="w-2 h-2 bg-primary rounded-full animate-pulse"></div>
                            <span className="text-sm">{t('transcript.listening')}</span>
                        </motion.div>
                    )}
                </>
            )}
            </div>
            {/* The N>1 confirmation (spec: a single delete never confirms).
                Reuses the house ConfirmationModal — same Delete/Cancel pair
                the sidebar delete uses. */}
            {canBulkDelete && (
                <ConfirmationModal
                    isOpen={confirmingBulkDelete}
                    text={t('transcript.deleteConfirm', { count: selection.length })}
                    onConfirm={() => {
                        setConfirmingBulkDelete(false);
                        void runBulkDelete(selection);
                    }}
                    onCancel={() => setConfirmingBulkDelete(false)}
                />
            )}
        </div>
    );
};
