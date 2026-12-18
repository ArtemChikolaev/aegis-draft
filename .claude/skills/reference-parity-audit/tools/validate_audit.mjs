#!/usr/bin/env node
import { readFileSync } from "node:fs";

const path = process.argv[2];
if (!path) {
  console.error("usage: validate_audit.mjs <docs/audits/report.md>");
  process.exit(2);
}

const text = readFileSync(path, "utf8");
const required = [
  [/^#\s+.+/m, "title"],
  [/^##\s+Паспорт/m, "Паспорт"],
  [/^##\s+Матрица(?:\s+сравнения)?/m, "Матрица"],
  [/^##\s+Синхронизация/m, "Синхронизация"],
  [/^##\s+Повторная проверка/m, "Повторная проверка"],
];

const failures = required.filter(([pattern]) => !pattern.test(text)).map(([, label]) => `нет раздела ${label}`);
const statuses = ["parity", "intentional-divergence", "defect", "missing", "not-applicable", "unknown"];
const matrix = text.split(/^##\s+Матрица.*$/m)[1]?.split(/^##\s/m)[0] ?? "";
const rows = matrix.split(/\r?\n/).map(line => line.trim())
  .filter(line => line.startsWith("|"))
  .map(line => line.slice(1).replace(/\|$/, "").split(/(?<!\\)\|/).map(cell => cell.trim()));
const usedStatuses = new Set();
const [header, divider, ...entries] = rows;
if (header?.length !== 6 || header[3] !== "Статус" || header[4] !== "Evidence"
    || divider?.length !== 6 || !divider.every(cell => /^:?-{3,}:?$/.test(cell)) || !entries.length) {
  failures.push("нужна заполненная таблица по audit-template.md");
}
for (const [i, cells] of entries.entries()) {
  const status = cells[3]?.replace(/^`([a-z-]+)`$/, "$1");
  if (cells.length !== 6 || !statuses.includes(status) ||
      cells.slice(0, 5).some(cell => !cell || /^(?:[-—…]+|TODO|TBD)$/i.test(cell))) {
    failures.push(`строка ${i + 1}: проверьте наблюдения, статус и Evidence`);
  } else {
    usedStatuses.add(status);
  }
}
if (!/https?:\/\/\S+/.test(text)) failures.push("нет URL/источника референса");
const sync = text.split(/^## +Синхронизация.*$/m)[1]?.split(/^## /m)[0] ?? "";
const decisions = sync.replaceAll("**", "").split(/\r?\n/);
for (const doc of ["PRD", "BACKLOG"]) {
  const field = decisions.find(line => line.startsWith(`- ${doc}`))?.split(":").slice(1).join(":").trim();
  if (!field || /^(?:[-—…]+|TODO|TBD)$/i.test(field)) failures.push(`не указано решение по ${doc}`);
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`❌ ${failure}`);
  process.exit(1);
}

console.log(`✅ структура отчёта: ${path} (${[...usedStatuses].join(", ")})`);
