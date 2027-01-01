import { Timestamp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

export const POSICIONES = Object.freeze([
  "POR",
  "DFC",
  "LAT",
  "MCD",
  "MC",
  "MCO",
  "EXT",
  "DEL",
]);

export const POSICION_CUMULOS = Object.freeze({
  PORTERO: ["POR"],
  DEFENSA: ["DFC", "LAT"],
  MEDIO: ["MCD", "MC", "MCO"],
  OFENSIVA: ["EXT", "DEL"],
});

export const DEFAULT_MULTIPLICADOR_POSICION = Object.freeze({
  POR: 1.0,
  DFC: 1.15,
  LAT: 1.1,
  MCD: 1.1,
  MC: 1.0,
  MCO: 0.95,
  EXT: 0.95,
  DEL: 0.9,
});

export const RANGO_BASE_EUROS = Object.freeze({
  bronce_1: 1_000_000,
  bronce_2: 1_500_000,
  bronce_3: 2_000_000,
  plata_1: 3_000_000,
  plata_2: 4_500_000,
  plata_3: 6_000_000,
  oro_1: 8_000_000,
  oro_2: 14_000_000,
  oro_3: 22_000_000,
  all_star_1: 25_000_000,
  all_star_2: 28_000_000,
  all_star_3: 32_000_000,
  leyenda_1: 35_000_000,
  leyenda_2: 44_000_000,
  leyenda_3: 54_000_000,
  clase_mundial_1: 65_000_000,
  clase_mundial_2: 80_000_000,
  clase_mundial_3: 95_000_000,
  salon_fama: 110_000_000,
  // Respaldo de compatibilidad con registros de prueba previos
  bronce: 1_000_000,
  plata: 3_000_000,
  oro: 8_000_000,
  all_star: 25_000_000,
  allstar: 25_000_000,
  leyenda: 35_000_000,
  clase_mundial: 65_000_000,
});

export const ESTADOS_JUGADOR = Object.freeze([
  "libre",
  "en_club",
  "en_venta",
  "prestado",
]);
export const COMPETITION_TYPES = Object.freeze(["LEAGUE", "CUP"]);
export const COMPETITION_FORMATS = Object.freeze([
  "ROUND_ROBIN",
  "KNOCKOUT",
  "GROUP_AND_KNOCKOUT",
]);
export const THEME_SLUGS = Object.freeze([
  "laliga",
  "champions",
  "europa",
  "custom-cup",
]);
export const MATCH_STATUSES = Object.freeze(["PENDING", "PLAYED", "WALKOVER"]);
export const MOVIMIENTO_TIPOS = Object.freeze([
  "premio",
  "ingreso",
  "fichaje",
  "venta",
  "ajuste",
]);

const DAYS_30_MS = 30 * 24 * 60 * 60 * 1000;

function assertNonEmptyString(value, fieldName) {
  const clean = String(value ?? "").trim();
  if (!clean) throw new Error(`El campo "${fieldName}" es obligatorio.`);
  return clean;
}

function assertInt(value, fieldName, min = 0) {
  const n = Number(value);
  if (!Number.isInteger(n) || (min !== null && n < min)) {
    throw new Error(
      `El campo "${fieldName}" debe ser un entero${min !== null ? ` >= ${min}` : ""}.`,
    );
  }
  return n;
}

function uniqueStringArray(arr) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((v) => String(v ?? "").trim()).filter(Boolean))];
}

function toTimestamp(value) {
  if (value instanceof Timestamp) return value;
  if (value instanceof Date) return Timestamp.fromDate(value);
  if (typeof value === "number" || typeof value === "string") {
    const d = new Date(value);
    if (!Number.isNaN(d.valueOf())) return Timestamp.fromDate(d);
  }
  return Timestamp.now();
}

export function isRankExpired(
  rangoVerificadoEn,
  nowMs = Date.now(),
  diasVigencia = 30,
) {
  if (!rangoVerificadoEn) return false;
  const ms =
    rangoVerificadoEn instanceof Timestamp
      ? rangoVerificadoEn.toMillis()
      : Date.parse(rangoVerificadoEn);
  if (!Number.isFinite(ms)) return false;
  const limitMs = (Number(diasVigencia) || 30) * 24 * 60 * 60 * 1000;
  return nowMs - ms > limitMs;
}

export function calculateGRL(rendimiento, minPerf = 0.7, maxPerf = 1.5) {
  const min = Number(minPerf);
  const max = Number(maxPerf);
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return 50;
  const r = Number(rendimiento);
  const safeR = Number.isFinite(r) ? r : min;
  const pct = ((safeR - min) / (max - min)) * 100;
  return Math.round(Math.min(100, Math.max(0, pct)));
}

export function calculatePlayerEconomics({
  rango,
  rendimiento = 1,
  rangoVerificadoEn = null,
  config = null,
}) {
  const cleanRango = String(rango ?? "")
    .trim()
    .toLowerCase();
  const baseMap = config?.basePorRango || RANGO_BASE_EUROS;
  const base = baseMap[cleanRango] ?? RANGO_BASE_EUROS[cleanRango];
  if (!base) {
    throw new Error(
      `Rango inválido "${rango}". Válidos: ${Object.keys(RANGO_BASE_EUROS).join(", ")}`,
    );
  }
  const econ = config?.economia || {};
  const minPerf = Number(econ.rendimientoMin ?? 0.7);
  const maxPerf = Number(econ.rendimientoMax ?? 1.5);
  const clauseMult = Number(econ.multiplicadorClausula ?? 1.5);
  const penaltyPct = Number(econ.penalizacionRangoVencidoPct ?? 20);
  const validDays = Number(econ.diasVigenciaRango ?? 30);

  const perfRaw = Number(rendimiento);
  const perf = Number.isFinite(perfRaw)
    ? Math.min(maxPerf, Math.max(minPerf, Number(perfRaw.toFixed(4))))
    : 1;

  const grl = calculateGRL(perf, minPerf, maxPerf);
  const valor = Math.round(base * perf);
  const expired = isRankExpired(rangoVerificadoEn, Date.now(), validDays);
  const expiredFactor = expired ? 1 - penaltyPct / 100 : 1;
  const clausula = Math.round(valor * clauseMult * expiredFactor);
  return {
    rango: cleanRango,
    rendimiento: perf,
    grl,
    valor,
    clausula,
    rangoVencido: expired,
  };
}

/**
 * Calcula dinámicamente premios decrecientes a partir del máximo del campeón
 * y la variable de control porcentual (0..1). Ej: max=50M, factor=0.6, count=4 -> [50M, 30M, 18M, 10.8M].
 */
export function calculateDynamicPrizes({
  maxCampeon = 0,
  factorControl = 0.6,
  count = 4,
}) {
  const max = assertInt(maxCampeon, "maxCampeon", 0);
  const factor = Number(factorControl);
  if (!Number.isFinite(factor) || factor < 0 || factor > 1) {
    throw new Error(
      'La variable de control "factorControl" debe estar entre 0 y 1 (ej. 0.6 para 60%).',
    );
  }
  const totalSlots = assertInt(count, "count", 1);
  const list = [];
  for (let i = 0; i < totalSlots; i++) {
    list.push(Math.round(max * Math.pow(factor, i)));
  }
  return list;
}

export const KNOCKOUT_STAGE_PRIORITY = Object.freeze([
  "CAMPEON",
  "F",
  "SF",
  "QF",
  "R16",
  "R32",
]);

const KNOCKOUT_STAGE_ALIASES = Object.freeze({
  CAMPEON: "CAMPEON",
  F: "F",
  FINAL: "F",
  SF: "SF",
  SEMIFINAL: "SF",
  SEMIFINALES: "SF",
  QF: "QF",
  CUARTOS: "QF",
  R16: "R16",
  OCTAVOS: "R16",
  R32: "R32",
  DIECISEISAVOS: "R32",
});

export function normalizeKnockoutStage(stage) {
  const raw = String(stage || "").trim().toUpperCase();
  if (!raw) return "";
  if (KNOCKOUT_STAGE_ALIASES[raw]) return KNOCKOUT_STAGE_ALIASES[raw];
  const rondaMatch = raw.match(/^RONDA_(\d+)$/);
  if (rondaMatch) return `R${rondaMatch[1]}`;
  return raw;
}

export function isMatchUnlocked(match, comp) {
  const matchMd = Number(match?.matchday) || 1;
  const activeMd = Number(comp?.currentMatchday) || 1;
  return matchMd <= activeMd;
}

export function isMatchPlayable(match, comp) {
  if (!match) return false;
  if (match.status !== "PENDING") return false;
  if (match.homeTeamId === "TBD" || match.awayTeamId === "TBD") return false;
  return isMatchUnlocked(match, comp);
}

export function calculateKnockoutPrizes({
  maxCampeon = 0,
  factorControl = 0.6,
  teamCount = 8,
}) {
  const max = assertInt(maxCampeon, "maxCampeon", 0);
  const factor = Number(factorControl);
  if (!Number.isFinite(factor) || factor < 0 || factor > 1) {
    throw new Error(
      'La variable de control "factorControl" debe estar entre 0 y 1.',
    );
  }
  const n = assertInt(teamCount, "teamCount", 2);
  const stages = ["CAMPEON", "F"];
  if (n >= 4) stages.push("SF");
  if (n >= 8) stages.push("QF");
  if (n >= 16) stages.push("R16");
  if (n >= 32) stages.push("R32");

  return stages.map((stage, idx) => ({
    stage,
    amount: Math.round(max * Math.pow(factor, idx)),
  }));
}

export function createSeasonDoc({ name, isActive = true, createdAt = null }) {
  return {
    name: assertNonEmptyString(name, "name"),
    isActive: Boolean(isActive),
    createdAt: toTimestamp(createdAt),
  };
}

export function createTeamDoc({
  name,
  logoUrl = "",
  primaryColor = "#EE1D23",
  discordRoleId = "",
  presidenteId = null,
  minJugadores = 8,
  maxJugadores = 12,
  presupuesto = 0,
  avisos = 0,
  playerIds = [],
  matchIds = [],
  createdAt = null,
}) {
  const minJ = assertInt(minJugadores, "minJugadores", 1);
  const maxJ = assertInt(maxJugadores, "maxJugadores", minJ);
  return {
    name: assertNonEmptyString(name, "name"),
    logoUrl: String(logoUrl ?? "").trim(),
    primaryColor: String(primaryColor || "#EE1D23").trim(),
    discordRoleId: String(discordRoleId ?? "").trim(),
    presidenteId: presidenteId ? String(presidenteId).trim() : null,
    minJugadores: minJ,
    maxJugadores: maxJ,
    presupuesto: assertInt(presupuesto, "presupuesto", null),
    avisos: assertInt(avisos, "avisos", 0),
    playerIds: uniqueStringArray(playerIds),
    matchIds: uniqueStringArray(matchIds),
    createdAt: toTimestamp(createdAt),
  };
}

export function createDivisionDoc({
  seasonId,
  name,
  esOficial = true,
  tier = 1,
  numeroEquipos,
  minJugadores = 8,
  maxJugadores = 12,
  ascensos = 0,
  descensos = 0,
  presupuestoIngreso = 0,
  competitionId = null,
  teamIds = [],
}) {
  const numEquipos = assertInt(numeroEquipos, "numeroEquipos", 2);
  if (numEquipos % 2 !== 0) {
    throw new Error(
      `"numeroEquipos" debe ser un número PAR >= 2 (recibido: ${numEquipos}).`,
    );
  }
  const minJ = assertInt(minJugadores, "minJugadores", 1);
  const maxJ = assertInt(maxJugadores, "maxJugadores", minJ);
  const asc = assertInt(ascensos, "ascensos", 0);
  const desc = assertInt(descensos, "descensos", 0);
  if (asc + desc > numEquipos) {
    throw new Error(
      `La suma de ascensos (${asc}) + descensos (${desc}) no puede superar numeroEquipos (${numEquipos}).`,
    );
  }
  const cleanTeams = uniqueStringArray(teamIds);
  if (cleanTeams.length > numEquipos) {
    throw new Error(
      `La división admite máximo ${numEquipos} equipos (recibidos: ${cleanTeams.length}).`,
    );
  }

  return {
    seasonId: assertNonEmptyString(seasonId, "seasonId"),
    name: assertNonEmptyString(name, "name"),
    esOficial: Boolean(esOficial),
    tier: assertInt(tier, "tier", 1),
    numeroEquipos: numEquipos,
    minJugadores: minJ,
    maxJugadores: maxJ,
    ascensos: asc,
    descensos: desc,
    presupuestoIngreso: assertInt(presupuestoIngreso, "presupuestoIngreso", 0),
    competitionId: competitionId ? String(competitionId).trim() : null,
    teamIds: cleanTeams,
  };
}

export function suggestCompetitionAwardWeight({
  type = "LEAGUE",
  themeSlug = "laliga",
  esDivisionOficial = false,
  tier = 1,
} = {}) {
  if (themeSlug === "champions") return 7;
  if (themeSlug === "europa") return 4;
  if (esDivisionOficial || type === "LEAGUE") {
    const t = Math.max(1, Math.round(Number(tier) || 1));
    if (t === 1) return 5;
    if (t === 2) return 3;
    if (t === 3) return 2;
    return 1;
  }
  if (type === "CUP" || themeSlug === "custom-cup") return 3;
  return 2;
}

export function createCompetitionDoc({
  seasonId,
  name,
  type = "LEAGUE",
  format = "ROUND_ROBIN",
  esDivisionOficial = false,
  tier = 1,
  ascensos = 0,
  descensos = 0,
  isDoubleRound = false,
  currentMatchday = 1,
  maxParticipants = null,
  themeSlug = "laliga",
  themeVars = null,
  eligibleDivisionIds = [],
  participantTeamIds = [],
  fixtureGenerated = false,
  premios = {},
  pesoPremios = null,
}) {
  if (!COMPETITION_TYPES.includes(type)) {
    throw new Error(`Tipo de competición inválido: ${type}`);
  }
  if (!COMPETITION_FORMATS.includes(format)) {
    throw new Error(`Formato de competición inválido: ${format}`);
  }
  if (!THEME_SLUGS.includes(themeSlug)) {
    throw new Error(`Tema inválido: ${themeSlug}`);
  }

  const participants = uniqueStringArray(participantTeamIds);
  const porIngreso = assertInt(
    premios.porIngreso ?? 0,
    "premios.porIngreso",
    0,
  );
  const maxCampeon = assertInt(
    premios.maxCampeon ?? 0,
    "premios.maxCampeon",
    0,
  );
  const factorControl =
    premios.factorControl !== undefined ? Number(premios.factorControl) : 0.6;
  const victoria = assertInt(premios.victoria ?? 0, "premios.victoria", 0);
  const empate = assertInt(premios.empate ?? 0, "premios.empate", 0);

  const porPuesto =
    Array.isArray(premios.porPuesto) && premios.porPuesto.length
      ? premios.porPuesto.map((v, idx) =>
          assertInt(v, `premios.porPuesto[${idx}]`, 0),
        )
      : maxCampeon > 0
        ? calculateDynamicPrizes({
            maxCampeon,
            factorControl,
            count: Math.max(1, participants.length || 4),
          })
        : [];

  const maxCap =
    maxParticipants === null ||
    maxParticipants === "" ||
    maxParticipants === undefined
      ? null
      : assertInt(maxParticipants, "maxParticipants", 2);

  if (esDivisionOficial) {
    if (maxCap === null || maxCap % 2 !== 0) {
      throw new Error(
        "Una división oficial requiere un cupo PAR de equipos >= 2.",
      );
    }
  }
  const asc = assertInt(ascensos ?? 0, "ascensos", 0);
  const desc = assertInt(descensos ?? 0, "descensos", 0);
  if (maxCap !== null && asc + desc > maxCap) {
    throw new Error(
      `Ascensos (${asc}) + descensos (${desc}) no puede superar el cupo (${maxCap}).`,
    );
  }
  if (maxCap !== null && participants.length > maxCap) {
    throw new Error(
      `La competición admite máximo ${maxCap} participantes (recibidos: ${participants.length}).`,
    );
  }

  const porRonda =
    Array.isArray(premios.porRonda) && premios.porRonda.length
      ? premios.porRonda.map((r, idx) => ({
          stage: assertNonEmptyString(
            r?.stage,
            `premios.porRonda[${idx}].stage`,
          ),
          amount: assertInt(
            r?.amount ?? 0,
            `premios.porRonda[${idx}].amount`,
            0,
          ),
        }))
      : format !== "ROUND_ROBIN" && maxCampeon > 0
        ? calculateKnockoutPrizes({
            maxCampeon,
            factorControl,
            teamCount: maxCap || participants.length || 8,
          })
        : [];

  return {
    seasonId: assertNonEmptyString(seasonId, "seasonId"),
    name: assertNonEmptyString(name, "name"),
    type,
    format,
    isDoubleRound: Boolean(isDoubleRound),
    currentMatchday: assertInt(currentMatchday, "currentMatchday", 1),
    esDivisionOficial: Boolean(esDivisionOficial),
    tier: assertInt(tier ?? 1, "tier", 1),
    ascensos: asc,
    descensos: desc,
    maxParticipants: maxCap,
    divisionId: null,
    themeSlug,
    themeVars:
      themeSlug === "custom-cup"
        ? {
            primaryBg: String(themeVars?.primaryBg || "#141824"),
            accentColor: String(themeVars?.accentColor || "#EE1D23"),
            cardBorder: String(themeVars?.cardBorder || "#334155"),
            logoUrl: String(themeVars?.logoUrl ?? "").trim(),
            bannerBgUrl: String(themeVars?.bannerBgUrl ?? "").trim(),
            audioUrl: String(themeVars?.audioUrl ?? "").trim(),
          }
        : themeVars?.logoUrl || themeVars?.bannerBgUrl || themeVars?.audioUrl
          ? {
              logoUrl: String(themeVars?.logoUrl ?? "").trim(),
              bannerBgUrl: String(themeVars?.bannerBgUrl ?? "").trim(),
              audioUrl: String(themeVars?.audioUrl ?? "").trim(),
            }
          : null,
    eligibleDivisionIds: uniqueStringArray(eligibleDivisionIds),
    participantTeamIds: participants,
    fixtureGenerated: Boolean(fixtureGenerated),
    pesoPremios: (() => {
      const parsed =
        pesoPremios === null || pesoPremios === undefined || pesoPremios === ""
          ? suggestCompetitionAwardWeight({
              type,
              themeSlug,
              esDivisionOficial,
              tier,
            })
          : Number(pesoPremios);
      if (!Number.isFinite(parsed)) {
        return suggestCompetitionAwardWeight({
          type,
          themeSlug,
          esDivisionOficial,
          tier,
        });
      }
      return Math.round(Math.min(20, Math.max(0, parsed)) * 10) / 10;
    })(),
    premios: {
      porIngreso,
      maxCampeon,
      factorControl,
      victoria,
      empate,
      porPuesto,
      porRonda,
    },
  };
}

export function createQualificationRuleDoc({
  seasonId,
  sourceCompetitionId,
  sourceDivisionId = null,
  targetCompetitionId,
  rankFrom,
  rankTo,
  badgeColor = "#2878FF",
  label = "",
}) {
  const from = assertInt(rankFrom, "rankFrom", 1);
  const to = assertInt(rankTo, "rankTo", from);
  return {
    seasonId: assertNonEmptyString(seasonId, "seasonId"),
    sourceCompetitionId: assertNonEmptyString(
      sourceCompetitionId,
      "sourceCompetitionId",
    ),
    sourceDivisionId: sourceDivisionId ? String(sourceDivisionId).trim() : null,
    targetCompetitionId: assertNonEmptyString(
      targetCompetitionId,
      "targetCompetitionId",
    ),
    rankFrom: from,
    rankTo: to,
    badgeColor: String(badgeColor || "#2878FF").trim(),
    label: String(label ?? "").trim(),
  };
}

export function buildMatchId(
  seasonId,
  competitionId,
  matchday,
  homeTeamId,
  awayTeamId,
  leg = 1,
) {
  return `${seasonId}_${competitionId}_md${matchday}_l${leg}_${homeTeamId}_vs_${awayTeamId}`;
}

export function createMatchDoc({
  seasonId,
  competitionId,
  divisionId = null,
  matchday,
  stage = "REGULAR",
  tieKey = null,
  leg = 1,
  homeTeamId,
  awayTeamId,
  homeScore = null,
  awayScore = null,
  winnerTeamId = null,
  nextMatchTargets = [],
  status = "PENDING",
  scheduledDate = null,
  events = [],
}) {
  if (!MATCH_STATUSES.includes(status)) {
    throw new Error(`Estado de partido inválido: ${status}`);
  }
  const home = assertNonEmptyString(homeTeamId, "homeTeamId");
  const away = assertNonEmptyString(awayTeamId, "awayTeamId");
  if (home !== "TBD" && home === away) {
    throw new Error("Un equipo no puede jugar contra sí mismo.");
  }

  return {
    seasonId: assertNonEmptyString(seasonId, "seasonId"),
    competitionId: assertNonEmptyString(competitionId, "competitionId"),
    divisionId: divisionId ? String(divisionId).trim() : null,
    matchday: assertInt(matchday, "matchday", 1),
    stage: String(stage || "REGULAR").trim(),
    tieKey: tieKey ? String(tieKey).trim() : null,
    leg: assertInt(leg, "leg", 1),
    homeTeamId: home,
    awayTeamId: away,
    homeScore: homeScore === null ? null : assertInt(homeScore, "homeScore", 0),
    awayScore: awayScore === null ? null : assertInt(awayScore, "awayScore", 0),
    winnerTeamId: winnerTeamId ? String(winnerTeamId).trim() : null,
    nextMatchTargets: Array.isArray(nextMatchTargets)
      ? nextMatchTargets.map((t) => ({
          matchId: assertNonEmptyString(
            t.matchId,
            "nextMatchTargets[].matchId",
          ),
          slot: t.slot === "AWAY" ? "AWAY" : "HOME",
        }))
      : [],
    status,
    scheduledDate: scheduledDate ? toTimestamp(scheduledDate) : null,
    events: Array.isArray(events)
      ? events.map((ev) => {
          const rawPts = ev.puntaje;
          const hasPts =
            rawPts !== null && rawPts !== undefined && String(rawPts).trim() !== "";
          const ptsNum = hasPts ? Number(rawPts) : null;
          if (hasPts && (!Number.isFinite(ptsNum) || ptsNum < 0)) {
            throw new Error('El campo "events[].puntaje" debe ser un número >= 0.');
          }
          return {
            jugadorId: assertNonEmptyString(ev.jugadorId, "events[].jugadorId"),
            teamId: assertNonEmptyString(ev.teamId, "events[].teamId"),
            goles: assertInt(ev.goles ?? 0, "events[].goles", 0),
            asistencias: assertInt(
              ev.asistencias ?? 0,
              "events[].asistencias",
              0,
            ),
            paradas: assertInt(ev.paradas ?? 0, "events[].paradas", 0),
            puntaje: ptsNum === null ? null : Number(ptsNum.toFixed(2)),
          };
        })
      : [],
  };
}

export function buildTeamStatsId(seasonId, competitionId, teamId) {
  return `${seasonId}_${competitionId}_${teamId}`;
}

export function createTeamCompetitionStatsDoc({
  seasonId,
  competitionId,
  divisionId = null,
  teamId,
  matchIds = [],
  totalMatches = 0,
  playedMatches = 0,
  points = 0,
  goalsFor = 0,
  goalsAgainst = 0,
  wins = 0,
  draws = 0,
  losses = 0,
}) {
  const cleanMatches = uniqueStringArray(matchIds);
  const total = Math.max(
    assertInt(totalMatches, "totalMatches", 0),
    cleanMatches.length,
  );
  const played = assertInt(playedMatches, "playedMatches", 0);
  return {
    seasonId: assertNonEmptyString(seasonId, "seasonId"),
    competitionId: assertNonEmptyString(competitionId, "competitionId"),
    divisionId: divisionId ? String(divisionId).trim() : null,
    teamId: assertNonEmptyString(teamId, "teamId"),
    matchIds: cleanMatches,
    totalMatches: total,
    playedMatches: played,
    remainingMatches: Math.max(0, total - played),
    points: assertInt(points, "points", 0),
    goalsFor: assertInt(goalsFor, "goalsFor", 0),
    goalsAgainst: assertInt(goalsAgainst, "goalsAgainst", 0),
    wins: assertInt(wins, "wins", 0),
    draws: assertInt(draws, "draws", 0),
    losses: assertInt(losses, "losses", 0),
  };
}

export function createJugadorDoc({
  discordId,
  discordUser,
  robloxId = "",
  robloxUser,
  apodo = "",
  posicion,
  rango,
  rangoVerificadoEn = null,
  rendimiento = 1,
  teamId = null,
  estado = null,
  stats = {},
}) {
  const cleanPos = String(posicion ?? "")
    .trim()
    .toUpperCase();
  if (!POSICIONES.includes(cleanPos)) {
    throw new Error(
      `Posición inválida "${posicion}". Válidas: ${POSICIONES.join(", ")}`,
    );
  }
  const cleanTeamId = teamId ? String(teamId).trim() : null;
  const finalEstado = estado || (cleanTeamId ? "en_club" : "libre");
  if (!ESTADOS_JUGADOR.includes(finalEstado)) {
    throw new Error(`Estado de jugador inválido: ${finalEstado}`);
  }

  const verifiedAt = rangoVerificadoEn
    ? toTimestamp(rangoVerificadoEn)
    : Timestamp.now();
  const econ = calculatePlayerEconomics({
    rango,
    rendimiento,
    rangoVerificadoEn: verifiedAt,
  });

  return {
    discordId: assertNonEmptyString(discordId, "discordId"),
    discordUser: assertNonEmptyString(discordUser, "discordUser"),
    robloxId: String(robloxId ?? "").trim(),
    robloxUser: assertNonEmptyString(robloxUser, "robloxUser"),
    apodo: String(apodo || robloxUser).trim(),
    posicion: cleanPos,
    rango: econ.rango,
    rangoVerificadoEn: verifiedAt,
    rendimiento: econ.rendimiento,
    grl: econ.grl,
    valor: econ.valor,
    clausula: econ.clausula,
    teamId: cleanTeamId,
    estado: finalEstado,
    careerStats: {
      partidos: assertInt(stats.partidos ?? 0, "stats.partidos", 0),
      goles: assertInt(stats.goles ?? 0, "stats.goles", 0),
      asistencias: assertInt(stats.asistencias ?? 0, "stats.asistencias", 0),
      paradas: assertInt(stats.paradas ?? 0, "stats.paradas", 0),
    },
    statsBySeason: {},
  };
}

export function createMovimientoDoc({
  teamId,
  monto,
  tipo,
  referencia = "",
  competitionId = null,
  matchId = null,
  amistosoId = null,
  fecha = null,
}) {
  if (!MOVIMIENTO_TIPOS.includes(tipo)) {
    throw new Error(`Tipo de movimiento inválido: ${tipo}`);
  }
  const amount = Number(monto);
  if (!Number.isInteger(amount)) {
    throw new Error('El campo "monto" debe ser un número entero en euros.');
  }
  return {
    teamId: assertNonEmptyString(teamId, "teamId"),
    monto: amount,
    tipo,
    referencia: String(referencia ?? "").trim(),
    competitionId: competitionId ? String(competitionId).trim() : null,
    matchId: matchId ? String(matchId).trim() : null,
    amistosoId: amistosoId ? String(amistosoId).trim() : null,
    fecha: toTimestamp(fecha),
  };
}

export function createAuditLogDoc({
  source = "web",
  action,
  actorId,
  actorName = "",
  robloxUser = "",
  discordUser = "",
  discordId = "",
  summary,
  entityType = "",
  entityId = "",
  metadata = {},
  createdAt = null,
}) {
  return {
    source,
    action: assertNonEmptyString(action, "action"),
    actorId: assertNonEmptyString(actorId, "actorId"),
    actorName: String(actorName ?? "").trim(),
    robloxUser: String(robloxUser ?? "").trim(),
    discordUser: String(discordUser ?? "").trim(),
    discordId: String(discordId ?? "").trim(),
    summary: assertNonEmptyString(summary, "summary"),
    entityType: String(entityType ?? "").trim(),
    entityId: String(entityId ?? "").trim(),
    metadata: metadata && typeof metadata === "object" ? metadata : {},
    createdAt: toTimestamp(createdAt),
  };
}
