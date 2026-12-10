// `npm run cws -- <commande>` : Chrome Web Store par son API (v2), sans passer par le tableau de bord.
//   status            état de l'élément (version en ligne, examen en cours…)
//   upload <zip>      envoie l'archive, attend la fin du traitement
//   publish           soumet la dernière archive envoyée à l'examen (publiée dès qu'elle est acceptée)
//   release <zip>     upload puis publish (étape « Chrome Web Store » de .github/workflows/release.yml)
//
// Identifiants dans l'environnement, jamais dans le dépôt (store/README.md, « API ») : CWS_CLIENT_ID, CWS_CLIENT_SECRET,
// CWS_REFRESH_TOKEN (client OAuth Google, droit https://www.googleapis.com/auth/chromewebstore), CWS_PUBLISHER_ID
// (tableau de bord, Publisher > Settings) et CWS_ITEM_ID (identifiant de 32 lettres de l'extension).
// L'API ne crée pas d'élément : la première version passe par le tableau de bord. Les statistiques (utilisateurs,
// installations) et les avis n'y sont pas : seulement dans le tableau de bord.
const fs = require("node:fs");

const API = "https://chromewebstore.googleapis.com";
const NEEDED = ["CWS_CLIENT_ID", "CWS_CLIENT_SECRET", "CWS_REFRESH_TOKEN", "CWS_PUBLISHER_ID", "CWS_ITEM_ID"];
const POLL_MS = 5e3;
const POLL_TRIES = 60; // 5 min au plus pour le traitement d'une archive

function config(source = process.env) {
  const missing = NEEDED.filter((name) => !source[name]);
  if (missing.length) throw new Error("Identifiants manquants : " + missing.join(", "));
  return {
    clientId: source.CWS_CLIENT_ID,
    clientSecret: source.CWS_CLIENT_SECRET,
    refreshToken: source.CWS_REFRESH_TOKEN,
    item: `publishers/${encodeURIComponent(source.CWS_PUBLISHER_ID)}/items/${encodeURIComponent(source.CWS_ITEM_ID)}`,
  };
}

// Traitement d'une archive encore en cours ? La documentation écrit IN_PROGRESS ou UPLOAD_IN_PROGRESS selon la page.
const inProgress = (reply) => /IN_PROGRESS/.test(JSON.stringify(reply || {}));
const failed = (reply) => /FAIL/.test(String((reply && reply.uploadState) || ""));

async function accessToken(cfg, http = fetch) {
  const body = new URLSearchParams({
    client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: cfg.refreshToken, grant_type: "refresh_token",
  });
  const response = await http("https://oauth2.googleapis.com/token", { method: "POST", body });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) throw new Error(`Jeton Google refusé (${response.status}) : ${data.error || "?"}`);
  return data.access_token;
}

async function call(token, method, path, body, http = fetch) {
  const headers = { authorization: `Bearer ${token}` };
  if (body && !(body instanceof Uint8Array)) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(body);
  }
  const response = await http(API + path, { method, headers, body });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch (_) {
    data = { raw: text };
  }
  if (!response.ok) throw new Error(`${method} ${path} : ${response.status} ${JSON.stringify(data.error || data)}`);
  return data;
}

const status = (cfg, token, http) => call(token, "GET", `/v2/${cfg.item}:fetchStatus`, undefined, http);

async function upload(cfg, token, zip, { http = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let reply = await call(token, "POST", `/upload/v2/${cfg.item}:upload`, new Uint8Array(fs.readFileSync(zip)), http);
  for (let i = 0; inProgress(reply) && i < POLL_TRIES; i++) {
    await wait(POLL_MS);
    reply = await status(cfg, token, http);
  }
  if (inProgress(reply)) throw new Error("Archive toujours en traitement après 5 min : relancer `npm run cws -- status`");
  if (failed(reply)) throw new Error("Archive refusée : " + JSON.stringify(reply));
  return reply;
}

const publish = (cfg, token, http) => call(token, "POST", `/v2/${cfg.item}:publish`, { publishType: "DEFAULT_PUBLISH" }, http);

async function main([command, zip]) {
  const cfg = config();
  const token = await accessToken(cfg);
  const show = (data) => console.log(JSON.stringify(data, null, 2));
  if (command === "status") return show(await status(cfg, token));
  if ((command === "upload" || command === "release") && !zip) throw new Error("Archive attendue : dist/…-chrome.zip");
  if (command === "upload") return show(await upload(cfg, token, zip));
  if (command === "publish") return show(await publish(cfg, token));
  if (command === "release") {
    show(await upload(cfg, token, zip));
    return show(await publish(cfg, token));
  }
  throw new Error("Commande inconnue : status, upload <zip>, publish ou release <zip>");
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { accessToken, config, inProgress, publish, status, upload };
