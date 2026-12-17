import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { pressLineTracking, pressRates } from "../drizzle/schema";
import { getDb } from "./db";

// Suivi de la page Estimation Presse, partagé par tous les postes : le débit de
// la presse par article, et pour chaque ligne du programme journalier (date + N°)
// les arrêts déjà faits et l'heure de début réelle.

export type PressLineTracking = { programDate: string; sequence: number; actualStart: string | null; pauseMinutes: number };
export type PressState = { rates: Record<string, number>; lines: PressLineTracking[] };

// Stockage de secours pour le développement local sans base de données, sur le
// même principe que server/siloDb.ts (fichier distinct sous Vitest).
const fallbackPath = path.resolve(process.cwd(), process.env.VITEST ? ".local-press-store.test.json" : ".local-press-store.json");
type FallbackStore = { rates: Record<string, number>; lines: PressLineTracking[] };

function loadFallbackStore(): FallbackStore {
  if (!existsSync(fallbackPath)) return { rates: {}, lines: [] };
  try {
    const parsed = JSON.parse(readFileSync(fallbackPath, "utf8")) as Partial<FallbackStore>;
    return { rates: parsed.rates ?? {}, lines: parsed.lines ?? [] };
  } catch {
    return { rates: {}, lines: [] };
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
      console.warn("[Database] Stockage de secours de l’estimation presse non persistable :", error);
    }
  }
}

const normalizeArticle = (article: string) => article.trim().toUpperCase();

/** Débits par article, et suivi des lignes des dates demandées (programme du jour et de la veille). */
export async function getPressState(programDates: string[]): Promise<PressState> {
  const db = await getDb();
  if (!db) {
    return { rates: { ...store.rates }, lines: store.lines.filter((line) => programDates.includes(line.programDate)) };
  }
  const [rateRows, lineRows] = await Promise.all([
    db.select().from(pressRates),
    programDates.length ? db.select().from(pressLineTracking).where(inArray(pressLineTracking.programDate, programDates)) : Promise.resolve([]),
  ]);
  return {
    rates: Object.fromEntries(rateRows.map((row) => [row.article, Number(row.ratePerHour)])),
    lines: lineRows.map((row) => ({ programDate: row.programDate, sequence: row.sequence, actualStart: row.actualStart, pauseMinutes: row.pauseMinutes })),
  };
}

/** Débit de la presse pour un article ; null l'efface. */
export async function setPressRate(article: string, ratePerHour: number | null) {
  const code = normalizeArticle(article);
  const db = await getDb();
  if (!db) {
    if (ratePerHour === null) delete store.rates[code];
    else store.rates[code] = ratePerHour;
    persist();
    return { article: code, ratePerHour };
  }
  if (ratePerHour === null) {
    await db.delete(pressRates).where(eq(pressRates.article, code));
  } else {
    await db.insert(pressRates)
      .values({ article: code, ratePerHour: ratePerHour.toFixed(2) })
      .onConflictDoUpdate({ target: pressRates.article, set: { ratePerHour: ratePerHour.toFixed(2), updatedAt: new Date() } });
  }
  return { article: code, ratePerHour };
}

/** Arrêts et heure de début réelle d'une ligne du programme (date + N°). */
export async function setPressLineTracking(tracking: PressLineTracking) {
  const db = await getDb();
  if (!db) {
    const existing = store.lines.find((line) => line.programDate === tracking.programDate && line.sequence === tracking.sequence);
    if (existing) Object.assign(existing, tracking);
    else store.lines.push({ ...tracking });
    persist();
    return tracking;
  }
  await db.insert(pressLineTracking)
    .values(tracking)
    .onConflictDoUpdate({
      target: [pressLineTracking.programDate, pressLineTracking.sequence],
      set: { actualStart: tracking.actualStart, pauseMinutes: tracking.pauseMinutes, updatedAt: new Date() },
    });
  const [saved] = await db.select().from(pressLineTracking)
    .where(and(eq(pressLineTracking.programDate, tracking.programDate), eq(pressLineTracking.sequence, tracking.sequence)));
  return { programDate: saved.programDate, sequence: saved.sequence, actualStart: saved.actualStart, pauseMinutes: saved.pauseMinutes };
}
