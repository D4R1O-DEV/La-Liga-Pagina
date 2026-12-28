import { CLOUDINARY_CONFIG } from "../config.js";

const ALLOWED_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
]);
const MAX_BYTES = 2 * 1024 * 1024; // 2 MB

export function isCloudinaryConfigured() {
  return Boolean(
    CLOUDINARY_CONFIG.cloudName &&
    String(CLOUDINARY_CONFIG.cloudName).trim() &&
    CLOUDINARY_CONFIG.uploadPreset &&
    String(CLOUDINARY_CONFIG.uploadPreset).trim(),
  );
}

export async function uploadImageToCloudinary(
  file,
  { subfolder = "escudos" } = {},
) {
  if (!isCloudinaryConfigured()) {
    throw new Error(
      "Cloudinary aún no está configurado en js/config.js. Pega la URL manualmente por ahora.",
    );
  }
  if (!file) throw new Error("Selecciona un archivo de imagen.");
  if (!ALLOWED_MIME.has(file.type)) {
    throw new Error("Formato no permitido. Usa PNG, JPG, WEBP, GIF o SVG.");
  }
  if (file.size > MAX_BYTES) {
    throw new Error("La imagen supera el máximo de 2 MB.");
  }

  const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(CLOUDINARY_CONFIG.cloudName)}/image/upload`;
  const formData = new FormData();
  formData.append("file", file);
  formData.append("upload_preset", CLOUDINARY_CONFIG.uploadPreset);
  const folder = [CLOUDINARY_CONFIG.folder, subfolder]
    .filter(Boolean)
    .join("/");
  if (folder) formData.append("folder", folder);

  const response = await fetch(endpoint, { method: "POST", body: formData });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.secure_url) {
    throw new Error(
      data.error?.message || `Error subiendo imagen (${response.status}).`,
    );
  }
  return data.secure_url;
}

export async function uploadAudioToCloudinary(
  file,
  { subfolder = "audios" } = {},
) {
  if (!isCloudinaryConfigured()) {
    throw new Error(
      "Cloudinary aún no está configurado en js/config.js. Pega la URL del audio por ahora.",
    );
  }
  if (!file) throw new Error("Selecciona un archivo de audio.");
  if (!file.type.startsWith("audio/")) {
    throw new Error("Formato no permitido. Usa MP3, OGG o WAV.");
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error("El audio supera el máximo de 5 MB.");
  }

  // Cloudinary procesa audio bajo el endpoint /video/upload
  const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(CLOUDINARY_CONFIG.cloudName)}/video/upload`;
  const formData = new FormData();
  formData.append("file", file);
  formData.append("upload_preset", CLOUDINARY_CONFIG.uploadPreset);
  const folder = [CLOUDINARY_CONFIG.folder, subfolder]
    .filter(Boolean)
    .join("/");
  if (folder) formData.append("folder", folder);

  const response = await fetch(endpoint, { method: "POST", body: formData });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.secure_url) {
    throw new Error(
      data.error?.message || `Error subiendo audio (${response.status}).`,
    );
  }
  return data.secure_url;
}
