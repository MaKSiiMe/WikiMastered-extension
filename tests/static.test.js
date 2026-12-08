// Garde-fou : toute fonction appelée dans un script de l'extension doit y être déclarée (ou venir du navigateur).
// En 0.9.2, une réécriture avait effacé la lecture de la liste de souhaits et des filtres sans qu'aucun test ne le
// voie : les appels restaient, les fonctions n'existaient plus. Analyse simple par expressions régulières, sans
// dépendance : elle ne remplace pas un vrai analyseur, mais attrape ce genre d'oubli.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const GLOBALS = new Set(`fetch setTimeout clearTimeout setInterval clearInterval Promise Object Array Number String Boolean Math
  Date JSON Map Set WeakMap URL URLSearchParams Headers Blob encodeURIComponent decodeURIComponent getComputedStyle Error
  TypeError RegExp isFinite isNaN parseInt parseFloat atob btoa TextEncoder TextDecoder confirm alert structuredClone
  AbortSignal Symbol Uint8Array CSS requestAnimationFrame queueMicrotask MessageEvent MutationObserver Intl FileReader
  require importScripts Event CustomEvent KeyboardEvent MouseEvent InputEvent PointerEvent`.split(/\s+/));
const KEYWORDS = new Set("if for while switch catch function return typeof new await async super import export do else of".split(" "));

function declared(source) {
  const names = new Set();
  const add = (list) => { for (const n of String(list).match(/[A-Za-z_$][\w$]*/g) || []) names.add(n); };
  for (const m of source.matchAll(/function\*?\s+([\w$]+)/g)) names.add(m[1]);
  for (const m of source.matchAll(/(?:const|let|var)\s+([\w$]+)/g)) names.add(m[1]);
  for (const m of source.matchAll(/(?:const|let|var)\s*[{[]([^}\]]*)[}\]]/g)) add(m[1]); // déstructuration
  for (const m of source.matchAll(/function\s*[\w$]*\s*\(([^)]*)\)/g)) add(m[1]); // paramètres
  for (const m of source.matchAll(/\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*=>/g)) add(m[1]);
  for (const m of source.matchAll(/([\w$]+)\s*=>/g)) names.add(m[1]);
  for (const m of source.matchAll(/catch\s*\(([\w$]+)\)/g)) names.add(m[1]);
  for (const m of source.matchAll(/([\w$]+)\s*=\s*(?:async\s*)?\([^()]*\)\s*=>/g)) names.add(m[1]); // paramètre par défaut fonction
  for (const m of source.matchAll(/for\s*\(\s*(?:const|let|var)\s*([^;]*?)\s+(?:of|in)\s/g)) add(m[1]);
  return names;
}

function called(source) {
  // Sans commentaires ni texte : des chaînes, on ne garde que les expressions des gabarits (${…}).
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1")
    .replace(/`(?:\\.|[^`\\])*`/g, (t) => [...t.matchAll(/\$\{([^{}]*)\}/g)].map((m) => ` ${m[1]} `).join(";"))
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""')
    // expressions régulières littérales (après un opérateur ou une ouverture)
    .replace(/(^|[(,=:[!&|?{};]\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n])+\/[gimsuy]*/gm, "$1/x/");
  const out = new Set();
  for (const m of clean.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) if (!KEYWORDS.has(m[1]) && !/^[A-Z]+$/.test(m[1])) out.add(m[1]); // MAJUSCULES : jamais des fonctions ici
  return out;
}

const lib = fs.readFileSync(path.join(__dirname, "..", "src", "lib.js"), "utf8");
for (const file of ["lib.js", "content.js", "panel.js", "background.js", "inject.js", "click.js", "wikidata.js"]) {
  test(`${file} : toute fonction appelée est déclarée`, () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "src", file), "utf8");
    const known = declared(source);
    const missing = [...called(source)].filter((n) => !known.has(n) && !GLOBALS.has(n) && !(file !== "lib.js" && declared(lib).has(n) && n === "WME"));
    assert.deepEqual(missing, [], `appelées sans déclaration dans src/${file} : ${missing.join(", ")}`);
  });
}

// Une chaîne coupée par un vrai saut de ligne casse tout le panneau sans qu'aucun autre test ne le voie.
test("tous les scripts de src/ se compilent", () => {
  const vm = require("node:vm");
  const dir = path.join(__dirname, "..", "src");
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".js"))) {
    assert.doesNotThrow(() => new vm.Script(fs.readFileSync(path.join(dir, file), "utf8"), { filename: file }), file);
  }
});

test("l'arrière-plan n'écrit pas l'API sidePanel en clair (le validateur de Mozilla le signale)", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "src", "background.js"), "utf8");
  assert.doesNotMatch(source, /chrome\.sidePanel/);
});

test("le content script lit la base du site par supaRead (nouveaux essais), jamais par un fetch direct", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "src", "content.js"), "utf8");
  const direct = [...source.matchAll(/\bfetch\(\s*(?:`\$\{(?:access|a)\.base\}|(?:access|a)\.base)/g)];
  assert.equal(direct.length, 2, "seuls supaRead (lectures) et supaWrite (écritures) appellent la base");
});

// Le content script et le panneau n'écoutent plus chrome.storage.onChanged : l'arrière-plan leur relaie les clés de
// WME.RELAY_KEYS (src/lib.js). Une clé lue dans un relais mais absente de la liste n'arriverait jamais.
test("toute clé lue dans un changement relayé est dans RELAY_KEYS", () => {
  const WME = require("../src/lib.js");
  const content = fs.readFileSync(path.join(__dirname, "..", "src", "content.js"), "utf8");
  const panel = fs.readFileSync(path.join(__dirname, "..", "src", "panel.js"), "utf8");
  const constants = Object.fromEntries([...(content + panel).matchAll(/const ([A-Z_]+_KEY) = "([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const used = [...(content + panel).matchAll(/changes(?:\[([A-Z_]+)\]|\.(\w+))/g)].map((m) => (m[1] ? constants[m[1]] : m[2]));
  assert.ok(used.length >= 10);
  for (const key of used) assert.ok(WME.RELAY_KEYS.has(key), `clé non relayée : ${key}`);
  for (const file of ["content.js", "panel.js", "click.js"]) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, "..", "src", file), "utf8"), /storage\.onChanged/, file);
  }
});
