# 11: Windows: коллизия ggml*.dll в корне установки (llama-runtime vs transcribecpp-runtime)

**What to build:** Windows-инсталлятор сейчас раскладывает два ggml-рантайма плоско в один каталог: `tauri.windows.conf.json` маппит и `transcribecpp-runtime`, и `llama-runtime` в корень установки (`.`), а оба архива содержат одноимённые файлы — `ggml.dll`, `ggml-base.dll`, `ggml-vulkan.dll` и 9 общих per-ISA модулей `ggml-cpu-*.dll` (alderlake, cannonlake, cascadelake, haswell, icelake, sandybridge, skylakex, sse42, x64). При установке одноимённые файлы перезаписывают друг друга (победитель зависит от порядка копирования ресурсов), и оба движка — transcribe.dll в процессе приложения и llama.dll в процессе sidecar'а — оказываются на чужом ggml. Нужна раскладка, при которой каждый движок грузит свои модули ggml: разнести рантаймы по каталогам и научить резолюцию обоих движков (и порядок dlopen в `llama-helper/src/ffi.rs`) работать с этой раскладкой; проверка — на Windows-машине (транскрибация + саммари на одной установке).

**Blocked by:** — (найдено тикетом 08; блокирует Windows-смоук тикета 08 и любой Windows-релиз с саммаризацией).

**Status:** needs-triage

- [ ] В установленном приложении transcribe.cpp и llama.cpp используют каждый свой набор ggml-модулей (проверено на Windows: транскрибация и саммари работают на одной установке, в логах/дiagnostics — ожидаемые версии)
- [ ] Выбранная раскладка отражена в `tauri.windows.conf.json`, резолюции движков и документации (RUNNING_WINDOWS.md шаг 5b/8, GPU_ACCELERATION.md)
- [ ] Регрессионная проверка: dev-раскладка (LLAMA_RUNTIME_PATH / TRANSCRIBECPP_LIBRARY_PATH) не затронута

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
