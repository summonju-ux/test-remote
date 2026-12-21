// Cotes des cartes Pokémon japonaises (onglet Séries, langue « Japonais ») :
//  1. correspondance carte japonaise TCGdex -> produit Cardmarket (idProduct), donnée par l'API TCGdex carte
//     par carte ; incrémentale : data/pokemon-ja-map.json garde ce qui est connu, seules les nouvelles cartes
//     (et, une fois par mois, celles encore sans produit) sont redemandées ;
//  2. cotes du jour tirées du price guide Cardmarket (déjà téléchargé pour les autres cotes, cm-guide.mjs).
// Sortie : data/pokemon-ja-prices.json { date, prices: { idTCGdex: [tendance, moy. 30 j, plus bas, tendance holo] } }
// Usage : node tools/build-pokemon-ja.mjs   (MAX=nombre maximal de cartes demandées à TCGdex par passage)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getGuide, guideDate } from './cm-guide.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, '..', 'data');
const MAP = path.join(DATA, 'pokemon-ja-map.json');
const OUT = path.join(DATA, 'pokemon-ja-prices.json');
const API = 'https://api.tcgdex.net/v2/ja';
const MAX = Number(process.env.MAX || 6000);
const CONC = 6;
const RETRY_DAYS = 30;
const UA = { 'User-Agent': 'CardScanIndexer/1.0', Accept: 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SAFE = /^[\w.-]{1,30}$/;

async function getJSON(url, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (i >= tries) throw e;
      await sleep(800 * i);
    }
  }
}

const today = new Date().toISOString().slice(0, 10);
const map = fs.existsSync(MAP) ? JSON.parse(fs.readFileSync(MAP, 'utf8')) : { cards: {} };
map.cards ||= {}; map.checked ||= {};

// 1. cartes connues de TCGdex
const sets = await getJSON(`${API}/sets`);
if (!Array.isArray(sets)) throw new Error('TCGdex : liste des extensions illisible');
const ids = [];
for (const s of sets) {
  if (!s || !SAFE.test(s.id || '')) continue;
  const d = await getJSON(`${API}/sets/${encodeURIComponent(s.id)}`).catch(() => null);
  for (const c of d?.cards || []) if (c && SAFE.test(c.id || '')) ids.push(c.id);
}
const old = (id) => !map.checked[id] || (Date.parse(today) - Date.parse(map.checked[id])) / 864e5 >= RETRY_DAYS;
const todo = ids.filter((id) => !(id in map.cards) || (!map.cards[id] && old(id))).slice(0, MAX);
console.log(`TCGdex : ${ids.length} cartes japonaises, ${todo.length} à relier à Cardmarket`);

let done = 0, found = 0;
async function worker() {
  while (todo.length) {
    const id = todo.shift();
    const c = await getJSON(`${API}/cards/${encodeURIComponent(id)}`).catch(() => undefined);
    if (c === undefined) continue; // panne : on réessaiera au prochain passage
    const p = Number(c?.pricing?.cardmarket?.idProduct);
    map.cards[id] = Number.isInteger(p) && p > 0 ? p : 0;
    if (!map.cards[id]) map.checked[id] = today; else { delete map.checked[id]; found++; }
    if (++done % 1000 === 0) { console.log(`  ${done} cartes…`); fs.writeFileSync(MAP, JSON.stringify(map)); }
  }
}
await Promise.all(Array.from({ length: CONC }, worker));
map.built = today;
fs.writeFileSync(MAP, JSON.stringify(map));
console.log(`  ${done} demandées, ${found} reliées`);

// 2. cotes du jour
const guide = await getGuide(6);
const byId = new Map(guide.priceGuides.map((g) => [g.idProduct, g]));
const r2 = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : 0);
const prices = {};
let n = 0;
for (const [id, pid] of Object.entries(map.cards)) {
  const g = pid && byId.get(pid);
  if (!g) continue;
  const row = [r2(g.trend), r2(g.avg30), r2(g.low), r2(g['trend-holo'])];
  if (row.some(Boolean)) { prices[id] = row; n++; }
}
fs.writeFileSync(OUT, JSON.stringify({ date: guideDate(guide), prices }));
console.log(`→ ${path.relative(process.cwd(), OUT)} : ${n} cartes cotées`);
