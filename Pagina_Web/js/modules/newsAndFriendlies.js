import {
    collection, doc, onSnapshot, setDoc, deleteDoc, Timestamp
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { db } from "../firebase.js";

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

// ---------- AMISTOSOS (aislados de stats y premios oficiales) ----------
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
        createdAt: Timestamp.now()
    });
    return id;
}

export async function saveAmistosoScore({ id, homeScore, awayScore }) {
    const hs = homeScore === "" || homeScore === null ? null : Number(homeScore);
    const as = awayScore === "" || awayScore === null ? null : Number(awayScore);
    const finished = Number.isInteger(hs) && hs >= 0 && Number.isInteger(as) && as >= 0;
    await setDoc(doc(db, "amistosos", id), {
        homeScore: finished ? hs : null,
        awayScore: finished ? as : null,
        status: finished ? "PLAYED" : "PENDING"
    }, { merge: true });
}

export async function deleteAmistoso(id) {
    if (!id) return;
    await deleteDoc(doc(db, "amistosos", id));
}