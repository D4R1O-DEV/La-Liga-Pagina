import {
    collection, doc, getDoc, getDocs, query, where, runTransaction
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { db } from "../firebase.js";
import {
    createMovimientoDoc,
    KNOCKOUT_STAGE_PRIORITY,
    normalizeKnockoutStage
} from "../models/schema.js";
import { sortStandingsRows } from "./standings.js";
import { recordMatchResult } from "./matches.js";

/**
 * Permite al Admin sincronizar premios de victoria/empate de partidos que registró el Staff.
 * Gracias a los IDs deterministas, si un partido ya fue pagado no paga nada nuevo.
 */
export async function reconcileCompetitionMatchPrizes({ competitionId }) {
    if (!competitionId) throw new Error("Falta competitionId.");
    const compSnap = await getDoc(doc(db, "competitions", competitionId));
    if (!compSnap.exists()) throw new Error("La competición no existe.");
    const comp = compSnap.data();

    const matchesSnap = await getDocs(query(
        collection(db, "matches"),
        where("seasonId", "==", comp.seasonId),
        where("competitionId", "==", competitionId)
    ));

    const played = matchesSnap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(m => m.status === "PLAYED" || m.status === "WALKOVER");

    for (const m of played) {
        await recordMatchResult({
            matchId: m.id,
            homeScore: m.homeScore,
            awayScore: m.awayScore,
            status: m.status,
            walkoverWinner: m.status === "WALKOVER" ? (m.homeScore > m.awayScore ? "HOME" : "AWAY") : null,
            winnerTeamId: m.winnerTeamId || null,
            events: m.events || [],
            payMatchPrizes: true
        });
    }

    return { checkedMatches: played.length };
}

function resolveKnockoutStages(participants, matches) {
    const finalMatch = matches.find(m => normalizeKnockoutStage(m.stage) === "F");
    if (!finalMatch || !["PLAYED", "WALKOVER"].includes(finalMatch.status) || !finalMatch.winnerTeamId) {
        throw new Error("La Gran Final aún no tiene ganador definido.");
    }

    const stagePriority = KNOCKOUT_STAGE_PRIORITY;
    const highestByTeam = new Map();

    const setBest = (teamId, stage) => {
        const norm = normalizeKnockoutStage(stage);
        if (!teamId || teamId === "TBD") return;
        const current = highestByTeam.get(teamId);
        if (!current || (stagePriority.includes(norm) && (!stagePriority.includes(current) || stagePriority.indexOf(norm) < stagePriority.indexOf(current)))) {
            highestByTeam.set(teamId, norm);
        }
    };

    for (const m of matches) {
        if (m.homeTeamId !== "TBD") setBest(m.homeTeamId, m.stage);
        if (m.awayTeamId !== "TBD") setBest(m.awayTeamId, m.stage);
    }
    setBest(finalMatch.winnerTeamId, "CAMPEON");

    for (const tid of participants) {
        if (!highestByTeam.has(tid)) highestByTeam.set(tid, "PARTICIPANTE");
    }
    return highestByTeam;
}

/**
 * Liquida los premios finales por puesto (ROUND_ROBIN) o ronda alcanzada (KNOCKOUT).
 * Usa IDs deterministas: ejecutarlo 2 veces seguidas NO paga dos veces.
 */
export async function payCompetitionEndPrizes({ competitionId }) {
    if (!competitionId) throw new Error("Falta competitionId.");

    const compRef = doc(db, "competitions", competitionId);
    const compSnap = await getDoc(compRef);
    if (!compSnap.exists()) throw new Error("La competición no existe.");
    const comp = compSnap.data();
    const { seasonId, format, name } = comp;

    const [matchesSnap, statsSnap] = await Promise.all([
        getDocs(query(collection(db, "matches"), where("seasonId", "==", seasonId), where("competitionId", "==", competitionId))),
        getDocs(query(collection(db, "team_competition_stats"), where("seasonId", "==", seasonId), where("competitionId", "==", competitionId)))
    ]);

    const matches = matchesSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    const stats = statsSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (!matches.length) throw new Error("Esta competición no tiene partidos generados.");

    const pendingAwards = [];

    if (format === "ROUND_ROBIN") {
        const unfinished = matches.filter(m => m.status !== "PLAYED" && m.status !== "WALKOVER");
        if (unfinished.length > 0) {
            throw new Error(`Faltan ${unfinished.length} partido(s) por jugar antes de liquidar la liga.`);
        }
        const sorted = sortStandingsRows(stats);
        const porPuesto = Array.isArray(comp.premios?.porPuesto) ? comp.premios.porPuesto : [];
        sorted.forEach((row, idx) => {
            const amount = Number(porPuesto[idx]) || 0;
            if (amount > 0) {
                pendingAwards.push({
                    teamId: row.teamId,
                    amount,
                    movId: `premio_puesto_${seasonId}_${competitionId}_${row.teamId}`,
                    referencia: `Premio ${idx + 1}.º puesto en ${name}`
                });
            }
        });
    } else if (format === "KNOCKOUT") {
        const highestByTeam = resolveKnockoutStages(comp.participantTeamIds || [], matches);
        const porRonda = Array.isArray(comp.premios?.porRonda) ? comp.premios.porRonda : [];
        const amountByStage = new Map(
            porRonda.map(r => [normalizeKnockoutStage(r.stage), Number(r.amount) || 0])
        );

        for (const [teamId, stage] of highestByTeam.entries()) {
            const amount = amountByStage.get(stage) || 0;
            if (amount > 0) {
                pendingAwards.push({
                    teamId,
                    amount,
                    movId: `premio_torneo_${seasonId}_${competitionId}_${teamId}`,
                    referencia: `Premio fase ${stage} en ${name}`
                });
            }
        }
    } else {
        throw new Error(`La liquidación automática aplica a ROUND_ROBIN y KNOCKOUT (formato actual: ${format}).`);
    }

    if (!pendingAwards.length) {
        return { paid: [], skippedAlreadyPaid: [], totalPaidAmount: 0 };
    }

    const paid = [];
    const skippedAlreadyPaid = [];
    let totalPaidAmount = 0;

    await runTransaction(db, async tx => {
        // 1. Todas las lecturas primero
        const movRefs = pendingAwards.map(a => doc(db, "movimientos", a.movId));
        const teamRefs = pendingAwards.map(a => doc(db, "teams", a.teamId));
        const [movSnaps, teamSnaps] = await Promise.all([
            Promise.all(movRefs.map(r => tx.get(r))),
            Promise.all(teamRefs.map(r => tx.get(r)))
        ]);

        // 2. Escrituras solo para los que no existen todavía
        pendingAwards.forEach((award, idx) => {
            if (movSnaps[idx].exists()) {
                skippedAlreadyPaid.push(award.teamId);
                return;
            }
            const tSnap = teamSnaps[idx];
            if (!tSnap.exists()) return;

            const currentBudget = Number(tSnap.data().presupuesto) || 0;
            tx.update(tSnap.ref, { presupuesto: currentBudget + award.amount });
            tx.set(movRefs[idx], createMovimientoDoc({
                teamId: award.teamId,
                monto: award.amount,
                tipo: "premio",
                referencia: award.referencia,
                competitionId
            }));

            paid.push({ teamId: award.teamId, amount: award.amount, referencia: award.referencia });
            totalPaidAmount += award.amount;
        });
    });

    return { paid, skippedAlreadyPaid, totalPaidAmount };
}

export async function createManualBudgetAdjustment({ teamId, monto, referencia, competitionId = null }) {
    if (!teamId) throw new Error("Selecciona un club.");
    const amount = Number(monto);
    if (!Number.isInteger(amount) || amount === 0) {
        throw new Error("El monto del ajuste debe ser un entero distinto de 0.");
    }
    const cleanRef = String(referencia ?? "").trim();
    if (!cleanRef) throw new Error("Escribe un motivo o referencia para el ajuste.");

    await runTransaction(db, async tx => {
        const teamRef = doc(db, "teams", teamId);
        const teamSnap = await tx.get(teamRef);
        if (!teamSnap.exists()) throw new Error("El club no existe.");

        const current = Number(teamSnap.data().presupuesto) || 0;
        const movId = `ajuste_manual_${teamId}_${Date.now().toString(36)}`;
        tx.update(teamRef, { presupuesto: current + amount });
        tx.set(doc(db, "movimientos", movId), createMovimientoDoc({
            teamId,
            monto: amount,
            tipo: "ajuste",
            referencia: cleanRef,
            competitionId
        }));
    });
}