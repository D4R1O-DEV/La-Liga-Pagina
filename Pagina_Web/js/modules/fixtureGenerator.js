import { buildMatchId, createMatchDoc } from "../models/schema.js";

/**
 * Genera un calendario Round-Robin puro (método del círculo).
 * Valida que los equipos sean PARES y >= 2 antes de devolver cualquier dato.
 * - 1 vuelta: N - 1 jornadas
 * - 2 vueltas (isDoubleRound = true): 2 * (N - 1) jornadas invirtiendo localía
 */
export function generateRoundRobinMatches({
    seasonId,
    competitionId,
    divisionId = null,
    teamIds,
    isDoubleRound = false
}) {
    if (!seasonId || !String(seasonId).trim()) {
        throw new Error('Falta "seasonId" para generar el calendario.');
    }
    if (!competitionId || !String(competitionId).trim()) {
        throw new Error('Falta "competitionId" para generar el calendario.');
    }
    if (!Array.isArray(teamIds)) {
        throw new Error("teamIds debe ser un arreglo de IDs de clubes.");
    }

    const cleanIds = teamIds.map(id => String(id ?? "").trim()).filter(Boolean);
    if (new Set(cleanIds).size !== cleanIds.length) {
        throw new Error("Hay equipos duplicados en la lista de participantes.");
    }

    const n = cleanIds.length;
    if (n < 2 || n % 2 !== 0) {
        throw new Error(`El calendario requiere una cantidad PAR de equipos >= 2 (recibidos: ${n}).`);
    }

    const roundsPerLeg = n - 1;
    const matchesPerRound = n / 2;
    const rotation = [...cleanIds];
    const firstLeg = [];

    for (let round = 0; round < roundsPerLeg; round++) {
        const matchday = round + 1;
        for (let i = 0; i < matchesPerRound; i++) {
            let homeTeamId = rotation[i];
            let awayTeamId = rotation[n - 1 - i];

            // Alternar localía del equipo ancla (i === 0) en jornadas impares/pares
            if (i === 0 && round % 2 === 1) {
                [homeTeamId, awayTeamId] = [awayTeamId, homeTeamId];
            }

            const id = buildMatchId(seasonId, competitionId, matchday, homeTeamId, awayTeamId, 1);
            const data = createMatchDoc({
                seasonId,
                competitionId,
                divisionId,
                matchday,
                stage: isDoubleRound ? "IDA" : "REGULAR",
                homeTeamId,
                awayTeamId,
                status: "PENDING"
            });
            firstLeg.push({ id, data });
        }
        // Rotar manteniendo fijo el índice 0
        rotation.splice(1, 0, rotation.pop());
    }

    const matches = [...firstLeg];

    if (isDoubleRound) {
        for (const m of firstLeg) {
            const matchday = m.data.matchday + roundsPerLeg;
            const homeTeamId = m.data.awayTeamId;
            const awayTeamId = m.data.homeTeamId;
            const id = buildMatchId(seasonId, competitionId, matchday, homeTeamId, awayTeamId, 2);
            const data = createMatchDoc({
                seasonId,
                competitionId,
                divisionId,
                matchday,
                stage: "VUELTA",
                homeTeamId,
                awayTeamId,
                status: "PENDING"
            });
            matches.push({ id, data });
        }
    }

    const totalRounds = isDoubleRound ? roundsPerLeg * 2 : roundsPerLeg;
    return {
        matches,
        totalRounds,
        totalMatchesPerTeam: totalRounds
    };
}