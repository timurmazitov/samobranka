# 04: Честный VRAM-детект и расчёт GPU-слоёв

**What to build:** Расчёт числа GPU-слоёв опирается на реальный объём VRAM: свободная/полная память фактически выбранного GPU-устройства запрашивается через ggml (ggml_backend_dev_memory); заглушка «4 ГБ для Vulkan» удаляется. Эвристика offload (KV-кэш на 1k контекста, резерв 0,5 ГБ, оценка числа слоёв по размеру файла) не меняется — меняется только источник числа VRAM. Расчёт оформлен чистой функцией от (free VRAM, размер файла, контекст) с юнит-тестами. Лог «VRAM Analysis» показывает реальные цифры; частичный offload сохраняется как политика.

**Blocked by:** 03 (FFI-движок).

**Status:** resolved

- [x] Лог показывает реальные free/total VRAM на машине с Vulkan GPU — **проверено на software-Vulkan (Mesa llvmpipe, `GGML_VK_VISIBLE_DEVICES=0`)**: лог показывает живые числа `ggml_backend_dev_memory` для фактически выбранного устройства Vulkan0 (§3). На реальном GPU не проверено (на хосте его нет) — аппаратный прогон в тикете 05 (§5).
- [x] Юнит-тесты чистой функции: полный offload, частичный offload, ноль VRAM → 0 слоёв — 10 тестов `estimate_gpu_layers`, включая граничные (§2).
- [x] На машине без GPU поведение прежнее (0 слоёв, CPU), регрессий логов нет — прогон default auto: 0 слоёв, генерация на CPU, exit 0, секция «VRAM Analysis» на месте с честным «no GPU registered» (§3). Нюанс: раньше заглушка рапортовала фантомные «4 ГБ / N слоёв» (которые llama.cpp молча игнорировал); теперь честный 0 — эффективное поведение (CPU-инференс) не изменилось.

## Answer

**Решение: источник VRAM — ggml, одна точка выбора устройства, формула заморожена.** Заглушка `detect_vram_gb` (4 ГБ для Vulkan) и per-backend пробы Metal (`sysctl hw.memsize`×0.6) / CUDA (`nvidia-smi`) удалены целиком: все бэкенды (Vulkan/Metal/CUDA) перечисляются через единый реестр устройств ggml, поэтому один вызов `ggml_backend_dev_memory(dev, &free, &total)` покрывает их все — отдельные кодпаса стали мёртвым кодом. Cargo-фичи `metal`/`cuda`/`vulkan` остаются пустыми no-op (их удаление — тикет 09); сборки `--features vulkan`/`metal` проверены.

### 1. Архитектура изменений

- `ffi.rs`: чистая `select_gpu_device(&[DeviceInfo]) -> Option<&DeviceInfo>` — первое GPU/iGPU-устройство в порядке реестра ggml. Это ровно то устройство, на которое пойдёт offload при дефолтных `llama_model_params` (`devices = NULL`, `main_gpu = 0`): llama-model.cpp перебирает `ggml_backend_dev_count()` в том же порядке. Эвристика и загрузка модели гарантированно смотрят на одно устройство (подтверждено в логе §3: наше `Vulkan0` == `llama_prepare_model_devices: using device Vulkan0`, 21723 MiB ≈ 21.21 GiB).
- `ffi.rs`: `LlamaRuntime::devices()` (ре-экспонированный `enumerate_devices`, поле `_ggml` → `ggml`) и `LlamaRuntime::selected_gpu_device() -> Option<DeviceInfo>`. Перечисление — на каждый вызов, чтобы `memory_free` был свежим на момент загрузки модели, а не на старте процесса (между прогонами free плавал: 21.21 → 21.08 GiB — живое чтение).
- `layers.rs`: `default_gpu_layers(runtime, model_path, context_size)` — берёт `selected_gpu_device()`, free-байты → GiB, дальше **неизменная** чистая `estimate_gpu_layers(file_size_gb, model_layers, vram_gb, context_size)`. Нет GPU → vram = 0 → 0 слоёв. Частичный offload сохранён: floor(safe/per-layer) без all-or-nothing клампа.
- `engine.rs`: единственный вызов `default_gpu_layers` теперь передаёт `&self.runtime`.

### 2. Тесты (TDD: red → green)

`cargo test -p llama-helper` → **35 passed / 0 failed / 1 ignored** (было 27+1 в тикете 03; +8 новых).

- `ffi.rs`, выбор устройства (новый шов, 5 тестов, чистые над `&[DeviceInfo]`): пустой реестр → None; CPU-only → None; GPU рядом с CPU в обоих порядках реестра → GPU; iGPU считается GPU; два GPU → первый (семантика `main_gpu = 0`).
- `layers.rs`, чистая функция (10 тестов): 7 исторических (полный offload, частичный ×2, ноль VRAM, VRAM ниже резерва, нечитаемый файл, промежуточные значения) + 3 новых граничных known-answer (посчитаны вручную): VRAM ровно равен резерву 0.5 → 0 слоёв (`safe <= 0.0`, не «один слой»); `model_layers == 0` → 0 (гард деления на ноль); точное попадание на границу floor — 3 GiB/32 слоя/ctx 1000, per-layer 0.1015625 GiB (точно представимо в f32), safe = ровно 10 слоёв → 10, на 0.0001 ниже → 9.
- 1 ignored — живой смоук `staged_runtime_loads_a_model_and_generates`, прогнан в обоих режимах (§3).

### 3. Функциональные прогоны (linux x86_64, этот хост; black-box бинарь + staged runtime b12774 + SmolLM2-135M-Q8_0)

Артефакты: /tmp/opencode/slv04/{cpu,vk}.{out,err}.

**(a) Software-Vulkan функциональное доказательство** — `GGML_VK_VISIBLE_DEVICES=0` (Vulkan-модуль экспонирует llvmpipe; **числа host-RAM-backed, это не реальный GPU**):

```
ggml_vulkan: 0 = llvmpipe (LLVM 21.1.8, 256 bits) ...
   • device Vulkan0: type gpu, backend Vulkan, 21.21/31.10 GiB free/total
📊 VRAM Analysis:
   • Device: Vulkan0 (backend Vulkan)
   • VRAM free/total: 21.21 / 31.10 GB
   • Safe Limit: 20.71 GB
   ...
✅ Full offload possible (28 layers)
llama_prepare_model_devices: using device Vulkan0 (llvmpipe ...) - 21723 MiB free
load_tensors: offloaded 28/31 layers to GPU
```

Реальные числа `ggml_backend_dev_memory` выбранного устройства в логе; llama.cpp согласен с выбором устройства (21723 MiB ≈ 21.21 GiB); модель реально оффлоадит 28 слоёв на Vulkan0. Генерация успешна (exit 0, greedy-текст байт-в-байт как на CPU). Скорость на llvmpipe 2.89 tok/s против 67.62 tok/s на CPU — ожидаемо для софтверного растеризатора, не является замером GPU.

**(b) Default auto (без env) — llvmpipe пропущен апстримом → CPU:** `ggml_vulkan: No devices found.`; в реестре только CPU (31.10/31.10 GiB — CPU-девайс тоже отдаёт память через ggml, и фильтр по типу устройства корректно его игнорирует); `Device: none — no GPU registered, 0.00 GB available` → `⚠️ No safe VRAM available, using CPU only` → `offloaded 0/31 layers`, генерация успешна, exit 0. Остальной лог (runtime loaded, список устройств, Model layers, статистика генерации) без изменений.

**(c) Живой ignored-смоук** (`LLAMA_HELPER_SMOKE_MODEL`, `-- --ignored`): pass в обоих режимах — CPU: 0 слоёв; llvmpipe: 28 слоёв, free 21.08 GiB (свежое чтение).

### 4. Отклонения и честные оговорки

- Чекбокс «на машине без GPU поведение прежнее»: эффективное поведение (CPU-инференс, 0 реально оффлоаденных слоёв) не изменилось, но рапорт эвристики стал честным — раньше заглушка печатала «Available: 4.00 GB» и «Full offload possible (28 layers)», которые llama.cpp молча игнорировал (GPU-устройств нет); теперь печатается честный 0. Секция «VRAM Analysis» и весь остальной лог-флоу сохранены.
- Мульти-GPU: эвристика одночисловая по своей природе; берётся первый GPU реестра (= `main_gpu = 0`). При `devices = NULL` llama.cpp раскладывает слои по всем GPU пропорционально free — наша одночисловая оценка это сознательно не моделирует (политика частичного offload без изменений); задокументировано в `select_gpu_device`.
- Если бэкенд не реализует `get_memory` (free = 0) — честные 0 слоёв/CPU, без падений.
- Pre-existing clippy-warning `enum_variant_names` в main.rs:55 (был до изменений, не трогал).

### 5. Указатели тикету 05 (аппаратная приёмка)

На машине с реальным Vulkan GPU измерить/зафиксировать:
1. Строку `• device <name>: type gpu, backend Vulkan, X/Y GiB free/total` и `📊 VRAM Analysis` → сверить free/total с `vulkaninfo`/драйвером (честный детект на железе).
2. Число оффлоаденных слоёв (`offloaded N/M layers`) против расчёта эвристики — полный/частичный offload на реальной VRAM; при желании частичный случай — большая модель или малая VRAM (ограничение через `GGML_VK_VISIBLE_DEVICES`/другую карту).
3. tok/s CPU vs Vulkan (`📊 Generation Statistics → Speed`) на одной модели и пресете — замер ускорения этапа 1.
4. Smoke-запуск ignored-теста на железе: `LLAMA_HELPER_SMOKE_MODEL=... cargo test -p llama-helper -- --ignored --nocapture`.

Коммиты ветки `slv/04-vram-detect`: feat(llama-helper) — честный VRAM-детект; docs — этот тикет. Артефакты проверки: /tmp/opencode/slv04/.
