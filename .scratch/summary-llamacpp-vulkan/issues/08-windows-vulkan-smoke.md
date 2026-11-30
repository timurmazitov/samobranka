# 08: Windows Vulkan — артефакт и смоук

**What to build:** Windows впервые получает GPU-саммаризацию: devtest-сборка Windows со стейджнутым рантаймом llama.cpp (модули плоско рядом с бинарём sidecar'а, как audiocpp.dll). Ручной смоук на Windows-машине с Vulkan GPU: генерация саммари на GPU (заметное ускорение против CPU), фолбэк-toast при отключённом/отсутствующем Vulkan. Если Windows-железо недоступно — в PR2 фиксируется честная пометка «собрано, на железе не прогонялось» (по guardrails репо). Требования рантайма (vulkan-1.dll от драйвера, VC++ Redistributable) документируются.

**Blocked by:** 07 (Фолбэк и toast — смоук проверяет обе истории).

**Status:** ready-for-agent

- [ ] Windows devtest-артефакт содержит рантайм (ggml-vulkan + CPU-модули) рядом с sidecar'ом
- [ ] Результаты смоука (GPU-генерация, фолбэк-toast) зафиксированы либо проставлена untested-пометка
- [ ] Требования vulkan-1.dll / VC++ Redistributable отражены в документации
