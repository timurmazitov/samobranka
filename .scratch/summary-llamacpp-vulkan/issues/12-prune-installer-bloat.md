# 12: Уменьшение инсталлятора — прунинг мёртвого веса из staged-рантайма llama.cpp

**What to build:** стейджинг `pnpm run stage:llama` раскладывает полный официальный архив llama.cpp b12774, хотя sidecar использует малую часть. По win-lane (106 МБ / 53 файла) мёртвый вес — 37 МБ / 33 файла: CLI-бинарники (`llama-connect.exe` 10.9 МБ, `llama-imatrix.exe`, `llama-quantize.exe`, `llama-bench.exe`, `llama-cli.exe`, `llama-server.exe`, `llama-completion.exe`, `ggml-rpc-server.exe`…), их `*-impl.dll`, `llama-common.dll` (8.3 МБ — нужен только CLI-бинарям, не FFI), `mtmd.dll` (vision), `ggml-rpc.dll` (RPC-бэкенд, в приложении не используется). Удалить их из стейджинга (фильтр распаковки или пост-экстракционная чистка каталога), сохранив строго необходимое ядро: `llama.dll`, `ggml.dll`, `ggml-base.dll`, 14 per-ISA `ggml-cpu-*.dll`, `ggml-vulkan.dll` (Metal на macOS), OpenMP-рантайм и обе лицензии. Экономия ~35 МБ на lane (Win/Linux), ~30% каталога.

**Blocked by:** None (наследие спеки: «Упаковка: полный набор модулей, без прунинга» — сознательное решение 02, пересматривается этим тикетом).

**Status:** needs-triage

- [ ] Staging-скрипт раскладывает только необходимое ядро; список прунинга — чистая функция с bun-тестами (приоритет: чёрный ящик через `stage()`/`isStagedComplete`/`requiredFilesFor` на tmp-фикстурах)
- [ ] Реестр ggml не деградирует: после прунинга `ggml_backend_load_all_from_path` по-прежнему регистрирует CPU-устройства и Vulkan-модуль (отсутствие `ggml-rpc.dll` — просто отсутствие RPC-устройства, ABI-гейт и проверка CPU-девайса в `ffi.rs` проходят); подтверждено прогоном gated-смоука `llama-helper/tests/protocol_smoke.rs` (ping/prepare/generate/фолбэк) на запруненном каталоге — он уже покрывает то, для чего раньше держали `llama-completion.exe --version`
- [ ] Дымовая проверка стейджинга в скрипте и документация (`BUILDING.md`, `ACCELERATION_GUIDE.md`, шапка скрипта) переведены с `llama-completion --version` на `protocol_smoke` (или честное «ручной смоук»)
- [ ] `--verify` проверяет запруненный набор sentinel-файлов; повторный запуск пропускается по stamp; mismatch хэша архива по-прежнему удаляет частичную распаковку (архив-то качается полный — хэш пин не меняется)
- [ ] Все четыре лейна прогнаны локально где возможно (linux x64 — обязательно; остальные — статически по составу архива); Windows/macOS на железе — честно untested, если недоступно
- [ ] CHANGELOG: пункт об уменьшении инсталлятора
