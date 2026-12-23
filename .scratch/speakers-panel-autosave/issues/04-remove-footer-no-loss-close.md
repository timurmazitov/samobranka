# 04: Remove the footer; closing never loses a change

**What to build:** The Speakers panel's footer and its two buttons ("Done" and "Cancel") are removed entirely. The panel closes only via its close affordance, Escape, or an outside click, and closing never discards work because every change is already saved. Closing is not blocked while a save is still in flight — the user is never trapped by a slow request — and the in-flight save completes on its own, still refreshing the transcript when it settles. If a save fails and its refusal arrives after the panel has already been closed, the failure surfaces as a toast so a change is never lost silently. Locale strings used only by the removed buttons and the panel's now-unused success message are cleaned up, and a message for the closed-panel failure toast is added.

**Blocked by:** 01 (Instant save of a row's name selection)

**Status:** resolved

- [x] The sheet footer and the "Done"/"Cancel" buttons are absent from the rendered panel; the panel closes via close button, Escape, or outside click.
- [x] Closing the panel does not block on an in-flight save and does not discard any completed change.
- [x] An in-flight save that settles after the panel is closed still refreshes the transcript.
- [x] A save that fails after the panel was closed raises an error toast, so the failure is not silent.
- [x] Locale strings only used by the removed buttons and the unused success message are removed; a string for the closed-panel failure toast is added.
- [x] Tests assert, through the panel seam, that closing during an in-flight save neither cancels the change nor blocks, and that a late failure after closing raises a toast.

## Comments

- Реализовано в ветке `feat/speakers-panel-autosave`: `49f5f3f` (футер и Done/Cancel удалены, закрытие не блокируется сохранением, тост `speakers.saveFailed` при отказе после закрытия, чистка locale), смёржено в `c38df64` (мёржер дополнительно удалил осиротевший ключ `speakers.done`). Тесты: 45 pass; i18n-usage/parity зелёные.
