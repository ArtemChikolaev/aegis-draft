import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { validateHeroTags } from "../src/game/heroTags.ts";

// Гоняем тот же CLI, что и data-refresh, без записи в исходники или реальный датасет.
let root: string;
const path = (name: string) => join(root, name);
const tags = "src/data/heroTags.v1.json";
const balance = "src/game/balance.ts";
const script = "scripts/sync_hero_tags.ts";
const read = (file: string) => readFileSync(path(file), "utf8");
const write = (file: string, value: unknown) => writeFileSync(path(file), JSON.stringify(value));
const run = () => execFileSync(process.execPath, [path(script), path("meta.json")], {
  cwd: root, env: { ...process.env, GITHUB_STEP_SUMMARY: path("summary") }, stdio: "pipe",
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hero-tags-"));
  for (const dir of ["src/data", "src/game", "scripts", "public/data"]) mkdirSync(path(dir), { recursive: true });
  copyFileSync(script, path(script));
  copyFileSync(tags, path(tags));
  copyFileSync(balance, path(balance));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("прогрев кэша без новой выгрузки не требует файла метаданных и не меняет баланс", () => {
  const before = read(tags);
  const version = read(balance);
  write("public/data/heroes.json", Object.keys(JSON.parse(before).heroes).map(id => ({ id: Number(id) })));
  run();
  expect(read(tags)).toBe(before);
  expect(read(balance)).toBe(version);
});

it("добавляет новые ID один раз, сохраняет старые записи и поднимает версию один раз за партию", () => {
  const original = JSON.parse(read(tags)).heroes;
  const ids = Object.keys(original).map(Number);
  const first = Math.max(...ids) + 1;
  const second = first + 1;
  write("public/data/heroes.json", [...ids, second, first].map(id => ({ id })));
  write("meta.json", [
    { id: 1, primary_attr: "str", attack_type: "Ranged" },
    { id: first, primary_attr: "all", attack_type: "Ranged", roles: ["Escape", "Disabler", "Escape"] },
    { id: second, primary_attr: "future", roles: ["Support"] },
    { id: second + 1, roles: ["Pusher"] },
  ]);
  const previous = read(balance).match(/BALANCE_CONFIG_VERSION = "(b\d+\.\d+\.)(\d+)"/)!;
  run();
  const frozen = read(tags);
  const version = read(balance);
  const heroes = JSON.parse(frozen).heroes;
  expect(heroes).toEqual({
    ...original,
    [first]: { attr: "universal", range: "ranged", play: ["control", "mobility"], lore: [], auto: true, review: true },
    [second]: { attr: null, range: null, play: [], lore: [], auto: true, review: true },
  });
  const all = [...ids, first, second];
  expect(validateHeroTags(all, new Map(all.map(id => [id, heroes[id]])))).toEqual([]);
  expect(version).toContain(`BALANCE_CONFIG_VERSION = "${previous[1]}${Number(previous[2]) + 1}"`);
  expect(read("summary")).toContain(`${first}, ${second}`);
  write("meta.json", [{ id: first, primary_attr: "int", roles: ["Carry"] }]);
  run();
  expect(read(tags)).toBe(frozen);
  expect(read(balance)).toBe(version);
});

it("не записывает половину изменений, если версия баланса не читается", () => {
  const before = read(tags);
  write("public/data/heroes.json", [{ id: 999999 }]);
  write("meta.json", [{ id: 999999 }]);
  writeFileSync(path(balance), "");
  expect(run).toThrow(/BALANCE_CONFIG_VERSION/);
  expect(read(tags)).toBe(before);
});
