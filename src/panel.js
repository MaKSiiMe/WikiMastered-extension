// Le panneau latéral de l'extension (Chrome side_panel, Firefox sidebar_action) : un clic sur l'icône ou Alt+Maj+W
// l'ouvre (src/background.js). Plusieurs onglets : la page ouverte, la collection, les filtres, les souhaits, les
// les enchères, les paquets, les réglages. Il ne lit rien lui-même : il demande tout au content script d'un onglet du site (src/content.js), qui garde
// la seule file de lecture (budget, rafale, cache partagé).
const { wb } = WME;
const main = document.getElementById("main");
document.getElementById("version").textContent = `v${chrome.runtime.getManifest().version}`;

// Petit utilitaire sans innerHTML : tout texte est posé en texte.
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (key === "on") for (const [type, fn] of Object.entries(value)) el.addEventListener(type, fn);
    else el[key] = value;
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

// Thème clair ou sombre, celui du site (relevé par src/content.js).
const applyTheme = (theme) => document.documentElement.classList.toggle("light", theme === "light");
chrome.storage.local.get("wmTheme").then(({ wmTheme }) => applyTheme(wmTheme));
// Changements du stockage relayés par l'arrière-plan (WME.relayChanges, src/background.js).
const onStorage = (listener) => chrome.runtime.onMessage.addListener((message) => {
  if (message && message.type === "storage-changed") listener(message.changes || {});
  return undefined;
});
onStorage((changes) => { if (changes.wmTheme) applyTheme(changes.wmTheme.newValue); });

// Rareté en pastille aux couleurs du site.
const rar = (rarity, shiny) => h("span", { className: `rar r-${String(rarity || "").toLowerCase()}` }, `${rarity || "?"}${shiny ? " ✦" : ""}`);
// « i » : la description d'une fonction, dans une bulle ouverte au clic (ou Entrée), fermée par un autre clic, un clic
// ailleurs ou Échap. Un « \n » dans le texte fait un nouveau paragraphe. La bulle survit aux rafraîchissements de l'onglet.
let openInfo = null; // { text, bubble }
function closeInfo() {
  if (!openInfo) return;
  openInfo.bubble.remove();
  openInfo = null;
}
// Borne de Q-Score (note sur 100 de l'article) : champ numérique, vide = pas de borne. onChange(valeur | null).
function qInput(value, placeholder, onChange) {
  return h("input", { type: "number", min: 0, max: 100, step: 0.1, value: value ?? "", placeholder, className: "small wide-small",
    on: { change: (e) => onChange(e.target.value === "" ? null : Math.min(100, Math.max(0, Number(e.target.value)))) } });
}

function info(text) {
  const icon = h("button", { type: "button", className: "info", title: "Explication", ariaLabel: "Explication" }, "i");
  icon.addEventListener("click", (e) => {
    e.preventDefault(); // dans un <label> : ne coche pas la case
    e.stopPropagation();
    const same = openInfo && openInfo.text === text;
    closeInfo();
    if (same) return;
    const bubble = h("div", { className: "info-pop", role: "note" }, ...String(text).split("\n").map((line) => h("p", {}, line)));
    document.body.append(bubble);
    const r = icon.getBoundingClientRect();
    const width = Math.min(340, window.innerWidth - 16);
    bubble.style.width = `${width}px`;
    bubble.style.left = `${Math.max(8, Math.min(r.left - 24, window.innerWidth - width - 8))}px`;
    const below = r.bottom + 6;
    const above = r.top - 6 - bubble.offsetHeight;
    bubble.style.top = `${below + bubble.offsetHeight > window.innerHeight - 8 && above > 8 ? above : below}px`;
    openInfo = { text, bubble };
  });
  return icon;
}
document.addEventListener("click", (e) => { if (openInfo && !openInfo.bubble.contains(e.target)) closeInfo(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeInfo(); });

// replaceChildren sans les null / false / undefined des conditions (il les écrirait en texte).
const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((c) => c !== null && c !== undefined && c !== false));

const fr = (n) => Math.round(n).toLocaleString("fr-FR");
const pct = (part, total) => (total ? (part / total) * 100 : 0);
const pctText = (part, total) => `${pct(part, total).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %`;
// Barre de proportion (raretés des paquets) : largeur relative à la plus grande valeur du tableau.
const bar = (part, max) => h("div", { className: "bar" }, h("span", { style: `width: ${Math.max(1, pct(part, max)).toFixed(1)}%` }));

// Fenêtre de confirmation dans le panneau (confirm() ne s'affiche pas dans le panneau latéral de Firefox).
// { title, lines: [texte], strong?, check? (case à cocher exigée), ok, cancel } -> Promise<bool>
function dialog({ title, lines = [], strong = "", check = "", ok = "Confirmer", cancel = "Annuler" }) {
  return new Promise((resolve) => {
    const close = (answer) => { wrap.remove(); resolve(answer); };
    const okButton = h("button", { className: "act primary", disabled: Boolean(check), on: { click: () => close(true) } }, ok);
    const box = check ? h("label", {}, h("input", { type: "checkbox", on: { change: (e) => { okButton.disabled = !e.target.checked; } } }), ` ${check}`) : null;
    const wrap = h("div", { className: "modal-wrap", on: { click: (e) => { if (e.target === wrap) close(false); } } },
      h("div", { className: "modal", role: "dialog" },
        h("h3", {}, title), ...lines.map((l) => h("p", {}, l)), strong && h("p", {}, h("b", {}, strong)), box,
        h("div", { className: "row" }, h("button", { className: "act", on: { click: () => close(false) } }, cancel), okButton)));
    document.body.append(wrap);
    okButton.focus();
  });
}
const time = (at) => new Date(at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const dateTime = (at) => new Date(at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });

// L'onglet du site à interroger : l'onglet actif s'il est sur le site, sinon le premier onglet du site.
// Les étiquettes se font dans la mémoire d'un onglet (aperçu, puis pose) : toujours le même tant qu'il est ouvert.
let tagTab = null;

// Les onglets du site, dans l'ordre où les essayer : le préféré, l'onglet actif, puis les autres.
async function siteTabs(prefer) {
  const tabs = await chrome.tabs.query({ url: ["https://www.wiki-masters.com/*", "https://wiki-masters.com/*"] });
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  const first = tabs.find((t) => t.id === prefer) || tabs.find((t) => active && t.id === active.id) || null;
  return first ? [first, ...tabs.filter((t) => t !== first)] : tabs;
}
const siteTab = async (prefer) => (await siteTabs(prefer))[0] || null;

// Message au content script : { type, … } -> sa réponse, ou { ok: false, error }. Un onglet qui ne répond pas (ouvert
// avant une mise à jour, en cours de chargement, endormi) ne ferme pas la porte : on essaie les autres onglets du site,
// puis une dernière fois le premier, après un court répit. Une action d'étiquettes reste sur son onglet (mémoire).
async function ask(type, extra) {
  const action = String((extra && extra.action) || "");
  const sticky = /^tag(Run|Apply|Status)$/.test(action);
  const tabs = await siteTabs(sticky ? tagTab : null);
  if (!tabs.length) return { ok: false, error: "Ouvre une page de wiki-masters.com : le panneau passe par elle." };
  if (action === "tagRun") tagTab = tabs[0].id;
  const tries = sticky ? [tabs[0], tabs[0]] : [...tabs, tabs[0]];
  let silent = false;
  for (const [i, tab] of tries.entries()) {
    if (i === tries.length - 1) await new Promise((resolve) => setTimeout(resolve, 600));
    try {
      const reply = await chrome.tabs.sendMessage(tab.id, { type, ...extra });
      if (reply) return reply;
      silent = true;
    } catch (_) {
      // pas de content script dans cet onglet : suivant
    }
  }
  return { ok: false, error: silent ? "Pas de réponse : recharge la page du site."
    : "Recharge la page du site (ouverte avant l'installation ou la mise à jour de l'extension)." };
}

// Fonctions avancées (src/lib.js, LABS) : cochées une à une. Lu dans le stockage, pas
// par l'onglet du site, pour que les onglets qui n'interrogent pas son état sachent quoi montrer.
const LABS_KEY = "wmLabs";
async function readLabs() {
  const { [LABS_KEY]: labs } = await chrome.storage.local.get(LABS_KEY);
  return { on: Array.isArray(labs && labs.on) ? labs.on : [] };
}
const labActive = async (id) => WME.labOn(await readLabs(), id);

// ------------------------------------------------------------------ Nouveautés (#28) : bouton en haut du panneau,
// avec un point tant qu'une mise à jour n'a pas été vue. Les versions plus récentes que la dernière vue sont marquées.
const newsButton = document.getElementById("news");
chrome.storage.local.get(["wmNewsUnseen"]).then(({ wmNewsUnseen }) => newsButton.classList.toggle("dot", Boolean(wmNewsUnseen)));
newsButton.addEventListener("click", () => show("news"));

const versionValue = (v) => String(v).split(".").reduce((n, part) => n * 1000 + (Number(part) || 0), 0);

async function newsView() {
  const { wmNewsSeen = "0" } = await chrome.storage.local.get("wmNewsSeen");
  chrome.storage.local.set({ wmNewsSeen: chrome.runtime.getManifest().version, wmNewsUnseen: false });
  chrome.action.setBadgeText({ text: "" }).catch(() => {});
  newsButton.classList.remove("dot");
  const state = await ask("state");
  if (!WME_NEWS.length) return h("p", { className: "muted" }, "Rien de nouveau pour l'instant.");
  return WME_NEWS.map((release) => h("div", { className: "box" },
    h("h3", {}, `Version ${release.version}`, versionValue(release.version) > versionValue(wmNewsSeen) ? h("span", { className: "new" }, " · nouveau pour toi") : null),
    ...release.items.map((item) => h("p", {}, item.text, " ",
      item.option && state && state.ok !== false && !state[item.option]
        ? h("button", { className: "act small", on: { click: async (e) => { await ask(item.option, { on: true }); e.target.replaceWith(" (activé)"); } } }, "Activer")
        : null))));
}

// ------------------------------------------------------------------ onglets
const TABS = {
  page: { label: "Page", every: 2e3, view: pageView },
  collection: { label: "Collection", every: 10e3, view: collectionView },
  filters: { label: "Filtres", every: 0, view: filtersView },
  wishes: { label: "Souhaits", every: 10e3, view: wishesView },
  auctions: { label: "Enchères", every: 0, view: auctionsView }, // se rafraîchit lui-même, sans effacer un formulaire de vente
  packs: { label: "Paquets", every: 0, view: packsView }, // partie en direct relue toute seule, réglages construits une fois
  settings: { label: "Réglages", every: 0, view: settingsView },
  news: { label: "Nouveautés", every: 0, view: newsView, hidden: true },
};
let tab = "page";
let timer = null;
let busy = false;

const nav = document.getElementById("tabs");
for (const [key, t] of Object.entries(TABS)) {
  nav.append(h("button", { textContent: t.label, hidden: Boolean(t.hidden), on: { click: () => show(key) } }));
}
// Onglets décochés dans Réglages, Fonctionnalités. Page et Réglages restent toujours.
const PANEL_OFF_KEY = "wmPanelOff"; // [clé d'onglet]
const readPanelOff = async () => (await chrome.storage.local.get(PANEL_OFF_KEY))[PANEL_OFF_KEY] || [];
async function applyPanelOff() {
  const off = new Set(await readPanelOff());
  Object.entries(TABS).forEach(([key, t], i) => { nav.children[i].hidden = Boolean(t.hidden) || off.has(key); });
}
applyPanelOff();
onStorage((changes) => { if (changes[PANEL_OFF_KEY]) applyPanelOff(); });

function show(key) {
  tab = key;
  [...nav.children].forEach((b, i) => b.setAttribute("aria-selected", String(Object.keys(TABS)[i] === key)));
  clearInterval(timer);
  draw(true);
  if (TABS[key].every) timer = setInterval(() => { if (!document.hidden) draw(false); }, TABS[key].every);
}
// Panneau caché (fenêtre réduite, autre bureau) : les rafraîchissements automatiques attendent, rattrapés au retour.
document.addEventListener("visibilitychange", () => { if (!document.hidden && TABS[tab] && TABS[tab].every) draw(false); });

// Un dessin à la fois par onglet : un rafraîchissement automatique ne se superpose pas à un dessin en cours, mais un
// changement d'onglet passe toujours (seul le dernier dessin demandé est affiché).
let drawToken = 0;
async function draw(first) {
  if (busy && !first) return;
  const token = ++drawToken;
  busy = true;
  try {
    if (first) fill(main, h("p", { className: "muted" }, "Lecture…"));
    const nodes = await TABS[tab].view(first);
    if (nodes && token === drawToken) fill(main, ...[nodes].flat().filter(Boolean));
  } finally {
    if (token === drawToken) busy = false;
  }
}

const error = (reply) => [h("p", { className: "error" }, reply.error), h("button", { className: "act", on: { click: () => draw(true) } }, "Réessayer")];

// ------------------------------------------------------------------ Page : selon la page ouverte du site. Partout : les
// paquets restants. Puis ce qui sert là où tu es : collection, marché, profil d'un ami ou
// offre d'échange, fiche d'une carte, succès. En bas, les prix de la page.
async function pageView() {
  const [state, page] = await Promise.all([ask("state"), ask("panel", { action: "page" })]);
  if (!state || state.ok === false) return error(state || {});
  const p = page && page.ok ? page : { kind: "other" };
  // Sur la page des paquets : rien qui dévoile les cartes avant que le joueur les ait retournées.
  const opening = p.kind === "pulls";
  return [
    packsLine(p.packs),
    draftView(state.draft),
    p.sheet ? sheetBox(p.sheet) : null,
    opening ? h("p", { className: "muted" }, "Rien ici pendant l'ouverture, pour ne rien dévoiler. Le détail du paquet : onglet Paquets.") : null,
    p.auction ? auctionBox(p.auction) : null,
    p.kind === "collection" && p.collection ? collectionBox(p.collection) : null,
    p.kind === "market" && p.market ? marketBox(p.market) : null,
    p.friend ? friendBox(p.friend, p.kind === "profile" ? p.showcase : null, Boolean(state.draft)) : null,
    p.kind === "achievements" ? achievementsBox(p.achievements) : null,
    !opening && h("h3", {}, "Prix sur la page"),
    !opening && h("p", { className: "big" }, `≈ ${wb(state.value)} WB`),
    !opening && h("p", { className: "muted" }, `Valeur des ${state.tiles} carte(s) avec un badge sur la page`,
      info("Prix = le « Prix moyen de la semaine » de la fiche de la carte, dans sa rareté.\n« ≈ » : il repose sur trop peu de ventes. « ⚠ » : une vente isolée " +
        "hors de proportion fausse celui du site (le prix habituel est affiché).\nAu survol d'un badge : ventes, âge du relevé, qui l'a fait.")),
    ...state.trades.map((t) => h("p", { className: "trade" }, t)),
    h("p", {}, `${fr(state.known)} à jour · ${fr(state.old)} de plus de 24 h (grisés) · ${fr(state.waiting)} en attente`),
    h("p", { className: "muted" }, `Lectures sur 10 min : ${state.reads.history}/${state.readBudget} historiques · ` +
      `${state.reads.sales}/${state.readBudget} ventes`),
    state.slowUntil > Date.now() && h("p", { className: "muted" }, `Rythme divisé par deux jusqu'au ${dateTime(state.slowUntil)} (refus récent du site).`),
    ...state.pauses.map((x) => h("p", { className: "warn" }, `Pause : ${x.reason}, jusqu'à ${time(x.until)}.`)),
    sharedLive(state.shared),
    limitsLog(state.limits),
  ];
}

// Paquets restants, d'après le profil que le site relit toutes les ~15 s.
function packsLine(packs) {
  if (!packs) return h("p", { className: "muted" }, "Paquets : en attente du site (il relit ton profil toutes les 15 s environ).");
  const left = packs.nextAt ? Math.round((packs.nextAt - Date.now()) / 1000) : null;
  const next = packs.full ? "plein" : left === null ? "" : left <= 0 ? "prochain : bientôt" : `prochain dans ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  return h("div", { className: "box" }, h("b", {}, `Paquets : ${packs.remaining} / ${packs.max}`), next ? h("span", { className: "muted" }, ` · ${next}`) : null);
}

// Ouvre une page du site dans son onglet.
async function goTo(path) {
  const tab = await siteTab();
  if (tab && tab.url) chrome.tabs.update(tab.id, { url: new URL(path, tab.url).href });
}

// Un ami et ses raretés échangeables (Souhaits, fiche d'une carte).
function ownersList(list) {
  if (!list) return h("span", { className: "muted" }, "…");
  if (!list.length) return h("span", { className: "muted" }, "personne");
  return list.slice(0, 6).map((o) => h("div", { className: o.status === "locked" ? "muted" : "",
    title: o.status === "locked" ? "Seulement en favori : le site ne le laisse pas échanger" : o.status === "unknown" ? "Le site ne dit pas si c'est un favori" : "Échangeable" },
  o.status === "locked" ? "🔒 " : "", o.username, " ", ...o.rarities.map((r) => [rar(r), " "]), o.status === "unknown" ? "?" : ""));
}

function sheetBox(sh) {
  return h("div", { className: "box" },
    h("h3", {}, `Fiche : ${sh.title}`, sh.owned === true ? h("span", { className: "muted" }, " · tu l'as") : null, sh.wished ? h("span", { className: "muted" }, " · dans tes souhaits") : null),
    sh.error ? h("p", { className: "warn" }, sh.error) : null,
    h("h4", {}, "Chez mes amis"),
    sh.loading && !sh.friends ? h("p", { className: "muted" }, "recherche…") : !sh.friendsGiven ? h("p", { className: "muted" }, "Le site ne l'a pas dit.")
      : h("div", {}, ownersList(sh.friends || [])),
    h("h4", {}, "Prochaines enchères"),
    sh.loading && !sh.auctions ? h("p", { className: "muted" }, "recherche…") : !sh.auctions || !sh.auctions.length ? h("p", { className: "muted" }, "Aucune en cours.")
      : h("table", {}, h("tr", {}, h("th", {}, "Rareté"), h("th", { className: "num" }, "Mise min."), h("th", { className: "num" }, "Cote"), h("th", { className: "num" }, "Écart"), h("th", { className: "num" }, "Fin")),
        ...sh.auctions.map((a) => h("tr", {}, h("td", {}, rar(a.rarity, a.shiny)), h("td", { className: "num" }, wb(a.bid)), h("td", { className: "num" }, quoteText(a)),
          gapCell(a.bid, a, false), h("td", { className: "num" }, leftText(a.endAt))))));
}

// Page d'une enchère (#48, #49) : l'écart à la cote et la prochaine mise, mes autres positions sur la carte, puis les
// autres ventes en cours. Lecture seule : miser reste au site.
const POSITIONS = { mine: "ta vente", lead: "en tête", out: "dépassé" };
function auctionBox(box) {
  const d = box.data;
  if (!d) return h("div", { className: "box" }, h("h3", {}, "Cette enchère"),
    box.error ? h("p", { className: "warn" }, box.error) : h("p", { className: "muted" }, "Lecture…"));
  const a = d.current;
  const position = (x) => (x.position ? h("span", { className: x.position === "out" ? "tag-out" : "tag-lead" }, POSITIONS[x.position]) : "");
  const mine = [
    ...d.bids.map((b) => `Tu mises aussi sur une autre enchère de cette carte (${b.rarity}) : ${b.leading ? "en tête" : "dépassé"}, mise ${wb(b.price)} WB.`),
    ...d.selling.map((s) => (s.id === a.id ? "C'est ta vente." : `Tu vends déjà un exemplaire de cette carte (${s.rarity}).`)),
  ];
  return h("div", { className: "box" },
    h("h3", {}, "Cette enchère"),
    h("p", {}, a.title, " ", rar(a.rarity, a.shiny), " ", position(a)),
    h("table", {},
      h("tr", {}, h("th", {}, a.current ? "Mise actuelle" : "Mise de départ"), h("th", { className: "num" }, "Mise min."), h("th", { className: "num" }, "Cote"),
        h("th", { className: "num" }, "Écart"), h("th", { className: "num" }, "Fin")),
      h("tr", {}, h("td", {}, wb(a.current || a.base)), h("td", { className: "num" }, wb(a.next)), h("td", { className: "num" }, quoteText(a)),
        gapCell(a.current || a.base, a, false), h("td", { className: "num" }, leftText(a.endAt)))),
    ...mine.map((text) => h("p", { className: "warn" }, text)),
    h("h4", {}, `Autres ventes de cette carte (${d.others.length})`),
    d.others.length ? h("table", {},
      h("tr", {}, h("th", {}, "Rareté"), h("th", { className: "num" }, "Mise min."), h("th", { className: "num" }, "Écart"), h("th", {}, "Toi"), h("th", { className: "num" }, "Fin")),
      ...d.others.map((o) => h("tr", { title: "Ouvrir cette enchère", className: "link", on: { click: () => goTo(`/marketplace/${encodeURIComponent(o.id)}`) } },
        h("td", {}, rar(o.rarity, o.shiny)), h("td", { className: "num" }, wb(o.next)), gapCell(o.next, o, false), h("td", {}, position(o)),
        h("td", { className: "num" }, leftText(o.endAt))))) : h("p", { className: "muted" }, "Aucune autre en cours."),
    box.partial ? h("p", { className: "warn" }, "Titre trop courant : la recherche a été arrêtée après 150 enchères, il peut en manquer.") : null,
    box.error ? h("p", { className: "warn" }, `Pas relu : ${box.error}`) : null);
}

// Onglet Paquets : le paquet ouvert depuis le chargement de la page, avec la défausse carte par carte ou des doublons.
function pullsBox(pack, state) {
  const rules = state.autoDiscard || {};
  const purge = WME.labOn(state.labs, "discardPanel");
  const limit = rules.maxPrice !== null && rules.maxPrice !== undefined ? ", jusqu’à " + fr(rules.maxPrice) + " WB" : "";
  const auto = WME.labOn(state.labs, "discardOnOpen")
    ? "Défausse auto : " + ((rules.rarities || []).join(", ") || "aucune rareté") + limit + (rules.duplicatesOnly ? ", doublons seulement." : ".") : "";
  const discard = async (cards) => {
    const what = cards.length === 1 ? `« ${cards[0].title} » (${cards[0].rarity})` : `${cards.length} cartes : ${cards.map((c) => c.title).join(", ")}`;
    if (!await dialog({ title: "Défausser", lines: [`${what}, contre 1 WB chacune.`, "Une carte défaussée disparaît de ta collection : c'est définitif."], ok: "Défausser" })) return;
    const reply = await ask("panel", { action: "discard", copies: cards.map((c) => c.copy) });
    if (!reply.ok) await dialog({ title: "Défausse interrompue", lines: [reply.error], ok: "OK", cancel: "Fermer" });
    draw(false);
  };
  const total = pack ? pack.cards.reduce((n, c) => n + (c.price || 0), 0) : 0;
  const out = [h("h3", {}, pack ? `Dernier paquet · ${time(pack.at)} · ≈ ${wb(total)} WB` : "Dernier paquet")];
  if (!pack) out.push(h("p", { className: "muted" }, `Ouvre un paquet : ses cartes s'affichent ici${purge ? ", avec un bouton pour les défausser" : ""}.`));
  else {
    const seenIds = new Set();
    const isDouble = (c) => { const again = seenIds.has(c.title + c.rarity); seenIds.add(c.title + c.rarity); return c.wasOwned === true || again; };
    const rows = pack.cards.map((c) => ({ ...c, double: isDouble(c) }));
    const doubles = rows.filter((c) => c.double && !c.shiny && !c.discarded);
    out.push(h("table", {}, ...rows.map((c) => h("tr", {}, h("td", {}, c.title), h("td", {}, rar(c.rarity, c.shiny)),
      h("td", { className: c.double ? "muted" : "new" }, c.wasOwned === undefined && !c.double ? "" : c.double ? "Doublon" : "Nouvelle"),
      h("td", { className: "num" }, c.price === null ? "—" : wb(c.price)),
      h("td", {}, c.discarded ? h("span", { className: "muted" }, "défaussée") : c.shiny || !purge ? "" : h("button", { className: "act small", on: { click: () => discard([c]) } }, "Défausser"))))),
    purge && doubles.length > 1 ? h("button", { className: "act", on: { click: () => discard(doubles) } }, `Défausser les ${doubles.length} doublons de ce paquet`) : null);
  }
  out.push(auto && h("p", { className: "muted" }, auto), state.discardError ? h("p", { className: "warn" }, `Défausse auto arrêtée : ${state.discardError}`) : null,
    state.discards && state.discards.length ? h("p", { className: "muted" }, "Dernières défausses : " +
      state.discards.slice(0, 5).map((d) => `${d.title} ${d.rarity}${d.auto ? " (auto)" : ""}`).join(" · ")) : null);
  return h("div", { className: "box" }, ...out);
}

function collectionBox(c) {
  const row = (x, extra) => h("tr", {}, h("td", {}, x.title), h("td", {}, rar(x.rarity, x.shiny)), extra, h("td", { className: "num" }, x.price === null ? "?" : wb(x.price)));
  return h("div", { className: "box" },
    h("h3", {}, "Sur cette page"),
    c.top.length ? [h("h4", {}, "Les plus chères"), h("table", {}, ...c.top.map((x) => row(x, null)))] : null,
    h("h4", {}, `Doublons visibles (${c.doubles.length})`),
    !c.known ? h("p", { className: "muted" }, "Lis ta collection (onglet Collection) pour les repérer.")
      : c.doubles.length ? h("table", {}, ...c.doubles.map((x) => row(x, h("td", { className: "num" }, `×${fr(x.copies)}`)))) : h("p", { className: "muted" }, "Aucun."),
    c.unpriced.length ? h("p", {}, `${c.unpriced.length} carte(s) sans prix sur la page `, h("button", { className: "act small", on: { click: async (e) => {
      e.target.disabled = true;
      await ask("panel", { action: "loadCardPrices", ids: c.unpriced });
      e.target.textContent = "en file";
    } } }, "Lire leurs prix")) : null);
}

function marketBox(m) {
  const mine = m.mine || {};
  const lead = (mine.bidding || []).filter((a) => a.leading).length;
  return h("div", { className: "box" },
    h("h3", {}, "Marché"),
    h("h4", {}, "Mes enchères"),
    mine.error ? h("p", { className: "warn" }, mine.error)
      : [h("p", { className: "muted" }, `${(mine.bidding || []).length} mise(s), en tête sur ${lead} · ${mine.selling || 0} vente(s)${mine.max ? ` / ${mine.max}` : ""} (détail : onglet Enchères)`),
        (mine.bidding || []).length ? h("table", {}, ...mine.bidding.slice(0, 8).map((a) => h("tr", {}, h("td", {}, a.title, " ", rar(a.rarity, a.shiny)),
          h("td", { className: "num" }, wb(a.price)), h("td", {}, a.leading ? h("span", { className: "tag-lead" }, "en tête") : h("span", { className: "tag-out" }, "dépassé")),
          h("td", { className: "num" }, leftText(a.endAt))))) : null],
    h("h4", {}, `Tes souhaits sur cette page (${m.wishes.length})`),
    !m.wishesKnown ? h("p", { className: "muted" }, "Ouvre l'onglet Souhaits une fois pour les repérer.")
      : m.wishes.length ? h("table", {}, h("tr", {}, h("th", {}, "Carte"), h("th", { className: "num" }, "Mise min."), h("th", { className: "num" }, "Cote"), h("th", { className: "num" }, "Fin")),
        ...m.wishes.map((a) => h("tr", {}, h("td", {}, a.title, " ", rar(a.rarity, a.shiny)), h("td", { className: "num" }, wb(a.bid)), h("td", { className: "num" }, quoteText(a)),
          h("td", { className: "num" }, leftText(a.endAt))))) : h("p", { className: "muted" }, "Aucun."),
    h("h4", {}, `Bonnes affaires sur cette page (${m.deals.length})`),
    m.deals.length ? h("table", {}, ...m.deals.map((d) => h("tr", {}, h("td", {}, d.title, " ", rar(d.rarity)), h("td", { className: "num" }, wb(d.bid)),
      h("td", { className: "num" }, wb(d.price)), h("td", { className: `num ${d.kind === "deal" ? "good" : "error"}` }, `${d.pct > 0 ? "+" : "−"}${Math.abs(d.pct)} %`),
      h("td", { className: "num" }, leftText(d.endAt))))) : h("p", { className: "muted" }, "Aucune (tri « Fin proche » du site pour en trouver)."));
}

// Profil d'un ami, ou offre d'échange en cours avec lui.
function friendBox(f, showcase, trading) {
  const readButton = h("button", { className: "act small", on: { click: async (e) => {
    e.target.disabled = true;
    e.target.textContent = "lecture…";
    const reply = await ask("panel", { action: "friendRead", pseudo: f.pseudo, rarities: ["L", "UR", "SR"] });
    e.target.textContent = reply.ok ? "lue" : reply.error;
    draw(false);
  } } }, "Lire sa collection (L, UR, SR)");
  return h("div", { className: "box" },
    h("h3", {}, trading ? `Échange avec ${f.pseudo}` : `Profil de ${f.pseudo}`),
    showcase && showcase.tiles ? h("p", { className: "muted" }, `Vitrine : ≈ ${wb(showcase.value)} WB (${showcase.tiles} carte(s))`) : null,
    !f.isFriend ? h("p", { className: "muted" }, "Pas dans tes amis : le site ne dit pas quelles cartes il ou elle a.") : [
      h("h4", {}, `Tes souhaits qu'il ou elle peut t'échanger${f.wishes ? ` (${f.wishes.length})` : ""}`),
      !f.wishes ? h("p", { className: "muted" }, "recherche…") : f.wishes.length
        ? h("table", {}, ...f.wishes.slice(0, 15).map((w) => h("tr", {}, h("td", {}, w.title), h("td", {}, ...w.rarities.map((r) => [rar(r), " "]), w.status === "unknown" ? h("span", { className: "muted", title: "Le site ne dit pas si c'est un favori" }, "?") : ""),
          h("td", { className: "num" }, w.price === null ? "?" : wb(w.price)))))
        : h("p", { className: "muted" }, "Aucun."),
      h("h4", {}, `Tes doublons qui lui manquent${f.doubles ? ` (${f.doubles.length})` : ""}`),
      !f.doubles ? h("p", { className: "muted" }, "Il faut lire sa collection : ", readButton)
        : [f.doubles.length ? h("table", {}, ...f.doubles.slice(0, 15).map((d) => h("tr", {}, h("td", {}, d.title), h("td", {}, rar(d.rarity)),
          h("td", { className: "num" }, `×${fr(d.copies)}`), h("td", { className: "num" }, d.price === null ? "?" : wb(d.price))))) : h("p", { className: "muted" }, "Aucun."),
        h("p", { className: "muted" }, `D'après sa collection lue il y a ${WME.ago(Date.now() - f.read.at)} (${f.read.rarities.join(", ")}) : une carte qu'il a dans une autre rareté n'est pas vue.`)],
    ]);
}

// Succès : les plus proches d'être atteints, avec la page du site où avancer.
const ACHIEVEMENT_PAGES = [[/paquet|pack|tirage|ouvr/i, "/pulls", "Ouvrir des paquets"], [/échang/i, "/trades", "Échanges"],
  [/enchère|vend|vente|achat|achet|marché/i, "/marketplace", "Marché"], [/\bamis?\b|amitié/i, "/friends", "Amis"], [/guilde/i, "/guild", "Guilde"],
  [/collection|carte|légendaire|shiny|rareté|défauss/i, "/collection", "Collection"]];
function achievementsBox(a) {
  if (!a) return h("div", { className: "box" }, h("h3", {}, "Succès"), h("p", { className: "muted" }, "Recharge la page des succès : sa progression s'affiche ici."));
  const open = a.items.filter((x) => x.current < x.target);
  return h("div", { className: "box" }, h("h3", {}, `Succès en cours (${open.length})`),
    ...open.slice(0, 10).map((x) => {
      const where = ACHIEVEMENT_PAGES.find(([re]) => re.test(`${x.title} ${x.description}`));
      return h("div", { className: "ach" },
        h("p", {}, h("b", {}, x.title), h("span", { className: "muted" }, ` · ${fr(x.current)} / ${fr(x.target)}`),
          where ? h("button", { className: "act small", on: { click: () => goTo(where[1]) } }, where[2]) : null),
        h("div", { className: "bar" }, h("span", { style: `width: ${Math.min(100, pct(x.current, x.target)).toFixed(1)}%` })),
        x.description ? h("p", { className: "muted" }, x.description) : null);
    }));
}

// Offre en cours de composition (fenêtre « Échanger avec … » du site) : chaque carte de chaque côté, et l'écart.
function draftView(d) {
  if (!d) return null;
  const side = (label, s, tab) => [
    h("p", {}, h("b", {}, `${label} ≈ ${wb(s.value + s.wb)}`), s.seen < s.count ? h("span", { className: "muted" }, ` (ouvre « ${tab} » sur le site pour compter ${s.count - s.seen} carte(s))`) : null),
    s.cards.length || s.wb ? h("table", {}, ...s.cards.map((c) => h("tr", {}, h("td", {}, c.title), h("td", {}, rar(c.rarity, c.shiny)),
      h("td", { className: "num" }, c.price === null ? (c.shiny ? "pas de prix" : "?") : wb(c.price)))),
    s.wb ? h("tr", {}, h("td", {}, "WikiBidous"), h("td", {}), h("td", { className: "num" }, wb(s.wb))) : null) : h("p", { className: "muted" }, "rien pour l'instant"),
  ];
  const verdict = Math.abs(d.gap) < 1 ? "Échange équilibré" : `${d.gap > 0 ? "En ta faveur" : `En faveur de ${d.friend}`} : ≈ ${wb(Math.abs(d.gap))}` +
    (d.pct !== null ? ` (${d.gap > 0 ? "+" : "−"}${Math.abs(d.pct)} %)` : "");
  const even = Math.abs(d.gap) < 1 ? null : d.gap > 0 ? `Pour équilibrer : ajoute ≈ ${wb(d.gap)} WB de ton côté.` : `Pour équilibrer : demande ≈ ${wb(-d.gap)} WB à ${d.friend}.`;
  return h("div", { className: "box" },
    h("h3", {}, `Offre à ${d.friend}`, info("Prix moyen du site dans la rareté de chaque carte. Les shiny n'ont pas de prix.")),
    ...side("Tu donnes", d.give, "Mes cartes"),
    ...side("Tu reçois", d.get, `Cartes de ${d.friend}`),
    h("p", { className: d.gap >= 0 ? "good" : "error" }, h("b", {}, verdict)),
    even ? h("p", {}, even) : null);
}

function sharedLive(shared) {
  if (!shared || !shared.on) return null;
  if (shared.error) return h("p", { className: "warn" }, `Prix partagés : ${shared.error}`);
  return h("p", { className: "muted" }, `Prix partagés${shared.who ? ` (${shared.who})` : ""} : ${fr(shared.served)} reçu(s) · ${fr(shared.pushed)} déposé(s)`);
}

// Derniers refus du site, avec nos lectures juste avant : de quoi connaître ses quotas sans les chercher.
function limitsLog(limits) {
  if (!limits || !limits.length) return null;
  const what = { automation: "quota atteint", verification: "vérification", rate: "trop vite (429)" };
  const route = { history: "historiques", sales: "ventes" };
  return h("div", { className: "box" },
    h("h3", {}, "Refus du site"),
    ...limits.map((e) => h("p", { className: "muted" }, `${dateTime(e.at)} · ${route[e.route] || e.route} · ` +
      `${what[e.limit] || e.limit} après ${e.reads10m} lecture(s) en 10 min, dont ${e.reads1m} dans la dernière minute`)));
}

// ------------------------------------------------------------------ Collection (#18)
async function summary(refresh) {
  return ask("panel", { action: "summary", refresh });
}

function readLine(s) {
  return h("p", { className: "muted" }, `Collection lue il y a ${WME.ago(Date.now() - s.at)} · ${fr(s.waiting)} prix en attente `,
    h("button", { className: "act small", on: { click: async () => { fill(main, h("p", { className: "muted" }, "Lecture de ta collection…")); await summary(true); draw(false); } } }, "Relire"));
}

// Courbe de la valeur, une mesure par jour.
function sparkline(history) {
  const days = Object.keys(history || {}).sort();
  if (days.length < 2) return h("p", { className: "muted" }, "La courbe de valeur apparaîtra au fil des jours (une mesure par jour).");
  const values = days.map((d) => history[d]);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 100 40");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "spark");
  const line = document.createElementNS(ns, "polyline");
  line.setAttribute("points", values.map((v, i) => `${(i / (values.length - 1)) * 100},${38 - ((v - min) / (max - min || 1)) * 34}`).join(" "));
  for (const [k, v] of [["fill", "none"], ["stroke", "#fde68a"], ["stroke-width", "1.5"], ["vector-effect", "non-scaling-stroke"]]) line.setAttribute(k, v);
  svg.append(line);
  return h("div", {}, svg, h("p", { className: "muted" }, `${days.length} jours · de ${fr(values[0])} à ${fr(values[values.length - 1])} WB`));
}

async function collectionView(first) {
  if (first) fill(main, h("p", { className: "muted" }, "Lecture de ta collection…"));
  const s = await summary(false);
  if (!s.ok) return error(s);
  const sum = s.summary;
  const priceRead = await priceReadBox(s.missing);
  return [
    readLine(s),
    h("p", { className: "big" }, `≈ ${fr(sum.value)} WB`, info("Seuls les prix connus comptent. Ils viennent des pages que tu ouvres, du serveur " +
      "partagé et du bouton « Lire les prix manquants » (après les cartes affichées, dans le quota habituel).")),
    h("p", { className: "muted" }, `${fr(sum.copies)} exemplaire(s) · ${fr(sum.distinct)} carte(s) · ${fr(sum.unsure)} au prix incertain · ` +
      `${fr(sum.unpriced)} sans prix connu (shiny compris)`),
    s.sharedFill && h("p", { className: "muted" }, s.sharedFill),
    sparkline(s.history),
    collectionRarities(sum),
    priceRead,
    h("h3", {}, "Mes cartes les plus chères"),
    h("table", {}, ...sum.top.map((c) => h("tr", {}, h("td", {}, c.title), h("td", {}, rar(c.rarity)),
      h("td", { className: "num" }, `${c.sure ? "" : "≈ "}${wb(c.price)}`)))),
    await autoTagBox(),
    trafficBox(),
    (await labActive("claimAchievements")) ? await claimBox() : null,
    (await labActive("discardPanel")) ? await bulkDiscardBox() : null,
  ];
}

// Lire les prix manquants des raretés choisies (gardées). La vente par règle ne vend pas une carte sans prix.
async function priceReadBox(missing) {
  const { wmPriceRarities } = await chrome.storage.local.get("wmPriceRarities");
  let chosen = wmPriceRarities || ["L", "UR", "SR"];
  const button = h("button", { className: "act" });
  const label = () => {
    const n = chosen.reduce((total, r) => total + (missing[r] || 0), 0);
    button.disabled = n === 0;
    button.textContent = n ? `Lire les prix manquants (${fr(n)} cartes)` : chosen.length ? "Tous les prix de ces raretés sont connus" : "Choisis des raretés";
  };
  button.addEventListener("click", async () => {
    button.disabled = true;
    const reply = await ask("panel", { action: "loadPrices", rarities: chosen });
    button.textContent = reply.ok ? `${fr(reply.count)} carte(s) en file : les prix arrivent au fil des minutes` : reply.error;
  });
  label();
  return h("div", {},
    h("div", {}, h("span", { className: "muted" }, "Prix à lire : "), ...RARITY_CODES.map((code) => h("label", { className: "inline" },
      h("input", { type: "checkbox", checked: chosen.includes(code), on: { change: (e) => {
        chosen = e.target.checked ? [...chosen, code] : chosen.filter((x) => x !== code);
        chrome.storage.local.set({ wmPriceRarities: chosen });
        label();
      } } }), " ", rar(code))),
      info("Lus au fil des minutes, après les cartes affichées, dans le quota du site : des milliers de C et PC prennent des heures. " +
        "Les prix partagés en donnent une partie tout de suite.")),
    button);
}

// Succès (fonction avancée) : construit une fois.
let claimView = null;
async function claimBox() {
  if (claimView) return claimView;
  const { wmClaim = {} } = await chrome.storage.local.get("wmClaim");
  const result = h("div", {});
  const button = h("button", { className: "act", on: { click: async () => {
    button.disabled = true;
    fill(result, h("p", { className: "muted" }, "Réclamation…"));
    const reply = await ask("panel", { action: "claimAll" });
    button.disabled = false;
    fill(result, !reply.ok ? h("p", { className: "error" }, reply.error)
      : h("p", {}, reply.count ? `${fr(reply.count)} récompense(s) réclamée(s), +${wb(reply.reward)} WB : ${reply.titles.join(", ")}` : "Rien à réclamer."));
  } } }, "Tout réclamer");
  const auto = h("input", { type: "checkbox", checked: Boolean(wmClaim.auto), on: { change: async (e) => {
    const { wmClaim: now = {} } = await chrome.storage.local.get("wmClaim");
    await chrome.storage.local.set({ wmClaim: { ...now, auto: e.target.checked, at: 0 } });
  } } });
  claimView = h("div", { className: "box" }, h("h3", {}, "Succès"),
    h("label", {}, auto, " Réclamer tout seul (toutes les 15 min, onglet du site visible)"), button, result);
  return claimView;
}

// Répartition de la collection par rareté : les mêmes barres que les paquets, avec la valeur et les cartes sans prix.
function collectionRarities(sum) {
  const most = Math.max(...sum.byRarity.map((r) => r.copies), 1);
  return h("table", { className: "rates" }, ...sum.byRarity.map((r) => h("tr", {}, h("td", {}, rar(r.rarity)),
    h("td", { className: "bar-cell" }, bar(r.copies, most),
      h("div", { className: "muted" }, `≈ ${wb(r.value)} WB${r.unpriced ? ` · ${fr(r.unpriced)} sans prix` : ""}`)),
    h("td", { className: "num" }, fr(r.copies)), h("td", { className: "num" }, pctText(r.copies, sum.copies)))));
}

// Étiquettes automatiques : thèmes lus sur Wikidata (cochés un par un), « Doublon », « GIF » (src/content.js, autoTag).
// D'abord l'aperçu (quelles cartes reçoivent quelle étiquette), puis la pose. Construit une fois : l'onglet se redessine
// toutes les 10 s sans effacer l'aperçu ni l'état du passage en cours.
let tagsBox = null;
async function autoTagBox() {
  if (tagsBox) {
    tagsBox.follow();
    return tagsBox;
  }
  const first = await ask("panel", { action: "tagStatus" });
  // Page pas prête : rien n'est gardé, le prochain dessin réessaie (sinon la boîte resterait sans aucun thème).
  if (!first.ok) return h("div", { className: "box" }, h("h3", {}, "Étiquettes automatiques"), h("p", { className: "error" }, first.error));
  const o = { themes: [], duplicate: false, gif: false, auto: false, ...((first.ok && first.options) || {}) };
  const themes = (first.ok && first.themes) || [];
  const status = h("p", { className: "muted" });
  const warning = h("p", { className: "warn" });
  const partial = (list) => (list && list.length ? `Incomplet : ${list.join(" ; ")}. Relance plus tard, la lecture reprend où elle s'est arrêtée.` : "");
  const missingLine = h("p", { className: "muted" });
  const result = h("div", {});
  const any = () => o.themes.length || o.duplicate || o.gif;
  const save = async () => {
    await ask("autoTags", { options: o });
    result.replaceChildren(); // l'aperçu ne vaut plus pour d'autres cases
    follow();
  };
  // Thèmes et GIF envoient des titres de cartes à Wikipédia et Wikidata : consentement Firefox demandé pendant le clic.
  const consent = async (input) => {
    if (await requestAccess([]).catch(() => false)) return true;
    input.checked = false;
    return false;
  };
  const themeBox = (t) => h("label", { className: "inline" }, h("input", { type: "checkbox", checked: o.themes.includes(t.name), on: { change: async (e) => {
    if (e.target.checked && !o.themes.length && !o.gif && !await consent(e.target)) return;
    o.themes = e.target.checked ? [...o.themes, t.name] : o.themes.filter((n) => n !== t.name);
    await save();
  } } }), " ", t.name);
  const check = (key, label) => h("label", {}, h("input", { type: "checkbox", checked: Boolean(o[key]), on: { change: async (e) => {
    if (key === "gif" && e.target.checked && !o.themes.length && !await consent(e.target)) return;
    o[key] = e.target.checked;
    await save();
  } } }), label);
  const previewButton = h("button", { className: "act", on: { click: async () => {
    previewButton.disabled = true;
    result.replaceChildren();
    const reply = await ask("panel", { action: "tagRun" });
    if (!reply.ok) status.textContent = reply.error;
    follow();
  } } }, "Voir les étiquettes à poser");

  // Aperçu ou dernière pose : une ligne par étiquette, la liste des cartes à déplier.
  const listOf = (preview, done) => {
    const total = preview.tags.reduce((n, t) => n + t.count, 0);
    const rows = preview.tags.map((t) => h("details", {},
      h("summary", {}, `${t.action === "remove" ? "Retirer" : done ? "Posée :" : "Poser"} « ${t.tag} » : ${fr(t.count)} carte(s)`),
      h("p", { className: "muted" }, t.cards.map((c) => `${c.title} (${c.rarity}${c.shiny ? "✦" : ""})`).join(" · ") +
        (t.count > t.cards.length ? ` · et ${fr(t.count - t.cards.length)} autre(s)` : ""))));
    return { total, rows };
  };
  const showPreview = (job) => {
    const { total, rows } = listOf(job.preview, false);
    if (!total) {
      const partly = job.warnings && job.warnings.length;
      result.replaceChildren(h("p", {}, partly ? "Rien à poser pour les cartes déjà classées." : "Rien à faire : tes cartes ont déjà les bonnes étiquettes."));
      return;
    }
    const go = h("button", { className: "act primary", on: { click: async () => {
      go.disabled = true;
      const reply = await ask("panel", { action: "tagApply" });
      if (!reply.ok) { status.textContent = reply.error; go.disabled = false; return; }
      follow();
    } } }, `Poser ces ${fr(total)} étiquette(s)`);
    result.replaceChildren(
      h("p", {}, h("b", {}, `${fr(total)} changement(s) d'étiquette`), " (clique sur une ligne pour voir les cartes) :"),
      ...rows,
      job.preview.create.length ? h("p", { className: "muted" }, `L'extension créera d'abord sur ton compte : ${job.preview.create.join(", ")}.`) : null,
      go);
  };
  let shownAt = 0;
  const show = (r) => {
    const j = r.job;
    const last = r.last;
    previewButton.disabled = !any() || Boolean(j && j.running);
    warning.textContent = partial((j || last || {}).warnings);
    const missing = any() && Array.isArray(r.missing) ? r.missing : [];
    missingLine.textContent = missing.length ? `Pas encore sur ton compte, créées par l'extension à la pose : ${missing.join(", ")}.` : "";
    if (j && j.running) {
      status.textContent = `${j.phase}${j.total ? ` : ${fr(j.done)} / ${fr(j.total)}` : ""}…`;
      return;
    }
    if (j && j.error) {
      status.textContent = `Arrêté : ${j.error}`;
      return;
    }
    if (j && j.mode === "preview" && j.ready && j.preview) {
      status.textContent = "";
      if (shownAt !== j.at) { shownAt = j.at; showPreview(j); }
      return;
    }
    if (j && j.mode === "apply") {
      status.textContent = `Terminé : ${fr(j.added)} étiquette(s) posée(s), ${fr(j.removed)} retirée(s)` +
        (j.created.length ? `, ${j.created.length} créée(s) (${j.created.join(", ")})` : "") + ".";
      if (shownAt !== j.at && j.preview) { shownAt = j.at; result.replaceChildren(...listOf(j.preview, true).rows); }
      return;
    }
    if (last && last.at) {
      status.textContent = `Dernière pose le ${new Date(last.at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })} : ` +
        (last.error ? `arrêtée (${last.error}).` : `${fr(last.added || 0)} posée(s), ${fr(last.removed || 0)} retirée(s).`);
      if (!shownAt && last.preview) { shownAt = last.at; result.replaceChildren(...listOf(last.preview, true).rows); }
    }
  };
  let following = false;
  const follow = async () => {
    if (following) return;
    following = true;
    try {
      for (;;) {
        const r = await ask("panel", { action: "tagStatus" });
        if (!document.body.contains(status)) return;
        if (!r.ok) { status.textContent = r.error; return; }
        show(r);
        if (!(r.job && r.job.running)) return;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    } finally {
      following = false;
    }
  };
  tagsBox = h("div", { className: "box" },
    h("h3", {}, "Étiquettes automatiques", info("Rien n'est écrit avant « Poser » : l'aperçu montre quelles cartes reçoivent quelle étiquette.\n" +
      "Les étiquettes cochées qui n'existent pas encore sur ton compte sont créées par l'extension à ce moment-là ; tu peux aussi les créer " +
      "toi-même sur le site, avec le même nom. Ensuite, change leur couleur ou ajoute un émoji si tu veux : elles restent reconnues (émojis et " +
      "majuscules ignorés), mais pas si tu les renommes.\nL'exemplaire étiqueté est le favori, sinon la shiny, sinon la plus haute rareté, puis " +
      "le plus ancien. L'extension ne retire que « Doublon » et « GIF » quand elles ne vont plus.\nLes thèmes viennent de Wikipédia et Wikidata " +
      "(seuls les titres de tes cartes leur sont envoyés). Le premier aperçu prend quelques minutes, jusqu'à une demi-heure pour une très grande " +
      "collection, page du site ouverte ; interrompu, il reprend où il s'était arrêté, et ensuite seules les nouvelles cartes sont lues.")),
    h("p", { className: "muted" }, "Thèmes, d'après Wikidata (sur un exemplaire de chaque carte) :"),
    h("div", {}, ...themes.map(themeBox)),
    check("duplicate", " « Doublon » sur les exemplaires en trop"),
    check("gif", " « GIF » sur un exemplaire de chaque carte animée"),
    check("auto", " Poser toute seule toutes les 6 h, sans aperçu (une page du site ouverte)"),
    missingLine,
    previewButton, status, warning, result);
  tagsBox.follow = follow;
  follow();
  return tagsBox;
}

// Trafic Wikipédia (#34) : construit une fois, l'onglet se redessine sans le refaire.
let viewsBox = null;
function trafficBox() {
  if (viewsBox) {
    viewsBox.follow();
    return viewsBox;
  }
  const status = h("p", { className: "muted" });
  const result = h("div", {});
  const button = h("button", { className: "act", on: { click: async () => {
    // Firefox : consentement demandé pendant le clic (des titres de cartes partent à Wikimedia).
    if (!await requestAccess([]).catch(() => false)) return;
    button.disabled = true;
    const reply = await ask("panel", { action: "viewsRun" });
    if (!reply.ok) status.textContent = reply.error;
    follow();
  } } }, "Chercher les cartes qui montent");
  let following = false;
  const follow = async () => {
    if (following) return;
    following = true;
    try {
      for (;;) {
        const r = await ask("panel", { action: "viewsStatus" });
        if (!r.ok || !document.body.contains(status)) return;
        button.disabled = r.job.running;
        status.textContent = r.job.running ? `Lecture du trafic : ${fr(r.job.done)} / ${fr(r.job.total)}…`
          : r.job.error ? `Arrêté : ${r.job.error}` : r.day ? `${fr(r.read)} article(s) lu(s) le ${r.day.slice(6)}/${r.day.slice(4, 6)}.` : "";
        fill(result, r.rising.length ? h("table", {},
          h("tr", {}, h("th", {}, "Carte"), h("th", { className: "num" }, "Vues / jour"), h("th", { className: "num" }, "Habitude"), h("th", { className: "num" }, "Hausse")),
          ...r.rising.map((c) => h("tr", {}, h("td", {}, c.title, c.mine ? null : h("span", { className: "muted" }, " (souhait)")),
            h("td", { className: "num" }, fr(c.trend.recent)), h("td", { className: "num" }, fr(c.trend.base)), h("td", { className: "num good" }, `× ${fr(c.trend.ratio)}`))))
          : r.day && !r.job.running ? h("p", { className: "muted" }, "Aucune carte en hausse nette.") : null);
        if (!r.job.running) return;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    } finally {
      following = false;
    }
  };
  viewsBox = h("div", { className: "box" },
    h("h3", {}, "Trafic Wikipédia", info("Les 7 derniers jours comparés aux 4 semaines d'avant, pour tes L, UR, SR et tes souhaits (300 articles au plus). " +
      "Seuls les titres sont envoyés à Wikimedia. En hausse : au moins 50 vues par jour et 1,5 fois l'habitude.")),
    button, status, result);
  viewsBox.follow = follow;
  follow();
  return viewsBox;
}

// Défausse en masse (comme DISCARD_MAX_VALUE du bot) : raretés, cote au plus N WB, puis « Voir les cartes » et
// « Défausser ». Règles gardées d'une ouverture à l'autre ; la défausse continue panneau fermé (src/content.js).
// Construit une fois : l'onglet se redessine toutes les 10 s sans effacer l'aperçu ni la saisie.
let bulkBox = null;
async function bulkDiscardBox() {
  if (bulkBox) {
    bulkBox.follow();
    return bulkBox;
  }
  const { wmBulkDiscard } = await chrome.storage.local.get(["wmBulkDiscard"]);
  const r = { rarities: ["C", "PC"], maxPrice: null, keepOne: true, neverSold: false, tags: [], ...(wmBulkDiscard || {}) };
  const save = () => chrome.storage.local.set({ wmBulkDiscard: r });
  const result = h("div", {});
  const status = h("p", { className: "muted" });
  const max = h("input", { type: "number", min: 0, step: 1, value: r.maxPrice ?? "", placeholder: "ex. 2", className: "small wide-small",
    on: { change: () => { r.maxPrice = max.value === "" ? null : Math.max(0, Math.round(Number(max.value))); save(); result.replaceChildren(); } } });
  const check = (key, label) => h("label", {}, h("input", { type: "checkbox", checked: Boolean(r[key]),
    on: { change: (e) => { r[key] = e.target.checked; save(); result.replaceChildren(); } } }), label);
  let following = false;
  // Étiquettes qui n'empêchent pas la défausse : aucune par défaut, une liste, ou toutes (« all »).
  const tagBox = h("div", {});
  let tagNames = [];
  const drawTags = () => {
    const all = r.tags === "all";
    const chosen = all ? [] : r.tags.map((id) => [id, (tagNames.find(([t]) => t === id) || [id, id])[1]]);
    const pick = h("select", { on: { change: () => {
      if (pick.value === "-all") r.tags = "all";
      else if (pick.value) r.tags = [...(all ? [] : r.tags), pick.value];
      save();
      result.replaceChildren();
      drawTags();
    } } },
    h("option", { value: "" }, all ? "Toutes les étiquettes" : chosen.length ? "Ajouter une étiquette…" : "Aucune (cartes étiquetées gardées)"),
    ...(all ? [] : tagNames.filter(([id]) => !r.tags.includes(id)).map(([id, name]) => h("option", { value: id }, name))),
    !all && tagNames.length ? h("option", { value: "-all" }, "Tout sélectionner") : null);
    const remove = (id) => { r.tags = id === "-all" ? [] : r.tags.filter((x) => x !== id); save(); result.replaceChildren(); drawTags(); };
    const chips = all ? [["-all", "Toutes les étiquettes"]] : chosen;
    fill(tagBox, h("label", {}, "Défausser aussi les cartes étiquetées ", pick),
      chips.length ? h("div", {}, ...chips.map(([id, name]) => h("span", { className: "chip" }, name,
        h("button", { title: "Retirer", ariaLabel: `Retirer ${name}`, on: { click: () => remove(id) } }, "×")))) : null,
      chips.length ? h("p", { className: "muted" }, "Une carte part seulement si toutes ses étiquettes sont dans cette liste.") : null);
  };
  ask("panel", { action: "tags", source: "me" }).then((reply) => {
    tagNames = reply.ok ? Object.entries(reply.tags || {}).sort(([, a], [, b]) => a.localeCompare(b, "fr")) : [];
    if (Array.isArray(r.tags)) r.tags = r.tags.filter((id) => tagNames.some(([t]) => t === id));
    drawTags();
  });
  const follow = async () => {
    if (following) return;
    following = true;
    try {
      await followLoop();
    } finally {
      following = false;
    }
  };
  const followLoop = async () => {
    for (;;) {
      const reply = await ask("panel", { action: "bulkStatus" });
      if (!reply.ok || !document.body.contains(status)) return;
      const j = reply.job;
      status.textContent = j.running ? `Défausse en cours : ${fr(j.done)} / ${fr(j.total)}…`
        : j.total ? `${fr(j.done)} carte(s) défaussée(s), +${fr(j.done)} WB${j.error ? ` ; arrêtée : ${j.error}` : "."}` : "";
      if (!j.running) return;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  };
  const preview = async () => {
    if (r.maxPrice === null) { result.replaceChildren(h("p", { className: "warn" }, "Choisis une cote maximum.")); return; }
    result.replaceChildren(h("p", { className: "muted" }, "Recherche…"));
    const reply = await ask("panel", { action: "bulkPreview", rules: r });
    if (!reply.ok) { result.replaceChildren(h("p", { className: "warn" }, reply.error)); return; }
    const go = h("button", { className: "act", disabled: !reply.count || reply.job.running, on: { click: async () => {
      if (!await dialog({ title: "Défausse en masse",
        lines: [`${fr(reply.count)} carte(s) défaussée(s) contre 1 WB chacune (+${fr(reply.count)} WB).`,
          "Une carte défaussée disparaît de ta collection : c'est définitif."],
        check: "J'ai compris : les cartes défaussées sont perdues.", ok: "Défausser" })) return;
      go.disabled = true;
      const started = await ask("panel", { action: "bulkDiscard", rules: r });
      if (!started.ok) { status.textContent = started.error; return; }
      follow();
    } } }, `Défausser ces ${fr(reply.count)} carte(s)`);
    result.replaceChildren(
      h("p", {}, h("b", {}, `${fr(reply.count)} carte(s) à défausser, +${fr(reply.count)} WB`)),
      h("p", { className: "muted" }, `Gardées : ${fr(reply.protected)} en favori, étiquetée ou en plusieurs exemplaires` +
        (reply.unknown ? ` ; ${fr(reply.unknown)} au prix pas encore connu (bouton « Lire les prix manquants » ou pages de ta collection, puis relance)` : "") + "."),
      reply.sample.length ? h("table", {}, ...reply.sample.map((c) => h("tr", {}, h("td", {}, c.title), h("td", {}, rar(c.rarity, c.shiny)),
        h("td", { className: "num" }, c.price === null ? "jamais vendue" : wb(c.price))))) : null,
      reply.count > reply.sample.length ? h("p", { className: "muted" }, `Les ${reply.sample.length} plus chères affichées.`) : null,
      go);
  };
  bulkBox = h("div", { className: "box" },
    h("h3", {}, "Défausse en masse", info("Jamais un favori. Une shiny compte comme une L, au prix de la carte ordinaire (le site n'a pas de prix " +
      "shiny) : marquée ✦ dans l'aperçu.\nPrix : celui du badge, dans la rareté de la carte.")),
    h("div", {}, h("span", { className: "muted" }, "Raretés : "), ...RARITY_CODES.map((code) => h("label", { className: "inline" },
      h("input", { type: "checkbox", checked: r.rarities.includes(code), on: { change: (e) => {
        r.rarities = e.target.checked ? [...r.rarities, code] : r.rarities.filter((x) => x !== code);
        save();
        result.replaceChildren();
      } } }), " ", rar(code)))),
    h("label", {}, "Cote au plus ", max, " WB"),
    tagBox,
    check("keepOne", " Garder au moins un exemplaire de chaque carte (le plus rare, la shiny avant la L)"),
    check("neverSold", " Défausser aussi les cartes jamais vendues dans leur rareté"),
    h("button", { className: "act", on: { click: preview } }, "Voir les cartes"),
    result, status);
  bulkBox.follow = follow;
  follow();
  return bulkBox;
}

// ------------------------------------------------------------------ Filtres (#19) : sur toute la collection, pas
// seulement la page de 50 cartes du site, la mienne ou celle d'un ami (#51). Formulaire construit une fois ; « Filtrer »
// relance la recherche.
const RARITY_CODES = ["L", "UR", "SR", "R", "PC", "C"];
const DURATIONS = [[10, "10 min"], [30, "30 min"], [60, "1 h"], [180, "3 h"], [360, "6 h"], [720, "12 h"]];
let lastCriteria = { sort: "value-desc", price: "all", rarities: [], source: "me", tags: [], friendRarities: ["L"], limit: 300 };

// Mise en vente d'un exemplaire (ma collection) : prix de départ (la cote par défaut) et durée, puis confirmation.
// Le formulaire s'ouvre sous la ligne de la carte ; un second clic le referme.
function sellForm(item, row, cell, span, can) {
  if (row.nextElementSibling && row.nextElementSibling.classList.contains("sell")) return row.nextElementSibling.remove();
  const amount = h("input", { type: "number", min: 1, step: 1, value: item.price ? Math.round(item.price) : "", className: "small wide-small" });
  const minutes = h("select", {}, ...DURATIONS.map(([m, l]) => h("option", { value: m, selected: m === 60 }, l)));
  const status = h("span", { className: "muted" });
  // Seul exemplaire de la carte, toutes raretés : à confirmer avant de la mettre en vente ou dans la file.
  const last = item.variants.reduce((n, v) => n + v.copies, 0) < 2;
  const lastLine = "C'est ton seul exemplaire : si elle se vend, tu n'auras plus la carte.";
  const go = h("button", { className: "act small", on: { click: async () => {
    const base = Math.round(Number(amount.value));
    if (!(base >= 1)) { status.textContent = " prix de départ ?"; return; }
    const label = DURATIONS.find(([m]) => m === Number(minutes.value))[1];
    if (!await dialog({ title: "Mettre en vente", lines: [`Un exemplaire de « ${item.title} » (${item.rarity}), mise de départ ${fr(base)} WB, pendant ${label}.`,
      "L'enchère part sur le marché du site, comme avec son bouton « Mettre aux enchères ».", ...(last ? [lastLine] : [])], ok: "Mettre en vente" })) return;
    go.disabled = true;
    status.textContent = " envoi…";
    const reply = await ask("panel", { action: "sell", copy: item.sellCopy, base, minutes: Number(minutes.value) });
    if (!reply.ok) { go.disabled = false; status.textContent = ` ${reply.error}`; return; }
    status.textContent = " en vente sur le marché.";
    fill(cell, h("span", { className: "good" }, "en vente"));
  } } }, "Mettre en vente");
  // Liste d'attente (autoSell) : sans prix, la cote au moment de la vente.
  const later = h("button", { className: "act small", on: { click: async () => {
    if (last && !await dialog({ title: "Ajouter à la file", lines: [`« ${item.title} » (${item.rarity}) partira aux enchères sans autre confirmation.`, lastLine], ok: "Ajouter" })) return;
    const reply = await ask("panel", { action: "sellQueueAdd",
      item: { cardId: item.id, rarity: item.rarity, title: item.title, base: amount.value, minutes: Number(minutes.value), last } });
    status.textContent = reply.ok ? ` ajoutée à la liste d'attente (${reply.count}).` : ` ${reply.error}`;
  } } }, "Ajouter à la file");
  row.after(h("tr", { className: "sell" }, h("td", { colSpan: span }, "Mise de départ ", amount, " WB · durée ", minutes, " ",
    can.now ? go : null, " ", can.queue ? later : null,
    can.queue ? info("File : laisse le prix vide pour vendre à la cote du moment (seulement si elle est fiable).") : null, status)));
}

// Pseudo du profil ouvert dans l'onglet du site (/profile/<pseudo>), pour le proposer d'office.
async function visitedProfile() {
  const tab = await siteTab();
  const m = tab && tab.url ? /^https:\/\/(?:www\.)?wiki-masters\.com\/profile\/([^/?#]+)/.exec(tab.url) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

async function filtersView() {
  const c = lastCriteria;
  const results = h("div", {});
  const check = (key, label) => h("label", { className: "inline" }, h("input", { type: "checkbox", checked: Boolean(c[key]), on: { change: (e) => { c[key] = e.target.checked; } } }), ` ${label}`);
  const rarityChips = (key) => RARITY_CODES.map((r) => h("label", { className: "inline" }, h("input", { type: "checkbox", checked: c[key].includes(r),
    on: { change: (e) => { c[key] = e.target.checked ? [...c[key], r] : c[key].filter((x) => x !== r); } } }), ` ${r}`));
  const text = h("input", { type: "search", value: c.text || "", placeholder: "mots du titre, -mot pour exclure", className: "wide", on: { input: (e) => { c.text = e.target.value; } } });
  const min = h("input", { type: "number", value: c.min ?? "", placeholder: "de", className: "small", on: { input: (e) => { c.min = e.target.value; } } });
  const max = h("input", { type: "number", value: c.max ?? "", placeholder: "à", className: "small", on: { input: (e) => { c.max = e.target.value; } } });
  const price = h("select", { on: { change: (e) => { c.price = e.target.value; range.hidden = c.price !== "range"; } } },
    ...[["all", "Tous les prix"], ["never", "Jamais vendues (dans leur rareté)"], ["range", "Vendues entre…"]].map(([v, l]) => h("option", { value: v, selected: c.price === v }, l)));
  const range = h("span", { hidden: c.price !== "range" }, " ", min, " et ", max, " WB");

  // Source : ma collection ou celle d'un ami (liste de mes amis sur le site), lue par la route de son profil.
  const source = h("select", {}, h("option", { value: "me" }, "Ma collection"), h("option", { value: "*" }, "Tous mes amis"));
  const friendStatus = h("span", { className: "muted" });
  const readButton = h("button", { className: "act small" }, "Lire sa collection");
  const friendBox = h("div", { className: "box", hidden: c.source === "me" },
    h("p", { className: "muted" }, "Raretés à lire (une page de 50 cartes par seconde : les L seules vont vite) :"),
    h("div", {}, ...rarityChips("friendRarities")), readButton, friendStatus,
    h("label", {}, h("input", { type: "checkbox", checked: Boolean(c.notMine), on: { change: (e) => { c.notMine = e.target.checked; } } }), " Seulement celles que je n'ai pas"));

  // Échange équilibré (#38) : lecture seule, l'offre se compose à la main sur le site.
  const offerResult = h("div", {});
  const theirCode = h("input", { type: "text", placeholder: "son profil (WM1:…), facultatif", className: "wide" });
  const offerLines = (title, list, total) => [h("h4", {}, `${title} : ≈ ${wb(total)} WB`),
    h("table", {}, ...list.map((i) => h("tr", {}, h("td", {}, i.title, " ", rar(i.rarity), i.wanted ? h("span", { className: "muted" }, " (il ou elle la cherche)") : null),
      h("td", { className: "num" }, wb(i.price)))))];
  const offerBox = h("div", {},
    h("h4", {}, "Échange équilibré", info("Tu reçois ses cartes de ta liste de souhaits, tu donnes des exemplaires en trop de valeur proche. " +
      "Avec son profil d'intérêt, ce qu'il ou elle cherche passe d'abord. Prix fiables seulement. Rien n'est envoyé : compose l'offre sur le site.")),
    theirCode,
    h("button", { className: "act small", on: { click: async () => {
      const reply = await ask("panel", { action: "tradeOffer", source: c.source, code: theirCode.value.trim() });
      if (!reply.ok) return fill(offerResult, ...error(reply));
      fill(offerResult, reply.get.length ? [...offerLines("Tu demandes", reply.get, reply.getTotal), ...offerLines("Tu donnes", reply.give, reply.giveTotal)]
        : h("p", { className: "muted" }, !reply.theirs ? "Aucune carte de ta liste de souhaits à échanger chez cet ami (raretés lues)."
          : !reply.spare ? "Aucun exemplaire en trop à lui proposer." : "Pas d'offre équilibrée avec les prix connus."),
      reply.unpriced ? h("p", { className: "muted" }, `${fr(reply.unpriced)} carte(s) sans prix fiable, écartée(s).`) : null);
    } } }, "Proposer"),
    " ",
    h("button", { className: "act small", on: { click: async (e) => {
      const button = e.target;
      const reply = await ask("panel", { action: "myInterest" });
      if (!reply.ok) return fill(offerResult, ...error(reply));
      await navigator.clipboard.writeText(reply.code);
      button.textContent = "Profil copié";
    } } }, "Copier mon profil"),
    offerResult);
  friendBox.append(offerBox);

  // Étiquettes de la collection choisie, dans un menu déroulant : toutes celles choisies sont exigées (« Lieu » et
  // « Religion » : temples, églises…). « Sans étiquette » exclut les autres.
  const tagBox = h("div", {});
  let tagNames = [];
  const drawTags = () => {
    const chosen = [...c.tags.map((id) => [id, (tagNames.find(([t]) => t === id) || [id, id])[1]]), ...(c.untagged ? [["", "Sans étiquette"]] : [])];
    const pick = h("select", { on: { change: () => {
      if (pick.value === "-none") [c.untagged, c.tags] = [true, []];
      else if (pick.value) [c.untagged, c.tags] = [false, [...c.tags, pick.value]];
      drawTags();
    } } },
    h("option", { value: "" }, chosen.length ? "Ajouter une étiquette…" : "Toutes (aucune exigée)"),
    ...tagNames.filter(([id]) => !c.tags.includes(id)).map(([id, name]) => h("option", { value: id }, name)),
    !c.untagged && h("option", { value: "-none" }, "Sans étiquette"));
    const remove = (id) => { if (id) c.tags = c.tags.filter((x) => x !== id); else c.untagged = false; drawTags(); };
    fill(tagBox, h("label", {}, "Étiquettes ", pick),
      chosen.length ? h("div", {}, ...chosen.map(([id, name]) => h("span", { className: "chip" }, name,
        h("button", { title: "Retirer", ariaLabel: `Retirer ${name}`, on: { click: () => remove(id) } }, "×")))) : null,
      chosen.length > 1 ? h("p", { className: "muted" }, "Une carte doit les avoir toutes.") : null);
  };
  const loadTags = async () => {
    if (c.source === "*") return fill(tagBox, h("p", { className: "muted" }, "Étiquettes : à filtrer chez un seul ami."));
    fill(tagBox, h("p", { className: "muted" }, "Étiquettes : lecture…"));
    const reply = await ask("panel", { action: "tags", source: c.source });
    if (!reply.ok || reply.tagsError) return fill(tagBox, h("p", { className: "muted" }, `Étiquettes : ${reply.error || reply.tagsError}`));
    tagNames = Object.entries(reply.tags || {}).sort(([, a], [, b]) => a.localeCompare(b, "fr"));
    c.tags = c.tags.filter((id) => reply.tags[id]);
    if (!tagNames.length) return fill(tagBox, h("p", { className: "muted" }, c.source === "me" ? "Étiquettes : aucune." : "Étiquettes : lis d'abord sa collection."));
    drawTags();
  };

  // Lecture d'un ami : elle continue dans l'onglet du site si le panneau change d'onglet ; on suit sa progression.
  let following = null;
  const follow = () => {
    clearInterval(following);
    following = setInterval(async () => {
      if (!friendStatus.isConnected) return clearInterval(following);
      if (document.hidden) return undefined;
      const st = await ask("panel", { action: "friendStatus" });
      if (st.ok && st.reading) friendStatus.textContent = ` lecture de ${st.reading.pseudo} : ${st.reading.pages} page(s), ${fr(st.reading.copies)} exemplaire(s)…`;
      else clearInterval(following);
    }, 1500);
  };
  // « Tous mes amis » : les collections lues l'une après l'autre, en tâche de fond.
  const stopButton = h("button", { className: "act small", hidden: true, on: { click: () => ask("panel", { action: "friendReadAllStop" }) } }, "Arrêter");
  friendBox.append(stopButton);
  const showAll = (st) => {
    const a = st.ok && st.all;
    if (a && a.running) friendStatus.textContent = ` ${a.done} / ${a.total} amis lus${a.current ? ` (${a.current}…)` : ""}.`;
    else friendStatus.textContent = ` ${st.ok ? fr(st.known.length) : 0} collection(s) d'ami lue(s)${a && a.errors.length ? ` · ${a.errors.join(" · ")}` : ""}.`;
    stopButton.hidden = !(a && a.running);
    return a && a.running;
  };
  const followAll = () => {
    clearInterval(following);
    following = setInterval(async () => {
      if (!friendStatus.isConnected) return clearInterval(following);
      if (document.hidden) return;
      if (!showAll(await ask("panel", { action: "friendStatus" }))) { clearInterval(following); readButton.disabled = false; run(); }
    }, 1500);
  };
  const syncSource = (st) => {
    const all = c.source === "*";
    friendBox.hidden = c.source === "me";
    offerBox.hidden = all;
    readButton.textContent = all ? "Lire tous les amis" : "Lire sa collection";
    if (all) { if (showAll(st)) { readButton.disabled = true; followAll(); } } else stopButton.hidden = true;
  };
  const showKnown = (st) => {
    const known = st.ok && st.known.find((k) => k.pseudo.toLowerCase() === String(c.source).toLowerCase());
    friendStatus.textContent = known ? ` ${fr(known.copies)} exemplaire(s) lus il y a ${WME.ago(Date.now() - known.at)} (${known.rarities.join(", ")}).` : " pas encore lue.";
  };
  readButton.addEventListener("click", async () => {
    if (c.source === "me") return;
    if (c.source === "*") {
      readButton.disabled = true;
      const started = await ask("panel", { action: "friendReadAll", rarities: c.friendRarities });
      if (!started.ok) { readButton.disabled = false; friendStatus.textContent = ` ${started.error}`; return; }
      friendStatus.textContent = " lecture des amis…";
      followAll();
      return;
    }
    readButton.disabled = true;
    friendStatus.textContent = " lecture…";
    follow();
    const reply = await ask("panel", { action: "friendRead", pseudo: c.source, rarities: c.friendRarities });
    clearInterval(following);
    readButton.disabled = false;
    if (!reply.ok) { friendStatus.textContent = ` ${reply.error}`; return; }
    friendStatus.textContent = ` ${fr(reply.copies)} exemplaire(s) lus${reply.truncated ? " (60 pages au plus : choisis moins de raretés)" : ""}.`;
    loadTags();
    run();
  });
  source.addEventListener("change", async () => {
    c.source = source.value;
    c.tags = [];
    const st = await ask("panel", { action: "friendStatus" });
    syncSource(st);
    if (c.source !== "*" && st.ok && st.reading) { friendStatus.textContent = ` lecture de ${st.reading.pseudo} en cours…`; follow(); } else if (c.source !== "me" && c.source !== "*") showKnown(st);
    loadTags();
  });
  Promise.all([ask("panel", { action: "friends" }), visitedProfile(), ask("panel", { action: "friendStatus" })]).then(([reply, visited, st]) => {
    if (!reply.ok) return source.append(h("option", { disabled: true }, `Amis : ${reply.error}`));
    source.append(...reply.names.map((n) => h("option", { value: n }, n)));
    // Sur le profil d'un ami : sa collection d'office (une fois par visite du profil).
    const friend = reply.names.find((n) => n.toLowerCase() === visited.toLowerCase());
    if (friend && c.lastVisited !== friend) [c.source, c.lastVisited] = [friend, friend];
    if (c.source !== "me" && c.source !== "*" && !reply.names.includes(c.source)) c.source = "me";
    source.value = c.source;
    syncSource(st);
    if (c.source !== "*" && st.ok && st.reading) { friendStatus.textContent = ` lecture de ${st.reading.pseudo} en cours…`; follow(); } else if (c.source !== "me" && c.source !== "*") showKnown(st);
    loadTags();
  });

  const sort = h("select", { on: { change: (e) => { c.sort = e.target.value; } } },
    ...[["value-desc", "Valeur décroissante"], ["value-asc", "Valeur croissante"], ["rarity", "Rareté"]].map(([v, l]) => h("option", { value: v, selected: c.sort === v }, l)));

  // Conseil (ma collection) : seuils gardés, aucune action.
  const { wmAdvice } = await chrome.storage.local.get("wmAdvice");
  const advice = { show: false, only: "", sellMin: 100, discardMax: 2, ...(wmAdvice || {}) };
  const saveAdvice = () => chrome.storage.local.set({ wmAdvice: advice });
  const ADVICE = { keep: "Garder", sell: "Vendre", trade: "Échanger", discard: "Défausser", unknown: "?" };
  const threshold = (key) => h("input", { type: "number", min: 0, step: 1, value: advice[key], className: "small wide-small",
    on: { change: (e) => { advice[key] = Math.max(0, Math.round(Number(e.target.value) || 0)); saveAdvice(); } } });
  const adviceRules = h("div", { hidden: !advice.show },
    h("label", {}, "Montrer ", h("select", { on: { change: (e) => { advice.only = e.target.value; saveAdvice(); } } },
      ...[["", "tous les conseils"], ["sell", "à vendre"], ["trade", "à échanger"], ["discard", "à défausser"], ["keep", "à garder"]]
        .map(([v, l]) => h("option", { value: v, selected: advice.only === v }, l)))),
    h("div", {}, "Vendre à partir de ", threshold("sellMin"), " WB · défausser jusqu'à ", threshold("discardMax"), " WB"));
  const adviceBox = h("div", {},
    h("label", {}, h("input", { type: "checkbox", checked: advice.show, on: { change: (e) => { advice.show = e.target.checked; adviceRules.hidden = !advice.show; saveAdvice(); } } }),
      " Conseiller : garder, échanger, vendre ou défausser", info("Sur ta collection. Favoris, shiny, dernier exemplaire et ta plus haute rareté " +
        "d'une carte : garder. Les autres selon leur prix et tes deux seuils. Un conseil seulement : rien n'est fait à ta place.")),
    adviceRules);

  const run = async () => {
    fill(results, h("p", { className: "muted" }, "Recherche…"));
    const advised = advice.show && c.source === "me";
    const reply = await ask("panel", { action: "filter", criteria: { ...c, ...(advised ? { adviceRules: advice, advice: advice.only } : {}) } });
    if (!reply.ok) return fill(results, ...error(reply));
    const label = (i) => (i.state === "price" ? `${i.sure ? "" : "≈ "}${wb(i.price)}` : i.state === "never" ? "jamais vendue" : i.shiny ? "✦ ?" : "?");
    // Tous les exemplaires de la carte (doublons) : « L · UR ×2 · SR✦ », 🔒 pour les favoris (verrouillés par le site).
    const variants = (i) => i.variants.map((v) => `${v.rarity}${v.shiny ? "✦" : ""}${v.copies > 1 ? ` ×${v.copies}` : ""}${v.starred ? " 🔒" : ""}`).join(" · ");
    const mine = c.source === "me";
    const can = { now: mine && await labActive("sellPanel"), queue: mine && await labActive("autoSell") };
    const canSell = can.now || can.queue;
    const canDiscard = mine && await labActive("discardPanel");
    // Cases à cocher : un exemplaire (ni favori ni shiny) de chaque ligne cochée.
    const selectable = can.queue || canDiscard;
    const chosen = new Map(); // exemplaire -> ligne
    const bar = h("div", { className: "box", hidden: true });
    const total = (i) => i.variants.reduce((n, v) => n + v.copies, 0);
    const drawBar = () => {
      bar.hidden = !chosen.size;
      const items = [...chosen.values()];
      const lasts = items.filter((i) => total(i) < 2);
      const warn = lasts.length ? [`Dont ${fr(lasts.length)} dernier(s) exemplaire(s) : ${lasts.slice(0, 20).map((i) => i.title).join(", ")}.`] : [];
      const status = h("span", { className: "muted" });
      const minutes = h("select", {}, ...DURATIONS.map(([m, l]) => h("option", { value: m, selected: m === 60 }, l)));
      fill(bar, h("p", {}, h("b", {}, `${fr(items.length)} carte(s) cochée(s)`)),
        can.queue ? h("div", {}, minutes, " ", h("button", { className: "act small", on: { click: async () => {
          if (!await dialog({ title: "Ajouter à la file", lines: [`${fr(items.length)} carte(s) partiront aux enchères, à leur cote, sans autre confirmation.`, ...warn], ok: "Ajouter" })) return;
          let added = 0;
          for (const i of items) {
            const r = await ask("panel", { action: "sellQueueAdd", item: { cardId: i.id, rarity: i.rarity, title: i.title, base: "", minutes: Number(minutes.value), last: total(i) < 2 } });
            if (!r.ok) { status.textContent = ` ${r.error}`; break; }
            added += 1;
          }
          status.textContent += ` ${fr(added)} ajoutée(s) à la file.`;
        } } }, "Mettre en file de vente")) : null,
        canDiscard ? h("button", { className: "act small", on: { click: async () => {
          const names = items.slice(0, 30).map((i) => `${i.title} (${i.rarity})`).join(", ");
          if (!await dialog({ title: "Défausser", lines: [`${fr(items.length)} carte(s), contre 1 WB chacune : ${names}${items.length > 30 ? "…" : ""}`, ...warn, "C'est définitif."], ok: "Défausser" })) return;
          const r = await ask("panel", { action: "discardSelected", copies: [...chosen.keys()] });
          if (!r.ok) { status.textContent = ` ${r.error}`; return; }
          await run();
        } } }, "Défausser") : null, status);
    };
    const tick = (i) => (selectable && i.sellCopy ? h("input", { type: "checkbox", title: "Cocher", on: { change: (e) => {
      if (e.target.checked) chosen.set(i.sellCopy, i); else chosen.delete(i.sellCopy);
      drawBar();
    } } }) : null);
    fill(results,
      reply.source && h("p", { className: "muted" }, reply.all ? `Tous mes amis : ${reply.source}` : `Collection de ${reply.source}`),
      h("p", {}, `${fr(reply.count)} carte(s)${reply.count > reply.items.length ? ` (les ${fr(reply.items.length)} premières : menu « Afficher » pour plus)` : ""}`,
        info("« ? » : prix pas encore lu (onglet Collection pour lire les prix manquants). 🔒 : favori, que le site ne laisse ni vendre ni échanger." +
          (canSell ? "\n« Vendre » : un exemplaire de cette rareté qui n'est ni favori ni shiny." : "") +
          (reply.unsure ? "\n« favori ? » : le site ne dit pas si son exemplaire est un favori ; « Lire sa collection » le vérifie." : "") +
          (reply.items.some((i) => i.copies === null) ? "\n« — » : nombre d'exemplaires inconnu sans lire sa collection." : ""))),
      bar,
      h("table", {}, h("tr", {}, h("th", {}, "Carte"), h("th", {}, "Rareté"), h("th", { className: "num" }, "Ex."), h("th", { className: "num" }, "Prix"), advised ? h("th", {}, "Conseil") : null, mine ? h("th", {}) : null),
        ...reply.items.map((i) => {
          const cell = h("td", {});
          const row = h("tr", {},
            h("td", {}, tick(i), " ", i.title, !i.owners && (i.variants.length > 1 || i.copies > 1) ? h("div", { className: "muted" }, variants(i)) : null,
              i.owners ? h("div", { className: "muted" }, `chez ${i.owners.map((o) => `${o.pseudo}${o.copies > 1 ? ` ×${o.copies}` : ""}${o.starred ? " 🔒" : ""}`).join(", ")}`) : null),
            h("td", {}, rar(i.rarity, i.shiny), i.starred ? " 🔒" : "", i.unsure ? h("span", { className: "muted", title: "Le site ne dit pas si c'est un favori" }, " favori ?") : ""),
            h("td", { className: "num" }, i.copies === null ? "—" : fr(i.copies)), h("td", { className: "num" }, label(i)),
            i.advice ? h("td", { title: i.advice.why }, ADVICE[i.advice.action], h("div", { className: "muted" }, i.advice.why)) : null, mine ? cell : null);
          if (canSell && i.sellCopy) cell.append(h("button", { className: "act small", title: "Mettre un exemplaire en vente", on: { click: () => sellForm(i, row, cell, advised ? 6 : 5, can) } }, "Vendre"));
          return row;
        })));
  };
  return [
    h("label", {}, "Dans ", source), friendBox,
    h("div", {}, check("duplicates", "Doublons"), check("noImage", "Sans image"), check("gif", "GIF"), check("wished", "Dans ma liste de souhaits"),
      info("Chez un ami, pas besoin de lire sa collection : l'extension part de tes souhaits et demande au site lesquels il ou elle possède " +
        "(quelques secondes, quelle que soit la taille de sa collection).")),
    h("div", {}, ...rarityChips("rarities")),
    text,
    h("div", {}, price, range),
    tagBox,
    h("label", {}, "Favoris ", h("select", { on: { change: (e) => { c.fav = e.target.value; } } },
      ...[["", "compris"], ["no", "hors favoris"], ["only", "seulement"]].map(([v, l]) => h("option", { value: v, selected: (c.fav || "") === v }, l)))),
    adviceBox,
    h("label", {}, "Trier par ", sort),
    h("label", {}, "Afficher ", h("select", { on: { change: (e) => { c.limit = Number(e.target.value); } } },
      ...[[50, "50 cartes"], [100, "100 cartes"], [300, "300 cartes"], [1000, "1 000 cartes"], [0, "toutes les cartes"]]
        .map(([v, l]) => h("option", { value: v, selected: c.limit === v }, l)))),
    h("button", { className: "act primary", on: { click: run } }, "Filtrer"),
    results,
  ];
}

// ------------------------------------------------------------------ Souhaits (#21) : la liste de souhaits du site,
// chiffrée au prix le plus bas connu de chaque carte (toutes raretés), et ceux de mes amis qui peuvent me l'échanger.
let wishRefresh = false;
async function wishesView() {
  const s = await ask("panel", { action: "wishlist", refresh: wishRefresh });
  wishRefresh = false;
  if (!s.ok) return error(s);
  const pruned = s.pruned || {};
  const mine = s.items.filter((i) => i.owned === true);
  const toggle = h("input", { type: "checkbox", checked: Boolean(s.prune), on: { change: async (e) => {
    if (e.target.checked && !await dialog({ title: "Retirer les cartes possédées",
      lines: [mine.length ? `${fr(mine.length)} carte(s) de ta liste que tu possèdes déjà en seront retirées tout de suite, puis chaque carte que tu obtiens.`
        : "Chaque carte de ta liste que tu obtiens en sera retirée.",
      "Tu pourras toutes les remettre avec le bouton « Remettre »."], ok: "Retirer" })) {
      e.target.checked = false;
      return;
    }
    await ask("wishPrune", { on: e.target.checked });
    draw(true);
  } } });
  const restore = h("button", { className: "act small", on: { click: async () => {
    restore.disabled = true;
    const reply = await ask("panel", { action: "wishRestore" });
    restore.replaceWith(reply.ok ? ` ${fr(reply.count)} carte(s) remise(s) dans ta liste (case décochée).` : ` ${reply.error}`);
    wishRefresh = true;
    setTimeout(() => draw(true), 1500);
  } } }, `Remettre les ${fr(pruned.count || 0)} carte(s) retirée(s)`);
  const pruneBox = h("div", {},
    h("label", {}, toggle, " Retirer de ma liste les cartes que je possède (dans n'importe quelle rareté)"),
    !s.prune && mine.length ? h("details", {}, h("summary", { className: "muted" }, `Tu possèdes déjà ${fr(mine.length)} carte(s) de ta liste (celles qui partiraient)`),
      h("p", { className: "muted" }, mine.map((i) => i.title).join(" · "))) : null,
    pruned.error ? h("p", { className: "warn" }, pruned.error) : null,
    pruned.count ? h("p", { className: "muted" }, "Retirées : " + pruned.titles.join(", ") +
      (pruned.count > pruned.titles.length ? " et " + fr(pruned.count - pruned.titles.length) + " autre(s)" : "") + ". ", restore) : null);
  if (!s.items.length) return [pruneBox, h("p", {}, "Ta liste de souhaits est vide.")];
  const f = s.friends || {};
  const friendsLine = f.reading ? h("p", { className: "muted" }, "Recherche de tes souhaits chez tes amis…")
    : f.error ? h("p", { className: "warn" }, `Chez mes amis : ${f.error}`)
    : f.at && !f.given ? h("p", { className: "warn" }, "Le site n'a pas dit lesquels de tes amis ont ces cartes.") : null;
  // Un ami par ligne : pseudo, raretés échangeables. Favori seulement : grisé, 🔒 ; inconnu : « ? ».
  const owners = (list) => {
    if (!list) return h("span", { className: "muted" }, "…");
    if (!list.length) return h("span", { className: "muted" }, "personne");
    const shown = list.slice(0, 4).map((o) => h("div", { className: o.status === "locked" ? "muted" : "",
      title: o.status === "locked" ? "Seulement en favori : le site ne le laisse pas échanger" : o.status === "unknown" ? "Le site ne dit pas si c'est un favori" : "Échangeable" },
    o.status === "locked" ? "🔒 " : "", o.username, " ", ...o.rarities.map((r) => [rar(r), " "]), o.status === "unknown" ? "?" : ""));
    return [...shown, list.length > 4 ? h("div", { className: "muted" }, `+ ${list.length - 4} autre(s)`) : null];
  };
  const free = s.items.filter((i) => i.friends && i.friends.some((o) => o.status !== "locked")).length;
  return [
    pruneBox,
    h("p", { className: "big" }, `≈ ${fr(s.total)} WB`),
    h("p", { className: "muted" }, `${s.items.length} carte(s) souhaitée(s) · ${s.priced} avec un prix (le plus bas connu, toutes raretés) · ` +
      `${s.never} jamais vendue(s) · ${s.unknown} prix pas encore lu(s)` + (f.given ? ` · ${free} chez un ami` : ""),
      info("« ✓ » : tu as déjà la carte (dans une autre rareté, sans doute).\nChez mes amis : ceux qui l'ont, avec les raretés qu'ils peuvent " +
        "t'échanger (pas en favori). 🔒 : seulement en favori. « ? » : le site ne dit pas si c'est un favori ; lire sa collection dans l'onglet " +
        "Filtres le vérifie.\nRelu toutes les 30 min.")),
    friendsLine,
    h("div", {},
      h("button", { className: "act", disabled: !s.unknown, on: { click: async (e) => {
        e.target.disabled = true;
        const reply = await ask("panel", { action: "loadWishPrices" });
        e.target.textContent = reply.ok ? `${reply.count} carte(s) en file` : reply.error;
      } } }, s.unknown ? `Lire les prix manquants (${s.unknown})` : "Tous les prix sont lus"),
      h("button", { className: "act small", on: { click: () => { wishRefresh = true; draw(true); } } }, "Relire la liste")),
    h("table", {}, h("tr", {}, h("th", {}, "Carte"), h("th", { className: "num" }, "Dès"), h("th", {}, "Chez mes amis")),
      ...s.items.map((i) => {
        const others = i.prices.filter(([r]) => !i.cheapest || r !== i.cheapest.rarity);
        return h("tr", {},
          h("td", {}, i.title + (i.owned ? " ✓" : ""), others.length ? h("div", { className: "muted" }, others.map(([r, avg]) => `${r} ${wb(avg)}`).join(" · ")) : null),
          h("td", { className: "num" }, i.cheapest ? [rar(i.cheapest.rarity), ` ${wb(i.cheapest.avg)}`] : i.state === "never" ? "jamais vendue" : "?"),
          h("td", {}, owners(f.given ? i.friends : null)));
      })),
  ];
}

// ------------------------------------------------------------------ Paquets : récap et automatisation
// Sur le dernier paquet : vendre, favori et étiquettes carte par carte, puis le paquet suivant. Construit une fois par
// paquet, pour ne pas effacer un formulaire ouvert.
let packActionsCache = null; // { at, box }
async function packActions(at) {
  if (packActionsCache && packActionsCache.at === at) return packActionsCache.box;
  const reply = await ask("panel", { action: "packInfo" });
  if (!reply.ok) return h("p", { className: "error" }, reply.error);
  const can = { now: await labActive("sellPanel"), queue: await labActive("autoSell") };
  const note = h("p", { className: "muted" });
  const tags = Object.entries(reply.tags).sort(([, a], [, b]) => a.localeCompare(b, "fr"));
  const act = async (action, extra) => {
    const r = await ask("panel", { action, ...extra });
    note.textContent = r.ok ? "" : r.error;
    return r.ok;
  };
  const line = (c) => {
    const cell = h("td", {});
    const mine = new Set(c.tags);
    const chips = h("div", { className: "muted" });
    const drawChips = () => fill(chips, ...tags.filter(([id]) => mine.has(id)).map(([id, name]) => h("span", { className: "chip" }, name,
      h("button", { title: "Retirer", ariaLabel: `Retirer ${name}`, on: { click: async () => {
        if (await act("packTag", { copy: c.copy, tag: id, on: false })) { mine.delete(id); drawChips(); }
      } } }, "×"))));
    drawChips();
    const star = h("button", { className: "act small", title: "Favori" }, c.starred ? "★" : "☆");
    star.addEventListener("click", async () => {
      if (!await act("packStar", { copy: c.copy, on: !c.starred })) return;
      c.starred = !c.starred;
      star.textContent = c.starred ? "★" : "☆";
    });
    const pick = tags.length ? h("select", { className: "small", on: { change: async (e) => {
      const id = e.target.value;
      e.target.value = "";
      if (id && await act("packTag", { copy: c.copy, tag: id, on: true })) { mine.add(id); drawChips(); }
    } } }, h("option", { value: "" }, "+ étiquette"), ...tags.map(([id, name]) => h("option", { value: id }, name))) : null;
    const row = h("tr", {}, h("td", {}, c.title, " ", rar(c.rarity, c.shiny), chips), h("td", {}, star, " ", pick), cell);
    if ((can.now || can.queue) && !c.shiny) {
      cell.append(h("button", { className: "act small", on: { click: () => {
        if (c.starred) { note.textContent = "Favori : le site ne le met pas en vente."; return; }
        sellForm({ id: c.id, title: c.title, rarity: c.rarity, price: c.price, sellCopy: c.copy, variants: [{ copies: c.total }] }, row, cell, 3, can);
      } } }, "Vendre"));
    }
    return row;
  };
  const box = h("div", {},
    reply.cards.length ? h("details", { open: true }, h("summary", {}, "Vendre, favori, étiquettes"), h("table", {}, ...reply.cards.map(line))) : null,
    (await labActive("openNext")) ? h("button", { className: "act primary", on: { click: () => act("openNext", {}) } }, "Ouvrir le prochain") : null,
    note);
  packActionsCache = { at, box };
  return box;
}

async function packsView() {
  const state = await ask("state");
  if (!state || state.ok === false) return error(state || {});
  const live = h("div", {});
  const actions = h("div", {});
  let shownPack = null;
  const refresh = async (st) => {
    const now = st || await ask("state");
    if (!now || now.ok === false) return;
    const at = now.lastPack ? now.lastPack.at : 0;
    if (at !== shownPack) {
      shownPack = at;
      if (at) packActions(at).then((box) => fill(actions, box));
      else if (await labActive("openNext")) fill(actions, h("button", { className: "act", on: { click: () => ask("panel", { action: "openNext" }) } }, "Ouvrir un paquet"));
    }
    fill(live, now.lastPack ? pullsBox(now.lastPack, now) : lastPack(now.pulls && now.pulls.last), todayRates(now.pulls && now.pulls.today),
      pullsRecap(now.pulls) || h("p", { className: "muted" }, "Aucun paquet ouvert noté pour l'instant."), clickStatus(now));
  };
  await refresh(state);
  const timer = setInterval(() => (live.isConnected ? document.hidden || refresh() : clearInterval(timer)), 2e3);
  return [
    live,
    actions,
    WME.labOn(state.labs, "discardOnOpen") ? discardSettings(state.autoDiscard || {}) : null,
    packRulesBox(state),
  ];
}

// Règles des paquets (src/content.js, packRulesRun) : à chaque paquet ouvert, une carte dont le titre contient un mot ou
// qui a une rareté reçoit une étiquette, devient favorite, ou fait sonner une notification. « Appliquer » fait la même
// chose sur toute la collection. Chaque changement est enregistré tout de suite ; ce ne sont pas des fonctions avancées.
function packRulesBox(state) {
  const rules = (state.packRules || []).map((r) => ({ ...r, words: (r.words || []).join(", ") }));
  const save = () => ask("packRules", { rules });
  const list = h("div", {});
  const result = h("div", {});
  const draw = () => fill(list, ...rules.map((rule, i) => {
    const check = (key, label, onChange) => h("label", { className: "inline" }, h("input", { type: "checkbox", checked: Boolean(rule[key]), on: { change: onChange || ((e) => { rule[key] = e.target.checked; save(); }) } }), ` ${label}`);
    return h("div", { className: "box" },
      h("div", {}, h("input", { type: "text", value: rule.words, placeholder: "mots du titre : paris, football…", className: "wide",
        on: { change: (e) => { rule.words = e.target.value; save(); } } })),
      h("div", {}, h("span", { className: "muted" }, "Raretés : "), ...RARITY_CODES.map((code) => h("label", { className: "inline" },
        h("input", { type: "checkbox", checked: (rule.rarities || []).includes(code), on: { change: (e) => {
          rule.rarities = e.target.checked ? [...(rule.rarities || []), code] : (rule.rarities || []).filter((x) => x !== code);
          save();
        } } }), " ", rar(code)))),
      h("div", {}, "Q-Score entre ", qInput(rule.qMin, "0", (v) => { rule.qMin = v; save(); }), " et ", qInput(rule.qMax, "100", (v) => { rule.qMax = v; save(); })),
      h("div", {}, h("label", {}, "Étiquette ", h("input", { type: "text", value: rule.tag || "", placeholder: "aucune", className: "wide-small",
        on: { change: (e) => { rule.tag = e.target.value; save(); } } })), " ", check("star", "★ Favori"),
      " ", check("notify", "🔔 Notifier", async (e) => {
        const input = e.target;
        if (input.checked && !await chrome.permissions.request({ permissions: ["notifications"] }).catch(() => false)) { input.checked = false; return; }
        rule.notify = input.checked;
        save();
      }), " ", h("button", { className: "act small", title: "Supprimer cette règle", on: { click: () => { rules.splice(i, 1); save(); draw(); } } }, "×")));
  }));
  draw();
  const poll = async (button) => {
    for (;;) {
      const r = await ask("panel", { action: "packRulesStatus" });
      const job = r.ok && r.job;
      if (!job) return;
      fill(result, h("p", { className: job.error ? "error" : "muted" }, job.error ? `${job.phase} : ${job.error}`
        : `${job.phase} : ${fr(job.done)} / ${fr(job.total)}${job.running ? "" : ` (favoris : ${fr(job.starred)}, étiquettes : ${fr(job.tagged)})`}`));
      if (!job.running) { button.disabled = false; return; }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  };
  const previewButton = h("button", { className: "act", on: { click: async () => {
    const r = await ask("panel", { action: "packRulesPreview" });
    if (!r.ok) { fill(result, h("p", { className: "error" }, r.error)); return; }
    const names = Object.entries(r.tags);
    fill(result, h("p", {}, r.star || names.length ? `Sur ta collection, favoris à poser : ${fr(r.star)}${names.map(([n, c]) => `, « ${n} » : ${fr(c)}`).join("")}.`
      : "Ta collection suit déjà les règles."), r.sample.length ? h("p", { className: "muted" }, `Par exemple : ${r.sample.join(", ")}…`) : null);
  } } }, "Voir sur ma collection");
  const applyButton = h("button", { className: "act primary", on: { click: async () => {
    if (!await dialog({ title: "Appliquer les règles à toute ta collection ?", lines: ["Les favoris et les étiquettes sont posés par lots, sans rien retirer. Le travail continue panneau fermé."], ok: "Appliquer" })) return;
    applyButton.disabled = true;
    const r = await ask("panel", { action: "packRulesApply" });
    if (!r.ok) { applyButton.disabled = false; fill(result, h("p", { className: "error" }, r.error)); return; }
    poll(applyButton);
  } } }, "Appliquer à ma collection");
  poll(applyButton);
  return h("div", { className: "box" },
    h("h3", {}, "Règles des paquets", info("À chaque paquet ouvert, à la main ou en auto : une carte dont le titre commence par l'un des mots (accents et majuscules " +
      "ignorés) ET qui a l'une des raretés cochées ET un Q-Score (note sur 100 de l'article) dans la plage donnée reçoit l'étiquette, devient favorite et/ou fait sonner une notification. Un critère vide ne compte pas ; " +
      "une règle sans mot, rareté ni Q-Score, ou sans action, est ignorée. Une carte à mettre en favori n'est pas défaussée par la défausse automatique. " +
      "La notification ne sonne que pour un paquet ouvert en auto, ou quand l'onglet est caché.")),
    list,
    h("div", { className: "row" }, h("button", { className: "act", on: { click: () => { rules.push({ id: `r${Date.now()}`, words: "", rarities: [], qMin: null, qMax: null, tag: "", star: false, notify: false }); draw(); } } }, "+ Règle"),
      " ", previewButton, " ", applyButton),
    state.ruleError ? h("p", { className: "warn" }, `Dernière pose à l'ouverture : ${state.ruleError}`) : null,
    result);
}

// Défausse automatique à l'ouverture d'un paquet (src/content.js, autoDiscard) : fonction avancée, active
// dès qu'elle est cochée dans Réglages. Ici, ses règles ; chaque changement est enregistré tout de suite.
function discardSettings(rules) {
  const r = { rarities: ["C", "PC"], maxPrice: null, duplicatesOnly: true, ...rules };
  const save = () => ask("autoDiscard", { rules: r });
  const max = h("input", { type: "number", min: 0, step: 1, value: r.maxPrice ?? "", placeholder: "sans limite", className: "small wide-small",
    on: { change: () => { r.maxPrice = max.value === "" ? null : Math.max(0, Math.round(Number(max.value))); save(); } } });
  return h("div", { className: "box" },
    h("h3", {}, "Défausse à l'ouverture des paquets (active)", info("Jamais une shiny. Avec une cote maximum, une carte dont le prix n'est pas " +
      "encore connu attend sa lecture (2 min au plus) puis est gardée.\nPour l'arrêter : Réglages, Fonctions avancées.")),
    h("div", {}, h("span", { className: "muted" }, "Raretés : "), ...RARITY_CODES.map((code) => h("label", { className: "inline" },
      h("input", { type: "checkbox", checked: r.rarities.includes(code), on: { change: (e) => {
        r.rarities = e.target.checked ? [...r.rarities, code] : r.rarities.filter((x) => x !== code);
        save();
      } } }), " ", rar(code)))),
    h("label", {}, "Cote au plus ", max, " WB"),
    h("label", {}, h("input", { type: "checkbox", checked: r.duplicatesOnly, on: { change: (e) => { r.duplicatesOnly = e.target.checked; save(); } } }),
      " Seulement les doublons (une carte que j'avais déjà, ou un 2ᵉ exemplaire dans le même paquet)"));
}

// Le dernier paquet (#23) : chaque carte, nouvelle ou doublon, son prix, et la valeur du paquet.
function lastPack(last) {
  if (!last) return null;
  const tag = (c) => (c.isNew === true ? "Nouvelle" : c.isNew === false ? "Doublon" : "");
  return h("div", { className: "box" },
    h("h3", {}, `Dernier paquet · ${time(last.at)}${last.auto ? " (auto)" : ""} · ≈ ${wb(last.value)} WB`),
    h("table", {}, ...last.cards.map((c) => h("tr", {},
      h("td", {}, c.title), h("td", {}, rar(c.rarity, c.shiny)), h("td", { className: c.isNew ? "new" : "muted" }, tag(c)),
      h("td", { className: "num" }, Number.isFinite(c.price) ? wb(c.price) : "—")))),
    (last.fresh || last.doubles) ? h("p", { className: "muted" }, `${last.fresh} nouvelle(s) · ${last.doubles} doublon(s)`) : null);
}

// Taux de tirage du jour (#24), remis à zéro à minuit (heure du navigateur).
function todayRates(today) {
  if (!today || !today.packs) return null;
  return h("div", { className: "box" },
    h("h3", {}, `Aujourd'hui · ${today.packs} paquet(s) · ${today.cards} carte(s)`),
    rarityTable(today.byRarity, today.cards));
}

// Raretés tirées : rareté, barre, nombre de cartes, part.
function rarityTable(byRarity, total) {
  const order = (r) => (WME.rank(r) < 0 ? -1 : WME.rank(r));
  const rows = Object.entries(byRarity).sort(([a], [b]) => order(b) - order(a));
  const most = Math.max(...rows.map(([, n]) => n), 1);
  return h("table", { className: "rates" }, ...rows.map(([r, n]) => h("tr", {}, h("td", {}, rar(r)), h("td", { className: "bar-cell" }, bar(n, most)),
    h("td", { className: "num" }, fr(n)), h("td", { className: "num" }, pctText(n, total)))));
}

// Récap des paquets ouverts, à la main et en auto (pullRecap, src/lib.js).
function pullsRecap(recap) {
  if (!recap || !(recap.packs || recap.earlier)) return null;
  const total = recap.cards + recap.earlier;
  return h("div", { className: "box" },
    h("h3", {}, `Paquets ouverts · ${fr(total)} carte(s)`, recap.earlier > 0 ? info(`Dont ${fr(recap.earlier)} carte(s) ouvertes avant l'installation, ` +
      "reprises des compteurs de l'extension « Prix moyen collection » : comptées dans la répartition par rareté, sans prix ni détail.") : null),
    rarityTable(recap.byRarity, total),
    recap.shiny > 0 && h("p", { className: "muted" }, `✦ ${recap.shiny} shiny`),
    recap.packs > 0 && h("p", {}, `Depuis le ${dateTime(recap.since)} : ${recap.packs} paquet(s) · ${recap.cards} carte(s) · ≈ ${wb(recap.value)} WB`),
    recap.packs > 0 && h("p", { className: "muted" }, `${recap.auto} en auto · ${recap.manual} à la main`),
    recap.missing > 0 && h("p", { className: "muted" }, `${recap.missing} carte(s) sans prix (shiny, aucune vente ou pas encore lu)`),
    recap.best.length > 0 && h("p", { className: "muted" }, "Meilleurs tirages : " + recap.best.map((c) => `${c.title} ${c.rarity} ≈ ${wb(c.price)}`).join(" · ")),
    h("button", { className: "act", on: { click: async () => {
      if (await dialog({ title: "Remettre le récap à zéro", lines: ["Tous les paquets notés et les compteurs repris seront oubliés."], ok: "Remettre à zéro" })) { await ask("clearPulls"); draw(false); }
    } } }, "Remettre le récap à zéro"));
}

function clickStatus(state) {
  const info = state.clickInfo;
  if (!info || !state.autoClickPack) return null;
  const notes = [info.challengeVisible && "vérification affichée", info.userQuiet ? "joueur inactif" : "joueur actif : pas de changement de page"].filter(Boolean);
  return h("p", { className: "muted" }, `État : ${info.status} · ${notes.join(" · ")}`);
}

// ------------------------------------------------------------------ Enchères : deux sous-onglets. Achat : mes mises
// en cours, ce que j'ai gagné, les bonnes affaires vues sur le marché (#16). Vente : mes ventes en cours, terminées, et
// mes doublons à mettre en vente. Tout en lecture, sauf « Vendre » (sur clic, après confirmation) ; miser reste au site
// (ou au bot). La partie en direct se relit toute seule toutes les 5 s (le site, au plus toutes les 20 s).
let auctionSide = "buy";
const leftText = (at) => {
  if (!at) return "?";
  const min = Math.max(0, Math.round((at - Date.now()) / 60e3));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
};
const nextBid = (price) => Math.max(Math.ceil(1.1 * price), price + 1); // mise minimum du site
const quoteText = (a) => (a.shiny ? "✦ ?" : a.quote ? `${a.quote.sure ? "" : "≈ "}${wb(a.quote.avg)}` : "?");
// Écart d'un prix à la cote, en vert sous la cote, en rouge au-dessus (inversé pour un vendeur).
const gapCell = (price, a, seller) => {
  if (!a.quote || !(a.quote.avg > 0) || !(price > 0)) return h("td", { className: "num muted" }, "—");
  const pct = Math.round((price / a.quote.avg - 1) * 100);
  const good = seller ? pct >= 0 : pct <= 0;
  return h("td", { className: `num ${good ? "good" : "error"}` }, `${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.abs(pct)} %`);
};
const cardCell = (a) => h("td", {}, a.title, " ", rar(a.rarity, a.shiny));

// Sniper : les enchères sous la cote, lues à la demande ; un clic ouvre l'enchère, la mise se fait sur le site (ou par
// l'enchère automatique, fonction avancée, au-dessus).
const sniperChoice = { sort: "ending_soon", rarities: [], minPct: 25 };
async function sniperView() {
  const list = h("div", {});
  const status = h("p", { className: "muted" });
  const more = h("button", { className: "act small", hidden: true, on: { click: () => read(true) } }, "Charger la suite");
  const refresh = async () => {
    const r = await ask("panel", { action: "sniperStatus", minPct: sniperChoice.minPct });
    if (!r.ok) { status.textContent = r.error; return; }
    status.textContent = r.error || (r.loading ? "Lecture du marché…" : r.at ? `${fr(r.read)} enchère(s) lue(s) à ${time(r.at)}` +
      (r.waiting ? `, ${fr(r.waiting)} prix en cours de lecture` : "") + "." : "Clique sur « Lire le marché ».");
    more.hidden = !r.hasMore;
    fill(list, r.deals.length ? h("table", {},
      h("tr", {}, h("th", {}, "Carte"), h("th", { className: "num" }, "Mise min."), h("th", { className: "num" }, "Cote"), h("th", { className: "num" }, "Remise"), h("th", { className: "num" }, "Fin")),
      ...r.deals.map((d) => h("tr", { title: "Ouvrir cette enchère", className: "link", on: { click: () => goTo(`/marketplace/${encodeURIComponent(d.id)}`) } },
        h("td", {}, d.title, " ", rar(d.rarity), d.leading ? h("span", { className: "tag-lead" }, " en tête") : null),
        h("td", { className: "num" }, wb(d.bid)), h("td", { className: "num" }, wb(d.price)),
        h("td", { className: "num good" }, `−${d.pct} %`), h("td", { className: "num" }, leftText(d.endAt)))))
      : r.at && !r.loading ? h("p", { className: "muted" }, "Rien sous la cote avec cette remise pour l'instant.") : null);
  };
  const read = async (next) => {
    const r = await ask("panel", { action: "sniperRead", sort: sniperChoice.sort, rarities: sniperChoice.rarities, more: next });
    if (!r.ok) status.textContent = r.error;
    refresh();
  };
  const timer = setInterval(() => (list.isConnected ? document.hidden || refresh() : clearInterval(timer)), 3e3);
  refresh();
  return [
    h("p", { className: "muted" }, "Enchères sous la cote", info("Une page de 50 enchères à chaque clic. Les prix manquants sont lus au fil des " +
      "secondes, dans le quota habituel : les bonnes affaires s'ajoutent à mesure. Prix fiables seulement, jamais un shiny. Ici, rien n'est misé : " +
      "seule l'enchère automatique (fonction avancée) mise à ta place.")),
    h("div", {}, ...RARITY_CODES.map((code) => h("label", { className: "inline" }, h("input", { type: "checkbox", checked: sniperChoice.rarities.includes(code),
      on: { change: (e) => { sniperChoice.rarities = e.target.checked ? [...sniperChoice.rarities, code] : sniperChoice.rarities.filter((x) => x !== code); } } }), " ", code))),
    h("label", {}, "Ordre ", h("select", { on: { change: (e) => { sniperChoice.sort = e.target.value; } } },
      ...[["ending_soon", "Fin proche"], ["recent", "Plus récentes"]].map(([v, l]) => h("option", { value: v, selected: sniperChoice.sort === v }, l)))),
    h("label", {}, "Remise d'au moins ", h("select", { on: { change: (e) => { sniperChoice.minPct = Number(e.target.value); refresh(); } } },
      ...[[0, "toutes"], [10, "10 %"], [25, "25 %"], [50, "50 %"]].map(([v, l]) => h("option", { value: v, selected: sniperChoice.minPct === v }, l)))),
    h("button", { className: "act primary", on: { click: () => read(false) } }, "Lire le marché"), " ", more, status, list,
  ];
}

// Enchère automatique (fonction avancée autoBid, src/content.js bidNext) : la règle, gardée dans wmBidRule ; un réglage
// changé arrête la règle. L'état (pause, dernière action, mises faites) est relu toutes les 5 s.
async function bidRuleBox() {
  const first = await ask("panel", { action: "bidStatus" });
  const rule = first.ok ? { ...first.rule } : WME.cleanBidRule(null);
  const status = h("p", {});
  const detail = h("div", {});
  const toggle = h("button", { className: "act" });
  const save = () => ask("panel", { action: "bidRuleSet", rule });
  const showState = async () => {
    const r = await ask("panel", { action: "bidStatus" });
    if (!r.ok) { fill(detail, ...error(r)); return; }
    const s = r.state;
    status.className = s.paused ? "warn" : rule.on ? "good" : "muted";
    status.textContent = s.paused ? `En pause : ${s.paused}` : rule.on
      ? `Active : mise sur les enchères à au moins ${rule.minPct} % sous la cote, ${fr(rule.maxBid)} WB au plus par mise (page du site ouverte).` : "Arrêtée.";
    toggle.textContent = rule.on ? "Arrêter" : "Activer";
    fill(detail,
      s.last ? h("p", { className: "muted" }, `Dernier passage (${time(s.last.at)}) : ${s.last.text}.`) : null,
      s.paused ? h("button", { className: "act small", on: { click: async () => { await ask("panel", { action: "bidPause", on: false }); showState(); } } }, "Reprendre")
        : rule.on ? h("button", { className: "act small", on: { click: async () => { await ask("panel", { action: "bidPause", on: true }); showState(); } } }, "Mettre en pause") : null,
      s.log && s.log.length ? h("details", {}, h("summary", {}, `Mises faites (${s.log.length})`),
        h("table", {}, ...s.log.map((b) => h("tr", { className: "link", title: "Ouvrir cette enchère", on: { click: () => goTo(`/marketplace/${encodeURIComponent(b.id)}`) } },
          h("td", {}, b.title, " ", rar(b.rarity)), h("td", { className: "num" }, wb(b.amount)), h("td", { className: "num" }, `cote ${wb(b.price)}`),
          h("td", { className: "num good" }, `−${b.pct} %`), h("td", { className: "num" }, time(b.at)))))) : null);
  };
  const changed = async () => { rule.on = false; await save(); showState(); };
  const number = (key, placeholder, min) => h("input", { type: "number", min, step: 1, value: rule[key] ?? "", placeholder, className: "small wide-small",
    on: { change: (e) => { rule[key] = e.target.value === "" ? null : Math.max(min, Math.round(Number(e.target.value))); changed(); } } });
  toggle.addEventListener("click", async () => {
    if (!rule.on) {
      if (!rule.maxBid) { status.className = "error"; status.textContent = "Fixe d'abord un plafond par mise."; return; }
      if (!await dialog({ title: "Enchère automatique", lines: [
        `L'extension misera toute seule, sans autre confirmation, sur les enchères du marché ${rule.rarities.length ? `(${rule.rarities.join(", ")}) ` : ""}` +
          `dont la mise minimum est au moins ${rule.minPct} % sous la cote fiable, ${fr(rule.maxBid)} WB au plus par mise.`,
        `Au plus ${rule.maxOpen} mise(s) en cours à la fois ; ${rule.keep ? `${fr(rule.keep)} WB de ton solde jamais dépensés.` : "tout ton solde peut servir."}`,
        "Une mise ne s'annule pas : si tu restes en tête, tu paies la carte. Elle tourne jusqu'à « Arrêter », avec un onglet du site ouvert."], ok: "Activer" })) return;
    }
    rule.on = !rule.on;
    const saved = await save();
    if (!saved.ok) { rule.on = false; fill(detail, ...error(saved)); }
    showState();
  });
  const box = h("div", { className: "box" },
    h("h3", {}, "Enchère automatique", info("Toutes les minutes au plus, l'extension lit la première page du marché (fin proche, raretés choisies) et mise " +
      "sur l'enchère la plus sous sa cote, à la mise minimum du site. Prix fiables seulement : jamais un shiny, ni tes ventes, ni une enchère où tu es " +
      "en tête, ni une enchère qui finit avant le délai choisi. Une enchère refusée n'est pas retentée avant 10 min.\nElle s'arrête (pause) si le " +
      "site demande une vérification ou ne répond pas clairement, et attend 10 min s'il limite les requêtes.")),
    h("div", {}, h("span", { className: "muted" }, "Raretés (aucune : toutes) : "), ...RARITY_CODES.map((code) => h("label", { className: "inline" },
      h("input", { type: "checkbox", checked: rule.rarities.includes(code), on: { change: (e) => {
        rule.rarities = e.target.checked ? [...rule.rarities, code] : rule.rarities.filter((x) => x !== code);
        changed();
      } } }), ` ${code}`))),
    h("div", {}, "Remise d'au moins ", number("minPct", "30", 5), " % · plafond ", number("maxBid", "obligatoire", 1), " WB par mise"),
    h("div", {}, "Au plus ", number("maxOpen", "3", 1), " mise(s) en cours · garder ", number("keep", "0", 0), " WB"),
    h("div", {}, "Pas d'enchère qui finit dans moins de ", number("minLeftMin", "2", 1), " min"),
    toggle, status, detail);
  showState();
  const timer = setInterval(() => (box.isConnected ? document.hidden || showState() : clearInterval(timer)), 5e3);
  return box;
}

async function auctionsView() {
  const seg = h("div", { className: "seg", role: "tablist" }, ...[["buy", "Achat"], ["sell", "Vente"], ["sniper", "Sniper"], ["deals", "Bilan"]].map(([key, label]) =>
    h("button", { className: auctionSide === key ? "on" : "", role: "tab", ariaSelected: String(auctionSide === key),
      on: { click: () => { auctionSide = key; draw(true); } } }, label)));
  if (auctionSide === "deals") return [seg, ...(await dealsView())];
  if (auctionSide === "sniper") return [seg, ...(await labActive("autoBid") ? [await bidRuleBox()] : []), ...(await sniperView())];
  const live = h("div", {}, h("p", { className: "muted" }, "Lecture de tes enchères…"));
  const can = { now: await labActive("sellPanel"), queue: await labActive("autoSell") };
  const queue = h("div", {});
  const stamp = h("span", { className: "muted" });
  let force = false;
  const refresh = async () => {
    const [state, m] = await Promise.all([ask("state"), ask("panel", { action: "market", refresh: force })]);
    force = false;
    stamp.textContent = m.ok ? ` lu à ${time(m.at)}` : "";
    fill(live, ...(auctionSide === "buy" ? buyLive(state, m) : sellLive(m)));
    if (auctionSide === "sell" && can.queue) fill(queue, await sellQueueBox(refresh));
  };
  const again = h("button", { className: "act small", on: { click: () => { force = true; refresh(); } } }, "Relire");
  refresh();
  const timer = setInterval(() => (live.isConnected ? document.hidden || refresh() : clearInterval(timer)), 5e3);
  return [seg, h("p", { className: "muted" }, "Tes enchères sur le marché du site", stamp, again), live, queue,
    ...(auctionSide === "buy" ? await buyStatic() : [...(can.queue ? [await sellRuleBox()] : []), ...(can.now || can.queue ? await sellStatic(can) : [])])];
}

let dealUnit = "day";
// Bilan des achats et ventes (recordDeals, src/lib.js), sur la période où rien ne manque.
async function dealsView() {
  const market = await ask("panel", { action: "market", refresh: true });
  const { wmDeals } = await chrome.storage.local.get("wmDeals");
  const state = await ask("state");
  const s = WME.dealSummary(wmDeals);
  const signed = (n) => h("span", { className: n < 0 ? "tag-out" : "good" }, `${n > 0 ? "+" : ""}${fr(n)}`);
  const day = (at) => new Date(at).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
  const line = (label, t) => h("tr", {}, h("td", {}, label), h("td", { className: "num" }, `${fr(t.spent)} (${fr(t.bought)})`),
    h("td", { className: "num" }, `${fr(t.earned)} (${fr(t.sold)})`), h("td", { className: "num" }, signed(t.earned - t.spent)));
  const table = (...rows) => h("table", {}, h("tr", {}, h("th", {}, ""), h("th", { className: "num" }, "Achats"), h("th", { className: "num" }, "Ventes"),
    h("th", { className: "num" }, "Solde")), ...rows);
  return [
    h("h3", {}, "Bilan en WB", info("Enchères gagnées et ventes réglées, au prix final affiché par le site ; entre parenthèses, leur nombre.\n" +
      "Le site ne garde que les dernières : l'extension les note à chaque lecture (toutes les 10 min avec un onglet du site ouvert). " +
      "S'il a pu en passer sans qu'elle les voie, le bilan repart de la date à partir de laquelle rien ne manque.")),
    state && state.ok !== false && state.dealBook === false ? h("p", { className: "warn" }, "Bilan coupé (Réglages, Fonctionnalités) : plus rien n'est noté.") : null,
    market.ok ? null : h("p", { className: "error" }, market.error),
    s.from === null ? h("p", { className: "muted" }, "Aucune enchère réglée pour l'instant.") : [
      h("p", { className: "muted" }, s.since ? `Complet depuis le ${dateTime(s.since)}.` : `Tout ce que le site gardait, depuis le ${dateTime(s.from)}.`),
      table(line("Aujourd'hui", s.today), line("7 jours", s.week), line("Total", s.all)),
      h("p", { className: "muted" }, `${fr(s.all.unsold)} invendue(s)`),
      h("h4", {}, "Par ", h("select", { on: { change: (e) => { dealUnit = e.target.value; draw(true); } } },
        ...[["day", "jour"], ["week", "semaine"], ["month", "mois"]].map(([v, l]) => h("option", { value: v, selected: dealUnit === v }, l)))),
      table(...WME.groupDays(s.days, dealUnit).map((d) => line(dealUnit === "month" ? new Date(d.at).toLocaleDateString("fr-FR", { month: "long", year: "numeric" })
        : `${dealUnit === "week" ? "sem. du " : ""}${day(d.at)}`, d))),
    ],
    ...(await gainsView(signed)),
  ];
}

// Profit carte par carte (#32) : reventes, et achats gardés à la cote.
async function gainsView(signed) {
  const g = await ask("panel", { action: "dealGains" });
  if (!g.ok) return [h("p", { className: "error" }, g.error)];
  const table = (heads, rows) => h("table", {}, h("tr", {}, ...heads.map((t, i) => h("th", { className: i ? "num" : "" }, t))), ...rows);
  const cells = (title, rarity, ...values) => h("tr", {}, h("td", {}, `${title} `, rar(rarity)), ...values.map((v) => h("td", { className: "num" }, v)));
  return [
    h("h3", {}, "Reventes ", g.realized.length ? signed(g.total) : null, info("Une vente est rapprochée de l'achat précédent de la même " +
      "carte dans la même rareté, d'après ce bilan. Une carte tirée d'un paquet puis vendue n'y est pas.")),
    g.realized.length ? table(["Carte", "Achat", "Vente", "Profit"], g.realized.map((r) => cells(r.title, r.rarity, wb(r.paid), wb(r.got), signed(r.profit))))
      : h("p", { className: "muted" }, "Aucune revente d'une carte achetée pour l'instant."),
    h("h3", {}, "Achats gardés ", g.open.length ? signed(g.latent) : null, info("Cartes achetées, pas revendues et encore dans ta collection : " +
      "leur cote moins le prix payé. Les achats notés à partir de la version 1.5.")),
    g.open.length ? table(["Carte", "Payé", "Cote", "Écart"], g.open.map((r) => cells(r.title, r.rarity, wb(r.paid), r.quote === null ? "?" : wb(r.quote),
      r.gain === null ? "?" : signed(r.gain)))) : h("p", { className: "muted" }, "Aucun."),
  ];
}

function buyLive(state, m) {
  const out = [];
  if (!m.ok) out.push(h("p", { className: "error" }, m.error));
  else {
    const lead = m.bidding.filter((a) => a.leading);
    const engaged = lead.reduce((n, a) => n + a.price, 0);
    out.push(m.balance !== null && m.balance !== undefined ? h("p", { className: "big" }, `${fr(m.balance)} WB`) : null,
      m.balance !== null && m.balance !== undefined ? h("p", { className: "muted" }, "Ton solde" + (engaged ? ` · ≈ ${wb(engaged)} WB misés là où tu es en tête` : "")) : null,
      h("h3", {}, `Mes mises en cours (${m.bidding.length})`),
      m.bidding.length ? h("p", { className: "muted" }, `En tête sur ${lead.length} · engagé ≈ ${wb(engaged)} WB`) : null,
      m.bidding.length ? h("table", {},
        h("tr", {}, h("th", {}, "Carte"), h("th", { className: "num" }, "Mise"), h("th", { className: "num" }, "Cote"), h("th", {}, "État"), h("th", { className: "num" }, "Fin")),
        ...m.bidding.map((a) => h("tr", {}, cardCell(a), h("td", { className: "num" }, wb(a.price)), h("td", { className: "num" }, quoteText(a)),
          h("td", {}, a.leading ? h("span", { className: "tag-lead" }, "en tête") : [h("span", { className: "tag-out" }, "dépassé"),
            h("div", { className: "muted" }, `relance dès ${wb(nextBid(a.price))}`)]),
          h("td", { className: "num" }, leftText(a.endAt)))))
        : h("p", { className: "muted" }, "Aucune mise en cours."),
      h("h3", {}, "Gagnées récemment"),
      m.won.length ? h("table", {},
        h("tr", {}, h("th", {}, "Carte"), h("th", { className: "num" }, "Payé"), h("th", { className: "num" }, "Cote"), h("th", { className: "num" }, "Écart")),
        ...m.won.map((a) => { const paid = a.final ?? a.price; return h("tr", {}, cardCell(a), h("td", { className: "num" }, wb(paid)),
          h("td", { className: "num" }, quoteText(a)), gapCell(paid, a, false)); }))
        : h("p", { className: "muted" }, "Rien de gagné récemment."));
  }
  const deals = (state && state.auctionDeals) || [];
  out.push(h("h3", {}, "Bonnes affaires sur les pages du marché ouvertes"),
    deals.length ? h("table", {},
      h("tr", {}, h("th", {}, "Carte"), h("th", { className: "num" }, "Mise min."), h("th", { className: "num" }, "Cote"), h("th", { className: "num" }, "Écart"), h("th", { className: "num" }, "Fin")),
      ...deals.map((d) => h("tr", {}, h("td", {}, `${d.title} `, rar(d.rarity)), h("td", { className: "num" }, wb(d.bid)),
        h("td", { className: "num" }, wb(d.price)), h("td", { className: `num ${d.kind === "deal" ? "good" : "error"}` }, `${d.pct > 0 ? "+" : "−"}${Math.abs(d.pct)} %`),
        h("td", { className: "num" }, leftText(d.endAt)))))
      : h("p", { className: "muted" }, "Aucune pour l'instant. Ouvre le marché du site (tri « Fin proche » pour les bonnes affaires) : les enchères affichées dont le prix est connu apparaissent ici."));
  return out;
}

async function buyStatic() {
  const state = await ask("state");
  return [
    h("label", {}, h("input", { type: "checkbox", checked: Boolean(state && state.deals), on: { change: (e) => ask("deals", { on: e.target.checked }) } }),
      " Marquer les enchères sur le marché : « −34 % » bonne affaire, « +50 % » surcotée",
    info("Bonne affaire : l'enchère finit dans moins de 15 min et la mise minimum est au moins 25 % sous le prix moyen de la semaine. " +
      "Surcotée : la mise minimum dépasse ce prix de 50 % ou plus. Seulement avec un prix fiable, jamais pour un shiny.")),
  ];
}

function sellLive(m) {
  if (!m.ok) return [h("p", { className: "error" }, m.error)];
  const total = m.selling.reduce((n, a) => n + a.price, 0);
  const slots = m.max ? ` · ${Math.max(0, m.max - m.selling.length)} créneau(x) libre(s) sur ${m.max}` : "";
  return [
    h("h3", {}, `Mes ventes en cours (${m.selling.length}${m.max ? ` / ${m.max}` : ""})`),
    m.selling.length ? h("p", { className: "muted" }, `Rapporterait ≈ ${wb(total)} WB au prix actuel${slots}`) : h("p", { className: "muted" }, `Aucune vente en cours${slots}.`),
    m.selling.length ? h("table", {},
      h("tr", {}, h("th", {}, "Carte"), h("th", { className: "num" }, "Mise"), h("th", { className: "num" }, "Cote"), h("th", {}, "Enchérisseur"), h("th", { className: "num" }, "Fin")),
      ...m.selling.map((a) => h("tr", {}, cardCell(a),
        h("td", { className: "num" }, a.hasBid ? wb(a.price) : h("span", { className: "muted", title: "Mise de départ, personne n'a encore misé" }, `départ ${wb(a.price)}`)),
        h("td", { className: "num" }, quoteText(a)), h("td", {}, a.bidder || (a.hasBid ? "?" : h("span", { className: "muted" }, "personne"))),
        h("td", { className: "num" }, leftText(a.endAt))))) : null,
    h("h3", {}, "Terminées récemment"),
    m.history.length ? h("table", {},
      h("tr", {}, h("th", {}, "Carte"), h("th", { className: "num" }, "Vendue"), h("th", { className: "num" }, "Cote"), h("th", { className: "num" }, "Écart")),
      ...m.history.map((a) => {
        const sold = a.status !== "settled_unsold" && a.final !== null && a.final > 0;
        return h("tr", {}, cardCell(a), h("td", { className: "num" }, sold ? wb(a.final) : h("span", { className: "muted" }, "invendue")),
          h("td", { className: "num" }, quoteText(a)), sold ? gapCell(a.final, a, true) : h("td", {}));
      }))
      : h("p", { className: "muted" }, "Aucune vente terminée récemment."),
  ];
}

// Vente par règle (fonction avancée autoSell) : toutes les cartes sous un prix, mises aux enchères dès qu'un créneau se
// libère. Aperçu, puis activation confirmée ; la règle est gardée.
async function sellRuleBox() {
  const { wmSellRule } = await chrome.storage.local.get("wmSellRule");
  const rule = { on: false, rarities: ["C", "PC"], maxPrice: 50, minutes: 10, base: null, keepOne: true, neverSold: false, tagged: false, qMin: null, qMax: null, ...(wmSellRule || {}) };
  const result = h("div", {});
  const status = h("p", {});
  const toggle = h("button", { className: "act" });
  const showState = () => {
    status.className = rule.on ? "good" : "muted";
    status.textContent = rule.on ? `Active : les cartes sous ${fr(rule.maxPrice)} WB partent aux enchères (page du site ouverte).` : "Arrêtée.";
    toggle.textContent = rule.on ? "Arrêter" : "Activer";
    toggle.hidden = !rule.on && !result.childElementCount;
  };
  const save = () => ask("panel", { action: "sellRuleSet", rule });
  // Un réglage changé arrête la règle : on revoit la liste avant de la relancer.
  const changed = async () => { rule.on = false; result.replaceChildren(); await save(); showState(); };
  const check = (key, label) => h("label", {}, h("input", { type: "checkbox", checked: Boolean(rule[key]), on: { change: (e) => { rule[key] = e.target.checked; changed(); } } }), label);
  const number = (key, placeholder) => h("input", { type: "number", min: 1, step: 1, value: rule[key] ?? "", placeholder, className: "small wide-small",
    on: { change: (e) => { rule[key] = e.target.value === "" ? null : Math.max(1, Math.round(Number(e.target.value))); changed(); } } });
  const preview = async () => {
    fill(result, h("p", { className: "muted" }, "Recherche…"));
    const reply = await ask("panel", { action: "sellRulePreview", rule });
    if (!reply.ok) return fill(result, ...error(reply));
    fill(result,
      h("p", {}, h("b", {}, `${fr(reply.count)} exemplaire(s) à vendre`), reply.protected ? ` · ${fr(reply.protected)} gardé(s) (favori, étiquette)` : ""),
      reply.unknown ? h("p", { className: "muted" }, `${fr(reply.unknown)} carte(s) sans prix lu : lecture demandée, elles rejoindront la liste ensuite.`) : null,
      reply.max ? h("p", { className: "muted" }, `Le site permet ${reply.max} vente(s) à la fois : au plus ≈ ${fr(reply.max * 60 / rule.minutes)} par heure.`) : null,
      reply.cards.length ? h("details", {}, h("summary", {}, "Voir les cartes"),
        h("table", {}, ...reply.cards.map((c) => h("tr", {}, h("td", {}, c.title, " ", rar(c.rarity)),
          h("td", { className: "num" }, c.price === null ? "jamais vendue" : `cote ${wb(c.price)}`), h("td", { className: "num" }, `départ ${wb(c.base)}`))))) : null);
    showState();
    return reply;
  };
  toggle.addEventListener("click", async () => {
    if (!rule.on) {
      if (!rule.rarities.length || !rule.maxPrice) return;
      const reply = await preview();
      if (!reply || !await dialog({ title: "Vente automatique par règle", lines: [
        `${fr(reply.count)} exemplaire(s) partiront aux enchères sans autre confirmation, puis ceux que tu obtiendras ensuite et qui répondent à la règle.`,
        rule.keepOne ? "Un exemplaire de chaque carte est gardé." : "Attention : tes derniers exemplaires partent aussi.",
        "Elle tourne jusqu'à « Arrêter », avec un onglet du site ouvert."], ok: "Activer" })) return;
    }
    rule.on = !rule.on;
    const saved = await save();
    if (!saved.ok) { rule.on = false; fill(result, ...error(saved)); }
    showState();
  });
  const box = h("div", { className: "box" },
    h("h3", {}, "Vendre par règle", info("Toutes les cartes des raretés choisies dont la cote est sous ton prix partent aux enchères, une par créneau libre. " +
      "Jamais un favori ni un shiny ; une carte avec une étiquette autre que « Doublon » est gardée, sauf case cochée. Une invendue n'est pas " +
      "remise en vente avant 24 h. La règle s'arrête si le site demande une vérification (liste d'attente mise en pause).")),
    h("div", {}, h("span", { className: "muted" }, "Raretés : "), ...RARITY_CODES.map((code) => h("label", { className: "inline" },
      h("input", { type: "checkbox", checked: rule.rarities.includes(code), on: { change: (e) => {
        rule.rarities = e.target.checked ? [...rule.rarities, code] : rule.rarities.filter((x) => x !== code);
        changed();
      } } }), ` ${code}`))),
    h("div", {}, "Cote sous ", number("maxPrice", "50"), " WB · durée ",
      h("select", { on: { change: (e) => { rule.minutes = Number(e.target.value); changed(); } } },
        ...DURATIONS.map(([m, l]) => h("option", { value: m, selected: m === rule.minutes }, l)))),
    h("div", {}, "Q-Score entre ", qInput(rule.qMin, "0", (v) => { rule.qMin = v; changed(); }), " et ", qInput(rule.qMax, "100", (v) => { rule.qMax = v; changed(); }),
      info("Note sur 100 de l'article (« Q-Score : 94.24 » sur la fiche d'une carte). Vide : pas de borne. Une carte dont la note est inconnue n'est jamais vendue " +
        "par une règle qui en fixe une. Exemple : de 0 à 40 pour ne vendre que les cartes à article faible, de 80 à 100 pour garder les autres.")),
    h("div", {}, "Mise de départ ", number("base", "la cote"), " WB (vide : la cote)"),
    check("keepOne", " Garder un exemplaire de chaque carte"),
    check("neverSold", " Aussi les cartes jamais vendues"),
    check("tagged", " Aussi les cartes étiquetées (toutes étiquettes)"),
    h("button", { className: "act", on: { click: preview } }, "Voir les cartes"), " ", toggle, status, result);
  showState();
  return box;
}

// Liste d'attente de la vente automatique (src/content.js, sellNext) : lue dans le stockage, modifiée par le content script.
async function sellQueueBox(refresh) {
  const { wmSellQueue: q = {} } = await chrome.storage.local.get("wmSellQueue");
  const items = q.items || [];
  const act = async (action, extra) => { await ask("panel", { action, ...extra }); refresh(); };
  const duration = (m) => (DURATIONS.find(([d]) => d === m) || [0, `${m} min`])[1];
  return h("div", { className: "box" },
    h("h3", {}, `Liste d'attente (${items.length})`, info("Dès qu'un créneau de vente est libre, la première carte possible de la liste part aux enchères, " +
      "sans confirmation. Il faut un onglet du site ouvert.\nJamais un favori ni un shiny ; ton dernier exemplaire seulement si tu l'as confirmé en l'ajoutant. Une invendue n'est pas remise " +
      "dans la liste.\nAjouter : bouton « Vendre » d'une carte, puis « Ajouter à la file ».")),
    q.paused ? h("p", { className: "warn" }, `En pause : ${q.paused}`) : null,
    items.length ? h("table", {}, h("tr", {}, h("th", {}, "Carte"), h("th", { className: "num" }, "Mise"), h("th", { className: "num" }, "Durée"), h("th", {})),
      ...items.map((i) => h("tr", {},
        h("td", {}, i.title, " ", rar(i.rarity), q.notes && q.notes[i.key] ? h("div", { className: "muted" }, q.notes[i.key]) : null),
        h("td", { className: "num" }, i.base ? wb(i.base) : "cote"), h("td", { className: "num" }, duration(i.minutes)),
        h("td", {}, h("button", { className: "act small", on: { click: () => act("sellQueueRemove", { key: i.key }) } }, "Retirer")))))
      : h("p", { className: "muted" }, "Vide. Ajoute des cartes avec « Vendre », ci-dessous ou dans l'onglet Filtres."),
    items.length || q.paused ? h("button", { className: "act small", on: { click: () => act("sellQueuePause", { on: !q.paused }) } }, q.paused ? "Reprendre" : "Mettre en pause") : null,
    q.log && q.log.length ? h("p", { className: "muted" }, "Parties : " +
      q.log.slice(0, 5).map((s) => `${s.title} ${s.rarity} à ${wb(s.base)} (${time(s.at)})`).join(" · ")) : null);
}

// Doublons à vendre : mes cartes en plusieurs exemplaires, les plus chères d'abord, avec le formulaire de vente (prix
// de départ proposé : la cote). Même règle que l'onglet Filtres : jamais un favori ni un shiny.
async function sellStatic(can) {
  const reply = await ask("panel", { action: "filter", criteria: { source: "me", duplicates: true, sort: "value-desc", price: "all", rarities: [], tags: [] } });
  const head = [h("h3", {}, "Doublons à vendre", info("Un exemplaire en trop (ni favori ni shiny), mis aux enchères comme avec le bouton du " +
    "site.\nPrix de départ proposé : la cote de la carte dans sa rareté."))];
  if (!reply.ok) return [...head, h("p", { className: "error" }, reply.error)];
  const items = reply.items.filter((i) => i.sellCopy).slice(0, 25);
  if (!items.length) return [...head, h("p", { className: "muted" }, "Aucun doublon à vendre. Les autres cartes : onglet Filtres.")];
  return [...head, h("table", {}, h("tr", {}, h("th", {}, "Carte"), h("th", { className: "num" }, "Ex."), h("th", { className: "num" }, "Cote"), h("th", {})),
    ...items.map((i) => {
      const cell = h("td", {});
      const row = h("tr", {}, h("td", {}, i.title, " ", rar(i.rarity)), h("td", { className: "num", title: "Exemplaires de la carte, toutes raretés" }, fr(i.variants.reduce((n, v) => n + v.copies, 0))),
        h("td", { className: "num" }, i.state === "price" ? `${i.sure ? "" : "≈ "}${wb(i.price)}` : i.state === "never" ? "jamais vendue" : "?"), cell);
      cell.append(h("button", { className: "act small", on: { click: () => sellForm(i, row, cell, 4, can) } }, "Vendre"));
      return row;
    })),
  h("p", { className: "muted" }, "Les autres cartes, même en un seul exemplaire : onglet Filtres.")];
}

// ------------------------------------------------------------------ Réglages (construits une fois : pas de
// rafraîchissement automatique, un champ en cours de saisie n'est jamais effacé)
let settingsSide = "general";
async function settingsView() {
  const state = await ask("state");
  if (!state || state.ok === false) return error(state || {});
  const seg = h("div", { className: "seg", role: "tablist" }, ...[["general", "Général"], ["features", "Fonctionnalités"]].map(([key, label]) =>
    h("button", { className: settingsSide === key ? "on" : "", role: "tab", ariaSelected: String(settingsSide === key),
      on: { click: () => { settingsSide = key; draw(true); } } }, label)));
  if (settingsSide === "features") return [seg, ...(await featuresView(state))];
  const minSales = h("input", { type: "number", min: 1, max: 50, step: 1, value: state.minSales, className: "small" });
  minSales.addEventListener("change", async () => {
    const reply = await ask("minSales", { value: minSales.value });
    if (reply && reply.minSales) minSales.value = reply.minSales;
  });
  return [
    seg,
    h("h3", {}, "Prix"),
    h("label", {}, "Prix fiable à partir de ", minSales, " vente(s) dans la semaine (sinon « ≈ »)"),
    h("h3", {}, "Cache des prix"),
    h("button", { className: "act", on: { click: async (e) => {
      if (await dialog({ title: "Relire tous les prix", lines: ["Les prix gardés sont oubliés et relus sur le site, dans le quota habituel : il faut du temps."], ok: "Relire" })) {
        await ask("reread");
        e.target.textContent = "Prix oubliés : relecture en cours";
      }
    } } },
      "Relire tous les prix"),
    h("h3", {}, "Données gardées par l'extension"),
    await dataSection(),
    ...(await sharedSection()),
    ...feedbackSection(),
  ];
}

// Un retour au développeur, sans quitter l'extension. Il ne part que sur le clic « Envoyer » : le texte, le contact (facultatif),
// la version et le navigateur, rien de ton compte ni de tes données.
function feedbackSection() {
  const text = h("textarea", { rows: 4, maxLength: 2000, placeholder: "Une idée, un bug, une question…", className: "wide" });
  const contact = h("input", { type: "text", maxLength: 200, placeholder: "Pour te répondre : pseudo ou e-mail (facultatif)", autocomplete: "off", className: "wide" });
  const status = h("p", { className: "muted" });
  const send = h("button", { className: "act", on: { click: async () => {
    if (text.value.trim().length < 3) { status.className = "warn"; status.textContent = "Écris au moins quelques mots."; return; }
    send.disabled = true;
    status.className = "muted";
    status.textContent = "Envoi…";
    const reply = await chrome.runtime.sendMessage({ type: "feedback-send", message: text.value, contact: contact.value }).catch((e) => ({ error: e.message }));
    send.disabled = false;
    if (reply && reply.ok) { text.value = ""; status.className = "good"; status.textContent = "Merci, c'est envoyé."; }
    else { status.className = "error"; status.textContent = `Pas envoyé : ${(reply && reply.error) || "pas de réponse"}. Ton texte est gardé, réessaie.`; }
  } } }, "Envoyer");
  return [h("h3", {}, "Un retour ?", info("Ton message part au développeur, sur ton clic seulement, avec la version de l'extension et ton navigateur. " +
    "Rien de ton compte ni de ta collection. Le contact sert uniquement à te répondre. Les retours sont effacés après 6 mois.")),
  text, contact, send, status];
}

// ------------------------------------------------------------------ Fonctionnalités : tout ce que l'extension sait
// faire, expliqué, avec une case quand ça se coupe ou s'active.
async function featuresView(state) {
  const off = new Set(await readPanelOff());
  // Une ligne : case (ou rien), nom, explication visible.
  const row = (label, text, control) => h("div", { className: "feature" },
    h("label", {}, control || null, control ? " " : null, h("b", {}, label)), h("p", { className: "muted" }, text));
  const box = (checked, change) => h("input", { type: "checkbox", checked, on: { change } });
  const send = (type, checked) => box(checked, (e) => ask(type, { on: e.target.checked }));
  const tabBox = (key) => box(!off.has(key), async (e) => {
    const now = new Set(await readPanelOff());
    if (e.target.checked) now.delete(key); else now.add(key);
    await chrome.storage.local.set({ [PANEL_OFF_KEY]: [...now] });
  });
  const images = box(Boolean(state.images), (e) => {
    if (!e.target.checked) return ask("images", { on: false });
    const input = e.target;
    requestAccess([]).then((granted) => (granted ? ask("images", { on: true }) : (input.checked = false)), () => { input.checked = false; });
  });
  // Notifications : permission demandée pendant le clic.
  const alertBox = (key, needsPermission) => box(Boolean(state.alerts && state.alerts[key]), async (e) => {
    const input = e.target;
    if (input.checked && needsPermission && !await chrome.permissions.request({ permissions: ["notifications"] }).catch(() => false)) {
      input.checked = false;
      return;
    }
    ask("alerts", { key, on: input.checked });
  });
  const { [SHARED_KEY]: sharedSaved = {} } = await chrome.storage.local.get(SHARED_KEY);
  const sharedBox = box(Boolean(WME.sharedConfig(sharedSaved)), async (e) => {
    const input = e.target;
    // Firefox demande son consentement pendant le clic.
    if (input.checked && !await requestAccess([]).catch(() => false)) { input.checked = false; return; }
    const { [SHARED_KEY]: now = {} } = await chrome.storage.local.get(SHARED_KEY);
    await chrome.storage.local.set({ [SHARED_KEY]: { ...now, on: input.checked } });
  });
  return [
    h("p", { className: "muted" }, "Tout ce que l'extension sait faire. Coche ce que tu veux utiliser."),
    h("h3", {}, "Sur les pages du site"),
    row("Badges de prix", "Le prix moyen de la semaine sur chaque carte affichée, dans sa rareté (« ≈ » : peu de ventes ; « ⚠ » : prix faussé par une vente isolée).", send("badges", state.badges)),
    row("Bilan des échanges", "Ce que chaque côté donne et qui y gagne, sur les échanges et pendant que tu composes une offre. Demande les badges.", send("trades", state.tradeInfo)),
    row("Bonne affaire et surcoté", "Sur le marché, l'écart à la cote à côté du prix des enchères.", send("deals", Boolean(state.deals))),
    row("Images Wikipédia", "Une carte sans image reçoit la vignette de son article. Seul son titre est envoyé à Wikipédia.", images),
    row("Prix partagés", "Les prix lus par d'autres arrivent d'un serveur commun, sans attendre ta propre lecture sur le site. Le serveur voit " +
      "ton adresse IP et les cartes demandées, rien de ton compte. Les shiny y ont leurs ventes réelles.", sharedBox),
    h("h3", {}, "Suivi"),
    row("Alerte paquets pleins", "Le nombre de paquets s'affiche en orange sur l'icône de l'extension quand le stock est plein (épingle l'icône). " +
      "Seulement avec un onglet du site ouvert ; ouvertures sur le téléphone comprises.", send("packAlert", state.packAlert)),
    row("Bilan des achats et ventes", "Dépenses, recettes et solde par jour (onglet Enchères, Bilan).", send("dealBook", state.dealBook)),
    row("Alertes d'enchères", "Notification quand tu es dépassé, 5 min avant la fin, et quand c'est gagné ou vendu. Avec un onglet du site " +
      "ouvert ; tes enchères sont relues une fois par minute.", alertBox("auctions", true)),
    row("Alertes de souhaits", "Notification quand une carte de ta liste de souhaits est mise en vente sous sa cote (prix fiable seulement), " +
      "d'après les annonces du site.", alertBox("wishes", true)),
    row("Temps restant dans l'onglet", "Le titre de l'onglet montre ta prochaine fin d'enchère et si tu es en tête.", alertBox("title", false)),
    h("h3", {}, "Onglets du panneau"),
    row("Page", "Selon la page ouverte : paquets restants, cartes les plus chères, tes mises, la vitrine d'un ami, qui a une carte, l'analyse d'une enchère ouverte, les succès proches. Toujours affiché."),
    row("Collection", "Valeur de ta collection par rareté, courbe de valeur, lecture des prix manquants, étiquettes automatiques.", tabBox("collection")),
    row("Filtres", "Chercher dans toute ta collection ou celle d'un ami : doublons, raretés, prix, étiquettes, souhaits, GIF, sans image.", tabBox("filters")),
    row("Souhaits", "Ta liste de souhaits chiffrée et les amis qui peuvent t'échanger les cartes. En option, retrait des cartes que tu possèdes (case dans l'onglet).", tabBox("wishes")),
    row("Enchères", "Tes mises, tes ventes, ce que tu as gagné, les bonnes affaires vues sur le marché.", tabBox("auctions")),
    row("Paquets", "Le dernier paquet, les taux du jour et le récap de tous tes paquets.", tabBox("packs")),
    h("h3", {}, "Fonctions avancées", info("Ce qui agit sur ton compte à ta place. " +
      "Tout est coupé par défaut ; chaque fonction s'active par sa case, après un avertissement à accepter.")),
    await labsSection(),
  ];
}

const SHARED_KEY = "shared";
// Prix partagés : tout le monde les reçoit (case dans Fonctionnalités). Ici, le jeton facultatif pour en déposer.
async function sharedSection() {
  const { [SHARED_KEY]: cfg = {} } = await chrome.storage.local.get(SHARED_KEY);
  const status = h("p", { className: "muted" });
  const token = h("input", { type: "password", value: cfg.token || "", placeholder: "jeton (facultatif)", autocomplete: "off", className: "wide" });
  const check = async () => {
    if (!token.value.trim()) { status.textContent = ""; return; }
    const stats = await chrome.runtime.sendMessage({ type: "shared-stats" }).catch((e) => ({ error: e.message }));
    status.textContent = !stats || stats.error ? `Serveur : ${(stats && stats.error) || "pas de réponse"}`
      : `Connecté en ${stats.who} · ${fr(stats.fresh_cards)} carte(s) lue(s) depuis moins de 6 h dans le cache`;
  };
  const save = async () => {
    const { [SHARED_KEY]: now = {} } = await chrome.storage.local.get(SHARED_KEY);
    await chrome.storage.local.set({ [SHARED_KEY]: { ...now, token: token.value.trim() } });
    check();
  };
  check();
  return [h("h3", {}, "Prix partagés : jeton", info("Tout le monde reçoit les prix. Un jeton, donné par le développeur à quelques joueurs de " +
    "confiance, permet en plus d'y déposer ceux que tu lis : identifiant de la carte et historique de prix, rien d'autre.")),
  token, h("button", { className: "act", on: { click: save } }, "Enregistrer"), status];
}

// Fonctions avancées : toutes listées, chacune avec sa case ; la cocher demande d'accepter l'avertissement.
async function labsSection() {
  const save = (labs) => chrome.storage.local.set({ [LABS_KEY]: labs });
  const labs = await readLabs();
  return h("div", {}, ...WME.LABS.map((lab) => {
    const box = h("input", { type: "checkbox", checked: WME.labOn(labs, lab.id), on: { change: async () => {
      if (box.checked && !await labWarning(lab)) { box.checked = false; return; }
      const now = await readLabs();
      await save({ on: box.checked ? [...new Set([...now.on, lab.id])] : now.on.filter((x) => x !== lab.id) });
    } } });
    return h("div", { className: "feature" }, h("label", {}, box, " ", h("b", {}, lab.label)), h("p", { className: "muted" }, lab.detail));
  }));
}

// Avant d'activer une fonction avancée : extension non officielle, responsabilité du joueur.
function labWarning(lab) {
  return dialog({
    title: lab.label,
    lines: [
      "WikiMastered est une extension non officielle, faite par un joueur. Elle n'est ni développée ni approuvée par Wiki Masters.",
      lab.detail,
      "Cette fonction agit sur ton compte à ta place. Les règles de Wiki Masters interdisent les bots, scripts et outils qui jouent " +
        "pour toi ; ses conditions d'utilisation prévoient la suspension ou le bannissement d'un compte, jusqu'à sa perte définitive.",
    ],
    strong: "En l'activant, tu l'utilises en connaissance de cause et sous ta seule responsabilité, y compris pour une carte perdue, une " +
      "sanction ou un bannissement ; le développeur de l'extension ne peut pas en être tenu responsable.",
    check: "J'ai lu cet avertissement et j'active cette fonction sous ma seule responsabilité.",
    ok: "Activer", cancel: "Laisser désactivée",
  });
}

// ------------------------------------------------------------------ Données (#27) : taille, vider, sauvegarder.
// Tout vit dans chrome.storage.local, propre à l'extension. La sauvegarde garde ce qui ne se relit pas sur le site
// (réglages, récap des paquets, courbe de valeur, relevé des refus) ; le cache des prix et la collection se relisent.
const DATA = [
  // Le cache des prix tient sur plusieurs clés (WME.PRICE_KEYS) ; « prices-v2 » : celui d'une ancienne sauvegarde.
  { key: "prices-v2", keys: [...WME.PRICE_KEYS, "prices-v2"], label: "Cache des prix", clear: true, backup: true },
  { key: "wmCollection", label: "Collection (relue toutes les 12 h)", clear: true, backup: false },
  { key: "wmShiny", label: "Ventes shiny reçues", clear: true, backup: false },
  { key: "wmAlerts", label: "Alertes : déjà données", clear: true, backup: false },
  { key: "wmViews", label: "Trafic Wikipédia du jour", clear: true, backup: false },
  { key: "wmSellRule", label: "Règle de vente automatique", clear: false, backup: true },
  { key: "wmBidRule", label: "Règle d'enchère automatique", clear: false, backup: true },
  { key: "wmBidState", label: "Enchère automatique : enchères essayées et mises faites", clear: true, backup: false },
  { key: "wmClaim", label: "Succès : réclamation automatique", clear: false, backup: true },
  { key: "wmPriceRarities", label: "Raretés dont lire les prix", clear: false, backup: true },
  { key: "wmAdvice", label: "Seuils du conseil par carte", clear: false, backup: true },
  { key: "wmOwned", label: "Cartes possédées ou non (« ✓ »)", clear: true, backup: false },
  { key: "wmPulls", label: "Récap des paquets", clear: false, backup: true },
  { key: "wmPullBaseline", label: "Compteurs repris de « Prix moyen collection »", clear: false, backup: true },
  { key: "wmValueHistory", label: "Courbe de la valeur (une mesure par jour)", clear: false, backup: true },
  { key: "wmLimitLog", label: "Relevé des refus du site", clear: true, backup: true },
  { key: "settings", label: "Réglages", clear: false, backup: true },
  { key: "shared", label: "Prix partagés : réglage et jeton", clear: false, backup: true },
  { key: "wmLabs", label: "Fonctions avancées cochées", clear: false, backup: true },
  { key: "wmPanelOff", label: "Onglets masqués", clear: false, backup: true },
  { key: "wmBulkDiscard", label: "Règles de la défausse en masse", clear: false, backup: true },
  { key: "wmWishPruned", label: "Souhaits retirés (pour « Remettre »)", clear: false, backup: true },
  { key: "wmSellQueue", label: "Liste d'attente de vente", clear: true, backup: true },
  { key: "wmDeals", label: "Bilan des achats et ventes", clear: true, backup: true },
];
const kb = (bytes) => (bytes < 1024 ? `${bytes} o` : `${(bytes / 1024).toLocaleString("fr-FR", { maximumFractionDigits: bytes < 10240 ? 1 : 0 })} Ko`);

async function dataSection() {
  const keysOf = (d) => d.keys || [d.key];
  const all = await chrome.storage.local.get(DATA.flatMap(keysOf));
  const size = (key) => keysOf(DATA.find((d) => d.key === key))
    .reduce((n, k) => n + (all[k] === undefined ? 0 : new TextEncoder().encode(JSON.stringify(all[k])).length), 0);
  const present = (d) => keysOf(d).some((k) => all[k] !== undefined);
  const status = h("p", { className: "muted" });
  const rows = DATA.map((d) => h("tr", {}, h("td", {}, d.label), h("td", { className: "num" }, kb(size(d.key))),
    h("td", {}, d.clear && present(d) ? h("button", { className: "act small", on: { click: async () => {
      if (!await dialog({ title: "Vider", lines: [`« ${d.label} »`], ok: "Vider" })) return;
      await chrome.storage.local.remove(keysOf(d));
      // Prix vidés : les onglets ouverts les oublient aussi (src/content.js), sinon ils les réécriraient.
      if (d.key === "prices-v2") await chrome.storage.local.remove("wmSharedSync").then(() => chrome.storage.local.set({ wmPricesReset: Date.now() }));
      status.textContent = "Vidé. Recharge la page du site pour qu'elle reparte de zéro.";
      draw(true);
    } } }, "Vider") : "")));
  const total = DATA.reduce((n, d) => n + size(d.key), 0);

  const exportData = async () => {
    const data = await chrome.storage.local.get(DATA.filter((d) => d.backup).flatMap(keysOf));
    const file = new Blob([JSON.stringify({ wikimastered: chrome.runtime.getManifest().version, at: new Date().toISOString(), data }, null, 1)], { type: "application/json" });
    const link = h("a", { href: URL.createObjectURL(file), download: `wikimastered-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(link);
    link.click();
    link.remove();
    status.textContent = "Sauvegarde téléchargée. Elle contient ton jeton de prix partagés : garde-la pour toi.";
  };
  const picker = h("input", { type: "file", accept: "application/json,.json", hidden: true, on: { change: async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const allowed = new Set(DATA.filter((d) => d.backup).flatMap(keysOf));
      const data = Object.fromEntries(Object.entries((parsed && parsed.data) || {}).filter(([k]) => allowed.has(k)));
      if (!Object.keys(data).length) throw new Error("aucune donnée WikiMastered dans ce fichier");
      if (!await dialog({ title: "Restaurer", lines: [`Remplacer ${DATA.filter((d) => keysOf(d).some((k) => k in data)).length} donnée(s) par celles de la sauvegarde du ${String(parsed.at || "?").slice(0, 10)} ?`], ok: "Restaurer" })) return;
      // Une file restaurée attend un « Reprendre » : elle a pu partir d'un autre navigateur depuis la sauvegarde.
      if (data.wmSellQueue) data.wmSellQueue = { ...data.wmSellQueue, paused: "restaurée d'une sauvegarde : vérifie-la avant de reprendre" };
      await chrome.storage.local.set(data);
      // Les onglets du site gardent l'ancien état en mémoire : rechargés tout de suite pour ne pas le réécrire.
      for (const t of await chrome.tabs.query({ url: ["https://www.wiki-masters.com/*", "https://wiki-masters.com/*"] })) chrome.tabs.reload(t.id);
      status.textContent = "Sauvegarde restaurée.";
      draw(true);
    } catch (err) {
      status.textContent = `Restauration impossible : ${err.message}`;
    }
  } } });
  return h("div", {},
    h("table", {}, ...rows, h("tr", {}, h("td", {}, h("b", {}, "Total")), h("td", { className: "num" }, kb(total)), h("td", {}))),
    h("button", { className: "act", on: { click: exportData } }, "Sauvegarder (JSON)"), " ",
    h("button", { className: "act", on: { click: () => picker.click() } }, "Restaurer…"), picker,
    info("À quoi sert la sauvegarde : changer de navigateur ou d'ordinateur, ou passer à la version de la boutique, sans perdre ton récap des " +
      "paquets, ta courbe de valeur, tes réglages et les prix déjà lus.\nDans l'ancienne extension : « Sauvegarder ». Dans la nouvelle : " +
      "« Restaurer… ». Puis désactive l'ancienne : les deux ensemble doubleraient les badges et les actions."),
    status);
}

// Firefox demande le consentement de l'utilisateur avant tout envoi de données (data_collection_permissions du
// manifeste : rien par défaut, « contenu du site » en option, pour les prix partagés et les images Wikipédia). La
// demande part pendant le clic, comme l'exige le navigateur.
const isFirefox = typeof browser !== "undefined" && browser.runtime && typeof browser.runtime.getBrowserInfo === "function";
function requestAccess(origins) {
  if (!isFirefox && !origins.length) return Promise.resolve(true);
  return chrome.permissions.request({ ...(origins.length ? { origins } : {}), ...(isFirefox ? { data_collection: ["websiteContent"] } : {}) });
}

show("page");
