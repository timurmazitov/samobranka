# 10: Документация, ADR, GLOSSARY

**What to build:** Документация приводится к новой реальности в одном тикете: AGENTS.md (архитектура саммаризации: staged-рантайм llama.cpp, FFI в sidecar'е; режим вычислений общий для трёх движков; снятие строки про libclang — по результату тикета 09); GPU_ACCELERATION.md (саммаризация: Vulkan + CPU-фолбэк + toast; исправление найденного расхождения — документы утверждали «Linux-релиз CPU-only», а CI собирал с vulkan); BUILDING.md (шаг стейджинга рантайма, отсутствие требования Vulkan SDK); GLOSSARY.md (режим вычислений покрывает три движка; термины движка саммаризации); новый ADR, фиксирующий переход на staged-рантайм и отменяющий положения ADR 0007 про «llama-helper не затронут» и libclang; CHANGELOG.

**Blocked by:** 06, 07, 08, 09 (документирует финальное состояние всех веток).

**Status:** resolved

- [x] Ни один документ не противоречит коду и CI (включая бывшее расхождение о Linux Vulkan-сборке) — sweep-grep по `llama-cpp-2|llama_cpp|llama-cpp-sys|force-portable|verify-portable|Vulkan SDK|vulkan-sdk|--features vulkan|--features metal|CPU-only|libclang|cmake|RUSTFLAGS|AVX` по docs/ + AGENTS.md + GLOSSARY.md + CHANGELOG.md + README.md + .github/: каждое оставшееся вхождение — либо исторически помеченное (ADR 0006/0007 с пометой об отмене, ADR 0008, CHANGELOG, пояснения «механизм удалён»), либо отрицательное утверждение («No Vulkan SDK», «no CMake needed»); расхождение «доки говорят CPU-only, CI собирал с vulkan» устранено вместе с самой сборкой (тикет 09) и текстом (§1–§3 Answer).
- [x] Новый ADR оформлен, ссылается на спеку и помечает отменённые положения ADR 0007 — `docs/adr/0008-summary-on-staged-llamacpp-runtime.md` (русский, формат репо: статус-блокquote с Supersedes, Considered Options, Consequences); в ADR 0007 добавлена встречная пометка «частично superseded» по образцу 0006↔0007 (§1).
- [x] GLOSSARY обновлён (режим вычислений — три движка) — плюс «Вычислительный бэкенд», новые термины «Фолбэк вычислительного бэкенда», «Движок саммаризации», «Staged-рантайм llama.cpp» по конвенции `**Термин (англ.)**:` + `_Avoid_:` (§2).
- [x] CHANGELOG содержит пункты о смене движка, фолбэке и новом поведении настройки — `## [Unreleased]`: 3 записи в «Добавлено», 3 в «Изменено», 1 в «Удалено» (§4).

## Answer

**Итог: документация приведена к состоянию кода и CI после тикетов 01–09 и 11; написан ADR 0008 с двусторонней связью с ADR 0007; sweep-grep чист (оставшиеся вхождения — исторические или отрицательные); все внутренние ссылки и задокументированные команды/пути проверены механически.**

### 1. ADR

- **Новый `docs/adr/0008-summary-on-staged-llamacpp-runtime.md`** — «0008. Саммаризация на staged-рантайме llama.cpp через dlopen FFI», статус «принято (2026-12-02)». Контекст: отставание биндингов llama-cpp-2 (~7,5 мес), Windows CPU-only (апстримный CMake race #894), compile-time GPU, настройка не доходила до саммаризации, VRAM-заглушка 4 ГБ, расхождение доков с CI. Решение по частям: двухуровневый пин v1.1.0→b12774 + SHA-256 и staging-скрипт; FFI-слой с ABI-гейтом и порядком разрешения рантайма; протокол v2/v3 (поле `backend`, `protocol` в pong, `prepare`) и общий режим вычислений для трёх движков; managed-фолбэк + `summary-backend-warning` + toast; честный VRAM-детект; изоляция ggml-модулей в подкаталоге `llama-runtime\` (тикет 11); чистка CI. Considered Options: llama-server/HTTP (отклонён), ждать биндинги (отклонён), форк llama-cpp-sys-2 (отклонён), CI-сборка Linux-рантайма (запасной выход — не понадобился: гейт тикета 01, max GLIBC 2.34 < 2.35). Consequences: + Windows GPU, + сборка без GPU SDK/CMake, + воспроизводимый пин и политика бампов из спеки; честно зафиксированы single-accept вместо double-accept, ограничение фолбэка на численно сломанном драйвере (тикеты 05/07), невыполненные аппаратные прогоны (тикеты 05/08/11).
- **ADR 0007** — встречная пометка в статус-блокquote: «частично superseded (ADR 0008)», перечислены три отменённых положения (:15 «llama-helper не затронут» + libclang, :31 Vulkan SDK в CI); текст сохранён как история — по образцу 0006↔0007.

### 2. GLOSSARY.md

- «Режим вычислений» — теперь общий для трёх движков (transcribe.cpp, audio.cpp, llama.cpp-саммаризация), применение «со следующей записи/диаризации/генерации саммари».
- «Вычислительный бэкенд» — добавлена передача токена в generate/prepare-запросе sidecar'а.
- Новый термин «Фолбэк вычислительного бэкенда (compute backend fallback)» — единая семантика трёх движков (warning/ретрай/toast, «не липкий»).
- Новые термины в секции «Саммаризация»: «Движок саммаризации (summary engine)» (sidecar llama-helper, провайдер «Встроенный ИИ»/builtin-ai; Ollama и облако — мимо) и «Staged-рантайм llama.cpp (staged llama.cpp runtime)» (пин, `stage:llama`, `LLAMA_RUNTIME_PATH`, политика бампов). Оба с `_Avoid_:` по конвенции файла.

### 3. Документы (по файлам)

- **GPU_ACCELERATION.md**: вводный буллет Summaries переписан (staged-рантайм, общий режим, Windows GPU впервые); новая секция «## Summaries (llama.cpp)» по шаблону диаризационной (auto/vulkan/cpu, чтение на старте каждой генерации, протокол v3, CPU-фолбэк с toast раз за сессию включая auto, ограничение про сломанный драйвер, отсутствие CUDA-кодпаса, env-ручки `GGML_VK_VISIBLE_DEVICES`/`GGML_BACKEND_PATH`/`LLAMA_RUNTIME_PATH`, нерабочесть `GGML_DISABLE_VULKAN` в dlopen-схеме); Linux-заметка лишена требования Vulkan SDK (добавлены `libgomp1`/`libvulkan1`); macOS-заметка дополнена Metal-lane'ом llama.cpp. Секция Windows (тикеты 08/11) сохранена.
- **BUILDING.md**: буллет Windows packages — вместо «AVX2 baseline» честное «дефолтный x86-64 target Rust, per-ISA модули апстрима»; first-run sidecar setup лишён абзаца про cargo-фичи metal/cuda/vulkan; новая секция «First-run llama.cpp runtime (BuiltInAI summaries)» (`stage:llama` + `--verify`, состав, порядок разрешения, CI-parity, MIT-лицензия, маппинг в подкаталог); таблица команд дополнена `stage:llama`; Linux-секция — убраны фичи sidecar'а и cmake из apt-списков (в `Cargo.lock` ноль cmake — проверено grep'ом); «Runtime Vulkan» покрывает оба рантайма; macOS — вместо «CI builds sidecar with metal feature» — staged Metal-lane; Windows — удалён буллет CMake, переписан абзац distribution-сборок (force-portable/RUSTFLAGS/verify-portable удалены, изоляция llama-runtime в подкаталоге); из macOS-only LLVM-секции убрана оставшаяся Windows-PowerShell строка.
- **RUNNING_LINUX.md**: шаг 0 и шаг 4 упоминают три движка и шаг 3a; новый «## 3a. Рантайм llama.cpp для саммаризации» (стейджинг, состав, порядок разрешения, поведение режимов и фолбэка с toast, VRAM-детект, stderr-диагностика, env-ручки, деградация без рантайма — не краш); apt-список и таблица пакетов без cmake и libclang (macOS-only, со ссылкой на BUILDING); troubleshooting: убрана строка libclang, добавлены строки про нестейдженный рантайм и toast «Конспект создаётся на CPU», «долгая первая сборка» больше не упоминает компиляцию llama.cpp.
- **RUNNING_WINDOWS.md**: снято требование AVX2 (шаг 0 — базовый x86-64, per-ISA модули); убрано предложение про CMake; «Сборка варианта, близкого к релизному» переписана (флаги удалены из CI, отличия — стейджинг и подпись); §6 — три движка вместо одного transcribe.cpp; §10 — без RUSTFLAGS/CMAKE_PROJECT_INCLUDE/verify-portable, «Vulkan SDK не ставится» обосновано всеми тремя движками; строка про долгую сборку без компиляции llama.cpp. Шаги 5b/8 (тикеты 08/11) не дублировались.
- **architecture.md**: строка Summary Engine — BuiltInAI = sidecar llama-helper поверх staged llama.cpp (dlopen, общий режим, managed-фолбэк, ссылка на ADR 0008); Ollama и облачные провайдеры остаются (проверено по `llm_client.rs`: провайдеры OpenAI/Claude/Groq/Ollama/OpenRouter/BuiltInAI/CustomOpenAI живы).
- **AGENTS.md**: строка обзора — режим вычислений общий для трёх движков, фолбэки обоих toast'ов, BuiltInAI на staged-рантайме (ADR 0008); source-map сверен — строки summary/ и llama-helper (с backend.rs) актуальны, все ссылки таблицы существуют (механическая проверка).
- **README.md**: секция GPU — режим общий для трёх движков с уведомлением об откате; «Совместимость» — без AVX2, три рантайма; упоминания саммари — встроенный локальный движок наряду с Ollama/облачными.
- **building_in_linux.md**: три рантайма в интро, `stage:llama` в шаге подготовки, cmake убран из списков пакетов.
- **.github/workflows/ACCELERATION_GUIDE.md** (пропущенное тикетом 11): маппинг llama-runtime — в подкаталог, не плоско в корень; проверка бандла — модульный набор в `llama-runtime\`; строка CUDA приведена к «нет кодпаса, NVIDIA через Vulkan».
- **summary-system-prompt.md**: дрейфовавшие ссылки на код обновлены (`service.rs:242-251` fingerprint, `processor.rs:491-492` + `system_prompt.rs:71-82` выбор промпта); ссылка строки 25 (`format_prompt`, models.rs:297) проверена — валидна.

### 4. CHANGELOG.md (`## [Unreleased]`, стиль существующих записей)

- «Добавлено»: GPU-саммаризация на Windows впервые (vulkan-1.dll, MSVC CRT нюанс); фолбэк саммаризации на CPU с toast (апстрим-деградация vs один managed-ретрай, en+ru, раз за сессию, включая Auto, не «залипает», известное ограничение про сломанный драйвер); для разработчиков — `stage:llama`, `LLAMA_RUNTIME_PATH`, env-ручки.
- «Изменено»: смена движка на запиненный llama.cpp v1.1.0 (b12774) с dlopen FFI и ABI-гейтом (каталог/промпты/пресеты/модели без изменений, протокол аддитивен, политика бампов пина, ссылка на ADR 0008); «Режим вычислений» управляет саммаризацией без перезапуска; честный VRAM-детект вместо заглушки 4 ГБ.
- «Удалено»: статическая сборка llama.cpp и обвязка (llama-cpp-2/sys-2, cargo-фичи, force-portable-ggml.cmake, verify-portable-ggml.cjs, шаги Vulkan SDK, RUSTFLAGS; libclang — только macOS; нет требований AVX2).

### 5. Sweep-доказательства (что реально запускалось, linux x86_64, этот хост)

- **Grep-свип** (паттерны из тикета + `cmake|CMake|RUSTFLAGS|AVX`) по `docs/ AGENTS.md GLOSSARY.md CHANGELOG.md README.md .github/`: до правок — 40+ вхождений, из них ложных 17 (GPU_ACCELERATION:7,46; BUILDING:18,55,135,142-148,200,213,228,250; RUNNING_LINUX:34,40,46,51,287,295; RUNNING_WINDOWS:9,48,321-322,413-416,402; architecture.md:41; ACCELERATION_GUIDE:42,55,85; README:80); после правок — только исторически помеченные (ADR 0006/0007 с пометой об отмене, ADR 0008, CHANGELOG, «механизм удалён»-пояснения) и отрицательные утверждения. Полный вывод — в истории команд сессии.
- **Ссылки**: python-чекер по 14 тронутым файлам — все внутренние markdown-ссылки и якоря резолвятся (`all links OK`), включая новый якорь `#first-run-llamacpp-runtime-builtinai-summaries` и ссылки на ADR 0008 из ADR 0007/architecture/CHANGELOG.
- **Команды**: `stage:llama` и `stage:transcribe` существуют в `frontend/package.json` (:15, :14); форма `--verify` без `--` соответствует находке тикета 09.
- **Пути**: `frontend/scripts/stage-llama-native.mjs`, `frontend/src-tauri/scripts/stage-audiocpp-runtime.ps1`, `llama-helper/src/{runtime,backend}.rs`, `.scratch/summary-llamacpp-vulkan/{spec.md,golden/}`, маппинг `"llama-runtime": "llama-runtime"` в `tauri.windows.conf.json:7`, 8 шагов `stage:llama` в 4 workflow — всё существует; `grep -c cmake Cargo.lock` = 0 (обоснование удаления cmake из prerequisite'ов); RUSTFLAGS в workflow отсутствует (обоснование снятия AVX2/x86-64-v2).
- **Факты кода**: порядок разрешения рантайма и `RUNTIME_SUBDIR` (`runtime.rs:78-84`), `PROTOCOL_VERSION = 3` (`main.rs:43`), чтение режима на джобу и prepare-эмит (`service.rs:605,632`), провайдеры LLM (`llm_client.rs:215-224`), строки toast'ов en+ru, каталог моделей (qwen3.5:2b/4b, gemma3:4b/1b) — сверены с источниками.

### 6. Сознательно оставлено / ограничения

- **Не запускались сборки и тесты** — docs-only тикет по его формулировке (верификация grep/линк/консистентность); код не менялся.
- Исторические разделы ADR 0006/0007 и «Контекст» summary-system-prompt.md (описание до-реализации) сохранены как история — помечены статусами.
- `docs/research/*` (upstream-0.5.0.md, audiocpp-cpu-diarization.md) — исследовательские заметки с датированными фактами эпохи llama-cpp-sys-2; оставлены как исторические.
- Вердикт человека по golden-set (тикет 05) и аппаратные прогоны (05/08/11) в документах не выдаются за свершившиеся — ADR 0008 фиксирует их как невыполненные.
- `git merge integration/summary-llamacpp-vulkan` перед финализацией — «Already up to date» (no-op, как ожидалось).

Коммиты ветки `slv/10-docs-adr`: docs: ADR 0008, глоссарий и документация под staged-рантайм llama.cpp; docs(summary-llamacpp-vulkan): тикет 10 resolved. Не запушено.
