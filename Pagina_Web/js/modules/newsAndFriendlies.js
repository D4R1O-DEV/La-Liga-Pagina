import {
    collection,
    doc,
    getDocs,
    onSnapshot,
    query,
    runTransaction,
    setDoc,
    deleteDoc,
    Timestamp,
    where,
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { auth, db } from "../firebase.js";
import { getUserRole, isStaffOrAdminRole } from "../config.js";
import { createMovimientoDoc } from "../models/schema.js";

// ---------- NOTICIAS ----------
export function subscribeNoticias(callback, onError) {
    return onSnapshot(collection(db, "noticias"), snap => {
        const list = snap.docs
            .map(d => ({ id: d.id, ...d.data() }))
            .sort((a, b) =>
                Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
                (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0)
            );
        callback(list);
    }, onError);
}

export async function saveNoticia({ id = null, type = "noticia", title, body, imageUrl = "", pinned = false }) {
    const cleanTitle = String(title ?? "").trim();
    const cleanBody = String(body ?? "").trim();
    if (cleanTitle.length < 3 || !cleanBody) {
        throw new Error("Escribe un título (mín. 3 letras) y el contenido de la publicación.");
    }
    const docId = id || `news_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const payload = {
        type: type === "aviso" ? "aviso" : "noticia",
        title: cleanTitle,
        body: cleanBody,
        imageUrl: String(imageUrl ?? "").trim(),
        pinned: Boolean(pinned),
        updatedAt: Timestamp.now()
    };
    if (!id) payload.createdAt = Timestamp.now();

    await setDoc(doc(db, "noticias", docId), payload, { merge: true });
    return docId;
}

export async function deleteNoticia(id) {
    if (!id) return;
    await deleteDoc(doc(db, "noticias", id));
}

// ---------- AMISTOSOS (aislados de stats oficiales; con premio económico opcional) ----------
export function subscribeAmistosos(callback, onError) {
    return onSnapshot(collection(db, "amistosos"), snap => {
        const list = snap.docs
            .map(d => ({ id: d.id, ...d.data() }))
            .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
        callback(list);
    }, onError);
}

export async function createAmistoso({ homeTeamId, awayTeamId }) {
    if (!homeTeamId || !awayTeamId || homeTeamId === awayTeamId) {
        throw new Error("Selecciona dos clubes distintos.");
    }
    const id = `amis_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    await setDoc(doc(db, "amistosos", id), {
        homeTeamId,
        awayTeamId,
        homeScore: null,
        awayScore: null,
        status: "PENDING",
        premioPagado: false,
        premioMonto: 0,
        createdAt: Timestamp.now()
    });
    return id;
}

export async function saveAmistosoScore({
    id,
    homeScore,
    awayScore,
    ligaConfig = null,
    payFriendlyPrize = null,
}) {
    if (!id) throw new Error("Falta el ID del amistoso.");
    const hs = homeScore === "" || homeScore === null ? null : Number(homeScore);
    const as = awayScore === "" || awayScore === null ? null : Number(awayScore);
    const finished =
        Number.isInteger(hs) && hs >= 0 && Number.isInteger(as) && as >= 0;

    const shouldPay =
        payFriendlyPrize === null
            ? isStaffOrAdminRole(getUserRole(auth.currentUser?.uid))
            : Boolean(payFriendlyPrize);

    const prizeAmount = Math.max(
        0,
        Math.round(Number(ligaConfig?.partidos?.premioAmistoso) || 0),
    );
    const expectedPrize = finished ? prizeAmount : 0;

    const existingMovsSnap = shouldPay
        ? await getDocs(
              query(collection(db, "movimientos"), where("amistosoId", "==", id)),
          )
        : null;
    const movRefs = existingMovsSnap ? existingMovsSnap.docs.map((d) => d.ref) : [];
    const amisRef = doc(db, "amistosos", id);

    await runTransaction(db, async (tx) => {
        const amisSnap = await tx.get(amisRef);
        if (!amisSnap.exists()) throw new Error("El amistoso no existe.");
        const amis = amisSnap.data();

        const teamRefs = shouldPay
            ? [doc(db, "teams", amis.homeTeamId), doc(db, "teams", amis.awayTeamId)]
            : [];
        const [teamSnaps, movSnaps] = await Promise.all([
            Promise.all(teamRefs.map((r) => tx.get(r))),
            Promise.all(movRefs.map((r) => tx.get(r))),
        ]);

        const patch = {
            homeScore: finished ? hs : null,
            awayScore: finished ? as : null,
            status: finished ? "PLAYED" : "PENDING",
        };

        if (shouldPay) {
            const teamUpdates = [];
            const movWrites = [];
            const teamIds = [amis.homeTeamId, amis.awayTeamId];

            teamIds.forEach((teamId, idx) => {
                const tSnap = teamSnaps[idx];
                if (!tSnap || !tSnap.exists()) return;
                const teamMovs = movSnaps.filter(
                    (s) =>
                        s.exists() &&
                        s.data().teamId === teamId &&
                        (s.data().tipo === "premio" || s.data().tipo === "ajuste"),
                );
                const netPaid = teamMovs.reduce(
                    (sum, s) => sum + (Number(s.data().monto) || 0),
                    0,
                );
                const delta = expectedPrize - netPaid;
                if (delta !== 0) {
                    const currentBudget = Number(tSnap.data().presupuesto) || 0;
                    teamUpdates.push({
                        ref: tSnap.ref,
                        data: { presupuesto: currentBudget + delta },
                    });
                    const isFirst = teamMovs.length === 0 && delta > 0;
                    const movId = isFirst
                        ? `premio_amistoso_${id}_${teamId}`
                        : `ajuste_amistoso_${id}_${teamId}_v${teamMovs.length}`;
                    movWrites.push({
                        ref: doc(db, "movimientos", movId),
                        data: createMovimientoDoc({
                            teamId,
                            monto: delta,
                            tipo: isFirst ? "premio" : "ajuste",
                            referencia: isFirst
                                ? "Premio partido amistoso"
                                : "Ajuste premio amistoso",
                            amistosoId: id,
                        }),
                    });
                }
            });

            patch.premioPagado = finished && expectedPrize > 0;
            patch.premioMonto = finished ? expectedPrize : 0;

            tx.set(amisRef, patch, { merge: true });
            for (const u of teamUpdates) tx.update(u.ref, u.data);
            for (const m of movWrites) tx.set(m.ref, m.data);
        } else {
            if (!finished) {
                patch.premioPagado = false;
                patch.premioMonto = 0;
            }
            tx.set(amisRef, patch, { merge: true });
        }
    });
}

export async function reconcileAmistosoPrizes({ ligaConfig = null } = {}) {
    if (!isStaffOrAdminRole(getUserRole(auth.currentUser?.uid))) {
        throw new Error("Solo Staff/Admin/Owner puede liquidar premios de amistosos.");
    }
    const snap = await getDocs(collection(db, "amistosos"));
    const played = snap.docs.filter((d) => d.data()?.status === "PLAYED");
    let count = 0;
    for (const d of played) {
        const a = d.data();
        await saveAmistosoScore({
            id: d.id,
            homeScore: a.homeScore,
            awayScore: a.awayScore,
            ligaConfig,
            payFriendlyPrize: true,
        });
        count += 1;
    }
    return count;
}

export async function deleteAmistoso(id) {
    if (!id) return;
    await deleteDoc(doc(db, "amistosos", id));
}