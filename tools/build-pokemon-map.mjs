// Relie les cartes Pokémon (ids pokemontcg.io) aux produits Cardmarket, pour lire leurs prix dans le
// « price guide » quotidien de Cardmarket au lieu des cotes de pokemontcg.io (figées depuis des mois).
//   NODE_USE_ENV_PROXY=1 node build-pokemon-map.mjs [--fresh]
// À relancer quand une extension sort (les liens existants sont gardés, sauf --fresh), puis `npm run prices`.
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

// Liens déjà publiés gardés (sauf --fresh) : un produit Cardmarket ne change pas de carte
let map = r.map;
let reverse = new Set(r.reverse);
if (!fresh && fs.existsSync(OUT)) {
  const old = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  const known = new Set(products.map((p) => p.idProduct));
  const used = new Set(Object.values(map).flatMap((m) => Object.values(m)));
  let kept = 0;
  for (const [s, m] of Object.entries(old.sets || {})) {
    for (const [n, id] of Object.entries(m)) {
      if (map[s]?.[n] || used.has(id) || !known.has(id)) continue;
      (map[s] ||= {})[n] = id; used.add(id); kept++;
      if ((old.reverse || []).includes(id)) reverse.add(id);
    }
  }
  if (kept) console.log(`${kept} lien(s) de la version précédente gardé(s)`);
}
const total = sets.reduce((n, s) => n + (cardsBySet[s.id] || []).length, 0);
const linked = Object.values(map).reduce((n, m) => n + Object.keys(m).length, 0);
fs.writeFileSync(OUT, JSON.stringify({
  built: new Date().toISOString().slice(0, 10), guide: String(guide.createdAt).slice(0, 10), sets: map, reverse: [...reverse].sort((a, b) => a - b),
}));
console.log(`${linked}/${total} cartes reliées (${(100 * linked / total).toFixed(1)} %) -> data/pokemon-cm.json`);
for (const s of r.perSet) if (!s.exp || s.linked < 0.8 * s.cards) console.log(`  ${s.set} (${s.name}) : ${s.linked || 0}/${s.cards}${s.why ? ` — ${s.why}` : ''}`);
