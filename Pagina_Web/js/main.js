import {
  collection,
  onSnapshot,
  query,
  where,
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { db } from "./firebase.js";
import {
  calculateDynamicPrizes,
  calculateKnockoutPrizes,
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
import {
  assignTeamToDivision,
  createDivision,
  createSeason,
  removeTeamFromDivision,
  subscribeDivisions,
  subscribeMovimientos,
  subscribeSeasons,
  updateDivision,
  validateOfficialPyramidWarnings,
} from "./modules/divisions.js";
import {
  addParticipantToCompetition,
  createCompetition,
  generateCompetitionFixtures,
  removeParticipantFromCompetition,
  subscribeCompetitions,
  syncDivisionAsLeagueCompetition,
  updateCompetition,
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
  editingDivisionId: null,
  editingCompId: null,
  seasons: [],
  teams: [],
  jugadores: [],
  divisions: [],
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

function switchView(viewName, openCompId = null) {
  if (viewName === "admin" && !state.auth.isAdmin) viewName = "inicio";
  state.view = viewName;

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

  document.getElementById("nav-admin-btn").hidden = !authState.isAdmin;
  document.getElementById("news-admin-form").hidden = !authState.isAdmin;

  if (state.view === "admin" && !authState.isAdmin) switchView("inicio");
  renderActiveView();
});

// ---------- MODAL PLANTILLA CLUB ----------
const teamModal = document.getElementById("team-modal");
document.getElementById("close-team-modal").onclick = () =>
  teamModal.classList.remove("active");

window.openTeamModal = (teamId) => {
  const team = state.teams.find((t) => t.id === teamId);
  if (!team) return;
  const jugMap = new Map(state.jugadores.map((j) => [j.discordId, j]));
  const roster = (team.playerIds || [])
    .map((pid) => jugMap.get(pid))
    .filter(Boolean);
  const divs = state.divisions
    .filter((d) => (d.teamIds || []).includes(team.id))
    .map((d) => d.name);

  document.getElementById("team-modal-body").innerHTML = `
        <div style="display:flex;align-items:center;gap:12px;">
            ${safeUrl(team.logoUrl) ? `<img class="team-logo-mini" style="width:48px;height:48px;" src="${esc(safeUrl(team.logoUrl))}" alt="">` : `<span class="team-logo-mini" style="width:48px;height:48px;">${esc(team.name.slice(0, 2).toUpperCase())}</span>`}
            <div>
                <h3>${esc(team.name)}</h3>
                <div class="field-help">${divs.length ? esc(divs.join(", ")) : "Sin división"} · Partidos asignados: ${(team.matchIds || []).length}</div>
            </div>
        </div>
        <div class="${Number(team.presupuesto) < 0 ? "debt-text" : "ok-text"}">Presupuesto: ${eur(team.presupuesto)}</div>
        <div><strong>Plantilla (${roster.length} / ${team.maxJugadores ?? 12}, mínimo ${team.minJugadores ?? 8})</strong></div>
        <div style="display:grid;gap:8px;">
            ${
              roster
                .map(
                  (p) => `
                <div class="admin-item-card" style="padding:10px 12px;">
                    <div class="admin-item-row">
                        <div>
                            <strong>${esc(p.apodo || p.robloxUser)}</strong> · ${esc(p.posicion)} · ${esc(p.rango)}
                            <div class="field-help">Discord: ${esc(p.discordUser)} · Roblox: ${esc(p.robloxUser)}</div>
                        </div>
                        <div style="text-align:right;font-size:12px;">
                            <strong>${eur(p.valor)}</strong>
                            <div class="field-help">G: ${p.stats?.goles || 0} · A: ${p.stats?.asistencias || 0} · P: ${p.stats?.paradas || 0}</div>
                        </div>
                    </div>
                </div>
            `,
                )
                .join("") ||
              '<p class="field-help">Sin jugadores registrados.</p>'
            }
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
  const topScorers = [...state.jugadores]
    .filter((j) => (j.stats?.goles || 0) > 0)
    .sort((a, b) => (b.stats?.goles || 0) - (a.stats?.goles || 0))
    .slice(0, 5);
  const topMarket = [...state.jugadores]
    .sort((a, b) => (Number(b.valor) || 0) - (Number(a.valor) || 0))
    .slice(0, 5);
  const awards = computeSeasonAwards({
    jugadores: state.jugadores,
    teams: state.teams,
    divisions: state.divisions,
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
              val: `${j.stats?.goles || 0} goles`,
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
  const filtered = state.teams.filter(
    (t) => !q || t.name.toLowerCase().includes(q),
  );

  document.getElementById("clubs-directory-grid").innerHTML =
    filtered
      .map((t) => {
        const divNames =
          state.divisions
            .filter((d) => (d.teamIds || []).includes(t.id))
            .map((d) => d.name)
            .join(", ") || "Sin división";
        const logo = safeUrl(t.logoUrl);
        return `
            <article class="club-dir-card" style="border-top-color:${esc(t.primaryColor || "#ff4b44")};" onclick="openTeamModal('${esc(t.id)}')">
                <div style="display:flex;align-items:center;gap:12px;">
                    ${logo ? `<img class="team-logo-mini" style="width:42px;height:42px;" src="${esc(logo)}" alt="">` : `<span class="team-logo-mini" style="width:42px;height:42px;">${esc(t.name.slice(0, 2).toUpperCase())}</span>`}
                    <div>
                        <strong style="font-size:15px;">${esc(t.name)}</strong>
                        <div class="field-help">${esc(divNames)}</div>
                    </div>
                </div>
                <div style="display:flex;justify-content:space-between;font-size:12px;border-top:1px solid var(--border-color);padding-top:10px;font-variant-numeric:tabular-nums;">
                    <span>Plantilla: <strong>${(t.playerIds || []).length}/${t.maxJugadores ?? 12}</strong></span>
                    <span>Partidos: <strong>${(t.matchIds || []).length}</strong></span>
                    <span class="${Number(t.presupuesto) < 0 ? "debt-text" : "ok-text"}">${eur(t.presupuesto)}</span>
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

  document.getElementById("comp-viewer-meta").textContent =
    `${comp.participantTeamIds?.length || 0}/${comp.maxParticipants || "—"} clubes · ${comp.isDoubleRound ? "Ida y vuelta" : "Una vuelta"}`;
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
    const div = comp.divisionId
      ? state.divisions.find((d) => d.id === comp.divisionId)
      : null;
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
  [...compMatches]
    .sort((a, b) => Number(a.matchday) - Number(b.matchday))
    .forEach((m) => {
      const key = `${m.stage}|${m.matchday}`;
      if (!stageLabels.has(key)) {
        stageKeys.push(key);
        stageLabels.set(
          key,
          comp.format === "ROUND_ROBIN"
            ? `Jornada ${m.matchday}`
            : `${m.stage} · Jornada ${m.matchday}`,
        );
      }
    });

  const stageSel = document.getElementById("viewer-stage-filter");
  const prevBtn = document.getElementById("viewer-md-prev");
  const nextBtn = document.getElementById("viewer-md-next");

  if (!stageKeys.includes(state.viewerStageKey)) {
    const activeTarget = stageKeys.find((k) =>
      k.endsWith(`|${comp.currentMatchday || 1}`),
    );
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

  const renderFilteredMatches = () => {
    const idx = stageKeys.indexOf(state.viewerStageKey);
    if (prevBtn) prevBtn.disabled = idx <= 0;
    if (nextBtn) nextBtn.disabled = idx < 0 || idx >= stageKeys.length - 1;
    const filtered = state.viewerStageKey
      ? compMatches.filter(
          (m) => `${m.stage}|${m.matchday}` === state.viewerStageKey,
        )
      : [];
    document.getElementById("viewer-matches-list").innerHTML =
      filtered.map((m) => renderMatchCardHtml(m, teamRankMap)).join("") ||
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

  const stageOrder = [
    "DIECISEISAVOS",
    "OCTAVOS",
    "CUARTOS",
    "SEMIFINAL",
    "FINAL",
  ];
  const stages = stageOrder.filter((s) =>
    compMatches.some((m) => m.stage === s),
  );
  const canEdit = state.auth.canEditMatches;

  const buildIncEditor = (m, hName, aName) => {
    if (!canEdit || !state.openIncMatchIds.has(m.id)) return "";
    const playerOpts = (teamId, selId = "") =>
      (teamsMap.get(teamId)?.playerIds || [])
        .map((pid) => {
          const j = jugMap.get(pid);
          return `<option value="${esc(pid)}" ${pid === selId ? "selected" : ""}>${esc(j?.apodo || j?.robloxUser || pid)}</option>`;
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
                <label class="inc-stat-cell">GOL <input class="v-inc-g" type="number" min="0" value="${ev.goles || 0}"></label>
                <label class="inc-stat-cell">ASI <input class="v-inc-a" type="number" min="0" value="${ev.asistencias || 0}"></label>
                <label class="inc-stat-cell">PAR <input class="v-inc-s" type="number" min="0" value="${ev.paradas || 0}"></label>
                <button type="button" class="btn sec sm" onclick="this.closest('.v-inc-row').remove()">×</button>
            </div>`,
      )
      .join("");

    return `<div class="inc-box" style="color:var(--text-main);">
            <div data-vinc-rows="${esc(m.id)}" style="display:grid;gap:8px;">${rows}</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn sec sm" data-vadd-inc="${esc(m.id)}">+ Jugador</button>
                <button type="button" class="btn sm" data-vsave-inc="${esc(m.id)}">Guardar incidencias</button>
            </div>
        </div>`;
  };

  const finalMatch = compMatches.find((m) => m.stage === "FINAL");
  const champName = finalMatch?.winnerTeamId
    ? teamsMap.get(finalMatch.winnerTeamId)?.name || finalMatch.winnerTeamId
    : "Por definir";

  const colsHtml = stages
    .map((st) => {
      const stMatches = compMatches.filter((m) => m.stage === st);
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
            const legLabel = leg2
              ? idx === 0
                ? "Ida"
                : "Vuelta"
              : "Partido único";
            const evs = m.events || [];
            const sumOpen = state.openSummaryIds.has(m.id);

            return `
                    <div class="ko-leg-block">
                        <div class="ko-leg-title">${esc(hN)} vs ${esc(aN)}</div>
                        <div class="ko-leg-row">
                            <span class="ko-leg-sub">${legLabel} · ${esc(hN)} / ${esc(aN)}</span>
                            <div class="ko-scores">
                                <input class="ko-score-input" type="number" min="0" data-vhs="${esc(m.id)}" value="${m.homeScore ?? ""}" ${!(canEdit && ready) ? "disabled" : ""}>
                                <input class="ko-score-input" type="number" min="0" data-vas="${esc(m.id)}" value="${m.awayScore ?? ""}" ${!(canEdit && ready) ? "disabled" : ""}>
                            </div>
                        </div>
                        <button type="button" class="ko-summary-btn" data-toggle-sum="${esc(m.id)}">${sumOpen ? "▴ Ocultar resumen" : "▾ Ver resumen"}</button>
                        ${sumOpen ? `<div class="ko-summary-panel">${evs.length ? evs.map((ev) => `<div><strong>${esc(jugMap.get(ev.jugadorId)?.apodo || ev.jugadorId)}</strong> (${esc(teamsMap.get(ev.teamId)?.name || "")}): ${ev.goles}G ${ev.asistencias}A ${ev.paradas}P</div>`).join("") : "<span>Sin incidencias registradas</span>"}</div>` : ""}
                        ${
                          canEdit && ready
                            ? `<div class="ko-admin-actions">
                            <button class="btn sm" data-vsave="${esc(m.id)}">Guardar</button>
                            <button class="btn sec sm" data-vwo="${esc(m.id)}|HOME">WO L</button>
                            <button class="btn sec sm" data-vwo="${esc(m.id)}|AWAY">WO V</button>
                            <button class="btn sec sm" data-vinc="${esc(m.id)}">Inc. (${evs.length})</button>
                            <button class="btn sec sm" data-vreset="${esc(m.id)}">Anular</button>
                        </div>`
                            : ""
                        }
                        ${buildIncEditor(m, hN, aN)}
                    </div>`;
          };

          const lastLeg = leg2 || leg1;
          const winnerName = winnerId
            ? teamsMap.get(winnerId)?.name || winnerId
            : "";

          return `
                <div class="ko-tie-card">
                    ${legs.map(renderLegBlock).join("")}
                    <div class="ko-tie-footer">
                        ${globalText ? `<span>${esc(globalText)}</span>` : ""}
                        ${
                          canEdit && isTiedTie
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
        st === "FINAL"
          ? `<div class="ko-final-stack">${tiesHtml}<div class="champion-box"><span>CAMPEÓN</span><h4>${esc(champName)}</h4></div></div>`
          : tiesHtml;

      return `<div class="ko-round-col"><div class="ko-round-title">${esc(st)}</div><div class="ko-round-matches">${innerContent}</div></div>`;
    })
    .join("");

  board.innerHTML = colsHtml;
  bindViewerMatchEvents(compMatches);
}

function renderMatchCardHtml(m, teamRankMap = new Map()) {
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
  const canEdit = state.auth.canEditMatches && ready;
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
        : "status-pending";

  const playerOpts = (teamId, selId = "") =>
    (teamsMap.get(teamId)?.playerIds || [])
      .map((pid) => {
        const j = jugMap.get(pid);
        return `<option value="${esc(pid)}" ${pid === selId ? "selected" : ""}>${esc(j?.apodo || j?.robloxUser || pid)}</option>`;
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
            <label class="inc-stat-cell">GOL <input class="v-inc-g" type="number" min="0" value="${ev.goles || 0}"></label>
            <label class="inc-stat-cell">ASI <input class="v-inc-a" type="number" min="0" value="${ev.asistencias || 0}"></label>
            <label class="inc-stat-cell">PAR <input class="v-inc-s" type="number" min="0" value="${ev.paradas || 0}"></label>
            <button type="button" class="btn sec sm" onclick="this.closest('.v-inc-row').remove()">×</button>
        </div>`,
    )
    .join("");

  const homeEvs = evs.filter((e) => e.teamId === m.homeTeamId);
  const awayEvs = evs.filter((e) => e.teamId === m.awayTeamId);
  const formatEvSide = (list) =>
    list.length
      ? list
          .map(
            (ev) =>
              `<div><strong>${esc(jugMap.get(ev.jugadorId)?.apodo || ev.jugadorId)}</strong>: ${ev.goles}G ${ev.asistencias}A ${ev.paradas}P</div>`,
          )
          .join("")
      : '<span class="field-help">Sin incidencias</span>';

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
                    <span class="pill-badge ${statusCls}">${esc(m.status)}</span>
                    <div style="display:flex;align-items:center;gap:6px;">
                        <input class="score-input" type="number" min="0" data-vhs="${esc(m.id)}" value="${m.homeScore ?? ""}" ${!canEdit ? "disabled" : ""}>
                        <strong>:</strong>
                        <input class="score-input" type="number" min="0" data-vas="${esc(m.id)}" value="${m.awayScore ?? ""}" ${!canEdit ? "disabled" : ""}>
                    </div>
                    <button type="button" class="btn sec sm" data-toggle-sum="${esc(m.id)}">${sumOpen ? "▴ Ocultar resumen" : "▾ Ver resumen"}</button>
                    ${
                      canEdit && isTied
                        ? `<select data-vpen="${esc(m.id)}" style="width:auto;">
                        <option value="">Ganador penales...</option>
                        <option value="${esc(m.homeTeamId)}" ${m.winnerTeamId === m.homeTeamId ? "selected" : ""}>${esc(hName)}</option>
                        <option value="${esc(m.awayTeamId)}" ${m.winnerTeamId === m.awayTeamId ? "selected" : ""}>${esc(aName)}</option>
                    </select>`
                        : ""
                    }
                    ${
                      canEdit
                        ? `<div style="display:flex;gap:4px;flex-wrap:wrap;justify-content:center;">
                        <button class="btn sm" data-vsave="${esc(m.id)}">Guardar</button>
                        <button class="btn sec sm" data-vwo="${esc(m.id)}|HOME">WO L</button>
                        <button class="btn sec sm" data-vwo="${esc(m.id)}|AWAY">WO V</button>
                        <button class="btn sec sm" data-vinc="${esc(m.id)}">Inc. (${evs.length})</button>
                        <button class="btn sec sm" data-vreset="${esc(m.id)}">Anular</button>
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
                <div><strong>${esc(hName)}</strong>${formatEvSide(homeEvs)}</div>
                <div><strong>${esc(aName)}</strong>${formatEvSide(awayEvs)}</div>
            </div>`
                : ""
            }
            ${
              canEdit
                ? `<div class="inc-box" ${state.openIncMatchIds.has(m.id) ? "" : "hidden"}>
                <div data-vinc-rows="${esc(m.id)}" style="display:grid;gap:8px;">${incRows}</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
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
        return `<option value="${esc(pid)}">${esc(j?.apodo || j?.robloxUser || pid)}</option>`;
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
                <label class="inc-stat-cell">GOL <input class="v-inc-g" type="number" min="0" value="0"></label>
                <label class="inc-stat-cell">ASI <input class="v-inc-a" type="number" min="0" value="0"></label>
                <label class="inc-stat-cell">PAR <input class="v-inc-s" type="number" min="0" value="0"></label>
                <button type="button" class="btn sec sm" onclick="this.closest('.v-inc-row').remove()">×</button>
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
            .map((r) => ({
              teamId: r.querySelector(".v-inc-team").value,
              jugadorId: r.querySelector(".v-inc-player").value,
              goles: Number(r.querySelector(".v-inc-g").value) || 0,
              asistencias: Number(r.querySelector(".v-inc-a").value) || 0,
              paradas: Number(r.querySelector(".v-inc-s").value) || 0,
            }))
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
function renderMarketView() {
  const divSel = document.getElementById("mk-div");
  const prevDiv = divSel.value;
  divSel.innerHTML =
    '<option value="">Todas</option>' +
    state.divisions
      .map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`)
      .join("");
  divSel.value = prevDiv;

  const teamsMap = new Map(state.teams.map((t) => [t.id, t]));
  const enriched = state.jugadores.map((j) =>
    enrichPlayerForMarket(j, teamsMap, state.divisions),
  );
  const list = filterMarketPlayers(enriched, {
    search: document.getElementById("mk-search").value,
    divisionId: divSel.value,
    position: document.getElementById("mk-pos").value,
    estado: document.getElementById("mk-estado").value,
    rango: document.getElementById("mk-rango").value,
    order: document.getElementById("mk-order").value,
  });

  document.getElementById("market-total-badge").textContent =
    `${list.length} jugadores`;
  document.getElementById("market-players-grid").innerHTML =
    list
      .map((p) => {
        const st = formatEstadoMeta(p.estado);
        return `
        <article class="market-card">
            <div style="display:flex;align-items:center;gap:10px;">
                ${safeUrl(p.teamLogo) ? `<img class="team-logo-mini" style="width:40px;height:40px;" src="${esc(safeUrl(p.teamLogo))}" alt="">` : `<span class="team-logo-mini" style="width:40px;height:40px;">${esc(p.teamName.slice(0, 2).toUpperCase())}</span>`}
                <div>
                    <div class="meta-label">${esc(p.teamName)}</div>
                    <h4 style="margin:0;">${esc(p.apodo || p.robloxUser)}</h4>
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
            <div style="display:flex;justify-content:space-between;align-items:end;border-top:1px solid var(--border-color);padding-top:8px;">
                <div><div class="meta-label">VALOR</div><div style="font-weight:900;color:var(--laliga-red);font-size:16px;">${eur(p.valorCalculado)}</div></div>
                <div style="text-align:right;"><div class="meta-label">CLÁUSULA</div><div style="font-weight:800;font-size:13px;">${eur(p.clausulaCalculada)}</div></div>
            </div>
        </article>`;
      })
      .join("") || "<p>No hay jugadores que coincidan con el filtro.</p>";
}
["mk-search", "mk-div", "mk-pos", "mk-estado", "mk-rango", "mk-order"].forEach(
  (id) => {
    document
      .getElementById(id)
      .addEventListener(
        id === "mk-search" ? "input" : "change",
        renderMarketView,
      );
  },
);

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
  const metaInfo = {
    balon: {
      title: "Balón de Oro",
      sub: "Mejor jugador de la temporada",
      crit: "Suma Goles × 3 + Asistencias × 2 en competiciones oficiales, más bonificaciones por títulos y subcampeonatos.",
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
      sub: "Mejor portero de la temporada",
      crit: "Suma atajadas oficiales × 10 más bonificaciones por títulos oficiales del club.",
    },
    equipo: {
      title: "Mejor Equipo",
      sub: "Mejor club de la temporada",
      crit: "Puntuación por rendimiento oficial: Victorias × 35 + Empates × 12 − Derrotas × 10 + Goles × 2 + bonos por títulos.",
    },
  }[state.awardTab];

  document.getElementById("award-card-title").textContent = metaInfo.title;
  document.getElementById("award-card-subtitle").textContent = metaInfo.sub;

  const critBox = document.getElementById("premios-criterios-box");
  critBox.hidden = !state.showCriterios;
  critBox.textContent = metaInfo.crit;

  const awards = computeSeasonAwards({
    jugadores: state.jugadores,
    teams: state.teams,
    divisions: state.divisions,
    competitions: state.competitions,
    matches: state.seasonMatches,
    statsByCompetition: state.statsByComp,
    ligaConfig: state.ligaConfig,
  });
  const list = awards[state.awardTab] || [];
  const valFn = {
    balon: (p) =>
      `${p.balonScore} pts (${p.goles}G · ${p.asistencias}A${p.bonus ? ` · +${p.bonus} títulos` : ""})`,
    bota: (p) => `${p.goles} goles`,
    plata: (p) => `${p.asistencias} asistencias`,
    guante: (p) => `${p.guanteScore} pts (${p.paradas} paradas)`,
    equipo: (t) =>
      `${t.score} pts (${t.pj} PJ · ${t.wins}G-${t.draws}E-${t.losses}P)`,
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
      .forEach((b) => b.classList.toggle("sec", b !== btn));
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
                        ${state.auth.isAdmin ? `<button class="btn sec sm" data-del-news="${esc(n.id)}">Eliminar</button>` : ""}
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

function renderAmistososView() {
  const teamsMap = new Map(state.teams.map((t) => [t.id, t]));
  const filtered = state.amistosos.filter(
    (a) => state.amisFilter === "ALL" || a.status === state.amisFilter,
  );

  document.getElementById("amistosos-list").innerHTML =
    filtered
      .map((a) => {
        const hT = teamsMap.get(a.homeTeamId);
        const aT = teamsMap.get(a.awayTeamId);
        const h = hT?.name || a.homeTeamId;
        const v = aT?.name || a.awayTeamId;
        const statusCls =
          a.status === "PLAYED" ? "status-played" : "status-pending";
        return `
            <div class="match-card">
                ${safeUrl(hT?.logoUrl) ? `<div class="fixture-crest-bg home"><img src="${esc(safeUrl(hT.logoUrl))}" alt=""></div>` : ""}
                ${safeUrl(aT?.logoUrl) ? `<div class="fixture-crest-bg away"><img src="${esc(safeUrl(aT.logoUrl))}" alt=""></div>` : ""}
                <div class="match-main-row">
                    <div class="match-team home"><span>${esc(h)}</span>${safeUrl(hT?.logoUrl) ? `<img class="team-logo-mini" src="${esc(safeUrl(hT.logoUrl))}" alt="">` : ""}</div>
                    <div class="match-center">
                        <span class="pill-badge ${statusCls}">AMISTOSO · ${esc(a.status)}</span>
                        <div style="display:flex;gap:6px;align-items:center;">
                            <input class="score-input" type="number" min="0" data-ahs="${esc(a.id)}" value="${a.homeScore ?? ""}" ${!state.auth.canEditMatches ? "disabled" : ""}>
                            <strong>:</strong>
                            <input class="score-input" type="number" min="0" data-aas="${esc(a.id)}" value="${a.awayScore ?? ""}" ${!state.auth.canEditMatches ? "disabled" : ""}>
                        </div>
                        ${state.auth.canEditMatches ? `<button class="btn sm" data-asave="${esc(a.id)}">Guardar marcador</button>` : ""}
                    </div>
                    <div class="match-team">${safeUrl(aT?.logoUrl) ? `<img class="team-logo-mini" src="${esc(safeUrl(aT.logoUrl))}" alt="">` : ""}<span>${esc(v)}</span></div>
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
        });
        showFeedback("Amistoso actualizado.");
      } catch (e) {
        showFeedback(e.message, true);
      }
    };
  });
}

// ---------- PANEL ADMIN UNIFICADO ----------
document.querySelectorAll("#admin-subtabs .tab-btn").forEach((btn) => {
  btn.onclick = () => {
    state.adminTab = btn.dataset.atab;
    document
      .querySelectorAll("#admin-subtabs .tab-btn")
      .forEach((b) => b.classList.toggle("active", b === btn));
    [
      "clubs",
      "divisions",
      "competitions",
      "rules",
      "amistosos",
      "economy",
      "config",
      "backup",
    ].forEach((t) => {
      document.getElementById(`atab-${t}`).hidden = t !== state.adminTab;
    });
    renderAdminView();
    refreshVisualPlugins();
  };
});

function renderAdminView() {
  if (!state.auth.isAdmin) return;
  const teamsMap = new Map(state.teams.map((t) => [t.id, t]));
  const jugMap = new Map(state.jugadores.map((j) => [j.discordId, j]));
  const freePlayers = state.jugadores.filter((j) => !j.teamId);

  if (state.adminTab === "clubs") {
    const editingTeam = state.editingTeamId
      ? teamsMap.get(state.editingTeamId)
      : null;
    const freeOpts =
      '<option value="">-- Jugador libre --</option>' +
      freePlayers
        .map(
          (j) =>
            `<option value="${esc(j.discordId)}">${esc(j.apodo || j.robloxUser)} (${esc(j.posicion)} · ${esc(j.rango)})</option>`,
        )
        .join("");

    document.getElementById("atab-clubs").innerHTML = `
            <h3>${editingTeam ? `Editando Club: ${esc(editingTeam.name)}` : "Crear Club"}</h3>
            <p class="field-help" style="margin:4px 0 12px;">Crea clubes independientes y asigna sus jugadores respetando su tope máximo.</p>
            <form id="adm-team-form" class="form-grid-2" style="margin-bottom:18px;">
                <label>Nombre del club <input id="adm-t-name" value="${esc(editingTeam?.name || "")}" required></label>
                <label>Discord Role ID <input id="adm-t-role" value="${esc(editingTeam?.discordRoleId || "")}" placeholder="ID del rol en Discord"><span class="field-help">Vincula el rol del club con el bot.</span></label>
                <label>Color primario <input id="adm-t-color" type="color" value="${esc(editingTeam?.primaryColor || "#ff4b44")}"></label>
                <label>URL Escudo <input id="adm-t-logo" value="${esc(editingTeam?.logoUrl || "")}" placeholder="https://..."></label>
                <label>Subir escudo (Cloudinary) <input id="adm-t-file" type="file" accept="image/*"></label>
                <label>Mínimo de jugadores <input id="adm-t-min" type="number" min="1" value="${editingTeam?.minJugadores ?? 8}"></label>
                <label>Máximo de jugadores <input id="adm-t-max" type="number" min="1" value="${editingTeam?.maxJugadores ?? 12}"><span class="field-help">Tope estricto al fichar o asignar jugadores.</span></label>
                <div style="display:flex;gap:8px;align-items:end;flex-wrap:wrap;">
                    <button type="button" id="adm-t-up" class="btn sec">Subir imagen</button>
                    <button type="submit" class="btn">${editingTeam ? "Guardar cambios" : "Crear club"}</button>
                    ${editingTeam ? '<button type="button" id="adm-t-cancel" class="btn sec">Cancelar</button>' : ""}
                </div>
            </form>
            <div style="display:grid;gap:10px;">
                ${state.teams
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
                                <button class="btn sec sm" data-adm-del-team="${esc(t.id)}">Eliminar</button>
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
                  .join("")}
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

  if (state.adminTab === "divisions") {
    const editingDiv = state.editingDivisionId
      ? state.divisions.find((d) => d.id === state.editingDivisionId)
      : null;
    const warnings = validateOfficialPyramidWarnings(state.divisions);

    document.getElementById("atab-divisions").innerHTML = `
            <h3>${editingDiv ? `Editando División: ${esc(editingDiv.name)}` : "Crear División"}</h3>
            <p class="field-help" style="margin:4px 0 12px;">El bono de ingreso se suma al inscribir un club y se descuenta si sale (puede generar deuda).</p>
            <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap;">
                <input id="adm-s-name" placeholder="Nueva temporada..." style="max-width:240px;">
                <button id="adm-s-add" class="btn sec">Crear Temporada</button>
            </div>
            <form id="adm-div-form" class="form-grid-2" style="margin-bottom:16px;">
                <label>Nombre <input id="adm-d-name" value="${esc(editingDiv?.name || "")}" required></label>
                <label>Tier <input id="adm-d-tier" type="number" min="1" value="${editingDiv?.tier ?? 1}"><span class="field-help">1 = Primera, 2 = Segunda, etc.</span></label>
                <label>N.º de equipos (PAR) <input id="adm-d-num" type="number" min="2" value="${editingDiv?.numeroEquipos ?? 8}"><span class="field-help">Siempre par (>= 2).</span></label>
                <label>Bono por ingreso (€) <input id="adm-d-budget" type="number" min="0" value="${editingDiv?.presupuestoIngreso ?? 100000000}"></label>
                <label>Ascensos <input id="adm-d-asc" type="number" min="0" value="${editingDiv?.ascensos ?? 0}"></label>
                <label>Descensos <input id="adm-d-desc" type="number" min="0" value="${editingDiv?.descensos ?? 2}"></label>
                <label style="display:flex;align-items:center;gap:8px;"><input id="adm-d-oficial" type="checkbox" ${editingDiv ? (editingDiv.esOficial ? "checked" : "") : "checked"}> División oficial</label>
                <div style="display:flex;gap:8px;align-items:end;flex-wrap:wrap;">
                    <button type="submit" class="btn">${editingDiv ? "Guardar cambios" : "Crear división"}</button>
                    ${editingDiv ? '<button type="button" id="adm-d-cancel" class="btn sec">Cancelar</button>' : ""}
                </div>
            </form>
            ${warnings.length ? `<div class="admin-item-card debt-text">${warnings.map(esc).join("<br>")}</div>` : ""}
            <div style="display:grid;gap:10px;">
                ${state.divisions
                  .map((d) => {
                    const avail = state.teams.filter(
                      (t) => !(d.teamIds || []).includes(t.id),
                    );
                    const linked = state.competitions.some(
                      (c) => c.id === (d.competitionId || d.id),
                    );
                    return `<div class="admin-item-card">
                        <div class="admin-item-row">
                            <div>
                                <strong>${esc(d.name)}</strong> (${(d.teamIds || []).length}/${d.numeroEquipos})
                                <div class="field-help">Tier ${d.tier} · Ingreso ${eur(d.presupuestoIngreso)} · Asc: ${d.ascensos} / Desc: ${d.descensos}</div>
                            </div>
                            <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                <button class="btn sec sm" data-adm-edit-div="${esc(d.id)}">Editar</button>
                                ${!linked ? `<button class="btn sec sm" data-adm-sync-div="${esc(d.id)}">Crear bloque visible</button>` : '<span class="pill-badge">Visible en Ligas</span>'}
                            </div>
                        </div>
                        <div style="display:flex;gap:6px;flex-wrap:wrap;">
                            ${(d.teamIds || []).map((tid) => `<span class="pill-badge">${esc(teamsMap.get(tid)?.name || tid)} <button style="border:0;background:none;color:inherit;cursor:pointer;" data-adm-rem-dt="${esc(d.id)}|${esc(tid)}">×</button></span>`).join("")}
                        </div>
                        <div style="display:flex;gap:8px;flex-wrap:wrap;">
                            <select data-adm-sel-dt="${esc(d.id)}" style="flex:1;min-width:180px;">${avail.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")}</select>
                            <button class="btn sec sm" data-adm-add-dt="${esc(d.id)}">Inscribir club</button>
                        </div>
                    </div>`;
                  })
                  .join("")}
            </div>`;
    document.getElementById("adm-s-add").onclick = async () => {
      try {
        const s = await createSeason(
          document.getElementById("adm-s-name").value,
        );
        state.seasonId = s.id;
        showFeedback("Temporada creada.");
      } catch (e) {
        showFeedback(e.message, true);
      }
    };
    if (editingDiv)
      document.getElementById("adm-d-cancel").onclick = () => {
        state.editingDivisionId = null;
        renderAdminView();
      };
    document.getElementById("adm-div-form").onsubmit = async (e) => {
      e.preventDefault();
      try {
        const payload = {
          seasonId: state.seasonId,
          name: document.getElementById("adm-d-name").value,
          tier: Number(document.getElementById("adm-d-tier").value),
          numeroEquipos: Number(document.getElementById("adm-d-num").value),
          presupuestoIngreso: Number(
            document.getElementById("adm-d-budget").value,
          ),
          ascensos: Number(document.getElementById("adm-d-asc").value),
          descensos: Number(document.getElementById("adm-d-desc").value),
          esOficial: document.getElementById("adm-d-oficial").checked,
        };
        if (state.editingDivisionId) {
          await updateDivision(state.editingDivisionId, payload);
          state.editingDivisionId = null;
          showFeedback("División actualizada.");
        } else {
          await createDivision(payload);
          showFeedback("División creada.");
        }
      } catch (err) {
        showFeedback(err.message, true);
      }
    };
    document.querySelectorAll("[data-adm-edit-div]").forEach((b) => {
      b.onclick = () => {
        state.editingDivisionId = b.dataset.admEditDiv;
        renderAdminView();
      };
    });
    document.querySelectorAll("[data-adm-sync-div]").forEach((b) => {
      b.onclick = async () => {
        try {
          await syncDivisionAsLeagueCompetition({
            division: state.divisions.find(
              (x) => x.id === b.dataset.admSyncDiv,
            ),
          });
          showFeedback("Bloque de liga activado.");
        } catch (e) {
          showFeedback(e.message, true);
        }
      };
    });
    document.querySelectorAll("[data-adm-add-dt]").forEach((b) => {
      b.onclick = async () => {
        try {
          const did = b.dataset.admAddDt;
          await assignTeamToDivision({
            divisionId: did,
            teamId: document.querySelector(
              `[data-adm-sel-dt="${CSS.escape(did)}"]`,
            ).value,
            seasonId: state.seasonId,
          });
          showFeedback("Club inscrito y presupuesto sumado.");
        } catch (e) {
          showFeedback(e.message, true);
        }
      };
    });
    document.querySelectorAll("[data-adm-rem-dt]").forEach((b) => {
      b.onclick = async () => {
        try {
          const [did, tid] = b.dataset.admRemDt.split("|");
          await removeTeamFromDivision({ divisionId: did, teamId: tid });
          showFeedback("Club retirado.");
        } catch (e) {
          showFeedback(e.message, true);
        }
      };
    });
  }

  if (state.adminTab === "competitions") {
    const compMap = new Map(state.competitions.map((c) => [c.id, c]));
    const editingComp = state.editingCompId
      ? compMap.get(state.editingCompId)
      : null;
    const tv = editingComp?.themeVars || {};
    const pr = editingComp?.premios || {};

    document.getElementById("atab-competitions").innerHTML = `
            <h3>${editingComp ? `Editando Competición: ${esc(editingComp.name)}` : "Crear Competición o Torneo"}</h3>
            <p class="field-help" style="margin:4px 0 12px;">Configura formato, tema visual (Champions, Europa o Custom Cup personalizado) y reparto dinámico de premios.</p>
            <form id="adm-comp-form" class="form-grid-2" style="margin-bottom:18px;">
                <label>Nombre <input id="ac-name" value="${esc(editingComp?.name || "")}" required></label>
                <label>Tipo <select id="ac-type"><option value="CUP" ${editingComp?.type === "CUP" ? "selected" : ""}>Copa</option><option value="LEAGUE" ${editingComp?.type === "LEAGUE" ? "selected" : ""}>Liga</option></select></label>
                <label>Formato <select id="ac-format"><option value="KNOCKOUT" ${editingComp?.format === "KNOCKOUT" ? "selected" : ""}>Eliminación Directa</option><option value="ROUND_ROBIN" ${editingComp?.format === "ROUND_ROBIN" ? "selected" : ""}>Round Robin</option><option value="GROUP_AND_KNOCKOUT" ${editingComp?.format === "GROUP_AND_KNOCKOUT" ? "selected" : ""}>Grupos + Eliminación</option></select></label>
                <label>Cupos máximos <input id="ac-max" type="number" min="2" value="${editingComp?.maxParticipants ?? 8}"><span class="field-help">En eliminación directa usa 2, 4, 8, 16 o 32.</span></label>
                <label>Tema visual <select id="ac-theme"><option value="custom-cup" ${editingComp?.themeSlug === "custom-cup" ? "selected" : ""}>Custom Cup (Personalizado)</option><option value="champions" ${editingComp?.themeSlug === "champions" ? "selected" : ""}>Champions League</option><option value="europa" ${editingComp?.themeSlug === "europa" ? "selected" : ""}>Europa League</option><option value="laliga" ${editingComp?.themeSlug === "laliga" ? "selected" : ""}>LaLiga</option></select></label>
                <label>Bono ingreso (€) <input id="ac-ing" type="number" min="0" value="${pr.porIngreso ?? 20000000}"><span class="field-help">Se suma al inscribir un club.</span></label>
                <label>Máximo Campeón (€) <input id="ac-prize" type="number" min="0" value="${pr.maxCampeon ?? 50000000}"></label>
                <label>Variable de control (0–1) <input id="ac-fac" type="number" step="0.05" min="0" max="1" value="${pr.factorControl ?? 0.6}"><span class="field-help">Ej. 0.6 = cada puesto/ronda cobra el 60% del anterior.</span></label>
                <label>Premio Victoria (€) <input id="ac-win" type="number" min="0" value="${pr.victoria ?? 2000000}"></label>
                <label>Premio Empate (€) <input id="ac-draw" type="number" min="0" value="${pr.empate ?? 1000000}"></label>
                <label>Fondo principal (Custom Cup) <input id="ac-pbg" type="color" value="${esc(tv.primaryBg || "#141824")}"></label>
                <label>Color acento (Custom Cup) <input id="ac-acc" type="color" value="${esc(tv.accentColor || "#ff4b44")}"></label>
                <label>Color borde (Custom Cup) <input id="ac-brd" type="color" value="${esc(tv.cardBorder || "#334155")}"></label>
                <label>URL Logo copa <input id="ac-logo" value="${esc(tv.logoUrl || "")}" placeholder="https://..."></label>
                <label>Subir Logo (Cloudinary) <input id="ac-logo-file" type="file" accept="image/*"></label>
                <label>URL Fondo banner <input id="ac-bg" value="${esc(tv.bannerBgUrl || "")}" placeholder="https://..."></label>
                <label>Subir Fondo (Cloudinary) <input id="ac-bg-file" type="file" accept="image/*"></label>
                <label>URL Música entrada (.mp3) <input id="ac-audio" value="${esc(tv.audioUrl || "")}" placeholder="https://..."></label>
                <label>Subir Audio (Cloudinary) <input id="ac-audio-file" type="file" accept="audio/*"></label>
                <label style="display:flex;align-items:center;gap:8px;"><input id="ac-double" type="checkbox" ${editingComp?.isDoubleRound ? "checked" : ""}> Ida y vuelta</label>
                <div id="adm-prize-preview" style="grid-column:1/-1;" class="field-help"></div>
                <div style="grid-column:1/-1;display:flex;gap:8px;flex-wrap:wrap;">
                    <button type="button" id="ac-up-logo" class="btn sec sm">Subir logo</button>
                    <button type="button" id="ac-up-bg" class="btn sec sm">Subir fondo</button>
                    <button type="button" id="ac-up-audio" class="btn sec sm">Subir audio</button>
                    <button type="submit" class="btn">${editingComp ? "Guardar cambios" : "Crear competición"}</button>
                    ${editingComp ? '<button type="button" id="ac-cancel" class="btn sec">Cancelar</button>' : ""}
                </div>
            </form>
            <div style="display:grid;gap:10px;">
                ${state.competitions
                  .map((c) => {
                    const parts = c.participantTeamIds || [];
                    const avail = state.teams.filter(
                      (t) => !parts.includes(t.id),
                    );
                    return `<div class="admin-item-card">
                        <div class="admin-item-row">
                            <div>
                                <strong>${esc(c.name)}</strong>
                                <div class="field-help">${parts.length}/${c.maxParticipants || "—"} clubes · ${esc(c.format)} · Tema: ${esc(c.themeSlug)}</div>
                            </div>
                            <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                <button class="btn sec sm" data-ac-edit="${esc(c.id)}">Editar</button>
                                <button class="btn sec sm" data-ac-import="${esc(c.id)}">Importar clasificados</button>
                                <button class="btn sm" data-ac-gen="${esc(c.id)}">Generar Fixture</button>
                            </div>
                        </div>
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
        const payload = {
          seasonId: state.seasonId,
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
        renderAdminView();
      };
    });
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
          showFeedback(`Generados ${r.totalMatches} partidos.`);
        } catch (e) {
          showFeedback(e.message, true);
        }
      };
    });
  }

  if (state.adminTab === "rules") {
    const compMap = new Map(state.competitions.map((c) => [c.id, c]));
    const opts = state.competitions
      .map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`)
      .join("");
    document.getElementById("atab-rules").innerHTML = `
            <h3>Reglas de Clasificación</h3>
            <p class="field-help" style="margin:4px 0 12px;">Define qué puestos clasifican a otra competición. El panel bloquea solapamientos o exceso de cupos.</p>
            <form id="adm-qr-form" class="form-grid-2" style="margin-bottom:16px;">
                <label>Origen <select id="aqr-src">${opts}</select></label>
                <label>Destino <select id="aqr-dst">${opts}</select></label>
                <label>Puesto desde <input id="aqr-from" type="number" min="1" value="1"></label>
                <label>Puesto hasta <input id="aqr-to" type="number" min="1" value="4"></label>
                <label>Color zona <input id="aqr-col" type="color" value="#2878ff"></label>
                <label>Etiqueta <input id="aqr-lbl" placeholder="Ej. Champions League"></label>
                <div style="display:flex;align-items:end;"><button type="submit" class="btn">Guardar regla</button></div>
            </form>
            <div style="display:grid;gap:8px;">
                ${state.qRules
                  .map(
                    (
                      r,
                    ) => `<div class="admin-item-card" style="border-left:4px solid ${esc(r.badgeColor)};">
                    <div class="admin-item-row">
                        <span><strong>${esc(compMap.get(r.sourceCompetitionId)?.name || r.sourceCompetitionId)}</strong> (${r.rankFrom}.º–${r.rankTo}.º) → <strong>${esc(compMap.get(r.targetCompetitionId)?.name || r.targetCompetitionId)}</strong></span>
                        <button class="btn sec sm" data-del-qr="${esc(r.id)}">Eliminar</button>
                    </div>
                </div>`,
                  )
                  .join("")}
            </div>`;
    document.getElementById("adm-qr-form").onsubmit = async (e) => {
      e.preventDefault();
      try {
        const src = document.getElementById("aqr-src").value;
        await createQualificationRule({
          seasonId: state.seasonId,
          sourceCompetitionId: src,
          sourceDivisionId: compMap.get(src)?.divisionId || null,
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

  if (state.adminTab === "amistosos") {
    const opts = state.teams
      .map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`)
      .join("");
    document.getElementById("atab-amistosos").innerHTML = `
            <h3>Gestión de Amistosos (Solo Admin / Bot)</h3>
            <p class="field-help" style="margin:4px 0 12px;">Programa cruces manuales o sortea encuentros aleatorios. No suman puntos ni premios.</p>
            <form id="adm-amis-form" class="form-grid-2" style="margin-bottom:14px;">
                <label>Local <select id="adm-ah">${opts}</select></label>
                <label>Visitante <select id="adm-aa">${opts}</select></label>
                <div style="display:flex;align-items:end;gap:8px;flex-wrap:wrap;">
                    <button type="submit" class="btn">Programar Amistoso</button>
                    <button type="button" id="adm-amis-draw" class="btn sec">Sortear 2 partidos</button>
                </div>
            </form>
            <div style="display:grid;gap:8px;">
                ${
                  state.amistosos
                    .map(
                      (a) => `<div class="admin-item-card">
                    <div class="admin-item-row">
                        <span><strong>${esc(teamsMap.get(a.homeTeamId)?.name || a.homeTeamId)}</strong> vs <strong>${esc(teamsMap.get(a.awayTeamId)?.name || a.awayTeamId)}</strong> · <span class="pill-badge">${esc(a.status)}</span></span>
                        <button class="btn sec sm" data-adm-adel="${esc(a.id)}">Eliminar</button>
                    </div>
                </div>`,
                    )
                    .join("") ||
                  '<p class="field-help">Sin amistosos programados.</p>'
                }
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

  if (state.adminTab === "economy") {
    document.getElementById("atab-economy").innerHTML = `
            <h3>Liquidación de Premios y Movimientos</h3>
            <p class="field-help" style="margin:4px 0 12px;">Sincroniza premios de partidos registrados por Staff o liquida puestos/rondas al finalizar un torneo.</p>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;">
                <select id="aec-comp" style="flex:1;min-width:220px;">${state.competitions.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}</select>
                <button id="aec-sync" class="btn sec">Sincronizar premios partidos</button>
                <button id="aec-pay" class="btn">Liquidar premios finales</button>
            </div>
            <form id="aec-adj" class="form-grid-2" style="margin-bottom:16px;">
                <label>Club <select id="aec-team">${state.teams.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")}</select></label>
                <label>Monto € <input id="aec-monto" type="number" placeholder="Ej. -5000000 o 10000000" required></label>
                <label>Motivo <input id="aec-ref" required placeholder="Ej. Sanción administrativa"></label>
                <div style="display:flex;align-items:end;"><button type="submit" class="btn">Aplicar ajuste</button></div>
            </form>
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
  if (state.adminTab === "backup") {
    document.getElementById("atab-backup").innerHTML = `
            <h3>Respaldo Manual (.json)</h3>
            <p class="field-help" style="margin:4px 0 12px;">Descarga una copia completa de todas las colecciones nuevas antes de hacer cambios importantes.</p>
            <div style="display:grid;gap:12px;margin-bottom:24px;">
                <label style="display:flex;align-items:center;gap:8px;font-size:13px;">
                    <input id="bkp-include-legacy" type="checkbox"> Incluir también lectura de datos antiguos (liga/liga_divisiones)
                </label>
                <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
                    <button type="button" id="bkp-download" class="btn">Descargar Backup (.json)</button>
                    <input id="bkp-file" type="file" accept=".json,application/json" style="max-width:280px;">
                    <button type="button" id="bkp-restore" class="btn sec">Restaurar desde JSON</button>
                </div>
            </div>

            <div style="border-top:2px solid rgba(220,38,38,.25);padding-top:18px;">
                <h3 class="debt-text">Reinicio de Fábrica (Solo Colecciones Nuevas)</h3>
                <p class="field-help" style="margin:4px 0 12px;">
                    Borra todos los clubes, jugadores, divisiones, competiciones, partidos, estadísticas, movimientos, noticias y amistosos de prueba para empezar limpio con datos reales.
                    <strong>No borra las colecciones antiguas (liga*).</strong>
                </p>
                <div class="form-grid-2" style="margin-bottom:12px;">
                    <label>Nombre de la temporada inicial limpia
                        <input id="rst-season-name" value="Temporada 1" placeholder="Déjalo vacío si no deseas crear temporada">
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;align-self:end;">
                        <input id="rst-auto-backup" type="checkbox" checked> Descargar backup automático antes de borrar
                    </label>
                </div>
                <button type="button" id="rst-execute" class="btn" style="background:#b91c1c;">Reiniciar de fábrica</button>
            </div>`;

    document.getElementById("bkp-download").onclick = async () => {
      try {
        const includeLegacy =
          document.getElementById("bkp-include-legacy").checked;
        const res = await exportFullBackupJSON({
          includeLegacy,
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
        if (
          !confirm(
            "¿Restaurar los documentos desde este backup? Sobrescribirá los registros con el mismo ID.",
          )
        )
          return;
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
        const typed = prompt(
          "ATENCIÓN: vas a eliminar todos los datos de prueba de las colecciones nuevas.\nEscribe REINICIAR DE FABRICA para confirmar:",
        );
        if (typed !== "REINICIAR DE FABRICA") return;

        const res = await factoryResetNewDatabase({
          createInitialSeasonName: seasonName,
          autoDownloadBackup: autoBackup,
        });
        state.activeCompId = "";
        state.compViewOpen = false;
        state.editingTeamId = null;
        state.editingDivisionId = null;
        state.editingCompId = null;
        state.statsByComp.clear();
        state.seasonMatches = [];
        if (res.newSeasonId) selectSeason(res.newSeasonId);
        showFeedback(
          `Reinicio completado (${res.deletedCount} registros eliminados). Base lista para datos reales.`,
        );
      } catch (err) {
        showFeedback(err.message, true);
      }
    };
  }
  if (state.adminTab === "config") {
    const c = state.ligaConfig || DEFAULT_LIGA_CONFIG;
    const ec = c.economia;
    const sp = c.sectoresPuntos;
    const pa = c.partidos;
    const pr = c.premiosTemporada;
    const br = c.basePorRango;

    document.getElementById("atab-config").innerHTML = `
            <h3>Configuración de Constantes (<code>config_liga/general</code>)</h3>
            <p class="field-help" style="margin:4px 0 16px;">Estos valores se guardan en Firestore y rigen los cálculos tanto de la web como del bot de Discord.</p>
            <form id="adm-cfg-form" style="display:grid;gap:20px;">
                <div>
                    <h4 style="margin-bottom:8px;">Economía y Mercado</h4>
                    <div class="form-grid-2">
                        <label>Multiplicador cláusula <input id="cg-clausula" type="number" step="0.1" min="1" value="${ec.multiplicadorClausula}"><span class="field-help">Cláusula = Valor × Multiplicador (por defecto 1.5).</span></label>
                        <label>Penalización rango vencido (%) <input id="cg-vencido-pct" type="number" min="0" max="90" value="${ec.penalizacionRangoVencidoPct}"><span class="field-help">Descuento sobre cláusula al vencer rango (ej. 20%).</span></label>
                        <label>Días vigencia del rango <input id="cg-dias" type="number" min="1" value="${ec.diasVigenciaRango}"></label>
                        <label>Rendimiento mínimo <input id="cg-rmin" type="number" step="0.05" min="0.1" value="${ec.rendimientoMin}"></label>
                        <label>Rendimiento máximo <input id="cg-rmax" type="number" step="0.05" min="0.5" value="${ec.rendimientoMax}"></label>
                        <label>Cambio máx. por jornada (%) <input id="cg-cmax" type="number" min="1" value="${ec.cambioRendimientoMaxJornadaPct}"></label>
                        <label>Umbral neutro partido <input id="cg-umbral" type="number" step="0.5" min="0" value="${ec.umbralRendimientoNeutro}"><span class="field-help">Cambio = puntos − umbral (por defecto 2).</span></label>
                    </div>
                </div>

                <div>
                    <h4 style="margin-bottom:8px;">Puntos de Rendimiento por Sector y Posición</h4>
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
                </div>

                <div>
                    <h4 style="margin-bottom:8px;">Partidos y Premios de Temporada</h4>
                    <div class="form-grid-2">
                        <label>Puntos Victoria <input id="cg-pwin" type="number" value="${pa.puntosVictoria}"></label>
                        <label>Puntos Empate <input id="cg-pdraw" type="number" value="${pa.puntosEmpate}"></label>
                        <label>Puntos Derrota <input id="cg-ploss" type="number" value="${pa.puntosDerrota}"></label>
                        <label>Walkover Goles Favor <input id="cg-wof" type="number" min="1" value="${pa.walkoverGolesFavor}"></label>
                        <label>Walkover Goles Contra <input id="cg-woc" type="number" min="0" value="${pa.walkoverGolesContra}"></label>
                        <label>Balón Oro · Puntos Gol <input id="cg-bgol" type="number" min="0" value="${pr.balonGol}"></label>
                        <label>Balón Oro · Puntos Asist. <input id="cg-basist" type="number" min="0" value="${pr.balonAsistencia}"></label>
                        <label>Guante Oro · Puntos Atajada <input id="cg-gataj" type="number" min="0" value="${pr.guanteAtajada}"></label>
                        <label>Mejor Equipo · Victoria <input id="cg-eqw" type="number" value="${pr.equipoVictoria}"></label>
                        <label>Mejor Equipo · Empate <input id="cg-eqd" type="number" value="${pr.equipoEmpate}"></label>
                        <label>Mejor Equipo · Derrota <input id="cg-eql" type="number" value="${pr.equipoDerrota}"></label>
                        <label>Mejor Equipo · Gol <input id="cg-eqg" type="number" value="${pr.equipoGol}"></label>
                    </div>
                </div>

                <div>
                    <h4 style="margin-bottom:8px;">Valores Base por Rango (€)</h4>
                    <div class="form-grid-2">
                        ${Object.entries(br)
                          .map(
                            ([k, val]) =>
                              `<label>${esc(formatRankLabel(k))} <input data-cg-rank="${esc(k)}" type="number" min="0" value="${val}"></label>`,
                          )
                          .join("")}
                    </div>
                </div>

                <div style="display:flex;gap:10px;flex-wrap:wrap;">
                    <button type="submit" class="btn">Guardar configuración</button>
                    <button type="button" id="cg-reset" class="btn sec">Restaurar valores por defecto</button>
                </div>
            </form>`;

    document.getElementById("adm-cfg-form").onsubmit = async (e) => {
      e.preventDefault();
      try {
        const nextBase = {};
        document.querySelectorAll("[data-cg-rank]").forEach((inp) => {
          nextBase[inp.dataset.cgRank] = Number(inp.value) || 0;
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
            umbralRendimientoNeutro: Number(
              document.getElementById("cg-umbral").value,
            ),
          },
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
          },
          premiosTemporada: {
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
        showFeedback(
          "Configuración de constantes guardada en config_liga/general.",
        );
      } catch (err) {
        showFeedback(err.message, true);
      }
    };

    document.getElementById("cg-reset").onclick = async () => {
      if (!confirm("¿Restaurar todas las constantes a sus valores iniciales?"))
        return;
      try {
        await saveLigaConfig(DEFAULT_LIGA_CONFIG);
        showFeedback("Constantes restauradas.");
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
    subscribeDivisions(id, (list) => {
      state.divisions = list;
      renderActiveView();
    }),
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
subscribeJugadores((list) => {
  state.jugadores = list;
  renderActiveView();
});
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
