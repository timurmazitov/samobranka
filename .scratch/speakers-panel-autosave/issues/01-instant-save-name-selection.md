# 01: Instant save of a row's name selection

**What to build:** In the Speakers panel, choosing an existing person from the people directory for a speaker, or choosing "No name", persists immediately — the naming decision takes effect the moment the user makes it, with no commit step. A chosen name is sent as its own save (a clear is sent as an empty name), and the transcript behind the panel refreshes so the speaker chips show the new name without a reload. While a save is running, the name pickers are unavailable, and successive selections are applied one after another in order, never racing each other. If the backend refuses a save, that row rolls back to its last saved name and explains the refusal on the row itself; there is no success toast for ordinary edits. The commit button is no longer needed to make a change stick (the draft-and-commit model is gone), but the footer buttons themselves are removed in a later ticket.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Choosing an existing directory name for a speaker issues exactly one save for that row with that name, immediately, with no commit action required.
- [x] Choosing "No name" for a speaker saves the cleared name immediately (sent as an empty name).
- [x] The success toast is not shown for ordinary edits; the value remaining in the row's selector is the only confirmation.
- [x] The name pickers are disabled while a save is in flight, and a second selection made during that time is queued and applied only after the first save settles (ordered, not concurrent).
- [x] On a backend rejection, the affected row reverts to its last saved name and the failure message is shown on that row.
- [x] After a successful save the transcript list is refetched so speaker chips reflect the new names.
- [x] Tests exercise the panel through the existing component seam (mocked backend commands and injected clients), asserting the saves issued and the rendered row state, not internal queue/draft structures.

## Comments

- Реализовано в ветке `feat/speakers-panel-autosave`: `28f0f44` (мгновенное сохранение выбора, FIFO-очередь, откат строки при отказе, рефетч транскриптов), смёржено в `a07d853`. Тесты: `frontend/tests/components/speakers-panel.test.tsx` (bun:test, мок `invoke`), прогон на момент мержа — 38 pass.
