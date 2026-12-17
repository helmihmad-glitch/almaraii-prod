// Estimation en direct de la production de la presse (page « Estimation Presse ») :
// à partir de l'heure de démarrage, du débit de la presse et des arrêts déjà
// faits, ce qui a été produit à l'instant, ce qu'il reste, et l'heure de fin
// réelle comparée à l'heure de fin prévue au programme.
//
// Exemple de référence (fiche « Suivi Production en Direct ») : CG3, 200 T à
// 8 T/h, démarrage 06:45, 60 min d'arrêts, fin prévue 00:30, il est 09:50:45
// → 16,8 T produites (8,4 %), 183,2 T restantes, 22h 54min de production,
// fin estimée 08:45 le lendemain, 11,94 T/h nécessaires pour finir à 00:30.

export type PressEstimateInput = {
  targetTons: number;
  ratePerHour: number;
  /** Heure de démarrage « HH:MM ». */
  start: string;
  /** Heure de fin prévue « HH:MM », ou vide. */
  plannedEnd: string;
  /** Arrêts et pauses déjà faits depuis le démarrage. */
  pauseMinutes: number;
  now: Date;
};

export type PressEstimateStatus = "incomplete" | "not-started" | "running" | "on-time" | "late" | "done";

export type PressEstimate = {
  status: PressEstimateStatus;
  startAt: Date | null;
  plannedEndAt: Date | null;
  producedTons: number;
  /** De 0 à 1. */
  progress: number;
  remainingTons: number;
  elapsedNetMinutes: number;
  remainingMinutes: number;
  /** Heure de fin estimée au débit saisi (ou heure à laquelle l'objectif a été atteint). */
  estimatedEndAt: Date | null;
  /** Débit qu'il fallait sur toute la plage début → fin prévue, arrêts déduits. */
  requiredRateForPlannedEnd: number | null;
  /** Débit nécessaire à partir de maintenant pour finir à l'heure prévue (null si elle est passée). */
  requiredRateFromNow: number | null;
  /** Fin estimée moins fin prévue, en minutes : positif = retard, négatif = avance. */
  delayMinutes: number | null;
};

const MINUTE = 60_000;

/** Un dépassement de l’heure de fin prévue jusqu’à 30 min n’est pas compté comme un retard. */
export const LATE_TOLERANCE_MINUTES = 30;

function parseTimeOfDay(value: string): { hours: number; minutes: number } | null {
  const match = /^(\d{1,2}):(\d{2})/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return { hours, minutes };
}

function atTimeOfDay(day: Date, time: { hours: number; minutes: number }, dayOffset = 0) {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + dayOffset, time.hours, time.minutes, 0, 0);
}

const EMPTY_ESTIMATE: PressEstimate = {
  status: "incomplete", startAt: null, plannedEndAt: null, producedTons: 0, progress: 0, remainingTons: 0,
  elapsedNetMinutes: 0, remainingMinutes: 0, estimatedEndAt: null, requiredRateForPlannedEnd: null, requiredRateFromNow: null, delayMinutes: null,
};

/** Version « fiche » : heures « HH:MM » rapportées au jour de `now` (voir estimatePressFromDates). */
export function computePressEstimate(input: PressEstimateInput): PressEstimate {
  const start = parseTimeOfDay(input.start);
  const end = input.plannedEnd ? parseTimeOfDay(input.plannedEnd) : null;
  if (!start) return EMPTY_ESTIMATE;

  const { now } = input;
  // Une production qui passe minuit (06:45 → 00:30) : à 00:10, elle a démarré la veille.
  const crossesMidnight = end !== null && end.hours * 60 + end.minutes <= start.hours * 60 + start.minutes;
  const startedYesterday = crossesMidnight && end !== null && now < atTimeOfDay(now, end);
  const startAt = atTimeOfDay(now, start, startedYesterday ? -1 : 0);
  const plannedEndAt = end ? atTimeOfDay(startAt, end, crossesMidnight ? 1 : 0) : null;
  return estimatePressFromDates({ targetTons: input.targetTons, ratePerHour: input.ratePerHour, startAt, plannedEndAt, pauseMinutes: input.pauseMinutes, now });
}

export type PressEstimateDatesInput = { targetTons: number; ratePerHour: number; startAt: Date; plannedEndAt: Date | null; pauseMinutes: number; now: Date };

/** Le calcul lui-même, sur un démarrage et une fin prévue déjà datés. */
export function estimatePressFromDates(input: PressEstimateDatesInput): PressEstimate {
  const { startAt, plannedEndAt, now } = input;
  const pauseMinutes = Math.max(Number.isFinite(input.pauseMinutes) ? input.pauseMinutes : 0, 0);
  if (!(input.targetTons > 0) || !(input.ratePerHour > 0)) return EMPTY_ESTIMATE;
  const empty = EMPTY_ESTIMATE;

  const windowNetMinutes = plannedEndAt ? (plannedEndAt.getTime() - startAt.getTime()) / MINUTE - pauseMinutes : 0;
  const requiredRateForPlannedEnd = plannedEndAt && windowNetMinutes > 0 ? input.targetTons / (windowNetMinutes / 60) : null;

  if (now < startAt) {
    return {
      ...empty, status: "not-started", startAt, plannedEndAt, remainingTons: input.targetTons,
      remainingMinutes: (input.targetTons / input.ratePerHour) * 60,
      estimatedEndAt: new Date(startAt.getTime() + ((input.targetTons / input.ratePerHour) * 60 + pauseMinutes) * MINUTE),
      requiredRateForPlannedEnd,
    };
  }

  const elapsedNetMinutes = Math.max((now.getTime() - startAt.getTime()) / MINUTE - pauseMinutes, 0);
  const producedTons = Math.min((elapsedNetMinutes / 60) * input.ratePerHour, input.targetTons);
  const remainingTons = Math.max(input.targetTons - producedTons, 0);
  const remainingMinutes = (remainingTons / input.ratePerHour) * 60;
  const done = remainingTons <= 1e-9;
  const estimatedEndAt = done
    ? new Date(startAt.getTime() + ((input.targetTons / input.ratePerHour) * 60 + pauseMinutes) * MINUTE)
    : new Date(now.getTime() + remainingMinutes * MINUTE);
  const minutesToPlannedEnd = plannedEndAt ? (plannedEndAt.getTime() - now.getTime()) / MINUTE : 0;
  const delayMinutes = plannedEndAt ? (estimatedEndAt.getTime() - plannedEndAt.getTime()) / MINUTE : null;

  return {
    status: done ? "done" : delayMinutes === null ? "running" : delayMinutes > LATE_TOLERANCE_MINUTES ? "late" : "on-time",
    startAt,
    plannedEndAt,
    producedTons,
    progress: producedTons / input.targetTons,
    remainingTons,
    elapsedNetMinutes,
    remainingMinutes,
    estimatedEndAt,
    requiredRateForPlannedEnd,
    requiredRateFromNow: plannedEndAt && !done && minutesToPlannedEnd > 0 ? remainingTons / (minutesToPlannedEnd / 60) : null,
    delayMinutes,
  };
}

/** « 2h 05min », « 45min ». */
export function formatDurationMinutes(minutes: number) {
  const total = Math.max(Math.floor(minutes + 1e-9), 0);
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return hours > 0 ? `${hours}h ${String(rest).padStart(2, "0")}min` : `${rest}min`;
}

/**
 * Quantité d'une ligne du programme journalier : « 150 », « 50 + (30 tonnes) » → 80.
 * Renvoie null si aucun nombre n'est lisible.
 */
export function parseProgramQuantity(value: string | null | undefined): number | null {
  if (!value) return null;
  const numbers = value.replace(/,/g, ".").match(/\d+(\.\d+)?/g);
  if (!numbers) return null;
  return numbers.reduce((sum, item) => sum + Number(item), 0);
}

/**
 * Plage horaire réelle d'une ligne du programme du jour `programDate` (« AAAA-MM-JJ ») :
 * une fin antérieure ou égale au début passe au lendemain (06:30 → 00:30).
 */
export function programLineWindow(programDate: string, plannedStart: string, plannedEnd: string): { startAt: Date; endAt: Date } | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(programDate);
  const start = parseTimeOfDay(plannedStart);
  const end = parseTimeOfDay(plannedEnd);
  if (!day || !start || !end) return null;
  const date = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
  const startAt = atTimeOfDay(date, start);
  const crossesMidnight = end.hours * 60 + end.minutes <= start.hours * 60 + start.minutes;
  return { startAt, endAt: atTimeOfDay(date, end, crossesMidnight ? 1 : 0) };
}

export type ProgramLineState = "running" | "upcoming" | "finished";

export function programLineState(line: { startAt: Date; endAt: Date }, now: Date): ProgramLineState {
  if (now < line.startAt) return "upcoming";
  return now < line.endAt ? "running" : "finished";
}

/**
 * La production en cours parmi les lignes du programme (triées ou non) : celle dont la
 * plage contient maintenant ; entre deux lignes (changement d'article), la suivante ;
 * avant la première, la première ; après la dernière, la dernière.
 */
export function pickCurrentProgramLine<T extends { startAt: Date; endAt: Date }>(lines: T[], now: Date): T | null {
  if (lines.length === 0) return null;
  const sorted = [...lines].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  return sorted.find((line) => programLineState(line, now) === "running")
    ?? sorted.find((line) => programLineState(line, now) === "upcoming")
    ?? sorted[sorted.length - 1];
}

export type ChainInputLine = {
  /** Plage prévue au programme (voir programLineWindow). */
  startAt: Date;
  endAt: Date;
  targetTons: number;
  ratePerHour: number;
  pauseMinutes: number;
  /** Heure de début réelle saisie à la main, prioritaire sur le calcul. */
  manualStartAt: Date | null;
};

export type ChainStartSource = "manual" | "previous" | "planned";

export type ChainedLine<T> = T & {
  /** Début retenu : saisi, enchaîné sur la ligne précédente, ou celui du programme. */
  effectiveStartAt: Date;
  startSource: ChainStartSource;
  /** Heure saisie antérieure à la fin de la ligne précédente : la ligne démarre à cette fin (une seule production à la fois). */
  manualStartAdjusted: boolean;
  /** Temps de changement prévu au programme entre la ligne précédente et celle-ci. */
  changeoverMinutes: number;
  estimate: PressEstimate;
  /** Fin réelle estimée (ou fin prévue, décalée, si le débit manque). */
  effectiveEndAt: Date;
  state: ProgramLineState;
};

/**
 * Enchaîne les lignes du programme comme la presse les produit : une ligne démarre
 * quand la précédente a atteint sa quantité (fin estimée au débit saisi), plus le
 * temps de changement prévu entre les deux au programme (l'écart entre la fin
 * prévue de l'une et le début prévu de l'autre). Une ligne finie plus tôt fait
 * donc passer la suivante « en cours » plus tôt ; une ligne en retard la repousse.
 * Sans débit sur la ligne précédente, la ligne garde son début du programme.
 */
export function chainProgramLines<T extends ChainInputLine>(lines: T[], now: Date): ChainedLine<T>[] {
  const sorted = [...lines].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  const chained: ChainedLine<T>[] = [];
  for (const line of sorted) {
    const previous = chained[chained.length - 1];
    const changeoverMinutes = previous ? Math.max((line.startAt.getTime() - previous.endAt.getTime()) / MINUTE, 0) : 0;
    const startSource: ChainStartSource = line.manualStartAt
      ? "manual"
      : previous && previous.estimate.status !== "incomplete" ? "previous" : "planned";
    // La presse ne produit qu’un article à la fois : une heure saisie qui tombe avant la
    // fin de la ligne précédente (estimée, ou prévue faute de débit) est ramenée à cette fin.
    const previousEnd = previous ? previous.effectiveEndAt : null;
    const manualStartAdjusted = startSource === "manual" && previousEnd !== null && line.manualStartAt! < previousEnd;
    const effectiveStartAt = startSource === "manual" ? (manualStartAdjusted ? previousEnd! : line.manualStartAt!)
      : startSource === "previous" ? new Date(previous.effectiveEndAt.getTime() + changeoverMinutes * MINUTE)
      : line.startAt;
    const estimate = estimatePressFromDates({
      targetTons: line.targetTons, ratePerHour: line.ratePerHour, startAt: effectiveStartAt, plannedEndAt: line.endAt, pauseMinutes: line.pauseMinutes, now,
    });
    const effectiveEndAt = estimate.status !== "incomplete" && estimate.estimatedEndAt
      ? estimate.estimatedEndAt
      : new Date(effectiveStartAt.getTime() + (line.endAt.getTime() - line.startAt.getTime()));
    chained.push({ ...line, effectiveStartAt, startSource, manualStartAdjusted, changeoverMinutes, estimate, effectiveEndAt, state: programLineState({ startAt: effectiveStartAt, endAt: effectiveEndAt }, now) });
  }
  return chained;
}

/** Ligne « en cours » d'une chaîne : celle qui tourne, sinon la prochaine, sinon la dernière. */
export function pickCurrentChainedLine<T>(chained: ChainedLine<T>[]): ChainedLine<T> | null {
  return chained.find((line) => line.state === "running") ?? chained.find((line) => line.state === "upcoming") ?? chained[chained.length - 1] ?? null;
}

/**
 * Date d'une heure « HH:MM » saisie pour une ligne prévue à `plannedStartAt` : le jour
 * (veille, jour même ou lendemain) qui la rapproche le plus du début prévu.
 */
export function timeNear(value: string, plannedStartAt: Date): Date | null {
  const time = parseTimeOfDay(value);
  if (!time) return null;
  return [-1, 0, 1]
    .map((offset) => atTimeOfDay(plannedStartAt, time, offset))
    .sort((a, b) => Math.abs(a.getTime() - plannedStartAt.getTime()) - Math.abs(b.getTime() - plannedStartAt.getTime()))[0];
}
