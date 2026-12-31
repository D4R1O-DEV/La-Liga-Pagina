import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  where,
  setDoc,
  updateDoc,
  writeBatch,
  runTransaction,
  arrayUnion,
  arrayRemove,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { auth, db } from "../firebase.js";
import { getUserRole, isAdminRole, isStaffOrAdminRole } from "../config.js";
import {
  buildMatchId,
  buildTeamStatsId,
  createCompetitionDoc,
  createMatchDoc,
  createMovimientoDoc,
  createTeamCompetitionStatsDoc,
} from "../models/schema.js";
import { generateRoundRobinMatches } from "./fixtureGenerator.js";
import {
  calculatePlayerEconomics,
  createSeasonDoc,
  RANGO_BASE_EUROS,
} from "../models/schema.js";

export function subscribeCompetitions(seasonId, callback, onError) {
  if (!seasonId) {
    callback([]);
    return () => {};
  }
  const q = query(
    collection(db, "competitions"),
    where("seasonId", "==", seasonId),
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort(
          (a, b) =>
            String(a.type).localeCompare(String(b.type)) ||
            String(a.name).localeCompare(String(b.name), "es"),
        );
      callback(list);
    },
    onError,
  );
}

export async function createCompetition(input) {
  const payload = createCompetitionDoc(input);
  const slug =
    payload.name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 24) || "comp";
  const id = `comp_${slug}_${Date.now().toString(36)}`;
  await setDoc(doc(db, "competitions", id), payload);
  return { id, ...payload };
}

export async function updateCompetition(competitionId, input) {
  if (!competitionId) throw new Error("Falta competitionId.");
  const compRef = doc(db, "competitions", competitionId);
  const snap = await getDoc(compRef);
  if (!snap.exists()) throw new Error("La competición no existe.");

  const current = snap.data();
  const { hasPlayed } = await hasPlayedMatches(current.seasonId, competitionId);
  const nextFormat = input.format ?? current.format;
  const nextDouble =
    input.isDoubleRound !== undefined
      ? Boolean(input.isDoubleRound)
      : current.isDoubleRound;

  if (
    hasPlayed &&
    (nextFormat !== current.format || nextDouble !== current.isDoubleRound)
  ) {
    throw new Error(
      "No se puede cambiar formato ni ida/vuelta cuando ya hay partidos jugados.",
    );
  }

  const nextPayload = createCompetitionDoc({
    ...current,
    ...input,
    seasonId: current.seasonId,
    divisionId: current.divisionId || null,
    participantTeamIds: current.participantTeamIds || [],
    fixtureGenerated: current.fixtureGenerated || false,
  });

  await setDoc(compRef, nextPayload);
  return { id: competitionId, ...nextPayload };
}

/**
 * Promueve/vincula una división de W2 como competición LEAGUE para que tenga bloque propio,
 * premios por puesto y reglas de clasificación hacia copas.
 */
export async function syncDivisionAsLeagueCompetition({
  division,
  premios = {},
}) {
  if (!division?.id) throw new Error("Falta la división.");
  const compId = division.competitionId || division.id;

  const payload = createCompetitionDoc({
    seasonId: division.seasonId,
    name: division.name,
    type: "LEAGUE",
    format: "ROUND_ROBIN",
    isDoubleRound: false,
    maxParticipants: division.numeroEquipos,
    divisionId: division.id,
    themeSlug: "laliga",
    participantTeamIds: division.teamIds || [],
    premios: {
      porIngreso: division.presupuestoIngreso || 0,
      maxCampeon: premios.maxCampeon ?? 50_000_000,
      factorControl: premios.factorControl ?? 0.6,
      victoria: premios.victoria ?? 0,
      empate: premios.empate ?? 0,
    },
  });

  const batch = writeBatch(db);
  batch.set(doc(db, "competitions", compId), payload, { merge: true });
  if (division.competitionId !== compId) {
    batch.update(doc(db, "divisions", division.id), { competitionId: compId });
  }
  await batch.commit();
  return { id: compId, ...payload };
}

async function hasPlayedMatches(seasonId, competitionId) {
  const snap = await getDocs(
    query(
      collection(db, "matches"),
      where("seasonId", "==", seasonId),
      where("competitionId", "==", competitionId),
    ),
  );
  return {
    existingDocs: snap.docs,
    hasPlayed: snap.docs.some((d) =>
      ["PLAYED", "WALKOVER"].includes(d.data()?.status),
    ),
  };
}

export async function addParticipantToCompetition({ competitionId, teamId }) {
  if (!competitionId || !teamId)
    throw new Error("Selecciona competición y club.");

  const compRef = doc(db, "competitions", competitionId);
  const preComp = await getDoc(compRef);
  if (!preComp.exists()) throw new Error("La competición no existe.");
  const seasonId = preComp.data().seasonId;
  const { hasPlayed } = await hasPlayedMatches(seasonId, competitionId);
  if (hasPlayed)
    throw new Error(
      "No se pueden cambiar participantes: ya hay partidos jugados.",
    );

  const officialCompsSnap = preComp.data().esDivisionOficial
    ? await getDocs(
        query(
          collection(db, "competitions"),
          where("seasonId", "==", seasonId),
          where("esDivisionOficial", "==", true),
        ),
      )
    : null;
  const otherOfficialRefs = officialCompsSnap
    ? officialCompsSnap.docs
        .filter((d) => d.id !== competitionId)
        .map((d) => d.ref)
    : [];

  await runTransaction(db, async (tx) => {
    const teamRef = doc(db, "teams", teamId);
    const [compSnap, teamSnap, ...otherOfficialSnaps] = await Promise.all([
      tx.get(compRef),
      tx.get(teamRef),
      ...otherOfficialRefs.map((r) => tx.get(r)),
    ]);
    if (!compSnap.exists()) throw new Error("La competición no existe.");
    if (!teamSnap.exists()) throw new Error("El club no existe.");

    const comp = compSnap.data();
    const team = teamSnap.data();
    const participants = Array.isArray(comp.participantTeamIds)
      ? comp.participantTeamIds
      : [];

    if (participants.includes(teamId))
      throw new Error("El club ya participa en esta competición.");
    if (
      comp.maxParticipants &&
      participants.length >= Number(comp.maxParticipants)
    ) {
      throw new Error(
        `Cupo lleno: "${comp.name}" admite máximo ${comp.maxParticipants} clubes.`,
      );
    }
    if (comp.esDivisionOficial) {
      for (const oSnap of otherOfficialSnaps) {
        if (!oSnap.exists()) continue;
        const other = oSnap.data();
        if (
          other.esDivisionOficial &&
          Array.isArray(other.participantTeamIds) &&
          other.participantTeamIds.includes(teamId)
        ) {
          throw new Error(
            `"${team.name}" ya está inscrito en la división oficial "${other.name}".`,
          );
        }
      }
    }

    tx.update(compRef, { participantTeamIds: arrayUnion(teamId) });

    const bonus = Number(comp.premios?.porIngreso) || 0;
    if (bonus > 0) {
      const movId = `mov_in_${competitionId}_${teamId}_${Date.now().toString(36)}`;
      tx.update(teamRef, {
        presupuesto: (Number(team.presupuesto) || 0) + bonus,
      });
      tx.set(
        doc(db, "movimientos", movId),
        createMovimientoDoc({
          teamId,
          monto: bonus,
          tipo: "ingreso",
          referencia: `Ingreso a competición ${comp.name}`,
          competitionId,
          fecha: Timestamp.now(),
        }),
      );
    }
  });
}

export async function removeParticipantFromCompetition({
  competitionId,
  teamId,
}) {
  if (!competitionId || !teamId) throw new Error("Falta competición o club.");

  const compRef = doc(db, "competitions", competitionId);
  const preComp = await getDoc(compRef);
  if (!preComp.exists()) throw new Error("La competición no existe.");
  const { hasPlayed } = await hasPlayedMatches(
    preComp.data().seasonId,
    competitionId,
  );
  if (hasPlayed)
    throw new Error("No se pueden retirar clubes con partidos ya jugados.");

  await runTransaction(db, async (tx) => {
    const teamRef = doc(db, "teams", teamId);
    const [compSnap, teamSnap] = await Promise.all([
      tx.get(compRef),
      tx.get(teamRef),
    ]);
    if (!compSnap.exists() || !teamSnap.exists())
      throw new Error("Datos no encontrados.");

    const comp = compSnap.data();
    const team = teamSnap.data();
    const participants = Array.isArray(comp.participantTeamIds)
      ? comp.participantTeamIds
      : [];
    if (!participants.includes(teamId))
      throw new Error("El club no está inscrito.");

    tx.update(compRef, { participantTeamIds: arrayRemove(teamId) });

    const bonus = Number(comp.premios?.porIngreso) || 0;
    if (bonus > 0) {
      const movId = `mov_out_${competitionId}_${teamId}_${Date.now().toString(36)}`;
      tx.update(teamRef, {
        presupuesto: (Number(team.presupuesto) || 0) - bonus,
      });
      tx.set(
        doc(db, "movimientos", movId),
        createMovimientoDoc({
          teamId,
          monto: -bonus,
          tipo: "ajuste",
          referencia: `Salida de competición ${comp.name}`,
          competitionId,
          fecha: Timestamp.now(),
        }),
      );
    }
  });
}

function isPowerOfTwo(n) {
  return Number.isInteger(n) && n >= 2 && (n & (n - 1)) === 0;
}

function stageNameForMatchCount(matchCount) {
  if (matchCount === 1) return "F";
  if (matchCount === 2) return "SF";
  if (matchCount === 4) return "QF";
  if (matchCount === 8) return "R16";
  if (matchCount === 16) return "R32";
  return `R${matchCount * 2}`;
}

function generateKnockoutMatches({
  seasonId,
  competitionId,
  teamIds,
  isDoubleRound = false,
  shuffle = true,
}) {
  const n = teamIds.length;
  if (!isPowerOfTwo(n)) {
    throw new Error(
      `El formato eliminación directa requiere potencia de 2 (2, 4, 8, 16, 32). Inscritos: ${n}.`,
    );
  }

  const ordered = [...teamIds];
  if (shuffle) {
    for (let i = ordered.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
    }
  }

  const totalRounds = Math.log2(n);
  const matches = [];
  const roundSlots = []; // Por ronda: array de cruces [{ tieKey, stage, matchday, leg1Id, leg2Id, twoLegs }]
  let currentMatchday = 1;

  // Primero creamos la estructura vacía de IDs de todas las rondas para enlazar nextMatchTargets.
  // Los partidos de ida y vuelta de una misma fase comparten el mismo matchday secuencial.
  for (let r = 0; r < totalRounds; r++) {
    const tiesCount = n / Math.pow(2, r + 1);
    const stage = stageNameForMatchCount(tiesCount);
    const isFinal = tiesCount === 1;
    const twoLegs = isDoubleRound && !isFinal;
    const mdRound = currentMatchday++;

    const ties = [];
    for (let t = 0; t < tiesCount; t++) {
      const tieKey = `${stage}_${t + 1}`;
      const leg1Id = `${seasonId}_${competitionId}_ko_${tieKey}_l1`;
      const leg2Id = twoLegs
        ? `${seasonId}_${competitionId}_ko_${tieKey}_l2`
        : null;
      ties.push({ tieKey, stage, matchday: mdRound, leg1Id, leg2Id, twoLegs });
    }
    roundSlots.push(ties);
  }

  for (let r = 0; r < roundSlots.length; r++) {
    const ties = roundSlots[r];
    const nextRound = roundSlots[r + 1] || null;

    ties.forEach((tie, tIdx) => {
      const home = r === 0 ? ordered[tIdx * 2] : "TBD";
      const away = r === 0 ? ordered[tIdx * 2 + 1] : "TBD";

      const nextMatchTargets = [];
      if (nextRound) {
        const targetTie = nextRound[Math.floor(tIdx / 2)];
        const slot = tIdx % 2 === 0 ? "HOME" : "AWAY";
        nextMatchTargets.push({ matchId: targetTie.leg1Id, slot });
        if (targetTie.leg2Id) {
          nextMatchTargets.push({
            matchId: targetTie.leg2Id,
            slot: slot === "HOME" ? "AWAY" : "HOME",
          });
        }
      }

      matches.push({
        id: tie.leg1Id,
        data: createMatchDoc({
          seasonId,
          competitionId,
          divisionId: null,
          matchday: tie.matchday,
          stage: tie.stage,
          tieKey: tie.tieKey,
          leg: 1,
          homeTeamId: home,
          awayTeamId: away,
          nextMatchTargets,
          status: "PENDING",
        }),
      });

      if (tie.twoLegs) {
        matches.push({
          id: tie.leg2Id,
          data: createMatchDoc({
            seasonId,
            competitionId,
            divisionId: null,
            matchday: tie.matchday,
            stage: tie.stage,
            tieKey: tie.tieKey,
            leg: 2,
            homeTeamId: away,
            awayTeamId: home,
            nextMatchTargets,
            status: "PENDING",
          }),
        });
      }
    });
  }

  return { matches, totalRounds: currentMatchday - 1 };
}

/**
 * Genera el fixture/cuadro de cualquier competición según su formato.
 */
export async function generateCompetitionFixtures({
  competitionId,
  shuffle = true,
  groupCount = 2,
}) {
  const compRef = doc(db, "competitions", competitionId);
  const compSnap = await getDoc(compRef);
  if (!compSnap.exists()) throw new Error("La competición no existe.");

  const comp = compSnap.data();
  const { seasonId, format, isDoubleRound, maxParticipants, divisionId } = comp;
  const teamIds = Array.isArray(comp.participantTeamIds)
    ? comp.participantTeamIds
    : [];

  if (maxParticipants && teamIds.length !== Number(maxParticipants)) {
    throw new Error(
      `Faltan equipos: inscritos ${teamIds.length} de ${maxParticipants}.`,
    );
  }

  const { existingDocs, hasPlayed } = await hasPlayedMatches(
    seasonId,
    competitionId,
  );
  if (hasPlayed) {
    throw new Error(
      "No se puede regenerar: esta competición ya tiene partidos jugados.",
    );
  }

  let generatedMatches = [];
  const expectedMatchesPerTeam = new Map(teamIds.map((id) => [id, 0]));

  if (format === "ROUND_ROBIN") {
    const rr = generateRoundRobinMatches({
      seasonId,
      competitionId,
      divisionId: divisionId || null,
      teamIds,
      isDoubleRound,
    });
    generatedMatches = rr.matches;
    teamIds.forEach((id) =>
      expectedMatchesPerTeam.set(id, rr.totalMatchesPerTeam),
    );
  } else if (format === "KNOCKOUT") {
    const ko = generateKnockoutMatches({
      seasonId,
      competitionId,
      teamIds,
      isDoubleRound,
      shuffle,
    });
    generatedMatches = ko.matches;
    // En eliminación directa inicia con 1 o 2 partidos asegurados en su ronda inicial
    const initialMatches = isDoubleRound ? 2 : 1;
    teamIds.forEach((id) => expectedMatchesPerTeam.set(id, initialMatches));
  } else if (format === "GROUP_AND_KNOCKOUT") {
    const gCount = Number(groupCount) || 2;
    if (teamIds.length < 4 || teamIds.length % gCount !== 0) {
      throw new Error(
        `Para ${gCount} grupos, la cantidad de equipos (${teamIds.length}) debe ser divisible entre ${gCount}.`,
      );
    }
    const perGroup = teamIds.length / gCount;
    if (perGroup < 2 || perGroup % 2 !== 0) {
      throw new Error(
        `Cada grupo debe tener cantidad PAR >= 2 de equipos (actual: ${perGroup}).`,
      );
    }

    const pool = [...teamIds];
    if (shuffle) {
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
    }

    for (let g = 0; g < gCount; g++) {
      const letter = String.fromCharCode(65 + g);
      const groupTeams = pool.slice(g * perGroup, (g + 1) * perGroup);
      const rr = generateRoundRobinMatches({
        seasonId,
        competitionId,
        divisionId: null,
        teamIds: groupTeams,
        isDoubleRound,
      });
      rr.matches.forEach((m) => {
        generatedMatches.push({
          id: `${m.id}_g${letter}`,
          data: { ...m.data, stage: `GRUPO_${letter}` },
        });
      });
      groupTeams.forEach((id) =>
        expectedMatchesPerTeam.set(id, rr.totalMatchesPerTeam),
      );
    }
  }

  const oldMatchIds = existingDocs.map((d) => d.id);
  const assignedMatchIdsByTeam = new Map(teamIds.map((id) => [id, []]));
  for (const m of generatedMatches) {
    if (
      m.data.homeTeamId !== "TBD" &&
      assignedMatchIdsByTeam.has(m.data.homeTeamId)
    ) {
      assignedMatchIdsByTeam.get(m.data.homeTeamId).push(m.id);
    }
    if (
      m.data.awayTeamId !== "TBD" &&
      assignedMatchIdsByTeam.has(m.data.awayTeamId)
    ) {
      assignedMatchIdsByTeam.get(m.data.awayTeamId).push(m.id);
    }
  }

  const teamSnaps = await Promise.all(
    teamIds.map((id) => getDoc(doc(db, "teams", id))),
  );
  const ops = [];

  existingDocs.forEach((d) => ops.push({ type: "delete", ref: d.ref }));
  generatedMatches.forEach((m) =>
    ops.push({ type: "set", ref: doc(db, "matches", m.id), data: m.data }),
  );

  teamIds.forEach((teamId, idx) => {
    const teamMatchIds = assignedMatchIdsByTeam.get(teamId) || [];
    const statsId = buildTeamStatsId(seasonId, competitionId, teamId);
    ops.push({
      type: "set",
      ref: doc(db, "team_competition_stats", statsId),
      data: createTeamCompetitionStatsDoc({
        seasonId,
        competitionId,
        divisionId: divisionId || null,
        teamId,
        matchIds: teamMatchIds,
        totalMatches: Math.max(
          expectedMatchesPerTeam.get(teamId) || 0,
          teamMatchIds.length,
        ),
        playedMatches: 0,
      }),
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

  for (let i = 0; i < ops.length; i += 450) {
    const batch = writeBatch(db);
    for (const op of ops.slice(i, i + 450)) {
      if (op.type === "delete") batch.delete(op.ref);
      else if (op.type === "update") batch.update(op.ref, op.data);
      else batch.set(op.ref, op.data);
    }
    await batch.commit();
  }

  await setDoc(
    compRef,
    { fixtureGenerated: true, currentMatchday: 1 },
    { merge: true },
  );
  return { totalMatches: generatedMatches.length, currentMatchday: 1 };
}

/**
 * Avanza currentMatchday en +1 validando que existan partidos en esa siguiente jornada/ronda.
 * Compatible con competiciones ROUND_ROBIN, KNOCKOUT y copas previas ya creadas.
 */
export async function advanceCompetitionMatchday(competitionId) {
  const uid = auth.currentUser?.uid || "";
  if (!isStaffOrAdminRole(getUserRole(uid))) {
    throw new Error("No tienes permisos para avanzar la jornada o ronda.");
  }
  if (!competitionId) throw new Error("Falta competitionId.");

  const compRef = doc(db, "competitions", competitionId);
  const compSnap = await getDoc(compRef);
  if (!compSnap.exists()) throw new Error("La competición no existe.");

  const comp = compSnap.data();
  const currentMd = Math.max(1, Number(comp.currentMatchday) || 1);
  const nextMd = currentMd + 1;

  const matchesSnap = await getDocs(
    query(
      collection(db, "matches"),
      where("seasonId", "==", comp.seasonId),
      where("competitionId", "==", competitionId),
    ),
  );
  const nextMatches = matchesSnap.docs.filter(
    (d) => (Number(d.data().matchday) || 1) === nextMd,
  );
  if (!nextMatches.length) {
    throw new Error(
      `No existen partidos en la jornada/ronda ${nextMd}. Ya estás en la última fase disponible.`,
    );
  }

  await updateDoc(compRef, { currentMatchday: nextMd });
  return {
    previousMatchday: currentMd,
    currentMatchday: nextMd,
    nextMatchCount: nextMatches.length,
  };
}

export function validateOfficialPyramidWarnings(competitions) {
  const warnings = [];
  const oficiales = competitions
    .filter((c) => c.esDivisionOficial)
    .sort((a, b) => Number(a.tier) - Number(b.tier));

  for (let i = 0; i < oficiales.length - 1; i++) {
    const upper = oficiales[i];
    const lower = oficiales[i + 1];
    if (Number(upper.descensos) !== Number(lower.ascensos)) {
      warnings.push(
        `"${upper.name}" (Tier ${upper.tier}) tiene ${upper.descensos} descensos, pero "${lower.name}" (Tier ${lower.tier}) tiene ${lower.ascensos} ascensos.`,
      );
    }
  }
  return warnings;
}

/**
 * Crea una nueva temporada activa, reinicia statsBySeason[newSeasonId] a 0
 * y aplica la retención configurable sobre la diferencia entre valorActual y base:
 * nuevoValor = base + (valorActual - base) * (retentionPct / 100).
 */
export async function startNewSeasonWithTransition({
  name,
  retentionPct = 50,
  ligaConfig = null,
}) {
  const cleanName = String(name || "").trim();
  if (!cleanName) throw new Error("Escribe el nombre de la nueva temporada.");
  const pct = Number(retentionPct);
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
    throw new Error("El porcentaje de retención debe estar entre 0 y 100.");
  }

  const newSeasonId = `season_${Date.now().toString(36)}`;
  const [seasonsSnap, jugadoresSnap] = await Promise.all([
    getDocs(collection(db, "seasons")),
    getDocs(collection(db, "jugadores")),
  ]);

  const ops = [];
  for (const sDoc of seasonsSnap.docs) {
    if (sDoc.data()?.isActive) {
      ops.push({ type: "update", ref: sDoc.ref, data: { isActive: false } });
    }
  }
  ops.push({
    type: "set",
    ref: doc(db, "seasons", newSeasonId),
    data: createSeasonDoc({ name: cleanName, isActive: true }),
  });

  const baseMap = ligaConfig?.basePorRango || RANGO_BASE_EUROS;
  const minPerf = Number(ligaConfig?.economia?.rendimientoMin ?? 0.7);
  const maxPerf = Number(ligaConfig?.economia?.rendimientoMax ?? 1.5);
  const now = Timestamp.now();

  for (const jDoc of jugadoresSnap.docs) {
    const j = jDoc.data();
    const base = baseMap[j.rango] ?? RANGO_BASE_EUROS[j.rango] ?? 1_000_000;
    const currentValor = Number(j.valor) || base;
    const currentPerf = Number.isFinite(Number(j.rendimiento))
      ? Number(j.rendimiento)
      : base > 0
        ? currentValor / base
        : 1;
    const nextPerf = Math.min(
      maxPerf,
      Math.max(
        minPerf,
        Number((1 + (currentPerf - 1) * (pct / 100)).toFixed(4)),
      ),
    );

    const econ = calculatePlayerEconomics({
      rango: j.rango,
      rendimiento: nextPerf,
      rangoVerificadoEn: j.rangoVerificadoEn,
      config: ligaConfig,
    });

    ops.push({
      type: "update",
      ref: jDoc.ref,
      data: {
        rendimientoBase: econ.rendimiento,
        rendimiento: econ.rendimiento,
        grl: econ.grl,
        valor: econ.valor,
        clausula: econ.clausula,
        [`statsBySeason.${newSeasonId}`]: {
          partidos: 0,
          goles: 0,
          asistencias: 0,
          paradas: 0,
        },
      },
    });

    if (econ.valor !== currentValor) {
      const histRef = doc(
        db,
        "jugadores",
        jDoc.id,
        "historial",
        `trans_${newSeasonId}`,
      );
      ops.push({
        type: "set",
        ref: histRef,
        data: {
          tipo: "valor",
          antes: currentValor,
          despues: econ.valor,
          grlDespues: econ.grl,
          referencia: `Transición a ${cleanName} (${pct}% retención)`,
          fecha: now,
        },
      });
    }
  }

  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    for (const op of ops.slice(i, i + 400)) {
      if (op.type === "update") batch.update(op.ref, op.data);
      else batch.set(op.ref, op.data);
    }
    await batch.commit();
  }

  return { newSeasonId, adjustedPlayers: jugadoresSnap.size };
}

/**
 * Elimina una temporada y sus competiciones, partidos, stats y reglas asociadas.
 * Conserva intactos los clubes y jugadores (limpiando solo sus matchIds y statsBySeason de esa temporada).
 */
export async function deleteSeasonCascade(seasonId) {
  if (!isAdminRole(getUserRole(auth.currentUser?.uid))) {
    throw new Error("Solo Admin/Owner puede eliminar temporadas.");
  }
  if (!seasonId) throw new Error("Falta seasonId.");

  const [
    compsSnap,
    matchesSnap,
    statsSnap,
    rulesSnap,
    teamsSnap,
    jugadoresSnap,
  ] = await Promise.all([
    getDocs(
      query(collection(db, "competitions"), where("seasonId", "==", seasonId)),
    ),
    getDocs(
      query(collection(db, "matches"), where("seasonId", "==", seasonId)),
    ),
    getDocs(
      query(
        collection(db, "team_competition_stats"),
        where("seasonId", "==", seasonId),
      ),
    ),
    getDocs(
      query(
        collection(db, "qualification_rules"),
        where("seasonId", "==", seasonId),
      ),
    ),
    getDocs(collection(db, "teams")),
    getDocs(collection(db, "jugadores")),
  ]);

  const deletedMatchIds = new Set(matchesSnap.docs.map((d) => d.id));
  const ops = [];

  compsSnap.docs.forEach((d) => ops.push({ type: "delete", ref: d.ref }));
  matchesSnap.docs.forEach((d) => ops.push({ type: "delete", ref: d.ref }));
  statsSnap.docs.forEach((d) => ops.push({ type: "delete", ref: d.ref }));
  rulesSnap.docs.forEach((d) => ops.push({ type: "delete", ref: d.ref }));
  ops.push({ type: "delete", ref: doc(db, "seasons", seasonId) });

  for (const tDoc of teamsSnap.docs) {
    const mIds = Array.isArray(tDoc.data().matchIds)
      ? tDoc.data().matchIds
      : [];
    const filtered = mIds.filter((id) => !deletedMatchIds.has(id));
    if (filtered.length !== mIds.length) {
      ops.push({ type: "update", ref: tDoc.ref, data: { matchIds: filtered } });
    }
  }

  for (const jDoc of jugadoresSnap.docs) {
    const bySeason = { ...(jDoc.data().statsBySeason || {}) };
    if (!(seasonId in bySeason)) continue;
    delete bySeason[seasonId];
    const careerStats = { partidos: 0, goles: 0, asistencias: 0, paradas: 0 };
    for (const st of Object.values(bySeason)) {
      careerStats.partidos += Number(st?.partidos) || 0;
      careerStats.goles += Number(st?.goles) || 0;
      careerStats.asistencias += Number(st?.asistencias) || 0;
      careerStats.paradas += Number(st?.paradas) || 0;
    }
    ops.push({
      type: "update",
      ref: jDoc.ref,
      data: { statsBySeason: bySeason, careerStats },
    });
  }

  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    for (const op of ops.slice(i, i + 400)) {
      if (op.type === "delete") batch.delete(op.ref);
      else batch.update(op.ref, op.data);
    }
    await batch.commit();
  }

  return {
    deletedDocs:
      compsSnap.size + matchesSnap.size + statsSnap.size + rulesSnap.size + 1,
  };
}

/**
 * Elimina una competición individual junto con sus partidos, stats de equipos,
 * reglas de clasificación (origen o destino) y referencias en teams.matchIds.
 * Conserva intactos los clubes, jugadores y movimientos económicos previos.
 */
export async function deleteCompetitionCascade(competitionId) {
  if (!isAdminRole(getUserRole(auth.currentUser?.uid))) {
    throw new Error("Solo Admin/Owner puede eliminar competiciones.");
  }
  if (!competitionId) throw new Error("Falta competitionId.");

  const compRef = doc(db, "competitions", competitionId);
  const compSnap = await getDoc(compRef);
  if (!compSnap.exists()) throw new Error("La competición no existe.");
  const compData = compSnap.data();

  const [
    matchesSnap,
    statsSnap,
    srcRulesSnap,
    tgtRulesSnap,
    teamsSnap,
  ] = await Promise.all([
    getDocs(
      query(
        collection(db, "matches"),
        where("competitionId", "==", competitionId),
      ),
    ),
    getDocs(
      query(
        collection(db, "team_competition_stats"),
        where("competitionId", "==", competitionId),
      ),
    ),
    getDocs(
      query(
        collection(db, "qualification_rules"),
        where("sourceCompetitionId", "==", competitionId),
      ),
    ),
    getDocs(
      query(
        collection(db, "qualification_rules"),
        where("targetCompetitionId", "==", competitionId),
      ),
    ),
    getDocs(collection(db, "teams")),
  ]);

  const deletedMatchIds = new Set(matchesSnap.docs.map((d) => d.id));
  const ruleRefsMap = new Map();
  [...srcRulesSnap.docs, ...tgtRulesSnap.docs].forEach((d) =>
    ruleRefsMap.set(d.id, d.ref),
  );

  const ops = [];
  matchesSnap.docs.forEach((d) => ops.push({ type: "delete", ref: d.ref }));
  statsSnap.docs.forEach((d) => ops.push({ type: "delete", ref: d.ref }));
  ruleRefsMap.forEach((ref) => ops.push({ type: "delete", ref }));
  ops.push({ type: "delete", ref: compRef });

  if (deletedMatchIds.size > 0) {
    for (const tDoc of teamsSnap.docs) {
      const mIds = Array.isArray(tDoc.data().matchIds)
        ? tDoc.data().matchIds
        : [];
      const filtered = mIds.filter((id) => !deletedMatchIds.has(id));
      if (filtered.length !== mIds.length) {
        ops.push({
          type: "update",
          ref: tDoc.ref,
          data: { matchIds: filtered },
        });
      }
    }
  }

  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    for (const op of ops.slice(i, i + 400)) {
      if (op.type === "delete") batch.delete(op.ref);
      else batch.update(op.ref, op.data);
    }
    await batch.commit();
  }

  return {
    name: compData.name || competitionId,
    deletedMatches: matchesSnap.size,
    deletedStats: statsSnap.size,
    deletedRules: ruleRefsMap.size,
  };
}
