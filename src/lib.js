// Fonctions « pures » : elles ne touchent ni à la page ni au navigateur, elles transforment des données.
// C'est la partie la plus facile à tester : `npm test` les lance dans Node, sans navigateur (tests/lib.test.js).
//
// Le fichier est chargé deux fois : par le navigateur (content script, il crée la variable globale `WME`) et par
// Node pour les tests (la dernière ligne l'exporte comme un module).
const WME = (() => {
  const RARITIES = ["C", "PC", "R", "SR", "UR", "L"];

  /** Rang d'une rareté (C = 0 … L = 5), -1 si inconnue. */
  const rank = (rarity) => RARITIES.indexOf(String(rarity || "").toUpperCase());

  /** Titre comparable : casse, espaces et accents composés harmonisés (« Napoléon » == « napoléon »). */
  const norm = (s) => String(s || "").normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

  /**
   * Prix moyen par rareté, comme le site l'affiche sur la fiche d'une carte : la moyenne de la semaine la plus récente
   * qui a des ventes (« Prix moyen de la semaine », ou « Dernier prix moyen connu » si cette semaine n'a pas encore de
   * vente). Le site le calcule dans le navigateur à partir de /api/marketplace/cards/{id}/price-history ; on refait
   * le même calcul sur la même réponse, pour afficher exactement son chiffre.
   * Format relevé le 22/11 : { computed_at, by_rarity: { "SR": { weekly: [ { start, avg, min, max, count } ] } } }.
   * `sales12` : ventes de la rareté sur les 12 dernières semaines (semaine en cours comprise). `low4` / `high4` : plus
   * bas et plus haut des ventes des 4 dernières semaines (null sans vente) ; `prev` : moyenne de la semaine avec des
   * ventes d'avant celle du prix (null s'il n'y en a pas), pour la variation.
   * Semaine faussée (`skewedWeek`) : le prix est celui de la dernière semaine normale d'avant, et `skewed` garde le
   * chiffre du site { avg, count, week }, pour le signaler (badge « ⚠ »).
   * -> { "SR": { avg, count, week: "2026-11-16", sales12, low4, high4, prev, trend, skewed? } }
   */
  function quotes(history, now = new Date()) {
    const from = new Date(`${weekStart(now)}T00:00:00Z`);
    from.setUTCDate(from.getUTCDate() - 7 * (RECENT_WEEKS - 1));
    const cutoff = from.toISOString().slice(0, 10);
    from.setUTCDate(from.getUTCDate() + 7 * (RECENT_WEEKS - 4));
    const cutoff4 = from.toISOString().slice(0, 10);
    const out = {};
    const byRarity = history && history.by_rarity;
    if (!byRarity || typeof byRarity !== "object") return out;
    for (const [rarity, series] of Object.entries(byRarity)) {
      const weekly = series && series.weekly;
      if (rank(rarity) < 0 || !Array.isArray(weekly)) continue;
      const priced = weekly
        .filter((p) => p && Number(p.avg) > 0 && Number(p.count) > 0)
        .sort((a, b) => String(b.start || "").localeCompare(String(a.start || "")));
      if (!priced.length) continue;
      const usual = skewedWeek(priced) ? priced.slice(1).find((p) => !outlier(p, priced)) : null;
      const latest = usual || priced[0];
      const sold = weekly.filter((p) => p && Number(p.count) > 0);
      const sales12 = sold.filter((p) => String(p.start || "") >= cutoff).reduce((sum, p) => sum + Number(p.count), 0);
      const recent4 = sold.filter((p) => String(p.start || "") >= cutoff4);
      const lows = recent4.map((p) => Number(p.min ?? p.avg)).filter((n) => Number.isFinite(n) && n > 0);
      const highs = recent4.map((p) => Number(p.max ?? p.avg)).filter((n) => Number.isFinite(n) && n > 0);
      const before = sold.filter((p) => Number(p.avg) > 0 && String(p.start || "") < String(latest.start || ""))
        .sort((a, b) => String(b.start || "").localeCompare(String(a.start || "")))[0];
      // Courbe (#14) : moyennes des semaines avec ventes sur les 12 dernières semaines, de la plus ancienne à la plus récente.
      const trend = sold.filter((p) => String(p.start || "") >= cutoff && Number(p.avg) > 0)
        .sort((a, b) => String(a.start || "").localeCompare(String(b.start || ""))).map((p) => [String(p.start), Number(p.avg)]);
      out[rarity] = {
        avg: Number(latest.avg), count: Number(latest.count), week: String(latest.start || ""), sales12,
        low4: lows.length ? Math.min(...lows) : null, high4: highs.length ? Math.max(...highs) : null,
        prev: before ? Number(before.avg) : null, trend,
      };
      if (usual) out[rarity].skewed = { avg: Number(priced[0].avg), count: Number(priced[0].count), week: String(priced[0].start || "") };
    }
    return out;
  }

  /**
   * Prix faussé : une semaine de moins de SKEW_MAX_SALES ventes dont la moyenne est plus de SKEW_FACTOR fois au-dessus
   * ou au-dessous de la médiane des SKEW_REFERENCE_WEEKS dernières semaines avec ventes (chaque semaine pesant ses
   * ventes). Le 24/11, une seule vente de 15 septembre SR à 8 067 faisait la semaine (le site affichait « +17 826 % »)
   * contre ~40 les semaines d'avant. Une semaine très vendue reste : c'est une vraie tendance. Même règle que le bot
   * (src/core/pricing.py, drop_outlier_weeks).
   */
  const SKEW_FACTOR = 3;
  const SKEW_MAX_SALES = 10;
  const SKEW_REFERENCE_WEEKS = 8;

  function weightedMedian(points) {
    const ordered = [...points].sort((a, b) => Number(a.avg) - Number(b.avg));
    const half = ordered.reduce((sum, p) => sum + Number(p.count), 0) / 2;
    let seen = 0;
    for (const p of ordered) {
      seen += Number(p.count);
      if (seen >= half) return Number(p.avg);
    }
    return Number(ordered[ordered.length - 1].avg);
  }

  /** `point` est-elle une semaine aberrante, parmi `priced` (semaines avec ventes, la plus récente d'abord) ? */
  function outlier(point, priced) {
    const recent = priced.slice(0, SKEW_REFERENCE_WEEKS);
    if (recent.length < 2 || Number(point.count) >= SKEW_MAX_SALES) return false;
    const middle = weightedMedian(recent);
    return Number(point.avg) > middle * SKEW_FACTOR || Number(point.avg) < middle / SKEW_FACTOR;
  }

  /** La semaine du prix (la plus récente avec ventes) est-elle faussée ? */
  const skewedWeek = (priced) => priced.length > 1 && outlier(priced[0], priced);

  /** Semaines prises en compte pour juger un prix (comme Toolbox : 12, semaine en cours comprise). */
  const RECENT_WEEKS = 12;
  /** Seuil par défaut : un prix est fiable s'il repose sur au moins 5 ventes dans la semaine (réglable). */
  const MIN_SALES = 5;

  /**
   * Prix fiable ? Le prix affiché est la moyenne d'une semaine : il est fiable si cette semaine compte au moins
   * `minSales` ventes (`count`). Sinon le badge l'affiche « ≈ ».
   */
  const reliable = (q, minSales = MIN_SALES) => Boolean(q && Number(q.count) >= minSales);

  // Semaines du site : elles commencent le lundi, jour calendaire de Paris (relevé par LeadOn/Wikimasters-Toolbox,
  // core/prices.js : c'est la clé `start` de price-history). Les mois aussi suivent le calendrier de Paris.
  const PARIS_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" });
  const parisDay = (date) => PARIS_DAY.format(date); // « 2026-11-24 »
  function weekStart(date) {
    const d = new Date(`${parisDay(date)}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  }

  /** Lundi (Paris) de la semaine en cours, « 2026-11-23 » : une cote d'une semaine plus ancienne est « reportée ». */
  const currentWeek = (now = new Date()) => weekStart(now);

  /** La route /sales renvoie au plus SALES_LIMIT ventes : en dessous, ce sont toutes les ventes de la carte. */
  const SALES_LIMIT = 5;

  /**
   * Historique au format de price-history, reconstitué à partir des ventes de /api/marketplace/cards/{id}/sales
   * (`recent: [{ final_price, settled_at, rarity }]`, toutes raretés). Exact seulement si la liste est complète
   * (moins de SALES_LIMIT ventes, `salesComplete`) : c'est alors toute l'histoire de la carte. Même découpage que le
   * site (semaines et mois de Paris), moyennes arrondies comme lui. Méthode de LeadOn/Wikimasters-Toolbox.
   * -> { computed_at, by_rarity: { R: { weekly: [{ start, avg, min, max, count }], monthly: [...] } } }
   */
  function historyFromSales(recent, now = Date.now()) {
    const byRarity = {};
    for (const sale of Array.isArray(recent) ? recent : []) {
      const rarity = String((sale && sale.rarity) || "").toUpperCase();
      const price = Number(sale && sale.final_price);
      const at = Date.parse(sale && sale.settled_at);
      if (rank(rarity) < 0 || !Number.isFinite(price) || price < 0 || !Number.isFinite(at)) continue;
      const date = new Date(at);
      const r = (byRarity[rarity] ||= { weekly: new Map(), monthly: new Map() });
      for (const [map, key] of [[r.weekly, weekStart(date)], [r.monthly, `${parisDay(date).slice(0, 7)}-01`]]) {
        const b = map.get(key) || map.set(key, { sum: 0, min: price, max: price, count: 0 }).get(key);
        b.sum += price;
        b.min = Math.min(b.min, price);
        b.max = Math.max(b.max, price);
        b.count += 1;
      }
    }
    const buckets = (map) => [...map].sort(([a], [b]) => a.localeCompare(b))
      .map(([start, b]) => ({ start, avg: Math.round(b.sum / b.count), min: b.min, max: b.max, count: b.count }));
    const out = {};
    for (const [rarity, r] of Object.entries(byRarity)) out[rarity] = { weekly: buckets(r.weekly), monthly: buckets(r.monthly) };
    return { computed_at: new Date(now).toISOString(), by_rarity: out };
  }

  /** Réponse de /sales qui contient toutes les ventes de la carte (moins de SALES_LIMIT). */
  const salesComplete = (data) => Boolean(data && Array.isArray(data.recent) && data.recent.length < SALES_LIMIT);

  /** Ventes connues d'une carte, toutes raretés (mois, sinon semaines, de price-history). */
  function totalSales(history) {
    let total = 0;
    for (const series of Object.values((history && history.by_rarity) || {})) {
      const points = (series && (Array.isArray(series.monthly) && series.monthly.length ? series.monthly : series.weekly)) || [];
      for (const p of points) total += Math.max(0, Number(p && p.count) || 0);
    }
    return total;
  }

  /** Âge court : « 12 min », « 5 h », « 2 j ». */
  function ago(ms) {
    const min = Math.max(0, Math.round(ms / 60e3));
    if (min < 60) return `${min} min`;
    if (min < 48 * 60) return `${Math.round(min / 60)} h`;
    return `${Math.round(min / 1440)} j`;
  }

  /** Une carte telle que le site la renvoie -> { id, title, rarity, shiny } ; null si elle n'est pas lisible. */
  function card(raw, rarity, shiny) {
    if (!raw || !raw.id || !raw.wikipedia_title) return null;
    return {
      id: String(raw.id),
      title: String(raw.wikipedia_title),
      rarity: String(rarity || raw.rarity || "").toUpperCase(),
      shiny: Boolean(shiny ?? raw.is_shiny),
      url: typeof raw.wikipedia_url === "string" && /^https:\/\/[a-z-]+\.wikipedia\.org\//.test(raw.wikipedia_url) ? raw.wikipedia_url : "",
      // Sans image (#25) : true si le site n'en a pas et ne l'a pas masquée ; undefined si la réponse n'en dit rien.
      noImage: "image_url" in raw ? !raw.image_url && !raw.hide_image : undefined,
      // Q-Score du site (note sur 100 de l'article, colonne q_score) ; absent quand la réponse n'en parle pas.
      ...(raw.q_score !== null && raw.q_score !== undefined && raw.q_score !== "" && Number.isFinite(Number(raw.q_score)) ? { q: Number(raw.q_score) } : {}),
    };
  }

  /**
   * Toutes les cartes d'une réponse du site, où qu'elles soient : ta collection (`collection[].card`), le marché
   * (`auctions[].card`), les vitrines (`showcase[].user_card.card`), le catalogue (`cards[]`)… Une carte est un objet
   * avec `id` et `wikipedia_title`. L'objet qui la contient (exemplaire, vente) donne la rareté de CET exemplaire
   * (`snapshot_rarity`) et s'il est shiny : la carte a pu changer de rareté depuis.
   * Lire toute la réponse plutôt que des chemins connus : une nouvelle page du site est couverte sans retouche.
   */
  function cardsIn(data) {
    const out = [];
    const visit = (node, holder, depth) => {
      if (!node || typeof node !== "object" || depth > 8) return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item, holder, depth + 1);
        return;
      }
      if (node.id && typeof node.wikipedia_title === "string") {
        const c = card(node, holder && holder.snapshot_rarity, holder && holder.is_shiny);
        if (c) out.push(c);
        return; // une carte ne contient pas d'autres cartes
      }
      for (const [key, value] of Object.entries(node)) {
        if (value && typeof value === "object") visit(value, key === "card" ? node : null, depth + 1);
      }
    };
    visit(data, null, 0);
    return out;
  }

  /**
   * Ce que le site dit de la possession des cartes d'une réponse : [[id, true|false], …], sans aucune requête.
   *  - /api/my-collection : toutes ses cartes sont à nous ;
   *  - catalogue (/api/cards) : `cards` et `ownedCardIds` ;
   *  - marché : `owned` à côté de la carte d'une enchère ; collection d'un autre joueur : `owned_by_viewer`.
   * (relevé dans LeadOn/Wikimasters-Toolbox, lib/registry.js)
   */
  function ownershipIn(data, url = "") {
    const out = [];
    if (/\/api\/my-collection(?:[/?#]|$)/i.test(String(url))) {
      for (const c of cardsIn(data)) out.push([c.id, true]);
      return out;
    }
    const visit = (node, depth) => {
      if (!node || typeof node !== "object" || depth > 8) return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item, depth + 1);
        return;
      }
      if (Array.isArray(node.ownedCardIds) && Array.isArray(node.cards)) {
        const mine = new Set(node.ownedCardIds.map(String));
        for (const c of node.cards) if (c && c.id) out.push([String(c.id), mine.has(String(c.id))]);
      }
      const flag = typeof node.owned_by_viewer === "boolean" ? node.owned_by_viewer
        : typeof node.owned === "boolean" ? node.owned : null;
      if (flag !== null && node.card && node.card.id) out.push([String(node.card.id), flag]);
      for (const value of Object.values(node)) if (value && typeof value === "object") visit(value, depth + 1);
    };
    visit(data, 0);
    return out;
  }

  /**
   * Les échanges d'une réponse du site (/api/trades, relevé du bot le 22/11) : chaque échange a un `initiator` qui
   * propose à un `recipient`, des WB de chaque côté et des `items` (un exemplaire, `offered_by` = qui le donne).
   * -> [{ id, sides: [{ name, wb, items: [{ id, title, rarity, shiny }] }, { … }] }] ; côté 0 = l'initiateur.
   */
  function tradesIn(data) {
    const out = [];
    const visit = (node, depth) => {
      if (!node || typeof node !== "object" || depth > 6) return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item, depth + 1);
        return;
      }
      if (Array.isArray(node.items) && ("initiator_id" in node || "recipient_id" in node)) {
        const who = (user, fallback) => String((user && (user.username || user.display_name)) || fallback);
        const sides = [
          { name: who(node.initiator, "Initiateur"), wb: Number(node.initiator_wikibidous) || 0, items: [] },
          { name: who(node.recipient, "Destinataire"), wb: Number(node.recipient_wikibidous) || 0, items: [] },
        ];
        for (const item of node.items) {
          const c = item && card(item.card, item.snapshot_rarity, item.is_shiny || (item.card && item.card.is_shiny));
          const side = item && (item.offered_by === node.initiator_id ? 0 : item.offered_by === node.recipient_id ? 1 : -1);
          if (c && side >= 0) sides[side].items.push(c);
        }
        if (node.id) out.push({ id: String(node.id), sides });
        return;
      }
      for (const value of Object.values(node)) visit(value, depth + 1);
    };
    visit(data, 0);
    return out;
  }

  /**
   * Bilan d'un échange : ce que chaque côté donne (cartes au prix moyen + WB). `priceOf(item)` -> nombre, ou null si
   * la carte n'a pas de prix (shiny, aucune vente…). -> [{ name, cards, wb, total, missing }, …] puis `gain` : ce que
   * l'initiateur reçoit de plus qu'il ne donne (négatif : il perd).
   */
  function tradeBalance(trade, priceOf) {
    const sides = trade.sides.map((side) => {
      let cards = 0;
      let missing = 0;
      for (const item of side.items) {
        const price = priceOf(item);
        if (Number.isFinite(price)) cards += price;
        else missing += 1;
      }
      return { name: side.name, cards, wb: side.wb, total: cards + side.wb, missing };
    });
    return { sides, gain: sides[1].total - sides[0].total };
  }

  /**
   * Journal des paquets ouverts, gardé dans chrome.storage.local sous une forme compacte pour tenir des dizaines de
   * milliers de cartes : chaque titre n'est écrit qu'une fois (titles), une carte tirée est un petit tableau.
   * { titles: { "<id>": "Napoléon" }, packs: [{ at, auto, cards: [[id, rarity, shiny (0|1), price (null tant
   *   qu'inconnu)]] }] } ; packs du plus ancien au plus récent, auto = ouvert par l'automatisation (sinon à la main).
   */
  const emptyPullLog = () => ({ titles: {}, packs: [] });

  /**
   * Ajoute un paquet ({ at, auto, cards: [{ id, title, rarity, shiny, isNew }] }) ; au-delà de max, oublie les plus
   * anciens. isNew : true si on n'avait pas la carte avant le paquet, false si c'est un doublon, absent si on ne savait
   * pas. Une carte du journal : [id, rareté, shiny (0|1), prix (null tant qu'inconnu), nouvelle (1|0|null)].
   */
  function addPull(log, { at, auto, cards }, max) {
    const titles = { ...log.titles };
    for (const c of cards) titles[c.id] = c.title;
    let packs = [...log.packs, { at, auto: Boolean(auto),
      cards: cards.map((c) => [c.id, c.rarity, c.shiny ? 1 : 0, null, c.isNew === true ? 1 : c.isNew === false ? 0 : null]) }];
    if (packs.length > max) {
      packs = packs.slice(-max);
      const kept = new Set(packs.flatMap((pack) => pack.cards.map(([id]) => id)));
      for (const id of Object.keys(titles)) if (!kept.has(id)) delete titles[id]; // titres des cartes oubliées
    }
    return { titles, packs };
  }

  /** Une carte du journal -> { id, title, rarity, shiny, price, isNew } (price : null tant qu'inconnu ; isNew : null si inconnu). */
  const pulledCard = (log, [id, rarity, shiny, price, isNew]) => ({
    id, title: log.titles[id] || id, rarity, shiny: Boolean(shiny), price: Number.isFinite(price) ? price : null,
    isNew: isNew === 1 ? true : isNew === 0 ? false : null,
  });

  /**
   * Fige dans le journal le prix de chaque carte tirée dès que `priceOf(card)` le connaît : le récap garde la valeur
   * au moment de l'ouverture, et une carte chiffrée n'est plus redemandée. Modifie le journal ; -> true si changé.
   */
  function settlePullPrices(log, priceOf) {
    let changed = false;
    for (const pack of log.packs) {
      for (const raw of pack.cards) {
        if (Number.isFinite(raw[3])) continue;
        const price = priceOf(pulledCard(log, raw));
        if (Number.isFinite(price)) {
          raw[3] = price;
          changed = true;
        }
      }
    }
    return changed;
  }

  /** Rareté pour la répartition du récap : tout ce qui commence par L (« L+ », « L✦ »…) compte en L. */
  const recapRarity = (rarity) => {
    const code = String(rarity || "").toUpperCase();
    return code.startsWith("L") ? "L" : code || "?";
  };

  /**
   * Point de départ repris des compteurs d'une autre extension (« WikiMasters - Prix moyen collection », clé
   * wm_pull_stats_v1 du localStorage du site : { counts: { L: 6, UR: 55, … }, updatedAt }). Les cartes que notre
   * journal a déjà notées sont retirées : les deux extensions ont vu les mêmes paquets, elles compteraient deux fois.
   * -> { C: 8951, … } (raretés à 0 omises), ou null si `other` n'est pas lisible.
   */
  function pullBaseline(other, log) {
    if (!other || typeof other.counts !== "object" || !other.counts) return null;
    const counts = {};
    for (const [rarity, n] of Object.entries(other.counts)) {
      const r = recapRarity(rarity);
      counts[r] = (counts[r] || 0) + Math.max(0, Math.floor(Number(n) || 0));
    }
    for (const pack of log.packs) {
      for (const [, rarity] of pack.cards) {
        const r = recapRarity(rarity);
        if (counts[r]) counts[r] -= 1;
      }
    }
    return Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0));
  }

  /**
   * Récap du journal. Le prix figé d'une carte compte d'abord ; sinon `priceOf(card)` -> nombre, ou null (shiny,
   * aucune vente, pas encore lu). `earlier` = cartes comptées avant le journal, par rareté (pullBaseline) : elles
   * entrent dans la répartition, pas dans la valeur (on ne sait pas lesquelles c'étaient).
   * -> { packs, auto, manual, cards, since, earlier (total de `earlier`), byRarity: { C: 3, R: 1, … } (de C à L,
   *      puis les raretés inconnues ; journal + earlier), shiny, value, missing (cartes sans prix), best (les 3 cartes
   *      les plus chères, avec leur price) }
   */
  function pullRecap(log, priceOf, earlier = {}, now = Date.now()) {
    const byRarity = {};
    for (const [rarity, n] of Object.entries(earlier)) byRarity[recapRarity(rarity)] = (byRarity[recapRarity(rarity)] || 0) + n;
    const priced = [];
    let cards = 0;
    let auto = 0;
    let shiny = 0;
    let value = 0;
    let missing = 0;
    for (const pack of log.packs) {
      if (pack.auto) auto += 1;
      for (const raw of pack.cards) {
        const c = pulledCard(log, raw);
        cards += 1;
        if (c.shiny) shiny += 1;
        const rarity = recapRarity(c.rarity);
        byRarity[rarity] = (byRarity[rarity] || 0) + 1;
        const price = c.price ?? priceOf(c);
        if (Number.isFinite(price)) {
          value += price;
          priced.push({ ...c, price });
        } else {
          missing += 1;
        }
      }
    }
    const order = (r) => (rank(r) < 0 ? RARITIES.length : rank(r));
    return {
      packs: log.packs.length,
      auto,
      manual: log.packs.length - auto,
      cards,
      since: log.packs.length ? log.packs[0].at : null,
      earlier: Object.values(earlier).reduce((sum, n) => sum + n, 0),
      byRarity: Object.fromEntries(Object.entries(byRarity).sort(([a], [b]) => order(a) - order(b))),
      shiny,
      value,
      missing,
      best: priced.sort((a, b) => b.price - a.price).slice(0, 3),
      today: pullsOfDay(log, now),
      last: lastPull(log, priceOf),
    };
  }

  /** Paquets du jour (jour local du navigateur, remis à zéro à minuit) : { packs, cards, byRarity } (#24). */
  function pullsOfDay(log, now = Date.now()) {
    const day = new Date(now).toDateString();
    const out = { packs: 0, cards: 0, byRarity: {} };
    for (const pack of log.packs) {
      if (new Date(pack.at).toDateString() !== day) continue;
      out.packs += 1;
      for (const [, rarity] of pack.cards) {
        out.cards += 1;
        out.byRarity[recapRarity(rarity)] = (out.byRarity[recapRarity(rarity)] || 0) + 1;
      }
    }
    return out;
  }

  /** Le dernier paquet ouvert (#23) : { at, auto, cards: [{ …, price }], value, fresh (nouvelles), doubles } ou null. */
  function lastPull(log, priceOf) {
    const pack = log.packs[log.packs.length - 1];
    if (!pack) return null;
    const cards = pack.cards.map((raw) => {
      const c = pulledCard(log, raw);
      return { ...c, price: c.price ?? priceOf(c) };
    });
    return {
      at: pack.at, auto: pack.auto, cards,
      value: cards.reduce((sum, c) => sum + (Number.isFinite(c.price) ? c.price : 0), 0),
      fresh: cards.filter((c) => c.isNew === true).length,
      doubles: cards.filter((c) => c.isNew === false).length,
    };
  }

  /**
   * Budget de lectures du site : au plus `limit` lectures par fenêtre glissante de `windowMs`. `stamps` = dates des
   * lectures récentes (tous onglets confondus). Le site coupe l'historique des prix au-delà de ~90-100 lectures par
   * 10 min (403 automation_limit, ~10 min de blocage) : mieux vaut attendre un peu que d'être bloqué.
   * -> { wait: ms avant la prochaine lecture (0 : tout de suite), stamps: les dates encore dans la fenêtre, triées }
   */
  function readBudget(stamps, now, limit, windowMs) {
    const recent = (Array.isArray(stamps) ? stamps : [])
      .filter((t) => Number.isFinite(t) && t <= now && now - t < windowMs)
      .sort((a, b) => a - b);
    const wait = recent.length < limit ? 0 : recent[recent.length - limit] + windowMs - now;
    return { wait: Math.max(0, wait), stamps: recent };
  }

  /**
   * Cache des prix réparti en PRICE_BUCKETS clés de chrome.storage.local (« prices-v3:0 »…) au lieu d'une seule :
   * une lecture ne réécrit que la part de sa carte, et chaque écriture n'est envoyée aux autres onglets
   * (storage.onChanged, ancienne et nouvelle valeur) que pour cette part. Avec une seule clé de plusieurs Mo, chaque
   * onglet du site recevait tout le cache à chaque seconde de lecture.
   */
  const PRICE_BUCKETS = 32;
  const PRICE_PREFIX = "prices-v3:";
  const PRICE_KEYS = Array.from({ length: PRICE_BUCKETS }, (_, i) => PRICE_PREFIX + i);
  function priceBucket(id) {
    let h = 0;
    for (const ch of String(id)) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
    return h % PRICE_BUCKETS;
  }
  /** Le cache { id: prix } réparti par clé : { « prices-v3:i »: { id: prix } }, toutes les clés présentes (vides comprises). */
  function splitPrices(prices) {
    const out = Object.fromEntries(PRICE_KEYS.map((k) => [k, {}]));
    for (const [id, entry] of Object.entries(prices || {})) out[PRICE_KEYS[priceBucket(id)]][id] = entry;
    return out;
  }
  /**
   * Relais des changements du stockage (src/background.js) : chrome.storage.onChanged envoie l'ancienne et la nouvelle
   * valeur de CHAQUE clé à chaque onglet du site et au panneau, collection de plusieurs Mo comprise. Seul l'arrière-plan
   * l'écoute ; il ne fait suivre que la nouvelle valeur des clés suivies ici (petites), et le nom des autres.
   * -> { changes: { clé: { newValue } }, touched: [toutes les clés changées] }
   */
  const RELAY_KEYS = new Set(["wmPricePause", "wmRoutePause", "wmSlowUntil", "wmLimitLog", "wmPulls", "wmPullBaseline", "wmLabs",
    "shared", "wmShiny", "wmPricesReset", "wmTheme", "wmPanelOff"]);
  function relayChanges(changes) {
    const out = {};
    for (const [key, change] of Object.entries(changes || {})) {
      if (RELAY_KEYS.has(key) || key.startsWith(PRICE_PREFIX)) out[key] = { newValue: change && change.newValue };
    }
    return { changes: out, touched: Object.keys(changes || {}) };
  }

  /**
   * Une part du cache écrite par un autre onglet (`incoming`), fondue dans `prices` (modifié sur place) : chaque prix
   * plus récent que le nôtre est pris, sauf s'il a plus de `keepMs`. -> { taken: nombre de prix pris, stale: la part
   * écrite n'a pas un de nos prix (ou une version plus ancienne) : à réécrire, sinon il serait perdu au rechargement }.
   */
  function mergePriceBucket(prices, bucket, incoming, now, keepMs) {
    let taken = 0;
    for (const [id, entry] of Object.entries(incoming || {})) {
      if (!entry || !(now - entry.at <= keepMs)) continue;
      const mine = prices[id];
      if (mine && mine.at >= entry.at) continue;
      prices[id] = entry;
      taken += 1;
    }
    let stale = false;
    for (const [id, mine] of Object.entries(prices)) {
      if (!mine || priceBucket(id) !== bucket || !(now - mine.at <= keepMs)) continue;
      const theirs = incoming && incoming[id];
      if (!theirs || theirs.at < mine.at) { stale = true; break; }
    }
    return { taken, stale };
  }

  /**
   * Pourquoi le site refuse une requête, d'après son statut et son corps (texte ou JSON) :
   * « verification » (human_verification_required : un humain doit faire la vérification), « automation »
   * (automation_limit : quota dépassé, ~10 min), « rate » (429 : trop vite, voir Retry-After), ou null.
   */
  function siteLimit(status, body) {
    let text = "";
    try {
      text = typeof body === "string" ? body : JSON.stringify(body ?? "");
    } catch (_) {
      text = "";
    }
    if (/human_verification_required/i.test(text)) return "verification";
    if (/automation_limit/i.test(text)) return "automation";
    if (status === 429) return "rate";
    return null;
  }

  /** Lectures de `stamps` faites depuis moins de `ms` avant `now`. */
  const countSince = (stamps, now, ms) => (Array.isArray(stamps) ? stamps : []).filter((t) => t <= now && now - t < ms).length;

  /**
   * Relevé des refus du site, pour connaître ses quotas sans les chercher : chaque refus (`automation_limit`,
   * vérification, 429) est noté avec ce que l'extension avait lu juste avant sur cette route. Les plus récents
   * d'abord, au plus `max`. event : { at, route, limit, status, reads10m, reads1m }.
   */
  const addLimitEvent = (log, event, max = 50) => [event, ...(Array.isArray(log) ? log : [])].slice(0, max);

  // ------------------------------------------------------------------ session et collection (panneau)
  const decodeBase64Url = (text) => {
    const b64 = String(text).replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
  };
  const jwtClaims = (token) => {
    try {
      return JSON.parse(decodeBase64Url(String(token).split(".")[1]));
    } catch (_) {
      return {};
    }
  };

  /**
   * Session Supabase du joueur, lue dans les cookies du site (@supabase/ssr écrit `sb-<ref>-auth-token`, préfixé
   * « base64- », parfois découpé en morceaux `.0`, `.1`…). -> { token, userId, expiresAt (ms) } ou null.
   */
  function sessionFromCookies(cookies, name) {
    let single = null;
    const chunks = [];
    for (const entry of String(cookies || "").split(";")) {
      const i = entry.indexOf("=");
      if (i < 0) continue;
      const key = entry.slice(0, i).trim();
      const value = entry.slice(i + 1).trim();
      if (key === name) single = value;
      else if (key.startsWith(`${name}.`) && Number.isInteger(Number(key.slice(name.length + 1)))) {
        chunks.push([Number(key.slice(name.length + 1)), value]);
      }
    }
    const parse = (raw) => {
      try {
        let text = decodeURIComponent(raw);
        if (text.startsWith("base64-")) text = decodeBase64Url(text.slice(7));
        const session = JSON.parse(text);
        const claims = jwtClaims(session.access_token);
        const userId = (session.user && session.user.id) || claims.sub;
        if (!session.access_token || !userId) return null;
        return { token: session.access_token, userId, expiresAt: (session.expires_at || claims.exp || 0) * 1000 };
      } catch (_) {
        return null;
      }
    };
    const joined = chunks.length ? chunks.sort((a, b) => a[0] - b[0]).map((c) => c[1]).join("") : null;
    return [joined, single].filter(Boolean).map(parse).filter(Boolean).sort((a, b) => b.expiresAt - a.expiresAt)[0] || null;
  }

  /**
   * Bilan de la collection pour le panneau (#18, #22). rows : [[exemplaire, carte, rareté, nombre, favori, shiny]],
   * titles : { carte: titre }, priceOf(carte, rareté) -> { avg, sure } ou null. Un shiny n'a pas de prix propre : il
   * compte sans valeur. Doublons : pour chaque carte, l'exemplaire le plus rare est gardé, les autres sont en trop.
   */
  function collectionSummary(rows, titles, priceOf) {
    const byRarity = {};
    const byCard = new Map();
    let copies = 0;
    let value = 0;
    let unsure = 0;
    let unpriced = 0;
    for (const [, cardId, rarity, count, starred, shiny] of rows) {
      const n = Math.max(1, Number(count) || 1);
      const p = shiny ? null : priceOf(cardId, rarity);
      const r = (byRarity[rarity] ||= { copies: 0, value: 0, unpriced: 0 });
      r.copies += n;
      copies += n;
      if (p) {
        r.value += p.avg * n;
        value += p.avg * n;
        if (!p.sure) unsure += n;
      } else {
        r.unpriced += n;
        unpriced += n;
      }
      const card = byCard.get(cardId) || byCard.set(cardId, []).get(cardId);
      for (let i = 0; i < n; i++) card.push({ rarity, starred: Boolean(starred), shiny: Boolean(shiny), price: p });
    }
    const title = (id) => (titles && titles[id]) || id;
    const top = [...byCard].flatMap(([id, list]) => list.filter((c) => c.price).map((c) => ({ id, title: title(id), rarity: c.rarity, price: c.price.avg, sure: c.price.sure })))
      .sort((a, b) => b.price - a.price)
      .filter((c, i, all) => all.findIndex((o) => o.id === c.id && o.rarity === c.rarity) === i)
      .slice(0, 15);
    const duplicates = [];
    for (const [id, list] of byCard) {
      if (list.length < 2) continue;
      const sorted = [...list].sort((a, b) => rank(b.rarity) - rank(a.rarity) || Number(a.shiny) - Number(b.shiny));
      const extra = sorted.slice(1);
      duplicates.push({
        id, title: title(id), copies: list.length, kept: sorted[0].rarity,
        extra: extra.map((c) => c.rarity + (c.shiny ? "✦" : "")).join(", "),
        locked: extra.filter((c) => c.starred).length,
        value: extra.reduce((sum, c) => sum + (c.price ? c.price.avg : 0), 0),
      });
    }
    duplicates.sort((a, b) => b.value - a.value || b.copies - a.copies);
    const order = Object.keys(byRarity).sort((a, b) => rank(b) - rank(a));
    return { copies, distinct: byCard.size, value, unsure, unpriced, byRarity: order.map((r) => ({ rarity: r, ...byRarity[r] })), top, duplicates };
  }

  /**
   * Filtres de la collection (#19). rows : [[exemplaire, carte, rareté, nombre, favori, shiny, image]] (image : 0 sans
   * image ou masquée, 1 image, 2 GIF, undefined inconnu) ; priceInfo(carte, rareté) -> { state: "price" | "never" |
   * "unknown", avg?, sure? }. criteria : { duplicates, noImage, gif, rarities: [], text, price: "all" | "never" |
   * "range", min, max, sort: "value-desc" | "value-asc" | "rarity", tags: [ids d'étiquettes, toutes exigées] (#63),
   * untagged (sans aucune étiquette), notMine (cartes que je n'ai pas, collection d'un ami : #51), wished (dans ma liste
   * de souhaits) }. Une ligne par carte et par rareté ; une ligne passe le filtre d'étiquettes si ses exemplaires, à eux
   * tous, portent toutes les étiquettes demandées. tagsOf(exemplaire) -> [ids], isMine(carte) -> true | false |
   * undefined, isWished(carte) -> bool.
   * -> { count, items: [{ id, title, rarity, copies, shiny, starred, image, price, sure, state, variants, sellCopy }] }
   * (300 premières). variants : tous les exemplaires de la carte, par rareté ([{ rarity, copies, starred, shiny }], du
   * plus rare au plus commun) ; sellCopy : un exemplaire de cette ligne qu'on peut mettre en vente (ni favori ni
   * shiny), seulement quand la carte a au moins deux exemplaires, ou null.
   */
  /**
   * Conseil pour une ligne de ma collection (#37), à titre indicatif : aucune action. row : { copies (de la carte dans
   * cette rareté), total (toutes raretés), best (c'est la plus haute rareté possédée), free (un exemplaire ni favori ni
   * shiny) }, info : { state, avg, sure }, rules : { sellMin, discardMax } (WB). -> { action: "keep" | "sell" |
   * "trade" | "discard" | "unknown", why }.
   */
  function advise(row, info, rules = {}) {
    const sellMin = Number.isFinite(Number(rules.sellMin)) ? Number(rules.sellMin) : 100;
    const discardMax = Number.isFinite(Number(rules.discardMax)) ? Number(rules.discardMax) : 2;
    const say = (action, why) => ({ action, why });
    if (!row.free) return say("keep", "favori ou shiny");
    if (row.total < 2) return say("keep", "seul exemplaire");
    if (row.best && row.copies < 2) return say("keep", "ta plus haute rareté");
    if (info.state === "unknown") return say("unknown", "prix pas encore lu");
    if (info.state === "never") {
      return ["C", "PC", "R"].includes(row.rarity) ? say("discard", "en trop, jamais vendue") : say("trade", "en trop, jamais vendue");
    }
    if (info.avg >= sellMin) return say("sell", `en trop, ${info.sure ? "" : "≈ "}${wb(info.avg)} WB`);
    if (info.avg <= discardMax) return say("discard", `en trop, ${wb(info.avg)} WB`);
    return say("trade", "en trop, trop peu chère pour la vendre");
  }

  /** Trafic d'un article (#34). items : [{ timestamp "AAAAMMJJ00", views }] (jours sans vue absents) ; now : date. Moyenne
   * par jour des 7 derniers jours complets (recent) et des 28 d'avant (base) : { recent, base, ratio }. */
  function viewTrend(items, now = Date.now()) {
    const today = Math.floor(now / 86400e3);
    let recent = 0;
    let base = 0;
    for (const item of items || []) {
      const t = String(item.timestamp);
      const age = today - Math.floor(Date.UTC(Number(t.slice(0, 4)), Number(t.slice(4, 6)) - 1, Number(t.slice(6, 8))) / 86400e3);
      if (age >= 1 && age <= 7) recent += Number(item.views) || 0;
      else if (age >= 8 && age <= 35) base += Number(item.views) || 0;
    }
    recent = Math.round(recent / 7);
    base = Math.round(base / 28);
    return { recent, base, ratio: Math.round((recent / Math.max(base, 1)) * 10) / 10 };
  }

  /** Cartes qui montent : au moins 50 vues par jour et 1,5 fois leur habitude, les plus fortes hausses d'abord. */
  const risingCards = (cards, max = 20) => cards.filter((c) => c.trend && c.trend.recent >= 50 && c.trend.ratio >= 1.5)
    .sort((a, b) => b.trend.ratio - a.trend.ratio).slice(0, max);

  // ------------------------------------------------------------------ échanges (#38) : profil d'intérêt, offre équilibrée
  const INTEREST = "WM1:"; // suivi des identifiants des cartes recherchées, séparés par des virgules
  const encodeInterest = (ids) => INTEREST + [...new Set(ids)].slice(0, 1000).join(",");
  /** Code collé par le joueur -> identifiants, ou null si ce n'en est pas un. */
  function decodeInterest(text) {
    const code = String(text || "").trim();
    if (!code.startsWith(INTEREST)) return null;
    return code.slice(INTEREST.length).split(",").filter((id) => /^[\w-]{1,64}$/.test(id)).slice(0, 1000);
  }

  /**
   * Offre à peu près équilibrée. want : ses cartes que je cherche ; spare : mes exemplaires qu'il peut vouloir
   * ({ id, title, rarity, price, wanted (dans son profil) }, une ligne par exemplaire proposable). Je demande ses plus
   * chères (max cartes au plus), puis je donne d'abord ce qu'il cherche, de la plus chère à la moins chère, sans dépasser
   * le total de plus de 10 %. Si mes cartes ne suffisent pas, j'en demande moins. -> { get, give, getTotal, giveTotal }
   */
  function balancedOffer(want, spare, max = 5) {
    const sum = (list) => list.reduce((n, c) => n + c.price, 0);
    const mine = [...spare].sort((a, b) => Number(Boolean(b.wanted)) - Number(Boolean(a.wanted)) || b.price - a.price);
    const match = (target) => {
      const give = [];
      for (const c of mine) {
        if (give.length >= max * 2 || sum(give) >= target * 0.9) break;
        if (sum(give) + c.price <= target * 1.1) give.push(c);
      }
      return give;
    };
    let get = [...want].sort((a, b) => b.price - a.price).slice(0, max);
    // De la demande la plus large à une seule carte : la première que mes cartes couvrent à 90 %.
    while (get.length) {
      for (let start = 0; start + get.length <= want.length && start < 50; start++) {
        const ask = [...want].sort((a, b) => b.price - a.price).slice(start, start + get.length);
        const give = match(sum(ask));
        if (sum(give) >= sum(ask) * 0.9) return { get: ask, give, getTotal: sum(ask), giveTotal: sum(give) };
      }
      get = get.slice(0, -1);
    }
    return { get: [], give: [], getTotal: 0, giveTotal: 0 };
  }

  /** Jours du bilan (dealSummary().days) regroupés : unit "day" | "week" (lundi) | "month", les plus récents d'abord. */
  function groupDays(days, unit) {
    const start = (at) => {
      const d = new Date(at);
      d.setHours(0, 0, 0, 0);
      if (unit === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      if (unit === "month") d.setDate(1);
      return d.getTime();
    };
    const out = new Map();
    for (const day of days) {
      const at = start(day.at);
      const row = out.get(at) || out.set(at, { at, bought: 0, spent: 0, sold: 0, earned: 0, unsold: 0 }).get(at);
      for (const key of ["bought", "spent", "sold", "earned", "unsold"]) row[key] += day[key];
    }
    return [...out.values()].sort((a, b) => b.at - a.at);
  }

  /**
   * Profit carte par carte d'après le bilan (#32). Une vente est rapprochée du plus ancien achat antérieur de la même
   * carte dans la même rareté. -> { realized: [{ title, rarity, paid, got, profit, at }] (reventes, les plus récentes
   * d'abord), total, held: [{ title, rarity, cardId, paid, at }] (achats pas revendus) }.
   */
  function dealProfit(book) {
    const entries = Object.values((book && book.seen) || {}).filter(([, , amount]) => amount > 0).sort((a, b) => a[1] - b[1]);
    const stock = new Map();
    const realized = [];
    for (const [sale, at, amount, title, rarity, cardId] of entries) {
      const key = `${title}|${rarity}`;
      const list = stock.get(key) || stock.set(key, []).get(key);
      if (!sale) list.push({ title, rarity, cardId: cardId || "", paid: amount, at });
      else if (list.length) {
        const { paid } = list.shift();
        realized.push({ title, rarity, paid, got: amount, profit: amount - paid, at });
      }
    }
    return { realized: realized.reverse(), total: realized.reduce((n, r) => n + r.profit, 0),
      held: [...stock.values()].flat().sort((a, b) => b.at - a.at) };
  }

  /**
   * Sniper : enchères lues sur le marché ([auctionsIn() + { id, seller, bidder }]) dont la mise minimum est sous la cote
   * d'au moins minPct %, la plus forte remise d'abord. Prix fiables seulement, jamais un shiny, ni mes ventes, ni une
   * enchère finie dans moins de 30 s. priceInfo(carte, rareté) -> { state, avg, sure }.
   * -> { deals: [{ id, cardId, title, rarity, bid, price, pct, endAt, leading }], unknown: [cartes sans prix lu] }
   */
  function sniperDeals(list, priceInfo, me = "", minPct = 0, now = Date.now()) {
    const deals = [];
    const unknown = new Set();
    for (const a of list) {
      if (a.shiny || (me && a.seller === me) || !(a.endAt - now > 30e3)) continue;
      const info = priceInfo(a.cardId, a.rarity) || { state: "unknown" };
      if (info.state === "unknown") { unknown.add(a.cardId); continue; }
      const bid = minBid(a);
      if (info.state !== "price" || !info.sure || !(bid > 0) || bid >= info.avg) continue;
      const pct = Math.round((1 - bid / info.avg) * 100);
      if (pct >= minPct) deals.push({ id: a.id, cardId: a.cardId, title: a.title, rarity: a.rarity, bid, price: info.avg, pct, endAt: a.endAt,
        leading: Boolean(me) && a.bidder === me });
    }
    return { deals: deals.sort((a, b) => b.pct - a.pct), unknown: [...unknown] };
  }

  /**
   * Règle de l'enchère automatique (fonction avancée autoBid), stockage wmBidRule, nettoyée : { on, rarities (vide :
   * toutes), minPct (remise minimum sous la cote, 5 à 90), maxBid (plafond d'une mise, WB, obligatoire), maxOpen (mises
   * en cours au plus, 1 à 20), keep (WB jamais dépensés), minLeftMin (minutes restantes au moins, 1 à 60) }.
   */
  function cleanBidRule(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    const int = (v, min, max, fallback) => {
      const n = Math.round(Number(v));
      return v !== null && v !== "" && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
    };
    return {
      on: r.on === true,
      rarities: [...new Set((Array.isArray(r.rarities) ? r.rarities : []).map((x) => String(x).toUpperCase()).filter((x) => rank(x) >= 0))],
      minPct: int(r.minPct, 5, 90, 30),
      maxBid: int(r.maxBid, 1, 1e7, null),
      maxOpen: int(r.maxOpen, 1, 20, 3),
      keep: int(r.keep, 0, 1e9, 0),
      minLeftMin: int(r.minLeftMin, 1, 60, 2),
    };
  }

  /**
   * L'enchère sur laquelle miser maintenant, d'après la règle (cleanBidRule) : sur les enchères lues au marché (comme le
   * Sniper : auctionsIn() + { id, seller, bidder }), la plus forte remise sous la cote fiable, à la mise minimum du site.
   * Jamais un shiny (pas de cote), ni mes ventes, ni une enchère où je suis en tête, ni une enchère essayée depuis moins
   * de `retryMs` (tried : { enchère: date }). Rien si j'ai déjà `maxOpen` mises en cours, ou si la mise dépasse le
   * plafond ou le solde moins la réserve. mine : { bidding: [{ id }], balance } (myMarketIn + solde lu) ; me : mon id.
   * -> { pick: { id, cardId, title, rarity, amount, price, pct, endAt } | null, reason, unknown: [cartes sans prix] }
   */
  function autoBidPick(list, priceInfo, rule, mine, me, tried = {}, now = Date.now(), retryMs = 10 * 60e3) {
    const r = cleanBidRule(rule);
    if (!r.on) return { pick: null, reason: "règle arrêtée", unknown: [] };
    if (!r.maxBid) return { pick: null, reason: "plafond de mise manquant", unknown: [] };
    if (!me) return { pick: null, reason: "compte inconnu (connecte-toi au site)", unknown: [] };
    const balance = mine && Number.isFinite(mine.balance) ? mine.balance : null;
    if (balance === null) return { pick: null, reason: "solde illisible", unknown: [] };
    const bidding = new Set(((mine && mine.bidding) || []).map((a) => a.id));
    const budget = Math.min(r.maxBid, balance - r.keep);
    const unknown = new Set();
    let best = null;
    for (const a of list || []) {
      if (!a || !a.id || a.shiny || a.seller === me || a.bidder === me) continue;
      if (r.rarities.length && !r.rarities.includes(a.rarity)) continue;
      if (!(a.endAt - now > r.minLeftMin * 60e3)) continue;
      if (now - (Number(tried[a.id]) || 0) < retryMs) continue;
      if (!bidding.has(a.id) && bidding.size >= r.maxOpen) continue; // relancer une mise dépassée reste permis
      const info = priceInfo(a.cardId, a.rarity) || { state: "unknown" };
      if (info.state === "unknown") { unknown.add(a.cardId); continue; }
      if (info.state !== "price" || !info.sure || !(info.avg > 0)) continue;
      const amount = minBid(a);
      if (!(amount > 0) || amount > budget) continue;
      const pct = Math.round((1 - amount / info.avg) * 100);
      if (pct < r.minPct) continue;
      if (!best || pct > best.pct || (pct === best.pct && a.endAt < best.endAt)) {
        best = { id: a.id, cardId: a.cardId, title: a.title, rarity: a.rarity, amount, price: info.avg, pct, endAt: a.endAt };
      }
    }
    const reason = best ? "" : bidding.size >= r.maxOpen ? `déjà ${bidding.size} mise(s) en cours` : budget < 1 ? "solde trop bas" : "rien sous la cote avec cette remise";
    return { pick: best, reason, unknown: [...unknown] };
  }

  /**
   * Réponse du site à une mise (POST /api/marketplace/{id}/bid). Réussie : { current_bid, bidder_balance }. Refus :
   * { error, min? } (min : la mise minimum du moment), vérification humaine, limite. -> { kind: "ok" | "low" | "verify" |
   * "limit" | "refused" | "unclear", amount?, balance?, min?, message }. « unclear » : erreur serveur, la mise a peut-être eu lieu.
   */
  function bidOutcome(status, body) {
    const data = body && typeof body === "object" ? body : {};
    const message = String(data.error || data.message || (typeof body === "string" ? body.slice(0, 200) : "") || `HTTP ${status}`);
    if (status >= 200 && status < 300 && !data.error) {
      return { kind: "ok", amount: Number(data.current_bid) || null, balance: Number.isFinite(Number(data.bidder_balance)) ? Number(data.bidder_balance) : null, message: "" };
    }
    const limit = siteLimit(status, body);
    if (limit === "verification") return { kind: "verify", message: "le site demande une vérification humaine" };
    if (limit) return { kind: "limit", message: limit === "rate" ? "trop de requêtes (429)" : "limite d'automatisation du site" };
    if (Number(data.min) > 0) return { kind: "low", min: Number(data.min), message };
    if (status >= 500 || !status) return { kind: "unclear", message };
    return { kind: "refused", message };
  }

  function filterCollection(rows, titles, priceInfo, criteria = {}, tagsOf = () => [], isMine = () => undefined, isWished = () => false) {
    const groups = new Map();
    const perCard = new Map();
    const variants = new Map();
    for (const [copy, id, rarity, count, starred, shiny, image] of rows) {
      const n = Math.max(1, Number(count) || 1);
      perCard.set(id, (perCard.get(id) || 0) + n);
      const vkey = `${rarity}|${shiny ? 1 : 0}`;
      const byCard = variants.get(id) || variants.set(id, new Map()).get(id);
      const v = byCard.get(vkey) || byCard.set(vkey, { rarity, copies: 0, starred: 0, shiny: Boolean(shiny) }).get(vkey);
      v.copies += n;
      if (starred) v.starred += n;
      const key = `${id}|${rarity}`;
      const g = groups.get(key) || groups.set(key, { id, title: (titles && titles[id]) || id, rarity, copies: 0, shiny: false, starred: 0, image, tags: new Set(), untagged: false, sellCopy: null }).get(key);
      g.copies += n;
      if (shiny) g.shiny = true;
      if (starred) g.starred += n;
      else if (!shiny && !g.sellCopy) g.sellCopy = String(copy);
      const tags = tagsOf(copy) || [];
      if (!tags.length) g.untagged = true;
      for (const t of tags) g.tags.add(String(t));
    }
    const plain = (s) => String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    // « mot » : exigé ; « -mot » : exclu.
    const typed = plain(criteria.text || "").split(/\s+/).filter(Boolean);
    const words = typed.filter((w) => !w.startsWith("-"));
    const banned = typed.filter((w) => w.startsWith("-") && w.length > 1).map((w) => w.slice(1));
    const rarities = new Set(criteria.rarities || []);
    const wantedTags = (Array.isArray(criteria.tags) ? criteria.tags : []).map(String);
    const min = Number.isFinite(Number(criteria.min)) && criteria.min !== "" ? Number(criteria.min) : -Infinity;
    const max = Number.isFinite(Number(criteria.max)) && criteria.max !== "" ? Number(criteria.max) : Infinity;
    const out = [];
    for (const g of groups.values()) {
      if (criteria.duplicates && perCard.get(g.id) < 2) continue;
      if (criteria.noImage && g.image !== 0) continue;
      if (criteria.gif && g.image !== 2) continue;
      if (rarities.size && !rarities.has(g.rarity)) continue;
      if (words.length && !words.every((w) => plain(g.title).includes(w))) continue;
      if (banned.some((w) => plain(g.title).includes(w))) continue;
      // fav : "only" (au moins un exemplaire en favori) ou "no" (au moins un qui ne l'est pas).
      if (criteria.fav === "only" && !g.starred) continue;
      if (criteria.fav === "no" && g.starred >= g.copies) continue;
      if (wantedTags.some((t) => !g.tags.has(t))) continue;
      if (criteria.untagged && g.tags.size) continue;
      if (criteria.notMine && isMine(g.id) !== false) continue;
      if (criteria.wished && !isWished(g.id)) continue;
      const info = g.shiny ? { state: "unknown" } : priceInfo(g.id, g.rarity) || { state: "unknown" };
      if (criteria.price === "never" && info.state !== "never") continue;
      if (criteria.price === "range" && !(info.state === "price" && info.avg >= Math.min(min, max) && info.avg <= Math.max(min, max))) continue;
      const { tags, untagged, sellCopy, ...rest } = g;
      const list = [...variants.get(g.id).values()].sort((a, b) => rank(b.rarity) - rank(a.rarity) || Number(a.shiny) - Number(b.shiny));
      // Conseil : criteria.adviceRules (ma collection seulement) ; criteria.advice ne garde que ce conseil.
      const advice = criteria.adviceRules ? advise({ rarity: g.rarity, copies: g.copies, total: perCard.get(g.id), best: list[0].rarity === g.rarity,
        free: Boolean(sellCopy) }, priceInfo(g.id, g.rarity) || { state: "unknown" }, criteria.adviceRules) : null;
      if (criteria.advice && (!advice || advice.action !== criteria.advice)) continue;
      out.push({ ...rest, state: info.state, price: info.state === "price" ? info.avg : null, sure: Boolean(info.sure), variants: list,
        sellCopy, ...(advice ? { advice } : {}) });
    }
    const value = (x) => (x.price === null ? null : x.price);
    if (criteria.sort === "rarity") out.sort((a, b) => rank(b.rarity) - rank(a.rarity) || a.title.localeCompare(b.title));
    else {
      const sign = criteria.sort === "value-asc" ? 1 : -1;
      out.sort((a, b) => (value(a) === null) - (value(b) === null) || sign * ((value(a) || 0) - (value(b) || 0)) || rank(b.rarity) - rank(a.rarity));
    }
    // Cartes affichées : criteria.limit (300 par défaut, 0 : toutes).
    const limit = criteria.limit === 0 ? out.length : Number(criteria.limit) > 0 ? Number(criteria.limit) : 300;
    return { count: out.length, items: out.slice(0, limit) };
  }

  /**
   * Liste de souhaits chiffrée (#21). wishes : [{ id, title }] ; quotesOf(id) -> { RARETÉ: { avg, count, … } } ou null
   * (pas encore lu) ; owned(id) -> true | false | undefined. Le coût d'une carte est son prix le plus bas connu, toutes
   * raretés (on la veut, pas une rareté précise). -> { items: [{ id, title, cheapest: { rarity, avg } | null, state,
   * prices: [[rareté, avg]], owned }], total, priced, unknown, never }
   */
  function wishlistSummary(wishes, quotesOf, owned = () => undefined) {
    const items = wishes.map(({ id, title }) => {
      const q = quotesOf(id);
      const list = q ? Object.entries(q).sort(([a], [b]) => rank(a) - rank(b)).map(([r, v]) => [r, v.avg]) : [];
      const cheapest = list.length ? list.reduce((best, [r, avg]) => (!best || avg < best.avg ? { rarity: r, avg } : best), null) : null;
      return { id, title, cheapest, prices: list, state: !q ? "unknown" : cheapest ? "price" : "never", owned: owned(id) };
    });
    items.sort((a, b) => (a.cheapest === null) - (b.cheapest === null) || (b.cheapest ? b.cheapest.avg : 0) - (a.cheapest ? a.cheapest.avg : 0));
    const priced = items.filter((i) => i.cheapest);
    return {
      items, total: priced.reduce((sum, i) => sum + i.cheapest.avg, 0), priced: priced.length,
      unknown: items.filter((i) => i.state === "unknown").length, never: items.filter((i) => i.state === "never").length,
    };
  }

  /**
   * Enchères du marché d'une réponse du site (`auctions[]` : carte, rareté de l'exemplaire, shiny, mise actuelle, mise
   * de départ, fin). -> [{ cardId, rarity, shiny, current, base, endAt (ms) }]
   */
  function auctionsIn(data) {
    const list = data && Array.isArray(data.auctions) ? data.auctions : [];
    return list.filter((a) => a && a.card && a.card.id).map((a) => ({
      cardId: String(a.card.id),
      title: String(a.card.wikipedia_title || a.card.title || a.card.id),
      rarity: String(a.snapshot_rarity || a.card.rarity || "").toUpperCase(),
      shiny: Boolean(a.is_shiny),
      current: Number(a.current_bid) || 0,
      base: Number(a.base_amount) || 0,
      endAt: Date.parse(a.end_at) || null,
    }));
  }

  /**
   * Page d'une enchère (#48, #49) : detail = réponse de /api/marketplace/{id} ({ auction }) ; search = enchères du
   * marché trouvées par le titre ; mine = myMarketIn. -> null si la réponse ne dit pas la carte, sinon
   * { current (l'enchère ouverte : { id, cardId, title, rarity, shiny, current, base, endAt, next (mise minimum),
   *   position }), others: [mêmes champs, ventes en cours de la carte, fin la plus proche d'abord],
   *   bids: [mes autres mises sur la carte], selling: [mes ventes de la carte] }.
   * position : "mine" (ma vente), "lead", "out" (dépassé) ou "".
   */
  function auctionPage(detail, search, mine, now = Date.now()) {
    const raw = detail && detail.auction;
    const read = (a) => {
      const [x] = auctionsIn({ auctions: [a] });
      if (!x) return null;
      const id = String(a.id || "");
      const bid = (mine.bidding || []).find((b) => b.id === id);
      const position = (mine.selling || []).some((s) => s.id === id) ? "mine" : bid ? (bid.leading ? "lead" : "out") : "";
      return { ...x, id, next: minBid(x), position };
    };
    const current = raw && read(raw);
    if (!current) return null;
    const same = (a) => a.cardId === current.cardId && a.id !== current.id;
    return {
      current,
      others: ((search && search.auctions) || []).map(read).filter((a) => a && same(a) && a.endAt > now).sort((a, b) => a.endAt - b.endAt),
      bids: (mine.bidding || []).filter(same),
      selling: (mine.selling || []).filter((a) => a.cardId === current.cardId),
    };
  }

  /** Mise minimum du site : 10 % au-dessus de la mise actuelle (au moins +1), ou la mise de départ sans enchère. */
  const minBid = (a) => (a.current > 0 ? Math.max(Math.ceil(1.1 * a.current), a.current + 1) : a.base);

  /**
   * Bonne affaire ou surcoté (#16), comme Toolbox : « bonne affaire » si l'enchère finit dans moins de 15 min et que la
   * mise minimum est au moins 25 % sous la cote ; « surcoté » si elle la dépasse d'au moins 50 %. Seulement avec un prix
   * fiable, et jamais pour un shiny (le site ne donne pas leur prix). -> { kind: "deal" | "high", pct } ou null.
   */
  function auctionDeal(a, price, sure, now = Date.now()) {
    if (!a || a.shiny || !sure || !(price > 0)) return null;
    const bid = minBid(a);
    if (!(bid > 0)) return null;
    const pct = Math.round((bid / price - 1) * 100);
    if (a.endAt && a.endAt - now <= 15 * 60e3 && a.endAt > now && bid <= 0.75 * price) return { kind: "deal", pct };
    if (bid >= 1.5 * price) return { kind: "high", pct };
    return null;
  }

  /**
   * Collection d'un autre joueur (#51), une page de /api/profile/{pseudo}/collection : { collection: [{ id, card_id?,
   * count, is_shiny, snapshot_rarity, owned_by_viewer, tags?, card }], tagOptions? }. -> { rows (même forme que la
   * mienne), titles, mine: { carte: true | false } (owned_by_viewer), tags: { exemplaire: [ids] }, tagNames: { id: nom },
   * tagsSeen (le site a donné des étiquettes : tagOptions ou tags sur un exemplaire) }. Une étiquette d'exemplaire est un
   * objet { id, name } ou un identifiant.
   */
  function friendRows(data) {
    const rows = [];
    const titles = {};
    const mine = {};
    const tags = {};
    const tagNames = {};
    let tagsSeen = false;
    for (const t of (data && Array.isArray(data.tagOptions) ? data.tagOptions : [])) {
      tagsSeen = true;
      if (t && t.id) tagNames[String(t.id)] = String(t.name || t.id);
    }
    for (const e of (data && Array.isArray(data.collection) ? data.collection : [])) {
      const c = e && e.card;
      if (!c || !c.id) continue;
      const id = String(c.id);
      const rarity = String(e.snapshot_rarity || c.rarity || "").toUpperCase();
      const image = c.hide_image || !c.image_url ? 0 : /\.gif(?:[?#]|$)/i.test(String(c.image_url)) ? 2 : 1;
      const copy = String(e.id || `${id}|${rarity}`);
      rows.push([copy, id, rarity, Math.max(1, Number(e.count) || 1), e.starred ? 1 : 0, e.is_shiny ? 1 : 0, image]);
      if (c.wikipedia_title) titles[id] = String(c.wikipedia_title);
      if (typeof e.owned_by_viewer === "boolean") mine[id] = e.owned_by_viewer;
      if (Array.isArray(e.tags)) {
        tagsSeen = true;
        const ids = [];
        for (const t of e.tags) {
          const tagId = t && typeof t === "object" ? t.id || t.tag_id : t;
          if (!tagId) continue;
          ids.push(String(tagId));
          const name = t && typeof t === "object" ? t.name || (t.tags && t.tags.name) : "";
          if (name && !tagNames[String(tagId)]) tagNames[String(tagId)] = String(name);
        }
        if (ids.length) tags[copy] = ids;
      }
    }
    return { rows, titles, mine, tags, tagNames, tagsSeen };
  }

  /**
   * Amis qui possèdent les cartes d'une page du catalogue du site (`/api/cards`, champ friendOwners : { carte:
   * [{ username, rarities }] }). Le détail d'une entrée n'est pas documenté : un pseudo seul, ou un objet dont les
   * raretés sont des codes ou des objets { rarity, starred? }. -> { carte: [{ username, rarities: [{ rarity, starred:
   * true | false | null }], starred: true | false | null }] } ; starred null = le site ne dit pas si c'est un favori.
   */
  function friendOwnersIn(data) {
    const out = {};
    const raw = data && data.friendOwners;
    if (!raw || typeof raw !== "object") return out;
    const flag = (o) => (o && typeof o === "object" && typeof o.starred === "boolean" ? o.starred : null);
    for (const [cardId, list] of Object.entries(raw)) {
      if (!Array.isArray(list)) continue;
      const owners = [];
      for (const o of list) {
        const username = typeof o === "string" ? o : o && (o.username || (o.user && o.user.username));
        if (!username) continue;
        const source = o && typeof o === "object" ? (Array.isArray(o.rarities) ? o.rarities : o.rarity ? [o.rarity] : []) : [];
        const rarities = [];
        for (const r of source) {
          const rarity = String((r && typeof r === "object" ? r.rarity || r.snapshot_rarity : r) || "").toUpperCase();
          if (rarity && !rarities.some((x) => x.rarity === rarity)) rarities.push({ rarity, starred: flag(r) });
        }
        owners.push({ username: String(username), rarities, starred: flag(o) });
      }
      if (owners.length) out[String(cardId)] = owners;
    }
    return out;
  }

  /**
   * Qui, parmi mes amis, peut m'échanger une carte souhaitée : un exemplaire qui n'est pas en favori (le site interdit
   * d'échanger un favori). owners : entrées de friendOwnersIn pour cette carte ; rowsOf(pseudo, raretés) -> ses
   * exemplaires de la carte dans sa collection lue (lignes de friendRows), ou null si sa collection n'est pas lue dans
   * ces raretés. La collection lue fait foi ; sinon ce que dit le site.
   * -> [{ username, rarities (raretés échangeables ; toutes celles qu'il a si aucune), status: "free" | "locked" |
   *      "unknown" }] : échangeables d'abord. Un ami dont la collection lue n'a plus la carte est retiré.
   */
  function wishOwners(owners, rowsOf = () => null) {
    const byRank = (list) => [...new Set(list)].sort((a, b) => rank(b) - rank(a));
    const out = [];
    for (const o of owners || []) {
      const rows = rowsOf(o.username, o.rarities.map((r) => r.rarity));
      if (rows) {
        if (!rows.length) continue;
        const free = rows.filter((r) => !r[4]).map((r) => r[2]);
        out.push({ username: o.username, rarities: byRank(free.length ? free : rows.map((r) => r[2])), status: free.length ? "free" : "locked" });
        continue;
      }
      const known = o.rarities.length && o.rarities.every((r) => r.starred !== null);
      const free = known ? o.rarities.filter((r) => !r.starred).map((r) => r.rarity) : [];
      const status = known ? (free.length ? "free" : "locked") : o.starred === null ? "unknown" : o.starred ? "locked" : "free";
      out.push({ username: o.username, rarities: byRank(free.length ? free : o.rarities.map((r) => r.rarity)), status });
    }
    const order = { free: 0, unknown: 1, locked: 2 };
    return out.sort((a, b) => order[a.status] - order[b.status] || a.username.localeCompare(b.username, "fr", { sensitivity: "base" }));
  }

  /**
   * Mes enchères au marché, d'après `/api/marketplace?…&mine=1` : selling (mes ventes), bidding (où je mise), won
   * (gagnées), history (mes ventes terminées), 50 dernières de chaque, et maxConcurrentAuctions. me : mon identifiant,
   * pour savoir si je suis en tête. Seules les ventes et mises encore ouvertes sont gardées dans selling et bidding.
   * -> { selling, bidding, won, history: [{ id, cardId, title, rarity, shiny, price (mise actuelle, ou de départ),
   *      hasBid, final, endAt, status, bidder, seller, leading }], max }
   */
  function myMarketIn(data, me = "", now = Date.now()) {
    const map = (list) => (Array.isArray(list) ? list : []).filter((a) => a && ((a.card && a.card.id) || a.card_id)).map((a) => {
      const c = a.card || {};
      const bid = Number(a.current_bid) || 0;
      return {
        id: String(a.id || ""),
        cardId: String(c.id || a.card_id),
        title: String(c.wikipedia_title || c.title || a.card_id),
        rarity: String(a.snapshot_rarity || c.rarity || "").toUpperCase(),
        shiny: Boolean(a.is_shiny),
        price: Number(a.effective_bid) || bid || Number(a.base_amount) || 0,
        hasBid: bid > 0 || Boolean(a.current_bidder_id),
        final: a.final_price === null || a.final_price === undefined ? null : Number(a.final_price),
        endAt: Date.parse(a.end_at) || null,
        status: String(a.status || ""),
        bidder: String((a.current_bidder && a.current_bidder.username) || ""),
        seller: String((a.seller && a.seller.username) || ""),
        leading: Boolean(me) && a.current_bidder_id === me,
      };
    });
    const open = (a) => (!a.status || a.status === "active") && (!a.endAt || a.endAt > now);
    const d = data || {};
    return {
      selling: map(d.selling).filter(open).sort((a, b) => (a.endAt || Infinity) - (b.endAt || Infinity)),
      bidding: map(d.bidding).filter(open).sort((a, b) => (a.endAt || Infinity) - (b.endAt || Infinity)),
      won: map(d.won), history: map(d.history), max: Number(d.maxConcurrentAuctions) || null,
    };
  }

  /**
   * Cartes d'un paquet ouvert (POST /api/packs/open : { cards: [{ …carte, user_card_id }] }), avec l'exemplaire reçu.
   * -> [{ id, title, rarity, shiny, copy }] ; une carte sans exemplaire est ignorée (on ne pourrait pas la défausser).
   */
  function packCardsIn(data) {
    const out = [];
    for (const raw of data && Array.isArray(data.cards) ? data.cards : []) {
      if (!raw || typeof raw !== "object") continue;
      const c = raw.wikipedia_title ? card(raw, raw.snapshot_rarity || raw.rarity, raw.is_shiny) : raw.card ? card(raw.card, raw.snapshot_rarity, raw.is_shiny) : null;
      const copy = raw.user_card_id || (raw.card && raw.id);
      if (c && copy) out.push({ id: c.id, title: c.title, rarity: c.rarity, shiny: c.shiny, copy: String(copy), ...(c.q !== undefined ? { q: c.q } : {}) });
    }
    return out;
  }

  /**
   * Défausse à l'ouverture d'un paquet, selon les règles du joueur : { rarities: [codes], maxPrice (WB, ou null : pas
   * de limite), duplicatesOnly }. Jamais un shiny. « Doublons seulement » : la carte était déjà dans la collection
   * avant ce paquet (wasOwned(id) === true), ou c'est le deuxième exemplaire de la même carte dans le paquet ; une
   * possession inconnue ne suffit pas. Avec un prix maximum, une carte sans prix connu attend (priceOf -> null).
   * -> { discard: [cartes], wait: [cartes] }
   */
  function discardPicks(cards, rules, wasOwned = () => undefined, priceOf = () => null) {
    const rarities = new Set(((rules && rules.rarities) || []).map((r) => String(r).toUpperCase()));
    const max = rules && Number.isFinite(Number(rules.maxPrice)) && rules.maxPrice !== null && rules.maxPrice !== "" ? Number(rules.maxPrice) : null;
    const inPack = new Set();
    const discard = [];
    const wait = [];
    for (const c of cards || []) {
      const again = inPack.has(c.id);
      inPack.add(c.id);
      if (c.shiny || !rarities.has(String(c.rarity).toUpperCase())) continue;
      if (rules.duplicatesOnly && !(again || wasOwned(c.id) === true)) continue;
      if (max !== null) {
        const price = priceOf(c);
        if (price === null || price === undefined || !Number.isFinite(price)) { wait.push(c); continue; }
        if (price > max) continue;
      }
      discard.push(c);
    }
    return { discard, wait };
  }

  /**
   * Défausse en masse depuis l'onglet Collection, comme la défausse du bot (DISCARD_MAX_VALUE) : les exemplaires des
   * raretés choisies dont la cote est au plus `maxPrice` WB. `rows` : la collection gardée
   * ([exemplaire, carte, rareté, nombre, favori, shiny, image]) ; `cardTags` : exemplaire -> étiquettes ;
   * `priceInfo(carte, rareté)` -> { state: "price" | "never" | "unknown", avg }.
   * Règles : { rarities: [codes], maxPrice (WB, obligatoire), keepOne (garder au moins un exemplaire de chaque carte,
   * le plus rare), neverSold (compter aussi les cartes jamais vendues dans leur rareté), tags (étiquettes qui
   * n'empêchent pas la défausse : [identifiants], ou "all" pour toutes) }.
   * Une shiny compte comme une L (cochée avec L) ; le site n'a pas de prix shiny : celui de la carte ordinaire dans sa
   * rareté. Pour « garder un exemplaire », elle est au-dessus de la L : c'est elle qui reste.
   * Jamais : un favori, un exemplaire qui a une étiquette non autorisée, une ligne de plusieurs exemplaires (on ne
   * sait pas si le site en défausse un ou tous). Prix inconnu : gardé, compté dans `unknown`.
   * -> { picks: [{ copy, id, rarity, shiny, price }], unknown, protected }
   */
  function bulkDiscardPicks(rows, cardTags, rules, priceInfo) {
    const rarities = new Set(((rules && rules.rarities) || []).map((r) => String(r).toUpperCase()));
    const max = rules && rules.maxPrice !== null && rules.maxPrice !== "" && Number.isFinite(Number(rules.maxPrice)) ? Number(rules.maxPrice) : null;
    const out = { picks: [], unknown: 0, protected: 0 };
    if (max === null || !rarities.size) return out;
    const copies = new Map(); // carte -> exemplaires possédés, toutes raretés
    for (const [, cardId, , count] of rows || []) copies.set(cardId, (copies.get(cardId) || 0) + Math.max(1, Number(count) || 1));
    const byCard = new Map();
    const allowed = rules.tags === "all" ? null : new Set(rules.tags || []);
    const tagOk = (copy) => ((cardTags && cardTags[copy]) || []).every((t) => !allowed || allowed.has(t));
    for (const [copy, cardId, rarity, count, starred, shiny] of rows || []) {
      if (!rarities.has(shiny ? "L" : String(rarity).toUpperCase())) continue;
      if (starred || (Number(count) || 1) > 1 || !tagOk(copy)) { out.protected += 1; continue; }
      const info = priceInfo(cardId, rarity) || { state: "unknown" };
      if (info.state === "unknown") { out.unknown += 1; continue; }
      if (info.state === "never" ? !rules.neverSold : !(Number(info.avg) <= max)) continue;
      const pick = { copy: String(copy), id: String(cardId), rarity, shiny: Boolean(shiny), price: info.state === "never" ? null : Number(info.avg) };
      (byCard.get(cardId) || byCard.set(cardId, []).get(cardId)).push(pick);
    }
    for (const [cardId, picks] of byCard) {
      if (rules.keepOne && picks.length >= copies.get(cardId)) {
        const level = (c) => (c.shiny ? RARITIES.length : rank(c.rarity));
        picks.sort((a, b) => level(b) - level(a));
        picks.shift(); // dernier exemplaire de la carte : le plus rare reste
      }
      out.picks.push(...picks);
    }
    return out;
  }

  /**
   * Paquets d'après le profil du site (rpc get_my_profile : packs_remaining, packs_last_regen_at,
   * last_normal_pack_opened_at, is_pro, is_vip) : un paquet toutes les 10 min (3 min pour un compte pro ou VIP),
   * jusqu'à 10 (relevé dans l'extension WikiMasters QoL). -> { remaining, max, full, nextAt (ms) | null } ou null.
   */
  function packState(profile) {
    if (!profile || !Number.isFinite(Number(profile.packs_remaining))) return null;
    const remaining = Number(profile.packs_remaining);
    const max = 10;
    const full = remaining >= max;
    const base = Math.max(Date.parse(profile.packs_last_regen_at) || 0, Date.parse(profile.last_normal_pack_opened_at) || 0);
    const period = (profile.is_pro || profile.is_vip ? 3 : 10) * 60e3;
    // Échéance passée : le site ne recompte qu'à sa prochaine lecture du profil (le panneau affiche « bientôt »).
    return { remaining, max, full, nextAt: full || !base ? null : base + period };
  }

  /**
   * Paquets en stock d'après le profil, avec le calcul du bot : le site ne recompte `packs_remaining` qu'à l'ouverture
   * de sa page des paquets, on ajoute ce qui s'est régénéré depuis `packs_last_regen_at`. -> { stock, cap } ou null.
   */
  function packStock(profile, now = Date.now()) {
    if (!profile || !Number.isFinite(profile.packs_remaining)) return null;
    const cap = profile.pack_cap > 0 ? profile.pack_cap : 10;
    const period = profile.pack_regen_ms > 0 ? profile.pack_regen_ms : (profile.is_pro || profile.is_vip ? 3 : 10) * 60e3;
    const since = Date.parse(profile.packs_last_regen_at);
    const gained = since ? Math.max(0, Math.floor((now - since) / period)) : 0;
    return { stock: Math.min(cap, profile.packs_remaining + gained), cap };
  }

  // ------------------------------------------------------------------ alertes (#35)
  const ENDING_MS = 5 * 60e3;   // « se termine bientôt »
  const SETTLED_MS = 30 * 60e3; // une enchère réglée depuis plus longtemps n'est plus annoncée

  /** market : myMarketIn. seen : { clé: date } des alertes déjà données. -> { alerts: [{ key, title, message, path }],
   * seen } : dépassé (à chaque nouveau prix), fin dans 5 min, gagnée, vendue ou invendue. */
  function auctionAlerts(market, seen = {}, now = Date.now()) {
    const known = Object.fromEntries(Object.entries(seen).filter(([, at]) => now - at < 86400e3));
    const alerts = [];
    const add = (key, a, title, message) => {
      if (known[key]) return;
      known[key] = now;
      alerts.push({ key, title, message: `${a.title} (${a.rarity}) : ${message}`, path: `/marketplace/${a.id}` });
    };
    const soon = (a) => a.endAt && a.endAt > now && a.endAt - now <= ENDING_MS;
    const minutes = (a) => Math.max(1, Math.round((a.endAt - now) / 60e3));
    for (const a of market.bidding || []) {
      if (!a.leading) add(`out:${a.id}:${a.price}`, a, "Enchère dépassée", `${wb(a.price)} WB`);
      if (soon(a)) add(`end:${a.id}`, a, "Enchère bientôt finie", `${minutes(a)} min, ${a.leading ? "tu es en tête" : "tu es dépassé"}`);
    }
    for (const a of market.selling || []) {
      if (soon(a)) add(`end:${a.id}`, a, "Vente bientôt finie", `${minutes(a)} min, ${a.hasBid ? `${wb(a.price)} WB` : "personne n'a misé"}`);
    }
    const recent = (a) => a.id && a.endAt && a.endAt <= now && now - a.endAt < SETTLED_MS;
    for (const a of (market.won || []).filter(recent)) add(`won:${a.id}`, a, "Enchère gagnée", `${wb(a.final ?? a.price)} WB`);
    for (const a of (market.history || []).filter(recent)) {
      if (a.status === "settled_unsold") add(`sold:${a.id}`, a, "Carte invendue", "aucune mise");
      else if (a.final > 0) add(`sold:${a.id}`, a, "Carte vendue", `${wb(a.final)} WB`);
    }
    return { alerts, seen: known };
  }

  /** Début du titre de l'onglet : la mise (sinon la vente) qui finit le plus tôt. "" : rien en cours. */
  function titleStatus(market, now = Date.now()) {
    const open = (list) => (list || []).filter((a) => a.endAt > now).sort((a, b) => a.endAt - b.endAt)[0];
    const bid = open(market && market.bidding);
    const a = bid || open(market && market.selling);
    if (!a) return "";
    const minutes = Math.ceil((a.endAt - now) / 60e3);
    const left = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
    return `⏳ ${left} ${bid ? (bid.leading ? "en tête" : "dépassé") : "vente"}`;
  }

  /** Titre de la page avec ce début (l'ancien est retiré) ; status "" : le titre du site seul. */
  const retitle = (title, status) => {
    const own = String(title).replace(/^⏳ [^|]*\| /, "");
    return status ? `${status} | ${own}` : own;
  };

  /** Notifications « carte souhaitée mise en vente » du site (table notifications) : [{ auctionId, at }]. */
  function wishListings(rows) {
    return (Array.isArray(rows) ? rows : [])
      .map((r) => ({ auctionId: String((r && r.data && r.data.auction_id) || ""), at: String((r && r.created_at) || "") }))
      .filter((r) => /^[\w-]{1,64}$/.test(r.auctionId) && r.at);
  }

  // ------------------------------------------------------------------ bilan des achats et ventes
  // Le site ne garde que les dernières enchères gagnées et mes dernières ventes : on les note au fil des lectures.
  // book : { read, since (date à partir de laquelle rien ne manque ; 0 : tout), seen: { id: [vente (0|1), date,
  // montant (0 : invendue), titre, rareté] } }.
  const DEALS_PAGE = 20; // liste au moins aussi longue sans rien de connu : il a pu en passer d'autres
  const DEALS_MAX = 5000;
  /** market : myMarketIn (won, history). Seules les enchères réglées sont notées. -> le livre à jour. */
  function recordDeals(book, market, now = Date.now()) {
    const seen = { ...((book && book.seen) || {}) };
    let since = (book && book.since) || 0;
    for (const [sale, list] of [[0, market.won || []], [1, market.history || []]]) {
      const done = list.filter((a) => a.id && a.endAt && (a.final > 0 || (sale && a.status === "settled_unsold")));
      const known = done.some((a) => (book && book.seen && book.seen[a.id]));
      if (list.length >= DEALS_PAGE && !known && done.length) since = Math.max(since, Math.min(...done.map((a) => a.endAt)));
      for (const a of done) seen[a.id] = [sale, a.endAt, a.status === "settled_unsold" ? 0 : a.final, a.title, a.rarity, a.cardId];
    }
    const ids = Object.keys(seen);
    if (ids.length > DEALS_MAX) {
      ids.sort((a, b) => seen[b][1] - seen[a][1]);
      since = Math.max(since, seen[ids[DEALS_MAX - 1]][1]);
      for (const id of ids.slice(DEALS_MAX)) delete seen[id];
    }
    return { read: now, since, seen };
  }

  /** Totaux sur la période complète. -> { since, from (plus ancienne comptée), today, week, all, days: [{ at, … }] } où
   * chaque total est { bought, spent, sold, earned, unsold }. */
  function dealSummary(book, now = Date.now()) {
    const zero = () => ({ bought: 0, spent: 0, sold: 0, earned: 0, unsold: 0 });
    const entries = Object.values((book && book.seen) || {}).filter(([, at]) => at >= ((book && book.since) || 0));
    const today = new Date(now).setHours(0, 0, 0, 0);
    const week = new Date(today).setDate(new Date(today).getDate() - 6);
    const out = { since: (book && book.since) || 0, from: entries.length ? Math.min(...entries.map((e) => e[1])) : null,
      today: zero(), week: zero(), all: zero(), days: [] };
    const days = new Map();
    for (const [sale, at, amount] of entries) {
      const day = new Date(at).setHours(0, 0, 0, 0);
      const row = days.get(day) || days.set(day, { at: day, ...zero() }).get(day);
      for (const t of [out.all, row, day >= week && out.week, day >= today && out.today]) {
        if (!t) continue;
        if (!sale) { t.bought += 1; t.spent += amount; }
        else if (amount > 0) { t.sold += 1; t.earned += amount; }
        else t.unsold += 1;
      }
    }
    out.days = [...days.values()].sort((a, b) => b.at - a.at).slice(0, 14);
    return out;
  }

  /** Une mesure par jour de la valeur de la collection (#18) : { "2026-11-24": valeur }, 365 jours au plus. */
  function addDailyValue(history, day, value, max = 365) {
    const next = { ...(history || {}), [day]: Math.round(value) };
    const days = Object.keys(next).sort();
    for (const d of days.slice(0, Math.max(0, days.length - max))) delete next[d];
    return next;
  }

  /** 1250 -> « 1 250 », 12500 -> « 12,5 k » : court, pour un badge. */
  function wb(n) {
    if (!Number.isFinite(n)) return "?";
    if (n >= 10000) return (n / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + " k";
    return Math.round(n).toLocaleString("fr-FR");
  }

  // Fonctions avancées : tout ce qui agit sur le compte à la place du joueur. Toutes visibles dans Réglages, coupées par
  // défaut ; chacune s'active par sa case, après un avertissement accepté (src/panel.js, labWarning). Jusqu'à la 1.1,
  // chacune se débloquait d'abord par un code : « unlocked », encore présent dans le stockage, ne compte plus.
  // wmLabs (chrome.storage.local) : { on: [id] }.
  const LABS = [
    { id: "openPacks", label: "Ouverture auto des paquets",
      detail: "Sur /pulls, l'extension clique sur « Ouvrir un paquet » dès qu'un paquet est disponible (après 5 min sans clic, frappe ni défilement)." },
    { id: "discardOnOpen", label: "Défausse à l'ouverture des paquets",
      detail: "À chaque paquet ouvert, les cartes qui répondent à tes règles (onglet Paquets) sont défaussées tout de suite, contre 1 WB chacune. C'est définitif." },
    { id: "discardPanel", label: "Défausse depuis le panneau",
      detail: "Boutons « Défausser » du dernier paquet (onglet Paquets) et défausse en masse (onglet Collection). Une carte défaussée est perdue." },
    { id: "sellPanel", label: "Mise en vente depuis le panneau",
      detail: "Bouton « Vendre » (onglets Filtres et Enchères) : met une carte (ni favorite ni shiny) aux enchères sur le marché du site." },
    { id: "autoSell", label: "Vente automatique (liste d'attente)",
      detail: "Les cartes de ta liste d'attente (onglet Enchères, Vente) sont mises aux enchères dès qu'un créneau de vente se libère, sans confirmation. Il faut un onglet du site ouvert." },
    { id: "autoBid", label: "Enchère automatique",
      detail: "Selon ta règle (onglet Enchères, Sniper), l'extension mise toute seule, à la mise minimum du site, sur les enchères du marché sous la cote fiable d'au moins la remise choisie, sans confirmation. Plafond par mise et nombre de mises en cours bornés ; jamais un shiny. Il faut un onglet du site ouvert. Une mise est définitive." },
    { id: "claimAchievements", label: "Réclamer les succès",
      detail: "Bouton « Tout réclamer » (onglet Collection) et, en option, réclamation toute seule des récompenses des succès débloqués." },
    { id: "openNext", label: "Ouvrir le paquet suivant depuis le panneau",
      detail: "Bouton « Ouvrir le prochain » (onglet Paquets) : clique pour toi sur « Continuer » puis « Ouvrir un paquet » du site, un paquet par clic." },
  ];
  // Prix partagés : adresse du serveur commun (server/), sans aucun jeton ici. Vide : fonction éteinte.
  const SHARED_URL = "https://wikimastered-share.wikimastered-share.workers.dev";
  const onFirefox = () => typeof navigator !== "undefined" && /Firefox\//.test(navigator.userAgent);
  /**
   * Réglage « shared » du stockage ({ on, token }) -> { url, token } si l'extension reçoit les prix, sinon null.
   * Reçus par défaut ; sur Firefox seulement après un clic (son consentement). Le jeton, facultatif, permet de déposer.
   */
  function sharedConfig(cfg, firefox = onFirefox(), url = SHARED_URL) {
    const on = firefox ? Boolean(cfg && cfg.on === true) : !(cfg && cfg.on === false);
    return url && on ? { url, token: String((cfg && cfg.token) || "").trim() } : null;
  }
  // Cartes demandées au serveur commun depuis moins de SHARED_SEEN_MS, tous onglets et pages confondus : la réponse
  // est déjà dans les prix gardés (relayés à tous les onglets), inutile de la redemander. Chaque page vue redemandait
  // toutes ses cartes de plus de 6 h : la plus grosse part du quota de lectures du serveur.
  const SHARED_SEEN_MS = 2 * 60e3;
  /** seen : { id: [demandée (ms), âge maximal demandé (s)] }. -> { ask : ids à demander, seen : sans les périmées }. */
  function sharedToAsk(seen, ids, maxAge, now = Date.now()) {
    const kept = {};
    for (const [id, entry] of Object.entries(seen || {})) {
      if (Array.isArray(entry) && now - entry[0] < SHARED_SEEN_MS && now >= entry[0]) kept[id] = entry;
    }
    // Déjà demandée avec un âge au moins aussi large : la réponse couvrait celle-ci.
    const ask = (ids || []).filter((id) => !(kept[id] && kept[id][1] >= maxAge));
    return { ask, seen: kept };
  }
  /** -> seen avec ces ids notés comme demandés maintenant. */
  function sharedAsked(seen, ids, maxAge, now = Date.now()) {
    const out = { ...(seen || {}) };
    for (const id of ids || []) out[id] = [now, maxAge];
    return out;
  }
  // Ventes shiny réelles reçues du serveur commun : { since, sales: { "carte|rareté": [[enchère, prix, fin]] } },
  // la plus récente d'abord, 5 au plus.
  /** items : [[enchère, carte, rareté, prix, fin (ms), dépôt]]. -> le livre à jour. */
  function addShiny(book, items) {
    const sales = { ...((book && book.sales) || {}) };
    let since = (book && book.since) || 0;
    for (const [auction, card, rarity, price, endedAt, addedAt] of items || []) {
      since = Math.max(since, Number(addedAt) || 0);
      const key = `${card}|${rarity}`;
      const list = (sales[key] || []).filter((s) => s[0] !== auction);
      sales[key] = [...list, [auction, price, endedAt]].sort((a, b) => b[2] - a[2]).slice(0, 5);
    }
    return { since, sales };
  }
  /** -> { price (dernière vente), at, sales: [{ price, at }] } ou null si aucune vente shiny connue. */
  function shinyQuote(book, cardId, rarity) {
    const list = book && book.sales && book.sales[`${cardId}|${rarity}`];
    if (!list || !list.length) return null;
    return { price: list[0][1], at: list[0][2], sales: list.map(([, price, at]) => ({ price, at })) };
  }

  /** Une fonction avancée ne tourne que cochée. */
  function labOn(labs, id) {
    return Boolean(labs && Array.isArray(labs.on) && labs.on.includes(id));
  }

  // ------------------------------------------------------------------ vente automatique (liste d'attente)
  /**
   * Prochaine vente de la liste d'attente. items : [{ key, cardId, rarity, base (WB, ou null : la cote au moment de la
   * vente) }], dans l'ordre ; rows : la collection (voir filterCollection) ; selling : mes ventes en cours
   * (myMarketIn) ; max : nombre de ventes que le site permet ; priceInfo comme filterCollection.
   * Mêmes règles que le bouton « Vendre » : ni favori ni shiny. Le dernier exemplaire ne part que si l'entrée le dit
   * (last : ajoutée alors qu'il n'y en avait qu'un, après confirmation). Une carte déjà en vente dans
   * cette rareté attend la fin de la première. Une entrée qui ne peut pas partir est passée, avec sa raison.
   * -> { pick: { key, copy, base } | null, notes: { [key]: raison } }
   */
  function sellPlan(items, rows, selling, max, priceInfo) {
    const notes = {};
    if (!max || selling.length >= max) return { pick: null, notes };
    const onSale = new Set(selling.map((a) => `${a.cardId}|${a.rarity}`));
    for (const item of items) {
      const mine = rows.filter((r) => r[1] === item.cardId);
      const total = mine.reduce((n, r) => n + (Math.max(1, Number(r[3]) || 1)), 0);
      const row = mine.find((r) => r[2] === item.rarity && !r[4] && !r[5]);
      if (onSale.has(`${item.cardId}|${item.rarity}`)) notes[item.key] = "déjà en vente : partira après";
      else if (total < 2 && !item.last) notes[item.key] = "plus d'exemplaire en trop";
      else if (!row) notes[item.key] = "exemplaire en favori, shiny ou absent";
      else {
        let base = item.base;
        if (!base) {
          const price = priceInfo(item.cardId, item.rarity);
          if (!price || price.state !== "price" || !price.sure) {
            notes[item.key] = "cote pas assez fiable : donne un prix";
            continue;
          }
          base = Math.max(1, Math.round(price.avg));
        }
        return { pick: { key: item.key, copy: row[0], base }, notes };
      }
    }
    return { pick: null, notes };
  }

  // ------------------------------------------------------------------ vente par règle
  const RULE_AGAIN_MS = 86400e3; // un exemplaire mis en vente par la règle n'est pas remis avant 24 h (invendue)

  /**
   * Exemplaires que la règle mettrait en vente, les plus chers d'abord. rule : { rarities, maxPrice (cote STRICTEMENT en
   * dessous), keepOne, neverSold, tags ("all" ou identifiants des étiquettes permises), base (mise de départ fixe, ou
   * null : la cote), qMin / qMax + scores (Q-Score, voir inScore) } ; selling : mes ventes en cours ; tried : { exemplaire: date }. Jamais un favori ni un shiny, mêmes
   * protections que la défausse en masse. -> { list: [{ copy, cardId, rarity, price, base }], unknown: [cartes sans
   * prix lu], protected }
   */
  // Q-Score borné par la règle (qMin, qMax ; scores : { carte: note }) ; une note inconnue écarte la carte.
  function inScore(rule, cardId) {
    const lo = rule.qMin === null || rule.qMin === undefined || rule.qMin === "" ? null : Number(rule.qMin);
    const hi = rule.qMax === null || rule.qMax === undefined || rule.qMax === "" ? null : Number(rule.qMax);
    if (lo === null && hi === null) return true;
    const q = Number(rule.scores && rule.scores[cardId]);
    return Number.isFinite(q) && (lo === null || q >= lo) && (hi === null || q <= hi);
  }
  function ruleSales(rows, cardTags, rule, selling, priceInfo, tried = {}, now = Date.now()) {
    const limit = Number(rule && rule.maxPrice);
    if (!(limit > 0)) return { list: [], unknown: [], protected: 0 };
    // Exemplaires empilés sur une ligne (nombre > 1) : comptés un par un, la défausse les protégerait tous.
    const single = (rows || []).flatMap((r) => Array.from({ length: Math.max(1, Number(r[3]) || 1) }, () => [r[0], r[1], r[2], 1, ...r.slice(4)]));
    const found = bulkDiscardPicks(single, cardTags, { ...rule, maxPrice: Number.MAX_SAFE_INTEGER }, priceInfo);
    const rarities = new Set(rule.rarities || []);
    const onSale = new Set((selling || []).map((a) => `${a.cardId}|${a.rarity}`));
    const fixed = Number(rule.base) >= 1 ? Math.round(Number(rule.base)) : null;
    const list = [...new Map(found.picks.map((p) => [p.copy, p])).values()]
      .filter((p) => !p.shiny && rarities.has(p.rarity) && (p.price === null || p.price < limit))
      .filter((p) => inScore(rule, p.id))
      .filter((p) => !onSale.has(`${p.id}|${p.rarity}`) && !(now - tried[p.copy] < RULE_AGAIN_MS))
      .map((p) => ({ copy: p.copy, cardId: p.id, rarity: p.rarity, price: p.price, base: fixed || Math.max(1, Math.round(p.price || 1)) }))
      .sort((a, b) => (b.price || 0) - (a.price || 0));
    const unknown = [...new Set((rows || []).filter(([, id, rarity, , starred, shiny]) => !starred && !shiny && rarities.has(rarity) &&
      (priceInfo(id, rarity) || { state: "unknown" }).state === "unknown").map((r) => r[1]))];
    return { list, unknown, protected: found.protected };
  }

  // ------------------------------------------------------------------ étiquettes automatiques (thèmes, doublons, GIF)
  // Règles des thèmes : src/themes.js ; lectures de Wikipédia et Wikidata : src/wikidata.js.

  /** Nom d'étiquette comparable : « 🎵 Musique », « #musique » et « Musique » donnent la même clé (émojis, dièse, espaces
   * et casse ignorés ; accents gardés). */
  function tagKey(name) {
    return String(name || "").normalize("NFC").replace(/[\p{So}\p{Sk}\p{Cf}\p{Mn}]/gu, "").replace(/#/g, " ")
      .toLowerCase().split(/\s+/).filter(Boolean).join(" ");
  }

  /** Un mot de la description commence par l'un des mots (« footballeu ») ; un mot de 4 lettres ou moins (« dj ») : le
   * mot exact ; une expression (espace, tiret) : contenue telle quelle. */
  function describes(description, words) {
    const text = String(description || "").toLowerCase();
    const tokens = text.match(/[\p{L}\p{N}\p{M}_]+/gu) || [];
    return (words || []).some((w) => (w.includes(" ") || w.includes("-") ? text.includes(w)
      : tokens.some((t) => t === w || (w.length > 4 && t.startsWith(w)))));
  }

  const PERSON = "Q5"; // être humain : les règles « words » et « occupations » ne valent que pour les personnes
  const SUBCLASS = "P279";
  const TAXON = "P171";

  /** Classes cherchées sur Wikidata : { natures, jobs, taxa } (Sets). */
  function themeTargets(rules) {
    const all = (key) => new Set(rules.themes.flatMap((t) => t[key] || []));
    const natures = all("classes");
    natures.add(PERSON);
    return { natures, jobs: all("occupations"), taxa: all("taxa") };
  }

  /**
   * Parents déjà lus de chaque classe (P279) et de chaque taxon (P171) : { P279: { Q: [parents] }, P171: {…} }.
   * Les classes atteintes par un article se calculent en local à partir de ses liens directs (claims : { q, p31, p279,
   * p106, p171, d }), comme les chemins SPARQL (P31/P279*)|P279+, P106/P279* et P171*.
   */
  function hierarchy(parents = {}) {
    const known = { [SUBCLASS]: { ...(parents[SUBCLASS] || {}) }, [TAXON]: { ...(parents[TAXON] || {}) } };
    const cache = new Map();
    const walk = (starts, prop) => {
      const list = [...new Set(starts)].sort();
      const key = `${prop}|${list.join(",")}`;
      if (cache.has(key)) return cache.get(key);
      const map = known[prop];
      const seen = new Set();
      const unknown = new Set();
      const stack = [...list];
      while (stack.length) {
        const node = stack.pop();
        if (seen.has(node)) continue;
        seen.add(node);
        if (Object.hasOwn(map, node)) stack.push(...map[node]);
        else unknown.add(node);
      }
      const out = { seen, unknown };
      cache.set(key, out);
      return out;
    };
    const classesOf = (c) => [...(c.p31 || []), ...(c.p279 || []), ...(c.p106 || [])];
    const inter = (set, wanted) => new Set([...set].filter((x) => wanted.has(x)));
    return {
      parents: known,
      add(prop, found) {
        Object.assign(known[prop], found);
        cache.clear();
      },
      /** Classes (prop P279) ou taxons (P171) atteints dont les parents ne sont pas encore lus. */
      missing: (claims, prop) => walk(prop === SUBCLASS ? claims.flatMap(classesOf) : claims.flatMap((c) => c.p171 || []), prop).unknown,
      complete: (c) => !walk(classesOf(c), SUBCLASS).unknown.size && !walk(c.p171 || [], TAXON).unknown.size,
      facts(c, targets) {
        const lineage = new Set(walk(c.p171 || [], TAXON).seen);
        if (c.q) lineage.add(c.q);
        return { natures: inter(walk([...(c.p31 || []), ...(c.p279 || [])], SUBCLASS).seen, targets.natures),
          jobs: inter(walk(c.p106 || [], SUBCLASS).seen, targets.jobs), taxa: inter(lineage, targets.taxa), description: c.d || "" };
      },
    };
  }

  /** Règles qui correspondent à un article (facts de hierarchy().facts), avant les thèmes cochés : { f: [thèmes], t: [ceux
   * trouvés par la description ou le métier] }. Ne dépend pas des thèmes choisis : gardé tel quel d'un passage à l'autre. */
  function themeMatches(facts, rules) {
    const person = facts.natures.has(PERSON);
    const some = (list, set) => (list || []).some((x) => set.has(x));
    const f = [];
    const t = [];
    for (const rule of rules.themes) {
      if (some(rule.classes, facts.natures) || some(rule.taxa, facts.taxa)) f.push(rule.name);
      else if (person && (facts.description ? describes(facts.description, rule.words) : some(rule.occupations, facts.jobs))) {
        f.push(rule.name);
        t.push(rule.name);
      }
    }
    return { f, t };
  }

  /** Thèmes d'un article parmi ceux cochés (selected : noms ; absent : tous), dans l'ordre des règles. « unless » ne
   * regarde que les thèmes cochés et ne retire pas un thème trouvé par la description (une personne cumule). */
  function pickThemes(match, rules, selected) {
    const on = selected ? new Set(selected) : null;
    const found = match.f.filter((n) => (!on || on.has(n)) && rules.themes.some((r) => r.name === n));
    const trade = new Set(match.t);
    const rule = (name) => rules.themes.find((r) => r.name === name);
    const kept = found.filter((n) => trade.has(n) || !(rule(n).unless || []).some((u) => found.includes(u)));
    return kept.filter((n) => !rule(n).alone || kept.length === 1);
  }

  /** Thèmes d'un article, tous thèmes cochés. */
  const themesOf = (facts, rules, selected) => pickThemes(themeMatches(facts, rules), rules, selected);

  /** Nom du fichier GIF sur Wikimedia (« Franks_expansion.gif »), même pour une vignette (« …/thumb/2/23/X.gif/330px-X.gif ») ;
   * "" : pas un GIF. */
  function gifFile(imageUrl) {
    let parts;
    try {
      parts = new URL(String(imageUrl || "")).pathname.split("/");
    } catch (_) {
      return "";
    }
    if (!/\.gif$/i.test(parts[parts.length - 1] || "")) return "";
    try {
      return decodeURIComponent(parts.includes("thumb") ? parts[parts.length - 2] : parts[parts.length - 1]);
    } catch (_) {
      return "";
    }
  }

  /**
   * Exemplaires de la collection groupés par carte, l'exemplaire gardé en premier : favori, shiny, plus haute rareté,
   * puis le plus ancien (les lignes arrivent de la plus récente à la plus ancienne). rows : lignes de la collection
   * ([exemplaire, carte, rareté, nombre, favori, shiny, image, fichier GIF]) ; tagsOf(exemplaire) -> noms d'étiquettes.
   * -> Map carte -> [{ copy, card, title, rarity, starred, shiny, image, gif, tags: Set de clés }]
   */
  function copiesByCard(rows, titles, tagsOf = () => []) {
    const groups = new Map();
    rows.forEach(([copy, card, rarity, , starred, shiny, image, gif], age) => {
      const list = groups.get(card) || [];
      list.push({ copy, card, title: titles[card] || "", rarity, starred: Boolean(starred), shiny: Boolean(shiny), image, gif: gif || "",
        age, tags: new Set(tagsOf(copy).map(tagKey)) });
      groups.set(card, list);
    });
    for (const list of groups.values()) {
      list.sort((a, b) => Number(b.starred) - Number(a.starred) || Number(b.shiny) - Number(a.shiny) || rank(b.rarity) - rank(a.rarity) ||
        b.age - a.age || String(a.copy).localeCompare(String(b.copy)));
    }
    return groups;
  }

  /** Image animée ? true / false ; null : on ne sait pas (pas d'image, nombre d'images du GIF pas encore lu). */
  function animated(c, frames) {
    if (!c.image) return null;
    if (c.image !== 2) return false;
    const count = frames[c.gif];
    return Number.isFinite(count) ? count > 1 : null;
  }

  /**
   * Étiquettes à poser et à retirer : thèmes sur l'exemplaire gardé ; « Doublon » sur les autres et retiré
   * du gardé ; « GIF » sur l'exemplaire gardé d'une carte vraiment animée, retiré des autres ; un thème `removable` que
   * la carte n'a plus est retiré une fois un autre de ses thèmes posé. Rien n'est jamais retiré d'autre.
   * groups : copiesByCard ; themes : titre -> [thèmes] (absent : pas encore classé) ; opts : { duplicate, gif (noms, ""
   * = pas d'étiquette), frames, removable: [noms] }. -> { add: [[exemplaire, nom]], remove: [[exemplaire, nom]] }
   */
  function tagPlan(groups, themes, { duplicate = "", gif = "", frames = {}, removable = [] } = {}) {
    const add = [];
    const remove = [];
    const dup = tagKey(duplicate);
    const gifKey = tagKey(gif);
    for (const copies of groups.values()) {
      if (gifKey) {
        const kept = copies.find((c) => animated(c, frames) === true);
        if (kept && !kept.tags.has(gifKey)) add.push([kept, gif]);
        for (const c of copies) if (c !== kept && c.tags.has(gifKey) && animated(c, frames) !== null) remove.push([c, gif]);
      }
      const main = copies[0];
      const wanted = themes[main.title] || [];
      for (const t of wanted) if (!main.tags.has(tagKey(t))) add.push([main, t]);
      if (wanted.some((t) => main.tags.has(tagKey(t)))) {
        for (const t of removable) if (!wanted.includes(t)) for (const c of copies) if (c.tags.has(tagKey(t))) remove.push([c, t]);
      }
      if (dup) {
        for (const c of copies.slice(1)) if (!c.tags.has(dup)) add.push([c, duplicate]);
        if (main.tags.has(dup)) remove.push([main, duplicate]);
      }
    }
    return { add, remove };
  }

  // ------------------------------------------------------------------ règles de paquet
  // Règles du joueur appliquées à chaque paquet ouvert, et à la demande sur toute sa collection :
  // { words: ["mot"], rarities: ["SR"], qMin, qMax (ou null), tag: "Nom d'étiquette" | "", star: bool, notify: bool }.
  // Une carte correspond si elle a l'un des mots (en début de mot, sans tenir compte des accents ni de la casse) ET l'une des
  // raretés ET un Q-Score (note sur 100) dans [qMin, qMax] ; un critère vide ne compte pas, une règle sans aucun critère ne correspond à rien.
  const PACK_RULES_MAX = 20;
  const plain = (s) => String(s || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

  /** Réglage brut -> règles propres (au plus 20) ; une règle sans critère ou sans action est écartée. */
  function cleanPackRules(raw) {
    const out = [];
    for (const r of Array.isArray(raw) ? raw : []) {
      if (!r || typeof r !== "object") continue;
      const seen = new Set(); // mots gardés tels qu'écrits (affichés ainsi), comparés sans accent ni casse
      const words = (Array.isArray(r.words) ? r.words : String(r.words || "").split(/[,;\n]/)).map((w) => String(w).replace(/\s+/g, " ").trim().slice(0, 40))
        .filter((w) => plain(w) && !seen.has(plain(w)) && seen.add(plain(w))).slice(0, 30);
      const rarities = RARITIES.filter((x) => (Array.isArray(r.rarities) ? r.rarities : []).map((y) => String(y).toUpperCase()).includes(x));
      const tag = String(r.tag || "").replace(/\s+/g, " ").trim().slice(0, 40);
      const bound = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Math.min(100, Math.max(0, Number(v))));
      const rule = { id: String(r.id || "").slice(0, 24) || `r${out.length + 1}`, words, rarities, qMin: bound(r.qMin), qMax: bound(r.qMax), tag, star: Boolean(r.star), notify: Boolean(r.notify) };
      if ((words.length || rarities.length || rule.qMin !== null || rule.qMax !== null) && (tag || rule.star || rule.notify)) out.push(rule);
      if (out.length >= PACK_RULES_MAX) break;
    }
    return out;
  }

  /** La carte { title, rarity } répond-elle à la règle ? */
  function packRuleMatches(rule, card) {
    const hasQ = (rule && Number.isFinite(Number(rule.qMin)) && rule.qMin !== null) || (rule && Number.isFinite(Number(rule.qMax)) && rule.qMax !== null);
    if (!rule || !card || !((rule.words || []).length || (rule.rarities || []).length || hasQ)) return false;
    if ((rule.rarities || []).length && !rule.rarities.includes(String(card.rarity || "").toUpperCase())) return false;
    // Q-Score : une carte dont la note est inconnue ne répond jamais à une règle qui en fixe une borne.
    if (rule.qMin !== null && rule.qMin !== undefined && !(Number(card.q) >= Number(rule.qMin))) return false;
    if (rule.qMax !== null && rule.qMax !== undefined && !(Number(card.q) <= Number(rule.qMax))) return false;
    if (!(rule.words || []).length) return true;
    const title = ` ${plain(card.title)} `;
    return rule.words.some((w) => title.includes(` ${plain(w)}`));
  }

  /**
   * Ce que les règles font de ces cartes ([{ copy, title, rarity, shiny, starred?, tags?: [noms de tag] }]) :
   * { star: [exemplaires à mettre en favori], tags: { nom: [exemplaires à étiqueter] }, notify: [{ copy, title, rarity }] }.
   * Rien pour un exemplaire qui a déjà le favori ou l'étiquette (rétroactif : on ne repose pas). Une carte vient une fois par action.
   */
  function packRulePlan(rules, cards) {
    const star = new Set();
    const tags = new Map();
    const notify = new Map();
    for (const c of cards || []) {
      for (const rule of rules || []) {
        if (!packRuleMatches(rule, c)) continue;
        if (rule.star && !c.starred) star.add(c.copy);
        if (rule.tag && !(c.tags || []).some((t) => plain(t) === plain(rule.tag))) {
          const key = plain(rule.tag); // « Lieu » et « lieu » : une seule étiquette, sous le premier nom écrit
          if (!tags.has(key)) tags.set(key, { name: rule.tag, copies: new Set() });
          tags.get(key).copies.add(c.copy);
        }
        if (rule.notify && !notify.has(c.copy)) notify.set(c.copy, { copy: c.copy, title: c.title, rarity: c.rarity, shiny: Boolean(c.shiny) });
      }
    }
    return { star: [...star], tags: Object.fromEntries([...tags.values()].map((t) => [t.name, [...t.copies]])), notify: [...notify.values()] };
  }

  return { SHARED_SEEN_MS, sharedToAsk, sharedAsked, cleanPackRules, packRuleMatches, packRulePlan, sniperDeals, cleanBidRule, autoBidPick, bidOutcome, ruleSales, groupDays, dealProfit, encodeInterest, decodeInterest, balancedOffer, viewTrend, risingCards, advise, auctionAlerts, titleStatus, retitle, wishListings, LABS, labOn, SHARED_URL, sharedConfig, addShiny, shinyQuote, sellPlan, packStock, recordDeals, dealSummary, RARITIES, tagKey, describes, themeTargets, hierarchy, themeMatches, pickThemes, themesOf, gifFile, copiesByCard, animated, tagPlan, rank, norm, quotes, RECENT_WEEKS, MIN_SALES, reliable, currentWeek, weekStart, ownershipIn, SALES_LIMIT, historyFromSales, salesComplete, totalSales, ago, cardsIn, tradesIn, tradeBalance, emptyPullLog, addPull, settlePullPrices, pullBaseline, pullRecap, readBudget, PRICE_BUCKETS, PRICE_PREFIX, PRICE_KEYS, priceBucket, splitPrices, mergePriceBucket, RELAY_KEYS, relayChanges, auctionsIn, auctionPage, auctionDeal, minBid, sessionFromCookies, collectionSummary, filterCollection, friendRows, wishlistSummary, friendOwnersIn, wishOwners, myMarketIn, packCardsIn, discardPicks, bulkDiscardPicks, packState, addDailyValue, countSince, addLimitEvent, siteLimit, wb };
})();

if (typeof module !== "undefined") module.exports = WME;
