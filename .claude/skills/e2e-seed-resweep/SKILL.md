---
name: e2e-seed-resweep
description: "Если anteRun.spec отклонил предпочтительный сид или не нашёл проходной после смены пула. Не для падений Vitest, селекторов, мобильных флейков или сидов Аркады."
---

# Сиды anteRun

[Спека](../../../web/e2e/anteRun.spec.ts) задаёт PREFERRED и вызывает [выбор сидов](../../../web/scripts/e2e_seed_pick.ts) через tsx из-за JSON-импортов. При предупреждении `[e2e-seeds]` или исчерпании ряда проверь [evaluateE2eSeed](../../../web/scripts/lib/e2e_seeds.ts) на текущем сиде. Если модель принимает сид, а браузер падает, сравни путь теста и модели. Красный web-e2e-real может означать сбой Vitest.

| Режим | Подбор из web |
|---|---|
| camp и cheat | `npm run sim:sweep` |
| scouting | `npm run sim:find-seed -- --scouting` |
| standIn | `npm run sim:find-seed -- --stand-in` |
| item | `npm run sim:find-seed` |

1. Сверь firstAvailableDraft с completeDraft, выбор первой карты нужного вида, все этапы и флаги новой карьеры. Если изменился путь теста, синхронно меняй модель. Для расширения поиска см. MAX_SEED, MAX_FOUND и max у pickE2eSeeds.
2. Найди кандидатов на реальном наборе. Выполни `npm run gen:mock` в web и повтори подбор с `AEGIS_DATA_DIR=.mock-data`. Бери пересечение с запасом по местам. Изменяй PREFERRED, сохраняй силу проверок. Для временного выбора доступны CAMP_SEED и CHEAT_SEED.
3. Реальный прогон — `E2E_PORT=5274 npx playwright test e2e/anteRun.spec.ts --project=chromium`. В отдельной копии web с зависимостями создай mock через `npm run gen:mock -- --out public/data` и проверь оба проекта через `E2E_PORT=5275 npx playwright test e2e/anteRun.spec.ts`. Не задавай AEGIS_DATA_DIR для Playwright. Проверь свободный порт и manifest сервера, иначе reuseExistingServer может подключиться к другому дереву.
4. Уточни нестабильное падение на mobile через `--workers=1` без HMR. При изменении вспомогательного скрипта прогони затронутые режимы напрямую. После порученного push проверь оба web-job по [памятке](../../../docs/ai/deploy.md).
