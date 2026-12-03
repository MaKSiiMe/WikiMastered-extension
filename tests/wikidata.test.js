// Pannes passagères de Wikipédia et Wikidata : nouveaux essais, puis une erreur qui nomme le service.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function load(replies) {
  let calls = 0;
  const context = {
    URL, URLSearchParams, Date,
    setTimeout: (done) => done(), // pas d'attente dans les tests
    fetch: async () => {
      const reply = replies[Math.min(calls++, replies.length - 1)];
      if (reply === "network") throw new TypeError("Failed to fetch");
      return { ok: reply === 200, status: reply, headers: { get: () => null }, json: async () => ({ query: { pages: [] } }) };
    },
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "src", "wikidata.js"), "utf8");
  const WMW = vm.runInNewContext(`${source}\nWMW;`, context);
  return { WMW, calls: () => calls };
}

test("une panne passagère est réessayée", async () => {
  const { WMW, calls } = load([502, "network", 200]);
  assert.equal((await WMW.qids(["Lyon"])).Lyon, null);
  assert.equal(calls(), 3);
});

test("une panne qui dure remonte après trois essais, avec le service", async () => {
  const { WMW, calls } = load(["network"]);
  await assert.rejects(WMW.qids(["Lyon"]), /fr\.wikipedia\.org : injoignable/);
  assert.equal(calls(), 3);
});

test("un refus qui n'est pas passager n'est pas réessayé", async () => {
  const { WMW, calls } = load([403]);
  await assert.rejects(WMW.qids(["Lyon"]), /HTTP 403/);
  assert.equal(calls(), 1);
});
