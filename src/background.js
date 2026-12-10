// Script d'arrière-plan : le seul à parler au serveur de prix partagés (server/, un Cloudflare Worker).
//
// Pourquoi ici ? Le content script (src/content.js) n'a pas le droit d'appeler un autre site que wiki-masters.com ;
// l'arrière-plan, si : le serveur répond à toute origine (CORS), sans autorisation de plus. Lire est ouvert à tous ;
// déposer demande un jeton, qui reste dans chrome.storage.local, propre à l'extension : le site ne le voit jamais.
//
// Messages reçus (chrome.runtime.sendMessage) :
//   { type: "shared-get", ids, maxAge (s), force? } -> { who, items: { id: { read_at, read_by, history } }, skipped } : sans
//                                              les cartes déjà demandées depuis moins de 2 min, sauf force (skipped : leur nombre)
//   { type: "shared-put", items }            -> { who, stored, older, rejected }
//   { type: "shared-changes", since (ms) }   -> { who, now, items: [[id, read_at]], more }
//   { type: "shared-shiny", since (ms) }     -> { who, now, items: [[auction, card, rarity, price, ended_at, added_at]], more }
//   { type: "shared-stats" }                 -> { who, fresh_cards, days }
//   { type: "feedback-send", message, contact } -> { ok } : le retour écrit par le joueur (Réglages), sur son clic ; marche
//                                              même si les prix partagés sont coupés
// En cas d'échec : { error }.
// Chrome (service worker) charge lib.js ici ; Firefox le charge par le manifeste (background.scripts).
if (typeof WME === "undefined") importScripts("lib.js");
const SHARED_KEY = "shared"; // { on, token }, écrit par le panneau
const TIMEOUT_MS = 8000;

async function call(path, init = {}, needsToken = false) {
  const { [SHARED_KEY]: saved } = await chrome.storage.local.get(SHARED_KEY);
  const cfg = WME.sharedConfig(saved);
  if (!cfg) return { error: "partage désactivé" };
  if (needsToken && !cfg.token) return { error: "jeton manquant" };
  try {
    const headers = { ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}), ...(init.body ? { "content-type": "application/json" } : {}) };
    const response = await fetch(cfg.url + path, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const data = await response.json().catch(() => null);
    if (!response.ok) return { error: (data && data.error) || `HTTP ${response.status}` };
    return data || { error: "réponse illisible" };
  } catch (error) {
    return { error: String((error && error.message) || error) };
  }
}

// Cartes déjà demandées depuis moins de 2 min (WME.sharedToAsk) : pas redemandées, d'où qu'elles viennent (autre onglet,
// page précédente). Gardées dans storage.session (vidé à la fermeture du navigateur), qui survit à l'arrêt du service
// worker ; en mémoire si le navigateur ne l'a pas. Une file évite que deux onglets lisent et écrivent en même temps.
const SEEN_KEY = "sharedSeen";
const session = chrome.storage.session;
let seenMemory = {};
let seenQueue = Promise.resolve();
const readSeen = async () => (session ? (await session.get(SEEN_KEY))[SEEN_KEY] || {} : seenMemory);
const writeSeen = async (seen) => { if (session) await session.set({ [SEEN_KEY]: seen }); else seenMemory = seen; };

function sharedGet(ids, maxAge, force = false) {
  const step = seenQueue.then(async () => {
    const { ask, seen } = WME.sharedToAsk(await readSeen(), force ? [] : ids, maxAge);
    if (force) ask.push(...ids);
    if (!ask.length) {
      await writeSeen(seen);
      return { items: {}, skipped: ids.length };
    }
    const reply = await call(`/v1/history?ids=${encodeURIComponent(ask.join(","))}&max_age=${maxAge}`);
    // Une demande en échec n'est pas notée : elle sera refaite.
    await writeSeen(reply.error ? seen : WME.sharedAsked(seen, ask, maxAge));
    return { ...reply, skipped: ids.length - ask.length };
  });
  seenQueue = step.catch(() => {});
  return step.catch((error) => ({ error: String((error && error.message) || error) }));
}

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (!message || typeof message.type !== "string" || !message.type.startsWith("shared-")) return undefined;
  let pending;
  if (message.type === "shared-get" && Array.isArray(message.ids) && message.ids.length) {
    pending = sharedGet(message.ids.slice(0, 100), Math.floor(Number(message.maxAge) || 21600), message.force === true);
  } else if (message.type === "shared-put" && Array.isArray(message.items) && message.items.length) {
    pending = call("/v1/history", { method: "POST", body: JSON.stringify({ items: message.items.slice(0, 100) }) }, true);
  } else if (message.type === "shared-changes") {
    pending = call(`/v1/changes?since=${Math.floor(Number(message.since) || 0)}`);
  } else if (message.type === "shared-shiny") {
    pending = call(`/v1/shiny?since=${Math.floor(Number(message.since) || 0)}`);
  } else if (message.type === "shared-stats") {
    pending = call("/v1/stats?days=7", {}, true);
  } else {
    pending = Promise.resolve({ error: "message inconnu" });
  }
  pending.then(reply);
  return true; // réponse asynchrone
});

// Retour d'un joueur : seulement son texte, un contact facultatif, la version et le navigateur. Jamais en arrière-plan : le
// message ne part que sur le clic « Envoyer » du panneau.
chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (!message || message.type !== "feedback-send") return undefined;
  const body = JSON.stringify({
    message: String(message.message || "").slice(0, 2000),
    contact: String(message.contact || "").slice(0, 200),
    version: chrome.runtime.getManifest().version,
    browser: /Firefox\//.test(navigator.userAgent) ? "firefox" : "chrome",
  });
  fetch(WME.SHARED_URL + "/v1/feedback", { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(TIMEOUT_MS) })
    .then(async (response) => {
      const data = await response.json().catch(() => null);
      reply(response.ok ? { ok: true } : { error: (data && data.error) || `HTTP ${response.status}` });
    })
    .catch((error) => reply({ error: String((error && error.message) || error) }));
  return true;
});

// Changements du stockage, relayés aux onglets du site et au panneau (WME.relayChanges) : eux n'écoutent plus
// chrome.storage.onChanged, qui leur envoyait chaque fois la valeur entière (collection, caches) en double.
const SITE_TABS = ["https://www.wiki-masters.com/*", "https://wiki-masters.com/*"];
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const message = { type: "storage-changed", ...WME.relayChanges(changes) };
  chrome.tabs.query({ url: SITE_TABS })
    .then((tabs) => tabs.forEach((t) => chrome.tabs.sendMessage(t.id, message).catch(() => {})))
    .catch(() => {});
  chrome.runtime.sendMessage(message).catch(() => {}); // le panneau, s'il est ouvert
});

// Clic sur l'icône (ou Alt+Maj+W) : ouvre le panneau latéral. Chrome le fait seul une fois réglé ; Firefox, par
// sidebarAction, pendant le clic.
// Accès par des noms entre guillemets : le validateur de Mozilla signale l'API du panneau latéral écrite en clair, alors
// que Firefox n'en a pas (le test ci-dessous le sait) et que l'archive Firefox n'a pas la permission.
const sidePanel = chrome["sidePanel"];
if (sidePanel && sidePanel["setPanelBehavior"]) {
  sidePanel["setPanelBehavior"]({ openPanelOnActionClick: true }).catch(() => {});
} else if (typeof browser !== "undefined" && browser.sidebarAction && browser.action) {
  browser.action.onClicked.addListener(() => browser.sidebarAction.toggle());
}

// Après une mise à jour, un point sur l'icône signale les nouveautés (#28), jusqu'à ce que le panneau les montre.
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason !== "update") return;
  chrome.action.setBadgeBackgroundColor({ color: "#16a34a" }).catch(() => {});
  chrome.action.setBadgeText({ text: "●" }).catch(() => {});
  chrome.storage.local.set({ wmNewsUnseen: true });
});

// Paquets pleins (src/content.js, packAlertTick) : le nombre sur l'icône, en orange. Sinon l'icône reprend son état
// d'avant (le point des nouveautés s'il n'a pas été vu).
chrome.runtime.onMessage.addListener((message) => {
  if (!message || message.type !== "packs-full") return undefined;
  const name = chrome.runtime.getManifest().action.default_title;
  chrome.storage.local.get("wmNewsUnseen").then(async ({ wmNewsUnseen }) => {
    await chrome.action.setBadgeBackgroundColor({ color: message.full ? "#ea580c" : "#16a34a" });
    await chrome.action.setBadgeText({ text: message.full ? String(message.cap) : wmNewsUnseen ? "●" : "" });
    await chrome.action.setTitle({ title: message.full ? `WikiMastered : paquets pleins (${message.stock}/${message.cap})` : name });
  }).catch(() => {});
  return undefined;
});

// Alertes (#35, src/content.js) : notifications du navigateur. La permission est facultative, demandée quand le joueur
// coche une alerte : sans elle, chrome.notifications n'existe pas. L'identifiant porte la page à ouvrir au clic.
function openFromNotification(id) {
  const path = String(id).split("|")[1] || "";
  if (!/^\/(?:marketplace\/[\w-]+|pulls)$/.test(path)) return;
  const url = `https://www.wiki-masters.com${path}`;
  chrome.notifications.clear(id);
  chrome.tabs.query({ url: ["https://www.wiki-masters.com/*", "https://wiki-masters.com/*"] }).then(async ([tab]) => {
    if (!tab) return chrome.tabs.create({ url });
    await chrome.tabs.update(tab.id, { url, active: true });
    return chrome.windows.update(tab.windowId, { focused: true });
  }).catch(() => {});
}
function listenNotifications() {
  if (chrome.notifications && !chrome.notifications.onClicked.hasListener(openFromNotification)) {
    chrome.notifications.onClicked.addListener(openFromNotification);
  }
}
listenNotifications();
if (chrome.permissions && chrome.permissions.onAdded) chrome.permissions.onAdded.addListener(listenNotifications);

chrome.runtime.onMessage.addListener((message) => {
  if (!message || message.type !== "notify" || !chrome.notifications || !Array.isArray(message.alerts)) return undefined;
  for (const a of message.alerts.slice(0, 5)) {
    chrome.notifications.create(`wme|${a.path}|${a.key}`, { type: "basic", iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
      title: String(a.title), message: String(a.message) });
  }
  return undefined;
});
