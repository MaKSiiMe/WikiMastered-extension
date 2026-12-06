-- Base D1 du cache partagé : `npx wrangler d1 execute wikimastered-share --remote --file schema.sql`.
CREATE TABLE IF NOT EXISTS history (
  card_id TEXT PRIMARY KEY,   -- identifiant de la carte sur le site
  read_at INTEGER NOT NULL,   -- date de la lecture (ms)
  read_by TEXT NOT NULL,      -- participant qui l'a déposée (nom du jeton)
  body TEXT NOT NULL          -- { computed_at, by_rarity } de /price-history
);
CREATE INDEX IF NOT EXISTS idx_history_read_at ON history (read_at);

CREATE TABLE IF NOT EXISTS stats (
  day TEXT NOT NULL,          -- jour UTC
  who TEXT NOT NULL,
  asked INTEGER NOT NULL DEFAULT 0,   -- cartes demandées au cache
  served INTEGER NOT NULL DEFAULT 0,  -- … trouvées fraîches
  stored INTEGER NOT NULL DEFAULT 0,  -- lectures déposées
  PRIMARY KEY (day, who)
);

-- Ventes shiny réelles (prix final réglé par le site), déposées par un participant : la moyenne du site ne les distingue pas.
CREATE TABLE IF NOT EXISTS shiny_sales (
  auction_id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL,
  rarity TEXT NOT NULL,
  price INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,  -- fin de l'enchère (ms)
  added_at INTEGER NOT NULL,  -- dépôt (ms), pour la synchronisation par différence
  added_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shiny_added ON shiny_sales (added_at);

-- Retours écrits par les joueurs dans l'extension (Réglages, « Un retour ? ») : leur texte, un contact facultatif, la version.
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,        -- envoi (ms)
  message TEXT NOT NULL,
  contact TEXT NOT NULL,      -- facultatif, donné par le joueur
  version TEXT NOT NULL,      -- version de l'extension
  browser TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_feedback_at ON feedback (at);
