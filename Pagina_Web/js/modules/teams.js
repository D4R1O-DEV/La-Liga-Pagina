import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  query,
  where,
  setDoc,
  updateDoc,
  deleteDoc,
  runTransaction,
  arrayUnion,
  arrayRemove,
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { auth, db } from "../firebase.js";
import { getUserRole, isAdminRole } from "../config.js";
import { createTeamDoc } from "../models/schema.js";

function slugifyId(name) {
  const base =
    String(name || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 32) || "club";
  return `team_${base}_${Date.now().toString(36)}`;
}

export function subscribeTeams(callback, onError) {
  return onSnapshot(
    collection(db, "teams"),
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) =>
          String(a.name || "").localeCompare(String(b.name || ""), "es"),
        );
      callback(list);
    },
    onError,
  );
}

export function subscribeJugadores(callback, onError) {
  return onSnapshot(
    collection(db, "jugadores"),
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) =>
          String(a.apodo || a.robloxUser || "").localeCompare(
            String(b.apodo || b.robloxUser || ""),
            "es",
          ),
        );
      callback(list);
    },
    onError,
  );
}

export async function createTeam({
  name,
  logoUrl = "",
  primaryColor = "#EE1D23",
  discordRoleId = "",
  presidenteId = null,
  minJugadores = 8,
  maxJugadores = 12,
}) {
  const payload = createTeamDoc({
    name,
    logoUrl,
    primaryColor,
    discordRoleId,
    presidenteId,
    minJugadores,
    maxJugadores,
    presupuesto: 0,
    avisos: 0,
    playerIds: [],
  });
  const id = slugifyId(payload.name);
  await setDoc(doc(db, "teams", id), payload);
  return { id, ...payload };
}

export async function updateTeam(
  teamId,
  {
    name,
    logoUrl,
    primaryColor,
    discordRoleId,
    presidenteId,
    minJugadores,
    maxJugadores,
  },
) {
  if (!teamId) throw new Error("Falta teamId.");
  const cleanName = String(name ?? "").trim();
  if (!cleanName) throw new Error("El nombre del club es obligatorio.");
  const minJ = Number(minJugadores ?? 8);
  const maxJ = Number(maxJugadores ?? 12);
  if (
    !Number.isInteger(minJ) ||
    minJ < 1 ||
    !Number.isInteger(maxJ) ||
    maxJ < minJ
  ) {
    throw new Error(
      "minJugadores debe ser >= 1 y maxJugadores >= minJugadores.",
    );
  }
  await updateDoc(doc(db, "teams", teamId), {
    name: cleanName,
    logoUrl: String(logoUrl ?? "").trim(),
    primaryColor: String(primaryColor || "#EE1D23").trim(),
    discordRoleId: String(discordRoleId ?? "").trim(),
    presidenteId: presidenteId ? String(presidenteId).trim() : null,
    minJugadores: minJ,
    maxJugadores: maxJ,
  });
}

export async function deleteTeam(teamId) {
  if (!isAdminRole(getUserRole(auth.currentUser?.uid))) {
    throw new Error("Solo Admin/Owner puede eliminar clubes.");
  }
  if (!teamId) throw new Error("Falta teamId.");
  const [divSnap, compSnap] = await Promise.all([
    getDocs(
      query(
        collection(db, "divisions"),
        where("teamIds", "array-contains", teamId),
      ),
    ),
    getDocs(
      query(
        collection(db, "competitions"),
        where("participantTeamIds", "array-contains", teamId),
      ),
    ),
  ]);
  if (!divSnap.empty || !compSnap.empty) {
    throw new Error(
      "No se puede eliminar: primero quita al club de sus divisiones o competiciones.",
    );
  }
  const teamRef = doc(db, "teams", teamId);
  const jugadoresSnap = await getDocs(
    query(collection(db, "jugadores"), where("teamId", "==", teamId)),
  );
  if (!jugadoresSnap.empty) {
    throw new Error(
      "El club todavía tiene jugadores asignados. Quítalos antes de eliminarlo.",
    );
  }
  await deleteDoc(teamRef);
}

/**
 * Asigna un jugador libre a un club en transacción atómica,
 * validando maxJugadores si el club pertenece a una división activa.
 */
export async function assignPlayerToTeam({ teamId, discordId }) {
  if (!teamId || !discordId)
    throw new Error("Selecciona un club y un jugador.");

  await runTransaction(db, async (tx) => {
    const teamRef = doc(db, "teams", teamId);
    const jugadorRef = doc(db, "jugadores", discordId);
    const [teamSnap, jugadorSnap] = await Promise.all([
      tx.get(teamRef),
      tx.get(jugadorRef),
    ]);

    if (!teamSnap.exists()) throw new Error("El club no existe en Firestore.");
    if (!jugadorSnap.exists())
      throw new Error("El jugador no existe en Firestore.");

    const team = teamSnap.data();
    const jugador = jugadorSnap.data();
    const currentPlayers = Array.isArray(team.playerIds) ? team.playerIds : [];

    if (jugador.teamId && jugador.teamId !== teamId) {
      throw new Error(
        `El jugador ya pertenece a otro club (${jugador.teamId}).`,
      );
    }
    if (currentPlayers.includes(discordId)) {
      throw new Error("Este jugador ya está en la plantilla del club.");
    }

    const maxJ = Number(team.maxJugadores ?? 12);
    if (Number.isInteger(maxJ) && currentPlayers.length >= maxJ) {
      throw new Error(
        `Plantilla llena: "${team.name}" permite máximo ${maxJ} jugadores.`,
      );
    }

    tx.update(teamRef, { playerIds: arrayUnion(discordId) });
    tx.update(jugadorRef, { teamId, estado: "en_club" });
  });
}

/**
 * Quita un jugador del club y lo deja como agente libre en transacción atómica.
 */
export async function removePlayerFromTeam({ teamId, discordId }) {
  if (!teamId || !discordId) throw new Error("Falta club o jugador.");

  await runTransaction(db, async (tx) => {
    const teamRef = doc(db, "teams", teamId);
    const jugadorRef = doc(db, "jugadores", discordId);
    const [teamSnap, jugadorSnap] = await Promise.all([
      tx.get(teamRef),
      tx.get(jugadorRef),
    ]);

    if (!teamSnap.exists()) throw new Error("El club no existe.");
    if (!jugadorSnap.exists()) throw new Error("El jugador no existe.");

    tx.update(teamRef, { playerIds: arrayRemove(discordId) });
    tx.update(jugadorRef, { teamId: null, estado: "libre" });
  });
}
