# PR1 «Движок»: саммаризация на запиненном рантайме llama.cpp v1.1.0 (dlopen) — черновик описания

> Черновик тела PR для этапа 1 спеки `.scratch/summary-llamacpp-vulkan/spec.md`.
> PR **не открыт**; публикация — только после вердикта человека по golden-set
> (см. «Не проверено») и явной авторизации.

---

> Use synthetic or redacted examples in screenshots, recordings, transcripts, and logs. Do not include private meeting content or credentials.

## What and why

Встроенная локальная саммаризация (провайдер BuiltInAI) работала на sidecar
`llama-helper` со статически слинкованным llama.cpp через биндинги
`llama-cpp-2 = 0.1.146` — снапшот апстрима ~апреля 2026, на ~7,5 месяцев позади
актуального релиза. Следствия: Windows всегда на CPU (апстримный баг сборки),
GPU-поддержка выбирается на этапе компиляции, VRAM-детект для Vulkan — заглушка
4 ГБ. Спека: `.scratch/summary-llamacpp-vulkan/spec.md`.

Этот PR — **этап 1 «Движок»**: замена движка внутри sidecar без изменения
протокола, UI и приложения:

- **Стейджинг рантайма** (`pnpm run stage:llama`, скрипт
  `frontend/scripts/stage-llama-native.mjs`): скачивает официальные prebuilt
  llama.cpp v1.1.0 (nightly b12774) для 4 lane'ов (ubuntu-vulkan-x64/arm64,
  win-vulkan-x64, macos-arm64) с пинами SHA-256 на каждый ассет, skip по stamp,
  fail с удалением частичной загрузки при mismatch. Node-тесты — 25 штук.
- **FFI-движок в sidecar** (`llama-helper/src/{ffi,engine,runtime,layers,sampling,error}.rs`):
  dlopen `libggml-base`/`libggml`/`libllama` через libloading, ABI-гейт по
  `llama_version()` (принимает ровно 1.1.0/1.1.0-dev) + проверка регистрации
  CPU-девайса после `ggml_backend_load_all_from_path`; inference по C API
  v1.1.0 (`llama_init_from_model`, `llama_batch_ext_*`/`llama_process`,
  `llama_vocab_is_eog`, цепочка сэмплеров в историческом порядке). Биндинги
  `llama-cpp-2` удалены; бинарь не содержит статического llama.cpp
  (0 символов `llama_*`/`ggml_*`, NEEDED — только libc/libgcc). Cargo-фичи
  `metal`/`cuda`/`vulkan` оставлены пустыми no-op до этапа 2 (их передаёт CI).
- **Семантика auto**: апстримный фолбэк Vulkan→CPU (модуль не загрузился / нет
  устройств → CPU), управляемый ретрай и событие — этап 2.
- **Честный VRAM-детект**: `ggml_backend_dev_memory` фактически выбранного
  GPU-девайса вместо заглушки 4 ГБ; эвристика offload (KV на 1k, резерв
  0,5 ГБ, оценка слоёв по размеру файла) не менялась — чистая функция с
  known-answer тестами. Частичный offload сохранён.
- **Исправление двойного accept** (задокументированное отклонение): старый код
  accept'ил каждый токен дважды (`sample()` уже accept'ит внутри) — penalties
  видели окно вдвое короче. Новый код accept'ит один раз, это intended-семантика
  апстрима и пресетов. Влияние на golden-set проанализировано — систематического
  эффекта не обнаружено (см. Verification).

Сознательное исправление поведения: на машинах без GPU лог «VRAM Analysis»
теперь честно показывает 0 слоёв вместо фантомных «4 ГБ / full offload»,
которые llama.cpp молча игнорировал; эффективное поведение (CPU-инференс) не
изменилось.

Breaking changes нет: stdio JSON-протокол sidecar и форматы запросов/ответов
байт-совместимы (старый клиент ↔ новый sidecar), каталог моделей, шаблоны
промптов, пресеты сэмплинга, чанкинг не тронуты, скачанные GGUF продолжают
работать. Миграций данных нет. Для dev-сборки добавлен шаг `pnpm run stage:llama`
(см. Rollout).

## Related work

- Спека и тикеты: `.scratch/summary-llamacpp-vulkan/` (spec.md, issues 01–05).
- Этап 2 (тикеты 06–10: поле `backend`, toast о фолбэке, Windows-смоук,
  чистка CI, документация/ADR) — отдельным PR; здесь не дублируется.
- [ ] I searched open and closed issues and PRs for the same problem or change.
  *(заполняется при публикации — duplicate search ещё не выполнялся, работа
  велась локально)*

## Verification

- Environment/platform: linux x86_64, 16 ядер, 31 ГБ RAM; GPU нет (Vulkan
  проверен только на software-растеризаторе llvmpipe). Модель
  `Qwen3.5-2B-Q4_K_M.gguf` (каталожная, sha256 `aaf42c8b…99223`).
- Commands or manual steps / Observed results:
  - **Гейт glibc (тикет 01):** prebuilt-архив b12774 в контейнере ubuntu:22.04 —
    max GLIBC 2.34 < 2.35, CPU-генерация успешна после `libgomp1`; lavapipe —
    полный offload, `GGML_VK_VISIBLE_DEVICES` ручки проверены.
  - **Юнит-тесты:** `cargo test -p llama-helper` — **35 passed / 0 failed /
    1 ignored** (протокол, sampling_plan, estimate_gpu_layers known-answer,
    выбор GPU-девайса, runtime-resolution, layout repr(C) против C-компилятора);
    node-тесты стейджинга — **25 pass**; ignored live-смоук с реальным
    рантаймом+моделью — pass (CPU и llvmpipe).
  - **Black-box смоук sidecar'а (12/12):** ping/pong, generate, толерантность к
    неизвестным полям (в т.ч. будущему `backend`), фолбэк на CPU при
    `GGML_VK_VISIBLE_DEVICES=`/`=99`, релоад при смене context_size, ошибки
    протокола.
  - **Golden-set приёмка (тикет 05):** 4 синтетических транскрипта
    (ru×2/en/de, 0.8k–4.3k токенов), идентичные запросы, построенные по коду
    приложения, через старый (`617383a`, llama-cpp-2) и новый движки + второй
    проход English-нормализации как в приложении. Рабочий лист:
    `.scratch/summary-llamacpp-vulkan/golden/COMPARISON.md`. Наблюдения:
    паритет по полноте/структуре; систематической деградации нового движка
    нет; галлюцинация youtube-ссылок в таймкодах — модельный артефакт,
    проявляется у **обоих** движков; единственные случаи CJK-утечки и
    дублирования строк — у старого движка; фактическая точность
    разнонаправлена (новый лучше на ru-standup/en-tech, старый на de).
    Скорость CPU: **паритет** (~19 tok/s среднее у обоих, разброс ±15%).
    Software-Vulkan (llvmpipe): greedy-генерация байт-в-байт совпала с CPU
    (наш FFI на Vulkan-бэкенде корректен), но sampled-прогон выродился
    («ائق of the», 0.29 tok/s), а собственный `llama-completion` апстрима на
    той же модели+llvmpipe падает с SIGABRT (`SET_ROWS` на Vulkan0) —
    проблема upstream/llvmpipe, не нашего слоя; software-Vulkan не цель
    конформанса, скорость нерепрезентативна.
  - **Сборка без GPU-тулчейна:** `cargo build -p llama-helper` (debug/release,
    `--features vulkan/metal`) — чистый rustc, без cmake/bindgen/Vulkan SDK.
- Not tested and why: см. раздел «Не проверено» ниже.

## Не проверено (честно)

1. **Вердикт человека по golden-set** — рабочий лист подготовлен, строки
   «Вердикт человека» пусты; критерий «не хуже» должен подтвердить человек
   до мерджа.
2. **Реальный Vulkan GPU**: детект VRAM на железе, число слоёв против
   `vulkaninfo`, замер tok/s CPU vs Vulkan — на хосте нет GPU; по спеке это
   обязательная приёмка на железе (шаги — в тикете 05 §«Указатели»).
3. **Windows/macOS lane'ы**: FFI-загрузка per-OS заложена (имена библиотек,
   отдельные хэндлы), но не прогонялась; Windows-смоук — тикет 08 (этап 2).
4. **Tauri e2e**: генерация саммари в приложении end-to-end не автоматизирована
   (GUI + скачанная модель); протокол-совместимость доказана black-box смоуком
   и байт-совпадением структур запросов, ручные шаги — в тикете 03 §8.
5. **aarch64/Intel-mac lane'ы стейджинга** — пины и required-файлы проверены
   листингами архивов, прогон — только ubuntu-vulkan-x64.
6. **Вырожденный вывод на численно сломанном драйвере** (сессия создалась, но
   генерация — мусор, как на llvmpipe) не детектируется и не покрывается
   фолбэком: оркестрация этапа 2 (тикеты 06/07) реагирует на ошибки создания
   модели/контекста, а не на качество вывода. Известное ограничение; на
   реальном железе не наблюдалось (нет GPU для проверки).

## Rollout

- После мерджа разработчикам нужен одноразовый `pnpm run stage:llama`
  (AGENTS.md обновлён); рантайм gitignored, CI-шаги стейджинга и упаковка в
  бандл — этап 2 (тикет 09), до него релизная упаковка Linux/macOS рантайма —
  известный пробел (существовал и раньше).
- Откат: PR самодостаточен, revert возвращает llama-cpp-2 без следов
  (протокол и приложение не менялись).

## Before review

- [ ] I reviewed and understand the submitted changes.
- [ ] This PR follows the contribution guide and targets `devtest`.
- [ ] Related documentation is updated, or I explained why none is needed.
  *(AGENTS.md обновлён точечно в тикете 03; полное обновление
  BUILDING/GPU_ACCELERATION/ADR — тикет 10, этап 2)*
