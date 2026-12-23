Status: resolved

# Spec: Instant autosave in the Speakers panel

## Problem Statement

The user opens the Speakers panel to name the diarized speakers of a meeting.
Today every name they pick is held in a local draft and does nothing until they
press "Done"; "Cancel", Escape, or an outside click silently throws all of those
picks away. This forces the user to remember to press "Done" before dismissing
the panel, and a careless outside click loses work. The user wants each naming
decision to take effect the moment they make it, and wants the "Done" and
"Cancel" buttons gone entirely. The same applies to creating a brand-new person:
typing a name and choosing it should register the person immediately, not on
"Done".

## Solution

The Speakers panel saves each change to the backend as soon as the user makes
it. Picking a directory name, choosing "No name", or selecting the "Create
<name>" option on a row immediately persists that assignment (and, for a new
name, creates the person in the people directory) without any commit step. The
"Done" and "Cancel" buttons and the sheet footer are removed; the panel closes
only via its close button, Escape, or an outside click — closing never discards
a change, because there is nothing left to discard. A save that the backend
rejects rolls the row back to its last saved name and shows the failure on that
row; if the panel was closed before the answer arrived, the failure surfaces as
a toast instead so a change never disappears silently.

## User Stories

1. As a meeting reviewer, I want a name I pick for a speaker to be saved immediately, so that I never have to remember to confirm my edits.
2. As a meeting reviewer, I want the "Done" and "Cancel" buttons removed, so that there is no commit step to miss.
3. As a meeting reviewer, I want closing the panel (close button, Escape, or outside click) to keep every change I already made, so that dismissing the panel never loses work.
4. As a meeting reviewer, I want to assign an existing person from the directory to a speaker with one click, so that naming is fast.
5. As a meeting reviewer, I want to clear a speaker's name ("No name") and have it take effect immediately, so that removals are as instant as assignments.
6. As a meeting reviewer, I want to create a new person by typing a name and choosing it, with the person registered in the directory right away, so that I do not have to press "Done" to keep a new name.
7. As a meeting reviewer, I want the freed person to disappear from the directory when the last meeting reference to it is cleared, consistent with the existing garbage-collection rule.
8. As a meeting reviewer, I want to move a person from one speaker to another in this meeting with a single click, so that reassignment is not a two-step free-then-assign dance.
9. As a meeting reviewer, when I move a person between two rows, I want that to be one atomic save, so that the person is never briefly orphaned and recreated.
10. As a meeting reviewer, I want a name that another row in this meeting already holds to remain selectable (with the owner still labeled), so that I can hand it over directly.
11. As a meeting reviewer, I want the transcript chips behind the panel to refresh after each save, so that the transcript reflects the new names without a reload.
12. As a meeting reviewer, I want the people directory refreshed after a save that may have created a person, so that a name I just created is available to other rows.
13. As a meeting reviewer, I want each save to be an immediate, unambiguous confirmation (the name stays in the row's selector), without a success toast, so that the panel does not fill up with confirmations during a burst of edits.
14. As a meeting reviewer, when the backend rejects a save, I want the row to revert to its last saved name, so that the panel never shows a name that is not actually stored.
15. As a meeting reviewer, I want a rejected save to explain itself on the offending row, so that I can fix the specific problem.
16. As a meeting reviewer, if a save fails after I have already closed the panel, I want a toast to tell me, so that the failure is never silent.
17. As a meeting reviewer, I want the name pickers disabled while a save is in flight, so that I cannot create a half-applied state by racing the backend.
18. As a meeting reviewer, I want my rapid successive edits to be applied in order (each waits for the previous save), so that concurrent saves cannot read stale state and conflict with each other.
19. As a meeting reviewer, I want a conflicting assignment (one person for two speakers) that I somehow trigger to be refused atomically, so that no partial binding is left behind.
20. As a meeting reviewer, I want to be able to close the panel even while a save is still running, so that I am never trapped by a slow request.
21. As a meeting reviewer, I want the speaker voice-preview cue buttons and the manual diarization run to keep working unchanged, so that autosave does not disturb the rest of the panel.
22. As an agent implementing this, I want the existing Tauri batch assignment command to stay unchanged, so that the backend's transactional guarantees are reused rather than duplicated.

## Implementation Decisions

- **No draft-on-commit model.** Remove the draft-and-commit flow of the Speakers
  panel. Each name selection triggers a save directly; there is no batch held
  until a commit button is pressed.
- **Reuse the existing Tauri batch assignment command** (the command that saves
  the panel in one transaction; either every assignment applies or none does).
  It already validates the whole batch before writing, computes the conflict
  check on the *resulting* state (so a swap in one batch is allowed while one
  person for two labels is rejected), runs in a single transaction, creates or
  reuses the person, garbage-collects orphaned directory entries, and bumps the
  meeting timestamp only on real change. The backend is not changed.
- **Every save is sent as a self-contained batch** built at the moment of the
  selection: the changed row plus, when the chosen person is currently held by
  another row of this meeting, an automatic release of that other row to `null`.
  This makes "hand a person from row A to row B" one atomic batch that the
  backend's resulting-state check accepts, keeping the person's identity (no
  orphan window, no recreation). Releasing a row to `null` is sent as `null`
  exactly as today's "No name" path does.
- **Creating a person** uses the same path: choosing the "Create <name>" option
  is just a selection whose name is not yet in the directory; the backend's
  find-or-create registers the person. It is saved instantly like any other
  selection.
- **Saves are serialized in a FIFO queue.** A new selection enqueues a save that
  waits for the in-flight save to settle before it is sent, so concurrent saves
  never read stale bindings. During an in-flight save, the name pickers are
  disabled (the current `isSaving`-style gate, now per in-flight save rather than
  a commit button).
- **Success feedback:** no success toast for ordinary edits — the value persisting
  in the row's selector is the confirmation. The success `speakers.saved` toast is
  dropped from the panel.
- **Failure handling:** on a rejected save, revert only the affected row(s) to
  their last saved name and show the failure on that row (reusing the existing
  row-error mechanism and its conflict-label detection). If, at the moment the
  save settles, the panel is already closed, surface the failure as an error
  toast so the loss is not silent.
- **Removable names become selectable.** A person currently held by another row
  of the same meeting is no longer disabled in the picker; the owner hint stays so
  the user sees who holds it, but choosing it triggers the hand-over batch. The
  previous blocking rule existed to prevent a rejected commit under the batch
  model and is no longer the right behavior under instant save.
- **Footer removed.** The sheet footer and its two buttons ("Done", "Cancel") are
  removed entirely; the panel closes via its close affordance, Escape, or outside
  click. Closing no longer discards anything; it still stops any armed cue and
  leaves segment mode as before.
- **Closing is not blocked by an in-flight save.** Unlike today, where Escape /
  outside click are blocked while `isSaving`, the panel may be closed during a
  running save; the save completes on its own and the transcript refetch still
  runs when it settles.
- **Transcript + directory refresh** after each successful save remain as today
  (refetch paginated transcripts so chips update; re-read the directory because a
  save may have created a person).
- **Locale strings** for this panel's "done"/"cancel" labels are no longer used by
  this panel; the success message becomes unused by this panel. A message for the
  closed-panel save-failure toast may need to be added.
- **Out of scope:** backend/repository command, diarization-run flow, cue/voice
  preview behavior, the manual diarization button, and the people directory's
  global GC semantics are unchanged.

## Testing Decisions

- Test at the existing highest seam: render the Speakers panel component with the
  Tauri `invoke` mocked and the diarization/model/pass-store clients injected, as
  the current speakers-panel test file already does. Assert on externally visible
  behavior — the arguments and count of `api_assign_meeting_speakers` calls and the
  rendered row state — not on internal draft/queue data structures.
- Good tests here observe: (a) choosing an existing directory name on a row issues
  exactly one save call for that row with that name, immediately (no commit step);
  (b) choosing "No name" sends `null`; (c) the "Create <name>" path sends the typed
  name immediately; (d) handing a person between two rows sends a single batch that
  assigns the target row and releases the previous holder to `null` in one call;
  (e) the footer/commit buttons are absent from the rendered panel; (f) closing via
  outside click/Escape does not cancel or roll back a completed save and does not
  block on an in-flight one; (g) a rejected save reverts the row to its last saved
  value and shows the message on that row; (h) a rejected save whose response
  arrives after the panel was closed raises an error toast; (i) pickers are disabled
  while a save is in flight and successive selections are applied in order;
  (j) a directory name held by another row is selectable (not disabled) while the
  owner hint is still shown.
- **Modules tested:** the Speakers panel component (frontend component tests).
- **Prior art:** the existing component test file for the Speakers panel already
  mocks `invoke` and drives the name picker, covering the old Done/Cancel/batch
  stories; those commit-oriented cases are rewritten to assert instant-save
  behavior above. The pass-indicator and cue panel test files show the same
  seam pattern for injecting stores/clients.

## Out of Scope

- Any change to the Tauri assignment command, the speaker repository, its
  transaction or conflict rules, the person-directory schema, or its GC rule.
- Diarization run, its indicators, retry, and the manual-run availability probes.
- The speaker voice-preview cue buttons and meeting audio player behavior.
- Renaming/reordering speakers and any feature beyond name assignment/clearing
  and new-person creation.
- Multi-user / cross-window concurrency beyond the single-panel save queue.

## Further Notes

- The backend already accepts the key case that the draft model was working
  around: assigning a person to a new row while releasing its previous holder in
  the same batch is a swap-shaped transaction that passes the resulting-state
  conflict check, which is why instant saves stay atomic without backend changes.
- The save queue exists because two genuinely concurrent single-row saves could
  otherwise each read stale bindings and conflict; serializing them preserves the
  backend's guarantees from the client side.
