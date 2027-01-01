import {
  calculateGRL,
  calculatePlayerEconomics,
  POSICION_CUMULOS,
  RANGO_BASE_EUROS,
} from "../models/schema.js";

export const POSITION_LABELS = Object.freeze({
  POR: "Portero",
  DFC: "Defensa Central",
  LAT: "Lateral",
  MCD: "Mediocentro Defensivo",
  MC: "Mediocentro",
  MCO: "Mediocentro Ofensivo",
  EXT: "Extremo",
  DEL: "Delantero",
  // Respaldo por compatibilidad
  DEF: "Defensa",
  MED: "Mediocampista",
});

export function formatPosicionLabel(pos) {
  const key = String(pos || "").toUpperCase();
  return POSITION_LABELS[key] || key || "Sin posición";
}

const RANK_LABELS = Object.freeze({
  bronce_1: "Bronce I",
  bronce_2: "Bronce II",
  bronce_3: "Bronce III",
  plata_1: "Plata I",
  plata_2: "Plata II",
  plata_3: "Plata III",
  oro_1: "Oro I",
  oro_2: "Oro II",
  oro_3: "Oro III",
  all_star_1: "All Star I",
  all_star_2: "All Star II",
  all_star_3: "All Star III",
  leyenda_1: "Leyenda I",
  leyenda_2: "Leyenda II",
  leyenda_3: "Leyenda III",
  clase_mundial_1: "Clase Mundial I",
  clase_mundial_2: "Clase Mundial II",
  clase_mundial_3: "Clase Mundial III",
  salon_fama: "Salón de la Fama",
  bronce: "Bronce",
  plata: "Plata",
  oro: "Oro",
  all_star: "All Star",
  allstar: "All Star",
  leyenda: "Leyenda",
  clase_mundial: "Clase Mundial",
});

const STATUS_META = Object.freeze({
  libre: { label: "Agente libre", cls: "state-libre" },
  en_club: { label: "En club", cls: "state-club" },
  en_venta: { label: "En venta", cls: "state-venta" },
  prestado: { label: "Prestado", cls: "state-prestado" },
});

export function formatRankLabel(rango) {
  const key = String(rango || "").toLowerCase();
  return RANK_LABELS[key] || String(rango || "Sin rango").replace(/_/g, " ");
}

export function formatEstadoMeta(estado) {
  const key = String(estado || "libre").toLowerCase();
  return (
    STATUS_META[key] || { label: key.replace(/_/g, " "), cls: "state-club" }
  );
}

export function enrichPlayerForMarket(
  jugador,
  teamsMap = new Map(),
  officialLeagues = [],
  ligaConfig = null,
  activeSeasonId = "",
) {
  const team = jugador.teamId ? teamsMap.get(jugador.teamId) : null;
  const division = team
    ? officialLeagues.find(
        (c) =>
          Array.isArray(c.participantTeamIds) &&
          c.participantTeamIds.includes(team.id),
      )
    : null;

  let econ;
  try {
    econ = calculatePlayerEconomics({
      rango: jugador.rango || "bronce_1",
      rendimiento: jugador.rendimiento ?? 1,
      rangoVerificadoEn: jugador.rangoVerificadoEn || null,
      config: ligaConfig,
    });
  } catch {
    const ecCfg = ligaConfig?.economia || {};
    const minPerf = Number(ecCfg.rendimientoMin ?? 0.7);
    const maxPerf = Number(ecCfg.rendimientoMax ?? 1.5);
    const clauseMult = Number(ecCfg.multiplicadorClausula ?? 1.5);
    const perfRaw = Number(jugador.rendimiento ?? 1);
    const perf = Number.isFinite(perfRaw)
      ? Math.min(maxPerf, Math.max(minPerf, Number(perfRaw.toFixed(4))))
      : 1;
    const baseFallback =
      Number(jugador.valor) > 0
        ? Math.round(Number(jugador.valor) / perf)
        : RANGO_BASE_EUROS.bronce_1;
    const valor = Number(jugador.valor) > 0
      ? Math.round(Number(jugador.valor))
      : Math.round(baseFallback * perf);
    econ = {
      rango: String(jugador.rango || "bronce_1").trim().toLowerCase(),
      rendimiento: perf,
      grl: calculateGRL(perf, minPerf, maxPerf),
      valor,
      clausula: Math.round(valor * clauseMult),
      rangoVencido: false,
    };
  }

  const seasonData = activeSeasonId
    ? jugador.statsBySeason?.[activeSeasonId]
    : null;
  const careerData = jugador.careerStats || jugador.stats || {};

  return {
    ...jugador,
    teamName: team?.name || "Agente libre",
    teamLogo: team?.logoUrl || "",
    divisionId: division?.id || null,
    divisionName: division?.name || "Sin división",
    valorCalculado: jugador.valor ?? econ.valor,
    clausulaCalculada: econ.clausula,
    grlCalculado: econ.grl,
    rangoVencido: econ.rangoVencido,
    stats: {
      partidos: Number(seasonData?.partidos) || 0,
      goles: Number(seasonData?.goles) || 0,
      asistencias: Number(seasonData?.asistencias) || 0,
      paradas: Number(seasonData?.paradas) || 0,
    },
    careerStats: {
      partidos: Number(careerData.partidos) || 0,
      goles: Number(careerData.goles) || 0,
      asistencias: Number(careerData.asistencias) || 0,
      paradas: Number(careerData.paradas) || 0,
    },
  };
}

export function filterMarketPlayers(players, filters = {}) {
  const search = String(filters.search || "")
    .trim()
    .toLowerCase();
  const pos = String(filters.position || "").toUpperCase();
  const estado = String(filters.estado || "").toLowerCase();
  const rango = String(filters.rango || "").toLowerCase();
  const divisionId = String(filters.divisionId || "");
  const order = String(filters.order || "value-desc");

  const filtered = players.filter((p) => {
    if (pos) {
      if (pos.startsWith("GRUPO:")) {
        const groupKey = pos.slice(6);
        const allowed = POSICION_CUMULOS[groupKey] || [];
        if (!allowed.includes(String(p.posicion || "").toUpperCase()))
          return false;
      } else if (String(p.posicion || "").toUpperCase() !== pos) {
        return false;
      }
    }
    if (estado && p.estado !== estado) return false;
    if (
      rango &&
      p.rango !== rango &&
      !String(p.rango || "").startsWith(rango + "_")
    )
      return false;
    if (divisionId && p.divisionId !== divisionId) return false;
    if (search) {
      const haystack =
        `${p.apodo} ${p.robloxUser} ${p.discordUser} ${p.teamName}`.toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (order === "value-asc") return a.valorCalculado - b.valorCalculado;
    if (order === "grl-desc")
      return (
        (b.grlCalculado ?? 0) - (a.grlCalculado ?? 0) ||
        b.valorCalculado - a.valorCalculado
      );
    if (order === "grl-asc")
      return (
        (a.grlCalculado ?? 0) - (b.grlCalculado ?? 0) ||
        a.valorCalculado - b.valorCalculado
      );
    if (order === "goals-desc")
      return (
        b.stats.goles - a.stats.goles || b.valorCalculado - a.valorCalculado
      );
    if (order === "assists-desc")
      return (
        b.stats.asistencias - a.stats.asistencias ||
        b.valorCalculado - a.valorCalculado
      );
    if (order === "saves-desc")
      return (
        b.stats.paradas - a.stats.paradas || b.valorCalculado - a.valorCalculado
      );
    if (order === "name-asc")
      return String(a.apodo || a.robloxUser).localeCompare(
        String(b.apodo || b.robloxUser),
        "es",
      );
    return b.valorCalculado - a.valorCalculado;
  });

  return filtered;
}
