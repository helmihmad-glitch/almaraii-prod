import { describe, expect, it } from "vitest";
import { listMonthTargets, setMonthTarget } from "./monthTargetsDb";

// L'objectif mensuel de l'accueil est commun à tous les postes : relu depuis le
// stockage partagé, un seul objectif par mois.
describe("objectif mensuel partagé", () => {
  it("enregistre un objectif par mois et le remplace sans doublon", async () => {
    await setMonthTarget("2026-12", 2500);
    await setMonthTarget("2026-12", 3000);
    await setMonthTarget("2026-11", 2800);

    const targets = await listMonthTargets();
    expect(targets["2026-12"]).toBe(3000);
    expect(targets["2026-11"]).toBe(2800);
  });
});
