'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { AlertTriangle, Check, ChevronsUpDown, Loader2, Pause, Play, RotateCw, Sparkles, Users } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import {
  diarizationStageMessage,
  diarizationStatusMessage,
  hasInstalledDiarizationModel,
  passStagePercentageDisplay,
  type DiarizationClient,
  type DiarizationPassStore,
} from '@/lib/diarization';
import type { AudioCppModelClient } from '@/lib/audiocpp';
import { audioCppClient } from '@/lib/audiocppClient';
import { diarizationClient as defaultDiarizationClient } from '@/lib/diarizationClient';
import { diarizationPassStore as defaultPassStore } from '@/lib/diarizationPassStore';
import { comparePersonNames, foldPersonName, personNameKey } from '@/lib/person-sort';
import { formatSpeakerDisplayLabel } from '@/lib/transcript-format';
import { useMeetingAudioControls } from './meeting-audio-controls';
import type { MeetingSpeaker, SpeakerAssignment } from '@/types';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';

/** `speaker_0` → `Speaker 1`; anything else is shown as-is. */
function displayLabel(label: string): string {
  return formatSpeakerDisplayLabel(label, undefined) ?? label;
}

/**
 * Groups the panel's rows by the folded identity of the name a `nameOf`
 * lookup gives each row: folded name → the row labels holding it. One scan
 * serves every "which row holds this name" question the panel asks — the
 * ownership hints, the conflict-label detection and the hand-over release —
 * so the folded-name matching cannot drift between them.
 */
function ownersByFoldedName(
  rows: readonly MeetingSpeaker[],
  nameOf: (label: string) => string | null,
): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  for (const row of rows) {
    const folded = personNameKey(nameOf(row.label));
    if (!folded) continue;
    const claimants = owners.get(folded);
    if (claimants) claimants.push(row.label);
    else owners.set(folded, [row.label]);
  }
  return owners;
}

/**
 * A queued selection: the row and chosen name, nothing more. The batch's
 * release rows are NOT decided at selection time — the save pump builds them
 * when it dequeues (see `buildBatch` in the panel), from the freshest saved
 * state, so a queued hand-over cannot be built against another save's
 * uncommitted display.
 */
interface QueuedSelection {
  label: string;
  name: string | null;
}

interface SpeakerNamePickerProps {
  label: string;
  value: string | null;
  /** The whole people directory, already in the shared alphabetical order. */
  names: string[];
  /** Why the directory could not be read, shown inside the open list. */
  directoryError?: string | null;
  /**
   * Folded names already claimed by a row of this panel, mapped to the row
   * labels that claim them. The owner hint is shown only when every claimant
   * is another row: the row that holds the name shows no hint on its own copy.
   */
  nameOwners?: ReadonlyMap<string, readonly string[]>;
  disabled?: boolean;
  onValueChange: (name: string | null) => void;
}

/**
 * Popover + Command combobox for one speaker row: "No name", the (optional)
 * create row and the directory names, in that order.
 *
 * The whole directory is handed in once by the panel, already sorted. Typing
 * only filters that list in place — no request, no debounce — so a subset
 * always keeps the alphabetical order of the full list.
 *
 * A person this meeting already gave to another speaker stays in the list and
 * stays selectable — choosing it hands the person over in one atomic save —
 * and says which speaker currently holds it.
 */
function SpeakerNamePicker({
  label,
  value,
  names,
  directoryError,
  nameOwners,
  disabled,
  onValueChange,
}: SpeakerNamePickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  // Drop a previous search when the picker closes, so reopening starts fresh.
  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  /** The other speaker holding this name, if any. */
  const ownerOf = (name: string): string | null => {
    const folded = personNameKey(name);
    if (!folded) return null;
    const owners = nameOwners?.get(folded);
    if (!owners || owners.length === 0 || owners.includes(label)) return null;
    return displayLabel(owners[0]);
  };

  const trimmed = query.trim();
  const needle = foldPersonName(trimmed);
  const matches = needle
    ? names.filter((name) => foldPersonName(name).includes(needle))
    : names;
  const exactMatch = names.some((name) => personNameKey(name) === needle);
  const canCreate = trimmed.length > 0 && !exactMatch;

  const choose = (name: string | null) => {
    onValueChange(name);
    setOpen(false);
    setQuery('');
  };

  return (
    <Popover open={open} onOpenChange={setOpen} modal={true}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          role="combobox"
          aria-expanded={open}
          aria-label={t('speakers.nameFor', { speaker: displayLabel(label) })}
          disabled={disabled}
          className="w-full justify-between font-normal"
        >
          <span className="truncate">{value ?? t('speakers.noName')}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[250px] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput
            placeholder={t('speakers.searchPeople')}
            value={query}
            onValueChange={setQuery}
          />
          <CommandList className="max-h-[260px]">
            <CommandGroup>
              <CommandItem value="__no_name__" onSelect={() => choose(null)}>
                <Check
                  className={`mr-2 h-4 w-4 ${value === null ? 'opacity-100' : 'opacity-0'}`}
                />
                <span className="truncate">{t('speakers.noName')}</span>
              </CommandItem>
              {canCreate && (
                <CommandItem value={`__create__${trimmed}`} onSelect={() => choose(trimmed)}>
                  <span className="truncate">{t('speakers.createName', { name: trimmed })}</span>
                </CommandItem>
              )}
              {matches.map((name) => {
                const owner = ownerOf(name);
                const isCurrent = personNameKey(value) === personNameKey(name);
                return (
                  <CommandItem
                    key={name}
                    value={name}
                    onSelect={() => choose(name)}
                  >
                    <Check
                      className={`mr-2 h-4 w-4 ${isCurrent ? 'opacity-100' : 'opacity-0'}`}
                    />
                    <span className="truncate">{name}</span>
                    {owner && (
                      <span
                        data-testid="name-owner"
                        className="ml-auto shrink-0 text-xs text-muted-foreground"
                        title={t('speakers.alreadyAssigned', { owner })}
                      >
                        {owner}
                      </span>
                    )}
                  </CommandItem>
                );
              })}
              {directoryError && (
                <div className="px-2 py-2 text-xs text-destructive dark:text-red-500">{directoryError}</div>
              )}
              {matches.length === 0 && !canCreate && !directoryError && (
                <div className="py-4 text-center text-sm text-muted-foreground">
                  {t('speakers.noPeopleFound')}
                </div>
              )}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

interface SpeakersPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meetingId?: string;
  onRefetchTranscripts?: () => Promise<void>;
  /** Diarization command seam; production uses the Tauri client. */
  diarizationClient?: DiarizationClient;
  /**
   * Model catalog seam: decides whether the manual run button is enabled, and
   * (when it offers `getDiagnostics`) whether the native runtime is usable.
   * The runtime read is optional so injected doubles that only model the
   * catalog keep typechecking; a missing probe leaves the runtime unknown.
   */
  modelClient?: Pick<AudioCppModelClient, 'getAvailableModels'> &
    Partial<Pick<AudioCppModelClient, 'getDiagnostics'>>;
  /**
   * Shared diarization pass state seam. Production reads the singleton so an
   * automatic pass (import, retranscription, live stop) shows here even when
   * it was not started from this panel; tests inject a fake driven by
   * `diarization-progress` events.
   */
  passStore?: DiarizationPassStore;
}

/**
 * Right-hand sheet listing the meeting's diarized speakers. Every name choice
 * saves itself: choosing a name issues the batch assignment command for that
 * row at once, so closing the panel — by its button, Escape, or an outside
 * click — can never discard a decision. A rejected save rolls the affected
 * rows back to their last saved names and explains itself on those rows.
 *
 * When the meeting has no labels the panel is no longer a dead end: it offers a
 * manual diarization run, which also covers meetings recorded before the model
 * was downloaded. The run is independent of the transcription provider.
 */
export function SpeakersPanel({
  open,
  onOpenChange,
  meetingId,
  onRefetchTranscripts,
  diarizationClient = defaultDiarizationClient,
  modelClient = audioCppClient,
  passStore = defaultPassStore,
}: SpeakersPanelProps) {
  const { t } = useTranslation();
  const [speakers, setSpeakers] = useState<MeetingSpeaker[]>([]);
  /**
   * The name each row shows: the last saved one, or the just-chosen one while
   * its save is in flight. This is the panel's current truth for the pickers
   * (values, ownership hints); the `speakers` rows stay the rollback source —
   * only what the backend confirmed is "saved".
   */
  const [selected, setSelected] = useState<Record<string, string | null>>({});
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [panelError, setPanelError] = useState<string | null>(null);
  // The whole people directory, read once per panel open and handed to every
  // row. A failed read is reported inside each picker and blocks nothing else.
  const [directoryNames, setDirectoryNames] = useState<string[]>([]);
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  // Whether a manual run can start: `true` for an installed model, `false`
  // for a catalog that answered without one, and `null` when the catalog could
  // not be read. `null` is deliberately not `false`: an unreadable list is not
  // knowledge of a missing model, so it must not disable the button forever.
  const [hasDiarizationModel, setHasDiarizationModel] = useState<boolean | null>(false);
  const [diarizationReason, setDiarizationReason] = useState<string | null>(null);
  /**
   * Whether the native audio.cpp runtime is usable: `true` when the probe
   * said the library loaded, `false` when it reported it missing, and `null`
   * when the probe was not run or could not be read. Like the model catalog,
   * an unknown runtime is not knowledge of a missing one, so it never
   * disables anything; it just stays silent.
   */
  const [hasRuntime, setHasRuntime] = useState<boolean | null>(null);
  // Guards against a second click landing before the disabled state renders.
  const diarizingRef = useRef(false);
  /**
   * Latest-value mirrors for the save pump: a save that settles must roll back
   * and place its error against the rows and names current at settle time, not
   * against the snapshot the enqueue captured.
   */
  const speakersRef = useRef<MeetingSpeaker[]>([]);
  const selectedRef = useRef<Record<string, string | null>>({});
  /**
   * Whether the sheet is open right now, mirrored for the save pump: a save
   * whose refusal arrives after the panel was closed has no row left to carry
   * its message, so it must surface as a toast instead (spec story 16).
   */
  const openRef = useRef(open);
  openRef.current = open;
  /**
   * The save queue: every selection enqueues itself and the pump sends one at
   * a time, building each self-contained batch only when it is dequeued (see
   * `buildBatch`), so two saves never read each other's uncommitted state. A
   * ref (not state) because it is plumbing: the only rendered consequence is
   * the `isSaving` picker gate.
   */
  const saveQueueRef = useRef<QueuedSelection[]>([]);
  const saveInFlightRef = useRef(false);

  /**
   * The meeting audio player's published controls (speaker voice preview,
   * spec .scratch/speaker-voice-preview ticket 03). Null outside the meeting
   * transcript panel's controls outlet — the live page, or a standalone
   * render without the player — where the cue buttons stay unavailable,
   * exactly like a row timestamp without a player.
   */
  const audioControls = useMeetingAudioControls();
  /**
   * The armed cue's row, or null: the panel's only cue truth. The player
   * owns the element and publishes `isPlaying`, so the button's icon is the
   * element's real state; this only says which row a re-click stops and
   * what closing the sheet must stop.
   */
  const [cueLabel, setCueLabel] = useState<string | null>(null);

  /**
   * Toggles one row's cue through the player's segment seam (hook ticket 02):
   * while this row's cue sounds, a press stops (spec story 15); any other
   * press arms the row and switches the window in one click (`playSegment`
   * re-arms the boundary, spec story 16) — including replaying a row whose
   * cue just auto-paused at its end. A rejected play — broken or vanished
   * file (hook ticket 06) — is NOT handled here: the player panel's own
   * inline error is the single error UI and the published `isPlaying` drops
   * back to false, so the button returns to its idle play state by itself
   * (spec story 19).
   */
  const handleCueToggle = (label: string, start: number, end: number) => {
    if (!audioControls) return;
    if (cueLabel === label && audioControls.isPlaying) {
      setCueLabel(null);
      audioControls.stopSegment();
      return;
    }
    setCueLabel(label);
    audioControls.playSegment(start, end);
  };

  /**
   * The shared pass state for this meeting. The store is the panel's only
   * running truth: an automatic pass (import, retranscription, live stop) is
   * visible here and the manual-run button reads as running for it too, with
   * no local flag that could disagree with the pass.
   */
  const subscribePass = useCallback(
    (onChange: () => void) => passStore.subscribe(onChange),
    [passStore],
  );
  const readPass = useCallback(
    () => (meetingId ? passStore.getState(meetingId) : null),
    [passStore, meetingId],
  );
  const passState = useSyncExternalStore(subscribePass, readPass, () => null);

  /**
   * Whether the shared state says a pass is working for this meeting right
   * now — the panel's single running truth, automatic or manual. A `failed`
   * phase is not running: it is the honest death of a pass, and the panel
   * must be able to start the same pass again from it.
   */
  const isDiarizing = passState !== null && passState.phase === 'running';

  const loadSpeakers = useCallback(async () => {
    if (!meetingId) return;
    setIsLoading(true);
    setLoadError(null);
    try {
      const rows = await invoke<MeetingSpeaker[]>('api_get_meeting_speakers', {
        meetingId,
      });
      speakersRef.current = rows;
      setSpeakers(rows);
      // The saved names are each row's starting selection and its rollback
      // target until a save confirms a new one.
      const names = Object.fromEntries(
        rows.map((row) => [row.label, row.speaker_name ?? null]),
      );
      selectedRef.current = names;
      setSelected(names);
    } catch (error) {
      setLoadError(String(error));
      speakersRef.current = [];
      setSpeakers([]);
      selectedRef.current = {};
      setSelected({});
    } finally {
      setIsLoading(false);
    }
  }, [meetingId]);

  /**
   * Reads the whole people directory. Called once per panel open and again
   * after a successful save, because saving may have created a person.
   *
   * A failed read is not fatal: the names list stays empty, `No name` and
   * "create from what was typed" keep working, and the error is shown inside
   * the open picker. The user sees a plain sentence; the backend detail stays
   * in the diagnostic log.
   */
  const loadDirectory = useCallback(async () => {
    try {
      const names = await invoke<string[]>('api_get_speaker_names');
      // One sort for the whole panel: every row filters the same ordered list.
      setDirectoryNames([...names].sort(comparePersonNames));
      setDirectoryError(null);
    } catch (error) {
      console.warn('Failed to read the speaker directory:', error);
      setDirectoryNames([]);
      setDirectoryError(t('speakers.directoryUnavailable'));
    }
  }, []);

  // Load on open only (and drop the panel-local view when the sheet closes;
  // a reopen always reloads the saved state from the backend).
  useEffect(() => {
    if (open) {
      void loadSpeakers();
      void loadDirectory();
    } else {
      setRowErrors({});
      setPanelError(null);
      setDiarizationReason(null);
    }
  }, [open, loadSpeakers, loadDirectory]);

  // Whether a manual run can work at all: an installed diarization model. The
  // catalog is the same one the settings section lists, so a downloaded model is
  // immediately usable here.
  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    const loadModels = async () => {
      try {
        const models = await modelClient.getAvailableModels();
        if (!cancelled) setHasDiarizationModel(hasInstalledDiarizationModel(models));
      } catch (error) {
        // An unreadable catalog stays a warning, never a verdict: the panel
        // cannot know there is no model, so it keeps the run available and
        // says the list could not be read. A run then reports the real status.
        console.warn('Failed to read the audio.cpp model list:', error);
        if (!cancelled) setHasDiarizationModel(null);
      }
    };

    void loadModels();
    return () => {
      cancelled = true;
    };
  }, [open, modelClient]);

  // Whether the audio.cpp runtime itself can run a pass at all: the same
  // probe the settings section reports, so a machine without the native
  // library reads a concrete explanation instead of a silent, eternally
  // missing indicator (story 13). Like the catalog, an unreadable probe
  // stays `null` and blocks nothing — the pass then reports the real status.
  useEffect(() => {
    const probe = modelClient.getDiagnostics;
    if (!open || !probe) return;

    let cancelled = false;
    const loadDiagnostics = async () => {
      try {
        const diagnostics = await probe.call(modelClient);
        if (!cancelled) setHasRuntime(diagnostics.available === true);
      } catch (error) {
        console.warn('Failed to read the audio.cpp diagnostics:', error);
        if (!cancelled) setHasRuntime(null);
      }
    };

    void loadDiagnostics();
    return () => {
      cancelled = true;
    };
  }, [open, modelClient]);

  /**
   * Runs one diarization pass for this meeting and reports the outcome inside
   * the panel: the user pressed a button, so every refusal is shown, unlike the
   * silent automatic path.
   */
  const handleDiarize = async () => {
    // A ref guards against a second click landing before the disabled state
    // renders: two concurrent passes are exactly what native code serializes,
    // and the panel must not queue them either. The shared state is re-read
    // here rather than trusted from the render snapshot, and only a *running*
    // pass blocks: a failed one is exactly what the retry restarts.
    if (
      !meetingId ||
      hasDiarizationModel === false ||
      hasRuntime === false ||
      diarizingRef.current ||
      // A pass is already running for this meeting — started automatically
      // or from elsewhere; the panel must not queue a second one. This is the
      // panel's only running truth (there is no separate local flag).
      passStore.getState(meetingId)?.phase === 'running'
    ) {
      return;
    }

    diarizingRef.current = true;
    // Mark the pass running in the shared store, not a local copy: the store
    // is the single source the button's running state is derived from, and
    // native code's first stage will simply replace this record.
    passStore.markPassStarted(meetingId);
    setDiarizationReason(null);
    setPanelError(null);
    // Whether the shared pass state may be cleared when this attempt ends.
    // A `failed` result leaves it to the failed terminal: native code emits
    // `diarization-unavailable` for exactly this pass, and its error block
    // owns the wording and the retry button.
    let ownsFailure = false;
    try {
      let result;
      try {
        result = await diarizationClient.diarizeMeeting(meetingId);
      } catch (error) {
        setDiarizationReason(String(error));
        return;
      }

      if (result.status === 'ran') {
        // Labels (and possibly names) changed: reload both the panel's own list
        // and the transcript behind the sheet.
        await loadSpeakers();
        await onRefetchTranscripts?.();
        if (result.labeled_segments === 0) {
          // A pass that found no distinct voices is a success, but an empty
          // list right after a click needs an explanation.
          setDiarizationReason(i18n.t('speakers.failures.noSpeakersFound'));
        }
        return;
      }

      const reason = diarizationStatusMessage(result.status);
      // A failed pass carries diagnostic detail; the panel shows it next to the
      // generic message so a support report can quote something concrete.
      const detail = result.status === 'failed' ? result.error : null;
      setDiarizationReason(detail ? `${reason} (${detail})` : reason);
      ownsFailure = result.status === 'failed';
    } finally {
      diarizingRef.current = false;
      // The command resolved; whatever stages the pass announced are over
      // now. Clearing the shared state — which the running button state is
      // derived from — keeps the indicator honest even if a terminal event
      // raced past this listener, so a finished manual run cannot leave a
      // stale stage on screen — except after a failed result, where the
      // failed terminal owns the state and the retry button lives.
      if (meetingId && !(ownsFailure && passStore.getState(meetingId)?.phase === 'failed')) {
        passStore.clear(meetingId);
      }
    }
  };

  const stopCue = () => {
    // Stop-условия (spec story 17): leaving the sheet — by any door — pauses
    // the cue and leaves segment mode, so no sound stays behind the closed
    // panel. Only while this panel actually cued: closing the panel must not
    // pause playback the player panel started itself. Meeting switches need
    // nothing here: the player resets because the page keys the tab subtree
    // per meeting.
    if (cueLabel !== null) {
      setCueLabel(null);
      audioControls?.stopSegment();
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (next) {
      onOpenChange(true);
      return;
    }
    // Closing is never blocked — not even by an in-flight save: the user is
    // never trapped by a slow request, and there is nothing to discard. The
    // save completes on its own and its refetch still fires when it settles.
    stopCue();
    onOpenChange(false);
  };

  /**
   * Who holds each folded name, per row label, from the rows' current names.
   *
   * Ownership is read from the current (saved or just-chosen) name so a row
   * that holds a name keeps it selectable and another row sees the owner hint.
   */
  const nameOwners = useMemo(
    () => ownersByFoldedName(speakers, (label) => selected[label] ?? null),
    [speakers, selected],
  );

  /**
   * Finds the rows a "this person is already assigned to…" error is about.
   *
   * Within one meeting a person holds only one label, so the conflict is a pair
   * of rows whose names are equal ignoring case and surrounding whitespace. The
   * attempted names come from the batch itself and the other rows' names from
   * the live display, so the detection works whether it runs before or after
   * the rollback. Only batch rows are reported — they are what the user just
   * edited and is looking at; an empty result means the caller falls back to
   * the message. Reads the live refs, not the render closure: the queue's pump
   * runs outside the render that started it.
   */
  const conflictLabels = (batch: SpeakerAssignment[]): string[] => {
    const owners = ownersByFoldedName(speakersRef.current, (label) =>
      selectedRef.current[label] ?? null,
    );
    return batch
      .filter((assignment) => {
        if (assignment.name === null) return false;
        const folded = personNameKey(assignment.name);
        if (folded === null) return false;
        const claimants = owners.get(folded);
        return (
          claimants !== undefined &&
          claimants.some((claimant) => claimant !== assignment.label)
        );
      })
      .map((assignment) => assignment.label);
  };

  /**
   * Builds the self-contained batch for one selection (spec hand-over
   * decision): the row's assignment plus, when the chosen person is currently
   * held by another row of this meeting, that row's release to `null`. The
   * backend's conflict check runs on the resulting state, so this one
   * swap-shaped batch passes where the same assignment alone would be refused,
   * and the person keeps its identity — never orphaned between two calls. The
   * holder is read from the freshest saved rows (`speakersRef`, refreshed by
   * every successful response), so the release matches what the backend
   * actually holds — no directory-membership condition: a stale or unreadable
   * people directory must not silently drop a release the owner hint promises.
   */
  const buildBatch = (selection: QueuedSelection): SpeakerAssignment[] => {
    const batch: SpeakerAssignment[] = [{ label: selection.label, name: selection.name }];
    if (selection.name === null) return batch;
    const folded = personNameKey(selection.name);
    if (folded === null) return batch;
    const savedNames = new Map(
      speakersRef.current.map((row) => [row.label, row.speaker_name ?? null]),
    );
    const owners = ownersByFoldedName(speakersRef.current, (label) =>
      savedNames.get(label) ?? null,
    );
    for (const claimant of owners.get(folded) ?? []) {
      if (claimant !== selection.label) {
        batch.push({ label: claimant, name: null });
      }
    }
    return batch;
  };

  /**
   * Sends queued save batches one at a time. Only one save runs at a time and
   * each carries its row's full assignment, so saves cannot read each other's
   * uncommitted bindings. On a rejection only the batch's rows roll back to
   * their last saved names — everything earlier is already committed — and the
   * refusal is placed on the rows it is about, reusing the panel's row-error
   * and conflict-label detection.
   */
  const pumpSaves = async () => {
    if (saveInFlightRef.current) return;
    if (!meetingId) return;
    const selection = saveQueueRef.current.shift();
    if (!selection) return;
    // The batch is built now, at send time, from the freshest saved state:
    // `speakersRef`, which each successful response below refreshes.
    const batch = buildBatch(selection);

    saveInFlightRef.current = true;
    setIsSaving(true);
    try {
      const savedRows = await invoke<MeetingSpeaker[]>('api_assign_meeting_speakers', {
        meetingId,
        assignments: batch,
      });
      // The response is the backend's fresh truth: adopt it as the saved rows
      // (the rollback source, and the source the next queued batch builds its
      // release from — so the adoption must happen before the pump continues).
      speakersRef.current = savedRows;
      setSpeakers(savedRows);
      // Every batch row now shows what the backend committed: the chosen name
      // for the edited row, `null` for each released holder. Other rows keep
      // their display — they may be mid-flight toward their own queued save.
      const committed = { ...selectedRef.current };
      for (const assignment of batch) {
        committed[assignment.label] = assignment.name;
      }
      selectedRef.current = committed;
      setSelected(committed);
      // Saving may have created a person, so re-read the directory (fire and
      // forget: the picker keeps working while it is in flight).
      void loadDirectory();
      // Re-read the paginated transcripts so speaker chips show the new names.
      // In its own catch on purpose: a refetch that fails after a committed
      // save is not a failed save — it must not roll the rows back to stale
      // names or report a failure for work the backend already applied.
      try {
        await onRefetchTranscripts?.();
      } catch (error) {
        console.warn('Failed to refresh the transcript after saving speaker names:', error);
      }
    } catch (error) {
      const message = String(error);
      // Roll the batch's rows back to the last saved names: the panel must
      // never show a name the backend refused to store.
      const lastSaved = new Map(
        batch.map((assignment) => [
          assignment.label,
          speakersRef.current.find((row) => row.label === assignment.label)?.speaker_name ?? null,
        ]),
      );
      const nextSelected = { ...selectedRef.current };
      for (const assignment of batch) {
        nextSelected[assignment.label] = lastSaved.get(assignment.label) ?? null;
      }
      selectedRef.current = nextSelected;
      setSelected(nextSelected);
      if (!openRef.current) {
        // The panel was closed before the refusal arrived: there is no row
        // left to carry the message, so the failure surfaces as a toast — a
        // lost change must never be silent (spec story 16). The raw backend
        // detail stays in the diagnostic log.
        console.warn('Failed to save speaker names:', error);
        toast.error(t('speakers.saveFailed'), {
          description: t('speakers.saveFailedDescription'),
        });
        return;
      }
      // Place the refusal on the rows it is about (reuse the existing
      // row-error / conflict-label detection).
      const conflicting = conflictLabels(batch);
      if (conflicting.length > 0) {
        setRowErrors(Object.fromEntries(conflicting.map((label) => [label, message])));
      } else {
        const conflict = /Speaker (\d+)/.exec(message);
        const label = conflict ? `speaker_${Number(conflict[1]) - 1}` : null;
        if (label && speakersRef.current.some((row) => row.label === label)) {
          setRowErrors({ [label]: message });
        } else {
          setPanelError(message);
        }
      }
      return;
    } finally {
      saveInFlightRef.current = false;
      setIsSaving(false);
      if (saveQueueRef.current.length > 0) void pumpSaves();
    }
  };

  /**
   * A name choice saves itself. The row's display updates at once (the value
   * staying in the selector is the confirmation, spec story 13) and the choice
   * is queued for the pump, which sends it as its own self-contained batch —
   * the release of the chosen name's previous holder included, decided at send
   * time from the saved rows (see `buildBatch`) — waiting for any earlier save
   * so the backend never reads a half-applied state. On rejection the pump
   * restores every batch row, released rows included.
   */
  const setRowValue = (label: string, name: string | null) => {
    const previous = selectedRef.current[label] ?? null;
    if (previous === name) return;
    const nextSelected = { ...selectedRef.current, [label]: name };
    selectedRef.current = nextSelected;
    setSelected(nextSelected);
    setRowErrors((current) => {
      if (!current[label]) return current;
      const { [label]: _dropped, ...rest } = current;
      return rest;
    });
    setPanelError(null);
    saveQueueRef.current.push({ label, name });
    void pumpSaves();
  };

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent
        side="right"
        className="flex flex-col gap-4 sm:max-w-md"
        // Keep the transcript readable behind the sheet: the user matches names
        // against the lines. The overlay stays mounted, so an outside click
        // still dismisses the panel; nothing is left to discard, because every
        // choice saved itself.
        overlayClassName="bg-transparent"
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <Users className="h-5 w-5" />
            {t('speakers.title')}
          </SheetTitle>
          <SheetDescription>
            {t('speakers.description')}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto">
          {passState && passState.phase === 'running' && passState.stage && (
            <div
              data-testid="diarization-pass-indicator"
              className="flex items-center justify-center gap-2 py-3 text-sm text-muted-foreground"
            >
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>
                {diarizationStageMessage(passState.stage)}
                {(() => {
                  // A stage's percentage is shown only where it reads honestly:
                  // `loading_model 100%` mid-pass would claim the pass is done,
                  // so a committed stage just hands the spinner to the next one
                  // (see `passStagePercentageDisplay`).
                  const percent = passStagePercentageDisplay(passState);
                  return percent !== null ? ` ${percent}%` : '';
                })()}
              </span>
            </div>
          )}
          {passState && passState.phase === 'failed' && (
            <div
              data-testid="diarization-pass-error"
              className="flex flex-col items-center justify-center gap-2 py-3 text-center text-sm text-destructive dark:text-red-500"
            >
              <span className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {passState.error
                  ? t('speakers.passFailed', { reason: passState.error })
                  : t('speakers.passFailedNoReason')}
              </span>
              <Button
                size="sm"
                variant="outline"
                data-testid="diarization-retry-button"
                onClick={handleDiarize}
                disabled={isDiarizing || hasDiarizationModel === false || hasRuntime === false}
              >
                <RotateCw className="mr-2 h-4 w-4" />
                {t('speakers.retry')}
              </Button>
            </div>
          )}
          {isLoading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('speakers.loading')}
            </div>
          ) : loadError ? (
            <div className="py-6 text-center text-sm text-destructive dark:text-red-500">{loadError}</div>
          ) : speakers.length === 0 ? (
            <div className="space-y-3 py-6 text-center">
              {/* Availability speaks before the button does: an absent model
                  or runtime explains itself, so the missing indicator never
                  reads as a bug (stories 12, 13). Only the first concrete
                  refusal is stated; an unknown catalog or runtime stays
                  silent and lets the run report the real status. */}
              {hasDiarizationModel === false ? (
                <p data-testid="diarization-model-hint" className="text-sm text-muted-foreground">
                  {t('speakers.failures.unavailable')}
                </p>
              ) : hasRuntime === false ? (
                <p data-testid="diarization-runtime-hint" className="text-sm text-muted-foreground">
                  {t('speakers.failures.runtime_unavailable')}
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">{t('speakers.hints.noModel')}</p>
              )}
              <div className="flex justify-center">
                <Button
                  size="sm"
                  data-testid="diarize-meeting-button"
                  onClick={handleDiarize}
                  disabled={isDiarizing || hasDiarizationModel === false || hasRuntime === false}
                  title={
                    hasDiarizationModel === false
                      ? t('speakers.failures.unavailable')
                      : hasRuntime === false
                        ? t('speakers.failures.runtime_unavailable')
                        : t('speakers.runTooltip')
                  }
                >
                  {isDiarizing ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="mr-2 h-4 w-4" />
                  )}
                  {isDiarizing ? t('speakers.running') : t('speakers.run')}
                </Button>
              </div>
              {hasDiarizationModel === null && (
                <p
                  data-testid="diarization-catalog-warning"
                  className="text-xs text-muted-foreground"
                >
                  {t('speakers.catalogWarning')}
                </p>
              )}
              {diarizationReason && (
                <p
                  data-testid="diarization-reason"
                  className="text-sm text-destructive dark:text-red-500"
                >
                  {diarizationReason}
                </p>
              )}
            </div>
          ) : (
            <ul className="space-y-4">
              {speakers.map((row) => {
                // The cue button (spec stories 15/18) exists only when the
                // backend found a cue window (the row's speaker turn) for this
                // speaker — no pair, no button. The narrowed `cue` bind below
                // is what keeps the click free of non-null assertions.
                // Missing audio is NOT checked here (spec «Условия показа»,
                // story 19): the click stays enabled and goes through the
                // hook's resolve-attempt door, whose failure surfaces as the
                // player panel's own inline error — the only error UI.
                const cue =
                  row.preview_start !== null && row.preview_start !== undefined
                    && row.preview_end !== null && row.preview_end !== undefined
                    ? { start: row.preview_start, end: row.preview_end }
                    : null;
                const cueSounding =
                  cue !== null && cueLabel === row.label && !!audioControls && audioControls.isPlaying;
                const cueLabelText = t(
                  cueSounding ? 'speakers.cue.stop' : 'speakers.cue.play',
                  { speaker: displayLabel(row.label) },
                );
                return (
                <li
                  key={row.label}
                  data-testid={`speaker-row-${row.label}`}
                  className="space-y-1"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="flex items-baseline gap-1.5">
                      <span className="text-sm font-medium">{displayLabel(row.label)}</span>
                      {/* The cue toggle (spec UI decision): after the label,
                          aria-label + title from the same string, like the
                          player panel's buttons. Unpublished controls (no
                          player at all) leave the button inert — the same
                          unavailable shape as a row timestamp without audio. */}
                      {cue && (
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-6 w-6"
                          data-testid={`speaker-cue-${row.label}`}
                          aria-label={cueLabelText}
                          title={cueLabelText}
                          aria-pressed={cueSounding}
                          // Only "controls not published" disables (no player
                          // at all) — the same unavailable shape as a row
                          // timestamp without a player. A missing audio file
                          // keeps the click live (spec story 19, see above).
                          disabled={!audioControls}
                          onClick={() => handleCueToggle(row.label, cue.start, cue.end)}
                        >
                          {cueSounding ? (
                            <Pause className="h-3.5 w-3.5" />
                          ) : (
                            <Play className="h-3.5 w-3.5" />
                          )}
                        </Button>
                      )}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {t('speakers.segmentCount', { count: row.segment_count })}
                    </span>
                  </div>
                  <SpeakerNamePicker
                    label={row.label}
                    value={selected[row.label] ?? null}
                    names={directoryNames}
                    directoryError={directoryError}
                    nameOwners={nameOwners}
                    disabled={isSaving}
                    onValueChange={(name) => setRowValue(row.label, name)}
                  />
                  {rowErrors[row.label] && (
                    <p className="text-xs text-destructive dark:text-red-500">{rowErrors[row.label]}</p>
                  )}
                </li>
                );
              })}
            </ul>
          )}
        </div>

        {panelError && <p className="text-sm text-destructive dark:text-red-500">{panelError}</p>}
      </SheetContent>
    </Sheet>
  );
}
