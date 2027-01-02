// Relie les cartes Pokémon (ids pokemontcg.io) aux produits Cardmarket, pour lire leurs prix dans le
// « price guide » quotidien de Cardmarket au lieu des cotes de pokemontcg.io (figées depuis des mois).
//   NODE_USE_ENV_PROXY=1 node build-pokemon-map.mjs [--fresh]
// À relancer quand une extension sort, puis `npm run prices` ; tourne chaque lundi dans la tâche de nuit
// (.github/workflows/prix-cardmarket.yml), sans surveillance, d'où les garde-fous :
//   - un lien publié n'est jamais remplacé (un produit Cardmarket ne change pas de carte) : seules les cartes
//     encore sans lien en reçoivent un ; un lien n'est retiré que si son produit a disparu du catalogue ;
//   - sans cotes de contrôle pokemontcg.io (service en panne et pas de cache), aucun nouveau lien n'est ajouté ;
//   - si le nombre de cartes reliées baisse de plus de 1 %, rien n'est écrit et le script sort en erreur (code 2) ;
//   - le fichier n'est réécrit que si les liens changent ; résumé des extensions nouvellement reliées
//     (aussi dans $GITHUB_STEP_SUMMARY sous GitHub Actions).
// --fresh : recalcule tous les liens (à faire à la main, en relisant le résultat).
// Sortie : ../data/pokemon-cm.json
//   { built, guide, sets: { "<id d'extension>": { "<numéro>": idProduct } }, reverse: [idProduct…] }
//   reverse : produits dont la version « reverse holo » existe (communes, peu communes, rares depuis 2002).
// Sources : pokemon-tcg-data (GitHub), products_singles_6 et price_guide_6 (Cardmarket),
//           cotes pokemontcg.io (anciennes, seulement pour contrôler les liens ; cache data/.cache-pokemon-ref.json).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchPokemon, robust } from './pokemon-cardmarket.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, '..', 'data');
const OUT = path.join(DATA, 'pokemon-cm.json');
const REF_CACHE = path.join(DATA, '.cache-pokemon-ref.json');
const CM = 'https://downloads.s3.cardmarket.com/productCatalog';
const PTCG_DATA = 'https://raw.githubusercontent.com/PokemonTCG/pokemon-tcg-data/master';
const UA = { 'User-Agent': 'CardScanIndexer/1.0', Accept: 'application/json' };
const fresh = process.argv.includes('--fresh');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, tries = 6) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: UA });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if (i >= tries) throw new Error(`${url} : ${e.message}`);
      await sleep(1000 * i);
    }
  }
}

/** Cotes pokemontcg.io (toutes les cartes, 84 pages). Service souvent en panne : cache, et on peut s'en passer. */
async function loadRef() {
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(REF_CACHE, 'utf8')); } catch { /* pas de cache */ }
  try {
    const out = {};
    const first = await get('https://api.pokemontcg.io/v2/cards?pageSize=250&page=1&orderBy=id&select=id,cardmarket', 10);
    const pages = Array.from({ length: Math.ceil(first.totalCount / 250) - 1 }, (_, i) => i + 2);
    const take = (d) => { for (const c of d.data) { const p = c.cardmarket?.prices; if (p) out[c.id] = robust(p.trendPrice, p.averageSellPrice, p.avg30); } };
    take(first);
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (pages.length) take(await get(`https://api.pokemontcg.io/v2/cards?pageSize=250&page=${pages.shift()}&orderBy=id&select=id,cardmarket`, 20));
    }));
    fs.writeFileSync(REF_CACHE, JSON.stringify(out));
    return out;
  } catch (e) {
    if (!Object.keys(cache).length) {
      console.warn(`! Cotes pokemontcg.io indisponibles (${e.message}) : liens sans contrôle de vraisemblance.`);
      console.warn('  Relancez plus tard : sans elles, une extension anglaise peut être confondue avec la japonaise.');
    } else console.warn(`! pokemontcg.io indisponible : cotes de contrôle tirées du cache.`);
    return cache;
  }
}

console.log('Extensions et cartes pokemon-tcg-data…');
const sets = await get(`${PTCG_DATA}/sets/en.json`);
const cardsBySet = {};
const queue = [...sets];
await Promise.all(Array.from({ length: 8 }, async () => {
  while (queue.length) { const s = queue.shift(); cardsBySet[s.id] = (await get(`${PTCG_DATA}/cards/en/${s.id}.json`)) || []; }
}));
console.log('Catalogue et price guide Cardmarket…');
const { products } = await get(`${CM}/productList/products_singles_6.json`);
const guide = await get(`${CM}/priceGuide/price_guide_6.json`);
const priceOf = new Map(guide.priceGuides.map((g) => [g.idProduct, robust(g.trend, g.avg, g.avg30)]));
console.log('Cotes de contrôle pokemontcg.io…');
const ref = new Map(Object.entries(await loadRef()));

const r = matchPokemon({ sets, cardsBySet, products, priceOf, ref });
console.log('Appariement :', JSON.stringify(r.stats));

const linkCount = (m) => Object.values(m || {}).reduce((n, x) => n + Object.keys(x).length, 0);
const old = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
if (!Array.isArray(products) || products.length < 10000) throw new Error(`catalogue Cardmarket incomplet (${products?.length} produits) : rien n'est changé`);

let map, reverse;
const added = {}; // extension -> nombre de nouveaux liens
let dropped = 0, refused = 0;
if (fresh || !old) {
  map = r.map; reverse = new Set(r.reverse);
} else {
  // liens publiés d'abord, intacts (sauf produit disparu du catalogue)
  const known = new Set(products.map((p) => p.idProduct));
  const oldRev = new Set(old.reverse || []);
  map = {}; reverse = new Set();
  const used = new Set();
  for (const [s, m] of Object.entries(old.sets || {})) {
    for (const [n, id] of Object.entries(m)) {
      if (!known.has(id)) { dropped++; continue; }
      (map[s] ||= {})[n] = id; used.add(id);
      if (oldRev.has(id)) reverse.add(id);
    }
  }
  // puis les cartes encore sans lien
  const newRev = new Set(r.reverse);
  const checked = ref.size > 0;
  for (const [s, m] of Object.entries(r.map)) {
    for (const [n, id] of Object.entries(m)) {
      if (map[s]?.[n] || used.has(id)) continue;
      if (!checked) { refused++; continue; }
      (map[s] ||= {})[n] = id; used.add(id);
      if (newRev.has(id)) reverse.add(id);
      added[s] = (added[s] || 0) + 1;
    }
  }
  if (refused) console.warn(`! ${refused} nouveau(x) lien(s) écarté(s) : pas de cotes de contrôle pokemontcg.io (relancer plus tard).`);
}

const total = sets.reduce((n, s) => n + (cardsBySet[s.id] || []).length, 0);
const linked = linkCount(map);
const before = linkCount(old?.sets);
const setName = new Map(sets.map((s) => [s.id, s.name]));
const lines = [];
const newSets = Object.keys(added).filter((s) => !Object.keys(old?.sets?.[s] || {}).length);
lines.push(`${linked}/${total} cartes reliées (${(100 * linked / total).toFixed(1)} %), avant : ${before}`
  + ` ; ${Object.values(added).reduce((a, b) => a + b, 0)} nouveau(x) lien(s), ${dropped} retiré(s) (produit disparu)`);
for (const s of newSets) lines.push(`  extension nouvellement reliée : ${s} (${setName.get(s) || '?'}) — ${added[s]}/${(cardsBySet[s] || []).length} cartes`);
for (const s of Object.keys(added).filter((x) => !newSets.includes(x))) lines.push(`  + ${added[s]} lien(s) dans ${s} (${setName.get(s) || '?'})`);
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) {
  try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Liens Pokémon ↔ Cardmarket\n\n\`\`\`\n${lines.join('\n')}\n\`\`\`\n`); } catch { /* facultatif */ }
}

if (!fresh && old && linked < before * 0.99) {
  console.error(`! Couverture en baisse de plus de 1 % (${before} -> ${linked}) : data/pokemon-cm.json n'est pas modifié.`);
  process.exit(2);
}
const next = { sets: map, reverse: [...reverse].sort((a, b) => a - b) };
const same = old && JSON.stringify({ sets: old.sets, reverse: old.reverse }) === JSON.stringify(next);
if (same) console.log('Aucun lien changé : data/pokemon-cm.json inchangé.');
else {
  fs.writeFileSync(OUT, JSON.stringify({ built: new Date().toISOString().slice(0, 10), guide: String(guide.createdAt).slice(0, 10), ...next }));
  console.log('-> data/pokemon-cm.json');
}
for (const s of r.perSet) if (!s.exp || s.linked < 0.8 * s.cards) console.log(`  ${s.set} (${s.name}) : ${s.linked || 0}/${s.cards}${s.why ? ` — ${s.why}` : ''}`);
