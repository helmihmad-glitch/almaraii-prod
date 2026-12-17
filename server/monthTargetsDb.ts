import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { productionMonthTargets } from "../drizzle/schema";
import { getDb } from "./db";

// Objectif mensuel de production (accueil, rapport PDF du jour), partagé par tous
// les postes : un objectif en tonnes par mois « AAAA-MM ».

// Stockage de secours pour le développement local sans base de données, sur le
// même principe que server/siloDb.ts (fichier distinct sous Vitest).
const fallbackPath = path.resolve(process.cwd(), process.env.VITEST ? ".local-targets-store.test.json" : ".local-targets-store.json");

function loadFallbackStore(): Record<string, number> {
  if (!existsSync(fallbackPath)) return {};
  try {
    return JSON.parse(readFileSync(fallbackPath, "utf8")) as Record<string, number>;
  } catch {
    return {};
  }
}

const store = loadFallbackStore();
let persistenceWarned = false;

function persist() {
  try {
    mkdirSync(path.dirname(fallbackPath), { recursive: true });
    writeFileSync(fallbackPath, JSON.stringify(store, null, 2), "utf8");
  } catch (error) {
    if (!persistenceWarned) {
      persistenceWarned = true;
      console.warn("[Database] Stockage de secours des objectifs mensuels non persistable :", error);
    }
  }
}

/** Objectifs enregistrés, par mois « AAAA-MM ». */
export async function listMonthTargets(): Promise<Record<string, number>> {
  const db = await getDb();
  if (!db) return { ...store };
  const rows = await db.select().from(productionMonthTargets);
  return Object.fromEntries(rows.map((row) => [row.month, Number(row.targetTons)]));
}

export async function setMonthTarget(month: string, targetTons: number) {
  const db = await getDb();
  if (!db) {
    store[month] = targetTons;
    persist();
    return { month, targetTons };
  }
  await db.insert(productionMonthTargets)
    .values({ month, targetTons: targetTons.toFixed(2) })
    .onConflictDoUpdate({ target: productionMonthTargets.month, set: { targetTons: targetTons.toFixed(2), updatedAt: new Date() } });
  return { month, targetTons };
}
