// Node 24, без npm ci. Запускается в data-refresh до общего коммита с heroes.json.
import { deepStrictEqual } from "node:assert";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { GameplayTag, HeroTags } from "../src/game/heroTags.ts";

type Metadata = { id: number; primary_attr?: unknown; attack_type?: unknown; roles?: unknown };

// Берём только роли с прямым соответствием. Support не гарантирует heal/save,
// Durable не говорит о способностях. Порядок ролей в ответе не влияет на снимок.
const roleTags: [string, GameplayTag][] = [
  ["Carry", "scaling"], ["Disabler", "control"], ["Escape", "mobility"],
  ["Nuker", "burst"], ["Pusher", "push"],
];

function initialTags(meta: Metadata): HeroTags {
  const attr = meta.primary_attr;
  const roles = Array.isArray(meta.roles) ? meta.roles : [];
  return {
    attr: attr === "all" || attr === "universal" ? "universal"
      : attr === "str" || attr === "agi" || attr === "int" ? attr : null,
    range: meta.attack_type === "Melee" ? "melee" : meta.attack_type === "Ranged" ? "ranged" : null,
    lore: [],
    play: roleTags.filter(([role]) => roles.includes(role)).map(([, tag]) => tag),
    auto: true,
    review: true,
  };
}

const web = resolve(import.meta.dirname, "..");
const tagsPath = resolve(web, "src/data/heroTags.v1.json");
const balancePath = resolve(web, "src/game/balance.ts");
const source = process.argv[2];
if (!source) throw new Error("Укажи путь к снимку OpenDota из --hero-meta-out");
const heroes: { id: number }[] = JSON.parse(readFileSync(resolve(web, "public/data/heroes.json"), "utf8"));
const original = readFileSync(tagsPath, "utf8");
const catalog = JSON.parse(original);
const ids = heroes.map(hero => hero.id);
if (new Set(ids).size !== ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
  throw new Error("Некорректные или повторяющиеся ID в heroes.json");
}
ids.sort((a, b) => a - b);
const added = ids.filter(id => !Object.hasOwn(catalog.heroes, id));
if (added.length) {
  // При исчерпании бюджета pipeline только прогревает кэш. Старый датасет остаётся
  // на месте, новых ID нет и служебный файл в таком прогоне не создаётся.
  const metadata: Metadata[] = JSON.parse(readFileSync(source, "utf8"));
  const byId = new Map(metadata.map(hero => [hero.id, hero]));
  const rows = added.map(id => {
    const meta = byId.get(id);
    if (!meta) throw new Error(`Нет героя ${id} в снимке того же прогона OpenDota`);
    const tags = initialTags(meta);
    catalog.heroes[id] = tags;
    return `    "${id}": ${JSON.stringify(tags)}`;
  });
  // Сохраняем ручное выравнивание всех прежних строк. До записи сверяем весь результат.
  const next = original.replace(/\s*}\s*}\s*$/, tail => ",\n" + rows.join(",\n") + tail);
  deepStrictEqual(JSON.parse(next), catalog);

  const balance = readFileSync(balancePath, "utf8");
  const nextBalance = balance.replace(/^export const BALANCE_CONFIG_VERSION = "(b\d+\.\d+\.)(\d+)";$/m,
    (_, prefix, patch) => {
      const version = prefix + (Number(patch) + 1);
      return `// ${version}: первичные теги OpenDota для ID ${added.join(", ")}.\nexport const BALANCE_CONFIG_VERSION = "${version}";`;
    });
  if (nextBalance === balance) throw new Error("Не удалось обновить BALANCE_CONFIG_VERSION");
  writeFileSync(tagsPath, next);
  writeFileSync(balancePath, nextBalance);
}
console.log("Добавлены теги героев:", added.join(", ") || "нет новых ID");
const pending = ids.filter(id => catalog.heroes[id].auto === true);
if (pending.length) {
  const note = `Нужна проверка тегов OpenDota для ID ${pending.join(", ")} (heroTags.v1.json)`;
  console.warn(`::warning::${note}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, note + "\n");
}
