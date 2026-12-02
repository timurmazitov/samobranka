# 08: Windows Vulkan — артефакт и смоук

**What to build:** Windows впервые получает GPU-саммаризацию: devtest-сборка Windows со стейджнутым рантаймом llama.cpp (модули плоско рядом с бинарём sidecar'а, как audiocpp.dll). Ручной смоук на Windows-машине с Vulkan GPU: генерация саммари на GPU (заметное ускорение против CPU), фолбэк-toast при отключённом/отсутствующем Vulkan. Если Windows-железо недоступно — в PR2 фиксируется честная пометка «собрано, на железе не прогонялось» (по guardrails репо). Требования рантайма (vulkan-1.dll от драйвера, VC++ Redistributable) документируются.

**Blocked by:** 07 (Фолбэк и toast — смоук проверяет обе истории).

**Status:** resolved

- [x] Windows devtest-артефакт содержит рантайм (ggml-vulkan + CPU-модули) рядом с sidecar'ом — **проверено СТАТИЧЕСКИ** (состав запиненного zip + вся цепочка CI/конфига/резолюции, §1–§3): сам артефакт требует прогона manual-workflow после пуша; **найдена блокирующая коллизия ggml*.dll в корне установки** — вынесена в тикет 11 (§4)
- [ ] Результаты смоука (GPU-генерация, фолбэк-toast) зафиксированы либо проставлена untested-пометка — **НЕ ВЫПОЛНЕНО: devtest-workflow после пуша ещё не запускался, Windows-железа у исполнителя нет**; готовый чек-лист для прогона — §5
- [x] Требования vulkan-1.dll / VC++ Redistributable отражены в документации — `docs/RUNNING_WINDOWS.md` (новый шаг 5b + §8/§9/§10), `docs/GPU_ACCELERATION.md` (секция Windows); требования подтверждены таблицами импорта DLL, а не цитатами (§2)

## Answer

**Итог: состав Windows-артефакта и CI-обвязка проверены статически и подтверждены реальными доказательствами (скачанный архив, хэши, листинги, таблицы импорта); требования рантайма задокументированы; смоук-чеклист для Windows-машины готов. Железного прогона не было (Windows-машины и реального GPU у исполнителя нет, devtest-workflow после пуша не запускался) — чекбокс смоука честно не закрыт. Попутно найдена блокирующая упаковочная коллизия `ggml*.dll` в корне установки — оформлена тикетом 11.**

### 1. Статическая проверка артефакта: архив скачан, SHA-256 совпал с пином

Скачан pinned-ассет win-lane'а (linux x86_64, этот хост, curl):

```
URL:      https://github.com/ggml-org/llama.cpp/releases/download/b12774/llama-b12774-bin-win-vulkan-x64.zip
размер:   39 160 850 байт
ожидалось (пин stage-llama-native.mjs, LANE_SHA256['win-vulkan-x64']):
  d29a16265d26ef7598209caaf1a544cbfa6abe2858c24b0ce4ae6bff87a76f22
получено (sha256sum скачанного файла):
  d29a16265d26ef7598209caaf1a544cbfa6abe2858c24b0ce4ae6bff87a76f22   — СОВПАЛ
```

**Состав архива (53 файла, плоско в корне — подтверждён `--strip-components 0` из `tarArgsFor`):**

- GPU-модуль: `ggml-vulkan.dll` (44 961 280 байт);
- per-ISA CPU-модули (14): `ggml-cpu-{x64, sse42, sandybridge, ivybridge, haswell, skylakex, icelake, cannonlake, cascadelake, cooperlake, alderlake, sapphirerapids, piledriver, zen4}.dll`;
- ядро: `llama.dll`, `ggml.dll`, `ggml-base.dll` (+ `llama-common.dll`, `mtmd.dll`, impl-библиотеки);
- `libomp.dll` (LLVM OpenMP — bundled, внешний OpenMP не нужен);
- CLI-бинарники (`llama-completion.exe` — sentinel required-списка — и прочие; политика «keep everything»);
- лицензия: **только `LICENSE-LLVM-OpenMP`; MIT `LICENSE` в архиве нет** (факт тикета 02 переподтверждён листингом).

Сверка с required-списком win-lane'а (`REQUIRED_FILES['win-vulkan-x64']`): все 7 sentinel-файлов присутствуют.

**Цепочка «архив → установка → sidecar» сходится статически:**

1. `stage-llama-native.mjs` распаковывает zip плоско в `frontend/src-tauri/llama-runtime/` (strip 0, post-check по required-списку, stamp);
2. `tauri.windows.conf.json` маппит `"llama-runtime": "."` → содержимое каталога ложится в корень установки (тот же механизм, что у работающих `audiocpp-runtime`/`transcribecpp-runtime`);
3. `llama-helper/src/runtime.rs` ищет `llama.dll`/`ggml.dll`/`ggml-base.dll` в каталоге exe sidecar'а — а `llama-helper.exe` (externalBin) и есть корень установки; модули грузятся `ggml_backend_load_all_from_path(<тот же каталог>)` (`ffi.rs::load_from`), ggml-цепочка предзагружается по полному пути до `llama.dll`.

### 2. Требования рантайма — по таблицам импорта, не по цитатам

`objdump -p` по DLL архива b12774 (все основные модули + представители per-ISA):

- **`vulkan-1.dll`** импортирует только `ggml-vulkan.dll` — системный Vulkan-загрузчик с драйверами GPU, никогда не бандлится. Без него GPU-модуль не загружается → штатная CPU-деградация (апстрим) + наш toast.
- **MSVC CRT (полный свип всех 53 файлов):** `MSVCP140.dll` импортирует каждая DLL, кроме `libomp.dll`; `VCRUNTIME140.dll` — все модули ядра и CPU; `VCRUNTIME140_1.dll` — `ggml-vulkan.dll`, `llama.dll`, `llama-common.dll`, `llama-server-impl.dll`. **Сам архив этих DLL не несёт** (в отличие от audio.cpp). `VCOMP140` никому не нужен (LLVM libomp bundled). UCRT (`api-ms-win-crt-*`) — inbox в Windows 10+. Полным свипом подтверждено и то, что `vulkan-1.dll` импортирует **только** `ggml-vulkan.dll`.
- Проверено и смежное: архив audio.cpp v0.9.5 (`audio-v0.9.5-lib-windows-x64-vulkan.zip`, SHA-256 `33b16d1a…2d62` — совпал с пином CI) несёт `msvcp140.dll/_1/_2/atomic_wait/codecvt_ids`, `vcruntime140.dll`, **`vcruntime140_1.dll`**, `vcruntime140_threads.dll`, `vcomp140.dll`; ps1-копирует их по маскам `msvcp140*`/`vcruntime140*` в корень установки ⇒ **в установленном приложении CRT-импорты llama.cpp удовлетворяются соседними DLL**; отдельный VC++ Redistributable нужен только вне этой раскладки (dev, чужие машины).

Всё это записано в `docs/RUNNING_WINDOWS.md` (новый шаг 5b: стейджинг, состав, MIT-лицензия с ручной командой и хэшем, системные зависимости, dev-override `LLAMA_RUNTIME_PATH`, захват stderr) и `docs/GPU_ACCELERATION.md` (секция Windows).

### 3. CI-обвязка: совпадает со спекой, расхождений нет

- `build-devtest.yml` (Windows-lane матрицы): `pnpm run stage:llama` (строка ~134) + `--verify` (~143) — после `pnpm install`, до tauri-action (~211/237); шаг «Source the llama.cpp MIT license (Windows)» (~147) с `if: contains(matrix.platform, 'windows')`, pinned SHA-256 `94f29bbe…010d`, до bundling'а. Артефакты: msi+nsis (+`.sig`) в upload.
- `build-windows.yml`: те же шаги (~116, ~124, ~129) до tauri-action (~214), shell: pwsh.
- `build.yml` (общий релизный): stage ~217, verify ~221, MIT-license ~223 с тем же хэшем.
- Форма вызова verify — `pnpm run stage:llama --verify` (без `--`; баг-форма с `--` исправлена ещё тикетом 09).
- Хэш MIT LICENSE `94f29bbe…010d` совпадает во всех трёх workflow и в тикете 09 (там же перепроверен двумя источниками).

**Расхождений в CI-обвязке не найдено.** Единственный найденный дефект — не в CI, а в раскладке установки (§4).

### 4. НАЙДЕН БЛОКИРУЮЩИЙ ДЕФЕКТ: коллизия `ggml*.dll` в корне установки → тикет 11

`tauri.windows.conf.json` маппит в корень (`.`) и `transcribecpp-runtime`, и `llama-runtime`. Оба архива несут одноимённые файлы: `ggml.dll`, `ggml-base.dll`, `ggml-vulkan.dll` и 9 общих `ggml-cpu-*.dll` (проверено листингом скачанного `transcribe-native-0.4.2-windows-x86_64-cpu-vulkan.tar.gz`, SHA-256 `6094102c…c8aa` — совпал с пином). При установке одноимённые файлы перезаписываются: побеждает llama-набор — transcribe.dll молча работает на чужом ggml b12774 (вне ABI-гейта contract.json, связка не тестирована); побеждает transcribe-набор — llama.dll b12774 на старом ggml (вероятны missing exports, саммари мертвы). Конфиг-only фикс небезопасен (разбор — в тикете 11): нужен перенос llama-runtime в подкаталог + проба в `runtime.rs` + порядок preload «ggml-base раньше ggml» в `ffi.rs`. Дефект внесён тикетом 09 (маппинг `llama-runtime` → `.`), до релиза не дошёл. **Windows-смоук имеет смысл после закрытия тикета 11** — иначе проверяется сломанная раскладка. Оформлено: `.scratch/summary-llamacpp-vulkan/issues/11-windows-ggml-dll-collision.md` (needs-triage).

### 5. Смоук-чеклист для Windows-машины (после пуша и прогона build-devtest.yml)

Подготовка: запустить manual-workflow **Build and Test - DevTest** (sign-build по вкусу), скачать артефакт `samobranka-devtest-Windows-x86_64-pc-windows-msvc-*` (NSIS `.exe` или MSI). Машина: Windows 10/11 x64 с Vulkan-GPU (NVIDIA/AMD/Intel, свежий драйвер). Провайдер саммари: «Встроенный ИИ», модель скачана (например `Qwen3.5-2B-Q4_K_M.gguf`).

**A. GPU-генерация (user story 1):**
1. Установить артефакт. Проверить состав установки (`%LOCALAPPDATA%\Programs\Samobranka\` или `C:\Program Files\Samobranka\`): рядом с `Samobranka.exe` — `llama-helper.exe`, `transcribe.dll`, `ggml.dll`, `ggml-base.dll`, `ggml-vulkan.dll` и per-ISA `ggml-cpu-*.dll` **от transcribe.cpp**, а рантайм llama.cpp — в подкаталоге `llama-runtime\` (`llama.dll`, свои `ggml.dll`/`ggml-base.dll`/`ggml-vulkan.dll`, per-ISA `ggml-cpu-*.dll`, `libomp.dll`, `LICENSE-LLVM-OpenMP`, `LICENSE` (MIT)) — изоляция тикета 11: одноимённые файлы двух рантаймов больше не пересекаются.
2. Запустить с захватом stderr sidecar'а: `cmd /c ""<путь>\Samobranka.exe" 2> "%TEMP%\samobranka-stderr.log""` (sidecar наследует stderr приложения — `sidecar.rs`, `Stdio::inherit`).
3. Settings → Transcript Model → «Режим вычислений» = **Vulkan (ГПУ)** (для саммари применяется со следующей генерации, перезапуск не нужен — `service.rs` читает настройку на каждую джобу).
4. Сгенерировать конспект встречи. Ожидание: в stderr — строки регистрации Vulkan-устройства (`🦙 llama.cpp runtime … loaded from …`, `• device …: … vulkan …`), `• Compute backend: requested vulkan, actual vulkan`, offload-слоёв > 0 (`llama_model_load… offloaded N/N layers`); скорость заметно выше CPU-прогона (шаг B2 — база для сравнения: токены/с или время генерации того же конспекта).
5. В логе приложения (`%APPDATA%\ai.samobranka.app\logs\`): `🧮 BuiltInAI compute mode for this generation: vulkan`.

**B. Фолбэк на CPU + toast (user stories 3/4/5/8):**
1. Тот же запуск, но с выключенным Vulkan: `cmd /c "set GGML_VK_VISIBLE_DEVICES=99&& "<путь>\Samobranka.exe" 2> "%TEMP%\samobranka-stderr-broken.log""` (рабочая ручка; альтернативы: пустое значение, отключение GPU в диспетчере устройств; `GGML_DISABLE_VULKAN` в dlopen-схеме не работает — тикет 01).
2. «Режим вычислений» = Vulkan (ГПУ). Сгенерировать конспект. Ожидание: **генерация успешна на CPU**; в начале генерации — toast **«Конспект создаётся на CPU»** / описание «Создание конспекта продолжается на cpu и может занять больше времени, потому что vulkan недоступен.» (en: «Summary is running on CPU» / «…continues on cpu… because vulkan is unavailable.»); повторная генерация в той же сессии — **без** toast (дедуп «раз за сессию»); перезапуск приложения → toast снова один раз.
3. В stderr: `⚠️ WARN: requested compute backend 'vulkan' but the model will run on 'cpu'` (апстрим-деградация) либо `⚠️ WARN: model/context creation on the attempted 'vulkan' backend failed: …; falling back to 'cpu'` (managed-ретрай).
4. Протокольный уровень (если stderr захвачен): событие эмитится из ответа `prepare` до первого generate; в stderr-логе приложения событие не видно — проверка через toast + WARN. Полный протокольный контроль — вручную: `cd "<путь установки>"; $env:GGML_VK_VISIBLE_DEVICES="99"; '{"type":"ping"}','{"type":"prepare","model_path":"<appdata>\\models\\summary\\Qwen3.5-2B-Q4_K_M.gguf","backend":"vulkan"}' | .\llama-helper.exe` → ожидание `{"type":"pong","protocol":3}` и `{"type":"prepared","requested":"vulkan","actual":"cpu","fallback":false}` (модель — из `%APPDATA%\ai.samobranka.app\models\summary\`).
5. Контроль «не липкости»: убрать env-ручку, перезапустить приложение, сгенерировать — снова GPU без toast.

**C. Обе фичи на одной установке (обязательно — приёмка тикета 11):** транскрибировать короткую запись (transcribe.cpp) на той же установке и сверить, что `transcribecpp_diagnostics` показывает ожидаемую библиотеку; затем сгенерировать конспект и убедиться, что stderr sidecar'а показывает `loaded from …\llama-runtime` (подкаталог) и ожидаемую версию `1.1.0-dev`. Диаризация (audio.cpp) — по желанию.

### 6. Handoff тикету 10 (что тронуто здесь — не дублировать; что осталось)

Тронуто в тикете 08:
- `docs/RUNNING_WINDOWS.md`: шаг 0 (упоминание 5b), **новый шаг 5b** (стейджинг llama.cpp, состав, MIT-лицензия, системные зависимости, LLAMA_RUNTIME_PATH, захват stderr), шаг 8 (состав установки + рантайм llama.cpp), шаг 9 (строка про toast «Конспект создаётся на CPU»), шаг 10 (CI-пункты stage:llama + MIT LICENSE).
- `docs/GPU_ACCELERATION.md`: секция «### Windows» — абзац про рантайм llama.cpp (vulkan-1.dll, MSVC CRT, MIT LICENSE, toast).

Осталось тикету 10 (сверх списка тикета 09):
- `docs/GPU_ACCELERATION.md:7` («Summaries… CPU-only on Windows/Linux») и `:46` («optional vulkan feature… needs a Vulkan SDK») — по-прежнему врут, теперь ещё и противоречат новой секции Windows; строки уже в handoff-списке тикета 09 (пп. 1–2).
- После фикса тикета 11: поправить формулировки про плоский корень установки в шаге 5b/8 RUNNING_WINDOWS.md (сейчас там честное «Внимание» про коллизию) и убрать предупреждение.
- Русская строка toast'а в чек-листе §5B дословно из `frontend/src/i18n/locales/ru/translation.json` — при изменении каталога синхронизировать.

### 7. Что реально запускалось (linux x86_64, этот хост)

Скачивание и sha256sum трёх архивов (llama win-zip — совпал с пином; audio.cpp win-zip — совпал с пином CI; transcribe win-tar.gz — совпал с пином), листинги `unzip -l`/`tar -tzf`, `objdump -p`: точечный разбор 14 DLL/EXE + полные свипы импортов по всем 53 файлам win-архива (`vulkan-1.dll`, `MSVCP140`, `VCRUNTIME140_1`, `VCOMP140`), чтение кода (`runtime.rs`, `ffi.rs`, `wrapper.rs`, `sidecar.rs`, `service.rs`, workflow, конфиги) и i18n-каталогов. **Не запускалось:** сборка devtest-артефакта (workflow manual, GitHub-раннеры недоступны), любые Windows-бинарники (нет Windows), любой GPU-прогон (нет GPU; llvmpipe-прогоны тикета 07 здесь не повторялись). Артефакты проверки: `/tmp/opencode/slv08/` (архивы, распаковки).
