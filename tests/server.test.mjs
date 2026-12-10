// Règles du cache partagé (server/src/logic.js) : `npm test`, sans Cloudflare.
import test from "node:test";
import assert from "node:assert/strict";
import { cleanFeedback, cleanItem, day, MAX_IDS, parseIds, parseMaxAge, parseSince, participant } from "../server/src/logic.js";

test("ids : valides, sans doublon, au plus 100", () => {
  assert.deepEqual(parseIds("a1, b-2,a1,,../x,c_3"), ["a1", "b-2", "c_3"]);
  assert.deepEqual(parseIds(null), []);
  assert.equal(parseIds(Array.from({ length: 150 }, (_, i) => `id${i}`).join(",")).length, MAX_IDS);
});

test("âge maximal : 6 h par défaut, borné entre 1 min et 7 jours", () => {
  assert.equal(parseMaxAge(undefined), 21600);
  assert.equal(parseMaxAge("10"), 60);
  assert.equal(parseMaxAge("99999999"), 7 * 24 * 3600);
  assert.equal(parseMaxAge("3600"), 3600);
});

test("une lecture déposée est réduite à computed_at et by_rarity", () => {
  const now = Date.parse("2026-11-24T12:00:00Z");
  const history = { computed_at: "x", by_rarity: { SR: { weekly: [] } }, extra: "ignoré" };
  const item = cleanItem({ id: "abc", read_at: now - 1000, history }, now);
  assert.deepEqual(item, { id: "abc", readAt: now - 1000, body: '{"computed_at":"x","by_rarity":{"SR":{"weekly":[]}}}' });
  assert.equal(cleanItem({ id: "abc", read_at: now + 60e3, history }, now).readAt, now); // horloge en avance
  assert.equal(cleanItem({ id: "abc", read_at: now - 8 * 86400e3, history }, now), null); // trop vieille
  assert.equal(cleanItem({ id: "abc", read_at: now, history: { by_rarity: [] } }, now), null);
  assert.equal(cleanItem({ id: "a/b", read_at: now, history }, now), null);
  const huge = { by_rarity: { SR: { weekly: "x".repeat(70 * 1024) } } };
  assert.equal(cleanItem({ id: "abc", read_at: now, history: huge }, now), null);
});

test("participant : nom du jeton, sinon null", () => {
  const tokens = { s3cr3t: "maxime-ext" };
  assert.equal(participant(tokens, "Bearer s3cr3t"), "maxime-ext");
  assert.equal(participant(tokens, "Bearer autre"), null);
  assert.equal(participant(tokens, "Bearer toString"), null); // pas de propriété héritée
  assert.equal(participant(tokens, null), null);
});

test("jour UTC des compteurs", () => {
  assert.equal(day(Date.parse("2026-11-24T23:59:00Z")), "2026-11-24");
});

test("changes : départ borné aux 7 derniers jours et pas dans le futur", () => {
  const now = 1_800_000_000_000;
  assert.equal(parseSince(now - 1000, now), now - 1000);
  assert.equal(parseSince(undefined, now), now - 7 * 86400e3);
  assert.equal(parseSince(0, now), now - 7 * 86400e3);
  assert.equal(parseSince(now + 5000, now), now);
});

test("lecture ouverte sans jeton et sans écriture ; dépôt et compteurs au jeton ; limite de débit", async () => {
  const { default: worker } = await import("../server/src/worker.js");
  const writes = [];
  const statement = { bind: () => statement, all: async () => ({ results: [] }), run: async () => writes.push(1), first: async () => ({ n: 0 }) };
  let allowed = true;
  const env = { TOKENS: '{"s3cr3t":"moi"}', DB: { prepare: () => statement, batch: async () => [] }, LIMIT: { limit: async () => ({ success: allowed }) } };
  const call = (path, init) => worker.fetch(new Request(`https://x.test${path}`, init), env);
  const read = await call("/v1/history?ids=a");
  assert.equal(read.status, 200);
  assert.equal(read.headers.get("access-control-allow-origin"), "*");
  assert.equal((await call("/v1/changes?since=0")).status, 200);
  assert.equal(writes.length, 0);
  assert.equal((await call("/v1/history", { method: "POST", body: "{}" })).status, 401);
  assert.equal((await call("/v1/stats")).status, 401);
  assert.equal((await call("/v1/history?ids=a", { headers: { authorization: "Bearer faux" } })).status, 401);
  assert.equal((await call("/v1/history", { method: "OPTIONS" })).status, 204);
  allowed = false;
  assert.equal((await call("/v1/history?ids=a")).status, 429);
  assert.equal((await call("/v1/history?ids=a", { headers: { authorization: "Bearer s3cr3t" } })).status, 200); // pas de limite au jeton
});

test("compteurs : cumulés en mémoire, une écriture par minute au plus, et jamais bloquants", async () => {
  const { default: worker, STATS_FLUSH_MS } = await import("../server/src/worker.js?compteurs");
  const batches = [];
  let refuse = false;
  const statement = { bind: (...args) => ({ ...statement, args }), all: async () => ({ results: [] }), first: async () => ({ n: 0 }) };
  const env = {
    TOKENS: '{"s3cr3t":"moi"}',
    DB: { prepare: () => statement, batch: async (list) => { if (refuse) throw new Error("D1 : écritures bloquées"); batches.push(list); return []; } },
  };
  const waits = [];
  const ctx = { waitUntil: (p) => waits.push(p) };
  const auth = { headers: { authorization: "Bearer s3cr3t" } };
  const realNow = Date.now;
  let clock = 1_800_000_000_000;
  Date.now = () => clock;
  try {
    refuse = true;
    assert.equal((await worker.fetch(new Request("https://x.test/v1/history?ids=a,b", auth), env, ctx)).status, 200);
    await Promise.all(waits);
    assert.equal(batches.length, 0); // refusée : la lecture répond quand même, les compteurs attendent
    refuse = false;
    for (let i = 0; i < 5; i++) {
      clock += 1000;
      assert.equal((await worker.fetch(new Request("https://x.test/v1/history?ids=a", auth), env, ctx)).status, 200);
    }
    await Promise.all(waits);
    assert.equal(batches.length, 0); // moins d'une minute : rien d'écrit
    clock += STATS_FLUSH_MS;
    await worker.fetch(new Request("https://x.test/v1/history?ids=c", auth), env, ctx);
    await Promise.all(waits);
    assert.equal(batches.length, 1);
    assert.deepEqual(batches[0].map((s) => s.args), [["2027-01-15", "moi", 8, 0, 0]]); // 2 + 5 + 1 cartes demandées
  } finally {
    Date.now = realNow;
  }
});

test("ventes shiny : prix entier, rareté connue, date plausible ; dépôt au jeton, lecture ouverte", async () => {
  const { cleanSale } = await import("../server/src/logic.js");
  const now = 1_800_000_000_000;
  const sale = { auction_id: "a-1", card_id: "c", rarity: "L", price: 9000, ended_at: now - 1000 };
  assert.deepEqual(cleanSale(sale, now), { auctionId: "a-1", cardId: "c", rarity: "L", price: 9000, endedAt: now - 1000 });
  for (const bad of [{ price: 0 }, { price: 1.5 }, { rarity: "X" }, { ended_at: now + 3600e3 }, { ended_at: now - 200 * 86400e3 }, { card_id: "a/b" }]) {
    assert.equal(cleanSale({ ...sale, ...bad }, now), null);
  }
  const { default: worker } = await import("../server/src/worker.js");
  const statement = { bind: () => statement, all: async () => ({ results: [] }) };
  const env = { TOKENS: '{"s3cr3t":"bot"}', DB: { prepare: () => statement, batch: async () => [] } };
  assert.equal((await worker.fetch(new Request("https://x.test/v1/shiny?since=0"), env)).status, 200);
  assert.equal((await worker.fetch(new Request("https://x.test/v1/shiny", { method: "POST", body: "{}" }), env)).status, 401);
});

test("un retour : texte nettoyé et tronqué, version et navigateur contrôlés, rien d'autre", () => {
  const ok = cleanFeedback({ message: "  Super outil\u0000 !  ", contact: "moi@example.org", version: "1.5.0", browser: "firefox", pseudo: "ignoré" });
  assert.deepEqual(ok, { message: "Super outil !", contact: "moi@example.org", version: "1.5.0", browser: "firefox" });
  assert.equal(cleanFeedback({ message: "ab" }), null);
  assert.equal(cleanFeedback(null), null);
  assert.equal(cleanFeedback({ message: "x".repeat(5000) }).message.length, 2000);
  const odd = cleanFeedback({ message: "abc", version: "<script>", browser: "evil" });
  assert.deepEqual([odd.version, odd.browser, odd.contact], ["", "autre", ""]);
});
