# Тёмная тема — исключения финальной grep-инвентаризации (тикет 07)

Date: 2026-11-28
Branch: `feat/dark-theme-07-final-sweep`

Финальный прогон инвентаризационного паттерна (см. `exploration/color-inventory.md`
§verification) по всему `frontend/src` после миграций тикетов 01–06 и доводки
«остатков» в тикете 07. Каждое оставшееся совпадение — либо в keep-list (ниже),
либо в мёртвом коде (таблица исключений). Мёртвый код **не удалялся** — удаление
вне рамок фичи.

## Мёртвый код с совпадениями паттерна (исключения, не мигрируются)

| Файл | Совпадений | Доказательство мёртвости (ripgrep по `frontend/src`) |
| --- | --- | --- |
| `components/ChunkProgressDisplay.tsx` | 40 | Компонент нигде не рендерится: `<ChunkProgressDisplay` — 0 совпадений. Единственный импорт файла — `hooks/useProcessingProgress.ts:2` импортирует только типы `ChunkStatus, ProcessingProgress`. |
| `components/DatabaseImport/LegacyDatabaseImport.tsx` | 13 | 0 импортёров (`LegacyDatabaseImport` встречается только в самом файле). |
| `components/DatabaseImport/HomebrewDatabaseDetector.tsx` | 11 | Импортируется только из мёртвого `LegacyDatabaseImport.tsx` (строки 9, 132) — транзитивно мёртв. |
| `components/BluetoothPlaybackWarning.tsx` | 6 | 0 импортёров. |
| `components/molecules/form-components/form-input-item.tsx` | 1 | 0 импортёров (`FormInputItem` — только собственный export). |
| `components/molecules/form-components/form-select-item.tsx` | 1 | 0 импортёров (`FormSelectItem` — только собственный export). |

Итого 72 совпадения в мёртвом коде. Дополнительно
`components/molecules/form-components/form-input-switch.tsx` тоже не имеет
импортёров, но совпадений паттерна не содержит — в таблицу не включён.
Кандидаты на удаление отдельной задачей (вне рамок dark-theme).

## Совпадения в комментариях (не рендерятся, не мигрируются)

- `components/AISummary/index.tsx:728,736,757,777,800,807` — внутри JSX-комментария
  `{/* ... */}` (строки 725–816, старый хедер саммари).
- `components/DeviceSelection.tsx:205–206` — закомментированные классы в JSX-комментарии.
- `app/globals.css:233` — CSS-комментарий со ссылкой на палитру `<mark>`.

## Keep-list живых совпадений (осознанно оставлены)

1. **Статусные оттенки** (user story 17): красный записи/ошибок, зелёный успеха,
   жёлтый/оранжевый предупреждений, синий прогресса и ссылок — иконки, точки
   статуса, прогресс-бары, спиннеры (`text-red-500/600`, `text-green-500/600`,
   `bg-blue-500/600`, `bg-orange-500`, градиенты `from-blue-500 to-blue-600` и т.п.).
2. **`text-white` на цветных подложках**: кнопки записи/стопа, акцентные кнопки
   `bg-blue-600`, кастомные варианты `ui/button.tsx` (green/blue/red).
3. **Фокусные кольца** `focus(-visible):ring-blue-500` / `focus:border-blue-500` —
   акцент фокуса сохранён во всех формах.
4. **Функциональные цвета уровня/уверенности**: `AudioLevelMeter`,
   `ConfidenceIndicator`, индикаторы записи (красный/оранжевый/синий пульс),
   шкала `bg-gray-400 opacity-30`.
5. **Средне-серые приглушённые элементы `text-gray-400`/`placeholder-gray-400`** —
   по светлоте совпадают с `--muted-foreground` тёмной темы (63.9%), читаемы на
   обеих темах: `LanguagePickerPopover`, `SummaryPanel` (шеврон),
   `Sidebar` (подпись версии), `ImportAudioDialog` (иконка пустого состояния).
6. **Инвертированные/disabled-состояния записи**: `bg-gray-300`/`bg-gray-400` +
   `text-white` у disabled/busy кнопок записи (`RecordingControls`,
   `ModelSettingsModal:1412`) — задокументировано ещё в инвентаризации.
7. **`ImportDropOverlay`** — изначально тёмная полупрозрачная подложка
   (`bg-blue-950/50`, `border-blue-400`, `text-blue-300/400`): на тёмной теме
   работает без изменений, на светлой выглядит как прежде.
8. **Классы с `dark:`-парами** на той же строке (основная масса совпадений
   паттерна после миграций).

## Что мигрировано в тикете 07 (область «остатки»)

- `app/feedback/page.tsx` — страница обратной связи на токены.
- `components/onboarding/OnboardingContainer.tsx`, `steps/WelcomeStep.tsx`,
  `steps/SetupOverviewStep.tsx`, `steps/DownloadProgressStep.tsx`,
  `shared/PermissionRow.tsx`, `shared/ProgressIndicator.tsx`,
  `shared/StatusIndicator.tsx` — токены + dark-пары; инвертированные элементы
  (активная точка шагов, CTA-кнопки `bg-gray-900`, градиент прогресса
  `from-gray-700 to-gray-900`) получили пары по конвенции тикетов 03–06
  (`dark:bg-gray-100`, `dark:from-gray-100 dark:to-gray-200`).
- `components/shared/DownloadProgressToast.tsx` — токены + dark-пары.
- `components/UpdateDialog.tsx`, `components/UpdateNotification.tsx` — токены,
  dark-пары подложек ошибок и синих ссылок (`dark:text-blue-400`).
- `components/ui/button.tsx` — вариант `gray` получил dark-пару
  (`dark:bg-muted dark:hover:bg-neutral-700`); варианты green/blue/red — keep
  (статусные оттенки + text-white).
- Контрастные правки кнопок: `text-white` добавлен к `Button` с переопределением
  фона (`ImportAudioDialog` ×2, `UpdateDialog`, `ModelSettingsModal`,
  `ComplianceNotification`) — иначе в тёмной теме `text-primary-foreground`
  (почти чёрный) оказывался на синей/зелёной подложке (~3.4:1).
- `SettingsModal` — белая ручка переключателя на синем треке в тёмной теме
  (`dark:after:bg-white`).
- `globals.css` — dark-пары скроллбара (`#525252`/`#737373`, Firefox
  `scrollbar-color`).
