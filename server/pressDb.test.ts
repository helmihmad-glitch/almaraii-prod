import { describe, expect, it } from "vitest";
import { getPressState, setPressLineTracking, setPressRate } from "./pressDb";

// Les valeurs saisies sur la page Estimation Presse sont partagées par tous les postes :
// elles sont relues depuis le stockage commun, pas depuis le navigateur.
describe("suivi partagé de l'estimation presse", () => {
  it("enregistre le débit par article (code en majuscules) et l'efface", async () => {
    await setPressRate(" dg2 ", 11.8);
    expect((await getPressState([])).rates.DG2).toBe(11.8);

    await setPressRate("DG2", 12.5);
    expect((await getPressState([])).rates.DG2).toBe(12.5);

    await setPressRate("DG2", null);
    expect((await getPressState([])).rates.DG2).toBeUndefined();
  });

  it("enregistre arrêts et heure de début réelle par ligne du programme (date + N°), sans doublon", async () => {
    await setPressLineTracking({ programDate: "2026-12-17", sequence: 1, actualStart: "07:00", pauseMinutes: 15 });
    await setPressLineTracking({ programDate: "2026-12-17", sequence: 1, actualStart: null, pauseMinutes: 40 });
    await setPressLineTracking({ programDate: "2026-12-16", sequence: 1, actualStart: "06:45", pauseMinutes: 0 });

    const state = await getPressState(["2026-12-17"]);
    expect(state.lines).toEqual([{ programDate: "2026-12-17", sequence: 1, actualStart: null, pauseMinutes: 40 }]);
  });
});
