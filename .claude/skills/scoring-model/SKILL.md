---
name: scoring-model
description: "Для расчёта OVR, Hero Synergy, Chemistry, назначения героев и Mixed Draft. Для боевого баланса Аркады используй arcade-simulation."
---

# Как считается состав

Различай действующий расчёт и цели [PRD §5](../../../docs/PRD.md). Итог в [score.ts](../../../web/src/game/score.ts) — Base + Hero Synergy + Chemistry.

## Откуда берутся числа

- Event OVR вычисляет [rating](../../../pipeline/internal/rating/rating.go) с раздельными когортами события и роли. Сглаживание и минимальные выборки защищают рейтинги от единичных побед. Peak остаётся планом. [BuildPlayers](../../../pipeline/internal/domain/players.go) не заполняет это поле.
- Mixed использует [BuildTeamSuccess](../../../pipeline/internal/domain/teamsuccess.go) после фильтрации матчей. Сейчас это сглаженный винрейт с весом тира. Призовые и места из Liquipedia отложены. [teamSuccess.ts](../../../web/src/game/teamSuccess.ts) нормализует результат внутри окна и учитывает форму игрока. Для valve_legacy нужен свой пул. В Mixed пять разных команд и два взаимозаменяемых support.
- Обычно heroStatsForAssignment и heroStatsForDisplay берут careerPlayerHeroStats с резервом playerHeroStats. Следи за подменой данных для конкретного режима. [bestAssignment](../../../web/src/game/assign.ts) ищет оптимум динамическим программированием по битовой маске. Для назначения первичны игры, затем сглаженный winrate. Бонус отдельно суммирует вклад пар игрок–герой с насыщением. Сохраняй сигнатурные подстановки и фиксированные назначения.
- Chemistry учитывает только уникальные пары по совместным pro-играм, с насыщением и общим потолком. Не прибавляй поверх них группы 3–5 из squadSynergy.

## Версии и проверка

Формула, веса или окно рейтинга меняют rating.ModelVersion в Go и manifest при следующей выгрузке. У условий предметов и ручных тегов Roguelite Run своя [версия баланса](../../../web/src/game/balance.ts). Для воспроизводимых вычислений используй [dmath](../../../web/src/game/dmath.ts).

В web проверь `npm run test -- test/assign.test.ts test/score.test.ts test/mixedTeamSuccess.test.ts`, затем прогоны по [матрице](../../../docs/ai/INDEX.md). При изменении шкалы сверяй [калибратор](tools/calibrate_ovr.mjs) с фактическими CalibrationMid и CalibrationSpread выгрузки. Параметры можно передать через CAL_MID и CAL_SPREAD. Для автономной сверки передай `--ref <файл паков>`. Доля более сильных ботов показывает распределение силы, итог турнира проверяется симуляцией.
