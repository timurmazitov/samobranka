# 01: Гейт — glibc-совместимость prebuilt-рантайма llama.cpp

**What to build:** Проверка, что официальные prebuilt-бинарии llama.cpp b12774 (ассет ubuntu-vulkan-x64) загружаются и работают на ubuntu 22.04: скачать архив, определить требуемые версии glibc для `libllama` и всех модулей ggml, выполнить пробную загрузку рантайма и генерацию на CPU и (при наличии GPU) на Vulkan. Итог — зафиксированное решение: «prebuilt для Linux» либо запасной вариант из спеки «сборка Linux-рантайма из исходников в нашей CI» (Windows/macOS в обоих случаях остаются на prebuilt). Это гейт всего этапа 1: при отказе dlopen на 22.04 — hard fail, а не фолбэк.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Архив llama-b12774-bin-ubuntu-vulkan-x64.tar.gz скачан, SHA-256 зафиксирован в тикете
- [x] Требуемая версия glibc каждой разделяемой библиотеки архива определена и сравнена с glibc ubuntu 22.04 (2.35)
- [x] Пробная загрузка рантайма и генерация на CPU выполнены (или отказ задокументирован с текстом ошибки)
- [x] Решение «prebuilt vs CI-сборка для Linux» записано в `## Answer` этого тикета и учтено в тикете 02

## Answer

**Решение: «prebuilt для Linux».** Гейт пройден: максимальная требуемая glibc всех библиотек архива — 2.34 < 2.35 (ubuntu 22.04), рантайм загружается и генерирует на чистом контейнере ubuntu:22.04 после установки одного пакета `libgomp1`. Запасной вариант «сборка из исходников» не нужен.

### 1. Артефакт и контрольная сумма

- URL: `https://github.com/ggml-org/llama.cpp/releases/download/b12774/llama-b12774-bin-ubuntu-vulkan-x64.tar.gz`
- Размер: 37 166 104 байт
- SHA-256 (локальный `sha256sum`, совпал с полем `digest` ассета в Releases API):

```
75b7044df1232bd5bc78ffc753f14a5a44d9f3b5c67228b6103705c57084d02d  llama-b12774-bin-ubuntu-vulkan-x64.tar.gz
```

Проверка: `sha256sum` скачанного файла = `digest: sha256:75b7044d…84d02d` из https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/b12774.

### 2. Статический анализ glibc/GLiBCXX (objdump -T по каждой .so архива)

Команда на каждой библиотеке: `objdump -T <lib> | grep -oE 'GLIBC_[0-9.]+' | sort -V | uniq | tail -1` (аналогично `GLIBCXX_`). Таблица максимумов:

| Библиотека | max GLIBC | max GLIBCXX |
|---|---|---|
| libllama.so.1.1.0 | 2.34 | 3.4.29 |
| libggml.so.1.1.1 | 2.34 | 3.4.26 |
| libggml-base.so.1.1.1 | 2.29 | 3.4.29 |
| libggml-vulkan.so | 2.34 | 3.4.30 |
| libggml-rpc.so | 2.34 | 3.4.30 |
| libggml-cpu-*.so (все 14 ISA-модулей) | 2.34 | 3.4.29 |
| libllama-common.so.1.1.0 | 2.34 | 3.4.30 |
| libllama-server-impl.so | 2.34 | 3.4.30 |
| libmtmd.so.1.1.0 | 2.32 | 3.4.29 |
| libllama-cli-impl.so | 2.32 | 3.4.29 |
| libllama-bench-impl.so | 2.32 | 3.4.29 |
| libllama-completion-impl.so | 2.32 | 3.4.29 |
| libllama-perplexity-impl.so | 2.29 | 3.4.29 |
| libllama-batched-bench-impl.so | 2.14 | 3.4.29 |
| libllama-quantize-impl.so | 2.14 | 3.4.29 |
| libllama-fit-params-impl.so | 2.14 | 3.4.21 |
| Бинарники (llama, llama-cli, llama-completion, llama-server, llama-bench, ggml-rpc-server) | 2.34 | ≤ 3.4.30 |

**Итог: max GLIBC = 2.34** (< 2.35 у ubuntu 22.04 — запас в один минорный релиз), **max GLIBCXX = 3.4.30** (= в точности потолок libstdc++6 12.3.0 из ubuntu 22.04; граничный случай, подтверждён прогоном в контейнере).

### 3. Гейт в docker (ubuntu:22.04, digest sha256:b000e69a50ff…)

Монтирование: рантайм в `/runtime:ro`, GGUF-модель (SmolLM2-135M-Q8_0, тестовая) в `/models:ro`.

**(a) ldd на голом 22.04.** Единственная отсутствующая зависимость по всему рантайму — `libgomp.so.1` (нужна `libggml-base` и всем CPU-модулям); у `libggml-vulkan.so` дополнительно `libvulkan.so.1`. Уже присутствуют в базовом образе: `libstdc++.so.6` (12.3.0, GLIBCXX до 3.4.30 — проверено `grep -aoE 'GLIBCXX_3.4.[0-9]+'`), `libgcc_s.so.1`, `libssl.so.3`/`libcrypto.so.3` (libssl3 3.0.2), `libc.so.6` (2.35-0ubuntu3.18).

**(b) После `apt-get install -y libgomp1`** весь ldd чист, кроме ожидаемого `libvulkan.so.1 => not found` у `libggml-vulkan.so` (dlopen-модуль; его недоступность = молчаливый CPU-фолбэк, а не ошибка). Версия бинаря:

```
$ ./llama-completion --version
version: 1.1.0-dev (build 12774, commit 171527522)
built with GNU 11.4.0 for Linux x86_64
```

commit `171527522` совпадает с запиненным коммитом тегов v1.1.0/b12774.

**(c) Реальная CPU-генерация** (без какого-либо Vulkan в контейнере):

```
$ ./llama-completion -m /models/SmolLM2-135M-Q8_0.gguf -p "The capital of France is" -n 32 --no-display-prompt
 called Paris.

What are the 4 countries in France?

France is a country located in Western Europe. It covers an area of approximately 
--- exit code: 0
```

Генерация работает, exit 0. (Скорость в контейнере нерепрезентативна — замер не цель тикета.)

### 4. Пакеты apt для голой ubuntu 22.04 (упаковочная заметка)

- **CPU-режим:** достаточно `libgomp1`. (`libstdc++6`, `libgcc-s1`, `libssl3`, `libc6` уже есть в минимальном образе ubuntu:22.04.)
- **Vulkan-режим:** дополнительно `libvulkan1` + ICD-драйвер GPU (на Mesa-железе — `mesa-vulkan-drivers`; на NVIDIA/AMD — проприетарный/вендорный драйвер хоста). Без `libvulkan.so.1` рантайм работает на CPU — это штатный фолбэк, а не дефект.

### 5. Vulkan (lavapipe, software-Vulkan — только функциональное доказательство)

GPU в окружении нет; использован Mesa lavapipe (`llvmpipe (LLVM 15.0.7)`, Mesa 23.2.1) в контейнере (`libvulkan1 mesa-vulkan-drivers vulkan-tools`).

- **Автовыбор:** с одним лишь lavapipe ggml v1.1.0 Vulkan-устройств **не** выбирает: `ggml_vulkan: No devices found.` → CPU. Это by design: в `ggml-vulkan.cpp` устройства типа `eCpu` пропускаются («If only CPU devices are available, return without devices»). Реальные GPU (discrete/integrated) выбираются автоматически.
- **Принудительно через `GGML_VK_VISIBLE_DEVICES=0`:** llvmpipe использован как Vulkan0, полный offload: `offloaded 31/31 layers to GPU`, генерация успешна, exit 0 (`the city of Paris, which`, 1.20 tok/s — software, не бенчмарк). Побочно подтверждён `ggml_backend_dev_memory`: `using device Vulkan0 (llvmpipe …) - 21898 MiB free`.
- **Фолбэк-ручки:** `GGML_VK_VISIBLE_DEVICES=99` (невалидный индекс) → `ggml_vulkan: Invalid device index 99 in GGML_VK_VISIBLE_DEVICES.` → исключение поймано, CPU-генерация успешна (exit 0). `GGML_VK_VISIBLE_DEVICES=` (пусто) → 0 устройств → CPU-генерация успешна (exit 0).

### 6. Поправка к спеке: GGML_DISABLE_VULKAN не работает в dlopen-схеме

Проверено эмпирически и по коду v1.1.0: `GGML_DISABLE_VULKAN=1` проверяется только в ветке **статически слинкованного** Vulkan (`ggml-backend-reg.cpp`, `#ifdef GGML_USE_VULKAN`); при загрузке модуля через `ggml_backend_load_all_from_path` → dlopen эта проверка не выполняется. Прогон с `GGML_DISABLE_VULKAN=1` при установленном lavapipe: `load_backend: loaded Vulkan backend from /runtime/libggml-vulkan.so` — модуль загрузился, переменная проигнорирована.

**Для тикетов 03/06/07:** в black-box тестах фолбэка и в Testing Decision #1 спеки вместо `GGML_DISABLE_VULKAN=1` использовать `GGML_VK_VISIBLE_DEVICES=99` (невалидный индекс) или `GGML_VK_VISIBLE_DEVICES=` (пусто) — обе формы дают «запрошен vulkan, фактически CPU» без удаления файлов; третий вариант — отсутствие `libvulkan.so.1` в окружении.

### 7. Что важно тикету 02 (staging-скрипт)

- Пин: ассет `llama-b12774-bin-ubuntu-vulkan-x64.tar.gz`, SHA-256 `75b7044df1232bd5bc78ffc753f14a5a44d9f3b5c67228b6103705c57084d02d` (digest GitHub Releases API; отдельного sha256-файла в релизе нет — брать digest через API).
- Раскладка архива — **плоская**: один каталог `llama-b12774/`; лицензия — **файл `LICENSE` в корне**, каталога `licenses/` нет (поправка к формулировке спеки «плюс licenses/»).
- Рантайм требует рядом с бинарём: `libllama.so.1`, `libggml.so.1`, `libggml-base.so.1`, `libggml-cpu-*.so` (14 ISA-модулей), `libggml-vulkan.so`, `libllama-common.so.1` (+ его NEEDED `libssl.so.3`/`libcrypto.so.3` — на целевых системах с openssl 3 есть; на голой 22.04 уже в образе).
- Хост-зависимости Linux-инсталлятора: `libgomp1` обязательна; `libvulkan1` — только для Vulkan-lane (документировать как рекомендуемую, не обязательную: без неё CPU-фолбэк штатен).
- ABI-gate при загрузке: `llama_version()` возвращает строку с `build 12774`; `GGML_BACKEND_API_VERSION = 3` (константа для проверки регистраторов модулей).
- Env-ручки диагностики (прокинуть/задокументировать): `GGML_VK_VISIBLE_DEVICES`, `GGML_BACKEND_PATH`; `GGML_DISABLE_VULKAN` — не использовать (см. §6).

### Артефакты проверки

Остались в `/tmp/opencode/` (вне репо): tarball, распакованный рантайм `summary-llamacpp-vulkan/ticket-01/runtime/llama-b12774/`, тестовая модель `SmolLM2-135M-Q8_0.gguf`, `rel-b12774.json`, исходники тега `v110-src/`. Платформа прогона: linux x86_64, docker, образ `ubuntu:22.04` (sha256:b000e69a50ff940390233025e7a337fb8469b509e2334fa4d018ac30f3e18cdb). Не проверялось: реальный GPU (только lavapipe), ubuntu-vulkan-arm64/win/macos lane'ы (тикет 02+), скорость CPU vs Vulkan на железе (тикет приёмки этапа 1).
