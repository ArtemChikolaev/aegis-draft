# Работа в Aegis Draft

[Границы проекта](../../CLAUDE.md) · [Диагностика публикации](deploy.md) · [Поддержка harness](PRINCIPLES.md)

| Задача | Процедура |
|---|---|
| Схемы, форматы, манифест, хеш файлов | [data-contract](../../.claude/skills/data-contract/SKILL.md) |
| Получение матчей, API, кэш и возобновление | [external-data-etl](../../.claude/skills/external-data-etl/SKILL.md) |
| OVR, назначение героев, Chemistry, Mixed | [scoring-model](../../.claude/skills/scoring-model/SKILL.md) |
| HTTP, комнаты, WebSocket, Postgres | [backend-architecture](../../.claude/skills/backend-architecture/SKILL.md) |
| UI, темы, i18n, [движение и звук](../../.claude/skills/frontend-architecture/references/motion.md) | [frontend-architecture](../../.claude/skills/frontend-architecture/SKILL.md) |
| Режимы, переходы, сохранения, награды | [game-state-architecture](../../.claude/skills/game-state-architecture/SKILL.md) |
| Бой, бот, баланс и реплей Аркады | [arcade-simulation](../../.claude/skills/arcade-simulation/SKILL.md) |
| Спрайты, слои, формы и косметика | [arcade-assets](../../.claude/skills/arcade-assets/SKILL.md) |
| Сценарий anteRun не проходит на выбранном сиде | [e2e-seed-resweep](../../.claude/skills/e2e-seed-resweep/SKILL.md) |
| Сравнение игры с референсом, разбор отличий | [reference-parity-audit](../../.claude/skills/reference-parity-audit/SKILL.md) |

## Проверки по изменению

| Область | Команды |
|---|---|
| Инструкции, скиллы и инструменты | В корне `make ai-check`. Для документации без изменения кода сборка игры не нужна. |
| Код и инструменты | В корне `make ai-review`, затем `git diff --check`. Сканер проверяет рабочее дерево, включая новые неигнорируемые файлы. Предупреждения разбирай отдельно. |
| Go | В каждом изменённом модуле `gofmt -l .` (пусто), `go vet ./...`, `go build ./...`, `go test ./...`. Интеграционным тестам store нужен тестовый Postgres. |
| TypeScript | В web `npm run typecheck` и `npm run test -- test/имя.test.ts`. Скрипты вне tsconfig проверяй запуском. |
| Игровая логика | В web `npm run validate:data && npm run test`. Для данных и golden также `npm run test:mock` (пишет в .mock-data). Обновлять эталоны только при обоснованном изменении результата. |
| UI, сборка | В web `npm run build` и живой сценарий. Для e2e `E2E_PORT=5274 npm run test:e2e -- e2e/имя.spec.ts`. Для офлайна `npm run test:e2e:offline`. |
| Статические данные и публикация | В корне `make data-check`. Для mock из web используй `npm run gen:mock`, затем из корня `node .claude/skills/data-contract/tools/validate_data.mjs web/.mock-data`. |

Полный браузерный CI использует собственную копию web. Для тестов на mock в браузере нужна такая же изоляция. Переменная `AEGIS_DATA_DIR` меняет чтение тестовых данных в Node, но не файлы, которые отдаёт Vite.
