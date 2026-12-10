// Tests des fonctions pures : `npm test`. Aucun navigateur, aucune requête au site.
const test = require("node:test");
const assert = require("node:assert/strict");
const WME = require("../src/lib.js");

test("le prix moyen est celui de la dernière semaine avec des ventes, comme sur le site", () => {
  const history = {
    by_rarity: {
      L: { weekly: [
        { start: "2026-11-09", avg: 8000, count: 4 },
        { start: "2026-11-16", avg: 9000, count: 8 },
        { start: "2026-11-23", avg: 0, count: 0 }, // semaine en cours sans vente : prix reporté
      ] },
      SR: { weekly: [{ start: "2026-11-16", avg: 0, count: 3 }] },
      XX: { weekly: [{ start: "2026-11-16", avg: 5, count: 5 }] },
    },
  };
  const now = new Date("2026-11-24T12:00:00Z");
  assert.deepEqual(WME.quotes(history, now), { L: { avg: 9000, count: 8, week: "2026-11-16", sales12: 12, low4: 8000, high4: 9000, prev: 8000, trend: [["2026-11-09", 8000], ["2026-11-16", 9000]] } }); // SR sans prix, XX inconnue
  assert.deepEqual(WME.quotes(null), {});
});

test("ventes des 12 dernières semaines (semaine en cours comprise) ; prix fiable : 5 ventes dans la semaine affichée", () => {
  const now = new Date("2026-11-24T12:00:00Z"); // semaine du 23/11 ; la 12e semaine en arrière commence le 07/09
  const history = { by_rarity: { R: { weekly: [
    { start: "2026-08-31", avg: 50, count: 9 }, // 13e semaine : trop vieille
    { start: "2026-09-07", avg: 60, count: 1 },
    { start: "2026-11-16", avg: 70, count: 1 },
  ] } } };
  const q = WME.quotes(history, now).R;
  assert.equal(q.sales12, 2);
  assert.equal(WME.reliable(q), false); // 1 vente dans la semaine affichée
  assert.equal(WME.reliable(q, 1), true);
  assert.equal(WME.reliable({ avg: 9000, count: 5, week: "2026-11-16" }), true);
  assert.equal(WME.reliable(null), false);
});

test("semaine en cours : son lundi, à l'heure de Paris comme le site", () => {
  assert.equal(WME.currentWeek(new Date("2026-11-23T10:00:00Z")), "2026-11-23"); // lundi
  assert.equal(WME.currentWeek(new Date("2026-11-29T22:30:00Z")), "2026-11-23"); // dimanche 23 h 30 à Paris
  assert.equal(WME.currentWeek(new Date("2026-11-29T23:30:00Z")), "2026-11-30"); // déjà lundi à Paris
  assert.equal(WME.weekStart(new Date("2026-07-05T22:30:00Z")), "2026-07-06"); // heure d'été : lundi 0 h 30
});

test("les ventes de /sales redonnent l'historique de price-history quand elles sont toutes là", () => {
  const recent = [
    { id: "a", final_price: 1000, settled_at: "2026-11-24T10:00:00+00:00", rarity: "R" },
    { id: "b", final_price: 1201, settled_at: "2026-11-23T08:00:00+00:00", rarity: "R" },
    { id: "c", final_price: 300, settled_at: "2026-11-15T23:30:00+00:00", rarity: "C" }, // lundi 16 à Paris
    { id: "d", final_price: 50, settled_at: "x", rarity: "C" }, // date illisible : ignorée
  ];
  const history = WME.historyFromSales(recent, Date.parse("2026-11-24T12:00:00Z"));
  assert.deepEqual(history.by_rarity.R.weekly, [{ start: "2026-11-23", avg: 1101, min: 1000, max: 1201, count: 2 }]);
  assert.deepEqual(history.by_rarity.C.weekly, [{ start: "2026-11-16", avg: 300, min: 300, max: 300, count: 1 }]);
  assert.deepEqual(history.by_rarity.R.monthly, [{ start: "2026-11-01", avg: 1101, min: 1000, max: 1201, count: 2 }]);
  assert.deepEqual(WME.quotes(history, new Date("2026-11-24T12:00:00Z")), {
    R: { avg: 1101, count: 2, week: "2026-11-23", sales12: 2, low4: 1000, high4: 1201, prev: null, trend: [["2026-11-23", 1101]] },
    C: { avg: 300, count: 1, week: "2026-11-16", sales12: 1, low4: 300, high4: 300, prev: null, trend: [["2026-11-16", 300]] },
  });
  assert.equal(WME.totalSales(history), 3);
  assert.equal(WME.salesComplete({ recent }), true);
  assert.equal(WME.salesComplete({ recent: [...recent, recent[0]] }), false); // 5 ventes : il y en a peut-être d'autres
  assert.equal(WME.salesComplete({ recent: [] }), true); // jamais vendue
  assert.equal(WME.salesComplete(null), false);
});

test("âge court d'un prix", () => {
  assert.equal(WME.ago(12 * 60e3), "12 min");
  assert.equal(WME.ago(5 * 3600e3), "5 h");
  assert.equal(WME.ago(3 * 86400e3), "3 j");
});

test("les cartes sont lues dans toutes les réponses du site", () => {
  const c = (id, title, rarity = "R") => ({ id, wikipedia_title: title, rarity });
  const cards = [
    ...WME.cardsIn({ collection: [{ card: c("1", "Napoléon"), is_shiny: true }, { card: null }] }),
    ...WME.cardsIn({ auctions: [{ card: c("2", "Lyon", "SR"), snapshot_rarity: "ur", seller: { id: "s" } }] }),
    ...WME.cardsIn({ cards: [c("3", "Paris", "L")] }),
    ...WME.cardsIn({ auction: { card: c("4", "Rome"), snapshot_rarity: "PC" } }),
    // Vitrines (/api/showcase, /api/profile/{pseudo}/showcase), relevé du 22/11.
    ...WME.cardsIn({ galleries: [{ name: "GOTY" }], showcase: [
      { position: 0, user_card: { card: c("5", "Elden Ring", "SR"), snapshot_rarity: "UR", is_shiny: false } },
      { position: 1, user_card: { card: c("6", "Rapport sexuel", "L"), snapshot_rarity: "L", is_shiny: true } },
    ] }),
  ];
  assert.deepEqual(cards.map((x) => [x.id, x.title, x.rarity, x.shiny]), [
    ["1", "Napoléon", "R", true],
    ["2", "Lyon", "UR", false], // la rareté de la vente, pas celle du catalogue
    ["3", "Paris", "L", false],
    ["4", "Rome", "PC", false],
    ["5", "Elden Ring", "UR", false],
    ["6", "Rapport sexuel", "L", true],
  ]);
  assert.deepEqual(WME.cardsIn("pas un objet"), []);
  assert.deepEqual(WME.cardsIn({ user: { id: "u", username: "bob" } }), []); // pas une carte : pas de titre
});

test("montants courts pour les badges", () => {
  assert.equal(WME.wb(1250).replace(/\s/g, " "), "1 250");
  assert.equal(WME.wb(12500).replace(/\s/g, " "), "12,5 k");
  assert.equal(WME.wb(NaN), "?");
});

test("un échange : les cartes de chaque côté et son bilan", () => {
  const card = (id, title, rarity) => ({ id, wikipedia_title: title, rarity });
  const [trade] = WME.tradesIn({ trades: [{
    id: "t1", initiator_id: "a", recipient_id: "b", initiator: { username: "Alice" }, recipient: { username: "Bob" },
    initiator_wikibidous: 300, recipient_wikibidous: 0,
    items: [
      { offered_by: "a", card: card("1", "Lyon", "SR"), snapshot_rarity: "UR" },
      { offered_by: "b", card: card("2", "Paris", "L"), snapshot_rarity: "L" },
      { offered_by: "b", card: card("3", "Rome", "L"), snapshot_rarity: "L", is_shiny: true },
      { offered_by: "b", card_id: "4" }, // carte sans fiche : ignorée
    ],
  }] });
  assert.equal(trade.id, "t1");
  assert.deepEqual(trade.sides.map((s) => [s.name, s.wb, s.items.map((i) => `${i.title} ${i.rarity}${i.shiny ? "✦" : ""}`)]), [
    ["Alice", 300, ["Lyon UR"]],
    ["Bob", 0, ["Paris L", "Rome L✦"]],
  ]);
  const prices = { 1: 2000, 2: 5000 };
  const balance = WME.tradeBalance(trade, (item) => (item.shiny ? null : prices[item.id] ?? null));
  assert.deepEqual(balance.sides.map((s) => [s.total, s.missing]), [[2300, 0], [5000, 1]]);
  assert.equal(balance.gain, 2700); // Alice reçoit 5 000 (sans le shiny) et donne 2 300
});

test("journal des paquets : compact, prix figés, récap de C à L, à la main et en auto", () => {
  const prices = { a: 100, b: 2500, c: 40 };
  const priceOf = (c) => (c.shiny ? null : prices[c.id] ?? null);
  let log = WME.emptyPullLog();
  log = WME.addPull(log, { at: 1, auto: true, cards: [
    { id: "a", title: "Lyon", rarity: "R", shiny: false }, { id: "b", title: "Rome", rarity: "L", shiny: false }] }, 10);
  log = WME.addPull(log, { at: 2, auto: false, cards: [
    { id: "c", title: "Paris", rarity: "C", shiny: false }, { id: "b", title: "Rome", rarity: "L", shiny: true }] }, 10);
  log = WME.addPull(log, { at: 3, auto: true, cards: [] }, 10); // réponse sans carte lisible : le paquet compte
  assert.deepEqual(log.packs[0].cards, [["a", "R", 0, null, null], ["b", "L", 0, null, null]]);

  assert.equal(WME.settlePullPrices(log, priceOf), true);
  assert.equal(WME.settlePullPrices(log, priceOf), false); // déjà figés (le shiny reste sans prix)
  prices.b = 9999; // la cote bouge après l'ouverture : le récap garde le prix figé
  const recap = WME.pullRecap(log, priceOf);
  assert.deepEqual([recap.packs, recap.auto, recap.manual, recap.cards, recap.since], [3, 2, 1, 4, 1]);
  assert.deepEqual(Object.entries(recap.byRarity), [["C", 1], ["R", 1], ["L", 2]]);
  assert.deepEqual([recap.shiny, recap.value, recap.missing], [1, 2640, 1]);
  assert.deepEqual(recap.best.map((c) => [c.title, c.price]), [["Rome", 2500], ["Lyon", 100], ["Paris", 40]]);

  const trimmed = WME.addPull(log, { at: 4, auto: true, cards: [] }, 2); // max 2 : les deux plus anciens partent
  assert.deepEqual(trimmed.packs.map((p) => p.at), [3, 4]);
  assert.deepEqual(trimmed.titles, {});
  assert.equal(WME.pullRecap(WME.emptyPullLog(), priceOf).since, null);
});

test("point de départ repris de l'autre extension : sans double compte, les L+ comptés en L", () => {
  let log = WME.emptyPullLog();
  log = WME.addPull(log, { at: 1, auto: false, cards: [
    { id: "a", title: "Lyon", rarity: "C", shiny: false }, { id: "b", title: "Rome", rarity: "L+", shiny: false }] }, 10);
  // L'autre extension a vu le même paquet : ses compteurs l'incluent déjà.
  const earlier = WME.pullBaseline({ counts: { L: 6, UR: 55, SR: 0, C: 8951, "L+": 1 }, updatedAt: 0 }, log);
  assert.deepEqual(earlier, { L: 6, UR: 55, C: 8950 });
  const recap = WME.pullRecap(log, () => null, earlier);
  assert.equal(recap.earlier, 9011);
  assert.equal(recap.cards, 2);
  assert.deepEqual(Object.entries(recap.byRarity), [["C", 8951], ["UR", 55], ["L", 7]]);
  assert.equal(WME.pullBaseline(null, log), null);
  assert.equal(WME.pullBaseline({ counts: "?" }, log), null);
});

test("budget de lectures : fenêtre glissante, attente jusqu'à la sortie de la plus ancienne", () => {
  const W = 600e3;
  assert.deepEqual(WME.readBudget([], 1000, 3, W), { wait: 0, stamps: [] });
  // Trop vieilles, futures ou illisibles : oubliées.
  assert.deepEqual(WME.readBudget([1, 5000, "x", null], 700e3, 3, W).stamps, []);
  const full = WME.readBudget([300e3, 100e3, 200e3], 400e3, 3, W);
  assert.equal(full.wait, 300e3); // la lecture de t=100 s sort de la fenêtre à t=700 s
  assert.deepEqual(full.stamps, [100e3, 200e3, 300e3]);
  assert.equal(WME.readBudget([100e3, 200e3, 300e3], 400e3, 4, W).wait, 0);
});

test("refus du site : vérification, quota, trop vite", () => {
  assert.equal(WME.siteLimit(403, { error: "human_verification_required" }), "verification");
  assert.equal(WME.siteLimit(403, '{"error":"automation_limit"}'), "automation");
  assert.equal(WME.siteLimit(429, ""), "rate");
  assert.equal(WME.siteLimit(403, { error: "forbidden" }), null);
  assert.equal(WME.siteLimit(500, null), null);
});


test("relevé des refus du site : lectures d'avant, les plus récents d'abord, 50 au plus", () => {
  const now = 1_000_000_000;
  const stamps = [now - 11 * 60e3, now - 9 * 60e3, now - 30e3, now - 5e3, now + 1000];
  assert.equal(WME.countSince(stamps, now, 10 * 60e3), 3);
  assert.equal(WME.countSince(stamps, now, 60e3), 2);
  assert.equal(WME.countSince(null, now, 60e3), 0);
  let log = [];
  for (let i = 0; i < 55; i++) log = WME.addLimitEvent(log, { at: i });
  assert.equal(log.length, 50);
  assert.equal(log[0].at, 54);
});

test("possession des cartes lue dans les réponses du site, sans requête", () => {
  const c = (id) => ({ id, wikipedia_title: `Carte ${id}`, rarity: "R" });
  assert.deepEqual(WME.ownershipIn({ collection: [{ card: c("1") }] }, "/api/my-collection?page=1"), [["1", true]]);
  assert.deepEqual(WME.ownershipIn({ cards: [c("2"), c("3")], ownedCardIds: ["3"] }, "/api/cards?page=1"),
    [["2", false], ["3", true]]);
  assert.deepEqual(WME.ownershipIn({ auctions: [{ card: c("4"), owned: true }, { card: c("5"), owned: false }, { card: c("6") }] },
    "/api/marketplace"), [["4", true], ["5", false]]);
  assert.deepEqual(WME.ownershipIn({ collection: [{ card: c("7"), owned_by_viewer: false }] }, "/api/profile/x/collection"),
    [["7", false]]);
  assert.deepEqual(WME.ownershipIn(null), []);
});

test("fiche : fourchette des 4 dernières semaines et semaine précédente", () => {
  const now = new Date("2026-11-24T12:00:00Z"); // 4 semaines : depuis le 02/11
  const history = { by_rarity: { UR: { weekly: [
    { start: "2026-10-26", avg: 2352, min: 450, max: 4177, count: 17 }, // 5e semaine : hors fourchette
    { start: "2026-11-02", avg: 3358, min: 500, max: 6000, count: 74 },
    { start: "2026-11-09", avg: 3837, min: 2420, max: 6000, count: 43 },
    { start: "2026-11-16", avg: 4239, min: 2662, max: 7262, count: 15 },
  ] } } };
  const q = WME.quotes(history, now).UR;
  assert.deepEqual([q.avg, q.low4, q.high4, q.prev], [4239, 500, 7262, 3837]);
});

test("session lue dans les cookies du site, entière ou en morceaux", () => {
  const b64url = (s) => Buffer.from(s).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const jwt = `x.${b64url(JSON.stringify({ sub: "u1", exp: 2000000000 }))}.y`;
  const value = "base64-" + b64url(JSON.stringify({ access_token: jwt, expires_at: 2000000000, user: { id: "u1" } }));
  const name = "sb-ref-auth-token";
  assert.deepEqual(WME.sessionFromCookies(`a=b; ${name}=${value}`, name), { token: jwt, userId: "u1", expiresAt: 2e12 });
  const half = Math.floor(value.length / 2);
  assert.equal(WME.sessionFromCookies(`${name}.1=${value.slice(half)}; ${name}.0=${value.slice(0, half)}`, name).userId, "u1");
  assert.equal(WME.sessionFromCookies("a=b", name), null);
  assert.equal(WME.sessionFromCookies(`${name}=pas-du-json`, name), null);
});

test("bilan de la collection : valeur par rareté, plus chères, doublons", () => {
  const rows = [
    ["e1", "ana", "L", 1, 0, 0], ["e2", "ana", "UR", 2, 1, 0], ["e3", "lyon", "R", 1, 0, 0], ["e4", "lyon", "R", 1, 0, 1],
    ["e5", "paris", "C", 1, 0, 0],
  ];
  const prices = { "ana|L": { avg: 9000, sure: true }, "ana|UR": { avg: 4000, sure: false }, "lyon|R": { avg: 50, sure: true } };
  const s = WME.collectionSummary(rows, { ana: "Ana de Armas", lyon: "Lyon" }, (id, r) => prices[`${id}|${r}`] || null);
  assert.equal(s.copies, 6);
  assert.equal(s.distinct, 3);
  assert.equal(s.value, 9000 + 2 * 4000 + 50); // le shiny et la carte sans prix ne comptent pas
  assert.equal(s.unsure, 2);
  assert.equal(s.unpriced, 2);
  assert.deepEqual(s.byRarity.map((r) => r.rarity), ["L", "UR", "R", "C"]);
  assert.deepEqual(s.top.map((c) => `${c.id} ${c.rarity}`), ["ana L", "ana UR", "lyon R"]);
  assert.deepEqual(s.duplicates.map((d) => [d.title, d.copies, d.kept, d.extra, d.locked, d.value]), [
    ["Ana de Armas", 3, "L", "UR, UR", 2, 8000],
    ["Lyon", 2, "R", "R✦", 0, 0],
  ]);
});

test("une mesure par jour de la valeur, 365 jours au plus", () => {
  let h = {};
  for (let d = 1; d <= 5; d++) h = WME.addDailyValue(h, `2026-11-0${d}`, d * 100.4, 3);
  assert.deepEqual(h, { "2026-11-03": 301, "2026-11-04": 402, "2026-11-05": 502 });
});

test("récap de chaque paquet (nouvelles, doublons, valeur) et paquets du jour", () => {
  const day = (h) => new Date(2026, 10, 24, h).getTime(); // 24/11, heure locale
  let log = WME.emptyPullLog();
  log = WME.addPull(log, { at: day(1) - 864e5, auto: false, cards: [{ id: "x", title: "X", rarity: "C" }] }, 100); // la veille
  log = WME.addPull(log, { at: day(10), auto: true, cards: [
    { id: "a", title: "A", rarity: "L", isNew: true }, { id: "b", title: "B", rarity: "C", isNew: false }, { id: "c", title: "C", rarity: "C" },
  ] }, 100);
  const recap = WME.pullRecap(log, (c) => ({ a: 900, b: 5 })[c.id] ?? null, {}, day(12));
  assert.deepEqual(recap.today, { packs: 1, cards: 3, byRarity: { L: 1, C: 2 } });
  assert.equal(recap.last.value, 905);
  assert.equal(recap.last.fresh, 1);
  assert.equal(recap.last.doubles, 1);
  assert.deepEqual(recap.last.cards.map((c) => [c.title, c.isNew]), [["A", true], ["B", false], ["C", null]]);
});

test("filtres de la collection : critères cumulables, prix, tri par valeur", () => {
  const rows = [
    ["e1", "ana", "L", 1, 0, 0, 1], ["e2", "ana", "UR", 1, 0, 0, 1], ["e3", "gif", "R", 1, 0, 0, 2], ["e4", "vide", "C", 2, 0, 0, 0],
    ["e5", "jamais", "PC", 1, 0, 0, 1],
  ];
  const titles = { ana: "Ana de Armas", gif: "Chat animé", vide: "Électrode", jamais: "Rien" };
  const info = (id, r) => ({ "ana|L": { state: "price", avg: 9000, sure: true }, "ana|UR": { state: "price", avg: 4000, sure: false },
    "gif|R": { state: "price", avg: 30, sure: true }, "jamais|PC": { state: "never" } })[`${id}|${r}`] || { state: "unknown" };
  const f = (c) => WME.filterCollection(rows, titles, info, c).items.map((i) => `${i.id}:${i.rarity}`);
  assert.deepEqual(f({}), ["ana:L", "ana:UR", "gif:R", "jamais:PC", "vide:C"]); // par valeur, sans prix à la fin
  assert.deepEqual(f({ duplicates: true }), ["ana:L", "ana:UR", "vide:C"]); // ana en 2 raretés, vide en 2 exemplaires
  assert.deepEqual(f({ noImage: true }), ["vide:C"]);
  assert.deepEqual(f({ gif: true }), ["gif:R"]);
  assert.deepEqual(f({ text: "electrode" }), ["vide:C"]); // accents et majuscules ignorés
  assert.deepEqual(f({ price: "never" }), ["jamais:PC"]);
  assert.deepEqual(f({ price: "range", min: 10, max: 5000 }), ["ana:UR", "gif:R"]);
  assert.deepEqual(f({ rarities: ["L", "R"], sort: "value-asc" }), ["gif:R", "ana:L"]);
  assert.equal(WME.filterCollection(rows, titles, info, { duplicates: true }).count, 3);
});

test("liste de souhaits chiffrée : prix le plus bas connu, coût total", () => {
  const quotes = { a: { L: { avg: 9000 }, R: { avg: 300 } }, b: {}, c: { C: { avg: 5 } } };
  const s = WME.wishlistSummary([{ id: "a", title: "A" }, { id: "b", title: "B" }, { id: "c", title: "C" }, { id: "d", title: "D" }],
    (id) => quotes[id] || null, (id) => id === "c");
  assert.deepEqual(s.items.map((i) => [i.id, i.cheapest && i.cheapest.rarity, i.state, i.owned]),
    [["a", "R", "price", false], ["c", "C", "price", true], ["b", null, "never", false], ["d", null, "unknown", false]]);
  assert.equal(s.total, 305);
  assert.deepEqual([s.priced, s.never, s.unknown], [2, 1, 1]);
});

test("marché : bonne affaire (fin proche, 25 % sous la cote) ou surcoté (50 % au-dessus)", () => {
  const now = Date.parse("2026-11-24T12:00:00Z");
  const [a] = WME.auctionsIn({ auctions: [{ card: { id: "x", rarity: "C" }, snapshot_rarity: "sr", is_shiny: false, current_bid: 600,
    base_amount: 100, end_at: "2026-11-24T12:10:00Z" }] });
  assert.deepEqual(a, { cardId: "x", title: "x", rarity: "SR", shiny: false, current: 600, base: 100, endAt: Date.parse("2026-11-24T12:10:00Z") });
  assert.deepEqual(WME.auctionDeal(a, 1000, true, now), { kind: "deal", pct: -34 }); // mise min 660
  assert.equal(WME.auctionDeal(a, 1000, false, now), null); // prix incertain
  assert.equal(WME.auctionDeal({ ...a, endAt: now + 3600e3 }, 1000, true, now), null); // fin trop loin
  assert.deepEqual(WME.auctionDeal({ ...a, current: 0, base: 300 }, 200, true, now), { kind: "high", pct: 50 });
  assert.equal(WME.auctionDeal({ ...a, shiny: true }, 1000, true, now), null);
});

test("filtres : étiquettes (toutes exigées, sans étiquette), souhaits et cartes que je n'ai pas", () => {
  const rows = [["u1", "a", "L", 1, 0, 0, 1], ["u2", "a", "L", 1, 0, 0, 1], ["u3", "b", "R", 1, 0, 0, 1], ["u4", "c", "C", 1, 0, 0, 1]];
  const tags = { u1: ["lieu"], u2: ["religion"], u3: ["lieu"] };
  const info = () => ({ state: "unknown" });
  const f = (c, mine, wished) => WME.filterCollection(rows, {}, info, { sort: "rarity", ...c }, (u) => tags[u] || [], mine, wished).items.map((i) => i.id);
  assert.deepEqual(f({ tags: ["lieu"] }), ["a", "b"]);
  assert.deepEqual(f({ tags: ["lieu", "religion"] }), ["a"]); // les deux étiquettes, sur ses exemplaires à eux tous
  assert.deepEqual(f({ untagged: true }), ["c"]);
  assert.deepEqual(f({ notMine: true }, (id) => ({ a: true, b: false })[id]), ["b"]); // c : inconnu, écartée
  assert.deepEqual(f({ wished: true }, undefined, (id) => id === "c"), ["c"]);
});

test("filtres : raretés de tous les exemplaires d'une carte, exemplaire à vendre", () => {
  const rows = [["u1", "a", "L", 1, 1, 0, 1], ["u2", "a", "UR", 2, 0, 0, 1], ["u3", "a", "UR", 1, 0, 1, 1], ["u4", "b", "R", 1, 0, 0, 1],
    ["u5", "c", "SR", 1, 1, 0, 1], ["u6", "c", "SR", 1, 1, 0, 1]];
  const items = WME.filterCollection(rows, {}, () => ({ state: "unknown" }), { duplicates: true, sort: "rarity" }).items;
  const a = items.find((i) => i.id === "a" && i.rarity === "UR");
  assert.deepEqual(a.variants, [{ rarity: "L", copies: 1, starred: 1, shiny: false }, { rarity: "UR", copies: 2, starred: 0, shiny: false },
    { rarity: "UR", copies: 1, starred: 0, shiny: true }]);
  assert.equal(a.sellCopy, "u2"); // ni favori ni shiny
  assert.equal(items.find((i) => i.id === "a" && i.rarity === "L").sellCopy, null); // favori
  assert.equal(items.find((i) => i.id === "c").sellCopy, null); // deux favoris
  assert.equal(items.find((i) => i.id === "c").starred, 2);
  assert.ok(!items.some((i) => i.id === "b")); // un seul exemplaire : pas un doublon
  assert.ok(WME.filterCollection(rows, {}, () => ({ state: "unknown" }), {}).items.find((i) => i.id === "b").sellCopy); // seul exemplaire
});

test("collection d'un autre joueur lue dans la réponse de son profil", () => {
  const r = WME.friendRows({ collection: [
    { id: "x1", count: 2, is_shiny: false, snapshot_rarity: "ur", owned_by_viewer: false, card: { id: "c1", wikipedia_title: "Lyon", image_url: "a.gif" } },
    { id: "x2", card: { id: "c2", wikipedia_title: "Paris", rarity: "C" }, owned_by_viewer: true }, { card: null }] });
  assert.deepEqual(r.rows, [["x1", "c1", "UR", 2, 0, 0, 2], ["x2", "c2", "C", 1, 0, 0, 0]]);
  assert.deepEqual(r.mine, { c1: false, c2: true });
  assert.deepEqual(r.titles, { c1: "Lyon", c2: "Paris" });
  assert.equal(r.tagsSeen, false);
  const t = WME.friendRows({ tagOptions: [{ id: "t1", name: "Lieu" }], collection: [
    { id: "x1", card: { id: "c1" }, tags: [{ id: "t1", name: "Lieu" }, { id: "t2", name: "Babie" }] }, { id: "x2", card: { id: "c2" }, tags: ["t1"] }] });
  assert.deepEqual([t.tags, t.tagNames, t.tagsSeen], [{ x1: ["t1", "t2"], x2: ["t1"] }, { t1: "Lieu", t2: "Babie" }, true]);
});

test("amis qui ont une carte souhaitée : catalogue du site, puis leur collection lue", () => {
  const owners = WME.friendOwnersIn({ friendOwners: {
    c1: [{ username: "Bob", rarities: ["ur", "C"] }, "Zoé", { username: "Ana", rarities: [{ rarity: "L", starred: true }] }],
    c2: [{ username: "Bob", rarities: [{ rarity: "R", starred: false }, { rarity: "C", starred: true }] }],
    c3: "illisible", c4: [{}] } });
  assert.deepEqual(Object.keys(owners), ["c1", "c2"]);
  assert.deepEqual(owners.c1[0], { username: "Bob", rarities: [{ rarity: "UR", starred: null }, { rarity: "C", starred: null }], starred: null });
  assert.deepEqual(owners.c1[1], { username: "Zoé", rarities: [], starred: null });
  // Rien de lu : ce que dit le site (favori inconnu pour Bob et Zoé, Ana n'a qu'un favori).
  assert.deepEqual(WME.wishOwners(owners.c1).map((o) => [o.username, o.rarities, o.status]),
    [["Bob", ["UR", "C"], "unknown"], ["Zoé", [], "unknown"], ["Ana", ["L"], "locked"]]);
  assert.deepEqual(WME.wishOwners(owners.c2).map((o) => [o.rarities, o.status]), [[["R"], "free"]]);
  // Collection de Bob lue : son UR est un favori, son C est libre ; Zoé a vendu la carte.
  const rows = { Bob: [["x1", "c1", "UR", 1, 1, 0, 1], ["x2", "c1", "C", 2, 0, 0, 1]], "Zoé": [] };
  assert.deepEqual(WME.wishOwners(owners.c1, (name) => rows[name] || null).map((o) => [o.username, o.rarities, o.status]),
    [["Bob", ["C"], "free"], ["Ana", ["L"], "locked"]]);
});

test("mes enchères au marché : ventes et mises ouvertes, en tête ou non", () => {
  const now = Date.parse("2026-11-25T12:00:00Z");
  const a = (id, extra) => ({ id, card: { id: `c${id}`, wikipedia_title: `T${id}`, rarity: "R" }, end_at: "2026-11-25T13:00:00Z", status: "active", ...extra });
  const m = WME.myMarketIn({
    selling: [a(1, { base_amount: 100 }), a(2, { current_bid: 150, current_bidder_id: "u2", current_bidder: { username: "Léa" }, end_at: "2026-11-25T12:30:00Z" }),
      a(3, { status: "settled_sold" })],
    bidding: [a(4, { current_bid: 80, current_bidder_id: "me", snapshot_rarity: "sr" }), a(5, { current_bid: 90, current_bidder_id: "u9", end_at: "2026-11-25T11:00:00Z" })],
    won: [a(6, { final_price: 75, status: "settled_sold" })], maxConcurrentAuctions: 10 }, "me", now);
  assert.deepEqual(m.selling.map((x) => [x.id, x.price, x.hasBid, x.bidder]), [["2", 150, true, "Léa"], ["1", 100, false, ""]]);
  assert.deepEqual(m.bidding.map((x) => [x.id, x.rarity, x.leading]), [["4", "SR", true]]);
  assert.deepEqual([m.won[0].final, m.max, m.history.length], [75, 10, 0]);
  assert.deepEqual(WME.myMarketIn(null), { selling: [], bidding: [], won: [], history: [], max: null });
});

test("défausse à l'ouverture d'un paquet : raretés, doublons, prix maximum", () => {
  const cards = WME.packCardsIn({ cards: [
    { id: "a", wikipedia_title: "A", rarity: "C", user_card_id: "u1" },
    { id: "b", wikipedia_title: "B", rarity: "C", user_card_id: "u2" },
    { id: "b", wikipedia_title: "B", rarity: "C", user_card_id: "u3" },
    { id: "c", wikipedia_title: "C", rarity: "UR", user_card_id: "u4" },
    { id: "d", wikipedia_title: "D", rarity: "PC", is_shiny: true, user_card_id: "u5" },
    { id: "e", wikipedia_title: "E", rarity: "PC" }] });
  assert.deepEqual(cards.map((c) => c.copy), ["u1", "u2", "u3", "u4", "u5"]);
  const owned = { a: true, b: false };
  const pick = (rules, price = () => 3) => WME.discardPicks(cards, rules, (id) => owned[id], price);
  // Doublons seulement : A (déjà là) et le second B ; jamais la shiny ni l'UR (rareté non cochée).
  assert.deepEqual(pick({ rarities: ["C", "PC"], duplicatesOnly: true }).discard.map((c) => c.copy), ["u1", "u3"]);
  assert.deepEqual(pick({ rarities: ["C", "PC"], duplicatesOnly: false }).discard.map((c) => c.copy), ["u1", "u2", "u3"]);
  // Prix maximum : au-dessus, gardée ; inconnu, en attente.
  const priced = pick({ rarities: ["C"], maxPrice: 5, duplicatesOnly: false }, (c) => ({ a: 2, b: 9 })[c.id] ?? null);
  assert.deepEqual([priced.discard.map((c) => c.copy), priced.wait], [["u1"], []]);
  assert.deepEqual(pick({ rarities: ["UR"], maxPrice: 5 }, () => null).wait.map((c) => c.copy), ["u4"]);
});

test("paquets restants et prochaine régénération", () => {
  assert.equal(WME.packState(null), null);
  const s = WME.packState({ packs_remaining: 3, packs_last_regen_at: "2026-11-25T10:00:00Z", last_normal_pack_opened_at: "2026-11-25T10:04:00Z" });
  assert.deepEqual(s, { remaining: 3, max: 10, full: false, nextAt: Date.parse("2026-11-25T10:14:00Z") });
  assert.equal(WME.packState({ packs_remaining: 1, packs_last_regen_at: "2026-11-25T10:00:00Z", is_vip: true }).nextAt, Date.parse("2026-11-25T10:03:00Z"));
  assert.deepEqual(WME.packState({ packs_remaining: 10 }), { remaining: 10, max: 10, full: true, nextAt: null });
});

test("une vente isolée hors de proportion ne fait pas le prix : prix habituel, chiffre du site gardé à part", () => {
  // 15 septembre SR, 25/11 : une seule vente à 8 067 la semaine du 23/11, ~40 avant (le site : « +17 826 % »).
  const now = new Date("2026-11-25T12:00:00Z");
  const weeks = [
    { start: "2026-11-02", avg: 38, count: 9 },
    { start: "2026-11-09", avg: 41, count: 6 },
    { start: "2026-11-16", avg: 43, count: 5 },
    { start: "2026-11-23", avg: 8067, min: 8067, max: 8067, count: 1 },
  ];
  const q = WME.quotes({ by_rarity: { SR: { weekly: weeks } } }, now).SR;
  assert.deepEqual([q.avg, q.count, q.week, q.prev], [43, 5, "2026-11-16", 41]);
  assert.deepEqual(q.skewed, { avg: 8067, count: 1, week: "2026-11-23" });
  // Une semaine très vendue reste, même loin des autres : vraie tendance.
  const jump = WME.quotes({ by_rarity: { L: { weekly: [{ start: "2026-11-16", avg: 900, count: 4 }, { start: "2026-11-23", avg: 9000, count: 40 }] } } }, now).L;
  assert.equal(jump.avg, 9000);
  assert.equal(jump.skewed, undefined);
  // Une seule semaine de ventes : rien à comparer.
  assert.equal(WME.quotes({ by_rarity: { R: { weekly: [{ start: "2026-11-23", avg: 8067, count: 1 }] } } }, now).R.avg, 8067);
});

test("défausse en masse : cote au plus N, jamais un favori ; étiquetées seulement si autorisées ; shiny = L", () => {
  const rows = [
    ["a1", "A", "C", 1, 0, 0, 1], // A, seule : gardée avec keepOne
    ["b1", "B", "C", 1, 0, 0, 1], ["b2", "B", "PC", 1, 0, 0, 1], // B en double : la C part, la PC (plus rare) reste
    ["c1", "C", "C", 1, 1, 0, 1], // favori
    ["d1", "D", "C", 1, 0, 1, 1], // shiny : comptée comme une L, pas avec C
    ["e1", "E", "C", 1, 0, 0, 1], // étiquetée
    ["f1", "F", "C", 1, 0, 0, 1], ["f2", "F", "UR", 1, 0, 0, 1], // F : C pas chère, l'UR (rareté non choisie) reste
    ["g1", "G", "C", 1, 0, 0, 1], // trop chère
    ["h1", "H", "C", 1, 0, 0, 1], // prix inconnu
    ["i1", "I", "C", 1, 0, 0, 1], // jamais vendue
    ["j1", "J", "C", 2, 0, 0, 1], // ligne de 2 exemplaires
  ];
  const prices = { A: 1, B: 2, C: 1, D: 1, E: 1, F: 3, G: 50 };
  const info = (id) => (id === "H" ? { state: "unknown" } : id === "I" ? { state: "never" } : { state: "price", avg: prices[id] ?? 1 });
  const rules = { rarities: ["C", "PC"], maxPrice: 5, keepOne: true, neverSold: false };
  const r = WME.bulkDiscardPicks(rows, { e1: ["t"] }, rules, info);
  assert.deepEqual(r.picks.map((p) => p.copy).sort(), ["b1", "f1"]);
  assert.equal(r.unknown, 1);
  assert.equal(r.protected, 3);
  const all = WME.bulkDiscardPicks(rows, { e1: ["t"] }, { ...rules, keepOne: false, neverSold: true }, info);
  assert.deepEqual(all.picks.map((p) => p.copy).sort(), ["a1", "b1", "b2", "f1", "i1"]);
  // Étiquettes autorisées : toutes (« all ») ou une liste ; une carte doit n'avoir que des étiquettes autorisées.
  assert.ok(WME.bulkDiscardPicks(rows, { e1: ["t"] }, { ...rules, keepOne: false, tags: "all" }, info).picks.some((p) => p.copy === "e1"));
  assert.ok(WME.bulkDiscardPicks(rows, { e1: ["t"] }, { ...rules, keepOne: false, tags: ["t"] }, info).picks.some((p) => p.copy === "e1"));
  assert.ok(!WME.bulkDiscardPicks(rows, { e1: ["t", "u"] }, { ...rules, keepOne: false, tags: ["t"] }, info).picks.some((p) => p.copy === "e1"));
  // Shiny : comptée avec L (pas avec C), au prix de la carte ordinaire ; « garder un exemplaire » garde la shiny.
  const shiny = [["s1", "S", "L", 1, 0, 1, 1], ["s2", "S", "L", 1, 0, 0, 1], ["t1", "T", "C", 1, 0, 1, 1]];
  const low = () => ({ state: "price", avg: 1 });
  assert.deepEqual(WME.bulkDiscardPicks(shiny, {}, { rarities: ["L"], maxPrice: 5, keepOne: true }, low).picks.map((p) => p.copy), ["s2"]);
  assert.deepEqual(WME.bulkDiscardPicks(shiny, {}, { rarities: ["L"], maxPrice: 5 }, low).picks.map((p) => p.copy).sort(), ["s1", "s2", "t1"]);
  assert.deepEqual(WME.bulkDiscardPicks(shiny, {}, { rarities: ["C"], maxPrice: 5 }, low).picks, []);
  assert.deepEqual(WME.bulkDiscardPicks(rows, {}, { ...rules, maxPrice: "" }, info).picks, []); // sans cote : rien
});

test("fonctions avancées : actives seulement cochées", () => {
  assert.equal(WME.labOn(null, "openPacks"), false);
  assert.equal(WME.labOn({ on: [] }, "openPacks"), false);
  assert.equal(WME.labOn({ on: ["openPacks"] }, "openPacks"), true);
  assert.equal(WME.labOn({ unlocked: ["openPacks"], on: ["openPacks"] }, "openPacks"), true); // stockage d'avant la 1.2
  assert.equal(WME.labOn({ unlocked: ["openPacks"], on: [] }, "openPacks"), false); // débloquée avant la 1.2, pas cochée
  assert.equal(WME.labOn({ on: "openPacks" }, "openPacks"), false); // stockage abîmé
  assert.deepEqual(WME.LABS.map((l) => l.id), ["openPacks", "discardOnOpen", "discardPanel", "sellPanel", "autoSell", "autoBid", "claimAchievements", "openNext"]);
  for (const lab of WME.LABS) assert.ok(lab.label && lab.detail, lab.id);
});

test("vente automatique : un exemplaire en trop, ni favori ni shiny, quand un créneau est libre", () => {
  const rows = [
    ["c1", "a", "SR", 1, 1, 0], ["c2", "a", "SR", 1, 0, 0], // un favori et un libre
    ["c3", "b", "R", 1, 0, 0], // un seul exemplaire
    ["c4", "c", "R", 2, 0, 0],
  ];
  const sure = () => ({ state: "price", avg: 41.6, sure: true });
  const items = [{ key: "1", cardId: "b", rarity: "R", base: 10 }, { key: "2", cardId: "a", rarity: "SR", base: null }];
  const plan = WME.sellPlan(items, rows, [], 3, sure);
  assert.deepEqual(plan.pick, { key: "2", copy: "c2", base: 42 });
  assert.equal(plan.notes["1"], "plus d'exemplaire en trop");
  // dernier exemplaire confirmé à l'ajout : il part
  assert.equal(WME.sellPlan([{ ...items[0], last: true }], rows, [], 3, sure).pick.base, 10);
  // plus de créneau, ou nombre de créneaux inconnu : rien
  assert.equal(WME.sellPlan(items, rows, [{ cardId: "x", rarity: "C" }], 1, sure).pick, null);
  assert.equal(WME.sellPlan(items, rows, [], null, sure).pick, null);
  // déjà en vente dans cette rareté : attend ; cote pas fiable sans prix donné : passée
  const next = { key: "3", cardId: "c", rarity: "R", base: 5 };
  assert.deepEqual(WME.sellPlan([items[1], next], rows, [{ cardId: "a", rarity: "SR" }], 3, sure).pick, { key: "3", copy: "c4", base: 5 });
  assert.equal(WME.sellPlan([items[1]], rows, [], 3, () => ({ state: "price", avg: 40, sure: false })).pick, null);
});

test("paquets en stock : ce qui s'est régénéré depuis la dernière mise à jour, plafonné", () => {
  const at = Date.parse("2026-12-01T10:00:00Z");
  const profile = { packs_remaining: 3, packs_last_regen_at: "2026-12-01T10:00:00Z" };
  assert.deepEqual(WME.packStock(profile, at + 25 * 60e3), { stock: 5, cap: 10 });
  assert.deepEqual(WME.packStock(profile, at + 864e5), { stock: 10, cap: 10 });
  assert.deepEqual(WME.packStock({ ...profile, is_vip: true }, at + 6 * 60e3), { stock: 5, cap: 10 });
  assert.equal(WME.packStock({}), null);
});

test("bilan : enchères réglées notées une fois ; un trou dans l'historique fait repartir la période", () => {
  const now = new Date(2026, 11, 1, 12).getTime();
  const a = (id, at, final, status = "settled_sold") => ({ id, endAt: at, final, status, title: id, rarity: "C" });
  let book = WME.recordDeals(null, { won: [a("w1", now - 1000, 40)], history: [a("s1", now - 2000, 100), a("s2", now - 3000, null, "settled_unsold"),
    a("s3", now - 500, null, "active")] }, now);
  book = WME.recordDeals(book, { won: [a("w1", now - 1000, 40)], history: [] }, now);
  assert.deepEqual(WME.dealSummary(book, now).all, { bought: 1, spent: 40, sold: 1, earned: 100, unsold: 1 });
  assert.equal(book.since, 0);
  const many = Array.from({ length: 25 }, (_, i) => a(`n${i}`, now + 1000 + i, 1)); // rien de connu : il a pu en manquer
  book = WME.recordDeals(book, { won: [], history: many }, now + 5000);
  assert.equal(book.since, now + 1000);
  assert.deepEqual(WME.dealSummary(book, now + 5000).all, { bought: 0, spent: 0, sold: 25, earned: 25, unsold: 0 });
});

test("page d'une enchère : mise minimum, ma position, les autres ventes de la même carte", () => {
  const now = Date.parse("2026-12-01T10:00:00Z");
  const a = (id, card, bid, minutes) => ({ id, card: { id: card, wikipedia_title: "Lyon", rarity: "R" }, current_bid: bid, base_amount: 10,
    end_at: new Date(now + minutes * 60e3).toISOString() });
  const mine = { bidding: [{ id: "b", cardId: "c", leading: false }], selling: [{ id: "v", cardId: "c" }] };
  const view = WME.auctionPage({ auction: a("x", "c", 100, 5) }, { auctions: [a("x", "c", 100, 5), a("v", "c", 0, 60), a("b", "c", 20, 30),
    a("autre", "d", 0, 10), a("finie", "c", 0, -1)] }, mine, now);
  assert.deepEqual([view.current.next, view.current.position], [111, ""]); // comme le site : ceil(1,1 × 100) en flottant
  assert.deepEqual(view.others.map((o) => [o.id, o.next, o.position]), [["b", 22, "out"], ["v", 10, "mine"]]);
  assert.deepEqual([view.bids.length, view.selling.length], [1, 1]);
  assert.equal(WME.auctionPage({}, null, mine, now), null);
});

test("prix partagés : reçus par défaut, sur Firefox après un clic, jeton facultatif", () => {
  const url = "https://x.test";
  assert.deepEqual(WME.sharedConfig(null, false, url), { url, token: "" });
  assert.equal(WME.sharedConfig({ on: false }, false, url), null);
  assert.equal(WME.sharedConfig(undefined, true, url), null);
  assert.deepEqual(WME.sharedConfig({ on: true, token: " abc " }, true, url), { url, token: "abc" });
  assert.equal(WME.sharedConfig(null, false, ""), null);
});

test("ventes shiny réelles : la plus récente d'abord, par carte et rareté, sans doublon, 5 au plus", () => {
  const sale = (id, price, at, added = at) => [id, "c", "L", price, at, added];
  let book = WME.addShiny(null, [sale("a", 100, 10), sale("b", 200, 30)]);
  book = WME.addShiny(book, [sale("a", 100, 10, 40), ...[1, 2, 3, 4, 5].map((i) => sale(`x${i}`, i, i))]);
  const q = WME.shinyQuote(book, "c", "L");
  assert.deepEqual([q.price, q.at, q.sales.length, q.sales[1]], [200, 30, 5, { price: 100, at: 10 }]);
  assert.equal(book.since, 40);
  assert.equal(WME.shinyQuote(book, "c", "UR"), null);
});

test("alertes d'enchères : une seule fois chacune, dépassé de nouveau à un nouveau prix", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");
  const a = (id, over = {}) => ({ id, title: id, rarity: "R", price: 10, endAt: now + 3 * 60e3, leading: true, ...over });
  const market = { bidding: [a("b1"), a("b2", { leading: false, endAt: now + 3600e3 })], selling: [],
    won: [a("w1", { endAt: now - 60e3, final: 12 }), a("old", { endAt: now - 3600e3, final: 5 })],
    history: [a("s1", { endAt: now - 60e3, status: "settled_unsold" })] };
  const first = WME.auctionAlerts(market, {}, now);
  assert.deepEqual(first.alerts.map((x) => x.key), ["end:b1", "out:b2:10", "won:w1", "sold:s1"]);
  assert.equal(first.alerts[0].path, "/marketplace/b1");
  assert.deepEqual(WME.auctionAlerts(market, first.seen, now).alerts, []);
  const raised = { bidding: [a("b2", { leading: false, price: 15, endAt: now + 3600e3 })] };
  assert.deepEqual(WME.auctionAlerts(raised, first.seen, now).alerts.map((x) => x.key), ["out:b2:15"]);
});

test("titre de l'onglet : la mise qui finit le plus tôt, retirée ensuite", () => {
  const now = 1000;
  const status = WME.titleStatus({ bidding: [{ endAt: now + 90e3, leading: false }], selling: [{ endAt: now + 10e3 }] }, now);
  assert.equal(status, "⏳ 2 min dépassé");
  assert.equal(WME.titleStatus({ bidding: [], selling: [{ endAt: now + 3900e3 }] }, now), "⏳ 1 h 05 vente");
  assert.equal(WME.titleStatus({ bidding: [], selling: [] }, now), "");
  assert.equal(WME.retitle("⏳ 3 min en tête | Wiki Masters", status), "⏳ 2 min dépassé | Wiki Masters");
  assert.equal(WME.retitle("⏳ 3 min en tête | Wiki Masters", ""), "Wiki Masters");
});

test("annonces de souhaits : l'enchère et la date, le reste écarté", () => {
  assert.deepEqual(WME.wishListings([{ created_at: "t1", data: { auction_id: "a-1" } }, { created_at: "t2", data: {} },
    { created_at: "t3", data: { auction_id: "../x" } }, null]), [{ auctionId: "a-1", at: "t1" }]);
});

test("conseil par carte : garder d'abord, puis selon le prix de l'exemplaire en trop", () => {
  const row = { rarity: "R", copies: 2, total: 3, best: false, free: true };
  const price = (avg) => ({ state: "price", avg, sure: true });
  const say = (r, info) => WME.advise(r, info, { sellMin: 100, discardMax: 2 }).action;
  assert.equal(say({ ...row, free: false }, price(500)), "keep");
  assert.equal(say({ ...row, total: 1 }, price(500)), "keep");
  assert.equal(say({ ...row, copies: 1, best: true }, price(500)), "keep");
  assert.deepEqual([price(100), price(50), price(2), { state: "never" }, { state: "unknown" }].map((i) => say(row, i)),
    ["sell", "trade", "discard", "discard", "unknown"]);
  assert.equal(say({ ...row, rarity: "L" }, { state: "never" }), "trade");
  const rows = [["u1", "a", "R", 1, 0, 0, 1], ["u2", "a", "R", 1, 0, 0, 1], ["u3", "b", "R", 1, 0, 0, 1]];
  const found = WME.filterCollection(rows, {}, () => price(500), { adviceRules: {}, advice: "sell" });
  assert.deepEqual(found.items.map((i) => [i.id, i.advice.action]), [["a", "sell"]]);
});

test("trafic Wikipédia : 7 jours contre les 28 d'avant, hausses nettes seulement", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");
  const day = (age, views) => ({ timestamp: new Date(now - age * 86400e3).toISOString().slice(0, 10).replaceAll("-", "") + "00", views });
  const items = [...Array.from({ length: 7 }, (_, i) => day(i + 1, 300)), ...Array.from({ length: 28 }, (_, i) => day(i + 8, 100)), day(0, 9999), day(40, 9999)];
  assert.deepEqual(WME.viewTrend(items, now), { recent: 300, base: 100, ratio: 3 });
  const card = (title, recent, ratio) => ({ title, trend: { recent, ratio } });
  assert.deepEqual(WME.risingCards([card("a", 300, 2), card("b", 20, 9), card("c", 500, 1.1), card("d", 60, 4)]).map((c) => c.title), ["d", "a"]);
});

test("profil d'intérêt et offre équilibrée", () => {
  assert.deepEqual(WME.decodeInterest(WME.encodeInterest(["a", "b", "a"])), ["a", "b"]);
  assert.equal(WME.decodeInterest("bonjour"), null);
  assert.deepEqual(WME.decodeInterest("WM1:ok,<x>"), ["ok"]);
  const c = (id, price, wanted) => ({ id, price, wanted });
  const offer = WME.balancedOffer([c("x", 1000), c("y", 100)], [c("m1", 60), c("m2", 50, true), c("m3", 500)]);
  assert.deepEqual([offer.get.map((i) => i.id), offer.give.map((i) => i.id), offer.getTotal, offer.giveTotal], [["y"], ["m2", "m1"], 100, 110]);
  assert.deepEqual(WME.balancedOffer([c("x", 1000)], [c("m", 10)]).get, []);
});

test("bilan : regroupement par semaine, profit des reventes et achats gardés", () => {
  const day = (d, spent) => ({ at: new Date(2026, 11, d).getTime(), bought: 1, spent, sold: 0, earned: 0, unsold: 0 });
  assert.deepEqual(WME.groupDays([day(3, 10), day(1, 5), day(9, 1)], "week").map((w) => [new Date(w.at).getDate(), w.spent]), [[7, 1], [30, 15]]);
  assert.deepEqual(WME.groupDays([day(3, 10), day(1, 5)], "month").map((m) => m.spent), [15]);
  const book = { seen: { s0: [1, 5, 99, "A", "R"], b1: [0, 10, 40, "A", "R", "a"], s1: [1, 20, 100, "A", "R", "a"],
    b2: [0, 30, 7, "B", "C", "b"], u: [1, 40, 0, "B", "C", "b"] } };
  const g = WME.dealProfit(book);
  assert.deepEqual([g.realized.map((r) => r.profit), g.total, g.held.map((h) => [h.cardId, h.paid])], [[60], 60, [["b", 7]]]);
});

test("vente par règle : sous le prix, un exemplaire gardé, ni favori ni shiny, pas deux fois", () => {
  const rows = [["a1", "a", "C", 1, 0, 0, 1], ["a2", "a", "C", 1, 0, 0, 1], ["b1", "b", "C", 1, 0, 0, 1], ["c1", "c", "C", 1, 1, 0, 1],
    ["c2", "c", "C", 1, 0, 0, 1], ["d1", "d", "C", 1, 0, 1, 1], ["d2", "d", "C", 1, 0, 1, 1], ["e1", "e", "C", 1, 0, 0, 1], ["f1", "f", "L", 1, 0, 0, 1]];
  const avg = { a: 10, b: 5, c: 49, d: 3, e: 50 };
  const price = (id) => (id in avg ? { state: "price", avg: avg[id], sure: false } : { state: "unknown" });
  const rule = { rarities: ["C"], maxPrice: 50, keepOne: true, tags: [] };
  const copies = (r, selling = [], tried = {}) => WME.ruleSales(rows, {}, r, selling, price, tried, 1000).list.map((p) => p.copy);
  assert.deepEqual(copies(rule).map((c) => c[0]).sort(), ["a", "c"]);
  assert.deepEqual(copies({ ...rule, keepOne: false }).sort(), ["a1", "a2", "b1", "c2"]);
  assert.deepEqual(copies({ ...rule, keepOne: false }, [{ cardId: "a", rarity: "C" }], { b1: 900 }), ["c2"]);
  assert.equal(WME.ruleSales(rows, {}, { ...rule, base: 1 }, [], price).list[0].base, 1);
  assert.deepEqual(WME.ruleSales(rows, { c2: ["t"] }, rule, [], price).list.map((p) => p.cardId), ["a"]);
  assert.deepEqual(copies({ ...rule, maxPrice: null }), []);
  // trois exemplaires empilés sur une ligne : un seul part à la fois
  assert.deepEqual(WME.ruleSales([["s", "a", "C", 3, 0, 0, 1]], {}, rule, [], price).list.map((p) => p.copy), ["s"]);
});

test("filtres : mots exclus et favoris", () => {
  const rows = [["1", "a", "C", 1, 1, 0, 1], ["2", "b", "C", 1, 0, 0, 1], ["3", "c", "C", 2, 0, 0, 1]];
  const titles = { a: "Château de Blois", b: "Château fort", c: "Lyon" };
  const found = (criteria) => WME.filterCollection(rows, titles, () => ({ state: "unknown" }), criteria).items.map((i) => i.id).sort();
  assert.deepEqual(found({ text: "chateau -blois" }), ["b"]);
  assert.deepEqual(found({ text: "-chât" }), ["c"]);
  assert.deepEqual(found({ fav: "only" }), ["a"]);
  assert.deepEqual(found({ fav: "no" }), ["b", "c"]);
});

test("sniper : sous la cote, prix fiable, ni shiny ni mes ventes ni enchère finissante", () => {
  const now = 1e6;
  const a = (id, over = {}) => ({ id, cardId: id, title: id, rarity: "R", shiny: false, current: 0, base: 50, endAt: now + 60e3, seller: "x", bidder: "", ...over });
  const price = (id) => (id === "u" ? { state: "unknown" } : { state: "price", avg: 100, sure: id !== "f" });
  const found = WME.sniperDeals([a("a"), a("b", { base: 20, bidder: "me" }), a("c", { base: 90 }), a("d", { shiny: true }), a("e", { seller: "me" }),
    a("f"), a("g", { endAt: now + 10e3 }), a("u")], price, "me", 25, now);
  assert.deepEqual(found.deals.map((d) => [d.id, d.pct, d.leading]), [["b", 80, true], ["a", 50, false]]);
  assert.deepEqual(found.unknown, ["u"]);
});

test("enchère automatique : règle nettoyée, plafond obligatoire, bornes", () => {
  const r = WME.cleanBidRule({ on: true, rarities: ["sr", "x", "SR"], minPct: 200, maxBid: "", maxOpen: 0, keep: -5, minLeftMin: "abc" });
  assert.deepEqual(r, { on: true, rarities: ["SR"], minPct: 90, maxBid: null, maxOpen: 1, keep: 0, minLeftMin: 2 });
  assert.equal(WME.cleanBidRule(null).on, false);
  assert.equal(WME.cleanBidRule({ on: "true" }).on, false);
});

test("enchère automatique : la plus forte remise, à la mise minimum, dans le plafond et le solde", () => {
  const now = 1e7;
  const a = (id, over = {}) => ({ id, cardId: id, title: id, rarity: "R", shiny: false, current: 0, base: 50, endAt: now + 10 * 60e3, seller: "x", bidder: "", ...over });
  const price = (id) => (id === "u" ? { state: "unknown" } : { state: "price", avg: 100, sure: id !== "f" });
  const rule = { on: true, minPct: 25, maxBid: 60 };
  const mine = { bidding: [], balance: 1000 };
  const list = [a("a"), a("b", { current: 30 }), a("c", { base: 90 }), a("d", { shiny: true, base: 1 }), a("e", { seller: "me", base: 1 }),
    a("f", { base: 1 }), a("g", { base: 1, endAt: now + 60e3 }), a("h", { base: 1, bidder: "me" }), a("i", { base: 70 }), a("u")];
  const got = WME.autoBidPick(list, price, rule, mine, "me", {}, now);
  // b : 30 -> mise minimum 33 (+10 %), remise 67 % ; a : 50, remise 50 % ; c : 10 % ; i : au-dessus du plafond.
  assert.deepEqual(got.pick, { id: "b", cardId: "b", title: "b", rarity: "R", amount: 33, price: 100, pct: 67, endAt: now + 10 * 60e3 });
  assert.deepEqual(got.unknown, ["u"]);
  // Essayée il y a moins de 10 min : on passe à la suivante.
  assert.equal(WME.autoBidPick(list, price, rule, mine, "me", { b: now - 60e3 }, now).pick.id, "a");
  // Solde moins la réserve sous la mise : rien.
  assert.equal(WME.autoBidPick(list, price, { ...rule, keep: 990 }, mine, "me", {}, now).pick, null);
  // Raretés filtrées.
  assert.equal(WME.autoBidPick(list, price, { ...rule, rarities: ["SR"] }, mine, "me", {}, now).pick, null);
});

test("enchère automatique : jamais sans plafond, sans compte, sans solde, ni au-delà des mises en cours", () => {
  const now = 1e7;
  const list = [{ id: "a", cardId: "a", title: "a", rarity: "R", current: 0, base: 10, endAt: now + 10 * 60e3, seller: "x", bidder: "y" },
    { id: "b", cardId: "b", title: "b", rarity: "R", current: 0, base: 20, endAt: now + 10 * 60e3, seller: "x", bidder: "y" }];
  const price = () => ({ state: "price", avg: 100, sure: true });
  const rule = { on: true, minPct: 25, maxBid: 60, maxOpen: 1 };
  assert.equal(WME.autoBidPick(list, price, { ...rule, on: false }, { bidding: [], balance: 100 }, "me", {}, now).pick, null);
  assert.equal(WME.autoBidPick(list, price, { ...rule, maxBid: null }, { bidding: [], balance: 100 }, "me", {}, now).pick, null);
  assert.equal(WME.autoBidPick(list, price, rule, { bidding: [], balance: 100 }, "", {}, now).pick, null);
  assert.equal(WME.autoBidPick(list, price, rule, { bidding: [], balance: null }, "me", {}, now).pick, null);
  // Une mise en cours (maxOpen 1) : pas de nouvelle enchère, mais relancer celle où je suis dépassé reste permis.
  const full = WME.autoBidPick(list, price, rule, { bidding: [{ id: "b" }], balance: 100 }, "me", {}, now);
  assert.equal(full.pick.id, "b");
  assert.equal(WME.autoBidPick(list, price, rule, { bidding: [{ id: "z" }], balance: 100 }, "me", {}, now).pick, null);
});

test("enchère automatique : réponse du site à une mise", () => {
  assert.deepEqual(WME.bidOutcome(200, { current_bid: 33, bidder_balance: 967 }), { kind: "ok", amount: 33, balance: 967, message: "" });
  assert.equal(WME.bidOutcome(400, { error: "Mise trop basse", min: 40 }).kind, "low");
  assert.equal(WME.bidOutcome(400, { error: "Mise trop basse", min: 40 }).min, 40);
  assert.equal(WME.bidOutcome(403, { error: "human_verification_required" }).kind, "verify");
  assert.equal(WME.bidOutcome(429, "Too Many Requests").kind, "limit");
  assert.equal(WME.bidOutcome(403, { error: "automation_limit" }).kind, "limit");
  assert.equal(WME.bidOutcome(502, "<html>").kind, "unclear");
  assert.equal(WME.bidOutcome(400, { error: "Enchère terminée" }).kind, "refused");
});

test("règles de paquet : un mot en début de mot, sans accent ni casse, et la rareté", () => {
  const [rule] = WME.cleanPackRules([{ words: "Football, Équipe", rarities: ["sr", "ur", "x"], tag: " Sport ", star: true }]);
  assert.deepEqual([rule.words, rule.rarities, rule.tag, rule.star, rule.notify], [["Football", "Équipe"], ["SR", "UR"], "Sport", true, false]);
  const m = (title, rarity) => WME.packRuleMatches(rule, { title, rarity });
  assert.equal(m("Équipe de France de football", "SR"), true);
  assert.equal(m("Footballeur", "UR"), true); // début de mot
  assert.equal(m("Hors-jeu (football)", "SR"), true);
  assert.equal(m("Football", "C"), false); // mauvaise rareté
  assert.equal(m("Mozart", "SR"), false); // le mot doit commencer un mot
  assert.equal(m("Théâtre", "SR"), false);
  assert.equal(WME.packRuleMatches({ words: [], rarities: [] }, { title: "x", rarity: "C" }), false);
});

test("règles de paquet : une règle sans critère ou sans action est écartée, 20 règles au plus", () => {
  assert.deepEqual(WME.cleanPackRules([{ words: "", rarities: [], star: true }, { words: "a", tag: "", star: false, notify: false }, null, "x"]), []);
  assert.equal(WME.cleanPackRules(Array.from({ length: 30 }, (_, i) => ({ words: `m${i}`, star: true }))).length, 20);
  assert.deepEqual(WME.cleanPackRules("pas une liste"), []);
});

test("règles de paquet : le plan ne repose pas ce qui est déjà posé et compte chaque carte une fois", () => {
  const rules = WME.cleanPackRules([
    { words: "paris", tag: "Lieu", star: true },
    { rarities: ["UR", "L"], notify: true },
    { words: "paris", tag: "lieu" }, // même étiquette (casse) : une seule pose
  ]);
  const cards = [
    { copy: "1", title: "Paris", rarity: "C", starred: false, tags: [] },
    { copy: "2", title: "Paris Saint-Germain", rarity: "UR", starred: true, tags: ["Lieu"] }, // déjà favori et étiquetée
    { copy: "3", title: "Mozart", rarity: "L", shiny: true },
    { copy: "4", title: "Autre", rarity: "R" },
  ];
  const plan = WME.packRulePlan(rules, cards);
  assert.deepEqual(plan.star, ["1"]);
  assert.deepEqual(plan.tags, { Lieu: ["1"] });
  assert.deepEqual(plan.notify.map((n) => n.copy), ["2", "3"]);
});

test("Q-Score : lu sur la carte, borne des règles de paquet, note inconnue écartée", () => {
  const [card] = WME.cardsIn({ cards: [{ id: "1", wikipedia_title: "A", rarity: "R", q_score: "94.24" }, { id: "2", wikipedia_title: "B", rarity: "R" }] });
  assert.equal(card.q, 94.24);
  assert.equal("q" in WME.cardsIn({ id: "2", wikipedia_title: "B", rarity: "R" })[0], false);
  const [rule] = WME.cleanPackRules([{ qMin: "90", qMax: 150, star: true }]);
  assert.deepEqual([rule.qMin, rule.qMax], [90, 100]);
  assert.equal(WME.packRuleMatches(rule, { title: "A", rarity: "C", q: 94.24 }), true);
  assert.equal(WME.packRuleMatches(rule, { title: "A", rarity: "C", q: 89 }), false);
  assert.equal(WME.packRuleMatches(rule, { title: "A", rarity: "C" }), false); // note inconnue
  assert.equal(WME.cleanPackRules([{ qMin: "", star: true }]).length, 0); // aucun critère
});

test("vente par règle : bornes de Q-Score, note inconnue jamais vendue", () => {
  const rows = [["c1", "a", "C", 2, 0, 0, 1], ["c2", "b", "C", 2, 0, 0, 1], ["c3", "c", "C", 2, 0, 0, 1]];
  const price = () => ({ state: "price", avg: 10, sure: false });
  const rule = { rarities: ["C"], maxPrice: 100, keepOne: false, tags: [], qMax: 40, scores: { a: 12, b: 80 } }; // c : note inconnue
  const found = WME.ruleSales(rows, {}, rule, [], price, {}, 1000).list.map((p) => p.cardId);
  assert.deepEqual([...new Set(found)], ["a"]);
});

test("cache des prix en parts : chaque carte a toujours la même part, toutes les parts sont écrites", () => {
  const ids = Array.from({ length: 2000 }, (_, i) => `card-${i}-${(i * 7919).toString(36)}`);
  for (const id of ids) {
    const b = WME.priceBucket(id);
    assert.ok(Number.isInteger(b) && b >= 0 && b < WME.PRICE_BUCKETS);
    assert.equal(WME.priceBucket(id), b);
  }
  // Réparties à peu près également : aucune part ne porte plus du double de la moyenne.
  const counts = new Array(WME.PRICE_BUCKETS).fill(0);
  for (const id of ids) counts[WME.priceBucket(id)] += 1;
  assert.ok(Math.max(...counts) < (2 * ids.length) / WME.PRICE_BUCKETS);
  const prices = Object.fromEntries(ids.slice(0, 50).map((id, i) => [id, { at: i, q: {} }]));
  const parts = WME.splitPrices(prices);
  assert.deepEqual(Object.keys(parts), WME.PRICE_KEYS);
  assert.deepEqual(Object.assign({}, ...Object.values(parts)), prices);
  for (const [key, part] of Object.entries(parts)) for (const id of Object.keys(part)) assert.equal(WME.PRICE_KEYS[WME.priceBucket(id)], key);
});

test("part écrite par un autre onglet : ses prix plus récents pris, les nôtres absents la font réécrire", () => {
  const ids = Array.from({ length: 400 }, (_, i) => `id${i}`);
  const bucket = WME.priceBucket(ids[0]);
  const same = ids.filter((id) => WME.priceBucket(id) === bucket);
  const [a, b, c, d] = same;
  const other = ids.find((id) => WME.priceBucket(id) !== bucket);
  const now = 10 * 86400e3;
  const keep = 7 * 86400e3;
  const prices = { [a]: { at: now - 100 }, [b]: { at: now - 50 }, [other]: { at: now - 1 } };
  const r = WME.mergePriceBucket(prices, bucket, { [a]: { at: now - 10 }, [b]: { at: now - 60 }, [c]: { at: now - 5 }, [d]: { at: now - keep - 1 } }, now, keep);
  assert.equal(r.taken, 2); // a (plus récent) et c (inconnu) ; pas d (trop vieux)
  assert.equal(prices[a].at, now - 10);
  assert.equal(prices[b].at, now - 50); // le nôtre est plus récent : gardé…
  assert.equal(r.stale, true); // … et la part écrite ne l'a pas : à réécrire
  assert.equal(prices[d], undefined);
  // La part contient tout ce qu'on a : rien à réécrire. Une autre part n'est jamais regardée.
  const again = WME.mergePriceBucket(prices, bucket, { [a]: prices[a], [b]: prices[b], [c]: prices[c] }, now, keep);
  assert.deepEqual(again, { taken: 0, stale: false });
});

test("relais du stockage : petites clés avec leur valeur, les autres par leur nom seulement", () => {
  const big = { rows: new Array(1000).fill([1, 2, 3]) };
  const r = WME.relayChanges({ wmLabs: { oldValue: { on: [] }, newValue: { on: ["openPacks"] } }, wmCollection: { oldValue: big, newValue: big },
    "prices-v3:4": { newValue: { a: { at: 1 } } } });
  assert.deepEqual(r.changes, { wmLabs: { newValue: { on: ["openPacks"] } }, "prices-v3:4": { newValue: { a: { at: 1 } } } });
  assert.deepEqual(r.touched.sort(), ["prices-v3:4", "wmCollection", "wmLabs"]);
});

test("cache partagé : une carte demandée depuis moins de 2 min n'est pas redemandée, sauf avec un âge plus large", () => {
  const now = 1_800_000_000_000;
  let seen = WME.sharedAsked({}, ["a", "b"], 21600, now);
  assert.deepEqual(WME.sharedToAsk(seen, ["a", "b", "c"], 21600, now + 60e3).ask, ["c"]);
  assert.deepEqual(WME.sharedToAsk(seen, ["a"], 3600, now + 60e3).ask, []); // âge plus court : déjà couvert
  assert.deepEqual(WME.sharedToAsk(seen, ["a"], 7 * 86400, now + 60e3).ask, ["a"]); // âge plus large : redemandée
  const later = WME.sharedToAsk(seen, ["a"], 21600, now + WME.SHARED_SEEN_MS);
  assert.deepEqual(later.ask, ["a"]); // 2 min passées
  assert.deepEqual(later.seen, {}); // et les vieilles entrées tombent
  assert.deepEqual(WME.sharedToAsk({ x: "abîmé", y: [now + 3600e3, 21600] }, ["x", "y"], 21600, now).ask, ["x", "y"]);
  seen = WME.sharedAsked(seen, ["a"], 7 * 86400, now + 1000);
  assert.deepEqual(seen.a, [now + 1000, 7 * 86400]);
});
