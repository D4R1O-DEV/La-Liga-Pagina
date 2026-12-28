import {
    collection, doc, getDoc, getDocs, setDoc, writeBatch, Timestamp
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { auth, db } from "../firebase.js";
import { getUserRole, isAdminRole } from "../config.js";
import { createSeasonDoc } from "../models/schema.js";

const NEW_COLLECTIONS = Object.freeze([
    "seasons",
    "teams",
    "divisions",
    "competitions",
    "qualification_rules",
    "matches",
    "team_competition_stats",
    "jugadores",
    "mercado_resumen",
    "movimientos",
    "noticias",
    "amistosos",
    "ofertas",
    "verificaciones"
]);

function assertAdminSession() {
    const role = getUserRole(auth.currentUser?.uid);
    if (!isAdminRole(role)) {
        throw new Error("Acceso denegado: debes iniciar sesión como Owner o Admin.");
    }
}

function serializeValue(val) {
    if (val instanceof Timestamp) {
        return { __fsTsMs: val.toMillis() };
    }
    if (Array.isArray(val)) {
        return val.map(serializeValue);
    }
    if (val && typeof val === "object") {
        const out = {};
        for (const [k, v] of Object.entries(val)) {
            out[k] = serializeValue(v);
        }
        return out;
    }
    return val;
}

function deserializeValue(val) {
    if (Array.isArray(val)) {
        return val.map(deserializeValue);
    }
    if (val && typeof val === "object") {
        if (typeof val.__fsTsMs === "number" && Object.keys(val).length === 1) {
            return Timestamp.fromMillis(val.__fsTsMs);
        }
        const out = {};
        for (const [k, v] of Object.entries(val)) {
            out[k] = deserializeValue(v);
        }
        return out;
    }
    return val;
}

async function commitOpsInChunks(ops, chunkSize = 400) {
    for (let i = 0; i < ops.length; i += chunkSize) {
        const batch = writeBatch(db);
        for (const op of ops.slice(i, i + chunkSize)) {
            if (op.type === "set") batch.set(op.ref, op.data);
            else if (op.type === "delete") batch.delete(op.ref);
        }
        await batch.commit();
    }
}

function triggerJsonDownload(payload, prefix = "laliga-backup") {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${prefix}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Descarga un archivo JSON con todas las colecciones nuevas (incluyendo jugadores/{id}/historial).
 * Opcionalmente incluye una copia de solo lectura de las colecciones antiguas (liga*).
 */
export async function exportFullBackupJSON({ includeLegacy = false, download = true } = {}) {
    assertAdminSession();

    const collectionsData = {};
    const jugadoresHistorial = {};
    let totalDocs = 0;

    for (const colName of NEW_COLLECTIONS) {
        const snap = await getDocs(collection(db, colName));
        collectionsData[colName] = {};
        for (const d of snap.docs) {
            collectionsData[colName][d.id] = serializeValue(d.data());
            totalDocs++;

            if (colName === "jugadores") {
                const histSnap = await getDocs(collection(db, "jugadores", d.id, "historial"));
                if (!histSnap.empty) {
                    jugadoresHistorial[d.id] = {};
                    for (const hd of histSnap.docs) {
                        jugadoresHistorial[d.id][hd.id] = serializeValue(hd.data());
                        totalDocs++;
                    }
                }
            }
        }
    }

    const legacySnapshot = {};
    if (includeLegacy) {
        const generalSnap = await getDoc(doc(db, "liga", "general_data"));
        if (generalSnap.exists()) legacySnapshot.general_data = serializeValue(generalSnap.data());

        legacySnapshot.liga_divisiones = {};
        for (const divId of ["1", "2", "3"]) {
            const dSnap = await getDoc(doc(db, "liga_divisiones", divId));
            if (dSnap.exists()) legacySnapshot.liga_divisiones[divId] = serializeValue(dSnap.data());
        }
    }

    const payload = {
        format: "laliga-v2-backup",
        createdAt: new Date().toISOString(),
        totalDocs,
        collections: collectionsData,
        subcollections: {
            jugadores_historial: jugadoresHistorial
        },
        ...(includeLegacy ? { legacyReadonly: legacySnapshot } : {})
    };

    if (download) triggerJsonDownload(payload, "laliga-v2-backup");
    return payload;
}

/**
 * Restaura las colecciones nuevas desde un archivo .json generado por exportFullBackupJSON().
 * No modifica ni toca colecciones antiguas.
 */
export async function restoreBackupJSON(file) {
    assertAdminSession();
    if (!file) throw new Error("Selecciona un archivo .json de respaldo.");
    if (file.size > 15 * 1024 * 1024) throw new Error("El archivo supera los 15 MB permitidos.");

    let parsed;
    try {
        parsed = JSON.parse(await file.text());
    } catch {
        throw new Error("El archivo no tiene formato JSON válido.");
    }

    if (parsed?.format !== "laliga-v2-backup" || !parsed.collections || typeof parsed.collections !== "object") {
        throw new Error("El archivo no es un respaldo válido de esta plataforma.");
    }

    const ops = [];
    for (const colName of NEW_COLLECTIONS) {
        const docsMap = parsed.collections[colName];
        if (!docsMap || typeof docsMap !== "object") continue;
        for (const [docId, rawData] of Object.entries(docsMap)) {
            ops.push({
                type: "set",
                ref: doc(db, colName, docId),
                data: deserializeValue(rawData)
            });
        }
    }

    const histByPlayer = parsed.subcollections?.jugadores_historial || {};
    for (const [discordId, histMap] of Object.entries(histByPlayer)) {
        if (!histMap || typeof histMap !== "object") continue;
        for (const [histId, rawData] of Object.entries(histMap)) {
            ops.push({
                type: "set",
                ref: doc(db, "jugadores", discordId, "historial", histId),
                data: deserializeValue(rawData)
            });
        }
    }

    if (!ops.length) throw new Error("El respaldo no contiene documentos para restaurar.");
    await commitOpsInChunks(ops);
    return { restoredCount: ops.length };
}

/**
 * Reinicio de fábrica: vacía todas las colecciones nuevas para empezar con datos reales.
 * No toca las colecciones antiguas (liga, liga_divisiones, liga_resultados, historial_temporadas).
 */
export async function factoryResetNewDatabase({
    createInitialSeasonName = "Temporada 1",
    autoDownloadBackup = true
} = {}) {
    assertAdminSession();

    let backupDownloaded = false;
    if (autoDownloadBackup) {
        await exportFullBackupJSON({ includeLegacy: false, download: true });
        backupDownloaded = true;
    }

    const deleteOps = [];
    for (const colName of NEW_COLLECTIONS) {
        const snap = await getDocs(collection(db, colName));
        for (const d of snap.docs) {
            if (colName === "jugadores") {
                const histSnap = await getDocs(collection(db, "jugadores", d.id, "historial"));
                for (const hd of histSnap.docs) {
                    deleteOps.push({ type: "delete", ref: hd.ref });
                }
            }
            deleteOps.push({ type: "delete", ref: d.ref });
        }
    }

    if (deleteOps.length > 0) {
        await commitOpsInChunks(deleteOps);
    }

    let newSeasonId = null;
    const cleanSeason = String(createInitialSeasonName || "").trim();
    if (cleanSeason) {
        newSeasonId = `season_${Date.now().toString(36)}`;
        await setDoc(doc(db, "seasons", newSeasonId), createSeasonDoc({
            name: cleanSeason,
            isActive: true
        }));
    }

    return {
        deletedCount: deleteOps.length,
        newSeasonId,
        backupDownloaded
    };
}