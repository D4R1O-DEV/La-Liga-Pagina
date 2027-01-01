import {
  doc,
  onSnapshot,
  setDoc,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { auth, db } from "../firebase.js";
import { getUserRole, isAdminRole } from "../config.js";
import {
  DEFAULT_MULTIPLICADOR_POSICION,
  POSICIONES,
  RANGO_BASE_EUROS,
} from "../models/schema.js";

const CONFIG_DOC_REF = () => doc(db, "config_liga", "general");

export const DEFAULT_LIGA_CONFIG = Object.freeze({
  economia: {
    multiplicadorClausula: 1.5,
    penalizacionRangoVencidoPct: 20,
    diasVigenciaRango: 30,
    rendimientoMin: 0.7,
    rendimientoMax: 1.5,
    cambioRendimientoMaxJornadaPct: 6,
    puntajeReferencia: 1100,
    impactoPuntajePct: 10,
    umbralRendimientoNeutro: 2.0,
    sensibilidadPuntaje: 50,
    retencionRendimientoTemporadaPct: 50,
  },
  multiplicadorPosicion: { ...DEFAULT_MULTIPLICADOR_POSICION },
  sectoresPuntos: {
    delantero: { gol: 2.0, asistencia: 1.5, parada: 0 },
    medio: { gol: 2.5, asistencia: 2.0, parada: 0 },
    defensa: { gol: 3.5, asistencia: 3.0, parada: 0 },
    portero: { gol: 4.0, asistencia: 3.0, parada: 0.5 },
  },
  partidos: {
    puntosVictoria: 3,
    puntosEmpate: 1,
    puntosDerrota: 0,
    walkoverGolesFavor: 3,
    walkoverGolesContra: 0,
    premioAmistoso: 0,
  },
  premiosTemporada: {
    topXMejorEquipo: 8,
    factorPesoPremios: 1,
    balonGol: 3,
    balonAsistencia: 2,
    guanteAtajada: 10,
    equipoVictoria: 35,
    equipoEmpate: 12,
    equipoDerrota: -10,
    equipoGol: 2,
  },
  basePorRango: {
    bronce_1: RANGO_BASE_EUROS.bronce_1,
    bronce_2: RANGO_BASE_EUROS.bronce_2,
    bronce_3: RANGO_BASE_EUROS.bronce_3,
    plata_1: RANGO_BASE_EUROS.plata_1,
    plata_2: RANGO_BASE_EUROS.plata_2,
    plata_3: RANGO_BASE_EUROS.plata_3,
    oro_1: RANGO_BASE_EUROS.oro_1,
    oro_2: RANGO_BASE_EUROS.oro_2,
    oro_3: RANGO_BASE_EUROS.oro_3,
    all_star_1: RANGO_BASE_EUROS.all_star_1,
    all_star_2: RANGO_BASE_EUROS.all_star_2,
    all_star_3: RANGO_BASE_EUROS.all_star_3,
    leyenda_1: RANGO_BASE_EUROS.leyenda_1,
    leyenda_2: RANGO_BASE_EUROS.leyenda_2,
    leyenda_3: RANGO_BASE_EUROS.leyenda_3,
    clase_mundial_1: RANGO_BASE_EUROS.clase_mundial_1,
    clase_mundial_2: RANGO_BASE_EUROS.clase_mundial_2,
    clase_mundial_3: RANGO_BASE_EUROS.clase_mundial_3,
    salon_fama: RANGO_BASE_EUROS.salon_fama,
  },
});

export function mergeLigaConfig(raw = {}) {
  return {
    economia: { ...DEFAULT_LIGA_CONFIG.economia, ...(raw.economia || {}) },
    multiplicadorPosicion: {
      ...DEFAULT_LIGA_CONFIG.multiplicadorPosicion,
      ...(raw.multiplicadorPosicion || {}),
    },
    sectoresPuntos: {
      delantero: {
        ...DEFAULT_LIGA_CONFIG.sectoresPuntos.delantero,
        ...(raw.sectoresPuntos?.delantero || {}),
      },
      medio: {
        ...DEFAULT_LIGA_CONFIG.sectoresPuntos.medio,
        ...(raw.sectoresPuntos?.medio || {}),
      },
      defensa: {
        ...DEFAULT_LIGA_CONFIG.sectoresPuntos.defensa,
        ...(raw.sectoresPuntos?.defensa || {}),
      },
      portero: {
        ...DEFAULT_LIGA_CONFIG.sectoresPuntos.portero,
        ...(raw.sectoresPuntos?.portero || {}),
      },
    },
    partidos: { ...DEFAULT_LIGA_CONFIG.partidos, ...(raw.partidos || {}) },
    premiosTemporada: {
      ...DEFAULT_LIGA_CONFIG.premiosTemporada,
      ...(raw.premiosTemporada || {}),
    },
    basePorRango: {
      ...DEFAULT_LIGA_CONFIG.basePorRango,
      ...(raw.basePorRango || {}),
    },
  };
}

export function subscribeLigaConfig(callback, onError) {
  return onSnapshot(
    CONFIG_DOC_REF(),
    (snap) => {
      callback(mergeLigaConfig(snap.exists() ? snap.data() : {}));
    },
    onError,
  );
}

function num(val, fallback, min = -Infinity, max = Infinity) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return n;
}

export async function saveLigaConfig(input) {
  if (!isAdminRole(getUserRole(auth.currentUser?.uid))) {
    throw new Error("Solo Admin/Owner puede modificar la configuración.");
  }
  const merged = mergeLigaConfig(input);
  const e = merged.economia;
  if (e.rendimientoMin > e.rendimientoMax) {
    throw new Error(
      "El rendimiento mínimo no puede superar al rendimiento máximo.",
    );
  }

  const payload = {
    economia: {
      multiplicadorClausula: num(e.multiplicadorClausula, 1.5, 1, 10),
      penalizacionRangoVencidoPct: num(
        e.penalizacionRangoVencidoPct,
        20,
        0,
        90,
      ),
      diasVigenciaRango: Math.round(num(e.diasVigenciaRango, 30, 1, 365)),
      rendimientoMin: num(e.rendimientoMin, 0.7, 0.1, 1.5),
      rendimientoMax: num(e.rendimientoMax, 1.5, 0.5, 5),
      cambioRendimientoMaxJornadaPct: num(
        e.cambioRendimientoMaxJornadaPct,
        6,
        0.5,
        100,
      ),
      puntajeReferencia: num(e.puntajeReferencia, 1100, 1, 100000),
      impactoPuntajePct: num(e.impactoPuntajePct, 10, 0.1, 100),
      umbralRendimientoNeutro: num(e.umbralRendimientoNeutro, 2.0, 0, 100000),
      sensibilidadPuntaje: num(e.sensibilidadPuntaje, 50, 0.1, 100000),
      retencionRendimientoTemporadaPct: num(
        e.retencionRendimientoTemporadaPct,
        50,
        0,
        100,
      ),
    },
    multiplicadorPosicion: Object.fromEntries(
      POSICIONES.map((pos) => [
        pos,
        num(
          merged.multiplicadorPosicion?.[pos],
          DEFAULT_MULTIPLICADOR_POSICION[pos] ?? 1,
          0,
          10,
        ),
      ]),
    ),
    sectoresPuntos: {
      delantero: {
        gol: num(merged.sectoresPuntos.delantero.gol, 2, 0, 50),
        asistencia: num(merged.sectoresPuntos.delantero.asistencia, 1.5, 0, 50),
        parada: num(merged.sectoresPuntos.delantero.parada, 0, 0, 50),
      },
      medio: {
        gol: num(merged.sectoresPuntos.medio.gol, 2.5, 0, 50),
        asistencia: num(merged.sectoresPuntos.medio.asistencia, 2, 0, 50),
        parada: num(merged.sectoresPuntos.medio.parada, 0, 0, 50),
      },
      defensa: {
        gol: num(merged.sectoresPuntos.defensa.gol, 3.5, 0, 50),
        asistencia: num(merged.sectoresPuntos.defensa.asistencia, 3, 0, 50),
        parada: num(merged.sectoresPuntos.defensa.parada, 0, 0, 50),
      },
      portero: {
        gol: num(merged.sectoresPuntos.portero.gol, 4, 0, 50),
        asistencia: num(merged.sectoresPuntos.portero.asistencia, 3, 0, 50),
        parada: num(merged.sectoresPuntos.portero.parada, 0.5, 0, 50),
      },
    },
    partidos: {
      puntosVictoria: Math.round(num(merged.partidos.puntosVictoria, 3, 0, 20)),
      puntosEmpate: Math.round(num(merged.partidos.puntosEmpate, 1, 0, 20)),
      puntosDerrota: Math.round(num(merged.partidos.puntosDerrota, 0, -10, 10)),
      walkoverGolesFavor: Math.round(
        num(merged.partidos.walkoverGolesFavor, 3, 1, 20),
      ),
      walkoverGolesContra: Math.round(
        num(merged.partidos.walkoverGolesContra, 0, 0, 10),
      ),
      premioAmistoso: Math.max(
        0,
        Math.round(num(merged.partidos.premioAmistoso, 0, 0, 1000000000)),
      ),
    },
    premiosTemporada: {
      topXMejorEquipo: Math.round(
        num(merged.premiosTemporada.topXMejorEquipo, 8, 1, 30),
      ),
      factorPesoPremios: num(
        merged.premiosTemporada.factorPesoPremios,
        1,
        0,
        10,
      ),
      balonGol: num(merged.premiosTemporada.balonGol, 3, 0, 50),
      balonAsistencia: num(merged.premiosTemporada.balonAsistencia, 2, 0, 50),
      guanteAtajada: num(merged.premiosTemporada.guanteAtajada, 10, 0, 50),
      equipoVictoria: num(merged.premiosTemporada.equipoVictoria, 35, 0, 200),
      equipoEmpate: num(merged.premiosTemporada.equipoEmpate, 12, 0, 200),
      equipoDerrota: num(merged.premiosTemporada.equipoDerrota, -10, -100, 50),
      equipoGol: num(merged.premiosTemporada.equipoGol, 2, 0, 50),
    },
    basePorRango: Object.fromEntries(
      Object.entries(merged.basePorRango).map(([k, v]) => [
        k,
        Math.max(0, Math.round(Number(v) || 0)),
      ]),
    ),
    updatedAt: Timestamp.now(),
  };

  await setDoc(CONFIG_DOC_REF(), payload, { merge: true });
  return payload;
}
