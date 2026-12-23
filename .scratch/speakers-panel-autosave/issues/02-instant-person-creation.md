# 02: Instant person creation via the "Create <name>" option

**What to build:** In the Speakers panel, typing a name that is not yet in the people directory and choosing the "Create <name>" option registers that person in the directory and assigns it to the speaker immediately — no commit step. Because the save may have created a person, the people directory is re-read afterward so the newly created name becomes available to other rows of the panel right away, in the shared alphabetical order.

**Blocked by:** 01 (Instant save of a row's name selection)

**Status:** resolved

- [x] Typing a brand-new name in a row's picker and choosing the "Create <name>" option saves the assignment immediately, registering the new person in the people directory.
- [x] After a save that created a person, the people directory is re-read so the new name is selectable for other rows without reopening the panel.
- [x] A new person created this way is available to every meeting (directory is global, not per meeting), consistent with existing directory semantics.
- [x] Tests assert, through the panel seam, that the "Create" path issues one immediate save with the typed name and that the directory is re-read afterward.

## Comments

- Реализовано в ветке `feat/speakers-panel-autosave`: `1ec39b9` (тест на seam: «Создать <имя>» сохраняет сразу, каталог перечитывается; production-путь уже обеспечивался тикетом 01 — проверено мутацией), смёржено в `c42593f`. Тесты: 39 pass в `speakers-panel.test.tsx`.
