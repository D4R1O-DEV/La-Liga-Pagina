// Configuración centralizada de Firebase, roles y Cloudinary.
// Nota: los permisos reales se validan en Firestore Security Rules.

export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCZd5y85tOKaRIKyQAhXUFnPPs2y8IG-6g",
  authDomain: "bot-liga-prueba.firebaseapp.com",
  projectId: "bot-liga-prueba",
  storageBucket: "bot-liga-prueba.firebasestorage.app",
  messagingSenderId: "464109329542",
  appId: "1:464109329542:web:4229d7012bf71265168507",
  measurementId: "G-SGZBH7YDDJ",
};

export const AUTH_UIDS = Object.freeze({
  owners: ["R428MfOLeLQtXdQxYPyJ1AVJ4KW2"],
  admins: ["98FllzsDHlVmpDbaSkIxiOXxwPT2"],
  staff: ["o8qnBIgcR0X5zFm1QBIFlV2kcZw1"],
});

// Cloudinary (Unsigned Upload Preset para GitHub Pages sin servidor).
// Completa cloudName y uploadPreset cuando crees tu cuenta en W2.
export const CLOUDINARY_CONFIG = Object.freeze({
  cloudName: "",
  uploadPreset: "",
  folder: "laliga-illegal-soccer",
});

export function getUserRole(uid) {
  if (!uid) return "guest";
  if (AUTH_UIDS.owners.includes(uid)) return "owner";
  if (AUTH_UIDS.admins.includes(uid)) return "admin";
  if (AUTH_UIDS.staff.includes(uid)) return "staff";
  return "guest";
}

export function isAdminRole(role) {
  return role === "owner" || role === "admin";
}

export function isStaffOrAdminRole(role) {
  return role === "owner" || role === "admin" || role === "staff";
}
