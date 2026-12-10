// `npm run cws-auth` : obtient le refresh token du Chrome Web Store et enregistre les secrets GitHub du dépôt
// (CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN), sans rien afficher de secret. À lancer dans son terminal.
//
// Demande l'ID et le secret du client OAuth (type « Application de bureau »), écoute sur un port local, affiche
// l'adresse d'autorisation à ouvrir, reçoit le code au retour de Google et l'échange aussitôt. Si le navigateur ne
// joint pas ce port (WSL, autre machine), coller l'adresse complète de la page d'erreur suffit.
const http = require("node:http");
const readline = require("node:readline");
const { execFileSync } = require("node:child_process");

const SCOPE = "https://www.googleapis.com/auth/chromewebstore";

function ask(question, hidden = false) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = (s) => { if (s.includes(question)) process.stdout.write(question); };
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer.trim());
    });
  });
}

// Le code dans une adresse de retour (« http://127.0.0.1:1234/?code=4%2F0A…&scope=… ») ou tel quel.
function codeFrom(text) {
  const raw = String(text || "").trim();
  try {
    const url = new URL(raw);
    if (url.searchParams.get("error")) throw new Error("Google a refusé : " + url.searchParams.get("error"));
    return url.searchParams.get("code") || "";
  } catch (error) {
    if (/refusé/.test(error.message)) throw error;
    return decodeURIComponent(raw.replace(/^code=/, "").split("&")[0]);
  }
}

async function main() {
  const clientId = await ask("ID client (….apps.googleusercontent.com) : ");
  const clientSecret = await ask("Secret client (masqué) : ", true);
  if (!clientId.endsWith(".apps.googleusercontent.com") || !clientSecret) throw new Error("ID ou secret client invalide");

  let finish;
  const received = new Promise((resolve) => { finish = resolve; });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (!url.searchParams.has("code") && !url.searchParams.has("error")) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end("C'est reçu : tu peux fermer cet onglet.");
    finish(url.href);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const redirectUri = `http://127.0.0.1:${server.address().port}`;
  const auth = new URL("https://accounts.google.com/o/oauth2/auth");
  auth.search = new URLSearchParams({
    response_type: "code", scope: SCOPE, access_type: "offline", prompt: "consent", redirect_uri: redirectUri, client_id: clientId,
  });
  console.log("\nOuvre cette adresse, connecte-toi avec le compte du tableau de bord et accepte :\n\n" + auth.href + "\n");
  console.log("Le script attend le retour de Google. Si la page finale ne charge pas, colle ici son adresse complète.");

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const pasted = new Promise((resolve) => rl.once("line", resolve));
  const code = codeFrom(await Promise.race([received, pasted]));
  rl.close();
  server.close();
  if (!code) throw new Error("Pas de code dans cette adresse");

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: clientId, client_secret: clientSecret, code, grant_type: "authorization_code", redirect_uri: redirectUri,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!data.refresh_token) {
    throw new Error(`Pas de refresh token (${response.status}) : ${data.error || "?"} ${data.error_description || ""}`.trim());
  }

  for (const [name, value] of [["CWS_CLIENT_ID", clientId], ["CWS_CLIENT_SECRET", clientSecret], ["CWS_REFRESH_TOKEN", data.refresh_token]]) {
    execFileSync("gh", ["secret", "set", name], { input: value, stdio: ["pipe", "ignore", "inherit"] });
    console.log("Secret enregistré : " + name);
  }
  console.log("\nFait. Restent CWS_PUBLISHER_ID et CWS_ITEM_ID (store/README.md, « API »).");
}

if (require.main === module) {
  main().then(() => process.exit(0), (error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { codeFrom };
