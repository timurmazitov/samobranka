# 02: Staging-скрипт рантайма llama.cpp

**What to build:** Воспроизводимый стейджинг запиненного рантайма llama.cpp по образцу стейджинга transcribe.cpp: скрипт (и pnpm-команда) скачивает четыре ассета nightly-тега b12774 (на него указывает релиз v1.1.0) — ubuntu-vulkan-x64, ubuntu-vulkan-arm64, win-vulkan-x64, macos-arm64 — сверяет SHA-256 каждого с пинами в скрипте, распаковывает полный набор модулей (libllama, libggml, per-ISA CPU-модули, GPU-модуль lane'а, licenses) в gitignored-директорию рантайма рядом с исходниками нативной части. Повторный запуск — skip по stamp-файлу; mismatch хэша — удаление частичной загрузки и fail. Node-тесты скрипта по prior art verify-portable-ggml. Если тикет 01 решил «CI-сборка для Linux», скрипт принимает локально собранный Linux-артефакт по тому же контракту (пин версии + хэш).

**Blocked by:** 01 (Гейт glibc).

**Status:** resolved

- [x] Команда стейджинга раскладывает полный набор модулей для текущей платформы одним запуском
- [x] SHA-256 пины всех четырёх ассетов и константы версии (v1.1.0 → b12774) зафиксированы в скрипте
- [x] Повторный запуск пропускается по stamp; mismatch хэша падает с удалением частичной загрузки
- [x] Node-тесты скрипта зелёные

## Answer

**Решение: prebuilt-стейджинг по образцу transcribe.cpp.** Скрипт `frontend/scripts/stage-llama-native.mjs` (чистый Node ESM, только built-ins) + pnpm-команда `stage:llama` скачивают ассет текущего lane'а релиза b12774, сверяют SHA-256 с пином, распаковывают полный набор модулей плоско в `frontend/src-tauri/llama-runtime/` (gitignored, `.gitignore:82`) и пишут stamp `.staged` `{version, tag, lane, sha256}`. Повторный запуск — skip по stamp; mismatch хэша — удаление частичной загрузки и exit 1.

### Дизайн

- **Структура скрипта** зеркалит `stage-transcribe-native.mjs`: константы → чистые функции → download (потоковый SHA-256 во время записи, редиректы до 10, таймаут 120 с) → extract (системный `tar`) → post-check required-файлов → stamp. `--verify` проверяет staged-состояние без скачивания. Отличие от prior art: нет `contract.json` (у llama.cpp его нет — ABI-gate на стороне Rust, тикет 03+), вместо него post-check по `requiredFilesFor(lane)`.
- **Экспорты для тестов:** `LLAMA_CPP_VERSION, LLAMA_CPP_TAG, LANE_SHA256, resolveLane, archiveNameFor, downloadUrlFor, shaMatches, tarArgsFor, requiredFilesFor, sha256File, verifyHashOrThrow, stagingDir, isStagedComplete, writeStamp, stage, verify`.
- **Полный набор модулей сохраняется** (политика «keep everything», как у transcribe.cpp): libllama*, libggml*, все per-ISA `libggml-cpu-*`, GPU-модуль lane'а, impl-библиотеки и все CLI-бинарники. Бинарники оставлены сознательно: `llama-completion --version` — документированный smoke-check рантайма (использован в санити-прогоне ниже и в тикете 01).
- **Выбор команды распаковки — чистая функция `tarArgsFor(archiveName, destDir)`**: `.tar.gz` → `tar -xzf … --strip-components 1` (архивы содержат один top-level каталог `llama-b12774/`); `.zip` (win lane) → `tar -xf … --strip-components 0`, т.к. **win-zip плоский** (файлы в корне архива — strip 1 удалил бы имена файлов). На Windows `tar.exe` — это bsdtar, он же распаковывает zip, отдельная зависимость не нужна.
- **Required-файлы — sentinel-список** на lane (7 файлов: цепочка основных либ + GPU-модуль + один CPU-модуль + `llama-completion[.exe]` + лицензия), прибитый к реальным листингам всех четырёх архивов b12774 (скачаны и проверены при разработке).

### Пины (все — из поля `digest` GitHub Releases API тега b12774, все четыре перепроверены локальным скачиванием + `sha256sum`, совпали)

| lane | ассет | SHA-256 |
|---|---|---|
| ubuntu-vulkan-x64 | `llama-b12774-bin-ubuntu-vulkan-x64.tar.gz` | `75b7044df1232bd5bc78ffc753f14a5a44d9f3b5c67228b6103705c57084d02d` |
| ubuntu-vulkan-arm64 | `llama-b12774-bin-ubuntu-vulkan-arm64.tar.gz` | `e5023727501802ee7692396cf2a018790bb2f0acf989d8c8964bb44ea2b25c7b` |
| win-vulkan-x64 | `llama-b12774-bin-win-vulkan-x64.zip` | `d29a16265d26ef7598209caaf1a544cbfa6abe2858c24b0ce4ae6bff87a76f22` |
| macos-arm64 | `llama-b12774-bin-macos-arm64.tar.gz` | `70311c4751ed3221e63f47769327dd088d7400f76dcfb81c66ec843db165814d` |

Константы: `LLAMA_CPP_VERSION='1.1.0'`, `LLAMA_CPP_TAG='b12774'`; URL: `https://github.com/ggml-org/llama.cpp/releases/download/b12774/<ассет>`.

### Тесты

`frontend/tests/lib/stage-llama-native.test.ts` (bun:test, запуск `bun test tests/lib/stage-llama-native.test.ts` из `frontend/`): **25 pass / 0 fail**. Покрытие: константы и 64-hex пины всех четырёх lane'ов (+кросс-чек x64 против значения тикета 01), маппинг lane (4 валидных + 3 невалидных), имена архивов/URL (win → .zip), `shaMatches`, выбор tar-аргументов (.tar.gz → `-xzf`/strip 1; .zip → `-xf`/strip 0), required-файлы всех lane'ов, `sha256File` (known-answer: sha256("hello")), `verifyHashOrThrow` (match оставляет файл; mismatch удаляет partial и бросает с обоими дайджестами), stamp-логика на tmp-фикстурах (валидный stamp → skip; нет stamp / чужой sha / чужой tag / чужой lane / отсутствует required-файл → не staged). Разработка велась по TDD (red→green на каждый срез).

### Санити-прогон (linux x86_64, этот хост)

```
$ pnpm run stage:llama
Staging llama.cpp 1.1.0 (b12774) lane ubuntu-vulkan-x64...
Downloading https://github.com/ggml-org/llama.cpp/releases/download/b12774/llama-b12774-bin-ubuntu-vulkan-x64.tar.gz
SHA-256 verified: 75b7044df1232bd5bc78ffc753f14a5a44d9f3b5c67228b6103705c57084d02d
Staged to …/frontend/src-tauri/llama-runtime          # 62 записи, плоско

$ pnpm run stage:llama                                 # второй запуск
llama.cpp 1.1.0 (b12774, ubuntu-vulkan-x64) already staged at … — skipping.

$ node scripts/stage-llama-native.mjs --verify
llama.cpp runtime OK (ubuntu-vulkan-x64) at …/frontend/src-tauri/llama-runtime

$ LD_LIBRARY_PATH=src-tauri/llama-runtime ./src-tauri/llama-runtime/llama-completion --version
version: 1.1.0-dev (build 12774, commit 171527522)
built with GNU 11.4.0 for Linux x86_64                # exit 0, commit = пин тикета 01
```

`git status` после прогона чист от артефактов рантайма (директория gitignored).

### Отклонения от спеки / факты для упаковки

1. **Лицензия — плоский файл `LICENSE` в корне архива, каталога `licenses/` нет** (как и зафиксировал тикет 01; формулировка спеки «плюс licenses/» неверна).
2. **win-vulkan-x64.zip не содержит MIT `LICENSE` вообще** — только `LICENSE-LLVM-OpenMP` (проверено листингом; у трёх tar.gz-lane'ов `LICENSE` есть). Упаковке Windows (тикет 09) нужен отдельный источник MIT-текста llama.cpp (например, из тега v1.1.0). В sentinel-списке win lane — `LICENSE-LLVM-OpenMP`.
3. **win-zip плоский** (без top-level каталога) — учтено в `tarArgsFor` (strip 0), см. выше.
4. Нюансы macos lane: один общий `libggml-cpu.dylib` (не per-ISA), GPU-модуль `libggml-metal.dylib`, есть `libggml-blas.dylib`; у arm64 CPU-модули вида `libggml-cpu-armv8.0_1.so` (8 шт.).

### Указатели тикету 03 (FFI-слой)

- **Рантайм-директория:** `frontend/src-tauri/llama-runtime/` (плоская; функция `stagingDir()` в скрипте). Потребители в Rust: по образцу transcribe.cpp — env-override (аналог `TRANSCRIBECPP_LIBRARY_PATH`), поиск рядом с exe, debug-проба `CARGO_MANIFEST_DIR/llama-runtime` на Linux.
- **Загрузка:** `libllama.so.1` (SONAME-цепочка `libllama.so.1 → libllama.so.1.1.0` на месте); модули грузить через `ggml_backend_load_all_from_path(<dir>)`; ABI-gate: `llama_version()` содержит `build 12774`, `GGML_BACKEND_API_VERSION = 3` (тикет 01 §7).
- **Host-зависимости Linux:** `libgomp1` обязательна; `libvulkan1` + ICD — только для Vulkan-lane (без неё штатный CPU-фолбэк); **`libllama-common.so.1` (нужна CLI-бинарникам, не FFI-либе) требует `libssl.so.3`/`libcrypto.so.3`** (openssl 3; на ubuntu 22.04 уже в базовом образе).
- **Env-ручки:** `GGML_VK_VISIBLE_DEVICES` (рабочий выключатель Vulkan для black-box тестов: `99` или пусто), `GGML_BACKEND_PATH`; `GGML_DISABLE_VULKAN` **не работает** в dlopen-схеме (тикет 01 §6).
- **CI:** команда `pnpm run stage:llama` (плюс `--verify` пост-проверкой) — аналог шагов transcribe.cpp в `build.yml`; для Linux/macOS механизм попадания рантайма в бандл отсутствует (существующий пробел, см. exploration-заметки §5 — закрывается в тикете 09).
