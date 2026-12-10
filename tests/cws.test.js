// Publication sur le Chrome Web Store (tools/cws.js), sans réseau : un faux `fetch` répond à la place de Google.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { accessToken, config, inProgress, publish, upload } = require("../tools/cws.js");

const ENV = { CWS_CLIENT_ID: "id", CWS_CLIENT_SECRET: "secret", CWS_REFRESH_TOKEN: "refresh", CWS_PUBLISHER_ID: "pub", CWS_ITEM_ID: "abc" };
const reply = (status, data) => ({ ok: status < 300, status, json: async () => data, text: async () => JSON.stringify(data) });

test("identifiants : tous requis, nommés quand ils manquent", () => {
  assert.equal(config(ENV).item, "publishers/pub/items/abc");
  assert.throws(() => config({ ...ENV, CWS_ITEM_ID: "" }), /CWS_ITEM_ID/);
});

test("jeton : échangé contre le refresh token, erreur lisible sinon", async () => {
  const seen = [];
  const http = async (url, init) => { seen.push([url, String(init.body)]); return reply(200, { access_token: "tok" }); };
  assert.equal(await accessToken(config(ENV), http), "tok");
  assert.match(seen[0][1], /grant_type=refresh_token/);
  await assert.rejects(accessToken(config(ENV), async () => reply(400, { error: "invalid_grant" })), /invalid_grant/);
});

test("envoi : archive brute, attente du traitement, puis publication soumise à l'examen", async () => {
  const zip = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cws-")), "x-chrome.zip");
  fs.writeFileSync(zip, "PK");
  const calls = [];
  let polls = 0;
  const http = async (url, init) => {
    calls.push([init.method, url.replace("https://chromewebstore.googleapis.com", ""), init.headers.authorization]);
    if (url.includes(":upload")) return reply(200, { uploadState: "UPLOAD_IN_PROGRESS" });
    if (url.includes(":fetchStatus")) return reply(200, polls++ ? { lastAsyncUploadState: "SUCCEEDED" } : { lastAsyncUploadState: "IN_PROGRESS" });
    return reply(200, { state: "PENDING_REVIEW" });
  };
  const cfg = config(ENV);
  await upload(cfg, "tok", zip, { http, wait: async () => {} });
  assert.deepEqual(await publish(cfg, "tok", http), { state: "PENDING_REVIEW" });
  assert.deepEqual(calls.map((c) => c.slice(0, 2)), [
    ["POST", "/upload/v2/publishers/pub/items/abc:upload"],
    ["GET", "/v2/publishers/pub/items/abc:fetchStatus"],
    ["GET", "/v2/publishers/pub/items/abc:fetchStatus"],
    ["POST", "/v2/publishers/pub/items/abc:publish"],
  ]);
  assert.ok(calls.every((c) => c[2] === "Bearer tok"));
  assert.ok(inProgress({ uploadState: "IN_PROGRESS" }) && !inProgress({ uploadState: "SUCCEEDED" }));
});

test("archive refusée par le store : l'envoi échoue", async () => {
  const zip = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cws-")), "x-chrome.zip");
  fs.writeFileSync(zip, "PK");
  await assert.rejects(upload(config(ENV), "tok", zip, { http: async () => reply(200, { uploadState: "FAILURE" }) }), /refusée/);
});

test("code d'autorisation : lu dans l'adresse de retour, encodée ou non, ou collé seul", () => {
  const { codeFrom } = require("../tools/cws-auth.js");
  assert.equal(codeFrom("http://127.0.0.1:4321/?code=4%2F0AbC-d_e&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fchromewebstore"), "4/0AbC-d_e");
  assert.equal(codeFrom("http://localhost/?code=4/0AbC&scope=x"), "4/0AbC");
  assert.equal(codeFrom("4%2F0AbC&scope=x"), "4/0AbC");
  assert.equal(codeFrom("  4/0AbC  "), "4/0AbC");
  assert.throws(() => codeFrom("http://127.0.0.1:4321/?error=access_denied"), /access_denied/);
});
