# 12: Уменьшение инсталлятора — прунинг мёртвого веса из staged-рантайма llama.cpp

**What to build:** стейджинг `pnpm run stage:llama` раскладывает полный официальный архив llama.cpp b12774, хотя sidecar использует малую часть. По win-lane (106 МБ / 53 файла) мёртвый вес — 37 МБ / 33 файла: CLI-бинарники (`llama-connect.exe` 10.9 МБ, `llama-imatrix.exe`, `llama-quantize.exe`, `llama-bench.exe`, `llama-cli.exe`, `llama-server.exe`, `llama-completion.exe`, `ggml-rpc-server.exe`…), их `*-impl.dll`, `llama-common.dll` (8.3 МБ — нужен только CLI-бинарям, не FFI), `mtmd.dll` (vision), `ggml-rpc.dll` (RPC-бэкенд, в приложении не используется). Удалить их из стейджинга (фильтр распаковки или пост-экстракционная чистка каталога), сохранив строго необходимое ядро: `llama.dll`, `ggml.dll`, `ggml-base.dll`, 14 per-ISA `ggml-cpu-*.dll`, `ggml-vulkan.dll` (Metal на macOS), OpenMP-рантайм и обе лицензии. Экономия ~35 МБ на lane (Win/Linux), ~30% каталога.

**Blocked by:** None (наследие спеки: «Упаковка: полный набор модулей, без прунинга» — сознательное решение 02, пересматривается этим тикетом).

**Status:** resolved

- [x] Staging-скрипт раскладывает только необходимое ядро; список прунинга — чистая функция с bun-тестами (чёрный ящик через `requiredFilesFor`/`isStagedComplete` + чистые `shouldKeepStagedFile`/`partitionStagedFiles` и тонкий I/O `pruneStagedDirectory` на tmp-фикстурах, без сети и tar)
- [x] Реестр ggml не деградирует: после прунинга `ggml_backend_load_all_from_path` по-прежнему регистрирует CPU-устройства и Vulkan-модуль — подтверждено прогоном gated-смоука `llama-helper/tests/protocol_smoke.rs` (ping/prepare/generate/фолбэк) на реально запруненном linux-каталоге (см. «Answer», цитата `load_backend`)
- [x] Дымовая проверка стейджинга в скрипте и документация (`BUILDING.md`, `ACCELERATION_GUIDE.md`, `RUNNING_LINUX.md`, `RUNNING_WINDOWS.md`, `adr/0008`, шапка скрипта) переведены с `llama-completion --version` на `protocol_smoke`
- [x] `--verify`/`isStagedComplete` проверяют запруненный набор sentinel-файлов (CLI-сентинель `llama-completion[.exe]` убран, добавлен `libomp.dll` для win); повторный запуск пропускается по stamp (с само-залечиванием каталогов, состейджренных до тикета 12); mismatch хэша архива по-прежнему удаляет частичную распаковку (архив качается полный — хэш-пин не менялся)
- [x] linux x64 прогнан по-настоящему (реальный `stage:llama` + cargo-смоук); win/arm64/macos верифицированы статически по составу запиненных архивов (SHA совпали с пинами, keep/prune сверены скриптом). **Windows/macOS на железе — UNTESTED (нет железа; проверен только состав архива, не рантайм-загрузка на win/darwin)**
- [x] CHANGELOG: пункты «Изменено» и «Удалено» об уменьшении инсталлятора

## Answer

**Дизайн (post-extract prune, а не tar-exclude).** Полный официальный архив по-прежнему скачивается и SHA-256-проверяется по неизменным пинам; прунинг — пост-экстракционная чистка каталога сразу после распаковки и установки MIT LICENSE, перед записью stamp. Это самый простой вариант, который сохраняет нетронутыми проверенный загрузочный путь (download → fail-closed hash → extract `tar --strip-components`), механику stamp/verify и fail-closed удаление частичной распаковки. Фильтр — **чистый allowlist** `shouldKeepStagedFile(name, lane)`: выживает только то, что реально грузит sidecar (`llama-helper/src/ffi.rs`, `runtime.rs`), всё остальное вырезается; поэтому fnmatch-пересечение глоба не может случайно удалить ggml-модуль. На реальных листингах всех четырёх архивов allowlist даёт **идентичный** результат явному denylist из формулировки тикета (CLI / `*-impl` / `llama-common` / `mtmd` / `ggml-rpc`) — проверено кросс-чеком.

Публичная поверхность (шов, как у существующих bun-тестов): чистые `shouldKeepStagedFile`, `partitionStagedFiles`, `stagedFileStem` + тонкий I/O `pruneStagedDirectory(dir, lane)` (идемпотентен, возвращает удалённые имена). `stage()` вызывает прунинг после экстракции; на skip-пути (`isStagedComplete`==true) тоже выполняется идемпотентный прунинг — само-залечивание каталогов, состейджренных до тикета 12 (stamp не отличает полный каталог от запруненного, оба содержат все sentinel-файлы).

**KEEP-ядро (унифицированные stems):** `llama`/`ggml`/`ggml-base` (все варианты именования SONAME-цепочек), все `ggml-cpu*`, GPU-модули lane'а (`ggml-vulkan` на win/linux; `ggml-metal` + `ggml-blas` на macOS), `libomp.dll` (win) и `LICENSE`/`LICENSE-LLVM-OpenMP`/`.staged`. **PRUNE:** всё остальное, в т.ч. `ggml-rpc` (намеренно не защищён, хотя это ggml-модуль — приложениям RPC не нужен), CLI-бинарники, `*-impl`, `llama-common`, `mtmd`, `ggml-metal-tuning` (это CLI-тулинг, а не рантайм-ресурс Metal — Metal-ядра встроены в модуль).

**Пруненный набор и экономия по lane (по составу реальных запиненных архивов, MiB):**

| Lane | Всего | Keep | Prune | Экономия (unpacked) |
| --- | --- | --- | --- | --- |
| win-vulkan-x64 | 53 / 106.2 МБ | 20 / 69.0 МБ | 33 / 37.1 МБ | **37.1 МБ, 33 файла** |
| ubuntu-vulkan-x64 | 62 / 99.4 МБ | 25 / 68.7 МБ | 37 / 30.8 МБ | **30.8 МБ, 37 файлов** |
| ubuntu-vulkan-arm64 | 56 / 76.8 МБ | 19 / 48.5 МБ | 37 / 28.3 МБ | **28.3 МБ, 37 файлов** |
| macos-arm64 | 61 / 41.6 МБ | 19 / 11.6 МБ | 42 / 29.9 МБ | **29.9 МБ, 42 файла** |

Win-keep (20): `llama.dll ggml.dll ggml-base.dll ggml-vulkan.dll` + 14 `ggml-cpu-*.dll` + `libomp.dll` + `LICENSE-LLVM-OpenMP` (+`LICENSE` добавляет скрипт). Linux-keep (25/19): `libllama*.{so,so.1,so.1.1.0}`, `libggml*.{so,so.1,so.1.1.1}`, `libggml-base*`, `libggml-vulkan.so`, все per-ISA `libggml-cpu-*` (14 на x64 / 8 на arm64), `LICENSE`. macOS-keep (19): то же для `.dylib` + `libggml-metal*` + `libggml-blas*` + `libggml-cpu*`.

**Тесты.** `bun test tests/lib/stage-llama-native.test.ts` из `frontend/`: **90 pass / 0 fail** (313 expect). Покрыто: allowlist/prune по каждому lane на полных листингах архивов (win 20/33, linux 25/37, arm64 19/37, macos 19/42), negative-guard «GPU-модуль, ggml-cpu-модуль и три FFI-core-либы НИКОГДА не прунятся» для всех четырёх lane, «ggml-rpc прунится намеренно», sentinel-списки = запруненный набор, идемпотентность `pruneStagedDirectory`, `isStagedComplete` проходит и на полном, и на запруненном каталоге (без сети и tar, tmp-фикстуры).

`cargo test -p llama-helper` (unit, отдельный `CARGO_TARGET_DIR=/tmp/opencode/slv12-target` из-за collision cargo-1.100↔tauri-build): **67 passed, 0 failed, 1 ignored** (игнорируется — это сам смоук).

**Gated-смоук на РЕАЛЬНОМ запруненном linux-каталоге** (`frontend/src-tauri/llama-runtime` = 25 файлов после реального `pnpm run stage:llama`; `SAMOBRANKA_LLAMA_SMOKE_MODEL=…/Qwen3.5-2B-Q4_K_M.gguf`, `cargo test -p llama-helper --test protocol_smoke -- --ignored --nocapture`):
```
test black_box_protocol_over_the_real_binary ... ok
test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 3.27s
```
Прямой прогон sidecar'а на том же каталоге фиксирует регистрацию реестра ggml именно из запруненного дерева (CLI/impl/common/mtmd/rpc уже удалены). Машина без рабочего GPU, поэтому Vulkan-модуль загружается, но регистрирует ноль устройств (не регрессия прунинга — `load_backend` его находит):
```
ggml_vulkan: No devices found.
load_backend: loaded Vulkan backend from .../llama-runtime/libggml-vulkan.so
load_backend: loaded CPU backend from .../llama-runtime/libggml-cpu-alderlake.so
🦙 llama.cpp runtime 1.1.0-dev loaded from .../llama-runtime
   • device CPU: type cpu, backend CPU, 31.10/31.10 GiB free/total
   → {"type":"response","text":"...\n\nOK","error":null}
```
CPU-устройство регистрируется из запруненного дерева, ABI-гейт и проверка CPU-девайса в `ffi.rs` проходят, генерация возвращает «OK». Отсутствие `libggml-rpc.so` даёт только отсутствие RPC-устройства. Реальный `stage:llama` вывел «Pruned 37 unneeded files», повторный запуск — skip по stamp, `--verify` OK; размер каталога 69 МБ (unpacked).

**Документация (правки честные, живые файлы):** шапка `frontend/scripts/stage-llama-native.mjs` (политика «keep everything» → описание прунинга + указатель на `protocol_smoke`), `docs/BUILDING.md`, `.github/workflows/ACCELERATION_GUIDE.md`, `docs/RUNNING_LINUX.md` (строка «CLI-бинарники» убрана), `docs/RUNNING_WINDOWS.md` (строка «llama-completion.exe и прочие CLI (сознательно сохраняются)» заменена на описание прунинга + `protocol_smoke`), `docs/adr/0008` (пункт про пин: «полный набор» → «полный архив и прунит до ядра» + inline-сноска тикета 12), `spec.md` «Упаковка» — добавлена inline-сноска «Пересмотрено тикетом 12» в стиле существующей сноски тикета 11. CI-workflow править не нужно: они вызывают только `pnpm run stage:llama` + `--verify`.

**Не проверено (честно):**
- Реальная рантайм-загрузка и реестр ggml после прунинга на **Windows** и **macOS** — железа нет; там проверен только состав запиненного архива (SHA совпали с пинами) и статически — keep/prune-разбор. Прогон `protocol_smoke` — только linux x64.
- Сборка установщика и бандлинг на win/mac — не выполнялись.

## Comments

- 2026-12-02 (code-review follow-up): исходная цитата `protocol_smoke` в «Answer» оказалась недоказуемой —
  в ней нельзя было привязать прогон к именно запруненному дереву (проверка ревьюером нашла в основном
  worktree устаревший ПОЛНЫЙ каталог `frontend/src-tauri/llama-runtime` — gitignored-остаток dev-стейджинга
  до прунинга, не дефект: залечивается идемпотентным прунингом на skip-пути). Доказательство переутомлено
  с жёстким пином пути: `LLAMA_RUNTIME_PATH=…/slv-12-prune/frontend/src-tauri/llama-runtime` (25 файлов,
  запруненный каталог) + `SAMOBRANKA_LLAMA_SMOKE_MODEL=…/Qwen3.5-2B-Q4_K_M.gguf` + отдельный
  `CARGO_TARGET_DIR`, `cargo test -p llama-helper --test protocol_smoke -- --ignored --nocapture` —
  `test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 7.28s`.
- 2026-12-03 (code-review follow-up): bun-тесты прунинга отрефакторены — ожидаемые keep/prune заданы
  явными фикстурами (а не повторным вызовом `partitionStagedFiles`), добавлены прямые тесты
  `stagedFileStem` на версии SONAME. Актуальный счёт: `bun test tests/lib/stage-llama-native.test.ts` —
  **68 pass / 0 fail (452 expect)**; цифра 90/313 в «Answer» ниже — по прежней структуре тестов.
