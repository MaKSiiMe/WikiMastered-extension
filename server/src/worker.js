// Cache de prix partagé (Cloudflare Worker + base D1) : voir server/README.md.
//
//   GET  /v1/history?ids=a,b,c&max_age=21600  -> { who, items: { "<id>": { read_at, read_by, history } } }
//   POST /v1/history  { items: [{ id, read_at, history }] }  -> { who, stored }
//   GET  /v1/changes?since=<ms>  -> { who, now, items: [[card_id, read_at], …], more } : cartes lues depuis `since`
//        (les plus anciennes d'abord, 5000 au plus ; `more` : il en reste, redemander depuis le dernier read_at)
//   POST /v1/feedback  { message, contact?, version?, browser? }  -> { ok } : sans jeton, limité par adresse et par heure
//   GET  /v1/feedback?since=<ms>  -> { items: [{ id, at, message, contact, version, browser }] } (jeton)
//   GET  /v1/stats?days=7  -> { who, cards, days: [{ day, who, asked, served, stored }] }
//
// La lecture (history, changes) est ouverte à tous, sans jeton, avec une limite de débit par adresse (binding LIMIT,
// wrangler.toml) ; rien n'est écrit pour une lecture anonyme. Déposer et lire les compteurs demandent
// « Authorization: Bearer <jeton> » ; les jetons vivent dans le secret TOKENS (JSON { "<jeton>": "<nom>" }), jamais
// dans le dépôt.
import { cleanFeedback, cleanItem, cleanSale, FEEDBACK_KEEP_DAYS, MAX_FEEDBACK_PER_HOUR, SHINY_KEEP_DAYS, day, KEEP_DAYS, MAX_CHANGES, MAX_IDS, parseIds, parseMaxAge, parseSince, participant } from "./logic.js";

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

// Compteurs du jour, par participant : cartes demandées, servies depuis le cache, lectures déposées. Cumulés en mémoire
// et écrits au plus une fois par STATS_FLUSH_MS et par instance du Worker : une ligne écrite par requête coûtait ~40 %
// du quota d'écritures D1. Une instance arrêtée avant d'écrire perd ses dernières secondes de compteurs : sans gravité.
// Une écriture refusée (quota D1 atteint) ne fait jamais échouer la requête : les compteurs attendent l'essai suivant.
export const STATS_FLUSH_MS = 60e3;
const statsPending = new Map(); // "jour\nparticipant" -> { asked, served, stored }
let statsFlushedAt = 0;
let statsFlushing = null;

function count(env, ctx, who, now, { asked = 0, served = 0, stored = 0 }) {
  if (!who) return; // lecture anonyme : aucune écriture en base
  merge(day(now) + "\n" + who, { asked, served, stored });
  if (now - statsFlushedAt < STATS_FLUSH_MS || statsFlushing) return;
  statsFlushedAt = now;
  const flush = flushStats(env);
  if (ctx && ctx.waitUntil) ctx.waitUntil(flush);
}

function flushStats(env) {
  if (statsFlushing) return statsFlushing;
  if (!statsPending.size) return Promise.resolve();
  const entries = [...statsPending];
  statsPending.clear();
  const upsert = env.DB.prepare(
    "INSERT INTO stats (day, who, asked, served, stored) VALUES (?1, ?2, ?3, ?4, ?5) " +
    "ON CONFLICT (day, who) DO UPDATE SET asked = asked + excluded.asked, served = served + excluded.served, " +
    "stored = stored + excluded.stored",
  );
  statsFlushing = env.DB.batch(entries.map(([key, s]) => upsert.bind(...key.split("\n"), s.asked, s.served, s.stored)))
    .catch((error) => {
      console.error("compteurs non écrits", error);
      for (const [key, s] of entries) merge(key, s);
    })
    .finally(() => { statsFlushing = null; });
  return statsFlushing;
}

function merge(key, s) {
  const sum = statsPending.get(key) || { asked: 0, served: 0, stored: 0 };
  statsPending.set(key, { asked: sum.asked + s.asked, served: sum.served + s.served, stored: sum.stored + s.stored });
}

async function getHistory(env, ctx, who, url, now) {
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
  count(env, ctx, who, now, { asked: ids.length, served: results.length });
  return json({ who, items });
}

async function postHistory(env, ctx, who, request, now) {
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
    count(env, ctx, who, now, { stored });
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

// Un retour de joueur : ouvert à tous (le joueur n'a pas de jeton), mais borné : limite par adresse (LIMIT, plus haut)
// et plafond global par heure.
async function postFeedback(env, request, now) {
  let payload;
  try {
    payload = await request.json();
  } catch (_) {
    return json({ error: "JSON attendu" }, 400);
  }
  const item = cleanFeedback(payload);
  if (!item) return json({ error: "message vide ou trop court" }, 400);
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM feedback WHERE at >= ?1").bind(now - 3600e3).first();
  if (recent && recent.n >= MAX_FEEDBACK_PER_HOUR) return json({ error: "trop de retours en ce moment : réessaie plus tard" }, 429);
  await env.DB.prepare("INSERT INTO feedback (at, message, contact, version, browser) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(now, item.message, item.contact, item.version, item.browser).run();
  return json({ ok: true });
}

async function getFeedback(env, url, now) {
  const since = Math.max(0, Math.floor(Number(url.searchParams.get("since")) || 0));
  const { results } = await env.DB.prepare("SELECT id, at, message, contact, version, browser FROM feedback " +
    "WHERE at > ?1 ORDER BY at DESC LIMIT 200").bind(since).all();
  return json({ now, items: results });
}

async function getStats(env, who, url, now) {
  const days = Math.min(90, Math.max(1, Math.floor(Number(url.searchParams.get("days")) || 7)));
  const from = day(now - (days - 1) * 86400e3);
  await flushStats(env); // les compteurs de cette instance d'abord (les autres instances suivent dans la minute)
  const [{ results }, cards] = await Promise.all([
    env.DB.prepare("SELECT day, who, asked, served, stored FROM stats WHERE day >= ?1 ORDER BY day DESC, who")
      .bind(from).all(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM history WHERE read_at >= ?1").bind(now - 6 * 3600e3).first(),
  ]);
  return json({ who, fresh_cards: cards ? cards.n : 0, days: results });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const authorization = request.headers.get("authorization");
    const who = participant(tokens(env), authorization);
    const open = (request.method === "GET" && ["/v1/history", "/v1/changes", "/v1/shiny"].includes(url.pathname)) ||
      (request.method === "POST" && url.pathname === "/v1/feedback");
    // Un jeton présenté mais inconnu est refusé, même en lecture : son porteur doit le savoir.
    if (!who && (authorization || !open)) return json({ error: "jeton inconnu" }, 401);
    if (!who && env.LIMIT) {
      const { success } = await env.LIMIT.limit({ key: request.headers.get("cf-connecting-ip") || "inconnue" });
      if (!success) return json({ error: "trop de demandes : réessaie dans une minute" }, 429);
    }
    const now = Date.now();
    try {
      if (url.pathname === "/v1/history" && request.method === "GET") return await getHistory(env, ctx, who, url, now);
      if (url.pathname === "/v1/history" && request.method === "POST") return await postHistory(env, ctx, who, request, now);
      if (url.pathname === "/v1/shiny" && request.method === "GET") return await getShiny(env, who, url, now);
      if (url.pathname === "/v1/shiny" && request.method === "POST") return await postShiny(env, who, request, now);
      if (url.pathname === "/v1/feedback" && request.method === "POST") return await postFeedback(env, request, now);
      if (url.pathname === "/v1/feedback" && request.method === "GET") return await getFeedback(env, url, now);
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
      env.DB.prepare("DELETE FROM feedback WHERE at < ?1").bind(now - FEEDBACK_KEEP_DAYS * 86400e3),
      env.DB.prepare("DELETE FROM stats WHERE day < ?1").bind(day(now - 90 * 86400e3)),
    ]);
  },
};
