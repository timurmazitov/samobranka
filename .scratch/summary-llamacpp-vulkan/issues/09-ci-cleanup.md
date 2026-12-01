# 09: Чистка CI и зависимостей

**What to build:** Workspace и CI избавляются от наследия статической сборки llama.cpp: из манифеста sidecar'а удаляются зависимость llama-cpp-2 и cargo-фичи metal/cuda/vulkan; из CI удаляются hook force-portable-ggml.cmake, верификатор verify-portable-ggml.cjs (вместе с его тестом и шагами вызова), шаги установки Vulkan SDK и workaround с OpenSSL — портабельность по ISA теперь обеспечивают per-ISA CPU-модули апстрима. Релизные и devtest-workflows стейджат рантайм llama.cpp (тикет 02) перед bundling. Проверяется, остались ли в workspace потребители bindgen; если нет — требование libclang снимается из документации по сборке.

**Blocked by:** 05 (PR1 смержен; параллелится с тикетами 06–08).

**Status:** resolved

- [x] Workspace не содержит llama-cpp-sys-2; сборка sidecar'а не требует GPU SDK и CMake — зависимость ушла ещё в тикете 03; здесь удалены последние no-op фичи `metal`/`cuda`/`vulkan` из `llama-helper/Cargo.toml` и все `--features`-флаги из CI. `cargo build -p llama-helper` (debug и release) зелёный чистым rustc, без SDK/CMake.
- [x] CI зелёный без шагов Vulkan SDK; verify-portable-ggml и hook удалены вместе со всеми вызовами — **с оговоркой о проверяемости**: все workflow manual (`workflow_dispatch`), живого CI-прогона нет; «зелёный» подтверждён локально: yaml-parse всех workflow, grep-чистота, воспроизведение изменённых шагов (стейджинг, лицензия, сборка). Удалены: шаги «Configure portable Windows/Linux native build», «Prepare Vulkan SDK for Ubuntu 22.04» (build.yml), «Install Vulkan SDK (Windows)» (build-devtest.yml), `$env:CMAKE_DISABLE_FIND_PACKAGE_OpenSSL` (все Windows-шаги сборки sidecar'а), файлы `.github/force-portable-ggml.cmake`, `.github/verify-portable-ggml.cjs`, `.github/verify-portable-ggml.test.cjs` (тест нигде не вызывался — ни CI, ни package.json его не запускали).
- [x] Релизные и devtest-workflows стейджат рантайм llama.cpp перед bundling — шаги `pnpm run stage:llama` + `--verify` добавлены в `build.yml` (все lane'ы), `build-devtest.yml` (все 4 матричных lane'а), `build-windows.yml`, `build-linux.yml`: после `pnpm install`, до tauri build; скрипт сам выбирает lane.
- [x] Потребители bindgen проверены; требование libclang подтверждено или снято в документации — вердикт: единственный потребитель bindgen в workspace — macOS-only `coreaudio-sys`; требование libclang снято для Linux/Windows точечными правками `docs/BUILDING.md` и `AGENTS.md` (остальная документация — handoff тикету 10, список ниже).

## Answer

**Решение: CI очищен от эпохи статической сборки, рантайм llama.cpp стейджится во всех bundling-workflow по образцу transcribe.cpp.** Удалены 3 файла (`.github/force-portable-ggml.cmake`, `.github/verify-portable-ggml.cjs`, `.github/verify-portable-ggml.test.cjs`), 4 шага Vulkan SDK / portable-конфигурации, все `--features vulkan|metal|cuda` и `CMAKE_DISABLE_FIND_PACKAGE_OpenSSL`; добавлены шаги стейджинга `pnpm run stage:llama` (+ `--verify`) в 4 workflow; `llama-runtime` замаплен в Windows install root; пустые stub-фичи удалены из манифеста sidecar'а.

### 1. Что удалено из каждого workflow (before → after)

**`build.yml`** (общий релизный, вызывается из release.yml / build-test.yml / build-linux.yml release-clone):

- Шаги «Configure portable Windows native build» и «Configure portable Linux native build» — удалены целиком. Before:
  ```yaml
  - name: Configure portable Linux native build
    run: |
      echo "CMAKE_PROJECT_INCLUDE=$GITHUB_WORKSPACE/.github/force-portable-ggml.cmake" >> "$GITHUB_ENV"
      echo "RUSTFLAGS=-C target-cpu=x86-64-v2" >> "$GITHUB_ENV"
      # + генерация tauri.*-portable.conf.json с beforeBundleCommand verify-portable-ggml.cjs
  ```
  After: шагов нет; `RUSTFLAGS` нигде больше не служил (проверено grep'ом — единственные RUSTFLAGS в репо были эти две строки), портабельность по ISA дают per-ISA CPU-модули апстрима.
- `args` шага tauri-action: before `args: ${{ inputs.build-args }} ${{ steps.windows-portability.outputs.args }} ${{ steps.linux-portability.outputs.args }}` → after `args: ${{ inputs.build-args }}`.
- Шаг «Prepare Vulkan SDK for Ubuntu 22.04» (curl sdk.lunarg.com 1.4.363.0 + sha256 + setup-env) — удалён целиком.
- «Build llama-helper sidecar (Windows)»: before `$env:CMAKE_DISABLE_FIND_PACKAGE_OpenSSL = "TRUE"` + комментарии про CMake race/CPU-only → after чистый `cargo build --release -p llama-helper`.
- «Build llama-helper sidecar (macOS/Linux)»: before блок `LLAMA_FEATURES="--features metal|vulkan"` + `CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE cargo build ... $LLAMA_FEATURES` → after чистый `cargo build --release -p llama-helper`.
- Rust cache `prefix-key`: before `${{ runner.os == 'Windows' && 'windows-portable-v1' || (... 'linux-portable-v1') || 'v0-rust' }}` → after `v0-rust` для всех lane'ов. Это не косметика: префикс существовал ради сегрегации кэшей, собранных с иными флагами; смена префикса гарантирует, что кэши эпохи `RUSTFLAGS=-C target-cpu=x86-64-v2` не будут восстановлены.

**`build-devtest.yml`:** удалены шаг «Configure portable Windows native build» (тот же hook+RUSTFLAGS+verifier) и «Install Vulkan SDK (Windows)» (`humbletim/install-vulkan-sdk@v1.2`, 1.4.309.0 — единственный остававшийся SDK-шаг); из «Build llama-helper sidecar» убраны `LLAMA_FEATURES` (`--features metal` для macOS, `--features vulkan` для Windows) и OpenSSL-workaround; `args` обоих tauri-action шагов (signed/unsigned) очищены от `steps.windows-portability.outputs.args`; `prefix-key` → `v0-rust`.

**`build-windows.yml`:** удалён шаг «Configure portable Windows native build»; «Build llama-helper sidecar» очищен от OpenSSL-workaround и CPU-only-комментариев эпохи llama-cpp-sys-2; `args` tauri-action очищен от portability-outputs; `prefix-key: windows-portable-v1` → `v0-rust`.

**`build-linux.yml`:** «Build llama-helper sidecar» очищен от `CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE` и пометки «(CPU mode)»; комментарий над шагом зависимостей приведён к реальности.

**`build-test.yml`:** комментарий матрицы «Build Linux release packages with Vulkan» → «(GPU via the staged runtime)» — Vulkan SDK/feature-флагов в сборке больше нет.

**`release.yml`, `pr-main-check.yml`:** без изменений (первый делегирует в build.yml, второй не собирает).

### 2. Добавленный стейджинг (на каждом bundling-lane'е)

Во все 4 workflow после «Install frontend dependencies» и до tauri build добавлены шаги (пример из build.yml; в build-windows.yml shell: pwsh):

```yaml
- name: Stage llama.cpp runtime for bundling
  working-directory: frontend
  run: pnpm run stage:llama
- name: Verify llama.cpp runtime staging
  working-directory: frontend
  run: pnpm run stage:llama --verify
```

Скрипт сам выбирает lane (ubuntu-vulkan-x64 / win-vulkan-x64 / macos-arm64); ubuntu-arm64-lane'а в CI нет ни в одной матрице (проверено — aarch64-linux нигде не собирается), поэтому четвёртый ассет пина в CI не задействован. Windows-раннеры используют bsdtar как `tar.exe` — обработано скриптом (тикет 02). **Найденная и исправленная здесь же ошибка:** форма `pnpm run stage:llama -- --verify` не работает — pnpm 9.15.9 передаёт литеральный `--` как argv[2], скрипт уходит в stage-ветку вместо verify (поймано локальным воспроизведением шага); рабочая форма — `pnpm run stage:llama --verify` (проверено: вывод `llama.cpp runtime OK (ubuntu-vulkan-x64)`).

### 3. Бандлинг llama-runtime: механизм найден и зеркален

Расследование (как transcribecpp-runtime попадает в бандлы): единственный существующий механизм — **карта ресурсов `tauri.windows.conf.json`**, маппящая `audiocpp-runtime` и `transcribecpp-runtime` в корень установки (`.` = рядом с exe); рантайм-резолюция движков ищет библиотеки только рядом с exe (`wrapper.rs::library_search_dirs`, `llama-helper/src/runtime.rs`). Ни в основном `tauri.conf.json` (`resources: ["templates/*.json"]`), ни в одном workflow копирования рантайм-директорий в бандлы Linux/macOS **нет** — на Linux/macOS рантаймы в установщики не попадают вовсе (предсуществующий пробел, подтверждённый чтением конфигов и workflow; на macOS карта ресурсов клала бы файлы в `Contents/Resources`, а не рядом с exe в `Contents/MacOS`, так что однострочным маппингом он не закрывается).

Действие по инструкции «зеркалить существующее»: в `tauri.windows.conf.json` добавлена строка `"llama-runtime": "."` рядом с audiocpp/transcribe — Windows-инсталлятор теперь несёт весь набор модулей llama.cpp плоско рядом с `llama-helper.exe`, где sidecar их и ищет. На Linux/macOS llama-runtime обрабатывается **точно так же, как transcribe-runtime** — т.е. никак (стейджинг+verify в CI есть, маппинга нет); пробел задокументирован здесь и в комментариях шагов, его закрытие (вместе с transcribe-пробелом) — отдельная работа, не этого тикета.

**MIT-лицензия для Windows** (факт тикета 02: win-zip несёт только `LICENSE-LLVM-OpenMP`): в Windows-lane'ах трёх workflow добавлен шаг «Source the llama.cpp MIT license» — скачивание `LICENSE` из запиненного тега `v1.1.0` (`raw.githubusercontent.com/ggml-org/llama.cpp/v1.1.0/LICENSE`) с проверкой SHA-256 `94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d` и записью в `llama-runtime/LICENSE` до бандлинга. Пин перепроверен двумя независимыми источниками: файл из тега v1.1.0 и файл `LICENSE` внутри staged-архива ubuntu-lane'а байт-идентичны (одинаковый sha256). Отрицательный случай (tampered-файл) проверен локально — mismatch детектируется.

### 4. Манифест и bindgen-вердикт

Из `llama-helper/Cargo.toml` удалена вся секция `[features]` (пустые `metal`/`cuda`/`vulkan` держались только ради CI-флагов — тикет 03). Доказательства:

- `cargo build -p llama-helper` и `--release` — зелёные (чистый rustc).
- `cargo build -p llama-helper --features vulkan` → **exit 101**, `error: the package 'llama-helper' does not contain this feature: vulkan` (ожидаемое падение — stub'ы удалены; до правки собиралось). То же для `--features metal`.
- `cargo tree -p llama-helper | grep -i "llama-cpp\|bindgen"` → пусто (exit 1); `grep -c llama-cpp Cargo.lock` → 0.
- **Вердикт по bindgen:** в `Cargo.lock` `bindgen 0.72.x` остаётся только как зависимость `coreaudio-sys 0.2.17` (macOS-only, через `cpal` → аудиозахват); `wasm-bindgen`/`wit-bindgen` — другие крейты, к bindgen-генерации FFI отношения не имеют. Единственный потребитель bindgen — coreaudio-sys ⇒ требование libclang теперь **macOS-only**. Подтверждено точечными правками: `docs/BUILDING.md` (секция Local LLVM toolchain — атрибуция `coreaudio-sys`/macOS вместо `llama-cpp-sys-2`; Vulkan-note; указатель на RUNNING_LINUX без «libclang for the sidecar») и `AGENTS.md` (строка про no-op фичи → «no cargo GPU features»). Остальное — тикет 10.

### 5. Верификация (что реально запускалось, linux x86_64, этот хост)

- **yaml-parse** всех 7 workflow через `yaml.safe_load` — OK (после всех правок).
- **Структурная проверка** (python поверх распарсенных yaml): во всех bundling-job'ах `stage:llama` стоит после `pnpm install` и до tauri-action; висячих ссылок на удалённые step-id нет.
- **Grep-чистота:** `grep -rn "force-portable-ggml\|verify-portable-ggml\|--features vulkan\|--features metal\|features cuda\|CMAKE_PROJECT_INCLUDE\|Vulkan SDK\|VULKAN_SDK" .github/ frontend/package.json` — чисто, кроме **оправданных** негативных комментариев («No Vulkan SDK anywhere…», историческая пометка про cache-префиксы) и `--features` для других крейтов (их нет вовсе). Отдельно чисты: `windows-portability|linux-portability|portable-v1|CMAKE_DISABLE_FIND_PACKAGE_OpenSSL|LLAMA_FEATURES|install-vulkan-sdk|x86-64-v2` в `*.yml`, `vulkan-runtime` по репо (мёртвая запись `.gitignore` удалена; `llama-runtime/` запись сохранена).
- **Сборки:** `cargo build -p llama-helper` (+`--release`) — OK; `--features vulkan|metal` — ожидаемый exit 101 (цитаты выше); `cargo test -p llama-helper` — **35 passed / 0 failed / 1 ignored**.
- **Стейджинг:** `pnpm run stage:llama` (skip по stamp) и `pnpm run stage:llama --verify` (`runtime OK`) — OK; `bun test tests/lib/stage-llama-native.test.ts` — **25 pass / 0 fail** (скрипт не менялся).
- **Локальное воспроизведение новых шагов:** скачивание MIT-лицензии + сверка sha256 — OK, tampered-кейс детектируется.
- Не проверялось (честно): живой прогон workflow (все manual, GitHub-раннеры недоступны из этого окружения); pwsh-шаги на настоящем Windows (логика воспроизведена в bash 1:1); попадание `llama-runtime` в реальный MSI/NSIS (конфиг-карта зеркалит два существующих рабочих примера; проверка — на ближайшем devtest-прогоне).

### 6. Handoff тикету 10 (устаревшие места в документации — НЕ правились здесь)

1. `docs/GPU_ACCELERATION.md:7` — «Summaries… optional GPU features (metal, cuda, vulkan)… CPU-only on Windows/Linux» (фичи удалены; старое расхождение док/CI из спеки).
2. `docs/GPU_ACCELERATION.md:46` — «optional vulkan feature… only build that needs a Vulkan SDK».
3. `docs/BUILDING.md:135` — «optional GPU features of the llama-helper sidecar (metal, cuda, vulkan)…».
4. `docs/BUILDING.md:213` — «CI builds the llama-helper sidecar with its optional metal feature».
5. `docs/BUILDING.md:250` — абзац про `CMAKE_PROJECT_INCLUDE`/`force-portable-ggml.cmake`/`verify-portable-ggml.cjs` целиком.
6. `docs/BUILDING.md` (first-run setup) — добавить `pnpm run stage:llama` рядом со `stage:transcribe` (AGENTS.md уже упоминает).
7. `docs/RUNNING_WINDOWS.md:235,322-324` — локальный `CMAKE_PROJECT_INCLUDE` hook и описание verify-portable-ggml в CI-обзоре.
8. `docs/RUNNING_LINUX.md:40,51,287` — libclang «для bindgen при сборке llama-helper» (теперь macOS-only).
9. `docs/adr/0007…:15,31` — положения «llama-helper не затронут», libclang, «Vulkan SDK в CI для llama-helper» — отменяются новым ADR (явный скоуп тикета 10).
10. `CHANGELOG.md` — запись об изменении (скоуп тикета 10).

Вне handoff (уже исправлено здесь как CI-поверхность): `.github/workflows/ACCELERATION_GUIDE.md` переписан под новую реальность (документировал удалённые механизмы и жил бы ложью), `.github/workflows/README_DEVTEST.md:106` (одно предложение), `build-test.yml` комментарий, комментарии в самих workflow. `docs/building_in_linux.md`, `WORKFLOWS_OVERVIEW.md`, `GLOSSARY.md` проверены — валидны без правок.

### 7. Прочие заметки

- `.github/verify-portable-ggml.test.cjs` нигде не запускался (ни CI-шаг, ни package.json script) — удалён вместе с предметом тестирования, отдельных чисток раннеров не потребовалось.
- Кэш-префиксы `windows-portable-v1`/`linux-portable-v1` → `v0-rust` (обоснование в §1); старые кэши просто перестанут восстанавливаться — одно холодное сборочное окно на lane.
- Ветка перед коммитом: `git merge integration/summary-llamacpp-vulkan` → Already up to date (тикет 06 на момент финализации не вливался, интеграция на 5191599).

Артефакты проверки: /tmp/opencode/slv09/ (логи сборок с feature-флагами, MIT-лицензия и её tampered-кейс).
