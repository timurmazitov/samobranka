# 05: Golden-set приёмка и PR1 «Движок»

**What to build:** Приёмка этапа 1 по спеке: 3–5 синтетических эталонных транскриптов (разные языки и длины, включая русский; без приватных данных) сохраняются в `.scratch/`; каждый прогоняется через старый и новый движок на одинаковых моделях и пресетах сэмплинга; человек сравнивает конспекты, критерий — «не хуже» по полноте, структуре и языку (автоматический diff не применяется — сэмплинг недетерминирован). На Linux-машине с Vulkan GPU замеряются токены/сек на CPU и на Vulkan. Результаты, вердикт и честный список непроверенного фиксируются в PR1; PR1 оформляется на ревью.

**Blocked by:** 04 (VRAM-детект).

**Status:** resolved

- [x] Golden-набор сохранён в `.scratch/` (синтетика) — 4 транскрипта (ru×2/en/de, 0.8k–4.3k rough-токенов) в `golden/transcripts/`, запросы и раннер в `golden/requests/`, выводы в `golden/outputs/`.
- [ ] Сравнение качества старый/новый движок задокументировано, вердикт «не хуже» — **рабочий лист готов** (`golden/COMPARISON.md`, наблюдения агента: систематической деградации нет), но строки «Вердикт человека: ____» пусты — критерий подтверждает человек до мерджа.
- [ ] Замеры CPU vs Vulkan на реальном GPU приведены в PR — **не измерено: на хосте нет GPU** (CPU-замеры приведены: паритет ~19 tok/s; software-Vulkan помечен недостоверным — см. Answer §4). Аппаратный прогон — инструкция в Answer §6.
- [ ] PR1 содержит явный список untested (по guardrails репо) — **черновик готов** (`.scratch/summary-llamacpp-vulkan/pr1-description.md`, раздел «Не проверено» из 6 пунктов); PR не открыт — публикация после вердикта человека и явной авторизации.

## Answer

**Итог: приёмочный пакет этапа 1 собран полностью; автоматическая часть показывает паритет старого и нового движков по качеству и скорости на CPU; вердикт «не хуже» и аппаратный Vulkan-замер остаются за человеком (оба явно помечены).**

### 1. Модель и пины

- Модель: `Qwen3.5-2B-Q4_K_M.gguf` — самая маленькая запись каталога (`qwen3.5:2b`, `summary_engine/models.rs:167-178`, size_mb 1221). Каталожный URL `https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-Q4_K_M.gguf`; размер 1 280 835 840 байт; SHA-256 `aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223`. Лежит в reboot-safe `/home/timur/sources/samobranka.worktrees/.shared/models/`. Одна и та же модель для обоих движков; старый движок архитектуру `qwen35` поддерживает (проверено по `llama-arch.cpp` вендоренного llama.cpp в llama-cpp-sys-2 0.1.146).
- Старый движок: worktree `slv-05-old-engine` @ `617383a` (pre-FFI), `cargo build --release -p llama-helper` (CPU, `LIBCLANG_PATH=/usr/lib/llvm-21/lib`). Новый: эта ветка, release-бинарь + staged runtime b12774 через `LLAMA_RUNTIME_PATH`.
- Сид: поля seed в протоколе нет; оба движка сидируют `dist` временем в миллисекундах (старый `main.rs:409-412`, новый `engine.rs:168-172`) — прогоны при temp 0.5 недетерминированы by design, зафиксировано в листе.

### 2. Как строились запросы (ровно как приложение)

`golden/requests/build_requests.py` воспроизводит строковые операции приложения 1:1 (источники процитированы в шапке): системный промпт `DEFAULT_SUMMARY_SYSTEM_PROMPT` (`summary/system_prompt.rs:8-26`) + рендер шаблона `standard_meeting` (дефолт фронтенда, `useTemplates.ts:12`; `templates/types.rs:78-113`), пользовательский промпт `build_final_user_prompt` с `<meeting_date>` (`processor.rs:232-244`, формат даты `service.rs:90`), чат-шаблон `qwen3.5_nonthinking` с экранированием маркеров (`models.rs:266-286`), пресет `qwen35_summary` (temp 0.5, top_k 20, top_p 0.8, presence 0.3, repeat 1.05, last_n 256, stop `<|im_end|>`; `models.rs:56-67`), max_tokens 4096, context 32768. Все 4 транскрипта — single-pass (rough-токены < 32468). Маркерные счётчики промпта совпали с юнит-тестами `models.rs`. Для ru/de после pass-1 выполнялся второй проход English-нормализации (`processor.rs:506-529,607-630`) со входом от того же движка — как в приложении. Прогон — `golden/requests/run_golden.py` через stdio-протокол, последовательно, таймаут 1800 с/запрос; тайминги в `outputs/_meta.*.json`, stderr в `outputs/_sidecar.*.stderr.log`.

### 3. Качество: наблюдения (полный разбор — `golden/COMPARISON.md`)

- Полнота/структура: оба движка заполняют все секции шаблона и таблицу задач на всех 4 транскриптах; обрезанных/пустых секций нет.
- Галлюцинация youtube-ссылок в колонке таймкодов — у **обоих** движков (старый: en-tech, de; новый: ru-planning, de) → модельный артефакт 2B при temp 0.5, не регрессия движка.
- Единственная CJK-утечка («维护 window») и единственное дублирование строк таблицы — у **старого** движка (en-tech, de соответственно).
- Фактическая точность разнонаправлена: новый точнее на ru-standup (PAY-118) и en-tech (назначения задач), старый точнее на de (10–15 пилотных, Download vs Upload). Систематической деградации нового нет.
- Эффект double-accept→single-accept (отклонение тикета 03): видимого систематического эффекта не обнаружено; различия в пределах шума сэмплинга; сравнение «тем же сидом» невозможно (поля seed нет). Прямых доказательств вреда/пользы на n=4 нет — зафиксировано нейтрально.
- Особенность промпта (не движка): на английском транскрипте оба движка пишут тело по-русски (русские секции шаблона тянут 2B-модель сильнее инструкции «write in English»), а ветка `ReturnEnglish` вторым проходом это не лечит. Вход идентичен для обоих; отмечено для честности картины.

### 4. Скорость (linux x86_64, 16 ядер, 10 потоков sidecar'а, GPU нет)

CPU, tok/s по статистике sidecar'а (pass1/normalize): ru-standup 20.94/18.35 (старый) vs 19.54/16.70 (новый); ru-planning 17.95/17.92 vs 17.87/16.83; en-tech 22.82 vs 19.00; de 19.16/17.63 vs 22.35/22.23. Среднее: **19.25 (старый) vs 19.36 (новый) — паритет**; разброс ±15% — длина вывода и состояние хоста. **Реальный Vulkan GPU: не измерено — на хосте нет GPU.**

### 5. Software-Vulkan (llvmpipe) — дискриминационный эксперимент

Golden-прогон `new-vk-sw` (ru-standup, temp 0.5, offload 25/25 на llvmpipe) выродился: 10 символов мусора «ائق of the», 0.29 tok/s, 347 с. Атрибуция двумя короткими контролями (доказательства — `outputs/_control.*`):

1. **Upstream CLI:** собственный `llama-completion` рантайма b12774 на той же модели с `GGML_VK_VISIBLE_DEVICES=0` падает с **SIGABRT** (exit 134): `ggml-backend.cpp:1372: pre-allocated tensor (cache_k_l3 (view)) in a buffer (Vulkan0) that cannot run the operation (SET_ROWS)` → `ggml_abort` из `llama_init_from_model → sched_reserve`; на CPU тот же бинарь работает. Связка upstream v1.1.0 + llvmpipe + qwen35 сломана ниже нашего слоя.
2. **Greedy-контроль нашего sidecar'а:** temp=0 на llvmpipe — вывод **байт-в-байт идентичен CPU** (`diff` пуст; 1.33 tok/s против ~19 на CPU). Наш FFI на Vulkan-бэкенде корректен.

**Вердикт: upstream/llvmpipe, не наш FFI.** Прогон `new-vk-sw` помечен «недостоверно: llvmpipe»; software-Vulkan не цель конформанса. **Ограничение для этапа 2 (отражено в PR1):** вырожденный вывод на численно сломанном драйвере (сессия создалась, генерация — мусор) не покрывается фолбэком тикетов 06/07 — их оркестрация реагирует на ошибки создания модели/контекста, а не на качество вывода.

### 6. Команды для человека

Вердикт: открыть `golden/COMPARISON.md`, для каждой пары транскриптов прочитать `golden/outputs/<имя>.{old-cpu,new-cpu}.final.md` рядом и заполнить «Вердикт человека: ____» (4 секции + общий). Воспроизведение прогонов — раздел «Воспроизведение» в COMPARISON.md (build_requests.py → run_golden.py для old/new).

Аппаратный Vulkan-замер (машина с реальным GPU):
```bash
cd frontend && pnpm run stage:llama && cd ..
cargo build --release -p llama-helper
cd .scratch/summary-llamacpp-vulkan/golden
LLAMA_RUNTIME_PATH=<worktree>/frontend/src-tauri/llama-runtime \
  python3 requests/run_golden.py new-vk <worktree>/target/release/llama-helper requests outputs
# в stderr (outputs/_sidecar.new-vk.stderr.log): строка «• device <GPU>: type gpu,
# backend Vulkan, X/Y GiB free/total» — сверить с vulkaninfo; «offloaded N/25 layers»;
# tok/s из _meta.new-vk.json сравнить с new-cpu из _meta.new-cpu.json.
# smoke ignored-теста: LLAMA_HELPER_SMOKE_MODEL=<gguf> cargo test -p llama-helper -- --ignored --nocapture
```
Результаты — в таблицу скорости COMPARISON.md (строка «реальный Vulkan GPU») и в PR1.

### 7. PR1

Черновик: `.scratch/summary-llamacpp-vulkan/pr1-description.md` (русский, по шаблону `.github/pull_request_template.md`): what/why + ссылка на спеку, состав этапа 1 (тикеты 01–04 с коммитами), верификация (гейт glibc, 35+25 тестов, смоук 12/12, golden-set, паритет скорости), раздел «Не проверено» из 6 пунктов (вердикт человека, реальный GPU, Windows/macOS, Tauri e2e, прочие lane'ы, ограничение фолбэка на битом драйвере), rollout-заметка (`pnpm run stage:llama`, откат revert'ом). **PR не открыт, ничего не запушено** — публикация после вердикта человека и явной авторизации; duplicate search по CONTRIBUTING не выполнялся (работа локальная, отмечено в черновике).

### 8. Отклонения и честные оговорки

- Транскрипт de-workshop длинный (~4.3k токенов), но все 4 single-pass — чанкинг (`processor.rs:397-483`) на этом наборе не exercised; при желании человек может добавить транскрипт >32k токенов.
- Нормализация ru/de получает разные входы у движков (вывод pass-1 того же движка) — неизбежно и соответствует приложению; сравнивать надо финалы как целое.
- `new-vk-sw` — один транскрипт, pass-1 only, помечен недостоверным; засчитывать его в сравнение качества нельзя.
- Worktree `slv-05-old-engine` удалён после прогонов (target ~гигабайты); воспроизведение старого движка: `git worktree add <dir> 617383a && LIBCLANG_PATH=... cargo build --release -p llama-helper`.

Коммиты ветки `slv/05-golden-acceptance`: golden-набор и скрипты (`887b9c0`), результаты+лист+PR-черновик+тикет (см. `git log`). Артефакты: `golden/` в `.scratch` (закоммичено).
