import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  query,
  where,
  setDoc,
  runTransaction,
  arrayUnion,
  arrayRemove,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { db } from "../firebase.js";
import {
  createDivisionDoc,
  createMovimientoDoc,
  createSeasonDoc,
} from "../models/schema.js";

export function subscribeSeasons(callback, onError) {
  return onSnapshot(
    collection(db, "seasons"),
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort(
          (a, b) =>
            (b.isActive === true ? 1 : 0) - (a.isActive === true ? 1 : 0),
        );
      callback(list);
    },
    onError,
  );
}

export async function createSeason(name) {
  const payload = createSeasonDoc({ name, isActive: true });
  const id = `season_${Date.now().toString(36)}`;
  await setDoc(doc(db, "seasons", id), payload);
  return { id, ...payload };
}

export function subscribeDivisions(seasonId, callback, onError) {
  if (!seasonId) {
    callback([]);
    return () => {};
  }
  const q = query(
    collection(db, "divisions"),
    where("seasonId", "==", seasonId),
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort(
          (a, b) =>
            Number(a.tier || 99) - Number(b.tier || 99) ||
            String(a.name).localeCompare(String(b.name), "es"),
        );
      callback(list);
    },
    onError,
  );
}

export function subscribeMovimientos(callback, onError) {
  return onSnapshot(
    collection(db, "movimientos"),
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => {
          const ta = a.fecha?.toMillis?.() || 0;
          const tb = b.fecha?.toMillis?.() || 0;
          return tb - ta;
        });
      callback(list);
    },
    onError,
  );
}

async function hasPlayedMatchesInDivision(divisionId) {
  const snap = await getDocs(
    query(collection(db, "matches"), where("divisionId", "==", divisionId)),
  );
  return snap.docs.some((d) => {
    const status = d.data()?.status;
    return status === "PLAYED" || status === "WALKOVER";
  });
}

export function validateOfficialPyramidWarnings(divisions) {
  const warnings = [];
  const oficiales = divisions
    .filter((d) => d.esOficial)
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

export async function createDivision(input) {
  const payload = createDivisionDoc(input);
  const slug =
    payload.name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 24) || "div";
  const id = `div_${slug}_${Date.now().toString(36)}`;
  await setDoc(doc(db, "divisions", id), payload);
  return { id, ...payload };
}

export async function updateDivision(divisionId, input) {
  if (!divisionId) throw new Error("Falta divisionId.");
  const played = await hasPlayedMatchesInDivision(divisionId);

  await runTransaction(db, async (tx) => {
    const divRef = doc(db, "divisions", divisionId);
    const snap = await tx.get(divRef);
    if (!snap.exists()) throw new Error("La división no existe.");
    const current = snap.data();

    const next = createDivisionDoc({
      ...current,
      ...input,
      seasonId: current.seasonId,
      teamIds: current.teamIds || [],
    });

    if (
      played &&
      Number(next.numeroEquipos) !== Number(current.numeroEquipos)
    ) {
      throw new Error(
        "Esta división ya tiene partidos jugados. El cambio de numeroEquipos solo aplica en la temporada siguiente.",
      );
    }
    if ((current.teamIds || []).length > next.numeroEquipos) {
      throw new Error(
        `Ya hay ${current.teamIds.length} equipos inscritos; quita equipos antes de bajar numeroEquipos a ${next.numeroEquipos}.`,
      );
    }

    tx.set(divRef, next);
  });
}

/**
 * Asigna un club a una división y le suma +presupuestoIngreso en una sola transacción.
 */
export async function assignTeamToDivision({ divisionId, teamId, seasonId }) {
  if (!divisionId || !teamId) throw new Error("Selecciona división y club.");

  if (await hasPlayedMatchesInDivision(divisionId)) {
    throw new Error(
      "No se pueden cambiar equipos porque esta división ya tiene partidos jugados.",
    );
  }

  // Obtener todas las divisiones de la temporada para verificar en transacción que el club no se duplique
  const seasonDivsSnap = await getDocs(
    query(collection(db, "divisions"), where("seasonId", "==", seasonId)),
  );
  const otherDivRefs = seasonDivsSnap.docs
    .filter((d) => d.id !== divisionId)
    .map((d) => doc(db, "divisions", d.id));

  await runTransaction(db, async (tx) => {
    const divRef = doc(db, "divisions", divisionId);
    const teamRef = doc(db, "teams", teamId);

    const [divSnap, teamSnap, ...otherSnaps] = await Promise.all([
      tx.get(divRef),
      tx.get(teamRef),
      ...otherDivRefs.map((r) => tx.get(r)),
    ]);

    if (!divSnap.exists()) throw new Error("La división no existe.");
    if (!teamSnap.exists()) throw new Error("El club no existe.");

    const div = divSnap.data();
    const team = teamSnap.data();
    const currentTeams = Array.isArray(div.teamIds) ? div.teamIds : [];
    const currentPlayers = Array.isArray(team.playerIds) ? team.playerIds : [];

    if (currentTeams.includes(teamId)) {
      throw new Error("Este club ya está asignado a esta división.");
    }
    if (currentTeams.length >= Number(div.numeroEquipos)) {
      throw new Error(
        `Cupo lleno: "${div.name}" admite máximo ${div.numeroEquipos} equipos.`,
      );
    }

    for (const oSnap of otherSnaps) {
      if (!oSnap.exists()) continue;
      const other = oSnap.data();
      if (
        div.esOficial &&
        other.esOficial &&
        Array.isArray(other.teamIds) &&
        other.teamIds.includes(teamId)
      ) {
        throw new Error(
          `"${team.name}" ya está asignado a la división oficial "${other.name}".`,
        );
      }
    }

    const bonus = Number(div.presupuestoIngreso) || 0;
    tx.update(divRef, { teamIds: arrayUnion(teamId) });

    if (bonus > 0) {
      const nuevoPresupuesto = (Number(team.presupuesto) || 0) + bonus;
      const movId = `mov_in_${divisionId}_${teamId}_${Date.now().toString(36)}`;
      const movPayload = createMovimientoDoc({
        teamId,
        monto: bonus,
        tipo: "ingreso",
        referencia: `Ingreso a división ${div.name}`,
        competitionId: div.competitionId || divisionId,
        fecha: Timestamp.now(),
      });
      tx.update(teamRef, { presupuesto: nuevoPresupuesto });
      tx.set(doc(db, "movimientos", movId), movPayload);
    }
  });
}

/**
 * Quita un club de la división y le resta -presupuestoIngreso (puede quedar en deuda).
 */
export async function removeTeamFromDivision({ divisionId, teamId }) {
  if (!divisionId || !teamId) throw new Error("Falta división o club.");

  if (await hasPlayedMatchesInDivision(divisionId)) {
    throw new Error(
      "No se puede quitar un club cuando la división ya tiene partidos jugados.",
    );
  }

  await runTransaction(db, async (tx) => {
    const divRef = doc(db, "divisions", divisionId);
    const teamRef = doc(db, "teams", teamId);
    const [divSnap, teamSnap] = await Promise.all([
      tx.get(divRef),
      tx.get(teamRef),
    ]);

    if (!divSnap.exists()) throw new Error("La división no existe.");
    if (!teamSnap.exists()) throw new Error("El club no existe.");

    const div = divSnap.data();
    const team = teamSnap.data();
    const currentTeams = Array.isArray(div.teamIds) ? div.teamIds : [];
    if (!currentTeams.includes(teamId)) {
      throw new Error("Este club no pertenece a la división.");
    }

    const bonus = Number(div.presupuestoIngreso) || 0;
    tx.update(divRef, { teamIds: arrayRemove(teamId) });

    if (bonus > 0) {
      const nuevoPresupuesto = (Number(team.presupuesto) || 0) - bonus;
      const movId = `mov_out_${divisionId}_${teamId}_${Date.now().toString(36)}`;
      const movPayload = createMovimientoDoc({
        teamId,
        monto: -bonus,
        tipo: "ajuste",
        referencia: `Salida de división ${div.name} (descuento de presupuesto de ingreso)`,
        competitionId: div.competitionId || divisionId,
        fecha: Timestamp.now(),
      });
      tx.update(teamRef, { presupuesto: nuevoPresupuesto });
      tx.set(doc(db, "movimientos", movId), movPayload);
    }
  });
}
