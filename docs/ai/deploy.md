# Когда данные обновляются, а сайт нет

1. Сравни [манифест Pages](https://artemchikolaev.github.io/aegis-draft/data/manifest.json) с `git show origin/main:web/public/data/manifest.json` после fetch. Смотри dataHash и builtAt. Если хеши совпадают, отдельно проверь бандл и кеш установленной PWA.
2. Найди SHA с данными и [запуск CI](https://github.com/ArtemChikolaev/aegis-draft/actions/workflows/ci.yml) именно для него. [Data refresh](../../.github/workflows/data-refresh.yml) коммитит изменения и сам вызывает workflow_dispatch. Если поменялся только builtAt, бот не создаёт коммит. При отсутствии запуска смотри последний шаг refresh.
3. В [CI](../../.github/workflows/ci.yml) у Pages есть зависимости pipeline, web и antipatterns. При skipped смотри первый упавший шаг и условие main. В web тесты идут на mock. Генератор копирует [настоящий heroes.json](../../web/scripts/gen_mock.mjs), поэтому новый герой может сломать [проверку ручных тегов](../../web/test/heroTags.test.ts) в обоих наборах. Сначала установи конкретный тест по логу.
4. web-e2e-real проверяет и anteRun, и Vitest. Этот job не входит в зависимости Pages. Применяй [подбор сидов](../../.claude/skills/e2e-seed-resweep/SKILL.md) только при подтверждённой проблеме пути anteRun.
5. Если упал сам deploy, проверь `make data-check`, сборку с `VITE_BASE=/aegis-draft/`, загрузку артефакта и deploy-pages. При конфликте повторных артефактов github-pages нужен новый запуск CI. [Выкладка Go-сервера](../../.github/workflows/deploy-server.yml) идёт отдельно.
6. После публикации сверь манифест, открой публичный сайт в чистом контексте и повтори затронутый сценарий. Истёкший монитор оставляет статус неизвестным.

## Локальная проверка

[Конфигурации](../../.claude/launch.json) используют 5273. Если он занят другой сессией в этом дереве, подключись к ней. Учитывай чужой HMR, перепроверяй подозрения в стабильном окружении. Для обычного UI из web используй `npm run dev -- --port 5273 --strictPort`, для Pages — `npm run preview:pages -- --port 5273 --strictPort`.

[Офлайн](../adr/0003-offline-first-pwa.md) проверяй на прод-сборке под нужным путём. После preview старый service worker может отдавать предыдущий HTML. У dev есть [защита](../../web/vite-plugin-sw-killswitch.ts). Две перезагрузки обычно возвращают свежую страницу. Не очищай пользовательские сейвы.
