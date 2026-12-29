import { sortStandingsRows } from "./standings.js";

/**
 * Calcula Balón de Oro, Botas, Guante de Oro y Mejor Equipo de la temporada activa
 * usando únicamente las colecciones nuevas (jugadores, matches, competitions, team_competition_stats).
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
  const ptsCfg = ligaConfig?.premiosTemporada || {};
  const wGol = Number(ptsCfg.balonGol ?? 3);
  const wAsist = Number(ptsCfg.balonAsistencia ?? 2);
  const wAtajada = Number(ptsCfg.guanteAtajada ?? 10);
  const wEqWin = Number(ptsCfg.equipoVictoria ?? 35);
  const wEqDraw = Number(ptsCfg.equipoEmpate ?? 12);
  const wEqLoss = Number(ptsCfg.equipoDerrota ?? -10);
  const wEqGol = Number(ptsCfg.equipoGol ?? 2);
  const teamsMap = new Map(teams.map((t) => [t.id, t]));

  // Bonificaciones por títulos de competiciones ya finalizadas
  const playerBonus = new Map();
  const keeperBonus = new Map();
  const teamTitleBonus = new Map();

  for (const comp of competitions) {
    const compMatches = matches.filter((m) => m.competitionId === comp.id);
    if (!compMatches.length) continue;

    let championId = null;
    let runnerUpId = null;

    if (comp.format === "ROUND_ROBIN") {
      const allDone = compMatches.every(
        (m) => m.status === "PLAYED" || m.status === "WALKOVER",
      );
      if (!allDone) continue;
      const sorted = sortStandingsRows(
        statsByCompetition.get(comp.id) || [],
        teamsMap,
      );
      championId = sorted[0]?.teamId || null;
      runnerUpId = sorted[1]?.teamId || null;
    } else if (comp.format === "KNOCKOUT") {
      const finalMatch = compMatches.find((m) => m.stage === "FINAL");
      if (
        !finalMatch ||
        !["PLAYED", "WALKOVER"].includes(finalMatch.status) ||
        !finalMatch.winnerTeamId
      )
        continue;
      championId = finalMatch.winnerTeamId;
      runnerUpId =
        finalMatch.homeTeamId === championId
          ? finalMatch.awayTeamId
          : finalMatch.homeTeamId;
    }

    const tier = comp.esDivisionOficial ? Number(comp.tier || 1) : 1;
    const pChamp =
      comp.themeSlug === "champions"
        ? 15
        : comp.themeSlug === "europa"
          ? 12
          : Math.max(6, 12 - tier * 2);
    const pRunner = Math.floor(pChamp / 2);

    if (championId)
      teamTitleBonus.set(
        championId,
        (teamTitleBonus.get(championId) || 0) + 300,
      );
    if (runnerUpId)
      teamTitleBonus.set(
        runnerUpId,
        (teamTitleBonus.get(runnerUpId) || 0) + 150,
      );

    const awardPlayersOfClub = (clubId, bonusPts, keeperPts) => {
      if (!clubId) return;
      const activeIds = new Set();
      for (const m of compMatches) {
        for (const ev of m.events || []) {
          if (ev.teamId === clubId) activeIds.add(ev.jugadorId);
        }
      }
      for (const pid of activeIds) {
        playerBonus.set(pid, (playerBonus.get(pid) || 0) + bonusPts);
        keeperBonus.set(pid, (keeperBonus.get(pid) || 0) + keeperPts);
      }
    };

    awardPlayersOfClub(championId, pChamp, 50);
    awardPlayersOfClub(runnerUpId, pRunner, 25);
  }

  const baseRows = jugadores.map((j) => {
    const team = j.teamId ? teamsMap.get(j.teamId) : null;
    const sStats = seasonId
      ? j.statsBySeason?.[seasonId] || {}
      : j.careerStats || j.stats || {};
    const goles = Number(sStats.goles) || 0;
    const asistencias = Number(sStats.asistencias) || 0;
    const paradas = Number(sStats.paradas) || 0;
    const bonus = playerBonus.get(j.discordId) || 0;
    const kBonus = keeperBonus.get(j.discordId) || 0;
    return {
      discordId: j.discordId,
      name: j.apodo || j.robloxUser || j.discordUser,
      teamName: team?.name || "Agente libre",
      teamLogo: team?.logoUrl || "",
      goles,
      asistencias,
      paradas,
      bonus,
      balonScore: goles * wGol + asistencias * wAsist + bonus,
      guanteScore: paradas * wAtajada + (paradas > 0 ? kBonus : 0),
    };
  });

  const balon = [...baseRows]
    .filter((p) => p.balonScore > 0)
    .sort((a, b) => b.balonScore - a.balonScore || b.goles - a.goles)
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
    .filter((p) => p.paradas > 0)
    .sort((a, b) => b.guanteScore - a.guanteScore || b.paradas - a.paradas)
    .slice(0, 10);

  // Mejor Equipo acumulado entre competiciones de la temporada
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

  const equipo = teams
    .map((t) => {
      const s = teamAgg.get(t.id);
      if (!s || s.pj === 0) return null;
      const tBonus = teamTitleBonus.get(t.id) || 0;
      const score = Math.max(
        0,
        s.wins * wEqWin +
          s.draws * wEqDraw +
          s.losses * wEqLoss +
          s.gf * wEqGol +
          tBonus,
      );
      return {
        teamId: t.id,
        name: t.name,
        logoUrl: t.logoUrl || "",
        ...s,
        dg: s.gf - s.gc,
        score,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || b.dg - a.dg)
    .slice(0, 10);

  return { balon, bota, plata, guante, equipo };
}
