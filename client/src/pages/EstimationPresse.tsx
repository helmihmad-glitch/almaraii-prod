import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { ArrowLeft, CalendarDays, CalendarPlus, CalendarX, Clock, Cog, Gauge, Menu, RotateCcw, Timer } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { BRAND_LOGO_URL } from "@/lib/brand";
import { useSidebar } from "@/components/AppShell";
import {
  chainProgramLines,
  estimatePressFromDates,
  formatDurationMinutes,
  parseProgramQuantity,
  pickCurrentChainedLine,
  programLineWindow,
  timeNear,
  type PressEstimateStatus,
  type ProgramLineState,
} from "@shared/pressEstimate";
import "./silo.css";
import "./estimation-presse.css";

// La production suivie est celle du programme journalier (Liste des programmes) :
// article, version, quantité, type et horaires viennent de la ligne en cours.
// Seuls le débit de la presse et les arrêts déjà faits se saisissent ici, avec
// l'heure de début réelle si la presse n'a pas démarré à l'heure prévue.

type LineInputs = { start?: string; pauses?: string };

const LINE_INPUTS_STORAGE_KEY = "estimation-presse-lignes";
const RATES_STORAGE_KEY = "estimation-presse-debits";

const STATUS_LABELS: Record<PressEstimateStatus, string> = {
  incomplete: "À compléter",
  "not-started": "Pas encore démarrée",
  running: "En cours",
  "on-time": "Dans les temps",
  late: "Retard prévu",
  done: "Objectif atteint",
};
const LINE_STATE_LABELS: Record<ProgramLineState, string> = { running: "en cours", upcoming: "à venir", finished: "terminée" };

// Valeurs gardées dans ce navigateur uniquement (confort de saisie) : la page n'enregistre rien côté serveur.
function readStorage<T extends object>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}
function writeStorage(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Stockage indisponible (navigation privée) : la page fonctionne sans.
  }
}

const toNumber = (value: string) => Number(value.replace(",", "."));
const tons = (value: number, digits = 1) => new Intl.NumberFormat("fr-FR", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
const clock = (date: Date, withSeconds = false) => date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", ...(withSeconds ? { second: "2-digit" } : {}) });
const localIsoDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const longDate = (date: Date) => date.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

/** « 08:45 », suivi de « demain » ou « hier » quand l'heure ne tombe pas aujourd'hui. */
function clockWithDay(date: Date | null, now: Date) {
  if (!date) return { time: "—", day: "" };
  const dayDiff = Math.round((new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);
  const day = dayDiff === 0 ? "" : dayDiff === 1 ? "demain" : dayDiff === -1 ? "hier" : date.toLocaleDateString("fr-FR", { day: "2-digit", month: "short" });
  return { time: clock(date), day };
}

export default function EstimationPresse() {
  const { openSidebar } = useSidebar();
  const [now, setNow] = useState(() => new Date());
  const [lineInputs, setLineInputs] = useState<Record<string, LineInputs>>(() => readStorage<Record<string, LineInputs>>(LINE_INPUTS_STORAGE_KEY, {}));
  const [ratesByArticle, setRatesByArticle] = useState<Record<string, string>>(() => readStorage<Record<string, string>>(RATES_STORAGE_KEY, {}));
  const [chosenLineKey, setChosenLineKey] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Programme du jour, et celui de la veille pour une production qui passe minuit
  // (06:30 → 00:30 : à 00:10, elle appartient encore au programme d'hier).
  const todayIso = localIsoDate(now);
  const yesterdayIso = localIsoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const todayQuery = trpc.dailyProgram.byDate.useQuery({ programDate: todayIso });
  const yesterdayQuery = trpc.dailyProgram.byDate.useQuery({ programDate: yesterdayIso });
  const loading = todayQuery.isLoading || yesterdayQuery.isLoading;

  const lines = useMemo(() => {
    const fromProgram = (program: typeof todayQuery.data, programDate: string) => (program?.lines ?? [])
      .filter((line) => line.article)
      .flatMap((line) => {
        const slot = programLineWindow(programDate, line.plannedStart, line.plannedEnd);
        return slot ? [{ ...line, ...slot, programDate, key: `${programDate}#${line.id}` }] : [];
      });
    return [
      ...fromProgram(yesterdayQuery.data, yesterdayIso).filter((line) => line.endAt > now),
      ...fromProgram(todayQuery.data, todayIso),
    ].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  }, [todayQuery.data, yesterdayQuery.data, todayIso, yesterdayIso, now]);

  // Les lignes s'enchaînent comme sur la presse : quand une ligne atteint sa quantité,
  // la suivante passe en cours après le temps de changement prévu au programme
  // (voir chainProgramLines). Une heure de début saisie reste prioritaire.
  const chained = useMemo(() => chainProgramLines(lines.map((item) => {
    const itemArticle = (item.article ?? "").toUpperCase();
    const bagTons = parseProgramQuantity(item.bagQuantity);
    const bulkTons = parseProgramQuantity(item.bulkQuantity);
    const itemInputs = lineInputs[item.key] ?? {};
    return {
      ...item,
      article: itemArticle,
      bagTons,
      bulkTons,
      targetTons: (bagTons ?? 0) + (bulkTons ?? 0),
      ratePerHour: toNumber(ratesByArticle[itemArticle] ?? ""),
      pauseMinutes: toNumber(itemInputs.pauses || "0"),
      manualStartAt: itemInputs.start ? timeNear(itemInputs.start, item.startAt) : null,
    };
  }), now), [lines, lineInputs, ratesByArticle, now]);

  const autoLine = pickCurrentChainedLine(chained);
  const line = chained.find((item) => item.key === chosenLineKey) ?? autoLine;
  const lineIndex = line ? chained.indexOf(line) : -1;
  const previousLine = lineIndex > 0 ? chained[lineIndex - 1] : null;

  const article = line?.article ?? "";
  const target = line?.targetTons ?? 0;
  const type = line?.bagTons && line?.bulkTons ? "Sac + Vrac" : line?.bagTons ? "Sac" : "Vrac";
  const inputs = line ? lineInputs[line.key] ?? {} : {};
  const start = line ? inputs.start || clock(line.effectiveStartAt) : "";
  const pauses = inputs.pauses ?? "0";
  const rate = ratesByArticle[article] ?? "";

  const updateLineInputs = (patch: LineInputs) => {
    if (!line) return;
    const next = { ...lineInputs, [line.key]: { ...inputs, ...patch } };
    setLineInputs(next);
    writeStorage(LINE_INPUTS_STORAGE_KEY, next);
  };
  const setRate = (value: string) => {
    if (!article) return;
    const next = { ...ratesByArticle, [article]: value };
    setRatesByArticle(next);
    writeStorage(RATES_STORAGE_KEY, next);
  };

  const estimate = line?.estimate ?? estimatePressFromDates({ targetTons: 0, ratePerHour: 0, startAt: now, plannedEndAt: null, pauseMinutes: 0, now });

  const ready = estimate.status !== "incomplete";
  const percent = Math.min(estimate.progress * 100, 100);
  const startLabel = clockWithDay(estimate.startAt, now);
  const plannedLabel = clockWithDay(estimate.plannedEndAt, now);
  const estimatedLabel = clockWithDay(estimate.estimatedEndAt, now);
  const delay = estimate.delayMinutes;
  const context = [article, line?.version && `V${line.version}`, type].filter(Boolean).join(" · ");

  // Frise : du démarrage à la plus tardive des deux fins (prévue ou estimée).
  const timeline = useMemo(() => {
    if (!estimate.startAt || !estimate.estimatedEndAt) return null;
    const from = estimate.startAt.getTime();
    const to = Math.max(estimate.estimatedEndAt.getTime(), estimate.plannedEndAt?.getTime() ?? 0, now.getTime());
    const span = Math.max(to - from, 1);
    const pos = (date: Date) => Math.min(Math.max(((date.getTime() - from) / span) * 100, 0), 100);
    return { now: pos(now), planned: estimate.plannedEndAt ? pos(estimate.plannedEndAt) : null, estimated: pos(estimate.estimatedEndAt) };
  }, [estimate, now]);

  const missingMessage = target <= 0
    ? "Cette ligne du programme n’a pas de quantité : complétez-la dans le programme du jour."
    : "Saisissez le débit de la presse (T/h) pour voir l’estimation.";

  return (
    <main className="silo-screen">
      <header className="silo-topbar">
        <button className="mobile-menu" onClick={openSidebar} aria-label="Ouvrir le menu"><Menu size={20} /></button>
        <Link href="/" className="silo-back"><ArrowLeft size={16} />Accueil</Link>
        <div className="silo-brand"><div className="silo-brand-mark"><img src={BRAND_LOGO_URL} alt="Logo Almaraïi" /></div><span>Almaraïi <small>Production Pulse</small></span></div>
        <Link href="/programme-journalier" className="silo-manage-link"><CalendarDays size={15} />Liste des programmes</Link>
      </header>

      <section className="silo-page">
        <div className="silo-hero">
          <div>
            <span className="silo-kicker"><Cog size={14} />Presse · suivi en direct</span>
            <h1>Estimation <em>presse</em></h1>
          </div>
          <div className="press-clock" aria-live="off">
            <span><Clock size={13} />Maintenant</span>
            <strong>{clock(now, true)}</strong>
            <small>{longDate(now)}</small>
          </div>
        </div>

        {loading ? (
          <section className="silo-section"><p className="silo-empty">Chargement du programme du jour…</p></section>
        ) : !line ? (
          <section className="silo-section press-no-program">
            <span className="press-no-program-icon"><CalendarX size={26} /></span>
            <h2>{todayQuery.data ? "Le programme d’aujourd’hui ne contient aucune production" : "Il n’y a pas de programme pour aujourd’hui"}</h2>
            <p>
              {todayQuery.data
                ? `Le programme du ${longDate(now)} n’a encore aucune ligne avec un article. Complétez-le pour suivre la presse en direct.`
                : `Aucun programme n’a été saisi pour le ${longDate(now)}. Ajoutez-le pour suivre la production de la presse en direct.`}
            </p>
            <div className="press-no-program-actions">
              <Link href="/programme-journalier-donnee" className="press-primary"><CalendarPlus size={16} />{todayQuery.data ? "Compléter le programme" : "Ajouter un programme"}</Link>
              <Link href="/programme-journalier" className="silo-manage-link">Voir la liste des programmes</Link>
            </div>
          </section>
        ) : (
          <div className="press-layout">
            <section className="silo-section press-form-card">
              <div className="silo-section-head">
                <div>
                  <span className="silo-section-label"><Gauge size={14} />Programme du {line.programDate.split("-").reverse().join("/")}</span>
                  <h2>Production en cours</h2>
                </div>
                <Link href="/programme-journalier" className="silo-inline-link">Voir le programme</Link>
              </div>

              {chained.length > 1 && (
                <div className="press-lines" role="radiogroup" aria-label="Ligne du programme suivie">
                  {chained.map((item) => {
                    const selected = item.key === line.key;
                    const real = item.state === "finished" && item.estimate.status !== "incomplete"
                      ? `terminée à ${clock(item.effectiveEndAt)}`
                      : item.startSource !== "planned" ? `début ${item.state === "running" ? "" : "estimé "}${clock(item.effectiveStartAt)}` : "";
                    return (
                      <button key={item.key} type="button" role="radio" aria-checked={selected} className={selected ? "active" : ""} onClick={() => setChosenLineKey(item.key === autoLine?.key ? null : item.key)}>
                        <span className="press-line-main"><b>N°{item.sequence}</b> {item.article}{item.version ? ` V${item.version}` : ""}</span>
                        <span className="press-line-time">Prévu {item.plannedStart} → {item.plannedEnd}{real && <i> · {real}</i>}</span>
                        <em className={`press-line-state press-line-${item.state}`}>{LINE_STATE_LABELS[item.state]}</em>
                      </button>
                    );
                  })}
                </div>
              )}

              <dl className="press-facts">
                <div><dt>Article</dt><dd>{article}</dd></div>
                <div><dt>Version</dt><dd>{line.version || "—"}</dd></div>
                <div><dt>Quantité cible</dt><dd>{target > 0 ? `${tons(target, target % 1 ? 1 : 0)} T` : "—"}</dd></div>
                <div><dt>Type</dt><dd>{type}</dd></div>
                <div><dt>Début prévu</dt><dd>{line.plannedStart}</dd></div>
                <div><dt>Fin prévue</dt><dd>{line.plannedEnd}{clockWithDay(line.endAt, now).day && <small> {clockWithDay(line.endAt, now).day}</small>}</dd></div>
              </dl>
              {line.observation && <p className="press-observation">{line.observation}</p>}

              <div className="press-fields">
                <label className="press-field">
                  <span>Débit presse</span>
                  <div className="press-unit"><input id="press-rate" inputMode="decimal" value={rate} onChange={(event) => setRate(event.target.value)} placeholder="8" /><em>T/h</em></div>
                </label>
                <label className="press-field">
                  <span>Arrêts / pauses</span>
                  <div className="press-unit"><input id="press-pauses" type="number" min="0" step="5" value={pauses} onChange={(event) => updateLineInputs({ pauses: event.target.value })} /><em>min</em></div>
                </label>
                <label className="press-field press-start">
                  <span>Heure de début réelle</span>
                  <input id="press-start" type="time" value={start} onChange={(event) => updateLineInputs({ start: event.target.value || undefined })} />
                  {line.startSource === "manual" ? (
                    <button type="button" className="press-reset" onClick={() => updateLineInputs({ start: undefined })}><RotateCcw size={12} />Reprendre le début calculé</button>
                  ) : line.startSource === "previous" && previousLine ? (
                    <small className="press-start-hint">
                      Calculé : N°{previousLine.sequence} {previousLine.article} {previousLine.estimate.status === "done" ? "a atteint" : "atteindra"} sa quantité à {clock(previousLine.effectiveEndAt)}, plus {formatDurationMinutes(line.changeoverMinutes)} de changement prévu au programme.
                    </small>
                  ) : previousLine ? (
                    <small className="press-start-hint">Heure du programme. Saisissez le débit de N°{previousLine.sequence} {previousLine.article} pour l’enchaîner sur sa fin réelle.</small>
                  ) : null}
                </label>
              </div>
            </section>

            <section className={`press-result press-status-${estimate.status}`} aria-live="polite">
              <div className="press-hero">
                <div className="press-hero-top">
                  <span>Production estimée maintenant</span>
                  <b className="press-status">{STATUS_LABELS[estimate.status]}</b>
                </div>
                {ready ? (
                  <>
                    <strong className="press-big">{tons(estimate.producedTons)}<small> T</small></strong>
                    <p className="press-context">sur {tons(target, target % 1 ? 1 : 0)} T · {context} · ligne N°{line.sequence}</p>
                    <div className="press-progress" role="progressbar" aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100} aria-label="Avancement">
                      <i style={{ width: `${percent}%` }} />
                    </div>
                    <div className="press-progress-legend"><span>{tons(percent)} %</span><span>{tons(estimate.remainingTons)} T restantes</span></div>
                  </>
                ) : (
                  <p className="press-empty">{missingMessage}</p>
                )}
              </div>

              {ready && timeline && (
                <div className="press-timeline" aria-label="Frise de la production">
                  <div className="press-track">
                    <i className="press-track-done" style={{ width: `${timeline.now}%` }} />
                    {timeline.planned !== null && delay !== null && delay > 0.5 && (
                      <i className="press-track-late" style={{ left: `${timeline.planned}%`, width: `${timeline.estimated - timeline.planned}%` }} />
                    )}
                    <span className="press-mark press-mark-now" style={{ left: `${timeline.now}%` }} />
                    {timeline.planned !== null && <span className="press-mark press-mark-planned" style={{ left: `${timeline.planned}%` }} />}
                    <span className="press-mark press-mark-estimated" style={{ left: `${timeline.estimated}%` }} />
                  </div>
                  <dl className="press-timeline-legend">
                    <div><dt>Début</dt><dd>{startLabel.time}{startLabel.day && <small> {startLabel.day}</small>}</dd></div>
                    <div className="estimated"><dt>{estimate.status === "done" ? "Objectif atteint" : "Fin estimée"}</dt><dd>{estimatedLabel.time}{estimatedLabel.day && <small> {estimatedLabel.day}</small>}</dd></div>
                  </dl>
                </div>
              )}

              {ready && (
                <div className="press-kpis">
                  <div className="press-kpi"><span>Temps écoulé net</span><strong>{formatDurationMinutes(estimate.elapsedNetMinutes)}</strong><small>{toNumber(pauses || "0") > 0 ? `${pauses} min d’arrêts déduites` : "aucun arrêt déduit"}</small></div>
                  <div className="press-kpi"><span>Reste à produire</span><strong>{tons(estimate.remainingTons)} T</strong></div>
                  <div className="press-kpi"><span>Temps restant</span><strong>{formatDurationMinutes(estimate.remainingMinutes)}</strong><small>au débit de {rate} T/h</small></div>
                  <div className="press-kpi"><span>Fin estimée réelle</span><strong>{estimatedLabel.time}</strong><small>{estimatedLabel.day || "aujourd’hui"}</small></div>
                  <div className="press-kpi">
                    <span>Débit nécessaire</span>
                    <strong>{estimate.requiredRateForPlannedEnd ? `${tons(estimate.requiredRateForPlannedEnd, 2)} T/h` : "—"}</strong>
                    <small>
                      {`pour finir à ${plannedLabel.time}`}
                      {estimate.requiredRateFromNow ? ` · ${tons(estimate.requiredRateFromNow, 2)} T/h dès maintenant` : ""}
                    </small>
                  </div>
                  <div className={`press-kpi  press-verdict-${estimate.status}`}>
                    <span><Timer size={13} />État</span>
                    <strong>{STATUS_LABELS[estimate.status]}</strong>
                    <small>
                      {estimate.status === "late" && delay !== null && `Fin estimée ${formatDurationMinutes(delay)} après l’heure prévue (${plannedLabel.time}).`}
                      {estimate.status === "on-time" && delay !== null && (delay < -0.5 ? `${formatDurationMinutes(-delay)} d’avance sur l’heure prévue (${plannedLabel.time}).` : `Fin à l’heure prévue (${plannedLabel.time}).`)}
                      {estimate.status === "not-started" && estimate.startAt && `Démarrage à ${startLabel.time}${startLabel.day ? ` ${startLabel.day}` : ""}, dans ${formatDurationMinutes((estimate.startAt.getTime() - now.getTime()) / 60_000)}.`}
                      {estimate.status === "done" && `Les ${tons(target, 0)} T ont été atteintes à ${estimatedLabel.time}${estimatedLabel.day ? ` ${estimatedLabel.day}` : ""}.`}
                    </small>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}
      </section>
    </main>
  );
}
