import { describe, expect, it } from "vitest";
import { chainProgramLines, computePressEstimate, formatDurationMinutes, parseProgramQuantity, pickCurrentChainedLine, pickCurrentProgramLine, programLineWindow, timeNear } from "../shared/pressEstimate";

const base = { targetTons: 200, ratePerHour: 8, start: "06:45", plannedEnd: "00:30", pauseMinutes: 60 };
const at = (day: number, hours: number, minutes: number, seconds = 0) => new Date(2026, 11, day, hours, minutes, seconds);
const hhmm = (date: Date | null) => (date ? `${String(date.getDate()).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}` : null);

describe("estimation presse", () => {
  it("reproduit la fiche « Suivi Production en Direct » (CG3, 200 T à 8 T/h, 09:50:45)", () => {
    const estimate = computePressEstimate({ ...base, now: at(16, 9, 50, 45) });

    expect(estimate.status).toBe("late");
    expect(estimate.producedTons.toFixed(1)).toBe("16.8");
    expect((estimate.progress * 100).toFixed(1)).toBe("8.4");
    expect(formatDurationMinutes(estimate.elapsedNetMinutes)).toBe("2h 05min"); // 2h 05min 45s, minutes entamées non comptées (comme la fiche)
    expect(estimate.remainingTons.toFixed(1)).toBe("183.2");
    expect(formatDurationMinutes(estimate.remainingMinutes)).toBe("22h 54min");
    expect(hhmm(estimate.estimatedEndAt)).toBe("17 08:45"); // le lendemain
    expect(hhmm(estimate.plannedEndAt)).toBe("17 00:30");
    expect(estimate.requiredRateForPlannedEnd!.toFixed(2)).toBe("11.94");
    expect(estimate.requiredRateFromNow!.toFixed(2)).toBe("12.50");
    expect(Math.round(estimate.delayMinutes!)).toBe(8 * 60 + 15);
  });

  it("après minuit, une production qui passe minuit a démarré la veille", () => {
    const estimate = computePressEstimate({ ...base, now: at(17, 0, 10) });

    expect(hhmm(estimate.startAt)).toBe("16 06:45");
    expect(hhmm(estimate.plannedEndAt)).toBe("17 00:30");
    expect(estimate.producedTons.toFixed(1)).toBe("131.3"); // 17h25 − 1h d'arrêts = 16h25 à 8 T/h
  });

  it("avant l'heure de démarrage : rien de produit, fin estimée depuis le démarrage", () => {
    const estimate = computePressEstimate({ ...base, plannedEnd: "23:00", now: at(16, 5, 0) });

    expect(estimate.status).toBe("not-started");
    expect(estimate.producedTons).toBe(0);
    expect(hhmm(estimate.estimatedEndAt)).toBe("17 08:45"); // 25 h de production + 1 h d'arrêts après 06:45
  });

  it("dans les temps quand la fin estimée précède la fin prévue, et objectif atteint ensuite", () => {
    const onTime = computePressEstimate({ targetTons: 60, ratePerHour: 10, start: "06:00", plannedEnd: "14:00", pauseMinutes: 30, now: at(16, 8, 0) });
    expect(onTime.status).toBe("on-time");
    expect(onTime.producedTons).toBe(15);
    expect(hhmm(onTime.estimatedEndAt)).toBe("16 12:30");

    const done = computePressEstimate({ targetTons: 60, ratePerHour: 10, start: "06:00", plannedEnd: "14:00", pauseMinutes: 30, now: at(16, 13, 0) });
    expect(done.status).toBe("done");
    expect(done.progress).toBe(1);
    expect(hhmm(done.estimatedEndAt)).toBe("16 12:30");
  });

  it("incomplet sans quantité, débit ou heure de début", () => {
    expect(computePressEstimate({ ...base, ratePerHour: 0, now: at(16, 9, 0) }).status).toBe("incomplete");
    expect(computePressEstimate({ ...base, start: "", now: at(16, 9, 0) }).status).toBe("incomplete");
  });

  it("lit la quantité d'une ligne du programme journalier", () => {
    expect(parseProgramQuantity("150")).toBe(150);
    expect(parseProgramQuantity("50 + (30 tonnes)")).toBe(80);
    expect(parseProgramQuantity("12,5")).toBe(12.5);
    expect(parseProgramQuantity("")).toBeNull();
  });

  it("place une ligne du programme sur sa vraie plage horaire, y compris après minuit", () => {
    const window = programLineWindow("2026-12-16", "06:30", "00:30")!;
    expect(hhmm(window.startAt)).toBe("16 06:30");
    expect(hhmm(window.endAt)).toBe("17 00:30");
    expect(programLineWindow("2026-12-16", "", "10:00")).toBeNull();
  });

  it("choisit la production en cours parmi les lignes du programme du jour", () => {
    const line = (id: number, start: string, end: string) => ({ id, ...programLineWindow("2026-12-16", start, end)! });
    const lines = [line(3, "14:00", "22:00"), line(1, "06:30", "11:30"), line(2, "12:00", "13:30")];

    expect(pickCurrentProgramLine(lines, at(16, 9, 0))!.id).toBe(1); // en cours
    expect(pickCurrentProgramLine(lines, at(16, 11, 45))!.id).toBe(2); // changement d'article : la suivante
    expect(pickCurrentProgramLine(lines, at(16, 5, 0))!.id).toBe(1); // avant le démarrage : la première
    expect(pickCurrentProgramLine(lines, at(16, 23, 0))!.id).toBe(3); // après la fin : la dernière
    expect(pickCurrentProgramLine([], at(16, 9, 0))).toBeNull();
  });
});

// Cas signalé : CM1 (50 T, 06:30 → 15:35) atteint sa quantité à 09:37 ; DM1 (16:05 → 20:05)
// doit alors passer « en cours », 30 min de changement après (l'écart prévu au programme).
describe("enchaînement des lignes du programme", () => {
  const program = (cm1Rate: number, extra: { cm1Start?: string; dm1Start?: string } = {}) => {
    const cm1 = programLineWindow("2026-12-16", "06:30", "15:35")!;
    const dm1 = programLineWindow("2026-12-16", "16:05", "20:05")!;
    return [
      { id: 3, article: "DM1", ...dm1, targetTons: 40, ratePerHour: 10, pauseMinutes: 0, manualStartAt: extra.dm1Start ? timeNear(extra.dm1Start, dm1.startAt) : null },
      { id: 1, article: "CM1", ...cm1, targetTons: 50, ratePerHour: cm1Rate, pauseMinutes: 0, manualStartAt: extra.cm1Start ? timeNear(extra.cm1Start, cm1.startAt) : null },
    ];
  };

  it("objectif atteint : la ligne suivante passe en cours, après le temps de changement prévu", () => {
    const chained = chainProgramLines(program(16), at(16, 10, 20)); // 50 T à 16 T/h : atteint à 09:37:30
    const [cm1, dm1] = chained;

    expect(cm1.article).toBe("CM1");
    expect(cm1.estimate.status).toBe("done");
    expect(cm1.state).toBe("finished");
    expect(hhmm(cm1.effectiveEndAt)).toBe("16 09:37");
    expect(dm1.startSource).toBe("previous");
    expect(dm1.changeoverMinutes).toBe(30);
    expect(hhmm(dm1.effectiveStartAt)).toBe("16 10:07");
    expect(dm1.state).toBe("running");
    expect(dm1.estimate.producedTons.toFixed(2)).toBe("2.08"); // 12 min 30 s à 10 T/h
    expect(pickCurrentChainedLine(chained)!.article).toBe("DM1");
  });

  it("pendant le changement d'article, la ligne suivante est la prochaine, pas encore démarrée", () => {
    const chained = chainProgramLines(program(16), at(16, 9, 50));
    expect(pickCurrentChainedLine(chained)!.article).toBe("DM1");
    expect(pickCurrentChainedLine(chained)!.estimate.status).toBe("not-started");
  });

  it("une ligne en retard repousse la suivante", () => {
    const [, dm1] = chainProgramLines(program(5), at(16, 12, 0)); // 50 T à 5 T/h : fin estimée 16:30
    expect(hhmm(dm1.effectiveStartAt)).toBe("16 17:00");
    expect(dm1.state).toBe("upcoming");
  });

  it("sans débit sur la ligne précédente, la suivante garde son début du programme ; une heure saisie reste prioritaire", () => {
    const [, dm1] = chainProgramLines(program(0), at(16, 10, 0));
    expect(dm1.startSource).toBe("planned");
    expect(hhmm(dm1.effectiveStartAt)).toBe("16 16:05");

    const [, manual] = chainProgramLines(program(16, { dm1Start: "10:30" }), at(16, 10, 20));
    expect(manual.startSource).toBe("manual");
    expect(hhmm(manual.effectiveStartAt)).toBe("16 10:30");
  });

  it("une heure saisie après minuit pour une ligne de nuit tombe le lendemain", () => {
    const night = programLineWindow("2026-12-16", "23:00", "05:00")!;
    expect(hhmm(timeNear("00:15", night.startAt))).toBe("17 00:15");
    expect(hhmm(timeNear("22:40", night.startAt))).toBe("16 22:40");
  });

  // Cas signalé : DG2 (06:30 → 09:45) et CM1 tous deux « en cours » depuis 07:00, une heure
  // de début 07:00 ayant été saisie sur CM1 alors que DG2 tournait encore.
  it("une heure saisie avant la fin de la ligne précédente est ramenée à cette fin : une seule ligne en cours", () => {
    const [cm1, dm1] = chainProgramLines(program(16, { dm1Start: "07:00" }), at(16, 8, 0)); // CM1 finit à 09:37:30

    expect(dm1.startSource).toBe("manual");
    expect(dm1.manualStartAdjusted).toBe(true);
    expect(hhmm(dm1.effectiveStartAt)).toBe("16 09:37");
    expect(cm1.state).toBe("running");
    expect(dm1.state).toBe("upcoming");
  });

  it("même sans débit sur la ligne précédente, une heure saisie ne la chevauche pas (fin prévue retenue)", () => {
    const [cm1, dm1] = chainProgramLines(program(0, { dm1Start: "07:00" }), at(16, 8, 0));

    expect(cm1.estimate.status).toBe("incomplete");
    expect(dm1.manualStartAdjusted).toBe(true);
    expect(hhmm(dm1.effectiveStartAt)).toBe("16 15:35");
    expect([cm1.state, dm1.state]).toEqual(["running", "upcoming"]);
  });
});

describe("tolérance de retard", () => {
  const ending = (minutesAfterPlannedEnd: number) => computePressEstimate({
    targetTons: 60, ratePerHour: 10, start: "06:00", plannedEnd: "12:00", pauseMinutes: minutesAfterPlannedEnd, now: at(16, 8, 0),
  });

  it("un dépassement de 30 min ou moins n'est pas un retard (cas signalé : 12 min)", () => {
    expect(ending(12)).toMatchObject({ status: "on-time" });
    expect(Math.round(ending(12).delayMinutes!)).toBe(12);
    expect(ending(30).status).toBe("on-time");
  });

  it("au-delà de 30 min, la production est en retard", () => {
    expect(ending(31).status).toBe("late");
  });
});
