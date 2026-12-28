import {
  collection,
  onSnapshot,
  query,
  where,
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { db } from "../firebase.js";

/**
 * Ordena según DISENO.md: puntos -> diferencia de goles -> goles a favor.
 */
export function sortStandingsRows(rows, teamsMap = new Map()) {
  return [...rows]
    .map((r) => {
      const gf = Number(r.goalsFor) || 0;
      const gc = Number(r.goalsAgainst) || 0;
      const team = teamsMap.get(r.teamId);
      return {
        ...r,
        teamName: team?.name || r.teamId,
        logoUrl: team?.logoUrl || "",
        goalDiff: gf - gc,
      };
    })
    .sort(
      (a, b) =>
        (Number(b.points) || 0) - (Number(a.points) || 0) ||
        b.goalDiff - a.goalDiff ||
        (Number(b.goalsFor) || 0) - (Number(a.goalsFor) || 0) ||
        String(a.teamName).localeCompare(String(b.teamName), "es"),
    );
}

export function subscribeCompetitionStandings(
  { seasonId, competitionId },
  callback,
  onError,
) {
  if (!seasonId || !competitionId) {
    callback([]);
    return () => {};
  }
  const q = query(
    collection(db, "team_competition_stats"),
    where("seasonId", "==", seasonId),
    where("competitionId", "==", competitionId),
  );
  return onSnapshot(
    q,
    (snap) => {
      callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    },
    onError,
  );
}

/**
 * Calcula los colores del borde izquierdo desde qualification_rules
 * y los puntos de ascenso/descenso desde divisions (sistema de 2 niveles).
 */
export function resolveTableZones({
  competitionId,
  division = null,
  outgoingRules = [],
  competitionsMap = new Map(),
  totalTeams = 0,
}) {
  const rules = outgoingRules
    .filter((r) => r.sourceCompetitionId === competitionId)
    .sort((a, b) => Number(a.rankFrom) - Number(b.rankFrom));

  const legendItems = rules.map((r) => ({
    color: r.badgeColor || "#2878FF",
    label:
      r.label ||
      competitionsMap.get(r.targetCompetitionId)?.name ||
      r.targetCompetitionId,
    kind: "rule",
    rankFrom: Number(r.rankFrom),
    rankTo: Number(r.rankTo),
  }));

  const asc = Number(division?.ascensos) || 0;
  const desc = Number(division?.descensos) || 0;

  if (asc > 0) {
    legendItems.push({ color: "#22c55e", label: "Ascenso", kind: "promotion" });
  }
  if (desc > 0) {
    legendItems.push({
      color: "#ef4444",
      label: "Descenso",
      kind: "relegation",
    });
  }

  function getRowMeta(rank) {
    const matchedRule = rules.find(
      (r) => rank >= Number(r.rankFrom) && rank <= Number(r.rankTo),
    );
    let movement = null;
    let movementLabel = "";

    if (asc > 0 && rank <= asc) {
      movement = "promotion";
      movementLabel = "Zona de ascenso";
    } else if (desc > 0 && totalTeams > 0 && rank > totalTeams - desc) {
      movement = "relegation";
      movementLabel = "Zona de descenso";
    }

    const zoneColor = matchedRule
      ? matchedRule.badgeColor || "#2878FF"
      : movement === "promotion"
        ? "#22c55e"
        : movement === "relegation"
          ? "#ef4444"
          : "transparent";

    const zoneLabel = matchedRule
      ? matchedRule.label ||
        competitionsMap.get(matchedRule.targetCompetitionId)?.name ||
        "Clasificación"
      : movementLabel;

    return { zoneColor, zoneLabel, movement, movementLabel };
  }

  return { legendItems, getRowMeta };
}
