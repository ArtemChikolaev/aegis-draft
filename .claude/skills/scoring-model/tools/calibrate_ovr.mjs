#!/usr/bin/env node
// Калибровка шкалы OVR под референс (скилл scoring-model).
//
// Node 24. Сверяем распределения и восстанавливаем Mid/Spread из z-оценок.
// Верхние оценки состава не учитывают доступность паков и ход турнира.
//
// ЗАПУСК:
//   node calibrate_ovr.mjs [путь/к/packs.json] [--ref URL_или_путь]
// По умолчанию — web/public/data/packs.json и https://322-0.app/data/packs.json.

import { readFileSync } from "node:fs";

import { QUICK_DRAFT_FIELD as field } from "../../../../web/src/game/fieldModel.ts";
import { Rng } from "../../../../web/src/game/rng.ts";

const REF_URL = "https://322-0.app/data/packs.json";

const args = process.argv.slice(2);
const refIdx = args.indexOf("--ref");
const refSource = refIdx >= 0 ? args[refIdx + 1] : REF_URL;
const oursPath = args.find((a, i) => !a.startsWith("--") && (refIdx < 0 || i !== refIdx + 1)) ?? "web/public/data/packs.json";
if (!refSource || refSource.startsWith("--")) throw new Error("--ref требует URL или путь к packs.json");

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
function sd(a) {
  const center = mean(a);
  return Math.sqrt(mean(a.map((x) => (x - center) ** 2)));
}
const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(p * (a.length - 1))];

async function loadPacks(source) {
  if (/^https?:/.test(source)) {
    const res = await fetch(source);
    if (!res.ok) throw new Error(`${source}: HTTP ${res.status}`);
    return res.json();
  }
  return JSON.parse(readFileSync(source, "utf8"));
}

const ovrsOf = (packs) => packs.flatMap((p) => p.players.map((pl) => pl.ovr));
const basesOf = (packs) => packs.map((p) => mean(p.players.map((pl) => pl.ovr)));

function row(label, a) {
  const f = (x) => String(Math.round(x * 10) / 10).padStart(5);
  return `${label.padEnd(22)} min=${f(Math.min(...a))} p50=${f(pct(a, 0.5))} p90=${f(pct(a, 0.9))} max=${f(Math.max(...a))} mean=${f(mean(a))} sd=${f(sd(a))}`;
}

// Сравнение силы с полем Quick Draft. Одна выборка для всех оценок.
const rng = new Rng("calibrate-ovr");
const bots = Array.from({ length: 20000 }, () =>
  Math.round(Math.min(field.max, Math.max(field.min, rng.normal(field.mean, field.sd)))));
const stronger = strength => 100 * bots.filter(ovr => ovr > strength).length / bots.length;

const [ours, ref] = await Promise.all([loadPacks(oursPath), loadPacks(refSource)]);
const ourOvr = ovrsOf(ours);
const refOvr = ovrsOf(ref);
for (const [label, values] of [[oursPath, ourOvr], [refSource, refOvr]]) {
  if (!values.every(Number.isFinite) || !(sd(values) > 0)) throw new Error(`${label}: для калибровки нужен разброс OVR`);
}

console.log(`наши паки: ${ours.length} (${oursPath})`);
console.log(`референс:  ${ref.length} (${refSource})\n`);
console.log(row("НАШ player OVR", ourOvr));
console.log(row("РЕФЕРЕНС player OVR", refOvr));
console.log(row("НАШ team base", basesOf(ours)));
console.log(row("РЕФЕРЕНС team base", basesOf(ref)));

// Наблюдаемый OVR = Mid_cur + z·Spread_cur (z-смешивание, см. rating.probit). Восстанавливаем
// статистику z и решаем под целевое распределение — иначе «константа» = цель, а не поправка.
// CUR_* ОБЯЗАНЫ совпадать с rating.Default(): один раз они протухли (остались 73.8/0.426 из
// аффинной эпохи, когда в конфиге уже стояло 74.1/12.3) — инструмент насчитал Spread=0.458
// вместо 13.1, то есть полную чушь. Расходятся — правь здесь.
const CUR_MID = Number(process.env.CAL_MID ?? 73.8);
const CUR_SPREAD = Number(process.env.CAL_SPREAD ?? 13.1);
const zMean = (mean(ourOvr) - CUR_MID) / CUR_SPREAD;
const zSd = sd(ourOvr) / CUR_SPREAD;
const spread = sd(refOvr) / zSd;
const mid = mean(refOvr) - zMean * spread;
console.log(`
=> КОНСТАНТЫ для rating.Default() (текущие: Mid=${CUR_MID} Spread=${CUR_SPREAD};
   переопределить — CAL_MID/CAL_SPREAD в env):
   CalibrationMid:    ${Math.round(mid * 10) / 10}
   CalibrationSpread: ${Math.round(spread * 10) / 10}
   (z: mean=${Math.round(zMean * 1000) / 1000} sd=${Math.round(zSd * 1000) / 1000} -> цель mean=${Math.round(mean(refOvr) * 10) / 10} sd=${Math.round(sd(refOvr) * 10) / 10})`);

// Разброс ВНУТРИ команды — чем тюнится TeamComponentWeight. У 322-0 OVR игрока на 92%
// определяется командой: их пятёрка укладывается в 2.0, при том что компоненты гуляют на
// 4–6. Если наш разброс OVR заметно выше — вес командного члена мал, и на выигравшем
// турнир составе снова выйдет 96 у одного и 71 у другого.
const withinSpread = (packs, field) =>
  mean(packs.map((p) => sd(p.players.map((pl) => pl[field]))));
console.log(`
Разброс ВНУТРИ команды (цель — как у 322-0; тюнится TeamComponentWeight):`);
console.log(`  ${"поле".padEnd(13)} ${"наш".padStart(5)} ${"322-0".padStart(6)}`);
for (const field of ["ovr", "impact", "economy", "reliability"]) {
  const a = withinSpread(ours, field);
  const b = withinSpread(ref, field);
  const flag = field === "ovr" && a > b * 1.4 ? "  ⚠️ командный член слаб" : "";
  console.log(`  ${field.padEnd(13)} ${a.toFixed(1).padStart(5)} ${b.toFixed(1).padStart(6)}${flag}`);
}
// Доля «командного» в дисперсии OVR игрока: 1 − внутрикомандная / общая.
const teamShare = (packs) => {
  const all = packs.flatMap((p) => p.players.map((pl) => pl.ovr));
  const within = mean(packs.map((p) => sd(p.players.map((pl) => pl.ovr)) ** 2));
  return 100 * (1 - within / sd(all) ** 2);
};
console.log(`  доля команды в OVR: наш ${teamShare(ours).toFixed(0)}%  vs 322-0 ${teamShare(ref).toFixed(0)}%`);

console.log(`
Куда попадает драфт (Base + ~8 за synergy/chemistry) в поле Quick Draft (mean=${field.mean}, sd=${field.sd}):`);
const bases = basesOf(ours);
for (const [label, p] of [["средний пак", 0.5], ["хороший (p90)", 0.9], ["отличный (p99)", 0.99], ["лучший пак", 1]]) {
  const base = pct(bases, p);
  console.log(`  ${label.padEnd(16)} base=${(Math.round(base * 10) / 10).toString().padStart(5)} -> OVR ${(Math.round((base + 8) * 10) / 10).toString().padStart(5)} -> сильнее этого состава: ${stronger(base + 8).toFixed(1)}% ботов`);
}

// Теоретическая оценка без проверки совместимости пиков и повторяющихся accountId.
function cherryPick(packs) {
  const byRole = {};
  for (const p of packs) for (const pl of p.players) (byRole[pl.role] ??= []).push(pl.ovr);
  for (const r of Object.keys(byRole)) byRole[r].sort((a, b) => b - a);
  const five = [byRole.safelane?.[0], byRole.mid?.[0], byRole.offlane?.[0], byRole.support?.[0], byRole.support?.[1]];
  return five.some((x) => x == null) ? null : { five, base: mean(five) };
}
const ourTop = cherryPick(ours);
const refTop = cherryPick(ref);
console.log(`
Верхняя оценка Base по ролям во всём пуле (без ограничений драфта, условный бонус +9):`);
for (const [label, t] of [["НАШ", ourTop], ["322-0", refTop]]) {
  if (!t) continue;
  console.log(`  ${label.padEnd(6)} ${t.five.join("/")} -> base ${(Math.round(t.base * 10) / 10).toString().padStart(5)} -> Team OVR ~${Math.round((t.base + 9) * 10) / 10}`);
}
