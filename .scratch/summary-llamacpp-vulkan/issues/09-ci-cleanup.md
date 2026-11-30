# 09: Чистка CI и зависимостей

**What to build:** Workspace и CI избавляются от наследия статической сборки llama.cpp: из манифеста sidecar'а удаляются зависимость llama-cpp-2 и cargo-фичи metal/cuda/vulkan; из CI удаляются hook force-portable-ggml.cmake, верификатор verify-portable-ggml.cjs (вместе с его тестом и шагами вызова), шаги установки Vulkan SDK и workaround с OpenSSL — портабельность по ISA теперь обеспечивают per-ISA CPU-модули апстрима. Релизные и devtest-workflows стейджат рантайм llama.cpp (тикет 02) перед bundling. Проверяется, остались ли в workspace потребители bindgen; если нет — требование libclang снимается из документации по сборке.

**Blocked by:** 05 (PR1 смержен; параллелится с тикетами 06–08).

**Status:** ready-for-agent

- [ ] Workspace не содержит llama-cpp-sys-2; сборка sidecar'а не требует GPU SDK и CMake
- [ ] CI зелёный без шагов Vulkan SDK; verify-portable-ggml и hook удалены вместе со всеми вызовами
- [ ] Релизные и devtest-workflows стейджат рантайм llama.cpp перед bundling
- [ ] Потребители bindgen проверены; требование libclang подтверждено или снято в документации
