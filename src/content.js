// Content script : tourne sur chaque page de wiki-masters.com, dans un monde isolé (il voit le DOM, pas le JS du site).
//
// 1. Il reçoit de src/inject.js les réponses de l'API du site, et note les cartes affichées.
// 2. Il demande le prix moyen de chacune (une requête par carte : le site n'a pas de route groupée), par deux routes
//    qui ont chacune leur quota (historique des prix, ou dernières ventes pour une carte peu vendue), les cartes à
//    l'écran d'abord, et le garde 6 h ; plus vieux, jusqu'à 7 jours, il reste affiché grisé le temps d'être relu. Avec les prix partagés (option), il demande d'abord au serveur commun
//    (server/, via src/background.js) les lectures des autres participants, et y dépose les siennes.
// 3. Il pose un badge « ≈ 1 250 » sur chaque carte de la page, retrouvée par son titre, et le bilan d'un échange
//    affiché (ce que chaque côté donne).
// 4. Il garde les réglages et les fonctions avancées (src/lib.js, LABS ; src/click.js pour l'ouverture auto
//    des paquets, dans le même monde isolé) et répond au
//    panneau de l'extension (src/panel.js, clic sur l'icône ou Alt+Maj+W) : compteurs, collection, réglages.
(() => {
  if (window.__wmeContent) return;
  window.__wmeContent = true;

  const { cleanBidRule, autoBidPick, bidOutcome, rank, norm, quotes, reliable, MIN_SALES, currentWeek, ownershipIn, SALES_LIMIT, historyFromSales, salesComplete, totalSales, ago, cardsIn, tradesIn, tradeBalance, emptyPullLog, addPull, settlePullPrices, pullBaseline, pullRecap, readBudget, PRICE_KEYS, PRICE_PREFIX, priceBucket, splitPrices, mergePriceBucket, auctionsIn, auctionPage, auctionDeal, minBid, sessionFromCookies, collectionSummary, filterCollection, friendRows, wishlistSummary, friendOwnersIn, wishOwners, myMarketIn, packCardsIn, discardPicks, bulkDiscardPicks, packState, RARITIES, addDailyValue, countSince, addLimitEvent, siteLimit, wb, labOn, sharedConfig, addShiny, shinyQuote, sellPlan, packStock, recordDeals, auctionAlerts, titleStatus, retitle, wishListings, viewTrend, risingCards, encodeInterest, decodeInterest, balancedOffer, dealProfit, ruleSales, sniperDeals, cleanPackRules, packRulePlan, tagKey, themeTargets, hierarchy, themeMatches, pickThemes, gifFile, copiesByCard, tagPlan } = WME;

  // ------------------------------------------------------------------ réglages
  // Prix moyens du site : PRICE_KEYS (« prices-v3:0 »… src/lib.js), une part du cache par clé. « prices-v2 », le
  // cache d'un seul tenant des versions 1.5 et avant (ou d'une sauvegarde), est repris au démarrage puis effacé.
  const PRICES_KEY = "prices-v2";
  const PRICES_RESET_KEY = "wmPricesReset"; // date de « Relire tous les prix » / « Vider » : tous les onglets oublient
  const PRICE_TTL_MS = 6 * 3600e3;      // une cote est redemandée après 6 h (comme le bot)
  const FAILED_TTL_MS = 10 * 60e3;      // une cote illisible est réessayée après 10 min
  const RETRIES = 3;                    // erreur passagère du site (autre 403, 5xx, réseau) : 3 essais avant « ? »
  const RETRY_PAUSE_MS = 15e3;          // … espacés de 15 s
  const PRICE_KEEP_MS = 7 * 24 * 3600e3; // cotes de plus de 7 jours oubliées
  const GREY_AFTER_MS = 24 * 3600e3;    // relu après 6 h, mais grisé seulement après 24 h (le prix bouge peu en un jour)
  const REQUEST_GAP_MS = 500;           // au moins 0,5 s entre deux requêtes de l'extension (~30 s pour 50 cartes)…
  const REQUEST_JITTER_MS = 300;        // … plus un délai au hasard, pour ne pas taper en rythme régulier
  const RATE_LIMIT_PAUSE_MS = 60e3;     // le site répond 429 (trop de requêtes) sans Retry-After : pause d'une minute
  const LIMIT_PAUSE_MS = 10 * 60e3;     // 403 automation_limit ou vérification demandée : pause de 10 min
  const READ_BUDGET = 80;               // lectures par route et par fenêtre de 10 min, tous onglets confondus :
  const READ_WINDOW_MS = 10 * 60e3;     // le site bloque vers 90-100 (et le bot WikiMastered lit sur le même compte)
  // Rafale : au plus 10 lectures par 30 s, les deux routes ensemble (relevé du 24/11 : le site a coupé les deux routes
  // après 18 et 19 lectures dans la même minute, une autre extension lisant en même temps ; Toolbox s'en tient aussi
  // à 10 par 30 s). Après un refus « quota », budgets et rafale divisés par deux pendant 24 h.
  const BURST = 10;
  const BURST_WINDOW_MS = 30e3;
  const BURST_KEY = "wmBurstReads";     // dates des lectures récentes, toutes routes
  const SLOW_KEY = "wmSlowUntil";       // date jusqu'à laquelle les budgets sont divisés par deux
  const SLOW_MS = 24 * 3600e3;
  const READS_KEY = "wmPriceReads";     // dates des lectures récentes de price-history, partagées entre onglets
  const SALES_READS_KEY = "wmSalesReads"; // … de /sales, qui a son propre quota (readBudget)
  const PAUSE_KEY = "wmPricePause";     // { until, reason } : pause de toutes les lectures, partagée entre onglets
  const ROUTE_PAUSE_KEY = "wmRoutePause"; // { history: { until, reason }, sales: … } : quota d'une seule route atteint
  const SUPABASE_KEY = "wmSupabase";   // { base, apikey } relevés dans les requêtes du site (src/inject.js)
  const COLLECTION_KEY = "wmCollection"; // { at, rows: [[exemplaire, carte, rareté, nombre, favori, shiny, image, fichier GIF]], titles }
  const COLLECTION_TTL_MS = 12 * 3600e3; // collection relue au plus toutes les 12 h, sauf demande
  const SYNC_KEY = "wmSharedSync";      // { since (heure du serveur), sig } : dernière synchronisation avec le serveur partagé
  const VALUE_KEY = "wmValueHistory";   // valeur de la collection, une mesure par jour (#18)
  const OWNED_KEY = "wmOwned";          // possession des cartes d'après les réponses du site : { id: 1 | 0 }
  const LIMITS_KEY = "wmLimitLog";      // refus du site, avec les lectures qui les ont précédés (addLimitEvent)
  const PULLS_KEY = "wmPulls";          // journal des paquets ouverts, à la main ou en auto (récap de la fenêtre)
  const PULLS_MAX = 10000;              // ~50 000 cartes, ~3 Mo : au-delà, les paquets les plus anciens sont oubliés
  const THEME_KEY = "wmTheme"; // « light » ou « dark », relevé sur le site pour le panneau
  const PULL_BASELINE_KEY = "wmPullBaseline"; // cartes comptées avant le journal, reprises une fois : { at, counts }
  const OTHER_PULL_STATS_KEY = "wm_pull_stats_v1"; // compteurs de « WikiMasters - Prix moyen collection » (localStorage)
  const AUTO_PULL_WINDOW_MS = 15e3;     // un paquet ouvert moins de 15 s après un clic de src/click.js est « auto »
  const LABS_KEY = "wmLabs";            // fonctions avancées : { on } (src/lib.js, LABS ; panneau)
  const DEALS_KEY = "wmDeals";          // bilan des achats et ventes (recordDeals, src/lib.js)
  const DEALS_MS = 10 * 60e3;           // enchères relues au plus tard toutes les 10 min, onglet du site ouvert
  const PACK_READ_KEY = "wmPackRead";   // date de la dernière lecture du profil pour l'alerte, tous onglets
  const PACK_READ_MS = 45e3;
  const SHINY_KEY = "wmShiny";          // ventes shiny réelles reçues du serveur commun (addShiny, src/lib.js)
  const SHINY_SYNC_MS = 10 * 60e3;
  const SELL_RULE_KEY = "wmSellRule";  // vente par règle : { on, rarities, maxPrice, minutes, base, keepOne, neverSold, tagged }
  const SELL_KEY = "wmSellQueue";       // liste d'attente de vente : { items, paused, nextAt, tries, notes, log }
  const SELL_TICK_MS = 15e3;            // la file est regardée toutes les 15 s…
  const SELL_CHECK_MS = 60e3;           // … mais le marché relu au plus une fois par minute
  const SELL_LIMIT_MS = 10 * 60e3;      // le site limite les requêtes : nouvel essai dans 10 min
  const SELL_COLLECTION_MS = 10 * 60e3; // collection relue avant une vente si elle a plus de 10 min
  const SELL_TRIES = 3;                 // refus explicites de suite avant de mettre la file en pause
  const BID_RULE_KEY = "wmBidRule";     // enchère automatique : la règle (cleanBidRule, src/lib.js), écrite par le panneau
  const BID_KEY = "wmBidState";         // enchère automatique : { paused, nextAt, tried: { enchère: date }, last, log }
  const BID_TICK_MS = 20e3;             // la règle est regardée toutes les 20 s…
  const BID_CHECK_MS = 60e3;            // … mais le marché relu au plus une fois par minute, tous onglets confondus
  const BID_LIMIT_MS = 10 * 60e3;       // le site limite les requêtes : nouvel essai dans 10 min
  const SHARED_KEY = "shared";          // prix partagés : { on, token } (panneau, src/background.js)
  const SHARED_RECHECK_MS = 2 * 60e3;   // une carte absente du cache partagé y est redemandée après 2 min
  const SHARED_PUSH_MS = 3e3;           // lectures déposées par lots, au plus toutes les 3 s
  const SHARED_SKIP_MS = 10 * 60e3;     // « Relire tous les prix » : le site d'abord, pas le cache, pendant 10 min

  // Firefox : `content.fetch` envoie la requête comme la page elle-même (cookies de session compris). Chrome n'a pas
  // `content` : le fetch du content script part déjà depuis la page.
  const siteFetch = typeof content !== "undefined" && content.fetch ? content.fetch.bind(content) : fetch.bind(window);

  // ------------------------------------------------------------------ stockage (chrome.storage.local)
  // Survit aux rechargements et au redémarrage du navigateur ; propre à l'extension, invisible du site.
  const store = {
    get: async (key, fallback) => ((await chrome.storage.local.get(key))[key] ?? fallback),
    set: (key, value) => chrome.storage.local.set({ [key]: value }),
  };

  // Réglages persistés : badges actifs par défaut ; bonnes affaires du marché et images Wikipédia désactivées par
  // défaut. minWeekSales : ventes de la semaine à partir desquelles un prix est fiable. autoDiscard : les règles de la
  // défausse à l'ouverture, qui ne tourne que si la fonction avancée est cochée (labs).
  let settings = { badges: true, minWeekSales: MIN_SALES, deals: false, images: false,
    autoDiscard: { rarities: ["C", "PC"], maxPrice: null, duplicatesOnly: true },
    // wishPrune : retirer de la liste de souhaits les cartes possédées. autoTags : étiquettes automatiques (thèmes
    // Wikidata, « Doublon », « GIF »), à la demande ou toutes les 6 h (auto). Tout coupé par défaut.
    // packRules : règles des paquets (étiquette, favori, notification d'après un mot du titre ou la rareté), src/lib.js.
    packRules: [],
    wishPrune: false, autoTags: { themes: [], duplicate: false, gif: false, auto: false },
    // alerts : notifications (enchères, souhaits en vente) et temps restant dans le titre de l'onglet.
    alerts: { auctions: false, wishes: false, title: false } };
  // Fonctions avancées (src/lib.js, LABS) : tout ce qui agit à la place du joueur ne tourne que coché dans les Réglages.
  // Une action d'une fonction décochée est refusée ici aussi.
  let labs = { on: [] };
  const needLab = (id) => (labOn(labs, id) ? Promise.resolve()
    : Promise.reject(new Error("Fonction avancée désactivée (Réglages, Fonctions avancées).")));
  // Collection en lecture seule (panneau, toutes les 2 à 10 s) : gardée en mémoire jusqu'à sa prochaine écriture
  // (relais « storage-changed »), au lieu de relire et décoder des milliers de lignes à chaque fois. Ne jamais
  // modifier l'objet rendu : les fonctions qui écrivent la collection la lisent par store.get.
  let collectionMemo; // undefined : à relire
  let collectionGen = 0; // change à chaque écriture : une lecture commencée avant n'est pas gardée
  const collectionView = async () => {
    if (collectionMemo !== undefined) return collectionMemo;
    const gen = collectionGen;
    const value = await store.get(COLLECTION_KEY, null);
    if (gen === collectionGen) collectionMemo = value;
    return value;
  };
  let prices = {}; // id de carte -> { at, q: { SR: { avg, count, week } }, failed? }
  let pricesLoaded = false;
  const dirtyBuckets = new Set(); // parts du cache à écrire (savePricesSoon)
  const setPrice = (id, entry) => {
    prices[id] = entry;
    dirtyBuckets.add(priceBucket(id));
  };
  const seen = new Map(); // titre normalisé -> { id, title, rarities: Set, shiny: bool }
  const owned = new Map(); // id de carte -> true (on l'a) | false (on ne l'a pas), d'après le site (ownershipIn)
  const auctions = new Map(); // « carte|rareté » -> enchère du marché la plus proche de sa fin (auctionsIn), pour #16
  const trades = new Map(); // id d'échange -> { id, sides } (src/lib.js, tradesIn)
  let siteProfile = null; // { at, data } : dernier profil lu par le site (paquets restants), src/inject.js
  let achievementProgress = null; // { at, progress: [{ code, current, target }] } : page /achievements du site
  let lastSheet = null; // { id, at } : dernière fiche de carte ouverte (le site a lu son historique de prix)
  let pullLog = WME.emptyPullLog(); // paquets ouverts : { titles, packs } (src/lib.js, addPull)
  let pullBaselineEntry = null; // { at, counts } une fois repris de l'autre extension (ou remis à zéro)

  // ------------------------------------------------------------------ requêtes au site
  // Deux routes donnent le prix d'une carte, chacune avec son propre quota sur le site :
  //  - history : /price-history, toutes les ventes par semaine et par rareté (ce que le site affiche) ;
  //  - sales : /sales, les 5 dernières ventes. Pour une carte vendue moins de 5 fois en tout, c'est toute son histoire,
  //    et on en refait exactement le même historique (historyFromSales, src/lib.js). Les cartes communes (C, PC, R)
  //    passent presque toutes par là. Idée de LeadOn/Wikimasters-Toolbox.
  // Chaque route a son budget (READ_BUDGET par READ_WINDOW_MS, partagé entre onglets), sa cadence, et sa pause quand
  // le site la coupe (automation_limit). Une vérification humaine ou un 429 arrêtent les deux.
  const ROUTES = {
    history: { label: "historiques", readsKey: READS_KEY },
    sales: { label: "ventes", readsKey: SALES_READS_KEY },
  };
  for (const r of Object.values(ROUTES)) Object.assign(r, { last: 0, pausedUntil: 0, reason: "", reads: 0, waiting: false });
  let pausedUntil = 0; // pause de toutes les routes
  let limitLog = []; // refus du site (LIMITS_KEY), pour la fenêtre
  let pauseReason = "";
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Une pause demandée par le site vaut pour tous les onglets : le quota est celui du compte, pas de l'onglet.
  function pauseAll(ms, reason) {
    const until = Date.now() + ms;
    if (until <= pausedUntil) return;
    pausedUntil = until;
    pauseReason = reason;
    store.set(PAUSE_KEY, { until, reason });
  }

  function pauseRoute(route, ms, reason) {
    const r = ROUTES[route];
    const until = Date.now() + ms;
    if (until <= r.pausedUntil) return;
    [r.pausedUntil, r.reason] = [until, reason];
    store.set(ROUTE_PAUSE_KEY, Object.fromEntries(Object.entries(ROUTES).map(([k, v]) => [k, { until: v.pausedUntil, reason: v.reason }])));
  }

  const routePausedUntil = (route) => Math.max(pausedUntil, ROUTES[route].pausedUntil);

  // Budget d'une route : -> ms à attendre avant sa prochaine lecture (0 : tout de suite). Avec `take`, la place est
  // réservée, sous un verrou (Web Locks, commun aux onglets du site) pour que deux onglets ne prennent pas la même.
  let slowUntil = 0; // budgets divisés par deux jusqu'à cette date (refus « quota » récent)
  const factor = () => (Date.now() < slowUntil ? 0.5 : 1);
  const VISIBLE_READS_KEY = "wmVisibleReads"; // dernière fois qu'un onglet regardé a voulu lire un prix
  const VISIBLE_READS_MS = 30e3;
  let visibleMarkAt = 0;

  async function budgetWait(route, take) {
    const r = ROUTES[route];
    const check = async () => {
      const now = Date.now();
      const saved = await chrome.storage.local.get([r.readsKey, BURST_KEY, VISIBLE_READS_KEY]);
      // L'onglet regardé passe d'abord : tant qu'il lit, un onglet caché n'a que la moitié du budget, le reste lui
      // est laissé.
      const share = document.hidden && now - (Number(saved[VISIBLE_READS_KEY]) || 0) < VISIBLE_READS_MS ? 0.5 : 1;
      const budget = readBudget(saved[r.readsKey] || [], now, Math.floor(READ_BUDGET * factor() * share), READ_WINDOW_MS);
      const burst = readBudget(saved[BURST_KEY] || [], now, Math.max(1, Math.floor(BURST * factor() * share)), BURST_WINDOW_MS);
      r.reads = budget.stamps.length;
      const wait = Math.max(budget.wait, burst.wait);
      if (!document.hidden && now - visibleMarkAt > VISIBLE_READS_MS / 3) { // cet onglet, regardé, attend une lecture
        visibleMarkAt = now;
        store.set(VISIBLE_READS_KEY, now);
      }
      if (wait > 0 || !take) return wait;
      await chrome.storage.local.set({ [r.readsKey]: [...budget.stamps, now], [BURST_KEY]: [...burst.stamps, now] });
      r.reads += 1;
      return 0;
    };
    if (!take) return check();
    // Les réservations passent une à une : dans l'onglet par une file (les deux routes partagent la rafale), entre
    // onglets par un verrou Web Locks commun quand le navigator le permet.
    const locked = async () => {
      try {
        return navigator.locks ? await navigator.locks.request("wme-price-reads", check) : await check();
      } catch (_) {
        return check(); // verrou indisponible (content script Firefox…) : la file de l'onglet suffit
      }
    };
    const turn = reservations.then(locked);
    reservations = turn.catch(() => {});
    return turn;
  }
  let reservations = Promise.resolve();

  // Attend que la route puisse lire (pause finie, place dans le budget) sans rien réserver : la carte à lire n'est
  // choisie qu'ensuite, d'après ce qui est à l'écran à ce moment-là.
  async function routeReady(route) {
    const r = ROUTES[route];
    for (;;) {
      const wait = Math.max(routePausedUntil(route) - Date.now(), await budgetWait(route, false));
      r.waiting = wait > 0;
      if (!r.waiting) return;
      await sleep(Math.min(wait + 50, 30e3)); // relu au plus toutes les 30 s : un autre onglet a pu libérer de la place
    }
  }

  // Note un refus du site avec nos lectures de la route juste avant (10 dernières minutes, dernière minute). Les
  // lectures d'une autre extension sur le même compte (Toolbox…) n'y sont pas : elles comptent pourtant pour le site.
  async function noteLimit(route, limit, status) {
    const now = Date.now();
    const stamps = await store.get(ROUTES[route].readsKey, []);
    const event = { at: now, route, limit, status, reads10m: countSince(stamps, now, READ_WINDOW_MS), reads1m: countSince(stamps, now, 60e3) };
    store.set(LIMITS_KEY, addLimitEvent(await store.get(LIMITS_KEY, []), event));
  }

  async function get(route, path) {
    const r = ROUTES[route];
    for (let wait = await budgetWait(route, true); wait > 0; wait = await budgetWait(route, true)) {
      await sleep(Math.min(wait + 50, 30e3)); // un autre onglet a pris la dernière place entre-temps
    }
    const wait = Math.max(routePausedUntil(route), r.last + REQUEST_GAP_MS + Math.random() * REQUEST_JITTER_MS) - Date.now();
    if (wait > 0) await sleep(wait);
    r.last = Date.now();
    const response = await siteFetch(location.origin + path, { credentials: "include" });
    if (response.ok) return response.json();
    const body = await response.text().catch(() => "");
    const limit = siteLimit(response.status, body);
    if (limit) {
      // Le site demande d'arrêter : on attend, et la carte n'est pas un échec (elle sera relue).
      const retryAfter = Number(response.headers.get("Retry-After")) * 1000;
      const reason = {
        verification: "vérification demandée par le site",
        automation: "quota de lectures du site atteint",
        rate: "le site limite les requêtes",
      }[limit];
      noteLimit(route, limit, response.status);
      if (limit === "automation") {
        pauseRoute(route, LIMIT_PAUSE_MS, reason);
        slowUntil = Date.now() + SLOW_MS;
        store.set(SLOW_KEY, slowUntil);
      }
      else pauseAll(limit === "rate" && retryAfter > 0 ? retryAfter : limit === "rate" ? RATE_LIMIT_PAUSE_MS : LIMIT_PAUSE_MS, reason);
      throw Object.assign(new Error(`${reason} (HTTP ${response.status})`), { rateLimited: true });
    }
    if (response.status === 403 || response.status >= 500) {
      throw Object.assign(new Error(`HTTP ${response.status}`), { transient: true });
    }
    throw new Error(`HTTP ${response.status}`);
  }

  // ------------------------------------------------------------------ cotes
  // File d'attente : id de carte -> { prio, rarity, salesTried }. D'abord « urgent » (paquet ouvert, échange affiché),
  // puis « page » (les cartes de la page, les plus proches de l'écran d'abord ; une carte qui a quitté la page est
  // retirée), puis « background » (cartes du récap des paquets, au démarrage).
  const PRIO = { background: 1, page: 2, urgent: 3 };
  const queue = new Map();
  const retries = new Map(); // id de carte -> erreurs passagères déjà subies
  const refused = new Map(); // id -> { until, error } : relecture refusée, l'ancien prix reste affiché jusque-là
  const workers = { history: false, sales: false };
  let pageTiles = new Map(); // id de carte -> ses tuiles sur la page (dernier passage de drawBadges)

  const fresh = (entry) => entry && Date.now() - entry.at < (entry.failed ? FAILED_TTL_MS : PRICE_TTL_MS);
  // Un prix de plus de 6 h reste affiché, grisé, jusqu'à 7 jours : le temps d'être relu.
  const usable = (entry) => Boolean(entry && !entry.failed && entry.q && Date.now() - entry.at < PRICE_KEEP_MS);

  function want(cardId, prio = "page", rarity = "") {
    if (fresh(prices[cardId])) return;
    const block = refused.get(cardId);
    if (block && Date.now() < block.until) return;
    const cur = queue.get(cardId);
    queue.set(cardId, {
      prio: cur && PRIO[cur.prio] > PRIO[prio] ? cur.prio : prio,
      rarity: rarity || (cur && cur.rarity) || "",
      salesTried: Boolean(cur && cur.salesTried),
    });
    wantShared(cardId);
    startWorkers();
  }

  // /sales d'abord ? Oui pour une carte qu'on sait vendue moins de 5 fois en tout, et, sans historique connu, pour une
  // carte commune (C, PC, R) : elles se vendent peu.
  function viaSales(id, item) {
    if (item.salesTried) return false;
    const n = prices[id] && prices[id].n;
    if (Number.isFinite(n)) return n < SALES_LIMIT;
    return rank(item.rarity) >= 0 && rank(item.rarity) <= rank("R");
  }

  // Distance (px) entre l'écran et la plus proche tuile de la carte : 0 si visible, Infinity si plus sur la page.
  function screenDistance(id) {
    let best = Infinity;
    for (const tile of pageTiles.get(id) || []) {
      if (!tile.isConnected) continue;
      const box = tile.getBoundingClientRect();
      best = Math.min(best, box.bottom < 0 ? -box.bottom : box.top > innerHeight ? box.top - innerHeight : 0);
    }
    return best;
  }

  // La prochaine carte à lire par cette route. La route des historiques laisse les cartes « /sales d'abord » à
  // l'autre, sauf si celle-ci est en pause ou attend son budget.
  function pick(route) {
    const salesFree = routePausedUntil("sales") <= Date.now() && !ROUTES.sales.waiting;
    let best = null;
    let bestScore = -Infinity;
    for (const [id, item] of queue) {
      if (fresh(prices[id])) {
        queue.delete(id);
        continue;
      }
      let distance = 0;
      if (item.prio === "page") {
        distance = screenDistance(id);
        if (distance === Infinity) {
          queue.delete(id); // la carte a quitté la page : plus la peine de la lire
          continue;
        }
      }
      const sales = viaSales(id, item);
      if (route === "sales" ? !sales : sales && salesFree) continue;
      const score = PRIO[item.prio] * 1e9 - Math.min(distance, 1e8);
      if (score > bestScore) [best, bestScore] = [id, score];
    }
    return best;
  }

  function startWorkers() {
    for (const route of Object.keys(ROUTES)) if (!workers[route]) runWorker(route);
  }

  async function runWorker(route) {
    workers[route] = true;
    try {
      await ready; // les cotes déjà mémorisées d'abord : pas de requête pour une cote encore fraîche
      for (;;) {
        await routeReady(route);
        await sharedIdle(); // une autre lecture l'a peut-être déjà faite (cache partagé)
        const id = pick(route);
        if (!id) break;
        const item = queue.get(id);
        queue.delete(id);
        await readCard(route, id, item);
      }
    } finally {
      workers[route] = false;
      ROUTES[route].waiting = false;
    }
  }

  // Une lecture réussie, d'où qu'elle vienne : gardée, et déposée sur le serveur partagé.
  function remember(id, history, at) {
    setPrice(id, { at, q: quotes(history), n: totalSales(history) });
    retries.delete(id);
    refused.delete(id);
    pushShared(id, history, at);
  }

  async function readCard(route, id, item) {
    const card = encodeURIComponent(id);
    try {
      if (route === "sales") {
        const data = await get("sales", `/api/marketplace/cards/${card}/sales`);
        if (!salesComplete(data)) {
          // 5 ventes (ou réponse inattendue) : il y en a peut-être d'autres, l'historique complet est nécessaire.
          queue.set(id, { ...item, salesTried: true });
          startWorkers();
          return;
        }
        remember(id, historyFromSales(data.recent), Date.now());
      } else {
        remember(id, await get("history", `/api/marketplace/cards/${card}/price-history`), Date.now());
      }
    } catch (error) {
      if (error.rateLimited) {
        queue.set(id, item); // le site demande de ralentir : la carte attend la fin de la pause, ce n'est pas un échec
        startWorkers();
        return;
      }
      if (route === "sales") {
        queue.set(id, { ...item, salesTried: true }); // l'historique prend le relais
        startWorkers();
        return;
      }
      // Erreur passagère (site surchargé, réseau, autre extension qui le sollicite) : on réessaie un peu plus tard.
      const tries = (retries.get(id) || 0) + 1;
      if ((error.transient || error instanceof TypeError) && tries < RETRIES) {
        retries.set(id, tries);
        if (Date.now() + RETRY_PAUSE_MS > ROUTES.history.pausedUntil) {
          [ROUTES.history.pausedUntil, ROUTES.history.reason] = [Date.now() + RETRY_PAUSE_MS, "erreur passagère du site"];
        }
        queue.set(id, item);
        return;
      }
      retries.delete(id);
      const message = String(error.message || error);
      if (usable(prices[id])) refused.set(id, { until: Date.now() + FAILED_TTL_MS, error: message }); // l'ancien reste
      else setPrice(id, { at: Date.now(), q: {}, failed: message });
    }
    savePricesSoon();
    scheduleBadges();
  }

  // L'onglet « Marché » d'une fiche ouverte par le joueur : le site vient de lire l'historique (src/inject.js le
  // recopie), on le reprend sans requête.
  async function fromSite(url, history) {
    const match = /\/api\/marketplace\/cards\/([^/?#]+)\/price-history/.exec(String(url));
    if (!match || !history || typeof history.by_rarity !== "object" || !history.by_rarity) return;
    await ready;
    const id = decodeURIComponent(match[1]);
    const mine = prices[id];
    if (mine && !mine.failed && Date.now() - mine.at < 60e3) return; // notre propre lecture (Firefox la voit passer)
    remember(id, history, Date.now());
    queue.delete(id);
    savePricesSoon();
    scheduleBadges();
  }

  // ------------------------------------------------------------------ prix partagés (server/, src/background.js)
  // Reçus par défaut (désactivable). Avant de lire une carte sur le site, on demande au serveur commun si
  // un participant (une autre extension, un bot) l'a lue : une requête pour toute la page. Chaque lecture faite sur le
  // site y est déposée en retour par un participant qui a un jeton. On n'envoie que l'identifiant de la carte et son historique de prix : ni pseudo, ni
  // cookie, ni collection.
  let shinyBook = { since: 0, sales: {}, read: 0 };
  let sharedOn = false;
  let sharedWrite = false; // un jeton : les lectures faites ici sont aussi déposées
  let sharedSig = "";
  let sharedSkipUntil = 0;
  const sharedAsked = new Map(); // id -> date de la dernière demande au serveur
  const sharedWanted = new Map(); // id -> âge maximal demandé (s)
  let sharedTimer = null;
  let sharedBusy = Promise.resolve();
  const sharedOut = [];
  let sharedPushTimer = null;
  const sharedStats = { who: "", served: 0, pushed: 0, error: "" };

  const shared = (message) => chrome.runtime.sendMessage(message)
    .then((reply) => reply || { error: "pas de réponse" })
    .catch((error) => ({ error: String((error && error.message) || error) }));
  const noteShared = (reply) => {
    sharedStats.error = reply.error || "";
    if (reply.who) sharedStats.who = reply.who;
    return !reply.error;
  };

  function wantShared(id) {
    if (!sharedOn || Date.now() < sharedSkipUntil) return;
    const asked = sharedAsked.get(id);
    if (asked && Date.now() - asked < SHARED_RECHECK_MS) return;
    // Première demande : toute lecture de la semaine (affichée grisée si elle a plus de 6 h). Ensuite, toutes les
    // 2 min tant que la carte attend : seulement une lecture fraîche, faite entre-temps par un autre participant.
    sharedWanted.set(id, (asked ? PRICE_TTL_MS : PRICE_KEEP_MS) / 1000);
    sharedTimer ||= setTimeout(askShared, 150); // les cartes d'une page arrivent ensemble : une seule demande
  }

  function askShared() {
    clearTimeout(sharedTimer);
    sharedTimer = null;
    if (!sharedWanted.size) return;
    const groups = new Map(); // âge maximal -> ids
    const now = Date.now();
    for (const [id, maxAge] of sharedWanted) {
      (groups.get(maxAge) || groups.set(maxAge, []).get(maxAge)).push(id);
      sharedAsked.set(id, now);
    }
    sharedWanted.clear();
    sharedBusy = sharedBusy.then(async () => {
      let changed = false;
      for (const [maxAge, ids] of groups) {
        for (let i = 0; i < ids.length; i += 100) {
          const reply = await shared({ type: "shared-get", ids: ids.slice(i, i + 100), maxAge });
          if (!noteShared(reply)) return;
          if (applySharedItems(reply.items)) changed = true;
        }
      }
      if (changed) {
        savePricesSoon();
        scheduleBadges();
      }
    });
  }

  // Lectures reçues du serveur : gardées si elles sont plus récentes que les nôtres. -> nombre de prix pris.
  function applySharedItems(items) {
    let taken = 0;
    for (const [id, item] of Object.entries(items || {})) {
      const mine = prices[id];
      if (mine && !mine.failed && mine.at >= item.read_at) continue; // la nôtre est aussi récente
      setPrice(id, { at: item.read_at, q: quotes(item.history), n: totalSales(item.history), by: item.read_by });
      sharedStats.served += 1;
      taken += 1;
    }
    return taken;
  }

  // Toute une liste de cartes demandée au serveur partagé (bilan de la collection) : 100 par requête, à la suite,
  // lectures de la semaine. Le bot y dépose ses lectures de la collection : c'est là que sont la plupart des prix.
  async function fillFromShared(ids) {
    if (!sharedOn) return 0;
    let taken = 0;
    for (let i = 0; i < ids.length; i += 100) {
      // force : ces cartes ont changé sur le serveur (syncShared), une demande récente ne couvre pas la nouvelle lecture.
      const reply = await shared({ type: "shared-get", ids: ids.slice(i, i + 100), maxAge: PRICE_KEEP_MS / 1000, force: true });
      if (!noteShared(reply)) break;
      taken += applySharedItems(reply.items);
    }
    if (taken) {
      savePricesSoon();
      scheduleBadges();
    }
    return taken;
  }

  // Ventes shiny : seulement les nouvelles depuis la dernière fois, au plus toutes les 10 min, tous onglets confondus.
  async function syncShiny() {
    if (!sharedOn) return;
    // La copie en mémoire suit celle des autres onglets (relais) : le carnet entier n'est relu que s'il est à rafraîchir.
    if (Date.now() - (shinyBook.read || 0) < SHINY_SYNC_MS) return;
    let book = await store.get(SHINY_KEY, shinyBook);
    if (Date.now() - (book.read || 0) < SHINY_SYNC_MS) return;
    await store.set(SHINY_KEY, { ...book, read: Date.now() });
    for (let page = 0; page < 10; page++) {
      const reply = await shared({ type: "shared-shiny", since: book.since });
      if (reply.error) return;
      book = { ...addShiny(book, reply.items), read: Date.now() };
      if (!reply.more) break;
    }
    shinyBook = book;
    await store.set(SHINY_KEY, book);
    scheduleBadges();
  }

  // La file attend la réponse du cache partagé avant de lire une carte sur le site.
  async function sharedIdle() {
    if (sharedTimer) askShared();
    await sharedBusy;
  }

  function pushShared(id, history, at) {
    if (!sharedWrite || !history || typeof history.by_rarity !== "object" || !history.by_rarity) return;
    sharedOut.push({ id, read_at: at, history: { computed_at: history.computed_at ?? null, by_rarity: history.by_rarity } });
    if (sharedOut.length >= 50) flushShared();
    else sharedPushTimer ||= setTimeout(flushShared, SHARED_PUSH_MS);
  }

  async function flushShared() {
    clearTimeout(sharedPushTimer);
    sharedPushTimer = null;
    while (sharedOut.length) {
      const reply = await shared({ type: "shared-put", items: sharedOut.splice(0, 100) });
      if (!noteShared(reply)) return; // serveur injoignable : ces lectures restent seulement chez nous
      sharedStats.pushed += reply.stored || 0;
    }
  }
  window.addEventListener("pagehide", () => { if (sharedOut.length) flushShared(); });

  function applySharedConfig(saved) {
    const cfg = sharedConfig(saved);
    // Signature du serveur et du jeton (fin du jeton seulement) : une synchronisation faite avec un autre serveur ou un
    // autre participant ne vaut pas pour celui-ci.
    sharedSig = cfg ? `${cfg.url}|${cfg.token.slice(-6)}` : "";
    sharedWrite = Boolean(cfg && cfg.token);
    const on = Boolean(cfg);
    if (on === sharedOn) return;
    sharedOn = on;
    sharedAsked.clear();
    if (on) for (const id of queue.keys()) wantShared(id); // cartes déjà en attente : d'abord le cache
  }

  // Sauvegarde groupée : au plus une écriture par seconde, mais jamais repoussée indéfiniment (une page fermée pendant
  // la lecture des cotes garde celles déjà lues).
  // Seules les parts du cache qui ont changé sont écrites (PRICE_KEYS, src/lib.js).
  let saveTimer = null;
  function savePricesSoon() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (!dirtyBuckets.size) return;
      const out = {};
      for (const b of dirtyBuckets) out[PRICE_KEYS[b]] = {};
      for (const [id, entry] of Object.entries(prices)) {
        const key = PRICE_KEYS[priceBucket(id)];
        if (out[key]) out[key][id] = entry;
      }
      dirtyBuckets.clear();
      chrome.storage.local.set(out).catch(() => {});
    }, 1000);
  }

  // Un autre onglet a écrit une part du cache : ses prix plus récents sont pris (pas besoin de relire ces cartes
  // ici), et la part est réécrite si elle n'a pas les nôtres.
  function mergeOtherTab(changes) {
    if (!pricesLoaded) return; // le démarrage lit le stockage tel qu'il est : rien à fondre avant
    if (changes[PRICES_RESET_KEY] && changes[PRICES_RESET_KEY].newValue) {
      prices = {};
      refused.clear();
      dirtyBuckets.clear();
      scheduleBadges();
      return;
    }
    let taken = 0;
    for (const [key, change] of Object.entries(changes)) {
      if (!key.startsWith(PRICE_PREFIX)) continue;
      const bucket = PRICE_KEYS.indexOf(key);
      if (bucket < 0) continue;
      const r = mergePriceBucket(prices, bucket, change.newValue || {}, Date.now(), PRICE_KEEP_MS);
      taken += r.taken;
      if (r.stale) dirtyBuckets.add(bucket);
    }
    if (dirtyBuckets.size) savePricesSoon();
    if (taken) scheduleBadges();
  }

  // Réponses de l'API recopiées par src/inject.js. On note seulement les cartes : leur prix n'est demandé que si
  // elles sont trouvées sur la page (voir badge), pas pour celles d'un échange ou d'une notification.
  function note(data) {
    for (const c of cardsIn(data)) {
      const key = norm(c.title);
      const entry = seen.get(key) || { id: c.id, title: c.title, rarities: new Set(), shiny: false, url: "" };
      if (c.url) entry.url = c.url;
      if (c.noImage !== undefined) entry.noImage = c.noImage;
      if (c.rarity) entry.rarities.add(c.rarity);
      if (c.shiny) entry.shiny = true;
      seen.set(key, entry);
    }
    for (const t of tradesIn(data)) trades.set(t.id, t);
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== "wme-page") return;
    if (event.data.kind === "supabase") {
      noteSupabaseAccess(event.data);
      return;
    }
    if (event.data.kind === "price-history") {
      fromSite(event.data.url, event.data.data);
      // Le site lit l'historique d'une carte quand on ouvre sa fiche : c'est la fiche ouverte (onglet Page).
      const sheet = /\/api\/marketplace\/cards\/([^/?#]+)\/price-history/.exec(String(event.data.url));
      if (sheet) lastSheet = { id: decodeURIComponent(sheet[1]), at: Date.now() };
      return;
    }
    if (event.data.kind === "profile") {
      const p = Array.isArray(event.data.data) ? event.data.data[0] : event.data.data;
      if (p && Number.isFinite(Number(p.packs_remaining))) siteProfile = { at: Date.now(), data: p };
      return;
    }
    if (event.data.kind === "achievements") {
      const progress = event.data.data && Array.isArray(event.data.data.progress) ? event.data.data.progress : null;
      if (progress) achievementProgress = { at: Date.now(), progress };
      return;
    }
    if (event.data.kind === "sales") {
      fromSiteSales(event.data.url, event.data.data);
      return;
    }
    note(event.data.data);
    noteOwnership(event.data.url, event.data.data);
    for (const a of auctionsIn(event.data.data)) {
      const key = `${a.cardId}|${a.rarity}`;
      const known = auctions.get(key);
      if (!known || !(known.endAt > Date.now()) || (a.endAt && a.endAt < known.endAt) || (known.endAt === a.endAt)) auctions.set(key, a);
    }
    scheduleBadges();
  });

  // Possession des cartes : ce que les réponses du site en disent, gardé d'une visite à l'autre. Une carte vendue ou
  // défaussée reste « possédée » jusqu'à ce qu'une réponse dise le contraire.
  let ownedTimer = null;
  function noteOwnership(url, data) {
    let changed = false;
    for (const [id, flag] of ownershipIn(data, url)) {
      if (owned.get(id) === flag) continue;
      owned.set(id, flag);
      changed = true;
    }
    if (changed && !ownedTimer) {
      ownedTimer = setTimeout(() => {
        ownedTimer = null;
        store.set(OWNED_KEY, Object.fromEntries([...owned].map(([id, flag]) => [id, flag ? 1 : 0])));
      }, 2000);
    }
  }

  const onMarket = () => /^\/(marketplace|market|marche)(\/|$)/.test(location.pathname);

  // Certaines pages (Collection globale) gardent leur réponse dans le sessionStorage de l'onglet et ne la redemandent
  // pas quand on y revient : aucune requête à écouter. On lit donc aussi ces copies (une seule fois chacune).
  const readCopies = new Set();
  function readSessionCopies() {
    let storage;
    try {
      storage = window.sessionStorage;
    } catch (_) {
      return; // stockage bloqué par le navigateur
    }
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key || !key.includes("/api/")) continue;
      const value = storage.getItem(key) || "";
      const tag = `${key}|${value.length}`;
      if (readCopies.has(tag) || value.length > 5e6) continue;
      readCopies.add(tag);
      try {
        const data = JSON.parse(value);
        note(data);
        noteOwnership(key, data);
      } catch (_) {
        // pas du JSON : ignoré
      }
    }
  }

  // ------------------------------------------------------------------ badges sur les cartes
  // Le site n'a pas de classe CSS stable pour une carte : on la retrouve par son titre. On parcourt les textes de la
  // page ; un texte égal au titre d'une carte connue est le nom de la carte, et sa « tuile » est le premier parent qui
  // contient une image et a des frères (une grille). Idée reprise de wm-qol (Kitsoune), qui résiste aux mises à jour.
  const OURS = ".wme-badge, .wme-trade, .wme-art, .wme-draft";

  // Taille de l'illustration d'une carte : les petites images (icônes des étiquettes…) ne comptent pas. Une « carte »
  // plus large que CARD_MAX_PX est en fait une fenêtre (la fiche d'une carte) : le titre de son en-tête n'a pas de badge.
  const ART_MIN_PX = 60;
  const CARD_MAX_PX = 480;
  const hasArt = (el) => [...el.querySelectorAll("img")].some((img) => img.getBoundingClientRect().width >= ART_MIN_PX);

  // Le badge de rareté de la tuile : un élément dont le texte est « SR », « L », « L✦ » (shiny)… C'est la rareté de
  // CET exemplaire, et son style sert de modèle au badge de prix. -> { rarity, shiny, el } ; el = null si introuvable.
  // Le « ✦ » d'un shiny peut être un caractère, un élément à part ou une icône (svg) : on remonte donc jusqu'au plus
  // grand élément qui ne contient que ce badge, et une icône dedans compte comme shiny si le site a dit que la carte
  // existe en shiny.
  const SHINY_MARK = /[✦✧✨★☆⭐+]/;
  const ownText = (el) => [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.nodeValue).join("");
  const rarityCode = (text) => {
    const raw = text.trim();
    const code = raw.toUpperCase().replace(/[^A-Z]/g, "");
    return raw.length <= 4 && rank(code) >= 0 ? code : "";
  };
  // Pendant un redessin (drawBadges), la rareté de chaque tuile n'est cherchée qu'une fois : badges, bilan d'un
  // échange et cartes de la page s'en servent tous.
  let rarityMemo = null;
  function tileRarity(tile, entry) {
    const memo = rarityMemo && rarityMemo.get(tile);
    if (memo) return memo;
    const found = findRarity(tile, entry);
    if (rarityMemo) rarityMemo.set(tile, found);
    return found;
  }
  function findRarity(tile, entry) {
    for (const el of tile.querySelectorAll("*")) {
      if (el.closest(OURS)) continue;
      const code = rarityCode(ownText(el));
      if (!code || rarityCode(el.textContent) !== code) continue;
      let badgeEl = el;
      while (badgeEl.parentElement && badgeEl.parentElement !== tile &&
        rarityCode(badgeEl.parentElement.textContent) === code) badgeEl = badgeEl.parentElement;
      const shiny = SHINY_MARK.test(badgeEl.textContent) || (entry.shiny && Boolean(badgeEl.querySelector("svg, img")));
      return { rarity: code, shiny, el: badgeEl };
    }
    return { rarity: entry.rarities.size === 1 ? [...entry.rarities][0] : "", shiny: false, el: null };
  }

  // Styles recopiés du badge de rareté : le prix a la même allure (couleurs, bordure, police, taille) que le « SR »
  // ou le « L » d'à côté, sur les petites cartes comme sur les grandes.
  const COPIED_STYLES = ["background-color", "background-image", "color", "border-top-width", "border-top-style",
    "border-top-color", "border-right-width", "border-right-style", "border-right-color", "border-bottom-width",
    "border-bottom-style", "border-bottom-color", "border-left-width", "border-left-style", "border-left-color",
    "border-radius", "font-family", "font-size", "font-weight", "line-height", "letter-spacing", "padding-top",
    "padding-right", "padding-bottom", "padding-left", "box-shadow", "text-shadow", "height", "box-sizing"];

  // Le style à donner au badge d'une tuile, mesuré AVANT toute écriture dans la page : mesurer après avoir écrit
  // oblige le navigateur à recalculer toute la mise en page, une fois par carte (des centaines sur la collection).
  // -> { styles: { propriété: valeur }, static: la tuile n'est pas positionnée }.
  function measureBadge(tile, rarityEl) {
    const styles = {};
    if (rarityEl) {
      const from = getComputedStyle(rarityEl);
      for (const prop of COPIED_STYLES) styles[prop] = from.getPropertyValue(prop);
      styles.display = "inline-flex";
      styles["align-items"] = "center";
      // Centré (styles.css), à la hauteur du badge de rareté. Les positions mesurées tiennent compte d'un agrandissement
      // au survol : on les ramène à la taille normale de la carte (offsetWidth ignore cet agrandissement).
      const tileBox = tile.getBoundingClientRect();
      const rarityBox = rarityEl.getBoundingClientRect();
      const scale = tileBox.width / (tile.offsetWidth || 1) || 1;
      const top = (rarityBox.top - tileBox.top) / scale - tile.clientTop;
      styles.top = `${Math.max(0, top).toFixed(1)}px`;
    } else {
      styles["font-size"] = `${badgeFontPx(tile).toFixed(1)}px`; // pas de badge de rareté : style par défaut (styles.css)
    }
    return { styles, static: getComputedStyle(tile).position === "static" };
  }
  // Seules les valeurs qui changent sont écrites : une page sans changement ne touche plus au style des badges.
  function applyStyles(el, styles) {
    for (const [prop, value] of Object.entries(styles)) if (el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value);
  }

  // La carte d'un titre : son plus petit parent qui contient aussi l'illustration. C'est l'élément que le site anime au
  // survol (il grandit, se soulève) : un badge posé dedans suit l'animation.
  function findTiles() {
    const tiles = new Map();
    // Nos propres éléments (badges, bilans) sont sautés d'un bloc, sous-arbre compris, au lieu de remonter les parents
    // de chaque texte de la page pour le vérifier.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeType === Node.TEXT_NODE ? NodeFilter.FILTER_ACCEPT
        : n.matches(OURS) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP),
    });
    const art = new Map(); // élément -> a une illustration (plusieurs titres partagent les mêmes parents)
    const artOf = (el) => (art.has(el) ? art.get(el) : art.set(el, hasArt(el)).get(el));
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!el) continue;
      const entry = seen.get(norm(node.nodeValue));
      if (!entry) continue;
      let cur = el;
      for (let i = 0; i < 10 && cur && cur !== document.body; i++, cur = cur.parentElement) {
        if (artOf(cur)) {
          if (cur.offsetWidth <= CARD_MAX_PX && !tiles.has(cur)) tiles.set(cur, entry);
          break;
        }
      }
    }
    // Une « carte » qui en contient une autre est en fait la grille (titre sans illustration à lui) : on l'écarte.
    // Chaque tuile marque celles qui la contiennent (ses ancêtres) : linéaire, là où tout comparer à tout coûtait
    // n² sur une page de plusieurs centaines de cartes.
    const grids = new Set();
    for (const t of tiles.keys()) {
      for (let up = t.parentElement; up && up !== document.body; up = up.parentElement) if (tiles.has(up)) grids.add(up);
    }
    return [...tiles].filter(([t]) => !grids.has(t));
  }

  // Taille du badge proportionnelle à la largeur de la carte : ~1/15 de la largeur, entre 8 et 14 px.
  // offsetWidth ignore l'agrandissement au survol (transform) : le badge grandit avec la carte, sans recalcul.
  const badgeFontPx = (tile) => Math.max(8, Math.min(14, tile.offsetWidth / 15));

  function badge(tile, entry, look) {
    const { rarity, shiny, el: rarityEl } = tileRarity(tile, entry);
    want(entry.id, "page", rarity);
    if (settings.images && entry.noImage === true) fillImage(tile, entry);
    const entryPrices = prices[entry.id];
    let text = "…";
    let tip = "Prix en cours de lecture";
    let state = "wait";
    let value = 0;
    let deal = null;
    let skewed = false;
    const isFresh = fresh(entryPrices);
    if (entryPrices && (isFresh || usable(entryPrices))) {
      const q = entryPrices.q[rarity];
      // Plus de 6 h : relu en arrière-plan ; affiché grisé seulement après 24 h.
      if (entryPrices.failed) {
        [text, tip, state] = ["?", `Prix illisible : ${entryPrices.failed}`, "none"];
      } else if (q && shiny) {
        // Le site ne donne aucun prix propre aux shiny : afficher celui de la carte ordinaire tromperait.
        [text, state] = ["✦ ?", "none"];
        tip = `Shiny : le site ne donne pas leur prix (${rarity} ordinaire ≈ ${wb(q.avg)}).`;
      } else if (q) {
        const grey = Date.now() - entryPrices.at >= GREY_AFTER_MS;
        // Prix fiable (assez de ventes dans la semaine) : le chiffre seul ; sinon « ≈ », à prendre avec prudence.
        const sure = reliable(q, settings.minWeekSales);
        // Prix faussé (une vente isolée hors de proportion) : le prix habituel, marqué « ⚠ » ; le chiffre du site au survol.
        skewed = Boolean(q.skewed);
        [text, state, value] = [q.skewed ? `⚠ ${wb(q.avg)}` : sure ? wb(q.avg) : `≈ ${wb(q.avg)}`, grey ? "old" : "ok", q.avg];
        // Marché : bonne affaire ou surcoté (#16, option), d'après la mise minimum de l'enchère affichée.
        const auction = settings.deals && onMarket() ? auctions.get(`${entry.id}|${rarity}`) : null;
        deal = auction && !shiny ? auctionDeal(auction, q.avg, sure) : null;
        const when = q.week >= currentWeek() ? "cette semaine" : `semaine du ${q.week.slice(8, 10)}/${q.week.slice(5, 7)}`;
        const by = entryPrices.by && entryPrices.by !== sharedStats.who ? ` par ${entryPrices.by}` : "";
        tip = `${rarity} · ${q.count} vente(s) ${when} · relevé il y a ${ago(Date.now() - entryPrices.at)}${by}`;
        if (q.skewed) tip += `\nPrix faussé : le site affiche ${wb(q.skewed.avg)} (${q.skewed.count} vente(s) la semaine du ` +
          `${q.skewed.week.slice(8, 10)}/${q.skewed.week.slice(5, 7)}, hors de proportion), écarté. Ici, le prix habituel.`;
        if (deal) tip += deal.kind === "deal" ? `\nBonne affaire : mise minimum ${-deal.pct} % sous le prix, fin bientôt.`
          : `\nSurcoté : mise minimum ${deal.pct} % au-dessus du prix.`;
      } else {
        [text, state] = [rarity ? "—" : "?", "none"];
        tip = rarity ? `Jamais vendue en ${rarity}.` : "Rareté non reconnue.";
      }
      if (!isFresh) tip += refused.get(entry.id) ? "\nRelecture refusée par le site : nouvel essai bientôt." : "\nRelecture en cours.";
    }
    // Shiny avec des ventes réelles connues : la dernière, à la place de « ✦ ? » (sans attendre la cote ordinaire).
    const sold = shiny ? shinyQuote(shinyBook, entry.id, rarity) : null;
    if (sold) {
      const date = (at) => new Date(at).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" });
      [text, state, value] = [`✦ ${wb(sold.price)}`, Date.now() - sold.at >= 7 * 24 * 3600e3 ? "old" : "ok", sold.price];
      const exact = (n) => n.toLocaleString("fr-FR");
      tip = `Shiny : dernière vente réelle ${exact(sold.price)} WB le ${date(sold.at)}.` +
        (sold.sales.length > 1 ? `\nAvant : ${sold.sales.slice(1).map((s) => `${exact(s.price)} (${date(s.at)})`).join(" · ")}` : "");
    }
    let el = tile.querySelector(":scope > .wme-badge");
    if (!el) {
      el = document.createElement("span");
      el.className = "wme-badge";
      if (look.static) tile.style.position = "relative";
      tile.append(el);
    }
    applyStyles(el, look.styles);
    if (rarityEl) {
      if (el.dataset.styled !== "rarity") el.dataset.styled = "rarity";
    } else if (el.dataset.styled) {
      delete el.dataset.styled;
    }
    if (el.textContent !== text) el.textContent = text;
    const attrs = { deal: deal ? `${deal.pct > 0 ? "+" : "−"}${Math.abs(deal.pct)} %` : "", dealKind: deal ? deal.kind : "",
      state, skewed: String(skewed) };
    for (const [k, v] of Object.entries(attrs)) if (el.dataset[k] !== v) el.dataset[k] = v;
    if (el.title !== tip) el.title = tip;
    return value;
  }

  // Prix d'un exemplaire pour le bilan d'un échange : null si inconnu (shiny, aucune vente, pas encore lu).
  // `allowOld` : un prix de plus de 6 h compte aussi (bilan d'un échange affiché, comme les badges grisés). Le récap
  // des paquets, lui, fige seulement un prix frais.
  function priceOf(item, allowOld = false) {
    if (item.shiny) { // jamais la moyenne du site (elle ne distingue pas les shiny) : la dernière vente shiny réelle
      const s = shinyQuote(shinyBook, item.id, item.rarity);
      return s ? s.price : null;
    }
    const entry = prices[item.id];
    const ok = entry && !entry.failed && (fresh(entry) || (allowOld && usable(entry)));
    const q = ok && entry.q[item.rarity];
    return q ? q.avg : null;
  }

  // ------------------------------------------------------------------ bilan d'un échange
  // Le bloc d'un échange : le plus petit élément qui contient une tuile de chaque côté de l'échange et AUCUNE tuile
  // d'une autre carte. Une même carte peut apparaître dans plusieurs échanges de la liste : on essaie chacune de ses
  // tuiles, et un bloc qui déborde sur un autre échange est écarté. Le bilan se pose juste après ce bloc.
  function tradeBlock(trade, tiles) {
    const ids = new Set(trade.sides.flatMap((s) => s.items.map((i) => i.id)));
    const mine = tiles.filter(([, entry]) => ids.has(entry.id)).map(([tile]) => tile);
    const others = tiles.filter(([, entry]) => !ids.has(entry.id)).map(([tile]) => tile);
    const sideTiles = trade.sides.filter((s) => s.items.length)
      .map((s) => tiles.filter(([, entry]) => s.items.some((i) => i.id === entry.id)).map(([tile]) => tile));
    if (sideTiles.length === 0 || sideTiles.some((list) => list.length === 0)) return null;
    let best = null;
    for (const start of mine) {
      for (let node = start.parentElement; node && node !== document.body; node = node.parentElement) {
        if (others.some((t) => node.contains(t))) break; // déborde sur une autre carte : trop haut
        if (sideTiles.every((list) => list.some((t) => node.contains(t)))) {
          if (!best || best.contains(node)) best = node;
          break;
        }
      }
    }
    return best;
  }

  // Un compte supprimé s'appelle « compte_supprime_<identifiant> » : on n'en garde que le sens.
  const who = (name) => (/^compte_supprime/i.test(String(name)) ? "Compte supprimé" : name);

  function tradeLine(trade) {
    const balance = tradeBalance(trade, (item) => priceOf(item, true));
    const side = (s) => `${who(s.name)} donne ≈ ${wb(s.cards)}` + (s.wb ? ` + ${wb(s.wb)} WB` : "") +
      (s.missing ? ` (${s.missing} carte${s.missing > 1 ? "s" : ""} sans prix)` : "");
    const [a, b] = balance.sides;
    const winner = who(balance.gain >= 0 ? a.name : b.name);
    const verdict = Math.abs(balance.gain) < 1 ? "échange équilibré" : `${winner} y gagne ≈ ${wb(Math.abs(balance.gain))}`;
    return { text: `${side(a)} · ${side(b)} → ${verdict}`, gain: balance.gain, incomplete: a.missing + b.missing > 0 };
  }

  // Fenêtres du site (fiche d'une carte, proposition d'échange) : un voile plein écran.
  const MODAL = "div.fixed.inset-0";

  // Bilans posés seulement sur la page des échanges, hors des fenêtres : dans la fenêtre « Échanger avec … », les
  // cartes de l'ami ressembleraient à un échange déjà fait qui les contient.
  let shownTrades = [];
  function drawTrades(allTiles) {
    const kept = new Set();
    shownTrades = [];
    const tiles = settings.trades !== false && location.pathname.startsWith("/trades") ? allTiles.filter(([tile]) => !tile.closest(MODAL)) : [];
    for (const trade of trades.values()) {
      const block = tradeBlock(trade, tiles);
      if (!block || !block.parentElement) continue;
      for (const side of trade.sides) for (const item of side.items) want(item.id, "urgent", item.rarity); // même sans tuile
      const line = tradeLine(trade);
      shownTrades.push(line.text);
      const selector = `.wme-trade[data-trade="${CSS.escape(trade.id)}"]`;
      let el = block.nextElementSibling && block.nextElementSibling.matches(selector) ? block.nextElementSibling : null;
      if (!el) {
        el = document.createElement("div");
        el.className = "wme-trade";
        el.dataset.trade = trade.id;
        block.after(el);
      }
      // Le bilan, puis (#26) le détail dépliable : chaque carte de chaque côté, titre complet, rareté et prix (le site
      // tronque les noms dans ses offres).
      const details = trade.sides.map((side) => `${who(side.name)} donne : ` + (side.items.length
        ? side.items.map((i) => `${i.title} ${i.rarity}${i.shiny ? " ✦" : ""} (${Number.isFinite(priceOf(i, true)) ? `≈ ${wb(priceOf(i, true))}` : "sans prix"})`).join(" · ")
        : "aucune carte") + (side.wb ? ` + ${wb(side.wb)} WB` : ""));
      const signature = [line.text, ...details].join("\n");
      if (el.dataset.text !== signature) {
        el.dataset.text = signature;
        const summary = Object.assign(document.createElement("summary"), { textContent: `Bilan : ${line.text}` });
        const box = document.createElement("details");
        box.append(summary, ...details.map((d) => Object.assign(document.createElement("div"), { className: "wme-trade-side", textContent: d })));
        const wasOpen = el.querySelector("details") && el.querySelector("details").open;
        box.open = Boolean(wasOpen);
        el.replaceChildren(box);
      }
      el.title = "Cartes au prix moyen du site, dans leur rareté, plus les WB ajoutés. Un shiny compte à sa dernière vente réelle, sinon il n'a pas de prix. Clic : le détail des cartes.";
      kept.add(el);
    }
    document.querySelectorAll(".wme-trade:not(.wme-draft)").forEach((el) => kept.has(el) || el.remove());
  }

  // ------------------------------------------------------------------ composition d'une offre (#50)
  // Fenêtre « Échanger avec … » du site : barre « Moi : 2 cartes · 150 wb » / « <ami> : 1 carte », onglets « Mes
  // cartes » / « Cartes de <ami> » (l'actif est souligné : border-b-2), et sous « Sélectionnées (n) » les cartes
  // choisies de l'onglet ouvert seulement. On retient celles de chaque côté au fil des onglets. Dans la barre : la
  // valeur de chaque côté, et dessous l'écart ; le détail carte par carte va au panneau (onglet Page). Repères relevés
  // dans le code de LeadOn/Wikimasters-Toolbox. Lecture seule : l'offre part toujours avec le bouton du site.
  const TRADE_COUNTS = /:\s*([\d\s]+)\s*cartes?(?:\s*·\s*([\d\s]+)\s*wb)?/i;
  let tradeDraft = null; // { modal, friend, mine: [cartes], theirs: [cartes] }
  let shownDraft = null; // bilan de l'offre pour le panneau
  const countOf = (text) => Number(String(text || "").replace(/\D/g, "")) || 0;

  function tradeWindow() {
    for (const modal of document.querySelectorAll(MODAL)) {
      const mineLabel = [...modal.querySelectorAll("span")].find((el) => /^Moi\s*:/.test(el.textContent.trim()));
      const bar = mineLabel && mineLabel.parentElement;
      const theirLabel = bar && [...bar.children].find((el) => el !== mineLabel && el.tagName === "SPAN" && !el.classList.contains("wme-draft") && TRADE_COUNTS.test(el.textContent));
      const mineTab = theirLabel && [...modal.querySelectorAll("button")].find((b) => /^Mes cartes/.test(b.textContent.trim()));
      if (!mineTab) continue;
      const active = [...mineTab.parentElement.children].find((b) => b.tagName === "BUTTON" && String(b.className).includes("border-b-2")) || null;
      const heading = [...modal.querySelectorAll("p")].find((p) => /^Sélectionnées\s*\(/.test(p.textContent.trim()));
      return { modal, bar, mineLabel, theirLabel, mineTab, active, friend: theirLabel.textContent.split(":")[0].trim(), selected: heading ? heading.parentElement : null };
    }
    return null;
  }

  // Petit élément à nous, posé une fois juste après `anchor` (et retrouvé ensuite par sa classe).
  function ourAfter(anchor, className, tag = "span") {
    const next = anchor.nextElementSibling;
    if (next && next.classList.contains(className)) return next;
    const el = Object.assign(document.createElement(tag), { className: `wme-draft ${className}` });
    anchor.after(el);
    return el;
  }
  const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

  function drawTradeDraft(tiles) {
    const w = settings.badges && settings.trades !== false ? tradeWindow() : null;
    if (!w) {
      tradeDraft = null;
      shownDraft = null;
      document.querySelectorAll(".wme-draft").forEach((el) => el.remove());
      return;
    }
    if (!tradeDraft || tradeDraft.modal !== w.modal || tradeDraft.friend !== w.friend) tradeDraft = { modal: w.modal, friend: w.friend, mine: [], theirs: [] };
    if (w.active) {
      const chosen = tiles.filter(([tile]) => w.selected && w.selected.contains(tile)).map(([tile, entry]) => {
        const { rarity, shiny } = tileRarity(tile, entry);
        return { id: entry.id, title: entry.title, rarity, shiny };
      });
      tradeDraft[w.active === w.mineTab ? "mine" : "theirs"] = chosen;
    }
    const side = (label, cards) => {
      const [, count, coins] = TRADE_COUNTS.exec(label.textContent) || [];
      let value = 0;
      let missing = 0;
      const list = cards.map((c) => {
        want(c.id, "urgent", c.rarity);
        const price = priceOf(c, true);
        if (Number.isFinite(price)) value += price;
        else missing += 1;
        return { title: c.title, rarity: c.rarity, shiny: c.shiny, price: Number.isFinite(price) ? price : null };
      });
      return { value, missing, wb: countOf(coins), count: countOf(count), seen: cards.length, cards: list };
    };
    const give = side(w.mineLabel, tradeDraft.mine);
    const get = side(w.theirLabel, tradeDraft.theirs);
    const total = (s) => s.value + s.wb;
    const gap = total(get) - total(give);
    const pct = total(give) > 0 ? Math.round((gap / total(give)) * 100) : null;
    shownDraft = { friend: w.friend, give, get, gap, pct };
    // Valeur de chaque côté, juste après son libellé dans la barre du site.
    const value = (s) => (s.seen < s.count ? `≈ ${wb(total(s))} (${s.count - s.seen} à voir)` : `≈ ${wb(total(s))}`) + (s.missing ? ` · ${s.missing} sans prix` : "");
    const mineValue = ourAfter(w.mineLabel, "wme-draft-value");
    const theirValue = ourAfter(w.theirLabel, "wme-draft-value");
    setText(mineValue, value(give));
    setText(theirValue, value(get));
    mineValue.title = "Tes cartes choisies, au prix moyen du site dans leur rareté, plus tes WB. « à voir » : ouvre l'onglet « Mes cartes » pour les compter.";
    theirValue.title = `Les cartes de ${w.friend} choisies, plus ses WB. « à voir » : ouvre l'onglet « Cartes de ${w.friend} » pour les compter.`;
    // L'écart, sous la barre.
    const verdict = ourAfter(w.bar, "wme-draft-gap", "div");
    const empty = !give.count && !get.count && !give.wb && !get.wb;
    setText(verdict, empty ? "" : Math.abs(gap) < 1 ? "Échange équilibré"
      : `${gap > 0 ? "En ta faveur" : `En faveur de ${w.friend}`} : ≈ ${wb(Math.abs(gap))}${pct !== null ? ` (${gap > 0 ? "+" : "−"}${Math.abs(pct)} %)` : ""}`);
    verdict.dataset.side = gap >= 0 ? "good" : "bad";
    verdict.hidden = empty;
    verdict.title = "Le détail carte par carte est dans le panneau de l'extension, onglet Page. L'offre part toujours avec le bouton du site.";
  }

  let badgeTimer = null;
  let pageCards = []; // cartes affichées (dernier passage de drawBadges) : [{ id, title, rarity, shiny }]
  const pickKeys = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
  let shownValue = 0;
  let shownTiles = 0;
  function scheduleBadges() {
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(drawBadges, 300);
  }

  // Sur un profil (vitrines), le prix n'apparaît qu'au survol de la carte : une vitrine se regarde.
  const hoverOnly = () => location.pathname.startsWith("/profile");

  // ------------------------------------------------------------------ collection complète (panneau : #18, #22)
  // Lue dans la base Supabase du site, comme le site lui-même : table user_cards (la base ne laisse voir que ses propres
  // cartes), 1000 exemplaires par requête, avec la session du joueur (cookie du site). Ce n'est pas une route de prix :
  // aucun quota de prix n'est entamé. Le jeton ne part que vers cette base.
  function noteSupabaseAccess({ base, apikey }) {
    if (!/^https:\/\/[a-z0-9]+\.supabase\.co\/rest\/v1\/$/.test(String(base)) || typeof apikey !== "string" || apikey.length > 400) return;
    store.set(SUPABASE_KEY, { base, apikey });
  }

  async function session(base) {
    const name = `sb-${new URL(base).hostname.split(".")[0]}-auth-token`;
    let s = sessionFromCookies(document.cookie, name);
    if (!s || s.expiresAt - Date.now() < 120e3) {
      // Une requête au site fait renouveler le cookie de session quand il expire bientôt.
      await siteFetch(location.origin + "/api/wikibidous", { credentials: "include" }).catch(() => {});
      s = sessionFromCookies(document.cookie, name);
    }
    if (!s) throw new Error("Session du site introuvable : recharge la page, connecté.");
    return s;
  }

  // Lecture de la base du site avec de nouveaux essais : une erreur passagère (réseau, délai du serveur, 429, 5xx) ne doit
  // pas faire échouer une collection de plusieurs dizaines de pages. Le jeton est relu à chaque essai (le cookie se
  // renouvelle seul) ; un 401 renouvelle la session une fois. Un refus définitif (400, 403, 404…) n'est pas répété.
  // -> le JSON de la réponse. label : ce qu'on lit, pour le message d'erreur.
  const SUPA_RETRY_MS = [1000, 3000, 8000];
  const SUPA_TIMEOUT_MS = 40e3;
  async function supaRead(access, query, { label = "Lecture de la base du site", method = "GET", body } = {}) {
    let renewed = false;
    for (let attempt = 0; ; attempt++) {
      let problem = "";
      let wait = SUPA_RETRY_MS[attempt];
      try {
        const { token } = await session(access.base);
        const response = await fetch(access.base + query, {
          method, credentials: "omit", signal: AbortSignal.timeout(SUPA_TIMEOUT_MS), body,
          headers: { apikey: access.apikey, authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
        });
        if (response.ok) {
          const data = await response.json().catch(() => undefined);
          if (data !== undefined) return data;
          problem = "réponse illisible";
        } else if (response.status === 401 && !renewed) {
          renewed = true;
          await siteFetch(location.origin + "/api/wikibidous", { credentials: "include" }).catch(() => {});
          continue;
        } else {
          const detail = await response.json().then((d) => String((d && (d.message || d.error)) || "").slice(0, 120)).catch(() => "");
          if (response.status === 401) throw Object.assign(new Error(`${label} : session expirée, recharge la page du site`), { final: true });
          if (response.status < 500 && response.status !== 429 && response.status !== 408) {
            throw Object.assign(new Error(`${label} refusée (HTTP ${response.status}${detail ? `, ${detail}` : ""})`), { final: true });
          }
          problem = `HTTP ${response.status}${detail ? `, ${detail}` : ""}`;
          const retryAfter = Number(response.headers.get("Retry-After")) * 1000;
          if (retryAfter > 0) wait = Math.min(retryAfter, 30e3);
        }
      } catch (error) {
        if (error && (error.final || /^Session du site/.test(error.message))) throw error;
        problem = error && error.name === "TimeoutError" ? "le site met trop de temps à répondre" : "pas de réponse du site (réseau ?)";
      }
      if (attempt >= SUPA_RETRY_MS.length) throw new Error(`${label} : ${problem}, après ${attempt + 1} essais`);
      await sleep(wait);
    }
  }

  let collectionReading = null;
  async function readCollection(force) {
    const cached = await store.get(COLLECTION_KEY, null);
    if (!force && cached && Date.now() - cached.at < COLLECTION_TTL_MS) return cached;
    collectionReading ||= (async () => {
      const access = await store.get(SUPABASE_KEY, null);
      if (!access) throw new Error("Accès à la collection pas encore repéré : recharge une page du site, puis réessaie.");
      const { userId } = await session(access.base);
      const rows = [];
      const titles = {};
      const scores = {}; // Q-Score (note sur 100) de chaque carte
      const ids = new Set();
      for (let page = 0; page < 60; page++) {
        const query = "user_cards?select=id,card_id,count,starred,is_shiny,snapshot_rarity,cards(wikipedia_title,rarity,image_url,hide_image,q_score)" +
          `&order=obtained_at.desc,id.asc&limit=1000&offset=${page * 1000}`;
        const batch = await supaRead(access, query, { label: "Lecture de la collection" });
        if (!Array.isArray(batch)) throw new Error("Réponse inattendue de la base du site");
        for (const r of batch) {
          if (!r || !r.card_id || ids.has(r.id)) continue; // ligne décalée par une écriture pendant la lecture
          ids.add(r.id);
          const card = r.cards || {};
          const rarity = String(r.snapshot_rarity || card.rarity || "").toUpperCase();
          // Image : 0 sans image (ou masquée par le site), 2 GIF, 1 autre (filtres #19).
          const image = card.hide_image || !card.image_url ? 0 : /\.gif(?:[?#]|$)/i.test(String(card.image_url)) ? 2 : 1;
          const row = [String(r.id), String(r.card_id), rarity, Math.max(1, Number(r.count) || 1), r.starred ? 1 : 0, r.is_shiny ? 1 : 0, image];
          const gif = image === 2 ? gifFile(card.image_url) : ""; // fichier Wikimedia, pour l'étiquette « GIF »
          rows.push(gif ? [...row, gif] : row);
          if (card.wikipedia_title) titles[r.card_id] = String(card.wikipedia_title);
          if (card.q_score !== null && card.q_score !== undefined && Number.isFinite(Number(card.q_score))) scores[r.card_id] = Number(card.q_score);
        }
        if (batch.length < 1000) break;
      }
      // Étiquettes (#63) : les miennes, puis leurs exemplaires étiquette par étiquette (une lecture globale dépasse le
      // délai du serveur, relevé par Toolbox), 3 à la fois. Un échec ne gêne pas la collection.
      const tags = {};
      const cardTags = {};
      let tagsError = "";
      try {
        const get = (query) => supaRead(access, query, { label: "Lecture des étiquettes" });
        for (const t of await get(`tags?select=id,name&user_id=eq.${encodeURIComponent(userId)}`)) if (t && t.id) tags[t.id] = String(t.name || t.id);
        const queue = Object.keys(tags);
        const worker = async () => {
          for (let id = queue.shift(); id; id = queue.shift()) {
            for (let page = 0; page < 30; page++) {
              const links = await get(`user_card_tags?select=user_card_id&tag_id=eq.${encodeURIComponent(id)}&order=user_card_id.asc&limit=1000&offset=${page * 1000}`);
              for (const l of links) if (l && l.user_card_id) (cardTags[l.user_card_id] ||= []).push(id);
              if (links.length < 1000) break;
            }
          }
        };
        await Promise.all([worker(), worker(), worker()]);
      } catch (error) {
        tagsError = String((error && error.message) || error);
      }
      const result = { at: Date.now(), rows, titles, scores, tags, cardTags, tagsError };
      await store.set(COLLECTION_KEY, result);
      // Possession exacte : les cartes de la collection sont à nous, les autres non (une carte vendue perd son ✓).
      const mine = new Set(rows.map((r) => r[1]));
      for (const id of owned.keys()) if (!mine.has(id)) owned.set(id, false);
      for (const id of mine) owned.set(id, true);
      store.set(OWNED_KEY, Object.fromEntries([...owned].map(([id, flag]) => [id, flag ? 1 : 0])));
      return result;
    })().finally(() => {
      collectionReading = null;
    });
    return collectionReading;
  }

  // Prix d'une carte dans une rareté pour les bilans : { avg, sure } ou null (inconnu, plus de 7 jours, jamais vendue).
  function cardPrice(cardId, rarity) {
    const entry = prices[cardId];
    const q = usable(entry) && entry.q[rarity];
    return q ? { avg: q.avg, sure: reliable(q, settings.minWeekSales) } : null;
  }

  // Synchronisation avec le serveur partagé, par différence : on demande ce qui a changé depuis la dernière fois
  // (identifiants et dates, une requête de 5000 au plus), puis seulement les historiques des cartes qui nous intéressent
  // (collection et souhaits) et que nous n'avons pas, ou plus anciennes. Au plus toutes les 5 min, et à chaque relecture.
  // Une seule synchronisation pour toutes ces cartes : la date de reprise vaut pour toutes.
  const SHARED_SYNC_MS = 5 * 60e3;
  let sharedFill = { at: 0, running: false, text: "" };

  async function interestIds() {
    const ids = new Set();
    const collection = await collectionView();
    if (collection) for (const row of collection.rows) if (!row[5]) ids.add(row[1]); // pas les shiny : sans prix propre
    if (wishCache) for (const w of wishCache.wishes) ids.add(w.id);
    return ids;
  }

  async function syncShared() {
    const interest = await interestIds();
    const saved = await store.get(SYNC_KEY, null);
    let since = saved && saved.sig === sharedSig ? Number(saved.since) || 0 : 0;
    const wanted = new Set();
    for (let page = 0; page < 50; page++) {
      const reply = await shared({ type: "shared-changes", since });
      if (!noteShared(reply)) throw new Error(reply.error);
      const items = reply.items || [];
      for (const [id, readAt] of items) {
        const mine = prices[id];
        if (interest.has(id) && !(mine && !mine.failed && mine.at >= readAt)) wanted.add(id);
      }
      since = reply.more && items.length ? items[items.length - 1][1] - 1 : reply.now;
      if (!reply.more) break;
    }
    const taken = await fillFromShared([...wanted]);
    await store.set(SYNC_KEY, { since, sig: sharedSig });
    return taken;
  }

  function startSharedFill(force) {
    if (!sharedOn || sharedFill.running || (!force && Date.now() - sharedFill.at < SHARED_SYNC_MS)) return;
    sharedFill = { ...sharedFill, at: Date.now(), running: true };
    syncShared().then((taken) => {
      sharedFill = { ...sharedFill, running: false, text: `Prix partagés : ${taken} prix reçu(s) à la dernière synchronisation (${time()}).` };
    }, (error) => {
      sharedFill = { ...sharedFill, running: false, text: `Prix partagés : ${(error && error.message) || "serveur injoignable"}.` };
    });
  }
  const time = () => new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

  // Liste de souhaits (#21), lue dans la même base : table wishlist_items (ses propres souhaits), gardée 30 min.
  let wishCache = null;
  async function readWishlist(force) {
    if (!force && wishCache && Date.now() - wishCache.at < 30 * 60e3) return wishCache.wishes;
    const access = await store.get(SUPABASE_KEY, null);
    if (!access) throw new Error("Accès à la base pas encore repéré : recharge une page du site, puis réessaie.");
    const wishes = [];
    const ids = new Set();
    for (let page = 0; page < 20; page++) {
      const batch = await supaRead(access, `wishlist_items?select=card_id,cards(wikipedia_title)&order=card_id.asc&limit=1000&offset=${page * 1000}`,
        { label: "Lecture de la liste de souhaits" });
      if (!Array.isArray(batch)) throw new Error("Réponse inattendue de la base du site");
      for (const w of batch) {
        if (!w || !w.card_id || ids.has(w.card_id)) continue;
        ids.add(w.card_id);
        wishes.push({ id: String(w.card_id), title: String((w.cards && w.cards.wikipedia_title) || w.card_id) });
      }
      if (batch.length < 1000) break;
    }
    wishCache = { at: Date.now(), wishes };
    return wishes;
  }

  // Amis qui ont mes cartes souhaitées : la route du catalogue du site avec son filtre « Ma liste de souhaits »
  // (wishlist=1), comme sa page « Toutes les cartes ». Chaque page de 50 cartes donne aussi friendOwners (les amis qui
  // ont chaque carte) : on cherche mes souhaits chez mes amis, au lieu de lire leurs collections entières. Une page par
  // seconde, autant de pages que de souhaits (25 au plus). Gardé 30 min.
  let wishOwnersCache = null; // { at, owners: { carte: [...] }, given (le site a donné friendOwners) }
  let wishOwnersReading = null;
  let wishOwnersError = "";
  let wishOwnersTried = 0; // dernière tentative : après un refus, pas de nouvel essai automatique avant 5 min
  async function readWishOwners(force) {
    if (!force && wishOwnersCache && Date.now() - wishOwnersCache.at < 30 * 60e3) return wishOwnersCache;
    if (!wishOwnersReading) wishOwnersTried = Date.now();
    wishOwnersReading ||= (async () => {
      const wishes = await readWishlist(force);
      const wanted = new Set(wishes.map((w) => w.id));
      const owners = {};
      let given = false;
      const pages = Math.min(25, Math.ceil(wishes.length / 50) + 1);
      for (let page = 1; page <= pages && wanted.size; page++) {
        if (page > 1) await sleep(1000);
        const response = await siteFetch(`${location.origin}/api/cards?page=${page}&sort=rarity&wishlist=1`, { credentials: "include" });
        if (!response.ok) {
          const body = await response.text().catch(() => "");
          throw new Error(siteLimit(response.status, body) ? "le site limite les lectures : réessaie plus tard" : `catalogue refusé par le site (HTTP ${response.status})`);
        }
        const data = await response.json();
        note(data);
        noteOwnership("/api/cards", data);
        if (data && data.friendOwners && typeof data.friendOwners === "object") given = true;
        for (const [id, list] of Object.entries(friendOwnersIn(data))) if (wanted.has(id)) owners[id] = list;
        if (!(Array.isArray(data && data.cards) && data.cards.length >= 50)) break;
      }
      wishOwnersCache = { at: Date.now(), owners, given };
      wishOwnersError = "";
      return wishOwnersCache;
    })().catch((error) => {
      wishOwnersError = String((error && error.message) || error);
      throw error;
    }).finally(() => {
      wishOwnersReading = null;
    });
    return wishOwnersReading;
  }

  // Exemplaires d'une carte dans la collection lue d'un ami (Filtres), si elle couvre ces raretés ; sinon null.
  const friendRowsOf = (cardId) => (username, rarities) => {
    const f = friendCache.get(String(username).toLowerCase());
    if (!f || Date.now() - f.at > COLLECTION_TTL_MS) return null;
    if (!(rarities.length ? rarities : RARITIES).every((r) => f.rarities.includes(r))) return null;
    return f.rows.filter((r) => r[1] === cardId);
  };

  async function panelWishlist(refresh) {
    let wishes = await readWishlist(refresh);
    if (settings.wishPrune) {
      await pruneWishlist();
      wishes = await readWishlist(false);
    }
    const prunedLog = await store.get(WISH_PRUNED_KEY, []);
    startSharedFill(refresh); // les souhaits font partie des cartes synchronisées (en arrière-plan)
    const stale = !wishOwnersCache || Date.now() - wishOwnersCache.at > 30 * 60e3;
    if (refresh || (stale && !(wishOwnersError && Date.now() - wishOwnersTried < 5 * 60e3))) readWishOwners(refresh).catch(() => {});
    const summary = wishlistSummary(wishes, (id) => (usable(prices[id]) ? prices[id].q : null), (id) => owned.get(id));
    const known = wishOwnersCache && wishOwnersCache.given ? wishOwnersCache.owners : null;
    for (const item of summary.items) item.friends = known ? wishOwners(known[item.id], friendRowsOf(item.id)) : null;
    return { ...summary, prune: settings.wishPrune,
      pruned: { count: prunedLog.length, titles: prunedLog.slice(0, 20).map((w) => w.title), error: wishPruneError }, friends: { reading: Boolean(wishOwnersReading), at: wishOwnersCache && wishOwnersCache.at,
      given: Boolean(wishOwnersCache && wishOwnersCache.given), error: wishOwnersError } };
  }

  // Accès à la base du site pour une écriture : adresse, en-têtes de session et mon identifiant.
  async function supaAccess() {
    const access = await store.get(SUPABASE_KEY, null);
    if (!access) throw new Error("Accès à la collection pas encore repéré : recharge une page du site, puis réessaie.");
    const { token, userId } = await session(access.base);
    return { base: access.base, apikey: access.apikey, userId, headers: { apikey: access.apikey, authorization: `Bearer ${token}` } };
  }
  async function supaWrite(method, query, body, prefer = "return=minimal") {
    const a = await supaAccess();
    return fetch(a.base + query, {
      method, credentials: "omit",
      headers: { ...a.headers, prefer, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  // Souhaits possédés retirés (réglage wishPrune, onglet Souhaits) : la même écriture que le bouton « Retirer » de la
  // page Souhaits du site (wishlist_items, user_id + card_id in (…)). Une carte possédée dans n'importe quelle rareté,
  // d'après la possession connue du site. ids : seulement ces cartes (un paquet ouvert) ; sinon toute la liste.
  // Chaque carte retirée est notée : « Remettre » les rajoute toutes (restoreWishlist).
  const WISH_PRUNED_KEY = "wmWishPruned"; // [{ id, title, at }], les plus récentes d'abord
  let wishPruneError = "";
  let wishPruning = Promise.resolve(0);
  function pruneWishlist(ids) {
    wishPruning = wishPruning.then(async () => {
      if (!settings.wishPrune) return 0;
      const wishes = await readWishlist(false);
      const pool = ids ? new Set(ids.map(String)) : null;
      const gone = wishes.filter((w) => owned.get(w.id) === true && (!pool || pool.has(w.id)));
      if (!gone.length) return 0;
      const a = await supaAccess();
      for (let i = 0; i < gone.length; i += 100) {
        const chunk = gone.slice(i, i + 100);
        const response = await supaWrite("DELETE", `wishlist_items?user_id=eq.${encodeURIComponent(a.userId)}&card_id=in.(${chunk.map((w) => encodeURIComponent(w.id)).join(",")})`);
        if (!response.ok) throw new Error(`Retrait de la liste de souhaits refusé (HTTP ${response.status})`);
        const done = new Set(chunk.map((w) => w.id));
        if (wishCache) wishCache.wishes = wishCache.wishes.filter((w) => !done.has(w.id));
        const log = await store.get(WISH_PRUNED_KEY, []);
        await store.set(WISH_PRUNED_KEY, [...chunk.map((w) => ({ id: w.id, title: w.title, at: Date.now() })), ...log].slice(0, 5000));
      }
      wishPruneError = "";
      return gone.length;
    }).catch((error) => {
      wishPruneError = String((error && error.message) || error);
      return 0;
    });
    return wishPruning;
  }

  // « Remettre » : coupe le réglage et rajoute à la liste toutes les cartes retirées, comme l'ajout en lot du site
  // (wishlist_items, on_conflict user_id,card_id, doublons ignorés). -> nombre de cartes remises
  async function restoreWishlist() {
    settings.wishPrune = false;
    await store.set("settings", settings);
    await wishPruning;
    let log = await store.get(WISH_PRUNED_KEY, []);
    const ids = [...new Set(log.map((w) => w.id))];
    if (!ids.length) return 0;
    const a = await supaAccess();
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const response = await supaWrite("POST", "wishlist_items?on_conflict=user_id,card_id", chunk.map((id) => ({ user_id: a.userId, card_id: id })),
        "resolution=ignore-duplicates,return=minimal");
      if (!response.ok) throw new Error(`Ajout à la liste de souhaits refusé (HTTP ${response.status})`);
      const done = new Set(chunk);
      log = log.filter((w) => !done.has(w.id));
      await store.set(WISH_PRUNED_KEY, log);
    }
    wishCache = null; // relue au prochain affichage
    return ids.length;
  }

  // ------------------------------------------------------------------ étiquettes automatiques
  // Thèmes lus sur Wikidata (règles src/themes.js, ceux cochés par le joueur) sur l'exemplaire gardé de chaque carte,
  // « Doublon » sur ses autres exemplaires, « GIF » sur l'exemplaire gardé d'une carte animée (src/lib.js, tagPlan).
  // D'abord un aperçu (cartes et étiquettes, rien n'est écrit), puis la pose sur demande ; le passage automatique (toutes
  // les 6 h) pose directement. Les étiquettes cochées qui manquent sur le site sont créées à la pose (table tags, comme
  // le bouton « Nouvelle étiquette » du site). Écritures dans user_card_tags, comme l'éditeur d'étiquettes du site, par
  // lots de 100 ; aucune requête aux routes /api du site. Wikipédia et Wikidata : src/wikidata.js.
  const THEMES_KEY = "wmThemes";            // { version, matches: { titre: { f, t } }, missing: { titre: date } }
  const PARENTS_KEY = "wmWikidataParents";  // { P279: { Q: [parents] }, P171: {…} } (src/lib.js, hierarchy)
  const FRAMES_KEY = "wmGifFrames";         // { fichier: nombre d'images }
  const TAG_RUN_KEY = "wmTagRun";           // dernière pose : { at, running, beat, added, removed, created, error, preview }
  const TAG_DUPLICATE = "Doublon";
  const TAG_GIF = "GIF";
  const TAG_COLORS = { [TAG_DUPLICATE]: "#6b7280", [TAG_GIF]: "#a855f7" };
  const TAG_EVERY_MS = 6 * 3600e3;          // passage automatique au plus toutes les 6 h
  const MISSING_RETRY_MS = 7 * 86400e3;     // article sans élément Wikidata : relu après 7 jours
  const TAG_GAP_MS = 300;                   // entre deux écritures
  const TAG_PREVIEW_TTL_MS = 30 * 60e3;     // un aperçu plus ancien est refait avant la pose
  const PREVIEW_CARDS = 500;                // cartes montrées par étiquette dans l'aperçu
  const THEME_NAMES = WME_THEMES.themes.map((t) => t.name);
  let tagJob = null; // { running, mode, phase, done, total, added, removed, created, error, preview, pending, at }

  const tagOptions = (o = settings.autoTags || {}) => ({
    themes: Array.isArray(o.themes) ? THEME_NAMES.filter((n) => o.themes.includes(n)) : [],
    duplicate: Boolean(o.duplicate), gif: Boolean(o.gif), auto: Boolean(o.auto),
  });
  const anyTag = (o) => Boolean(o.themes.length || o.duplicate || o.gif);
  function wantedTags(opts) {
    return [...opts.themes, ...(opts.duplicate ? [TAG_DUPLICATE] : []), ...(opts.gif ? [TAG_GIF] : [])];
  }
  const tagIds = (tags) => {
    const ids = {};
    for (const [id, name] of Object.entries(tags || {})) ids[tagKey(name)] ||= id;
    return ids;
  };
  async function siteTags(a) {
    const list = await supaRead(a, `tags?select=id,name&user_id=eq.${encodeURIComponent(a.userId)}`, { label: "Lecture des étiquettes" });
    return Object.fromEntries((Array.isArray(list) ? list : []).filter((t) => t && t.id).map((t) => [t.id, String(t.name || "")]));
  }

  // Ce que Wikidata dit de chaque titre (src/lib.js, themeMatches), indépendant des thèmes cochés : corrections des
  // règles, sinon le classement gardé ; les titres pas encore classés sont lus, 50 à la fois, gardés après chaque lot.
  // -> { titre: { f, t } } (absent : pas encore classé)
  async function classifyTitles(titles, progress, failed) {
    const rules = WME_THEMES;
    const saved = await store.get(THEMES_KEY, null);
    const known = saved && saved.version === rules.VERSION && saved.matches ? saved : { version: rules.VERSION, matches: {}, missing: {} };
    const tree = hierarchy(await store.get(PARENTS_KEY, {}));
    const targets = themeTargets(rules);
    const fixed = (t) => Object.hasOwn(rules.corrections, t);
    const todo = [...titles].filter((t) => !fixed(t) && !Object.hasOwn(known.matches, t) &&
      !(known.missing[t] && Date.now() - known.missing[t] < MISSING_RETRY_MS)).sort();
    progress(0, todo.length);
    for (let i = 0; i < todo.length; i += 50) {
      const chunk = todo.slice(i, i + 50);
      try {
        const items = await WMW.qids(chunk);
        const found = await WMW.claims(Object.values(items).filter(Boolean));
        await WMW.fill(tree, Object.values(found), () => store.set(PARENTS_KEY, tree.parents));
        for (const t of chunk) {
          const c = items[t] && found[items[t]];
          if (!c) {
            known.missing[t] = Date.now();
            continue;
          }
          delete known.missing[t];
          known.matches[t] = themeMatches(tree.facts(c, targets), rules);
        }
      } catch (error) {
        // Les cartes déjà classées servent ; les autres seront lues au passage suivant.
        failed(`${String((error && error.message) || error)}. ${todo.length - i} carte(s) pas encore classée(s)`);
        break;
      }
      await store.set(THEMES_KEY, known);
      progress(i + chunk.length, todo.length);
    }
    const out = {};
    for (const t of titles) {
      if (fixed(t)) out[t] = { f: rules.corrections[t], t: rules.corrections[t] };
      else if (Object.hasOwn(known.matches, t)) out[t] = known.matches[t];
      else if (known.missing[t]) out[t] = { f: [], t: [] };
    }
    return out;
  }

  // Nombre d'images des GIF de la collection, gardé ; un fichier introuvable sera relu au passage suivant.
  async function knownFrames(groups, failed) {
    const frames = await store.get(FRAMES_KEY, {});
    const todo = [...new Set([...groups.values()].flat().filter((c) => c.image === 2 && c.gif && !Object.hasOwn(frames, c.gif)).map((c) => c.gif))];
    if (todo.length) {
      try {
        for (const [file, n] of Object.entries(await WMW.gifFrames(todo))) if (n !== null) frames[file] = n;
        await store.set(FRAMES_KEY, frames);
      } catch (error) {
        failed(`${String((error && error.message) || error)}. GIF pas tous vérifiés`);
      }
    }
    return frames;
  }

  // Collection lue, cartes classées, plan calculé, rien d'écrit. -> { at, opts, collection, add, remove, create }
  // add / remove : [[nom d'étiquette, [exemplaires], [cartes { title, rarity, shiny }]]]
  async function planTags(job, opts) {
    const collection = await readCollection(true);
    if (collection.tagsError) throw new Error(`Étiquettes illisibles : ${collection.tagsError}`);
    const names = collection.tags || {};
    const cardTags = collection.cardTags || (collection.cardTags = {});
    const groups = copiesByCard(collection.rows, collection.titles, (copy) => (cardTags[copy] || []).map((id) => names[id] || ""));
    const themes = {};
    if (opts.themes.length) {
      job.phase = "Classement des cartes sur Wikidata";
      const titles = new Set([...groups.values()].map((copies) => copies[0].title).filter(Boolean));
      const matches = await classifyTitles(titles, (done, total) => { job.done = done; job.total = total; job.beat(); },
        (text) => job.warnings.push(text));
      for (const [title, match] of Object.entries(matches)) themes[title] = pickThemes(match, WME_THEMES, opts.themes);
    }
    if (opts.gif) job.phase = "Lecture des GIF sur Wikipédia";
    const frames = opts.gif ? await knownFrames(groups, (text) => job.warnings.push(text)) : {};
    const plan = tagPlan(groups, themes, { duplicate: opts.duplicate ? TAG_DUPLICATE : "", gif: opts.gif ? TAG_GIF : "", frames,
      removable: WME_THEMES.themes.filter((t) => t.removable && opts.themes.includes(t.name)).map((t) => t.name) });
    const byName = (list) => {
      const out = new Map();
      for (const [c, name] of list) {
        if (!out.has(name)) out.set(name, { copies: new Set(), cards: [] });
        const entry = out.get(name);
        if (entry.copies.has(c.copy)) continue;
        entry.copies.add(c.copy);
        entry.cards.push({ title: c.title, rarity: c.rarity, shiny: c.shiny });
      }
      return [...out].map(([name, e]) => [name, [...e.copies], e.cards]);
    };
    const ids = tagIds(names);
    const add = byName(plan.add);
    return { at: Date.now(), opts, collection, add, remove: byName(plan.remove).filter(([name]) => ids[tagKey(name)]),
      create: add.map(([name]) => name).filter((name) => !ids[tagKey(name)]) };
  }

  // Résumé d'un plan pour le panneau : par étiquette, combien et quelles cartes (les PREVIEW_CARDS premières).
  const previewOf = (pending, max = PREVIEW_CARDS) => ({
    create: pending.create,
    tags: [...pending.add.map((e) => ["add", ...e]), ...pending.remove.map((e) => ["remove", ...e])]
      .map(([action, tag, copies, cards]) => ({ action, tag, count: copies.length,
        cards: [...cards].sort((a, b) => a.title.localeCompare(b.title, "fr")).slice(0, max) })),
  });

  // Pose : crée les étiquettes qui manquent, puis retraits et ajouts par lots de 100.
  async function applyTags(job, pending) {
    job.phase = "Pose des étiquettes";
    const a = await supaAccess();
    let tags = await siteTags(a);
    let ids = tagIds(tags);
    const toCreate = pending.add.map(([name]) => name).filter((name) => !ids[tagKey(name)]);
    for (const name of toCreate) {
      const rule = WME_THEMES.themes.find((t) => t.name === name);
      const label = rule && rule.emoji ? `${rule.emoji} ${name}` : name;
      const response = await supaWrite("POST", "tags", { user_id: a.userId, name: label, color: (rule && rule.color) || TAG_COLORS[name] || "#6b7280" });
      if (!response.ok && response.status !== 409) throw new Error(`Création de l'étiquette « ${label} » refusée (HTTP ${response.status})`);
      job.created.push(label);
      await sleep(TAG_GAP_MS);
    }
    if (toCreate.length) {
      tags = await siteTags(a);
      ids = tagIds(tags);
      pending.collection.tags = tags;
    }
    const cardTags = pending.collection.cardTags;
    job.done = 0;
    job.total = [...pending.remove, ...pending.add].reduce((n, [, copies]) => n + copies.length, 0);
    for (const [name, copies] of pending.remove) {
      const tag = ids[tagKey(name)];
      if (!tag) continue;
      for (let i = 0; i < copies.length; i += 100) {
        const chunk = copies.slice(i, i + 100);
        const response = await supaWrite("DELETE", `user_card_tags?tag_id=eq.${encodeURIComponent(tag)}&user_card_id=in.(${chunk.map(encodeURIComponent).join(",")})`);
        if (!response.ok) throw new Error(`Retrait d'étiquette refusé (HTTP ${response.status})`);
        for (const c of chunk) cardTags[c] = (cardTags[c] || []).filter((t) => t !== tag);
        job.removed += chunk.length;
        job.done += chunk.length;
        await job.beat();
        await sleep(TAG_GAP_MS);
      }
    }
    for (const [name, copies] of pending.add) {
      const tag = ids[tagKey(name)];
      if (!tag) throw new Error(`Étiquette « ${name} » introuvable après sa création.`);
      for (let i = 0; i < copies.length; i += 100) {
        const chunk = copies.slice(i, i + 100);
        let response = await supaWrite("POST", "user_card_tags", chunk.map((c) => ({ user_card_id: c, tag_id: tag })));
        if (response.status === 409) {
          // Une des cartes l'a déjà (posée entre-temps) : le lot entier est refusé, on reprend une par une.
          for (const c of chunk) {
            response = await supaWrite("POST", "user_card_tags", { user_card_id: c, tag_id: tag });
            if (!response.ok && response.status !== 409) break;
            await sleep(TAG_GAP_MS);
          }
        }
        if (!response.ok && response.status !== 409) throw new Error(`Pose d'étiquette refusée (HTTP ${response.status})`);
        for (const c of chunk) if (!(cardTags[c] || []).includes(tag)) (cardTags[c] ||= []).push(tag);
        job.added += chunk.length;
        job.done += chunk.length;
        await job.beat();
        await sleep(TAG_GAP_MS);
      }
    }
    await store.set(COLLECTION_KEY, pending.collection); // les filtres voient tout de suite les nouvelles étiquettes
  }

  function newTagJob(mode) {
    const job = { running: true, mode, phase: "Lecture de la collection", done: 0, total: 0, added: 0, removed: 0, created: [], warnings: [], error: "",
      preview: null, pending: null, at: Date.now() };
    // Verrou entre onglets pour le passage automatique : seulement pendant une pose.
    job.beat = () => (job.mode === "apply" ? store.set(TAG_RUN_KEY, { at: job.at, running: true, beat: Date.now() }) : Promise.resolve());
    return job;
  }
  function finishTagJob(job, work) {
    work.catch((error) => {
      job.error = `${job.phase} : ${String((error && error.message) || error)}`;
    }).finally(() => {
      job.running = false;
      if (job.mode !== "apply") return;
      job.phase = job.error ? "Arrêté" : "Terminé";
      const preview = job.preview ? { create: job.preview.create, tags: job.preview.tags.map((t) => ({ ...t, cards: t.cards.slice(0, 50) })) } : null;
      store.set(TAG_RUN_KEY, { at: Date.now(), running: false, added: job.added, removed: job.removed, created: job.created, warnings: job.warnings, error: job.error, preview });
    });
    return job;
  }

  // Aperçu (apply false) ou passage complet (apply true : passage automatique).
  function autoTag({ apply = false } = {}) {
    if (tagJob && tagJob.running) return tagJob;
    const opts = tagOptions();
    const job = tagJob = newTagJob(apply ? "apply" : "preview");
    return finishTagJob(job, (async () => {
      if (!anyTag(opts)) throw new Error("Coche au moins une étiquette.");
      await job.beat();
      const pending = await planTags(job, opts);
      job.preview = previewOf(pending);
      if (!apply) {
        job.pending = pending;
        job.phase = "Aperçu";
        return;
      }
      await applyTags(job, pending);
    })());
  }

  // « Poser ces étiquettes » : le plan de l'aperçu, s'il est récent et que les options n'ont pas changé.
  function applyPending() {
    if (tagJob && tagJob.running) return tagJob;
    const prev = tagJob;
    if (!prev || !prev.pending || Date.now() - prev.pending.at > TAG_PREVIEW_TTL_MS) throw new Error("Aperçu trop ancien : clique de nouveau sur « Voir les étiquettes à poser ».");
    if (JSON.stringify({ ...prev.pending.opts, auto: false }) !== JSON.stringify({ ...tagOptions(), auto: false })) throw new Error("Cases changées depuis l'aperçu : refais l'aperçu.");
    const job = tagJob = newTagJob("apply");
    job.preview = prev.preview;
    return finishTagJob(job, (async () => {
      await job.beat();
      await applyTags(job, prev.pending);
    })());
  }

  // Passage automatique (option « toutes les 6 h ») : un onglet du site visible, pas d'autre pose en cours ailleurs.
  async function maybeAutoTag() {
    const o = tagOptions();
    if (!o.auto || !anyTag(o) || (tagJob && tagJob.running) || document.hidden) return;
    const last = await store.get(TAG_RUN_KEY, null);
    if (last && (last.running ? Date.now() - (last.beat || 0) < 3 * 60e3 : Date.now() - last.at < TAG_EVERY_MS)) return;
    autoTag({ apply: true });
  }

  async function tagStatus() {
    const cached = await collectionView();
    const ids = cached && cached.tags ? tagIds(cached.tags) : null;
    const opts = tagOptions();
    const job = tagJob ? (({ pending, beat, ...rest }) => ({ ...rest, ready: Boolean(pending) }))(tagJob) : null;
    return { options: opts, themes: WME_THEMES.themes.map((t) => ({ name: t.name, color: t.color })), job, last: await store.get(TAG_RUN_KEY, null),
      missing: ids ? wantedTags(opts).filter((n) => !ids[tagKey(n)]) : null };
  }

  async function loadWishPrices() {
    const wishes = await readWishlist(false);
    let count = 0;
    for (const w of wishes) if (!usable(prices[w.id])) { want(w.id, "background"); count += 1; }
    return count;
  }

  // Prix d'une carte pour les filtres : jamais vendue (relevé récent sans vente dans cette rareté), prix, ou inconnu.
  function cardPriceInfo(cardId, rarity) {
    const entry = prices[cardId];
    if (!usable(entry)) return { state: "unknown" };
    const q = entry.q[rarity];
    return q ? { state: "price", avg: q.avg, sure: reliable(q, settings.minWeekSales) } : { state: "never" };
  }

  // Filtres (#19) sur ma collection ou celle d'un ami déjà lue (readFriend). Chaque ligne porte aussi les autres
  // exemplaires de la carte (raretés des doublons) et, pour ma collection, l'exemplaire qu'on peut mettre en vente.
  async function panelFilter(criteria = {}) {
    const wished = criteria.wished ? new Set((await readWishlist(false)).map((w) => w.id)) : new Set();
    const isWished = (id) => wished.has(id);
    if (criteria.source === "*") return filterAllFriends(criteria, isWished);
    if (criteria.source && criteria.source !== "me") {
      const friend = friendCache.get(criteria.source.toLowerCase());
      const needsCollection = criteria.duplicates || criteria.noImage || criteria.gif || (criteria.tags || []).length || criteria.untagged;
      if (criteria.wished && !(friend && needsCollection)) return wishedAtFriend(criteria);
      if (!friend) throw new Error(`Collection de ${criteria.source} pas encore lue : clique sur « Lire sa collection ».`);
      if (friend.tagsMissing && ((criteria.tags || []).length || criteria.untagged)) throw new Error(`Le site n'a pas donné les étiquettes de ${friend.pseudo}.`);
      const result = filterCollection(friend.rows, friend.titles, cardPriceInfo, { ...criteria, advice: "", adviceRules: null }, (copy) => friend.tags[copy] || [],
        (id) => (id in friend.mine ? friend.mine[id] : owned.get(id)), isWished);
      for (const item of result.items) delete item.sellCopy; // pas mes cartes
      return { ...result, source: `${friend.pseudo} (lue il y a ${ago(Date.now() - friend.at)}, raretés ${friend.rarities.join(", ")})` };
    }
    const collection = await readCollection(false);
    if (collection.tagsError && ((criteria.tags || []).length || criteria.untagged)) throw new Error(`Étiquettes illisibles : ${collection.tagsError}. Relis la collection (onglet Collection).`);
    const cardTags = collection.cardTags || {};
    return filterCollection(collection.rows, collection.titles, cardPriceInfo, criteria, (copy) => cardTags[copy] || [], (id) => owned.get(id), isWished);
  }

  // « Dans ma liste de souhaits » chez un ami : on part de mes souhaits et on regarde lesquels il a (friendOwners du
  // catalogue), sans lire sa collection. Si elle a été lue, elle dit en plus quels exemplaires sont des favoris.
  async function wishedAtFriend(criteria) {
    const pseudo = String(criteria.source);
    const { owners, given } = await readWishOwners(false);
    if (!given) throw new Error(`Le site n'a pas dit lesquels de tes amis ont tes souhaits : clique sur « Lire sa collection ».`);
    const titles = Object.fromEntries((await readWishlist(false)).map((w) => [w.id, w.title]));
    const rows = [];
    const unsure = new Set();
    for (const [id, list] of Object.entries(owners)) {
      const own = list.filter((o) => o.username.toLowerCase() === pseudo.toLowerCase());
      const [view] = wishOwners(own, friendRowsOf(id));
      if (!view) continue;
      if (view.status === "unknown") unsure.add(id);
      // Rareté inconnue : une ligne quand même, « ? » (le site n'a dit que le pseudo).
      for (const rarity of view.rarities.length ? view.rarities : ["?"]) rows.push([`${id}|${rarity}`, id, rarity, 1, view.status === "locked" ? 1 : 0, 0, 1]);
    }
    const priceInfo = (id, rarity) => (rarity === "?" ? { state: "unknown" } : cardPriceInfo(id, rarity));
    const result = filterCollection(rows, titles, priceInfo, { ...criteria, wished: false, advice: "", adviceRules: null }, () => [], (id) => owned.get(id));
    for (const item of result.items) {
      delete item.sellCopy;
      item.copies = null; // le catalogue ne dit pas combien
      item.unsure = unsure.has(item.id);
    }
    const age = ago(Date.now() - wishOwnersCache.at);
    return { ...result, source: `${pseudo} : tes souhaits qu'il ou elle a (catalogue du site, lu il y a ${age}, sans lire sa collection)`, unsure: unsure.size };
  }

  // Mes enchères au marché (onglet Enchères) : la route que le site appelle sur sa page Marché, onglet « Mes
  // enchères », avec les mêmes paramètres. Gardée 20 s : le panneau rafraîchit toutes les 5 s.
  let mineCache = null;
  let mineReading = null;
  function readMarketMine(force) {
    if (!force && mineCache && Date.now() - mineCache.at < 20e3) return Promise.resolve(mineCache);
    mineReading ||= fetchMarketMine().finally(() => { mineReading = null; });
    return mineReading;
  }
  async function fetchMarketMine() {
    const response = await siteFetch(`${location.origin}/api/marketplace?page=1&limit=50&sort=recent&mine=1`, { credentials: "include" });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(siteLimit(response.status, body) ? "le site limite les lectures : réessaie dans quelques minutes" : `marché refusé par le site (HTTP ${response.status})`);
    }
    const data = await response.json();
    const access = await store.get(SUPABASE_KEY, null);
    const me = access ? (await session(access.base).catch(() => ({}))).userId || "" : "";
    // Solde de WikiBidous : la route de la pastille du site.
    const wallet = await siteFetch(`${location.origin}/api/wikibidous`, { credentials: "include" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const balance = wallet && Number.isFinite(Number(wallet.balance)) ? Number(wallet.balance) : null;
    mineCache = { at: Date.now(), balance, known: Boolean(me), ...myMarketIn(data, me) };
    if (settings.dealBook !== false) await noteDeals(mineCache);
    return mineCache;
  }

  // ------------------------------------------------------------------ onglet Page : selon la page ouverte du site
  const titleOf = (id) => {
    for (const entry of seen.values()) if (entry.id === id) return entry.title;
    return "";
  };
  const byPriceDesc = (a, b) => (b.price ?? -1) - (a.price ?? -1);

  // Fiche d'une carte ouverte : ceux de mes amis qui l'ont (catalogue du site, champ friendOwners) et ses prochaines
  // enchères (marché, tri « Fin proche », comme le site). Deux requêtes par carte, gardées 5 min ; lancées en
  // arrière-plan, le panneau les affiche au rafraîchissement suivant.
  const sheetCache = new Map(); // carte -> { at, loading, friends, friendsGiven, auctions, error }
  function sheetInfo(id, title) {
    const known = sheetCache.get(id);
    if (known && (known.loading || Date.now() - known.at < 5 * 60e3)) return known;
    const out = { at: Date.now(), loading: true, friends: null, friendsGiven: false, auctions: null, error: "" };
    sheetCache.set(id, out);
    (async () => {
      const q = encodeURIComponent(title.slice(0, 80));
      const get = async (url) => {
        const response = await siteFetch(url, { credentials: "include" });
        if (!response.ok) {
          const body = await response.text().catch(() => "");
          throw new Error(siteLimit(response.status, body) ? "le site limite les lectures : réessaie plus tard" : `HTTP ${response.status}`);
        }
        return response.json();
      };
      // Le catalogue cherche un morceau du titre, par ordre alphabétique : la carte n'est pas forcément en page 1.
      for (let page = 1; page <= 3 && out.friends === null; page++) {
        if (page > 1) await sleep(800);
        const data = await get(`${location.origin}/api/cards?page=${page}&sort=rarity&q=${q}`);
        note(data);
        noteOwnership("/api/cards", data);
        out.friendsGiven ||= Boolean(data && data.friendOwners);
        if (cardsIn(data).some((c) => c.id === id)) out.friends = wishOwners(friendOwnersIn(data)[id] || [], friendRowsOf(id));
        if (!(Array.isArray(data && data.cards) && data.cards.length >= 50)) break;
      }
      await sleep(500);
      const market = await get(`${location.origin}/api/marketplace?page=1&limit=50&sort=ending_soon&q=${q}`);
      out.auctions = auctionsIn(market).filter((a) => a.cardId === id && a.endAt > Date.now()).slice(0, 10)
        .map((a) => ({ rarity: a.rarity, shiny: a.shiny, bid: minBid(a), endAt: a.endAt, quote: a.shiny ? null : cardPrice(a.cardId, a.rarity) }));
    })().catch((error) => {
      out.error = String((error && error.message) || error);
    }).finally(() => {
      out.loading = false;
      out.at = Date.now();
    });
    return out;
  }

  // Un ami (son profil ouvert, ou l'offre d'échange en cours avec lui) : ses cartes de ma liste de souhaits qu'il peut
  // m'échanger, et mes doublons qu'il n'a pas (si sa collection a été lue, onglet Filtres).
  async function friendContext(name) {
    const lower = name.toLowerCase();
    const friends = await readFriends().catch(() => []);
    const out = { pseudo: name, isFriend: friends.some((n) => n.toLowerCase() === lower), wishes: null, doubles: null, read: null };
    if (!out.isFriend) return out;
    const stale = !wishOwnersCache || Date.now() - wishOwnersCache.at > 30 * 60e3;
    if (stale && !(wishOwnersError && Date.now() - wishOwnersTried < 5 * 60e3)) readWishOwners(false).catch(() => {});
    if (wishOwnersCache && wishOwnersCache.given) {
      const titles = Object.fromEntries((wishCache ? wishCache.wishes : []).map((w) => [w.id, w.title]));
      out.wishes = [];
      for (const [id, list] of Object.entries(wishOwnersCache.owners)) {
        const [v] = wishOwners(list.filter((o) => o.username.toLowerCase() === lower), friendRowsOf(id));
        if (!v || v.status === "locked") continue;
        const prices = v.rarities.map((r) => cardPrice(id, r)).filter(Boolean).map((p) => p.avg);
        out.wishes.push({ id, title: titles[id] || titleOf(id) || id, rarities: v.rarities, status: v.status, price: prices.length ? Math.min(...prices) : null });
      }
      out.wishes.sort(byPriceDesc);
    }
    const f = friendCache.get(lower);
    const col = await store.get(COLLECTION_KEY, null);
    if (f && col) {
      const his = new Set(f.rows.map((r) => r[1]));
      const mine = new Map(); // carte -> { copies, free: rareté d'un exemplaire ni favori ni shiny }
      for (const [, id, rarity, count, starred, shiny] of col.rows) {
        const m = mine.get(id) || mine.set(id, { copies: 0, free: "" }).get(id);
        m.copies += count;
        if (!starred && !shiny && (!m.free || rank(rarity) < rank(m.free))) m.free = rarity;
      }
      out.doubles = [...mine].filter(([id, m]) => m.copies >= 2 && m.free && !his.has(id))
        .map(([id, m]) => { const p = cardPrice(id, m.free); return { id, title: col.titles[id] || id, rarity: m.free, copies: m.copies, price: p ? p.avg : null }; })
        .sort(byPriceDesc).slice(0, 30);
      out.read = { at: f.at, rarities: f.rarities };
    }
    return out;
  }

  // Succès : leurs titres (table achievements de la base du site, lue une fois).
  let achievementTitles = null;
  async function readAchievementTitles() {
    if (achievementTitles) return achievementTitles;
    const access = await store.get(SUPABASE_KEY, null);
    if (!access) return {};
    const list = await supaRead(access, "achievements?select=code,title,description", { label: "Lecture des succès" }).catch(() => []);
    achievementTitles = Object.fromEntries((Array.isArray(list) ? list : []).filter((a) => a && a.code).map((a) => [a.code, { title: String(a.title || a.code), description: String(a.description || "") }]));
    return achievementTitles;
  }

  // Fiche de carte ouverte : une fenêtre du site dont un titre est celui d'une carte connue. Le site relit l'historique
  // d'une carte à l'ouverture de sa fiche (sauf dans les 10 min, il le garde) : la dernière lue départage plusieurs titres.
  function openSheet() {
    if (tradeWindow()) return null;
    const found = new Map();
    for (const modal of document.querySelectorAll(MODAL)) {
      for (const heading of modal.querySelectorAll("h1, h2, h3")) {
        const entry = seen.get(norm(heading.textContent));
        if (entry) found.set(entry.id, entry.title);
      }
    }
    const id = lastSheet && found.has(lastSheet.id) ? lastSheet.id : found.size === 1 ? [...found.keys()][0] : null;
    return id ? { id, title: found.get(id) } : null;
  }

  // Page d'une enchère (#48, #49), lecture seule : l'enchère ouverte, puis le marché cherché par le titre (3 pages au
  // plus). Gardé 60 s ; lu en arrière-plan, l'onglet Page se redessine toutes les 2 s.
  const auctionCache = new Map(); // id d'enchère -> { at, loading, data, partial, error }
  function auctionInfo(auctionId) {
    const known = auctionCache.get(auctionId);
    if (known && (known.loading || Date.now() - known.at < 60e3)) return known;
    const out = { at: Date.now(), loading: true, data: known ? known.data : null, partial: known ? known.partial : false, error: "" };
    auctionCache.set(auctionId, out);
    (async () => {
      const get = async (url) => {
        const response = await siteFetch(url, { credentials: "include" });
        if (!response.ok) {
          const body = await response.text().catch(() => "");
          throw new Error(siteLimit(response.status, body) ? "le site limite les lectures : réessaie plus tard" : `HTTP ${response.status}`);
        }
        return response.json();
      };
      const detail = await get(`${location.origin}/api/marketplace/${encodeURIComponent(auctionId)}`);
      const [card] = auctionsIn({ auctions: [detail && detail.auction] });
      if (!card) throw new Error("le site n'a pas dit de quelle carte il s'agit");
      const found = [];
      let more = true;
      for (let page = 1; page <= 3 && more; page++) {
        await sleep(500);
        const data = await get(`${location.origin}/api/marketplace?page=${page}&limit=50&sort=ending_soon&q=${encodeURIComponent(card.title.slice(0, 80))}`);
        found.push(...((data && data.auctions) || []));
        more = Boolean(data && data.hasMore);
      }
      const view = auctionPage(detail, { auctions: found }, await readMarketMine(false));
      const quoted = (a) => ({ ...a, quote: a.shiny ? null : cardPrice(a.cardId, a.rarity) });
      want(view.current.cardId, "urgent", view.current.rarity);
      out.data = { ...view, current: quoted(view.current), others: view.others.map(quoted) };
      out.partial = more;
    })().catch((error) => {
      out.error = String((error && error.message) || error);
    }).finally(() => {
      out.loading = false;
      out.at = Date.now();
    });
    return out;
  }

  async function panelPage() {
    const path = location.pathname;
    const kind = path.startsWith("/pulls") ? "pulls" : path.startsWith("/collection") ? "collection"
      : /^\/marketplace\/[^/]+/.test(path) ? "auction" : onMarket() ? "market"
      : /^\/profile\/[^/]+/.test(path) ? "profile" : path.startsWith("/achievements") ? "achievements"
      : path.startsWith("/guild") ? "guild" : path.startsWith("/trades") ? "trades" : "other";
    const out = { kind, packs: siteProfile ? { ...packState(siteProfile.data), at: siteProfile.at } : null };
    const withPrice = (c) => ({ ...c, price: priceOf(c, true) });
    const unique = [...new Map(pageCards.map((c) => [`${c.id}|${c.rarity}|${c.shiny ? 1 : 0}`, withPrice(c)])).values()];
    const wished = new Set(wishCache ? wishCache.wishes.map((w) => w.id) : []);

    if (kind === "auction") {
      const info = auctionInfo(decodeURIComponent(path.split("/")[2]));
      const data = info.data;
      const quoted = (a) => ({ ...a, quote: a.shiny ? null : cardPrice(a.cardId, a.rarity) }); // la cote peut arriver après
      out.auction = { loading: info.loading, error: info.error, partial: info.partial,
        data: data && { ...data, current: quoted(data.current), others: data.others.map(quoted) } };
    }
    if (kind === "collection") {
      const col = await collectionView();
      const copies = new Map();
      if (col) for (const r of col.rows) copies.set(r[1], (copies.get(r[1]) || 0) + r[3]);
      out.collection = {
        known: Boolean(col),
        doubles: unique.filter((c) => (copies.get(c.id) || 0) >= 2).map((c) => ({ ...c, copies: copies.get(c.id) })).sort(byPriceDesc).slice(0, 20),
        unpriced: unique.filter((c) => !c.shiny && c.price === null).map((c) => c.id),
        top: unique.filter((c) => c.price !== null).sort(byPriceDesc).slice(0, 5),
      };
    }
    if (kind === "market") {
      const ids = new Set(unique.map((c) => c.id));
      const wishes = [];
      for (const a of auctions.values()) {
        if (!ids.has(a.cardId) || !wished.has(a.cardId) || !(a.endAt > Date.now())) continue;
        wishes.push({ title: a.title, rarity: a.rarity, shiny: a.shiny, bid: minBid(a), endAt: a.endAt, quote: a.shiny ? null : cardPrice(a.cardId, a.rarity) });
      }
      let mine;
      try {
        const m = await readMarketMine(false);
        mine = { bidding: m.bidding.map((a) => ({ title: a.title, rarity: a.rarity, shiny: a.shiny, price: a.price, leading: a.leading, endAt: a.endAt })),
          selling: m.selling.length, max: m.max };
      } catch (error) {
        mine = { error: String((error && error.message) || error) };
      }
      out.market = { deals: auctionDeals().filter((d) => ids.has(d.cardId)), wishes: wishes.sort((a, b) => a.endAt - b.endAt), wishesKnown: Boolean(wishCache), mine };
    }
    const friendName = shownDraft ? shownDraft.friend : kind === "profile" ? decodeURIComponent(path.split("/")[2] || "") : "";
    if (friendName) out.friend = await friendContext(friendName).catch(() => null);
    if (kind === "profile") out.showcase = { value: shownValue, tiles: shownTiles };
    const sheet = openSheet();
    if (sheet) {
      const { id, title } = sheet;
      {
        const info = sheetInfo(id, title);
        out.sheet = { title, wished: wished.has(id), owned: owned.get(id), loading: info.loading, friends: info.friends,
          friendsGiven: info.friendsGiven, auctions: info.auctions, error: info.error };
      }
    }
    if (kind === "achievements" && achievementProgress) {
      const titles = await readAchievementTitles().catch(() => ({}));
      out.achievements = { at: achievementProgress.at, items: achievementProgress.progress
        .filter((p) => p && p.code && Number(p.target) > 0)
        .map((p) => ({ code: String(p.code), current: Number(p.current) || 0, target: Number(p.target), ...(titles[p.code] || { title: String(p.code), description: "" }) }))
        .sort((a, b) => b.current / b.target - a.current / a.target) };
    }
    return out;
  }

  // Chaque enchère avec la cote de sa carte dans sa rareté (prix manquants demandés en arrière-plan).
  async function panelMarket(force) {
    const m = await readMarketMine(force);
    const quoted = (a) => {
      if (a.shiny) return { ...a, quote: null };
      if (!usable(prices[a.cardId])) want(a.cardId, "background", a.rarity);
      return { ...a, quote: cardPrice(a.cardId, a.rarity) };
    };
    return { at: m.at, max: m.max, balance: m.balance, selling: m.selling.map(quoted), bidding: m.bidding.map(quoted),
      won: m.won.slice(0, 15).map(quoted), history: m.history.slice(0, 15).map(quoted) };
  }

  // Étiquettes pour les filtres : les miennes (lues avec la collection) ou celles d'un ami lu. -> { id: nom }
  async function panelTags(source) {
    if (source && source !== "me") {
      const friend = friendCache.get(String(source).toLowerCase());
      return { tags: friend ? friend.tagNames : {}, tagsError: !friend ? "" : friend.tagsMissing ? "le site ne les donne pas" : "" };
    }
    const c = await readCollection(false);
    return { tags: c.tags || {}, tagsError: c.tagsError || "" };
  }

  // Mes amis (#51) : la route de la page Amis du site, amitiés acceptées. -> [pseudo], par ordre alphabétique.
  let friendsList = null;
  async function readFriends() {
    if (friendsList && Date.now() - friendsList.at < 30 * 60e3) return friendsList.names;
    const response = await siteFetch(`${location.origin}/api/friends`, { credentials: "include" });
    if (!response.ok) throw new Error(`Liste d'amis refusée par le site (HTTP ${response.status})`);
    const data = await response.json();
    const list = (data && Array.isArray(data.friendships) ? data.friendships : []).filter((f) => f && f.status === "accepted");
    // Moi : d'après la session ; sinon, le joueur présent dans toutes les amitiés.
    let me = "";
    const access = await store.get(SUPABASE_KEY, null);
    if (access) me = (await session(access.base).catch(() => ({}))).userId || "";
    if (!me && list.length > 1) {
      const seenIds = new Map();
      for (const f of list) for (const p of [f.requester, f.addressee]) if (p && p.id) seenIds.set(p.id, (seenIds.get(p.id) || 0) + 1);
      me = [...seenIds].find(([, n]) => n === list.length)?.[0] || "";
    }
    const names = list.map((f) => (f.requester && f.requester.id === me ? f.addressee : f.requester))
      .filter((p) => p && p.username && p.id !== me).map((p) => String(p.username))
      .sort((a, b) => a.localeCompare(b, "fr", { sensitivity: "base" }));
    friendsList = { at: Date.now(), names };
    return names;
  }

  // Collection d'un autre joueur (#51), par la route de son profil, comme le site quand on la fait défiler : 50
  // exemplaires par page, une page par seconde, 60 pages au plus, seulement les raretés choisies. Gardée 12 h. La
  // lecture continue dans l'onglet du site quand le panneau change d'onglet ; friendReading dit où elle en est.
  const friendCache = new Map(); // pseudo en minuscules -> { pseudo, at, rarities, rows, titles, mine, tags, tagNames }
  let friendReading = null; // { pseudo, pages, copies, promise }
  async function readFriend(pseudo, rarities) {
    const name = String(pseudo || "").trim();
    // Un pseudo peut contenir espaces, accents, symboles : il est encodé dans l'adresse ; seuls les caractères de contrôle sont refusés.
    if (!/^[^\u0000-\u001f\u007f]{1,60}$/u.test(name)) throw new Error("Pseudo invalide.");
    const wanted = (Array.isArray(rarities) && rarities.length ? rarities : ["L", "UR", "SR"]).filter((r) => rank(r) >= 0);
    const known = friendCache.get(name.toLowerCase());
    if (known && Date.now() - known.at < COLLECTION_TTL_MS && wanted.every((r) => known.rarities.includes(r))) return known;
    if (friendReading) {
      if (friendReading.pseudo.toLowerCase() === name.toLowerCase()) return friendReading.promise;
      throw new Error(`Lecture de la collection de ${friendReading.pseudo} en cours : attends la fin.`);
    }
    const reading = { pseudo: name, pages: 0, copies: 0, promise: null };
    reading.promise = (async () => {
      const all = { rows: [], titles: {}, mine: {}, tags: {}, tagNames: {}, tagsSeen: false };
      for (const rarity of wanted) {
        for (let page = 1; reading.pages < 60; page++) {
          if (reading.pages) await sleep(1000);
          reading.pages += 1;
          const response = await siteFetch(`${location.origin}/api/profile/${encodeURIComponent(name)}/collection?page=${page}&sort=rarity&stats=0&rarity=${rarity}`, { credentials: "include" });
          if (!response.ok) {
            const body = await response.text().catch(() => "");
            throw new Error(siteLimit(response.status, body) ? "le site limite les lectures : réessaie plus tard" : `HTTP ${response.status}`);
          }
          const data = await response.json();
          const part = friendRows(data);
          all.rows.push(...part.rows);
          Object.assign(all.titles, part.titles);
          Object.assign(all.mine, part.mine);
          Object.assign(all.tags, part.tags);
          Object.assign(all.tagNames, part.tagNames);
          all.tagsSeen ||= part.tagsSeen;
          reading.copies = all.rows.length;
          noteOwnership(`/api/profile/${name}/collection`, data);
          if (!data || !Array.isArray(data.collection) || data.collection.length < 50) break;
        }
      }
      const { tagsSeen, ...rest } = all;
      const result = { pseudo: name, at: Date.now(), rarities: wanted, ...rest, tagsMissing: !tagsSeen, truncated: reading.pages >= 60 };
      friendCache.set(name.toLowerCase(), result);
      return result;
    })().finally(() => {
      friendReading = null;
    });
    friendReading = reading;
    return reading.promise;
  }

  // « Tous mes amis » (Filtres) : leurs collections lues l'une après l'autre (une page par seconde, comme une lecture seule),
  // en tâche de fond, avec les raretés choisies. Un ami déjà lu récemment est sauté ; la limite du site arrête tout ; une
  // autre erreur n'arrête que cet ami. allReading : { running, done, total, current, errors, stop }.
  let allReading = null;
  function readAllFriends(rarities) {
    if (allReading && allReading.running) return allReading;
    const state = { running: true, done: 0, total: 0, current: "", errors: [], stop: false };
    allReading = state;
    (async () => {
      const names = await readFriends();
      state.total = names.length;
      const wanted = (Array.isArray(rarities) && rarities.length ? rarities : ["L", "UR", "SR"]).filter((r) => rank(r) >= 0);
      for (const name of names) {
        if (state.stop) break;
        const known = friendCache.get(name.toLowerCase());
        if (known && Date.now() - known.at < COLLECTION_TTL_MS && wanted.every((r) => known.rarities.includes(r))) { state.done += 1; continue; }
        state.current = name;
        try {
          await readFriend(name, wanted);
        } catch (error) {
          const message = String((error && error.message) || error);
          state.errors.push(`${name} : ${message}`);
          if (/limite/.test(message)) break;
        }
        state.done += 1;
        await sleep(1000);
      }
    })().catch((error) => { state.errors.push(String((error && error.message) || error)); })
      .finally(() => { state.running = false; state.current = ""; });
    return state;
  }

  // Filtres sur toutes les collections d'amis lues : chaque ami est filtré à part (doublons, favoris, « que je n'ai pas »
  // gardent leur sens), puis les lignes d'une même carte et rareté sont réunies avec la liste de ceux qui l'ont.
  async function filterAllFriends(criteria, isWished) {
    if ((criteria.tags || []).length || criteria.untagged) throw new Error("Les étiquettes se filtrent chez un seul ami : elles diffèrent d'un joueur à l'autre.");
    const names = await readFriends();
    const lists = names.map((n) => friendCache.get(n.toLowerCase())).filter(Boolean);
    if (!lists.length) throw new Error("Aucune collection d'ami lue : clique sur « Lire tous les amis ».");
    const merged = new Map();
    for (const friend of lists) {
      const result = filterCollection(friend.rows, friend.titles, cardPriceInfo, { ...criteria, limit: 0, advice: "", adviceRules: null }, () => [],
        (id) => (id in friend.mine ? friend.mine[id] : owned.get(id)), isWished);
      for (const item of result.items) {
        const key = `${item.id}|${item.rarity}`;
        const entry = merged.get(key) || merged.set(key, { ...item, copies: 0, starred: 0, sellCopy: null, variants: [], owners: [] }).get(key);
        entry.copies += item.copies;
        entry.starred += item.starred;
        entry.owners.push({ pseudo: friend.pseudo, copies: item.copies, starred: item.starred > 0 });
      }
    }
    const items = [...merged.values()];
    const value = (x) => x.price;
    if (criteria.sort === "rarity") items.sort((a, b) => rank(b.rarity) - rank(a.rarity) || a.title.localeCompare(b.title));
    else {
      const sign = criteria.sort === "value-asc" ? 1 : -1;
      items.sort((a, b) => (value(a) === null) - (value(b) === null) || sign * ((value(a) || 0) - (value(b) || 0)) || rank(b.rarity) - rank(a.rarity));
    }
    const limit = criteria.limit === 0 ? items.length : Number(criteria.limit) > 0 ? Number(criteria.limit) : 300;
    const oldest = Math.min(...lists.map((f) => f.at));
    return { count: items.length, items: items.slice(0, limit), all: true,
      source: `${lists.length} ami(s) lus sur ${names.length}, le plus ancien il y a ${ago(Date.now() - oldest)}` };
  }

  const friendStatus = () => ({
    all: allReading && { running: allReading.running, done: allReading.done, total: allReading.total, current: allReading.current, errors: allReading.errors.slice(0, 5) },
    reading: friendReading && { pseudo: friendReading.pseudo, pages: friendReading.pages, copies: friendReading.copies },
    known: [...friendCache.values()].map((f) => ({ pseudo: f.pseudo, at: f.at, copies: f.rows.length, rarities: f.rarities })),
  });

  // Mise en vente d'un exemplaire de ma collection, sur clic du joueur dans le panneau (après confirmation) : la même
  // requête que le formulaire « Mettre aux enchères » du site, avec l'identifiant de l'exemplaire (user_cards.id).
  // Jamais réessayée : sans réponse, la vente a peut-être eu lieu.
  const DURATIONS = [10, 30, 60, 180, 360, 720];
  async function sellCopy(copy, base, minutes) {
    const amount = Math.round(Number(base));
    if (!/^[\w-]{1,64}$/.test(String(copy))) throw new Error("Exemplaire inconnu.");
    if (!(amount >= 1)) throw new Error("Prix de départ : au moins 1 WB.");
    if (!DURATIONS.includes(Number(minutes))) throw new Error("Durée inconnue.");
    let collection = await store.get(COLLECTION_KEY, null);
    let row = collection && collection.rows.find((r) => r[0] === String(copy));
    if (!row) {
      collection = await readCollection(true);
      row = collection.rows.find((r) => r[0] === String(copy));
    }
    if (!row) throw new Error("Exemplaire introuvable dans ta collection : relis-la.");
    if (row[4]) throw new Error("Favori : le site ne le met pas en vente (retire-le des favoris d'abord).");
    // `sent` : sans réponse claire du site, la vente a peut-être eu lieu (la file ne la rejoue alors jamais).
    const response = await siteFetch(`${location.origin}/api/marketplace`, {
      method: "POST", credentials: "include", headers: { "content-type": "application/json" },
      body: JSON.stringify({ card_id: String(copy), base_amount: amount, duration_minutes: Number(minutes) }),
    }).catch((error) => { throw Object.assign(new Error(String((error && error.message) || error)), { sent: true }); });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || (data && data.error)) {
      if (data && (data.human_verification_required || data.code === "human_verification_required")) {
        throw Object.assign(new Error("Le site demande une vérification : fais-la sur le site, puis réessaie."), { verify: true });
      }
      throw Object.assign(new Error((data && (data.error || data.message)) || `Refusé par le site (HTTP ${response.status})`),
        { limited: response.status === 429, sent: response.status >= 500 });
    }
    // Exemplaire parti : retiré de la collection gardée (un de moins s'il en comptait plusieurs).
    const rows = collection.rows.flatMap((r) => (r[0] !== String(copy) ? [r] : r[3] > 1 ? [[...r.slice(0, 3), r[3] - 1, ...r.slice(4)]] : []));
    await store.set(COLLECTION_KEY, { ...collection, rows });
    return { auction: data && data.auction_id };
  }

  // ------------------------------------------------------------------ vente automatique (fonction avancée autoSell) :
  // la liste d'attente part aux enchères dès qu'un créneau se libère. Un seul onglet à la fois, une vente à la fois ;
  // l'entrée est retirée de la liste AVANT l'envoi, pour ne jamais vendre deux fois sur un doute.
  const emptyQueue = () => ({ items: [], paused: "", nextAt: 0, tries: 0, notes: {}, log: [] });
  const readQueue = async () => ({ ...emptyQueue(), ...(await store.get(SELL_KEY, {})) });
  const locked = async (name, options, work) => {
    try {
      if (navigator.locks) return await navigator.locks.request(name, options, (lock) => (lock ? work() : undefined));
    } catch (error) {
      if (error && error.name !== "SecurityError") throw error; // verrous indisponibles : on continue sans
    }
    return work();
  };
  // Toute écriture de la liste : relue, modifiée, écrite sous le même verrou (panneau et vente en cours).
  const updateQueue = (change) => locked("wme-sell-write", {}, async () => {
    const q = await readQueue();
    const out = change(q);
    await store.set(SELL_KEY, q);
    return out;
  });

  function queueSale(item) {
    const cardId = String(item.cardId || "");
    const rarity = String(item.rarity || "").toUpperCase();
    const base = item.base === null || item.base === "" || item.base === undefined ? null : Math.round(Number(item.base));
    if (!/^[\w-]{1,64}$/.test(cardId) || rank(rarity) < 0) throw new Error("Carte inconnue.");
    if (base !== null && !(base >= 1)) throw new Error("Prix de départ : au moins 1 WB.");
    if (!DURATIONS.includes(Number(item.minutes))) throw new Error("Durée inconnue.");
    const entry = { key: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, cardId, rarity,
      title: String(item.title || cardId).slice(0, 200), base, minutes: Number(item.minutes), last: item.last === true };
    return updateQueue((q) => {
      if (q.items.length >= 200) throw new Error("Liste pleine (200 cartes).");
      q.items.push(entry);
      q.nextAt = 0;
      return q.items.length;
    });
  }

  const pauseQueue = (reason) => updateQueue((q) => { q.paused = reason; });
  const delayQueue = (ms) => updateQueue((q) => { q.nextAt = Date.now() + ms; });

  const hasBound = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
  const needsScores = (rule) => Boolean(rule && (hasBound(rule.qMin) || hasBound(rule.qMax)));

  async function sellNext() {
    if (!labOn(labs, "autoSell")) return;
    const q = await readQueue();
    const rule = await store.get(SELL_RULE_KEY, null);
    const auto = Boolean(rule && rule.on);
    if ((!q.items.length && !auto) || q.paused || Date.now() < q.nextAt) return;
    await delayQueue(SELL_CHECK_MS); // réservé : un autre onglet ne regarde pas en même temps
    let market;
    let collection;
    try {
      market = await readMarketMine(true);
      if (!market.max) throw new Error("le site ne dit pas combien de ventes sont permises");
      if (market.selling.length >= market.max) return;
      collection = await store.get(COLLECTION_KEY, null);
      collection = await readCollection(!collection || Date.now() - collection.at > SELL_COLLECTION_MS || (needsScores(rule) && !collection.scores));
    } catch (_) {
      await delayQueue(SELL_LIMIT_MS); // lecture impossible : rien n'est parti, on réessaie plus tard
      return;
    }
    for (const item of q.items) if (!item.base) want(item.cardId, "background", item.rarity);
    const { pick, notes } = sellPlan(q.items, collection.rows, market.selling, market.max, cardPriceInfo);
    // La liste d'attente passe avant la règle.
    let sale = pick;
    if (!sale && auto) {
      const found = ruleSales(collection.rows, collection.cardTags, ruleWithTags(rule, collection), market.selling, cardPriceInfo, q.tried);
      for (const id of found.unknown.slice(0, 40)) want(id, "background");
      if (found.list.length) {
        const next = found.list[0];
        sale = { ...next, rule: { title: collection.titles[next.cardId] || next.cardId, rarity: next.rarity, minutes: Number(rule.minutes), copy: next.copy } };
      }
    }
    // L'entrée sort de la liste (ou l'exemplaire de la règle est noté) avant l'envoi : jamais deux fois sur un doute.
    const item = await updateQueue((now) => {
      now.notes = notes;
      if (!sale || now.paused || !labOn(labs, "autoSell")) return null;
      if (sale.rule) {
        const recent = Object.entries(now.tried || {}).filter(([, at]) => Date.now() - at < 86400e3);
        now.tried = { ...Object.fromEntries(recent), [sale.copy]: Date.now() };
        return sale.rule;
      }
      const index = now.items.findIndex((i) => i.key === sale.key);
      return index < 0 ? null : now.items.splice(index, 1)[0];
    });
    if (!item) return;
    try {
      await sellCopy(sale.copy, sale.base, item.minutes);
      await updateQueue((now) => {
        now.tries = 0;
        now.nextAt = Date.now() + SELL_TICK_MS;
        now.log = [{ at: Date.now(), title: item.title, rarity: item.rarity, base: sale.base }, ...now.log].slice(0, 20);
      });
      mineCache = null;
    } catch (error) {
      const message = String((error && error.message) || error);
      if (error && error.sent) {
        await pauseQueue(`« ${item.title} » : pas de réponse claire du site (${message}). Vérifie tes ventes avant de reprendre ; la carte a été retirée de la liste.`);
        return;
      }
      await updateQueue((now) => {
        if (!item.copy) now.items.unshift(item);
        else if (now.tried) delete now.tried[item.copy]; // refus clair : rien n'est parti
        now.tries += 1;
        now.nextAt = Date.now() + (error && error.limited ? SELL_LIMIT_MS : 2 * SELL_CHECK_MS);
        if (item.key) now.notes[item.key] = message;
        if ((error && error.verify) || now.tries >= SELL_TRIES) {
          now.paused = `« ${item.title} » : ${message}`;
          now.tries = 0;
        }
      });
    }
  }
  // Étiquettes permises par la règle : toutes, sinon seulement « Doublon » (posée par l'extension sur les exemplaires en
  // trop) ; une carte avec une autre étiquette est gardée. Étiquettes illisibles : rien d'étiqueté ne peut être écarté,
  // la règle ne vend rien.
  function ruleWithTags(rule, collection) {
    if (collection.tagsError) return { ...rule, maxPrice: 0 };
    return { ...rule, scores: collection.scores || {}, tags: rule.tagged ? "all" : Object.entries(collection.tags || {}).filter(([, n]) => tagKey(n) === tagKey("Doublon")).map(([id]) => id) };
  }

  // Aperçu de la règle (panneau) : rien n'est vendu.
  async function rulePreview(rule) {
    let collection = await readCollection(false);
    if (needsScores(rule) && !collection.scores) collection = await readCollection(true);
    if (collection.tagsError) throw new Error(`Étiquettes illisibles : ${collection.tagsError}`);
    const market = await readMarketMine(false);
    const found = ruleSales(collection.rows, collection.cardTags, ruleWithTags(rule, collection), market.selling, cardPriceInfo, (await readQueue()).tried);
    for (const id of found.unknown.slice(0, 200)) want(id, "background");
    return { count: found.list.length, unknown: found.unknown.length, protected: found.protected, max: market.max,
      cards: found.list.slice(0, 100).map((c) => ({ title: collection.titles[c.cardId] || c.cardId, rarity: c.rarity, price: c.price, base: c.base })) };
  }

  const sellTick = () => locked("wme-sell-run", { ifAvailable: true }, sellNext).catch(() => {});

  // ------------------------------------------------------------------ enchère automatique (fonction avancée autoBid) :
  // selon la règle du panneau (wmBidRule), une mise à la fois, à la mise minimum du site, sur l'enchère du marché la plus
  // sous sa cote fiable (autoBidPick, src/lib.js). Un seul onglet à la fois (verrou, et nextAt réservé dans le
  // stockage) ; l'enchère est notée comme essayée AVANT l'envoi, pour ne jamais miser deux fois sur un doute. Une
  // vérification humaine ou une réponse floue du site met la règle en pause ; une limite la fait attendre 10 min.
  const emptyBid = () => ({ paused: "", nextAt: 0, tried: {}, last: null, log: [] });
  const readBid = async () => ({ ...emptyBid(), ...(await store.get(BID_KEY, {})) });
  const updateBid = (change) => locked("wme-bid-write", {}, async () => {
    const b = await readBid();
    const out = change(b);
    await store.set(BID_KEY, b);
    return out;
  });
  const bidNote = (text) => updateBid((b) => { b.last = { at: Date.now(), text }; });

  async function bidNext() {
    if (!labOn(labs, "autoBid") || currentPauses().length) return;
    const rule = cleanBidRule(await store.get(BID_RULE_KEY, null));
    const state = await readBid();
    if (!rule.on || state.paused || Date.now() < state.nextAt) return;
    await updateBid((b) => { b.nextAt = Date.now() + BID_CHECK_MS; }); // réservé : un autre onglet ne regarde pas en même temps
    let found;
    let mine;
    let me;
    try {
      const access = await store.get(SUPABASE_KEY, null);
      me = access ? (await session(access.base).catch(() => ({}))).userId || "" : "";
      mine = await readMarketMine(true);
      const query = `limit=50&sort=ending_soon${rule.rarities.map((r) => `&rarity=${r}`).join("")}`;
      ({ found } = await readMarketPage(1, query));
    } catch (error) {
      if (error && error.limited) await updateBid((b) => { b.nextAt = Date.now() + BID_LIMIT_MS; });
      await bidNote(`lecture du marché impossible : ${String((error && error.message) || error)}`);
      return;
    }
    const tried = Object.fromEntries(Object.entries(state.tried || {}).filter(([, at]) => Date.now() - at < 86400e3));
    const { pick, reason, unknown } = autoBidPick(found, cardPriceInfo, rule, mine, me, tried);
    for (const id of unknown.slice(0, 40)) want(id, "background");
    if (!pick) { await bidNote(reason); return; }
    // Noté avant l'envoi ; la règle peut avoir été arrêtée entre-temps.
    const go = await updateBid((b) => {
      if (b.paused || !labOn(labs, "autoBid")) return false;
      b.tried = { ...tried, [pick.id]: Date.now() };
      return true;
    });
    if (!go || !cleanBidRule(await store.get(BID_RULE_KEY, null)).on) return;
    let outcome;
    try {
      const response = await siteFetch(`${location.origin}/api/marketplace/${encodeURIComponent(pick.id)}/bid`, {
        method: "POST", credentials: "include", headers: { "content-type": "application/json" },
        body: JSON.stringify({ amount: pick.amount }),
      });
      const text = await response.text().catch(() => "");
      let body = text;
      try { body = JSON.parse(text); } catch (_) { /* réponse non JSON : gardée en texte */ }
      outcome = bidOutcome(response.status, body);
    } catch (error) {
      outcome = { kind: "unclear", message: String((error && error.message) || error) };
    }
    const label = `« ${pick.title} » ${pick.rarity}`;
    await updateBid((b) => {
      if (outcome.kind === "ok") {
        b.log = [{ at: Date.now(), id: pick.id, title: pick.title, rarity: pick.rarity, amount: outcome.amount || pick.amount, price: pick.price, pct: pick.pct }, ...b.log].slice(0, 20);
        b.last = { at: Date.now(), text: `mise de ${wb(outcome.amount || pick.amount)} WB sur ${label} (cote ${wb(pick.price)} WB)` };
      } else if (outcome.kind === "verify") {
        b.paused = `${label} : ${outcome.message}. Fais-la sur le site, puis reprends.`;
      } else if (outcome.kind === "unclear") {
        b.paused = `${label} : pas de réponse claire du site (${outcome.message}). Vérifie tes mises avant de reprendre.`;
      } else {
        if (outcome.kind === "limit") b.nextAt = Date.now() + BID_LIMIT_MS;
        b.last = { at: Date.now(), text: `${label} refusée : ${outcome.message}${outcome.min ? ` (minimum ${wb(outcome.min)} WB)` : ""}` };
      }
    });
    if (outcome.kind === "ok") {
      mineCache = null;
      window.dispatchEvent(new CustomEvent("wikimasters:wikibidous-balance-refresh"));
    }
  }

  async function bidStatus() {
    return { rule: cleanBidRule(await store.get(BID_RULE_KEY, null)), state: await readBid() };
  }

  const bidTick = () => locked("wme-bid-run", { ifAvailable: true }, bidNext).catch(() => {});

  // ------------------------------------------------------------------ bilan, alerte paquets
  const noteDeals = (market) => locked("wme-deals", {}, async () => store.set(DEALS_KEY, recordDeals(await store.get(DEALS_KEY, null), market)));
  // Le carnet des achats et ventes n'est relu (il peut être gros) que quand il pourrait être dû, pas chaque minute.
  let dealsDueAt = 0;
  async function dealTick() {
    if (settings.dealBook === false || Date.now() < dealsDueAt) return;
    const book = await store.get(DEALS_KEY, null);
    if (!book || Date.now() - book.read >= DEALS_MS) await readMarketMine(true);
    else dealsDueAt = book.read + DEALS_MS;
  }

  // Pastille sur l'icône quand le stock de paquets est plein. Le profil est relu (la même route que le site, toutes les
  // minutes) : un paquet ouvert sur le téléphone est pris en compte. Sans lecture, pas de pastille.
  const showPacks = (info) => chrome.runtime.sendMessage({ type: "packs-full", ...info }).catch(() => {});
  async function packAlertTick() {
    if (settings.packAlert === false) return;
    const access = await store.get(SUPABASE_KEY, null);
    if (!access || Date.now() - (await store.get(PACK_READ_KEY, 0)) < PACK_READ_MS) return;
    await store.set(PACK_READ_KEY, Date.now());
    let packs = null;
    try {
      const data = await supaRead(access, "rpc/get_my_profile", { label: "Lecture du profil", method: "POST", body: "{}" });
      packs = packStock(Array.isArray(data) ? data[0] : data);
    } catch (_) {
      // profil illisible : pas d'alerte
    }
    showPacks(packs ? { full: packs.stock >= packs.cap, stock: packs.stock, cap: packs.cap } : { full: false });
  }
  window.addEventListener("pagehide", () => { showPacks({ full: false }); store.set(PACK_READ_KEY, 0); });

  // ------------------------------------------------------------------ alertes (#35), onglet du site ouvert. Un seul
  // onglet lit (verrou, au plus une fois par minute) ; tous écrivent le titre d'après la même lecture. Souhaits : les
  // notifications « marketplace_wishlist_listed » du site (lues, jamais marquées comme lues), puis la page de chaque
  // enchère annoncée (3 par minute au plus) comparée à la cote. Rien d'écrit sur le site, aucune mise.
  const ALERTS_KEY = "wmAlerts"; // { read, marketAt, market, seen, cursor, pending: [{ auctionId, at, found, auction }] }
  const ALERT_EVERY_MS = 55e3;
  const ALERT_IDLE_MS = 5 * 60e3; // aucune mise ni vente en cours : le marché est relu moins souvent
  const WISH_DETAILS = 3;
  const WISH_KEEP_MS = 15 * 60e3;
  const alertsOn = () => settings.alerts || {};
  const notify = (alerts) => (alerts.length ? chrome.runtime.sendMessage({ type: "notify", alerts }).catch(() => {}) : null);

  async function alertMarket(state) {
    const open = state.market && (state.market.bidding.length || state.market.selling.length);
    if (state.marketAt && Date.now() - state.marketAt < (open ? ALERT_EVERY_MS : ALERT_IDLE_MS)) return;
    const m = await readMarketMine(false);
    if (!m.known) return; // sans mon identifiant, toutes mes mises passeraient pour dépassées
    state.marketAt = Date.now();
    state.market = { bidding: m.bidding, selling: m.selling };
    if (!alertsOn().auctions) return;
    const { alerts, seen } = auctionAlerts(m, state.seen);
    state.seen = seen;
    notify(alerts);
  }

  async function alertWishes(state) {
    const a = await supaAccess();
    if (!state.cursor) state.cursor = new Date().toISOString();
    const rows = await supaRead(a, `notifications?select=created_at,data&user_id=eq.${encodeURIComponent(a.userId)}` +
      `&type=eq.marketplace_wishlist_listed&created_at=gt.${encodeURIComponent(state.cursor)}&order=created_at.asc&limit=50`,
      { label: "Lecture des notifications" }).catch(() => null);
    if (!rows) return;
    const fresh = wishListings(rows);
    if (fresh.length) state.cursor = fresh[fresh.length - 1].at;
    state.pending = [...(state.pending || []), ...fresh.map((l) => ({ ...l, found: Date.now() }))].slice(-30);
    let reads = 0;
    const keep = [];
    const alerts = [];
    for (const item of state.pending) {
      if (Date.now() - item.found > WISH_KEEP_MS) continue;
      if (!item.auction && reads < WISH_DETAILS) {
        reads += 1;
        const page = await siteFetch(`${location.origin}/api/marketplace/${encodeURIComponent(item.auctionId)}`, { credentials: "include" });
        if (page.ok) {
          const detail = await page.json();
          [item.auction] = auctionsIn({ auctions: [detail && detail.auction] });
          if (!item.auction || item.auction.shiny) continue; // illisible, ou shiny (sans cote)
        } else if (page.status === 404) continue;
        else reads = WISH_DETAILS; // le site refuse : on n'insiste pas
      }
      const auction = item.auction;
      if (!auction) { keep.push(item); continue; }
      if (auction.endAt && auction.endAt <= Date.now()) continue;
      const price = cardPriceInfo(auction.cardId, auction.rarity);
      if (price.state === "unknown") {
        want(auction.cardId, "background", auction.rarity);
        keep.push(item);
      } else if (price.state === "price" && price.sure && minBid(auction) < price.avg) {
        alerts.push({ key: `wish:${item.auctionId}`, title: "Souhait en vente sous sa cote",
          message: `${auction.title} (${auction.rarity}) : dès ${wb(minBid(auction))} WB, cote ${wb(price.avg)} WB`,
          path: `/marketplace/${item.auctionId}` });
      }
    }
    state.pending = keep;
    notify(alerts);
  }

  async function alertRead() {
    const on = alertsOn();
    if (!(on.auctions || on.wishes || on.title) || currentPauses().length) return;
    const state = await store.get(ALERTS_KEY, {});
    if (state.read && Date.now() - state.read < ALERT_EVERY_MS) return;
    state.read = Date.now();
    try {
      if (on.auctions || on.title) await alertMarket(state);
      if (on.wishes) await alertWishes(state);
    } finally {
      await store.set(ALERTS_KEY, state);
    }
  }

  async function showTitle() {
    const state = alertsOn().title ? await store.get(ALERTS_KEY, {}) : {};
    // Lecture trop ancienne (aucun onglet n'a lu depuis 10 min) : rien plutôt qu'un statut faux.
    const status = state.marketAt && Date.now() - state.marketAt < 2 * ALERT_IDLE_MS ? titleStatus(state.market) : "";
    const next = retitle(document.title, status);
    if (next !== document.title) document.title = next;
  }
  const alertTick = () => locked("wme-alerts", { ifAvailable: true }, alertRead).catch(() => {}).then(showTitle).catch(() => {});

  // ------------------------------------------------------------------ trafic Wikipédia (#34), à la demande : mes L, UR, SR
  // et mes souhaits (300 titres au plus), une lecture par article et par jour. Seuls les titres vont à Wikimedia.
  const VIEWS_KEY = "wmViews"; // { day, titles: { titre: { recent, base, ratio } } }
  const VIEWS_MAX = 300;
  let viewsJob = { running: false, done: 0, total: 0, error: "" };

  async function readViews() {
    const collection = await readCollection(false);
    const wishes = await readWishlist(false).catch(() => []);
    const order = collection.rows.filter((r) => ["L", "UR", "SR"].includes(r[2])).sort((a, b) => rank(b[2]) - rank(a[2]))
      .map((r) => collection.titles[r[1]]).filter(Boolean);
    const titles = [...new Set([...wishes.map((w) => w.title), ...order])].slice(0, VIEWS_MAX);
    const stamp = (days) => new Date(Date.now() - days * 86400e3).toISOString().slice(0, 10).replaceAll("-", "");
    const day = stamp(0);
    let saved = await store.get(VIEWS_KEY, null);
    if (!saved || saved.day !== day) saved = { day, titles: {} };
    const todo = titles.filter((t) => !saved.titles[t]);
    viewsJob.total = todo.length;
    for (const [i, title] of todo.entries()) {
      saved.titles[title] = viewTrend(await WMW.views(title, stamp(36), stamp(1)));
      viewsJob.done = i + 1;
      if (i % 20 === 19 || i === todo.length - 1) await store.set(VIEWS_KEY, saved);
    }
  }

  function startViews() {
    if (viewsJob.running) return;
    viewsJob = { running: true, done: 0, total: 0, error: "" };
    readViews().catch((error) => { viewsJob.error = String((error && error.message) || error); }).finally(() => { viewsJob.running = false; });
  }

  async function viewsStatus() {
    const saved = await store.get(VIEWS_KEY, null);
    const collection = await collectionView();
    const mine = new Set(collection ? collection.rows.map((r) => collection.titles[r[1]]) : []);
    const cards = saved ? Object.entries(saved.titles).map(([title, trend]) => ({ title, trend, mine: mine.has(title) })) : [];
    return { job: viewsJob, day: saved && saved.day, read: cards.length, rising: risingCards(cards) };
  }

  // ------------------------------------------------------------------ échange équilibré (#38) avec un ami déjà lu.
  // Lecture seule : l'offre se compose à la main sur le site. Prix fiables seulement, jamais un favori ni un shiny.
  async function tradeOffer(pseudo, code) {
    const friend = friendCache.get(String(pseudo || "").toLowerCase());
    if (!friend) throw new Error(`Collection de ${pseudo} pas encore lue : clique sur « Lire sa collection ».`);
    const interest = code ? decodeInterest(code) : [];
    if (!interest) throw new Error("Profil illisible : il commence par « WM1: ».");
    const wanted = new Set(interest);
    const wishes = new Set((await readWishlist(false)).map((w) => w.id));
    const collection = await readCollection(false);
    const priced = (id, rarity) => {
      const p = cardPriceInfo(id, rarity);
      return p.state === "price" && p.sure ? p.avg : null;
    };
    const entry = (titles, id, rarity) => ({ id, title: titles[id] || id, rarity, price: priced(id, rarity) });
    const theirs = new Map(); // une ligne par carte qu'il peut me donner
    for (const [, id, rarity, , starred, shiny] of friend.rows) {
      if (wishes.has(id) && !starred && !shiny) theirs.set(id, entry(friend.titles, id, rarity));
    }
    const has = new Set(friend.rows.map((r) => r[1]));
    const total = new Map();
    for (const r of collection.rows) total.set(r[1], (total.get(r[1]) || 0) + r[3]);
    const spare = new Map(); // un exemplaire en trop par carte : celui qu'il cherche, sinon qu'il n'a pas (raretés lues)
    for (const [, id, rarity, , starred, shiny] of collection.rows) {
      if (starred || shiny || total.get(id) < 2 || wishes.has(id)) continue;
      const looked = wanted.has(id) || (friend.rarities.includes(rarity) && !has.has(id));
      if (looked) spare.set(id, { ...entry(collection.titles, id, rarity), wanted: wanted.has(id) });
    }
    const usable = (list) => [...list.values()].filter((c) => c.price !== null);
    return { ...balancedOffer(usable(theirs), usable(spare)), theirs: theirs.size, spare: spare.size,
      unpriced: [...theirs.values(), ...spare.values()].filter((c) => c.price === null).length };
  }
  const myInterest = async () => encodeInterest((await readWishlist(false)).map((w) => w.id));

  // Profit par carte (#32). Latent : les cartes achetées, pas revendues et encore dans ma collection, à la cote.
  async function dealGains() {
    const { realized, total, held } = dealProfit(await store.get(DEALS_KEY, null));
    const collection = await readCollection(false).catch(() => null);
    const mine = new Set(collection ? collection.rows.map((r) => `${r[1]}|${r[2]}`) : []);
    const open = held.filter((h) => mine.has(`${h.cardId}|${h.rarity}`)).map((h) => {
      const price = cardPrice(h.cardId, h.rarity);
      return { ...h, quote: price ? price.avg : null, gain: price ? price.avg - h.paid : null };
    });
    return { realized: realized.slice(0, 50), total, open: open.slice(0, 50), latent: open.reduce((n, h) => n + (h.gain || 0), 0) };
  }

  // ------------------------------------------------------------------ succès (fonction avancée claimAchievements) : ce que
  // fait la page /achievements du site. Vérification (débloque les succès atteints), lecture des débloqués pas encore
  // réclamés, puis une réclamation par seconde ; arrêt au premier refus.
  const CLAIM_KEY = "wmClaim"; // { auto, at (dernier passage automatique) }
  const CLAIM_EVERY_MS = 15 * 60e3;
  let claiming = null;

  async function claimable() {
    const a = await supaAccess();
    const get = (query) => supaRead(a, query, { label: "Lecture des succès" });
    const mine = await get(`user_achievements?select=achievement_id&user_id=eq.${encodeURIComponent(a.userId)}&claimed_at=is.null`);
    if (!mine.length) return [];
    const all = new Map((await get("achievements?select=id,title,wikibidous_reward")).map((x) => [x.id, x]));
    return mine.map((m) => all.get(m.achievement_id)).filter(Boolean)
      .map((x) => ({ id: x.id, title: String(x.title || x.id), reward: Number(x.wikibidous_reward) || 0 }));
  }

  async function sitePost(path, body) {
    const response = await siteFetch(location.origin + path, { method: "POST", credentials: "include",
      headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || (data && data.error)) {
      if (data && data.human_verification_required) throw new Error("le site demande une vérification : fais-la sur le site");
      throw new Error((data && (data.error || data.message)) || `refusé par le site (HTTP ${response.status})`);
    }
    return data;
  }

  const claimCheck = () => sitePost("/api/achievements/check", { event: "achievements_sync" }).then(claimable);

  function claimAll() {
    claiming ||= (async () => {
      const done = [];
      try {
        for (const item of await claimCheck()) {
          if (done.length) await sleep(1000);
          await sitePost("/api/achievements/claim", { achievement_id: item.id });
          done.push(item);
        }
      } finally {
        if (done.length) window.dispatchEvent(new CustomEvent("wikimasters:wikibidous-balance-refresh"));
      }
      return { count: done.length, reward: done.reduce((n, x) => n + x.reward, 0), titles: done.map((x) => x.title) };
    })().finally(() => { claiming = null; });
    return claiming;
  }

  const claimTick = () => locked("wme-claim", { ifAvailable: true }, async () => {
    const saved = await store.get(CLAIM_KEY, {});
    if (!labOn(labs, "claimAchievements") || !saved.auto || document.hidden || Date.now() - (saved.at || 0) < CLAIM_EVERY_MS) return;
    await store.set(CLAIM_KEY, { ...saved, at: Date.now() });
    await claimAll();
  }).catch(() => {});

  // ------------------------------------------------------------------ le dernier paquet, carte par carte : favori et
  // étiquettes (les écritures de l'éditeur du site), et le paquet suivant sur un clic. Seulement les cartes du dernier
  // paquet ouvert dans cet onglet.
  const inPack = (copy) => {
    const card = lastPack && lastPack.cards.find((c) => c.copy === String(copy));
    if (!card) throw new Error("Cette carte n'est pas dans le dernier paquet.");
    return card;
  };

  async function packInfo() {
    if (!lastPack) return { at: 0, cards: [], tags: {} };
    let collection = await readCollection(false);
    const known = new Set(collection.rows.map((r) => r[0]));
    if (lastPack.cards.some((c) => !c.discarded && !known.has(c.copy))) collection = await readCollection(true);
    const total = new Map();
    for (const r of collection.rows) total.set(r[1], (total.get(r[1]) || 0) + r[3]);
    const cards = lastPack.cards.filter((c) => !c.discarded).map((c) => {
      const row = collection.rows.find((r) => r[0] === c.copy);
      return row && { copy: c.copy, id: row[1], title: c.title, rarity: c.rarity, shiny: c.shiny, starred: Boolean(row[4]),
        total: total.get(row[1]), price: c.shiny ? null : (cardPrice(row[1], c.rarity) || {}).avg ?? null,
        tags: (collection.cardTags || {})[c.copy] || [] };
    }).filter(Boolean);
    return { at: lastPack.at, cards, tags: collection.tags || {} };
  }

  // La collection gardée suit l'écriture, pour que les filtres et la vente par règle la voient tout de suite.
  async function patchCollection(change) {
    const collection = await store.get(COLLECTION_KEY, null);
    if (!collection) return;
    change(collection);
    await store.set(COLLECTION_KEY, collection);
  }

  async function packStar(copy, on) {
    const card = inPack(copy);
    const a = await supaAccess();
    const response = await supaWrite("PATCH", `user_cards?id=eq.${encodeURIComponent(card.copy)}&user_id=eq.${encodeURIComponent(a.userId)}`, { starred: Boolean(on) });
    if (!response.ok) throw new Error(`Favori refusé (HTTP ${response.status})`);
    await patchCollection((c) => { for (const row of c.rows) if (row[0] === card.copy) row[4] = on ? 1 : 0; });
  }

  async function packTag(copy, tag, on) {
    const card = inPack(copy);
    if (!/^[\w-]{1,64}$/.test(String(tag))) throw new Error("Étiquette inconnue.");
    const response = on ? await supaWrite("POST", "user_card_tags", { user_card_id: card.copy, tag_id: tag })
      : await supaWrite("DELETE", `user_card_tags?tag_id=eq.${encodeURIComponent(tag)}&user_card_id=eq.${encodeURIComponent(card.copy)}`);
    if (!response.ok && response.status !== 409) throw new Error(`Étiquette refusée (HTTP ${response.status})`);
    await patchCollection((c) => {
      const links = ((c.cardTags ||= {})[card.copy] || []).filter((t) => t !== tag);
      c.cardTags[card.copy] = on ? [...links, tag] : links;
    });
  }

  // ------------------------------------------------------------------ règles de paquet : étiquette, favori, notification
  // Les règles du joueur (settings.packRules, src/lib.js packRulePlan) sont appliquées à chaque paquet ouvert, et à la demande
  // sur toute la collection gardée. Ce sont les écritures de l'éditeur du site (favori, étiquette), pas une action à la place
  // du joueur : coupées tant qu'aucune règle n'existe. Une carte qui doit devenir favorite n'est jamais défaussée à l'ouverture.
  const RULE_BATCH = 100;
  let ruleJob = { running: false, phase: "", done: 0, total: 0, starred: 0, tagged: 0, error: "", at: 0 };
  let ruleError = ""; // dernière erreur d'une règle appliquée à l'ouverture d'un paquet

  async function tagIdFor(a, name, known) {
    const key = tagKey(name);
    let id = tagIds(known)[key];
    if (id) return id;
    const response = await supaWrite("POST", "tags", { user_id: a.userId, name, color: "#6b7280" });
    if (!response.ok && response.status !== 409) throw new Error(`Création de l'étiquette « ${name} » refusée (HTTP ${response.status})`);
    Object.assign(known, await siteTags(a));
    id = tagIds(known)[key];
    if (!id) throw new Error(`Étiquette « ${name} » introuvable après sa création.`);
    return id;
  }

  // Pose un plan (packRulePlan) : les favoris, puis chaque étiquette, par lots. progress(n) après chaque lot.
  async function runRulePlan(plan, progress = () => {}) {
    const a = await supaAccess();
    const out = { starred: 0, tagged: 0 };
    for (let i = 0; i < plan.star.length; i += RULE_BATCH) {
      const chunk = plan.star.slice(i, i + RULE_BATCH);
      const response = await supaWrite("PATCH", `user_cards?user_id=eq.${encodeURIComponent(a.userId)}&id=in.(${chunk.map(encodeURIComponent).join(",")})`, { starred: true });
      if (!response.ok) throw new Error(`Favori refusé (HTTP ${response.status})`);
      const done = new Set(chunk);
      await patchCollection((c) => { for (const row of c.rows) if (done.has(row[0])) row[4] = 1; });
      out.starred += chunk.length;
      progress(chunk.length);
      await sleep(TAG_GAP_MS);
    }
    const names = Object.keys(plan.tags);
    const known = names.length ? await siteTags(a) : {};
    for (const name of names) {
      const tag = await tagIdFor(a, name, known);
      const copies = plan.tags[name];
      for (let i = 0; i < copies.length; i += RULE_BATCH) {
        const chunk = copies.slice(i, i + RULE_BATCH);
        let response = await supaWrite("POST", "user_card_tags", chunk.map((c) => ({ user_card_id: c, tag_id: tag })));
        if (response.status === 409) {
          // Une des cartes l'a déjà : le lot entier est refusé, on reprend une par une.
          for (const c of chunk) {
            response = await supaWrite("POST", "user_card_tags", { user_card_id: c, tag_id: tag });
            if (!response.ok && response.status !== 409) break;
            await sleep(TAG_GAP_MS);
          }
        }
        if (!response.ok && response.status !== 409) throw new Error(`Pose d'étiquette refusée (HTTP ${response.status})`);
        await patchCollection((c) => {
          c.tags = { ...(c.tags || {}), [tag]: known[tag] };
          for (const copy of chunk) {
            const links = ((c.cardTags ||= {})[copy] ||= []);
            if (!links.includes(tag)) links.push(tag);
          }
        });
        out.tagged += chunk.length;
        progress(chunk.length);
        await sleep(TAG_GAP_MS);
      }
    }
    return out;
  }

  // Un paquet vient de s'ouvrir : les favoris sont connus tout de suite (pour que la défausse les épargne), les écritures
  // et la notification suivent. La notification : seulement pour un paquet ouvert par l'extension ou onglet caché (sinon on
  // regarde déjà les cartes).
  const packRuleCards = (pack) => pack.cards.map((c) => ({ copy: c.copy, title: c.title, rarity: c.rarity, shiny: c.shiny, q: c.q }));
  function packRulesKeep(pack) {
    const rules = settings.packRules || [];
    if (!rules.length) return null;
    const plan = packRulePlan(rules, packRuleCards(pack));
    const star = new Set(plan.star);
    for (const c of pack.cards) if (star.has(c.copy)) c.keep = true;
    return plan;
  }
  async function packRulesRun(plan, auto) {
    if (!plan) return;
    if (plan.notify.length && (auto || document.hidden)) {
      const few = plan.notify.length <= 3;
      notify(few ? plan.notify.map((n) => ({ path: "/pulls", key: `pack-${n.copy}`, title: `Paquet : ${n.title}`, message: `${n.rarity}${n.shiny ? " shiny" : ""} dans ton paquet.` }))
        : [{ path: "/pulls", key: `pack-${Date.now()}`, title: `Paquet : ${plan.notify.length} cartes à voir`,
          message: plan.notify.slice(0, 4).map((n) => `${n.title} (${n.rarity})`).join(", ") + "…" }]);
    }
    if (plan.star.length || Object.keys(plan.tags).length) {
      try {
        await runRulePlan(plan);
        ruleError = "";
      } catch (error) {
        ruleError = String((error && error.message) || error);
      }
    }
  }

  // Sur la collection gardée : ce que les règles poseraient (aperçu), puis la pose, en tâche de fond.
  async function rulePlanForCollection() {
    const rules = settings.packRules || [];
    if (!rules.some((r) => r.star || r.tag)) throw new Error("Aucune règle d'étiquette ou de favori.");
    const wantsQ = rules.some((r) => r.qMin !== null || r.qMax !== null);
    let collection = await readCollection(false);
    if (wantsQ && !collection.scores) collection = await readCollection(true); // collection gardée avant les Q-Scores
    if (collection.tagsError && rules.some((r) => r.tag)) throw new Error(`Étiquettes illisibles : ${collection.tagsError}`);
    const cards = collection.rows.map((r) => ({ copy: r[0], title: collection.titles[r[1]] || "", rarity: r[2], shiny: Boolean(r[5]), starred: Boolean(r[4]), q: (collection.scores || {})[r[1]],
      tags: ((collection.cardTags || {})[r[0]] || []).map((id) => (collection.tags || {})[id] || "") }));
    const plan = packRulePlan(rules.map((r) => ({ ...r, notify: false })), cards);
    return { plan, titles: new Map(cards.map((c) => [c.copy, c.title])) };
  }
  async function packRulesPreview() {
    const { plan, titles } = await rulePlanForCollection();
    const sample = [...new Set([...plan.star, ...Object.values(plan.tags).flat()])].slice(0, 15).map((c) => titles.get(c));
    return { star: plan.star.length, tags: Object.fromEntries(Object.entries(plan.tags).map(([n, l]) => [n, l.length])), sample, job: ruleJob };
  }
  async function packRulesApply() {
    if (ruleJob.running) throw new Error("Une pose est déjà en cours.");
    const { plan } = await rulePlanForCollection();
    const total = plan.star.length + Object.values(plan.tags).reduce((n, l) => n + l.length, 0);
    if (!total) throw new Error("Rien à poser : ta collection suit déjà les règles.");
    ruleJob = { running: true, phase: "Pose en cours", done: 0, total, starred: 0, tagged: 0, error: "", at: Date.now() };
    const job = ruleJob;
    runRulePlan(plan, (n) => { job.done += n; })
      .then((out) => Object.assign(job, out, { phase: "Terminé" }))
      .catch((error) => { job.error = String((error && error.message) || error); job.phase = "Arrêté"; })
      .finally(() => { job.running = false; job.at = Date.now(); });
    return job;
  }

  // « Ouvrir le prochain » : les boutons du site, comme le joueur. Les cartes doivent être toutes révélées.
  async function openNextPack() {
    if (!location.pathname.startsWith("/pulls")) throw new Error("Ouvre la page des paquets du site.");
    const openButton = () => {
      const img = document.querySelector('button img[alt="Ouvrir un paquet"]');
      return img && img.closest("button");
    };
    if (!openButton()) {
      const buttons = [...document.querySelectorAll("button")];
      const next = buttons.find((b) => /^continuer$/i.test(b.textContent.trim()));
      if (!next) throw new Error(buttons.some((b) => /^encore \d+ cartes?$/i.test(b.textContent.trim()))
        ? "Finis d'abord de révéler les cartes." : "Bouton du paquet suivant introuvable sur la page.");
      next.click();
    }
    for (let i = 0; i < 25; i++) {
      const button = openButton();
      if (button && !button.disabled) {
        button.click();
        return;
      }
      await sleep(200);
    }
    throw new Error("Aucun paquet à ouvrir.");
  }

  // Défausse des exemplaires cochés dans les Filtres : la route de défausse groupée, par lots de 50. Jamais un favori,
  // un shiny, ni une ligne de plusieurs exemplaires (le site la défausserait en entier).
  async function discardSelected(copies) {
    const wanted = new Set((copies || []).map(String));
    const collection = await readCollection(true);
    const ids = collection.rows.filter((r) => wanted.has(r[0]) && !r[4] && !r[5] && r[3] <= 1).map((r) => r[0]);
    let count = 0;
    try {
      for (let i = 0; i < ids.length; i += BULK_BATCH) {
        if (i) await sleep(1500);
        const chunk = ids.slice(i, i + BULK_BATCH);
        const data = await sitePost("/api/user-cards/bulk-discard", { card_ids: chunk });
        const done = Number(data.discarded_count) || 0;
        count += done;
        if (done < chunk.length) throw new Error(`le site n'a défaussé que ${count} carte(s) : relis ta collection`);
        const gone = new Set(chunk);
        await patchCollection((c) => { c.rows = c.rows.filter((r) => !gone.has(r[0])); });
      }
    } finally {
      if (count) window.dispatchEvent(new CustomEvent("wikimasters:wikibidous-balance-refresh"));
    }
    return { count, skipped: wanted.size - ids.length };
  }

  // ------------------------------------------------------------------ Sniper : le marché n'est lu qu'à la demande, une page
  // de 50 enchères par clic (la route de la page Marché) ; les prix manquants rejoignent la file habituelle. Le Sniper ne
  // mise pas : seule l'enchère automatique (bidNext, plus haut) le fait.
  let sniper = { list: [], page: 0, hasMore: false, query: "", at: 0, loading: false, error: "" };

  // Une page de 50 enchères du marché (la route de la page Marché), pour le Sniper et l'enchère automatique.
  // -> { found: [auctionsIn() + { id, seller, bidder }], hasMore } ; une limite du site est signalée par error.limited.
  async function readMarketPage(page, query) {
    const response = await siteFetch(`${location.origin}/api/marketplace?page=${page}&${query}`, { credentials: "include" });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      const limited = Boolean(siteLimit(response.status, body));
      throw Object.assign(new Error(limited ? "le site limite les lectures : réessaie dans quelques minutes" : `marché refusé par le site (HTTP ${response.status})`), { limited });
    }
    const data = await response.json();
    const found = (data.auctions || []).flatMap((raw) => {
      const [a] = auctionsIn({ auctions: [raw] });
      return a && raw.id ? [{ ...a, id: String(raw.id), seller: String(raw.seller_id || ""), bidder: String(raw.current_bidder_id || "") }] : [];
    });
    return { found, hasMore: Boolean(data.hasMore) };
  }

  async function sniperRead({ sort, rarities, more }) {
    if (sniper.loading) return;
    const order = sort === "recent" ? "recent" : "ending_soon";
    const wanted = (rarities || []).filter((r) => rank(r) >= 0);
    const query = `limit=50&sort=${order}${wanted.map((r) => `&rarity=${r}`).join("")}`;
    const next = more && query === sniper.query ? sniper.page + 1 : 1;
    sniper = { ...sniper, loading: true, error: "", query, list: next === 1 ? [] : sniper.list };
    try {
      const { found, hasMore } = await readMarketPage(next, query);
      const ids = new Set(sniper.list.map((a) => a.id));
      sniper = { ...sniper, list: [...sniper.list, ...found.filter((a) => !ids.has(a.id))], page: next, hasMore, at: Date.now() };
      for (const a of found) if (!a.shiny && cardPriceInfo(a.cardId, a.rarity).state === "unknown") want(a.cardId, "page", a.rarity);
    } catch (error) {
      sniper.error = String((error && error.message) || error);
    } finally {
      sniper.loading = false;
    }
  }

  async function sniperStatus(minPct) {
    const access = await store.get(SUPABASE_KEY, null);
    const me = access ? (await session(access.base).catch(() => ({}))).userId || "" : "";
    const { deals, unknown } = sniperDeals(sniper.list, cardPriceInfo, me, Number(minPct) || 0);
    return { deals: deals.slice(0, 100), waiting: unknown.length, read: sniper.list.length, hasMore: sniper.hasMore,
      at: sniper.at, loading: sniper.loading, error: sniper.error };
  }

  async function panelSummary(refresh) {
    const collection = await readCollection(refresh);
    startSharedFill(refresh);
    const summary = collectionSummary(collection.rows, collection.titles, cardPrice);
    const history = addDailyValue(await store.get(VALUE_KEY, {}), new Date().toISOString().slice(0, 10), summary.value);
    store.set(VALUE_KEY, history);
    const missing = {};
    for (const [, cardId, rarity, , , shiny] of collection.rows) {
      if (!shiny && !cardPrice(cardId, rarity)) (missing[rarity] ||= new Set()).add(cardId);
    }
    return {
      at: collection.at, summary: { ...summary, duplicates: summary.duplicates.slice(0, 300) }, history,
      missing: Object.fromEntries(Object.entries(missing).map(([r, set]) => [r, set.size])),
      waiting: queue.size,
      sharedFill: sharedFill.text,
    };
  }

  // Prix manquants des raretés choisies : mis en file après les cartes affichées (priorité « background »), les plus
  // rares d'abord. Le cache partagé est consulté avant chaque lecture.
  async function loadMissingPrices(rarities) {
    const collection = await readCollection(false);
    const wanted = new Set(rarities);
    const cards = collection.rows.filter(([, cardId, rarity, , , shiny]) => !shiny && wanted.has(rarity) && !cardPrice(cardId, rarity))
      .sort((a, b) => rank(b[2]) - rank(a[2]));
    const done = new Set();
    for (const [, cardId, rarity] of cards) {
      if (done.has(cardId)) continue;
      done.add(cardId);
      want(cardId, "background", rarity);
    }
    return done.size;
  }

  // Les 5 dernières ventes lues par le site lui-même (onglet Marché d'une fiche) : sans rareté demandée et moins de 5
  // ventes en tout, c'est toute l'histoire de la carte, et donc son prix, sans requête de plus.
  async function fromSiteSales(url, data) {
    const match = /\/api\/marketplace\/cards\/([^/?#]+)\/sales/.exec(String(url));
    if (!match || new URL(String(url), location.origin).searchParams.get("rarity") || !salesComplete(data)) return;
    await ready;
    const id = decodeURIComponent(match[1]);
    const mine = prices[id];
    if (mine && !mine.failed && Date.now() - mine.at < 60e3) return;
    remember(id, historyFromSales(data.recent), Date.now());
    queue.delete(id);
    savePricesSoon();
    scheduleBadges();
  }

  // ------------------------------------------------------------------ images Wikipédia (#25, option)
  // Une carte sans image (le site n'en a pas, et ne l'a pas masquée) reçoit la vignette de son article, par l'API publique
  // de Wikipédia (titre seulement, sans cookie). Posée par-dessus l'emplacement de l'image du site, jamais à la place
  // d'une image masquée.
  const wikiImages = new Map(); // titre -> adresse de la vignette, "" si l'article n'en a pas, Promise en cours
  function wikiThumb(entry) {
    const key = entry.url || entry.title;
    if (wikiImages.has(key)) return wikiImages.get(key);
    let lang = "fr";
    let page = entry.title.replace(/ /g, "_");
    const m = /^https:\/\/([a-z-]+)\.wikipedia\.org\/wiki\/(.+)$/.exec(entry.url || "");
    if (m) [lang, page] = [m[1], decodeURIComponent(m[2])];
    const pending = fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(page)}`, { credentials: "omit" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const src = (data && ((data.thumbnail && data.thumbnail.source) || (data.originalimage && data.originalimage.source))) || "";
        const url = /^https:\/\/upload\.wikimedia\.org\//.test(src) ? src : "";
        wikiImages.set(key, url);
        return url;
      }, () => { wikiImages.set(key, ""); return ""; });
    wikiImages.set(key, pending);
    return pending;
  }

  async function fillImage(tile, entry) {
    if (tile.querySelector(".wme-art")) return;
    const biggest = [...tile.querySelectorAll("img")].sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    })[0];
    const holder = biggest && biggest.parentElement;
    if (!holder) return;
    const url = await wikiThumb(entry);
    if (!url || !holder.isConnected || tile.querySelector(".wme-art")) return;
    if (getComputedStyle(holder).position === "static") holder.style.position = "relative";
    const img = Object.assign(document.createElement("img"), { src: url, alt: "", className: "wme-art", referrerPolicy: "no-referrer" });
    img.title = "Image de l'article Wikipédia (le site n'en a pas)";
    holder.append(img);
  }

  // Onglet caché (autre onglet devant, fenêtre réduite) : rien n'est dessiné, la page l'est en revenant. Avec
  // plusieurs comptes ou navigateurs ouverts côte à côte, seuls les onglets regardés travaillent.
  let drawPending = false;
  let copiesRead = { href: "", at: 0 };
  function drawBadges() {
    if (document.hidden) {
      drawPending = true;
      return;
    }
    // Les copies du sessionStorage (jusqu'à plusieurs Mo) : relues en changeant de page, sinon au plus toutes les 5 s.
    if (copiesRead.href !== location.href || Date.now() - copiesRead.at > 5e3) {
      copiesRead = { href: location.href, at: Date.now() };
      readSessionCopies();
    }
    document.documentElement.classList.toggle("wme-hover-only", hoverOnly());
    if (!settings.badges) {
      document.querySelectorAll(OURS).forEach((b) => b.remove());
      pageTiles = new Map();
      shownTiles = 0;
      shownValue = 0;
      shownTrades = [];
      return;
    }
    rarityMemo = new Map();
    try {
      // 1. Lectures seules : tuiles, raretés, mesures. 2. Écritures. Jamais de mesure entre deux écritures.
      const tiles = findTiles();
      const looks = tiles.map(([tile, entry]) => measureBadge(tile, tileRarity(tile, entry).el));
      pageTiles = new Map();
      for (const [tile, entry] of tiles) (pageTiles.get(entry.id) || pageTiles.set(entry.id, []).get(entry.id)).push(tile);
      shownTiles = tiles.length;
      shownValue = tiles.reduce((sum, [tile, entry], i) => sum + badge(tile, entry, looks[i]), 0);
      pageCards = tiles.map(([tile, entry]) => ({ id: entry.id, title: entry.title, ...pickKeys(tileRarity(tile, entry), ["rarity", "shiny"]) }));
      drawTrades(tiles);
      drawTradeDraft(tiles);
    } finally {
      rarityMemo = null;
    }
  }

  // Le site est une application « une seule page » : il remplace des morceaux du DOM sans recharger. On redessine
  // les badges quand la page change (en ignorant nos propres changements).
  const isOurs = (node) => {
    const el = node instanceof Element ? node : node.parentElement;
    return Boolean(el && el.closest(OURS));
  };
  const ourChange = (m) => isOurs(m.target) ||
    (m.addedNodes.length + m.removedNodes.length > 0 &&
      [...m.addedNodes, ...m.removedNodes].every((n) => n instanceof Element && n.matches(OURS)));
  // Un texte qui change sans être un titre de carte ni une rareté (compte à rebours d'une enchère, solde, horloge) ne
  // déplace aucun badge : redessin groupé, au plus toutes les 5 s, au lieu de chaque seconde.
  const SLOW_DRAW_MS = 5e3;
  let slowTimer = null;
  const textMatters = (text) => Boolean(text) && (seen.has(norm(text)) || Boolean(rarityCode(text)));
  const textOnly = (m) => m.type === "characterData" ||
    [...m.addedNodes, ...m.removedNodes].every((n) => n.nodeType === Node.TEXT_NODE);
  const textChangeMatters = (m) => (m.type === "characterData" ? textMatters(m.target.nodeValue) || textMatters(m.oldValue)
    : [...m.addedNodes, ...m.removedNodes].some((n) => textMatters(n.nodeValue)));
  new MutationObserver((mutations) => {
    const theirs = mutations.filter((m) => !ourChange(m));
    if (!theirs.length) return;
    if (document.hidden) {
      drawPending = true;
      return;
    }
    if (theirs.some((m) => !textOnly(m) || textChangeMatters(m))) scheduleBadges();
    else slowTimer ||= setTimeout(() => { slowTimer = null; scheduleBadges(); }, SLOW_DRAW_MS);
  }).observe(document.body, { childList: true, subtree: true, characterData: true, characterDataOldValue: true });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || !drawPending) return;
    drawPending = false;
    scheduleBadges();
  });

  // ------------------------------------------------------------------ récap des paquets ouverts
  // src/inject.js signale chaque ouverture réussie (« pack-opened », avec la réponse du site). Tous les paquets sont
  // notés : « auto » si src/click.js vient de cliquer, sinon ouvert à la main. Ce script est le seul à écrire le
  // journal : deux écrivains se marcheraient dessus (l'un écraserait le paquet ajouté par l'autre).
  // Format compact du journal : voir addPull dans src/lib.js.
  const seenPackIds = new Set();
  window.addEventListener("message", async (event) => {
    if (event.source !== window || !event.data || event.data.source !== "wme-click") return;
    if (event.data.type !== "pack-opened") return;
    // Le même paquet renvoyé (src/inject.js garde les messages arrivés avant nous) ou trop ancien : déjà compté, ou jamais vu ici.
    if (event.data.id) {
      if (seenPackIds.has(event.data.id) || Date.now() - Number(event.data.at || 0) > 30e3) return;
      seenPackIds.add(event.data.id);
    }
    await ready; // le journal enregistré d'abord : sinon ce paquet l'écraserait
    const clickState = typeof window.__wmeClickState === "function" ? window.__wmeClickState() : null;
    const auto = Boolean(clickState && Date.now() - clickState.autoClickAt <= AUTO_PULL_WINDOW_MS);
    // Nouvelle ou doublon : d'après la possession connue avant ce paquet (exacte depuis la lecture de la collection).
    const cards = cardsIn(event.data.data).map((c) => ({ ...c, isNew: owned.has(c.id) ? !owned.get(c.id) : undefined }));
    for (const c of cards) owned.set(c.id, true);
    pullLog = addPull(pullLog, { at: Date.now(), auto, cards }, PULLS_MAX);
    store.set(PULLS_KEY, pullLog);
    for (const c of cards) if (!c.shiny) want(c.id, "urgent", c.rarity);
    // Le paquet avec ses exemplaires, pour la défausse (onglet Page sur /pulls, et la défausse automatique).
    const wasOwned = new Map(cards.map((c) => [c.id, c.isNew === undefined ? undefined : !c.isNew]));
    lastPack = { at: Date.now(), cards: packCardsIn(event.data.data).map((c) => ({ ...c, wasOwned: wasOwned.get(c.id), discarded: false })) };
    if (Number.isFinite(Number(event.data.data && event.data.data.packs_remaining)) && siteProfile) {
      siteProfile = { at: siteProfile.at, data: { ...siteProfile.data, packs_remaining: Number(event.data.data.packs_remaining), last_normal_pack_opened_at: new Date().toISOString() } };
    }
    // Souhaits possédés : après la défausse, pour ne pas retirer une carte qui vient d'être défaussée.
    const pack = lastPack;
    const rulePlan = packRulesKeep(pack); // avant la défausse : une carte à mettre en favori n'est pas défaussée
    packRulesRun(rulePlan, auto).catch(() => {});
    autoDiscard(pack).catch(() => {})
      .then(() => pruneWishlist(pack.cards.filter((c) => !c.discarded).map((c) => c.id))).catch(() => {});
  });

  // ------------------------------------------------------------------ défausse (une carte contre 1 WikiBidou)
  // La requête du récapitulatif de paquet du site : POST /api/user-cards/{exemplaire}/discard, sans corps. Une à la
  // fois, 0,8 s d'écart ; arrêt au premier refus (vérification humaine, carte engagée…). Jamais un favori : une carte
  // qui sort d'un paquet n'en est pas un, et la défausse à la main ne vise que le dernier paquet.
  let lastPack = null; // { at, cards: [{ id, title, rarity, shiny, copy, wasOwned, discarded }] }
  let discardLog = []; // dernières défausses : [{ at, title, rarity, price, auto }]
  let discarding = Promise.resolve();
  function discardCards(list, auto) {
    const run = discarding.then(async () => {
      let done = 0;
      for (const c of list) {
        if (c.discarded) continue;
        if (done) await sleep(800);
        const response = await siteFetch(`${location.origin}/api/user-cards/${encodeURIComponent(c.copy)}/discard`, { method: "POST", credentials: "include" });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || (data && data.error)) {
          if (data && (data.human_verification_required || data.code === "human_verification_required")) throw new Error("le site demande une vérification : fais-la sur le site");
          throw new Error((data && (data.error || data.message)) || `refusée par le site (HTTP ${response.status})`);
        }
        c.discarded = true;
        done += 1;
        if (c.wasOwned === false && !list.some((o) => o !== c && o.id === c.id && !o.discarded)) owned.set(c.id, false);
        discardLog = [{ at: Date.now(), title: c.title, rarity: c.rarity, price: priceOf(c, true), auto }, ...discardLog].slice(0, 30);
      }
      if (done) window.dispatchEvent(new CustomEvent("wikimasters:wikibidous-balance-refresh")); // le site relit son solde
      return done;
    });
    discarding = run.catch(() => {});
    return run;
  }

  // Défausse en masse (onglet Collection) : les exemplaires de la collection gardée qui répondent aux règles
  // (bulkDiscardPicks, src/lib.js), par lots de 50 sur la route de défausse groupée du site (celle du bot :
  // POST /api/user-cards/bulk-discard { card_ids } -> { discarded_count, failed }), 1,5 s entre deux lots. Le travail
  // continue panneau fermé ; arrêt au premier lot refusé ou partiel. La collection gardée perd les exemplaires partis.
  const BULK_BATCH = 50;
  let bulkJob = { running: false, done: 0, total: 0, error: "", at: 0 };
  async function bulkPlan(rules) {
    const collection = await readCollection(false);
    const plan = bulkDiscardPicks(collection.rows, collection.cardTags, rules, cardPriceInfo);
    return { collection, plan };
  }
  async function bulkPreview(rules) {
    const { collection, plan } = await bulkPlan(rules);
    const sample = [...plan.picks].sort((a, b) => (b.price ?? -1) - (a.price ?? -1)).slice(0, 20)
      .map((c) => ({ ...c, title: collection.titles[c.id] || c.id }));
    return { count: plan.picks.length, unknown: plan.unknown, protected: plan.protected, sample, job: bulkJob };
  }
  async function bulkDiscard(rules) {
    if (bulkJob.running) throw new Error("Une défausse est déjà en cours.");
    const { plan } = await bulkPlan(rules);
    const copies = plan.picks.map((c) => c.copy);
    if (!copies.length) throw new Error("Aucune carte ne répond à ces règles.");
    bulkJob = { running: true, done: 0, total: copies.length, error: "", at: Date.now() };
    (async () => {
      for (let i = 0; i < copies.length; i += BULK_BATCH) {
        if (i) await sleep(1500);
        const batch = copies.slice(i, i + BULK_BATCH);
        const response = await siteFetch(`${location.origin}/api/user-cards/bulk-discard`, {
          method: "POST", credentials: "include", headers: { "content-type": "application/json" },
          body: JSON.stringify({ card_ids: batch }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || (data && data.error)) {
          if (data && (data.human_verification_required || data.code === "human_verification_required")) throw new Error("le site demande une vérification : fais-la sur le site, puis relance");
          throw new Error((data && (data.error || data.message)) || `refusée par le site (HTTP ${response.status})`);
        }
        const count = Number(data && data.discarded_count) || 0;
        bulkJob.done += count;
        if (count !== batch.length || (data && Array.isArray(data.failed) && data.failed.length)) {
          throw new Error(`lot partiel (${count}/${batch.length}) : arrêt ; relis ta collection avant de relancer`);
        }
        const gone = new Set(batch);
        const kept = await store.get(COLLECTION_KEY, null);
        if (kept) await store.set(COLLECTION_KEY, { ...kept, rows: kept.rows.filter((r) => !gone.has(r[0])) });
        window.dispatchEvent(new CustomEvent("wikimasters:wikibidous-balance-refresh")); // le site relit son solde
      }
    })().catch((error) => { bulkJob.error = String((error && error.message) || error); })
      .finally(() => { bulkJob.running = false; bulkJob.at = Date.now(); });
    return bulkJob;
  }

  // Défausse automatique (réglée dans l'onglet Paquets, coupée par défaut) : les cartes du paquet qui répondent aux
  // règles. Avec un prix maximum, une carte sans prix attend sa lecture (lancée à l'ouverture), 2 min au plus.
  let discardError = "";
  async function autoDiscard(pack) {
    const rules = settings.autoDiscard;
    if (!rules || !labOn(labs, "discardOnOpen")) return;
    let cards = pack.cards.filter((c) => !c.keep);
    for (let round = 0; round < 13 && cards.length; round++) {
      if (round) await sleep(10e3);
      // Les cartes en attente ont déjà passé la règle des doublons au premier tour : seul leur prix reste à voir.
      const { discard, wait } = discardPicks(cards, round ? { ...rules, duplicatesOnly: false } : rules,
        (id) => pack.cards.find((c) => c.id === id).wasOwned, (c) => priceOf(c, true));
      if (discard.length) {
        try {
          await discardCards(discard, true);
          discardError = "";
        } catch (error) {
          discardError = String((error && error.message) || error);
          return;
        }
      }
      cards = wait;
    }
  }

  // Fige les prix connus dans le journal (settlePullPrices, src/lib.js) et l'enregistre s'il a changé.
  function settlePulls() {
    if (settlePullPrices(pullLog, priceOf)) store.set(PULLS_KEY, pullLog);
  }

  // Reprend une seule fois les compteurs de l'autre extension, s'ils sont là. Ils vivent dans le localStorage du
  // site, que ce content script partage avec la page (mais seulement sur www.wiki-masters.com, où elle tourne) : tant
  // qu'ils sont introuvables, on réessaie au prochain chargement. Une fois repris, ils ne sont plus relus : elle
  // continue de compter les mêmes paquets que nous.
  function importPullBaseline() {
    if (pullBaselineEntry) return;
    let other = null;
    try {
      other = JSON.parse(localStorage.getItem(OTHER_PULL_STATS_KEY) || "null");
    } catch (_) {
      return; // illisible : on n'invente rien
    }
    const counts = pullBaseline(other, pullLog);
    if (!counts) return;
    pullBaselineEntry = { at: Date.now(), counts };
    store.set(PULL_BASELINE_KEY, pullBaselineEntry);
  }

  function applyRoutePauses(saved) {
    for (const [route, pause] of Object.entries(saved || {})) {
      const r = ROUTES[route];
      if (r && pause && pause.until > r.pausedUntil) [r.pausedUntil, r.reason] = [pause.until, pause.reason || ""];
    }
  }

  // Pauses en cours, pour la fenêtre : [{ reason, until }].
  function currentPauses() {
    const now = Date.now();
    const out = pausedUntil > now ? [{ reason: pauseReason || "le site limite les requêtes", until: pausedUntil }] : [];
    for (const r of Object.values(ROUTES)) if (r.pausedUntil > now) out.push({ reason: `${r.label} : ${r.reason}`, until: r.pausedUntil });
    return out;
  }

  // Enchères vues sur le marché, avec leur écart à la cote (onglet Enchères du panneau) : bonnes affaires et surcotées,
  // seulement avec un prix fiable, les plus proches de leur fin d'abord.
  function auctionDeals() {
    const now = Date.now();
    const out = [];
    for (const a of auctions.values()) {
      if (!(a.endAt > now)) continue;
      const entry = prices[a.cardId];
      const q = usable(entry) && !entry.failed ? entry.q[a.rarity] : null;
      const deal = q ? auctionDeal(a, q.avg, reliable(q, settings.minWeekSales), now) : null;
      if (deal) out.push({ cardId: a.cardId, title: a.title, rarity: a.rarity, price: q.avg, bid: minBid(a), endAt: a.endAt, ...deal });
    }
    return out.sort((x, y) => x.endAt - y.endAt).slice(0, 50);
  }

  // Plusieurs onglets du site ouverts : chacun garde le journal à jour quand un autre l'écrit.
  // Changements relayés par l'arrière-plan (WME.relayChanges, src/background.js) : seulement les petites clés, avec le
  // nom des autres (collection) pour savoir que la copie en mémoire est périmée.
  chrome.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== "storage-changed") return undefined;
    const changes = message.changes || {};
    if ((message.touched || []).includes(COLLECTION_KEY)) [collectionMemo, collectionGen] = [undefined, collectionGen + 1];
    const pause = changes[PAUSE_KEY] && changes[PAUSE_KEY].newValue;
    if (pause && pause.until > pausedUntil) [pausedUntil, pauseReason] = [pause.until, pause.reason || ""];
    if (changes[ROUTE_PAUSE_KEY]) applyRoutePauses(changes[ROUTE_PAUSE_KEY].newValue);
    if (changes[SLOW_KEY]) slowUntil = Math.max(slowUntil, Number(changes[SLOW_KEY].newValue) || 0);
    if (changes[LIMITS_KEY]) limitLog = changes[LIMITS_KEY].newValue || [];
    if (changes[PULLS_KEY]) pullLog = changes[PULLS_KEY].newValue || emptyPullLog();
    if (changes[PULL_BASELINE_KEY]) pullBaselineEntry = changes[PULL_BASELINE_KEY].newValue || null;
    if (changes[LABS_KEY]) labs = changes[LABS_KEY].newValue || { on: [] };
    if (changes[SHARED_KEY]) applySharedConfig(changes[SHARED_KEY].newValue);
    if (changes[SHINY_KEY]) shinyBook = changes[SHINY_KEY].newValue || { since: 0, sales: {}, read: 0 };
    mergeOtherTab(changes);
    return undefined;
  });

  // ------------------------------------------------------------------ panneau de l'extension (src/panel.js)
  // Le panneau ouvert par l'icône vit dans le monde de l'extension : il ne voit pas la page. Il demande donc l'état à
  // ce script par chrome.tabs.sendMessage, et lui transmet les réglages (badges, seuil, ordre, automatisation).
  // clickInfo est lu depuis src/click.js via window.__wmeClickState(), car les deux scripts partagent le même
  // monde isolé (« document_idle »).
  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (!message || typeof message.type !== "string" || message.type === "storage-changed") return undefined;
    if (message.type === "panel") {
      // Panneau latéral (src/panel.js) : réponse asynchrone.
      const work = message.action === "loadPrices" ? loadMissingPrices(Array.isArray(message.rarities) ? message.rarities : [])
        .then((count) => ({ ok: true, count }))
        : message.action === "filter" ? panelFilter(message.criteria).then((data) => ({ ok: true, ...data }))
        : message.action === "friends" ? readFriends().then((names) => ({ ok: true, names }))
        : message.action === "friendReadAll" ? Promise.resolve().then(() => { readAllFriends(message.rarities); return { ok: true }; })
        : message.action === "friendReadAllStop" ? Promise.resolve().then(() => { if (allReading) allReading.stop = true; return { ok: true }; })
        : message.action === "friendStatus" ? Promise.resolve({ ok: true, ...friendStatus() })
        : message.action === "sell" ? needLab("sellPanel").then(() => sellCopy(message.copy, message.base, message.minutes)).then((r) => ({ ok: true, ...r }))
        : message.action === "sellQueueAdd" ? needLab("autoSell").then(() => queueSale(message.item || {})).then((count) => ({ ok: true, count }))
        : message.action === "sellRulePreview" ? needLab("autoSell").then(() => rulePreview(message.rule || {})).then((data) => ({ ok: true, ...data }))
        : message.action === "sellRuleSet" ? needLab("autoSell").then(() => store.set(SELL_RULE_KEY, message.rule))
          .then(() => updateQueue((q) => { q.nextAt = 0; })).then(() => ({ ok: true }))
        : message.action === "sellQueueRemove" ? updateQueue((q) => { q.items = q.items.filter((i) => i.key !== message.key); }).then(() => ({ ok: true }))
        : message.action === "sellQueuePause" ? updateQueue((q) => { q.paused = message.on ? "en pause à ta demande" : ""; q.tries = 0; q.nextAt = 0; }).then(() => ({ ok: true }))
        : message.action === "loadCardPrices" ? Promise.resolve((message.ids || []).slice(0, 5000).forEach((id) => want(String(id), "background")))
          .then(() => ({ ok: true }))
        : message.action === "tags" ? panelTags(message.source).then((t) => ({ ok: true, ...t }))
        : message.action === "friendRead" ? readFriend(message.pseudo, message.rarities)
          .then((f) => ({ ok: true, pseudo: f.pseudo, copies: f.rows.length, truncated: f.truncated }))
        : message.action === "wishlist" ? panelWishlist(Boolean(message.refresh)).then((data) => ({ ok: true, ...data }))
        : message.action === "loadWishPrices" ? loadWishPrices().then((count) => ({ ok: true, count }))
        : message.action === "tagStatus" ? tagStatus().then((data) => ({ ok: true, ...data }))
        : message.action === "sniperRead" ? Promise.resolve().then(() => { sniperRead(message); return { ok: true }; })
        : message.action === "sniperStatus" ? sniperStatus(message.minPct).then((data) => ({ ok: true, ...data }))
        : message.action === "bidStatus" ? bidStatus().then((data) => ({ ok: true, ...data }))
        : message.action === "bidRuleSet" ? needLab("autoBid").then(() => store.set(BID_RULE_KEY, cleanBidRule(message.rule)))
          .then(() => updateBid((b) => { b.nextAt = 0; })).then(() => ({ ok: true }))
        : message.action === "bidPause" ? updateBid((b) => { b.paused = message.on ? "en pause à ta demande" : ""; b.nextAt = 0; }).then(() => ({ ok: true }))
        : message.action === "discardSelected" ? needLab("discardPanel").then(() => discardSelected(message.copies)).then((data) => ({ ok: true, ...data }))
        : message.action === "packRulesPreview" ? packRulesPreview().then((data) => ({ ok: true, ...data }))
        : message.action === "packRulesApply" ? packRulesApply().then((job) => ({ ok: true, job }))
        : message.action === "packRulesStatus" ? Promise.resolve({ ok: true, job: ruleJob })
        : message.action === "packInfo" ? packInfo().then((data) => ({ ok: true, ...data }))
        : message.action === "packStar" ? packStar(message.copy, message.on).then(() => ({ ok: true }))
        : message.action === "packTag" ? packTag(message.copy, message.tag, message.on).then(() => ({ ok: true }))
        : message.action === "openNext" ? needLab("openNext").then(openNextPack).then(() => ({ ok: true }))
        : message.action === "claimList" ? needLab("claimAchievements").then(claimCheck).then((list) => ({ ok: true, list }))
        : message.action === "claimAll" ? needLab("claimAchievements").then(claimAll).then((data) => ({ ok: true, ...data }))
        : message.action === "dealGains" ? dealGains().then((data) => ({ ok: true, ...data }))
        : message.action === "tradeOffer" ? tradeOffer(message.source, message.code).then((data) => ({ ok: true, ...data }))
        : message.action === "myInterest" ? myInterest().then((code) => ({ ok: true, code }))
        : message.action === "viewsRun" ? Promise.resolve().then(() => { startViews(); return { ok: true }; })
        : message.action === "viewsStatus" ? viewsStatus().then((data) => ({ ok: true, ...data }))
        : message.action === "tagRun" ? Promise.resolve().then(() => { autoTag(); return { ok: true }; })
        : message.action === "tagApply" ? Promise.resolve().then(() => { applyPending(); return { ok: true }; })
        : message.action === "wishRestore" ? restoreWishlist().then((count) => ({ ok: true, count }))
        : message.action === "market" ? panelMarket(Boolean(message.refresh)).then((data) => ({ ok: true, ...data }))
        : message.action === "page" ? panelPage().then((data) => ({ ok: true, ...data }))
        : message.action === "bulkPreview" ? bulkPreview(message.rules || {}).then((data) => ({ ok: true, ...data }))
        : message.action === "bulkDiscard" ? needLab("discardPanel").then(() => bulkDiscard(message.rules || {})).then((job) => ({ ok: true, job }))
        : message.action === "bulkStatus" ? Promise.resolve({ ok: true, job: bulkJob })
        : message.action === "discard" ? needLab("discardPanel").then(() => (lastPack ? discardCards(lastPack.cards.filter((c) => (message.copies || []).includes(c.copy)), false)
          : Promise.reject(new Error("Aucun paquet ouvert depuis le chargement de la page.")))).then((count) => ({ ok: true, count }))
          : panelSummary(Boolean(message.refresh)).then((data) => ({ ok: true, ...data }));
      work.catch((error) => ({ ok: false, error: String((error && error.message) || error) })).then(reply);
      return true;
    }
    if (message.type === "badges") {
      settings.badges = Boolean(message.on);
      store.set("settings", settings);
      drawBadges();
    } else if (message.type === "images") {
      settings.images = Boolean(message.on);
      store.set("settings", settings);
      if (!settings.images) document.querySelectorAll(".wme-art").forEach((img) => img.remove());
      drawBadges();
    } else if (message.type === "autoDiscard") {
      const r = message.rules || {};
      const max = Number(r.maxPrice);
      settings.autoDiscard = {
        duplicatesOnly: r.duplicatesOnly !== false,
        rarities: (Array.isArray(r.rarities) ? r.rarities : []).map((x) => String(x).toUpperCase()).filter((x) => rank(x) >= 0),
        maxPrice: r.maxPrice !== null && r.maxPrice !== "" && Number.isFinite(max) && max >= 0 ? Math.round(max) : null,
      };
      store.set("settings", settings);
    } else if (message.type === "packRules") {
      settings.packRules = cleanPackRules(message.rules);
      store.set("settings", settings);
    } else if (message.type === "wishPrune") {
      settings.wishPrune = Boolean(message.on);
      store.set("settings", settings);
      if (settings.wishPrune) pruneWishlist().catch(() => {});
    } else if (message.type === "autoTags") {
      const o = message.options || {};
      settings.autoTags = tagOptions(o);
      store.set("settings", settings);
    } else if (message.type === "deals") {
      settings.deals = Boolean(message.on);
      store.set("settings", settings);
      drawBadges();
    } else if (message.type === "trades") {
      settings.trades = Boolean(message.on);
      store.set("settings", settings);
      drawBadges();
    } else if (message.type === "dealBook") {
      settings.dealBook = Boolean(message.on);
      store.set("settings", settings);
    } else if (message.type === "alerts" && ["auctions", "wishes", "title"].includes(message.key)) {
      settings.alerts = { ...alertsOn(), [message.key]: Boolean(message.on) };
      // Souhaits recochés : seulement les mises en vente à partir de maintenant.
      const forget = message.key === "wishes" ? store.get(ALERTS_KEY, {}).then((s) => store.set(ALERTS_KEY, { ...s, cursor: "", pending: [] })) : Promise.resolve();
      forget.then(() => store.set("settings", settings)).then(alertTick);
    } else if (message.type === "packAlert") {
      settings.packAlert = Boolean(message.on);
      store.set("settings", settings);
      store.set(PACK_READ_KEY, 0);
      if (settings.packAlert) packAlertTick().catch(() => {});
      else showPacks({ full: false });
    } else if (message.type === "minSales") {
      settings.minWeekSales = Math.min(50, Math.max(1, Math.round(Number(message.value)) || MIN_SALES));
      store.set("settings", settings);
      drawBadges();
    } else if (message.type === "clearPulls") {
      pullLog = emptyPullLog();
      store.set(PULLS_KEY, pullLog);
      // Repartir de rien, y compris les cartes d'avant : gardé vide (pas supprimé) pour ne pas les reprendre.
      pullBaselineEntry = { at: Date.now(), counts: {} };
      store.set(PULL_BASELINE_KEY, pullBaselineEntry);
    } else if (message.type === "reread") {
      prices = {};
      refused.clear();
      dirtyBuckets.clear();
      chrome.storage.local.set({ ...splitPrices({}), [PRICES_RESET_KEY]: Date.now() }); // les autres onglets aussi
      sharedSkipUntil = Date.now() + SHARED_SKIP_MS;
      store.set(SYNC_KEY, null); // prix oubliés : la prochaine synchronisation reprend tout
      drawBadges();
    }
    const clickInfo = typeof window.__wmeClickState === "function" ? window.__wmeClickState() : null;
    settlePulls();
    reply({
      badges: settings.badges,
      autoClickPack: labOn(labs, "openPacks"),
      labs,
      minSales: settings.minWeekSales,
      deals: settings.deals,
      images: settings.images,
      tradeInfo: settings.trades !== false,
      dealBook: settings.dealBook !== false,
      packAlert: settings.packAlert !== false,
      alerts: alertsOn(),
      lastPack: lastPack && { at: lastPack.at, cards: lastPack.cards.map((c) => ({ copy: c.copy, title: c.title, rarity: c.rarity, shiny: c.shiny,
        wasOwned: c.wasOwned, discarded: c.discarded, price: priceOf(c, true) })) },
      clickInfo,
      seen: seen.size,
      tiles: shownTiles,
      value: shownValue,
      known: Object.values(prices).filter((p) => fresh(p) && !p.failed).length,
      old: Object.values(prices).filter((p) => usable(p) && Date.now() - p.at >= GREY_AFTER_MS).length,
      waiting: queue.size,
      pauses: currentPauses(),
      reads: Object.fromEntries(Object.entries(ROUTES).map(([k, r]) => [k, r.reads])),
      limits: limitLog.slice(0, 5),
      readBudget: Math.floor(READ_BUDGET * factor()),
      slowUntil,
      trades: shownTrades,
      draft: shownDraft,
      auctionDeals: auctionDeals(),
      shared: { on: sharedOn, ...sharedStats },
      pulls: pullRecap(pullLog, priceOf, (pullBaselineEntry && pullBaselineEntry.counts) || {}),
      autoDiscard: settings.autoDiscard,
      packRules: settings.packRules || [],
      ruleJob,
      ruleError,
      discards: discardLog.slice(0, 10),
      discardError,
    });
  });

  // ------------------------------------------------------------------ démarrage
  // Le cache des prix, toutes parts réunies ; l'ancien cache d'un seul tenant (« prices-v2 ») y est fondu puis effacé.
  async function loadPrices() {
    const saved = await chrome.storage.local.get([...PRICE_KEYS, PRICES_KEY]);
    const all = {};
    PRICE_KEYS.forEach((key, bucket) => mergePriceBucket(all, bucket, saved[key] || {}, Date.now(), Infinity));
    const legacy = saved[PRICES_KEY];
    if (legacy && typeof legacy === "object") {
      for (const [id, entry] of Object.entries(legacy)) {
        if (!entry || (all[id] && all[id].at >= entry.at)) continue;
        all[id] = entry;
        dirtyBuckets.add(priceBucket(id));
      }
      const parts = {};
      for (const b of dirtyBuckets) parts[PRICE_KEYS[b]] = {};
      for (const [id, entry] of Object.entries(all)) if (parts[PRICE_KEYS[priceBucket(id)]]) parts[PRICE_KEYS[priceBucket(id)]][id] = entry;
      await chrome.storage.local.set(parts);
      dirtyBuckets.clear();
      await chrome.storage.local.remove(PRICES_KEY);
    }
    return all;
  }

  const ready = (async () => {
    settings = { ...settings, ...(await store.get("settings", {})) };
    setTimeout(maybeAutoTag, 60e3);
    setInterval(maybeAutoTag, 10 * 60e3);
    setInterval(sellTick, SELL_TICK_MS);
    setInterval(bidTick, BID_TICK_MS);
    setTimeout(claimTick, 30e3);
    setInterval(claimTick, 60e3);
    setTimeout(alertTick, 15e3);
    setInterval(alertTick, 20e3);
    shinyBook = await store.get(SHINY_KEY, shinyBook);
    const shinyTick = () => syncShiny().catch(() => {});
    setTimeout(shinyTick, 8e3);
    setInterval(shinyTick, 60e3);
    // Un onglet à la fois (les autres passent leur tour) : deux onglets ne relisent pas le profil ensemble.
    const everyMinute = () => {
      locked("wme-pack-alert", { ifAvailable: true }, packAlertTick).catch(() => {});
      locked("wme-deals", { ifAvailable: true }, dealTick).catch(() => {});
    };
    setTimeout(everyMinute, 10e3);
    setInterval(everyMinute, 60e3);
    labs = await store.get(LABS_KEY, labs);
    prices = await loadPrices();
    applySharedConfig(await store.get(SHARED_KEY, null));
    const pause = await store.get(PAUSE_KEY, null);
    if (pause && pause.until > Date.now()) [pausedUntil, pauseReason] = [pause.until, pause.reason || ""];
    applyRoutePauses(await store.get(ROUTE_PAUSE_KEY, null));
    limitLog = await store.get(LIMITS_KEY, []);
    slowUntil = Number(await store.get(SLOW_KEY, 0)) || 0;
    for (const [id, flag] of Object.entries(await store.get(OWNED_KEY, {}))) if (!owned.has(id)) owned.set(id, Boolean(flag));
    const storedPulls = await store.get(PULLS_KEY, null);
    if (storedPulls && Array.isArray(storedPulls.packs)) pullLog = storedPulls;
    // Une version non publiée sur les boutiques reconstituait les paquets ouverts ailleurs, sans garantie : retirés du récap.
    if (pullLog.packs.some((pack) => pack.away)) {
      pullLog = { ...pullLog, packs: pullLog.packs.filter((pack) => !pack.away) };
      store.set(PULLS_KEY, pullLog);
    }
    for (const [id, entry] of Object.entries(prices)) {
      if (entry && Date.now() - entry.at <= PRICE_KEEP_MS) continue;
      delete prices[id];
      dirtyBuckets.add(priceBucket(id));
    }
    pricesLoaded = true;
    savePricesSoon();
    // Restes des versions 0.x : liste des amis et cotes de la 0.1, onglet Familles, déblocage du marché.
    chrome.storage.local.remove(["friends", "prices", "wmFamilies", "wmPackSync", "wmCustomSet", "wmNeedVerify", "wmMarketTry", "wmMarketUnblock"]);
    scheduleBadges();
    pullBaselineEntry = await store.get(PULL_BASELINE_KEY, null);
    importPullBaseline();
    // Cartes tirées pas encore chiffrées (page fermée avant la réponse du site) : prix déjà en mémoire d'abord, les
    // autres sont redemandés au site.
    settlePulls();
    for (const pack of pullLog.packs) {
      for (const [id, rarity, shiny, price] of pack.cards) if (!Number.isFinite(price) && !shiny) want(id, "background", rarity);
    }
  })();

  // Thème du site (classe « light » sur <html>, sombre sinon) : le panneau le suit (src/panel.js).
  const noteTheme = () => {
    const theme = document.documentElement.classList.contains("light") ? "light" : "dark";
    store.get(THEME_KEY, "").then((saved) => saved !== theme && store.set(THEME_KEY, theme));
  };
  noteTheme();
  new MutationObserver(noteTheme).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

  // Prêt à écouter : src/inject.js renvoie les réponses du site arrivées avant le démarrage de ce script.
  window.postMessage({ source: "wme-content", type: "ready" }, location.origin);
})();
