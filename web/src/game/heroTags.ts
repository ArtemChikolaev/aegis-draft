// Теги героев (R8.1) — словарь свойств для предметов, тактик и синергий.
// Первый снимок нового ID добавляет scripts/sync_hero_tags.ts. Дальше только ручная правка.
//
// Соблазн пересчитывать теги из патча или из матчей велик, но он ломает
// главное свойство забега: воспроизводимость. Обновление датасета меняло бы смысл уже выданных
// карточек, и старый seed перестал бы описывать ту же игру — понятная сборка «пять dark-героев»
// внезапно рассыпалась бы. Поэтому теги — ЗАМОРОЖЕННЫЙ снимок, живущий рядом с кодом и
// версионируемый вместе с `BALANCE_CONFIG_VERSION` (отдельный `heroTagsVersion` намеренно не
// заводим: вторая версия рядом — вторая точка рассинхрона).
//
// Следствие, которое надо принять сознательно: объективный слой (атрибут, дальность) — снимок, а
// не зеркало живой Dota. Valve меняла атрибуты героев не раз (в частности реворк Universal), и наш
// файл может расходиться с текущим патчем. Для игровой логики это нормально: нам нужна стабильная
// однозначная классификация, а не синхронность с ежемесячными правками.
//
// `heroes.json` и `schema/` этим файлом НЕ затрагиваются: теги — игровой конфиг, а не данные ETL.
import raw from "../data/heroTags.v1.json";

/** Основной атрибут. `universal` — соответствующий класс Dota. */
export const HERO_ATTRS = ["str", "agi", "int", "universal"] as const;
export type HeroAttr = (typeof HERO_ATTRS)[number];

export const HERO_RANGES = ["melee", "ranged"] as const;
export type HeroRange = (typeof HERO_RANGES)[number];

/**
 * Lore-теги: «кто это по миру Dota». Критерий — принадлежность существа/фракции по официальному
 * описанию героя, а не по визуалу способностей.
 *
 * - `dark` — служит силам тьмы/скверны, питается страхом или разложением;
 * - `light` — служит силам света/порядка, целитель или защитник по лору;
 * - `demon` — демон или житель Ада (Foulfell и родственные планы);
 * - `undead` — мёртвый, но действующий: скелет, лич, призрак, зомби;
 * - `spirit` — воплощение стихии или духа без телесного происхождения;
 * - `dragon` — дракон либо носитель драконьей крови/формы;
 * - `celestial` — древнее космическое существо, титан, божество;
 * - `void` — связан с Тьмой Вне Мира, временем или разрывами реальности;
 * - `nature` — друид, страж леса, растение;
 * - `beast` — зверь или зверолюд, действующий по животной природе;
 * - `mechanical` — конструкт, механизм или носитель машинного тела;
 * - `mortal` — смертный (человек, эльф и т.п.) без сверхъестественной природы и фракции.
 *   Закрывает пробел R12.7: 19 героев вроде Lina/Riki/Sven не имели ни одного lore-тега и были
 *   невидимы для lore-оси целиком. Натягивать на них demon/beast значило бы врать таксономией —
 *   у каждого героя после ручной разметки есть хотя бы один lore-тег.
 */
export const LORE_TAGS = [
  "dark", "light", "demon", "undead", "spirit", "dragon",
  "celestial", "void", "nature", "beast", "mechanical", "mortal",
] as const;
export type LoreTag = (typeof LORE_TAGS)[number];

/**
 * Gameplay-теги: «что герой делает в игре». Критерий — наличие способности, ради которой героя
 * берут именно для этой роли. Тег ставится, только если ответ «да» на вопрос из критерия.
 *
 * - `summon` — создаёт независимые управляемые/атакующие юниты;
 * - `illusion` — создаёт иллюзии себя;
 * - `control` — имеет надёжный дизейбл (стан/оглушение/подвешивание) как основной инструмент;
 * - `global` — влияет на карту вне зоны своего присутствия;
 * - `save` — способен вытащить союзника из смертельной ситуации (неуязвимость, дисперсия, рывок);
 * - `heal` — восстанавливает здоровье союзникам;
 * - `push` — ускоряет снос строений сверх обычной атаки;
 * - `burst` — убивает цель коротким окном магического/физического урона;
 * - `mobility` — имеет блинк/рывок/высокую скорость как часть кита;
 * - `stealth` — уходит в невидимость или скрывает союзников;
 * - `scaling` — заметно сильнее в late-game, чем в early (кэрри-профиль);
 * - `teamfight` — имеет AoE-ультимейт, разворачивающий командный бой;
 * - `pickoff` — специализируется на убийстве одиночной цели вне боя.
 */
export const GAMEPLAY_TAGS = [
  "summon", "illusion", "control", "global", "save", "heal", "push",
  "burst", "mobility", "stealth", "scaling", "teamfight", "pickoff",
] as const;
export type GameplayTag = (typeof GAMEPLAY_TAGS)[number];

export type HeroTag = LoreTag | GameplayTag;

export type HeroTags = {
  lore: readonly LoreTag[];
  play: readonly GameplayTag[];
  /** Помечен для ревью человеком: классификация спорна либо герой новый и слабо знаком.
   *  Существование флага — требование R8.1: спорные назначения не должны выглядеть как факт. */
  review?: boolean;
} & (
  | { auto?: false; attr: HeroAttr; range: HeroRange }
  // OpenDota не сообщает лор. Неизвестные свойства не участвуют в бонусах.
  | { auto: true; review: true; attr: HeroAttr | null; range: HeroRange | null }
);

/** Версия файла тегов. Входит в игровой контракт через `BALANCE_CONFIG_VERSION`. */
export const HERO_TAGS_VERSION = raw.version;

const TAGS_BY_HERO: Map<number, HeroTags> = new Map(
  Object.entries(raw.heroes).map(([id, entry]) => [Number(id), entry as HeroTags]),
);

/** Теги героя; `null` — героя нет в курируемом файле (например добавлен новым патчем). */
export function heroTags(heroId: number): HeroTags | null {
  return TAGS_BY_HERO.get(heroId) ?? null;
}

/** Все id, для которых теги курированы. */
export function taggedHeroIds(): number[] {
  return [...TAGS_BY_HERO.keys()].sort((a, b) => a - b);
}

/** Есть ли у героя этот тег (lore или gameplay). */
export function hasTag(heroId: number, tag: HeroTag): boolean {
  const tags = TAGS_BY_HERO.get(heroId);
  if (!tags) return false;
  return (tags.lore as readonly string[]).includes(tag)
    || (tags.play as readonly string[]).includes(tag);
}

/** Сколько героев набора несут этот тег. Основа условий предметов вида «за каждого dark-героя». */
export function countTag(heroIds: readonly number[], tag: HeroTag): number {
  return heroIds.filter((heroId) => hasTag(heroId, tag)).length;
}

/** Сколько РАЗНЫХ gameplay-тегов покрыто набором. Основа условий вида «пять разных ролей». */
export function distinctGameplayTags(heroIds: readonly number[]): number {
  const seen = new Set<GameplayTag>();
  for (const heroId of heroIds) {
    for (const tag of TAGS_BY_HERO.get(heroId)?.play ?? []) seen.add(tag);
  }
  return seen.size;
}

/** Сколько героев набора имеют этот атрибут. */
export function countAttr(heroIds: readonly number[], attr: HeroAttr): number {
  return heroIds.filter((heroId) => TAGS_BY_HERO.get(heroId)?.attr === attr).length;
}

export interface TagValidationIssue {
  heroId: number;
  problem: string;
}

/** Словари закрыты и для импорта. Пропуски допустимы только до ручной разметки. */
export function validateHeroTags(
  knownHeroIds: readonly number[],
  entries: ReadonlyMap<number, HeroTags> = TAGS_BY_HERO,
): TagValidationIssue[] {
  const issues: TagValidationIssue[] = [];
  const known = new Set(knownHeroIds);

  for (const heroId of knownHeroIds) {
    const tags = entries.get(heroId);
    if (!tags) {
      issues.push({ heroId, problem: "нет записи в heroTags.v1.json" });
      continue;
    }
    const pending = tags.auto === true && tags.review === true;
    if (tags.auto === true && !pending) {
      issues.push({ heroId, problem: "для авторазметки обязателен review" });
    }
    if (!(pending && tags.attr === null) && !HERO_ATTRS.some(attr => attr === tags.attr)) {
      issues.push({ heroId, problem: `неизвестный атрибут "${tags.attr}"` });
    }
    if (!(pending && tags.range === null) && !HERO_RANGES.some(range => range === tags.range)) {
      issues.push({ heroId, problem: `неизвестная дальность "${tags.range}"` });
    }
    for (const tag of tags.lore) {
      if (!(LORE_TAGS as readonly string[]).includes(tag)) {
        issues.push({ heroId, problem: `неизвестный lore-тег "${tag}"` });
      }
    }
    for (const tag of tags.play) {
      if (!(GAMEPLAY_TAGS as readonly string[]).includes(tag)) {
        issues.push({ heroId, problem: `неизвестный gameplay-тег "${tag}"` });
      }
    }
    if (new Set(tags.lore).size !== tags.lore.length) {
      issues.push({ heroId, problem: "дубликат в lore-тегах" });
    }
    if (new Set(tags.play).size !== tags.play.length) {
      issues.push({ heroId, problem: "дубликат в gameplay-тегах" });
    }
    if (!pending && tags.play.length === 0) {
      issues.push({ heroId, problem: "ни одного gameplay-тега" });
    }
    if (pending && tags.lore.length > 0) {
      issues.push({ heroId, problem: "после ручной разметки лора сними auto" });
    } else if (!pending && tags.lore.length === 0) {
      issues.push({ heroId, problem: "ни одного lore-тега (смертному положен mortal)" });
    }
  }

  for (const heroId of entries.keys()) {
    if (!known.has(heroId)) {
      issues.push({ heroId, problem: "герой есть в тегах, но отсутствует в heroes.json" });
    }
  }

  return issues;
}

/** Герои, чья классификация помечена как спорная. Отдельный список нужен, чтобы «на ревью» не
 *  растворялось в файле и было видно в отчёте. */
export function heroesNeedingReview(): number[] {
  return taggedHeroIds().filter((heroId) => TAGS_BY_HERO.get(heroId)?.review);
}
