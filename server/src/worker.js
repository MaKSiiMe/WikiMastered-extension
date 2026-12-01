// Cache de prix partagé (Cloudflare Worker + base D1) : voir server/README.md.
//
//   GET  /v1/history?ids=a,b,c&max_age=21600  -> { who, items: { "<id>": { read_at, read_by, history } } }
//   POST /v1/history  { items: [{ id, read_at, history }] }  -> { who, stored }
//   GET  /v1/changes?since=<ms>  -> { who, now, items: [[card_id, read_at], …], more } : cartes lues depuis `since`
//        (les plus anciennes d'abord, 5000 au plus ; `more` : il en reste, redemander depuis le dernier read_at)
//   GET  /v1/stats?days=7  -> { who, cards, days: [{ day, who, asked, served, stored }] }
//
// La lecture (history, changes) est ouverte à tous, sans jeton, avec une limite de débit par adresse (binding LIMIT,
// wrangler.toml) ; rien n'est écrit pour une lecture anonyme. Déposer et lire les compteurs demandent
// « Authorization: Bearer <jeton> » ; les jetons vivent dans le secret TOKENS (JSON { "<jeton>": "<nom>" }), jamais
// dans le dépôt.
import { cleanItem, cleanSale, SHINY_KEEP_DAYS, day, KEEP_DAYS, MAX_CHANGES, MAX_IDS, parseIds, parseMaxAge, parseSince, participant } from "./logic.js";

// CORS : l'extension appelle le serveur sans demander d'autorisation de plus au navigateur. Pas de cookie.
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-max-age": "86400",
};
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, "content-type": "application/json; charset=utf-8" } });

let tokensCache = null;
function tokens(env) {
  if (!tokensCache) {
    try {
      tokensCache = JSON.parse(env.TOKENS || "{}");
    } catch (_) {
      tokensCache = {};
    }
  }
  return tokensCache;
}

// Compteurs du jour, par participant : cartes demandées, servies depuis le cache, lectures déposées.
function count(env, who, now, { asked = 0, served = 0, stored = 0 }) {
  if (!who) return null; // lecture anonyme : aucune écriture en base
  return env.DB.prepare(
    "INSERT INTO stats (day, who, asked, served, stored) VALUES (?1, ?2, ?3, ?4, ?5) " +
    "ON CONFLICT (day, who) DO UPDATE SET asked = asked + excluded.asked, served = served + excluded.served, " +
    "stored = stored + excluded.stored",
  ).bind(day(now), who, asked, served, stored).run();
}

async function getHistory(env, who, url, now) {
  const ids = parseIds(url.searchParams.get("ids"));
  if (!ids.length) return json({ error: "ids attendus (au plus " + MAX_IDS + ")" }, 400);
  const since = now - parseMaxAge(url.searchParams.get("max_age")) * 1000;
  const { results } = await env.DB.prepare(
    "SELECT card_id, read_at, read_by, body FROM history " +
    "WHERE card_id IN (SELECT value FROM json_each(?1)) AND read_at >= ?2",
  ).bind(JSON.stringify(ids), since).all();
  const items = {};
  for (const row of results) {
    items[row.card_id] = { read_at: row.read_at, read_by: row.read_by, history: JSON.parse(row.body) };
  }
  await count(env, who, now, { asked: ids.length, served: results.length });
  return json({ who, items });
}

async function postHistory(env, who, request, now) {
  let payload;
  try {
    payload = await request.json();
  } catch (_) {
    return json({ error: "JSON attendu" }, 400);
  }
  const raw = Array.isArray(payload && payload.items) ? payload.items.slice(0, MAX_IDS) : [];
  const items = raw.map((item) => cleanItem(item, now)).filter(Boolean);
  let stored = 0;
  if (items.length) {
    // Une lecture plus ancienne que celle déjà gardée ne la remplace pas (deux participants, ordre d'arrivée).
    const upsert = env.DB.prepare(
      "INSERT INTO history (card_id, read_at, read_by, body) VALUES (?1, ?2, ?3, ?4) " +
      "ON CONFLICT (card_id) DO UPDATE SET read_at = excluded.read_at, read_by = excluded.read_by, " +
      "body = excluded.body WHERE excluded.read_at > history.read_at",
    );
    const results = await env.DB.batch(items.map((i) => upsert.bind(i.id, i.readAt, who, i.body)));
    stored = results.reduce((sum, r) => sum + ((r.meta && r.meta.changes) || 0), 0);
    await count(env, who, now, { stored });
  }
  // stored : lectures gardées ; les autres valides étaient plus anciennes que celle du cache.
  return json({ who, stored, older: items.length - stored, rejected: raw.length - items.length });
}

// Ce qui a changé depuis `since` : seulement les identifiants et les dates, le client ne télécharge ensuite que les
// historiques qui l'intéressent (synchronisation par différence, au lieu de redemander toute sa collection).
async function getChanges(env, who, url, now) {
  const since = parseSince(url.searchParams.get("since"), now);
  const { results } = await env.DB.prepare(
    "SELECT card_id, read_at FROM history WHERE read_at > ?1 ORDER BY read_at ASC LIMIT ?2",
  ).bind(since, MAX_CHANGES + 1).all();
  const more = results.length > MAX_CHANGES;
  const items = results.slice(0, MAX_CHANGES).map((r) => [r.card_id, r.read_at]);
  return json({ who, now, items, more });
}

async function postShiny(env, who, request, now) {
  let payload;
  try {
    payload = await request.json();
  } catch (_) {
    return json({ error: "JSON attendu" }, 400);
  }
  const raw = Array.isArray(payload && payload.items) ? payload.items.slice(0, MAX_IDS) : [];
  const sales = raw.map((item) => cleanSale(item, now)).filter(Boolean);
  if (sales.length) {
    // Une vente finie ne change plus : la première déposée reste.
    const insert = env.DB.prepare("INSERT OR IGNORE INTO shiny_sales (auction_id, card_id, rarity, price, ended_at, added_at, added_by) " +
      "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)");
    await env.DB.batch(sales.map((s) => insert.bind(s.auctionId, s.cardId, s.rarity, s.price, s.endedAt, now, who)));
  }
  return json({ who, accepted: sales.length, rejected: raw.length - sales.length });
}

// Ventes shiny déposées depuis `since` : [[enchère, carte, rareté, prix, fin, dépôt]], les plus anciennes d'abord.
async function getShiny(env, who, url, now) {
  const since = Math.max(0, Math.floor(Number(url.searchParams.get("since")) || 0));
  const { results } = await env.DB.prepare("SELECT auction_id, card_id, rarity, price, ended_at, added_at FROM shiny_sales " +
    "WHERE added_at > ?1 ORDER BY added_at ASC LIMIT ?2").bind(since, MAX_CHANGES + 1).all();
  const items = results.slice(0, MAX_CHANGES).map((r) => [r.auction_id, r.card_id, r.rarity, r.price, r.ended_at, r.added_at]);
  return json({ who, now, items, more: results.length > MAX_CHANGES });
}

async function getStats(env, who, url, now) {
  const days = Math.min(90, Math.max(1, Math.floor(Number(url.searchParams.get("days")) || 7)));
  const from = day(now - (days - 1) * 86400e3);
  const [{ results }, cards] = await Promise.all([
    env.DB.prepare("SELECT day, who, asked, served, stored FROM stats WHERE day >= ?1 ORDER BY day DESC, who")
      .bind(from).all(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM history WHERE read_at >= ?1").bind(now - 6 * 3600e3).first(),
  ]);
  return json({ who, fresh_cards: cards ? cards.n : 0, days: results });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const authorization = request.headers.get("authorization");
    const who = participant(tokens(env), authorization);
    const open = request.method === "GET" && ["/v1/history", "/v1/changes", "/v1/shiny"].includes(url.pathname);
    // Un jeton présenté mais inconnu est refusé, même en lecture : son porteur doit le savoir.
    if (!who && (authorization || !open)) return json({ error: "jeton inconnu" }, 401);
    if (!who && env.LIMIT) {
      const { success } = await env.LIMIT.limit({ key: request.headers.get("cf-connecting-ip") || "inconnue" });
      if (!success) return json({ error: "trop de demandes : réessaie dans une minute" }, 429);
    }
    const now = Date.now();
    try {
      if (url.pathname === "/v1/history" && request.method === "GET") return await getHistory(env, who, url, now);
      if (url.pathname === "/v1/history" && request.method === "POST") return await postHistory(env, who, request, now);
      if (url.pathname === "/v1/shiny" && request.method === "GET") return await getShiny(env, who, url, now);
      if (url.pathname === "/v1/shiny" && request.method === "POST") return await postShiny(env, who, request, now);
      if (url.pathname === "/v1/stats" && request.method === "GET") return await getStats(env, who, url, now);
      if (url.pathname === "/v1/changes" && request.method === "GET") return await getChanges(env, who, url, now);
      return json({ error: "route inconnue" }, 404);
    } catch (error) {
      console.error(error);
      return json({ error: "erreur du serveur" }, 500);
    }
  },

  // Purge quotidienne (wrangler.toml, [triggers]) : lectures de plus de KEEP_DAYS jours, compteurs de plus de 90 jours.
  async scheduled(_event, env) {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM history WHERE read_at < ?1").bind(now - KEEP_DAYS * 86400e3),
      env.DB.prepare("DELETE FROM shiny_sales WHERE ended_at < ?1").bind(now - SHINY_KEEP_DAYS * 86400e3),
      env.DB.prepare("DELETE FROM stats WHERE day < ?1").bind(day(now - 90 * 86400e3)),
    ]);
  },
};
