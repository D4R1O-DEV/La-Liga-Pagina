const STORAGE_KEY = "theme_preference";

export function loadColorMode() {
    const saved = localStorage.getItem(STORAGE_KEY) === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-color-mode", saved);
    return saved;
}

export function setColorMode(mode) {
    const clean = mode === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-color-mode", clean);
    localStorage.setItem(STORAGE_KEY, clean);
    return clean;
}

export function toggleColorMode() {
    const current = document.documentElement.getAttribute("data-color-mode");
    return setColorMode(current === "dark" ? "light" : "dark");
}

/**
 * Aplica el tema de competición en <html data-theme="..."> sin chocar con data-color-mode.
 * Si es custom-cup, inyecta --primary-bg, --accent-color, --card-border y --banner-bg-image.
 */
export function applyCompetitionTheme(competition, targetEl = document.documentElement) {
    const slug = competition?.themeSlug || "laliga";
    const valid = ["laliga", "champions", "europa", "custom-cup"].includes(slug) ? slug : "laliga";
    targetEl.setAttribute("data-theme", valid);

    if (valid === "custom-cup") {
        const vars = competition?.themeVars || {};
        targetEl.style.setProperty("--primary-bg", vars.primaryBg || "#141824");
        targetEl.style.setProperty("--accent-color", vars.accentColor || "#ee1d23");
        targetEl.style.setProperty("--card-border", vars.cardBorder || "#334155");
        if (vars.bannerBgUrl && /^https?:\/\//i.test(vars.bannerBgUrl)) {
            targetEl.style.setProperty("--banner-bg-image", `url("${encodeURI(vars.bannerBgUrl)}")`);
        } else {
            targetEl.style.setProperty("--banner-bg-image", "none");
        }
    } else {
        targetEl.style.removeProperty("--primary-bg");
        targetEl.style.removeProperty("--accent-color");
        targetEl.style.removeProperty("--card-border");
        targetEl.style.removeProperty("--banner-bg-image");
    }

    return valid;
}