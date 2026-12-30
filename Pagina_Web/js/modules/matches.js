import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  where,
  writeBatch,
  runTransaction,
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { auth, db } from "../firebase.js";
import { getUserRole, isAdminRole } from "../config.js";
import {
  buildTeamStatsId,
  calculatePlayerEconomics,
  createMovimientoDoc,
  createTeamCompetitionStatsDoc,
  DEFAULT_MULTIPLICADOR_POSICION,
} from "../models/schema.js";
import { DEFAULT_LIGA_CONFIG } from "./configLiga.js";
import { generateRoundRobinMatches } from "./fixtureGenerator.js";

async function commitOperationsInChunks(operations, chunkSize = 450) {
  for (let i = 0; i < operations.length; i += chunkSize) {
    const batch = writeBatch(db);
    const slice = operations.slice(i, i + chunkSize);
    for (const op of slice) {
      if (op.type === "set") batch.set(op.ref, op.data);
      else if (op.type === "delete") batch.delete(op.ref);
      else if (op.type === "update") batch.update(op.ref, op.data);
    }
    await batch.commit();
  }
}

export function subscribeMatchesByCompetition(
  { seasonId, competitionId },
  callback,
  onError,
) {
  if (!seasonId || !competitionId) {
    callback([]);
    return () => {};
  }
  const q = query(
    collection(db, "matches"),
    where("seasonId", "==", seasonId),
    where("competitionId", "==", competitionId),
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort(
          (a, b) =>
            Number(a.matchday) - Number(b.matchday) ||
            String(a.id).localeCompare(String(b.id)),
        );
      callback(list);
    },
    onError,
  );
}

/**
 * Genera el calendario de una división validando numeroEquipos === teamIds.length
 * y bloqueando la regeneración si ya hay partidos jugados (PLAYED o WALKOVER).
 */
export async function generateDivisionSchedule({
  divisionId,
  isDoubleRound = false,
}) {
  if (!divisionId) throw new Error("Falta divisionId.");

  const divRef = doc(db, "divisions", divisionId);
  const divSnap = await getDoc(divRef);
  if (!divSnap.exists()) throw new Error("La división no existe.");

  const division = divSnap.data();
  const seasonId = division.seasonId;
  const competitionId = division.competitionId || divisionId;
  const teamIds = Array.isArray(division.teamIds) ? division.teamIds : [];

  if (teamIds.length !== Number(division.numeroEquipos)) {
    throw new Error(
      `No se puede generar calendario: "${division.name}" requiere ${division.numeroEquipos} equipos y tiene ${teamIds.length} asignados.`,
    );
  }

  // Verificar si ya existen partidos de esta competición
  const existingSnap = await getDocs(
    query(
      collection(db, "matches"),
      where("seasonId", "==", seasonId),
      where("competitionId", "==", competitionId),
    ),
  );

  const hasPlayed = existingSnap.docs.some((d) => {
    const st = d.data()?.status;
    return st === "PLAYED" || st === "WALKOVER";
  });
  if (hasPlayed) {
    throw new Error(
      "No se puede regenerar un calendario que ya tiene partidos jugados.",
    );
  }

  const { matches, totalRounds, totalMatchesPerTeam } =
    generateRoundRobinMatches({
      seasonId,
      competitionId,
      divisionId,
      teamIds,
      isDoubleRound,
    });

  const ops = [];
  // Limpiar únicamente partidos PENDING previos antes de escribir el nuevo fixture
  for (const d of existingSnap.docs) {
    ops.push({ type: "delete", ref: d.ref });
  }

  for (const m of matches) {
    ops.push({ type: "set", ref: doc(db, "matches", m.id), data: m.data });
  }

  const oldMatchIds = existingSnap.docs.map((d) => d.id);
  const teamSnaps = await Promise.all(
    teamIds.map((id) => getDoc(doc(db, "teams", id))),
  );

  teamIds.forEach((teamId, idx) => {
    const teamMatchIds = matches
      .filter(
        (m) => m.data.homeTeamId === teamId || m.data.awayTeamId === teamId,
      )
      .map((m) => m.id);
    const statsId = buildTeamStatsId(seasonId, competitionId, teamId);
    const statsData = createTeamCompetitionStatsDoc({
      seasonId,
      competitionId,
      divisionId,
      teamId,
      matchIds: teamMatchIds,
      totalMatches: totalMatchesPerTeam,
      playedMatches: 0,
    });
    ops.push({
      type: "set",
      ref: doc(db, "team_competition_stats", statsId),
      data: statsData,
    });

    const tSnap = teamSnaps[idx];
    if (tSnap.exists()) {
      const prev = Array.isArray(tSnap.data().matchIds)
        ? tSnap.data().matchIds
        : [];
      const nextMatchIds = [
        ...new Set([
          ...prev.filter((id) => !oldMatchIds.includes(id)),
          ...teamMatchIds,
        ]),
      ];
      ops.push({
        type: "update",
        ref: tSnap.ref,
        data: { matchIds: nextMatchIds },
      });
    }
  });

  await commitOperationsInChunks(ops);
  return {
    competitionId,
    totalMatches: matches.length,
    totalRounds,
    totalMatchesPerTeam,
  };
}

function computeTeamStatsFromMatches({
  seasonId,
  competitionId,
  divisionId,
  teamId,
  teamMatches,
  totalMatches,
  matchIds,
  partidosConfig = null,
}) {
  const pWin = Number(partidosConfig?.puntosVictoria ?? 3);
  const pDraw = Number(partidosConfig?.puntosEmpate ?? 1);
  const pLoss = Number(partidosConfig?.puntosDerrota ?? 0);
  let playedMatches = 0;
  let points = 0;
  let goalsFor = 0;
  let goalsAgainst = 0;
  let wins = 0;
  let draws = 0;
  let losses = 0;

  for (const m of teamMatches) {
    if (m.status !== "PLAYED" && m.status !== "WALKOVER") continue;
    if (typeof m.homeScore !== "number" || typeof m.awayScore !== "number")
      continue;

    const isHome = m.homeTeamId === teamId;
    const gf = isHome ? m.homeScore : m.awayScore;
    const gc = isHome ? m.awayScore : m.homeScore;

    playedMatches += 1;
    goalsFor += gf;
    goalsAgainst += gc;

    if (gf > gc) {
      wins += 1;
      points += pWin;
    } else if (gf < gc) {
      losses += 1;
      points += pLoss;
    } else {
      draws += 1;
      points += pDraw;
    }
  }

  const expectedTotal = Math.max(Number(totalMatches) || 0, teamMatches.length);
  return createTeamCompetitionStatsDoc({
    seasonId,
    competitionId,
    divisionId,
    teamId,
    matchIds: matchIds.length ? matchIds : teamMatches.map((m) => m.id),
    totalMatches: expectedTotal,
    playedMatches,
    points,
    goalsFor,
    goalsAgainst,
    wins,
    draws,
    losses,
  });
}

function normalizeMatchUpdate({
  homeTeamId,
  awayTeamId,
  homeScore,
  awayScore,
  status,
  walkoverWinner,
  winnerTeamId = null,
  events,
  partidosConfig = null,
}) {
  const woFavor = Number(partidosConfig?.walkoverGolesFavor ?? 3);
  const woContra = Number(partidosConfig?.walkoverGolesContra ?? 0);
  if (status === "PENDING") {
    return {
      homeScore: null,
      awayScore: null,
      winnerTeamId: null,
      status: "PENDING",
      events: [],
    };
  }
  if (homeTeamId === "TBD" || awayTeamId === "TBD") {
    throw new Error(
      "No se puede registrar resultado hasta que ambos clubes estén definidos.",
    );
  }

  let finalHome = null;
  let finalAway = null;
  let finalWinner = null;

  if (status === "WALKOVER") {
    if (walkoverWinner === "HOME") {
      finalHome = woFavor;
      finalAway = woContra;
      finalWinner = homeTeamId;
    } else if (walkoverWinner === "AWAY") {
      finalHome = woContra;
      finalAway = woFavor;
      finalWinner = awayTeamId;
    } else {
      throw new Error('Para WALKOVER indica walkoverWinner: "HOME" o "AWAY".');
    }
  } else if (status === "PLAYED") {
    const hs = Number(homeScore);
    const as = Number(awayScore);
    if (!Number.isInteger(hs) || hs < 0 || !Number.isInteger(as) || as < 0) {
      throw new Error("Los marcadores deben ser enteros >= 0.");
    }
    finalHome = hs;
    finalAway = as;
    if (hs > as) finalWinner = homeTeamId;
    else if (as > hs) finalWinner = awayTeamId;
    else if (
      winnerTeamId &&
      [homeTeamId, awayTeamId].includes(String(winnerTeamId))
    ) {
      finalWinner = String(winnerTeamId);
    }
  } else {
    throw new Error(`Estado inválido: ${status}`);
  }

  const cleanEvents = Array.isArray(events)
    ? events
        .filter((ev) => ev && ev.jugadorId && ev.teamId)
        .map((ev) => {
          const rawPts = ev.puntaje;
          const hasPts =
            rawPts !== null &&
            rawPts !== undefined &&
            String(rawPts).trim() !== "";
          const ptsNum = hasPts ? Number(rawPts) : null;
          if (hasPts && (!Number.isFinite(ptsNum) || ptsNum < 0)) {
            throw new Error("El puntaje de una incidencia debe ser >= 0.");
          }
          return {
            jugadorId: String(ev.jugadorId).trim(),
            teamId: [homeTeamId, awayTeamId].includes(String(ev.teamId))
              ? String(ev.teamId)
              : homeTeamId,
            goles: Math.max(0, parseInt(ev.goles, 10) || 0),
            asistencias: Math.max(0, parseInt(ev.asistencias, 10) || 0),
            paradas: Math.max(0, parseInt(ev.paradas, 10) || 0),
            puntaje: ptsNum === null ? null : Number(ptsNum.toFixed(2)),
          };
        })
        .filter(
          (ev) =>
            ev.goles > 0 ||
            ev.asistencias > 0 ||
            ev.paradas > 0 ||
            ev.puntaje !== null,
        )
    : [];

  return {
    homeScore: finalHome,
    awayScore: finalAway,
    winnerTeamId: finalWinner,
    status,
    events: cleanEvents,
  };
}

function resolveKnockoutTieWinner(tieMatches) {
  if (!tieMatches.length) return null;
  const isFinished = (m) =>
    (m.status === "PLAYED" || m.status === "WALKOVER") &&
    typeof m.homeScore === "number" &&
    typeof m.awayScore === "number";
  if (!tieMatches.every(isFinished)) return null;

  if (tieMatches.length === 1) {
    const m = tieMatches[0];
    if (m.homeScore > m.awayScore) return m.homeTeamId;
    if (m.awayScore > m.homeScore) return m.awayTeamId;
    return m.winnerTeamId || null;
  }

  const leg1 = tieMatches.find((m) => Number(m.leg) === 1) || tieMatches[0];
  const teamA = leg1.homeTeamId;
  const teamB = leg1.awayTeamId;
  let goalsA = 0;
  let goalsB = 0;

  for (const m of tieMatches) {
    if (m.homeTeamId === teamA) {
      goalsA += m.homeScore;
      goalsB += m.awayScore;
    } else {
      goalsB += m.homeScore;
      goalsA += m.awayScore;
    }
  }

  if (goalsA > goalsB) return teamA;
  if (goalsB > goalsA) return teamB;
  const lastLeg = tieMatches[tieMatches.length - 1];
  return lastLeg.winnerTeamId || leg1.winnerTeamId || null;
}

function sectorForPosition(pos, sectoresPuntos) {
  const key = String(pos || "").toUpperCase();
  if (key === "POR") return sectoresPuntos.portero;
  if (key === "DFC" || key === "LAT" || key === "DEF")
    return sectoresPuntos.defensa;
  if (key === "MCD" || key === "MC" || key === "MCO" || key === "MED")
    return sectoresPuntos.medio;
  return sectoresPuntos.delantero;
}

/**
 * En UNA transacción: guarda/edita/anula el partido y RECALCULA desde cero
 * las estadísticas de ambos equipos a partir de todos sus partidos en la competición.
 */
function expectedMatchPrize(
  patch,
  teamId,
  homeTeamId,
  awayTeamId,
  winPrize,
  drawPrize,
) {
  if (patch.status !== "PLAYED" && patch.status !== "WALKOVER") return 0;
  if (
    typeof patch.homeScore !== "number" ||
    typeof patch.awayScore !== "number"
  )
    return 0;
  if (patch.homeScore === patch.awayScore) return drawPrize;
  const isHomeWinner = patch.homeScore > patch.awayScore;
  if (teamId === homeTeamId && isHomeWinner) return winPrize;
  if (teamId === awayTeamId && !isHomeWinner) return winPrize;
  return 0;
}

/**
 * En UNA transacción: guarda/edita/anula el partido, RECALCULA stats de equipos y jugadores,
 * avanza llaves KNOCKOUT y (si payMatchPrizes=true) paga o ajusta premios sin duplicar.
 */
export async function recordMatchResult({
  matchId,
  homeScore = null,
  awayScore = null,
  status = "PLAYED",
  walkoverWinner = null,
  winnerTeamId = null,
  events = [],
  payMatchPrizes = null,
  ligaConfig = null,
}) {
  if (!matchId) throw new Error("Falta matchId.");

  const shouldPayPrizes =
    payMatchPrizes === null
      ? isAdminRole(getUserRole(auth.currentUser?.uid))
      : Boolean(payMatchPrizes);

  const matchRef = doc(db, "matches", matchId);
  const initialSnap = await getDoc(matchRef);
  if (!initialSnap.exists()) throw new Error("El partido no existe.");
  const baseMatch = initialSnap.data();

  const { seasonId, competitionId, divisionId, homeTeamId, awayTeamId } =
    baseMatch;

  const seasonMatchesSnap = await getDocs(
    query(collection(db, "matches"), where("seasonId", "==", seasonId)),
  );

  const existingMovsSnap = shouldPayPrizes
    ? await getDocs(
        query(collection(db, "movimientos"), where("matchId", "==", matchId)),
      )
    : null;

  const oldPlayerIds = (
    Array.isArray(baseMatch.events) ? baseMatch.events : []
  ).map((e) => String(e.jugadorId));
  const newPlayerIds = (Array.isArray(events) ? events : [])
    .map((e) => String(e?.jugadorId || ""))
    .filter(Boolean);
  const affectedPlayerIds = [...new Set([...oldPlayerIds, ...newPlayerIds])];

  const compMatchRefs = seasonMatchesSnap.docs
    .filter((d) => {
      const m = d.data();
      if (m.competitionId !== competitionId) return false;
      const sameTeams =
        m.homeTeamId === homeTeamId ||
        m.awayTeamId === homeTeamId ||
        m.homeTeamId === awayTeamId ||
        m.awayTeamId === awayTeamId;
      const sameTie = baseMatch.tieKey && m.tieKey === baseMatch.tieKey;
      return sameTeams || sameTie;
    })
    .map((d) => d.ref);

  const playerMatchRefs = affectedPlayerIds.length
    ? seasonMatchesSnap.docs
        .filter((d) => {
          const evs = Array.isArray(d.data()?.events) ? d.data().events : [];
          return evs.some((e) =>
            affectedPlayerIds.includes(String(e.jugadorId)),
          );
        })
        .map((d) => d.ref)
    : [];

  const allMatchRefMap = new Map();
  [...compMatchRefs, ...playerMatchRefs, matchRef].forEach((r) =>
    allMatchRefMap.set(r.id, r),
  );
  const allMatchRefs = [...allMatchRefMap.values()];

  const nextTargets = Array.isArray(baseMatch.nextMatchTargets)
    ? baseMatch.nextMatchTargets
    : [];
  const nextMatchRefs = nextTargets.map((t) => doc(db, "matches", t.matchId));

  const homeStatsRef =
    homeTeamId !== "TBD"
      ? doc(
          db,
          "team_competition_stats",
          buildTeamStatsId(seasonId, competitionId, homeTeamId),
        )
      : null;
  const awayStatsRef =
    awayTeamId !== "TBD"
      ? doc(
          db,
          "team_competition_stats",
          buildTeamStatsId(seasonId, competitionId, awayTeamId),
        )
      : null;

  const playerRefs = affectedPlayerIds.map((pid) => doc(db, "jugadores", pid));
  const homeTeamRef =
    homeTeamId !== "TBD" ? doc(db, "teams", homeTeamId) : null;
  const awayTeamRef =
    awayTeamId !== "TBD" ? doc(db, "teams", awayTeamId) : null;
  const compRef = shouldPayPrizes
    ? doc(db, "competitions", competitionId)
    : null;
  const movRefs = existingMovsSnap
    ? existingMovsSnap.docs.map((d) => d.ref)
    : [];

  await runTransaction(db, async (tx) => {
    // 1. TODAS las lecturas primero
    const [
      homeStatsSnap,
      awayStatsSnap,
      homeTeamSnap,
      awayTeamSnap,
      compSnap,
      matchSnaps,
      nextSnaps,
      playerSnaps,
      movSnaps,
    ] = await Promise.all([
      homeStatsRef ? tx.get(homeStatsRef) : Promise.resolve(null),
      awayStatsRef ? tx.get(awayStatsRef) : Promise.resolve(null),
      homeTeamRef ? tx.get(homeTeamRef) : Promise.resolve(null),
      awayTeamRef ? tx.get(awayTeamRef) : Promise.resolve(null),
      compRef ? tx.get(compRef) : Promise.resolve(null),
      Promise.all(allMatchRefs.map((r) => tx.get(r))),
      Promise.all(nextMatchRefs.map((r) => tx.get(r))),
      Promise.all(playerRefs.map((r) => tx.get(r))),
      Promise.all(movRefs.map((r) => tx.get(r))),
    ]);

    const currentTargetSnap = matchSnaps.find((s) => s.id === matchId);
    if (!currentTargetSnap || !currentTargetSnap.exists()) {
      throw new Error("El partido fue eliminado.");
    }

    const currentTarget = currentTargetSnap.data();
    const patch = normalizeMatchUpdate({
      homeTeamId: currentTarget.homeTeamId,
      awayTeamId: currentTarget.awayTeamId,
      homeScore,
      awayScore,
      status,
      walkoverWinner,
      winnerTeamId,
      events,
      partidosConfig: ligaConfig?.partidos || null,
    });

    const updatedMatch = { ...currentTarget, ...patch };
    const allSeasonMatches = matchSnaps
      .filter((s) => s.exists())
      .map((s) => ({
        id: s.id,
        ...(s.id === matchId ? updatedMatch : s.data()),
      }));

    const compMatches = allSeasonMatches.filter(
      (m) => m.competitionId === competitionId,
    );

    const knockoutUpdates = [];
    const addedNextIdsByTeam = new Map([
      [homeTeamId, new Set()],
      [awayTeamId, new Set()],
    ]);
    const removedNextIdsByTeam = new Map([
      [homeTeamId, new Set()],
      [awayTeamId, new Set()],
    ]);

    if (nextTargets.length > 0 && currentTarget.tieKey) {
      const tieMatches = compMatches.filter(
        (m) => m.tieKey === currentTarget.tieKey,
      );
      const winner = resolveKnockoutTieWinner(tieMatches);
      const slotValue = winner || "TBD";

      nextTargets.forEach((target, idx) => {
        const nSnap = nextSnaps[idx];
        if (!nSnap || !nSnap.exists()) return;
        const field = target.slot === "AWAY" ? "awayTeamId" : "homeTeamId";
        if (nSnap.data()[field] !== slotValue) {
          knockoutUpdates.push({
            ref: nSnap.ref,
            data: { [field]: slotValue },
          });
        }
        if (slotValue === homeTeamId) {
          addedNextIdsByTeam.get(homeTeamId).add(nSnap.id);
          removedNextIdsByTeam.get(awayTeamId).add(nSnap.id);
        } else if (slotValue === awayTeamId) {
          addedNextIdsByTeam.get(awayTeamId).add(nSnap.id);
          removedNextIdsByTeam.get(homeTeamId).add(nSnap.id);
        } else {
          removedNextIdsByTeam.get(homeTeamId).add(nSnap.id);
          removedNextIdsByTeam.get(awayTeamId).add(nSnap.id);
        }
      });
    }

    const mergeMatchIds = (prevList, baseMatches, teamId) => {
      const baseIds = baseMatches.map((m) => m.id);
      const prev = Array.isArray(prevList) ? prevList : [];
      const added = [...(addedNextIdsByTeam.get(teamId) || [])];
      const removed = removedNextIdsByTeam.get(teamId) || new Set();
      return [
        ...new Set(
          [...prev, ...baseIds, ...added].filter((id) => !removed.has(id)),
        ),
      ];
    };

    const homeTeamMatches = compMatches.filter(
      (m) => m.homeTeamId === homeTeamId || m.awayTeamId === homeTeamId,
    );
    const awayTeamMatches = compMatches.filter(
      (m) => m.homeTeamId === awayTeamId || m.awayTeamId === awayTeamId,
    );

    const nextHomeStats = homeStatsRef
      ? computeTeamStatsFromMatches({
          seasonId,
          competitionId,
          divisionId,
          teamId: homeTeamId,
          teamMatches: homeTeamMatches,
          matchIds: mergeMatchIds(
            homeStatsSnap?.data()?.matchIds,
            homeTeamMatches,
            homeTeamId,
          ),
          totalMatches: homeStatsSnap?.exists()
            ? homeStatsSnap.data().totalMatches
            : 0,
          partidosConfig: ligaConfig?.partidos || null,
        })
      : null;

    const nextAwayStats = awayStatsRef
      ? computeTeamStatsFromMatches({
          seasonId,
          competitionId,
          divisionId,
          teamId: awayTeamId,
          teamMatches: awayTeamMatches,
          matchIds: mergeMatchIds(
            awayStatsSnap?.data()?.matchIds,
            awayTeamMatches,
            awayTeamId,
          ),
          totalMatches: awayStatsSnap?.exists()
            ? awayStatsSnap.data().totalMatches
            : 0,
          partidosConfig: ligaConfig?.partidos || null,
        })
      : null;

    // Preparar actualizaciones unificadas de clubs (matchIds + presupuesto) y nuevos movimientos
    const teamUpdateMap = new Map();
    const movWrites = [];

    if (homeTeamSnap?.exists()) {
      teamUpdateMap.set(homeTeamId, {
        ref: homeTeamSnap.ref,
        data: {
          matchIds: mergeMatchIds(
            homeTeamSnap.data().matchIds,
            homeTeamMatches,
            homeTeamId,
          ),
        },
      });
    }
    if (awayTeamSnap?.exists()) {
      teamUpdateMap.set(awayTeamId, {
        ref: awayTeamSnap.ref,
        data: {
          matchIds: mergeMatchIds(
            awayTeamSnap.data().matchIds,
            awayTeamMatches,
            awayTeamId,
          ),
        },
      });
    }

    if (shouldPayPrizes && compSnap?.exists()) {
      const compData = compSnap.data();
      const winPrize = Number(compData.premios?.victoria) || 0;
      const drawPrize = Number(compData.premios?.empate) || 0;
      const compName = compData.name || competitionId;

      for (const [teamId, tSnap] of [
        [homeTeamId, homeTeamSnap],
        [awayTeamId, awayTeamSnap],
      ]) {
        if (!tSnap || !tSnap.exists()) continue;
        const expected = expectedMatchPrize(
          patch,
          teamId,
          homeTeamId,
          awayTeamId,
          winPrize,
          drawPrize,
        );
        const teamMovs = movSnaps.filter(
          (s) =>
            s.exists() &&
            s.data().teamId === teamId &&
            (s.data().tipo === "premio" || s.data().tipo === "ajuste"),
        );
        const netPaid = teamMovs.reduce(
          (sum, s) => sum + (Number(s.data().monto) || 0),
          0,
        );
        const delta = expected - netPaid;

        if (delta !== 0) {
          const currentBudget = Number(tSnap.data().presupuesto) || 0;
          const entry = teamUpdateMap.get(teamId) || {
            ref: tSnap.ref,
            data: {},
          };
          entry.data.presupuesto = currentBudget + delta;
          teamUpdateMap.set(teamId, entry);

          const isFirst = teamMovs.length === 0 && delta > 0;
          const movId = isFirst
            ? `premio_match_${matchId}_${teamId}`
            : `ajuste_match_${matchId}_${teamId}_v${teamMovs.length}`;

          movWrites.push({
            ref: doc(db, "movimientos", movId),
            data: createMovimientoDoc({
              teamId,
              monto: delta,
              tipo: isFirst ? "premio" : "ajuste",
              referencia: isFirst
                ? `Premio partido J${currentTarget.matchday} (${compName})`
                : `Ajuste marcador J${currentTarget.matchday} (${compName})`,
              competitionId,
              matchId,
            }),
          });
        }
      }
    }

    const activeCfg = ligaConfig || DEFAULT_LIGA_CONFIG;
    const ecCfg = activeCfg.economia || DEFAULT_LIGA_CONFIG.economia;
    const multPosCfg =
      activeCfg.multiplicadorPosicion || DEFAULT_MULTIPLICADOR_POSICION;
    const puntajeRef = Math.max(1, Number(ecCfg.puntajeReferencia ?? 1100));
    const impactoPct = Math.max(0.1, Number(ecCfg.impactoPuntajePct ?? 10));
    const maxDeltaPct = Number(ecCfg.cambioRendimientoMaxJornadaPct ?? 6);
    const minPerf = Number(ecCfg.rendimientoMin ?? 0.7);
    const maxPerf = Number(ecCfg.rendimientoMax ?? 1.5);

    const orderedSeasonMatches = [...allSeasonMatches].sort(
      (a, b) =>
        Number(a.matchday) - Number(b.matchday) ||
        String(a.id).localeCompare(String(b.id)),
    );

    const playerUpdates = [];
    playerSnaps.forEach((pSnap, idx) => {
      if (!pSnap.exists()) return;
      const pData = pSnap.data();
      const pid = affectedPlayerIds[idx];
      const seasonTotals = {
        partidos: 0,
        goles: 0,
        asistencias: 0,
        paradas: 0,
      };
      const posKey = String(pData.posicion || "").toUpperCase();
      const posMult = Number(multPosCfg[posKey] ?? 1);
      let nextPerf = Number(pData.rendimientoBase ?? 1);

      for (const m of orderedSeasonMatches) {
        if (m.status !== "PLAYED" && m.status !== "WALKOVER") continue;
        const evs = (Array.isArray(m.events) ? m.events : []).filter(
          (e) => String(e.jugadorId) === pid,
        );
        if (!evs.length) continue;

        let mG = 0,
          mA = 0,
          mP = 0;
        const ptsValues = [];
        seasonTotals.partidos += 1;
        for (const e of evs) {
          mG += Number(e.goles) || 0;
          mA += Number(e.asistencias) || 0;
          mP += Number(e.paradas) || 0;
          if (
            e.puntaje !== null &&
            e.puntaje !== undefined &&
            Number.isFinite(Number(e.puntaje))
          ) {
            ptsValues.push(Number(e.puntaje));
          }
        }
        seasonTotals.goles += mG;
        seasonTotals.asistencias += mA;
        seasonTotals.paradas += mP;

        if (ptsValues.length > 0) {
          const avgPts =
            ptsValues.reduce((sum, v) => sum + v, 0) / ptsValues.length;
          const puntajeAjustado = avgPts * posMult;
          const ratio = puntajeAjustado / puntajeRef;
          const deltaBrutoPct = (ratio - 1) * impactoPct;
          const deltaPct = Math.max(
            -maxDeltaPct,
            Math.min(maxDeltaPct, deltaBrutoPct),
          );
          nextPerf = Math.min(
            maxPerf,
            Math.max(minPerf, nextPerf + deltaPct / 100),
          );
        }
      }

      const econ = calculatePlayerEconomics({
        rango: pData.rango,
        rendimiento: nextPerf,
        rangoVerificadoEn: pData.rangoVerificadoEn,
        config: activeCfg,
      });

      const prevBySeason = { ...(pData.statsBySeason || {}) };
      prevBySeason[seasonId] = seasonTotals;

      const careerStats = { partidos: 0, goles: 0, asistencias: 0, paradas: 0 };
      for (const st of Object.values(prevBySeason)) {
        careerStats.partidos += Number(st?.partidos) || 0;
        careerStats.goles += Number(st?.goles) || 0;
        careerStats.asistencias += Number(st?.asistencias) || 0;
        careerStats.paradas += Number(st?.paradas) || 0;
      }

      playerUpdates.push({
        ref: pSnap.ref,
        data: {
          [`statsBySeason.${seasonId}`]: seasonTotals,
          careerStats,
          rendimiento: econ.rendimiento,
          grl: econ.grl,
          valor: econ.valor,
          clausula: econ.clausula,
        },
      });
    });

    // 2. TODAS las escrituras al final en UNA transacción
    tx.update(matchRef, patch);
    if (homeStatsRef && nextHomeStats) tx.set(homeStatsRef, nextHomeStats);
    if (awayStatsRef && nextAwayStats) tx.set(awayStatsRef, nextAwayStats);
    for (const u of knockoutUpdates) tx.update(u.ref, u.data);
    for (const tu of teamUpdateMap.values()) tx.update(tu.ref, tu.data);
    for (const mw of movWrites) tx.set(mw.ref, mw.data);
    for (const p of playerUpdates) tx.update(p.ref, p.data);
  });
}
