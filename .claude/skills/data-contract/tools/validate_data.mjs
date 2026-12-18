#!/usr/bin/env node
// Подмножество draft-07, которое использует проект. Запускается и Go-пайплайном без npm ci.
// node validate_data.mjs [dataDir] [--production]
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual as deepEqual } from "node:util";
import { DATA_FILES, dataHash } from "../../../../web/scripts/lib/data_hash.mjs";

const repo = resolve(import.meta.dirname, "../../../..");
const schemaDir = join(repo, "schema");
const args = process.argv.slice(2);
const production = args.includes("--production");
const paths = args.filter(arg => arg !== "--production");
if (paths.length > 1 || paths[0]?.startsWith("--")) throw new Error("validate_data.mjs [dataDir] [--production]");
const dataDir = paths.length ? resolve(paths[0]) : join(repo, "web/public/data");
const files = ["manifest.json", ...DATA_FILES];
const nonEmptyInProduction = new Set(["events.json", "heroes.json", "players.json", "packs.json"]);

// Проверяем схему даже для необязательных полей, которых нет в текущей выборке.
const supported = new Set([
  "$schema", "$id", "title", "description", "definitions", "$ref", "type", "required",
  "properties", "additionalProperties", "propertyNames", "items", "minItems", "maxItems",
  "uniqueItems", "minimum", "maximum", "enum", "const", "format", "pattern",
]);

function checkSchema(schema, path, root = schema) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return err(`${path}: ожидался объект схемы`);
  for (const [key, value] of Object.entries(schema)) {
    if (!supported.has(key)) err(`${path}: неподдерживаемый ключ ${key}`);
    if (key === "type" && !["array", "object", "integer", "number", "string", "boolean", "null"].includes(value)) {
      err(`${path}: неизвестный type ${value}`);
    }
    if (key === "$ref" && !resolveRef(root, value)) err(`${path}: не найден $ref ${value}`);
    if (key === "format" && !["date", "date-time", "uri"].includes(value)) err(`${path}: неизвестный format ${value}`);
    if (key === "properties" || key === "definitions") {
      for (const [name, child] of Object.entries(value)) checkSchema(child, `${path}.${name}`, root);
    } else if (["items", "propertyNames"].includes(key) || (key === "additionalProperties" && typeof value !== "boolean")) {
      checkSchema(value, `${path}.${key}`, root);
    }
  }
}

let errors = 0;
const err = (m) => { console.error("  ❌ " + m); errors++; };
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

if (!existsSync(dataDir)) {
  console.error(`Нет каталога данных: ${dataDir}\n(данные генерирует пайплайн — сначала собери их)`);
  process.exit(1);
}

for (const schema of readdirSync(schemaDir).filter(name => name.endsWith(".schema.json"))) {
  if (!files.includes(schema.replace(".schema.json", ".json"))) err(`Нет файла в списке датасета для ${schema}`);
}
let manifest;
for (const dataFile of files) {
  const schemaFile = dataFile.replace(".json", ".schema.json");
  const dPath = join(dataDir, dataFile);
  const sPath = join(schemaDir, schemaFile);
  if (!existsSync(dPath)) {
    err(`нет файла ${dataFile}`);
    continue;
  }
  console.log(`• ${dataFile}`);
  let data, schema;
  try { data = readJson(dPath); } catch (e) { err(`не парсится: ${e.message}`); continue; }
  try { schema = readJson(sPath); } catch (e) { err(`схема не парсится: ${e.message}`); continue; }

  if (dataFile === "manifest.json") manifest = data;
  const before = errors;
  checkSchema(schema, schemaFile);
  if (errors !== before) continue;
  validate(data, schema, schema, dataFile, err);
  if (production && nonEmptyInProduction.has(dataFile) && data && !Object.keys(data).length) {
    err(`${dataFile}: пустой набор для публикации`);
  }
}

if (production && typeof manifest?.ratingModelVersion === "string") {
  const version = manifest.ratingModelVersion.trim();
  if (!version || /^mock/i.test(version)) err("пустая версия или mock запрещены для публикации");
}
if (!errors && manifest.dataHash !== dataHash(dataDir)) err("manifest.dataHash не совпадает с файлами данных");

console.log(errors === 0 ? "\n✅ JSON Schema validation пройдена" : `\n❌ проблем: ${errors}`);
process.exit(errors === 0 ? 0 : 1);

function validate(value, schema, root, path, report) {
  if (schema.$ref) {
    const target = resolveRef(root, schema.$ref);
    if (!target) return report(`${path}: не найден $ref ${schema.$ref}`);
    return validate(value, target, root, path, report);
  }

  if (schema.type && !matchesType(value, schema.type)) {
    report(`${path}: ожидался type=${schema.type}, получен ${describeType(value)}`);
    return;
  }
  if ("const" in schema && !deepEqual(value, schema.const)) report(`${path}: значение не равно const ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some((candidate) => deepEqual(value, candidate))) {
    report(`${path}: значение ${JSON.stringify(value)} не входит в enum`);
  }

  if (typeof value === "number") {
    if (schema.minimum != null && value < schema.minimum) report(`${path}: ${value} < minimum ${schema.minimum}`);
    if (schema.maximum != null && value > schema.maximum) report(`${path}: ${value} > maximum ${schema.maximum}`);
  }
  if (typeof value === "string" && schema.pattern && !new RegExp(schema.pattern, "u").test(value)) {
    report(`${path}: не соответствует pattern ${schema.pattern}`);
  }
  if (typeof value === "string" && schema.format && !validFormat(value, schema.format)) {
    report(`${path}: строка ${JSON.stringify(value)} не соответствует format=${schema.format}`);
  }

  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) report(`${path}: items=${value.length} < minItems ${schema.minItems}`);
    if (schema.maxItems != null && value.length > schema.maxItems) report(`${path}: items=${value.length} > maxItems ${schema.maxItems}`);
    if (schema.uniqueItems && value.some((entry, i) => value.slice(0, i).some(other => deepEqual(entry, other)))) {
      report(`${path}: повтор элемента (uniqueItems)`);
    }
    if (schema.items) value.forEach((item, index) => validate(item, schema.items, root, `${path}[${index}]`, report));
    return;
  }

  if (value !== null && typeof value === "object") {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) report(`${path}: нет required поля ${JSON.stringify(key)}`);
    }
    const properties = schema.properties ?? {};
    for (const [key, child] of Object.entries(value)) {
      if (key === "steamId") report(`${path}: встречается "steamId" — контракт требует единый accountId`);
      if (schema.propertyNames) validate(key, schema.propertyNames, root, `${path}{propertyName:${key}}`, report);
      if (Object.hasOwn(properties, key)) {
        validate(child, properties[key], root, `${path}.${key}`, report);
      } else if (schema.additionalProperties === false) {
        report(`${path}: неизвестное поле ${JSON.stringify(key)} (additionalProperties=false)`);
      } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        validate(child, schema.additionalProperties, root, `${path}.${key}`, report);
      }
    }
  }
}

function resolveRef(root, ref) {
  if (!ref.startsWith("#/")) return null;
  return ref.slice(2).split("/").reduce((node, token) => node?.[token.replace(/~1/g, "/").replace(/~0/g, "~")], root);
}

function matchesType(value, type) {
  if (type === "array") return Array.isArray(value);
  if (type === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
  if (type === "integer") return Number.isInteger(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "string") return typeof value === "string";
  if (type === "boolean") return typeof value === "boolean";
  if (type === "null") return value === null;
  throw new Error(`Неподдерживаемый тип ${type}`);
}

function describeType(value) {
  if (Array.isArray(value)) return "array";
  if (value === null) return "null";
  if (Number.isInteger(value)) return "integer";
  return typeof value;
}

function validFormat(value, format) {
  if (format === "uri") return !/\s/.test(value) && URL.canParse(value);
  const day = value.slice(0, 10);
  const timestamp = Date.parse(day + "T00:00:00Z");
  if (Number.isNaN(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== day) return false;
  if (format === "date") return value === day;
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i.test(value)
    && !Number.isNaN(Date.parse(value));
}
