import { sortStandingsRows } from "./standings.js";
import {
  calculateGRL,
  KNOCKOUT_STAGE_PRIORITY,
  normalizeKnockoutStage,
  suggestCompetitionAwardWeight,
} from "../models/schema.js";

const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

const LEAGUE_RANK_SHARES = [1.0, 0.65, 0.4, 0.2];
const STAGE_SHARES = {
  CAMPEON: 1.0,
  F: 0.65,
  SF: 0.35,
  QF: 0.15,
};
const STAGE_PRIORITY = KNOCKOUT_STAGE_PRIORITY;

function getCompWeight(comp) {
  const raw = comp?.pesoPremios;
  if (raw !== null && raw !== undefined && raw !== "" && Number.isFinite(Number(raw))) {
    return Math.max(0, Number(raw));
  }
  return suggestCompetitionAwardWeight(comp);
}

/**
 * Calcula Balón de Oro, Botas, Guante de Oro y Mejor Equipo EN VIVO y en memoria
 * (0 lecturas/escrituras extra en Firestore).
 * - Balón de Oro: GRL del jugador + bonus en vivo por puesto/ronda en las competiciones donde participó.
 * - Guante de Oro: igual que Balón de Oro, filtrado exclusivamente para arqueros activos (POR), desempate por GRL y paradas.
 * - Mejor Equipo: promedio GRL de los mejores X jugadores del club + bonus en vivo por puesto/ronda.
 */
export function computeSeasonAwards({
  seasonId = "",
  jugadores = [],
  teams = [],
  competitions = [],
  matches = [],
  statsByCompetition = new Map(),
  ligaConfig = null,
}) {
  const ecCfg = ligaConfig?.economia || {};
  const minPerf = Number(ecCfg.rendimientoMin ?? 0.7);
  const maxPerf = Number(ecCfg.rendimientoMax ?? 1.5);

  const ptsCfg = ligaConfig?.premiosTemporada || {};
  const topX = Math.max(1, Math.round(Number(ptsCfg.topXMejorEquipo ?? 8)));
  const factorPeso = Math.max(0, Number(ptsCfg.factorPesoPremios ?? 1));
  const teamsMap = new Map(teams.map((t) => [t.id, t]));

  const resolveGrl = (j) => {
    if (j?.grl !== null && j?.grl !== undefined && j?.grl !== "" && Number.isFinite(Number(j.grl))) {
      return Math.min(100, Math.max(0, Number(j.grl)));
    }
    return calculateGRL(j?.rendimiento ?? 1, minPerf, maxPerf);
  };

  // Rastrear qué jugadores tuvieron actividad real en la temporada
  const activeSeasonPlayers = new Set();
  for (const m of matches) {
    if (m.status !== "PLAYED" && m.status !== "WALKOVER") continue;
    for (const ev of m.events || []) {
      if (ev.jugadorId) activeSeasonPlayers.add(ev.jugadorId);
    }
  }

  // Bonus EN VIVO por competición según tabla actual (ligas) o ronda alcanzada (copas)
  const playerAwardBonus = new Map();
  const teamAwardBonus = new Map();

  for (const comp of competitions) {
    const compMatches = matches.filter((m) => m.competitionId === comp.id);
    const playedMatches = compMatches.filter(
      (m) => m.status === "PLAYED" || m.status === "WALKOVER",
    );
    const compStats = statsByCompetition.get(comp.id) || [];
    const hasProgress =
      playedMatches.length > 0 ||
      compStats.some((r) => (Number(r.playedMatches) || 0) > 0);
    if (!hasProgress) continue;

    const compWeight = getCompWeight(comp);
    if (compWeight <= 0 && factorPeso <= 0) continue;

    // Jugadores que participaron en esta competición (por club)
    const playersByClubInComp = new Map();
    for (const m of playedMatches) {
      for (const ev of m.events || []) {
        if (!ev.jugadorId || !ev.teamId) continue;
        if (!playersByClubInComp.has(ev.teamId)) {
          playersByClubInComp.set(ev.teamId, new Set());
        }
        playersByClubInComp.get(ev.teamId).add(ev.jugadorId);
      }
    }

    const grantBonus = (clubId, share) => {
      if (!clubId || clubId === "TBD" || share <= 0) return;
      const pts = compWeight * share * factorPeso;
      if (pts <= 0) return;
      teamAwardBonus.set(clubId, (teamAwardBonus.get(clubId) || 0) + pts);
      const pSet = playersByClubInComp.get(clubId);
      if (!pSet) return;
      for (const pid of pSet) {
        playerAwardBonus.set(pid, (playerAwardBonus.get(pid) || 0) + pts);
      }
    };

    if (comp.format === "ROUND_ROBIN") {
      const sorted = sortStandingsRows(compStats, teamsMap);
      sorted.forEach((row, idx) => {
        if ((Number(row.playedMatches) || 0) <= 0) return;
        const share = LEAGUE_RANK_SHARES[idx] ?? 0;
        if (share <= 0) return;
        grantBonus(row.teamId, share);
      });
    } else {
      // KNOCKOUT o GROUP_AND_KNOCKOUT: mejor ronda alcanzada hasta el momento
      const highestByTeam = new Map();
      const setBest = (teamId, stage) => {
        const norm = normalizeKnockoutStage(stage);
        if (!teamId || teamId === "TBD" || !STAGE_PRIORITY.includes(norm)) return;
        const cur = highestByTeam.get(teamId);
        if (!cur || STAGE_PRIORITY.indexOf(norm) < STAGE_PRIORITY.indexOf(cur)) {
          highestByTeam.set(teamId, norm);
        }
      };

      for (const m of compMatches) {
        const normStage = normalizeKnockoutStage(m.stage);
        if (normStage === "F" && ["PLAYED", "WALKOVER"].includes(m.status) && m.winnerTeamId) {
          setBest(m.winnerTeamId, "CAMPEON");
          const runner =
            m.homeTeamId === m.winnerTeamId ? m.awayTeamId : m.homeTeamId;
          setBest(runner, "F");
          continue;
        }
        setBest(m.homeTeamId, normStage);
        setBest(m.awayTeamId, normStage);
      }

      for (const [clubId, stage] of highestByTeam.entries()) {
        const share = STAGE_SHARES[stage] ?? 0;
        if (share <= 0) continue;
        grantBonus(clubId, share);
      }
    }
  }

  const baseRows = jugadores.map((j) => {
    const team = j.teamId ? teamsMap.get(j.teamId) : null;
    const sStats = seasonId
      ? j.statsBySeason?.[seasonId] || {}
      : j.careerStats || j.stats || {};
    const goles = Number(sStats.goles) || 0;
    const asistencias = Number(sStats.asistencias) || 0;
    const paradas = Number(sStats.paradas) || 0;
    const partidos = Number(sStats.partidos) || 0;
    const grl = round1(resolveGrl(j));
    const bonus = round1(playerAwardBonus.get(j.discordId) || 0);
    const isKeeper =
      String(j.posicion || "").trim().toUpperCase() === "POR";
    const hasActivity =
      activeSeasonPlayers.has(j.discordId) ||
      goles > 0 ||
      asistencias > 0 ||
      paradas > 0 ||
      partidos > 0 ||
      bonus > 0;
    const liveScore = round1(grl + bonus);
    return {
      discordId: j.discordId,
      name: j.apodo || j.robloxUser || j.discordUser,
      teamName: team?.name || "Agente libre",
      teamLogo: team?.logoUrl || "",
      goles,
      asistencias,
      paradas,
      grl,
      bonus,
      isKeeper,
      hasActivity,
      balonScore: liveScore,
      guanteScore: liveScore,
    };
  });

  const balon = [...baseRows]
    .filter((p) => p.hasActivity)
    .sort(
      (a, b) =>
        b.balonScore - a.balonScore || b.grl - a.grl || b.goles - a.goles,
    )
    .slice(0, 10);

  const bota = [...baseRows]
    .filter((p) => p.goles > 0)
    .sort((a, b) => b.goles - a.goles || b.asistencias - a.asistencias)
    .slice(0, 10);

  const plata = [...baseRows]
    .filter((p) => p.asistencias > 0)
    .sort((a, b) => b.asistencias - a.asistencias || b.goles - a.goles)
    .slice(0, 10);

  const guante = [...baseRows]
    .filter((p) => p.hasActivity && p.isKeeper)
    .sort(
      (a, b) =>
        b.guanteScore - a.guanteScore || b.grl - a.grl || b.paradas - a.paradas,
    )
    .slice(0, 10);

  // Mejor Equipo: promedio GRL del Top X jugadores del club + bonus en vivo por competiciones
  const teamAgg = new Map();
  for (const rows of statsByCompetition.values()) {
    for (const r of rows) {
      const cur = teamAgg.get(r.teamId) || {
        wins: 0,
        draws: 0,
        losses: 0,
        gf: 0,
        gc: 0,
        pj: 0,
      };
      cur.wins += Number(r.wins) || 0;
      cur.draws += Number(r.draws) || 0;
      cur.losses += Number(r.losses) || 0;
      cur.gf += Number(r.goalsFor) || 0;
      cur.gc += Number(r.goalsAgainst) || 0;
      cur.pj += Number(r.playedMatches) || 0;
      teamAgg.set(r.teamId, cur);
    }
  }

  const playersByTeam = new Map();
  for (const j of jugadores) {
    if (!j.teamId) continue;
    if (!playersByTeam.has(j.teamId)) playersByTeam.set(j.teamId, []);
    playersByTeam.get(j.teamId).push(resolveGrl(j));
  }

  const equipo = teams
    .map((t) => {
      const s = teamAgg.get(t.id) || {
        wins: 0,
        draws: 0,
        losses: 0,
        gf: 0,
        gc: 0,
        pj: 0,
      };
      const grls = (playersByTeam.get(t.id) || []).sort((a, b) => b - a);
      if (!grls.length && s.pj === 0) return null;
      const topSlice = grls.slice(0, topX);
      const avgGrl = topSlice.length
        ? round1(topSlice.reduce((sum, v) => sum + v, 0) / topSlice.length)
        : 0;
      const bonus = round1(teamAwardBonus.get(t.id) || 0);
      return {
        teamId: t.id,
        name: t.name,
        logoUrl: t.logoUrl || "",
        ...s,
        dg: s.gf - s.gc,
        avgGrl,
        topCount: topSlice.length,
        bonus,
        score: round1(avgGrl + bonus),
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || b.avgGrl - a.avgGrl || b.dg - a.dg)
    .slice(0, 10);

  return { balon, bota, plata, guante, equipo };
}
