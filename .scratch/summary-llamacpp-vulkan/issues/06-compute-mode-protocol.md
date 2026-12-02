# 06: Режим вычислений доезжает до саммаризации

**What to build:** Общая настройка «Режим вычислений» (auto/vulkan/cpu) начинает управлять саммаризацией. Generate-запрос протокола принимает аддитивное поле `backend`; ответ `ping` возвращает версию протокола, чтобы приложение отличало устаревший бинарь sidecar'а. Приложение читает сохранённый режим на старте каждого запроса генерации (как диаризация на старте прохода) и передаёт его в sidecar; неизвестное значение трактуется как `auto`. Смена эффективного вычислительного бэкенда или модели вызывает перезагрузку модели существующим механизмом — новое значение настройки применяется со следующей генерации без перезапуска приложения. Маппинг режима в бэкенд — чистая функция с тестами.

**Blocked by:** 05 (PR1 смержен).

**Status:** resolved

- [x] Смена настройки меняет вычислительный бэкенд следующей генерации без рестарта (видно в логах sidecar'а) — black-box: cpu→vulkan→cpu в одном процессе даёт три загрузки модели (`📥 Loading model ... (backend: ...)` ×3), auto→auto — `✓ Model already loaded`; приложение читает настройку на старте каждой генерации (§3).
- [x] Юнит-тесты: маппинг режима → бэкенд (включая неизвестное → auto), сериализация поля `backend` — `backend.rs` (8 тестов), `client.rs` (2 теста сериализации), `main.rs` (4 протокольных), `ffi.rs` (8 тестов выбора устройства), `engine.rs` (2 теста `load_needed`), `sidecar.rs` (3 теста версии) (§4).
- [x] Black-box тест протокола: `backend` принимается, `ping` возвращает версию протокола — 32 проверки в трёх сценариях против реального бинаря + staged runtime (§5).
- [x] Приложение с устаревшим бинарём sidecar'а диагностирует это по версии протокола — pong без поля `protocol` → WARN «binary is outdated» один раз на процесс sidecar'а; генерация продолжается; толерантность старого бинаря к полю `backend` проверена на бинаре, собранном из integration tip (§5, сценарий old-tolerance).

## Answer

**Решение: протокол v2 — аддитивное поле `backend` в generate-запросе и целочисленная версия в pong; запрошенный бэкенд фильтрует выбор устройства; смена бэкенда перезагружает модель в процессе; сравнение requested-vs-actual считается при каждой загрузке и логируется (шов тикета 07).** Sidecar и приложение совместимы в обе стороны со старыми версиями: serde игнорирует неизвестные поля запросов (старый sidecar проглатывает `backend`), старый клиент игнорирует неизвестные поля ответов (pong с `protocol`).

### 1. Дополнения протокола (точные имена полей)

- Запрос `generate`: новое опциональное поле **`backend`** (`"auto"`/`"vulkan"`/`"cpu"`; отсутствие или неизвестное значение → `auto`). Десериализация — `Option<String>` + терпимый `BackendRequest::parse` (trim + lowercase, всё прочее → Auto) — зеркало апп-сайд `ComputeMode::parse`.
- Ответ `pong`: новое поле **`protocol`** (целое). Выбрана **целочисленная константа `PROTOCOL_VERSION: u32 = 2`** (main.rs): версия 1 — до-версионный протокол без поля (приложение трактует отсутствие поля как «устаревший бинарь»), версия 2 — `backend` в generate + `protocol` в pong. Целое, а не строка: сравнение «старше/новее» тривиально для будущих версий; старые клиенты поле игнорируют (проверено).
- Остальной протокол байт-в-байт прежний: `response`/`goodbye`/`error`, форматы генерации, жизненный цикл.

### 2. Маппинг режима → бэкенд и семантика выбора устройства

| Настройка | Токен `backend` | Eligible-устройства (`ffi.rs::select_gpu_device`) | Итог при отсутствии GPU |
|---|---|---|---|
| auto (и любое неизвестное/отсутствующее) | `"auto"` | первый GPU/iGPU реестра ggml (прежнее поведение) | CPU, без WARN — это и есть auto-семантика |
| vulkan | `"vulkan"` | только устройства с backend-регистрацией «Vulkan» (case-insensitive) | деградация на CPU + WARN requested≠actual (апстримная деградация; ретрай+событие — тикет 07) |
| cpu | `"cpu"` | ни одного (GPU никогда не выбирается) | всегда CPU, WARN невозможен |

Чистые функции (llama-helper/src/backend.rs): `BackendRequest::parse`/`as_str`, `report_actual_backend(requested, selected_gpu_backend, gpu_layers) -> BackendReport { actual, mismatch }` — нормализованный фактический бэкенд («vulkan»/…/«cpu»; 0 оффлоаденных слоёв ⇒ «cpu») и флаг расхождения (только для явных запросов; auto не расходится никогда). Выбор устройства — `select_gpu_device(devices, mode)` в ffi.rs (расширенная сигнатура тикета 04).

«cpu → don't touch vulkan devices» реализовано как: устройство не выбирается эвристикой, `n_gpu_layers = 0`, все тензоры на CPU (`load_tensors: offloaded 0/25` даже при зарегистрированном Vulkan0). Сама загрузка Vulkan-модуля при старте рантайма не менялась (она нужна auto-режиму и предшествует запросу).

### 3. Поток настройки через приложение

- Чтение — существующим ридером `saved_transcribe_cpp_compute_mode(app)` (audio/transcription/engine.rs) **на старте каждой генерации саммари**: `summary/service.rs::process_transcript_background` (бывший `_app` стал `app`), один раз на джобу — зеркало дисциплины диаризации «на старте прохода»; отсутствующее/битое значение ридер уже превращает в Auto. Читается только для провайдера BuiltInAI (облачным провайдерам настройка не нужна, лишнего запроса в БД нет). Все generate-запросы одной джобы (чанки, combine, финальный, перевод/нормализация) несут один токен; sidecar применяет его per-запрос, так что смена настройки посреди джобы теоретически подействовала бы со следующего запроса — приложение же перечитывает её на следующей джобе (user story 9).
- Протаскивание: `generate_meeting_summary` → `generate_summary` (новый параметр `builtin_backend: ComputeMode`, игнорируется HTTP-провайдерами) → `generate_with_builtin` → поле `backend` запроса. `run_markdown_transform`/`translate_markdown`/`normalize_markdown_to_english` получили тот же параметр.
- Сериализация: `backend: backend.as_str().to_string()` — новый клиент шлёт поле всегда (`"auto"` при отсутствии настройки).
- Диагностика устаревшего бинаря: `summary_engine/sidecar.rs::send_ping` — pong без `protocol` → чистая `pong_protocol_version` → `log::warn!` «sidecar binary is outdated…» **один раз на процесс sidecar'а** (флаг `outdated_sidecar_warned`, сбрасывается на спауне); генерация продолжается (старый бинарь игнорирует `backend`). UI в этом тикете нет — log-level, как указано.

### 4. Перезагрузка и шов тикета 07

- Точка сравнения — `engine.rs::load_model_if_needed`: чистый предикат `load_needed(loaded, path, ctx, backend)` — reload при смене пути, context size **или бэкенда**; skip только при полном совпадении (`✓ Model already loaded`). `ModelState` хранит бэкенд загруженной модели.
- **Шов 07:** сразу после расчёта слоёв и до `Model::load` вычисляется `report_actual_backend(...)`; при `mismatch` — `⚠️ WARN: requested compute backend 'vulkan' but the model will run on 'cpu'`, иначе info-строка `• Compute backend: requested X, actual Y`. В коде стоит комментарий TICKET 07 SEAM: managed-ретрай на CPU при ошибке создания модели/контекста и событие `summary-backend-warning` вешаются на этот отчёт — `backend.as_str()` и `report.actual` это ровно payload события. Фолбэк не «липкий» by construction: состояние не кэширует деградацию, следующий запрос снова пробует запрошенный режим.

### 5. Тесты и смоук (что реально запускалось, linux x86_64, этот хост)

**Юнит sidecar'а** (`CARGO_TARGET_DIR=/tmp/opencode/slv06/target cargo test -p llama-helper`): **52 passed / 0 failed / 1 ignored** (было 35+1 в тикете 04; +17):
- `backend.rs` — 8: parse токенов, терпимость (None/«cuda»/«»/кейс/пробелы → auto), round-trip, 5 тестов `report_actual_backend` (auto никогда не mismatch; vulkan без устройства → mismatch; vulkan с оффлоадом → ok; 0 слоёв при найденном устройстве → честный cpu+mismatch; cpu всегда ok);
- `ffi.rs` — 8: 5 исторических тестов выбора GPU переведены на сигнатуру с режимом (auto, поведение неизменно) + 3 новых: cpu-режим не выбирает GPU при живом Vulkan0, vulkan-режим пропускает чужой backend (CUDA) и берёт Vulkan, vulkan без Vulkan-устройства → None;
- `engine.rs` — 2: `load_needed` (ничего не загружено → reload; совпадение всего → skip; смена только бэкенда → reload; смена ctx/пути → reload);
- `main.rs` — 4 протокольных: `backend` десериализуется, отсутствие → auto, неизвестный токен+мусорные поля tolerated, pong сериализуется ровно как `{"type":"pong","protocol":2}`;
- 1 ignored (живой смоук тикета 03) — прогнан с Qwen3.5-2B: pass, `requested auto, actual cpu`, генерация непустая.

**Юнит приложения** (`cargo test --lib summary` в frontend/src-tauri): **157 passed / 0 failed** (679 filtered). Новые: `client.rs` — сериализация `backend` (поле в json + маппинг ComputeMode→токен auto/vulkan/cpu); `sidecar.rs` — 3 теста `pong_protocol_version` (нет поля → outdated; `2` → Some(2); строка вместо числа → outdated).

**Black-box протокол** (драйвер /tmp/opencode/slv06/smoke.py, бинарь как чёрный ящик, staged runtime b12774, модель **Qwen3.5-2B-Q4_K_M.gguf** из `.shared/models` — 32 проверки, все PASS; stderr-логи рядом):
- `new-default` (GGML_VK_VISIBLE_DEVICES= пусто), 15/15: pong несёт `"protocol":2`; `backend:"cpu"` → `Device: none — CPU mode requested, GPU offload disabled`, `offloaded 0/25`, `requested cpu, actual cpu`, без WARN; `backend:"vulkan"` без устройств → генерация успешна на CPU + `⚠️ WARN: requested compute backend 'vulkan' but the model will run on 'cpu'` + reload; запрос без поля (старый клиент) → auto, `requested auto, actual cpu`; `backend:"cuda"`+мусорное поле → auto и `✓ Model already loaded` (без лишнего reload); shutdown→goodbye.
- `new-llvmpipe` (GGML_VK_VISIBLE_DEVICES=0, software-Vulkan — **не реальный GPU**), 14/14: `backend:"cpu"` при зарегистрированном `Vulkan0` → 0 слоёв (`offloaded 0/25`); смена на vulkan в том же процессе → reload + `requested vulkan, actual vulkan` + `offloaded 25/25`; обратно на cpu → снова reload + 0 слоёв. Три `📥 Loading model` на три смены режима — перезагрузка видна в stderr.
- `old-tolerance`, 3/3: бинарь, собранный из integration tip 33766cf (до-06 код): pong **без** поля protocol (именно это ловит WARN приложения); generate с `backend:"vulkan"` и мусорным полем успешен — новое приложение + старый sidecar не падают.
- Ручки `GGML_DISABLE_VULKAN` в dlopen-схеме нет (тикет 01 §6) — использована рабочая `GGML_VK_VISIBLE_DEVICES` (пусто/0).

**Фронтенд:** `bun test tests/lib/i18n-parity.test.ts tests/lib/i18n-usage.test.ts tests/components/transcript-settings-transcribecpp-section.test.tsx` — **24 pass / 0 fail** (строка `settingsTranscription.transcribeBackendDescription` обновлена en+ru: «…транскрибацию, диаризацию спикеров и генерацию саммари; применяется со следующей записи, диаризации или генерации саммари» / "…transcription, speaker diarization, and summary generation; takes effect from the next recording, diarization pass, or summary generation.").

### 6. Отклонения и честные оговорки

- **Коллизия cargo 1.100 ↔ tauri-build 2.6.1 (pre-existing, не этого тикета):** cargo 1.100 кладёт build-директорию пакета в `target/debug/build/llama-helper/`, а tauri build-script вычисляет каталог бинарей как `target/debug/build` и падает с `IsADirectory` на `remove_file`. Обход в этом worktree: llama-helper собирается с отдельным `CARGO_TARGET_DIR=/tmp/opencode/slv06/target`; в workspace-target пакет llama-helper не собирался. На чистом main-чекауте с cargo 1.100 воспроизведётся при любом `cargo build -p llama-helper` до сборки приложения — стоит завести отдельную задачу (вне скоупа 06).
- «Чтение на старте каждого запроса генерации» трактовано как «на старте каждой пользовательской генерации саммари» (джобы `api_process_transcript`), а не на каждый чанк — зеркало диаризации «на старте прохода» и без лишних чтений БД на чанк; протокольная сторона per-request в любом случае применяет токен (reload при смене).
- WARN requested≠actual срабатывает и когда Vulkan-устройство найдено, но эвристика дала 0 слоёв (VRAM ниже резерва): модель честно считает на CPU, и явный запрос vulkan не выполнен — информативно и не шумно (auto не WARN'ит никогда). Проверено юнит-тестом `report_zero_offloaded_layers_means_the_model_runs_on_cpu`.
- В app-запросе поле `backend` не опционально (новый клиент шлёт всегда); на старом sidecar это безопасно (проверено old-tolerance).
- llvmpipe — software-растеризатор: доказывает механику выбора/оффлоада, но не является замером GPU; аппаратная приёмка — тикет 05/08.
- E2E в Tauri-приложении (GUI-флоу) не прогонялся — как и в тикете 03, headless-окружение; протокол и движок покрыты black-box, байт-совместимость клиента — юнит-тестами сериализации. Ручные шаги: `pnpm run tauri:dev`, провайдер BuiltInAI, сменить «Режим вычислений» в настройках транскрибации, Generate summary → в stderr sidecar'а `Loading model ... (backend: ...)` и строка Compute backend; при устаревшем бинаре — WARN в логе приложения.

Коммиты ветки `slv/06-compute-mode-protocol`: feat(summary) — реализация; merge integration (тикет 09 приехал в процессе, конфликтов нет, тесты перегнаны). Артефакты: /tmp/opencode/slv06/ (smoke.py, *.stderr.log трёх сценариев).
