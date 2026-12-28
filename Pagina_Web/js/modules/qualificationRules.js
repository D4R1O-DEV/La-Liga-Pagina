import {
    collection, doc, getDoc, getDocs, onSnapshot, query, where, setDoc, deleteDoc
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { db } from "../firebase.js";
import { createQualificationRuleDoc } from "../models/schema.js";
import { sortStandingsRows } from "./standings.js";

export function subscribeQualificationRules(seasonId, callback, onError) {
    if (!seasonId) {
        callback([]);
        return () => {};
    }
    const q = query(collection(db, "qualification_rules"), where("seasonId", "==", seasonId));
    return onSnapshot(q, snap => {
        callback(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, onError);
}

/**
 * Valida reglas antes de guardar y devuelve errores bloqueantes si:
 * - Hay solapamiento en el mismo origen (un equipo clasifica dos veces).
 * - Los puestos superan la cantidad de equipos del origen.
 * - El total de clasificados supera maxParticipants de la competición destino.
 */
export function validateQualificationRule({
    rule,
    existingRules = [],
    targetCompetition = null,
    sourceMaxRank = null
}) {
    const errors = [];
    const from = Number(rule.rankFrom);
    const to = Number(rule.rankTo);

    if (sourceMaxRank !== null && to > Number(sourceMaxRank)) {
        errors.push(`El puesto hasta (${to}) supera los equipos del origen (${sourceMaxRank}).`);
    }

    if (rule.sourceCompetitionId === rule.targetCompetitionId) {
        errors.push("Una competición no puede clasificarse a sí misma.");
    }

    // 1. Verificar solapamiento de puestos en el mismo origen
    for (const existing of existingRules) {
        if (existing.id && existing.id === rule.id) continue;
        const sameSource = existing.sourceCompetitionId === rule.sourceCompetitionId &&
            (existing.sourceDivisionId || null) === (rule.sourceDivisionId || null);
        if (!sameSource) continue;

        const overlaps = Math.max(from, Number(existing.rankFrom)) <= Math.min(to, Number(existing.rankTo));
        if (overlaps) {
            errors.push(
                `Solapamiento en el mismo origen: los puestos ${from}–${to} chocan con la regla existente ${existing.rankFrom}–${existing.rankTo} (un equipo clasificaría dos veces).`
            );
        }
    }

    // 2. Verificar exceso de cupos en el torneo destino
    if (targetCompetition && targetCompetition.maxParticipants !== null && targetCompetition.maxParticipants !== undefined) {
        const otherSlots = existingRules
            .filter(r => r.targetCompetitionId === rule.targetCompetitionId && (!rule.id || r.id !== rule.id))
            .reduce((sum, r) => sum + (Number(r.rankTo) - Number(r.rankFrom) + 1), 0);
        const newSlots = (to - from + 1);
        const total = otherSlots + newSlots;
        if (total > Number(targetCompetition.maxParticipants)) {
            errors.push(
                `Exceso de cupos en "${targetCompetition.name}": las reglas sumarían ${total} clasificados, pero el máximo del torneo es ${targetCompetition.maxParticipants}.`
            );
        }
    }

    return {
        valid: errors.length === 0,
        errors
    };
}

export async function createQualificationRule(input) {
    const candidate = createQualificationRuleDoc(input);

    const [rulesSnap, targetSnap] = await Promise.all([
        getDocs(query(collection(db, "qualification_rules"), where("seasonId", "==", candidate.seasonId))),
        getDoc(doc(db, "competitions", candidate.targetCompetitionId))
    ]);

    if (!targetSnap.exists()) throw new Error("La competición de destino no existe.");
    const targetCompetition = { id: targetSnap.id, ...targetSnap.data() };
    const existingRules = rulesSnap.docs.map(d => ({ id: d.id, ...d.data() }));

    let sourceMaxRank = null;
    if (candidate.sourceDivisionId) {
        const divSnap = await getDoc(doc(db, "divisions", candidate.sourceDivisionId));
        if (divSnap.exists()) sourceMaxRank = Number(divSnap.data().numeroEquipos);
    } else {
        const srcCompSnap = await getDoc(doc(db, "competitions", candidate.sourceCompetitionId));
        if (srcCompSnap.exists()) {
            const src = srcCompSnap.data();
            sourceMaxRank = src.maxParticipants || (Array.isArray(src.participantTeamIds) ? src.participantTeamIds.length : null);
        }
    }

    const validation = validateQualificationRule({
        rule: candidate,
        existingRules,
        targetCompetition,
        sourceMaxRank
    });

    if (!validation.valid) {
        throw new Error(validation.errors.join(" "));
    }

    const id = `qrule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    await setDoc(doc(db, "qualification_rules", id), candidate);
    return { id, ...candidate };
}

export async function deleteQualificationRule(ruleId) {
    if (!ruleId) throw new Error("Falta ruleId.");
    await deleteDoc(doc(db, "qualification_rules", ruleId));
}

/**
 * Resuelve qué equipos están clasificando en tiempo real para una competición destino.
 */
export function resolveQualifiedTeams({
    targetCompetitionId,
    rules = [],
    statsByCompetition = new Map(),
    competitionsMap = new Map(),
    teamsMap = new Map()
}) {
    const incoming = rules.filter(r => r.targetCompetitionId === targetCompetitionId);
    const qualified = [];
    const seen = new Set();
    const duplicates = [];

    for (const rule of incoming) {
        const stats = statsByCompetition.get(rule.sourceCompetitionId) || [];
        const sorted = sortStandingsRows(stats, teamsMap);
        const sourceName = competitionsMap.get(rule.sourceCompetitionId)?.name || rule.sourceCompetitionId;
        const from = Number(rule.rankFrom);
        const to = Number(rule.rankTo);

        for (let pos = from; pos <= to; pos++) {
            const row = sorted[pos - 1];
            if (!row) continue;
            if (seen.has(row.teamId)) {
                duplicates.push(row.teamName);
                continue;
            }
            seen.add(row.teamId);
            qualified.push({
                teamId: row.teamId,
                teamName: row.teamName,
                sourceName,
                rank: pos,
                badgeColor: rule.badgeColor,
                label: rule.label || ""
            });
        }
    }

    const targetComp = competitionsMap.get(targetCompetitionId);
    const maxCap = targetComp?.maxParticipants ? Number(targetComp.maxParticipants) : null;
    return {
        qualified,
        duplicates,
        overflow: maxCap !== null && qualified.length > maxCap
    };
}