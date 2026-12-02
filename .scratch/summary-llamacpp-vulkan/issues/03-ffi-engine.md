# 03: FFI-движок в sidecar'е (семантика auto)

**What to build:** Sidecar llama-helper генерирует саммари через новый движок: запиненный рантайм llama.cpp загружается через libloading из директории рантайма (dev env-override → директория рядом с бинарём), далее по FFI v1.1.0 — инициализация бэкенда, загрузка всех backend-модулей из явной директории, загрузка модели с числом GPU-слоёв, создание контекста, токенизация, decode, цепочка сэмплеров (penalties/top-k/top-p/temp/dist/greedy), вывод текста, остановка по eog/стоп-токенам. Stdio JSON-протокол, форматы запросов/ответов и приложение не меняются: старый клиент работает с новым sidecar'ом. Режим auto: апстрим сам деградирует Vulkan→CPU (модуль не загрузился / нет устройств / ошибка инициализации). Статическая линковка llama.cpp через биндинги из бинаря уходит (чистка манифеста — тикет 09).

**Blocked by:** 02 (Staging-скрипт).

**Status:** resolved

- [ ] Генерация саммари в Tauri-приложении работает end-to-end на новом движке в режиме auto (Linux) — **не проверено в этом окружении** (GUI-флоу с скачанной моделью каталога не автоматизируется headless; точные ручные шаги — в `## Answer` §8). Протокол и движок проверены black-box смоуком (§6), байт-совместимость со старым клиентом — по коду (§5).
- [x] С `GGML_DISABLE_VULKAN=1` генерация успешно завершается на CPU — **с заменой ручки**: в dlopen-схеме `GGML_DISABLE_VULKAN` не действует (тикет 01 §6); проверено с `GGML_VK_VISIBLE_DEVICES=` (пусто) и `=99` — генерация на CPU успешна в обоих случаях (§6, шаги 4–5).
- [x] Существующие юнит-тесты протокола и сэмплинга зелёные; новая логика покрыта тестами чистых функций (27 passed / 0 failed / 1 ignored, §6).
- [x] Бинарь не содержит статически слинкованного llama.cpp (проверено по составу зависимостей/артефакту, §7).

## Answer

**Решение: прямой FFI поверх dlopen запиненного рантайма b12774, протокол и жизненный цикл без изменений.** Крейт `llama-helper` перестроен из одного `main.rs` (750 строк, llama-cpp-2) в модульную структуру по образцу `transcribe_cpp_engine`; зависимость `llama-cpp-2 = 0.1.146` (и транзитивная `llama-cpp-sys-2` с cmake/bindgen-сборкой llama.cpp) удалена из манифеста и `Cargo.lock`, добавлена `libloading = "0.8"` (та же линия, что у `frontend/src-tauri` — в lock одна версия 0.8.9). Фичи `metal`/`cuda`/`vulkan` оставлены **пустыми no-op** с комментарием: CI передаёт `--features vulkan`/`metal` до тикета 09, отсутствующая фича уронила бы эти сборки; проверено — `cargo build -p llama-helper --features vulkan` и `--features metal` собираются.

### 1. Архитектура (модули, порядок загрузки, гейт)

```
llama-helper/src/
  main.rs      — протокол (Request/Response байт-в-байт как раньше), главный цикл, idle-timeout; 2 исторических теста протокола
  sampling.rs  — SamplingConfig (дефолты/клампы без изменений) + чистый sampling_plan (4 ветки цепочки)
  layers.rs    — чистый estimate_gpu_layers + detect_vram_gb (заглушка 4 ГБ сохранена) + default_gpu_layers (stderr-диагностика)
  runtime.rs   — разрешение директории рантайма (чистая resolve_runtime_dir_in + тонкая обёртка env/exe)
  error.rs     — FfiError (RuntimeNotFound/LibraryLoad/SymbolMissing/IncompatibleAbi)
  ffi.rs       — repr(C)-структуры и сигнатуры v1.1.0, три dlopen-хэндла, ABI-гейт, DeviceInfo/enumerate_devices
  engine.rs    — ModelState (load_model_if_needed/generate), RAII-обёртки Model/Context/BatchExt/SamplerChain
```

**Порядок разрешения рантайма** (`runtime.rs`): env-override `LLAMA_RUNTIME_PATH` (директория; задан, но без llama-библиотеки внутри → hard error с именем переменной, не фолбэк — дисциплина `TRANSCRIBECPP_LIBRARY_PATH`) → директория исполняемого файла (бандленая раскладка; на Windows DLL плоско рядом с exe) → только debug-сборки: `<workspace>/frontend/src-tauri/llama-runtime` через compile-time `CARGO_MANIFEST_DIR` (работает и для бинаря, скопированного в `frontend/src-tauri/binaries/`, — путь зашит при компиляции).

**Порядок загрузки** (`ffi.rs::LlamaRuntime::load_from`): dlopen `libggml-base` + `libggml` (хэндл `GgmlApi`; символы разнесены по двум библиотекам апстримом, а `GetProcAddress` на Windows не ищет по зависимостям — поэтому два хэндла, каждый символ из своей библиотеки) → dlopen `libllama` (хэндл `LlamaApi`, 34 символа; NEEDED-зависимости резолвятся из той же директории через `RUNPATH=$ORIGIN` апстрима — проверено readelf) → **гейт 1**: `llama_version()` против пина → `llama_backend_init()` → `ggml_backend_load_all_from_path(<dir>)` (явная директория, не default search) → **гейт 2**: `ggml_backend_dev_by_type(CPU) != NULL` → перечисление устройств с `ggml_backend_dev_memory` в stderr-диагностику. Имена библиотек per-OS: `libllama.so.1`/`llama.dll`/`libllama.dylib` (+ fallback-имена), аналогично ggml/ggml-base.

**ABI-гейт — отступление от буквы тикета, задокументированное:** тикет предлагал проверять «`llama_version()` содержит `build 12774`» и «`ggml_backend_reg_api_version()` == 3». По факту v1.1.0: `llama_version()` возвращает ровно `"1.1.0-dev"` (CMake `LLAMA_VERSION_BASE"-dev"`; строки «build 12774» в `libllama.so` нет — номер билда живёт только в CLI-бинарях), а публичного символа `ggml_backend_reg_api_version()` не существует — `GGML_BACKEND_API_VERSION = 3` объявлен во внутреннем `ggml-backend-impl.h` и **принудительно проверяется апстримом** в `load_backend` (модуль с чужим api_version отвергается, ggml-backend-reg.cpp:246). Поэтому гейт реализован так: (1) чистая `check_llama_version` принимает ровно `1.1.0`/`1.1.0-dev` (пин-константа `LLAMA_PINNED_VERSION`), всё прочее — `IncompatibleAbi` до любого иного вызова; (2) после `load_all_from_path` обязан зарегистрироваться CPU-девайс — модульный набор с несовместимым `GGML_BACKEND_API_VERSION` регистрирует ноль устройств и упирается в гейт с понятной ошибкой. Константа `GGML_BACKEND_API_VERSION: u32 = 3` зафиксирована в `ffi.rs` с этим объяснением.

### 2. API-поверхность v1.1.0 (решения против removed/deprecated)

| Старое (llama-cpp-2 / до-v1.x) | Новое (v1.1.0, не-deprecated) |
|---|---|
| `llama_new_context_with_model` (удалена) | `llama_init_from_model` |
| `llama_batch` + `llama_decode` (deprecated) | `llama_batch_ext_init/add_token/set_pos/set_output_logits/clear/free` + `llama_process(LLAMA_PROCESS_TYPE_DECODE)`; ненулевой статус = ошибка, как старый `decode()` |
| `llama_token_eog(ctx, tok)` (удалена) | `llama_vocab_is_eog(vocab, tok)` |
| `llama_token_to_piece(ctx, ...)` | `llama_token_to_piece(vocab, tok, buf, len, lstrip=0, special=true)` с историческим ретраем 32 байта → required |
| penalties 4 аргумента | `llama_sampler_init_penalties(n_vocab, last_n, repeat, freq, present)` — 5 аргументов, `n_vocab = llama_vocab_n_tokens(vocab)` первым |
| `LlamaModelParams::default().with_n_gpu_layers(n)` | `llama_model_default_params()` + override `n_gpu_layers` (та же семантика: default из библиотеки) |
| `LlamaContextParams::default().with_n_ctx/n_batch/n_threads*` | `llama_context_default_params()` + те же 4 override'а |

Цепочка сэмплеров — исторический порядок через чистый `sampling_plan`: penalties? → top_k → top_p(p, min_keep=1) → temp → dist(seed=millis); при temp<=0 — greedy (с penalties перед ним, если активны). Токенизация: `llama_tokenize(add_special=true, parse_special=true)` — в точности флаги старого `str_to_token(AddBos::Always)` (проверено по исходнику llama-cpp-2 0.1.146). Batch: logits только на последнем prompt-токене, индексация сэмплирования `n_prompt-1` → `0` — как раньше (`output_ids` в v1.1.0 переводит индекс батча в строку логитов так же, llama-context.cpp:1125). Стоп-токены подстрокой, UTF-8-стрим-декодер encoding_rs, статистика, threads=cores/2+2, n_ctx=n_batch=context_size, skip-релоад по (path, context_size), idle-timeout, nice/priority на стороне приложения — всё без изменений.

**Важная находка про accept (отклонение-фикс, влияет на golden-set):** старый код делал `sampler.sample()` + явный `sampler.accept(token)`, но `llama_sampler_sample` **уже вызывает accept внутри** — и в апрельском снапшоте (проверено по llama-sampler.cpp:870 в llama-cpp-sys-2 0.1.146), и в v1.1.0 (llama-sampler.cpp:958). Т.е. старый sidecar двойно-accept'ил каждый токен (penalties видели окно вдвое короче и двойной счёт повторов). Новый код accept'ит один раз (явного вызова нет) — это intended-семантика апстрима и пресетов. На greedy-выход не влияет; при temp>0 возможны расхождения с старым движком — учесть при golden-set сравнении (тикет приёмки этапа 1).

### 3. `auto`-семантика

Эвристика слоёв без изменений (заглушка 4 ГБ Vulkan сохранена, чистая функция — §4); модуль Vulkan грузится `load_all_from_path`, при отсутствии устройств/драйвера апстрим молча деградирует на CPU (наблюдено в смоуке: `ggml_vulkan: No devices found.` → генерация на CPU, exit 0). Поле `backend` — тикет 06; фолбэк-оркестрация с ретраем и событием — тикет 07.

### 4. Указатели тикету 04 (честный VRAM)

- Чистая функция: `llama-helper/src/layers.rs::estimate_gpu_layers(file_size_gb, model_layers, vram_gb, context_size) -> LayerEstimate` — формула не меняется, меняется источник `vram_gb`.
- Точка подключения VRAM: `layers.rs::detect_vram_gb` (сейчас заглушка 4.0 с TODO(ticket 04)); реальное число — через `ggml_backend_dev_memory(dev, &free, &total)` для фактически выбранного GPU-девайса. Символ уже забинден (`GgmlApi::backend_dev_memory`), перечисление девайсов с free/total — `ffi.rs::enumerate_devices`/`DeviceInfo` (сейчас приватны и используются для диагностики/гейта; 04/06/07 — ре-экспонировать через `LlamaRuntime`, хэндл `GgmlApi` живёт в `LlamaRuntime._ggml`).

### 5. Указатели тикетам 06/07 (`backend`, requested/actual)

- Поле `backend` входит аддитивно в `Request::Generate` в `main.rs` (serde игнорирует неизвестные поля — проверено смоуком шаг 3: запрос с `"backend":"vulkan"` и мусорными полями принимается; старый клиент ↔ новый sidecar байт-совместимы, клиентские структуры `summary_engine/client.rs:23-41` поле-в-поле совпадают с sidecar'ными).
- Requested-vs-actual после загрузки модели: перечисление `ggml_backend_dev_count/get` + `ggml_backend_dev_type` + `ggml_backend_dev_backend_reg`/`ggml_backend_reg_name` (всё забиндено, `ffi.rs::enumerate_devices`); фактический бэкенд модели виден по размещению слоёв (stderr `load_tensors: ... assigned to device ...`) и по наличию GPU-девайсов в реестре. Место сравнения — `engine.rs::load_model_if_needed` (рядом с будущим ретраем тикета 07).
- Разрешение рантайма и гейт уже сообщают в stderr загруженную версию и список устройств — туда же лягут WARN'и requested/actual.

### 6. Тесты и смоук (что реально запускалось, linux x86_64, этот хост)

**Юнит (швы спеки: чистые функции + протокол; нативный рантайм не поднимается):** `cargo test -p llama-helper` → **27 passed / 0 failed / 1 ignored**:
- протокол/сэмплинг (2 исторических, main.rs) — зелёные без изменений;
- `sampling.rs` — 5 тестов `sampling_plan` (4 ветки + «penalties требуют last_n>0»);
- `layers.rs` — 7 тестов `estimate_gpu_layers` (полный/частичный offload×2, ноль VRAM, VRAM ниже резерва, нечитаемый файл, промежуточные значения) — known-answer, посчитано вручную;
- `runtime.rs` — 5 тестов порядка разрешения (env wins, битый env = ошибка с именем переменной, первый подошедший dir, список searched, имена per-OS) — чистые, env инжектируется;
- `ffi.rs` — 4 layout-теста repr(C)-структур (размеры/офсеты `llama_model_params`=80, `llama_context_params`=176, chain=1, enum-значения) — эталон получен **компилятором C против запиненных заголовков v1.1.0** (`gcc -I include -I ggml/include`, программа /tmp/opencode/slv03/layout.c), не из Rust-кода; 2 теста `check_llama_version` (принимает `1.1.0`/`1.1.0-dev`, отвергает `0.9.0/1.0.0/1.1.1/1.10.0/2.0.0/пусто` с сохранением found); `error.rs` — 2 display-теста.
- 1 ignored: `engine.rs::staged_runtime_loads_a_model_and_generates` (по образцу `staged_library_passes_the_gate...` у transcribe.cpp): реальный рантайм + модель, gated на `LLAMA_HELPER_SMOKE_MODEL`; прогнан — pass (генерация непустая).

**Black-box смоук** (скрипт /tmp/opencode/slv03/smoke.sh, бинарь как чёрный ящик, staged runtime + SmolLM2-135M-Q8_0): 12/12 — ping→pong; greedy generate → валидный JSON с текстом (`" the capital of the country.\n\n..."`); неизвестные поля tolerated (ping и generate, включая будущее `"backend"`); `GGML_VK_VISIBLE_DEVICES=` и `=99` → генерация на CPU успешна; penalties+stop_tokens цепочка работает; shutdown→goodbye; битый `LLAMA_RUNTIME_PATH` → exit 1 с ошибкой, называющей переменную; несуществующая модель → protocol error response; смена context_size → релоад (2 загрузки/1 skip в stderr); malformed JSON → error response; release-бинарь: generate через `LLAMA_RUNTIME_PATH` OK, без рантайма — понятная ошибка со списком searched. stderr несёт диагностику модулей: `load_backend: loaded CPU backend from .../libggml-cpu-alderlake.so`, `ggml_vulkan: No devices found.`, версия+устройства с free/total GiB.

**Сборка без GPU-тулчейна:** `cargo build -p llama-helper` (и `--release`, и `--features vulkan/metal`) — чистый rustc, без cmake/bindgen/Vulkan SDK (в выводе сборки только rustc-шаги; на хосте Vulkan SDK отсутствует).

### 7. Доказательство «нет статического llama.cpp»

- `cargo tree -p llama-helper`: anyhow, encoding_rs, libloading 0.8.9, serde/serde_json (+tempfile dev) — **нет llama-cpp-2/llama-cpp-sys-2**; `grep -c llama-cpp Cargo.lock` → 0 (bindgen остался в lock только через macOS-only `coreaudio-sys`, к llama-helper отношения не имеет).
- Бинарь (debug и release): `nm -D` и `objdump -T` — **0** символов `llama_*`/`ggml_*` (строки-имена для dlsym в .rodata — ожидаемы, функций нет); `readelf -d` NEEDED: только `libgcc_s.so.1`, `libc.so.6`, `ld-linux` (у старого бинаря были libstdc++ и статически влинкованный ggml). Release-бинарь: 1.0 МБ.

### 8. Не проверено (честно)

- **End-to-end в Tauri-приложении** (чекбокс 1): на хосте есть DISPLAY и webkit2gtk, но нет скачанной BuiltInAI-модели и GUI-автоматизации; прогон не выполнялся и не имитировался. Ручные шаги: `cd frontend && pnpm install --frozen-lockfile && pnpm run stage:llama`; собрать sidecar `cargo build -p llama-helper` и скопировать `target/debug/llama-helper` → `frontend/src-tauri/binaries/llama-helper-x86_64-unknown-linux-gnu` (dev-fallback найдёт `llama-runtime` сам) или положить рантайм рядом с бинарём; `pnpm run tauri:dev`; в настройках выбрать провайдер BuiltInAI, скачать модель, открыть встречу с транскриптом → Generate summary; ожидать в stderr sidecar'а строки `🦙 llama.cpp runtime 1.1.0-dev loaded from ...` и `load_backend: loaded ...`; на машине с Vulkan GPU — `device ...: type gpu, backend Vulkan` и ускорение. Протокол-совместимость при этом уже доказана: клиент (`summary_engine/client.rs`) шлёт ровно те поля, что десериализует sidecar, а смоук §6 прогнал их black-box.
- Реальный GPU (на хосте только CPU; Vulkan-модуль грузился, устройств не нашёл → штатный CPU-фолбэк). Замер скорости CPU vs Vulkan — приёмка этапа 1 на железе.
- Windows/macOS lane'ы FFI-загрузки (код per-OS заложен: имена библиотек, отдельные хэндлы из-за GetProcAddress; прогон — devtest-артефакт тикета 09/этапа 2).

### 9. Прочие отклонения и заметки

- Двойной accept в старом коде — см. §2 (фикс с документацией, не «тихая» смена поведения).
- Idle-timeout внутри процесса ведёт себя ровно как раньше (логика цикла не тронута): проверка до блокирующего read_line, т.е. срабатывает только на запрос, пришедший после простоя с «не обновляющим» путём; реальный kill по простою — на стороне приложения, как и было.
- `node_modules` в worktree — симлинк на основной чекаут (`pnpm install` не дублировался); `pnpm run stage:llama` выполнен из worktree, рантайм staged и gitignored.
- AGENTS.md синхронизирован точечно (фичи-no-op, libclang только для macOS, `stage:llama` в dev-настройке, строка Source Map); полная чистка BUILDING.md/GPU_ACCELERATION.md/CI (`force-portable-ggml.cmake`, `verify-portable-ggml.cjs`, шаги Vulkan SDK) — тикет 09, там же удаление no-op фич.

Коммиты ветки `slv/03-ffi-engine`: см. `git log` (feat(llama-helper): FFI-движок поверх запиненного рантайма llama.cpp). Артефакты проверки: /tmp/opencode/slv03/ (smoke.sh + выводы шагов, layout.c).
