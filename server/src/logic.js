// Règles du cache partagé, sans Cloudflare ni base : testées par `npm test` à la racine (tests/server.test.js).
//
// Le cache garde, pour chaque carte, la dernière réponse de /api/marketplace/cards/{id}/price-history lue par un
// participant (extension ou bot), telle quelle : chacun en tire son prix (src/lib.js `quotes`, le bot
// `history_quotes`). Rien d'autre : ni pseudo du site, ni cookie, ni collection.

export const MAX_IDS = 100;                 // cartes par requête (une page du site en compte rarement plus)
export const MAX_BODY_BYTES = 64 * 1024;    // une réponse price-history fait quelques Ko
export const MAX_AGE_S = 7 * 24 * 3600;     // on ne sert ni ne garde une lecture de plus de 7 jours
export const DEFAULT_MAX_AGE_S = 6 * 3600;  // fraîcheur par défaut : 6 h, comme l'extension et le bot
export const KEEP_DAYS = 30;                // purge quotidienne des lectures plus anciennes

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Identifiants de cartes d'une liste « a,b,c » : valides, sans doublon, au plus MAX_IDS. -> [] si rien de lisible. */
export function parseIds(raw) {
  const ids = String(raw || "").split(",").map((s) => s.trim()).filter((s) => ID.test(s));
  return [...new Set(ids)].slice(0, MAX_IDS);
}

/** Âge maximal demandé, en secondes, borné à [60 s, 7 j] ; 6 h par défaut. */
export function parseMaxAge(raw) {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_AGE_S;
  return Math.min(MAX_AGE_S, Math.max(60, n));
}

/**
 * Une lecture envoyée par un participant : { id, read_at (ms), history: { computed_at?, by_rarity: {…} } }.
 * -> { id, readAt, body (JSON réduit à computed_at et by_rarity) }, ou null si elle n'est pas recevable.
 * readAt est ramené à `now` s'il est dans le futur (horloge en avance), refusé s'il a plus de 7 jours.
 */
export function cleanItem(item, now) {
  if (!item || typeof item !== "object" || !ID.test(String(item.id || ""))) return null;
  const readAt = Math.min(Math.floor(Number(item.read_at)), now);
  if (!Number.isFinite(readAt) || now - readAt > MAX_AGE_S * 1000) return null;
  const history = item.history;
  const byRarity = history && history.by_rarity;
  if (!byRarity || typeof byRarity !== "object" || Array.isArray(byRarity)) return null;
  const body = JSON.stringify({ computed_at: history.computed_at ?? null, by_rarity: byRarity });
  if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) return null;
  return { id: String(item.id), readAt, body };
}

export const SHINY_KEEP_DAYS = 180; // ventes shiny : rares, gardées plus longtemps
const RARITIES = new Set(["C", "PC", "R", "SR", "UR", "L"]);

/** Vente shiny envoyée : { auction_id, card_id, rarity, price, ended_at (ms) }. -> nettoyée, ou null. */
export function cleanSale(item, now) {
  if (!item || typeof item !== "object" || !ID.test(String(item.auction_id || "")) || !ID.test(String(item.card_id || ""))) return null;
  const price = Number(item.price);
  const endedAt = Math.floor(Number(item.ended_at));
  if (!RARITIES.has(item.rarity) || !Number.isInteger(price) || price < 1 || price > 1e9) return null;
  if (!Number.isFinite(endedAt) || endedAt > now + 60e3 || now - endedAt > SHINY_KEEP_DAYS * 86400e3) return null;
  return { auctionId: String(item.auction_id), cardId: String(item.card_id), rarity: item.rarity, price, endedAt };
}

/** Jeton -> nom du participant, d'après le secret TOKENS ({ "<jeton>": "maxime-ext", … }). null si inconnu. */
export function participant(tokens, authorization) {
  const match = /^Bearer\s+(\S+)$/i.exec(String(authorization || ""));
  if (!match || !tokens || typeof tokens !== "object") return null;
  const name = Object.hasOwn(tokens, match[1]) ? tokens[match[1]] : null;
  return typeof name === "string" && name ? name : null;
}

export const MAX_CHANGES = 5000; // identifiants par réponse de /v1/changes

/** Date de départ de /v1/changes (ms) : bornée aux 7 derniers jours (rien de plus vieux n'est servi). */
export function parseSince(raw, now) {
  const n = Math.floor(Number(raw));
  const floor = now - MAX_AGE_S * 1000;
  return Number.isFinite(n) && n > floor ? Math.min(n, now) : floor;
}

/** Jour UTC « 2026-11-24 », pour les compteurs. */
export const day = (now) => new Date(now).toISOString().slice(0, 10);

export const FEEDBACK_KEEP_DAYS = 180;  // retours gardés 6 mois
export const MAX_FEEDBACK = 2000;       // caractères du message
export const MAX_FEEDBACK_PER_HOUR = 30; // plafond global : un retour est rare, un flot est du bruit

/**
 * Retour envoyé depuis l'extension : { message, contact?, version?, browser? }.
 * -> { message, contact, version, browser } nettoyés (texte seul, tronqué), ou null si le message est vide.
 * Aucune donnée du compte : seulement ce que le joueur a écrit, la version de l'extension et le navigateur.
 */
export function cleanFeedback(item) {
  if (!item || typeof item !== "object") return null;
  const text = (value, max) => String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);
  const message = text(item.message, MAX_FEEDBACK);
  if (message.length < 3) return null;
  const browser = ["chrome", "firefox", "autre"].includes(item.browser) ? item.browser : "autre";
  return { message, contact: text(item.contact, 200), version: /^\d{1,3}(\.\d{1,3}){1,3}$/.test(String(item.version)) ? String(item.version) : "", browser };
}
