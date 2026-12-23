# 03: Hand a person between two rows in one atomic save

**What to build:** In the Speakers panel, a name that another row of the same meeting already holds is no longer blocked in the picker — it stays visible with the owner hint that says which speaker currently holds it, but choosing it is allowed and performs a single hand-over: the person moves from the previous holder to the chosen row in one save. The backend accepts this as one transaction (its conflict check looks at the resulting state, so a swap-shaped batch passes while one person for two speakers is refused), so the person keeps its identity and is never briefly orphaned from the directory and recreated between two separate steps. Reassignment becomes a single click instead of free-then-assign.

**Blocked by:** 01 (Instant save of a row's name selection)

**Status:** resolved

- [x] A directory name currently held by another row of the same meeting is selectable in the picker (not disabled), while the owner hint is still shown.
- [x] Choosing that name issues a single save that assigns the person to the chosen row and releases the previous holder to an empty name, in one batch.
- [x] The hand-over is atomic: the person's identity is preserved (no orphan window in the directory and no recreation).
- [x] A genuine one-person-for-two-speakers conflict is still refused atomically by the backend, leaving no partial binding.
- [x] Tests assert, through the panel seam, that handing a person between two rows produces exactly one save call containing both the new assignment and the release of the previous holder.

## Comments

- Реализовано в ветке `feat/speakers-panel-autosave`: `c817366` (владелец остаётся в подсказке, но опция доступна; hand-over одним батчем `[{label,name},{holder,null}]`), смёржено в `dfaa2fb`. По итогам code-review (`b0e3a84`) убран гейт по составу каталога и батч строится из сохранённого состояния в момент отправки — conforme spec L68–69/L91–93. Тесты: 41 pass на момент мержа.
