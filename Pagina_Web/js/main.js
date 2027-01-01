import {
  collection,
  onSnapshot,
  query,
  where,
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { db } from "./firebase.js";
import {
  calculateDynamicPrizes,
  calculateGRL,
  calculateKnockoutPrizes,
  DEFAULT_MULTIPLICADOR_POSICION,
  isMatchUnlocked,
  normalizeKnockoutStage,
  POSICION_CUMULOS,
  POSICIONES,
  suggestCompetitionAwardWeight,
} from "./models/schema.js";
import {
  uploadAudioToCloudinary,
  uploadImageToCloudinary,
} from "./modules/cloudinary.js";
import { loginByRole, logoutUser, watchAuthState } from "./modules/auth.js";
import {
  assignPlayerToTeam,
  createTeam,
  deleteTeam,
  removePlayerFromTeam,
  subscribeJugadores,
  subscribeTeams,
  updateTeam,
} from "./modules/teams.js";
import { subscribeMovimientos, subscribeSeasons } from "./modules/divisions.js";
import {
  addParticipantToCompetition,
  advanceCompetitionMatchday,
  createCompetition,
  deleteCompetitionCascade,
  deleteSeasonCascade,
  generateCompetitionFixtures,
  removeParticipantFromCompetition,
  startNewSeasonWithTransition,
  subscribeCompetitions,
  updateCompetition,
  validateOfficialPyramidWarnings,
} from "./modules/competitions.js";
import {
  createQualificationRule,
  deleteQualificationRule,
  resolveQualifiedTeams,
  subscribeQualificationRules,
} from "./modules/qualificationRules.js";
import { recordMatchResult } from "./modules/matches.js";
import {
  resolveTableZones,
  sortStandingsRows,
  subscribeCompetitionStandings,
} from "./modules/standings.js";
import {
  createManualBudgetAdjustment,
  payCompetitionEndPrizes,
  reconcileCompetitionMatchPrizes,
} from "./modules/economy.js";
import {
  exportFullBackupJSON,
  factoryResetNewDatabase,
  restoreBackupJSON,
} from "./modules/backup.js";
import {
  DEFAULT_LIGA_CONFIG,
  saveLigaConfig,
  subscribeLigaConfig,
} from "./modules/configLiga.js";
import { applyCompetitionTheme } from "./modules/themes.js";
import {
  enrichPlayerForMarket,
  filterMarketPlayers,
  formatEstadoMeta,
  formatPosicionLabel,
  formatRankLabel,
} from "./modules/market.js";
import { computeSeasonAwards } from "./modules/awards.js";
import {
  createAmistoso,
  deleteAmistoso,
  deleteNoticia,
  reconcileAmistosoPrizes,
  saveAmistosoScore,
  saveNoticia,
  subscribeAmistosos,
  subscribeNoticias,
} from "./modules/newsAndFriendlies.js";

const state = {
  auth: {
    user: null,
    role: "guest",
    isAdmin: false,
    isStaff: false,
    canEditMatches: false,
  },
  view: "inicio",
  compViewOpen: false,
  compTab: "tabla",
  viewerStatTab: "goles",
  awardTab: "balon",
  showCriterios: false,
  newsFilter: "todas",
  amisFilter: "PENDING",
  adminTab: "clubs",
  viewerStageKey: "",
  ligaConfig: DEFAULT_LIGA_CONFIG,
  homeSlide: 0,
  homeSliderPaused: false,
  homeSnapshotIdx: 0,
  seasonId: "",
  activeCompId: "",
  editingTeamId: null,
  editingCompId: null,
  confirmDeleteCompId: null,
  seasons: [],
  teams: [],
  jugadores: [],
  competitions: [],
  qRules: [],
  seasonMatches: [],
  statsByComp: new Map(),
  movimientos: [],
  noticias: [],
  amistosos: [],
  soundEnabled: localStorage.getItem("liga_sfx_enabled") !== "false",
  openSummaryIds: new Set(),
  openIncMatchIds: new Set(),
  authLoginMode: "admin",
  compAdminFilter: "all",
};

let currentAudio = null;
let homeSliderTimer = null;
let unsubSeason = [];
let unsubStats = [];

const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const eur = (n) => `${Number(n || 0).toLocaleString("es-ES")} €`;
const safeUrl = (u) =>
  /^https?:\/\//i.test(String(u || "").trim()) ? String(u).trim() : "";

if (window.AOS) {
  window.AOS.init({
    duration: 480,
    easing: "ease-out-cubic",
    once: true,
    offset: 30,
  });
}

function refreshVisualPlugins() {
  window.lucide?.createIcons?.();
  window.AOS?.refresh?.();
}

function showFeedback(msg, isError = false) {
  const box = document.getElementById("global-feedback");
  if (!box) return;
  box.className = isError ? "card debt-text" : "card ok-text";
  box.style.padding = "10px 14px";
  box.style.marginBottom = "14px";
  box.textContent = msg;
  clearTimeout(box._timer);
  box._timer = setTimeout(() => {
    box.textContent = "";
    box.className = "";
    box.style.padding = "0";
    box.style.marginBottom = "0";
  }, 5000);
}

// ---------- SONIDO Y NAVEGACIÓN ----------
function syncSoundBtn() {
  const btn = document.getElementById("btn-sound-toggle");
  btn.innerHTML = `<i data-lucide="${state.soundEnabled ? "volume-2" : "volume-x"}"></i> <span>${state.soundEnabled ? "Sonido: ON" : "Sonido: OFF"}</span>`;
  btn.setAttribute("aria-pressed", String(state.soundEnabled));
  refreshVisualPlugins();
}
syncSoundBtn();

function stopCompAudio() {
  if (currentAudio) {
    currentAudio.pause();
    currentAudio.currentTime = 0;
    currentAudio = null;
  }
}

function playCompAudio(url) {
  stopCompAudio();
  const clean = safeUrl(url);
  if (!state.soundEnabled || !clean) return;
  try {
    currentAudio = new Audio(clean);
    currentAudio.volume = 0.45;
    currentAudio.play().catch(() => {});
  } catch (_) {}
}

document.getElementById("btn-sound-toggle").onclick = () => {
  state.soundEnabled = !state.soundEnabled;
  localStorage.setItem("liga_sfx_enabled", String(state.soundEnabled));
  syncSoundBtn();
  if (!state.soundEnabled) stopCompAudio();
};

function setMobileNavOpen(open) {
  const bar = document.getElementById("top-bar");
  const toggle = document.getElementById("mobile-nav-toggle");
  if (!bar || !toggle) return;
  bar.classList.toggle("is-menu-open", Boolean(open));
  toggle.setAttribute("aria-expanded", open ? "true" : "false");
}

function switchView(viewName, openCompId = null) {
  if (viewName === "admin" && !state.auth.canEditMatches) viewName = "inicio";
  state.view = viewName;
  setMobileNavOpen(false);

  if (viewName === "competiciones") {
    if (openCompId) {
      state.activeCompId = openCompId;
      state.compViewOpen = true;
    } else {
      state.compViewOpen = false;
    }
  }

  document.querySelectorAll(".view-section").forEach((sec) => {
    sec.hidden = sec.id !== `view-${viewName}`;
  });
  document.querySelectorAll(".nav-link-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });

  const heroTitle = document.getElementById("hero-title");
  const heroKicker = document.getElementById("hero-kicker");
  const heroLogo = document.getElementById("hero-logo");

  if (viewName !== "competiciones" || !state.compViewOpen) {
    stopCompAudio();
    applyCompetitionTheme({ themeSlug: "laliga" });
    heroLogo.hidden = true;
    const titles = {
      inicio: "LA LIGA ILEGAL SOCCER",
      competiciones: "LIGAS Y COMPETICIONES",
      clubes: "DIRECTORIO DE CLUBES",
      mercado: "MERCADO DE JUGADORES",
      premios: "BALÓN DE ORO · PREMIOS",
      noticias: "NOTICIAS Y AVISOS",
      amistosos: "PARTIDOS AMISTOSOS",
      admin: "PANEL DE ADMINISTRACIÓN",
    };
    heroKicker.textContent = "TEMPORADA OFICIAL";
    heroTitle.textContent = titles[viewName] || "LA LIGA ILEGAL SOCCER";
  } else {
    updateCompetitionHero();
  }

  renderActiveView();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function updateCompetitionHero() {
  const comp = state.competitions.find((c) => c.id === state.activeCompId);
  const heroTitle = document.getElementById("hero-title");
  const heroKicker = document.getElementById("hero-kicker");
  const heroLogo = document.getElementById("hero-logo");

  if (!comp || !state.compViewOpen) {
    applyCompetitionTheme({ themeSlug: "laliga" });
    heroKicker.textContent = "TEMPORADA OFICIAL";
    heroTitle.textContent = "LIGAS Y COMPETICIONES";
    heroLogo.hidden = true;
    return;
  }

  const slug = applyCompetitionTheme(comp);
  heroKicker.textContent =
    comp.type === "LEAGUE" ? "LIGA OFICIAL" : "COPA / TORNEO";
  heroTitle.textContent = comp.name;

  const logoUrl =
    slug === "champions"
      ? "https://www.fifplay.com/img/public/ucl-logo.png"
      : slug === "europa"
        ? "https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEg0weuKWZHjnao7AOjZYvZljmYAwScJ7rNC0MeTxKXiyuhpXV6qS5COFfWLb-YnzIGA0ue3ljquRbmKsVTU8tVPeIyoxYUH5SleAPxY-myvNeMZA2ihnlfujDTi4CSK9g6dto-y0wok-Eyaqyhb95kW2pC3RORJ8gHIqdcfCiJZ1Xa7JiLDm-zO0QV3yqc/w1600/UEFA%20Europa%20League.png"
        : safeUrl(comp.themeVars?.logoUrl);

  if (logoUrl) {
    heroLogo.src = logoUrl;
    heroLogo.hidden = false;
  } else {
    heroLogo.hidden = true;
  }
}

document.querySelectorAll(".nav-link-btn").forEach((btn) => {
  btn.onclick = () => switchView(btn.dataset.view);
});
document.querySelectorAll("[data-go-view]").forEach((btn) => {
  btn.onclick = () => switchView(btn.dataset.goView);
});
document.getElementById("brand-home-btn").onclick = () => switchView("inicio");
const mobileNavBtn = document.getElementById("mobile-nav-toggle");
if (mobileNavBtn) {
  mobileNavBtn.onclick = () => {
    const bar = document.getElementById("top-bar");
    setMobileNavOpen(!bar?.classList.contains("is-menu-open"));
  };
  document.addEventListener("click", (e) => {
    const bar = document.getElementById("top-bar");
    if (bar?.classList.contains("is-menu-open") && !bar.contains(e.target)) {
      setMobileNavOpen(false);
    }
  });
}

// ---------- AUTH ----------
const authModal = document.getElementById("auth-modal");
document.getElementById("close-auth-modal").onclick = () =>
  authModal.classList.remove("active");

document.getElementById("btn-admin-modal").onclick = async () => {
  if (state.auth.isAdmin) {
    if (confirm("¿Cerrar sesión de Administrador?")) await logoutUser();
    return;
  }
  state.authLoginMode = "admin";
  document.getElementById("auth-modal-title").textContent =
    "Acceso Administrador";
  authModal.classList.add("active");
};

document.getElementById("btn-staff-modal").onclick = async () => {
  if (state.auth.isStaff) {
    if (confirm("¿Cerrar sesión de Staff?")) await logoutUser();
    return;
  }
  state.authLoginMode = "staff";
  document.getElementById("auth-modal-title").textContent = "Acceso Staff";
  authModal.classList.add("active");
};

document.getElementById("auth-form").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await loginByRole({
      email: document.getElementById("auth-email").value,
      password: document.getElementById("auth-pass").value,
      expectedAccess: state.authLoginMode,
    });
    e.target.reset();
    authModal.classList.remove("active");
    showFeedback("Sesión iniciada correctamente.");
  } catch (err) {
    showFeedback(err.message, true);
  }
};

watchAuthState((authState) => {
  state.auth = authState;
  const adminBtn = document.getElementById("btn-admin-modal");
  const staffBtn = document.getElementById("btn-staff-modal");
  adminBtn.innerHTML = `<i data-lucide="shield-check"></i> <span>${authState.isAdmin ? `Admin (${authState.role})` : "Admin"}</span>`;
  adminBtn.classList.toggle("active-role", authState.isAdmin);
  staffBtn.innerHTML = `<i data-lucide="users"></i> <span>${authState.isStaff ? "Staff activo" : "Staff"}</span>`;
  staffBtn.classList.toggle("active-role", authState.isStaff);

  const canManage = authState.canEditMatches;
  const navAdminBtn = document.getElementById("nav-admin-btn");
  navAdminBtn.hidden = !canManage;
  navAdminBtn.textContent = authState.isAdmin ? "Panel Admin" : "Panel Staff";
  document.getElementById("news-admin-form").hidden = !canManage;
  syncAdminTabAccess();

  if (state.view === "admin" && !canManage) switchView("inicio");
  renderActiveView();
});

// ---------- MODAL PLANTILLA CLUB ----------
const teamModal = document.getElementById("team-modal");
document.getElementById("close-team-modal").onclick = () =>
  teamModal.classList.remove("active");

function getGrlTierMeta(grl) {
  const val = Math.round(Math.min(100, Math.max(0, Number(grl) || 0)));
  if (val >= 85) return { val, cls: "grl-tier-elite", label: "Élite" };
  if (val >= 70) return { val, cls: "grl-tier-high", label: "Alto" };
  if (val >= 45) return { val, cls: "grl-tier-mid", label: "Medio" };
  return { val, cls: "grl-tier-low", label: "Bajo" };
}

function renderGrlGauge(grl, { size = 52, numSize = 17 } = {}) {
  const { val, cls, label } = getGrlTierMeta(grl);
  const r = 19;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - val / 100);
  return `
    <div class="grl-gauge ${cls}" style="--grl-size:${size}px;--grl-num-size:${numSize}px;" title="GRL ${val}/100 · Nivel ${label}">
      <svg viewBox="0 0 44 44" aria-hidden="true">
        <circle class="grl-gauge-track" cx="22" cy="22" r="${r}"></circle>
        <circle class="grl-gauge-arc" cx="22" cy="22" r="${r}" stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"></circle>
      </svg>
      <div class="grl-gauge-inner">
        <span class="grl-gauge-num">${val}</span>
        <span class="grl-gauge-lbl">GRL</span>
      </div>
    </div>`;
}

window.openTeamModal = (teamId) => {
  const team = state.teams.find((t) => t.id === teamId);
  if (!team) return;
  const jugMap = new Map(state.jugadores.map((j) => [j.discordId, j]));
  const roster = (team.playerIds || [])
    .map((pid) => jugMap.get(pid))
    .filter(Boolean);
  const divs = state.competitions
    .filter(
      (c) =>
        c.esDivisionOficial && (c.participantTeamIds || []).includes(team.id),
    )
    .map((c) => c.name);
  const ecCfg = state.ligaConfig?.economia || DEFAULT_LIGA_CONFIG.economia;
  const minPerf = Number(ecCfg.rendimientoMin ?? 0.7);
  const maxPerf = Number(ecCfg.rendimientoMax ?? 1.5);

  const enrichedRoster = roster.map((p) => {
    const grlVal = calculateGRL(p.rendimiento ?? 1, minPerf, maxPerf);
    const sStats =
      (state.seasonId && p.statsBySeason?.[state.seasonId]) || p.stats || {};
    return {
      ...p,
      grlVal,
      tier: getGrlTierMeta(grlVal),
      sStats: {
        partidos: Number(sStats.partidos) || 0,
        goles: Number(sStats.goles) || 0,
        asistencias: Number(sStats.asistencias) || 0,
        paradas: Number(sStats.paradas) || 0,
      },
    };
  });

  const avgGrl = enrichedRoster.length
    ? Math.round(
        enrichedRoster.reduce((sum, p) => sum + p.grlVal, 0) /
          enrichedRoster.length,
      )
    : 0;
  const avgTier = getGrlTierMeta(avgGrl);

  const groupDefs = [
    { key: "PORTERO", title: "Porteros", positions: POSICION_CUMULOS.PORTERO },
    { key: "DEFENSA", title: "Defensas", positions: POSICION_CUMULOS.DEFENSA },
    { key: "MEDIO", title: "Mediocampo", positions: POSICION_CUMULOS.MEDIO },
    { key: "OFENSIVA", title: "Ofensiva", positions: POSICION_CUMULOS.OFENSIVA },
  ];

  const groupedHtml = groupDefs
    .map((g) => {
      const members = enrichedRoster
        .filter((p) =>
          g.positions.includes(String(p.posicion || "").toUpperCase()),
        )
        .sort(
          (a, b) => b.grlVal - a.grlVal || (b.valor || 0) - (a.valor || 0),
        );
      if (!members.length) return "";
      return `
        <div class="roster-group">
          <div class="roster-group-head">
            <span>${esc(g.title)}</span>
            <span>${members.length}</span>
          </div>
          <div class="roster-grid">
            ${members
              .map(
                (p) => `
              <article class="roster-player-card ${p.tier.cls}">
                <div class="roster-player-top">
                  ${renderGrlGauge(p.grlVal, { size: 48, numSize: 16 })}
                  <div class="roster-player-info">
                    <div class="roster-player-name" title="${esc(p.apodo || p.robloxUser)}">${esc(p.apodo || p.robloxUser)}</div>
                    <div class="roster-player-tags">
                      <span class="roster-pos-tag" title="${esc(formatPosicionLabel(p.posicion))}">${esc(p.posicion)}</span>
                      <span class="roster-rank-tag">${esc(formatRankLabel(p.rango))}</span>
                    </div>
                    <div class="field-help" style="font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">@${esc(p.discordUser)} · ${esc(p.robloxUser)}</div>
                  </div>
                </div>
                <div class="grl-meter-row">
                  <div class="grl-meter-meta">
                    <span>Nivel <strong>${esc(p.tier.label)}</strong></span>
                    <span>Rend. ×${Number(p.rendimiento ?? 1).toFixed(2)}</span>
                  </div>
                  <div class="grl-meter-track">
                    <div class="grl-meter-fill" style="width:${p.grlVal}%;"></div>
                  </div>
                </div>
                <div class="roster-player-foot">
                  <div class="roster-mini-stats">
                    <span><strong>${p.sStats.partidos}</strong> PJ</span>
                    <span><strong>${p.sStats.goles}</strong> G</span>
                    <span><strong>${p.sStats.asistencias}</strong> A</span>
                    <span><strong>${p.sStats.paradas}</strong> P</span>
                  </div>
                  <div class="roster-value-box">
                    <strong>${eur(p.valor)}</strong>
                  </div>
                </div>
              </article>`,
              )
              .join("")}
          </div>
        </div>`;
    })
    .join("");

  const accent = team.primaryColor || "var(--laliga-red)";
  document.getElementById("team-modal-body").innerHTML = `
        <div class="club-modal-hero" style="--club-accent:${esc(accent)};">
            ${safeUrl(team.logoUrl) ? `<img class="team-logo-mini" style="width:56px;height:56px;" src="${esc(safeUrl(team.logoUrl))}" alt="">` : `<span class="team-logo-mini" style="width:56px;height:56px;font-size:18px;">${esc(team.name.slice(0, 2).toUpperCase())}</span>`}
            <div style="flex:1;min-width:0;">
                <h3 style="margin:0;">${esc(team.name)}</h3>
                <div class="field-help">${divs.length ? esc(divs.join(", ")) : "Sin división"} · Partidos asignados: ${(team.matchIds || []).length}</div>
            </div>
            ${enrichedRoster.length ? renderGrlGauge(avgGrl, { size: 54, numSize: 18 }) : ""}
        </div>
        <div class="club-modal-kpis">
            <div class="club-modal-kpi">
                <span class="meta-label">PRESUPUESTO</span>
                <strong class="${Number(team.presupuesto) < 0 ? "debt-text" : "ok-text"}">${eur(team.presupuesto)}</strong>
            </div>
            <div class="club-modal-kpi">
                <span class="meta-label">PLANTILLA</span>
                <strong>${roster.length} / ${team.maxJugadores ?? 12} <span class="field-help" style="font-weight:600;">(mín ${team.minJugadores ?? 8})</span></strong>
            </div>
            <div class="club-modal-kpi ${avgTier.cls}">
                <span class="meta-label">GRL MEDIO</span>
                <strong style="color:${enrichedRoster.length ? "var(--grl-color)" : "var(--text-muted)"};">${enrichedRoster.length ? `${avgGrl} · ${avgTier.label}` : "—"}</strong>
            </div>
        </div>
        <div style="display:grid;gap:12px;">
            ${groupedHtml || '<p class="field-help">Sin jugadores registrados en este club.</p>'}
        </div>
    `;
  teamModal.classList.add("active");
};

// ---------- INICIO (CARRUSEL EDITORIAL + CLASIFICACIÓN DESLIZABLE + ACTUALIDAD) ----------
function restartHomeSlider() {
  clearInterval(homeSliderTimer);
  if (state.homeSliderPaused) return;
  homeSliderTimer = setInterval(() => {
    if (state.view === "inicio") {
      state.homeSlide = (state.homeSlide + 1) % 4;
      renderHomeView();
    }
  }, 4500);
}

document.getElementById("home-slider-prev").onclick = () => {
  state.homeSlide = (state.homeSlide + 3) % 4;
  restartHomeSlider();
  renderHomeView();
};
document.getElementById("home-slider-next").onclick = () => {
  state.homeSlide = (state.homeSlide + 1) % 4;
  restartHomeSlider();
  renderHomeView();
};
document.getElementById("home-slider-pause").onclick = () => {
  state.homeSliderPaused = !state.homeSliderPaused;
  document.getElementById("home-slider-pause").innerHTML =
    `<i data-lucide="${state.homeSliderPaused ? "play" : "pause"}"></i>`;
  restartHomeSlider();
  refreshVisualPlugins();
};
document.querySelectorAll("[data-hslide]").forEach((btn) => {
  btn.onclick = () => {
    state.homeSlide = Number(btn.dataset.hslide);
    restartHomeSlider();
    renderHomeView();
  };
});

document.getElementById("home-snapshot-prev").onclick = () => {
  const leagues = state.competitions.filter((c) => c.format === "ROUND_ROBIN");
  if (!leagues.length) return;
  state.homeSnapshotIdx =
    (state.homeSnapshotIdx - 1 + leagues.length) % leagues.length;
  renderHomeView();
};
document.getElementById("home-snapshot-next").onclick = () => {
  const leagues = state.competitions.filter((c) => c.format === "ROUND_ROBIN");
  if (!leagues.length) return;
  state.homeSnapshotIdx = (state.homeSnapshotIdx + 1) % leagues.length;
  renderHomeView();
};
document.getElementById("home-snapshot-full").onclick = () => {
  const leagues = state.competitions.filter((c) => c.format === "ROUND_ROBIN");
  const target = leagues[state.homeSnapshotIdx] || state.competitions[0];
  switchView("competiciones", target?.id || null);
};

function renderHomeView() {
  const ticker = document.getElementById("ticker-clubs");
  if (state.teams.length) {
    const items = state.teams
      .map((t) => {
        const logo = safeUrl(t.logoUrl);
        return `<div class="club-ticker-item" title="${esc(t.name)}" onclick="openTeamModal('${esc(t.id)}')">
                ${logo ? `<img src="${esc(logo)}" alt="${esc(t.name)}">` : esc(t.name.slice(0, 2).toUpperCase())}
            </div>`;
      })
      .join("");
    ticker.innerHTML = items + items;
  } else {
    ticker.innerHTML = "";
  }

  const teamsMap = new Map(state.teams.map((t) => [t.id, t]));
  const roundRobinComps = state.competitions.filter(
    (c) => c.format === "ROUND_ROBIN",
  );
  const leaguesToShow = roundRobinComps.slice(0, 2);
  const getSeasonGoals = (j) =>
    Number(
      state.seasonId
        ? j.statsBySeason?.[state.seasonId]?.goles
        : j.stats?.goles,
    ) || 0;
  const topScorers = [...state.jugadores]
    .filter((j) => getSeasonGoals(j) > 0)
    .sort((a, b) => getSeasonGoals(b) - getSeasonGoals(a))
    .slice(0, 5);
  const topMarket = [...state.jugadores]
    .sort((a, b) => (Number(b.valor) || 0) - (Number(a.valor) || 0))
    .slice(0, 5);
  const awards = computeSeasonAwards({
    seasonId: state.seasonId,
    jugadores: state.jugadores,
    teams: state.teams,
    competitions: state.competitions,
    matches: state.seasonMatches,
    statsByCompetition: state.statsByComp,
    ligaConfig: state.ligaConfig,
  });

  const renderPanelList = (rows) =>
    rows
      .map(
        (r, i) => `
        <div class="home-panel-row">
            <strong style="color:#fbbf24;">0${i + 1}</strong>
            <div style="display:flex;align-items:center;gap:6px;min-width:0;">
                ${safeUrl(r.logo) ? `<img style="width:18px;height:18px;border-radius:50%;object-fit:contain;background:#fff;" src="${esc(safeUrl(r.logo))}" alt="">` : ""}
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.name)}</span>
            </div>
            <span class="home-panel-val">${esc(r.val)}</span>
        </div>`,
      )
      .join("");

  const standingsPanelHtml = leaguesToShow.length
    ? leaguesToShow
        .map((lg) => {
          const topRows = sortStandingsRows(
            state.statsByComp.get(lg.id) || [],
            teamsMap,
          ).slice(0, 4);
          return (
            `<div class="home-division-heading">${esc(lg.name)}</div>` +
            (topRows.length
              ? renderPanelList(
                  topRows.map((r) => ({
                    name: r.teamName,
                    logo: r.logoUrl,
                    val: `${r.points} pts`,
                  })),
                )
              : '<div class="field-help" style="color:#cbd5e1;">Sin partidos</div>')
          );
        })
        .join("")
    : '<div class="field-help" style="color:#cbd5e1;">Crea una liga en Panel Admin para ver el resumen.</div>';

  const slides = [
    {
      kicker: "LIGA ILEGAL SOCCER · PORTADA",
      headline: "EL FÚTBOL<br><em>SE VIVE AQUÍ.</em>",
      desc: "Tablas de posiciones, jornadas, copas eliminatorias y estadísticas oficiales en un solo lugar.",
      cta1: { text: "Ver Competiciones", view: "competiciones" },
      cta2: { text: "Clubes", view: "clubes" },
      panelTitle: "CLASIFICACIÓN · TOP EN VIVO",
      panelHtml: standingsPanelHtml,
    },
    {
      kicker: "LIGA ILEGAL SOCCER · ESTADÍSTICAS",
      headline: "LOS NÚMEROS<br><em>HABLAN.</em>",
      desc: "Descubre quién lidera en goles, asistencias y atajadas en todas las competiciones oficiales.",
      cta1: { text: "Ver Balón de Oro", view: "premios" },
      cta2: { text: "Competiciones", view: "competiciones" },
      panelTitle: "GOLEADORES · TOP 5",
      panelHtml: topScorers.length
        ? renderPanelList(
            topScorers.map((j) => ({
              name: j.apodo || j.robloxUser,
              logo: teamsMap.get(j.teamId)?.logoUrl,
              val: `${getSeasonGoals(j)} goles`,
            })),
          )
        : '<div class="field-help" style="color:#cbd5e1;">Sin goles registrados aún.</div>',
    },
    {
      kicker: "LIGA ILEGAL SOCCER · MERCADO",
      headline: "EL MERCADO<br><em>NO SE DETIENE.</em>",
      desc: "Valores de mercado, rangos verificados, cláusulas y estado actual de cada futbolista.",
      cta1: { text: "Ir al Mercado", view: "mercado" },
      cta2: { text: "Ver Clubes", view: "clubes" },
      panelTitle: "MAYOR VALOR · TOP 5",
      panelHtml: topMarket.length
        ? renderPanelList(
            topMarket.map((j) => ({
              name: j.apodo || j.robloxUser,
              logo: teamsMap.get(j.teamId)?.logoUrl,
              val: eur(j.valor),
            })),
          )
        : '<div class="field-help" style="color:#cbd5e1;">Sin jugadores registrados.</div>',
    },
    {
      kicker: "LIGA ILEGAL SOCCER · BALÓN DE ORO",
      headline: "EL TALENTO<br><em>SE PREMIA.</em>",
      desc: "Balón de Oro, Bota de Oro, Guante de Oro y Mejor Equipo calculados en tiempo real.",
      cta1: { text: "Ver Premios", view: "premios" },
      cta2: { text: "Noticias", view: "noticias" },
      panelTitle: "BALÓN DE ORO · TOP 5",
      panelHtml: awards.balon.length
        ? renderPanelList(
            awards.balon.slice(0, 5).map((p) => ({
              name: p.name,
              logo: p.teamLogo,
              val: `${p.balonScore} pts`,
            })),
          )
        : '<div class="field-help" style="color:#cbd5e1;">Sin estadísticas todavía.</div>',
    },
  ];

  const s = slides[state.homeSlide] || slides[0];
  document.getElementById("home-slider-giant").textContent =
    `0${state.homeSlide + 1}`;
  document.getElementById("home-slider-kicker").textContent = s.kicker;
  document.getElementById("home-slider-title").innerHTML = s.headline;
  document.getElementById("home-slider-desc").textContent = s.desc;
  document.getElementById("home-slider-panel-title").textContent = s.panelTitle;
  document.getElementById("home-slider-rows").innerHTML = s.panelHtml;
  document.getElementById("home-slider-counter").textContent =
    `0${state.homeSlide + 1} / 04`;

  document
    .querySelectorAll("[data-hslide]")
    .forEach((d) =>
      d.classList.toggle(
        "is-active",
        Number(d.dataset.hslide) === state.homeSlide,
      ),
    );
  const cta1 = document.getElementById("home-slider-cta");
  const cta2 = document.getElementById("home-slider-cta-sec");
  cta1.innerHTML = `${esc(s.cta1.text)} <i data-lucide="arrow-up-right"></i>`;
  cta1.onclick = () => switchView(s.cta1.view);
  cta2.innerHTML = `${esc(s.cta2.text)} <i data-lucide="arrow-right"></i>`;
  cta2.onclick = () => switchView(s.cta2.view);

  document.getElementById("home-comps-summary").innerHTML =
    state.competitions
      .slice(0, 4)
      .map(
        (c) => `
        <button class="home-side-link" data-home-comp="${esc(c.id)}">
            <span>${esc(c.name)}</span>
            <i data-lucide="arrow-up-right" style="color:#ff4b44;"></i>
        </button>`,
      )
      .join("") ||
    '<small style="opacity:.75;">Sin competiciones creadas.</small>';

  document.querySelectorAll("[data-home-comp]").forEach((el) => {
    el.onclick = () => {
      switchView("competiciones", el.dataset.homeComp);
      const comp = state.competitions.find((c) => c.id === el.dataset.homeComp);
      if (comp?.themeVars?.audioUrl) playCompAudio(comp.themeVars.audioUrl);
    };
  });

  // Clasificación en vivo inferior
  if (roundRobinComps.length) {
    if (state.homeSnapshotIdx >= roundRobinComps.length)
      state.homeSnapshotIdx = 0;
    const activeLeague = roundRobinComps[state.homeSnapshotIdx];
    document.getElementById("home-snapshot-label").textContent =
      `DATOS EN DIRECTO · ${activeLeague.name.toUpperCase()}`;
    const rows = sortStandingsRows(
      state.statsByComp.get(activeLeague.id) || [],
      teamsMap,
    ).slice(0, 5);
    document.getElementById("home-snapshot-rows").innerHTML = rows.length
      ? rows
          .map(
            (r, i) => `
                <div class="home-snapshot-row">
                    <strong style="color:#94a3b8;font-size:16px;">0${i + 1}</strong>
                    <div class="team-cell">
                        ${safeUrl(r.logoUrl) ? `<img class="team-logo-mini" src="${esc(safeUrl(r.logoUrl))}" alt="">` : `<span class="team-logo-mini">${esc(r.teamName.slice(0, 2).toUpperCase())}</span>`}
                        <span>${esc(r.teamName)}</span>
                    </div>
                    <strong style="color:var(--laliga-red);font-size:13px;">${r.points} pts</strong>
                </div>`,
          )
          .join("")
      : '<p class="field-help">Sin partidos disputados aún en esta liga.</p>';
  } else {
    document.getElementById("home-snapshot-label").textContent =
      "DATOS EN DIRECTO";
    document.getElementById("home-snapshot-rows").innerHTML =
      '<p class="field-help">Crea una liga desde Panel Admin para mostrar su clasificación.</p>';
  }
}
restartHomeSlider();

// ---------- CLUBES ----------
document.getElementById("clubs-search").addEventListener("input", () => {
  if (state.view === "clubes") renderClubsView();
});

function renderClubsView() {
  const q = document.getElementById("clubs-search").value.trim().toLowerCase();
  const jugMap = new Map(state.jugadores.map((j) => [j.discordId, j]));
  const ecCfg = state.ligaConfig?.economia || DEFAULT_LIGA_CONFIG.economia;
  const minPerf = Number(ecCfg.rendimientoMin ?? 0.7);
  const maxPerf = Number(ecCfg.rendimientoMax ?? 1.5);

  const enrichedTeams = state.teams
    .filter((t) => !q || t.name.toLowerCase().includes(q))
    .map((t) => {
      const roster = (t.playerIds || [])
        .map((pid) => jugMap.get(pid))
        .filter(Boolean);
      const hasRoster = roster.length > 0;
      const avgGrl = hasRoster
        ? Math.round(
            roster.reduce(
              (sum, p) =>
                sum + calculateGRL(p.rendimiento ?? 1, minPerf, maxPerf),
              0,
            ) / roster.length,
          )
        : 0;
      const squadValue = roster.reduce(
        (sum, p) => sum + (Number(p.valor) || 0),
        0,
      );
      const divNames =
        state.competitions
          .filter(
            (c) =>
              c.esDivisionOficial &&
              (c.participantTeamIds || []).includes(t.id),
          )
          .map((c) => c.name)
          .join(", ") || "Sin división";
      return {
        team: t,
        rosterCount: roster.length,
        hasRoster,
        avgGrl,
        tier: getGrlTierMeta(avgGrl),
        squadValue,
        divNames,
      };
    })
    .sort(
      (a, b) =>
        Number(b.hasRoster) - Number(a.hasRoster) ||
        b.avgGrl - a.avgGrl ||
        b.squadValue - a.squadValue ||
        String(a.team.name).localeCompare(String(b.team.name), "es"),
    );

  document.getElementById("clubs-directory-grid").innerHTML =
    enrichedTeams
      .map((item, idx) => {
        const t = item.team;
        const logo = safeUrl(t.logoUrl);
        const rankStr = String(idx + 1).padStart(2, "0");
        const budgetCls = Number(t.presupuesto) < 0 ? "debt-text" : "ok-text";
        return `
            <article class="club-dir-card ${idx < 3 && item.hasRoster ? "is-top-club" : ""}" style="border-top-color:${esc(t.primaryColor || "#ff4b44")};" onclick="openTeamModal('${esc(t.id)}')">
                <div class="club-dir-head">
                    <div class="club-dir-identity">
                        <span class="club-dir-rank">${rankStr}</span>
                        ${logo ? `<img class="team-logo-mini" style="width:44px;height:44px;flex:0 0 auto;" src="${esc(logo)}" alt="">` : `<span class="team-logo-mini" style="width:44px;height:44px;flex:0 0 auto;">${esc(t.name.slice(0, 2).toUpperCase())}</span>`}
                        <div style="min-width:0;">
                            <strong style="display:block;font-family:'Outfit',sans-serif;font-size:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(t.name)}</strong>
                            <div class="field-help" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(item.divNames)}</div>
                        </div>
                    </div>
                    ${
                      item.hasRoster
                        ? renderGrlGauge(item.avgGrl, { size: 52, numSize: 17 })
                        : `<div class="club-dir-empty-grl" title="Sin jugadores registrados">—</div>`
                    }
                </div>
                <div class="grl-meter-row ${item.hasRoster ? item.tier.cls : ""}">
                    <div class="grl-meter-meta">
                        <span>${item.hasRoster ? `GRL Medio · <strong>${esc(item.tier.label)}</strong>` : "Sin plantilla activa"}</span>
                        <span>${item.hasRoster ? `Valor ${eur(item.squadValue)}` : "—"}</span>
                    </div>
                    <div class="grl-meter-track" style="${item.hasRoster ? "" : "background:var(--border-color);"}">
                        <div class="grl-meter-fill" style="width:${item.hasRoster ? item.avgGrl : 0}%;"></div>
                    </div>
                </div>
                <div class="club-dir-stats-3">
                    <div class="club-dir-stat">
                        <span class="meta-label" style="font-size:9px;">PLANTILLA</span>
                        <strong>${item.rosterCount}/${t.maxJugadores ?? 12}</strong>
                    </div>
                    <div class="club-dir-stat">
                        <span class="meta-label" style="font-size:9px;">PARTIDOS</span>
                        <strong>${(t.matchIds || []).length}</strong>
                    </div>
                    <div class="club-dir-stat">
                        <span class="meta-label" style="font-size:9px;">CAJA</span>
                        <strong class="${budgetCls}">${eur(t.presupuesto)}</strong>
                    </div>
                </div>
            </article>`;
      })
      .join("") || "<p>No hay clubes registrados.</p>";
}

// ---------- LIGAS Y COMPETICIONES (PILAS 1-COLUMNA -> ENTRAR AL APARTADO) ----------
document.getElementById("btn-back-comps").onclick = () => {
  state.compViewOpen = false;
  stopCompAudio();
  updateCompetitionHero();
  renderCompetitionsView();
};

document.querySelectorAll("#comp-subtabs .tab-btn").forEach((btn) => {
  btn.onclick = () => {
    state.compTab = btn.dataset.ctab;
    document
      .querySelectorAll("#comp-subtabs .tab-btn")
      .forEach((b) => b.classList.toggle("active", b === btn));
    ["tabla", "partidos", "stats", "premios"].forEach((t) => {
      document.getElementById(`ctab-${t}`).hidden = t !== state.compTab;
    });
  };
});

document.querySelectorAll("#viewer-stat-pills button").forEach((btn) => {
  btn.onclick = () => {
    state.viewerStatTab = btn.dataset.vstat;
    document
      .querySelectorAll("#viewer-stat-pills button")
      .forEach((b) => b.classList.toggle("active", b === btn));
    renderCompetitionsView();
  };
});

function computeLast5Map(compMatches) {
  const map = new Map();
  const played = compMatches
    .filter(
      (m) =>
        (m.status === "PLAYED" || m.status === "WALKOVER") &&
        typeof m.homeScore === "number" &&
        typeof m.awayScore === "number",
    )
    .sort((a, b) => Number(a.matchday) - Number(b.matchday));

  for (const m of played) {
    const pushRes = (tid, res) => {
      if (!map.has(tid)) map.set(tid, []);
      map.get(tid).push(res);
    };
    if (m.homeScore > m.awayScore) {
      pushRes(m.homeTeamId, "W");
      pushRes(m.awayTeamId, "L");
    } else if (m.homeScore < m.awayScore) {
      pushRes(m.homeTeamId, "L");
      pushRes(m.awayTeamId, "W");
    } else {
      pushRes(m.homeTeamId, "D");
      pushRes(m.awayTeamId, "D");
    }
  }
  return map;
}

function renderBlockCard(c, accent) {
  const count = (c.participantTeamIds || []).length;
  const cMatches = state.seasonMatches.filter((m) => m.competitionId === c.id);
  const played = cMatches.filter(
    (m) => m.status === "PLAYED" || m.status === "WALKOVER",
  ).length;
  const bgLogo = safeUrl(c.themeVars?.logoUrl);
  return `
        <article class="comp-banner-card" style="--comp-accent:${esc(accent)};" data-open-comp="${esc(c.id)}">
            ${bgLogo ? `<img class="comp-banner-bg-logo" src="${esc(bgLogo)}" alt="">` : ""}
            <div class="comp-banner-main">
                <div class="meta-label">${c.type === "LEAGUE" ? "Liga" : "Copa"}</div>
                <div class="comp-banner-title">${esc(c.name)}</div>
                <div class="field-help">${count}/${c.maxParticipants || "—"} clubes · ${played}/${cMatches.length} partidos disputados · ${c.isDoubleRound ? "Ida y vuelta" : "Una vuelta"}</div>
            </div>
            <div class="comp-banner-end">
                <div>
                    <div class="meta-label">Premio Campeón</div>
                    <strong style="font-size:15px;">${eur(c.premios?.maxCampeon)}</strong>
                </div>
                <span class="btn sm">Explorar <i data-lucide="arrow-right"></i></span>
            </div>
        </article>`;
}

function renderCompetitionsView() {
  const catalogView = document.getElementById("comp-catalog-view");
  const viewer = document.getElementById("comp-viewer");

  catalogView.hidden = state.compViewOpen;
  viewer.hidden = !state.compViewOpen;

  if (!state.compViewOpen) {
    const themeColors = {
      laliga: "#ff4b44",
      champions: "#2868ed",
      europa: "#f05b21",
      "custom-cup": "#8b5cf6",
    };
    const leagues = state.competitions.filter((c) => c.type === "LEAGUE");
    const cups = state.competitions.filter((c) => c.type !== "LEAGUE");

    document.getElementById("leagues-blocks-grid").innerHTML =
      leagues
        .map((c) =>
          renderBlockCard(
            c,
            c.themeSlug === "custom-cup"
              ? c.themeVars?.accentColor || "#ff4b44"
              : themeColors[c.themeSlug] || "#ff4b44",
          ),
        )
        .join("") || '<p class="field-help">No hay ligas creadas todavía.</p>';

    document.getElementById("cups-blocks-grid").innerHTML =
      cups
        .map((c) =>
          renderBlockCard(
            c,
            c.themeSlug === "custom-cup"
              ? c.themeVars?.accentColor || "#8b5cf6"
              : themeColors[c.themeSlug] || "#2868ed",
          ),
        )
        .join("") ||
      '<p class="field-help">No hay copas o torneos creados todavía.</p>';

    document.querySelectorAll("[data-open-comp]").forEach((el) => {
      el.onclick = () => {
        state.activeCompId = el.dataset.openComp;
        state.compViewOpen = true;
        state.compTab = "tabla";
        document
          .querySelectorAll("#comp-subtabs .tab-btn")
          .forEach((b) =>
            b.classList.toggle("active", b.dataset.ctab === "tabla"),
          );
        ["tabla", "partidos", "stats", "premios"].forEach((t) => {
          document.getElementById(`ctab-${t}`).hidden = t !== "tabla";
        });
        updateCompetitionHero();
        const comp = state.competitions.find(
          (c) => c.id === state.activeCompId,
        );
        if (comp?.themeVars?.audioUrl) playCompAudio(comp.themeVars.audioUrl);
        renderCompetitionsView();
        refreshVisualPlugins();
      };
    });
    return;
  }

  const comp = state.competitions.find((c) => c.id === state.activeCompId);
  if (!comp) {
    state.compViewOpen = false;
    renderCompetitionsView();
    return;
  }

  const teamsMap = new Map(state.teams.map((t) => [t.id, t]));
  const compMap = new Map(state.competitions.map((c) => [c.id, c]));
  const compMatches = state.seasonMatches.filter(
    (m) => m.competitionId === comp.id,
  );
  const isKnockout = comp.format === "KNOCKOUT";

  const activeMd = Math.max(1, Number(comp.currentMatchday) || 1);
  const unitShort = isKnockout ? "R" : "J";
  document.getElementById("comp-viewer-meta").textContent =
    `${comp.participantTeamIds?.length || 0}/${comp.maxParticipants || "—"} clubes · ${comp.isDoubleRound ? "Ida y vuelta" : "Una vuelta"} · Activa: ${unitShort}${activeMd}`;
  document.getElementById("viewer-standings-hero").hidden = isKnockout;
  document.getElementById("viewer-standings-title").textContent =
    `${comp.name} · Tabla de Posiciones`;
  document.getElementById("viewer-standings-wrap").hidden = isKnockout;
  document.getElementById("viewer-bracket-wrap").hidden = !isKnockout;

  const sortedRows = sortStandingsRows(
    state.statsByComp.get(comp.id) || [],
    teamsMap,
  );
  const last5Map = computeLast5Map(compMatches);
  const teamRankMap = new Map(
    sortedRows.map((r, i) => {
      const pj = Number(r.playedMatches) || 0;
      const wins = Number(r.wins) || 0;
      return [
        r.teamId,
        {
          pos: i + 1,
          pts: r.points,
          winPct: pj > 0 ? Math.round((wins / pj) * 100) : 0,
          last5: (last5Map.get(r.teamId) || []).slice(-5),
        },
      ];
    }),
  );

  if (!isKnockout) {
    const div = comp.esDivisionOficial ? comp : null;
    const { legendItems, getRowMeta } = resolveTableZones({
      competitionId: comp.id,
      division: div,
      outgoingRules: state.qRules,
      competitionsMap: compMap,
      totalTeams: sortedRows.length,
    });

    document.getElementById("viewer-legend").innerHTML = legendItems.length
      ? legendItems
          .map(
            (item) => `
                <span class="qualification-legend-item">
                    <span class="qualification-legend-dot ${item.kind !== "rule" ? "round-dot" : ""}" style="background:${esc(item.color)};"></span>
                    ${esc(item.label)}
                </span>`,
          )
          .join("")
      : '<span class="field-help">Sin zonas de clasificación configuradas.</span>';

    document.getElementById("viewer-standings-body").innerHTML =
      sortedRows
        .map((r, i) => {
          const pos = i + 1;
          const meta = getRowMeta(pos);
          const form = (last5Map.get(r.teamId) || []).slice(-5);
          const formHtml = form.length
            ? `<div class="form-streak">${form.map((f) => `<span class="form-dot ${f === "W" ? "win" : f === "L" ? "loss" : "draw"}">${f === "W" ? "V" : f === "L" ? "D" : "E"}</span>`).join("")}</div>`
            : '<span class="field-help">—</span>';

          return `
                <tr class="${meta.movement ? "movement-" + meta.movement : ""}" style="--zone-color:${esc(meta.zoneColor)};" title="${esc(meta.zoneLabel)}">
                    <td><strong>${pos}</strong>${meta.movement ? `<span class="movement-position-dot ${meta.movement}" title="${esc(meta.movementLabel)}"></span>` : ""}</td>
                    <td><div class="team-cell">${safeUrl(r.logoUrl) ? `<img class="team-logo-mini" src="${esc(safeUrl(r.logoUrl))}" alt="">` : `<span class="team-logo-mini">${esc(r.teamName.slice(0, 2).toUpperCase())}</span>`}<span>${esc(r.teamName)}</span></div></td>
                    <td><strong>${r.points}</strong></td><td>${r.playedMatches}</td><td>${r.remainingMatches}</td>
                    <td>${r.wins}</td><td>${r.draws}</td><td>${r.losses}</td><td>${r.goalsFor}</td><td>${r.goalsAgainst}</td>
                    <td>${r.goalDiff > 0 ? "+" + r.goalDiff : r.goalDiff}</td>
                    <td>${formHtml}</td>
                    <td><button class="btn sec sm" onclick="openTeamModal('${esc(r.teamId)}')">Plantilla</button></td>
                </tr>`;
        })
        .join("") ||
      '<tr><td colspan="13">Genera el calendario desde Panel Admin para iniciar la tabla.</td></tr>';
  } else {
    renderKnockoutBoard(comp, compMatches, teamsMap);
  }

  const stageKeys = [];
  const stageLabels = new Map();
  const stageKeyOf = (m) =>
    `${normalizeKnockoutStage(m.stage) || "LEAGUE"}|${Number(m.matchday) || 1}`;

  [...compMatches]
    .sort((a, b) => (Number(a.matchday) || 1) - (Number(b.matchday) || 1))
    .forEach((m) => {
      const md = Number(m.matchday) || 1;
      const normStage = normalizeKnockoutStage(m.stage) || "LEAGUE";
      const key = stageKeyOf(m);
      if (!stageLabels.has(key)) {
        stageKeys.push(key);
        const stateTag =
          md === activeMd ? " · Activa" : md > activeMd ? " · Bloqueada" : "";
        stageLabels.set(
          key,
          comp.format === "ROUND_ROBIN"
            ? `Jornada ${md}${stateTag}`
            : `${normStage} · Ronda ${md}${stateTag}`,
        );
      }
    });

  const stageSel = document.getElementById("viewer-stage-filter");
  const prevBtn = document.getElementById("viewer-md-prev");
  const nextBtn = document.getElementById("viewer-md-next");
  const mdAdminBar = document.getElementById("viewer-md-admin-bar");
  const mdActiveLabel = document.getElementById("viewer-md-active-label");
  const mdAdvanceBtn = document.getElementById("viewer-md-advance");

  if (!stageKeys.includes(state.viewerStageKey)) {
    const activeTarget = stageKeys.find((k) => k.endsWith(`|${activeMd}`));
    state.viewerStageKey = activeTarget || stageKeys[0] || "";
  }

  stageSel.innerHTML = stageKeys.length
    ? stageKeys
        .map(
          (k) =>
            `<option value="${esc(k)}">${esc(stageLabels.get(k))}</option>`,
        )
        .join("")
    : '<option value="">Sin jornadas</option>';
  stageSel.value = state.viewerStageKey;

  const hasNextMd = compMatches.some(
    (m) => (Number(m.matchday) || 1) === activeMd + 1,
  );
  if (mdAdminBar && mdActiveLabel && mdAdvanceBtn) {
    const showAdminMdBar = state.auth.canEditMatches && compMatches.length > 0;
    mdAdminBar.hidden = !showAdminMdBar;
    if (showAdminMdBar) {
      const unitWord = isKnockout ? "Ronda" : "Jornada";
      mdActiveLabel.textContent = `${unitWord} activa: ${unitShort}${activeMd} (jugables hasta ${unitShort}${activeMd})`;
      mdAdvanceBtn.disabled = !hasNextMd;
      mdAdvanceBtn.textContent = hasNextMd
        ? `Avanzar a ${unitWord.toLowerCase()} ${activeMd + 1} →`
        : `Última ${unitWord.toLowerCase()} activa`;
      mdAdvanceBtn.onclick = async () => {
        try {
          mdAdvanceBtn.disabled = true;
          const res = await advanceCompetitionMatchday(comp.id);
          const nextKey = stageKeys.find((k) =>
            k.endsWith(`|${res.currentMatchday}`),
          );
          if (nextKey) state.viewerStageKey = nextKey;
          showFeedback(
            `${unitWord} avanzada a ${unitShort}${res.currentMatchday} (${res.nextMatchCount} partido(s) desbloqueados).`,
          );
        } catch (err) {
          showFeedback(err.message, true);
          mdAdvanceBtn.disabled = !hasNextMd;
        }
      };
    }
  }

  const renderFilteredMatches = () => {
    const idx = stageKeys.indexOf(state.viewerStageKey);
    if (prevBtn) prevBtn.disabled = idx <= 0;
    if (nextBtn) nextBtn.disabled = idx < 0 || idx >= stageKeys.length - 1;
    const filtered = state.viewerStageKey
      ? compMatches
          .filter((m) => stageKeyOf(m) === state.viewerStageKey)
          .sort(
            (a, b) =>
              String(a.tieKey || a.id).localeCompare(String(b.tieKey || b.id)) ||
              (Number(a.leg) || 1) - (Number(b.leg) || 1),
          )
      : [];
    document.getElementById("viewer-matches-list").innerHTML =
      filtered.map((m) => renderMatchCardHtml(m, teamRankMap, comp)).join("") ||
      '<div class="empty-dashed-box">No hay partidos en esta jornada.</div>';
    bindViewerMatchEvents(compMatches);
    refreshVisualPlugins();
  };

  stageSel.onchange = () => {
    state.viewerStageKey = stageSel.value;
    renderFilteredMatches();
  };
  if (prevBtn)
    prevBtn.onclick = () => {
      const idx = stageKeys.indexOf(state.viewerStageKey);
      if (idx > 0) {
        state.viewerStageKey = stageKeys[idx - 1];
        stageSel.value = state.viewerStageKey;
        renderFilteredMatches();
      }
    };
  if (nextBtn)
    nextBtn.onclick = () => {
      const idx = stageKeys.indexOf(state.viewerStageKey);
      if (idx >= 0 && idx < stageKeys.length - 1) {
        state.viewerStageKey = stageKeys[idx + 1];
        stageSel.value = state.viewerStageKey;
        renderFilteredMatches();
      }
    };
  renderFilteredMatches();

  const pStats = new Map();
  const jugMap = new Map(state.jugadores.map((j) => [j.discordId, j]));
  for (const m of compMatches) {
    for (const ev of m.events || []) {
      const cur = pStats.get(ev.jugadorId) || {
        name:
          jugMap.get(ev.jugadorId)?.apodo ||
          jugMap.get(ev.jugadorId)?.robloxUser ||
          ev.jugadorId,
        team: teamsMap.get(ev.teamId)?.name || ev.teamId,
        goles: 0,
        asistencias: 0,
        paradas: 0,
      };
      cur.goles += Number(ev.goles) || 0;
      cur.asistencias += Number(ev.asistencias) || 0;
      cur.paradas += Number(ev.paradas) || 0;
      pStats.set(ev.jugadorId, cur);
    }
  }
  const field = state.viewerStatTab;
  const rankedStats = [...pStats.values()]
    .filter((x) => x[field] > 0)
    .sort((a, b) => b[field] - a[field]);
  const maxVal = rankedStats[0]?.[field] || 1;
  const podiumClasses = ["gold", "silver", "bronze"];

  document.getElementById("viewer-stats-content").innerHTML = rankedStats.length
    ? `
        <div class="stat-podium">
            ${rankedStats
              .slice(0, 3)
              .map(
                (p, i) => `
                <div class="stat-podium-card ${podiumClasses[i]}">
                    <span class="meta-label">#${i + 1}</span>
                    <strong style="font-size:18px;">${esc(p.name)}</strong>
                    <span class="field-help">${esc(p.team)}</span>
                    <strong style="font-size:24px;">${p[field]}</strong>
                </div>`,
              )
              .join("")}
        </div>
        <div class="table-responsive">
            <table class="standings-table" style="min-width:480px;">
                <thead><tr><th>#</th><th>Jugador</th><th>Club</th><th>Total</th></tr></thead>
                <tbody>
                    ${rankedStats
                      .slice(0, 15)
                      .map(
                        (p, i) => `
                        <tr>
                            <td><strong>#${i + 1}</strong></td>
                            <td><strong>${esc(p.name)}</strong></td>
                            <td>${esc(p.team)}</td>
                            <td style="min-width:150px;">
                                <strong>${p[field]}</strong>
                                <div class="stat-bar-track"><div class="stat-bar-fill" style="width:${Math.round((p[field] / maxVal) * 100)}%;"></div></div>
                            </td>
                        </tr>`,
                      )
                      .join("")}
                </tbody>
            </table>
        </div>`
    : '<p class="field-help">No hay incidencias registradas todavía en esta competición.</p>';

  const pr = comp.premios || {};
  const resolved = resolveQualifiedTeams({
    targetCompetitionId: comp.id,
    rules: state.qRules,
    statsByCompetition: state.statsByComp,
    competitionsMap: compMap,
    teamsMap,
  });
  const listPrizes = pr.porRonda?.length
    ? pr.porRonda
        .map(
          (r) =>
            `<div class="admin-item-card" style="padding:10px;"><strong>${esc(r.stage)}</strong><span>${eur(r.amount)}</span></div>`,
        )
        .join("")
    : (pr.porPuesto || [])
        .slice(0, 8)
        .map(
          (v, i) =>
            `<div class="admin-item-card" style="padding:10px;"><strong>${i + 1}.º Puesto</strong><span>${eur(v)}</span></div>`,
        )
        .join("");

  document.getElementById("viewer-prizes-content").innerHTML = `
        <div class="form-grid-2" style="margin-bottom:14px;">
            <div class="admin-item-card"><span class="meta-label">Bono Ingreso</span><strong>${eur(pr.porIngreso)}</strong></div>
            <div class="admin-item-card"><span class="meta-label">Victoria</span><strong>${eur(pr.victoria)}</strong></div>
            <div class="admin-item-card"><span class="meta-label">Empate</span><strong>${eur(pr.empate)}</strong></div>
        </div>
        <h4 style="margin-bottom:10px;">Distribución de Premios</h4>
        <div class="blocks-grid" style="margin-bottom:18px;">${listPrizes || '<span class="field-help">Sin premios configurados.</span>'}</div>
        <h4 style="margin-bottom:8px;">Clasificados desde otras competiciones</h4>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${resolved.qualified.map((q) => `<span class="pill-badge" style="border-left:3px solid ${esc(q.badgeColor)};">${q.rank}.º ${esc(q.teamName)} (${esc(q.sourceName)})</span>`).join("") || '<span class="field-help">Inscripción manual</span>'}
        </div>`;
}

function getPlayerDisplayParts(j, pid = "") {
  const apodo = String(j?.apodo || "").trim();
  const roblox = String(j?.robloxUser || "").trim();
  const primary = apodo || roblox || String(pid || "—");
  const showRoblox =
    roblox && roblox.toLowerCase() !== primary.toLowerCase() ? roblox : "";
  return { primary, roblox: showRoblox };
}

function formatPlayerOptionLabel(j, pid = "") {
  const { primary, roblox } = getPlayerDisplayParts(j, pid);
  return roblox ? `${primary} (@${roblox})` : primary;
}

function computeMatchPerformance10(puntaje, jugador, ligaConfig) {
  if (
    puntaje === null ||
    puntaje === undefined ||
    String(puntaje).trim() === ""
  ) {
    return null;
  }
  const rawPts = Number(puntaje);
  if (!Number.isFinite(rawPts)) return null;
  const cfg = ligaConfig || DEFAULT_LIGA_CONFIG;
  const ec = cfg.economia || DEFAULT_LIGA_CONFIG.economia;
  const multPos = cfg.multiplicadorPosicion || DEFAULT_MULTIPLICADOR_POSICION;
  const posKey = String(jugador?.posicion || "").toUpperCase();
  const posMult = Number(multPos[posKey] ?? 1);
  const puntajeRef = Math.max(1, Number(ec.puntajeReferencia ?? 1100));
  const impactoPct = Math.max(0.1, Number(ec.impactoPuntajePct ?? 10));
  const maxDeltaPct = Math.max(
    0.1,
    Number(ec.cambioRendimientoMaxJornadaPct ?? 6),
  );
  const puntajeAjustado = rawPts * posMult;
  const deltaBrutoPct = (puntajeAjustado / puntajeRef - 1) * impactoPct;
  const deltaPct = Math.max(-maxDeltaPct, Math.min(maxDeltaPct, deltaBrutoPct));
  const ratioAvance = deltaPct / maxDeltaPct;
  const nota =
    Math.round(Math.min(10, Math.max(1, 5.5 + 4.5 * ratioAvance)) * 10) / 10;
  const tier = nota >= 7.5 ? "perf-high" : nota >= 5.5 ? "perf-mid" : "perf-low";
  return { value: nota, text: nota.toFixed(1), tier };
}

// Cuadro eliminatorio centrado vertical y horizontalmente, con CAMPEÓN bajo la Final (Captura 3)
function renderKnockoutBoard(comp, compMatches, teamsMap) {
  const jugMap = new Map(state.jugadores.map((j) => [j.discordId, j]));
  const wrapCls =
    comp.themeSlug === "champions"
      ? "supercup-card"
      : comp.themeSlug === "europa"
        ? "europaleague-card"
        : "custom-cup-card";
  const board = document.getElementById("viewer-bracket-board");
  board.className = `ko-bracket-board ${wrapCls}`;

  if (!compMatches.length) {
    board.innerHTML = "<p>Aún no se han generado las llaves eliminatorias.</p>";
    return;
  }

  const stageRank = (norm) => {
    if (norm === "F") return 999999;
    if (norm === "SF") return 999990;
    if (norm === "QF") return 999980;
    if (norm === "R16") return 999970;
    if (norm === "R32") return 999960;
    const m = String(norm).match(/^R(\d+)$/);
    if (m) return 100000 - Number(m[1]);
    return 500000;
  };
  const stages = [
    ...new Set(compMatches.map((m) => normalizeKnockoutStage(m.stage))),
  ]
    .filter(Boolean)
    .sort((a, b) => stageRank(a) - stageRank(b));
  const canEdit = state.auth.canEditMatches;

  const buildIncEditor = (m, hName, aName) => {
    if (!canEdit || !state.openIncMatchIds.has(m.id)) return "";
    const playerOpts = (teamId, selId = "") =>
      (teamsMap.get(teamId)?.playerIds || [])
        .map((pid) => {
          const j = jugMap.get(pid);
          return `<option value="${esc(pid)}" ${pid === selId ? "selected" : ""}>${esc(formatPlayerOptionLabel(j, pid))}</option>`;
        })
        .join("") || '<option value="">Sin jugadores</option>';

    const rows = (m.events || [])
      .map(
        (ev) => `
            <div class="inc-row-grid v-inc-row">
                <select class="v-inc-team" data-mid="${esc(m.id)}">
                    <option value="${esc(m.homeTeamId)}" ${ev.teamId === m.homeTeamId ? "selected" : ""}>${esc(hName)}</option>
                    <option value="${esc(m.awayTeamId)}" ${ev.teamId === m.awayTeamId ? "selected" : ""}>${esc(aName)}</option>
                </select>
                <select class="v-inc-player">${playerOpts(ev.teamId, ev.jugadorId)}</select>
                <label class="inc-stat-cell"><span class="inc-stat-lbl">GOL</span><input class="v-inc-g" type="number" min="0" value="${ev.goles || 0}"></label>
                <label class="inc-stat-cell"><span class="inc-stat-lbl">ASI</span><input class="v-inc-a" type="number" min="0" value="${ev.asistencias || 0}"></label>
                <label class="inc-stat-cell"><span class="inc-stat-lbl">PAR</span><input class="v-inc-s" type="number" min="0" value="${ev.paradas || 0}"></label>
                <label class="inc-stat-cell"><span class="inc-stat-lbl">PTS</span><input class="v-inc-p" type="number" step="0.1" min="0" placeholder="—" value="${ev.puntaje ?? ""}"></label>
                <button type="button" class="btn sec sm inc-remove-btn" title="Quitar registro" onclick="this.closest('.v-inc-row').remove()">×</button>
            </div>`,
      )
      .join("");

    return `<div class="inc-box" style="color:var(--text-main);">
            <div class="inc-box-head">
                <div>
                    <div class="inc-box-title">Registro de incidencias</div>
                    <div class="inc-box-sub">Cada jugador muestra su apodo y usuario de Roblox.</div>
                </div>
                <span class="match-summary-count">${(m.events || []).length} reg.</span>
            </div>
            <div class="inc-row-head">
                <span>Club</span>
                <span>Jugador (Apodo · Roblox)</span>
                <span>GOL</span>
                <span>ASI</span>
                <span>PAR</span>
                <span>PTS</span>
                <span></span>
            </div>
            <div class="inc-rows-list" data-vinc-rows="${esc(m.id)}">${rows}</div>
            <div class="inc-box-actions">
                <button type="button" class="btn sec sm" data-vadd-inc="${esc(m.id)}">+ Agregar jugador</button>
                <button type="button" class="btn sm" data-vsave-inc="${esc(m.id)}">Guardar incidencias</button>
            </div>
        </div>`;
  };

  const finalMatch = compMatches.find(
    (m) => normalizeKnockoutStage(m.stage) === "F",
  );
  const champName = finalMatch?.winnerTeamId
    ? teamsMap.get(finalMatch.winnerTeamId)?.name || finalMatch.winnerTeamId
    : "Por definir";

  const colsHtml = stages
    .map((st) => {
      const stMatches = compMatches.filter(
        (m) => normalizeKnockoutStage(m.stage) === st,
      );
      const tiesMap = new Map();
      for (const m of stMatches) {
        const key = m.tieKey || m.id;
        if (!tiesMap.has(key)) tiesMap.set(key, []);
        tiesMap.get(key).push(m);
      }

      const tiesHtml = [...tiesMap.values()]
        .map((legs) => {
          legs.sort((a, b) => Number(a.leg || 1) - Number(b.leg || 1));
          const leg1 = legs[0];
          const leg2 = legs[1] || null;
          const teamA = leg1.homeTeamId;
          const teamB = leg1.awayTeamId;
          const nameA =
            teamA === "TBD"
              ? "Por definir"
              : teamsMap.get(teamA)?.name || teamA;
          const nameB =
            teamB === "TBD"
              ? "Por definir"
              : teamsMap.get(teamB)?.name || teamB;

          let globalText = "";
          let winnerId = null;
          let isTiedTie = false;
          const finished = (m) =>
            (m.status === "PLAYED" || m.status === "WALKOVER") &&
            typeof m.homeScore === "number";

          if (legs.every(finished) && teamA !== "TBD" && teamB !== "TBD") {
            if (!leg2) {
              if (leg1.homeScore > leg1.awayScore) winnerId = teamA;
              else if (leg1.awayScore > leg1.homeScore) winnerId = teamB;
              else {
                isTiedTie = true;
                winnerId = leg1.winnerTeamId || null;
              }
            } else {
              const goalsA = leg1.homeScore + (leg2.awayScore || 0);
              const goalsB = leg1.awayScore + (leg2.homeScore || 0);
              globalText = `Global: ${goalsA} – ${goalsB}`;
              if (goalsA > goalsB) winnerId = teamA;
              else if (goalsB > goalsA) winnerId = teamB;
              else {
                isTiedTie = true;
                winnerId = leg2.winnerTeamId || leg1.winnerTeamId || null;
              }
            }
          }

          const renderLegBlock = (m, idx) => {
            const hN =
              m.homeTeamId === "TBD"
                ? "Por definir"
                : teamsMap.get(m.homeTeamId)?.name || m.homeTeamId;
            const aN =
              m.awayTeamId === "TBD"
                ? "Por definir"
                : teamsMap.get(m.awayTeamId)?.name || m.awayTeamId;
            const ready = m.homeTeamId !== "TBD" && m.awayTeamId !== "TBD";
            const unlocked = isMatchUnlocked(m, comp);
            const canEditLeg = canEdit && ready && unlocked;
            const legLabel = leg2
              ? idx === 0
                ? "Ida"
                : "Vuelta"
              : "Partido único";
            const mdLabel = `R${Number(m.matchday) || 1}`;
            const lockedNotice =
              !unlocked && m.status === "PENDING"
                ? `<span class="ko-locked-tag">Bloqueada (${mdLabel})</span>`
                : "";
            const evs = m.events || [];
            const sumOpen = state.openSummaryIds.has(m.id);

            return `
                    <div class="ko-leg-block${!unlocked && m.status === "PENDING" ? " is-locked" : ""}">
                        <div class="ko-leg-title">${esc(hN)} vs ${esc(aN)}</div>
                        <div class="ko-leg-row">
                            <span class="ko-leg-sub">${mdLabel} · ${legLabel} · ${esc(hN)} / ${esc(aN)}</span>
                            <div class="ko-scores">
                                <input class="ko-score-input" type="number" min="0" data-vhs="${esc(m.id)}" value="${m.homeScore ?? ""}" ${!canEditLeg ? "disabled" : ""}>
                                <input class="ko-score-input" type="number" min="0" data-vas="${esc(m.id)}" value="${m.awayScore ?? ""}" ${!canEditLeg ? "disabled" : ""}>
                            </div>
                        </div>
                        ${lockedNotice}
                        <button type="button" class="ko-summary-btn" data-toggle-sum="${esc(m.id)}">${sumOpen ? "▴ Ocultar resumen" : "▾ Ver resumen"}</button>
                        ${sumOpen ? `<div class="ko-summary-panel">${evs.length ? evs.map((ev) => { const j = jugMap.get(ev.jugadorId); const p = getPlayerDisplayParts(j, ev.jugadorId); const hasPts = ev.puntaje !== null && ev.puntaje !== undefined && ev.puntaje !== ""; const perf = hasPts ? computeMatchPerformance10(ev.puntaje, j, state.ligaConfig) : null; return `<div class="ko-summary-item"><span><strong>${esc(p.primary)}</strong>${p.roblox ? `<span class="ko-summary-roblox">@${esc(p.roblox)}</span>` : ""} <span style="opacity:.75;">· ${esc(teamsMap.get(ev.teamId)?.name || "")}</span></span><span>${hasPts ? `<strong>${esc(ev.puntaje)} PTS</strong> · ` : ""}<strong>${ev.goles || 0}G</strong> ${ev.asistencias || 0}A ${ev.paradas || 0}P${perf ? ` · <span class="ko-perf-badge ${perf.tier}" title="Rendimiento del partido (1.0–10.0)">${esc(perf.text)}/10</span>` : ""}</span></div>`; }).join("") : "<span>Sin incidencias registradas</span>"}</div>` : ""}
                        ${
                          canEditLeg
                            ? `<div class="ko-admin-actions">
                            <button class="btn sm" data-vsave="${esc(m.id)}">Guardar</button>
                            <button class="btn sec sm" data-vwo="${esc(m.id)}|HOME">WO L</button>
                            <button class="btn sec sm" data-vwo="${esc(m.id)}|AWAY">WO V</button>
                            <button class="btn sec sm" data-vinc="${esc(m.id)}">Inc. (${evs.length})</button>
                            <button class="btn sec sm" data-vreset="${esc(m.id)}">Anular</button>
                        </div>`
                            : ""
                        }
                        ${canEditLeg ? buildIncEditor(m, hN, aN) : ""}
                    </div>`;
          };

          const lastLeg = leg2 || leg1;
          const winnerName = winnerId
            ? teamsMap.get(winnerId)?.name || winnerId
            : "";
          const canEditPen =
            canEdit && isTiedTie && isMatchUnlocked(lastLeg, comp);

          return `
                <div class="ko-tie-card">
                    ${legs.map(renderLegBlock).join("")}
                    <div class="ko-tie-footer">
                        ${globalText ? `<span>${esc(globalText)}</span>` : ""}
                        ${
                          canEditPen
                            ? `<select data-vpen="${esc(lastLeg.id)}">
                            <option value="">Elegir ganador por penales...</option>
                            <option value="${esc(teamA)}" ${winnerId === teamA ? "selected" : ""}>${esc(nameA)}</option>
                            <option value="${esc(teamB)}" ${winnerId === teamB ? "selected" : ""}>${esc(nameB)}</option>
                        </select>`
                            : ""
                        }
                        ${winnerId ? `<div class="ko-advance">✓ Avanza: ${esc(winnerName)}</div>` : '<span class="ko-leg-sub">Pendiente de definición</span>'}
                    </div>
                </div>`;
        })
        .join("");

      const innerContent =
        st === "F"
          ? `<div class="ko-final-stack">${tiesHtml}<div class="champion-box"><span>CAMPEÓN</span><h4>${esc(champName)}</h4></div></div>`
          : tiesHtml;

      return `<div class="ko-round-col"><div class="ko-round-title">${esc(st)}</div><div class="ko-round-matches">${innerContent}</div></div>`;
    })
    .join("");

  board.innerHTML = colsHtml;
  bindViewerMatchEvents(compMatches);
}

function renderMatchCardHtml(m, teamRankMap = new Map(), comp = null) {
  const teamsMap = new Map(state.teams.map((t) => [t.id, t]));
  const jugMap = new Map(state.jugadores.map((j) => [j.discordId, j]));
  const hTeam = teamsMap.get(m.homeTeamId);
  const aTeam = teamsMap.get(m.awayTeamId);
  const hName =
    m.homeTeamId === "TBD" ? "Por definir" : hTeam?.name || m.homeTeamId;
  const aName =
    m.awayTeamId === "TBD" ? "Por definir" : aTeam?.name || m.awayTeamId;
  const hMeta = teamRankMap.get(m.homeTeamId);
  const aMeta = teamRankMap.get(m.awayTeamId);
  const ready = m.homeTeamId !== "TBD" && m.awayTeamId !== "TBD";
  const unlocked = comp ? isMatchUnlocked(m, comp) : true;
  const canEdit = state.auth.canEditMatches && ready && unlocked;
  const isLockedPending = m.status === "PENDING" && !unlocked;
  const isKnockoutMatch = comp?.format === "KNOCKOUT";
  const normStage = normalizeKnockoutStage(m.stage);
  const legText =
    isKnockoutMatch && normStage && normStage !== "F"
      ? comp?.isDoubleRound
        ? Number(m.leg) === 2
          ? "Vuelta"
          : "Ida"
        : "Partido único"
      : "";
  const isTied =
    m.status === "PLAYED" &&
    m.homeScore !== null &&
    m.homeScore === m.awayScore;
  const evs = Array.isArray(m.events) ? m.events : [];
  const sumOpen = state.openSummaryIds.has(m.id);
  const statusCls =
    m.status === "PLAYED"
      ? "status-played"
      : m.status === "WALKOVER"
        ? "status-walkover"
        : isLockedPending
          ? "status-locked"
          : "status-pending";

  const statusLabel =
    m.status === "PLAYED"
      ? "JUGADO"
      : m.status === "WALKOVER"
        ? "WALKOVER"
        : isLockedPending
          ? "BLOQUEADA"
          : "PENDIENTE";
  const incOpen = state.openIncMatchIds.has(m.id);

  const playerOpts = (teamId, selId = "") =>
    (teamsMap.get(teamId)?.playerIds || [])
      .map((pid) => {
        const j = jugMap.get(pid);
        return `<option value="${esc(pid)}" ${pid === selId ? "selected" : ""}>${esc(formatPlayerOptionLabel(j, pid))}</option>`;
      })
      .join("") || '<option value="">Sin jugadores</option>';

  const incRows = evs
    .map(
      (ev) => `
        <div class="inc-row-grid v-inc-row">
            <select class="v-inc-team" data-mid="${esc(m.id)}">
                <option value="${esc(m.homeTeamId)}" ${ev.teamId === m.homeTeamId ? "selected" : ""}>${esc(hName)}</option>
                <option value="${esc(m.awayTeamId)}" ${ev.teamId === m.awayTeamId ? "selected" : ""}>${esc(aName)}</option>
            </select>
            <select class="v-inc-player">${playerOpts(ev.teamId, ev.jugadorId)}</select>
            <label class="inc-stat-cell"><span class="inc-stat-lbl">GOL</span><input class="v-inc-g" type="number" min="0" value="${ev.goles || 0}"></label>
            <label class="inc-stat-cell"><span class="inc-stat-lbl">ASI</span><input class="v-inc-a" type="number" min="0" value="${ev.asistencias || 0}"></label>
            <label class="inc-stat-cell"><span class="inc-stat-lbl">PAR</span><input class="v-inc-s" type="number" min="0" value="${ev.paradas || 0}"></label>
            <label class="inc-stat-cell"><span class="inc-stat-lbl">PTS</span><input class="v-inc-p" type="number" step="0.1" min="0" placeholder="—" value="${ev.puntaje ?? ""}"></label>
            <button type="button" class="btn sec sm inc-remove-btn" title="Quitar registro" onclick="this.closest('.v-inc-row').remove()">×</button>
        </div>`,
    )
    .join("");

  const homeEvs = evs.filter((e) => e.teamId === m.homeTeamId);
  const awayEvs = evs.filter((e) => e.teamId === m.awayTeamId);
  const formatEvSide = (list) =>
    list.length
      ? `<div class="inc-ev-list">${list
          .map((ev) => {
            const j = jugMap.get(ev.jugadorId);
            const p = getPlayerDisplayParts(j, ev.jugadorId);
            const rawRoblox = String(j?.robloxUser || "").trim();
            const g = Number(ev.goles) || 0;
            const a = Number(ev.asistencias) || 0;
            const s = Number(ev.paradas) || 0;
            const hasPts = ev.puntaje !== null && ev.puntaje !== undefined && ev.puntaje !== "";
            const perf = hasPts
              ? computeMatchPerformance10(ev.puntaje, j, state.ligaConfig)
              : null;
            return `
              <div class="inc-ev-card">
                <div class="inc-ev-player">
                  <span class="inc-ev-name" title="${esc(p.primary)}">${esc(p.primary)}</span>
                  ${rawRoblox ? `<span class="inc-ev-roblox">Roblox: @${esc(rawRoblox)}</span>` : ""}
                </div>
                <div class="inc-ev-stats">
                  ${hasPts ? `<span class="inc-stat-pill pts">${esc(ev.puntaje)} PTS</span>` : ""}
                  <span class="inc-stat-pill gol${g === 0 ? " is-zero" : ""}">${g}G</span>
                  <span class="inc-stat-pill asi${a === 0 ? " is-zero" : ""}">${a}A</span>
                  <span class="inc-stat-pill par${s === 0 ? " is-zero" : ""}">${s}P</span>
                  ${perf ? `<span class="inc-stat-pill perf ${perf.tier}" title="Rendimiento del partido (1.0–10.0)">${esc(perf.text)} <small>/10</small></span>` : ""}
                </div>
              </div>`;
          })
          .join("")}</div>`
      : '<div class="inc-ev-empty">Sin incidencias registradas</div>';
  const miniTeamBadge = (team, name) =>
    safeUrl(team?.logoUrl)
      ? `<img class="match-sum-team-logo" src="${esc(safeUrl(team.logoUrl))}" alt="">`
      : `<span class="match-sum-team-logo">${esc(name.slice(0, 2).toUpperCase())}</span>`;

  return `
        <div class="match-card">
            ${safeUrl(hTeam?.logoUrl) ? `<div class="fixture-crest-bg home"><img src="${esc(safeUrl(hTeam.logoUrl))}" alt=""></div>` : ""}
            ${safeUrl(aTeam?.logoUrl) ? `<div class="fixture-crest-bg away"><img src="${esc(safeUrl(aTeam.logoUrl))}" alt=""></div>` : ""}
            <div class="match-main-row">
                <div class="fixture-team-meta home">
                    <span class="fixture-meta-role">EQUIPO 1</span>
                    <div class="fixture-meta-rank">${hMeta ? `#${hMeta.pos} <span>EN LA LIGA</span>` : "—"}</div>
                    <div class="field-help"><strong>${hMeta ? hMeta.pts : 0}</strong> PTS</div>
                    <div class="fixture-win-head"><span>VICTORIAS</span><strong>${hMeta ? hMeta.winPct : 0}%</strong></div>
                    <div class="fixture-win-track"><div class="fixture-win-fill" style="width:${hMeta ? hMeta.winPct : 0}%;"></div></div>
                    <div class="form-streak">${(hMeta?.last5 || [])
                      .slice(-3)
                      .map(
                        (f) =>
                          `<span class="form-dot ${f === "W" ? "win" : f === "L" ? "loss" : "draw"}">${f === "W" ? "V" : f === "L" ? "D" : "E"}</span>`,
                      )
                      .join("")}</div>
                </div>

                <div class="match-team home">
                    <span>${esc(hName)}</span>
                    ${safeUrl(hTeam?.logoUrl) ? `<img class="team-logo-mini" src="${esc(safeUrl(hTeam.logoUrl))}" alt="">` : `<span class="team-logo-mini">${esc(hName.slice(0, 2).toUpperCase())}</span>`}
                </div>

                <div class="match-center">
                    ${legText ? `<span class="match-leg-kicker">${esc(normStage)} · ${esc(legText)}</span>` : ""}
                    <span class="pill-badge ${statusCls}">${esc(statusLabel)}</span>
                    <div class="match-score-box">
                        <input class="score-input" type="number" min="0" data-vhs="${esc(m.id)}" value="${m.homeScore ?? ""}" ${!canEdit ? "disabled" : ""}>
                        <span class="match-score-sep">:</span>
                        <input class="score-input" type="number" min="0" data-vas="${esc(m.id)}" value="${m.awayScore ?? ""}" ${!canEdit ? "disabled" : ""}>
                    </div>
                    <button type="button" class="btn sec sm match-sum-toggle${sumOpen ? " is-open" : ""}" data-toggle-sum="${esc(m.id)}">${sumOpen ? "▴ Ocultar resumen" : `▾ Resumen${evs.length ? ` (${evs.length})` : ""}`}</button>
                    ${
                      canEdit && isTied
                        ? `<select class="match-pen-select" data-vpen="${esc(m.id)}">
                        <option value="">Ganador penales...</option>
                        <option value="${esc(m.homeTeamId)}" ${m.winnerTeamId === m.homeTeamId ? "selected" : ""}>${esc(hName)}</option>
                        <option value="${esc(m.awayTeamId)}" ${m.winnerTeamId === m.awayTeamId ? "selected" : ""}>${esc(aName)}</option>
                    </select>`
                        : ""
                    }
                    ${
                      canEdit
                        ? `<div class="match-admin-bar">
                        <div class="match-admin-row primary">
                            <button class="btn sm" data-vsave="${esc(m.id)}">Guardar</button>
                            <button class="btn sec sm match-btn-open${incOpen ? " is-open" : ""}" data-vinc="${esc(m.id)}">Inc. (${evs.length})</button>
                        </div>
                        <div class="match-admin-row secondary">
                            <button class="btn sec sm" data-vwo="${esc(m.id)}|HOME" title="Walkover a favor del local">WO L</button>
                            <button class="btn sec sm" data-vwo="${esc(m.id)}|AWAY" title="Walkover a favor del visitante">WO V</button>
                            <button class="btn sec sm match-btn-danger" data-vreset="${esc(m.id)}">Anular</button>
                        </div>
                    </div>`
                        : ""
                    }
                </div>

                <div class="match-team">
                    ${safeUrl(aTeam?.logoUrl) ? `<img class="team-logo-mini" src="${esc(safeUrl(aTeam.logoUrl))}" alt="">` : `<span class="team-logo-mini">${esc(aName.slice(0, 2).toUpperCase())}</span>`}
                    <span>${esc(aName)}</span>
                </div>

                <div class="fixture-team-meta away">
                    <span class="fixture-meta-role">EQUIPO 2</span>
                    <div class="fixture-meta-rank">${aMeta ? `#${aMeta.pos} <span>EN LA LIGA</span>` : "—"}</div>
                    <div class="field-help"><strong>${aMeta ? aMeta.pts : 0}</strong> PTS</div>
                    <div class="fixture-win-head"><span>VICTORIAS</span><strong>${aMeta ? aMeta.winPct : 0}%</strong></div>
                    <div class="fixture-win-track"><div class="fixture-win-fill" style="width:${aMeta ? aMeta.winPct : 0}%;"></div></div>
                    <div class="form-streak">${(aMeta?.last5 || [])
                      .slice(-3)
                      .map(
                        (f) =>
                          `<span class="form-dot ${f === "W" ? "win" : f === "L" ? "loss" : "draw"}">${f === "W" ? "V" : f === "L" ? "D" : "E"}</span>`,
                      )
                      .join("")}</div>
                </div>
            </div>
            ${
              sumOpen
                ? `<div class="match-summary-box">
                <div class="match-summary-head">
                    <span class="match-summary-title">Resumen de incidencias</span>
                    <span class="match-summary-count">${evs.length} ${evs.length === 1 ? "registro" : "registros"}</span>
                </div>
                <div class="match-summary-grid">
                    <div class="match-sum-col">
                        <div class="match-sum-col-head">
                            <div class="match-sum-team">${miniTeamBadge(hTeam, hName)}<span>${esc(hName)}</span></div>
                            <span class="match-summary-count">${homeEvs.length}</span>
                        </div>
                        ${formatEvSide(homeEvs)}
                    </div>
                    <div class="match-sum-col">
                        <div class="match-sum-col-head">
                            <div class="match-sum-team">${miniTeamBadge(aTeam, aName)}<span>${esc(aName)}</span></div>
                            <span class="match-summary-count">${awayEvs.length}</span>
                        </div>
                        ${formatEvSide(awayEvs)}
                    </div>
                </div>
            </div>`
                : ""
            }
            ${
              canEdit
                ? `<div class="inc-box" ${incOpen ? "" : "hidden"}>
                <div class="inc-box-head">
                    <div>
                        <div class="inc-box-title">Registro de incidencias</div>
                        <div class="inc-box-sub">El selector muestra el apodo y el usuario de Roblox (<code>@usuario</code>).</div>
                    </div>
                    <span class="match-summary-count">${evs.length} ${evs.length === 1 ? "registro" : "registros"}</span>
                </div>
                <div class="inc-row-head">
                    <span>Club</span>
                    <span>Jugador (Apodo · Roblox)</span>
                    <span>GOL</span>
                    <span>ASI</span>
                    <span>PAR</span>
                    <span>PTS</span>
                    <span></span>
                </div>
                <div class="inc-rows-list" data-vinc-rows="${esc(m.id)}">${incRows}</div>
                <div class="inc-box-actions">
                    <button type="button" class="btn sec sm" data-vadd-inc="${esc(m.id)}">+ Agregar jugador</button>
                    <button type="button" class="btn sm" data-vsave-inc="${esc(m.id)}">Guardar resultado e incidencias</button>
                </div>
            </div>`
                : ""
            }
        </div>`;
}

function bindViewerMatchEvents(compMatches) {
  const teamsMap = new Map(state.teams.map((t) => [t.id, t]));
  const jugMap = new Map(state.jugadores.map((j) => [j.discordId, j]));

  document.querySelectorAll("[data-toggle-sum]").forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.toggleSum;
      if (state.openSummaryIds.has(id)) state.openSummaryIds.delete(id);
      else state.openSummaryIds.add(id);
      renderCompetitionsView();
    };
  });

  document.querySelectorAll("[data-vinc]").forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.vinc;
      if (state.openIncMatchIds.has(id)) state.openIncMatchIds.delete(id);
      else state.openIncMatchIds.add(id);
      renderCompetitionsView();
    };
  });

  const fillPlayers = (teamId) =>
    (teamsMap.get(teamId)?.playerIds || [])
      .map((pid) => {
        const j = jugMap.get(pid);
        return `<option value="${esc(pid)}">${esc(formatPlayerOptionLabel(j, pid))}</option>`;
      })
      .join("") || '<option value="">Sin jugadores</option>';

  document.querySelectorAll("[data-vadd-inc]").forEach((btn) => {
    btn.onclick = () => {
      const m = compMatches.find((x) => x.id === btn.dataset.vaddInc);
      if (!m) return;
      const row = document.createElement("div");
      row.className = "inc-row-grid v-inc-row";
      row.innerHTML = `
                <select class="v-inc-team">
                    <option value="${esc(m.homeTeamId)}">${esc(teamsMap.get(m.homeTeamId)?.name || m.homeTeamId)}</option>
                    <option value="${esc(m.awayTeamId)}">${esc(teamsMap.get(m.awayTeamId)?.name || m.awayTeamId)}</option>
                </select>
                <select class="v-inc-player">${fillPlayers(m.homeTeamId)}</select>
                <label class="inc-stat-cell"><span class="inc-stat-lbl">GOL</span><input class="v-inc-g" type="number" min="0" value="0"></label>
                <label class="inc-stat-cell"><span class="inc-stat-lbl">ASI</span><input class="v-inc-a" type="number" min="0" value="0"></label>
                <label class="inc-stat-cell"><span class="inc-stat-lbl">PAR</span><input class="v-inc-s" type="number" min="0" value="0"></label>
                <label class="inc-stat-cell"><span class="inc-stat-lbl">PTS</span><input class="v-inc-p" type="number" step="0.1" min="0" placeholder="—" value=""></label>
                <button type="button" class="btn sec sm inc-remove-btn" title="Quitar registro" onclick="this.closest('.v-inc-row').remove()">×</button>
            `;
      row.querySelector(".v-inc-team").onchange = (e) => {
        row.querySelector(".v-inc-player").innerHTML = fillPlayers(
          e.target.value,
        );
      };
      document
        .querySelector(`[data-vinc-rows="${CSS.escape(m.id)}"]`)
        .appendChild(row);
    };
  });

  document.querySelectorAll(".v-inc-team[data-mid]").forEach((sel) => {
    sel.onchange = () => {
      sel.closest(".v-inc-row").querySelector(".v-inc-player").innerHTML =
        fillPlayers(sel.value);
    };
  });

  const saveMatch = async (id) => {
    try {
      const hs = document.querySelector(`[data-vhs="${CSS.escape(id)}"]`).value;
      const as = document.querySelector(`[data-vas="${CSS.escape(id)}"]`).value;
      const pen =
        document.querySelector(`[data-vpen="${CSS.escape(id)}"]`)?.value ||
        null;
      const mObj = compMatches.find((x) => x.id === id);
      const rowsContainer = document.querySelector(
        `[data-vinc-rows="${CSS.escape(id)}"]`,
      );
      const events = rowsContainer
        ? [...rowsContainer.querySelectorAll(".v-inc-row")]
            .map((r) => {
              const rawPts = r.querySelector(".v-inc-p")?.value;
              const puntaje =
                rawPts !== undefined && String(rawPts).trim() !== ""
                  ? Number(rawPts)
                  : null;
              return {
                teamId: r.querySelector(".v-inc-team").value,
                jugadorId: r.querySelector(".v-inc-player").value,
                goles: Number(r.querySelector(".v-inc-g").value) || 0,
                asistencias: Number(r.querySelector(".v-inc-a").value) || 0,
                paradas: Number(r.querySelector(".v-inc-s").value) || 0,
                puntaje,
              };
            })
            .filter((e) => e.jugadorId)
        : mObj?.events || [];

      await recordMatchResult({
        matchId: id,
        homeScore: hs,
        awayScore: as,
        status: "PLAYED",
        winnerTeamId: pen,
        events,
        ligaConfig: state.ligaConfig,
      });
      showFeedback("Resultado guardado.");
    } catch (err) {
      showFeedback(err.message, true);
    }
  };

  document.querySelectorAll("[data-vsave]").forEach((b) => {
    b.onclick = () => saveMatch(b.dataset.vsave);
  });
  document.querySelectorAll("[data-vsave-inc]").forEach((b) => {
    b.onclick = () => saveMatch(b.dataset.vsaveInc);
  });
  document.querySelectorAll("[data-vwo]").forEach((b) => {
    b.onclick = async () => {
      try {
        const [id, w] = b.dataset.vwo.split("|");
        await recordMatchResult({
          matchId: id,
          status: "WALKOVER",
          walkoverWinner: w,
          ligaConfig: state.ligaConfig,
        });
        showFeedback("Walkover 3-0 registrado.");
      } catch (err) {
        showFeedback(err.message, true);
      }
    };
  });
  document.querySelectorAll("[data-vreset]").forEach((b) => {
    b.onclick = async () => {
      try {
        await recordMatchResult({
          matchId: b.dataset.vreset,
          status: "PENDING",
          ligaConfig: state.ligaConfig,
        });
        showFeedback("Partido anulado.");
      } catch (err) {
        showFeedback(err.message, true);
      }
    };
  });
}

// ---------- MERCADO ----------
const MARKET_FILTER_DEFAULTS = Object.freeze({
  "mk-search": "",
  "mk-div": "",
  "mk-pos": "",
  "mk-estado": "",
  "mk-rango": "",
  "mk-order": "value-desc",
});

const MARKET_PAGE_SIZE = 12;
let marketPage = 1;

function buildPageNumbers(current, total) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages = new Set([1, total, current - 1, current, current + 1]);
  const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) out.push("...");
    out.push(sorted[i]);
  }
  return out;
}

function renderMarketPagination(totalItems, totalPages, startIdx, endIdx) {
  const nav = document.getElementById("market-pagination");
  if (!nav) return;
  if (totalPages <= 1) {
    nav.hidden = true;
    nav.innerHTML = "";
    return;
  }
  nav.hidden = false;
  const nums = buildPageNumbers(marketPage, totalPages);
  nav.innerHTML = `
    <span class="mk-page-info">Mostrando ${startIdx + 1}–${endIdx} de ${totalItems}</span>
    <div class="mk-page-controls">
      <button type="button" class="mk-page-btn" data-mk-page="${marketPage - 1}" ${marketPage <= 1 ? "disabled" : ""}>← Anterior</button>
      ${nums
        .map((n) =>
          n === "..."
            ? '<span class="mk-page-ellipsis">…</span>'
            : `<button type="button" class="mk-page-btn${n === marketPage ? " is-active" : ""}" data-mk-page="${n}" ${n === marketPage ? 'aria-current="page"' : ""}>${n}</button>`,
        )
        .join("")}
      <button type="button" class="mk-page-btn" data-mk-page="${marketPage + 1}" ${marketPage >= totalPages ? "disabled" : ""}>Siguiente →</button>
    </div>`;
  nav.querySelectorAll("[data-mk-page]").forEach((btn) => {
    btn.onclick = () => {
      const next = Number(btn.dataset.mkPage);
      if (!Number.isFinite(next) || next < 1 || next > totalPages || next === marketPage) return;
      marketPage = next;
      renderMarketView();
      const target = document.getElementById("market-total-badge");
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    };
  });
}

function syncMarketFilterHighlights() {
  let activeCount = 0;
  for (const [id, defVal] of Object.entries(MARKET_FILTER_DEFAULTS)) {
    const el = document.getElementById(id);
    if (!el) continue;
    const current = id === "mk-search" ? el.value.trim() : el.value;
    const isActive = current !== defVal;
    if (isActive) activeCount++;
    const label = el.closest("label");
    if (label) label.classList.toggle("is-active", isActive);
  }
  const rail = document.querySelector("#view-mercado .market-rail");
  if (rail) rail.classList.toggle("has-active-filters", activeCount > 0);
  const countEl = document.getElementById("mk-active-count");
  if (countEl) {
    countEl.hidden = activeCount === 0;
    countEl.textContent =
      activeCount === 1 ? "1 activo" : `${activeCount} activos`;
  }
  const resetBtn = document.getElementById("mk-reset");
  if (resetBtn) resetBtn.hidden = activeCount === 0;
}

function renderMarketView() {
  const officialLeagues = state.competitions
    .filter((c) => c.esDivisionOficial)
    .sort((a, b) => Number(a.tier) - Number(b.tier));
  const divSel = document.getElementById("mk-div");
  const prevDiv = divSel.value;
  divSel.innerHTML =
    '<option value="">Todas</option>' +
    officialLeagues
      .map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`)
      .join("");
  divSel.value = officialLeagues.some((d) => d.id === prevDiv) ? prevDiv : "";

  const teamsMap = new Map(state.teams.map((t) => [t.id, t]));
  const enriched = state.jugadores.map((j) =>
    enrichPlayerForMarket(
      j,
      teamsMap,
      officialLeagues,
      state.ligaConfig,
      state.seasonId,
    ),
  );
  const list = filterMarketPlayers(enriched, {
    search: document.getElementById("mk-search").value,
    divisionId: divSel.value,
    position: document.getElementById("mk-pos").value,
    estado: document.getElementById("mk-estado").value,
    rango: document.getElementById("mk-rango").value,
    order: document.getElementById("mk-order").value,
  });
  syncMarketFilterHighlights();

  const totalItems = list.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / MARKET_PAGE_SIZE));
  if (marketPage > totalPages) marketPage = totalPages;
  if (marketPage < 1) marketPage = 1;
  const startIdx = (marketPage - 1) * MARKET_PAGE_SIZE;
  const pageItems = list.slice(startIdx, startIdx + MARKET_PAGE_SIZE);
  const endIdx = startIdx + pageItems.length;

  document.getElementById("market-total-badge").textContent =
    totalPages > 1
      ? `${startIdx + 1}–${endIdx} de ${totalItems} jugadores`
      : `${totalItems} ${totalItems === 1 ? "jugador" : "jugadores"}`;
  document.getElementById("market-players-grid").innerHTML =
    pageItems
      .map((p) => {
        const st = formatEstadoMeta(p.estado);
        const tier = getGrlTierMeta(p.grlCalculado ?? 50);
        return `
        <article class="market-card">
            <div class="market-card-head">
                <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                    ${safeUrl(p.teamLogo) ? `<img class="team-logo-mini" style="width:40px;height:40px;flex:0 0 auto;" src="${esc(safeUrl(p.teamLogo))}" alt="">` : `<span class="team-logo-mini" style="width:40px;height:40px;flex:0 0 auto;">${esc(p.teamName.slice(0, 2).toUpperCase())}</span>`}
                    <div style="min-width:0;">
                        <div class="meta-label" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(p.teamName)}</div>
                        <h4 style="margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(p.apodo || p.robloxUser)}</h4>
                    </div>
                </div>
                ${renderGrlGauge(tier.val, { size: 54, numSize: 18 })}
            </div>
            <div class="grl-meter-row ${tier.cls}">
                <div class="grl-meter-meta">
                    <span>Valoración <strong>${esc(tier.label)}</strong></span>
                    <span>Rend. ×${Number(p.rendimiento ?? 1).toFixed(2)}</span>
                </div>
                <div class="grl-meter-track">
                    <div class="grl-meter-fill" style="width:${tier.val}%;"></div>
                </div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;font-size:12px;">
                <span class="pill-badge" title="${esc(formatPosicionLabel(p.posicion))}">${esc(p.posicion)}</span>
                <span class="pill-badge rank-pill">${esc(formatRankLabel(p.rango))}${p.rangoVencido ? " · Vencido" : ""}</span>
                <span class="pill-badge ${esc(st.cls)}">${esc(st.label)}</span>
            </div>
            <div class="field-help">Discord: <strong>${esc(p.discordUser)}</strong> · Roblox: <strong>${esc(p.robloxUser)}</strong></div>
            <div class="market-stats-4">
                <div><strong>${p.stats.partidos}</strong><div class="field-help">PJ</div></div>
                <div><strong>${p.stats.goles}</strong><div class="field-help">Goles</div></div>
                <div><strong>${p.stats.asistencias}</strong><div class="field-help">Asist.</div></div>
                <div><strong>${p.stats.paradas}</strong><div class="field-help">Paradas</div></div>
            </div>
            <div class="field-help">Carrera total: ${p.careerStats.partidos} PJ · ${p.careerStats.goles}G · ${p.careerStats.asistencias}A · ${p.careerStats.paradas}P</div>
            <div style="display:flex;justify-content:space-between;align-items:end;border-top:1px solid var(--border-color);padding-top:8px;">
                <div><div class="meta-label">VALOR</div><div style="font-weight:900;color:var(--laliga-red);font-size:16px;">${eur(p.valorCalculado)}</div></div>
                <div style="text-align:right;"><div class="meta-label">CLÁUSULA</div><div style="font-weight:800;font-size:13px;">${eur(p.clausulaCalculada)}</div></div>
            </div>
        </article>`;
      })
      .join("") || "<p>No hay jugadores que coincidan con el filtro.</p>";
  renderMarketPagination(totalItems, totalPages, startIdx, endIdx);
}
["mk-search", "mk-div", "mk-pos", "mk-estado", "mk-rango", "mk-order"].forEach(
  (id) => {
    document.getElementById(id).addEventListener(
      id === "mk-search" ? "input" : "change",
      () => {
        marketPage = 1;
        renderMarketView();
      },
    );
  },
);
const mkResetBtn = document.getElementById("mk-reset");
if (mkResetBtn) {
  mkResetBtn.onclick = () => {
    for (const [id, defVal] of Object.entries(MARKET_FILTER_DEFAULTS)) {
      const el = document.getElementById(id);
      if (el) el.value = defVal;
    }
    marketPage = 1;
    renderMarketView();
  };
}

// ---------- PREMIOS / BALÓN DE ORO ----------
document.getElementById("btn-toggle-criterios").onclick = () => {
  state.showCriterios = !state.showCriterios;
  renderAwardsView();
};

document.querySelectorAll("#awards-tabs .premios-tab-btn").forEach((btn) => {
  btn.onclick = () => {
    state.awardTab = btn.dataset.award;
    document
      .querySelectorAll("#awards-tabs .premios-tab-btn")
      .forEach((b) => b.classList.toggle("active", b === btn));
    renderAwardsView();
  };
});

function renderAwardsView() {
  const topXCfg = Math.max(
    1,
    Math.round(Number(state.ligaConfig?.premiosTemporada?.topXMejorEquipo ?? 8)),
  );
  const metaInfo = {
    balon: {
      title: "Balón de Oro",
      sub: "Mejor jugador de la temporada (en vivo)",
      crit: "Suma GRL actual (0–100) + bonus en vivo por puesto en liga (1.º 100%, 2.º 65%, 3.º 40%, 4.º 20%) o ronda en copa (Campeón 100%, Final 65%, Semi 35%, Cuartos 15%) multiplicado por el peso de cada competición donde jugó.",
    },
    bota: {
      title: "Bota de Oro",
      sub: "Máximo goleador de la temporada",
      crit: "Ranking por goles oficiales anotados durante la temporada activa (desempate por asistencias).",
    },
    plata: {
      title: "Bota de Plata",
      sub: "Máximo asistidor de la temporada",
      crit: "Ranking por asistencias oficiales registradas en la temporada activa (desempate por goles).",
    },
    guante: {
      title: "Guante de Oro",
      sub: "Mejor arquero de la temporada (en vivo)",
      crit: "Solo participan arqueros (POR) con actividad en la temporada: suma GRL actual (0–100) + bonus en vivo por puesto en liga (1.º 100%, 2.º 65%, 3.º 40%, 4.º 20%) o ronda en copa (Campeón 100%, Final 65%, Semi 35%, Cuartos 15%) multiplicado por el peso de cada competición donde jugó (desempate por GRL y atajadas).",
    },
    equipo: {
      title: "Mejor Equipo",
      sub: `Promedio GRL Top ${topXCfg} + bonus en vivo`,
      crit: `Promedio de GRL de los mejores ${topXCfg} jugadores del club + bonus en vivo según su puesto actual o ronda alcanzada por el peso de cada competición.`,
    },
  }[state.awardTab];

  document.getElementById("award-card-title").textContent = metaInfo.title;
  document.getElementById("award-card-subtitle").textContent = metaInfo.sub;

  const critBox = document.getElementById("premios-criterios-box");
  critBox.hidden = !state.showCriterios;
  critBox.textContent = metaInfo.crit;

  const awards = computeSeasonAwards({
    seasonId: state.seasonId,
    jugadores: state.jugadores,
    teams: state.teams,
    competitions: state.competitions,
    matches: state.seasonMatches,
    statsByCompetition: state.statsByComp,
    ligaConfig: state.ligaConfig,
  });
  const list = awards[state.awardTab] || [];
  const valFn = {
    balon: (p) =>
      `${p.balonScore} pts (GRL ${p.grl}${p.bonus ? ` + ${p.bonus} comp.` : ""} · ${p.goles}G · ${p.asistencias}A)`,
    bota: (p) => `${p.goles} goles`,
    plata: (p) => `${p.asistencias} asistencias`,
    guante: (p) =>
      `${p.guanteScore} pts (GRL ${p.grl}${p.bonus ? ` + ${p.bonus} comp.` : ""} · ${p.paradas} paradas)`,
    equipo: (t) =>
      `${t.score} pts (GRL Top ${t.topCount}: ${t.avgGrl}${t.bonus ? ` + ${t.bonus} comp.` : ""})`,
  }[state.awardTab];

  const leaderEl = document.getElementById("awards-leader");
  const listEl = document.getElementById("awards-list");

  if (!list.length) {
    leaderEl.innerHTML = "";
    listEl.innerHTML =
      '<p style="color:#c7b88d;text-align:center;">Aún no hay estadísticas oficiales registradas en esta temporada.</p>';
    return;
  }

  const logoHtml = (item) => {
    const url = safeUrl(item.teamLogo || item.logoUrl);
    return url
      ? `<img style="width:20px;height:20px;border-radius:50%;object-fit:contain;background:#111;" src="${esc(url)}" alt="">`
      : "";
  };

  const first = list[0];
  leaderEl.innerHTML = `
        <div class="premios-leader-card">
            <div style="display:flex;align-items:center;gap:12px;">
                <strong style="font-size:22px;color:#fbbf24;">#1</strong>
                <div>
                    <strong style="font-size:18px;color:#fff;">${esc(first.name)}</strong>
                    ${first.teamName ? `<div style="display:flex;align-items:center;gap:6px;font-size:12px;color:#d6c79c;margin-top:2px;">${logoHtml(first)}<span>${esc(first.teamName)}</span></div>` : ""}
                </div>
            </div>
            <strong style="font-size:17px;color:#fbbf24;">${esc(valFn(first))}</strong>
        </div>`;

  listEl.innerHTML = list
    .slice(1)
    .map(
      (item, i) => `
        <div class="premios-row">
            <div style="display:flex;align-items:center;gap:12px;">
                <strong style="color:#d6b75c;min-width:28px;">#${i + 2}</strong>
                <div>
                    <strong>${esc(item.name)}</strong>
                    ${item.teamName ? `<div style="display:flex;align-items:center;gap:6px;font-size:12px;color:#c7b88d;margin-top:2px;">${logoHtml(item)}<span>${esc(item.teamName)}</span></div>` : ""}
                </div>
            </div>
            <strong style="color:#f4d18b;">${esc(valFn(item))}</strong>
        </div>`,
    )
    .join("");
}

// ---------- NOTICIAS ----------
document.querySelectorAll("#news-filters button").forEach((btn) => {
  btn.onclick = () => {
    state.newsFilter = btn.dataset.nfilter;
    document
      .querySelectorAll("#news-filters button")
      .forEach((b) => b.classList.toggle("active", b === btn));
    renderNewsView();
  };
});

document.getElementById("btn-upload-news-img").onclick = async () => {
  try {
    const url = await uploadImageToCloudinary(
      document.getElementById("n-file").files[0],
      { subfolder: "noticias" },
    );
    document.getElementById("n-img").value = url;
    showFeedback("Imagen de noticia subida.");
  } catch (err) {
    showFeedback(err.message, true);
  }
};

document.getElementById("news-admin-form").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await saveNoticia({
      type: document.getElementById("n-type").value,
      title: document.getElementById("n-title").value,
      body: document.getElementById("n-body").value,
      imageUrl: document.getElementById("n-img").value,
      pinned: document.getElementById("n-pin").checked,
    });
    e.target.reset();
    showFeedback("Noticia publicada.");
  } catch (err) {
    showFeedback(err.message, true);
  }
};

function renderNewsView() {
  const filtered = state.noticias.filter(
    (n) => state.newsFilter === "todas" || n.type === state.newsFilter,
  );
  document.getElementById("news-feed").innerHTML =
    filtered
      .map((n, idx) => {
        const img = safeUrl(n.imageUrl);
        const featured = idx === 0 && Boolean(img);
        return `
            <article class="news-article-card ${featured ? "featured" : ""}">
                ${img ? `<img src="${esc(img)}" alt="">` : ""}
                <div style="padding:18px;display:flex;flex-direction:column;gap:10px;">
                    <div style="display:flex;justify-content:space-between;align-items:center;">
                        <span class="pill-badge">${n.type === "aviso" ? "AVISO" : "NOTICIA"}${n.pinned ? " · Destacada" : ""}</span>
                        ${state.auth.canEditMatches ? `<button class="btn sec sm" data-del-news="${esc(n.id)}">Eliminar</button>` : ""}
                    </div>
                    <h3>${esc(n.title)}</h3>
                    <p style="white-space:pre-wrap;color:var(--text-muted);font-size:13px;">${esc(n.body)}</p>
                </div>
            </article>`;
      })
      .join("") || "<p>Sin publicaciones disponibles.</p>";

  document.querySelectorAll("[data-del-news]").forEach((b) => {
    b.onclick = async () => {
      try {
        await deleteNoticia(b.dataset.delNews);
      } catch (e) {
        showFeedback(e.message, true);
      }
    };
  });
}

// ---------- AMISTOSOS (PÚBLICO SOLO CONSULTA / MARCADOR) ----------
document.querySelectorAll("#amis-filters button").forEach((btn) => {
  btn.onclick = () => {
    state.amisFilter = btn.dataset.afilter;
    document
      .querySelectorAll("#amis-filters button")
      .forEach((b) => b.classList.toggle("active", b === btn));
    renderAmistososView();
  };
});

function isFriendlyAccepted(a) {
  const st = String(a?.status || "").toUpperCase();
  const unacceptedStatuses = new Set([
    "REJECTED",
    "RECHAZADO",
    "DECLINED",
    "DECLINADO",
    "CANCELLED",
    "CANCELED",
    "CANCELADO",
    "EXPIRED",
    "EXPIRADO",
    "PROPOSED",
    "PROPUESTO",
    "REQUESTED",
    "SOLICITADO",
    "WAITING",
    "PENDIENTE_ACEPTACION",
    "NO_ACEPTADO",
  ]);
  if (unacceptedStatuses.has(st)) return false;
  if (a?.aceptado === false || a?.accepted === false) return false;
  return st === "PENDING" || st === "ACCEPTED" || st === "PLAYED";
}

function renderAmistososView() {
  const teamsMap = new Map(state.teams.map((t) => [t.id, t]));
  const filtered = state.amistosos.filter((a) => {
    const st = String(a.status || "").toUpperCase();
    if (state.amisFilter === "PLAYED") return st === "PLAYED";
    if (state.amisFilter === "PENDING")
      return isFriendlyAccepted(a) && (st === "PENDING" || st === "ACCEPTED");
    return isFriendlyAccepted(a);
  });

  const friendlyPrize = Math.max(
    0,
    Math.round(Number(state.ligaConfig?.partidos?.premioAmistoso) || 0),
  );
  const crestBgHtml = (team, name, side) => {
    const logo = safeUrl(team?.logoUrl);
    if (logo) {
      return `<div class="fixture-crest-bg ${side}"><img src="${esc(logo)}" alt=""></div>`;
    }
    return `<div class="fixture-crest-bg ${side}"><span class="fixture-crest-bg-mono">${esc(String(name || "FC").slice(0, 2).toUpperCase())}</span></div>`;
  };
  const miniLogoHtml = (team, name) => {
    const logo = safeUrl(team?.logoUrl);
    return logo
      ? `<img class="team-logo-mini" src="${esc(logo)}" alt="">`
      : `<span class="team-logo-mini">${esc(String(name || "FC").slice(0, 2).toUpperCase())}</span>`;
  };

  document.getElementById("amistosos-list").innerHTML =
    filtered
      .map((a) => {
        const hT = teamsMap.get(a.homeTeamId);
        const aT = teamsMap.get(a.awayTeamId);
        const h = hT?.name || a.homeTeamId;
        const v = aT?.name || a.awayTeamId;
        const statusCls =
          a.status === "PLAYED" ? "status-played" : "status-pending";
        const prizeTag =
          a.status === "PLAYED" && (friendlyPrize > 0 || a.premioPagado)
            ? `<div class="field-help">${a.premioPagado ? `Premio pagado: ${eur(a.premioMonto)}` : `Premio pendiente: ${eur(friendlyPrize)}`}</div>`
            : "";
        return `
            <div class="match-card amistoso-card">
                ${crestBgHtml(hT, h, "home")}
                ${crestBgHtml(aT, v, "away")}
                <div class="match-main-row amistoso-row">
                    <div class="match-team home">
                        <span>${esc(h)}</span>
                        ${miniLogoHtml(hT, h)}
                    </div>
                    <div class="match-center">
                        <span class="pill-badge ${statusCls}">AMISTOSO · ${esc(a.status)}</span>
                        <div style="display:flex;gap:6px;align-items:center;">
                            <input class="score-input" type="number" min="0" data-ahs="${esc(a.id)}" value="${a.homeScore ?? ""}" ${!state.auth.canEditMatches ? "disabled" : ""}>
                            <strong>:</strong>
                            <input class="score-input" type="number" min="0" data-aas="${esc(a.id)}" value="${a.awayScore ?? ""}" ${!state.auth.canEditMatches ? "disabled" : ""}>
                        </div>
                        ${prizeTag}
                        ${state.auth.canEditMatches ? `<button class="btn sm" data-asave="${esc(a.id)}">Guardar marcador</button>` : ""}
                    </div>
                    <div class="match-team">
                        ${miniLogoHtml(aT, v)}
                        <span>${esc(v)}</span>
                    </div>
                </div>
            </div>`;
      })
      .join("") || "<p>No hay amistosos en esta categoría.</p>";

  document.querySelectorAll("[data-asave]").forEach((b) => {
    b.onclick = async () => {
      try {
        const id = b.dataset.asave;
        await saveAmistosoScore({
          id,
          homeScore: document.querySelector(`[data-ahs="${CSS.escape(id)}"]`)
            .value,
          awayScore: document.querySelector(`[data-aas="${CSS.escape(id)}"]`)
            .value,
          ligaConfig: state.ligaConfig,
        });
        showFeedback("Amistoso actualizado.");
      } catch (e) {
        showFeedback(e.message, true);
      }
    };
  });
}

// ---------- PANEL ADMIN UNIFICADO ----------
function syncAdminTabAccess() {
  const adminOnlyTabs = new Set(["config", "backup"]);
  if (!state.auth.isAdmin && adminOnlyTabs.has(state.adminTab)) {
    state.adminTab = "clubs";
  }
  document.querySelectorAll("#admin-subtabs .tab-btn").forEach((b) => {
    const tab = b.dataset.atab;
    const isRestricted = adminOnlyTabs.has(tab);
    b.hidden = isRestricted && !state.auth.isAdmin;
    b.classList.toggle("active", tab === state.adminTab);
  });
  [
    "clubs",
    "competitions",
    "rules",
    "amistosos",
    "economy",
    "config",
    "backup",
  ].forEach((t) => {
    const panel = document.getElementById(`atab-${t}`);
    if (panel) panel.hidden = t !== state.adminTab;
  });
}

document.querySelectorAll("#admin-subtabs .tab-btn").forEach((btn) => {
  btn.onclick = () => {
    const target = btn.dataset.atab;
    if ((target === "config" || target === "backup") && !state.auth.isAdmin) {
      return;
    }
    state.adminTab = target;
    syncAdminTabAccess();
    renderAdminView();
    refreshVisualPlugins();
  };
});

function renderAdminView() {
  if (!state.auth.canEditMatches) return;
  const isAdmin = state.auth.isAdmin;
  syncAdminTabAccess();
  const teamsMap = new Map(state.teams.map((t) => [t.id, t]));
  const jugMap = new Map(state.jugadores.map((j) => [j.discordId, j]));
  const freePlayers = state.jugadores.filter((j) => !j.teamId);

  // 1. CLUBES
  if (state.adminTab === "clubs") {
    const editingTeam = state.editingTeamId
      ? teamsMap.get(state.editingTeamId)
      : null;
    const freeOpts =
      '<option value="">-- Jugador libre --</option>' +
      freePlayers
        .map(
          (j) =>
            `<option value="${esc(j.discordId)}">${esc(j.apodo || j.robloxUser)} (${esc(j.posicion)} · ${esc(formatRankLabel(j.rango))})</option>`,
        )
        .join("");

    document.getElementById("atab-clubs").innerHTML = `
            <h3>${editingTeam ? `Editando Club: ${esc(editingTeam.name)}` : "Gestión de Clubes"}</h3>
            <p class="field-help" style="margin:4px 0 12px;">Crea clubes independientes, configura su límite de plantilla y asigna o libera jugadores.</p>
            <div class="comp-form-stack">
                <details class="comp-guide">
                    <summary><span>¿Primera vez gestionando clubes? Ver mini-guía rápida</span><span style="font-size:11px;font-weight:700;">Mostrar / ocultar ▾</span></summary>
                    <ol class="comp-guide-steps">
                        <li><strong>Crear club:</strong> completa el nombre, el mínimo/máximo de jugadores y el <em>Discord Role ID</em> (si quieres sincronizarlo con el bot).</li>
                        <li><strong>Escudo opcional:</strong> puedes pegar una URL directa o subir una imagen a Cloudinary usando el botón <em>Subir imagen</em>.</li>
                        <li><strong>Gestionar plantillas:</strong> abajo, en cada tarjeta de club, elige un jugador libre del desplegable y pulsa <em>Asignar jugador</em>, o pulsa la <code>×</code> junto a su nombre para liberarlo.</li>
                    </ol>
                </details>

                <form id="adm-team-form" class="comp-form-stack" style="margin-bottom:0;">
                    <div class="comp-form-section">
                        <div class="comp-form-section-head">
                            <div>
                                <div class="comp-form-step">Paso 1</div>
                                <h4>${editingTeam ? "Editar datos del club" : "Datos del club"}</h4>
                            </div>
                            <span class="field-help">Identidad, rol en Discord y cupo de plantilla</span>
                        </div>
                        <div class="form-grid-2">
                            <label>Nombre del club <input id="adm-t-name" value="${esc(editingTeam?.name || "")}" placeholder="Ej. Real Madrid CF" required></label>
                            <label>Discord Role ID <input id="adm-t-role" value="${esc(editingTeam?.discordRoleId || "")}" placeholder="ID del rol en Discord"><span class="field-help">Vincula el rol del club con el bot.</span></label>
                            <label>Mínimo de jugadores <input id="adm-t-min" type="number" min="1" value="${editingTeam?.minJugadores ?? 8}"><span class="field-help">Referencia mínima recomendada para competir.</span></label>
                            <label>Máximo de jugadores <input id="adm-t-max" type="number" min="1" value="${editingTeam?.maxJugadores ?? 12}"><span class="field-help">Tope estricto al fichar o asignar jugadores.</span></label>
                            <label>Color primario <input id="adm-t-color" type="color" value="${esc(editingTeam?.primaryColor || "#ff4b44")}"></label>
                        </div>
                    </div>

                    <div class="comp-form-section">
                        <div class="comp-form-section-head">
                            <div>
                                <div class="comp-form-step">Paso 2 · Opcional</div>
                                <h4>Escudo del club</h4>
                            </div>
                            <span class="field-help">Pega una URL o sube una imagen</span>
                        </div>
                        <div class="comp-media-row">
                            <label>URL Escudo <input id="adm-t-logo" value="${esc(editingTeam?.logoUrl || "")}" placeholder="https://..."></label>
                            <label>Archivo de imagen <input id="adm-t-file" type="file" accept="image/*"></label>
                            <button type="button" id="adm-t-up" class="btn sec sm">Subir imagen</button>
                        </div>
                    </div>

                    <div class="comp-form-actions">
                        <button type="submit" class="btn">${editingTeam ? "Guardar cambios" : "Crear club"}</button>
                        ${editingTeam ? '<button type="button" id="adm-t-cancel" class="btn sec">Cancelar</button>' : ""}
                    </div>
                </form>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Directorio</div>
                            <h4>Clubes registrados (${state.teams.length})</h4>
                        </div>
                        <span class="field-help">Edita datos o administra las plantillas</span>
                    </div>
                    <div style="display:grid;gap:10px;">
                        ${
                          state.teams
                            .map(
                              (t) => `
                            <div class="admin-item-card">
                                <div class="admin-item-row">
                                    <div>
                                        <strong>${esc(t.name)}</strong>
                                        <div class="field-help">Plantilla: ${(t.playerIds || []).length}/${t.maxJugadores ?? 12} · Partidos: ${(t.matchIds || []).length} · Rol: ${esc(t.discordRoleId || "—")}</div>
                                    </div>
                                    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                                        <span class="${Number(t.presupuesto) < 0 ? "debt-text" : "ok-text"}">${eur(t.presupuesto)}</span>
                                        <button class="btn sec sm" data-adm-edit-team="${esc(t.id)}">Editar</button>
                                        ${isAdmin ? `<button class="btn sec sm" data-adm-del-team="${esc(t.id)}">Eliminar</button>` : ""}
                                    </div>
                                </div>
                                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                    ${(t.playerIds || []).map((pid) => `<span class="pill-badge">${esc(jugMap.get(pid)?.apodo || pid)} <button style="border:0;background:none;color:inherit;cursor:pointer;" data-adm-rem-p="${esc(t.id)}|${esc(pid)}">×</button></span>`).join("")}
                                </div>
                                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                                    <select data-adm-sel-p="${esc(t.id)}" style="flex:1;min-width:180px;">${freeOpts}</select>
                                    <button class="btn sec sm" data-adm-add-p="${esc(t.id)}">Asignar jugador</button>
                                </div>
                            </div>`,
                            )
                            .join("") ||
                          '<p class="field-help">Aún no hay clubes creados.</p>'
                        }
                    </div>
                </div>
            </div>`;

    document.getElementById("adm-t-up").onclick = async () => {
      try {
        document.getElementById("adm-t-logo").value =
          await uploadImageToCloudinary(
            document.getElementById("adm-t-file").files[0],
            { subfolder: "escudos" },
          );
        showFeedback("Escudo subido.");
      } catch (e) {
        showFeedback(e.message, true);
      }
    };
    if (editingTeam)
      document.getElementById("adm-t-cancel").onclick = () => {
        state.editingTeamId = null;
        renderAdminView();
      };
    document.getElementById("adm-team-form").onsubmit = async (e) => {
      e.preventDefault();
      try {
        const payload = {
          name: document.getElementById("adm-t-name").value,
          discordRoleId: document.getElementById("adm-t-role").value,
          primaryColor: document.getElementById("adm-t-color").value,
          logoUrl: document.getElementById("adm-t-logo").value,
          minJugadores: Number(document.getElementById("adm-t-min").value),
          maxJugadores: Number(document.getElementById("adm-t-max").value),
        };
        if (state.editingTeamId) {
          await updateTeam(state.editingTeamId, payload);
          state.editingTeamId = null;
          showFeedback("Club actualizado.");
        } else {
          await createTeam(payload);
          showFeedback("Club creado.");
        }
      } catch (err) {
        showFeedback(err.message, true);
      }
    };
    document.querySelectorAll("[data-adm-edit-team]").forEach((b) => {
      b.onclick = () => {
        state.editingTeamId = b.dataset.admEditTeam;
        renderAdminView();
      };
    });
    if (isAdmin) {
      document.querySelectorAll("[data-adm-del-team]").forEach((b) => {
        b.onclick = async () => {
          try {
            await deleteTeam(b.dataset.admDelTeam);
            showFeedback("Club eliminado.");
          } catch (e) {
            showFeedback(e.message, true);
          }
        };
      });
    }
    document.querySelectorAll("[data-adm-add-p]").forEach((b) => {
      b.onclick = async () => {
        try {
          const tid = b.dataset.admAddP;
          await assignPlayerToTeam({
            teamId: tid,
            discordId: document.querySelector(
              `[data-adm-sel-p="${CSS.escape(tid)}"]`,
            ).value,
          });
          showFeedback("Jugador asignado.");
        } catch (e) {
          showFeedback(e.message, true);
        }
      };
    });
    document.querySelectorAll("[data-adm-rem-p]").forEach((b) => {
      b.onclick = async () => {
        try {
          const [tid, pid] = b.dataset.admRemP.split("|");
          await removePlayerFromTeam({ teamId: tid, discordId: pid });
          showFeedback("Jugador liberado.");
        } catch (e) {
          showFeedback(e.message, true);
        }
      };
    });
  }

  // 2. LIGAS, DIVISIONES Y TORNEOS (UNIFICADO)
  if (state.adminTab === "competitions") {
    const compMap = new Map(state.competitions.map((c) => [c.id, c]));
    const editingComp = state.editingCompId
      ? compMap.get(state.editingCompId)
      : null;
    const tv = editingComp?.themeVars || {};
    const pr = editingComp?.premios || {};
    const retPctDefault =
      state.ligaConfig?.economia?.retencionRendimientoTemporadaPct ?? 50;
    const warnings = validateOfficialPyramidWarnings(state.competitions);

    document.getElementById("atab-competitions").innerHTML = `
            <div class="comp-form-section" style="margin-bottom:18px;">
                <div class="comp-form-section-head">
                    <div>
                        <div class="comp-form-step">Temporada activa</div>
                        <h4>Gestión de Temporada</h4>
                    </div>
                    <span class="field-help">Crea una nueva o elimina la actual</span>
                </div>
                <p class="field-help" style="margin:0;">Al iniciar una nueva temporada, las estadísticas vuelven a 0 y cada jugador conserva el % configurado de su rendimiento respecto al valor base.</p>
                <div class="form-grid-2">
                    <label>Nueva temporada <input id="adm-s-name" placeholder="Ej. Temporada 2"></label>
                    <label>Retención de rendimiento (%) <input id="adm-s-ret" type="number" min="0" max="100" value="${retPctDefault}"></label>
                </div>
                <div class="comp-form-actions">
                    <button type="button" id="adm-s-add" class="btn">Iniciar nueva temporada (con transición)</button>
                    ${isAdmin ? '<button type="button" id="adm-s-del" class="btn sec" style="color:#dc2626;border-color:#fca5a5;">Eliminar temporada actual</button>' : ""}
                </div>
            </div>
            ${warnings.length ? `<div class="admin-item-card debt-text" style="margin-bottom:14px;">${warnings.map(esc).join("<br>")}</div>` : ""}
            <h3>${editingComp ? `Editando: ${esc(editingComp.name)}` : "Crear Liga, División Oficial o Torneo"}</h3>
            <p class="field-help" style="margin:4px 0 12px;">Marca "Es División Oficial" si forma parte de la pirámide de ascensos/descensos.</p>
            <form id="adm-comp-form" class="comp-form-stack">
                <details class="comp-guide">
                    <summary><span>¿Primera vez creando una competición? Ver mini-guía rápida</span><span style="font-size:11px;font-weight:700;">Mostrar / ocultar ▾</span></summary>
                    <ol class="comp-guide-steps">
                        <li><strong>Para una Liga / División:</strong> elige Tipo <em>Liga</em>, Formato <em>Round Robin</em>, cupo <strong>par</strong> (ej. 8 o 12) y activa <em>Es División Oficial</em> para habilitar Tier, ascensos y descensos.</li>
                        <li><strong>Para una Copa / Torneo:</strong> elige Tipo <em>Copa</em>, Formato <em>Eliminación Directa</em> (o <em>Grupos + Eliminación</em>) y un cupo potencia de 2 (4, 8, 16 o 32).</li>
                        <li><strong>Premios y estética:</strong> define cuánto gana el campeón y el factor (ej. <code>0.6</code> = cada puesto cobra el 60% del anterior). Solo si eliges tema <em>Custom Cup</em> aparecerán los selectores de color.</li>
                        <li><strong>Último paso (abajo):</strong> después de crearla, inscribe los clubes en su tarjeta (o importa clasificados) y pulsa <strong>Generar Fixture</strong>.</li>
                    </ol>
                </details>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Paso 1</div>
                            <h4>Datos básicos</h4>
                        </div>
                        <span class="field-help">Nombre, tipo de torneo y cantidad de clubes</span>
                    </div>
                    <div class="form-grid-2">
                        <label>Nombre <input id="ac-name" value="${esc(editingComp?.name || "")}" placeholder="Ej. Primera División o Copa de Oro" required></label>
                        <label>Tipo <select id="ac-type"><option value="LEAGUE" ${editingComp?.type === "LEAGUE" ? "selected" : ""}>Liga</option><option value="CUP" ${editingComp?.type === "CUP" ? "selected" : ""}>Copa</option></select></label>
                        <label>Formato <select id="ac-format"><option value="ROUND_ROBIN" ${editingComp?.format === "ROUND_ROBIN" ? "selected" : ""}>Round Robin (todos contra todos)</option><option value="KNOCKOUT" ${editingComp?.format === "KNOCKOUT" ? "selected" : ""}>Eliminación Directa (llaves)</option><option value="GROUP_AND_KNOCKOUT" ${editingComp?.format === "GROUP_AND_KNOCKOUT" ? "selected" : ""}>Grupos + Eliminación</option></select></label>
                        <label>Cupos máximos <input id="ac-max" type="number" min="2" value="${editingComp?.maxParticipants ?? 8}"><span class="field-help">Par >= 2 en ligas; 4, 8, 16 o 32 en copas.</span></label>
                    </div>
                    <div class="comp-check-row">
                        <label class="comp-check-pill"><input id="ac-oficial" type="checkbox" ${editingComp?.esDivisionOficial ? "checked" : ""}> Es División Oficial (ascensos/descensos)</label>
                        <label class="comp-check-pill"><input id="ac-double" type="checkbox" ${editingComp?.isDoubleRound ? "checked" : ""}> Ida y vuelta (doble vuelta)</label>
                    </div>
                </div>

                <div class="comp-form-section" id="ac-sec-pyramid" ${editingComp?.esDivisionOficial ? "" : "hidden"}>
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Paso 2</div>
                            <h4>Pirámide de divisiones</h4>
                        </div>
                        <span class="field-help">Tier 1 = Primera, Tier 2 = Segunda, etc.</span>
                    </div>
                    <div class="form-grid-2" style="grid-template-columns:repeat(3,minmax(0,1fr));">
                        <label>Tier <input id="ac-tier" type="number" min="1" value="${editingComp?.tier ?? 1}"></label>
                        <label>Ascensos <input id="ac-asc" type="number" min="0" value="${editingComp?.ascensos ?? 0}"></label>
                        <label>Descensos <input id="ac-desc" type="number" min="0" value="${editingComp?.descensos ?? 0}"></label>
                    </div>
                </div>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Paso 3</div>
                            <h4>Premios y economía (€)</h4>
                        </div>
                        <span class="field-help">Se calcula automáticamente el reparto completo</span>
                    </div>
                    <div class="form-grid-2">
                        <label>Bono por inscribirse (€) <input id="ac-ing" type="number" min="0" value="${pr.porIngreso ?? 20000000}"><span class="field-help">Se suma al entrar un club y se resta si sale.</span></label>
                        <label>Premio máximo Campeón (€) <input id="ac-prize" type="number" min="0" value="${pr.maxCampeon ?? 50000000}"><span class="field-help">Base para calcular los demás puestos/rondas.</span></label>
                        <label>Factor de reparto (0–1) <input id="ac-fac" type="number" step="0.05" min="0" max="1" value="${pr.factorControl ?? 0.6}"><span class="field-help">Ej. 0.6 = cada puesto/ronda cobra 60% del anterior.</span></label>
                        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                            <label>Por Victoria (€) <input id="ac-win" type="number" min="0" value="${pr.victoria ?? 2000000}"></label>
                            <label>Por Empate (€) <input id="ac-draw" type="number" min="0" value="${pr.empate ?? 1000000}"></label>
                        </div>
                        <label>Peso en Premios (0–10) <input id="ac-peso" type="number" step="0.5" min="0" max="20" value="${editingComp?.pesoPremios ?? suggestCompetitionAwardWeight({ type: editingComp?.type || "LEAGUE", themeSlug: editingComp?.themeSlug || "laliga", esDivisionOficial: Boolean(editingComp?.esDivisionOficial), tier: editingComp?.tier ?? 1 })}"><span class="field-help">Sugerido: Champions 7 · Liga T1 5 · Europa 4 · Liga T2 / Copa 3 · Liga T3 2. Afecta Balón de Oro y Mejor Equipo en vivo.</span></label>
                    </div>
                    <div id="adm-prize-preview" class="comp-prize-box"></div>
                </div>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Paso 4 · Opcional</div>
                            <h4>Apariencia, logo y música</h4>
                        </div>
                        <span class="field-help">Puedes dejar los campos multimedia vacíos</span>
                    </div>
                    <label>Tema visual <select id="ac-theme"><option value="laliga" ${editingComp?.themeSlug === "laliga" ? "selected" : ""}>LaLiga (claro oficial)</option><option value="champions" ${editingComp?.themeSlug === "champions" ? "selected" : ""}>Champions League</option><option value="europa" ${editingComp?.themeSlug === "europa" ? "selected" : ""}>Europa League</option><option value="custom-cup" ${editingComp?.themeSlug === "custom-cup" ? "selected" : ""}>Custom Cup (colores y multimedia personalizados)</option></select><span class="field-help">Los temas LaLiga, Champions y Europa ya traen estilo predefinido. Elige <em>Custom Cup</em> para personalizar colores, logo, fondo y música.</span></label>
                    <div id="ac-custom-settings" class="comp-custom-settings" ${editingComp?.themeSlug === "custom-cup" ? "" : "hidden"}>
                        <div class="form-grid-2" style="grid-template-columns:repeat(3,minmax(0,1fr));">
                            <label>Fondo principal <input id="ac-pbg" type="color" value="${esc(tv.primaryBg || "#141824")}"></label>
                            <label>Color acento <input id="ac-acc" type="color" value="${esc(tv.accentColor || "#ff4b44")}"></label>
                            <label>Color borde <input id="ac-brd" type="color" value="${esc(tv.cardBorder || "#334155")}"></label>
                        </div>
                        <details>
                            <summary style="cursor:pointer;font-size:12px;font-weight:800;color:var(--text-muted);padding:4px 0;">Subir o pegar URLs de logo, fondo y música ▾</summary>
                            <div style="display:grid;gap:10px;margin-top:8px;">
                                <div class="comp-media-row">
                                    <label>URL Logo <input id="ac-logo" value="${esc(tv.logoUrl || "")}" placeholder="https://..."></label>
                                    <label>Archivo logo <input id="ac-logo-file" type="file" accept="image/*"></label>
                                    <button type="button" id="ac-up-logo" class="btn sec sm">Subir logo</button>
                                </div>
                                <div class="comp-media-row">
                                    <label>URL Fondo banner <input id="ac-bg" value="${esc(tv.bannerBgUrl || "")}" placeholder="https://..."></label>
                                    <label>Archivo fondo <input id="ac-bg-file" type="file" accept="image/*"></label>
                                    <button type="button" id="ac-up-bg" class="btn sec sm">Subir fondo</button>
                                </div>
                                <div class="comp-media-row">
                                    <label>URL Música (.mp3) <input id="ac-audio" value="${esc(tv.audioUrl || "")}" placeholder="https://..."></label>
                                    <label>Archivo audio <input id="ac-audio-file" type="file" accept="audio/*"></label>
                                    <button type="button" id="ac-up-audio" class="btn sec sm">Subir audio</button>
                                </div>
                            </div>
                        </details>
                    </div>
                </div>

                <div class="comp-form-actions">
                    <button type="submit" class="btn">${editingComp ? "Guardar cambios" : "Crear competición"}</button>
                    ${editingComp ? '<button type="button" id="ac-cancel" class="btn sec">Cancelar edición</button>' : ""}
                </div>
            </form>
            <div style="display:grid;gap:10px;">
                ${state.competitions
                  .map((c) => {
                    const parts = c.participantTeamIds || [];
                    const avail = state.teams.filter(
                      (t) => !parts.includes(t.id),
                    );
                    const isConfirmingDel = state.confirmDeleteCompId === c.id;
                    const cActiveMd = Math.max(1, Number(c.currentMatchday) || 1);
                    const cIsKo = c.format === "KNOCKOUT";
                    const cUnit = cIsKo ? "R" : "J";
                    const cHasNext = state.seasonMatches.some(
                      (m) =>
                        m.competitionId === c.id &&
                        (Number(m.matchday) || 1) === cActiveMd + 1,
                    );
                    return `<div class="admin-item-card">
                        <div class="admin-item-row">
                            <div>
                                <strong>${esc(c.name)}</strong> ${c.esDivisionOficial ? `<span class="pill-badge">División Tier ${c.tier}</span>` : ""}
                                <div class="field-help">${parts.length}/${c.maxParticipants || "—"} clubes · Activa: ${cUnit}${cActiveMd} · Ingreso: ${eur(c.premios?.porIngreso)} · Peso premios: ${c.pesoPremios ?? suggestCompetitionAwardWeight(c)} · Tema: ${esc(c.themeSlug)}</div>
                            </div>
                            <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                <button class="btn sec sm" data-ac-edit="${esc(c.id)}">Editar</button>
                                <button class="btn sec sm" data-ac-import="${esc(c.id)}">Importar clasificados</button>
                                <button class="btn sm" data-ac-gen="${esc(c.id)}">Generar Fixture</button>
                                ${c.fixtureGenerated ? `<button class="btn sec sm" data-ac-adv="${esc(c.id)}" ${!cHasNext ? "disabled" : ""} title="Desbloquear la siguiente ${cIsKo ? "ronda" : "jornada"}">${cHasNext ? `Avanzar a ${cUnit}${cActiveMd + 1} →` : `Última (${cUnit}${cActiveMd})`}</button>` : ""}
                                ${isAdmin ? `<button class="btn sec sm" style="color:#dc2626;border-color:rgba(220,38,38,0.28);" data-ac-del="${esc(c.id)}">Eliminar</button>` : ""}
                            </div>
                        </div>
                        ${
                          isAdmin && isConfirmingDel
                            ? `<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:12px;display:grid;gap:8px;">
                                <div style="font-size:12px;color:#991b1b;">
                                    <strong>¿Seguro que quieres eliminar "${esc(c.name)}"?</strong>
                                    Se borrarán sus partidos, tabla de posiciones y reglas de clasificación vinculadas (los clubes, jugadores y movimientos previos se conservan).
                                </div>
                                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                                    <input type="text" data-ac-del-input="${esc(c.id)}" placeholder="Escribe exactamente: ${esc(c.name)}" style="flex:1;min-width:200px;border-color:#fca5a5;">
                                    <button type="button" class="btn sm" style="background:#dc2626;" data-ac-del-confirm="${esc(c.id)}">Confirmar borrado</button>
                                    <button type="button" class="btn sec sm" data-ac-del-cancel>Cancelar</button>
                                </div>
                            </div>`
                            : ""
                        }
                        <div style="display:flex;gap:6px;flex-wrap:wrap;">
                            ${parts.map((tid) => `<span class="pill-badge">${esc(teamsMap.get(tid)?.name || tid)} <button style="border:0;background:none;color:inherit;cursor:pointer;" data-ac-rem="${esc(c.id)}|${esc(tid)}">×</button></span>`).join("")}
                        </div>
                        <div style="display:flex;gap:8px;flex-wrap:wrap;">
                            <select data-ac-sel="${esc(c.id)}" style="flex:1;min-width:180px;">${avail.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")}</select>
                            <button class="btn sec sm" data-ac-add="${esc(c.id)}">Inscribir club</button>
                        </div>
                    </div>`;
                  })
                  .join("")}
            </div>`;

    document.getElementById("adm-s-add").onclick = async () => {
      try {
        const name = document.getElementById("adm-s-name").value.trim();
        const retPct = Number(document.getElementById("adm-s-ret").value);
        if (
          !confirm(
            `¿Crear "${name}" aplicando ${retPct}% de retención sobre el rendimiento actual?`,
          )
        )
          return;
        const res = await startNewSeasonWithTransition({
          name,
          retentionPct: retPct,
          ligaConfig: state.ligaConfig,
        });
        selectSeason(res.newSeasonId);
        showFeedback(
          `Temporada "${name}" iniciada (${res.adjustedPlayers} jugadores ajustados).`,
        );
      } catch (e) {
        showFeedback(e.message, true);
      }
    };

    const admSDelBtn = document.getElementById("adm-s-del");
    if (admSDelBtn && isAdmin) {
      admSDelBtn.onclick = async () => {
        try {
          const cur = state.seasons.find((s) => s.id === state.seasonId);
          if (!cur) throw new Error("No hay temporada seleccionada.");
          const typed = prompt(
            `ATENCIÓN: borrará "${cur.name}", sus ligas, copas, partidos y estadísticas de esta temporada.\nEscribe ELIMINAR para confirmar:`,
          );
          if (typed !== "ELIMINAR") return;
          const res = await deleteSeasonCascade(cur.id);
          state.seasonId = "";
          state.activeCompId = "";
          state.compViewOpen = false;
          showFeedback(
            `Temporada eliminada (${res.deletedDocs} registros borrados).`,
          );
        } catch (e) {
          showFeedback(e.message, true);
        }
      };
    }

    const updatePreview = () => {
      try {
        const fmt = document.getElementById("ac-format").value;
        const maxP = Number(document.getElementById("ac-prize").value) || 0;
        const fac = Number(document.getElementById("ac-fac").value) || 0;
        const cnt = Number(document.getElementById("ac-max").value) || 4;
        const box = document.getElementById("adm-prize-preview");
        if (fmt === "ROUND_ROBIN") {
          const arr = calculateDynamicPrizes({
            maxCampeon: maxP,
            factorControl: fac,
            count: cnt,
          });
          box.textContent =
            "Reparto por puesto: " +
            arr.map((v, i) => `${i + 1}.º ${eur(v)}`).join(" | ");
        } else {
          const arr = calculateKnockoutPrizes({
            maxCampeon: maxP,
            factorControl: fac,
            teamCount: cnt,
          });
          box.textContent =
            "Reparto por ronda: " +
            arr.map((r) => `${r.stage}: ${eur(r.amount)}`).join(" | ");
        }
      } catch (err) {
        document.getElementById("adm-prize-preview").textContent = err.message;
      }
    };
    ["ac-format", "ac-prize", "ac-fac", "ac-max"].forEach((id) => {
      document.getElementById(id).addEventListener("input", updatePreview);
      document.getElementById(id).addEventListener("change", updatePreview);
    });
    updatePreview();

    let pesoManuallyEdited = Boolean(editingComp);
    const acPesoEl = document.getElementById("ac-peso");
    if (acPesoEl) {
      acPesoEl.addEventListener("input", () => {
        pesoManuallyEdited = true;
      });
    }
    const syncSuggestedPeso = () => {
      if (pesoManuallyEdited || !acPesoEl) return;
      acPesoEl.value = suggestCompetitionAwardWeight({
        type: document.getElementById("ac-type").value,
        themeSlug: document.getElementById("ac-theme").value,
        esDivisionOficial: document.getElementById("ac-oficial").checked,
        tier: Number(document.getElementById("ac-tier").value) || 1,
      });
    };

    const syncCompFormVisibility = () => {
      const isOficial = document.getElementById("ac-oficial").checked;
      document.getElementById("ac-sec-pyramid").hidden = !isOficial;
      const isCustom = document.getElementById("ac-theme").value === "custom-cup";
      document.getElementById("ac-custom-settings").hidden = !isCustom;
      syncSuggestedPeso();
    };
    ["ac-oficial", "ac-theme", "ac-type", "ac-tier"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("change", syncCompFormVisibility);
    });
    syncCompFormVisibility();

    document.getElementById("ac-up-logo").onclick = async () => {
      try {
        document.getElementById("ac-logo").value =
          await uploadImageToCloudinary(
            document.getElementById("ac-logo-file").files[0],
            { subfolder: "torneos" },
          );
        showFeedback("Logo subido.");
      } catch (e) {
        showFeedback(e.message, true);
      }
    };
    document.getElementById("ac-up-bg").onclick = async () => {
      try {
        document.getElementById("ac-bg").value = await uploadImageToCloudinary(
          document.getElementById("ac-bg-file").files[0],
          { subfolder: "fondos" },
        );
        showFeedback("Fondo subido.");
      } catch (e) {
        showFeedback(e.message, true);
      }
    };
    document.getElementById("ac-up-audio").onclick = async () => {
      try {
        document.getElementById("ac-audio").value =
          await uploadAudioToCloudinary(
            document.getElementById("ac-audio-file").files[0],
          );
        showFeedback("Audio subido.");
      } catch (e) {
        showFeedback(e.message, true);
      }
    };
    if (editingComp)
      document.getElementById("ac-cancel").onclick = () => {
        state.editingCompId = null;
        renderAdminView();
      };

    document.getElementById("adm-comp-form").onsubmit = async (e) => {
      e.preventDefault();
      try {
        if (!state.seasonId)
          throw new Error("Crea o selecciona una temporada primero.");
        const payload = {
          seasonId: state.seasonId,
          esDivisionOficial: document.getElementById("ac-oficial").checked,
          tier: Number(document.getElementById("ac-tier").value),
          ascensos: Number(document.getElementById("ac-asc").value),
          descensos: Number(document.getElementById("ac-desc").value),
          name: document.getElementById("ac-name").value,
          type: document.getElementById("ac-type").value,
          format: document.getElementById("ac-format").value,
          maxParticipants: Number(document.getElementById("ac-max").value),
          themeSlug: document.getElementById("ac-theme").value,
          isDoubleRound: document.getElementById("ac-double").checked,
          themeVars: {
            primaryBg: document.getElementById("ac-pbg").value,
            accentColor: document.getElementById("ac-acc").value,
            cardBorder: document.getElementById("ac-brd").value,
            logoUrl: document.getElementById("ac-logo").value,
            bannerBgUrl: document.getElementById("ac-bg").value,
            audioUrl: document.getElementById("ac-audio").value,
          },
          pesoPremios: Number(document.getElementById("ac-peso").value),
          premios: {
            porIngreso: Number(document.getElementById("ac-ing").value),
            maxCampeon: Number(document.getElementById("ac-prize").value),
            factorControl: Number(document.getElementById("ac-fac").value),
            victoria: Number(document.getElementById("ac-win").value),
            empate: Number(document.getElementById("ac-draw").value),
          },
        };
        if (state.editingCompId) {
          await updateCompetition(state.editingCompId, payload);
          state.editingCompId = null;
          showFeedback("Competición actualizada.");
        } else {
          const c = await createCompetition(payload);
          state.activeCompId = c.id;
          showFeedback(`Competición "${c.name}" creada.`);
        }
      } catch (err) {
        showFeedback(err.message, true);
      }
    };

    document.querySelectorAll("[data-ac-edit]").forEach((b) => {
      b.onclick = () => {
        state.editingCompId = b.dataset.acEdit;
        state.confirmDeleteCompId = null;
        renderAdminView();
      };
    });
    if (isAdmin) {
      document.querySelectorAll("[data-ac-del]").forEach((b) => {
        b.onclick = () => {
          const cid = b.dataset.acDel;
          state.confirmDeleteCompId =
            state.confirmDeleteCompId === cid ? null : cid;
          renderAdminView();
        };
      });
      document.querySelectorAll("[data-ac-del-cancel]").forEach((b) => {
        b.onclick = () => {
          state.confirmDeleteCompId = null;
          renderAdminView();
        };
      });
      document.querySelectorAll("[data-ac-del-confirm]").forEach((b) => {
        b.onclick = async () => {
          try {
            const cid = b.dataset.acDelConfirm;
            const comp = compMap.get(cid);
            const expected = String(comp?.name || "").trim();
            const typed = String(
              document.querySelector(`[data-ac-del-input="${CSS.escape(cid)}"]`)
                ?.value || "",
            ).trim();
            if (!expected || typed.toLowerCase() !== expected.toLowerCase()) {
              throw new Error(
                `Para confirmar, escribe exactamente "${expected}".`,
              );
            }
            const res = await deleteCompetitionCascade(cid);
            state.confirmDeleteCompId = null;
            if (state.editingCompId === cid) state.editingCompId = null;
            if (state.activeCompId === cid) state.activeCompId = "";
            showFeedback(
              `Competición "${res.name}" eliminada (${res.deletedMatches} partidos y ${res.deletedRules} reglas borrados).`,
            );
            renderAdminView();
          } catch (err) {
            showFeedback(err.message, true);
          }
        };
      });
    }
    document.querySelectorAll("[data-ac-add]").forEach((b) => {
      b.onclick = async () => {
        try {
          const cid = b.dataset.acAdd;
          await addParticipantToCompetition({
            competitionId: cid,
            teamId: document.querySelector(`[data-ac-sel="${CSS.escape(cid)}"]`)
              .value,
          });
          showFeedback("Club inscrito.");
        } catch (e) {
          showFeedback(e.message, true);
        }
      };
    });
    document.querySelectorAll("[data-ac-rem]").forEach((b) => {
      b.onclick = async () => {
        try {
          const [cid, tid] = b.dataset.acRem.split("|");
          await removeParticipantFromCompetition({
            competitionId: cid,
            teamId: tid,
          });
          showFeedback("Club retirado.");
        } catch (e) {
          showFeedback(e.message, true);
        }
      };
    });
    document.querySelectorAll("[data-ac-import]").forEach((b) => {
      b.onclick = async () => {
        try {
          const cid = b.dataset.acImport;
          const comp = compMap.get(cid);
          const res = resolveQualifiedTeams({
            targetCompetitionId: cid,
            rules: state.qRules,
            statsByCompetition: state.statsByComp,
            competitionsMap: compMap,
            teamsMap,
          });
          for (const q of res.qualified) {
            if (!(comp.participantTeamIds || []).includes(q.teamId))
              await addParticipantToCompetition({
                competitionId: cid,
                teamId: q.teamId,
              });
          }
          showFeedback("Clasificados importados.");
        } catch (e) {
          showFeedback(e.message, true);
        }
      };
    });
    document.querySelectorAll("[data-ac-gen]").forEach((b) => {
      b.onclick = async () => {
        try {
          const r = await generateCompetitionFixtures({
            competitionId: b.dataset.acGen,
          });
          showFeedback(
            `Generados ${r.totalMatches} partidos (ronda/jornada activa iniciada en 1).`,
          );
        } catch (e) {
          showFeedback(e.message, true);
        }
      };
    });
    document.querySelectorAll("[data-ac-adv]").forEach((b) => {
      b.onclick = async () => {
        try {
          const r = await advanceCompetitionMatchday(b.dataset.acAdv);
          showFeedback(
            `Avanzada a jornada/ronda ${r.currentMatchday} (${r.nextMatchCount} partido(s) desbloqueados).`,
          );
        } catch (e) {
          showFeedback(e.message, true);
        }
      };
    });
  }

  // 3. REGLAS DE CLASIFICACIÓN
  if (state.adminTab === "rules") {
    const compMap = new Map(state.competitions.map((c) => [c.id, c]));
    const opts = state.competitions
      .map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`)
      .join("");
    document.getElementById("atab-rules").innerHTML = `
            <h3>Reglas de Clasificación</h3>
            <p class="field-help" style="margin:4px 0 12px;">Define qué puestos de una tabla clasifican a otra competición. El sistema impide solapamientos o superar los cupos del torneo destino.</p>
            <div class="comp-form-stack">
                <details class="comp-guide">
                    <summary><span>¿Cómo funcionan estas reglas? Ver mini-guía rápida</span><span style="font-size:11px;font-weight:700;">Mostrar / ocultar ▾</span></summary>
                    <ol class="comp-guide-steps">
                        <li><strong>Origen y Destino:</strong> ejemplo: Origen <em>Primera División</em> → Destino <em>Champions League</em>.</li>
                        <li><strong>Rango de puestos:</strong> <em>Puesto desde 1</em> y <em>Puesto hasta 4</em> colorea esos puestos en la tabla y permite importar automáticamente a los clasificados en la pestaña de Competiciones.</li>
                        <li><strong>Etiqueta y color:</strong> aparecen en la leyenda de la clasificación para que todos identifiquen cada zona.</li>
                    </ol>
                </details>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Paso 1</div>
                            <h4>Crear regla de clasificación</h4>
                        </div>
                        <span class="field-help">Conecta puestos finales con otro torneo</span>
                    </div>
                    <form id="adm-qr-form" class="comp-form-stack" style="margin-bottom:0;">
                        <div class="form-grid-2">
                            <label>Competición origen <select id="aqr-src">${opts}</select></label>
                            <label>Competición destino <select id="aqr-dst">${opts}</select></label>
                            <label>Puesto desde <input id="aqr-from" type="number" min="1" value="1"><span class="field-help">Primer puesto que clasifica (ej. 1).</span></label>
                            <label>Puesto hasta <input id="aqr-to" type="number" min="1" value="4"><span class="field-help">Último puesto incluido (ej. 4).</span></label>
                            <label>Etiqueta de zona <input id="aqr-lbl" placeholder="Ej. Champions League"></label>
                            <label>Color de zona <input id="aqr-col" type="color" value="#2878ff"></label>
                        </div>
                        <div class="comp-form-actions">
                            <button type="submit" class="btn">Guardar regla</button>
                        </div>
                    </form>
                </div>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Activas</div>
                            <h4>Reglas configuradas (${state.qRules.length})</h4>
                        </div>
                        <span class="field-help">Se aplican a la temporada seleccionada</span>
                    </div>
                    <div style="display:grid;gap:8px;">
                        ${
                          state.qRules
                            .map(
                              (
                                r,
                              ) => `<div class="admin-item-card" style="border-left:4px solid ${esc(r.badgeColor)};">
                            <div class="admin-item-row">
                                <span><strong>${esc(compMap.get(r.sourceCompetitionId)?.name || r.sourceCompetitionId)}</strong> (${r.rankFrom}.º–${r.rankTo}.º) → <strong>${esc(compMap.get(r.targetCompetitionId)?.name || r.targetCompetitionId)}</strong>${r.label ? ` <span class="pill-badge">${esc(r.label)}</span>` : ""}</span>
                                <button class="btn sec sm" data-del-qr="${esc(r.id)}">Eliminar</button>
                            </div>
                        </div>`,
                            )
                            .join("") ||
                          '<p class="field-help">No hay reglas de clasificación en esta temporada.</p>'
                        }
                    </div>
                </div>
            </div>`;
    document.getElementById("adm-qr-form").onsubmit = async (e) => {
      e.preventDefault();
      try {
        const src = document.getElementById("aqr-src").value;
        await createQualificationRule({
          seasonId: state.seasonId,
          sourceCompetitionId: src,
          sourceDivisionId: null,
          targetCompetitionId: document.getElementById("aqr-dst").value,
          rankFrom: Number(document.getElementById("aqr-from").value),
          rankTo: Number(document.getElementById("aqr-to").value),
          badgeColor: document.getElementById("aqr-col").value,
          label: document.getElementById("aqr-lbl").value,
        });
        showFeedback("Regla guardada.");
      } catch (err) {
        showFeedback(err.message, true);
      }
    };
    document.querySelectorAll("[data-del-qr]").forEach((b) => {
      b.onclick = async () => {
        try {
          await deleteQualificationRule(b.dataset.delQr);
          showFeedback("Regla eliminada.");
        } catch (e) {
          showFeedback(e.message, true);
        }
      };
    });
  }

  // 4. AMISTOSOS (ADMIN / BOT)
  if (state.adminTab === "amistosos") {
    const opts = state.teams
      .map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`)
      .join("");
    const friendlyPrize = Math.max(
      0,
      Math.round(Number(state.ligaConfig?.partidos?.premioAmistoso) || 0),
    );
    document.getElementById("atab-amistosos").innerHTML = `
            <h3>Gestión de Amistosos (Admin / Staff / Bot)</h3>
            <p class="field-help" style="margin:4px 0 12px;">Programa cruces manuales, sortea encuentros o liquida premios pendientes. Premio actual por jugar: <strong>${eur(friendlyPrize)}</strong> por club.</p>
            <div class="comp-form-stack">
                <details class="comp-guide">
                    <summary><span>¿Cómo funcionan los amistosos y sus premios? Ver mini-guía rápida</span><span style="font-size:11px;font-weight:700;">Mostrar / ocultar ▾</span></summary>
                    <ol class="comp-guide-steps">
                        <li><strong>Solo marcador:</strong> los amistosos no suman puntos en las tablas ni alteran estadísticas o GRL de jugadores.</li>
                        <li><strong>Visibilidad pública:</strong> en la pestaña <em>Amistosos</em> solo se muestran los encuentros aceptados o jugados (los rechazados/cancelados se ocultan).</li>
                        <li><strong>Premio económico:</strong> se configura en <em>Configuración → Bloque 4</em>. Si un amistoso se cerró sin pagar (ej. registrado por Staff), usa <em>Liquidar premios pendientes</em> abajo.</li>
                    </ol>
                </details>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Paso 1</div>
                            <h4>Programar cruce manual</h4>
                        </div>
                        <span class="field-help">Crea un partido amistoso entre dos clubes</span>
                    </div>
                    <form id="adm-amis-form" class="comp-form-stack" style="margin-bottom:0;">
                        <div class="form-grid-2">
                            <label>Local <select id="adm-ah">${opts}</select></label>
                            <label>Visitante <select id="adm-aa">${opts}</select></label>
                        </div>
                        <div class="comp-form-actions">
                            <button type="submit" class="btn">Programar Amistoso</button>
                        </div>
                    </form>
                </div>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Acciones rápidas</div>
                            <h4>Sorteo y pago de premios</h4>
                        </div>
                        <span class="field-help">Premio configurado: ${eur(friendlyPrize)} / club</span>
                    </div>
                    <div class="econ-action-grid">
                        <div class="econ-action-card">
                            <div>
                                <strong>Sortear 2 partidos</strong>
                                <p>Elige 4 clubes al azar y crea 2 amistosos automáticamente. Requiere al menos 4 clubes registrados.</p>
                            </div>
                            <button type="button" id="adm-amis-draw" class="btn sec">Sortear 2 partidos</button>
                        </div>
                        <div class="econ-action-card">
                            <div>
                                <strong>Liquidar premios pendientes</strong>
                                <p>Revisa los amistosos ya jugados (<code>PLAYED</code>) cuyo premio aún no se abonó y entrega el monto actual a ambos clubes.</p>
                                <span class="econ-action-note">Seguro: no paga dos veces el mismo amistoso.</span>
                            </div>
                            <button type="button" id="adm-amis-sync" class="btn sec">Liquidar premios pendientes</button>
                        </div>
                    </div>
                </div>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Historial</div>
                            <h4>Amistosos registrados (${state.amistosos.length})</h4>
                        </div>
                        <span class="field-help">Estado y situación del premio económico</span>
                    </div>
                    <div style="display:grid;gap:8px;">
                        ${
                          state.amistosos
                            .map(
                              (a) => `<div class="admin-item-card">
                            <div class="admin-item-row">
                                <span><strong>${esc(teamsMap.get(a.homeTeamId)?.name || a.homeTeamId)}</strong> vs <strong>${esc(teamsMap.get(a.awayTeamId)?.name || a.awayTeamId)}</strong> · <span class="pill-badge">${esc(a.status)}</span>${a.status === "PLAYED" ? ` · <span class="field-help">${a.premioPagado ? `Premio pagado (${eur(a.premioMonto)})` : `Premio pendiente (${eur(friendlyPrize)})`}</span>` : ""}</span>
                                <button class="btn sec sm" data-adm-adel="${esc(a.id)}">Eliminar</button>
                            </div>
                        </div>`,
                            )
                            .join("") ||
                          '<p class="field-help">Sin amistosos programados.</p>'
                        }
                    </div>
                </div>
            </div>`;
    document.getElementById("adm-amis-form").onsubmit = async (e) => {
      e.preventDefault();
      try {
        await createAmistoso({
          homeTeamId: document.getElementById("adm-ah").value,
          awayTeamId: document.getElementById("adm-aa").value,
        });
        showFeedback("Amistoso programado.");
      } catch (err) {
        showFeedback(err.message, true);
      }
    };
    document.getElementById("adm-amis-draw").onclick = async () => {
      try {
        if (state.teams.length < 4)
          throw new Error(
            "Se necesitan al menos 4 clubes para sortear 2 partidos.",
          );
        const pool = [...state.teams].sort(() => Math.random() - 0.5);
        await createAmistoso({
          homeTeamId: pool[0].id,
          awayTeamId: pool[1].id,
        });
        await createAmistoso({
          homeTeamId: pool[2].id,
          awayTeamId: pool[3].id,
        });
        showFeedback("2 amistosos sorteados.");
      } catch (err) {
        showFeedback(err.message, true);
      }
    };
    document.getElementById("adm-amis-sync").onclick = async () => {
      try {
        const count = await reconcileAmistosoPrizes({
          ligaConfig: state.ligaConfig,
        });
        showFeedback(`Premios de amistosos sincronizados (${count} partidos).`);
      } catch (err) {
        showFeedback(err.message, true);
      }
    };
    document.querySelectorAll("[data-adm-adel]").forEach((b) => {
      b.onclick = async () => {
        try {
          await deleteAmistoso(b.dataset.admAdel);
          showFeedback("Amistoso eliminado.");
        } catch (e) {
          showFeedback(e.message, true);
        }
      };
    });
  }

  // 5. ECONOMÍA
  if (state.adminTab === "economy") {
    document.getElementById("atab-economy").innerHTML = `
            <h3>Liquidación de Premios y Movimientos</h3>
            <p class="field-help" style="margin:4px 0 12px;">Elige una competición para revisar pagos pendientes de partidos o repartir los premios finales, o aplica un ajuste manual al presupuesto de un club.</p>
            <div class="comp-form-stack">
                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Paso 1</div>
                            <h4>Premios automáticos de la competición</h4>
                        </div>
                        <span class="field-help">Selecciona primero el torneo o liga</span>
                    </div>
                    <label>Competición
                        <select id="aec-comp" style="width:100%;">${state.competitions.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}</select>
                    </label>
                    <div class="econ-action-grid">
                        <div class="econ-action-card">
                            <div>
                                <strong>Sincronizar premios partidos</strong>
                                <p>Revisa todos los partidos ya jugados de la competición elegida y paga a los clubes los premios por <strong>victoria o empate</strong> que hayan quedado pendientes (por ejemplo, partidos registrados por Staff o antes de configurar el premio).</p>
                                <span class="econ-action-note">Seguro: no paga dos veces el mismo partido.</span>
                            </div>
                            <button id="aec-sync" class="btn sec">Sincronizar premios partidos</button>
                        </div>
                        <div class="econ-action-card">
                            <div>
                                <strong>Liquidar premios finales</strong>
                                <p>Reparte el premio económico final de la competición según el <strong>puesto en la tabla</strong> (en Ligas, cuando ya se jugaron todos los partidos) o la <strong>ronda alcanzada</strong> (en Copas, cuando ya terminó la Final).</p>
                                <span class="econ-action-note">Seguro: omite a los clubes que ya cobraron.</span>
                            </div>
                            <button id="aec-pay" class="btn">Liquidar premios finales</button>
                        </div>
                    </div>
                </div>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Paso 2 · Opcional</div>
                            <h4>Ajuste manual de presupuesto</h4>
                        </div>
                        <span class="field-help">Usa número negativo para descontar o sancionar</span>
                    </div>
                    <form id="aec-adj" class="form-grid-2">
                        <label>Club <select id="aec-team">${state.teams.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")}</select></label>
                        <label>Monto € <input id="aec-monto" type="number" placeholder="Ej. -5000000 o 10000000" required></label>
                        <label>Motivo <input id="aec-ref" required placeholder="Ej. Sanción administrativa o bono especial"></label>
                        <div style="display:flex;align-items:end;"><button type="submit" class="btn">Aplicar ajuste</button></div>
                    </form>
                </div>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Historial</div>
                            <h4>Últimos movimientos económicos</h4>
                        </div>
                        <span class="field-help">Mostrando hasta 25 registros recientes</span>
                    </div>
                    <div style="display:grid;gap:8px;">
                        ${state.movimientos
                          .slice(0, 25)
                          .map(
                            (m) => `<div class="admin-item-card">
                            <div class="admin-item-row">
                                <span><strong>${esc(teamsMap.get(m.teamId)?.name || m.teamId)}</strong> · ${esc(m.referencia)} <span class="pill-badge">${esc(m.tipo)}</span></span>
                                <strong class="${m.monto < 0 ? "debt-text" : "ok-text"}">${m.monto >= 0 ? "+" : ""}${eur(m.monto)}</strong>
                            </div>
                        </div>`,
                          )
                          .join("")}
                    </div>
                </div>
            </div>`;
    document.getElementById("aec-sync").onclick = async () => {
      try {
        const r = await reconcileCompetitionMatchPrizes({
          competitionId: document.getElementById("aec-comp").value,
        });
        showFeedback(`Revisados ${r.checkedMatches} partidos.`);
      } catch (e) {
        showFeedback(e.message, true);
      }
    };
    document.getElementById("aec-pay").onclick = async () => {
      try {
        const r = await payCompetitionEndPrizes({
          competitionId: document.getElementById("aec-comp").value,
        });
        showFeedback(
          `Pagados: ${r.paid.length} (${eur(r.totalPaidAmount)}). Ya liquidados: ${r.skippedAlreadyPaid.length}.`,
        );
      } catch (e) {
        showFeedback(e.message, true);
      }
    };
    document.getElementById("aec-adj").onsubmit = async (e) => {
      e.preventDefault();
      try {
        await createManualBudgetAdjustment({
          teamId: document.getElementById("aec-team").value,
          monto: Number(document.getElementById("aec-monto").value),
          referencia: document.getElementById("aec-ref").value,
        });
        e.target.reset();
        showFeedback("Ajuste guardado.");
      } catch (err) {
        showFeedback(err.message, true);
      }
    };
  }

  // 6. CONFIGURACIÓN DE CONSTANTES
  if (state.adminTab === "config" && isAdmin) {
    const c = state.ligaConfig || DEFAULT_LIGA_CONFIG;
    const ec = c.economia,
      mp = { ...DEFAULT_MULTIPLICADOR_POSICION, ...(c.multiplicadorPosicion || {}) },
      sp = c.sectoresPuntos,
      pa = c.partidos,
      pr = c.premiosTemporada,
      br = c.basePorRango;

    document.getElementById("atab-config").innerHTML = `
            <h3>Configuración de Constantes (<code>config_liga/general</code>)</h3>
            <p class="field-help" style="margin:4px 0 12px;">Estos valores controlan los cálculos automáticos tanto en la web como en el bot de Discord.</p>
            <form id="adm-cfg-form" class="comp-form-stack">
                <details class="comp-guide">
                    <summary><span>¿Primera vez tocando estos ajustes? Ver mini-guía rápida</span><span style="font-size:11px;font-weight:700;">Mostrar / ocultar ▾</span></summary>
                    <ol class="comp-guide-steps">
                        <li><strong>Mercado y valor:</strong> el precio base de cada jugador sale de su rango (Bloque 5), se multiplica por su rendimiento actual y la cláusula se calcula con el <em>Multiplicador cláusula</em>.</li>
                        <li><strong>Puntaje y GRL:</strong> un puntaje igual al <em>Puntaje de referencia</em> deja el rendimiento quieto. Por encima sube y por debajo baja, sin pasar nunca del <em>Cambio máx. por jornada (%)</em>. El <strong>GRL (0–100)</strong> convierte ese rendimiento a una barra fácil de leer.</li>
                        <li><strong>Posiciones (8 constantes):</strong> como en el juego unas posiciones suman menos puntos que otras, usa valores <code>&gt; 1</code> para compensar a las que puntúan menos (ej. 1.15) o <code>&lt; 1</code> para frenar a las que puntúan mucho. <code>1.0</code> es neutral.</li>
                        <li><strong>Al terminar:</strong> pulsa <strong>Guardar configuración</strong> abajo. Si usas el bot de Discord, estos cambios aplicarán automáticamente en sus siguientes cálculos.</li>
                    </ol>
                </details>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Bloque 1</div>
                            <h4>Mercado, cláusulas y rangos</h4>
                        </div>
                        <span class="field-help">Cómo se valoran los jugadores y cuánto dura su rango</span>
                    </div>
                    <div class="form-grid-2">
                        <label>Multiplicador cláusula <input id="cg-clausula" type="number" step="0.1" min="1" value="${ec.multiplicadorClausula}"><span class="field-help">Ej. 1.5 = la cláusula cuesta 50% más que el valor del jugador.</span></label>
                        <label>Días vigencia rango <input id="cg-dias" type="number" min="1" value="${ec.diasVigenciaRango}"><span class="field-help">Cuántos días dura activo el rango antes de vencer.</span></label>
                        <label>Penalización rango vencido (%) <input id="cg-vencido-pct" type="number" min="0" max="90" value="${ec.penalizacionRangoVencidoPct}"><span class="field-help">Descuento aplicado al valor si el jugador no renueva su rango.</span></label>
                        <label>Retención nueva temporada (%) <input id="cg-retencion" type="number" min="0" max="100" value="${ec.retencionRendimientoTemporadaPct ?? 50}"><span class="field-help">Ej. 50% = si cerró en ×1.20, arranca la siguiente en ×1.10.</span></label>
                    </div>
                </div>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Bloque 2</div>
                            <h4>Rendimiento por puntaje y GRL (0–100)</h4>
                        </div>
                        <span class="field-help">Regula qué tanto sube o baja el nivel tras cada partido</span>
                    </div>
                    <div class="form-grid-2">
                        <label>Rendimiento mínimo <input id="cg-rmin" type="number" step="0.05" min="0.1" value="${ec.rendimientoMin}"><span class="field-help">Equivale a GRL 0.</span></label>
                        <label>Rendimiento máximo <input id="cg-rmax" type="number" step="0.05" min="0.5" value="${ec.rendimientoMax}"><span class="field-help">Equivale a GRL 100.</span></label>
                        <label>Puntaje de referencia (promedio) <input id="cg-pref" type="number" step="1" min="1" value="${ec.puntajeReferencia ?? 1100}"><span class="field-help">Puntaje considerado "normal" del partido completo (2 tiempos · cambio 0%).</span></label>
                        <label>Factor impacto puntaje (%) <input id="cg-imp" type="number" step="0.5" min="0.1" value="${ec.impactoPuntajePct ?? 10}"><span class="field-help">Sensibilidad: mayor número = cambios más bruscos.</span></label>
                        <label>Cambio máx. por jornada (%) <input id="cg-cmax" type="number" step="0.5" min="0.5" value="${ec.cambioRendimientoMaxJornadaPct ?? 6}"><span class="field-help">Tope máximo que puede subir o bajar en un solo partido.</span></label>
                    </div>
                    <div id="cg-formula-preview" class="comp-prize-box"></div>
                </div>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Bloque 3</div>
                            <h4>Multiplicador de puntaje por posición</h4>
                        </div>
                        <span class="field-help">1.00 = sin ajuste · &gt;1 ayuda · &lt;1 modera</span>
                    </div>
                    <div class="cfg-pos-grid">
                        ${POSICIONES.map(
                          (pos) =>
                            `<label>${esc(pos)} · ${esc(formatPosicionLabel(pos))} <input data-cg-pos="${esc(pos)}" type="number" step="0.05" min="0" max="10" value="${mp[pos] ?? 1}"></label>`,
                        ).join("")}
                    </div>
                </div>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Bloque 4</div>
                            <h4>Partidos y premios de temporada</h4>
                        </div>
                        <span class="field-help">Tablas, amistosos y cálculo en vivo de galardones</span>
                    </div>
                    <div class="comp-prize-box">
                        <strong>Guía rápida de este bloque:</strong>
                        <ul style="margin:6px 0 0;padding-left:18px;display:grid;gap:4px;">
                            <li><strong>Tabla y walkover:</strong> define cuántos puntos suma cada resultado en ligas y el marcador automático cuando un club no se presenta.</li>
                            <li><strong>Amistosos:</strong> monto económico que recibe cada club al cerrar el marcador de un amistoso aceptado.</li>
                            <li><strong>Balón de Oro, Guante de Oro y Mejor Equipo (en vivo):</strong> se calculan al vuelo con <code>GRL + bonus</code>. Cada competición aporta <code>peso × % puesto × factor</code> — Ligas: 1.º 100%, 2.º 65%, 3.º 40%, 4.º 20% · Copas: Campeón 100%, Final 65%, Semifinal 35%, Cuartos 15%. El peso de cada torneo se ajusta en <em>Admin → Competiciones</em>.</li>
                            <li><strong>Guante de Oro y Mejor Equipo:</strong> el Guante de Oro aplica la misma fórmula de Balón de Oro filtrando exclusivamente arqueros activos (<code>POR</code>, desempate por GRL y atajadas), y Mejor Equipo promedia los <em>Top X jugadores</em> con mayor GRL del club.</li>
                        </ul>
                    </div>
                    <div class="cfg-subhead">Tabla, walkover y amistosos</div>
                    <div class="form-grid-2">
                        <label>Puntos Victoria <input id="cg-pwin" type="number" value="${pa.puntosVictoria}"><span class="field-help">Puntos sumados al ganador en ligas.</span></label>
                        <label>Puntos Empate <input id="cg-pdraw" type="number" value="${pa.puntosEmpate}"><span class="field-help">Puntos para cada club si empatan.</span></label>
                        <label>Puntos Derrota <input id="cg-ploss" type="number" value="${pa.puntosDerrota}"><span class="field-help">Normalmente 0.</span></label>
                        <label>Walkover Goles Favor <input id="cg-wof" type="number" min="1" value="${pa.walkoverGolesFavor}"><span class="field-help">Goles otorgados al club presente (ej. 3).</span></label>
                        <label>Walkover Goles Contra <input id="cg-woc" type="number" min="0" value="${pa.walkoverGolesContra}"><span class="field-help">Goles del club ausente (normalmente 0).</span></label>
                        <label>Premio por jugar amistoso (€) <input id="cg-pamis" type="number" min="0" value="${pa.premioAmistoso ?? 0}"><span class="field-help">Monto abonado a cada club al cerrar el marcador de un amistoso aceptado.</span></label>
                    </div>
                    <div class="cfg-subhead" style="margin-top:6px;">Premios individuales y mejor equipo (en vivo)</div>
                    <div class="form-grid-2">
                        <label>Top X jugadores · Mejor Equipo <input id="cg-topx" type="number" min="1" max="30" value="${pr.topXMejorEquipo ?? 8}"><span class="field-help">Cantidad de jugadores con mayor GRL que se promedian por club.</span></label>
                        <label>Factor peso de competiciones <input id="cg-fpw" type="number" step="0.1" min="0" max="10" value="${pr.factorPesoPremios ?? 1}"><span class="field-help">Multiplica el bonus de cada competición (1 = tal cual el peso).</span></label>
                    </div>
                </div>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Bloque 5</div>
                            <h4>Valores base por rango (€)</h4>
                        </div>
                        <span class="field-help">Precio inicial antes de aplicar rendimiento</span>
                    </div>
                    <div class="form-grid-2">
                        ${Object.entries(br)
                          .map(
                            ([k, val]) =>
                              `<label>${esc(formatRankLabel(k))} <input data-cg-rank="${esc(k)}" type="number" min="0" value="${val}"></label>`,
                          )
                          .join("")}
                    </div>
                </div>

                <details class="cfg-details">
                    <summary><span>Avanzado · Parámetros antiguos (solo compatibilidad)</span><span style="font-size:11px;font-weight:700;">Mostrar / ocultar ▾</span></summary>
                    <p class="field-help" style="margin:0 0 10px;">Solo se conservan por compatibilidad con el sistema anterior de goles y asistencias. El cálculo actual usa el puntaje del partido (Bloque 2 y 3) y los premios en vivo por GRL y peso de competición (Bloque 4).</p>
                    <div class="cfg-subhead">Premios antiguos (no usados en el cálculo actual)</div>
                    <div class="form-grid-2" style="margin-bottom:10px;">
                        <label>Balón Oro · Gol <input id="cg-bgol" type="number" min="0" value="${pr.balonGol}"></label>
                        <label>Balón Oro · Asist. <input id="cg-basist" type="number" min="0" value="${pr.balonAsistencia}"></label>
                        <label>Guante Oro · Atajada <input id="cg-gataj" type="number" min="0" value="${pr.guanteAtajada}"></label>
                        <label>Mejor Equipo · Victoria <input id="cg-eqw" type="number" value="${pr.equipoVictoria}"></label>
                        <label>Mejor Equipo · Empate <input id="cg-eqd" type="number" value="${pr.equipoEmpate}"></label>
                        <label>Mejor Equipo · Derrota <input id="cg-eql" type="number" value="${pr.equipoDerrota}"></label>
                        <label>Mejor Equipo · Gol <input id="cg-eqg" type="number" value="${pr.equipoGol}"></label>
                    </div>
                    <div class="cfg-subhead">Puntos de rendimiento por sector</div>
                    <div class="form-grid-2">
                        <label>Delanteros (DEL, EXT) · Gol <input id="cg-del-g" type="number" step="0.5" min="0" value="${sp.delantero.gol}"></label>
                        <label>Delanteros (DEL, EXT) · Asist. <input id="cg-del-a" type="number" step="0.5" min="0" value="${sp.delantero.asistencia}"></label>
                        <label>Medios (MCD, MC, MCO) · Gol <input id="cg-med-g" type="number" step="0.5" min="0" value="${sp.medio.gol}"></label>
                        <label>Medios (MCD, MC, MCO) · Asist. <input id="cg-med-a" type="number" step="0.5" min="0" value="${sp.medio.asistencia}"></label>
                        <label>Defensas (DFC, LAT) · Gol <input id="cg-def-g" type="number" step="0.5" min="0" value="${sp.defensa.gol}"></label>
                        <label>Defensas (DFC, LAT) · Asist. <input id="cg-def-a" type="number" step="0.5" min="0" value="${sp.defensa.asistencia}"></label>
                        <label>Portero (POR) · Gol <input id="cg-por-g" type="number" step="0.5" min="0" value="${sp.portero.gol}"></label>
                        <label>Portero (POR) · Asist. <input id="cg-por-a" type="number" step="0.5" min="0" value="${sp.portero.asistencia}"></label>
                        <label>Portero (POR) · Parada <input id="cg-por-p" type="number" step="0.1" min="0" value="${sp.portero.parada}"></label>
                    </div>
                </details>

                <div class="comp-form-actions">
                    <button type="submit" class="btn">Guardar configuración</button>
                    <button type="button" id="cg-reset" class="btn sec">Restaurar valores por defecto</button>
                </div>
            </form>`;

    const updateCfgFormulaPreview = () => {
      const box = document.getElementById("cg-formula-preview");
      if (!box) return;
      const rMin = Number(document.getElementById("cg-rmin").value) || 0.7;
      const rMax = Number(document.getElementById("cg-rmax").value) || 1.2;
      const pref = Math.max(1, Number(document.getElementById("cg-pref").value) || 1100);
      const imp = Number(document.getElementById("cg-imp").value) || 10;
      const cmax = Math.max(0.5, Number(document.getElementById("cg-cmax").value) || 6);
      const simDelta = (pts) => {
        const d = Math.max(-cmax, Math.min(cmax, (pts / pref - 1) * imp));
        return `${d >= 0 ? "+" : ""}${d.toFixed(1)}%`;
      };
      const lowPts = Math.round(pref * 0.75);
      const highPts = Math.round(pref * 1.25);
      const baseGrl = calculateGRL(1, rMin, rMax);
      box.innerHTML = `<strong>Vista rápida (con multiplicador 1.00):</strong>
        Con <strong>${lowPts} pts</strong> cambia <strong>${simDelta(lowPts)}</strong> ·
        Con <strong>${pref} pts</strong> (referencia) cambia <strong>0.0%</strong> ·
        Con <strong>${highPts} pts</strong> cambia <strong>${simDelta(highPts)}</strong>.<br>
        <span class="field-help">Escala GRL: ×${rMin.toFixed(2)} = 0 · ×1.00 (base) = <strong>${baseGrl}</strong> · ×${rMax.toFixed(2)} = 100.</span>`;
    };
    ["cg-rmin", "cg-rmax", "cg-pref", "cg-imp", "cg-cmax"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("input", updateCfgFormulaPreview);
    });
    updateCfgFormulaPreview();

    document.getElementById("adm-cfg-form").onsubmit = async (e) => {
      e.preventDefault();
      try {
        const nextBase = {};
        document.querySelectorAll("[data-cg-rank]").forEach((inp) => {
          nextBase[inp.dataset.cgRank] = Number(inp.value) || 0;
        });
        const nextMultPos = {};
        document.querySelectorAll("[data-cg-pos]").forEach((inp) => {
          nextMultPos[inp.dataset.cgPos] = Number(inp.value);
        });
        await saveLigaConfig({
          economia: {
            multiplicadorClausula: Number(
              document.getElementById("cg-clausula").value,
            ),
            penalizacionRangoVencidoPct: Number(
              document.getElementById("cg-vencido-pct").value,
            ),
            diasVigenciaRango: Number(document.getElementById("cg-dias").value),
            rendimientoMin: Number(document.getElementById("cg-rmin").value),
            rendimientoMax: Number(document.getElementById("cg-rmax").value),
            cambioRendimientoMaxJornadaPct: Number(
              document.getElementById("cg-cmax").value,
            ),
            puntajeReferencia: Number(document.getElementById("cg-pref").value),
            impactoPuntajePct: Number(document.getElementById("cg-imp").value),
            retencionRendimientoTemporadaPct: Number(
              document.getElementById("cg-retencion").value,
            ),
          },
          multiplicadorPosicion: nextMultPos,
          sectoresPuntos: {
            delantero: {
              gol: Number(document.getElementById("cg-del-g").value),
              asistencia: Number(document.getElementById("cg-del-a").value),
              parada: 0,
            },
            medio: {
              gol: Number(document.getElementById("cg-med-g").value),
              asistencia: Number(document.getElementById("cg-med-a").value),
              parada: 0,
            },
            defensa: {
              gol: Number(document.getElementById("cg-def-g").value),
              asistencia: Number(document.getElementById("cg-def-a").value),
              parada: 0,
            },
            portero: {
              gol: Number(document.getElementById("cg-por-g").value),
              asistencia: Number(document.getElementById("cg-por-a").value),
              parada: Number(document.getElementById("cg-por-p").value),
            },
          },
          partidos: {
            puntosVictoria: Number(document.getElementById("cg-pwin").value),
            puntosEmpate: Number(document.getElementById("cg-pdraw").value),
            puntosDerrota: Number(document.getElementById("cg-ploss").value),
            walkoverGolesFavor: Number(document.getElementById("cg-wof").value),
            walkoverGolesContra: Number(
              document.getElementById("cg-woc").value,
            ),
            premioAmistoso: Number(document.getElementById("cg-pamis").value),
          },
          premiosTemporada: {
            topXMejorEquipo: Number(document.getElementById("cg-topx").value),
            factorPesoPremios: Number(document.getElementById("cg-fpw").value),
            balonGol: Number(document.getElementById("cg-bgol").value),
            balonAsistencia: Number(document.getElementById("cg-basist").value),
            guanteAtajada: Number(document.getElementById("cg-gataj").value),
            equipoVictoria: Number(document.getElementById("cg-eqw").value),
            equipoEmpate: Number(document.getElementById("cg-eqd").value),
            equipoDerrota: Number(document.getElementById("cg-eql").value),
            equipoGol: Number(document.getElementById("cg-eqg").value),
          },
          basePorRango: nextBase,
        });
        showFeedback("Configuración guardada.");
      } catch (err) {
        showFeedback(err.message, true);
      }
    };

    document.getElementById("cg-reset").onclick = async () => {
      if (!confirm("¿Restaurar todas las constantes?")) return;
      try {
        await saveLigaConfig(DEFAULT_LIGA_CONFIG);
        showFeedback("Constantes restauradas.");
      } catch (err) {
        showFeedback(err.message, true);
      }
    };
  }

  // 7. RESPALDO Y REINICIO
  if (state.adminTab === "backup" && isAdmin) {
    document.getElementById("atab-backup").innerHTML = `
            <h3>Respaldo y Reinicio</h3>
            <p class="field-help" style="margin:4px 0 12px;">Descarga copias de seguridad antes de hacer cambios importantes o restaura un respaldo anterior.</p>
            <div class="comp-form-stack">
                <details class="comp-guide">
                    <summary><span>¿Cuándo usar cada opción? Ver mini-guía rápida</span><span style="font-size:11px;font-weight:700;">Mostrar / ocultar ▾</span></summary>
                    <ol class="comp-guide-steps">
                        <li><strong>Descargar Backup (.json):</strong> recomendable antes de iniciar una nueva temporada, eliminar competiciones o editar constantes masivamente.</li>
                        <li><strong>Restaurar desde JSON:</strong> carga un archivo descargado previamente para recuperar los registros guardados.</li>
                        <li><strong>Reinicio de fábrica:</strong> borra únicamente las colecciones nuevas para empezar desde cero. Nunca modifica ni elimina colecciones antiguas (<code>liga</code>, <code>liga_divisiones</code>, etc.).</li>
                    </ol>
                </details>

                <div class="comp-form-section">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Paso 1</div>
                            <h4>Respaldo manual (.json)</h4>
                        </div>
                        <span class="field-help">Copia completa de las colecciones nuevas</span>
                    </div>
                    <label class="comp-check-pill" style="width:fit-content;">
                        <input id="bkp-include-legacy" type="checkbox"> Incluir también lectura de datos antiguos (liga/liga_divisiones)
                    </label>
                    <div class="econ-action-grid">
                        <div class="econ-action-card">
                            <div>
                                <strong>Descargar Backup (.json)</strong>
                                <p>Genera y descarga en tu equipo una copia de seguridad con todos los clubes, jugadores, partidos, competiciones y movimientos actuales.</p>
                            </div>
                            <button type="button" id="bkp-download" class="btn">Descargar Backup (.json)</button>
                        </div>
                        <div class="econ-action-card">
                            <div>
                                <strong>Restaurar desde JSON</strong>
                                <p>Selecciona un archivo <code>.json</code> exportado previamente para restaurar sus documentos en la base de datos.</p>
                                <input id="bkp-file" type="file" accept=".json,application/json" style="margin-top:8px;width:100%;">
                            </div>
                            <button type="button" id="bkp-restore" class="btn sec">Restaurar desde JSON</button>
                        </div>
                    </div>
                </div>

                <div class="comp-form-section danger-zone">
                    <div class="comp-form-section-head">
                        <div>
                            <div class="comp-form-step">Zona de peligro</div>
                            <h4 class="debt-text">Reinicio de Fábrica (Solo Colecciones Nuevas)</h4>
                        </div>
                        <span class="field-help">Requiere escribir una frase de confirmación</span>
                    </div>
                    <p class="field-help" style="margin:0;">Borra todos los datos nuevos para empezar limpio con datos reales. No toca las colecciones antiguas.</p>
                    <div class="form-grid-2">
                        <label>Nombre de la temporada inicial limpia <input id="rst-season-name" value="Temporada 1"></label>
                        <label class="comp-check-pill" style="align-self:end;"><input id="rst-auto-backup" type="checkbox" checked> Descargar backup automático antes de borrar</label>
                    </div>
                    <div class="comp-form-actions">
                        <button type="button" id="rst-execute" class="btn" style="background:#b91c1c;">Reiniciar de fábrica</button>
                    </div>
                </div>
            </div>`;

    document.getElementById("bkp-download").onclick = async () => {
      try {
        const res = await exportFullBackupJSON({
          includeLegacy: document.getElementById("bkp-include-legacy").checked,
          download: true,
        });
        showFeedback(`Backup descargado (${res.totalDocs} documentos).`);
      } catch (err) {
        showFeedback(err.message, true);
      }
    };
    document.getElementById("bkp-restore").onclick = async () => {
      try {
        const file = document.getElementById("bkp-file").files[0];
        if (!file) throw new Error("Selecciona primero un archivo .json.");
        if (!confirm("¿Restaurar los documentos desde este backup?")) return;
        const res = await restoreBackupJSON(file);
        showFeedback(`Respaldo restaurado (${res.restoredCount} documentos).`);
      } catch (err) {
        showFeedback(err.message, true);
      }
    };
    document.getElementById("rst-execute").onclick = async () => {
      try {
        const seasonName = document.getElementById("rst-season-name").value;
        const autoBackup = document.getElementById("rst-auto-backup").checked;
        if (
          prompt("Escribe REINICIAR DE FABRICA para confirmar:") !==
          "REINICIAR DE FABRICA"
        )
          return;
        const res = await factoryResetNewDatabase({
          createInitialSeasonName: seasonName,
          autoDownloadBackup: autoBackup,
        });
        state.activeCompId = "";
        state.compViewOpen = false;
        state.editingTeamId = null;
        state.editingCompId = null;
        state.statsByComp.clear();
        state.seasonMatches = [];
        if (res.newSeasonId) selectSeason(res.newSeasonId);
        showFeedback(
          `Reinicio completado (${res.deletedDocs || res.deletedCount} registros eliminados).`,
        );
      } catch (err) {
        showFeedback(err.message, true);
      }
    };
  }
}

function renderActiveView() {
  if (state.view === "inicio") renderHomeView();
  else {
    const ticker = document.getElementById("ticker-clubs");
    if (ticker && !ticker.innerHTML && state.teams.length) renderHomeView();
  }
  if (state.view === "competiciones") renderCompetitionsView();
  else if (state.view === "clubes") renderClubsView();
  else if (state.view === "mercado") renderMarketView();
  else if (state.view === "premios") renderAwardsView();
  else if (state.view === "noticias") renderNewsView();
  else if (state.view === "amistosos") renderAmistososView();
  else if (state.view === "admin") renderAdminView();
  refreshVisualPlugins();
}

// ---------- SUSCRIPCIONES ----------
function selectSeason(id) {
  state.seasonId = id;
  unsubSeason.forEach((u) => u());
  unsubStats.forEach((u) => u());
  unsubStats = [];

  unsubSeason = [
    subscribeQualificationRules(id, (list) => {
      state.qRules = list;
      renderActiveView();
    }),
    onSnapshot(
      query(collection(db, "matches"), where("seasonId", "==", id)),
      (snap) => {
        state.seasonMatches = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => Number(a.matchday) - Number(b.matchday));
        renderActiveView();
      },
    ),
    subscribeCompetitions(id, (list) => {
      state.competitions = list;
      unsubStats.forEach((u) => u());
      unsubStats = list.map((c) =>
        subscribeCompetitionStandings(
          { seasonId: id, competitionId: c.id },
          (rows) => {
            state.statsByComp.set(c.id, rows);
            renderActiveView();
          },
        ),
      );
      if (!list.some((c) => c.id === state.activeCompId)) {
        state.activeCompId = list[0]?.id || "";
        state.compViewOpen = false;
      }
      if (state.view === "competiciones") updateCompetitionHero();
      renderActiveView();
    }),
  ];
}

subscribeTeams((list) => {
  state.teams = list;
  renderActiveView();
});
subscribeLigaConfig((cfg) => {
  state.ligaConfig = cfg;
  renderActiveView();
});
subscribeJugadores(
  (list) => {
    state.jugadores = list;
    renderActiveView();
  },
  (err) => {
    showFeedback(`Error al cargar jugadores: ${err.message}`, true);
  },
);
subscribeMovimientos((list) => {
  state.movimientos = list;
  if (state.view === "admin") renderAdminView();
});
subscribeNoticias((list) => {
  state.noticias = list;
  renderActiveView();
});
subscribeAmistosos((list) => {
  state.amistosos = list;
  renderActiveView();
});

subscribeSeasons((seasons) => {
  state.seasons = seasons;
  const sel = document.getElementById("global-season-select");
  sel.innerHTML = seasons
    .map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`)
    .join("");
  if (!state.seasonId && seasons.length) selectSeason(seasons[0].id);
  else if (state.seasonId) sel.value = state.seasonId;
  sel.onchange = () => selectSeason(sel.value);
});
