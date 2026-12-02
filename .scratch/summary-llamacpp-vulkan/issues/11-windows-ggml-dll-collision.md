# 11: Windows: коллизия ggml*.dll в корне установки (llama-runtime vs transcribecpp-runtime)

**What to build:** Windows-инсталлятор сейчас раскладывает два ggml-рантайма плоско в один каталог: `tauri.windows.conf.json` маппит и `transcribecpp-runtime`, и `llama-runtime` в корень установки (`.`), а оба архива содержат одноимённые файлы — `ggml.dll`, `ggml-base.dll`, `ggml-vulkan.dll` и 9 общих per-ISA модулей `ggml-cpu-*.dll` (alderlake, cannonlake, cascadelake, haswell, icelake, sandybridge, skylakex, sse42, x64). При установке одноимённые файлы перезаписывают друг друга (победитель зависит от порядка копирования ресурсов), и оба движка — transcribe.dll в процессе приложения и llama.dll в процессе sidecar'а — оказываются на чужом ggml. Нужна раскладка, при которой каждый движок грузит свои модули ggml: разнести рантаймы по каталогам и научить резолюцию обоих движков (и порядок dlopen в `llama-helper/src/ffi.rs`) работать с этой раскладкой; проверка — на Windows-машине (транскрибация + саммари на одной установке).

**Blocked by:** — (найдено тикетом 08; блокирует Windows-смоук тикета 08 и любой Windows-релиз с саммаризацией).

**Status:** resolved

- [ ] В установленном приложении transcribe.cpp и llama.cpp используют каждый свой набор ggml-модулей (проверено на Windows: транскрибация и саммари работают на одной установке, в логах/дiagnostics — ожидаемые версии). **Осталось на Windows-железе** (шаги — в Answer §«Что осталось»; чек-лист — тикет 08 §5, пункт C)
- [x] Выбранная раскладка отражена в `tauri.windows.conf.json`, резолюции движков и документации (RUNNING_WINDOWS.md шаг 5b/8, GPU_ACCELERATION.md)
- [x] Регрессионная проверка: dev-раскладка (LLAMA_RUNTIME_PATH / TRANSCRIBECPP_LIBRARY_PATH) не затронута

## Evidence (статически, тикет 08, 2026-12-02)

1. **Архивы.** `llama-b12774-bin-win-vulkan-x64.zip` (SHA-256 `d29a1626…76f22`, пин `stage-llama-native.mjs`) — плоский, содержит `ggml.dll`, `ggml-base.dll`, `ggml-vulkan.dll`, 14 × `ggml-cpu-*.dll`. `transcribe-native-0.4.2-windows-x86_64-cpu-vulkan.tar.gz` (SHA-256 `6094102c…c8aa`, пин `stage-transcribe-native.mjs`) — содержит `ggml.dll`, `ggml-base.dll`, `ggml-vulkan.dll`, 9 × `ggml-cpu-*.dll`. Пересечение имён — 12 файлов.
2. **Конфиг.** `frontend/src-tauri/tauri.windows.conf.json`: `"transcribecpp-runtime": "."` и `"llama-runtime": "."` — оба в корень установки; ресурсы копируются содержимым, одноимённые файлы перезаписываются.
3. **Импорты (objdump).** `transcribe.dll` импортирует `ggml.dll`/`ggml-base.dll` на загрузке; `llama.dll` — тоже. Windows-загрузчик резолвит импорты из каталога exe (libloading 0.8.9 зовёт `LoadLibraryExW` с flags=0 — без `LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR`), т.е. обе DLL свяжутся с тем ggml, что физически остался в корне.
4. **Почему это не чинится конфигом.** Перенос transcribe.cpp в его per-lane подкаталог (`transcribe-libs\windows-x86_64-cpu-vulkan\` — резолюция уже поддержана, `wrapper.rs::resolve_library_path_in`, скан модулей идёт из каталога библиотеки, `wrapper.rs::init_backends`) не спасает: load-time импорты `transcribe.dll` всё равно свяжутся с корневым (llama'вским) ggml, а её per-ISA модули собраны под другой `GGML_BACKEND_API_VERSION` и будут отвергнуты чужим реестром. Перенос llama-runtime в подкаталог требует кода: `runtime.rs` ищет только рядом с exe, а `ffi.rs::load_from` грузит `ggml.dll` раньше `ggml-base.dll` — импорт `ggml-base.dll` первой DLL свяжется с корневой (чужой) до явной загрузки своей (нужен порядок «сначала ggml-base», плюс проба подкаталога в `runtime.rs`).
5. **Сценарии поломки.** Побеждает llama-runtime (порядок копирования в конфиге — llama последним): транскрибация молча работает на ggml b12774 — связка вне ABI-гейта (contract.json пинит только саму transcribe.dll), не тестирована. Побеждает transcribe-runtime: `llama.dll` b12774 на старом ggml — вероятны missing exports и отказ саммаризации.

## Fix direction (для исполнителя)

- llama-runtime → подкаталог установки (например `llama-runtime` → `llama-runtime`): добавить пробу `exe_dir/llama-runtime` в `llama-helper/src/runtime.rs` (порядок: env → подкаталог → плоско у exe → debug-fallback) и в `llama-helper/src/ffi.rs` грузить `ggml-base.dll` до `ggml.dll`; маппинг в `tauri.windows.conf.json` сменить на `"llama-runtime": "llama-runtime"`. Sidecar-процесс изолирован, preload-порядок делает его устойчивым к чужому ggml в корне.
- transcribe.cpp остаётся плоско в корне (текущее shipped-поведение; его ggml в корне один).
- Альтернатива — симметричный preload ggml в `transcribe_cpp_engine/ffi.rs` + per-lane подкаталог для transcribe; больше кода, тот же эффект.
- Проверка на Windows-машине обязательна (guardrails): обе фичи на одной установке + `transcribecpp_diagnostics` + stderr sidecar'а.

## Answer

### Корневая причина

Оба нативных рантайма (llama.cpp b12774 для саммаризации и transcribe.cpp 0.4.2 для транскрибации) поставляются с одноимёнными `ggml.dll` / `ggml-base.dll` / `ggml-vulkan.dll` и общими per-ISA `ggml-cpu-*.dll` (12 пересекающихся имён), а `tauri.windows.conf.json` маппил оба архива плоско в корень установки — при установке файлы перезаписывали друг друга, и оба движка оказывались на чужом ggml. Windows-загрузчик усугублял это дважды: импорты DLL резолвятся сначала из каталога приложения (а не из каталога самой DLL), а одноимённый модуль, уже загруженный в процесс, переиспользуется для последующих импортов — поэтому выигрывал тот набор ggml, что физически остался в корне, независимо от того, кто его загружал.

### Из чего состоит фикс

1. **Изоляция в подкаталог** — `frontend/src-tauri/tauri.windows.conf.json`: маппинг `"llama-runtime": "llama-runtime"` (было `"."`). Рантайм llama.cpp теперь живёт в одноимённом подкаталоге установки; transcribe.cpp остаётся плоско в корне (его ggml в корне один).
2. **Проба подкаталога** — `llama-helper/src/runtime.rs`: порядок резолюции `LLAMA_RUNTIME_PATH` → `<exe>\llama-runtime` (новое, все платформы) → плоско рядом с exe (обратная совместимость со старыми установками и ручной dev-раскладкой) → debug-fallback `frontend/src-tauri/llama-runtime`. Чистая функция `install_search_dirs` + константа `RUNTIME_SUBDIR`.
3. **Безопасный порядок загрузки** — `llama-helper/src/ffi.rs`: чистая функция `preload_order()` (ggml-base → ggml → libllama, per-OS имена файлов) реально используется в `LlamaRuntime::load_from`/`GgmlApi::load`; на Windows каждая библиотека грузится через `LoadLibraryExW` с `LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS` (обёртка `load_library`), чтобы импорты каждой DLL резолвились сначала из её собственного каталога, а уже загруженные одноимённые модули переиспользовались для остальных. Двойная защита: preload-порядок + флаги поиска.

### Тесты

`cargo test -p llama-helper`: **66 passed / 0 failed / 1 ignored** (было 62/1 — добавлены 4):

- `runtime::tests::install_layout_probes_the_runtime_subdirectory_before_the_flat_exe_dir` — порядок проб: подкаталог раньше плоского каталога exe;
- `runtime::tests::the_bundled_subdirectory_wins_over_a_stray_flat_runtime` — подкаталог побеждает «забытый» плоский рантайм рядом с exe;
- `runtime::tests::a_flat_runtime_next_to_the_exe_still_resolves` — обратная совместимость плоской раскладки;
- `ffi::tests::preload_order_is_dependency_safe_with_platform_file_names` — порядок preload по литеральным именам файлов платформы.

Windows-ветка `load_library` (libloading 0.8.9: `Library::load_with_flags`, константы `LOAD_LIBRARY_SEARCH_*`, `From<os::windows::Library>`) сверена с исходниками закреплённого крейта; на Linux-хосте компилируется только cfg-ветка Unix.

### Функциональная симуляция изоляции (linux x86_64, release-сборка sidecar)

Раскладка `/tmp/opencode/slv11/bin/`: `llama-helper` + подкаталог `llama-runtime\` с настоящим стейдженным рантаймом (ubuntu-vulkan-x64, SHA-256 архива сверен стейджером) + **чужие** `libggml.so.1`/`libggml-base.so.1` рядом с exe (gcc-стабы, не экспортируют ничего — аналог чужого набора transcribe.cpp). Запуск с `LD_LIBRARY_PATH=<каталог exe>` (на Linux эта переменная бьёт `$ORIGIN`-RUNPATH — стабы реально в пути поиска):

```
$ … | LD_LIBRARY_PATH=/tmp/opencode/slv11/bin ./llama-helper
{"type":"pong","protocol":3}
{"type":"prepared","requested":"cpu","actual":"cpu","fallback":false}
{"type":"response","text":"\n\n<think>\n\n</think>\n\nOK","error":null}
🦙 llama.cpp runtime 1.1.0-dev loaded from /tmp/opencode/slv11/bin/llama-runtime
   • Compute backend: requested cpu, actual cpu
```

Рантайм загружен **из подкаталога** при чужих одноимённых библиотеках рядом с exe; ABI-гейт сообщает пин `1.1.0-dev`; ping/prepare/generate работают (модель Qwen3.5-2B-Q4_K_M.gguf). Контроль чувствительности симуляции: `LD_LIBRARY_PATH=<каталог exe> ldd llama-runtime/libllama.so.1` показывает `libggml.so.1 => /tmp/opencode/slv11/bin/libggml.so.1` (стаб) — то есть без preload-порядка импорты действительно связывались бы с чужими стабами.

### Обратная совместимость

- **Плоская раскладка** (`/tmp/opencode/slv11/flat/`: бинарь + рантайм рядом, без подкаталога): `loaded from /tmp/opencode/slv11/flat`, pong/prepared/response — работает.
- **Env-переопределение** (из пустого каталога): `LLAMA_RUNTIME_PATH=/tmp/opencode/slv11/bin/llama-runtime … llama-helper` → `loaded from /tmp/opencode/slv11/bin/llama-runtime`, `pong` — работает; битое переопределение по-прежнему жёсткая ошибка (unit-тест).
- transcribe.cpp не тронут: его резолюция (`TRANSCRIBECPP_LIBRARY_PATH`, per-lane каталоги, скан модулей из каталога библиотеки) не менялась; в корне установки его ggml остаётся единственным.

### Документация (handoff тикету 10 — эти места уже тронуты здесь, не дублировать)

- `docs/RUNNING_WINDOWS.md` шаг 5b: абзац про маппинг переписан на подкаталог `llama-runtime` + порядок поиска; блокquote «Внимание (известная проблема упаковки)» **убран**.
- `docs/RUNNING_WINDOWS.md` шаг 8: состав установки — рантайм llama.cpp теперь «в подкаталоге `llama-runtime\`», добавлено предложение про изоляцию одноимённых ggml.
- `docs/GPU_ACCELERATION.md` секция «### Windows»: добавлено предложение про подкаталог `llama-runtime\` и порядок проб sidecar'а.
- Тикет 08 §5: пункт A.1 переписан под изолированную раскладку (без ⚠️ про «чьи ggml в корне»), пункт C переформулирован как обязательная приёмка «обе фичи на одной установке».

### Что осталось (Windows-железо)

Первый чекбокс сознательно не закрыт — нужна Windows-машина с Vulkan-GPU (guardrails тикета):

1. Собрать devtest-артефакт (`build-devtest.yml`), установить, сверить состав: в корне — ggml только от transcribe.cpp, рантайм llama.cpp — в `llama-runtime\`.
2. Пройти смоук-чеклист тикета 08 §5 целиком: A (GPU-генерация, в stderr `loaded from …\llama-runtime`), B (фолбэк на CPU + toast), C (обе фичи на одной установке: транскрибация + `transcribecpp_diagnostics`, затем конспект).
3. Убедиться, что после установки поверх старой (плоской) версии не остаётся «забытых» плоских `llama.dll`/`ggml*.dll` в корне, способных перекрыть transcribe-набор (NSIS-апгрейд затирает файлы, но старые лишние файлы не удаляет — при обнаружении завести отдельный тикет на деинсталляцию/миграцию).
