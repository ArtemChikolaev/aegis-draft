// Порядок и байты совпадают с pipeline/internal/emit.WriteAll. Манифест в хеш не входит.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const DATA_FILES = [
  "events.json",
  "heroes.json",
  "packs.json",
  "players.json",
  "playerHeroStats.json",
  "careerPlayerHeroStats.json",
  "teammates.json",
  "squadSynergy.json",
  "eventHeroStats.json",
  "teamSuccess.json",
];
export function dataHash(dataDir) {
  const hash = createHash("sha256");
  for (const file of DATA_FILES) {
    hash.update(`${file}\0`);
    hash.update(readFileSync(join(dataDir, file)));
  }
  return `sha256:${hash.digest("hex")}`;
}
