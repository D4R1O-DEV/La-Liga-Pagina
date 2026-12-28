import { doc, getDoc, writeBatch, Timestamp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { db } from "../firebase.js";
import { createSeasonDoc, createTeamDoc, createJugadorDoc } from "../models/schema.js";

const SAMPLE_SEASON_ID = "season_test_1";

const SAMPLE_PLAYERS = [
    { discordId: "100000000000000001", discordUser: "portero_uno#0", robloxId: "9001", robloxUser: "KeeperPro99", apodo: "KeeperPro", posicion: "POR", rango: "oro", rendimiento: 1.1, teamId: "team_test_1", stats: { partidos: 3, goles: 0, asistencias: 0, paradas: 14 } },
    { discordId: "100000000000000002", discordUser: "nueve_letal#0", robloxId: "9002", robloxUser: "StrikerX_IS", apodo: "StrikerX", posicion: "DEL", rango: "allstar", rendimiento: 1.25, teamId: "team_test_1", stats: { partidos: 3, goles: 5, asistencias: 2, paradas: 0 } },
    { discordId: "100000000000000003", discordUser: "muro_def#0", robloxId: "9003", robloxUser: "WallDef_RBX", apodo: "WallDef", posicion: "DEF", rango: "plata", rendimiento: 1.0, teamId: "team_test_2", stats: { partidos: 2, goles: 1, asistencias: 1, paradas: 0 } },
    { discordId: "100000000000000004", discordUser: "magia_10#0", robloxId: "9004", robloxUser: "Playmaker10", apodo: "El 10", posicion: "MED", rango: "leyenda", rendimiento: 1.15, teamId: "team_test_2", stats: { partidos: 2, goles: 2, asistencias: 4, paradas: 0 } },
    { discordId: "100000000000000005", discordUser: "rayo_del#0", robloxId: "9005", robloxUser: "RayoBlox", apodo: "Rayo", posicion: "DEL", rango: "oro", rendimiento: 0.95, teamId: "team_test_3", stats: { partidos: 1, goles: 1, asistencias: 0, paradas: 0 } },
    { discordId: "100000000000000006", discordUser: "guante_azul#0", robloxId: "9006", robloxUser: "BlueGloveGK", apodo: "BlueGK", posicion: "POR", rango: "plata", rendimiento: 1.05, teamId: "team_test_3", stats: { partidos: 1, goles: 0, asistencias: 0, paradas: 6 } },
    { discordId: "100000000000000007", discordUser: "capitan_med#0", robloxId: "9007", robloxUser: "MidMaestro", apodo: "Maestro", posicion: "MED", rango: "clase_mundial", rendimiento: 1.0, teamId: "team_test_4", stats: { partidos: 0, goles: 0, asistencias: 0, paradas: 0 } },
    { discordId: "100000000000000008", discordUser: "torre_def#0", robloxId: "9008", robloxUser: "TorreRBX", apodo: "Torre", posicion: "DEF", rango: "bronce", rendimiento: 1.0, teamId: "team_test_4", stats: { partidos: 0, goles: 0, asistencias: 0, paradas: 0 } },
    { discordId: "100000000000000009", discordUser: "agente_libre1#0", robloxId: "9009", robloxUser: "FreeAgentAce", apodo: "Ace", posicion: "DEL", rango: "oro", rendimiento: 1.0, teamId: null, estado: "libre", stats: { partidos: 0, goles: 0, asistencias: 0, paradas: 0 } },
    { discordId: "100000000000000010", discordUser: "agente_libre2#0", robloxId: "9010", robloxUser: "FreeKeeper01", apodo: "FreeGK", posicion: "POR", rango: "bronce", rendimiento: 0.9, teamId: null, estado: "libre", stats: { partidos: 0, goles: 0, asistencias: 0, paradas: 0 } }
];

const SAMPLE_TEAMS = [
    { id: "team_test_1", name: "Atlético Illegal", primaryColor: "#EE1D23", discordRoleId: "1300000000000000001" },
    { id: "team_test_2", name: "Real Roblox FC", primaryColor: "#1D4ED8", discordRoleId: "1300000000000000002" },
    { id: "team_test_3", name: "Bloxburg United", primaryColor: "#10B981", discordRoleId: "1300000000000000003" },
    { id: "team_test_4", name: "Titanes del Servidor", primaryColor: "#F59E0B", discordRoleId: "1300000000000000004" }
];

export async function seedSampleData({ dryRun = true } = {}) {
    const now = Timestamp.now();
    const jugadoresDocs = SAMPLE_PLAYERS.map(p => createJugadorDoc({ ...p, rangoVerificadoEn: now }));
    const teamDocs = SAMPLE_TEAMS.map(t => {
        const assignedPlayerIds = jugadoresDocs
            .filter(j => j.teamId === t.id)
            .map(j => j.discordId);
        return {
            id: t.id,
            data: createTeamDoc({
                name: t.name,
                logoUrl: "",
                primaryColor: t.primaryColor,
                discordRoleId: t.discordRoleId,
                presupuesto: 0,
                playerIds: assignedPlayerIds,
                createdAt: now
            })
        };
    });

    const seasonDoc = createSeasonDoc({ name: "Temporada 1 (Pruebas)", isActive: true, createdAt: now });
    const marketSummaryDoc = {
        updatedAt: now,
        total: jugadoresDocs.length,
        jugadores: jugadoresDocs.map(j => ({
            discordId: j.discordId,
            discordUser: j.discordUser,
            robloxUser: j.robloxUser,
            apodo: j.apodo,
            posicion: j.posicion,
            rango: j.rango,
            valor: j.valor,
            clausula: j.clausula,
            teamId: j.teamId,
            estado: j.estado,
            stats: j.stats
        }))
    };

    const report = {
        dryRun,
        created: [],
        skipped: []
    };

    if (dryRun) {
        report.created.push(`seasons/${SAMPLE_SEASON_ID}`);
        teamDocs.forEach(t => report.created.push(`teams/${t.id} (playerIds: ${t.data.playerIds.length})`));
        jugadoresDocs.forEach(j => report.created.push(`jugadores/${j.discordId} (${j.robloxUser} -> ${j.valor.toLocaleString("es-ES")} €)`));
        report.created.push("mercado_resumen/resumen_1");
        return report;
    }

    const batch = writeBatch(db);

    const existingSeason = await getDoc(doc(db, "seasons", SAMPLE_SEASON_ID));
    if (!existingSeason.exists()) {
        batch.set(doc(db, "seasons", SAMPLE_SEASON_ID), seasonDoc);
        report.created.push(`seasons/${SAMPLE_SEASON_ID}`);
    } else {
        report.skipped.push(`seasons/${SAMPLE_SEASON_ID} (ya existía)`);
    }

    for (const t of teamDocs) {
        const ref = doc(db, "teams", t.id);
        const snap = await getDoc(ref);
        if (!snap.exists()) {
            batch.set(ref, t.data);
            report.created.push(`teams/${t.id}`);
        } else {
            report.skipped.push(`teams/${t.id} (ya existía)`);
        }
    }

    for (const j of jugadoresDocs) {
        const ref = doc(db, "jugadores", j.discordId);
        const snap = await getDoc(ref);
        if (!snap.exists()) {
            batch.set(ref, j);
            report.created.push(`jugadores/${j.discordId}`);
        } else {
            report.skipped.push(`jugadores/${j.discordId} (ya existía)`);
        }
    }

    batch.set(doc(db, "mercado_resumen", "resumen_1"), marketSummaryDoc);
    report.created.push("mercado_resumen/resumen_1 (actualizado)");

    await batch.commit();
    return report;
}

export async function clearSampleSeedData() {
    const batch = writeBatch(db);
    batch.delete(doc(db, "seasons", SAMPLE_SEASON_ID));
    for (const t of SAMPLE_TEAMS) batch.delete(doc(db, "teams", t.id));
    for (const p of SAMPLE_PLAYERS) batch.delete(doc(db, "jugadores", p.discordId));
    batch.delete(doc(db, "mercado_resumen", "resumen_1"));
    await batch.commit();
    return { deleted: 1 + SAMPLE_TEAMS.length + SAMPLE_PLAYERS.length + 1 };
}