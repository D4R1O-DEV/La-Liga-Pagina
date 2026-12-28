import {
    signInWithEmailAndPassword,
    signOut,
    onAuthStateChanged,
    setPersistence,
    browserSessionPersistence
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { auth } from "../firebase.js";
import { getUserRole, isAdminRole, isStaffOrAdminRole } from "../config.js";

export function watchAuthState(callback) {
    return onAuthStateChanged(auth, user => {
        const uid = user?.uid || null;
        const role = getUserRole(uid);
        callback({
            user,
            uid,
            role,
            isAdmin: isAdminRole(role),
            isStaff: role === "staff",
            canEditMatches: isStaffOrAdminRole(role)
        });
    });
}

export async function loginByRole({ email, password, expectedAccess = "admin" }) {
    const cleanEmail = String(email || "").trim();
    if (!cleanEmail || !password) {
        throw new Error("Escribe correo y contraseña de Firebase.");
    }

    await setPersistence(auth, browserSessionPersistence);
    const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
    const role = getUserRole(cred.user.uid);

    if (expectedAccess === "admin" && !isAdminRole(role)) {
        await signOut(auth);
        throw new Error("Esta cuenta no tiene permisos de Owner o Admin.");
    }
    if (expectedAccess === "staff" && !isStaffOrAdminRole(role)) {
        await signOut(auth);
        throw new Error("Esta cuenta no tiene permisos de Staff.");
    }
    return { user: cred.user, role };
}

export async function logoutUser() {
    await signOut(auth);
}